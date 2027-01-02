pub mod archive;
pub mod assistant;
pub mod imap_sync;
pub mod immich;
pub mod journal_sync;
pub mod nextcloud_caldav;
pub mod nextcloud_carddav;
pub mod parcels;
pub mod remote;
pub mod settings;
pub mod store;
pub mod transcribe;
pub mod weather;
pub mod workspaces;

use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use axum::body::Bytes;
use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{DefaultBodyLimit, Path, Query, Request, State};
use axum::http::{header, HeaderMap, HeaderValue, StatusCode};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, post, put};
use axum::{Json, Router};
use serde::{Deserialize, Serialize};
use serde_json::json;
use seshat_core::db::SeshatDb;
use seshat_core::models::{
    AddAttachmentInput, CreateEntityInput, CreatePredicateInput, RecordFactInput, TimelineFilter,
    UpdateEntityInput, UpdateFactInput, UpdatePredicateInput,
};
use seshat_core::sync::{HealthResponse, PushRequest, WsNotification};
use tokio::sync::broadcast;
use tower_http::cors::{Any, CorsLayer};
use tower_http::services::{ServeDir, ServeFile};
use tower_http::trace::TraceLayer;

use crate::settings::StoredServerSettings;
use crate::store::ServerOpStore;

#[derive(Clone)]
pub struct ServerState {
    pub store: Arc<Mutex<ServerOpStore>>,
    pub view: Arc<Mutex<SeshatDb>>,
    pub sync_token: Option<String>,
    pub tx: broadcast::Sender<WsNotification>,
    pub web_dir: Option<PathBuf>,
    pub web_entry_script: Option<String>,
    pub web_version: Option<String>,
    pub journal_sync_lock: Arc<tokio::sync::Mutex<()>>,
    pub settings: Arc<Mutex<StoredServerSettings>>,
    pub settings_path: Option<PathBuf>,
    pub weather: Arc<Mutex<weather::WeatherStore>>,
    pub workspace_id: String,
    pub workspace_label: String,
    pub multi_workspace: bool,
}

fn extract_entry_script(index_html: &str) -> Option<String> {
    let marker = "src=\"/assets/";
    let start = index_html.find(marker)?;
    let rest = &index_html[start + 5..];
    let end = rest.find('"')?;
    Some(rest[..end].to_string())
}

fn extract_web_version(index_html: &str) -> Option<String> {
    let marker = "name=\"seshat-version\"";
    let meta_pos = index_html.find(marker)?;
    let tag_start = index_html[..meta_pos].rfind('<')?;
    let tag_end = index_html[meta_pos..].find('>')? + meta_pos;
    let tag = &index_html[tag_start..=tag_end];
    let content_marker = "content=\"";
    let content_start = tag.find(content_marker)? + content_marker.len();
    let rest = &tag[content_start..];
    let content_end = rest.find('"')?;
    let version = rest[..content_end].trim();
    if version.is_empty() {
        None
    } else {
        Some(version.to_string())
    }
}

impl ServerState {
    pub fn new(
        store: ServerOpStore,
        view: SeshatDb,
        sync_token: Option<String>,
        web_dir: Option<PathBuf>,
    ) -> Self {
        let token = sync_token.and_then(|t| {
            let trimmed = t.trim().to_string();
            if trimmed.is_empty() {
                None
            } else {
                Some(trimmed)
            }
        });
        let index_html = web_dir
            .as_ref()
            .and_then(|dir| std::fs::read_to_string(dir.join("index.html")).ok());
        let web_entry_script = index_html.as_deref().and_then(extract_entry_script);
        let web_version = index_html.as_deref().and_then(extract_web_version);
        let (tx, _) = broadcast::channel(128);
        let state = Self {
            store: Arc::new(Mutex::new(store)),
            view: Arc::new(Mutex::new(view)),
            sync_token: token,
            tx,
            web_dir,
            web_entry_script,
            web_version,
            journal_sync_lock: Arc::new(tokio::sync::Mutex::new(())),
            settings: Arc::new(Mutex::new(StoredServerSettings::default())),
            settings_path: None,
            weather: Arc::new(Mutex::new(
                weather::WeatherStore::open_in_memory()
                    .expect("failed to open in-memory weather store"),
            )),
            workspace_id: "default".to_string(),
            workspace_label: "Standard".to_string(),
            multi_workspace: false,
        };
        // Replay any ops already in seshat-sync.db into the materialized Web UI view
        if let Err(e) = state.catch_up_view_from_store() {
            tracing::error!("Failed to catch up materialized view from store: {e}");
        }
        // Ensure built-in system properties ("Sensible Daten" & computed "Alter") exist
        if let Ok(view) = state.view.lock() {
            if let Err(e) = view.ensure_sensitive_data_predicate() {
                tracing::warn!("Could not ensure Sensible Daten system predicate: {e}");
            }
            if let Err(e) = view.ensure_builtin_computed_predicates() {
                tracing::warn!("Could not ensure built-in computed predicates: {e}");
            }
        }
        let _ = state.flush_web_ops_to_store();
        state
    }

    pub fn with_settings_path(mut self, path: PathBuf) -> Self {
        let loaded = settings::load_settings(&path);
        self.settings = Arc::new(Mutex::new(loaded));
        self.settings_path = Some(path);
        self
    }

    pub fn with_weather_db_path(mut self, path: PathBuf) -> Self {
        match weather::WeatherStore::open(&path) {
            Ok(ws) => {
                self.weather = Arc::new(Mutex::new(ws));
            }
            Err(e) => {
                tracing::error!("Could not open weather DB at {}: {e}", path.display());
            }
        }
        self
    }

    pub fn with_workspace_meta(
        mut self,
        id: impl Into<String>,
        label: impl Into<String>,
        multi_workspace: bool,
    ) -> Self {
        self.workspace_id = id.into();
        self.workspace_label = label.into();
        self.multi_workspace = multi_workspace;
        self
    }

    pub fn catch_up_view_from_store(&self) -> Result<(), String> {
        loop {
            let after_seq = {
                let view = self.view.lock().map_err(|e| format!("View lock: {e}"))?;
                view.last_pulled_seq().map_err(|e| e.to_string())?
            };
            let pulled = {
                let store = self.store.lock().map_err(|e| format!("Store lock: {e}"))?;
                store.pull_ops(after_seq, 500)?
            };
            if !pulled.ops.is_empty() {
                let view = self.view.lock().map_err(|e| format!("View lock: {e}"))?;
                view.apply_remote_ops(&pulled.ops)
                    .map_err(|e| e.to_string())?;
            }
            if !pulled.has_more {
                break;
            }
        }
        Ok(())
    }

    /// Flushes all pending ops generated by Web UI writes into server_ops and broadcasts
    /// a single WS notification so desktop/mobile clients pull them in real time.
    pub(crate) fn flush_web_ops_to_store(&self) -> Result<(), String> {
        let mut total_inserted = 0usize;
        let mut latest_seq = 0i64;
        let mut from_device = String::new();

        loop {
            let (device_id, pending) = {
                let view = self.view.lock().map_err(|e| format!("View lock: {e}"))?;
                (
                    view.device_id().map_err(|e| e.to_string())?,
                    view.pending_sync_ops(200).map_err(|e| e.to_string())?,
                )
            };
            if pending.is_empty() {
                break;
            }
            from_device = device_id;

            let (push_res, newly_inserted) = {
                let mut store = self.store.lock().map_err(|e| format!("Store lock: {e}"))?;
                store.push_ops(&pending)?
            };

            {
                let view = self.view.lock().map_err(|e| format!("View lock: {e}"))?;
                view.mark_ops_acked(&push_res.acked)
                    .map_err(|e| e.to_string())?;
            }

            total_inserted += newly_inserted;
            latest_seq = push_res.latest_seq;
        }

        if total_inserted > 0 {
            // Advance view's last_pulled_seq via catch-up (skips own ops, advances watermark)
            let _ = self.catch_up_view_from_store();
            let _ = self.tx.send(WsNotification {
                latest_seq,
                from_device,
            });
        }
        Ok(())
    }
}

pub fn build_router(state: ServerState) -> Router {
    let cors = CorsLayer::new()
        .allow_origin(Any)
        .allow_methods(Any)
        .allow_headers(Any);

    let mut router = Router::new()
        .route("/health", get(health_handler))
        .route("/api/v1/web/version", get(web_version_handler))
        // Per-object standalone PWA Home-Screen shortcut (zero DB access, query-driven)
        .route("/shortcut", get(shortcut_page_handler))
        .route("/shortcut-manifest.webmanifest", get(shortcut_manifest_handler))
        .route("/shortcut-icon.svg", get(shortcut_icon_handler))
        // Sync protocol
        .route("/api/v1/sync/push", post(push_handler))
        .route("/api/v1/sync/pull", get(pull_handler))
        .route("/api/v1/sync/ws", get(ws_handler))
        // Web UI API
        .route("/api/v1/web/overview", get(web_overview_handler))
        .route("/api/v1/web/search", get(web_search_handler))
        .route("/api/v1/web/entities", post(web_create_entity_handler))
        .route(
            "/api/v1/web/entities/{id}",
            get(web_entity_detail_handler)
                .put(web_update_entity_handler)
                .delete(web_delete_entity_handler),
        )
        .route(
            "/api/v1/web/entities/{id}/archive",
            post(web_archive_entity_handler),
        )
        .route(
            "/api/v1/web/types/{id}/database",
            get(web_type_database_handler),
        )
        .route(
            "/api/v1/web/entities/{id}/types/{type_id}",
            post(web_toggle_type_handler),
        )
        .route(
            "/api/v1/web/entities/{id}/revisions",
            get(web_list_entity_revisions_handler),
        )
        .route(
            "/api/v1/web/entities/{id}/revisions/restore",
            post(web_restore_entity_revision_handler),
        )
        .route(
            "/api/v1/web/entities/{id}/conflict/resolve",
            post(web_resolve_entity_conflict_handler),
        )
        .route(
            "/api/v1/web/entities/{id}/nextcloud-birthday",
            get(web_get_nextcloud_birthday_handler)
                .post(web_upsert_nextcloud_birthday_handler)
                .delete(web_delete_nextcloud_birthday_handler),
        )
        .route(
            "/api/v1/web/entities/{id}/carddav-contact",
            get(web_get_entity_carddav_handler).delete(web_unlink_entity_carddav_handler),
        )
        .route(
            "/api/v1/web/entities/{id}/carddav-contact/sync",
            post(web_sync_entity_carddav_handler),
        )
        .route(
            "/api/v1/web/carddav/contacts",
            get(web_list_carddav_contacts_handler),
        )
        .route(
            "/api/v1/web/carddav/sync",
            post(web_bulk_sync_carddav_contacts_handler),
        )
        .route(
            "/api/v1/web/entities/{id}/attachments",
            post(web_add_attachment_handler),
        )
        .route(
            "/api/v1/web/attachments/{id}",
            get(web_get_attachment_raw_handler).delete(web_delete_attachment_handler),
        )
        .route(
            "/api/v1/web/attachments/{id}/data",
            get(web_get_attachment_data_handler),
        )
        .route(
            "/api/v1/web/attachments/{id}/ocr",
            post(web_ocr_attachment_handler),
        )
        .route(
            "/api/v1/web/attachments/{id}/transcribe",
            post(web_transcribe_attachment_handler),
        )
        .route("/api/v1/web/translate", post(web_translate_handler))
        .route("/api/v1/web/predicates", post(web_create_predicate_handler))
        .route(
            "/api/v1/web/predicates/{id}",
            put(web_update_predicate_handler),
        )
        .route("/api/v1/web/facts", post(web_record_fact_handler))
        .route(
            "/api/v1/web/facts/{id}",
            put(web_update_fact_handler).delete(web_retract_fact_handler),
        )
        .route("/api/v1/web/facts/{id}/note", put(web_update_fact_note_handler))
        .route("/api/v1/web/timeline", get(web_timeline_handler))
        .route(
            "/api/v1/web/quick-capture/preview",
            get(web_quick_preview_handler),
        )
        .route(
            "/api/v1/web/quick-capture/commit",
            post(web_quick_commit_handler),
        )
        .route("/api/v1/web/export/json", get(web_export_json_handler))
        .route("/api/v1/web/export/zip", get(web_export_zip_handler))
        .route(
            "/api/v1/web/import/zip/preview",
            post(web_preview_zip_restore_handler)
                .layer(DefaultBodyLimit::max(256 * 1024 * 1024)),
        )
        .route(
            "/api/v1/web/import/zip",
            post(web_import_zip_restore_handler)
                .layer(DefaultBodyLimit::max(256 * 1024 * 1024)),
        )
        .route(
            "/api/v1/web/trash",
            get(web_list_trash_handler).delete(web_empty_trash_handler),
        )
        .route(
            "/api/v1/web/trash/{id}/restore",
            post(web_restore_entity_handler),
        )
        .route("/api/v1/web/trash/{id}", delete(web_purge_entity_handler))
        .route(
            "/api/v1/web/export/markdown/{entity_id}",
            get(web_export_markdown_handler),
        )
        .route("/api/v1/web/export/csv", get(web_export_csv_handler))
        .route("/api/v1/web/archive/order", post(web_archive_order_handler))
        .route("/api/v1/web/clip-page", post(web_clip_page_handler))
        .route("/api/v1/ingest/fact", post(webhook_ingest_fact_handler))
        .route("/api/v1/ingest/facts", post(webhook_ingest_facts_batch_handler))
        .route("/api/v1/workspaces/current", get(web_current_workspace_handler))
        .route("/api/v1/web/parcels/orders", get(web_parcels_orders_handler))
        .route("/api/v1/web/parcels/list", get(web_parcels_list_handler))
        .route("/api/v1/web/parcels/item", post(web_parcels_item_handler))
        .route("/api/v1/web/parcels/upsert", post(web_parcels_upsert_handler))
        .route(
            "/api/v1/web/journal/checkboxes",
            get(web_journal_checkboxes_handler),
        )
        .route(
            "/api/v1/web/journal/notes",
            get(web_journal_notes_handler),
        )
        .route(
            "/api/v1/web/journal/checkoff",
            post(web_journal_checkoff_handler),
        )
        .route(
            "/api/v1/web/journal/sync-nextcloud",
            post(web_journal_sync_nextcloud_handler),
        )
        .route(
            "/api/v1/web/nextcloud/tasks",
            get(web_nextcloud_tasks_handler),
        )
        .route(
            "/api/v1/web/nextcloud/tasks/toggle",
            post(web_nextcloud_toggle_task_handler),
        )
        .route(
            "/api/v1/web/nextcloud/tasks/batch-toggle",
            post(web_nextcloud_batch_toggle_tasks_handler),
        )
        .route(
            "/api/v1/web/nextcloud/tasks/reschedule",
            post(web_nextcloud_reschedule_tasks_handler),
        )
        .route(
            "/api/v1/web/assistant/status",
            get(web_assistant_status_handler),
        )
        .route(
            "/api/v1/web/assistant/chat",
            post(web_assistant_chat_handler),
        )
        .route(
            "/api/v1/web/remote/status",
            get(web_remote_status_handler),
        )
        .route(
            "/api/v1/web/remote/settings",
            post(web_remote_update_settings_handler),
        )
        .route(
            "/api/v1/web/remote/wake",
            post(web_remote_wake_handler),
        )
        .route(
            "/api/v1/web/remote/sessions",
            get(web_remote_sessions_handler),
        )
        .route(
            "/api/v1/web/remote/sessions/ensure",
            post(web_remote_ensure_session_handler),
        )
        .route(
            "/api/v1/web/remote/pane",
            get(web_remote_pane_handler),
        )
        .route(
            "/api/v1/web/remote/send",
            post(web_remote_send_handler),
        )
        .route(
            "/api/v1/web/remote/terminal/ws",
            get(web_remote_terminal_ws_handler),
        )
        .route(
            "/api/v1/web/settings",
            get(web_get_settings_handler).put(web_update_settings_handler),
        )
        .route(
            "/api/v1/web/settings/test-ai",
            post(web_test_ai_settings_handler),
        )
        .route(
            "/api/v1/web/settings/test-sensitive-ai",
            post(web_test_sensitive_ai_settings_handler),
        )
        .route(
            "/api/v1/web/settings/ai-models",
            post(web_list_ai_models_handler),
        )
        .route(
            "/api/v1/web/settings/sensitive-ai-models",
            post(web_list_sensitive_ai_models_handler),
        )
        .route(
            "/api/v1/web/settings/test-caldav",
            post(web_test_caldav_settings_handler),
        )
        .route(
            "/api/v1/web/settings/test-immich",
            post(web_test_immich_settings_handler),
        )
        .route(
            "/api/v1/web/settings/test-transcription",
            post(web_test_transcription_settings_handler),
        )
        .route(
            "/api/v1/web/settings/test-imap",
            post(web_test_imap_settings_handler),
        )
        .route(
            "/api/v1/web/settings/test-weather",
            post(web_test_weather_settings_handler),
        )
        .route(
            "/api/v1/web/imap/sync",
            post(web_sync_imap_handler),
        )
        .route("/api/v1/web/weather/day", get(web_weather_day_handler))
        .route("/api/v1/web/weather/accuracy", get(web_weather_accuracy_handler))
        .route("/api/v1/web/weather/geocode", get(web_weather_geocode_handler))
        .route("/api/v1/web/weather/sync", post(web_weather_sync_handler))
        .route(
            "/api/v1/web/weather/write-day-facts",
            post(web_weather_write_day_facts_handler),
        )
        .route("/api/v1/web/immich/day", get(web_immich_day_photos_handler))
        .route(
            "/api/v1/web/immich/assets/{id}/thumbnail",
            get(web_immich_asset_thumbnail_handler),
        )
        .route(
            "/api/v1/web/immich/assets/{id}/preview",
            get(web_immich_asset_preview_handler),
        )
        .route(
            "/api/v1/web/immich/assets/{id}/data",
            get(web_immich_asset_data_handler),
        )
        .route(
            "/api/v1/web/import/bank/preview",
            post(web_preview_bank_import_handler),
        )
        .route(
            "/api/v1/web/import/bank",
            post(web_import_bank_handler),
        )
        .route(
            "/api/v1/web/import/whatsapp/preview",
            post(web_preview_whatsapp_import_handler),
        )
        .route(
            "/api/v1/web/import/whatsapp",
            post(web_import_whatsapp_handler),
        )
        .route(
            "/api/v1/web/import/email/preview",
            post(web_preview_email_import_handler),
        )
        .route(
            "/api/v1/web/import/email",
            post(web_import_email_handler),
        )
        .route(
            "/api/v1/web/import/history/preview",
            post(web_preview_history_import_handler),
        )
        .route(
            "/api/v1/web/import/history",
            post(web_import_history_handler),
        )
        .route(
            "/api/v1/web/day/{day_key}/entities",
            get(web_day_related_entities_handler),
        );

    if let Some(web_dir) = state.web_dir.clone() {
        if web_dir.is_dir() {
            let index = web_dir.join("index.html");
            let serve = ServeDir::new(web_dir).fallback(ServeFile::new(index));
            router = router.fallback_service(serve);
        }
    }

    router
        .layer(middleware::from_fn(pwa_cache_headers))
        .layer(DefaultBodyLimit::max(20 * 1024 * 1024))
        .layer(cors)
        .layer(TraceLayer::new_for_http())
        .with_state(state)
}

fn extract_request_token(req: &Request) -> Option<String> {
    if let Some(raw) = req
        .headers()
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
    {
        if let Some(tok) = raw.strip_prefix("Bearer ").or_else(|| raw.strip_prefix("bearer ")) {
            let t = tok.trim();
            if !t.is_empty() {
                return Some(t.to_string());
            }
        }
    }
    if let Some(query) = req.uri().query() {
        for pair in query.split('&') {
            if let Some((k, v)) = pair.split_once('=') {
                if k == "token" && !v.is_empty() {
                    let decoded = percent_decode_query_val(v);
                    if !decoded.trim().is_empty() {
                        return Some(decoded.trim().to_string());
                    }
                }
            }
        }
    }
    None
}

fn percent_decode_query_val(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(hi), Some(lo)) = (
                (bytes[i + 1] as char).to_digit(16),
                (bytes[i + 2] as char).to_digit(16),
            ) {
                out.push(((hi << 4) | lo) as u8);
                i += 3;
                continue;
            }
        } else if bytes[i] == b'+' {
            out.push(b' ');
            i += 1;
            continue;
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// Hosts multiple completely isolated Seshat workspaces behind a single HTTP/WS listener.
/// Each workspace has its own bearer token, SQLite databases, settings, and WebSocket room.
/// Static PWA assets, `/health`, and `/shortcut*` are served by the default (first) router.
pub fn build_multi_workspace_router(
    entries: Vec<(workspaces::WorkspaceDefinition, ServerState)>,
) -> Router {
    use tower::ServiceExt;

    let routes: Arc<Vec<(String, Router)>> = Arc::new(
        entries
            .into_iter()
            .map(|(def, st)| (def.token, build_router(st)))
            .collect(),
    );

    Router::new().fallback(move |req: Request| {
        let routes = Arc::clone(&routes);
        async move {
            let provided = extract_request_token(&req);
            let target = provided
                .as_deref()
                .and_then(|tok| {
                    routes
                        .iter()
                        .find(|(expected, _)| constant_time_eq(expected.as_bytes(), tok.as_bytes()))
                        .map(|(_, r)| r.clone())
                })
                .or_else(|| routes.first().map(|(_, r)| r.clone()));

            match target {
                Some(router) => match router.oneshot(req).await {
                    Ok(resp) => resp,
                    Err(infallible) => match infallible {},
                },
                None => err_resp(StatusCode::SERVICE_UNAVAILABLE, "No workspaces configured"),
            }
        }
    })
}

async fn web_current_workspace_handler(
    State(state): State<ServerState>,
    headers: HeaderMap,
    Query(q): Query<WsQuery>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, q.token.as_deref()) {
        return resp;
    }
    Json(workspaces::PublicWorkspaceInfo {
        id: state.workspace_id.clone(),
        label: state.workspace_label.clone(),
        multi_workspace: state.multi_workspace,
    })
    .into_response()
}

async fn pwa_cache_headers(req: Request, next: Next) -> Response {
    let path = req.uri().path().to_string();
    let mut resp = next.run(req).await;

    if path.starts_with("/assets/") {
        resp.headers_mut().insert(
            header::CACHE_CONTROL,
            HeaderValue::from_static("public, max-age=31536000, immutable"),
        );
    } else if path == "/health" || path == "/api/v1/web/version" {
        resp.headers_mut()
            .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    } else if !path.starts_with("/api/") {
        // Ensure iOS/Safari Standalone PWAs never serve stale index.html or manifest.webmanifest
        resp.headers_mut().insert(
            header::CACHE_CONTROL,
            HeaderValue::from_static("no-cache, no-store, must-revalidate"),
        );
        resp.headers_mut()
            .insert(header::PRAGMA, HeaderValue::from_static("no-cache"));
        resp.headers_mut()
            .insert(header::EXPIRES, HeaderValue::from_static("0"));
        resp.headers_mut().remove(header::ETAG);
        resp.headers_mut().remove(header::LAST_MODIFIED);
    }

    resp
}

fn check_auth(
    state: &ServerState,
    headers: &HeaderMap,
    query_token: Option<&str>,
) -> Result<(), Response> {
    let Some(expected) = state.sync_token.as_deref() else {
        return Err((
            StatusCode::SERVICE_UNAVAILABLE,
            Json(json!({
                "error": "SESHAT_SYNC_TOKEN ist nicht konfiguriert (fail-closed)"
            })),
        )
            .into_response());
    };

    let provided = headers
        .get(axum::http::header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.strip_prefix("Bearer ").or_else(|| s.strip_prefix("bearer ")))
        .map(str::trim)
        .or_else(|| query_token.map(str::trim));

    match provided {
        Some(tok) if constant_time_eq(tok.as_bytes(), expected.as_bytes()) => Ok(()),
        _ => Err((
            StatusCode::UNAUTHORIZED,
            Json(json!({ "error": "Ungültiger oder fehlender Sync-Token" })),
        )
            .into_response()),
    }
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

fn err_resp(status: StatusCode, msg: impl ToString) -> Response {
    (status, Json(json!({ "error": msg.to_string() }))).into_response()
}

// ==================== Health & Sync Handlers ====================

async fn health_handler(State(state): State<ServerState>) -> Response {
    let latest_seq = state
        .store
        .lock()
        .ok()
        .and_then(|s| s.latest_seq().ok())
        .unwrap_or(0);
    Json(HealthResponse {
        status: "ok".into(),
        configured: state.sync_token.is_some(),
        latest_seq,
        version: env!("CARGO_PKG_VERSION").into(),
    })
    .into_response()
}

async fn web_version_handler(State(state): State<ServerState>) -> Response {
    let version = state
        .web_version
        .as_deref()
        .unwrap_or(env!("CARGO_PKG_VERSION"));
    Json(json!({
        "version": version,
        "serverVersion": env!("CARGO_PKG_VERSION"),
        "entryScript": state.web_entry_script,
    }))
    .into_response()
}

#[derive(Debug, Deserialize)]
struct ShortcutQuery {
    entity: Option<String>,
    title: Option<String>,
    icon: Option<String>,
    lang: Option<String>,
}

fn sanitize_shortcut_entity_id(raw: Option<&str>) -> Option<String> {
    let trimmed = raw?.trim();
    if trimmed.is_empty() || trimmed.len() > 64 {
        return None;
    }
    if !trimmed
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return None;
    }
    Some(trimmed.to_string())
}

fn sanitize_shortcut_text(raw: Option<&str>, fallback: &str, max_chars: usize) -> String {
    let cleaned: String = raw
        .unwrap_or("")
        .chars()
        .filter(|c| !c.is_control())
        .take(max_chars)
        .collect();
    let trimmed = cleaned.trim();
    if trimmed.is_empty() {
        fallback.to_string()
    } else {
        trimmed.to_string()
    }
}

fn escape_html_attr(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for ch in input.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            _ => out.push(ch),
        }
    }
    out
}

fn pct_encode_query_val(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for b in input.as_bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(*b as char);
            }
            _ => {
                out.push_str(&format!("%{:02X}", b));
            }
        }
    }
    out
}

async fn shortcut_manifest_handler(Query(q): Query<ShortcutQuery>) -> Response {
    let Some(entity_id) = sanitize_shortcut_entity_id(q.entity.as_deref()) else {
        return err_resp(StatusCode::BAD_REQUEST, "Missing or invalid entity parameter");
    };
    let title = sanitize_shortcut_text(q.title.as_deref(), "Seshat", 48);
    let short_name: String = title.chars().take(18).collect();
    let icon = sanitize_shortcut_text(q.icon.as_deref(), "📄", 8);
    let icon_svg_url = format!("/shortcut-icon.svg?icon={}", pct_encode_query_val(&icon));
    let manifest = json!({
        "id": format!("/shortcut?entity={entity_id}"),
        "name": format!("{title} — Seshat"),
        "short_name": short_name,
        "description": format!("Seshat shortcut for {title}"),
        "start_url": format!("/?entity={entity_id}"),
        "scope": "/",
        "display": "standalone",
        "background_color": "#131417",
        "theme_color": "#1e2554",
        "icons": [
            {
                "src": icon_svg_url,
                "sizes": "any",
                "type": "image/svg+xml",
                "purpose": "any"
            },
            {
                "src": "/icon-192.png",
                "sizes": "192x192",
                "type": "image/png",
                "purpose": "any maskable"
            },
            {
                "src": "/icon-512.png",
                "sizes": "512x512",
                "type": "image/png",
                "purpose": "any maskable"
            }
        ]
    });

    (
        StatusCode::OK,
        [
            (header::CONTENT_TYPE, "application/manifest+json; charset=utf-8"),
            (header::CACHE_CONTROL, "no-store"),
        ],
        manifest.to_string(),
    )
        .into_response()
}

async fn shortcut_icon_handler(Query(q): Query<ShortcutQuery>) -> Response {
    let icon = sanitize_shortcut_text(q.icon.as_deref(), "📄", 8);
    let escaped_icon = escape_html_attr(&icon);
    let svg = format!(
        r##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 192 192">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#1e2554"/>
      <stop offset="100%" stop-color="#2563eb"/>
    </linearGradient>
  </defs>
  <rect width="192" height="192" rx="42" fill="url(#bg)"/>
  <text x="96" y="118" font-size="92" text-anchor="middle" font-family="Apple Color Emoji, Segoe UI Emoji, Noto Color Emoji, sans-serif">{escaped_icon}</text>
</svg>"##
    );
    (
        StatusCode::OK,
        [
            (header::CONTENT_TYPE, "image/svg+xml; charset=utf-8"),
            (header::CACHE_CONTROL, "public, max-age=86400"),
        ],
        svg,
    )
        .into_response()
}

async fn shortcut_page_handler(Query(q): Query<ShortcutQuery>) -> Response {
    let Some(entity_id) = sanitize_shortcut_entity_id(q.entity.as_deref()) else {
        return err_resp(StatusCode::BAD_REQUEST, "Missing or invalid entity parameter");
    };
    let title = sanitize_shortcut_text(q.title.as_deref(), "Seshat", 48);
    let icon = sanitize_shortcut_text(q.icon.as_deref(), "📄", 8);
    let is_en = q
        .lang
        .as_deref()
        .map(|l| l.trim().to_ascii_lowercase().starts_with("en"))
        .unwrap_or(false);

    let escaped_title = escape_html_attr(&title);
    let escaped_icon = escape_html_attr(&icon);
    let short_title: String = title.chars().take(18).collect();
    let escaped_short_title = escape_html_attr(&short_title);
    let manifest_href = format!(
        "/shortcut-manifest.webmanifest?entity={}&title={}&icon={}",
        pct_encode_query_val(&entity_id),
        pct_encode_query_val(&title),
        pct_encode_query_val(&icon)
    );
    let target_url = format!("/?entity={}", pct_encode_query_val(&entity_id));

    let heading = if is_en {
        "Pin as its own Home Screen window"
    } else {
        "Als eigenes Home-Bildschirm-Fenster anpinnen"
    };
    let ios_hint = if is_en {
        "<strong>iPhone (Safari):</strong> Tap <strong>Share ⬆</strong> below → <strong>Add to Home Screen</strong>. Each pinned object opens in its own independent iOS app window."
    } else {
        "<strong>iPhone (Safari):</strong> Tippe unten auf <strong>Teilen ⬆</strong> → <strong>Zum Home-Bildschirm</strong>. Jedes angepinnte Objekt öffnet sich als eigenes, paralleles Fenster im iOS App-Switcher."
    };
    let android_hint = if is_en {
        "<strong>Android (Chrome):</strong> Tap <strong>Menu ⋮</strong> → <strong>Add to Home screen</strong> / <strong>Install</strong>."
    } else {
        "<strong>Android (Chrome):</strong> Tippe oben auf <strong>Menü ⋮</strong> → <strong>Zum Startbildschirm hinzufügen</strong>."
    };
    let open_label = if is_en { "Open object now" } else { "Objekt jetzt öffnen" };
    let back_label = if is_en { "Back" } else { "Zurück" };
    let token_note = if is_en {
        "Note on iPhone: Apple isolates storage per Home Screen app, so you enter your Sync Token once on first launch of a new window."
    } else {
        "Hinweis fürs iPhone: Apple trennt den Speicher pro Home-Screen-App — beim allerersten Start eines neuen Fensters gibst du 1× dein Sync-Token ein."
    };

    let html = format!(
        r##"<!doctype html>
<html lang="{lang}">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover" />
  <meta name="theme-color" content="#1e2554" />
  <meta name="mobile-web-app-capable" content="yes" />
  <meta name="apple-mobile-web-app-capable" content="yes" />
  <meta name="apple-mobile-web-app-status-bar-style" content="black-translucent" />
  <meta name="apple-mobile-web-app-title" content="{escaped_short_title}" />
  <link rel="manifest" href="{manifest_href}" />
  <link rel="icon" type="image/svg+xml" href="/shortcut-icon.svg?icon={enc_icon}" />
  <link rel="apple-touch-icon" href="/icon-192.png" />
  <title>{escaped_title} — Seshat</title>
  <script>
    (function () {{
      var standalone = (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) || window.navigator.standalone === true;
      if (standalone) {{
        window.location.replace({target_json});
      }}
    }})();
  </script>
  <style>
    :root {{ color-scheme: light dark; }}
    body {{
      margin: 0;
      min-height: 100dvh;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 1.25rem;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      background: #0f172a;
      color: #f8fafc;
    }}
    .card {{
      width: 100%;
      max-width: 420px;
      background: #1e293b;
      border: 1px solid rgba(148, 163, 184, 0.25);
      border-radius: 18px;
      padding: 1.5rem;
      box-shadow: 0 20px 50px rgba(0, 0, 0, 0.35);
    }}
    .hero {{
      display: flex;
      align-items: center;
      gap: 0.9rem;
      margin-bottom: 1rem;
    }}
    .badge {{
      width: 56px;
      height: 56px;
      border-radius: 14px;
      background: linear-gradient(135deg, #1e2554, #2563eb);
      display: flex;
      align-items: center;
      justify-content: center;
      font-size: 30px;
      flex-shrink: 0;
    }}
    h1 {{
      margin: 0;
      font-size: 1.2rem;
      line-height: 1.25;
      word-break: break-word;
    }}
    .sub {{
      margin: 0.2rem 0 0;
      font-size: 0.85rem;
      color: #94a3b8;
    }}
    .step {{
      background: rgba(15, 23, 42, 0.55);
      border: 1px solid rgba(148, 163, 184, 0.18);
      border-radius: 12px;
      padding: 0.75rem 0.9rem;
      margin: 0.65rem 0;
      font-size: 0.9rem;
      line-height: 1.45;
    }}
    .note {{
      font-size: 0.78rem;
      color: #94a3b8;
      margin: 0.75rem 0 1.1rem;
      line-height: 1.4;
    }}
    .actions {{
      display: flex;
      gap: 0.6rem;
    }}
    .btn {{
      flex: 1;
      text-align: center;
      text-decoration: none;
      padding: 0.7rem 0.9rem;
      border-radius: 10px;
      font-size: 0.9rem;
      font-weight: 600;
      border: 1px solid rgba(148, 163, 184, 0.28);
      color: #f8fafc;
      background: rgba(255, 255, 255, 0.06);
      cursor: pointer;
    }}
    .btn-primary {{
      background: #2563eb;
      border-color: #2563eb;
      color: #fff;
    }}
  </style>
</head>
<body>
  <main class="card">
    <div class="hero">
      <div class="badge" aria-hidden="true">{escaped_icon}</div>
      <div>
        <h1>{escaped_title}</h1>
        <p class="sub">{heading}</p>
      </div>
    </div>
    <div class="step">{ios_hint}</div>
    <div class="step">{android_hint}</div>
    <p class="note">{token_note}</p>
    <div class="actions">
      <a class="btn btn-primary" href="{target_url}">{open_label}</a>
      <button type="button" class="btn" onclick="history.back()">{back_label}</button>
    </div>
  </main>
</body>
</html>"##,
        lang = if is_en { "en" } else { "de" },
        enc_icon = pct_encode_query_val(&icon),
        target_json = serde_json::to_string(&target_url).unwrap_or_else(|_| "\"/\"".into()),
    );

    (
        StatusCode::OK,
        [
            (header::CONTENT_TYPE, "text/html; charset=utf-8"),
            (header::CACHE_CONTROL, "no-store"),
        ],
        html,
    )
        .into_response()
}

async fn push_handler(
    State(state): State<ServerState>,
    headers: HeaderMap,
    Json(req): Json<PushRequest>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, None) {
        return resp;
    }

    let result = {
        let mut store = match state.store.lock() {
            Ok(g) => g,
            Err(e) => return err_resp(StatusCode::INTERNAL_SERVER_ERROR, format!("Lock error: {e}")),
        };
        store.push_ops(&req.ops)
    };

    match result {
        Ok((resp, newly_inserted)) => {
            if newly_inserted > 0 {
                let _ = state.catch_up_view_from_store();
                let _ = state.tx.send(WsNotification {
                    latest_seq: resp.latest_seq,
                    from_device: req.device_id,
                });
            }
            Json(resp).into_response()
        }
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

#[derive(Deserialize)]
struct PullQuery {
    after_seq: Option<i64>,
    limit: Option<usize>,
}

async fn pull_handler(
    State(state): State<ServerState>,
    headers: HeaderMap,
    Query(q): Query<PullQuery>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, None) {
        return resp;
    }

    let after_seq = q.after_seq.unwrap_or(0);
    let limit = q.limit.unwrap_or(500);

    let result = {
        let store = match state.store.lock() {
            Ok(g) => g,
            Err(e) => return err_resp(StatusCode::INTERNAL_SERVER_ERROR, format!("Lock error: {e}")),
        };
        store.pull_ops(after_seq, limit)
    };

    match result {
        Ok(resp) => Json(resp).into_response(),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

#[derive(Deserialize)]
struct WsQuery {
    token: Option<String>,
}

async fn ws_handler(
    State(state): State<ServerState>,
    headers: HeaderMap,
    Query(q): Query<WsQuery>,
    ws: WebSocketUpgrade,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, q.token.as_deref()) {
        return resp;
    }
    let rx = state.tx.subscribe();
    let store = state.store.clone();
    ws.on_upgrade(move |socket| handle_ws(socket, rx, store))
}

async fn handle_ws(
    mut socket: WebSocket,
    mut rx: broadcast::Receiver<WsNotification>,
    store: Arc<Mutex<ServerOpStore>>,
) {
    let mut ping_interval = tokio::time::interval(std::time::Duration::from_secs(30));
    ping_interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    ping_interval.tick().await; // consume immediate first tick

    loop {
        tokio::select! {
            _ = ping_interval.tick() => {
                if socket.send(Message::Ping(Vec::new().into())).await.is_err() {
                    break;
                }
            }
            msg = rx.recv() => {
                match msg {
                    Ok(notif) => {
                        if let Ok(text) = serde_json::to_string(&notif) {
                            if socket.send(Message::Text(text.into())).await.is_err() {
                                break;
                            }
                        }
                    }
                    Err(broadcast::error::RecvError::Lagged(_)) => {
                        // Notify client to catch up even if broadcast ring buffer lagged
                        let latest_seq = store
                            .lock()
                            .ok()
                            .and_then(|s| s.latest_seq().ok())
                            .unwrap_or(0);
                        let notif = WsNotification {
                            latest_seq,
                            from_device: "server-catchup".to_string(),
                        };
                        if let Ok(text) = serde_json::to_string(&notif) {
                            if socket.send(Message::Text(text.into())).await.is_err() {
                                break;
                            }
                        }
                    }
                    Err(broadcast::error::RecvError::Closed) => break,
                }
            }
            incoming = socket.recv() => {
                match incoming {
                    Some(Ok(Message::Ping(data))) => {
                        if socket.send(Message::Pong(data)).await.is_err() {
                            break;
                        }
                    }
                    Some(Ok(Message::Close(_))) | None => break,
                    Some(Err(_)) => break,
                    _ => {}
                }
            }
        }
    }
}

// ==================== Web UI REST Handlers ====================

async fn web_overview_handler(State(state): State<ServerState>, headers: HeaderMap) -> Response {
    if let Err(resp) = check_auth(&state, &headers, None) {
        return resp;
    }
    let view = match state.view.lock() {
        Ok(g) => g,
        Err(e) => return err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    };
    match view.workspace_overview() {
        Ok(ov) => Json(ov).into_response(),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn web_entity_detail_handler(
    State(state): State<ServerState>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, None) {
        return resp;
    }
    let view = match state.view.lock() {
        Ok(g) => g,
        Err(e) => return err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    };
    match view.get_entity_detail(&id) {
        Ok(detail) => Json(detail).into_response(),
        Err(e) => err_resp(StatusCode::NOT_FOUND, e),
    }
}

async fn web_create_entity_handler(
    State(state): State<ServerState>,
    headers: HeaderMap,
    Json(input): Json<CreateEntityInput>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, None) {
        return resp;
    }
    let created = {
        let view = match state.view.lock() {
            Ok(g) => g,
            Err(e) => return err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
        };
        view.create_entity(input)
    };
    match created {
        Ok(ent) => {
            if let Err(e) = state.flush_web_ops_to_store() {
                return err_resp(StatusCode::INTERNAL_SERVER_ERROR, e);
            }
            Json(ent).into_response()
        }
        Err(e) => err_resp(StatusCode::BAD_REQUEST, e),
    }
}

async fn web_update_entity_handler(
    State(state): State<ServerState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Json(mut input): Json<UpdateEntityInput>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, None) {
        return resp;
    }
    input.id = id;
    let updated = {
        let view = match state.view.lock() {
            Ok(g) => g,
            Err(e) => return err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
        };
        view.update_entity(input)
    };
    match updated {
        Ok(ent) => {
            if let Err(e) = state.flush_web_ops_to_store() {
                return err_resp(StatusCode::INTERNAL_SERVER_ERROR, e);
            }
            Json(ent).into_response()
        }
        Err(e) => err_resp(StatusCode::BAD_REQUEST, e),
    }
}

#[derive(Debug, Deserialize)]
struct RevisionsQuery {
    limit: Option<usize>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RestoreRevisionRequest {
    op_id: String,
    #[serde(default)]
    restore_title: bool,
}

async fn web_list_entity_revisions_handler(
    State(state): State<ServerState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Query(q): Query<RevisionsQuery>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, None) {
        return resp;
    }
    let limit = q.limit.unwrap_or(150);
    let view = match state.view.lock() {
        Ok(g) => g,
        Err(e) => return err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    };
    match view.list_entity_revisions(&id, limit) {
        Ok(revs) => Json(revs).into_response(),
        Err(e) => err_resp(StatusCode::BAD_REQUEST, e),
    }
}

async fn web_restore_entity_revision_handler(
    State(state): State<ServerState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Json(req): Json<RestoreRevisionRequest>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, None) {
        return resp;
    }
    let restored = {
        let view = match state.view.lock() {
            Ok(g) => g,
            Err(e) => return err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
        };
        view.restore_entity_revision(&id, &req.op_id, req.restore_title)
    };
    match restored {
        Ok(ent) => {
            if let Err(e) = state.flush_web_ops_to_store() {
                return err_resp(StatusCode::INTERNAL_SERVER_ERROR, e);
            }
            Json(ent).into_response()
        }
        Err(e) => err_resp(StatusCode::BAD_REQUEST, e),
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ResolveConflictRequest {
    mode: String,
    #[serde(default)]
    branch_op_id: Option<String>,
    #[serde(default)]
    custom_doc_json: Option<serde_json::Value>,
}

async fn web_resolve_entity_conflict_handler(
    State(state): State<ServerState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Json(req): Json<ResolveConflictRequest>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, None) {
        return resp;
    }
    let resolved = {
        let view = match state.view.lock() {
            Ok(g) => g,
            Err(e) => return err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
        };
        view.resolve_entity_conflict(
            &id,
            &req.mode,
            req.branch_op_id.as_deref(),
            req.custom_doc_json,
        )
    };
    match resolved {
        Ok(ent) => {
            if let Err(e) = state.flush_web_ops_to_store() {
                return err_resp(StatusCode::INTERNAL_SERVER_ERROR, e);
            }
            Json(ent).into_response()
        }
        Err(e) => err_resp(StatusCode::BAD_REQUEST, e),
    }
}

async fn web_type_database_handler(
    State(state): State<ServerState>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, None) {
        return resp;
    }
    let view = match state.view.lock() {
        Ok(g) => g,
        Err(e) => return err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    };
    match view.get_type_database_view(&id) {
        Ok(db_view) => Json(db_view).into_response(),
        Err(e) => err_resp(StatusCode::BAD_REQUEST, e),
    }
}

async fn web_toggle_type_handler(
    State(state): State<ServerState>,
    headers: HeaderMap,
    Path((id, type_id)): Path<(String, String)>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, None) {
        return resp;
    }
    let types = {
        let view = match state.view.lock() {
            Ok(g) => g,
            Err(e) => return err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
        };
        view.toggle_entity_type(&id, &type_id)
    };
    match types {
        Ok(t) => {
            if let Err(e) = state.flush_web_ops_to_store() {
                return err_resp(StatusCode::INTERNAL_SERVER_ERROR, e);
            }
            Json(t).into_response()
        }
        Err(e) => err_resp(StatusCode::BAD_REQUEST, e),
    }
}

async fn web_create_predicate_handler(
    State(state): State<ServerState>,
    headers: HeaderMap,
    Json(input): Json<CreatePredicateInput>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, None) {
        return resp;
    }
    let created = {
        let view = match state.view.lock() {
            Ok(g) => g,
            Err(e) => return err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
        };
        view.create_predicate(input)
    };
    match created {
        Ok(p) => {
            if let Err(e) = state.flush_web_ops_to_store() {
                return err_resp(StatusCode::INTERNAL_SERVER_ERROR, e);
            }
            Json(p).into_response()
        }
        Err(e) => err_resp(StatusCode::BAD_REQUEST, e),
    }
}

async fn web_record_fact_handler(
    State(state): State<ServerState>,
    headers: HeaderMap,
    Json(input): Json<RecordFactInput>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, None) {
        return resp;
    }
    let recorded = {
        let view = match state.view.lock() {
            Ok(g) => g,
            Err(e) => return err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
        };
        view.record_fact(input)
    };
    match recorded {
        Ok(fact) => {
            if let Err(e) = state.flush_web_ops_to_store() {
                return err_resp(StatusCode::INTERNAL_SERVER_ERROR, e);
            }
            Json(fact).into_response()
        }
        Err(e) => err_resp(StatusCode::BAD_REQUEST, e),
    }
}

#[derive(Deserialize)]
struct UpdateNoteBody {
    note: Option<String>,
}

async fn web_update_fact_handler(
    State(state): State<ServerState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Json(mut input): Json<UpdateFactInput>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, None) {
        return resp;
    }
    input.fact_id = id;
    let updated = {
        let view = match state.view.lock() {
            Ok(g) => g,
            Err(e) => return err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
        };
        view.update_fact(input)
    };
    match updated {
        Ok(fact) => {
            if let Err(e) = state.flush_web_ops_to_store() {
                return err_resp(StatusCode::INTERNAL_SERVER_ERROR, e);
            }
            Json(fact).into_response()
        }
        Err(e) => err_resp(StatusCode::BAD_REQUEST, e),
    }
}

async fn web_update_fact_note_handler(
    State(state): State<ServerState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Json(body): Json<UpdateNoteBody>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, None) {
        return resp;
    }
    let updated = {
        let view = match state.view.lock() {
            Ok(g) => g,
            Err(e) => return err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
        };
        view.update_fact_note(&id, body.note)
    };
    match updated {
        Ok(fact) => {
            if let Err(e) = state.flush_web_ops_to_store() {
                return err_resp(StatusCode::INTERNAL_SERVER_ERROR, e);
            }
            Json(fact).into_response()
        }
        Err(e) => err_resp(StatusCode::BAD_REQUEST, e),
    }
}

async fn web_retract_fact_handler(
    State(state): State<ServerState>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, None) {
        return resp;
    }
    let res = {
        let view = match state.view.lock() {
            Ok(g) => g,
            Err(e) => return err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
        };
        view.retract_fact(&id)
    };
    match res {
        Ok(()) => {
            if let Err(e) = state.flush_web_ops_to_store() {
                return err_resp(StatusCode::INTERNAL_SERVER_ERROR, e);
            }
            StatusCode::NO_CONTENT.into_response()
        }
        Err(e) => err_resp(StatusCode::BAD_REQUEST, e),
    }
}

#[derive(Deserialize)]
struct TimelineQuery {
    entity_id: Option<String>,
    predicate_id: Option<String>,
    from: Option<String>,
    to: Option<String>,
    q: Option<String>,
    limit: Option<usize>,
}

async fn web_timeline_handler(
    State(state): State<ServerState>,
    headers: HeaderMap,
    Query(q): Query<TimelineQuery>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, None) {
        return resp;
    }
    let view = match state.view.lock() {
        Ok(g) => g,
        Err(e) => return err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    };
    let filter = TimelineFilter {
        entity_id: q.entity_id,
        predicate_id: q.predicate_id,
        from: q.from,
        to: q.to,
        query: q.q,
        limit: Some(q.limit.unwrap_or(120)),
    };
    match view.list_timeline_filtered(filter) {
        Ok(entries) => Json(entries).into_response(),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

#[derive(Deserialize)]
struct SearchQuery {
    q: Option<String>,
    limit: Option<usize>,
    #[serde(rename = "typeId")]
    type_id: Option<String>,
}

async fn web_search_handler(
    State(state): State<ServerState>,
    headers: HeaderMap,
    Query(q): Query<SearchQuery>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, None) {
        return resp;
    }
    let view = match state.view.lock() {
        Ok(g) => g,
        Err(e) => return err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    };
    match view.search_workspace_filtered(
        q.q.as_deref().unwrap_or(""),
        q.limit.unwrap_or(40),
        q.type_id.as_deref(),
    ) {
        Ok(hits) => Json(hits).into_response(),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

#[derive(Deserialize)]
struct ArchiveBody {
    archived: bool,
}

async fn web_archive_entity_handler(
    State(state): State<ServerState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Json(body): Json<ArchiveBody>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, None) {
        return resp;
    }
    let updated = {
        let view = match state.view.lock() {
            Ok(g) => g,
            Err(e) => return err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
        };
        view.set_entity_archived(&id, body.archived)
    };
    match updated {
        Ok(ent) => {
            if let Err(e) = state.flush_web_ops_to_store() {
                return err_resp(StatusCode::INTERNAL_SERVER_ERROR, e);
            }
            Json(ent).into_response()
        }
        Err(e) => err_resp(StatusCode::BAD_REQUEST, e),
    }
}

async fn web_delete_entity_handler(
    State(state): State<ServerState>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, None) {
        return resp;
    }
    let res = {
        let view = match state.view.lock() {
            Ok(g) => g,
            Err(e) => return err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
        };
        view.delete_entity(&id)
    };
    match res {
        Ok(()) => {
            if let Err(e) = state.flush_web_ops_to_store() {
                return err_resp(StatusCode::INTERNAL_SERVER_ERROR, e);
            }
            StatusCode::NO_CONTENT.into_response()
        }
        Err(e) => err_resp(StatusCode::BAD_REQUEST, e),
    }
}

async fn web_list_trash_handler(
    State(state): State<ServerState>,
    headers: HeaderMap,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, None) {
        return resp;
    }
    let view = match state.view.lock() {
        Ok(g) => g,
        Err(e) => return err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    };
    match view.list_trashed_entities() {
        Ok(items) => Json(items).into_response(),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn web_restore_entity_handler(
    State(state): State<ServerState>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, None) {
        return resp;
    }
    let res = {
        let view = match state.view.lock() {
            Ok(g) => g,
            Err(e) => return err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
        };
        view.restore_entity(&id)
    };
    match res {
        Ok(ent) => {
            if let Err(e) = state.flush_web_ops_to_store() {
                return err_resp(StatusCode::INTERNAL_SERVER_ERROR, e);
            }
            Json(ent).into_response()
        }
        Err(e) => err_resp(StatusCode::BAD_REQUEST, e),
    }
}

async fn web_purge_entity_handler(
    State(state): State<ServerState>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, None) {
        return resp;
    }
    let res = {
        let view = match state.view.lock() {
            Ok(g) => g,
            Err(e) => return err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
        };
        view.purge_entity(&id)
    };
    match res {
        Ok(()) => {
            if let Err(e) = state.flush_web_ops_to_store() {
                return err_resp(StatusCode::INTERNAL_SERVER_ERROR, e);
            }
            StatusCode::NO_CONTENT.into_response()
        }
        Err(e) => err_resp(StatusCode::BAD_REQUEST, e),
    }
}

async fn web_empty_trash_handler(
    State(state): State<ServerState>,
    headers: HeaderMap,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, None) {
        return resp;
    }
    let res = {
        let view = match state.view.lock() {
            Ok(g) => g,
            Err(e) => return err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
        };
        view.empty_trash()
    };
    match res {
        Ok(purged) => {
            if let Err(e) = state.flush_web_ops_to_store() {
                return err_resp(StatusCode::INTERNAL_SERVER_ERROR, e);
            }
            Json(serde_json::json!({ "purged": purged })).into_response()
        }
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

#[derive(Deserialize)]
struct ZipRestoreQuery {
    #[serde(default)]
    overwrite: Option<bool>,
}

async fn web_preview_zip_restore_handler(
    State(state): State<ServerState>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, None) {
        return resp;
    }
    let view_arc = state.view.clone();
    let raw = body.to_vec();
    let res = tokio::task::spawn_blocking(move || {
        let view = view_arc
            .lock()
            .map_err(|e| format!("DB lock error: {e}"))?;
        view.preview_workspace_zip_bytes(&raw)
            .map_err(|e| e.to_string())
    })
    .await;
    match res {
        Ok(Ok(preview)) => Json(preview).into_response(),
        Ok(Err(e)) => err_resp(StatusCode::BAD_REQUEST, e),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, format!("Worker error: {e}")),
    }
}

async fn web_import_zip_restore_handler(
    State(state): State<ServerState>,
    headers: HeaderMap,
    Query(q): Query<ZipRestoreQuery>,
    body: Bytes,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, None) {
        return resp;
    }
    let overwrite = q.overwrite.unwrap_or(false);
    let view_arc = state.view.clone();
    let raw = body.to_vec();
    let res = tokio::task::spawn_blocking(move || {
        let view = view_arc
            .lock()
            .map_err(|e| format!("DB lock error: {e}"))?;
        view.import_workspace_zip_bytes(&raw, overwrite)
            .map_err(|e| e.to_string())
    })
    .await;
    match res {
        Ok(Ok(summary)) => {
            if let Err(e) = state.flush_web_ops_to_store() {
                return err_resp(StatusCode::INTERNAL_SERVER_ERROR, e);
            }
            Json(summary).into_response()
        }
        Ok(Err(e)) => err_resp(StatusCode::BAD_REQUEST, e),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, format!("Worker error: {e}")),
    }
}

// ==================== Home Assistant / Webhook Fact Ingest ====================

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct IngestFactRequest {
    /// Entity UUID or case-insensitive title (e.g. "Stromzähler").
    entity: String,
    /// Predicate UUID, slug, or case-insensitive title (e.g. "zaehlerstand" or "Zählerstand").
    predicate: String,
    /// Value to record (number, string, boolean, or entity UUID/title for entity_ref).
    value: serde_json::Value,
    /// Optional ISO-8601 timestamp or YYYY-MM-DD (defaults to current UTC time).
    #[serde(default)]
    observed_at: Option<String>,
    /// Optional note attached to the fact.
    #[serde(default)]
    note: Option<String>,
    /// Optional source tag stored in meta_json (defaults to "webhook").
    #[serde(default)]
    source: Option<String>,
    /// If true and entity is not found, create a new object with that title.
    #[serde(default)]
    create_entity_if_missing: Option<bool>,
    /// Optional type title or UUID when auto-creating a missing entity.
    #[serde(default)]
    entity_type: Option<String>,
    /// Optional emoji icon when auto-creating a missing entity.
    #[serde(default)]
    entity_icon: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct IngestFactBatchRequest {
    facts: Vec<IngestFactRequest>,
}

fn parse_flexible_f64(v: &serde_json::Value) -> Option<f64> {
    if let Some(n) = v.as_f64() {
        return n.is_finite().then_some(n);
    }
    if let Some(s) = v.as_str() {
        let trimmed = s.trim();
        if trimmed.is_empty() {
            return None;
        }
        // Handle German decimal comma ("6148,5") as well as standard dot ("6148.5")
        let normalized = if trimmed.contains(',') && !trimmed.contains('.') {
            trimmed.replace(',', ".")
        } else if trimmed.contains('.') && trimmed.contains(',') {
            trimmed.replace('.', "").replace(',', ".")
        } else {
            trimmed.to_string()
        };
        if let Ok(n) = normalized.parse::<f64>() {
            return n.is_finite().then_some(n);
        }
    }
    None
}

fn parse_flexible_bool(v: &serde_json::Value) -> Option<bool> {
    if let Some(b) = v.as_bool() {
        return Some(b);
    }
    if let Some(n) = v.as_i64() {
        return Some(n != 0);
    }
    if let Some(s) = v.as_str() {
        match s.trim().to_lowercase().as_str() {
            "true" | "1" | "yes" | "ja" | "on" => return Some(true),
            "false" | "0" | "no" | "nein" | "off" => return Some(false),
            _ => {}
        }
    }
    None
}

fn ingest_single_fact(
    view: &SeshatDb,
    req: IngestFactRequest,
) -> Result<serde_json::Value, String> {
    let entity_q = req.entity.trim();
    if entity_q.is_empty() {
        return Err("Feld 'entity' darf nicht leer sein.".into());
    }
    let pred_q = req.predicate.trim();
    if pred_q.is_empty() {
        return Err("Feld 'predicate' darf nicht leer sein.".into());
    }

    // 1. Resolve entity (by ID, then case-insensitive title, optionally auto-create)
    let entity = if let Ok(e) = view.get_entity(entity_q) {
        e
    } else if let Ok(Some((id, _, _))) = view.find_entity_by_title_ci(entity_q) {
        view.get_entity(&id).map_err(|e| e.to_string())?
    } else if req.create_entity_if_missing.unwrap_or(false) {
        let type_ids = req.entity_type.as_deref().and_then(|tq| {
            let tq_lower = tq.trim().to_lowercase();
            let types = view.list_type_badges().ok()?;
            types
                .into_iter()
                .find(|t| t.id == tq.trim() || t.title.to_lowercase() == tq_lower)
                .map(|t| vec![t.id])
        });
        view.create_entity(CreateEntityInput {
            kind: seshat_core::models::EntityKind::Object,
            title: entity_q.to_string(),
            icon: req.entity_icon.clone(),
            color: None,
            type_ids,
            doc_json: None,
        })
        .map_err(|e| e.to_string())?
    } else {
        return Err(format!("Objekt '{entity_q}' nicht gefunden."));
    };

    // 2. Resolve predicate (by ID, slug, or case-insensitive title)
    let preds = view.list_predicates().map_err(|e| e.to_string())?;
    let pred_lower = pred_q.to_lowercase();
    let pred = preds
        .into_iter()
        .find(|p| {
            p.id == pred_q
                || p.slug.to_lowercase() == pred_lower
                || p.title.to_lowercase() == pred_lower
        })
        .ok_or_else(|| format!("Eigenschaft '{pred_q}' nicht gefunden."))?;

    // 3. Map flexible JSON value onto typed fact column
    let mut value_number = None;
    let mut value_text = None;
    let mut value_bool = None;
    let mut value_entity_id = None;

    match pred.value_type {
        seshat_core::models::ValueType::Number | seshat_core::models::ValueType::Rating => {
            value_number = Some(
                parse_flexible_f64(&req.value)
                    .ok_or_else(|| format!("Ungültiger Zahlenwert für '{}': {}", pred.title, req.value))?,
            );
        }
        seshat_core::models::ValueType::Boolean => {
            value_bool = Some(
                parse_flexible_bool(&req.value)
                    .ok_or_else(|| format!("Ungültiger Wahrheitswert für '{}': {}", pred.title, req.value))?,
            );
        }
        seshat_core::models::ValueType::EntityRef => {
            let ref_q = req
                .value
                .as_str()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| format!("Entity-Verweis für '{}' muss ein String sein.", pred.title))?;
            if view.get_entity(ref_q).is_ok() {
                value_entity_id = Some(ref_q.to_string());
            } else if let Ok(Some((id, _, _))) = view.find_entity_by_title_ci(ref_q) {
                value_entity_id = Some(id);
            } else {
                return Err(format!("Ziel-Objekt '{ref_q}' für '{}' nicht gefunden.", pred.title));
            }
        }
        _ => {
            value_text = Some(match &req.value {
                serde_json::Value::String(s) => s.clone(),
                serde_json::Value::Null => String::new(),
                other => other.to_string(),
            });
        }
    }

    let source_tag = req
        .source
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("webhook");

    let fact = view
        .record_fact(RecordFactInput {
            subject_id: entity.id.clone(),
            predicate_id: pred.id.clone(),
            value_number,
            value_text,
            value_bool,
            value_entity_id,
            observed_at: req.observed_at.filter(|s| !s.trim().is_empty()),
            note: req.note.filter(|s| !s.trim().is_empty()),
            meta_json: Some(serde_json::json!({ "source": source_tag })),
            supersedes_fact_id: None,
        })
        .map_err(|e| e.to_string())?;

    Ok(serde_json::json!({
        "ok": true,
        "factId": fact.id,
        "entityId": entity.id,
        "entityTitle": entity.title,
        "predicateId": pred.id,
        "predicateTitle": pred.title,
        "observedAt": fact.observed_at,
    }))
}

async fn webhook_ingest_fact_handler(
    State(state): State<ServerState>,
    headers: HeaderMap,
    Query(q): Query<WsQuery>,
    Json(req): Json<IngestFactRequest>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, q.token.as_deref()) {
        return resp;
    }
    let res = {
        let view = match state.view.lock() {
            Ok(g) => g,
            Err(e) => return err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
        };
        ingest_single_fact(&view, req)
    };
    match res {
        Ok(payload) => {
            if let Err(e) = state.flush_web_ops_to_store() {
                return err_resp(StatusCode::INTERNAL_SERVER_ERROR, e);
            }
            (StatusCode::CREATED, Json(payload)).into_response()
        }
        Err(e) => err_resp(StatusCode::BAD_REQUEST, e),
    }
}

async fn webhook_ingest_facts_batch_handler(
    State(state): State<ServerState>,
    headers: HeaderMap,
    Query(q): Query<WsQuery>,
    Json(batch): Json<IngestFactBatchRequest>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, q.token.as_deref()) {
        return resp;
    }
    let (ingested, errors) = {
        let view = match state.view.lock() {
            Ok(g) => g,
            Err(e) => return err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
        };
        let mut ok_list = Vec::new();
        let mut err_list = Vec::new();
        for (idx, item) in batch.facts.into_iter().enumerate() {
            match ingest_single_fact(&view, item) {
                Ok(v) => ok_list.push(v),
                Err(e) => err_list.push(serde_json::json!({ "index": idx, "error": e })),
            }
        }
        (ok_list, err_list)
    };
    if !ingested.is_empty() {
        if let Err(e) = state.flush_web_ops_to_store() {
            return err_resp(StatusCode::INTERNAL_SERVER_ERROR, e);
        }
    }
    Json(serde_json::json!({
        "ingestedCount": ingested.len(),
        "errorCount": errors.len(),
        "ingested": ingested,
        "errors": errors,
    }))
    .into_response()
}

async fn web_update_predicate_handler(
    State(state): State<ServerState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Json(mut input): Json<UpdatePredicateInput>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, None) {
        return resp;
    }
    input.id = id;
    let updated = {
        let view = match state.view.lock() {
            Ok(g) => g,
            Err(e) => return err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
        };
        view.update_predicate(input)
    };
    match updated {
        Ok(pred) => {
            if let Err(e) = state.flush_web_ops_to_store() {
                return err_resp(StatusCode::INTERNAL_SERVER_ERROR, e);
            }
            Json(pred).into_response()
        }
        Err(e) => err_resp(StatusCode::BAD_REQUEST, e),
    }
}

async fn web_add_attachment_handler(
    State(state): State<ServerState>,
    headers: HeaderMap,
    Path(entity_id): Path<String>,
    Json(mut input): Json<AddAttachmentInput>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, None) {
        return resp;
    }
    input.entity_id = entity_id;
    let created = {
        let view = match state.view.lock() {
            Ok(g) => g,
            Err(e) => return err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
        };
        view.add_attachment(input)
    };
    match created {
        Ok(meta) => {
            if let Err(e) = state.flush_web_ops_to_store() {
                return err_resp(StatusCode::INTERNAL_SERVER_ERROR, e);
            }
            Json(meta).into_response()
        }
        Err(e) => err_resp(StatusCode::BAD_REQUEST, e),
    }
}

async fn web_get_attachment_raw_handler(
    State(state): State<ServerState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Query(q): Query<WsQuery>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, q.token.as_deref()) {
        return resp;
    }
    let res = {
        let view = match state.view.lock() {
            Ok(g) => g,
            Err(e) => return err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
        };
        view.get_attachment_bytes(&id)
    };
    match res {
        Ok((meta, bytes)) => {
            let safe_name = meta.filename.replace(['"', '\r', '\n'], "_");
            (
                StatusCode::OK,
                [
                    (header::CONTENT_TYPE, meta.mime_type),
                    (
                        header::CONTENT_DISPOSITION,
                        format!("inline; filename=\"{safe_name}\""),
                    ),
                    (header::CACHE_CONTROL, "private, max-age=3600".to_string()),
                ],
                bytes,
            )
                .into_response()
        }
        Err(e) => err_resp(StatusCode::NOT_FOUND, e),
    }
}

async fn web_get_attachment_data_handler(
    State(state): State<ServerState>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, None) {
        return resp;
    }
    let view = match state.view.lock() {
        Ok(g) => g,
        Err(e) => return err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    };
    match view.get_attachment_data(&id) {
        Ok(data) => Json(data).into_response(),
        Err(e) => err_resp(StatusCode::NOT_FOUND, e),
    }
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct OcrAttachmentRequest {
    #[serde(default)]
    force_ai: bool,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct OcrAttachmentResponse {
    attachment: seshat_core::models::AttachmentMeta,
    text: String,
    method: String,
}

async fn web_ocr_attachment_handler(
    State(state): State<ServerState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    body: Option<Json<OcrAttachmentRequest>>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, None) {
        return resp;
    }
    let req = body.map(|Json(v)| v).unwrap_or_default();
    let (meta, bytes) = {
        let view = match state.view.lock() {
            Ok(g) => g,
            Err(e) => return err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
        };
        match view.get_attachment_bytes(&id) {
            Ok(pair) => pair,
            Err(e) => return err_resp(StatusCode::NOT_FOUND, e),
        }
    };

    // 1. Try fast zero-cost local PDF/text extraction or offline Tesseract image OCR first,
    //    unless AI-OCR is explicitly forced (e.g. "Mit KI-OCR verfeinern" for handwriting/complex layouts).
    let mut method = "pdf-local".to_string();
    let mut tesseract_ran_empty = false;
    let extracted_text = if !req.force_ai {
        if let Some(local_txt) =
            seshat_core::pdf_text::extract_attachment_text(&meta.filename, &meta.mime_type, &bytes)
        {
            if local_txt.chars().count() >= 20 {
                Some(local_txt)
            } else {
                None
            }
        } else if seshat_core::ocr::is_ocr_image(&meta.mime_type, &meta.filename) {
            let bytes_clone = bytes.clone();
            let mime_clone = meta.mime_type.clone();
            let name_clone = meta.filename.clone();
            let ocr_res = tokio::time::timeout(
                std::time::Duration::from_secs(30),
                tokio::task::spawn_blocking(move || {
                    seshat_core::ocr::tesseract_ocr_image_bytes(&bytes_clone, &mime_clone, &name_clone)
                }),
            )
            .await;

            match ocr_res {
                Ok(Ok(Ok(seshat_core::ocr::LocalOcrOutcome::Text(txt)))) => {
                    method = "tesseract-local".to_string();
                    Some(txt)
                }
                Ok(Ok(Ok(seshat_core::ocr::LocalOcrOutcome::NoTextFound))) => {
                    tesseract_ran_empty = true;
                    None
                }
                Ok(Ok(Ok(seshat_core::ocr::LocalOcrOutcome::Unavailable))) => None,
                Ok(Ok(Err(e))) => {
                    tracing::warn!("Local Tesseract OCR error on {}: {e}", meta.filename);
                    None
                }
                Ok(Err(e)) => {
                    tracing::warn!("Tesseract join error: {e}");
                    None
                }
                Err(_) => {
                    tracing::warn!("Local Tesseract OCR timed out on {}", meta.filename);
                    None
                }
            }
        } else {
            None
        }
    } else {
        None
    };

    let final_text = match extracted_text {
        Some(t) => t,
        None => {
            let entity_is_sensitive = state
                .view
                .lock()
                .ok()
                .and_then(|v| v.is_entity_sensitive(&meta.entity_id).ok())
                .unwrap_or(false);
            let cfg = if entity_is_sensitive {
                let Some(scfg) = assistant::AssistantConfig::resolve_sensitive_from_state(&state)
                else {
                    let msg = if tesseract_ran_empty {
                        "Kein gedruckter Text im Bild erkannt (lokales Tesseract). Da das Objekt als „Sensible Daten“ markiert ist, ist Cloud-KI-OCR gesperrt."
                    } else {
                        "Dieses Objekt ist als „Sensible Daten“ markiert. KI-OCR über das Standard-Modell ist gesperrt — bitte konfiguriere ein lokales Sensible-Daten-Modell."
                    };
                    return err_resp(StatusCode::FORBIDDEN, msg);
                };
                scfg
            } else {
                let Some(cfg) = assistant::AssistantConfig::resolve_from_state(&state) else {
                    let msg = if tesseract_ran_empty {
                        "Kein lesbarer Text im Bild erkannt (Tesseract)."
                    } else {
                        "KI-Assistent ist nicht konfiguriert (Einstellungen → KI-Assistent), daher ist KI-OCR aktuell nicht verfügbar."
                    };
                    return err_resp(StatusCode::SERVICE_UNAVAILABLE, msg);
                };
                cfg
            };
            let b64 = seshat_core::util::base64_encode(&bytes);
            method = format!("ai-ocr:{}", cfg.provider_id);
            match assistant::ocr_attachment_bytes(&cfg, &meta.filename, &meta.mime_type, &b64).await
            {
                Ok(t) => t,
                Err(e) => {
                    if tesseract_ran_empty && !req.force_ai {
                        return err_resp(
                            StatusCode::BAD_GATEWAY,
                            format!("Kein gedruckter Text erkannt (Tesseract) und KI-OCR-Fallback fehlgeschlagen: {e}"),
                        );
                    }
                    return err_resp(StatusCode::BAD_GATEWAY, e);
                }
            }
        }
    };

    let updated = {
        let view = match state.view.lock() {
            Ok(g) => g,
            Err(e) => return err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
        };
        view.update_attachment_text(&id, Some(final_text.clone()))
    };

    match updated {
        Ok(updated_meta) => {
            if let Err(e) = state.flush_web_ops_to_store() {
                return err_resp(StatusCode::INTERNAL_SERVER_ERROR, e);
            }
            Json(OcrAttachmentResponse {
                attachment: updated_meta,
                text: final_text,
                method,
            })
            .into_response()
        }
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct TranslateTextRequest {
    text: String,
    #[serde(default)]
    source_lang: Option<String>,
    target_lang: String,
    #[serde(default)]
    entity_id: Option<String>,
    #[serde(default)]
    context_hint: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct TranslateTextResponse {
    translated_text: String,
    target_lang: String,
    source_lang: Option<String>,
    provider: String,
    model: String,
    sensitive_mode: bool,
}

async fn web_translate_handler(
    State(state): State<ServerState>,
    headers: HeaderMap,
    Json(req): Json<TranslateTextRequest>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, None) {
        return resp;
    }

    let trimmed = req.text.trim();
    if trimmed.is_empty() {
        return err_resp(StatusCode::BAD_REQUEST, "Kein Text zum Übersetzen vorhanden.");
    }
    if trimmed.chars().count() > 80_000 {
        return err_resp(
            StatusCode::PAYLOAD_TOO_LARGE,
            "Der Text ist für eine einzelne Übersetzung zu lang (max. 80.000 Zeichen).",
        );
    }
    let target = req.target_lang.trim();
    if target.is_empty() {
        return err_resp(StatusCode::BAD_REQUEST, "Zielsprache fehlt.");
    }

    let entity_is_sensitive = req
        .entity_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .and_then(|eid| {
            state
                .view
                .lock()
                .ok()
                .and_then(|v| v.is_entity_sensitive(eid).ok())
        })
        .unwrap_or(false);

    let cfg = if entity_is_sensitive {
        let Some(scfg) = assistant::AssistantConfig::resolve_sensitive_from_state(&state) else {
            return err_resp(
                StatusCode::FORBIDDEN,
                "Dieses Objekt ist als „Sensible Daten“ markiert. Cloud-Übersetzung ist gesperrt — bitte konfiguriere ein lokales Modell unter Einstellungen → KI-Assistent.",
            );
        };
        scfg
    } else {
        let Some(cfg) = assistant::AssistantConfig::resolve_from_state(&state) else {
            return err_resp(
                StatusCode::SERVICE_UNAVAILABLE,
                "KI-Assistent ist nicht konfiguriert (Einstellungen → KI-Assistent). Bitte dort einen Provider (z. B. Gemini, OpenAI oder lokales Ollama) hinterlegen.",
            );
        };
        cfg
    };

    match assistant::translate_text(
        &cfg,
        trimmed,
        req.source_lang.as_deref(),
        target,
        req.context_hint.as_deref(),
    )
    .await
    {
        Ok(translated_text) => Json(TranslateTextResponse {
            translated_text,
            target_lang: target.to_string(),
            source_lang: req
                .source_lang
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty()),
            provider: cfg.provider_id,
            model: cfg.model,
            sensitive_mode: entity_is_sensitive,
        })
        .into_response(),
        Err(e) => err_resp(StatusCode::BAD_GATEWAY, e),
    }
}

#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct TranscribeAttachmentRequest {
    #[serde(default)]
    force_cloud: bool,
}

async fn web_transcribe_attachment_handler(
    State(state): State<ServerState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    body: Option<Json<TranscribeAttachmentRequest>>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, None) {
        return resp;
    }
    let req = body.map(|Json(v)| v).unwrap_or_default();
    let (meta, bytes) = {
        let view = match state.view.lock() {
            Ok(g) => g,
            Err(e) => return err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
        };
        match view.get_attachment_bytes(&id) {
            Ok(pair) => pair,
            Err(e) => return err_resp(StatusCode::NOT_FOUND, e),
        }
    };

    if !seshat_core::transcribe::is_audio_attachment(&meta.mime_type, &meta.filename) {
        return err_resp(
            StatusCode::BAD_REQUEST,
            format!("Anhang „{}“ ({}) ist keine Audiodatei.", meta.filename, meta.mime_type),
        );
    }

    let entity_is_sensitive = state
        .view
        .lock()
        .ok()
        .and_then(|v| v.is_entity_sensitive(&meta.entity_id).ok())
        .unwrap_or(false);

    let stored = state
        .settings
        .lock()
        .map(|g| g.clone())
        .unwrap_or_default();
    let tr_cfg = transcribe::TranscriptionConfig::resolve(&stored);

    let mut method = String::new();
    let mut transcript: Option<String> = None;

    // 1. Prefer configured local Whisper HTTP server (also allowed for sensitive entities!)
    if !req.force_cloud && tr_cfg.whisper_endpoint().is_some() {
        match transcribe::transcribe_via_whisper_http(&tr_cfg, &meta.filename, &meta.mime_type, &bytes).await {
            Ok(txt) => {
                method = format!("whisper:{}", tr_cfg.whisper_model);
                transcript = Some(txt);
            }
            Err(e) => {
                if entity_is_sensitive || !tr_cfg.allow_cloud_fallback {
                    return err_resp(StatusCode::BAD_GATEWAY, e);
                }
                tracing::warn!("Whisper HTTP transcription failed, attempting fallback: {e}");
            }
        }
    }

    // 2. Try local `whisper` CLI if installed
    if transcript.is_none() && !req.force_cloud {
        let b_clone = bytes.clone();
        let m_clone = meta.mime_type.clone();
        let n_clone = meta.filename.clone();
        let lang_clone = if tr_cfg.language.trim().is_empty() || tr_cfg.language == "auto" {
            None
        } else {
            Some(tr_cfg.language.clone())
        };
        if let Ok(Ok(Ok(seshat_core::transcribe::LocalTranscribeOutcome::Text(txt)))) =
            tokio::time::timeout(
                std::time::Duration::from_secs(180),
                tokio::task::spawn_blocking(move || {
                    seshat_core::transcribe::local_whisper_cli_bytes(
                        &b_clone,
                        &m_clone,
                        &n_clone,
                        lang_clone.as_deref(),
                    )
                }),
            )
            .await
        {
            method = "whisper-cli".to_string();
            transcript = Some(txt);
        }
    }

    // 3. Optional Gemini Multimodal fallback — STRICTLY blocked for sensitive entities!
    let final_text = match transcript {
        Some(t) => t,
        None => {
            if entity_is_sensitive {
                return err_resp(
                    StatusCode::FORBIDDEN,
                    "Dieses Objekt ist als „Sensible Daten“ markiert. Cloud-Transkription ist gesperrt — bitte konfiguriere unter Einstellungen → Audio (Whisper) einen lokalen Whisper-Server.",
                );
            }
            if !tr_cfg.allow_cloud_fallback && !req.force_cloud {
                return err_resp(
                    StatusCode::SERVICE_UNAVAILABLE,
                    "Kein lokaler Whisper-Server konfiguriert und Cloud-Fallback ist deaktiviert (Einstellungen → Audio (Whisper)).",
                );
            }
            let Some(ai_cfg) = assistant::AssistantConfig::resolve(&stored) else {
                return err_resp(
                    StatusCode::SERVICE_UNAVAILABLE,
                    "Kein Whisper-Server und kein Gemini-API-Key konfiguriert (Einstellungen → Audio (Whisper) oder KI-Assistent).",
                );
            };
            method = format!("gemini-audio:{}", ai_cfg.model);
            match transcribe::transcribe_via_gemini(
                &ai_cfg,
                &meta.filename,
                &meta.mime_type,
                &bytes,
                &tr_cfg.language,
            )
            .await
            {
                Ok(t) => t,
                Err(e) => return err_resp(StatusCode::BAD_GATEWAY, e),
            }
        }
    };

    let updated = {
        let view = match state.view.lock() {
            Ok(g) => g,
            Err(e) => return err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
        };
        view.update_attachment_text(&id, Some(final_text.clone()))
    };

    match updated {
        Ok(updated_meta) => {
            if let Err(e) = state.flush_web_ops_to_store() {
                return err_resp(StatusCode::INTERNAL_SERVER_ERROR, e);
            }
            Json(OcrAttachmentResponse {
                attachment: updated_meta,
                text: final_text,
                method,
            })
            .into_response()
        }
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn web_delete_attachment_handler(
    State(state): State<ServerState>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, None) {
        return resp;
    }
    let res = {
        let view = match state.view.lock() {
            Ok(g) => g,
            Err(e) => return err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
        };
        view.delete_attachment(&id)
    };
    match res {
        Ok(()) => {
            if let Err(e) = state.flush_web_ops_to_store() {
                return err_resp(StatusCode::INTERNAL_SERVER_ERROR, e);
            }
            StatusCode::NO_CONTENT.into_response()
        }
        Err(e) => err_resp(StatusCode::BAD_REQUEST, e),
    }
}

async fn web_export_json_handler(
    State(state): State<ServerState>,
    headers: HeaderMap,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, None) {
        return resp;
    }
    let view = match state.view.lock() {
        Ok(g) => g,
        Err(e) => return err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    };
    match view.export_workspace_json() {
        Ok(json_str) => (
            StatusCode::OK,
            [
                (header::CONTENT_TYPE, "application/json; charset=utf-8"),
                (
                    header::CONTENT_DISPOSITION,
                    "attachment; filename=\"seshat-workspace.json\"",
                ),
            ],
            json_str,
        )
            .into_response(),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn web_export_zip_handler(
    State(state): State<ServerState>,
    headers: HeaderMap,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, None) {
        return resp;
    }
    let view_arc = state.view.clone();
    let today = chrono::Utc::now().format("%Y-%m-%d").to_string();
    let unique = format!(
        "seshat-export-{}-{}.zip",
        std::process::id(),
        chrono::Utc::now().timestamp_nanos_opt().unwrap_or(0)
    );
    let tmp_path = std::env::temp_dir().join(unique);
    let tmp_for_build = tmp_path.clone();

    let build_res = tokio::task::spawn_blocking(move || {
        let view = view_arc
            .lock()
            .map_err(|e| format!("DB lock error: {e}"))?;
        view.export_workspace_zip_to_path(&tmp_for_build)
            .map_err(|e| e.to_string())
    })
    .await;

    let summary = match build_res {
        Ok(Ok(s)) => s,
        Ok(Err(e)) => {
            let _ = std::fs::remove_file(&tmp_path);
            return err_resp(StatusCode::INTERNAL_SERVER_ERROR, e);
        }
        Err(e) => {
            let _ = std::fs::remove_file(&tmp_path);
            return err_resp(StatusCode::INTERNAL_SERVER_ERROR, format!("Worker error: {e}"));
        }
    };

    let bytes = match tokio::fs::read(&tmp_path).await {
        Ok(b) => {
            let _ = tokio::fs::remove_file(&tmp_path).await;
            b
        }
        Err(e) => {
            let _ = tokio::fs::remove_file(&tmp_path).await;
            return err_resp(StatusCode::INTERNAL_SERVER_ERROR, e);
        }
    };

    let disposition = format!("attachment; filename=\"seshat-vollbackup-{today}.zip\"");
    let mut resp = (StatusCode::OK, bytes).into_response();
    let hdrs = resp.headers_mut();
    hdrs.insert(header::CONTENT_TYPE, HeaderValue::from_static("application/zip"));
    hdrs.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    if let Ok(val) = HeaderValue::from_str(&disposition) {
        hdrs.insert(header::CONTENT_DISPOSITION, val);
    }
    if let Ok(val) = HeaderValue::from_str(&summary.attachment_count.to_string()) {
        hdrs.insert("x-seshat-attachments", val);
    }
    if let Ok(val) = HeaderValue::from_str(&summary.entity_count.to_string()) {
        hdrs.insert("x-seshat-entities", val);
    }
    if let Ok(val) = HeaderValue::from_str(&summary.fact_count.to_string()) {
        hdrs.insert("x-seshat-facts", val);
    }
    resp
}

async fn web_export_markdown_handler(
    State(state): State<ServerState>,
    headers: HeaderMap,
    Path(entity_id): Path<String>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, None) {
        return resp;
    }
    let view = match state.view.lock() {
        Ok(g) => g,
        Err(e) => return err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    };
    match view.export_entity_markdown(&entity_id) {
        Ok(md) => (
            StatusCode::OK,
            [(header::CONTENT_TYPE, "text/markdown; charset=utf-8")],
            md,
        )
            .into_response(),
        Err(e) => err_resp(StatusCode::NOT_FOUND, e),
    }
}

#[derive(Deserialize)]
struct CsvExportQuery {
    entity_id: Option<String>,
    predicate_id: Option<String>,
}

async fn web_export_csv_handler(
    State(state): State<ServerState>,
    headers: HeaderMap,
    Query(q): Query<CsvExportQuery>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, None) {
        return resp;
    }
    let view = match state.view.lock() {
        Ok(g) => g,
        Err(e) => return err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    };
    match view.export_facts_csv(q.entity_id.as_deref(), q.predicate_id.as_deref()) {
        Ok(csv) => (
            StatusCode::OK,
            [(header::CONTENT_TYPE, "text/csv; charset=utf-8")],
            csv,
        )
            .into_response(),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn web_archive_order_handler(
    State(state): State<ServerState>,
    headers: HeaderMap,
    Json(req): Json<archive::ArchiveOrderRequest>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, None) {
        return resp;
    }
    if req.html_content.trim().is_empty() {
        return err_resp(StatusCode::BAD_REQUEST, "htmlContent darf nicht leer sein");
    }

    let parsed = archive::parse_order_input(&req.html_content, req.page_url.as_deref());
    let (images, warnings) = if req.download_images {
        archive::download_order_images(&parsed.image_urls).await
    } else {
        (Vec::new(), Vec::new())
    };

    let result = {
        let view = match state.view.lock() {
            Ok(g) => g,
            Err(e) => return err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
        };
        archive::save_order_to_seshat(&view, &parsed, &images, warnings)
    };

    match result {
        Ok(resp) => {
            if let Err(e) = state.flush_web_ops_to_store() {
                tracing::error!("flush_web_ops_to_store after archive failed: {e}");
            }
            (StatusCode::OK, Json(resp)).into_response()
        }
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn web_clip_page_handler(
    State(state): State<ServerState>,
    headers: HeaderMap,
    Json(mut req): Json<archive::ClipPageRequest>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, None) {
        return resp;
    }
    if req.url.trim().is_empty() {
        return err_resp(StatusCode::BAD_REQUEST, "url darf nicht leer sein");
    }

    let has_html = req
        .content_html
        .as_deref()
        .is_some_and(|s| !s.trim().is_empty());
    let has_text = req
        .content_text
        .as_deref()
        .is_some_and(|s| !s.trim().is_empty());

    let mut fetch_warnings = Vec::new();
    if !has_html && !has_text {
        match archive::fetch_web_page_for_clip(&req.url).await {
            Ok(fetched) => {
                if req.title.as_deref().map(str::trim).unwrap_or("").is_empty() {
                    req.title = fetched.title;
                }
                if req.author.as_deref().map(str::trim).unwrap_or("").is_empty() {
                    req.author = fetched.author;
                }
                if req.site_name.as_deref().map(str::trim).unwrap_or("").is_empty() {
                    req.site_name = fetched.site_name;
                }
                if req.excerpt.as_deref().map(str::trim).unwrap_or("").is_empty() {
                    req.excerpt = fetched.excerpt;
                }
                req.content_html = fetched.content_html;
                req.content_text = fetched.content_text;
                if req.image_urls.is_empty() && req.download_images {
                    req.image_urls = fetched.image_urls;
                }
                if !fetched.final_url.is_empty() {
                    req.url = fetched.final_url;
                }
            }
            Err(e) => {
                fetch_warnings.push(format!("Automatischer Abruf fehlgeschlagen: {e}"));
            }
        }
    }

    let html_for_parse = req.content_html.clone();
    let text_for_parse = req.content_text.clone();
    let parse_handle = tokio::task::spawn_blocking(move || {
        archive::build_clip_content_blocks(html_for_parse.as_deref(), text_for_parse.as_deref())
    });

    let (images, mut warnings) = if req.download_images && !req.image_urls.is_empty() {
        archive::download_order_images(&req.image_urls).await
    } else {
        (Vec::new(), Vec::new())
    };
    warnings.extend(fetch_warnings);
    let preparsed_blocks = parse_handle.await.ok();

    let result = {
        let view = match state.view.lock() {
            Ok(g) => g,
            Err(e) => return err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
        };
        archive::save_clipped_page_to_seshat_with_blocks(
            &view,
            &req,
            &images,
            warnings,
            preparsed_blocks,
        )
    };

    match result {
        Ok(resp) => {
            if let Err(e) = state.flush_web_ops_to_store() {
                tracing::error!("flush_web_ops_to_store after clip-page failed: {e}");
            }
            (StatusCode::OK, Json(resp)).into_response()
        }
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn web_parcels_orders_handler(
    State(state): State<ServerState>,
    headers: HeaderMap,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, None) {
        return resp;
    }
    let view = match state.view.lock() {
        Ok(g) => g,
        Err(e) => return err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    };
    match parcels::list_order_index(&view) {
        Ok(resp) => (StatusCode::OK, Json(resp)).into_response(),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn web_parcels_list_handler(
    State(state): State<ServerState>,
    headers: HeaderMap,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, None) {
        return resp;
    }
    let view = match state.view.lock() {
        Ok(g) => g,
        Err(e) => return err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    };
    match parcels::list_parcels(&view) {
        Ok(resp) => (StatusCode::OK, Json(resp)).into_response(),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn web_parcels_item_handler(
    State(state): State<ServerState>,
    headers: HeaderMap,
    Json(req): Json<parcels::UpsertMailItemRequest>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, None) {
        return resp;
    }
    let result = {
        let view = match state.view.lock() {
            Ok(g) => g,
            Err(e) => return err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
        };
        parcels::upsert_mail_item(&view, &req)
    };
    match result {
        Ok(resp) => {
            if let Err(e) = state.flush_web_ops_to_store() {
                tracing::error!("flush_web_ops_to_store after mail item failed: {e}");
            }
            (StatusCode::OK, Json(resp)).into_response()
        }
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn web_parcels_upsert_handler(
    State(state): State<ServerState>,
    headers: HeaderMap,
    Json(req): Json<parcels::UpsertParcelRequest>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, None) {
        return resp;
    }
    let result = {
        let view = match state.view.lock() {
            Ok(g) => g,
            Err(e) => return err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
        };
        parcels::upsert_parcel(&view, &req)
    };
    match result {
        Ok(resp) => {
            if let Err(e) = state.flush_web_ops_to_store() {
                tracing::error!("flush_web_ops_to_store after parcel upsert failed: {e}");
            }
            (StatusCode::OK, Json(resp)).into_response()
        }
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

#[derive(Deserialize)]
struct JournalCheckboxesQuery {
    year: Option<i32>,
    month: Option<u32>,
}

#[derive(Deserialize)]
struct JournalNotesQuery {
    from: Option<String>,
    to: Option<String>,
}

async fn web_journal_notes_handler(
    State(state): State<ServerState>,
    headers: HeaderMap,
    Query(q): Query<JournalNotesQuery>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, None) {
        return resp;
    }
    let view = match state.view.lock() {
        Ok(g) => g,
        Err(e) => return err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    };
    match view.list_journal_notes(q.from.as_deref().unwrap_or(""), q.to.as_deref().unwrap_or("")) {
        Ok(notes) => (StatusCode::OK, Json(notes)).into_response(),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn web_journal_checkboxes_handler(
    State(state): State<ServerState>,
    headers: HeaderMap,
    Query(q): Query<JournalCheckboxesQuery>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, None) {
        return resp;
    }
    let now = chrono::Local::now().date_naive();
    let year = q.year.unwrap_or_else(|| chrono::Datelike::year(&now));
    let month = q
        .month
        .unwrap_or_else(|| chrono::Datelike::month(&now))
        .clamp(1, 12);

    let view = match state.view.lock() {
        Ok(g) => g,
        Err(e) => return err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    };
    match journal_sync::scan_journal_checkboxes(&view, year, month) {
        Ok(resp) => (StatusCode::OK, Json(resp)).into_response(),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn web_journal_checkoff_handler(
    State(state): State<ServerState>,
    headers: HeaderMap,
    Json(req): Json<journal_sync::JournalCheckoffRequest>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, None) {
        return resp;
    }
    let result = {
        let view = match state.view.lock() {
            Ok(g) => g,
            Err(e) => return err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
        };
        journal_sync::checkoff_journal_items(&view, &req)
    };
    match result {
        Ok(resp) => {
            if resp.checked_items > 0 {
                if let Err(e) = state.flush_web_ops_to_store() {
                    tracing::error!("flush_web_ops_to_store after journal checkoff failed: {e}");
                }
            }
            (StatusCode::OK, Json(resp)).into_response()
        }
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn web_journal_sync_nextcloud_handler(
    State(state): State<ServerState>,
    headers: HeaderMap,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, None) {
        return resp;
    }
    let Some(cfg) = nextcloud_caldav::NextcloudCaldavConfig::resolve_from_state(&state) else {
        return err_resp(
            StatusCode::SERVICE_UNAVAILABLE,
            "CalDAV-Kalender ist noch nicht konfiguriert (Einstellungen → Kalender & Aufgaben).",
        );
    };
    match nextcloud_caldav::run_bidirectional_journal_tasks_sync(&state, &cfg).await {
        Ok(res) => (StatusCode::OK, Json(res)).into_response(),
        Err(e) => err_resp(StatusCode::BAD_GATEWAY, e),
    }
}

async fn web_nextcloud_tasks_handler(
    State(state): State<ServerState>,
    headers: HeaderMap,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, None) {
        return resp;
    }
    let cfg = nextcloud_caldav::NextcloudCaldavConfig::resolve_from_state(&state);
    match nextcloud_caldav::list_nextcloud_tasks_overview(&state, cfg.as_ref()).await {
        Ok(res) => (StatusCode::OK, Json(res)).into_response(),
        Err(e) => err_resp(StatusCode::BAD_GATEWAY, e),
    }
}

async fn web_nextcloud_toggle_task_handler(
    State(state): State<ServerState>,
    headers: HeaderMap,
    Json(req): Json<nextcloud_caldav::ToggleNextcloudTaskRequest>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, None) {
        return resp;
    }
    let Some(cfg) = nextcloud_caldav::NextcloudCaldavConfig::resolve_from_state(&state) else {
        return err_resp(
            StatusCode::SERVICE_UNAVAILABLE,
            "CalDAV-Kalender ist noch nicht konfiguriert.",
        );
    };
    match nextcloud_caldav::toggle_nextcloud_task(&state, &cfg, &req).await {
        Ok(res) => (StatusCode::OK, Json(res)).into_response(),
        Err(e) => err_resp(StatusCode::BAD_GATEWAY, e),
    }
}

async fn web_nextcloud_batch_toggle_tasks_handler(
    State(state): State<ServerState>,
    headers: HeaderMap,
    Json(req): Json<nextcloud_caldav::BatchToggleNextcloudTasksRequest>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, None) {
        return resp;
    }
    let Some(cfg) = nextcloud_caldav::NextcloudCaldavConfig::resolve_from_state(&state) else {
        return err_resp(
            StatusCode::SERVICE_UNAVAILABLE,
            "CalDAV-Kalender ist noch nicht konfiguriert.",
        );
    };
    match nextcloud_caldav::batch_toggle_nextcloud_tasks(&state, &cfg, &req).await {
        Ok(res) => (StatusCode::OK, Json(res)).into_response(),
        Err(e) => err_resp(StatusCode::BAD_GATEWAY, e),
    }
}

async fn web_nextcloud_reschedule_tasks_handler(
    State(state): State<ServerState>,
    headers: HeaderMap,
    Json(req): Json<nextcloud_caldav::RescheduleNextcloudTasksRequest>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, None) {
        return resp;
    }
    let Some(cfg) = nextcloud_caldav::NextcloudCaldavConfig::resolve_from_state(&state) else {
        return err_resp(
            StatusCode::SERVICE_UNAVAILABLE,
            "CalDAV-Kalender ist noch nicht konfiguriert.",
        );
    };
    match nextcloud_caldav::reschedule_nextcloud_tasks(&state, &cfg, &req).await {
        Ok(res) => (StatusCode::OK, Json(res)).into_response(),
        Err(e) => err_resp(StatusCode::BAD_GATEWAY, e),
    }
}

async fn web_assistant_status_handler(
    State(state): State<ServerState>,
    headers: HeaderMap,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, None) {
        return resp;
    }
    let cfg = assistant::AssistantConfig::resolve_from_state(&state);
    let sensitive_cfg = assistant::AssistantConfig::resolve_sensitive_from_state(&state);
    (
        StatusCode::OK,
        Json(assistant::get_status(cfg.as_ref(), sensitive_cfg.as_ref())),
    )
        .into_response()
}

async fn web_assistant_chat_handler(
    State(state): State<ServerState>,
    headers: HeaderMap,
    Json(req): Json<assistant::AssistantChatRequest>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, None) {
        return resp;
    }
    let cfg = if req.include_sensitive {
        let Some(scfg) = assistant::AssistantConfig::resolve_sensitive_from_state(&state) else {
            return err_resp(
                StatusCode::SERVICE_UNAVAILABLE,
                "Für „Sensible Daten“ ist noch kein eigenes (lokales) KI-Modell konfiguriert (Einstellungen → KI-Assistent → Sensible Daten). Aus Datenschutzgründen wird nicht auf das Standard-Modell zurückgefallen.",
            );
        };
        scfg
    } else {
        let Some(cfg) = assistant::AssistantConfig::resolve_from_state(&state) else {
            return err_resp(
                StatusCode::SERVICE_UNAVAILABLE,
                "KI-Assistent ist noch nicht konfiguriert (Einstellungen → KI-Assistent).",
            );
        };
        cfg
    };
    match assistant::run_chat(&state, &cfg, &req).await {
        Ok(res) => (StatusCode::OK, Json(res)).into_response(),
        Err(e) => err_resp(StatusCode::BAD_GATEWAY, e),
    }
}

fn resolve_remote_config(state: &ServerState) -> remote::RemoteConfig {
    let stored = state
        .settings
        .lock()
        .map(|g| g.clone())
        .unwrap_or_default();
    let data_dir = state
        .settings_path
        .as_deref()
        .and_then(|p| p.parent())
        .unwrap_or_else(|| std::path::Path::new("."));
    remote::RemoteConfig::resolve(&stored, data_dir)
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RemotePaneQuery {
    session: Option<String>,
    lines: Option<usize>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RemoteTerminalWsQuery {
    token: Option<String>,
    session: Option<String>,
}

async fn web_remote_status_handler(
    State(state): State<ServerState>,
    headers: HeaderMap,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, None) {
        return resp;
    }
    let cfg = resolve_remote_config(&state);
    let status = remote::build_status(&cfg).await;
    (StatusCode::OK, Json(status)).into_response()
}

async fn web_remote_update_settings_handler(
    State(state): State<ServerState>,
    headers: HeaderMap,
    Json(input): Json<settings::UpdateRemoteSettingsInput>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, None) {
        return resp;
    }
    let updated = {
        let mut guard = match state.settings.lock() {
            Ok(g) => g,
            Err(e) => return err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
        };
        settings::apply_update(
            &mut guard,
            settings::UpdateServerSettingsInput {
                remote: Some(input),
                ..Default::default()
            },
        );
        guard.clone()
    };
    if let Some(ref path) = state.settings_path {
        if let Err(e) = settings::save_settings(path, &updated) {
            return err_resp(StatusCode::INTERNAL_SERVER_ERROR, e);
        }
    }
    let cfg = resolve_remote_config(&state);
    let status = remote::build_status(&cfg).await;
    (StatusCode::OK, Json(status)).into_response()
}

async fn web_remote_wake_handler(
    State(state): State<ServerState>,
    headers: HeaderMap,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, None) {
        return resp;
    }
    let cfg = resolve_remote_config(&state);
    match remote::send_wol_packet(&cfg) {
        Ok(res) => (StatusCode::OK, Json(res)).into_response(),
        Err(e) => err_resp(StatusCode::BAD_REQUEST, e),
    }
}

async fn web_remote_sessions_handler(
    State(state): State<ServerState>,
    headers: HeaderMap,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, None) {
        return resp;
    }
    let cfg = resolve_remote_config(&state);
    if !cfg.is_ssh_configured() {
        return err_resp(StatusCode::BAD_REQUEST, "Remote-SSH ist noch nicht konfiguriert.");
    }
    match remote::list_tmux_sessions(&cfg).await {
        Ok(sessions) => (StatusCode::OK, Json(sessions)).into_response(),
        Err(e) => err_resp(StatusCode::BAD_GATEWAY, e),
    }
}

async fn web_remote_ensure_session_handler(
    State(state): State<ServerState>,
    headers: HeaderMap,
    Json(req): Json<remote::RemoteEnsureSessionRequest>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, None) {
        return resp;
    }
    let cfg = resolve_remote_config(&state);
    if !cfg.is_ssh_configured() {
        return err_resp(StatusCode::BAD_REQUEST, "Remote-SSH ist noch nicht konfiguriert.");
    }
    let session = req
        .session
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or(&cfg.default_session);
    match remote::ensure_tmux_session(&cfg, session, req.command.as_deref()).await {
        Ok(name) => (StatusCode::OK, Json(serde_json::json!({ "session": name }))).into_response(),
        Err(e) => err_resp(StatusCode::BAD_GATEWAY, e),
    }
}

async fn web_remote_pane_handler(
    State(state): State<ServerState>,
    headers: HeaderMap,
    Query(q): Query<RemotePaneQuery>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, None) {
        return resp;
    }
    let cfg = resolve_remote_config(&state);
    if !cfg.is_ssh_configured() {
        return err_resp(StatusCode::BAD_REQUEST, "Remote-SSH ist noch nicht konfiguriert.");
    }
    let session = q
        .session
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or(&cfg.default_session);
    match remote::capture_tmux_pane(&cfg, session, q.lines.unwrap_or(180)).await {
        Ok(res) => (StatusCode::OK, Json(res)).into_response(),
        Err(e) => err_resp(StatusCode::BAD_GATEWAY, e),
    }
}

async fn web_remote_send_handler(
    State(state): State<ServerState>,
    headers: HeaderMap,
    Json(req): Json<remote::RemoteSendRequest>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, None) {
        return resp;
    }
    let cfg = resolve_remote_config(&state);
    if !cfg.is_ssh_configured() {
        return err_resp(StatusCode::BAD_REQUEST, "Remote-SSH ist noch nicht konfiguriert.");
    }
    match remote::send_to_tmux_session(&cfg, &req).await {
        Ok(res) => (StatusCode::OK, Json(res)).into_response(),
        Err(e) => err_resp(StatusCode::BAD_GATEWAY, e),
    }
}

async fn web_remote_terminal_ws_handler(
    State(state): State<ServerState>,
    headers: HeaderMap,
    Query(q): Query<RemoteTerminalWsQuery>,
    ws: WebSocketUpgrade,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, q.token.as_deref()) {
        return resp;
    }
    let cfg = resolve_remote_config(&state);
    let session = q
        .session
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| cfg.default_session.clone());
    ws.on_upgrade(move |socket| remote::handle_terminal_ws(socket, cfg, session))
}

async fn web_get_settings_handler(
    State(state): State<ServerState>,
    headers: HeaderMap,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, None) {
        return resp;
    }
    let stored = match state.settings.lock() {
        Ok(g) => g.clone(),
        Err(e) => return err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    };
    let pub_settings = settings::PublicServerSettings {
        ai: assistant::public_ai_settings(&stored),
        sensitive_ai: assistant::public_sensitive_ai_settings(&stored),
        caldav: nextcloud_caldav::public_caldav_settings(&stored),
        immich: immich::public_immich_settings(&stored),
        workspace_model: stored.workspace_model.clone(),
        saved_views: stored.saved_views.clone(),
        transcription: transcribe::public_transcription_settings(&stored),
        imap: imap_sync::public_imap_settings(&stored),
        weather: weather::public_weather_settings(&stored),
    };
    (StatusCode::OK, Json(pub_settings)).into_response()
}

async fn web_update_settings_handler(
    State(state): State<ServerState>,
    headers: HeaderMap,
    Json(input): Json<settings::UpdateServerSettingsInput>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, None) {
        return resp;
    }
    let updated = {
        let mut guard = match state.settings.lock() {
            Ok(g) => g,
            Err(e) => return err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
        };
        settings::apply_update(&mut guard, input);
        if let Some(ref path) = state.settings_path {
            if let Err(e) = settings::save_settings(path, &guard) {
                return err_resp(StatusCode::INTERNAL_SERVER_ERROR, e);
            }
        }
        guard.clone()
    };
    let pub_settings = settings::PublicServerSettings {
        ai: assistant::public_ai_settings(&updated),
        sensitive_ai: assistant::public_sensitive_ai_settings(&updated),
        caldav: nextcloud_caldav::public_caldav_settings(&updated),
        immich: immich::public_immich_settings(&updated),
        workspace_model: updated.workspace_model.clone(),
        saved_views: updated.saved_views.clone(),
        transcription: transcribe::public_transcription_settings(&updated),
        imap: imap_sync::public_imap_settings(&updated),
        weather: weather::public_weather_settings(&updated),
    };
    (StatusCode::OK, Json(pub_settings)).into_response()
}

fn resolve_settings_with_draft(
    state: &ServerState,
    draft: Option<settings::UpdateServerSettingsInput>,
) -> settings::StoredServerSettings {
    let mut snapshot = state
        .settings
        .lock()
        .map(|g| g.clone())
        .unwrap_or_default();
    if let Some(input) = draft {
        settings::apply_update(&mut snapshot, input);
    }
    snapshot
}

async fn web_test_ai_settings_handler(
    State(state): State<ServerState>,
    headers: HeaderMap,
    body: Option<Json<settings::UpdateServerSettingsInput>>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, None) {
        return resp;
    }
    let effective = resolve_settings_with_draft(&state, body.map(|Json(v)| v));
    let Some(cfg) = assistant::AssistantConfig::resolve(&effective) else {
        return (
            StatusCode::OK,
            Json(settings::IntegrationTestResult {
                ok: false,
                message: "KI-Assistent ist nicht vollständig konfiguriert (API-Key / URL fehlt).".to_string(),
            }),
        )
            .into_response();
    };
    let res = assistant::test_connection(&cfg).await;
    (StatusCode::OK, Json(res)).into_response()
}

async fn web_test_sensitive_ai_settings_handler(
    State(state): State<ServerState>,
    headers: HeaderMap,
    body: Option<Json<settings::UpdateServerSettingsInput>>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, None) {
        return resp;
    }
    let effective = resolve_settings_with_draft(&state, body.map(|Json(v)| v));
    let Some(cfg) = assistant::AssistantConfig::resolve_sensitive(&effective) else {
        return (
            StatusCode::OK,
            Json(settings::IntegrationTestResult {
                ok: false,
                message: "Sensible-Daten-KI ist nicht vollständig konfiguriert (Anbieter / Ollama-URL fehlt).".to_string(),
            }),
        )
            .into_response();
    };
    let res = assistant::test_connection(&cfg).await;
    (StatusCode::OK, Json(res)).into_response()
}

async fn web_list_ai_models_handler(
    State(state): State<ServerState>,
    headers: HeaderMap,
    body: Option<Json<settings::UpdateServerSettingsInput>>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, None) {
        return resp;
    }
    let effective = resolve_settings_with_draft(&state, body.map(|Json(v)| v));
    let Some(cfg) = assistant::AssistantConfig::resolve(&effective) else {
        return err_resp(
            StatusCode::BAD_REQUEST,
            "Bitte zuerst Anbieter und API-Key (bzw. Ollama-URL) angeben.",
        );
    };
    match assistant::list_available_models(&cfg).await {
        Ok(models) => (StatusCode::OK, Json(models)).into_response(),
        Err(e) => err_resp(StatusCode::BAD_GATEWAY, e),
    }
}

async fn web_list_sensitive_ai_models_handler(
    State(state): State<ServerState>,
    headers: HeaderMap,
    body: Option<Json<settings::UpdateServerSettingsInput>>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, None) {
        return resp;
    }
    let effective = resolve_settings_with_draft(&state, body.map(|Json(v)| v));
    let Some(cfg) = assistant::AssistantConfig::resolve_sensitive(&effective) else {
        return err_resp(
            StatusCode::BAD_REQUEST,
            "Bitte zuerst Anbieter und URL (z. B. http://ollama:11434/v1) angeben.",
        );
    };
    match assistant::list_available_models(&cfg).await {
        Ok(models) => (StatusCode::OK, Json(models)).into_response(),
        Err(e) => err_resp(StatusCode::BAD_GATEWAY, e),
    }
}

#[derive(Debug, Deserialize)]
struct ImmichDayQuery {
    date: String,
    from: Option<String>,
    to: Option<String>,
}

#[derive(Debug, Deserialize)]
struct ImmichAssetDataQuery {
    size: Option<String>,
}

async fn web_test_immich_settings_handler(
    State(state): State<ServerState>,
    headers: HeaderMap,
    body: Option<Json<settings::UpdateServerSettingsInput>>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, None) {
        return resp;
    }
    let effective = resolve_settings_with_draft(&state, body.map(|Json(v)| v));
    let Some(cfg) = immich::ImmichConfig::resolve(&effective) else {
        return (
            StatusCode::OK,
            Json(settings::IntegrationTestResult {
                ok: false,
                message: "Immich ist nicht vollständig konfiguriert (Server-URL & API-Key fehlen)."
                    .to_string(),
            }),
        )
            .into_response();
    };
    let res = immich::test_connection(&cfg).await;
    (StatusCode::OK, Json(res)).into_response()
}

#[derive(Debug, Deserialize)]
struct WeatherDayQuery {
    date: String,
}

#[derive(Debug, Deserialize)]
struct WeatherAccuracyQuery {
    days: Option<usize>,
}

#[derive(Debug, Deserialize)]
struct WeatherGeocodeQuery {
    q: String,
}

async fn web_test_weather_settings_handler(
    State(state): State<ServerState>,
    headers: HeaderMap,
    body: Option<Json<settings::UpdateServerSettingsInput>>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, None) {
        return resp;
    }
    let effective = resolve_settings_with_draft(&state, body.map(|Json(v)| v));
    let cfg = weather::resolve_weather_config(&effective.weather);
    let (Some(lat), Some(lon)) = (cfg.latitude, cfg.longitude) else {
        return (
            StatusCode::OK,
            Json(settings::IntegrationTestResult {
                ok: false,
                message: "Bitte zuerst einen Ort oder Koordinaten (Breiten-/Längengrad) angeben."
                    .to_string(),
            }),
        )
            .into_response();
    };
    let today = weather::now_berlin().date();
    match weather::fetch_forecast_hours(lat, lon, today, today).await {
        Ok(hours) => {
            let summary = weather::summarize_day_hours(&today.format("%Y-%m-%d").to_string(), hours);
            let station = if weather::is_in_dwd_radvor_grid(lat, lon) {
            weather::fetch_nearest_dwd_station(lat, lon).await
        } else {
            Some("Open-Meteo Worldwide".to_string())
        };
            let station_part = station
                .map(|s| format!(" · DWD-Station: {s}"))
                .unwrap_or_default();
            let temp_part = match (summary.temp_min, summary.temp_max) {
                (Some(a), Some(b)) => format!("{a:.1}–{b:.1} °C"),
                _ => "OK".to_string(),
            };
            (
                StatusCode::OK,
                Json(settings::IntegrationTestResult {
                    ok: true,
                    message: format!(
                        "Verbindung erfolgreich ({}, {temp_part}{station_part}).",
                        summary.model
                    ),
                }),
            )
                .into_response()
        }
        Err(e) => (
            StatusCode::OK,
            Json(settings::IntegrationTestResult {
                ok: false,
                message: format!("Wetter-Abruf fehlgeschlagen: {e}"),
            }),
        )
            .into_response(),
    }
}

async fn web_weather_day_handler(
    State(state): State<ServerState>,
    headers: HeaderMap,
    Query(q): Query<WeatherDayQuery>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, None) {
        return resp;
    }
    match weather::get_weather_for_day(&state, &q.date).await {
        Ok(res) => (StatusCode::OK, Json(res)).into_response(),
        Err(e) => err_resp(StatusCode::BAD_REQUEST, e),
    }
}

async fn web_weather_accuracy_handler(
    State(state): State<ServerState>,
    headers: HeaderMap,
    Query(q): Query<WeatherAccuracyQuery>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, None) {
        return resp;
    }
    let loc = state
        .settings
        .lock()
        .ok()
        .map(|s| weather::resolve_weather_config(&s.weather).location_name)
        .unwrap_or_default();
    let days = q.days.unwrap_or(30);
    let today = weather::now_berlin().date();
    let res = match state.weather.lock() {
        Ok(ws) => ws.compute_accuracy(days, &loc, today),
        Err(e) => Err(format!("Weather lock: {e}")),
    };
    match res {
        Ok(acc) => (StatusCode::OK, Json(acc)).into_response(),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn web_weather_geocode_handler(
    State(state): State<ServerState>,
    headers: HeaderMap,
    Query(q): Query<WeatherGeocodeQuery>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, None) {
        return resp;
    }
    match weather::geocode_location(&q.q).await {
        Ok(results) => (StatusCode::OK, Json(results)).into_response(),
        Err(e) => err_resp(StatusCode::BAD_GATEWAY, e),
    }
}

async fn web_weather_sync_handler(
    State(state): State<ServerState>,
    headers: HeaderMap,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, None) {
        return resp;
    }
    match weather::run_weather_sync(&state).await {
        Ok(summary) => (StatusCode::OK, Json(summary)).into_response(),
        Err(e) => err_resp(StatusCode::BAD_REQUEST, e),
    }
}

async fn web_weather_write_day_facts_handler(
    State(state): State<ServerState>,
    headers: HeaderMap,
    Query(q): Query<WeatherDayQuery>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, None) {
        return resp;
    }
    let existing = state
        .weather
        .lock()
        .ok()
        .and_then(|ws| ws.get_actual_for_date(&q.date).ok().flatten());
    let actual = if let Some(act) = existing {
        act
    } else {
        let cfg = match state.settings.lock() {
            Ok(s) => weather::resolve_weather_config(&s.weather),
            Err(e) => return err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
        };
        let (Some(lat), Some(lon)) = (cfg.latitude, cfg.longitude) else {
            return err_resp(StatusCode::BAD_REQUEST, "Keine Wetter-Koordinaten konfiguriert.");
        };
        let Ok(date) = chrono::NaiveDate::parse_from_str(q.date.trim(), "%Y-%m-%d") else {
            return err_resp(StatusCode::BAD_REQUEST, "Ungültiges Datum.");
        };
        match weather::fetch_day_actual(lat, lon, date).await {
            Ok(Some(act)) => {
                if let Ok(ws) = state.weather.lock() {
                    let _ = ws.upsert_actual(&act);
                }
                act
            }
            Ok(None) => {
                return err_resp(
                    StatusCode::NOT_FOUND,
                    "Für diesen Tag sind noch keine DWD-Messwerte verfügbar.",
                );
            }
            Err(e) => return err_resp(StatusCode::BAD_GATEWAY, e),
        }
    };

    match weather::write_actual_to_journal_facts(&state, &actual, true) {
        Ok(wrote) => (StatusCode::OK, Json(json!({ "ok": wrote }))).into_response(),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn web_immich_day_photos_handler(
    State(state): State<ServerState>,
    headers: HeaderMap,
    Query(q): Query<ImmichDayQuery>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, None) {
        return resp;
    }
    let stored = match state.settings.lock() {
        Ok(g) => g.clone(),
        Err(e) => return err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    };
    let Some(cfg) = immich::ImmichConfig::resolve(&stored) else {
        return (
            StatusCode::OK,
            Json(immich::ImmichDayPhotosResponse {
                configured: false,
                day_key: q.date,
                public_url: String::new(),
                photos: Vec::new(),
            }),
        )
            .into_response();
    };
    match immich::list_day_photos(&cfg, &q.date, q.from.as_deref(), q.to.as_deref()).await {
        Ok(res) => (StatusCode::OK, Json(res)).into_response(),
        Err(e) => err_resp(StatusCode::BAD_GATEWAY, e),
    }
}

async fn proxy_immich_asset_bytes(
    state: &ServerState,
    headers: &HeaderMap,
    id: &str,
    token_query: Option<&str>,
    size: &str,
) -> Response {
    if let Err(resp) = check_auth(state, headers, token_query) {
        return resp;
    }
    let stored = match state.settings.lock() {
        Ok(g) => g.clone(),
        Err(e) => return err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    };
    let Some(cfg) = immich::ImmichConfig::resolve(&stored) else {
        return err_resp(StatusCode::SERVICE_UNAVAILABLE, "Immich ist nicht konfiguriert.");
    };
    match immich::fetch_asset_media(&cfg, id, size).await {
        Ok((bytes, content_type)) => (
            StatusCode::OK,
            [
                (header::CONTENT_TYPE, content_type),
                (header::CACHE_CONTROL, "private, max-age=86400".to_string()),
            ],
            bytes,
        )
            .into_response(),
        Err(e) => err_resp(StatusCode::BAD_GATEWAY, e),
    }
}

async fn web_immich_asset_thumbnail_handler(
    State(state): State<ServerState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Query(q): Query<WsQuery>,
) -> Response {
    proxy_immich_asset_bytes(&state, &headers, &id, q.token.as_deref(), "thumbnail").await
}

async fn web_immich_asset_preview_handler(
    State(state): State<ServerState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Query(q): Query<WsQuery>,
) -> Response {
    proxy_immich_asset_bytes(&state, &headers, &id, q.token.as_deref(), "preview").await
}

async fn web_immich_asset_data_handler(
    State(state): State<ServerState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Query(q): Query<ImmichAssetDataQuery>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, None) {
        return resp;
    }
    let stored = match state.settings.lock() {
        Ok(g) => g.clone(),
        Err(e) => return err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    };
    let Some(cfg) = immich::ImmichConfig::resolve(&stored) else {
        return err_resp(StatusCode::SERVICE_UNAVAILABLE, "Immich ist nicht konfiguriert.");
    };
    let size = q.size.as_deref().unwrap_or("thumbnail");
    match immich::fetch_asset_media(&cfg, &id, size).await {
        Ok((bytes, mime_type)) => {
            let data_base64 = seshat_core::util::base64_encode(&bytes);
            (
                StatusCode::OK,
                Json(immich::ImmichAssetDataResponse {
                    asset_id: id,
                    mime_type,
                    data_base64,
                }),
            )
                .into_response()
        }
        Err(e) => err_resp(StatusCode::BAD_GATEWAY, e),
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct BankPreviewPayload {
    filename: String,
    data_base64: String,
}

async fn web_preview_bank_import_handler(
    State(state): State<ServerState>,
    headers: HeaderMap,
    Json(payload): Json<BankPreviewPayload>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, None) {
        return resp;
    }
    let bytes = match seshat_core::util::base64_decode(&payload.data_base64) {
        Ok(b) => b,
        Err(e) => return err_resp(StatusCode::BAD_REQUEST, format!("Ungültige Dateidaten: {e}")),
    };
    let view = match state.view.lock() {
        Ok(g) => g,
        Err(e) => return err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    };
    match seshat_core::import_bank::preview_bank_bytes(&view, &payload.filename, &bytes) {
        Ok(pv) => (StatusCode::OK, Json(pv)).into_response(),
        Err(e) => err_resp(StatusCode::BAD_REQUEST, e),
    }
}

async fn web_import_bank_handler(
    State(state): State<ServerState>,
    headers: HeaderMap,
    Json(input): Json<seshat_core::import_bank::BankImportInput>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, None) {
        return resp;
    }
    let res = {
        let view = match state.view.lock() {
            Ok(g) => g,
            Err(e) => return err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
        };
        seshat_core::import_bank::import_bank_bytes(&view, input)
    };
    match res {
        Ok(import_res) => {
            if let Err(e) = state.flush_web_ops_to_store() {
                return err_resp(StatusCode::INTERNAL_SERVER_ERROR, e);
            }
            (StatusCode::OK, Json(import_res)).into_response()
        }
        Err(e) => err_resp(StatusCode::BAD_REQUEST, e),
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct WhatsappPreviewPayload {
    filename: String,
    data_base64: String,
    #[serde(default)]
    contact_type_ids: Vec<String>,
}

async fn web_preview_whatsapp_import_handler(
    State(state): State<ServerState>,
    headers: HeaderMap,
    Json(payload): Json<WhatsappPreviewPayload>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, None) {
        return resp;
    }
    let view = match state.view.lock() {
        Ok(g) => g,
        Err(e) => return err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    };
    match view.preview_whatsapp_export(&payload.filename, &payload.data_base64, &payload.contact_type_ids) {
        Ok(pv) => (StatusCode::OK, Json(pv)).into_response(),
        Err(e) => err_resp(StatusCode::BAD_REQUEST, e),
    }
}

async fn web_import_whatsapp_handler(
    State(state): State<ServerState>,
    headers: HeaderMap,
    Json(input): Json<seshat_core::import_whatsapp::ImportWhatsappRequest>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, None) {
        return resp;
    }
    let res = {
        let view = match state.view.lock() {
            Ok(g) => g,
            Err(e) => return err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
        };
        view.import_whatsapp_export(input)
    };
    match res {
        Ok(import_res) => {
            if let Err(e) = state.flush_web_ops_to_store() {
                return err_resp(StatusCode::INTERNAL_SERVER_ERROR, e);
            }
            (StatusCode::OK, Json(import_res)).into_response()
        }
        Err(e) => err_resp(StatusCode::BAD_REQUEST, e),
    }
}

async fn web_test_transcription_settings_handler(
    State(state): State<ServerState>,
    headers: HeaderMap,
    body: Option<Json<settings::UpdateServerSettingsInput>>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, None) {
        return resp;
    }
    let effective = resolve_settings_with_draft(&state, body.map(|Json(v)| v));
    let res = transcribe::test_transcription_connection(&effective).await;
    (StatusCode::OK, Json(res)).into_response()
}

async fn web_test_imap_settings_handler(
    State(state): State<ServerState>,
    headers: HeaderMap,
    body: Option<Json<settings::UpdateServerSettingsInput>>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, None) {
        return resp;
    }
    let effective = resolve_settings_with_draft(&state, body.map(|Json(v)| v));
    let res = imap_sync::test_imap_connection(&effective).await;
    (StatusCode::OK, Json(res)).into_response()
}

async fn web_sync_imap_handler(
    State(state): State<ServerState>,
    headers: HeaderMap,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, None) {
        return resp;
    }
    let stored = match state.settings.lock() {
        Ok(g) => g.clone(),
        Err(e) => return err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    };
    let comm_type_id = if stored.workspace_model.communication_type_id.trim().is_empty() {
        None
    } else {
        Some(stored.workspace_model.communication_type_id.clone())
    };
    match imap_sync::sync_imap_folder(&state.view, &stored, comm_type_id).await {
        Ok(res) => {
            if res.imported > 0 {
                if let Err(e) = state.flush_web_ops_to_store() {
                    return err_resp(StatusCode::INTERNAL_SERVER_ERROR, e);
                }
            }
            (StatusCode::OK, Json(res)).into_response()
        }
        Err(e) => err_resp(StatusCode::BAD_GATEWAY, e),
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct EmailPreviewPayload {
    filename: String,
    data_base64: String,
}

async fn web_preview_email_import_handler(
    State(state): State<ServerState>,
    headers: HeaderMap,
    Json(payload): Json<EmailPreviewPayload>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, None) {
        return resp;
    }
    let raw = match seshat_core::util::base64_decode(&payload.data_base64) {
        Ok(b) => b,
        Err(e) => return err_resp(StatusCode::BAD_REQUEST, format!("Ungültiges Base64: {e}")),
    };
    let view = match state.view.lock() {
        Ok(g) => g,
        Err(e) => return err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    };
    match view.preview_email_bytes(&payload.filename, &raw) {
        Ok(pv) => (StatusCode::OK, Json(pv)).into_response(),
        Err(e) => err_resp(StatusCode::BAD_REQUEST, e),
    }
}

async fn web_import_email_handler(
    State(state): State<ServerState>,
    headers: HeaderMap,
    Json(input): Json<seshat_core::import_email::ImportEmailRequest>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, None) {
        return resp;
    }
    let res = {
        let view = match state.view.lock() {
            Ok(g) => g,
            Err(e) => return err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
        };
        view.import_email_bytes(input)
    };
    match res {
        Ok(import_res) => {
            if !import_res.skipped_duplicate {
                if let Err(e) = state.flush_web_ops_to_store() {
                    return err_resp(StatusCode::INTERNAL_SERVER_ERROR, e);
                }
            }
            (StatusCode::OK, Json(import_res)).into_response()
        }
        Err(e) => err_resp(StatusCode::BAD_REQUEST, e),
    }
}

async fn web_preview_history_import_handler(
    State(state): State<ServerState>,
    headers: HeaderMap,
    Json(req): Json<archive::HistoryPreviewRequest>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, None) {
        return resp;
    }
    let view = match state.view.lock() {
        Ok(g) => g,
        Err(e) => return err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    };
    match archive::preview_browser_history(&view, &req) {
        Ok(pv) => (StatusCode::OK, Json(pv)).into_response(),
        Err(e) => err_resp(StatusCode::BAD_REQUEST, e),
    }
}

async fn web_import_history_handler(
    State(state): State<ServerState>,
    headers: HeaderMap,
    Json(req): Json<archive::HistoryImportRequest>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, None) {
        return resp;
    }
    let res = {
        let view = match state.view.lock() {
            Ok(g) => g,
            Err(e) => return err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
        };
        archive::import_browser_history_to_seshat(&view, &req)
    };
    match res {
        Ok(import_res) => {
            if import_res.imported_count > 0 {
                if let Err(e) = state.flush_web_ops_to_store() {
                    return err_resp(StatusCode::INTERNAL_SERVER_ERROR, e);
                }
            }
            (StatusCode::OK, Json(import_res)).into_response()
        }
        Err(e) => err_resp(StatusCode::BAD_REQUEST, e),
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct DayRelatedQuery {
    #[serde(default)]
    type_ids: String,
}

async fn web_day_related_entities_handler(
    State(state): State<ServerState>,
    headers: HeaderMap,
    Path(day_key): Path<String>,
    Query(q): Query<DayRelatedQuery>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, None) {
        return resp;
    }
    let ids: Vec<String> = q
        .type_ids
        .split(',')
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect();
    let view = match state.view.lock() {
        Ok(g) => g,
        Err(e) => return err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    };
    match view.list_day_related_entities(&day_key, &ids) {
        Ok(items) => (StatusCode::OK, Json(items)).into_response(),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn web_test_caldav_settings_handler(
    State(state): State<ServerState>,
    headers: HeaderMap,
    body: Option<Json<settings::UpdateServerSettingsInput>>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, None) {
        return resp;
    }
    let effective = resolve_settings_with_draft(&state, body.map(|Json(v)| v));
    let Some(cfg) = nextcloud_caldav::NextcloudCaldavConfig::resolve(&effective) else {
        return (
            StatusCode::OK,
            Json(settings::IntegrationTestResult {
                ok: false,
                message: "CalDAV ist nicht vollständig konfiguriert (URL / Benutzer / Passwort fehlt).".to_string(),
            }),
        )
            .into_response();
    };
    let res = nextcloud_caldav::test_connection(&cfg).await;
    (StatusCode::OK, Json(res)).into_response()
}

#[derive(Debug, Deserialize)]
struct CarddavContactsQuery {
    q: Option<String>,
}

async fn web_list_carddav_contacts_handler(
    State(state): State<ServerState>,
    headers: HeaderMap,
    Query(query): Query<CarddavContactsQuery>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, None) {
        return resp;
    }
    let Some(cfg) = nextcloud_carddav::CarddavConfig::resolve_from_state(&state) else {
        return err_resp(
            StatusCode::SERVICE_UNAVAILABLE,
            "Nextcloud CardDAV ist nicht konfiguriert (Einstellungen → Kalender & Kontakte).",
        );
    };
    match nextcloud_carddav::list_contacts(&state, &cfg, query.q.as_deref()).await {
        Ok(list) => (StatusCode::OK, Json(list)).into_response(),
        Err(e) => err_resp(StatusCode::BAD_GATEWAY, e),
    }
}

async fn web_get_entity_carddav_handler(
    State(state): State<ServerState>,
    headers: HeaderMap,
    Path(entity_id): Path<String>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, None) {
        return resp;
    }
    let cfg = nextcloud_carddav::CarddavConfig::resolve_from_state(&state);
    match nextcloud_carddav::get_entity_status(&state, cfg.as_ref(), &entity_id).await {
        Ok(status) => (StatusCode::OK, Json(status)).into_response(),
        Err(e) => err_resp(StatusCode::BAD_GATEWAY, e),
    }
}

async fn web_sync_entity_carddav_handler(
    State(state): State<ServerState>,
    headers: HeaderMap,
    Path(entity_id): Path<String>,
    Json(req): Json<nextcloud_carddav::SyncEntityContactRequest>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, None) {
        return resp;
    }
    let Some(cfg) = nextcloud_carddav::CarddavConfig::resolve_from_state(&state) else {
        return err_resp(
            StatusCode::SERVICE_UNAVAILABLE,
            "Nextcloud CardDAV ist nicht konfiguriert (Einstellungen → Kalender & Kontakte).",
        );
    };
    match nextcloud_carddav::sync_entity_contact(&state, &cfg, &entity_id, &req).await {
        Ok(res) => (StatusCode::OK, Json(res)).into_response(),
        Err(e) => err_resp(StatusCode::BAD_GATEWAY, e),
    }
}

async fn web_unlink_entity_carddav_handler(
    State(state): State<ServerState>,
    headers: HeaderMap,
    Path(entity_id): Path<String>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, None) {
        return resp;
    }
    match nextcloud_carddav::unlink_entity_contact(&state, &entity_id) {
        Ok(()) => {
            let cfg = nextcloud_carddav::CarddavConfig::resolve_from_state(&state);
            match nextcloud_carddav::get_entity_status(&state, cfg.as_ref(), &entity_id).await {
                Ok(status) => (StatusCode::OK, Json(status)).into_response(),
                Err(e) => err_resp(StatusCode::BAD_GATEWAY, e),
            }
        }
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn web_bulk_sync_carddav_contacts_handler(
    State(state): State<ServerState>,
    headers: HeaderMap,
    Json(req): Json<nextcloud_carddav::BulkSyncContactsRequest>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, None) {
        return resp;
    }
    let Some(cfg) = nextcloud_carddav::CarddavConfig::resolve_from_state(&state) else {
        return err_resp(
            StatusCode::SERVICE_UNAVAILABLE,
            "Nextcloud CardDAV ist nicht konfiguriert (Einstellungen → Kalender & Kontakte).",
        );
    };
    match nextcloud_carddav::bulk_sync_contacts(&state, &cfg, &req).await {
        Ok(res) => (StatusCode::OK, Json(res)).into_response(),
        Err(e) => err_resp(StatusCode::BAD_GATEWAY, e),
    }
}

async fn web_get_nextcloud_birthday_handler(
    State(state): State<ServerState>,
    headers: HeaderMap,
    Path(entity_id): Path<String>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, None) {
        return resp;
    }
    let cfg = nextcloud_caldav::NextcloudCaldavConfig::resolve_from_state(&state);
    match nextcloud_caldav::get_birthday_status(cfg.as_ref(), &entity_id).await {
        Ok(status) => (StatusCode::OK, Json(status)).into_response(),
        Err(e) => err_resp(StatusCode::BAD_GATEWAY, e),
    }
}

async fn web_upsert_nextcloud_birthday_handler(
    State(state): State<ServerState>,
    headers: HeaderMap,
    Path(entity_id): Path<String>,
    body: Option<Json<nextcloud_caldav::SyncBirthdayRequest>>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, None) {
        return resp;
    }
    let Some(cfg) = nextcloud_caldav::NextcloudCaldavConfig::resolve_from_state(&state) else {
        return err_resp(
            StatusCode::SERVICE_UNAVAILABLE,
            "CalDAV-Kalender ist noch nicht konfiguriert (Einstellungen → Kalender & Aufgaben).",
        );
    };
    let req = body.map(|Json(v)| v).unwrap_or_default();
    let resolved = {
        let view = match state.view.lock() {
            Ok(g) => g,
            Err(e) => return err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
        };
        nextcloud_caldav::resolve_entity_birthday(&view, &entity_id, &req)
    };
    let (title, birth_date, type_names) = match resolved {
        Ok(v) => v,
        Err(e) => return err_resp(StatusCode::BAD_REQUEST, e),
    };
    match nextcloud_caldav::upsert_birthday_event(&cfg, &entity_id, &title, birth_date, &type_names)
        .await
    {
        Ok(status) => (StatusCode::OK, Json(status)).into_response(),
        Err(e) => err_resp(StatusCode::BAD_GATEWAY, e),
    }
}

async fn web_delete_nextcloud_birthday_handler(
    State(state): State<ServerState>,
    headers: HeaderMap,
    Path(entity_id): Path<String>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, None) {
        return resp;
    }
    let Some(cfg) = nextcloud_caldav::NextcloudCaldavConfig::resolve_from_state(&state) else {
        return err_resp(
            StatusCode::SERVICE_UNAVAILABLE,
            "CalDAV-Kalender ist noch nicht konfiguriert.",
        );
    };
    match nextcloud_caldav::delete_birthday_event(&cfg, &entity_id).await {
        Ok(status) => (StatusCode::OK, Json(status)).into_response(),
        Err(e) => err_resp(StatusCode::BAD_GATEWAY, e),
    }
}

#[derive(Deserialize)]
struct RawQuery {
    raw: Option<String>,
}

async fn web_quick_preview_handler(
    State(state): State<ServerState>,
    headers: HeaderMap,
    Query(q): Query<RawQuery>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, None) {
        return resp;
    }
    let view = match state.view.lock() {
        Ok(g) => g,
        Err(e) => return err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    };
    match view.preview_quick_capture(q.raw.as_deref().unwrap_or("")) {
        Ok(preview) => Json(preview).into_response(),
        Err(e) => err_resp(StatusCode::BAD_REQUEST, e),
    }
}

#[derive(Deserialize)]
struct RawBody {
    raw: String,
}

async fn web_quick_commit_handler(
    State(state): State<ServerState>,
    headers: HeaderMap,
    Json(body): Json<RawBody>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, None) {
        return resp;
    }
    let committed = {
        let view = match state.view.lock() {
            Ok(g) => g,
            Err(e) => return err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
        };
        view.commit_quick_capture(&body.raw)
    };
    match committed {
        Ok(entry) => {
            if let Err(e) = state.flush_web_ops_to_store() {
                return err_resp(StatusCode::INTERNAL_SERVER_ERROR, e);
            }
            Json(entry).into_response()
        }
        Err(e) => err_resp(StatusCode::BAD_REQUEST, e),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::Body;
    use axum::http::Request;
    use http_body_util::BodyExt;
    use seshat_core::models::WorkspaceOverview;
    use seshat_core::seed::seed_demo_data;
    use seshat_core::sync::{PullResponse, PushResponse};
    use tower::ServiceExt;

    #[tokio::test]
    async fn fail_closed_when_token_missing() {
        let store = ServerOpStore::open_in_memory().unwrap();
        let view = SeshatDb::open_in_memory().unwrap();
        let app = build_router(ServerState::new(store, view, None, None));

        let resp = app
            .oneshot(
                Request::builder()
                    .uri("/api/v1/sync/pull?after_seq=0")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::SERVICE_UNAVAILABLE);
    }

    #[tokio::test]
    async fn unauthorized_with_wrong_token() {
        let store = ServerOpStore::open_in_memory().unwrap();
        let view = SeshatDb::open_in_memory().unwrap();
        let app = build_router(ServerState::new(store, view, Some("secret123".into()), None));

        let resp = app
            .oneshot(
                Request::builder()
                    .uri("/api/v1/web/overview")
                    .header("Authorization", "Bearer wrong")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::UNAUTHORIZED);
    }

    #[tokio::test]
    async fn end_to_end_push_web_write_and_pull_convergence() {
        let store = ServerOpStore::open_in_memory().unwrap();
        let view = SeshatDb::open_in_memory().unwrap();
        let app = build_router(ServerState::new(store, view, Some("topsecret".into()), None));

        // 1. Desktop pushes seeded demo data
        let dev_a = SeshatDb::open_in_memory().unwrap();
        seed_demo_data(&dev_a).unwrap();
        let ops = dev_a.pending_sync_ops(500).unwrap();

        let push_body = serde_json::to_string(&PushRequest {
            device_id: dev_a.device_id().unwrap(),
            ops,
        })
        .unwrap();

        let push_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/sync/push")
                    .header("Authorization", "Bearer topsecret")
                    .header("Content-Type", "application/json")
                    .body(Body::from(push_body))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(push_resp.status(), StatusCode::OK);
        let push_bytes = push_resp.into_body().collect().await.unwrap().to_bytes();
        let pushed: PushResponse = serde_json::from_slice(&push_bytes).unwrap();
        dev_a.mark_ops_acked(&pushed.acked).unwrap();

        // 2. Web UI reads overview and sees Luna immediately
        let ov_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/v1/web/overview")
                    .header("Authorization", "Bearer topsecret")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(ov_resp.status(), StatusCode::OK);
        let ov_bytes = ov_resp.into_body().collect().await.unwrap().to_bytes();
        let overview: WorkspaceOverview = serde_json::from_slice(&ov_bytes).unwrap();
        assert!(overview.entities.iter().any(|e| e.title == "Luna"));

        // 3. Web UI records a new weight measurement for Luna via quick-capture
        let web_commit = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/web/quick-capture/commit")
                    .header("Authorization", "Bearer topsecret")
                    .header("Content-Type", "application/json")
                    .body(Body::from(r#"{"raw":"Luna gewicht 11,32 WebUI"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(web_commit.status(), StatusCode::OK);

        // 4. Desktop pulls from server and receives the Web UI measurement!
        let pull_resp = app
            .oneshot(
                Request::builder()
                    .uri(format!("/api/v1/sync/pull?after_seq={}&limit=500", pushed.latest_seq))
                    .header("Authorization", "Bearer topsecret")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(pull_resp.status(), StatusCode::OK);
        let pull_bytes = pull_resp.into_body().collect().await.unwrap().to_bytes();
        let pulled: PullResponse = serde_json::from_slice(&pull_bytes).unwrap();
        assert_eq!(pulled.ops.len(), 1);
        dev_a.apply_remote_ops(&pulled.ops).unwrap();

        let demo_id = dev_a
            .workspace_overview()
            .unwrap()
            .entities
            .into_iter()
            .find(|e| e.title == "Luna")
            .unwrap()
            .id;
        let detail = dev_a.get_entity_detail(&demo_id).unwrap();
        let weight = detail
            .properties
            .iter()
            .find(|p| p.predicate.slug == "gewicht")
            .unwrap();
        assert_eq!(weight.total_count, 13);
    }

    #[tokio::test]
    async fn milestone4_web_api_search_attachments_export_and_archive() {
        let store = ServerOpStore::open_in_memory().unwrap();
        let view = SeshatDb::open_in_memory().unwrap();
        let app = build_router(ServerState::new(store, view, Some("tok42".into()), None));

        // Push seeded workspace
        let dev = SeshatDb::open_in_memory().unwrap();
        seed_demo_data(&dev).unwrap();
        let ops = dev.pending_sync_ops(500).unwrap();
        let push_body = serde_json::to_string(&PushRequest {
            device_id: dev.device_id().unwrap(),
            ops,
        })
        .unwrap();
        let push_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/sync/push")
                    .header("Authorization", "Bearer tok42")
                    .header("Content-Type", "application/json")
                    .body(Body::from(push_body))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(push_resp.status(), StatusCode::OK);

        // Fetch overview to get Luna ID
        let ov_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/v1/web/overview")
                    .header("Authorization", "Bearer tok42")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        let ov: WorkspaceOverview =
            serde_json::from_slice(&ov_resp.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        let demo_id = ov.entities.iter().find(|e| e.title == "Luna").unwrap().id.clone();

        // Upload attachment via Web API
        let att_body = serde_json::to_string(&json!({
            "entityId": demo_id,
            "filename": "befund.txt",
            "mimeType": "text/plain",
            "dataBase64": seshat_core::util::base64_encode(b"Alles gesund"),
            "note": "Checkup"
        }))
        .unwrap();
        let att_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(format!("/api/v1/web/entities/{demo_id}/attachments"))
                    .header("Authorization", "Bearer tok42")
                    .header("Content-Type", "application/json")
                    .body(Body::from(att_body))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(att_resp.status(), StatusCode::OK);
        let att_meta: seshat_core::models::AttachmentMeta =
            serde_json::from_slice(&att_resp.into_body().collect().await.unwrap().to_bytes())
                .unwrap();

        // Fetch raw attachment via query token (used by <img src>)
        let raw_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri(format!("/api/v1/web/attachments/{}?token=tok42", att_meta.id))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(raw_resp.status(), StatusCode::OK);
        assert_eq!(
            raw_resp.into_body().collect().await.unwrap().to_bytes().as_ref(),
            b"Alles gesund"
        );

        // Search finds the attachment
        let search_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/v1/web/search?q=befund")
                    .header("Authorization", "Bearer tok42")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(search_resp.status(), StatusCode::OK);
        let hits: Vec<seshat_core::models::SearchHit> =
            serde_json::from_slice(&search_resp.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        assert!(!hits.is_empty());

        // Export JSON & CSV
        let json_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/v1/web/export/json")
                    .header("Authorization", "Bearer tok42")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(json_resp.status(), StatusCode::OK);

        let csv_resp = app
            .oneshot(
                Request::builder()
                    .uri(format!("/api/v1/web/export/csv?entity_id={demo_id}"))
                    .header("Authorization", "Bearer tok42")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(csv_resp.status(), StatusCode::OK);
    }

    #[tokio::test]
    async fn pwa_version_and_cache_headers() {
        let tmp_dir = std::env::temp_dir().join(format!(
            "seshat-pwa-test-{}-{}",
            std::process::id(),
            chrono::Utc::now().timestamp_nanos_opt().unwrap_or(0)
        ));
        std::fs::create_dir_all(tmp_dir.join("assets")).unwrap();
        std::fs::write(
            tmp_dir.join("index.html"),
            r#"<!doctype html><html><head><script type="module" crossorigin src="/assets/index-TEST123.js"></script></head><body></body></html>"#,
        )
        .unwrap();
        std::fs::write(tmp_dir.join("manifest.webmanifest"), r#"{"name":"Seshat"}"#).unwrap();
        std::fs::write(tmp_dir.join("assets/index-TEST123.js"), "console.log('ok');").unwrap();

        let store = ServerOpStore::open_in_memory().unwrap();
        let view = SeshatDb::open_in_memory().unwrap();
        let state = ServerState::new(store, view, Some("tok".into()), Some(tmp_dir.clone()));
        let app = build_router(state);

        // /api/v1/web/version returns version + entryScript with no-store
        let ver_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/v1/web/version")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(ver_resp.status(), StatusCode::OK);
        assert_eq!(
            ver_resp.headers().get(header::CACHE_CONTROL).unwrap(),
            "no-store"
        );
        let ver_json: serde_json::Value =
            serde_json::from_slice(&ver_resp.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        assert_eq!(ver_json["version"], env!("CARGO_PKG_VERSION"));
        assert_eq!(ver_json["entryScript"], "/assets/index-TEST123.js");

        // index.html & manifest get strict no-cache/no-store for iOS Standalone PWA
        let idx_resp = app
            .clone()
            .oneshot(Request::builder().uri("/").body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(idx_resp.status(), StatusCode::OK);
        assert_eq!(
            idx_resp.headers().get(header::CACHE_CONTROL).unwrap(),
            "no-cache, no-store, must-revalidate"
        );
        assert!(idx_resp.headers().get(header::ETAG).is_none());
        assert!(idx_resp.headers().get(header::LAST_MODIFIED).is_none());

        // When index.html embeds <meta name="seshat-version">, /api/v1/web/version reports that exact web bundle version
        std::fs::write(
            tmp_dir.join("index.html"),
            r#"<!doctype html><html><head><meta name="seshat-version" content="9.9.9" /><script type="module" src="/assets/index-META999.js"></script></head><body></body></html>"#,
        )
        .unwrap();
        let meta_state = ServerState::new(
            ServerOpStore::open_in_memory().unwrap(),
            SeshatDb::open_in_memory().unwrap(),
            Some("tok".into()),
            Some(tmp_dir.clone()),
        );
        let meta_app = build_router(meta_state);
        let meta_ver_resp = meta_app
            .oneshot(
                Request::builder()
                    .uri("/api/v1/web/version")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        let meta_ver_json: serde_json::Value =
            serde_json::from_slice(&meta_ver_resp.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        assert_eq!(meta_ver_json["version"], "9.9.9");
        assert_eq!(meta_ver_json["entryScript"], "/assets/index-META999.js");

        let manifest_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/manifest.webmanifest")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(manifest_resp.status(), StatusCode::OK);
        assert_eq!(
            manifest_resp.headers().get(header::CACHE_CONTROL).unwrap(),
            "no-cache, no-store, must-revalidate"
        );

        // Hashed Vite assets get immutable caching
        let asset_resp = app
            .oneshot(
                Request::builder()
                    .uri("/assets/index-TEST123.js")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(asset_resp.status(), StatusCode::OK);
        assert_eq!(
            asset_resp.headers().get(header::CACHE_CONTROL).unwrap(),
            "public, max-age=31536000, immutable"
        );

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    #[tokio::test]
    async fn web_archive_order_endpoint_archives_and_syncs() {
        let store = ServerOpStore::open_in_memory().unwrap();
        let view = SeshatDb::open_in_memory().unwrap();
        let state = ServerState::new(store, view, Some("tok42".into()), None);
        let app = build_router(state);

        let ebay_html = r#"
        <html><body><main>
          <div><span>Bestellt am</span> 24. Dez 2026</div>
          <div><span>Bestellnummer:</span> 09-12345-67890</div>
          <a href="https://www.ebay.de/usr/testshop">testshop</a>
          <a href="https://www.ebay.de/itm/336906099409">Porzellan Dogge Vintage</a>
          <dl>
            <div class="eui-label-value-line"><dt>Artikel</dt><dd>45,00 €</dd></div>
            <div class="eui-label-value-line"><dt>Versand</dt><dd>4,95 €</dd></div>
            <div class="eui-label-value-line"><dt>Gesamtbetrag</dt><dd>49,95 €</dd></div>
          </dl>
        </main></body></html>
        "#;

        let body = serde_json::json!({
            "htmlContent": ebay_html,
            "pageUrl": "https://www.ebay.de/vod/FetchOrderDetails",
            "downloadImages": false
        });

        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/web/archive/order")
                    .header("Authorization", "Bearer tok42")
                    .header("Content-Type", "application/json")
                    .body(Body::from(body.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let first: archive::ArchiveOrderResponse =
            serde_json::from_slice(&resp.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert_eq!(first.title, "Porzellan Dogge Vintage");
        assert_eq!(first.source, "ebay");
        assert_eq!(first.seller, "testshop");
        assert_eq!(first.total, "49.95 EUR");
        assert_eq!(first.purchase_date.as_deref(), Some("2026-12-24"));
        assert!(!first.updated);

        // Second archive of the same item number updates in place without duplicating
        let resp2 = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/web/archive/order")
                    .header("Authorization", "Bearer tok42")
                    .header("Content-Type", "application/json")
                    .body(Body::from(body.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp2.status(), StatusCode::OK);
        let second: archive::ArchiveOrderResponse =
            serde_json::from_slice(&resp2.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert!(second.updated);
        assert_eq!(first.entity_id, second.entity_id);
    }

    #[tokio::test]
    async fn shortcut_routes_render_dynamic_manifest_svg_and_escape_html() {
        let store = ServerOpStore::open_in_memory().unwrap();
        let view = SeshatDb::open_in_memory().unwrap();
        let app = build_router(ServerState::new(store, view, Some("tok42".into()), None));

        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/shortcut?entity=019c-test_1&title=%3Cscript%3ELuna&icon=%F0%9F%90%B6&lang=de")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let html = String::from_utf8(resp.into_body().collect().await.unwrap().to_bytes().to_vec()).unwrap();
        assert!(html.contains("&lt;script&gt;Luna"));
        assert!(!html.contains("<script>Luna"));
        assert!(html.contains("apple-mobile-web-app-title"));
        assert!(html.contains("/shortcut-manifest.webmanifest?entity=019c-test_1"));

        let m_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/shortcut-manifest.webmanifest?entity=019c-test_1&title=Luna&icon=%F0%9F%90%B6")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(m_resp.status(), StatusCode::OK);
        let manifest: serde_json::Value =
            serde_json::from_slice(&m_resp.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert_eq!(manifest["id"], "/shortcut?entity=019c-test_1");
        assert_eq!(manifest["start_url"], "/?entity=019c-test_1");
        assert_eq!(manifest["display"], "standalone");

        let svg_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/shortcut-icon.svg?icon=%F0%9F%90%B6")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(svg_resp.status(), StatusCode::OK);
        let svg = String::from_utf8(svg_resp.into_body().collect().await.unwrap().to_bytes().to_vec()).unwrap();
        assert!(svg.contains("<svg"));
        assert!(svg.contains("🐶"));

        let bad_resp = app
            .oneshot(
                Request::builder()
                    .uri("/shortcut?entity=../bad")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(bad_resp.status(), StatusCode::BAD_REQUEST);
    }

    #[tokio::test]
    async fn webhook_ingest_fact_resolves_by_title_and_slug_and_syncs() {
        let store = ServerOpStore::open_in_memory().unwrap();
        let view = SeshatDb::open_in_memory().unwrap();
        let pred = view
            .create_predicate(seshat_core::models::CreatePredicateInput {
                title: "Zählerstand".into(),
                slug: Some("zaehlerstand".into()),
                icon: Some("⚡".into()),
                color: None,
                value_type: seshat_core::models::ValueType::Number,
                temporal_mode: seshat_core::models::TemporalMode::Timeseries,
                unit: Some("kWh".into()),
                default_for_type_id: None,
                default_for_type_ids: None,
                target_type_id: None,
                target_type_ids: None,
                formula: None,
                inverse_label: None,
                cardinality: None,
                show_as_tab: None,
                hide_when_empty: None,
                options: None,
            })
            .unwrap();
        let ent = view
            .create_entity(seshat_core::models::CreateEntityInput {
                kind: seshat_core::models::EntityKind::Object,
                title: "Stromzähler".into(),
                icon: Some("🔌".into()),
                color: None,
                type_ids: None,
                doc_json: None,
            })
            .unwrap();

        let state = ServerState::new(store, view, Some("ha-tok".into()), None);
        let app = build_router(state.clone());

        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/ingest/fact")
                    .header("Authorization", "Bearer ha-tok")
                    .header("Content-Type", "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "entity": "stromzähler",
                            "predicate": "zaehlerstand",
                            "value": "6152,4",
                            "note": "Home Assistant Auto",
                            "source": "home-assistant"
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::CREATED);
        let body: serde_json::Value =
            serde_json::from_slice(&resp.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert_eq!(body["entityId"], ent.id);
        assert_eq!(body["predicateId"], pred.id);

        // Verify stored value in DB
        let detail = state.view.lock().unwrap().get_entity_detail(&ent.id).unwrap();
        let latest = detail.properties[0].latest_fact.as_ref().unwrap();
        assert!((latest.value_number.unwrap() - 6152.4).abs() < 0.001);
        assert_eq!(latest.note.as_deref(), Some("Home Assistant Auto"));
    }

    #[tokio::test]
    async fn multi_workspace_router_isolates_data_by_token() {
        let def_a = workspaces::WorkspaceDefinition {
            id: "privat".into(),
            label: "Privat".into(),
            token: "tok-privat".into(),
        };
        let def_b = workspaces::WorkspaceDefinition {
            id: "arbeit".into(),
            label: "Arbeit".into(),
            token: "tok-arbeit".into(),
        };
        let st_a = ServerState::new(
            ServerOpStore::open_in_memory().unwrap(),
            SeshatDb::open_in_memory().unwrap(),
            Some(def_a.token.clone()),
            None,
        )
        .with_workspace_meta(&def_a.id, &def_a.label, true);
        let st_b = ServerState::new(
            ServerOpStore::open_in_memory().unwrap(),
            SeshatDb::open_in_memory().unwrap(),
            Some(def_b.token.clone()),
            None,
        )
        .with_workspace_meta(&def_b.id, &def_b.label, true);

        st_a.view
            .lock()
            .unwrap()
            .create_entity(CreateEntityInput {
                kind: seshat_core::models::EntityKind::Object,
                title: "Privatobjekt".into(),
                icon: None,
                color: None,
                type_ids: None,
                doc_json: None,
            })
            .unwrap();

        let app = build_multi_workspace_router(vec![(def_a, st_a), (def_b, st_b)]);

        // Workspace A sees Privatobjekt and label "Privat"
        let ws_a = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/v1/workspaces/current")
                    .header("Authorization", "Bearer tok-privat")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(ws_a.status(), StatusCode::OK);
        let ws_a_json: serde_json::Value =
            serde_json::from_slice(&ws_a.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert_eq!(ws_a_json["id"], "privat");
        assert_eq!(ws_a_json["multiWorkspace"], true);

        // Workspace B sees 0 objects (fully isolated!) and label "Arbeit"
        let ov_b = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/v1/web/overview")
                    .header("Authorization", "Bearer tok-arbeit")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(ov_b.status(), StatusCode::OK);
        let ov_b_json: serde_json::Value =
            serde_json::from_slice(&ov_b.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert_eq!(ov_b_json["entities"].as_array().unwrap().len(), 0);

        // Wrong token is rejected with 401
        let bad = app
            .oneshot(
                Request::builder()
                    .uri("/api/v1/workspaces/current")
                    .header("Authorization", "Bearer wrong-tok")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(bad.status(), StatusCode::UNAUTHORIZED);
    }
}
