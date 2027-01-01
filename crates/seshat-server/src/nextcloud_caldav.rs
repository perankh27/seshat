use std::time::Duration;

use chrono::{Datelike, Local, NaiveDate, Utc};
use regex::Regex;
use reqwest::{Client, Method, StatusCode};
use serde::{Deserialize, Serialize};
use seshat_core::db::SeshatDb;
use uuid::Uuid;

use crate::journal_sync::{self, CheckoffTarget, JournalCheckoffRequest};
use crate::settings::{IntegrationTestResult, PublicCaldavSettings, StoredServerSettings};
use crate::ServerState;

#[derive(Debug, Clone)]
pub struct NextcloudCaldavConfig {
    pub mode: String, // "nextcloud" | "custom"
    pub base_url: String,
    pub public_url: Option<String>,
    pub username: String,
    pub password: String,
    pub calendar: String,
    pub calendar_label: String,
    pub tasks_calendar: String,
    pub events_calendar_url: Option<String>,
    pub tasks_calendar_url: Option<String>,
    pub web_tasks_url: Option<String>,
    pub web_calendar_url: Option<String>,
    pub seshat_public_url: String,
    pub sync_interval_secs: u64,
    pub source: String, // "ui" | "env"
}

fn url_origin(raw: &str) -> String {
    let trimmed = raw.trim();
    let Some(scheme_pos) = trimmed.find("://") else {
        return trimmed.trim_end_matches('/').to_string();
    };
    let after_scheme = &trimmed[scheme_pos + 3..];
    match after_scheme.find('/') {
        Some(slash) => trimmed[..scheme_pos + 3 + slash].to_string(),
        None => trimmed.to_string(),
    }
}

fn ensure_trailing_slash(raw: &str) -> String {
    let t = raw.trim();
    if t.ends_with('/') {
        t.to_string()
    } else {
        format!("{t}/")
    }
}

fn infer_public_nextcloud_url(explicit: Option<&str>, base_url: &str) -> Option<String> {
    if let Some(ex) = explicit.map(|s| s.trim().trim_end_matches('/')).filter(|s| !s.is_empty()) {
        return Some(ex.to_string());
    }
    if let Ok(ex) = std::env::var("NEXTCLOUD_PUBLIC_URL") {
        let trimmed = ex.trim().trim_end_matches('/');
        if !trimmed.is_empty() {
            return Some(trimmed.to_string());
        }
    }
    let trimmed = base_url.trim().trim_end_matches('/');
    if trimmed.starts_with("https://") {
        return Some(trimmed.to_string());
    }
    if let Some(rest) = trimmed.strip_prefix("http://") {
        let host = rest.split(['/', ':']).next().unwrap_or("");
        if host.contains('.') || host == "localhost" {
            return Some(trimmed.to_string());
        }
    }
    None
}

impl NextcloudCaldavConfig {
    pub fn from_env() -> Option<Self> {
        let env_events_url = std::env::var("CALDAV_EVENTS_URL")
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        let env_tasks_url = std::env::var("CALDAV_TASKS_URL")
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());

        let base_url = std::env::var("NEXTCLOUD_URL")
            .or_else(|_| std::env::var("CALDAV_URL"))
            .ok()
            .map(|s| s.trim().trim_end_matches('/').to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_default();

        let is_custom = env_events_url.is_some() || env_tasks_url.is_some();
        if !is_custom && base_url.is_empty() {
            return None;
        }

        let username = std::env::var("NEXTCLOUD_USER")
            .or_else(|_| std::env::var("CALDAV_USER"))
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())?;
        let password = std::env::var("NEXTCLOUD_PASSWORD")
            .or_else(|_| std::env::var("CALDAV_PASSWORD"))
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())?;

        let calendar = std::env::var("NEXTCLOUD_BIRTHDAY_CALENDAR")
            .or_else(|_| std::env::var("NEXTCLOUD_CALENDAR"))
            .ok()
            .map(|s| s.trim().trim_matches('/').to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "personal".to_string());
        let calendar_label = std::env::var("NEXTCLOUD_CALENDAR_LABEL")
            .or_else(|_| std::env::var("CALDAV_CALENDAR_LABEL"))
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| {
                if is_custom {
                    "CalDAV".to_string()
                } else if calendar.eq_ignore_ascii_case("personal") {
                    "Persönlich".to_string()
                } else {
                    calendar.clone()
                }
            });
        let tasks_calendar = std::env::var("NEXTCLOUD_TASKS_CALENDAR")
            .ok()
            .map(|s| s.trim().trim_matches('/').to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "aufgaben".to_string());
        let seshat_public_url = std::env::var("SESHAT_PUBLIC_URL")
            .ok()
            .map(|s| s.trim().trim_end_matches('/').to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_default();
        let sync_interval_secs = std::env::var("NEXTCLOUD_JOURNAL_SYNC_INTERVAL_SECS")
            .or_else(|_| std::env::var("CALDAV_SYNC_INTERVAL_SECS"))
            .ok()
            .and_then(|s| s.parse().ok())
            .filter(|&v| v >= 30)
            .unwrap_or(900);

        let public_url = if is_custom {
            None
        } else {
            infer_public_nextcloud_url(None, &base_url)
        };

        Some(Self {
            mode: if is_custom { "custom".to_string() } else { "nextcloud".to_string() },
            base_url,
            public_url,
            username,
            password,
            calendar,
            calendar_label,
            tasks_calendar,
            events_calendar_url: env_events_url,
            tasks_calendar_url: env_tasks_url,
            web_tasks_url: std::env::var("CALDAV_WEB_TASKS_URL").ok().filter(|s| !s.trim().is_empty()),
            web_calendar_url: std::env::var("CALDAV_WEB_CALENDAR_URL").ok().filter(|s| !s.trim().is_empty()),
            seshat_public_url,
            sync_interval_secs,
            source: "env".to_string(),
        })
    }

    pub fn resolve(stored: &StoredServerSettings) -> Option<Self> {
        let env_cfg = Self::from_env();
        let ui = &stored.caldav;
        let has_ui = !ui.mode.is_empty()
            || !ui.base_url.is_empty()
            || !ui.username.is_empty()
            || !ui.password.is_empty()
            || !ui.events_calendar_url.is_empty()
            || !ui.tasks_calendar_url.is_empty();

        if !has_ui {
            return env_cfg;
        }

        let pick = |u: &str, e: Option<&str>, default: &str| -> String {
            if !u.trim().is_empty() {
                u.trim().to_string()
            } else if let Some(ev) = e.filter(|s| !s.trim().is_empty()) {
                ev.trim().to_string()
            } else {
                default.to_string()
            }
        };

        let mode = if !ui.mode.is_empty() {
            ui.mode.clone()
        } else if !ui.events_calendar_url.is_empty() || !ui.tasks_calendar_url.is_empty() {
            "custom".to_string()
        } else if let Some(ref e) = env_cfg {
            e.mode.clone()
        } else {
            "nextcloud".to_string()
        };

        let base_url = pick(&ui.base_url, env_cfg.as_ref().map(|e| e.base_url.as_str()), "");
        let username = pick(&ui.username, env_cfg.as_ref().map(|e| e.username.as_str()), "");
        let password = pick(&ui.password, env_cfg.as_ref().map(|e| e.password.as_str()), "");
        let events_calendar_url = {
            let v = pick(
                &ui.events_calendar_url,
                env_cfg.as_ref().and_then(|e| e.events_calendar_url.as_deref()),
                "",
            );
            if v.is_empty() { None } else { Some(v) }
        };
        let tasks_calendar_url = {
            let v = pick(
                &ui.tasks_calendar_url,
                env_cfg.as_ref().and_then(|e| e.tasks_calendar_url.as_deref()),
                "",
            );
            if v.is_empty() { None } else { Some(v) }
        };

        if username.is_empty() || password.is_empty() {
            return None;
        }
        if mode == "custom" {
            if events_calendar_url.is_none() && tasks_calendar_url.is_none() {
                return None;
            }
        } else if base_url.is_empty() {
            return None;
        }

        let calendar = pick(&ui.calendar, env_cfg.as_ref().map(|e| e.calendar.as_str()), "personal");
        let calendar_label = pick(
            &ui.calendar_label,
            env_cfg.as_ref().map(|e| e.calendar_label.as_str()),
            if mode == "custom" { "CalDAV" } else { "Persönlich" },
        );
        let tasks_calendar = pick(
            &ui.tasks_calendar,
            env_cfg.as_ref().map(|e| e.tasks_calendar.as_str()),
            "aufgaben",
        );
        let seshat_public_url = pick(
            &ui.seshat_public_url,
            env_cfg.as_ref().map(|e| e.seshat_public_url.as_str()),
            "",
        );
        let sync_interval_secs = ui
            .sync_interval_secs
            .or_else(|| env_cfg.as_ref().map(|e| e.sync_interval_secs))
            .unwrap_or(900)
            .max(30);

        let public_url = if mode == "custom" {
            None
        } else {
            infer_public_nextcloud_url(
                if ui.public_url.is_empty() { None } else { Some(&ui.public_url) },
                &base_url,
            )
        };
        let web_tasks_url = {
            let v = pick(&ui.web_tasks_url, env_cfg.as_ref().and_then(|e| e.web_tasks_url.as_deref()), "");
            if v.is_empty() { None } else { Some(v) }
        };
        let web_calendar_url = {
            let v = pick(&ui.web_calendar_url, env_cfg.as_ref().and_then(|e| e.web_calendar_url.as_deref()), "");
            if v.is_empty() { None } else { Some(v) }
        };

        Some(Self {
            mode,
            base_url,
            public_url,
            username,
            password,
            calendar,
            calendar_label,
            tasks_calendar,
            events_calendar_url,
            tasks_calendar_url,
            web_tasks_url,
            web_calendar_url,
            seshat_public_url,
            sync_interval_secs,
            source: "ui".to_string(),
        })
    }

    pub fn resolve_from_state(state: &ServerState) -> Option<Self> {
        let guard = state.settings.lock().ok()?;
        Self::resolve(&guard)
    }

    pub fn nextcloud_tasks_web_url(&self) -> Option<String> {
        self.web_tasks_url
            .clone()
            .or_else(|| self.public_url.as_ref().map(|u| format!("{u}/apps/tasks/")))
    }

    pub fn nextcloud_calendar_web_url(&self) -> Option<String> {
        self.web_calendar_url
            .clone()
            .or_else(|| self.public_url.as_ref().map(|u| format!("{u}/apps/calendar/")))
    }

    pub fn event_uid(entity_id: &str) -> String {
        let clean: String = entity_id
            .chars()
            .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
            .collect();
        format!("seshat-birthday-{clean}")
    }

    pub fn event_url(&self, entity_id: &str) -> String {
        let uid = Self::event_uid(entity_id);
        if self.mode == "custom" {
            if let Some(ref coll) = self.events_calendar_url {
                return format!("{}{}.ics", ensure_trailing_slash(coll), uid);
            }
        }
        format!(
            "{}/remote.php/dav/calendars/{}/{}/{}.ics",
            self.base_url, self.username, self.calendar, uid
        )
    }

    pub fn tasks_collection_url(&self) -> String {
        if self.mode == "custom" {
            if let Some(ref coll) = self.tasks_calendar_url {
                return ensure_trailing_slash(coll);
            }
        }
        format!(
            "{}/remote.php/dav/calendars/{}/{}/",
            self.base_url, self.username, self.tasks_calendar
        )
    }

    pub fn allowed_origin(&self) -> String {
        if self.mode == "custom" {
            if let Some(ref coll) = self.tasks_calendar_url.as_ref().or(self.events_calendar_url.as_ref()) {
                return url_origin(coll);
            }
        }
        url_origin(&self.base_url)
    }

    pub fn resolve_href_url(&self, href: &str) -> String {
        if href.starts_with("http://") || href.starts_with("https://") {
            href.to_string()
        } else {
            format!("{}{}", self.allowed_origin(), href)
        }
    }
}

pub fn public_caldav_settings(stored: &StoredServerSettings) -> PublicCaldavSettings {
    let ui = &stored.caldav;
    let carddav_addressbook = if ui.carddav_addressbook.trim().is_empty() {
        "contacts".to_string()
    } else {
        ui.carddav_addressbook.trim().trim_matches('/').to_string()
    };
    let carddav_url = ui.carddav_url.clone();
    let carddav_sync_group = ui.carddav_sync_group.clone();

    if let Some(cfg) = NextcloudCaldavConfig::resolve(stored) {
        return PublicCaldavSettings {
            mode: cfg.mode,
            base_url: cfg.base_url,
            public_url: cfg.public_url.unwrap_or_default(),
            username: cfg.username,
            has_password: !cfg.password.is_empty(),
            calendar: cfg.calendar,
            calendar_label: cfg.calendar_label,
            tasks_calendar: cfg.tasks_calendar,
            events_calendar_url: cfg.events_calendar_url.unwrap_or_default(),
            tasks_calendar_url: cfg.tasks_calendar_url.unwrap_or_default(),
            web_tasks_url: cfg.web_tasks_url.unwrap_or_default(),
            web_calendar_url: cfg.web_calendar_url.unwrap_or_default(),
            seshat_public_url: cfg.seshat_public_url,
            sync_interval_secs: cfg.sync_interval_secs,
            carddav_addressbook,
            carddav_url,
            carddav_sync_group,
            configured: true,
            source: cfg.source,
        };
    }
    PublicCaldavSettings {
        mode: if ui.mode.is_empty() { "nextcloud".to_string() } else { ui.mode.clone() },
        base_url: ui.base_url.clone(),
        public_url: ui.public_url.clone(),
        username: ui.username.clone(),
        has_password: !ui.password.is_empty(),
        calendar: if ui.calendar.is_empty() { "personal".to_string() } else { ui.calendar.clone() },
        calendar_label: if ui.calendar_label.is_empty() { "Persönlich".to_string() } else { ui.calendar_label.clone() },
        tasks_calendar: if ui.tasks_calendar.is_empty() { "aufgaben".to_string() } else { ui.tasks_calendar.clone() },
        events_calendar_url: ui.events_calendar_url.clone(),
        tasks_calendar_url: ui.tasks_calendar_url.clone(),
        web_tasks_url: ui.web_tasks_url.clone(),
        web_calendar_url: ui.web_calendar_url.clone(),
        seshat_public_url: ui.seshat_public_url.clone(),
        sync_interval_secs: ui.sync_interval_secs.unwrap_or(900),
        carddav_addressbook,
        carddav_url,
        carddav_sync_group,
        configured: false,
        source: "none".to_string(),
    }
}

pub async fn test_connection(cfg: &NextcloudCaldavConfig) -> IntegrationTestResult {
    let client = match build_client() {
        Ok(c) => c,
        Err(e) => return IntegrationTestResult { ok: false, message: e },
    };
    if cfg.mode == "custom" && cfg.tasks_calendar_url.is_none() {
        if let Some(ref ev_url) = cfg.events_calendar_url {
            let propfind = Method::from_bytes(b"PROPFIND").unwrap_or(Method::GET);
            return match client
                .request(propfind, ev_url)
                .basic_auth(&cfg.username, Some(&cfg.password))
                .header("Depth", "0")
                .send()
                .await
            {
                Ok(resp) if resp.status().is_success() || resp.status().as_u16() == 207 => {
                    IntegrationTestResult {
                        ok: true,
                        message: format!("CalDAV-Terminkalender erreichbar ({})", cfg.calendar_label),
                    }
                }
                Ok(resp) => IntegrationTestResult {
                    ok: false,
                    message: format!("CalDAV Fehler: HTTP {}", resp.status()),
                },
                Err(e) => IntegrationTestResult {
                    ok: false,
                    message: format!("CalDAV nicht erreichbar: {e}"),
                },
            };
        }
    }

    match fetch_all_vtodo_tasks(&client, cfg).await {
        Ok(tasks) => {
            let open = tasks.iter().filter(|t| !t.status.eq_ignore_ascii_case("COMPLETED")).count();
            IntegrationTestResult {
                ok: true,
                message: format!(
                    "CalDAV verbunden — {} offene / {} gesamte Aufgaben gefunden",
                    open,
                    tasks.len()
                ),
            }
        }
        Err(e) => IntegrationTestResult { ok: false, message: e },
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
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

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncBirthdayRequest {
    pub date: Option<String>,
    pub title: Option<String>,
    pub type_names: Option<Vec<String>>,
}

fn build_client() -> Result<Client, String> {
    Client::builder()
        .connect_timeout(Duration::from_secs(6))
        .timeout(Duration::from_secs(20))
        .build()
        .map_err(|e| format!("HTTP-Client Fehler: {e}"))
}

pub fn parse_birth_date(raw: &str) -> Option<NaiveDate> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Ok(d) = NaiveDate::parse_from_str(trimmed, "%Y-%m-%d") {
        return Some(d);
    }
    if let Ok(d) = NaiveDate::parse_from_str(trimmed, "%d.%m.%Y") {
        return Some(d);
    }
    if let Ok(d) = NaiveDate::parse_from_str(trimmed, "%Y%m%d") {
        return Some(d);
    }
    None
}

pub fn is_birthday_predicate(title: &str, slug: &str) -> bool {
    let t = title.trim().to_lowercase();
    let s = slug.trim().to_lowercase();
    matches!(
        t.as_str(),
        "geburtsdatum" | "geburtstag" | "birthday" | "birthdate" | "birth date"
    ) || matches!(
        s.as_str(),
        "geburtsdatum" | "geburtstag" | "birthday" | "birthdate" | "birth_date"
    )
}

pub fn resolve_entity_birthday(
    db: &SeshatDb,
    entity_id: &str,
    req: &SyncBirthdayRequest,
) -> Result<(String, NaiveDate, Vec<String>), String> {
    let detail_opt = db.get_entity_detail(entity_id).ok();

    let title = req
        .title
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .or_else(|| detail_opt.as_ref().map(|d| d.entity.title.trim().to_string()))
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "Objekt nicht gefunden oder Titel leer.".to_string())?;

    let type_names = req
        .type_names
        .clone()
        .filter(|v| !v.is_empty())
        .or_else(|| {
            detail_opt
                .as_ref()
                .map(|d| d.types.iter().map(|t| t.title.clone()).collect())
        })
        .unwrap_or_default();

    let raw_date = req
        .date
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .or_else(|| {
            detail_opt.as_ref().and_then(|d| {
                d.properties
                    .iter()
                    .find(|p| is_birthday_predicate(&p.predicate.title, &p.predicate.slug))
                    .and_then(|p| p.latest_fact.as_ref())
                    .and_then(|f| f.value_text.clone())
            })
        })
        .ok_or_else(|| "Kein Geburtsdatum am Objekt gesetzt.".to_string())?;

    let birth_date = parse_birth_date(&raw_date)
        .ok_or_else(|| format!("Ungültiges Geburtsdatum: „{raw_date}“ (erwartet JJJJ-MM-TT)."))?;

    Ok((title, birth_date, type_names))
}

fn escape_ics_text(input: &str) -> String {
    input
        .replace('\\', "\\\\")
        .replace('\r', "")
        .replace('\n', "\\n")
        .replace(';', "\\;")
        .replace(',', "\\,")
}

fn unescape_ics_text(input: &str) -> String {
    input
        .replace("\\,", ",")
        .replace("\\;", ";")
        .replace("\\n", "\n")
        .replace("\\N", "\n")
        .replace("\\\\", "\\")
}

pub fn build_birthday_ics(
    uid: &str,
    title: &str,
    birth_date: NaiveDate,
    type_names: &[String],
) -> (String, String) {
    let now_stamp = Utc::now().format("%Y%m%dT%H%M%SZ").to_string();
    let start_str = birth_date.format("%Y%m%d").to_string();
    let end_date = birth_date.succ_opt().unwrap_or(birth_date);
    let end_str = end_date.format("%Y%m%d").to_string();

    let summary_plain = format!("🎂 {} (*{})", title.trim(), birth_date.year());
    let mut desc_lines = vec![format!(
        "Geburtstag von {} (geboren am {})",
        title.trim(),
        birth_date.format("%d.%m.%Y")
    )];
    if !type_names.is_empty() {
        desc_lines.push(format!("Typ: {}", type_names.join(", ")));
    }
    desc_lines.push("Verwaltet über Seshat".to_string());
    let desc_joined = desc_lines.join("\n");

    let ics = format!(
        "BEGIN:VCALENDAR\r\n\
         VERSION:2.0\r\n\
         PRODID:-//Seshat//Nextcloud Birthday Sync//DE\r\n\
         CALSCALE:GREGORIAN\r\n\
         BEGIN:VEVENT\r\n\
         UID:{uid}\r\n\
         DTSTAMP:{now_stamp}\r\n\
         DTSTART;VALUE=DATE:{start_str}\r\n\
         DTEND;VALUE=DATE:{end_str}\r\n\
         RRULE:FREQ=YEARLY\r\n\
         SUMMARY:{summary}\r\n\
         DESCRIPTION:{desc}\r\n\
         CATEGORIES:Geburtstag,Seshat\r\n\
         TRANSP:TRANSPARENT\r\n\
         END:VEVENT\r\n\
         END:VCALENDAR\r\n",
        uid = escape_ics_text(uid),
        summary = escape_ics_text(&summary_plain),
        desc = escape_ics_text(&desc_joined),
    );

    (ics, summary_plain)
}

fn unfold_ics(ics: &str) -> String {
    ics.replace("\r\n ", "")
        .replace("\r\n\t", "")
        .replace("\n ", "")
        .replace("\n\t", "")
}

fn extract_ics_field(ics: &str, key_prefix: &str) -> Option<String> {
    let unfolded = unfold_ics(ics);
    for line in unfolded.lines() {
        if let Some(rest) = line.strip_prefix(key_prefix) {
            if key_prefix.ends_with(':') {
                return Some(unescape_ics_text(rest.trim()));
            }
            if let Some((_, val)) = rest.split_once(':') {
                return Some(unescape_ics_text(val.trim()));
            }
        }
    }
    None
}

pub async fn get_birthday_status(
    cfg: Option<&NextcloudCaldavConfig>,
    entity_id: &str,
) -> Result<NextcloudBirthdayStatus, String> {
    let uid = NextcloudCaldavConfig::event_uid(entity_id);
    let Some(cfg) = cfg else {
        return Ok(NextcloudBirthdayStatus {
            configured: false,
            synced: false,
            calendar: String::new(),
            calendar_label: String::new(),
            event_uid: uid,
            date: None,
            summary: None,
        });
    };

    let client = build_client()?;
    let url = cfg.event_url(entity_id);
    let resp = client
        .get(&url)
        .basic_auth(&cfg.username, Some(&cfg.password))
        .send()
        .await
        .map_err(|e| format!("Nextcloud CalDAV nicht erreichbar: {e}"))?;

    if resp.status() == StatusCode::NOT_FOUND {
        return Ok(NextcloudBirthdayStatus {
            configured: true,
            synced: false,
            calendar: cfg.calendar.clone(),
            calendar_label: cfg.calendar_label.clone(),
            event_uid: uid,
            date: None,
            summary: None,
        });
    }

    if !resp.status().is_success() {
        return Err(format!("Nextcloud CalDAV Fehler: HTTP {}", resp.status()));
    }

    let body = resp.text().await.unwrap_or_default();
    let date = extract_ics_field(&body, "DTSTART")
        .and_then(|raw| parse_birth_date(&raw))
        .map(|d| d.format("%Y-%m-%d").to_string());
    let summary = extract_ics_field(&body, "SUMMARY:");

    Ok(NextcloudBirthdayStatus {
        configured: true,
        synced: true,
        calendar: cfg.calendar.clone(),
        calendar_label: cfg.calendar_label.clone(),
        event_uid: uid,
        date,
        summary,
    })
}

pub async fn upsert_birthday_event(
    cfg: &NextcloudCaldavConfig,
    entity_id: &str,
    title: &str,
    birth_date: NaiveDate,
    type_names: &[String],
) -> Result<NextcloudBirthdayStatus, String> {
    let uid = NextcloudCaldavConfig::event_uid(entity_id);
    let (ics, summary) = build_birthday_ics(&uid, title, birth_date, type_names);
    let client = build_client()?;
    let url = cfg.event_url(entity_id);

    let resp = client
        .put(&url)
        .basic_auth(&cfg.username, Some(&cfg.password))
        .header("Content-Type", "text/calendar; charset=utf-8")
        .body(ics)
        .send()
        .await
        .map_err(|e| format!("Nextcloud CalDAV Upload fehlgeschlagen: {e}"))?;

    if !resp.status().is_success() {
        let status = resp.status();
        let err_body = resp.text().await.unwrap_or_default();
        return Err(format!(
            "Nextcloud CalDAV PUT fehlgeschlagen (HTTP {status}): {}",
            err_body.chars().take(180).collect::<String>()
        ));
    }

    Ok(NextcloudBirthdayStatus {
        configured: true,
        synced: true,
        calendar: cfg.calendar.clone(),
        calendar_label: cfg.calendar_label.clone(),
        event_uid: uid,
        date: Some(birth_date.format("%Y-%m-%d").to_string()),
        summary: Some(summary),
    })
}

pub async fn delete_birthday_event(
    cfg: &NextcloudCaldavConfig,
    entity_id: &str,
) -> Result<NextcloudBirthdayStatus, String> {
    let uid = NextcloudCaldavConfig::event_uid(entity_id);
    let client = build_client()?;
    let url = cfg.event_url(entity_id);

    let resp = client
        .delete(&url)
        .basic_auth(&cfg.username, Some(&cfg.password))
        .send()
        .await
        .map_err(|e| format!("Nextcloud CalDAV Löschen fehlgeschlagen: {e}"))?;

    if !resp.status().is_success() && resp.status() != StatusCode::NOT_FOUND {
        return Err(format!(
            "Nextcloud CalDAV DELETE fehlgeschlagen: HTTP {}",
            resp.status()
        ));
    }

    Ok(NextcloudBirthdayStatus {
        configured: true,
        synced: false,
        calendar: cfg.calendar.clone(),
        calendar_label: cfg.calendar_label.clone(),
        event_uid: uid,
        date: None,
        summary: None,
    })
}

// ==================== Bidirectional Journal @-Checkbox <-> Nextcloud VTODO Sync ====================

#[derive(Debug, Clone)]
pub struct CaldavTask {
    pub uid: String,
    pub href: String,
    pub summary: String,
    pub status: String,
    pub due_date: Option<String>,
    pub completed_at: Option<String>,
    pub anytype_id: String,
    pub priority: i32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NextcloudTaskItem {
    pub uid: String,
    pub href: String,
    pub summary: String,
    pub status: String,
    pub completed: bool,
    pub due_date: Option<String>,
    pub completed_at: Option<String>,
    #[serde(default)]
    pub priority: i32,
    pub linked_entity_id: Option<String>,
    pub linked_entity_title: Option<String>,
    pub linked_entity_icon: Option<String>,
    pub in_current_month_journal: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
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

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NextcloudTasksOverview {
    pub configured: bool,
    pub tasks_calendar: String,
    pub nextcloud_tasks_url: Option<String>,
    pub nextcloud_calendar_url: Option<String>,
    pub tasks: Vec<NextcloudTaskItem>,
    pub journal_checkboxes: Vec<JournalCheckboxSyncStatus>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToggleNextcloudTaskRequest {
    pub href: String,
    pub completed: bool,
    #[serde(default)]
    pub linked_entity_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToggleNextcloudTaskResult {
    pub ok: bool,
    pub href: String,
    pub completed: bool,
    pub checked_in_seshat: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RescheduleTaskEntry {
    pub href: String,
    /// Target due date as `YYYY-MM-DD`, or `None` to remove the due date.
    #[serde(default)]
    pub due_date: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RescheduleNextcloudTasksRequest {
    pub items: Vec<RescheduleTaskEntry>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RescheduleTaskItemResult {
    pub href: String,
    pub due_date: Option<String>,
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RescheduleNextcloudTasksResult {
    pub ok: bool,
    pub updated: usize,
    pub failed: usize,
    pub results: Vec<RescheduleTaskItemResult>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchToggleNextcloudTasksRequest {
    pub items: Vec<ToggleNextcloudTaskRequest>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchToggleNextcloudTasksResult {
    pub ok: bool,
    pub updated: usize,
    pub failed: usize,
    pub checked_in_seshat: usize,
    pub results: Vec<ToggleNextcloudTaskResult>,
}

#[derive(Debug, Clone, Serialize)]
pub struct JournalTaskSyncAction {
    pub summary: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub due: Option<String>,
    pub action: String,
}

#[derive(Debug, Clone, Serialize)]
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

fn unescape_xml(input: &str) -> String {
    input
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&apos;", "'")
        .replace("&#13;", "\r")
        .replace("&#10;", "\n")
        .replace("&#xD;", "\r")
        .replace("&#xA;", "\n")
        .replace("&amp;", "&")
}

pub fn extract_clean_object_id(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    if let Some(pos) = trimmed.find("entity=") {
        let rest = &trimmed[pos + 7..];
        let id = rest.split(['&', '#', ' ']).next().unwrap_or("").trim();
        return id.to_string();
    }
    if let Some(pos) = trimmed.find("objectId=") {
        let rest = &trimmed[pos + 9..];
        let id = rest.split(['&', '#', ' ']).next().unwrap_or("").trim();
        return id.to_string();
    }
    trimmed.to_string()
}

fn parse_ics_date_ymd(raw: &str) -> Option<String> {
    let digits: String = raw.trim().chars().take(8).collect();
    if digits.len() == 8 && digits.chars().all(|c| c.is_ascii_digit()) {
        return Some(format!("{}-{}-{}", &digits[0..4], &digits[4..6], &digits[6..8]));
    }
    None
}

pub fn parse_vtodo_ics(href: &str, ics: &str) -> Option<CaldavTask> {
    let unfolded = unfold_ics(ics);
    let mut in_vtodo = false;
    let mut found_vtodo = false;
    let mut uid = String::new();
    let mut summary = String::new();
    let mut status = String::new();
    let mut due_date: Option<String> = None;
    let mut completed_at: Option<String> = None;
    let mut anytype_id = String::new();
    let mut priority: i32 = 0;

    for raw_line in unfolded.lines() {
        let line = raw_line.trim_end_matches('\r');
        if line == "BEGIN:VTODO" {
            in_vtodo = true;
            found_vtodo = true;
            continue;
        }
        if line == "END:VTODO" {
            in_vtodo = false;
            continue;
        }
        if !in_vtodo {
            continue;
        }
        if let Some((key, val)) = line.split_once(':') {
            let prop_name = key.split(';').next().unwrap_or(key).to_ascii_uppercase();
            match prop_name.as_str() {
                "UID" => uid = val.trim().to_string(),
                "SUMMARY" => summary = unescape_ics_text(val.trim()),
                "STATUS" => status = val.trim().to_ascii_uppercase(),
                "DUE" => due_date = parse_ics_date_ymd(val),
                "COMPLETED" => completed_at = parse_ics_date_ymd(val),
                "X-ANYTYPE-ID" => anytype_id = unescape_ics_text(val.trim()),
                "PRIORITY" => priority = val.trim().parse::<i32>().unwrap_or(0),
                _ => {}
            }
        }
    }

    if !found_vtodo {
        return None;
    }

    if uid.is_empty() {
        uid = href.to_string();
    }

    Some(CaldavTask {
        uid,
        href: href.to_string(),
        summary,
        status,
        due_date,
        completed_at,
        anytype_id,
        priority,
    })
}

pub fn parse_multistatus_vtodos(xml: &str) -> Vec<CaldavTask> {
    let resp_re = Regex::new(r"(?is)<(?:[a-z0-9_-]+:)?response\b[^>]*>(.*?)</(?:[a-z0-9_-]+:)?response>")
        .expect("valid response regex");
    let href_re = Regex::new(r"(?is)<(?:[a-z0-9_-]+:)?href\b[^>]*>(.*?)</(?:[a-z0-9_-]+:)?href>")
        .expect("valid href regex");
    let cal_re = Regex::new(
        r"(?is)<(?:[a-z0-9_-]+:)?calendar-data\b[^>]*>(.*?)</(?:[a-z0-9_-]+:)?calendar-data>",
    )
    .expect("valid calendar-data regex");

    let mut tasks = Vec::new();
    for cap in resp_re.captures_iter(xml) {
        let block = &cap[1];
        let Some(href_cap) = href_re.captures(block) else {
            continue;
        };
        let Some(cal_cap) = cal_re.captures(block) else {
            continue;
        };
        let href = unescape_xml(href_cap[1].trim());
        let mut cal_raw = cal_cap[1].trim().to_string();
        if let Some(stripped) = cal_raw
            .strip_prefix("<![CDATA[")
            .and_then(|s| s.strip_suffix("]]>"))
        {
            cal_raw = stripped.to_string();
        } else {
            cal_raw = unescape_xml(&cal_raw);
        }
        if let Some(task) = parse_vtodo_ics(&href, &cal_raw) {
            tasks.push(task);
        }
    }
    tasks
}

pub fn attach_seshat_link_ics(ics_data: &str, seshat_url: &str) -> String {
    let mut out = String::with_capacity(ics_data.len() + seshat_url.len() + 32);
    let mut in_vtodo = false;
    let mut inserted = false;

    for raw_line in ics_data.split('\n') {
        let line = raw_line.trim_end_matches('\r');
        if line.is_empty() && raw_line.is_empty() {
            continue;
        }
        if line == "BEGIN:VTODO" {
            in_vtodo = true;
            out.push_str(line);
            out.push_str("\r\n");
        } else if line == "END:VTODO" {
            if !inserted {
                out.push_str("X-ANYTYPE-ID:");
                out.push_str(seshat_url);
                out.push_str("\r\n");
                inserted = true;
            }
            in_vtodo = false;
            out.push_str(line);
            out.push_str("\r\n");
        } else if in_vtodo && line.starts_with("X-ANYTYPE-ID:") {
            if !inserted {
                out.push_str("X-ANYTYPE-ID:");
                out.push_str(seshat_url);
                out.push_str("\r\n");
                inserted = true;
            }
        } else {
            out.push_str(line);
            out.push_str("\r\n");
        }
    }
    out
}

pub fn mark_vtodo_completed_ics(ics_data: &str) -> String {
    let now_utc = Utc::now().format("%Y%m%dT%H%M%SZ").to_string();
    let mut out = String::with_capacity(ics_data.len() + 96);
    let mut in_vtodo = false;
    let mut status_inserted = false;

    for raw_line in ics_data.split('\n') {
        let line = raw_line.trim_end_matches('\r');
        if line.is_empty() && raw_line.is_empty() {
            continue;
        }
        if line == "BEGIN:VTODO" {
            in_vtodo = true;
            out.push_str(line);
            out.push_str("\r\n");
        } else if line == "END:VTODO" {
            if !status_inserted {
                out.push_str("STATUS:COMPLETED\r\n");
                out.push_str("PERCENT-COMPLETE:100\r\n");
                out.push_str("COMPLETED:");
                out.push_str(&now_utc);
                out.push_str("\r\n");
                status_inserted = true;
            }
            in_vtodo = false;
            out.push_str(line);
            out.push_str("\r\n");
        } else if in_vtodo
            && (line.starts_with("STATUS:")
                || line.starts_with("PERCENT-COMPLETE:")
                || line.starts_with("COMPLETED:"))
        {
            continue;
        } else {
            out.push_str(line);
            out.push_str("\r\n");
        }
    }
    out
}

pub fn mark_vtodo_reopened_ics(ics_data: &str) -> String {
    let now_utc = Utc::now().format("%Y%m%dT%H%M%SZ").to_string();
    let mut out = String::with_capacity(ics_data.len() + 64);
    let mut in_vtodo = false;
    let mut status_inserted = false;

    for raw_line in ics_data.split('\n') {
        let line = raw_line.trim_end_matches('\r');
        if line.is_empty() && raw_line.is_empty() {
            continue;
        }
        if line == "BEGIN:VTODO" {
            in_vtodo = true;
            out.push_str(line);
            out.push_str("\r\n");
        } else if line == "END:VTODO" {
            if !status_inserted {
                out.push_str("STATUS:NEEDS-ACTION\r\n");
                out.push_str("LAST-MODIFIED:");
                out.push_str(&now_utc);
                out.push_str("\r\n");
                status_inserted = true;
            }
            in_vtodo = false;
            out.push_str(line);
            out.push_str("\r\n");
        } else if in_vtodo
            && (line.starts_with("STATUS:")
                || line.starts_with("PERCENT-COMPLETE:")
                || line.starts_with("COMPLETED:")
                || line.starts_with("LAST-MODIFIED:"))
        {
            continue;
        } else {
            out.push_str(line);
            out.push_str("\r\n");
        }
    }
    out
}

pub fn set_vtodo_priority_ics(ics_data: &str, priority: i32) -> String {
    let clamped = priority.clamp(0, 9);
    let now_utc = Utc::now().format("%Y%m%dT%H%M%SZ").to_string();
    let mut out = String::with_capacity(ics_data.len() + 64);
    let mut in_vtodo = false;
    let mut priority_inserted = false;

    for raw_line in ics_data.split('\n') {
        let line = raw_line.trim_end_matches('\r');
        if line.is_empty() && raw_line.is_empty() {
            continue;
        }
        if line == "BEGIN:VTODO" {
            in_vtodo = true;
            out.push_str(line);
            out.push_str("\r\n");
        } else if line == "END:VTODO" {
            if !priority_inserted {
                if clamped > 0 {
                    out.push_str(&format!("PRIORITY:{clamped}\r\n"));
                }
                out.push_str("LAST-MODIFIED:");
                out.push_str(&now_utc);
                out.push_str("\r\n");
                priority_inserted = true;
            }
            in_vtodo = false;
            out.push_str(line);
            out.push_str("\r\n");
        } else if in_vtodo
            && (line.starts_with("PRIORITY:") || line.starts_with("LAST-MODIFIED:"))
        {
            continue;
        } else {
            out.push_str(line);
            out.push_str("\r\n");
        }
    }
    out
}

pub fn set_vtodo_due_ics(ics_data: &str, due_ymd: Option<&str>) -> String {
    let target_compact = due_ymd.map(|d| d.replace('-', ""));
    let now_utc = Utc::now().format("%Y%m%dT%H%M%SZ").to_string();
    let mut out = String::with_capacity(ics_data.len() + 64);
    let mut in_vtodo = false;
    let mut due_written = false;
    let mut last_mod_written = false;

    for raw_line in ics_data.split('\n') {
        let line = raw_line.trim_end_matches('\r');
        if line.is_empty() && raw_line.is_empty() {
            continue;
        }
        if line == "BEGIN:VTODO" {
            in_vtodo = true;
            out.push_str(line);
            out.push_str("\r\n");
        } else if line == "END:VTODO" {
            if !due_written {
                if let Some(ref compact) = target_compact {
                    out.push_str("DUE;VALUE=DATE:");
                    out.push_str(compact);
                    out.push_str("\r\n");
                }
                due_written = true;
            }
            if !last_mod_written {
                out.push_str("LAST-MODIFIED:");
                out.push_str(&now_utc);
                out.push_str("\r\n");
                last_mod_written = true;
            }
            in_vtodo = false;
            out.push_str(line);
            out.push_str("\r\n");
        } else if in_vtodo {
            let upper = line.to_ascii_uppercase();
            if upper.starts_with("DUE:") || upper.starts_with("DUE;") {
                if !due_written {
                    if let Some(ref compact) = target_compact {
                        if let Some((prop_part, val_part)) = line.split_once(':') {
                            let val_trimmed = val_part.trim();
                            // Preserve existing time-of-day & TZID if the task originally had a datetime DUE
                            if val_trimmed.len() > 8 && val_trimmed.as_bytes().get(8) == Some(&b'T') {
                                out.push_str(prop_part);
                                out.push(':');
                                out.push_str(compact);
                                out.push_str(&val_trimmed[8..]);
                                out.push_str("\r\n");
                            } else {
                                out.push_str("DUE;VALUE=DATE:");
                                out.push_str(compact);
                                out.push_str("\r\n");
                            }
                        } else {
                            out.push_str("DUE;VALUE=DATE:");
                            out.push_str(compact);
                            out.push_str("\r\n");
                        }
                    }
                    due_written = true;
                }
                continue;
            }
            if upper.starts_with("LAST-MODIFIED:") {
                if !last_mod_written {
                    out.push_str("LAST-MODIFIED:");
                    out.push_str(&now_utc);
                    out.push_str("\r\n");
                    last_mod_written = true;
                }
                continue;
            }
            out.push_str(line);
            out.push_str("\r\n");
        } else {
            out.push_str(line);
            out.push_str("\r\n");
        }
    }
    out
}

async fn fetch_all_vtodo_tasks(
    client: &Client,
    cfg: &NextcloudCaldavConfig,
) -> Result<Vec<CaldavTask>, String> {
    let report_method =
        Method::from_bytes(b"REPORT").map_err(|e| format!("REPORT method error: {e}"))?;
    let xml_body = "<c:calendar-query xmlns:d=\"DAV:\" xmlns:c=\"urn:ietf:params:xml:ns:caldav\">\
        <d:prop><c:calendar-data /></d:prop>\
        <c:filter><c:comp-filter name=\"VCALENDAR\"><c:comp-filter name=\"VTODO\" /></c:comp-filter></c:filter>\
        </c:calendar-query>";

    let resp = client
        .request(report_method, cfg.tasks_collection_url())
        .basic_auth(&cfg.username, Some(&cfg.password))
        .header("Content-Type", "application/xml; charset=utf-8")
        .header("Depth", "1")
        .body(xml_body)
        .send()
        .await
        .map_err(|e| format!("CalDAV REPORT fehlgeschlagen: {e}"))?;

    if !resp.status().is_success() {
        let status = resp.status();
        let body = resp.text().await.unwrap_or_default();
        return Err(format!(
            "CalDAV REPORT Fehler (HTTP {status}): {}",
            body.chars().take(180).collect::<String>()
        ));
    }

    let xml = resp
        .text()
        .await
        .map_err(|e| format!("CalDAV Antwort konnte nicht gelesen werden: {e}"))?;
    Ok(parse_multistatus_vtodos(&xml))
}

async fn create_vtodo_from_journal(
    client: &Client,
    cfg: &NextcloudCaldavConfig,
    summary: &str,
    cal_dav_due: &str,
    seshat_url: &str,
    priority: i32,
) -> Option<CaldavTask> {
    let uid = Uuid::new_v4().to_string();
    let now_utc = Utc::now().format("%Y%m%dT%H%M%SZ").to_string();

    let mut ics = String::new();
    ics.push_str("BEGIN:VCALENDAR\r\n");
    ics.push_str("VERSION:2.0\r\n");
    ics.push_str("PRODID:-//Seshat//Journal Tasks Sync//DE\r\n");
    ics.push_str("BEGIN:VTODO\r\n");
    ics.push_str(&format!("UID:{uid}\r\n"));
    ics.push_str(&format!("DTSTAMP:{now_utc}\r\n"));
    ics.push_str(&format!("SUMMARY:{}\r\n", escape_ics_text(summary)));
    if !cal_dav_due.trim().is_empty() {
        ics.push_str(&format!("DUE;VALUE=DATE:{}\r\n", cal_dav_due.trim()));
    }
    if priority > 0 {
        ics.push_str(&format!("PRIORITY:{}\r\n", priority.clamp(1, 9)));
    }
    if !seshat_url.trim().is_empty() {
        ics.push_str(&format!("X-ANYTYPE-ID:{}\r\n", seshat_url.trim()));
    }
    ics.push_str("STATUS:NEEDS-ACTION\r\n");
    ics.push_str("END:VTODO\r\n");
    ics.push_str("END:VCALENDAR\r\n");

    let full_url = format!("{}{uid}.ics", cfg.tasks_collection_url());
    let resp = client
        .put(&full_url)
        .basic_auth(&cfg.username, Some(&cfg.password))
        .header("Content-Type", "text/calendar; charset=utf-8")
        .body(ics.clone())
        .send()
        .await
        .ok()?;
    if !resp.status().is_success() {
        tracing::warn!(
            "Nextcloud VTODO erstellen fehlgeschlagen ({summary}): HTTP {}",
            resp.status()
        );
        return None;
    }

    let href = format!(
        "/remote.php/dav/calendars/{}/{}/{uid}.ics",
        cfg.username, cfg.tasks_calendar
    );
    parse_vtodo_ics(&href, &ics)
}

async fn update_vtodo_ics<F>(
    client: &Client,
    cfg: &NextcloudCaldavConfig,
    href: &str,
    transform: F,
) -> bool
where
    F: FnOnce(&str) -> String,
{
    let full_url = cfg.resolve_href_url(href);
    let Ok(get_resp) = client
        .get(&full_url)
        .basic_auth(&cfg.username, Some(&cfg.password))
        .send()
        .await
    else {
        return false;
    };
    if !get_resp.status().is_success() {
        return false;
    }
    let Ok(ics_body) = get_resp.text().await else {
        return false;
    };
    let updated = transform(&ics_body);
    let Ok(put_resp) = client
        .put(&full_url)
        .basic_auth(&cfg.username, Some(&cfg.password))
        .header("Content-Type", "text/calendar; charset=utf-8")
        .body(updated)
        .send()
        .await
    else {
        return false;
    };
    put_resp.status().is_success()
}

pub async fn run_bidirectional_journal_tasks_sync(
    state: &ServerState,
    cfg: &NextcloudCaldavConfig,
) -> Result<JournalTaskSyncResult, String> {
    let _guard = state.journal_sync_lock.lock().await;

    let today = Local::now().date_naive();
    let year = today.year();
    let month = today.month();

    let scan = {
        let view = state.view.lock().map_err(|e| format!("View lock: {e}"))?;
        journal_sync::scan_journal_checkboxes(&view, year, month)?
    };

    if scan.journals.is_empty() {
        return Ok(JournalTaskSyncResult {
            status: "ok".to_string(),
            journal_id: String::new(),
            journal_title: format!("{year}-{month:02}"),
            scanned_checkboxes: 0,
            created_in_nextcloud: 0,
            linked_existing: 0,
            completed_in_nextcloud: 0,
            completed_in_anytype: 0,
            completed_in_seshat: 0,
            results: Vec::new(),
        });
    }

    let primary_journal_id = scan.journals[0].id.clone();
    let journal_title = if scan.journals.len() == 1 {
        scan.journals[0].title.clone()
    } else {
        format!("Journal {year}-{month:02}")
    };

    let client = build_client()?;
    let mut nc_tasks = fetch_all_vtodo_tasks(&client, cfg).await?;

    let mut created_in_nextcloud = 0usize;
    let mut linked_existing = 0usize;
    let mut completed_in_nextcloud = 0usize;
    let mut completed_in_seshat = 0usize;
    let mut checkoff_items: Vec<CheckoffTarget> = Vec::new();
    let mut results: Vec<JournalTaskSyncAction> = Vec::new();

    let total_checkboxes = scan.checkboxes.len();
    for item in &scan.checkboxes {
        let object_id = item.object_id.trim();
        let target_name = item.object_title.trim();
        let mention_label = item.mention_label.trim();
        let cal_dav_date = item.cal_dav_date.trim();

        if object_id.is_empty() || target_name.is_empty() {
            continue;
        }
        let seshat_url = if cfg.seshat_public_url.is_empty() {
            object_id.to_string()
        } else {
            format!("{}/?entity={}", cfg.seshat_public_url, object_id)
        };

        // Match existing Nextcloud task: 1) by Seshat UUID in X-ANYTYPE-ID, 2) by exact summary
        let clean_target_name = journal_sync::strip_priority_marker(target_name);
        let clean_mention_label = journal_sync::strip_priority_marker(mention_label);
        let matched_idx = nc_tasks
            .iter()
            .position(|t| {
                let clean = extract_clean_object_id(&t.anytype_id);
                !clean.is_empty() && clean == object_id
            })
            .or_else(|| {
                nc_tasks.iter().position(|t| {
                    let s = journal_sync::strip_priority_marker(&t.summary);
                    s.eq_ignore_ascii_case(clean_target_name)
                        || (!clean_mention_label.is_empty()
                            && s.eq_ignore_ascii_case(clean_mention_label))
                })
            });

        match matched_idx {
            None => {
                if !item.checked {
                    if let Some(created) = create_vtodo_from_journal(
                        &client,
                        cfg,
                        clean_target_name,
                        cal_dav_date,
                        &seshat_url,
                        item.priority,
                    )
                    .await
                    {
                        nc_tasks.push(created);
                        created_in_nextcloud += 1;
                        results.push(JournalTaskSyncAction {
                            summary: clean_target_name.to_string(),
                            due: if cal_dav_date.is_empty() {
                                None
                            } else {
                                Some(cal_dav_date.to_string())
                            },
                            action: "created_in_nextcloud".to_string(),
                        });
                    }
                }
            }
            Some(idx) => {
                let href = nc_tasks[idx].href.clone();
                let nc_completed = nc_tasks[idx].status.eq_ignore_ascii_case("COMPLETED");
                let existing_clean_id = extract_clean_object_id(&nc_tasks[idx].anytype_id);

                if item.priority > 0
                    && (nc_tasks[idx].priority == 0 || nc_tasks[idx].priority >= 5)
                    && !href.is_empty()
                {
                    let target_prio = item.priority;
                    if update_vtodo_ics(&client, cfg, &href, |ics| {
                        set_vtodo_priority_ics(ics, target_prio)
                    })
                    .await
                    {
                        nc_tasks[idx].priority = target_prio;
                        results.push(JournalTaskSyncAction {
                            summary: clean_target_name.to_string(),
                            due: None,
                            action: "prioritized_in_nextcloud".to_string(),
                        });
                    }
                }

                if existing_clean_id != object_id && !href.is_empty() {
                    if update_vtodo_ics(&client, cfg, &href, |ics| {
                        attach_seshat_link_ics(ics, &seshat_url)
                    })
                    .await
                    {
                        nc_tasks[idx].anytype_id = seshat_url.clone();
                        linked_existing += 1;
                        results.push(JournalTaskSyncAction {
                            summary: target_name.to_string(),
                            due: None,
                            action: "linked_existing".to_string(),
                        });
                    }
                }

                if item.checked && !nc_completed && !href.is_empty() {
                    if update_vtodo_ics(&client, cfg, &href, mark_vtodo_completed_ics).await {
                        nc_tasks[idx].status = "COMPLETED".to_string();
                        completed_in_nextcloud += 1;
                        results.push(JournalTaskSyncAction {
                            summary: target_name.to_string(),
                            due: None,
                            action: "completed_in_nextcloud".to_string(),
                        });
                    }
                } else if !item.checked && nc_completed && !item.journal_id.is_empty() {
                    checkoff_items.push(CheckoffTarget {
                        journal_id: item.journal_id.clone(),
                        task_item_index: Some(item.task_item_index),
                        object_id: Some(object_id.to_string()),
                    });
                    completed_in_seshat += 1;
                    results.push(JournalTaskSyncAction {
                        summary: target_name.to_string(),
                        due: None,
                        action: "completed_in_seshat".to_string(),
                    });
                }
            }
        }
    }

    if !checkoff_items.is_empty() {
        let req = JournalCheckoffRequest {
            items: checkoff_items,
        };
        let checkoff_res = {
            let view = state.view.lock().map_err(|e| format!("View lock: {e}"))?;
            journal_sync::checkoff_journal_items(&view, &req)?
        };
        if checkoff_res.checked_items > 0 {
            state.flush_web_ops_to_store()?;
        }
    }

    Ok(JournalTaskSyncResult {
        status: "ok".to_string(),
        journal_id: primary_journal_id,
        journal_title,
        scanned_checkboxes: total_checkboxes,
        created_in_nextcloud,
        linked_existing,
        completed_in_nextcloud,
        completed_in_anytype: completed_in_seshat,
        completed_in_seshat,
        results,
    })
}

pub async fn list_nextcloud_tasks_overview(
    state: &ServerState,
    cfg: Option<&NextcloudCaldavConfig>,
) -> Result<NextcloudTasksOverview, String> {
    let today = Local::now().date_naive();
    let year = today.year();
    let month = today.month();

    let (scan, entity_meta) = {
        let view = state.view.lock().map_err(|e| format!("View lock: {e}"))?;
        let scan = journal_sync::scan_journal_checkboxes(&view, year, month)?;
        let overview = view.workspace_overview().map_err(|e| e.to_string())?;
        let mut meta = std::collections::HashMap::<String, (String, String)>::new();
        for ent in overview.entities {
            meta.insert(ent.id, (ent.title, ent.icon));
        }
        (scan, meta)
    };

    let Some(cfg) = cfg else {
        let journal_checkboxes = scan
            .checkboxes
            .into_iter()
            .map(|cb| {
                let icon = entity_meta
                    .get(&cb.object_id)
                    .map(|(_, ic)| ic.clone())
                    .unwrap_or_else(|| "📄".to_string());
                JournalCheckboxSyncStatus {
                    journal_id: cb.journal_id,
                    journal_title: cb.journal_title,
                    object_id: cb.object_id,
                    object_title: cb.object_title,
                    object_icon: icon,
                    checked: cb.checked,
                    due_date: parse_ics_date_ymd(&cb.cal_dav_date),
                    in_nextcloud: false,
                    nextcloud_completed: false,
                }
            })
            .collect();
        return Ok(NextcloudTasksOverview {
            configured: false,
            tasks_calendar: String::new(),
            nextcloud_tasks_url: None,
            nextcloud_calendar_url: None,
            tasks: Vec::new(),
            journal_checkboxes,
        });
    };

    let client = build_client()?;
    let nc_tasks = fetch_all_vtodo_tasks(&client, cfg).await?;

    let mut matched_task_indices = std::collections::HashSet::<usize>::new();
    let mut journal_checkboxes = Vec::with_capacity(scan.checkboxes.len());

    for cb in &scan.checkboxes {
        let object_id = cb.object_id.trim();
        let target_name = cb.object_title.trim();
        let mention_label = cb.mention_label.trim();

        let matched_idx = nc_tasks
            .iter()
            .position(|t| {
                let clean = extract_clean_object_id(&t.anytype_id);
                !clean.is_empty() && clean == object_id
            })
            .or_else(|| {
                nc_tasks.iter().position(|t| {
                    let s = t.summary.trim();
                    s.eq_ignore_ascii_case(target_name)
                        || (!mention_label.is_empty() && s.eq_ignore_ascii_case(mention_label))
                })
            });

        let (in_nextcloud, nextcloud_completed) = match matched_idx {
            Some(idx) => {
                matched_task_indices.insert(idx);
                (true, nc_tasks[idx].status.eq_ignore_ascii_case("COMPLETED"))
            }
            None => (false, false),
        };

        let icon = entity_meta
            .get(&cb.object_id)
            .map(|(_, ic)| ic.clone())
            .unwrap_or_else(|| "📄".to_string());

        journal_checkboxes.push(JournalCheckboxSyncStatus {
            journal_id: cb.journal_id.clone(),
            journal_title: cb.journal_title.clone(),
            object_id: cb.object_id.clone(),
            object_title: cb.object_title.clone(),
            object_icon: icon,
            checked: cb.checked,
            due_date: parse_ics_date_ymd(&cb.cal_dav_date),
            in_nextcloud,
            nextcloud_completed,
        });
    }

    let mut tasks: Vec<NextcloudTaskItem> = nc_tasks
        .into_iter()
        .enumerate()
        .map(|(idx, t)| {
            let clean_id = extract_clean_object_id(&t.anytype_id);
            let linked_entity_id = if !clean_id.is_empty() && entity_meta.contains_key(&clean_id) {
                Some(clean_id)
            } else {
                None
            };
            let (linked_entity_title, linked_entity_icon) = linked_entity_id
                .as_ref()
                .and_then(|id| entity_meta.get(id))
                .map(|(title, icon)| (Some(title.clone()), Some(icon.clone())))
                .unwrap_or((None, None));
            let completed = t.status.eq_ignore_ascii_case("COMPLETED");
            NextcloudTaskItem {
                uid: t.uid,
                href: t.href,
                summary: t.summary,
                status: if t.status.is_empty() {
                    "NEEDS-ACTION".to_string()
                } else {
                    t.status
                },
                completed,
                due_date: t.due_date,
                completed_at: t.completed_at,
                priority: t.priority,
                linked_entity_id,
                linked_entity_title,
                linked_entity_icon,
                in_current_month_journal: matched_task_indices.contains(&idx),
            }
        })
        .collect();

    tasks.sort_by(|a, b| {
        a.completed
            .cmp(&b.completed)
            .then_with(|| {
                if !a.completed {
                    match (&a.due_date, &b.due_date) {
                        (Some(da), Some(db)) => da.cmp(db),
                        (Some(_), None) => std::cmp::Ordering::Less,
                        (None, Some(_)) => std::cmp::Ordering::Greater,
                        (None, None) => std::cmp::Ordering::Equal,
                    }
                } else {
                    b.completed_at.cmp(&a.completed_at)
                }
            })
            .then_with(|| a.summary.to_lowercase().cmp(&b.summary.to_lowercase()))
    });

    Ok(NextcloudTasksOverview {
        configured: true,
        tasks_calendar: cfg.tasks_calendar.clone(),
        nextcloud_tasks_url: cfg.nextcloud_tasks_web_url(),
        nextcloud_calendar_url: cfg.nextcloud_calendar_web_url(),
        tasks,
        journal_checkboxes,
    })
}

fn validate_task_href(cfg: &NextcloudCaldavConfig, raw_href: &str) -> Result<String, String> {
    let href = raw_href.trim();
    if href.is_empty() || href.contains("..") || !href.ends_with(".ics") {
        return Err("Ungültiger Aufgaben-Pfad (href).".to_string());
    }
    let allowed_origin = cfg.allowed_origin();
    if (href.starts_with("http://") || href.starts_with("https://"))
        && !href.starts_with(&allowed_origin)
    {
        return Err("Aufgaben-URL gehört nicht zum konfigurierten CalDAV-Server.".to_string());
    }
    Ok(href.to_string())
}

async fn apply_single_task_toggle(
    state: &ServerState,
    client: &Client,
    cfg: &NextcloudCaldavConfig,
    req: &ToggleNextcloudTaskRequest,
) -> Result<ToggleNextcloudTaskResult, String> {
    let href = validate_task_href(cfg, &req.href)?;
    let updated = if req.completed {
        update_vtodo_ics(client, cfg, &href, mark_vtodo_completed_ics).await
    } else {
        update_vtodo_ics(client, cfg, &href, mark_vtodo_reopened_ics).await
    };
    if !updated {
        return Err("Aufgabe konnte im CalDAV-Kalender nicht aktualisiert werden.".to_string());
    }

    let mut checked_in_seshat = 0usize;
    if let Some(entity_id) = req
        .linked_entity_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let today = Local::now().date_naive();
        let targets: Vec<CheckoffTarget> = {
            let view = state.view.lock().map_err(|e| format!("View lock: {e}"))?;
            let scan = journal_sync::scan_journal_checkboxes(&view, today.year(), today.month())?;
            scan.checkboxes
                .into_iter()
                .filter(|cb| cb.checked != req.completed && cb.object_id == entity_id)
                .map(|cb| CheckoffTarget {
                    journal_id: cb.journal_id,
                    task_item_index: Some(cb.task_item_index),
                    object_id: Some(cb.object_id),
                })
                .collect()
        };
        if !targets.is_empty() {
            let checkoff_req = JournalCheckoffRequest { items: targets };
            let checkoff_res = {
                let view = state.view.lock().map_err(|e| format!("View lock: {e}"))?;
                journal_sync::set_journal_items_checked(&view, &checkoff_req, req.completed)?
            };
            if checkoff_res.checked_items > 0 {
                checked_in_seshat = checkoff_res.checked_items;
                state.flush_web_ops_to_store()?;
            }
        }
    }

    Ok(ToggleNextcloudTaskResult {
        ok: true,
        href,
        completed: req.completed,
        checked_in_seshat,
    })
}

pub async fn toggle_nextcloud_task(
    state: &ServerState,
    cfg: &NextcloudCaldavConfig,
    req: &ToggleNextcloudTaskRequest,
) -> Result<ToggleNextcloudTaskResult, String> {
    let _guard = state.journal_sync_lock.lock().await;
    let client = build_client()?;
    apply_single_task_toggle(state, &client, cfg, req).await
}

pub async fn batch_toggle_nextcloud_tasks(
    state: &ServerState,
    cfg: &NextcloudCaldavConfig,
    req: &BatchToggleNextcloudTasksRequest,
) -> Result<BatchToggleNextcloudTasksResult, String> {
    let _guard = state.journal_sync_lock.lock().await;
    let client = build_client()?;

    let mut updated = 0usize;
    let mut failed = 0usize;
    let mut checked_in_seshat = 0usize;
    let mut results = Vec::with_capacity(req.items.len());

    for item in &req.items {
        match apply_single_task_toggle(state, &client, cfg, item).await {
            Ok(res) => {
                updated += 1;
                checked_in_seshat += res.checked_in_seshat;
                results.push(res);
            }
            Err(_) => {
                failed += 1;
                results.push(ToggleNextcloudTaskResult {
                    ok: false,
                    href: item.href.clone(),
                    completed: item.completed,
                    checked_in_seshat: 0,
                });
            }
        }
    }

    Ok(BatchToggleNextcloudTasksResult {
        ok: failed == 0,
        updated,
        failed,
        checked_in_seshat,
        results,
    })
}

pub async fn reschedule_nextcloud_tasks(
    state: &ServerState,
    cfg: &NextcloudCaldavConfig,
    req: &RescheduleNextcloudTasksRequest,
) -> Result<RescheduleNextcloudTasksResult, String> {
    let _guard = state.journal_sync_lock.lock().await;
    let client = build_client()?;

    let mut updated = 0usize;
    let mut failed = 0usize;
    let mut results = Vec::with_capacity(req.items.len());

    for item in &req.items {
        let href = match validate_task_href(cfg, &item.href) {
            Ok(h) => h,
            Err(e) => {
                failed += 1;
                results.push(RescheduleTaskItemResult {
                    href: item.href.clone(),
                    due_date: item.due_date.clone(),
                    ok: false,
                    error: Some(e),
                });
                continue;
            }
        };

        let normalized_due = match item.due_date.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            Some(raw) => match NaiveDate::parse_from_str(raw, "%Y-%m-%d") {
                Ok(d) => Some(d.format("%Y-%m-%d").to_string()),
                Err(_) => {
                    failed += 1;
                    results.push(RescheduleTaskItemResult {
                        href,
                        due_date: item.due_date.clone(),
                        ok: false,
                        error: Some(format!("Ungültiges Datum „{raw}“ (erwartet JJJJ-MM-TT).")),
                    });
                    continue;
                }
            },
            None => None,
        };

        let due_ref = normalized_due.as_deref();
        let ok = update_vtodo_ics(&client, cfg, &href, |ics| set_vtodo_due_ics(ics, due_ref)).await;
        if ok {
            updated += 1;
            results.push(RescheduleTaskItemResult {
                href,
                due_date: normalized_due,
                ok: true,
                error: None,
            });
        } else {
            failed += 1;
            results.push(RescheduleTaskItemResult {
                href,
                due_date: normalized_due,
                ok: false,
                error: Some("Fälligkeitsdatum konnte im CalDAV-Kalender nicht aktualisiert werden.".to_string()),
            });
        }
    }

    Ok(RescheduleNextcloudTasksResult {
        ok: failed == 0,
        updated,
        failed,
        results,
    })
}

pub fn spawn_journal_tasks_sync_scheduler(state: ServerState) {
    tokio::spawn(async move {
        // Initial delay 60s before first periodic background sync
        tokio::time::sleep(Duration::from_secs(60)).await;

        loop {
            let interval_secs = NextcloudCaldavConfig::resolve_from_state(&state)
                .map(|c| c.sync_interval_secs)
                .unwrap_or(900);

            if let Some(cfg) = NextcloudCaldavConfig::resolve_from_state(&state) {
                match run_bidirectional_journal_tasks_sync(&state, &cfg).await {
                    Ok(res) => {
                        if res.created_in_nextcloud > 0
                            || res.linked_existing > 0
                            || res.completed_in_nextcloud > 0
                            || res.completed_in_seshat > 0
                        {
                            tracing::info!(
                                "[JournalSync] {}: +{} neu im Kalender, {} verknüpft, {} erledigt im Kalender, {} abgehakt in Seshat",
                                res.journal_title,
                                res.created_in_nextcloud,
                                res.linked_existing,
                                res.completed_in_nextcloud,
                                res.completed_in_seshat
                            );
                        }
                    }
                    Err(e) => {
                        tracing::warn!("[JournalSync] Hintergrund-Sync fehlgeschlagen: {e}");
                    }
                }
            }

            tokio::time::sleep(Duration::from_secs(interval_secs.max(30))).await;
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_iso_and_german_dates() {
        assert_eq!(
            parse_birth_date("2016-04-03"),
            NaiveDate::from_ymd_opt(2016, 4, 3)
        );
        assert_eq!(
            parse_birth_date("03.04.2016"),
            NaiveDate::from_ymd_opt(2016, 4, 3)
        );
        assert_eq!(
            parse_birth_date("20160403"),
            NaiveDate::from_ymd_opt(2016, 4, 3)
        );
    }

    #[test]
    fn builds_valid_yearly_birthday_ics() {
        let date = NaiveDate::from_ymd_opt(2016, 4, 3).unwrap();
        let (ics, summary) = build_birthday_ics(
            "seshat-birthday-abc",
            "Luna Beispiel",
            date,
            &["Hund".to_string()],
        );
        assert_eq!(summary, "🎂 Luna Beispiel (*2016)");
        assert!(ics.contains("UID:seshat-birthday-abc\r\n"));
        assert!(ics.contains("DTSTART;VALUE=DATE:20160403\r\n"));
        assert!(ics.contains("DTEND;VALUE=DATE:20160404\r\n"));
        assert!(ics.contains("RRULE:FREQ=YEARLY\r\n"));
        assert!(ics.contains("TRANSP:TRANSPARENT\r\n"));
        assert_eq!(
            extract_ics_field(&ics, "DTSTART").as_deref(),
            Some("20160403")
        );
        assert_eq!(
            extract_ics_field(&ics, "SUMMARY:").as_deref(),
            Some("🎂 Luna Beispiel (*2016)")
        );
    }

    #[test]
    fn parses_multistatus_and_modifies_vtodo() {
        let xml = r#"<?xml version="1.0"?>
        <d:multistatus xmlns:d="DAV:" xmlns:cal="urn:ietf:params:xml:ns:caldav">
          <d:response>
            <d:href>/remote.php/dav/calendars/demo/tasks/t1.ics</d:href>
            <d:propstat>
              <d:prop>
                <cal:calendar-data>BEGIN:VCALENDAR&#13;
BEGIN:VTODO&#13;
UID:t1&#13;
SUMMARY:Luna Futter bestellen&#13;
X-ANYTYPE-ID:https://seshat.example.com/?entity=01a29d46-c8cc-70ba-9e97-3cb9f9551cb6&#13;
STATUS:NEEDS-ACTION&#13;
END:VTODO&#13;
END:VCALENDAR</cal:calendar-data>
              </d:prop>
            </d:propstat>
          </d:response>
        </d:multistatus>"#;

        let tasks = parse_multistatus_vtodos(xml);
        assert_eq!(tasks.len(), 1);
        assert_eq!(tasks[0].summary, "Luna Futter bestellen");
        assert_eq!(tasks[0].status, "NEEDS-ACTION");
        assert_eq!(
            extract_clean_object_id(&tasks[0].anytype_id),
            "01a29d46-c8cc-70ba-9e97-3cb9f9551cb6"
        );

        let sample_ics = "BEGIN:VCALENDAR\r\nBEGIN:VTODO\r\nUID:t1\r\nSUMMARY:Test\r\nSTATUS:NEEDS-ACTION\r\nEND:VTODO\r\nEND:VCALENDAR\r\n";
        let linked = attach_seshat_link_ics(sample_ics, "https://example/?entity=abc");
        assert!(linked.contains("X-ANYTYPE-ID:https://example/?entity=abc\r\n"));
        let completed = mark_vtodo_completed_ics(&linked);
        assert!(completed.contains("STATUS:COMPLETED\r\n"));
        assert!(completed.contains("PERCENT-COMPLETE:100\r\n"));
        assert!(!completed.contains("STATUS:NEEDS-ACTION"));

        let reopened = mark_vtodo_reopened_ics(&completed);
        assert!(reopened.contains("STATUS:NEEDS-ACTION\r\n"));
        assert!(!reopened.contains("STATUS:COMPLETED"));
        assert!(!reopened.contains("PERCENT-COMPLETE:100"));
        assert_eq!(parse_ics_date_ymd("20261224"), Some("2026-12-24".to_string()));
        assert_eq!(parse_ics_date_ymd("20261224T120000Z"), Some("2026-12-24".to_string()));

        // Reschedule tests: add DUE, replace DATE, preserve TZID+time, and clear DUE
        let added_due = set_vtodo_due_ics(sample_ics, Some("2027-01-05"));
        assert!(added_due.contains("DUE;VALUE=DATE:20270105\r\n"));
        assert!(added_due.contains("LAST-MODIFIED:"));

        let replaced_due = set_vtodo_due_ics(&added_due, Some("2027-02-10"));
        assert!(replaced_due.contains("DUE;VALUE=DATE:20270210\r\n"));
        assert!(!replaced_due.contains("20270105"));

        let timed_ics = "BEGIN:VCALENDAR\r\nBEGIN:VTODO\r\nUID:t2\r\nDUE;TZID=Europe/Berlin:20261225T143000\r\nEND:VTODO\r\nEND:VCALENDAR\r\n";
        let shifted_timed = set_vtodo_due_ics(timed_ics, Some("2026-12-28"));
        assert!(shifted_timed.contains("DUE;TZID=Europe/Berlin:20261228T143000\r\n"));

        let cleared_due = set_vtodo_due_ics(&shifted_timed, None);
        assert!(!cleared_due.contains("DUE"));

        // Priority tests: set PRIORITY:1, parse it back, and clear it
        let prio_ics = set_vtodo_priority_ics(sample_ics, 1);
        assert!(prio_ics.contains("PRIORITY:1\r\n"));
        let parsed = parse_vtodo_ics("/c/t1.ics", &prio_ics).unwrap();
        assert_eq!(parsed.priority, 1);
        let cleared_prio = set_vtodo_priority_ics(&prio_ics, 0);
        assert!(!cleared_prio.contains("PRIORITY:"));
    }
}
