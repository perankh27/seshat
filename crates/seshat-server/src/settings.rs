use std::path::Path;

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredAiSettings {
    #[serde(default)]
    pub provider: String, // "", "gemini", "openai", "openrouter", "ollama", "anthropic", "custom"
    #[serde(default)]
    pub api_key: String,
    #[serde(default)]
    pub model: String,
    #[serde(default)]
    pub base_url: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredCaldavSettings {
    #[serde(default)]
    pub mode: String, // "", "nextcloud", "custom"
    #[serde(default)]
    pub base_url: String,
    #[serde(default)]
    pub public_url: String,
    #[serde(default)]
    pub username: String,
    #[serde(default)]
    pub password: String,
    #[serde(default)]
    pub calendar: String,
    #[serde(default)]
    pub calendar_label: String,
    #[serde(default)]
    pub tasks_calendar: String,
    #[serde(default)]
    pub events_calendar_url: String,
    #[serde(default)]
    pub tasks_calendar_url: String,
    #[serde(default)]
    pub web_tasks_url: String,
    #[serde(default)]
    pub web_calendar_url: String,
    #[serde(default)]
    pub seshat_public_url: String,
    #[serde(default)]
    pub sync_interval_secs: Option<u64>,
    #[serde(default)]
    pub carddav_addressbook: String,
    #[serde(default)]
    pub carddav_url: String,
    #[serde(default)]
    pub carddav_sync_group: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredImmichSettings {
    #[serde(default)]
    pub base_url: String,
    #[serde(default)]
    pub public_url: String,
    #[serde(default)]
    pub api_key: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredWorkspaceModelSettings {
    #[serde(default)]
    pub journal_type_id: String,
    #[serde(default)]
    pub communication_type_id: String,
    #[serde(default)]
    pub contact_type_ids: Vec<String>,
    #[serde(default)]
    pub journal_tab_type_ids: Vec<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredTranscriptionSettings {
    #[serde(default)]
    pub whisper_url: String,
    #[serde(default)]
    pub whisper_model: String,
    #[serde(default)]
    pub whisper_api_key: String,
    #[serde(default)]
    pub language: String,
    #[serde(default)]
    pub allow_cloud_fallback: Option<bool>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredImapSettings {
    #[serde(default)]
    pub host: String,
    #[serde(default)]
    pub port: Option<u16>,
    #[serde(default)]
    pub username: String,
    #[serde(default)]
    pub password: String,
    #[serde(default)]
    pub folder: String,
    #[serde(default)]
    pub processed_folder: String,
    #[serde(default)]
    pub mark_as_read: Option<bool>,
    #[serde(default)]
    pub max_per_sync: Option<usize>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredWeatherSettings {
    #[serde(default)]
    pub enabled: Option<bool>,
    #[serde(default)]
    pub location_name: String,
    #[serde(default)]
    pub latitude: Option<f64>,
    #[serde(default)]
    pub longitude: Option<f64>,
    #[serde(default)]
    pub write_journal_facts: Option<bool>,
    #[serde(default)]
    pub enable_radvor: Option<bool>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredSavedView {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub icon: String,
    pub type_id: String,
    #[serde(default)]
    pub view_mode: String, // "table" | "kanban" | "cards"
    #[serde(default)]
    pub query: String,
    #[serde(default)]
    pub filter_pred: String,
    #[serde(default)]
    pub filter_val: String,
    #[serde(default)]
    pub sort_col: String,
    #[serde(default)]
    pub sort_dir: String, // "asc" | "desc"
    #[serde(default)]
    pub kanban_pred_id: Option<String>,
    #[serde(default)]
    pub visible_pred_ids: Option<Vec<String>>,
    #[serde(default)]
    pub pinned_in_sidebar: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredServerSettings {
    #[serde(default)]
    pub ai: StoredAiSettings,
    #[serde(default)]
    pub sensitive_ai: StoredAiSettings,
    #[serde(default)]
    pub caldav: StoredCaldavSettings,
    #[serde(default)]
    pub immich: StoredImmichSettings,
    #[serde(default)]
    pub workspace_model: StoredWorkspaceModelSettings,
    #[serde(default)]
    pub saved_views: Vec<StoredSavedView>,
    #[serde(default)]
    pub transcription: StoredTranscriptionSettings,
    #[serde(default)]
    pub imap: StoredImapSettings,
    #[serde(default)]
    pub weather: StoredWeatherSettings,
    #[serde(default)]
    pub remote: StoredRemoteSettings,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredRemoteSettings {
    #[serde(default)]
    pub host: String,
    #[serde(default)]
    pub ssh_port: Option<u16>,
    #[serde(default)]
    pub username: String,
    #[serde(default)]
    pub mac_address: String,
    #[serde(default)]
    pub broadcast_ip: String,
    #[serde(default)]
    pub wol_port: Option<u16>,
    #[serde(default)]
    pub ssh_key_path: String,
    #[serde(default)]
    pub default_session: String,
    #[serde(default)]
    pub default_command: String,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateRemoteSettingsInput {
    pub host: Option<String>,
    pub ssh_port: Option<u16>,
    pub username: Option<String>,
    pub mac_address: Option<String>,
    pub broadcast_ip: Option<String>,
    pub wol_port: Option<u16>,
    pub ssh_key_path: Option<String>,
    pub default_session: Option<String>,
    pub default_command: Option<String>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateAiSettingsInput {
    pub provider: Option<String>,
    pub api_key: Option<String>,
    #[serde(default)]
    pub clear_api_key: bool,
    pub model: Option<String>,
    pub base_url: Option<String>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateCaldavSettingsInput {
    pub mode: Option<String>,
    pub base_url: Option<String>,
    pub public_url: Option<String>,
    pub username: Option<String>,
    pub password: Option<String>,
    #[serde(default)]
    pub clear_password: bool,
    pub calendar: Option<String>,
    pub calendar_label: Option<String>,
    pub tasks_calendar: Option<String>,
    pub events_calendar_url: Option<String>,
    pub tasks_calendar_url: Option<String>,
    pub web_tasks_url: Option<String>,
    pub web_calendar_url: Option<String>,
    pub seshat_public_url: Option<String>,
    pub sync_interval_secs: Option<u64>,
    pub carddav_addressbook: Option<String>,
    pub carddav_url: Option<String>,
    pub carddav_sync_group: Option<String>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateImmichSettingsInput {
    pub base_url: Option<String>,
    pub public_url: Option<String>,
    pub api_key: Option<String>,
    #[serde(default)]
    pub clear_api_key: bool,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateWorkspaceModelSettingsInput {
    pub journal_type_id: Option<String>,
    pub communication_type_id: Option<String>,
    pub contact_type_ids: Option<Vec<String>>,
    pub journal_tab_type_ids: Option<Vec<String>>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateTranscriptionSettingsInput {
    pub whisper_url: Option<String>,
    pub whisper_model: Option<String>,
    pub whisper_api_key: Option<String>,
    #[serde(default)]
    pub clear_whisper_api_key: bool,
    pub language: Option<String>,
    pub allow_cloud_fallback: Option<bool>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateImapSettingsInput {
    pub host: Option<String>,
    pub port: Option<u16>,
    pub username: Option<String>,
    pub password: Option<String>,
    #[serde(default)]
    pub clear_password: bool,
    pub folder: Option<String>,
    pub processed_folder: Option<String>,
    pub mark_as_read: Option<bool>,
    pub max_per_sync: Option<usize>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateWeatherSettingsInput {
    pub enabled: Option<bool>,
    pub location_name: Option<String>,
    pub latitude: Option<f64>,
    pub longitude: Option<f64>,
    #[serde(default)]
    pub clear_location: bool,
    pub write_journal_facts: Option<bool>,
    pub enable_radvor: Option<bool>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateServerSettingsInput {
    pub ai: Option<UpdateAiSettingsInput>,
    pub sensitive_ai: Option<UpdateAiSettingsInput>,
    pub caldav: Option<UpdateCaldavSettingsInput>,
    pub immich: Option<UpdateImmichSettingsInput>,
    pub workspace_model: Option<UpdateWorkspaceModelSettingsInput>,
    pub saved_views: Option<Vec<StoredSavedView>>,
    pub transcription: Option<UpdateTranscriptionSettingsInput>,
    pub imap: Option<UpdateImapSettingsInput>,
    pub weather: Option<UpdateWeatherSettingsInput>,
    pub remote: Option<UpdateRemoteSettingsInput>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PublicAiSettings {
    pub provider: String,
    pub model: String,
    pub base_url: String,
    pub has_api_key: bool,
    pub configured: bool,
    pub source: String, // "ui" | "env" | "none"
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PublicCaldavSettings {
    pub mode: String, // "nextcloud" | "custom"
    pub base_url: String,
    pub public_url: String,
    pub username: String,
    pub has_password: bool,
    pub calendar: String,
    pub calendar_label: String,
    pub tasks_calendar: String,
    pub events_calendar_url: String,
    pub tasks_calendar_url: String,
    pub web_tasks_url: String,
    pub web_calendar_url: String,
    pub seshat_public_url: String,
    pub sync_interval_secs: u64,
    #[serde(default)]
    pub carddav_addressbook: String,
    #[serde(default)]
    pub carddav_url: String,
    #[serde(default)]
    pub carddav_sync_group: String,
    pub configured: bool,
    pub source: String, // "ui" | "env" | "none"
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PublicImmichSettings {
    pub base_url: String,
    pub public_url: String,
    pub has_api_key: bool,
    pub configured: bool,
    pub source: String, // "ui" | "env" | "none"
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PublicTranscriptionSettings {
    pub whisper_url: String,
    pub whisper_model: String,
    pub has_whisper_api_key: bool,
    pub language: String,
    pub allow_cloud_fallback: bool,
    pub configured: bool,
    pub source: String, // "ui" | "env" | "none"
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PublicImapSettings {
    pub host: String,
    pub port: u16,
    pub username: String,
    pub has_password: bool,
    pub folder: String,
    pub processed_folder: String,
    pub mark_as_read: bool,
    pub max_per_sync: usize,
    pub configured: bool,
    pub source: String, // "ui" | "env" | "none"
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PublicWeatherSettings {
    pub enabled: bool,
    pub location_name: String,
    pub latitude: Option<f64>,
    pub longitude: Option<f64>,
    pub write_journal_facts: bool,
    pub enable_radvor: bool,
    pub configured: bool,
    pub source: String, // "ui" | "env" | "none"
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PublicServerSettings {
    pub ai: PublicAiSettings,
    pub sensitive_ai: PublicAiSettings,
    pub caldav: PublicCaldavSettings,
    pub immich: PublicImmichSettings,
    #[serde(default)]
    pub workspace_model: StoredWorkspaceModelSettings,
    #[serde(default)]
    pub saved_views: Vec<StoredSavedView>,
    pub transcription: PublicTranscriptionSettings,
    pub imap: PublicImapSettings,
    pub weather: PublicWeatherSettings,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IntegrationTestResult {
    pub ok: bool,
    pub message: String,
}

pub fn load_settings(path: &Path) -> StoredServerSettings {
    if !path.is_file() {
        return StoredServerSettings::default();
    }
    match std::fs::read_to_string(path) {
        Ok(raw) => serde_json::from_str(&raw).unwrap_or_else(|e| {
            tracing::warn!("Could not parse {}: {e}", path.display());
            StoredServerSettings::default()
        }),
        Err(e) => {
            tracing::warn!("Could not read {}: {e}", path.display());
            StoredServerSettings::default()
        }
    }
}

pub fn save_settings(path: &Path, settings: &StoredServerSettings) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| format!("Konnte Einstellungs-Ordner nicht anlegen: {e}"))?;
    }
    let json = serde_json::to_string_pretty(settings)
        .map_err(|e| format!("Serialisierungsfehler: {e}"))?;
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, json.as_bytes())
        .map_err(|e| format!("Konnte Einstellungen nicht schreiben: {e}"))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o600));
    }
    std::fs::rename(&tmp, path)
        .map_err(|e| format!("Konnte Einstellungsdatei nicht speichern: {e}"))?;
    Ok(())
}

fn apply_ai_update(target: &mut StoredAiSettings, ai: UpdateAiSettingsInput) {
    if let Some(p) = ai.provider {
        target.provider = p.trim().to_lowercase();
    }
    if ai.clear_api_key {
        target.api_key.clear();
    } else if let Some(key) = ai.api_key {
        let trimmed = key.trim();
        if !trimmed.is_empty() {
            target.api_key = trimmed.to_string();
        }
    }
    if let Some(m) = ai.model {
        target.model = m.trim().to_string();
    }
    if let Some(u) = ai.base_url {
        target.base_url = u.trim().trim_end_matches('/').to_string();
    }
}

pub fn apply_update(current: &mut StoredServerSettings, input: UpdateServerSettingsInput) {
    if let Some(ai) = input.ai {
        apply_ai_update(&mut current.ai, ai);
    }
    if let Some(sai) = input.sensitive_ai {
        apply_ai_update(&mut current.sensitive_ai, sai);
    }

    if let Some(cal) = input.caldav {
        if let Some(m) = cal.mode {
            current.caldav.mode = m.trim().to_lowercase();
        }
        if let Some(u) = cal.base_url {
            current.caldav.base_url = u.trim().trim_end_matches('/').to_string();
        }
        if let Some(u) = cal.public_url {
            current.caldav.public_url = u.trim().trim_end_matches('/').to_string();
        }
        if let Some(u) = cal.username {
            current.caldav.username = u.trim().to_string();
        }
        if cal.clear_password {
            current.caldav.password.clear();
        } else if let Some(pw) = cal.password {
            let trimmed = pw.trim();
            if !trimmed.is_empty() {
                current.caldav.password = trimmed.to_string();
            }
        }
        if let Some(c) = cal.calendar {
            current.caldav.calendar = c.trim().trim_matches('/').to_string();
        }
        if let Some(l) = cal.calendar_label {
            current.caldav.calendar_label = l.trim().to_string();
        }
        if let Some(tc) = cal.tasks_calendar {
            current.caldav.tasks_calendar = tc.trim().trim_matches('/').to_string();
        }
        if let Some(u) = cal.events_calendar_url {
            current.caldav.events_calendar_url = u.trim().to_string();
        }
        if let Some(u) = cal.tasks_calendar_url {
            current.caldav.tasks_calendar_url = u.trim().to_string();
        }
        if let Some(u) = cal.web_tasks_url {
            current.caldav.web_tasks_url = u.trim().to_string();
        }
        if let Some(u) = cal.web_calendar_url {
            current.caldav.web_calendar_url = u.trim().to_string();
        }
        if let Some(u) = cal.seshat_public_url {
            current.caldav.seshat_public_url = u.trim().trim_end_matches('/').to_string();
        }
        if let Some(secs) = cal.sync_interval_secs {
            current.caldav.sync_interval_secs = Some(secs.max(30));
        }
        if let Some(ab) = cal.carddav_addressbook {
            current.caldav.carddav_addressbook = ab.trim().trim_matches('/').to_string();
        }
        if let Some(u) = cal.carddav_url {
            current.caldav.carddav_url = u.trim().to_string();
        }
        if let Some(g) = cal.carddav_sync_group {
            current.caldav.carddav_sync_group = g.trim().to_string();
        }
    }

    if let Some(im) = input.immich {
        if let Some(u) = im.base_url {
            current.immich.base_url = u.trim().trim_end_matches('/').to_string();
        }
        if let Some(u) = im.public_url {
            current.immich.public_url = u.trim().trim_end_matches('/').to_string();
        }
        if im.clear_api_key {
            current.immich.api_key.clear();
        } else if let Some(key) = im.api_key {
            let trimmed = key.trim();
            if !trimmed.is_empty() {
                current.immich.api_key = trimmed.to_string();
            }
        }
    }

    if let Some(wm) = input.workspace_model {
        if let Some(id) = wm.journal_type_id {
            current.workspace_model.journal_type_id = id.trim().to_string();
        }
        if let Some(id) = wm.communication_type_id {
            current.workspace_model.communication_type_id = id.trim().to_string();
        }
        if let Some(ids) = wm.contact_type_ids {
            current.workspace_model.contact_type_ids = ids
                .into_iter()
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .collect();
        }
        if let Some(ids) = wm.journal_tab_type_ids {
            current.workspace_model.journal_tab_type_ids = ids
                .into_iter()
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .collect();
        }
    }

    if let Some(views) = input.saved_views {
        current.saved_views = views
            .into_iter()
            .filter(|v| !v.id.trim().is_empty() && !v.name.trim().is_empty() && !v.type_id.trim().is_empty())
            .collect();
    }

    if let Some(tr) = input.transcription {
        if let Some(u) = tr.whisper_url {
            current.transcription.whisper_url = u.trim().trim_end_matches('/').to_string();
        }
        if let Some(m) = tr.whisper_model {
            current.transcription.whisper_model = m.trim().to_string();
        }
        if tr.clear_whisper_api_key {
            current.transcription.whisper_api_key.clear();
        } else if let Some(k) = tr.whisper_api_key {
            let trimmed = k.trim();
            if !trimmed.is_empty() {
                current.transcription.whisper_api_key = trimmed.to_string();
            }
        }
        if let Some(l) = tr.language {
            current.transcription.language = l.trim().to_string();
        }
        if let Some(allow) = tr.allow_cloud_fallback {
            current.transcription.allow_cloud_fallback = Some(allow);
        }
    }

    if let Some(im) = input.imap {
        if let Some(h) = im.host {
            current.imap.host = h.trim().to_string();
        }
        if let Some(p) = im.port {
            current.imap.port = Some(if p == 0 { 993 } else { p });
        }
        if let Some(u) = im.username {
            current.imap.username = u.trim().to_string();
        }
        if im.clear_password {
            current.imap.password.clear();
        } else if let Some(pw) = im.password {
            let trimmed = pw.trim();
            if !trimmed.is_empty() {
                current.imap.password = trimmed.to_string();
            }
        }
        if let Some(f) = im.folder {
            current.imap.folder = f.trim().to_string();
        }
        if let Some(pf) = im.processed_folder {
            current.imap.processed_folder = pf.trim().to_string();
        }
        if let Some(mr) = im.mark_as_read {
            current.imap.mark_as_read = Some(mr);
        }
        if let Some(max) = im.max_per_sync {
            current.imap.max_per_sync = Some(max.clamp(1, 200));
        }
    }

    if let Some(w) = input.weather {
        if let Some(en) = w.enabled {
            current.weather.enabled = Some(en);
        }
        if w.clear_location {
            current.weather.location_name.clear();
            current.weather.latitude = None;
            current.weather.longitude = None;
        } else {
            if let Some(name) = w.location_name {
                current.weather.location_name = name.trim().to_string();
            }
            if let Some(lat) = w.latitude {
                if lat.is_finite() && (-90.0..=90.0).contains(&lat) {
                    current.weather.latitude = Some(lat);
                }
            }
            if let Some(lon) = w.longitude {
                if lon.is_finite() && (-180.0..=180.0).contains(&lon) {
                    current.weather.longitude = Some(lon);
                }
            }
        }
        if let Some(wf) = w.write_journal_facts {
            current.weather.write_journal_facts = Some(wf);
        }
        if let Some(er) = w.enable_radvor {
            current.weather.enable_radvor = Some(er);
        }
    }

    if let Some(r) = input.remote {
        if let Some(h) = r.host {
            current.remote.host = h.trim().to_string();
        }
        if let Some(p) = r.ssh_port {
            current.remote.ssh_port = Some(if p == 0 { 22 } else { p });
        }
        if let Some(u) = r.username {
            current.remote.username = u.trim().to_string();
        }
        if let Some(m) = r.mac_address {
            current.remote.mac_address = m.trim().to_string();
        }
        if let Some(b) = r.broadcast_ip {
            current.remote.broadcast_ip = b.trim().to_string();
        }
        if let Some(wp) = r.wol_port {
            current.remote.wol_port = Some(if wp == 0 { 9 } else { wp });
        }
        if let Some(k) = r.ssh_key_path {
            current.remote.ssh_key_path = k.trim().to_string();
        }
        if let Some(s) = r.default_session {
            current.remote.default_session = s.trim().to_string();
        }
        if let Some(c) = r.default_command {
            current.remote.default_command = c.trim().to_string();
        }
    }
}
