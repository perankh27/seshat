use std::sync::{Arc, Mutex};

use seshat_core::db::SeshatDb;
use seshat_core::import_anytype::{AnytypeImportInput, AnytypeImportResult, AnytypePreview};
use seshat_core::import_bank::{BankImportInput, BankImportPreview, BankImportResult};
use seshat_core::import_obsidian::{ObsidianImportInput, ObsidianImportResult, ObsidianPreview};
use seshat_core::import_whatsapp::{
    ImportWhatsappRequest, WhatsappImportPreview, WhatsappImportResult,
};
use seshat_core::models::{
    AddAttachmentInput, AttachmentData, AttachmentMeta, CreateEntityInput, CreatePredicateInput,
    DayRelatedEntity, Entity, EntityDetail, EntityRefBadge, EntityRevision, Fact, JournalNoteEntry,
    PredicateDef, QuickCapturePreview, RecordFactInput, SearchHit, TimelineEntry, TimelineFilter,
    TrashedEntityItem, TypeDatabaseView, UpdateEntityInput, UpdateFactInput, UpdatePredicateInput,
    WorkspaceOverview, ZipExportResult, ZipRestorePreview, ZipRestoreResult,
};
use seshat_core::sync::{HealthResponse, SyncConfig, SyncRunResult, SyncStatus};
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::sync::watch;

use crate::sync_client::{self, SyncRuntimeState};

pub struct AppState {
    pub db: Arc<Mutex<SeshatDb>>,
    pub sync_runtime: Arc<Mutex<SyncRuntimeState>>,
    pub ws_restart_tx: watch::Sender<u64>,
}

fn lock_db<'a>(
    state: &'a State<'_, AppState>,
) -> Result<std::sync::MutexGuard<'a, SeshatDb>, String> {
    state.db.lock().map_err(|e| format!("DB lock error: {e}"))
}

#[tauri::command]
pub fn get_workspace_overview(state: State<'_, AppState>) -> Result<WorkspaceOverview, String> {
    lock_db(&state)?
        .workspace_overview()
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn get_entity_detail(
    state: State<'_, AppState>,
    entity_id: String,
) -> Result<EntityDetail, String> {
    lock_db(&state)?
        .get_entity_detail(&entity_id)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn create_entity(
    state: State<'_, AppState>,
    input: CreateEntityInput,
) -> Result<Entity, String> {
    lock_db(&state)?
        .create_entity(input)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn update_entity(
    state: State<'_, AppState>,
    input: UpdateEntityInput,
) -> Result<Entity, String> {
    lock_db(&state)?
        .update_entity(input)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn list_entity_revisions(
    state: State<'_, AppState>,
    entity_id: String,
    limit: Option<usize>,
) -> Result<Vec<EntityRevision>, String> {
    lock_db(&state)?
        .list_entity_revisions(&entity_id, limit.unwrap_or(150))
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn restore_entity_revision(
    state: State<'_, AppState>,
    entity_id: String,
    op_id: String,
    restore_title: Option<bool>,
) -> Result<Entity, String> {
    lock_db(&state)?
        .restore_entity_revision(&entity_id, &op_id, restore_title.unwrap_or(false))
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn resolve_entity_conflict(
    state: State<'_, AppState>,
    entity_id: String,
    mode: String,
    branch_op_id: Option<String>,
    custom_doc_json: Option<serde_json::Value>,
) -> Result<Entity, String> {
    lock_db(&state)?
        .resolve_entity_conflict(
            &entity_id,
            &mode,
            branch_op_id.as_deref(),
            custom_doc_json,
        )
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn set_entity_archived(
    state: State<'_, AppState>,
    entity_id: String,
    archived: bool,
) -> Result<Entity, String> {
    lock_db(&state)?
        .set_entity_archived(&entity_id, archived)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn delete_entity(state: State<'_, AppState>, entity_id: String) -> Result<(), String> {
    lock_db(&state)?
        .delete_entity(&entity_id)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn list_trashed_entities(state: State<'_, AppState>) -> Result<Vec<TrashedEntityItem>, String> {
    lock_db(&state)?
        .list_trashed_entities()
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn restore_entity(state: State<'_, AppState>, entity_id: String) -> Result<Entity, String> {
    lock_db(&state)?
        .restore_entity(&entity_id)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn purge_entity(state: State<'_, AppState>, entity_id: String) -> Result<(), String> {
    lock_db(&state)?
        .purge_entity(&entity_id)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn empty_trash(state: State<'_, AppState>) -> Result<usize, String> {
    lock_db(&state)?
        .empty_trash()
        .map_err(|e| e.to_string())
}

fn read_zip_input_bytes(path: Option<String>, data_base64: Option<String>) -> Result<Vec<u8>, String> {
    if let Some(b64) = data_base64.filter(|s| !s.trim().is_empty()) {
        return seshat_core::util::base64_decode(b64.trim())
            .map_err(|e| format!("Ungültige Base64-Daten: {e}"));
    }
    if let Some(p) = path.filter(|s| !s.trim().is_empty()) {
        let expanded = if let Some(rest) = p.trim().strip_prefix("~/") {
            std::env::var("HOME")
                .map(|h| std::path::PathBuf::from(h).join(rest))
                .unwrap_or_else(|_| std::path::PathBuf::from(p.trim()))
        } else {
            std::path::PathBuf::from(p.trim())
        };
        return std::fs::read(&expanded)
            .map_err(|e| format!("Backup-Datei konnte nicht gelesen werden ({}): {e}", expanded.display()));
    }
    Err("Bitte eine ZIP- oder JSON-Backup-Datei auswählen.".into())
}

#[tauri::command]
pub fn preview_workspace_zip(
    state: State<'_, AppState>,
    path: Option<String>,
    data_base64: Option<String>,
) -> Result<ZipRestorePreview, String> {
    let bytes = read_zip_input_bytes(path, data_base64)?;
    lock_db(&state)?
        .preview_workspace_zip_bytes(&bytes)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn import_workspace_zip(
    state: State<'_, AppState>,
    path: Option<String>,
    data_base64: Option<String>,
    overwrite_existing: Option<bool>,
) -> Result<ZipRestoreResult, String> {
    let bytes = read_zip_input_bytes(path, data_base64)?;
    lock_db(&state)?
        .import_workspace_zip_bytes(&bytes, overwrite_existing.unwrap_or(false))
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn get_type_database_view(
    state: State<'_, AppState>,
    type_id: String,
) -> Result<TypeDatabaseView, String> {
    lock_db(&state)?
        .get_type_database_view(&type_id)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn toggle_entity_type(
    state: State<'_, AppState>,
    entity_id: String,
    type_id: String,
) -> Result<Vec<EntityRefBadge>, String> {
    lock_db(&state)?
        .toggle_entity_type(&entity_id, &type_id)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn create_predicate(
    state: State<'_, AppState>,
    input: CreatePredicateInput,
) -> Result<PredicateDef, String> {
    lock_db(&state)?
        .create_predicate(input)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn update_predicate(
    state: State<'_, AppState>,
    input: UpdatePredicateInput,
) -> Result<PredicateDef, String> {
    lock_db(&state)?
        .update_predicate(input)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn record_fact(state: State<'_, AppState>, input: RecordFactInput) -> Result<Fact, String> {
    lock_db(&state)?
        .record_fact(input)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn update_fact(state: State<'_, AppState>, input: UpdateFactInput) -> Result<Fact, String> {
    lock_db(&state)?
        .update_fact(input)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn update_fact_note(
    state: State<'_, AppState>,
    fact_id: String,
    note: Option<String>,
) -> Result<Fact, String> {
    lock_db(&state)?
        .update_fact_note(&fact_id, note)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn retract_fact(state: State<'_, AppState>, fact_id: String) -> Result<(), String> {
    lock_db(&state)?
        .retract_fact(&fact_id)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn list_timeline(
    state: State<'_, AppState>,
    limit: Option<usize>,
) -> Result<Vec<TimelineEntry>, String> {
    lock_db(&state)?
        .list_timeline(limit.unwrap_or(100))
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn list_timeline_filtered(
    state: State<'_, AppState>,
    filter: TimelineFilter,
) -> Result<Vec<TimelineEntry>, String> {
    lock_db(&state)?
        .list_timeline_filtered(filter)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn list_journal_notes(
    state: State<'_, AppState>,
    from: String,
    to: String,
) -> Result<Vec<JournalNoteEntry>, String> {
    lock_db(&state)?
        .list_journal_notes(&from, &to)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn search_workspace(
    state: State<'_, AppState>,
    query: String,
    limit: Option<usize>,
    type_id: Option<String>,
) -> Result<Vec<SearchHit>, String> {
    lock_db(&state)?
        .search_workspace_filtered(&query, limit.unwrap_or(40), type_id.as_deref())
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn add_attachment(
    state: State<'_, AppState>,
    input: AddAttachmentInput,
) -> Result<AttachmentMeta, String> {
    lock_db(&state)?
        .add_attachment(input)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn get_attachment_data(
    state: State<'_, AppState>,
    attachment_id: String,
) -> Result<AttachmentData, String> {
    lock_db(&state)?
        .get_attachment_data(&attachment_id)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn delete_attachment(
    state: State<'_, AppState>,
    attachment_id: String,
) -> Result<(), String> {
    lock_db(&state)?
        .delete_attachment(&attachment_id)
        .map_err(|e| e.to_string())
}

#[derive(serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OcrAttachmentResult {
    pub attachment: AttachmentMeta,
    pub text: String,
    pub method: String,
}

#[tauri::command]
pub async fn ocr_attachment(
    state: State<'_, AppState>,
    attachment_id: String,
    force_ai: Option<bool>,
) -> Result<OcrAttachmentResult, String> {
    let force = force_ai.unwrap_or(false);
    let (meta, bytes, sync_cfg) = {
        let db = lock_db(&state)?;
        let (m, b) = db
            .get_attachment_bytes(&attachment_id)
            .map_err(|e| e.to_string())?;
        let cfg = db.get_sync_config().map_err(|e| e.to_string())?;
        (m, b, cfg)
    };

    if !force {
        if let Some(local_txt) =
            seshat_core::pdf_text::extract_attachment_text(&meta.filename, &meta.mime_type, &bytes)
        {
            if local_txt.chars().count() >= 20 {
                let updated = lock_db(&state)?
                    .update_attachment_text(&attachment_id, Some(local_txt.clone()))
                    .map_err(|e| e.to_string())?;
                return Ok(OcrAttachmentResult {
                    attachment: updated,
                    text: local_txt,
                    method: "pdf-local".into(),
                });
            }
        } else if seshat_core::ocr::is_ocr_image(&meta.mime_type, &meta.filename) {
            let bytes_clone = bytes.clone();
            let mime_clone = meta.mime_type.clone();
            let name_clone = meta.filename.clone();
            if let Ok(Ok(Ok(seshat_core::ocr::LocalOcrOutcome::Text(local_txt)))) =
                tokio::time::timeout(
                    std::time::Duration::from_secs(30),
                    tokio::task::spawn_blocking(move || {
                        seshat_core::ocr::tesseract_ocr_image_bytes(
                            &bytes_clone,
                            &mime_clone,
                            &name_clone,
                        )
                    }),
                )
                .await
            {
                let updated = lock_db(&state)?
                    .update_attachment_text(&attachment_id, Some(local_txt.clone()))
                    .map_err(|e| e.to_string())?;
                return Ok(OcrAttachmentResult {
                    attachment: updated,
                    text: local_txt,
                    method: "tesseract-local".into(),
                });
            }
        }
    }

    // Trigger server OCR (Tesseract offline in container + AI-OCR fallback / force_ai)
    let _ = sync_client::run_sync(state.db.clone(), state.sync_runtime.clone(), None).await;
    let remote = sync_client::ocr_attachment_on_server(&sync_cfg, &attachment_id, force).await?;
    let updated = lock_db(&state)?
        .update_attachment_text(&attachment_id, Some(remote.text.clone()))
        .map_err(|e| e.to_string())?;
    Ok(OcrAttachmentResult {
        attachment: updated,
        text: remote.text,
        method: remote.method,
    })
}

#[tauri::command]
pub async fn transcribe_attachment(
    state: State<'_, AppState>,
    attachment_id: String,
    force_cloud: Option<bool>,
) -> Result<OcrAttachmentResult, String> {
    let force = force_cloud.unwrap_or(false);
    let (meta, bytes, sync_cfg) = {
        let db = lock_db(&state)?;
        let (m, b) = db
            .get_attachment_bytes(&attachment_id)
            .map_err(|e| e.to_string())?;
        let cfg = db.get_sync_config().map_err(|e| e.to_string())?;
        (m, b, cfg)
    };

    if !seshat_core::transcribe::is_audio_attachment(&meta.mime_type, &meta.filename) {
        return Err(format!("Anhang „{}“ ist keine Audiodatei.", meta.filename));
    }

    if !force {
        let b_clone = bytes.clone();
        let m_clone = meta.mime_type.clone();
        let n_clone = meta.filename.clone();
        if let Ok(Ok(Ok(seshat_core::transcribe::LocalTranscribeOutcome::Text(local_txt)))) =
            tokio::time::timeout(
                std::time::Duration::from_secs(180),
                tokio::task::spawn_blocking(move || {
                    seshat_core::transcribe::local_whisper_cli_bytes(
                        &b_clone,
                        &m_clone,
                        &n_clone,
                        Some("de"),
                    )
                }),
            )
            .await
        {
            let updated = lock_db(&state)?
                .update_attachment_text(&attachment_id, Some(local_txt.clone()))
                .map_err(|e| e.to_string())?;
            return Ok(OcrAttachmentResult {
                attachment: updated,
                text: local_txt,
                method: "whisper-cli".into(),
            });
        }
    }

    let _ = sync_client::run_sync(state.db.clone(), state.sync_runtime.clone(), None).await;
    let remote =
        sync_client::transcribe_attachment_on_server(&sync_cfg, &attachment_id, force).await?;
    let updated = lock_db(&state)?
        .update_attachment_text(&attachment_id, Some(remote.text.clone()))
        .map_err(|e| e.to_string())?;
    Ok(OcrAttachmentResult {
        attachment: updated,
        text: remote.text,
        method: remote.method,
    })
}

#[tauri::command]
pub fn export_workspace_json(state: State<'_, AppState>) -> Result<String, String> {
    lock_db(&state)?
        .export_workspace_json()
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn export_workspace_zip(
    app: AppHandle,
    state: State<'_, AppState>,
    target_path: Option<String>,
) -> Result<ZipExportResult, String> {
    let dest = match target_path.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()) {
        Some(custom) => {
            if let Some(rest) = custom.strip_prefix("~/") {
                if let Ok(home) = std::env::var("HOME") {
                    std::path::PathBuf::from(home).join(rest)
                } else {
                    std::path::PathBuf::from(custom)
                }
            } else {
                std::path::PathBuf::from(custom)
            }
        }
        None => {
            let base_dir = app
                .path()
                .download_dir()
                .or_else(|_| app.path().app_data_dir())
                .unwrap_or_else(|_| std::env::temp_dir());
            let today = chrono::Local::now().format("%Y-%m-%d").to_string();
            let mut candidate = base_dir.join(format!("seshat-vollbackup-{today}.zip"));
            let mut suffix = 2u32;
            while candidate.exists() && suffix < 1000 {
                candidate = base_dir.join(format!("seshat-vollbackup-{today}-{suffix}.zip"));
                suffix += 1;
            }
            candidate
        }
    };

    let db = state.db.clone();
    tokio::task::spawn_blocking(move || {
        let guard = db.lock().map_err(|e| format!("DB lock error: {e}"))?;
        guard
            .export_workspace_zip_to_path(&dest)
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("Worker error: {e}"))?
}

#[tauri::command]
pub fn export_entity_markdown(
    state: State<'_, AppState>,
    entity_id: String,
) -> Result<String, String> {
    lock_db(&state)?
        .export_entity_markdown(&entity_id)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn export_facts_csv(
    state: State<'_, AppState>,
    entity_id: Option<String>,
    predicate_id: Option<String>,
) -> Result<String, String> {
    lock_db(&state)?
        .export_facts_csv(entity_id.as_deref(), predicate_id.as_deref())
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn preview_quick_capture(
    state: State<'_, AppState>,
    raw: String,
) -> Result<QuickCapturePreview, String> {
    lock_db(&state)?
        .preview_quick_capture(&raw)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn commit_quick_capture(
    state: State<'_, AppState>,
    raw: String,
) -> Result<TimelineEntry, String> {
    lock_db(&state)?
        .commit_quick_capture(&raw)
        .map_err(|e| e.to_string())
}

// ==================== Sync Commands ====================

#[tauri::command]
pub fn get_sync_status(state: State<'_, AppState>) -> Result<SyncStatus, String> {
    let (last_error, active_endpoint) = state
        .sync_runtime
        .lock()
        .map(|rt| (rt.last_error.clone(), rt.active_endpoint.clone()))
        .unwrap_or((None, None));
    lock_db(&state)?
        .get_sync_status(last_error, active_endpoint)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn save_sync_config(
    state: State<'_, AppState>,
    config: SyncConfig,
) -> Result<SyncStatus, String> {
    lock_db(&state)?
        .save_sync_config(&config)
        .map_err(|e| e.to_string())?;
    if let Ok(mut rt) = state.sync_runtime.lock() {
        rt.last_error = None;
    }
    let next = *state.ws_restart_tx.borrow() + 1;
    let _ = state.ws_restart_tx.send(next);
    get_sync_status(state)
}

#[tauri::command]
pub async fn test_sync_connection(
    state: State<'_, AppState>,
    config: Option<SyncConfig>,
) -> Result<HealthResponse, String> {
    let cfg = match config {
        Some(mut c) => {
            if c.token.trim().is_empty() {
                let stored = lock_db(&state)?
                    .get_sync_config()
                    .map_err(|e| e.to_string())?;
                c.token = stored.token;
            }
            c
        }
        None => lock_db(&state)?
            .get_sync_config()
            .map_err(|e| e.to_string())?,
    };
    sync_client::test_connection(&cfg).await
}

#[tauri::command]
pub async fn trigger_sync(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<SyncRunResult, String> {
    sync_client::run_sync(
        state.db.clone(),
        state.sync_runtime.clone(),
        Some(app),
    )
    .await
}

#[tauri::command]
pub fn seed_demo_data(state: State<'_, AppState>, locale: Option<String>) -> Result<(), String> {
    let guard = lock_db(&state)?;
    seshat_core::seed::seed_demo_data_for_locale(&guard, locale.as_deref().unwrap_or("de"))
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn preview_anytype_export(
    app: AppHandle,
    state: State<'_, AppState>,
    path: String,
) -> Result<AnytypePreview, String> {
    let db = state.db.clone();
    tokio::task::spawn_blocking(move || {
        let guard = db.lock().map_err(|e| format!("DB lock error: {e}"))?;
        guard
            .preview_anytype_export_with_progress(&path, |prog| {
                let _ = app.emit("anytype-import-progress", &prog);
            })
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("Worker error: {e}"))?
}

#[tauri::command]
pub async fn import_anytype_export(
    app: AppHandle,
    state: State<'_, AppState>,
    input: AnytypeImportInput,
) -> Result<AnytypeImportResult, String> {
    let db = state.db.clone();
    tokio::task::spawn_blocking(move || {
        let guard = db.lock().map_err(|e| format!("DB lock error: {e}"))?;
        guard
            .import_anytype_export_with_progress(input, |prog| {
                let _ = app.emit("anytype-import-progress", &prog);
            })
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("Worker error: {e}"))?
}

#[tauri::command]
pub async fn preview_obsidian_vault(
    state: State<'_, AppState>,
    path: String,
) -> Result<ObsidianPreview, String> {
    let db = state.db.clone();
    tokio::task::spawn_blocking(move || {
        let guard = db.lock().map_err(|e| format!("DB lock error: {e}"))?;
        guard
            .preview_obsidian_vault(&path)
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("Worker error: {e}"))?
}

#[tauri::command]
pub async fn import_obsidian_vault(
    state: State<'_, AppState>,
    input: ObsidianImportInput,
) -> Result<ObsidianImportResult, String> {
    let db = state.db.clone();
    tokio::task::spawn_blocking(move || {
        let guard = db.lock().map_err(|e| format!("DB lock error: {e}"))?;
        guard
            .import_obsidian_vault(input)
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("Worker error: {e}"))?
}

#[tauri::command]
pub async fn preview_bank_import(
    state: State<'_, AppState>,
    filename: String,
    data_base64: String,
) -> Result<BankImportPreview, String> {
    let db = state.db.clone();
    tokio::task::spawn_blocking(move || {
        let bytes = seshat_core::util::base64_decode(&data_base64)
            .map_err(|e| format!("Ungültige Dateidaten: {e}"))?;
        let guard = db.lock().map_err(|e| format!("DB lock error: {e}"))?;
        seshat_core::import_bank::preview_bank_bytes(&guard, &filename, &bytes)
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("Worker error: {e}"))?
}

#[tauri::command]
pub async fn import_bank_file(
    app: AppHandle,
    state: State<'_, AppState>,
    input: BankImportInput,
) -> Result<BankImportResult, String> {
    let db = state.db.clone();
    tokio::task::spawn_blocking(move || {
        let guard = db.lock().map_err(|e| format!("DB lock error: {e}"))?;
        seshat_core::import_bank::import_bank_bytes_with_progress(&guard, input, |progress| {
            let _ = app.emit("seshat://bank-import-progress", &progress);
        })
        .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("Worker error: {e}"))?
}

#[tauri::command]
pub async fn preview_whatsapp_import(
    state: State<'_, AppState>,
    filename: String,
    data_base64: String,
    contact_type_ids: Option<Vec<String>>,
) -> Result<WhatsappImportPreview, String> {
    let db = state.db.clone();
    let ct_ids = contact_type_ids.unwrap_or_default();
    tokio::task::spawn_blocking(move || {
        let guard = db.lock().map_err(|e| format!("DB lock error: {e}"))?;
        guard
            .preview_whatsapp_export(&filename, &data_base64, &ct_ids)
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("Worker error: {e}"))?
}

#[tauri::command]
pub async fn import_whatsapp_file(
    state: State<'_, AppState>,
    input: ImportWhatsappRequest,
) -> Result<WhatsappImportResult, String> {
    let db = state.db.clone();
    tokio::task::spawn_blocking(move || {
        let guard = db.lock().map_err(|e| format!("DB lock error: {e}"))?;
        guard
            .import_whatsapp_export(input)
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("Worker error: {e}"))?
}

#[tauri::command]
pub async fn preview_email_import(
    state: State<'_, AppState>,
    filename: String,
    data_base64: String,
) -> Result<seshat_core::import_email::EmailImportPreview, String> {
    let db = state.db.clone();
    tokio::task::spawn_blocking(move || {
        let raw = seshat_core::util::base64_decode(&data_base64)
            .map_err(|e| format!("Ungültiges Base64: {e}"))?;
        let guard = db.lock().map_err(|e| format!("DB lock error: {e}"))?;
        guard
            .preview_email_bytes(&filename, &raw)
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("Worker error: {e}"))?
}

#[tauri::command]
pub async fn import_email_file(
    state: State<'_, AppState>,
    input: seshat_core::import_email::ImportEmailRequest,
) -> Result<seshat_core::import_email::EmailImportResult, String> {
    let db = state.db.clone();
    tokio::task::spawn_blocking(move || {
        let guard = db.lock().map_err(|e| format!("DB lock error: {e}"))?;
        guard.import_email_bytes(input).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("Worker error: {e}"))?
}

#[tauri::command]
pub async fn sync_imap_now(state: State<'_, AppState>) -> Result<serde_json::Value, String> {
    let cfg = lock_db(&state)?
        .get_sync_config()
        .map_err(|e| e.to_string())?;
    let res = sync_client::sync_imap_on_server(&cfg).await?;
    let _ = sync_client::run_sync(state.db.clone(), state.sync_runtime.clone(), None).await;
    Ok(res)
}

#[tauri::command]
pub fn list_day_related_entities(
    state: State<'_, AppState>,
    day_key: String,
    type_ids: Vec<String>,
) -> Result<Vec<DayRelatedEntity>, String> {
    lock_db(&state)?
        .list_day_related_entities(&day_key, &type_ids)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn open_external_url(url: String) -> Result<(), String> {
    let trimmed = url.trim();
    let lower = trimmed.to_ascii_lowercase();
    if !(lower.starts_with("https://")
        || lower.starts_with("http://")
        || lower.starts_with("mailto:"))
    {
        return Err("Nur http://, https:// und mailto:-Links sind erlaubt.".into());
    }
    #[cfg(target_os = "linux")]
    {
        std::process::Command::new("xdg-open")
            .arg(trimmed)
            .spawn()
            .map_err(|e| format!("Konnte Link nicht öffnen: {e}"))?;
        return Ok(());
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(trimmed)
            .spawn()
            .map_err(|e| format!("Konnte Link nicht öffnen: {e}"))?;
        return Ok(());
    }
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("cmd")
            .args(["/C", "start", "", trimmed])
            .spawn()
            .map_err(|e| format!("Konnte Link nicht öffnen: {e}"))?;
        return Ok(());
    }
    #[allow(unreachable_code)]
    Err("Externes Öffnen wird auf dieser Plattform im Browser behandelt.".into())
}

#[tauri::command]
pub async fn get_nextcloud_birthday_status(
    state: State<'_, AppState>,
    entity_id: String,
) -> Result<sync_client::NextcloudBirthdayStatus, String> {
    let cfg = lock_db(&state)?
        .get_sync_config()
        .map_err(|e| e.to_string())?;
    sync_client::get_nextcloud_birthday_status(&cfg, &entity_id).await
}

#[tauri::command]
pub async fn sync_nextcloud_birthday(
    state: State<'_, AppState>,
    entity_id: String,
    date: Option<String>,
    title: Option<String>,
    type_names: Option<Vec<String>>,
) -> Result<sync_client::NextcloudBirthdayStatus, String> {
    let cfg = lock_db(&state)?
        .get_sync_config()
        .map_err(|e| e.to_string())?;
    let req = sync_client::SyncBirthdayRequest {
        date,
        title,
        type_names,
    };
    sync_client::sync_nextcloud_birthday(&cfg, &entity_id, &req).await
}

#[tauri::command]
pub async fn delete_nextcloud_birthday(
    state: State<'_, AppState>,
    entity_id: String,
) -> Result<sync_client::NextcloudBirthdayStatus, String> {
    let cfg = lock_db(&state)?
        .get_sync_config()
        .map_err(|e| e.to_string())?;
    sync_client::delete_nextcloud_birthday(&cfg, &entity_id).await
}

#[tauri::command]
pub async fn sync_journal_nextcloud_tasks(
    state: State<'_, AppState>,
) -> Result<sync_client::JournalTaskSyncResult, String> {
    let cfg = lock_db(&state)?
        .get_sync_config()
        .map_err(|e| e.to_string())?;
    sync_client::sync_journal_nextcloud_tasks(&cfg).await
}

#[tauri::command]
pub async fn get_nextcloud_tasks(
    state: State<'_, AppState>,
) -> Result<sync_client::NextcloudTasksOverview, String> {
    let cfg = lock_db(&state)?
        .get_sync_config()
        .map_err(|e| e.to_string())?;
    sync_client::get_nextcloud_tasks(&cfg).await
}

#[tauri::command]
pub async fn toggle_nextcloud_task(
    state: State<'_, AppState>,
    href: String,
    completed: bool,
    linked_entity_id: Option<String>,
) -> Result<sync_client::ToggleNextcloudTaskResult, String> {
    let cfg = lock_db(&state)?
        .get_sync_config()
        .map_err(|e| e.to_string())?;
    let req = sync_client::ToggleNextcloudTaskRequest {
        href,
        completed,
        linked_entity_id,
    };
    sync_client::toggle_nextcloud_task(&cfg, &req).await
}

#[tauri::command]
pub async fn batch_toggle_nextcloud_tasks(
    state: State<'_, AppState>,
    items: Vec<sync_client::ToggleNextcloudTaskRequest>,
) -> Result<sync_client::BatchToggleNextcloudTasksResult, String> {
    let cfg = lock_db(&state)?
        .get_sync_config()
        .map_err(|e| e.to_string())?;
    let req = sync_client::BatchToggleNextcloudTasksRequest { items };
    sync_client::batch_toggle_nextcloud_tasks(&cfg, &req).await
}

#[tauri::command]
pub async fn reschedule_nextcloud_tasks(
    state: State<'_, AppState>,
    items: Vec<sync_client::RescheduleTaskEntry>,
) -> Result<sync_client::RescheduleNextcloudTasksResult, String> {
    let cfg = lock_db(&state)?
        .get_sync_config()
        .map_err(|e| e.to_string())?;
    let req = sync_client::RescheduleNextcloudTasksRequest { items };
    sync_client::reschedule_nextcloud_tasks(&cfg, &req).await
}

#[tauri::command]
pub async fn get_assistant_status(
    state: State<'_, AppState>,
) -> Result<sync_client::AssistantStatus, String> {
    let cfg = lock_db(&state)?
        .get_sync_config()
        .map_err(|e| e.to_string())?;
    sync_client::get_assistant_status(&cfg).await
}

#[tauri::command]
pub async fn chat_with_assistant(
    state: State<'_, AppState>,
    req: sync_client::AssistantChatRequest,
) -> Result<sync_client::AssistantChatResponse, String> {
    let cfg = lock_db(&state)?
        .get_sync_config()
        .map_err(|e| e.to_string())?;
    sync_client::chat_with_assistant(&cfg, &req).await
}

#[tauri::command]
pub async fn get_server_settings(
    state: State<'_, AppState>,
) -> Result<serde_json::Value, String> {
    let cfg = lock_db(&state)?
        .get_sync_config()
        .map_err(|e| e.to_string())?;
    sync_client::get_server_settings(&cfg).await
}

#[tauri::command]
pub async fn update_server_settings(
    state: State<'_, AppState>,
    payload: serde_json::Value,
) -> Result<serde_json::Value, String> {
    let cfg = lock_db(&state)?
        .get_sync_config()
        .map_err(|e| e.to_string())?;
    sync_client::update_server_settings(&cfg, &payload).await
}

#[tauri::command]
pub async fn test_server_integration(
    state: State<'_, AppState>,
    kind: String,
    draft: Option<serde_json::Value>,
) -> Result<serde_json::Value, String> {
    let cfg = lock_db(&state)?
        .get_sync_config()
        .map_err(|e| e.to_string())?;
    sync_client::test_server_integration(&cfg, &kind, draft.as_ref()).await
}

#[tauri::command]
pub async fn list_ai_models(
    state: State<'_, AppState>,
    draft: Option<serde_json::Value>,
    target: Option<String>,
) -> Result<serde_json::Value, String> {
    let cfg = lock_db(&state)?
        .get_sync_config()
        .map_err(|e| e.to_string())?;
    sync_client::list_ai_models(&cfg, draft.as_ref(), target.as_deref()).await
}

#[tauri::command]
pub async fn check_app_update(app: AppHandle) -> Result<crate::updater::AppUpdateInfo, String> {
    crate::updater::check_app_update(&app).await
}

#[tauri::command]
pub async fn install_app_update(app: AppHandle) -> Result<(), String> {
    crate::updater::install_app_update(&app).await
}

#[tauri::command]
pub async fn get_immich_day_photos(
    state: State<'_, AppState>,
    date: String,
    from: Option<String>,
    to: Option<String>,
) -> Result<serde_json::Value, String> {
    let cfg = lock_db(&state)?
        .get_sync_config()
        .map_err(|e| e.to_string())?;
    sync_client::get_immich_day_photos(&cfg, &date, from.as_deref(), to.as_deref()).await
}

#[tauri::command]
pub async fn get_immich_asset_data(
    state: State<'_, AppState>,
    asset_id: String,
    size: Option<String>,
) -> Result<serde_json::Value, String> {
    let cfg = lock_db(&state)?
        .get_sync_config()
        .map_err(|e| e.to_string())?;
    sync_client::get_immich_asset_data(&cfg, &asset_id, size.as_deref().unwrap_or("thumbnail"))
        .await
}

#[tauri::command]
pub async fn get_weather_day(
    state: State<'_, AppState>,
    date: String,
) -> Result<serde_json::Value, String> {
    let cfg = lock_db(&state)?
        .get_sync_config()
        .map_err(|e| e.to_string())?;
    sync_client::get_weather_day(&cfg, &date).await
}

#[tauri::command]
pub async fn get_weather_accuracy(
    state: State<'_, AppState>,
    days: Option<usize>,
) -> Result<serde_json::Value, String> {
    let cfg = lock_db(&state)?
        .get_sync_config()
        .map_err(|e| e.to_string())?;
    sync_client::get_weather_accuracy(&cfg, days.unwrap_or(30)).await
}

#[tauri::command]
pub async fn geocode_weather_location(
    state: State<'_, AppState>,
    query: String,
) -> Result<serde_json::Value, String> {
    let cfg = lock_db(&state)?
        .get_sync_config()
        .map_err(|e| e.to_string())?;
    sync_client::geocode_weather_location(&cfg, &query).await
}

#[tauri::command]
pub async fn sync_weather_now(state: State<'_, AppState>) -> Result<serde_json::Value, String> {
    let cfg = lock_db(&state)?
        .get_sync_config()
        .map_err(|e| e.to_string())?;
    sync_client::sync_weather_now(&cfg).await
}

#[tauri::command]
pub async fn write_weather_day_facts(
    state: State<'_, AppState>,
    date: String,
) -> Result<serde_json::Value, String> {
    let cfg = lock_db(&state)?
        .get_sync_config()
        .map_err(|e| e.to_string())?;
    sync_client::write_weather_day_facts(&cfg, &date).await
}

#[tauri::command]
pub async fn list_carddav_contacts(
    state: State<'_, AppState>,
    query: Option<String>,
) -> Result<serde_json::Value, String> {
    let cfg = lock_db(&state)?
        .get_sync_config()
        .map_err(|e| e.to_string())?;
    sync_client::list_carddav_contacts(&cfg, query.as_deref()).await
}

#[tauri::command]
pub async fn get_entity_carddav_status(
    state: State<'_, AppState>,
    entity_id: String,
) -> Result<serde_json::Value, String> {
    let cfg = lock_db(&state)?
        .get_sync_config()
        .map_err(|e| e.to_string())?;
    sync_client::get_entity_carddav_status(&cfg, &entity_id).await
}

#[tauri::command]
pub async fn sync_entity_carddav_contact(
    state: State<'_, AppState>,
    entity_id: String,
    payload: serde_json::Value,
) -> Result<serde_json::Value, String> {
    let cfg = lock_db(&state)?
        .get_sync_config()
        .map_err(|e| e.to_string())?;
    sync_client::sync_entity_carddav_contact(&cfg, &entity_id, &payload).await
}

#[tauri::command]
pub async fn unlink_entity_carddav_contact(
    state: State<'_, AppState>,
    entity_id: String,
) -> Result<serde_json::Value, String> {
    let cfg = lock_db(&state)?
        .get_sync_config()
        .map_err(|e| e.to_string())?;
    sync_client::unlink_entity_carddav_contact(&cfg, &entity_id).await
}

#[tauri::command]
pub async fn bulk_sync_carddav_contacts(
    state: State<'_, AppState>,
    payload: serde_json::Value,
) -> Result<serde_json::Value, String> {
    let cfg = lock_db(&state)?
        .get_sync_config()
        .map_err(|e| e.to_string())?;
    sync_client::bulk_sync_carddav_contacts(&cfg, &payload).await
}

#[tauri::command]
pub async fn clip_web_page(
    state: State<'_, AppState>,
    payload: serde_json::Value,
) -> Result<serde_json::Value, String> {
    let cfg = lock_db(&state)?
        .get_sync_config()
        .map_err(|e| e.to_string())?;
    sync_client::clip_web_page(&cfg, &payload).await
}

#[tauri::command]
pub async fn translate_text(
    state: State<'_, AppState>,
    payload: serde_json::Value,
) -> Result<serde_json::Value, String> {
    let cfg = lock_db(&state)?
        .get_sync_config()
        .map_err(|e| e.to_string())?;
    sync_client::translate_text(&cfg, &payload).await
}
