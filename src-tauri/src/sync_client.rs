use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use chrono::Utc;
use futures_util::{SinkExt, StreamExt};
use reqwest::Client;
use seshat_core::db::SeshatDb;
use seshat_core::sync::{
    HealthResponse, PullResponse, PushRequest, PushResponse, SyncConfig, SyncRunResult,
    WsNotification,
};
use tauri::{AppHandle, Emitter};
use tokio::sync::watch;
use tokio_tungstenite::tungstenite::Message;

static SYNC_RUN_LOCK: OnceLock<tokio::sync::Mutex<()>> = OnceLock::new();

fn sync_run_lock() -> &'static tokio::sync::Mutex<()> {
    SYNC_RUN_LOCK.get_or_init(|| tokio::sync::Mutex::new(()))
}

#[derive(Default)]
pub struct SyncRuntimeState {
    pub last_error: Option<String>,
    pub active_endpoint: Option<String>,
}

pub fn http_client(timeout_secs: u64) -> Result<Client, String> {
    Client::builder()
        .connect_timeout(Duration::from_secs(6))
        .timeout(Duration::from_secs(timeout_secs))
        .build()
        .map_err(|e| format!("HTTP-Client Fehler: {e}"))
}

fn normalize_endpoint(raw: &str, default_scheme: &str) -> String {
    let trimmed = raw.trim().trim_end_matches('/');
    if trimmed.is_empty() {
        return String::new();
    }
    if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
        trimmed.to_string()
    } else {
        format!("{default_scheme}://{trimmed}")
    }
}

/// Resolves the fastest reachable endpoint: tries optional LAN URL first (600ms timeout),
/// then falls back to the primary server URL.
pub async fn resolve_endpoint(cfg: &SyncConfig) -> Result<String, String> {
    let lan = normalize_endpoint(&cfg.lan_url, "http");
    let remote = normalize_endpoint(&cfg.server_url, "https");

    if lan.is_empty() && remote.is_empty() {
        return Err("Keine Sync-Server-URL konfiguriert.".into());
    }

    if !lan.is_empty() {
        if let Ok(fast_client) = Client::builder()
            .connect_timeout(Duration::from_millis(600))
            .timeout(Duration::from_millis(800))
            .build()
        {
            if let Ok(resp) = fast_client.get(format!("{lan}/health")).send().await {
                if resp.status().is_success() {
                    return Ok(lan);
                }
            }
        }
    }

    if !remote.is_empty() {
        Ok(remote)
    } else {
        Ok(lan)
    }
}

pub async fn test_connection(cfg: &SyncConfig) -> Result<HealthResponse, String> {
    let endpoint = resolve_endpoint(cfg).await?;
    let client = http_client(8)?;

    let health_resp = client
        .get(format!("{endpoint}/health"))
        .send()
        .await
        .map_err(|e| format!("Verbindung zu {endpoint} fehlgeschlagen: {e}"))?;
    if !health_resp.status().is_success() {
        return Err(format!(
            "Health-Check fehlgeschlagen: HTTP {}",
            health_resp.status()
        ));
    }
    let health: HealthResponse = health_resp
        .json()
        .await
        .map_err(|e| format!("Ungültige Health-Antwort: {e}"))?;

    if !health.configured {
        return Err(
            "Server erreichbar, aber SESHAT_SYNC_TOKEN ist auf dem Server noch nicht gesetzt (503)."
                .into(),
        );
    }

    // Verify token against pull endpoint (limit=1)
    let auth_resp = client
        .get(format!(
            "{endpoint}/api/v1/sync/pull?after_seq={}&limit=1",
            health.latest_seq
        ))
        .bearer_auth(cfg.token.trim())
        .send()
        .await
        .map_err(|e| format!("Auth-Prüfung fehlgeschlagen: {e}"))?;

    if auth_resp.status().as_u16() == 401 {
        return Err("Sync-Token wurde vom Server abgelehnt (401 Unauthorized).".into());
    }
    if auth_resp.status().as_u16() == 503 {
        return Err("Server antwortet mit 503 (SESHAT_SYNC_TOKEN fehlt).".into());
    }
    if !auth_resp.status().is_success() {
        return Err(format!(
            "Server-Fehler beim Testen: HTTP {}",
            auth_resp.status()
        ));
    }

    Ok(health)
}

pub async fn run_sync(
    db: Arc<Mutex<SeshatDb>>,
    runtime: Arc<Mutex<SyncRuntimeState>>,
    app: Option<AppHandle>,
) -> Result<SyncRunResult, String> {
    // Serialize concurrent sync triggers (WebSocket, periodic timer, window focus, manual click)
    let _sync_guard = sync_run_lock().lock().await;

    let (cfg, device_id) = {
        let guard = db.lock().map_err(|e| format!("DB lock: {e}"))?;
        (
            guard.get_sync_config().map_err(|e| e.to_string())?,
            guard.device_id().map_err(|e| e.to_string())?,
        )
    };

    if cfg.server_url.trim().is_empty() && cfg.lan_url.trim().is_empty() {
        return Err("Keine Sync-Server-URL konfiguriert.".into());
    }
    if cfg.token.trim().is_empty() {
        return Err("Kein Sync-Token konfiguriert.".into());
    }

    let endpoint = match resolve_endpoint(&cfg).await {
        Ok(ep) => ep,
        Err(e) => {
            if let Ok(mut rt) = runtime.lock() {
                rt.last_error = Some(e.clone());
            }
            return Err(e);
        }
    };

    let client = http_client(15)?;
    let mut total_pushed = 0usize;
    let mut total_pulled = 0usize;
    let mut latest_seq = {
        let guard = db.lock().map_err(|e| format!("DB lock: {e}"))?;
        guard.last_pulled_seq().map_err(|e| e.to_string())?
    };

    // 1. Push pending local ops in batches
    loop {
        let batch = {
            let guard = db.lock().map_err(|e| format!("DB lock: {e}"))?;
            guard.pending_sync_ops(200).map_err(|e| e.to_string())?
        };
        if batch.is_empty() {
            break;
        }
        let batch_len = batch.len();
        let req_body = PushRequest {
            device_id: device_id.clone(),
            ops: batch,
        };

        let resp = client
            .post(format!("{endpoint}/api/v1/sync/push"))
            .bearer_auth(cfg.token.trim())
            .json(&req_body)
            .send()
            .await
            .map_err(|e| record_err(&runtime, format!("Push fehlgeschlagen: {e}")))?;

        if !resp.status().is_success() {
            let status = resp.status();
            let text = resp.text().await.unwrap_or_default();
            return Err(record_err(
                &runtime,
                format!("Push abgelehnt (HTTP {status}): {text}"),
            ));
        }

        let push_res: PushResponse = resp
            .json()
            .await
            .map_err(|e| record_err(&runtime, format!("Push-Antwort ungültig: {e}")))?;
        latest_seq = latest_seq.max(push_res.latest_seq);

        {
            let guard = db
                .lock()
                .map_err(|e| record_err(&runtime, format!("DB lock: {e}")))?;
            guard
                .mark_ops_acked(&push_res.acked)
                .map_err(|e| record_err(&runtime, format!("Push-Bestätigung fehlgeschlagen: {e}")))?;
        }
        total_pushed += batch_len;
        if batch_len < 200 {
            break;
        }
    }

    // 2. Pull remote ops until caught up
    loop {
        let after_seq = {
            let guard = db.lock().map_err(|e| format!("DB lock: {e}"))?;
            guard.last_pulled_seq().map_err(|e| e.to_string())?
        };

        let resp = client
            .get(format!(
                "{endpoint}/api/v1/sync/pull?after_seq={after_seq}&limit=500"
            ))
            .bearer_auth(cfg.token.trim())
            .send()
            .await
            .map_err(|e| record_err(&runtime, format!("Pull fehlgeschlagen: {e}")))?;

        if !resp.status().is_success() {
            let status = resp.status();
            let text = resp.text().await.unwrap_or_default();
            return Err(record_err(
                &runtime,
                format!("Pull abgelehnt (HTTP {status}): {text}"),
            ));
        }

        let pull_res: PullResponse = resp
            .json()
            .await
            .map_err(|e| record_err(&runtime, format!("Pull-Antwort ungültig: {e}")))?;
        latest_seq = latest_seq.max(pull_res.latest_seq);

        if !pull_res.ops.is_empty() {
            let guard = db
                .lock()
                .map_err(|e| record_err(&runtime, format!("DB lock: {e}")))?;
            let applied = guard
                .apply_remote_ops(&pull_res.ops)
                .map_err(|e| record_err(&runtime, format!("Sync-Daten konnten nicht angewendet werden: {e}")))?;
            total_pulled += applied;
        }

        if !pull_res.has_more {
            break;
        }
    }

    let synced_at = Utc::now().to_rfc3339();
    {
        let guard = db
            .lock()
            .map_err(|e| record_err(&runtime, format!("DB lock: {e}")))?;
        guard
            .record_sync_success(&synced_at)
            .map_err(|e| record_err(&runtime, format!("Sync-Status konnte nicht gespeichert werden: {e}")))?;
    }
    if let Ok(mut rt) = runtime.lock() {
        rt.last_error = None;
        rt.active_endpoint = Some(endpoint.clone());
    }

    let result = SyncRunResult {
        pushed: total_pushed,
        pulled: total_pulled,
        latest_seq,
        synced_at,
        endpoint,
    };

    if let Some(handle) = app {
        let _ = handle.emit("seshat:synced", &result);
    }

    Ok(result)
}

fn record_err(runtime: &Arc<Mutex<SyncRuntimeState>>, msg: String) -> String {
    if let Ok(mut rt) = runtime.lock() {
        rt.last_error = Some(msg.clone());
    }
    msg
}

fn to_ws_url(http_url: &str, token: &str) -> Option<String> {
    let base = if let Some(rest) = http_url.strip_prefix("https://") {
        format!("wss://{rest}")
    } else if let Some(rest) = http_url.strip_prefix("http://") {
        format!("ws://{rest}")
    } else {
        return None;
    };
    Some(format!("{base}/api/v1/sync/ws?token={token}"))
}

/// Spawns a resilient background WebSocket listener that triggers live pull whenever another
/// device pushes new ops to `seshat-server`.
pub fn spawn_ws_listener(
    db: Arc<Mutex<SeshatDb>>,
    runtime: Arc<Mutex<SyncRuntimeState>>,
    app: AppHandle,
    mut restart_rx: watch::Receiver<u64>,
) {
    tauri::async_runtime::spawn(async move {
        let mut backoff_secs = 2u64;
        loop {
            let (cfg, device_id) = {
                match db.lock() {
                    Ok(g) => (g.get_sync_config().ok(), g.device_id().ok()),
                    Err(_) => (None, None),
                }
            };

            let (Some(cfg), Some(device_id)) = (cfg, device_id) else {
                tokio::time::sleep(Duration::from_secs(5)).await;
                continue;
            };

            if !cfg.auto_sync
                || cfg.token.trim().is_empty()
                || (cfg.server_url.trim().is_empty() && cfg.lan_url.trim().is_empty())
            {
                let _ = restart_rx.changed().await;
                backoff_secs = 2;
                continue;
            }

            // Initial catch-up sync before listening
            let _ = run_sync(db.clone(), runtime.clone(), Some(app.clone())).await;

            let endpoint = match resolve_endpoint(&cfg).await {
                Ok(ep) => ep,
                Err(_) => {
                    tokio::select! {
                        _ = tokio::time::sleep(Duration::from_secs(backoff_secs)) => {}
                        _ = restart_rx.changed() => { backoff_secs = 2; }
                    }
                    backoff_secs = (backoff_secs * 2).min(30);
                    continue;
                }
            };

            let Some(ws_url) = to_ws_url(&endpoint, cfg.token.trim()) else {
                let _ = restart_rx.changed().await;
                continue;
            };

            let connect_res = tokio::time::timeout(
                Duration::from_secs(10),
                tokio_tungstenite::connect_async(&ws_url),
            )
            .await;

            match connect_res {
                Ok(Ok((mut ws_stream, _))) => {
                    backoff_secs = 2;
                    let mut last_pong = Instant::now();
                    let mut last_wall = Utc::now();

                    let mut ping_interval = tokio::time::interval(Duration::from_secs(30));
                    ping_interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
                    ping_interval.tick().await; // consume immediate first tick

                    // Periodic safety-net catch-up sync every 60s even while WebSocket is connected
                    let mut fallback_sync_interval = tokio::time::interval(Duration::from_secs(60));
                    fallback_sync_interval
                        .set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
                    fallback_sync_interval.tick().await; // consume immediate first tick

                    loop {
                        tokio::select! {
                            _ = restart_rx.changed() => {
                                break;
                            }
                            _ = ping_interval.tick() => {
                                // Detect OS sleep/suspend via wall-clock jump (> 45s between 30s ticks)
                                // or stale half-open TCP sockets (> 75s without any response/pong).
                                let now_wall = Utc::now();
                                let wall_jump_secs = (now_wall - last_wall).num_seconds();
                                last_wall = now_wall;
                                if wall_jump_secs > 45 || last_pong.elapsed() > Duration::from_secs(75) {
                                    break;
                                }
                                if tokio::time::timeout(
                                    Duration::from_secs(8),
                                    ws_stream.send(Message::Ping(Vec::new().into())),
                                )
                                .await
                                .is_err()
                                {
                                    break;
                                }
                            }
                            _ = fallback_sync_interval.tick() => {
                                let _ = run_sync(db.clone(), runtime.clone(), Some(app.clone())).await;
                            }
                            msg = ws_stream.next() => {
                                match msg {
                                    Some(Ok(Message::Text(text))) => {
                                        last_pong = Instant::now();
                                        if let Ok(notif) = serde_json::from_str::<WsNotification>(&text) {
                                            if notif.from_device != device_id {
                                                let _ = run_sync(db.clone(), runtime.clone(), Some(app.clone())).await;
                                            }
                                        }
                                    }
                                    Some(Ok(Message::Ping(data))) => {
                                        last_pong = Instant::now();
                                        if ws_stream.send(Message::Pong(data)).await.is_err() {
                                            break;
                                        }
                                    }
                                    Some(Ok(Message::Pong(_))) => {
                                        last_pong = Instant::now();
                                    }
                                    Some(Ok(Message::Close(_))) | None => break,
                                    Some(Err(_)) => break,
                                    _ => {}
                                }
                            }
                        }
                    }
                }
                Ok(Err(_)) | Err(_) => {
                    tokio::select! {
                        _ = tokio::time::sleep(Duration::from_secs(backoff_secs)) => {}
                        _ = restart_rx.changed() => { backoff_secs = 2; }
                    }
                    backoff_secs = (backoff_secs * 2).min(30);
                }
            }
        }
    });
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NextcloudBirthdayStatus {
    pub configured: bool,
    pub synced: bool,
    pub calendar: String,
    pub calendar_label: String,
    pub event_uid: String,
    pub date: Option<String>,
    pub summary: Option<String>,
}

#[derive(Debug, Clone, Default, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncBirthdayRequest {
    pub date: Option<String>,
    pub title: Option<String>,
    pub type_names: Option<Vec<String>>,
}

async fn send_birthday_request(
    cfg: &SyncConfig,
    method: reqwest::Method,
    entity_id: &str,
    body: Option<&SyncBirthdayRequest>,
) -> Result<NextcloudBirthdayStatus, String> {
    let endpoint = resolve_endpoint(cfg).await?;
    let token = cfg.token.trim();
    if token.is_empty() {
        return Err("Kein Sync-Token konfiguriert.".into());
    }

    let client = http_client(15)?;
    let url = format!("{endpoint}/api/v1/web/entities/{entity_id}/nextcloud-birthday");
    let mut req = client.request(method, &url).bearer_auth(token);
    if let Some(payload) = body {
        req = req.json(payload);
    }

    let resp = req
        .send()
        .await
        .map_err(|e| format!("Seshat-Server nicht erreichbar: {e}"))?;
    let status = resp.status();
    let text = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        if let Ok(v) = serde_json::from_str::<serde_json::Value>(&text) {
            if let Some(msg) = v.get("error").and_then(|e| e.as_str()) {
                return Err(msg.to_string());
            }
        }
        return Err(format!("Server-Fehler (HTTP {status})"));
    }
    serde_json::from_str(&text).map_err(|e| format!("Ungültige Server-Antwort: {e}"))
}

pub async fn get_nextcloud_birthday_status(
    cfg: &SyncConfig,
    entity_id: &str,
) -> Result<NextcloudBirthdayStatus, String> {
    if cfg.token.trim().is_empty()
        || (cfg.server_url.trim().is_empty() && cfg.lan_url.trim().is_empty())
    {
        return Ok(NextcloudBirthdayStatus {
            configured: false,
            synced: false,
            calendar: String::new(),
            calendar_label: String::new(),
            event_uid: format!("seshat-birthday-{entity_id}"),
            date: None,
            summary: None,
        });
    }
    send_birthday_request(cfg, reqwest::Method::GET, entity_id, None).await
}

pub async fn sync_nextcloud_birthday(
    cfg: &SyncConfig,
    entity_id: &str,
    req: &SyncBirthdayRequest,
) -> Result<NextcloudBirthdayStatus, String> {
    send_birthday_request(cfg, reqwest::Method::POST, entity_id, Some(req)).await
}

pub async fn delete_nextcloud_birthday(
    cfg: &SyncConfig,
    entity_id: &str,
) -> Result<NextcloudBirthdayStatus, String> {
    send_birthday_request(cfg, reqwest::Method::DELETE, entity_id, None).await
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct JournalTaskSyncAction {
    pub summary: String,
    pub due: Option<String>,
    pub action: String,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct JournalTaskSyncResult {
    pub status: String,
    pub journal_id: String,
    pub journal_title: String,
    pub scanned_checkboxes: usize,
    pub created_in_nextcloud: usize,
    pub linked_existing: usize,
    pub completed_in_nextcloud: usize,
    pub completed_in_anytype: usize,
    pub completed_in_seshat: usize,
    pub results: Vec<JournalTaskSyncAction>,
}

#[derive(Debug, Clone, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerOcrResponse {
    pub text: String,
    pub method: String,
}

pub async fn ocr_attachment_on_server(
    cfg: &SyncConfig,
    attachment_id: &str,
    force_ai: bool,
) -> Result<ServerOcrResponse, String> {
    let endpoint = resolve_endpoint(cfg).await?;
    let token = cfg.token.trim();
    if token.is_empty() {
        return Err("Kein Sync-Token konfiguriert.".into());
    }
    let client = http_client(90)?;
    let url = format!("{endpoint}/api/v1/web/attachments/{attachment_id}/ocr");
    let resp = client
        .post(&url)
        .bearer_auth(token)
        .json(&serde_json::json!({ "forceAi": force_ai }))
        .send()
        .await
        .map_err(|e| format!("Seshat-Server nicht erreichbar: {e}"))?;
    let status = resp.status();
    let text = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        if let Ok(v) = serde_json::from_str::<serde_json::Value>(&text) {
            if let Some(msg) = v.get("error").and_then(|e| e.as_str()) {
                return Err(msg.to_string());
            }
        }
        return Err(format!("Server-OCR fehlgeschlagen (HTTP {status})"));
    }
    serde_json::from_str(&text).map_err(|e| format!("Ungültige OCR-Antwort: {e}"))
}

pub async fn transcribe_attachment_on_server(
    cfg: &SyncConfig,
    attachment_id: &str,
    force_cloud: bool,
) -> Result<ServerOcrResponse, String> {
    let endpoint = resolve_endpoint(cfg).await?;
    let token = cfg.token.trim();
    if token.is_empty() {
        return Err("Kein Sync-Token konfiguriert.".into());
    }
    let client = http_client(180)?;
    let url = format!("{endpoint}/api/v1/web/attachments/{attachment_id}/transcribe");
    let resp = client
        .post(&url)
        .bearer_auth(token)
        .json(&serde_json::json!({ "forceCloud": force_cloud }))
        .send()
        .await
        .map_err(|e| format!("Seshat-Server nicht erreichbar: {e}"))?;
    let status = resp.status();
    let text = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        if let Ok(v) = serde_json::from_str::<serde_json::Value>(&text) {
            if let Some(msg) = v.get("error").and_then(|e| e.as_str()) {
                return Err(msg.to_string());
            }
        }
        return Err(format!("Audio-Transkription fehlgeschlagen (HTTP {status})"));
    }
    serde_json::from_str(&text).map_err(|e| format!("Ungültige Transkriptions-Antwort: {e}"))
}

pub async fn sync_imap_on_server(cfg: &SyncConfig) -> Result<serde_json::Value, String> {
    let endpoint = resolve_endpoint(cfg).await?;
    let token = cfg.token.trim();
    if token.is_empty() {
        return Err("Kein Sync-Token konfiguriert.".into());
    }
    let client = http_client(120)?;
    let url = format!("{endpoint}/api/v1/web/imap/sync");
    let resp = client
        .post(&url)
        .bearer_auth(token)
        .send()
        .await
        .map_err(|e| format!("Seshat-Server nicht erreichbar: {e}"))?;
    let status = resp.status();
    let text = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        if let Ok(v) = serde_json::from_str::<serde_json::Value>(&text) {
            if let Some(msg) = v.get("error").and_then(|e| e.as_str()) {
                return Err(msg.to_string());
            }
        }
        return Err(format!("IMAP-Abruf fehlgeschlagen (HTTP {status})"));
    }
    serde_json::from_str(&text).map_err(|e| format!("Ungültige IMAP-Antwort: {e}"))
}

pub async fn sync_journal_nextcloud_tasks(
    cfg: &SyncConfig,
) -> Result<JournalTaskSyncResult, String> {
    let endpoint = resolve_endpoint(cfg).await?;
    let token = cfg.token.trim();
    if token.is_empty() {
        return Err("Kein Sync-Token konfiguriert.".into());
    }
    let client = http_client(25)?;
    let url = format!("{endpoint}/api/v1/web/journal/sync-nextcloud");
    let resp = client
        .post(&url)
        .bearer_auth(token)
        .send()
        .await
        .map_err(|e| format!("Seshat-Server nicht erreichbar: {e}"))?;
    let status = resp.status();
    let text = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        if let Ok(v) = serde_json::from_str::<serde_json::Value>(&text) {
            if let Some(msg) = v.get("error").and_then(|e| e.as_str()) {
                return Err(msg.to_string());
            }
        }
        return Err(format!("Server-Fehler (HTTP {status})"));
    }
    serde_json::from_str(&text).map_err(|e| format!("Ungültige Server-Antwort: {e}"))
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NextcloudTaskItem {
    pub uid: String,
    pub href: String,
    pub summary: String,
    pub status: String,
    pub completed: bool,
    pub due_date: Option<String>,
    pub completed_at: Option<String>,
    pub linked_entity_id: Option<String>,
    pub linked_entity_title: Option<String>,
    pub linked_entity_icon: Option<String>,
    pub in_current_month_journal: bool,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JournalCheckboxSyncStatus {
    pub journal_id: String,
    pub journal_title: String,
    pub object_id: String,
    pub object_title: String,
    pub object_icon: String,
    pub checked: bool,
    pub due_date: Option<String>,
    pub in_nextcloud: bool,
    pub nextcloud_completed: bool,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NextcloudTasksOverview {
    pub configured: bool,
    pub tasks_calendar: String,
    pub nextcloud_tasks_url: Option<String>,
    pub nextcloud_calendar_url: Option<String>,
    pub tasks: Vec<NextcloudTaskItem>,
    pub journal_checkboxes: Vec<JournalCheckboxSyncStatus>,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToggleNextcloudTaskRequest {
    pub href: String,
    pub completed: bool,
    pub linked_entity_id: Option<String>,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToggleNextcloudTaskResult {
    pub ok: bool,
    pub href: String,
    pub completed: bool,
    pub checked_in_seshat: usize,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RescheduleTaskEntry {
    pub href: String,
    pub due_date: Option<String>,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RescheduleNextcloudTasksRequest {
    pub items: Vec<RescheduleTaskEntry>,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RescheduleTaskItemResult {
    pub href: String,
    pub due_date: Option<String>,
    pub ok: bool,
    pub error: Option<String>,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RescheduleNextcloudTasksResult {
    pub ok: bool,
    pub updated: usize,
    pub failed: usize,
    pub results: Vec<RescheduleTaskItemResult>,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchToggleNextcloudTasksRequest {
    pub items: Vec<ToggleNextcloudTaskRequest>,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchToggleNextcloudTasksResult {
    pub ok: bool,
    pub updated: usize,
    pub failed: usize,
    pub checked_in_seshat: usize,
    pub results: Vec<ToggleNextcloudTaskResult>,
}

pub async fn get_nextcloud_tasks(cfg: &SyncConfig) -> Result<NextcloudTasksOverview, String> {
    if cfg.token.trim().is_empty()
        || (cfg.server_url.trim().is_empty() && cfg.lan_url.trim().is_empty())
    {
        return Ok(NextcloudTasksOverview {
            configured: false,
            tasks_calendar: String::new(),
            nextcloud_tasks_url: None,
            nextcloud_calendar_url: None,
            tasks: Vec::new(),
            journal_checkboxes: Vec::new(),
        });
    }
    let endpoint = resolve_endpoint(cfg).await?;
    let token = cfg.token.trim();
    let client = http_client(20)?;
    let url = format!("{endpoint}/api/v1/web/nextcloud/tasks");
    let resp = client
        .get(&url)
        .bearer_auth(token)
        .send()
        .await
        .map_err(|e| format!("Seshat-Server nicht erreichbar: {e}"))?;
    let status = resp.status();
    let text = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        if let Ok(v) = serde_json::from_str::<serde_json::Value>(&text) {
            if let Some(msg) = v.get("error").and_then(|e| e.as_str()) {
                return Err(msg.to_string());
            }
        }
        return Err(format!("Server-Fehler (HTTP {status})"));
    }
    serde_json::from_str(&text).map_err(|e| format!("Ungültige Server-Antwort: {e}"))
}

pub async fn toggle_nextcloud_task(
    cfg: &SyncConfig,
    req: &ToggleNextcloudTaskRequest,
) -> Result<ToggleNextcloudTaskResult, String> {
    let endpoint = resolve_endpoint(cfg).await?;
    let token = cfg.token.trim();
    if token.is_empty() {
        return Err("Kein Sync-Token konfiguriert.".into());
    }
    let client = http_client(20)?;
    let url = format!("{endpoint}/api/v1/web/nextcloud/tasks/toggle");
    let resp = client
        .post(&url)
        .bearer_auth(token)
        .json(req)
        .send()
        .await
        .map_err(|e| format!("Seshat-Server nicht erreichbar: {e}"))?;
    let status = resp.status();
    let text = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        if let Ok(v) = serde_json::from_str::<serde_json::Value>(&text) {
            if let Some(msg) = v.get("error").and_then(|e| e.as_str()) {
                return Err(msg.to_string());
            }
        }
        return Err(format!("Server-Fehler (HTTP {status})"));
    }
    serde_json::from_str(&text).map_err(|e| format!("Ungültige Server-Antwort: {e}"))
}

pub async fn batch_toggle_nextcloud_tasks(
    cfg: &SyncConfig,
    req: &BatchToggleNextcloudTasksRequest,
) -> Result<BatchToggleNextcloudTasksResult, String> {
    let endpoint = resolve_endpoint(cfg).await?;
    let token = cfg.token.trim();
    if token.is_empty() {
        return Err("Kein Sync-Token konfiguriert.".into());
    }
    let client = http_client(30)?;
    let url = format!("{endpoint}/api/v1/web/nextcloud/tasks/batch-toggle");
    let resp = client
        .post(&url)
        .bearer_auth(token)
        .json(req)
        .send()
        .await
        .map_err(|e| format!("Seshat-Server nicht erreichbar: {e}"))?;
    let status = resp.status();
    let text = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        if let Ok(v) = serde_json::from_str::<serde_json::Value>(&text) {
            if let Some(msg) = v.get("error").and_then(|e| e.as_str()) {
                return Err(msg.to_string());
            }
        }
        return Err(format!("Server-Fehler (HTTP {status})"));
    }
    serde_json::from_str(&text).map_err(|e| format!("Ungültige Server-Antwort: {e}"))
}

pub async fn reschedule_nextcloud_tasks(
    cfg: &SyncConfig,
    req: &RescheduleNextcloudTasksRequest,
) -> Result<RescheduleNextcloudTasksResult, String> {
    let endpoint = resolve_endpoint(cfg).await?;
    let token = cfg.token.trim();
    if token.is_empty() {
        return Err("Kein Sync-Token konfiguriert.".into());
    }
    let client = http_client(30)?;
    let url = format!("{endpoint}/api/v1/web/nextcloud/tasks/reschedule");
    let resp = client
        .post(&url)
        .bearer_auth(token)
        .json(req)
        .send()
        .await
        .map_err(|e| format!("Seshat-Server nicht erreichbar: {e}"))?;
    let status = resp.status();
    let text = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        if let Ok(v) = serde_json::from_str::<serde_json::Value>(&text) {
            if let Some(msg) = v.get("error").and_then(|e| e.as_str()) {
                return Err(msg.to_string());
            }
        }
        return Err(format!("Server-Fehler (HTTP {status})"));
    }
    serde_json::from_str(&text).map_err(|e| format!("Ungültige Server-Antwort: {e}"))
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssistantStatus {
    pub configured: bool,
    pub provider: String,
    pub model: String,
    #[serde(default)]
    pub sensitive_configured: bool,
    #[serde(default)]
    pub sensitive_provider: String,
    #[serde(default)]
    pub sensitive_model: String,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssistantChatMessage {
    pub role: String,
    pub text: String,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssistantChatRequest {
    pub messages: Vec<AssistantChatMessage>,
    pub locale: Option<String>,
    pub active_entity_id: Option<String>,
    pub active_entity_title: Option<String>,
    #[serde(default)]
    pub include_sensitive: bool,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssistantActionLog {
    pub tool: String,
    pub summary: String,
    pub entity_id: Option<String>,
    pub entity_title: Option<String>,
    pub mutated: bool,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssistantChatResponse {
    pub reply: String,
    pub model: String,
    pub actions: Vec<AssistantActionLog>,
    pub mutated: bool,
    #[serde(default)]
    pub sensitive_mode: bool,
}

pub async fn get_assistant_status(cfg: &SyncConfig) -> Result<AssistantStatus, String> {
    if cfg.token.trim().is_empty()
        || (cfg.server_url.trim().is_empty() && cfg.lan_url.trim().is_empty())
    {
        return Ok(AssistantStatus {
            configured: false,
            provider: "gemini".to_string(),
            model: "gemini-3.5-flash-lite".to_string(),
            sensitive_configured: false,
            sensitive_provider: "ollama".to_string(),
            sensitive_model: "qwen2.5:7b".to_string(),
        });
    }
    let endpoint = resolve_endpoint(cfg).await?;
    let token = cfg.token.trim();
    let client = http_client(10)?;
    let url = format!("{endpoint}/api/v1/web/assistant/status");
    let resp = client
        .get(&url)
        .bearer_auth(token)
        .send()
        .await
        .map_err(|e| format!("Seshat-Server nicht erreichbar: {e}"))?;
    let status = resp.status();
    let text = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        return Ok(AssistantStatus {
            configured: false,
            provider: "gemini".to_string(),
            model: "gemini-3.5-flash-lite".to_string(),
            sensitive_configured: false,
            sensitive_provider: "ollama".to_string(),
            sensitive_model: "qwen2.5:7b".to_string(),
        });
    }
    serde_json::from_str(&text).map_err(|e| format!("Ungültige Server-Antwort: {e}"))
}

pub async fn chat_with_assistant(
    cfg: &SyncConfig,
    req: &AssistantChatRequest,
) -> Result<AssistantChatResponse, String> {
    let endpoint = resolve_endpoint(cfg).await?;
    let token = cfg.token.trim();
    if token.is_empty() {
        return Err("Kein Sync-Token konfiguriert.".into());
    }
    let client = http_client(190)?;
    let url = format!("{endpoint}/api/v1/web/assistant/chat");
    let resp = client
        .post(&url)
        .bearer_auth(token)
        .json(req)
        .send()
        .await
        .map_err(|e| format!("Seshat-Server nicht erreichbar: {e}"))?;
    let status = resp.status();
    let text = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        if let Ok(v) = serde_json::from_str::<serde_json::Value>(&text) {
            if let Some(msg) = v.get("error").and_then(|e| e.as_str()) {
                return Err(msg.to_string());
            }
        }
        return Err(format!("Server-Fehler (HTTP {status})"));
    }
    serde_json::from_str(&text).map_err(|e| format!("Ungültige Server-Antwort: {e}"))
}

pub async fn get_server_settings(cfg: &SyncConfig) -> Result<serde_json::Value, String> {
    let endpoint = resolve_endpoint(cfg).await?;
    let token = cfg.token.trim();
    if token.is_empty() {
        return Err("Kein Sync-Token konfiguriert. Bitte zuerst unter Sync-Einstellungen mit dem Server verbinden.".into());
    }
    let client = http_client(15)?;
    let url = format!("{endpoint}/api/v1/web/settings");
    let resp = client
        .get(&url)
        .bearer_auth(token)
        .send()
        .await
        .map_err(|e| format!("Seshat-Server nicht erreichbar: {e}"))?;
    let status = resp.status();
    let text = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(format!("Server-Fehler (HTTP {status})"));
    }
    serde_json::from_str(&text).map_err(|e| format!("Ungültige Server-Antwort: {e}"))
}

pub async fn update_server_settings(
    cfg: &SyncConfig,
    payload: &serde_json::Value,
) -> Result<serde_json::Value, String> {
    let endpoint = resolve_endpoint(cfg).await?;
    let token = cfg.token.trim();
    if token.is_empty() {
        return Err("Kein Sync-Token konfiguriert.".into());
    }
    let client = http_client(15)?;
    let url = format!("{endpoint}/api/v1/web/settings");
    let resp = client
        .put(&url)
        .bearer_auth(token)
        .json(payload)
        .send()
        .await
        .map_err(|e| format!("Seshat-Server nicht erreichbar: {e}"))?;
    let status = resp.status();
    let text = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        if let Ok(v) = serde_json::from_str::<serde_json::Value>(&text) {
            if let Some(msg) = v.get("error").and_then(|e| e.as_str()) {
                return Err(msg.to_string());
            }
        }
        return Err(format!("Server-Fehler (HTTP {status})"));
    }
    serde_json::from_str(&text).map_err(|e| format!("Ungültige Server-Antwort: {e}"))
}

pub async fn test_server_integration(
    cfg: &SyncConfig,
    kind: &str,
    draft: Option<&serde_json::Value>,
) -> Result<serde_json::Value, String> {
    let endpoint = resolve_endpoint(cfg).await?;
    let token = cfg.token.trim();
    if token.is_empty() {
        return Err("Kein Sync-Token konfiguriert.".into());
    }
    let path = match kind {
        "ai" => "/api/v1/web/settings/test-ai",
        "sensitive_ai" => "/api/v1/web/settings/test-sensitive-ai",
        "immich" => "/api/v1/web/settings/test-immich",
        "transcription" => "/api/v1/web/settings/test-transcription",
        "imap" => "/api/v1/web/settings/test-imap",
        "weather" => "/api/v1/web/settings/test-weather",
        _ => "/api/v1/web/settings/test-caldav",
    };
    let timeout = if kind == "sensitive_ai" { 95 } else { 30 };
    let client = http_client(timeout)?;
    let url = format!("{endpoint}{path}");
    let mut req = client.post(&url).bearer_auth(token);
    if let Some(payload) = draft {
        req = req.json(payload);
    }
    let resp = req
        .send()
        .await
        .map_err(|e| format!("Seshat-Server nicht erreichbar: {e}"))?;
    let status = resp.status();
    let text = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(format!("Server-Fehler (HTTP {status})"));
    }
    serde_json::from_str(&text).map_err(|e| format!("Ungültige Server-Antwort: {e}"))
}

pub async fn list_ai_models(
    cfg: &SyncConfig,
    draft: Option<&serde_json::Value>,
    target: Option<&str>,
) -> Result<serde_json::Value, String> {
    let endpoint = resolve_endpoint(cfg).await?;
    let token = cfg.token.trim();
    if token.is_empty() {
        return Err("Kein Sync-Token konfiguriert.".into());
    }
    let path = if target == Some("sensitive") {
        "/api/v1/web/settings/sensitive-ai-models"
    } else {
        "/api/v1/web/settings/ai-models"
    };
    let client = http_client(25)?;
    let url = format!("{endpoint}{path}");
    let mut req = client.post(&url).bearer_auth(token);
    if let Some(payload) = draft {
        req = req.json(payload);
    }
    let resp = req
        .send()
        .await
        .map_err(|e| format!("Seshat-Server nicht erreichbar: {e}"))?;
    let status = resp.status();
    let text = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        if let Ok(v) = serde_json::from_str::<serde_json::Value>(&text) {
            if let Some(msg) = v.get("error").and_then(|e| e.as_str()) {
                return Err(msg.to_string());
            }
        }
        return Err(format!("Server-Fehler (HTTP {status})"));
    }
    serde_json::from_str(&text).map_err(|e| format!("Ungültige Server-Antwort: {e}"))
}

pub async fn get_immich_day_photos(
    cfg: &SyncConfig,
    date: &str,
    from: Option<&str>,
    to: Option<&str>,
) -> Result<serde_json::Value, String> {
    if cfg.token.trim().is_empty()
        || (cfg.server_url.trim().is_empty() && cfg.lan_url.trim().is_empty())
    {
        return Ok(serde_json::json!({
            "configured": false,
            "dayKey": date,
            "publicUrl": "",
            "photos": []
        }));
    }
    let endpoint = resolve_endpoint(cfg).await?;
    let token = cfg.token.trim();
    let client = http_client(15)?;
    let mut url = format!("{endpoint}/api/v1/web/immich/day?date={date}");
    if let Some(f) = from.filter(|s| !s.is_empty()) {
        url.push_str("&from=");
        url.push_str(f);
    }
    if let Some(t) = to.filter(|s| !s.is_empty()) {
        url.push_str("&to=");
        url.push_str(t);
    }
    let resp = client
        .get(&url)
        .bearer_auth(token)
        .send()
        .await
        .map_err(|e| format!("Seshat-Server nicht erreichbar: {e}"))?;
    let status = resp.status();
    let text = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(format!("Immich-Abruf fehlgeschlagen (HTTP {status})"));
    }
    serde_json::from_str(&text).map_err(|e| format!("Ungültige Server-Antwort: {e}"))
}

pub async fn get_immich_asset_data(
    cfg: &SyncConfig,
    asset_id: &str,
    size: &str,
) -> Result<serde_json::Value, String> {
    let endpoint = resolve_endpoint(cfg).await?;
    let token = cfg.token.trim();
    if token.is_empty() {
        return Err("Kein Sync-Token konfiguriert.".into());
    }
    let clean_size = if size == "preview" { "preview" } else { "thumbnail" };
    let client = http_client(25)?;
    let url = format!("{endpoint}/api/v1/web/immich/assets/{asset_id}/data?size={clean_size}");
    let resp = client
        .get(&url)
        .bearer_auth(token)
        .send()
        .await
        .map_err(|e| format!("Seshat-Server nicht erreichbar: {e}"))?;
    let status = resp.status();
    let text = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(format!("Immich-Bildabruf fehlgeschlagen (HTTP {status})"));
    }
    serde_json::from_str(&text).map_err(|e| format!("Ungültige Server-Antwort: {e}"))
}

pub async fn get_weather_day(
    cfg: &SyncConfig,
    date: &str,
) -> Result<serde_json::Value, String> {
    if cfg.token.trim().is_empty()
        || (cfg.server_url.trim().is_empty() && cfg.lan_url.trim().is_empty())
    {
        return Ok(serde_json::json!({
            "configured": false,
            "enabled": false,
            "locationName": "",
            "stationName": null,
            "date": date,
            "dayKind": "today",
            "writeJournalFacts": false,
            "liveForecast": null,
            "rainAlert": null,
            "snapshots": [],
            "actual": null,
            "comparisons": [],
            "error": null
        }));
    }
    let endpoint = resolve_endpoint(cfg).await?;
    let client = http_client(25)?;
    let url = format!("{endpoint}/api/v1/web/weather/day?date={date}");
    let resp = client
        .get(&url)
        .bearer_auth(cfg.token.trim())
        .send()
        .await
        .map_err(|e| format!("Seshat-Server nicht erreichbar: {e}"))?;
    let status = resp.status();
    let text = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(format!("Wetter-Abruf fehlgeschlagen (HTTP {status})"));
    }
    serde_json::from_str(&text).map_err(|e| format!("Ungültige Server-Antwort: {e}"))
}

pub async fn get_weather_accuracy(
    cfg: &SyncConfig,
    days: usize,
) -> Result<serde_json::Value, String> {
    let endpoint = resolve_endpoint(cfg).await?;
    let client = http_client(15)?;
    let url = format!("{endpoint}/api/v1/web/weather/accuracy?days={days}");
    let resp = client
        .get(&url)
        .bearer_auth(cfg.token.trim())
        .send()
        .await
        .map_err(|e| format!("Seshat-Server nicht erreichbar: {e}"))?;
    let status = resp.status();
    let text = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(format!("Wetter-Statistik fehlgeschlagen (HTTP {status})"));
    }
    serde_json::from_str(&text).map_err(|e| format!("Ungültige Server-Antwort: {e}"))
}

pub async fn geocode_weather_location(
    cfg: &SyncConfig,
    query: &str,
) -> Result<serde_json::Value, String> {
    let endpoint = resolve_endpoint(cfg).await?;
    let client = http_client(12)?;
    let url = format!("{endpoint}/api/v1/web/weather/geocode");
    let resp = client
        .get(&url)
        .query(&[("q", query)])
        .bearer_auth(cfg.token.trim())
        .send()
        .await
        .map_err(|e| format!("Seshat-Server nicht erreichbar: {e}"))?;
    let status = resp.status();
    let text = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(format!("Ortssuche fehlgeschlagen (HTTP {status})"));
    }
    serde_json::from_str(&text).map_err(|e| format!("Ungültige Server-Antwort: {e}"))
}

pub async fn sync_weather_now(cfg: &SyncConfig) -> Result<serde_json::Value, String> {
    let endpoint = resolve_endpoint(cfg).await?;
    let client = http_client(30)?;
    let url = format!("{endpoint}/api/v1/web/weather/sync");
    let resp = client
        .post(&url)
        .bearer_auth(cfg.token.trim())
        .send()
        .await
        .map_err(|e| format!("Seshat-Server nicht erreichbar: {e}"))?;
    let status = resp.status();
    let text = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(format!("Wetter-Sync fehlgeschlagen (HTTP {status}): {text}"));
    }
    serde_json::from_str(&text).map_err(|e| format!("Ungültige Server-Antwort: {e}"))
}

pub async fn write_weather_day_facts(
    cfg: &SyncConfig,
    date: &str,
) -> Result<serde_json::Value, String> {
    let endpoint = resolve_endpoint(cfg).await?;
    let client = http_client(20)?;
    let url = format!("{endpoint}/api/v1/web/weather/write-day-facts?date={date}");
    let resp = client
        .post(&url)
        .bearer_auth(cfg.token.trim())
        .send()
        .await
        .map_err(|e| format!("Seshat-Server nicht erreichbar: {e}"))?;
    let status = resp.status();
    let text = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(format!("Journal-Wetter-Facts fehlgeschlagen (HTTP {status}): {text}"));
    }
    serde_json::from_str(&text).map_err(|e| format!("Ungültige Server-Antwort: {e}"))
}

fn parse_server_err(status: reqwest::StatusCode, text: &str) -> String {
    if let Ok(v) = serde_json::from_str::<serde_json::Value>(text) {
        if let Some(msg) = v.get("error").and_then(|e| e.as_str()) {
            return msg.to_string();
        }
    }
    format!("Server-Fehler (HTTP {status})")
}

fn percent_encode_query(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for b in raw.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{:02X}", b));
        }
    }
    out
}

pub async fn list_carddav_contacts(
    cfg: &SyncConfig,
    query: Option<&str>,
) -> Result<serde_json::Value, String> {
    let endpoint = resolve_endpoint(cfg).await?;
    let token = cfg.token.trim();
    if token.is_empty() {
        return Err("Kein Sync-Token konfiguriert.".into());
    }
    let client = http_client(30)?;
    let url = match query.map(str::trim).filter(|s| !s.is_empty()) {
        Some(q) => format!(
            "{endpoint}/api/v1/web/carddav/contacts?q={}",
            percent_encode_query(q)
        ),
        None => format!("{endpoint}/api/v1/web/carddav/contacts"),
    };
    let resp = client
        .get(&url)
        .bearer_auth(token)
        .send()
        .await
        .map_err(|e| format!("Seshat-Server nicht erreichbar: {e}"))?;
    let status = resp.status();
    let text = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(parse_server_err(status, &text));
    }
    serde_json::from_str(&text).map_err(|e| format!("Ungültige Server-Antwort: {e}"))
}

pub async fn get_entity_carddav_status(
    cfg: &SyncConfig,
    entity_id: &str,
) -> Result<serde_json::Value, String> {
    if cfg.token.trim().is_empty()
        || (cfg.server_url.trim().is_empty() && cfg.lan_url.trim().is_empty())
    {
        return Ok(serde_json::json!({
            "configured": false,
            "addressbook": "contacts",
            "linked": false,
            "contact": null,
            "suggestedMatches": [],
            "localFields": { "title": "" },
            "hasDiff": false
        }));
    }
    let endpoint = resolve_endpoint(cfg).await?;
    let token = cfg.token.trim();
    let client = http_client(25)?;
    let url = format!("{endpoint}/api/v1/web/entities/{entity_id}/carddav-contact");
    let resp = client
        .get(&url)
        .bearer_auth(token)
        .send()
        .await
        .map_err(|e| format!("Seshat-Server nicht erreichbar: {e}"))?;
    let status = resp.status();
    let text = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(parse_server_err(status, &text));
    }
    serde_json::from_str(&text).map_err(|e| format!("Ungültige Server-Antwort: {e}"))
}

pub async fn sync_entity_carddav_contact(
    cfg: &SyncConfig,
    entity_id: &str,
    payload: &serde_json::Value,
) -> Result<serde_json::Value, String> {
    let endpoint = resolve_endpoint(cfg).await?;
    let token = cfg.token.trim();
    if token.is_empty() {
        return Err("Kein Sync-Token konfiguriert.".into());
    }
    let client = http_client(35)?;
    let url = format!("{endpoint}/api/v1/web/entities/{entity_id}/carddav-contact/sync");
    let resp = client
        .post(&url)
        .bearer_auth(token)
        .json(payload)
        .send()
        .await
        .map_err(|e| format!("Seshat-Server nicht erreichbar: {e}"))?;
    let status = resp.status();
    let text = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(parse_server_err(status, &text));
    }
    serde_json::from_str(&text).map_err(|e| format!("Ungültige Server-Antwort: {e}"))
}

pub async fn unlink_entity_carddav_contact(
    cfg: &SyncConfig,
    entity_id: &str,
) -> Result<serde_json::Value, String> {
    let endpoint = resolve_endpoint(cfg).await?;
    let token = cfg.token.trim();
    if token.is_empty() {
        return Err("Kein Sync-Token konfiguriert.".into());
    }
    let client = http_client(25)?;
    let url = format!("{endpoint}/api/v1/web/entities/{entity_id}/carddav-contact");
    let resp = client
        .delete(&url)
        .bearer_auth(token)
        .send()
        .await
        .map_err(|e| format!("Seshat-Server nicht erreichbar: {e}"))?;
    let status = resp.status();
    let text = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(parse_server_err(status, &text));
    }
    serde_json::from_str(&text).map_err(|e| format!("Ungültige Server-Antwort: {e}"))
}

pub async fn bulk_sync_carddav_contacts(
    cfg: &SyncConfig,
    payload: &serde_json::Value,
) -> Result<serde_json::Value, String> {
    let endpoint = resolve_endpoint(cfg).await?;
    let token = cfg.token.trim();
    if token.is_empty() {
        return Err("Kein Sync-Token konfiguriert.".into());
    }
    let client = http_client(60)?;
    let url = format!("{endpoint}/api/v1/web/carddav/sync");
    let resp = client
        .post(&url)
        .bearer_auth(token)
        .json(payload)
        .send()
        .await
        .map_err(|e| format!("Seshat-Server nicht erreichbar: {e}"))?;
    let status = resp.status();
    let text = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(parse_server_err(status, &text));
    }
    serde_json::from_str(&text).map_err(|e| format!("Ungültige Server-Antwort: {e}"))
}

pub async fn clip_web_page(
    cfg: &SyncConfig,
    payload: &serde_json::Value,
) -> Result<serde_json::Value, String> {
    let endpoint = resolve_endpoint(cfg).await?;
    let token = cfg.token.trim();
    if token.is_empty() {
        return Err("Kein Sync-Token konfiguriert.".into());
    }
    let client = http_client(30)?;
    let url = format!("{endpoint}/api/v1/web/clip-page");
    let resp = client
        .post(&url)
        .bearer_auth(token)
        .json(payload)
        .send()
        .await
        .map_err(|e| format!("Seshat-Server nicht erreichbar: {e}"))?;
    let status = resp.status();
    let text = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(parse_server_err(status, &text));
    }
    serde_json::from_str(&text).map_err(|e| format!("Ungültige Server-Antwort: {e}"))
}

pub async fn translate_text(
    cfg: &SyncConfig,
    payload: &serde_json::Value,
) -> Result<serde_json::Value, String> {
    let endpoint = resolve_endpoint(cfg).await?;
    let token = cfg.token.trim();
    if token.is_empty() {
        return Err("Kein Sync-Token konfiguriert.".into());
    }
    let client = http_client(120)?;
    let url = format!("{endpoint}/api/v1/web/translate");
    let resp = client
        .post(&url)
        .bearer_auth(token)
        .json(payload)
        .send()
        .await
        .map_err(|e| format!("Seshat-Server nicht erreichbar: {e}"))?;
    let status = resp.status();
    let text = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(parse_server_err(status, &text));
    }
    serde_json::from_str(&text).map_err(|e| format!("Ungültige Server-Antwort: {e}"))
}
