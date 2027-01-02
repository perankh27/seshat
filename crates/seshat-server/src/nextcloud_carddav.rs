use std::collections::{HashMap, HashSet};
use std::time::Duration;

use chrono::{NaiveDate, Utc};
use regex::Regex;
use reqwest::{Client, Method};
use serde::{Deserialize, Serialize};
use seshat_core::db::SeshatDb;
use seshat_core::models::{
    CreateEntityInput, CreatePredicateInput, EntityKind, PredicateDef, RecordFactInput,
    TemporalMode, ValueType,
};
use uuid::Uuid;

use crate::nextcloud_caldav::NextcloudCaldavConfig;
use crate::settings::StoredServerSettings;
use crate::ServerState;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CarddavContactSummary {
    pub uid: String,
    pub href: String,
    pub full_name: String,
    pub birthday: Option<String>, // YYYY-MM-DD
    pub phone: Option<String>,
    pub email: Option<String>,
    pub address: Option<String>,
    pub organization: Option<String>,
    pub categories: Vec<String>,
    pub note: Option<String>,
    pub linked_entity_id: Option<String>,
    pub linked_entity_title: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EntityCarddavStatus {
    pub configured: bool,
    pub addressbook: String,
    pub linked: bool,
    pub contact: Option<CarddavContactSummary>,
    pub suggested_matches: Vec<CarddavContactSummary>,
    pub local_fields: EntityContactFields,
    pub has_diff: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EntityContactFields {
    pub title: String,
    pub carddav_uid: Option<String>,
    pub birthday: Option<String>,
    pub phone: Option<String>,
    pub email: Option<String>,
    pub address: Option<String>,
    pub organization: Option<String>,
    #[serde(default)]
    pub is_company: bool,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncEntityContactRequest {
    /// "pull" (CardDAV -> Seshat) | "push" (Seshat -> CardDAV) | "both" (fill missing & pull updates)
    #[serde(default = "default_mode_both")]
    pub mode: String,
    /// Optional UID of an existing CardDAV contact to link before syncing
    pub contact_uid: Option<String>,
    /// Optional HREF of an existing CardDAV contact
    pub contact_href: Option<String>,
    /// When true and no contact is linked yet, create a brand new vCard in Nextcloud
    #[serde(default)]
    pub create_in_carddav: bool,
}

fn default_mode_both() -> String {
    "both".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncEntityContactResult {
    pub ok: bool,
    pub action: String,
    pub updated_facts: usize,
    pub pushed_to_carddav: bool,
    pub status: EntityCarddavStatus,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BulkSyncContactsRequest {
    /// "linked_only" | "category" | "with_birthday" | "all"
    #[serde(default = "default_bulk_scope")]
    pub scope: String,
    /// Category / Nextcloud contact group name when scope == "category"
    pub category: Option<String>,
    /// Specific UIDs to import/sync (overrides scope when non-empty)
    #[serde(default)]
    pub contact_uids: Vec<String>,
    /// Mark newly created Person objects as "Sensible Daten"
    #[serde(default)]
    pub mark_sensitive: bool,
}

fn default_bulk_scope() -> String {
    "linked_only".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BulkSyncContactsResult {
    pub ok: bool,
    pub total_contacts_in_addressbook: usize,
    pub matched_contacts: usize,
    pub created_persons: usize,
    pub updated_persons: usize,
    pub updated_facts: usize,
    pub unchanged: usize,
    pub categories_found: Vec<String>,
}

#[derive(Debug, Clone)]
pub struct CarddavConfig {
    pub addressbook_url: String,
    pub addressbook_label: String,
    pub username: String,
    pub password: String,
    pub default_sync_group: String,
}

impl CarddavConfig {
    pub fn resolve(stored: &StoredServerSettings) -> Option<Self> {
        let cal = NextcloudCaldavConfig::resolve(stored)?;
        let ui = &stored.caldav;

        let explicit_url = ui
            .carddav_url
            .trim()
            .to_string();
        let explicit_env = std::env::var("CARDDAV_URL")
            .or_else(|_| std::env::var("NEXTCLOUD_CARDDAV_URL"))
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());

        let addressbook = if !ui.carddav_addressbook.trim().is_empty() {
            ui.carddav_addressbook.trim().trim_matches('/').to_string()
        } else {
            std::env::var("NEXTCLOUD_CARDDAV_ADDRESSBOOK")
                .ok()
                .map(|s| s.trim().trim_matches('/').to_string())
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| "contacts".to_string())
        };

        let addressbook_url = if !explicit_url.is_empty() {
            ensure_trailing_slash(&explicit_url)
        } else if let Some(env_u) = explicit_env {
            ensure_trailing_slash(&env_u)
        } else if !cal.base_url.is_empty() {
            format!(
                "{}/remote.php/dav/addressbooks/users/{}/{}/",
                cal.base_url.trim_end_matches('/'),
                cal.username,
                addressbook
            )
        } else {
            return None;
        };

        let default_sync_group = ui.carddav_sync_group.trim().to_string();

        Some(Self {
            addressbook_url,
            addressbook_label: addressbook,
            username: cal.username,
            password: cal.password,
            default_sync_group,
        })
    }

    pub fn resolve_from_state(state: &ServerState) -> Option<Self> {
        let guard = state.settings.lock().ok()?;
        Self::resolve(&guard)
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

fn build_client() -> Result<Client, String> {
    Client::builder()
        .connect_timeout(Duration::from_secs(6))
        .timeout(Duration::from_secs(25))
        .build()
        .map_err(|e| format!("HTTP-Client Fehler: {e}"))
}

// ==================== vCard 3.0 / 4.0 Parser & Lossless Updater ====================

#[derive(Debug, Clone)]
pub struct ParsedVcard {
    pub uid: String,
    pub href: String,
    pub full_name: String,
    pub birthday: Option<String>, // YYYY-MM-DD
    pub phone: Option<String>,
    pub email: Option<String>,
    pub address: Option<String>,
    pub organization: Option<String>,
    pub categories: Vec<String>,
    pub note: Option<String>,
    pub is_company: bool,
    pub raw_vcard: String,
}

fn unfold_vcard_lines(raw: &str) -> Vec<String> {
    let normalized = raw.replace("\r\n", "\n").replace('\r', "\n");
    let mut out: Vec<String> = Vec::new();
    for line in normalized.lines() {
        if (line.starts_with(' ') || line.starts_with('\t')) && !out.is_empty() {
            if let Some(last) = out.last_mut() {
                last.push_str(&line[1..]);
            }
        } else {
            out.push(line.to_string());
        }
    }
    out
}

fn unescape_vcard_value(val: &str) -> String {
    let mut out = String::with_capacity(val.len());
    let mut chars = val.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\\' {
            match chars.next() {
                Some('n') | Some('N') => out.push('\n'),
                Some(',') => out.push(','),
                Some(';') => out.push(';'),
                Some('\\') => out.push('\\'),
                Some(other) => out.push(other),
                None => {}
            }
        } else {
            out.push(c);
        }
    }
    out.trim().to_string()
}

fn escape_vcard_value(val: &str) -> String {
    val.replace('\\', "\\\\")
        .replace('\n', "\\n")
        .replace(',', "\\,")
        .replace(';', "\\;")
}

pub fn normalize_vcard_bday(raw: &str) -> Option<String> {
    let trimmed = raw.trim().trim_end_matches("&#13;").trim_end_matches("&#13").trim();
    if trimmed.is_empty() {
        return None;
    }
    // Strip optional time part like 19850615T000000Z or 1985-06-15T00:00:00Z
    let date_part = trimmed.split('T').next().unwrap_or(trimmed).trim();
    if let Ok(d) = NaiveDate::parse_from_str(date_part, "%Y-%m-%d") {
        return Some(d.format("%Y-%m-%d").to_string());
    }
    if let Ok(d) = NaiveDate::parse_from_str(date_part, "%Y%m%d") {
        return Some(d.format("%Y-%m-%d").to_string());
    }
    if let Ok(d) = NaiveDate::parse_from_str(date_part, "%d.%m.%Y") {
        return Some(d.format("%Y-%m-%d").to_string());
    }
    // vCard 4.0 / Google Contacts birthday without birth year: "--MM-DD" or "--MMDD"
    if let Some(rest) = date_part.strip_prefix("--") {
        let digits: String = rest.chars().filter(|c| c.is_ascii_digit()).collect();
        if digits.len() == 4 {
            let mm: u32 = digits[0..2].parse().ok()?;
            let dd: u32 = digits[2..4].parse().ok()?;
            if (1..=12).contains(&mm) && (1..=31).contains(&dd) {
                return Some(format!("--{mm:02}-{dd:02}"));
            }
        }
    }
    None
}

fn format_vcard_adr(raw_val: &str) -> Option<String> {
    // ADR format: po-box;ext-addr;street;locality;region;postal-code;country
    let parts: Vec<String> = raw_val
        .split(';')
        .map(|s| unescape_vcard_value(s).replace('\n', ", "))
        .collect();
    let street = parts.get(2).map(String::as_str).unwrap_or("").trim();
    let city = parts.get(3).map(String::as_str).unwrap_or("").trim();
    let region = parts.get(4).map(String::as_str).unwrap_or("").trim();
    let postal = parts.get(5).map(String::as_str).unwrap_or("").trim();
    let country = parts.get(6).map(String::as_str).unwrap_or("").trim();

    let mut segments: Vec<String> = Vec::new();
    if !street.is_empty() {
        segments.push(street.to_string());
    }
    let city_line = match (postal.is_empty(), city.is_empty()) {
        (false, false) => format!("{postal} {city}"),
        (false, true) => postal.to_string(),
        (true, false) => city.to_string(),
        (true, true) => String::new(),
    };
    if !city_line.is_empty() {
        segments.push(city_line.clone());
    }
    if !region.is_empty() && !city_line.contains(region) {
        segments.push(region.to_string());
    }
    if !country.is_empty() {
        segments.push(country.to_string());
    }
    if segments.is_empty() {
        None
    } else {
        Some(segments.join(", "))
    }
}

pub fn parse_vcard(raw: &str, href: &str) -> Option<ParsedVcard> {
    let lines = unfold_vcard_lines(raw);
    let mut uid = String::new();
    let mut fn_name = String::new();
    let mut n_fallback = String::new();
    let mut birthday: Option<String> = None;
    let mut phones: Vec<(bool, bool, String)> = Vec::new(); // (is_pref, is_cell, val)
    let mut emails: Vec<(bool, String)> = Vec::new(); // (is_pref, val)
    let mut addresses: Vec<(bool, String)> = Vec::new();
    let mut organization: Option<String> = None;
    let mut categories: Vec<String> = Vec::new();
    let mut note: Option<String> = None;
    let mut explicit_company = false;

    for line in &lines {
        let Some((lhs, rhs)) = line.split_once(':') else {
            continue;
        };
        let value = rhs.trim();
        if value.is_empty() {
            continue;
        }
        // Strip optional vCard group prefix like "item1.TEL;TYPE=CELL"
        let prop_part = lhs.split('.').next_back().unwrap_or(lhs);
        let mut param_iter = prop_part.split(';');
        let prop_name = param_iter.next().unwrap_or("").trim().to_ascii_uppercase();
        let params_upper: String = param_iter.collect::<Vec<_>>().join(";").to_ascii_uppercase();
        let is_pref = params_upper.contains("PREF");
        let is_cell = params_upper.contains("CELL");

        match prop_name.as_str() {
            "UID" => {
                uid = unescape_vcard_value(value);
            }
            "FN" => {
                fn_name = unescape_vcard_value(value);
            }
            "N" => {
                let parts: Vec<&str> = value.split(';').collect();
                let last = parts.first().copied().unwrap_or("").trim();
                let first = parts.get(1).copied().unwrap_or("").trim();
                let combined = format!("{first} {last}").trim().to_string();
                if !combined.is_empty() {
                    n_fallback = unescape_vcard_value(&combined);
                }
            }
            "BDAY" => {
                if birthday.is_none() {
                    birthday = normalize_vcard_bday(value);
                }
            }
            "TEL" => {
                let cleaned = unescape_vcard_value(value)
                    .trim_start_matches("tel:")
                    .trim()
                    .to_string();
                if !cleaned.is_empty() {
                    phones.push((is_pref, is_cell, cleaned));
                }
            }
            "EMAIL" => {
                let cleaned = unescape_vcard_value(value);
                if !cleaned.is_empty() {
                    emails.push((is_pref, cleaned));
                }
            }
            "ADR" => {
                if let Some(addr) = format_vcard_adr(value) {
                    addresses.push((is_pref, addr));
                }
            }
            "ORG" => {
                let org_parts: Vec<String> = value
                    .split(';')
                    .map(unescape_vcard_value)
                    .filter(|s| !s.is_empty())
                    .collect();
                if !org_parts.is_empty() {
                    organization = Some(org_parts.join(" · "));
                }
            }
            "CATEGORIES" => {
                for cat in value.split(',') {
                    let c = unescape_vcard_value(cat);
                    if !c.is_empty() && !categories.iter().any(|x| x.eq_ignore_ascii_case(&c)) {
                        categories.push(c);
                    }
                }
            }
            "NOTE" => {
                let n = unescape_vcard_value(value);
                if !n.is_empty() {
                    note = Some(n);
                }
            }
            "X-ABSHOWAS" => {
                if value.eq_ignore_ascii_case("company") {
                    explicit_company = true;
                }
            }
            "KIND" => {
                if value.eq_ignore_ascii_case("org") || value.eq_ignore_ascii_case("organization") {
                    explicit_company = true;
                }
            }
            _ => {}
        }
    }

    let is_company = explicit_company || (organization.is_some() && n_fallback.is_empty());

    let full_name = if !fn_name.is_empty() {
        fn_name
    } else if !n_fallback.is_empty() {
        n_fallback
    } else {
        organization.clone().unwrap_or_default()
    };

    if full_name.is_empty() && uid.is_empty() {
        return None;
    }
    if uid.is_empty() {
        // Fallback UID from href filename
        uid = href
            .rsplit('/')
            .next()
            .unwrap_or(href)
            .trim_end_matches(".vcf")
            .to_string();
    }

    // Pick best phone (PREF+CELL > CELL > PREF > first)
    phones.sort_by_key(|(pref, cell, _)| (!*pref, !*cell));
    let phone = phones.into_iter().next().map(|(_, _, v)| v);

    emails.sort_by_key(|(pref, _)| !*pref);
    let email = emails.into_iter().next().map(|(_, v)| v);

    addresses.sort_by_key(|(pref, _)| !*pref);
    let address = addresses.into_iter().next().map(|(_, v)| v);

    Some(ParsedVcard {
        uid,
        href: href.to_string(),
        full_name,
        birthday,
        phone,
        email,
        address,
        organization,
        categories,
        note,
        is_company,
        raw_vcard: raw.to_string(),
    })
}

/// Builds a fresh vCard 3.0 string from Seshat Person or Company fields.
pub fn build_new_vcard(uid: &str, fields: &EntityContactFields, sync_group: Option<&str>) -> String {
    let now = Utc::now().format("%Y%m%dT%H%M%SZ").to_string();
    let full_name = fields.title.trim();

    let mut lines = vec![
        "BEGIN:VCARD".to_string(),
        "VERSION:3.0".to_string(),
        "PRODID:-//Seshat//CardDAV Sync//DE".to_string(),
        format!("UID:{uid}"),
        format!("FN:{}", escape_vcard_value(full_name)),
    ];

    if fields.is_company {
        let org_name = fields
            .organization
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(full_name);
        lines.push("N:;;;;".to_string());
        lines.push(format!("ORG:{}", escape_vcard_value(org_name)));
        lines.push("X-ABShowAs:COMPANY".to_string());
    } else {
        let (first, last) = match full_name.rsplit_once(' ') {
            Some((f, l)) => (f.trim(), l.trim()),
            None => (full_name, ""),
        };
        lines.push(format!(
            "N:{};{};;;",
            escape_vcard_value(last),
            escape_vcard_value(first)
        ));
    }

    if let Some(ref bday) = fields.birthday.as_deref().and_then(normalize_vcard_bday) {
        lines.push(format!("BDAY:{bday}"));
    }
    if let Some(ref tel) = fields.phone.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        let tel_type = if fields.is_company { "WORK,VOICE" } else { "CELL,VOICE" };
        lines.push(format!("TEL;TYPE={tel_type}:{tel}"));
    }
    if let Some(ref mail) = fields.email.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        lines.push(format!("EMAIL;TYPE=INTERNET,PREF:{mail}"));
    }
    if let Some(ref addr) = fields.address.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        let adr_type = if fields.is_company { "WORK" } else { "HOME" };
        lines.push(format!("ADR;TYPE={adr_type}:;;{};;;;", escape_vcard_value(addr)));
    }
    if !fields.is_company {
        if let Some(ref org) = fields.organization.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            lines.push(format!("ORG:{}", escape_vcard_value(org)));
        }
    }
    if let Some(grp) = sync_group.map(str::trim).filter(|s| !s.is_empty()) {
        lines.push(format!("CATEGORIES:{}", escape_vcard_value(grp)));
    }
    lines.push(format!("REV:{now}"));
    lines.push("END:VCARD".to_string());
    lines.join("\r\n") + "\r\n"
}

/// Losslessly patches an existing vCard with updated Seshat fields, preserving PHOTO,
/// CATEGORIES, X-ANDROID-*, and any other properties untouched.
pub fn patch_existing_vcard(raw_vcard: &str, fields: &EntityContactFields) -> String {
    let unfolded = unfold_vcard_lines(raw_vcard);
    let now = Utc::now().format("%Y%m%dT%H%M%SZ").to_string();

    let new_bday = fields.birthday.as_deref().and_then(normalize_vcard_bday);
    let new_phone = fields.phone.as_deref().map(str::trim).filter(|s| !s.is_empty());
    let new_email = fields.email.as_deref().map(str::trim).filter(|s| !s.is_empty());
    let new_org = fields.organization.as_deref().map(str::trim).filter(|s| !s.is_empty());

    let mut replaced_bday = false;
    let mut replaced_phone = false;
    let mut replaced_email = false;
    let mut replaced_org = false;
    let mut replaced_rev = false;

    let mut out: Vec<String> = Vec::with_capacity(unfolded.len() + 6);

    for line in unfolded {
        let upper_trimmed = line.trim().to_ascii_uppercase();
        if upper_trimmed == "END:VCARD" {
            if let Some(ref b) = new_bday {
                if !replaced_bday {
                    out.push(format!("BDAY:{b}"));
                }
            }
            if let Some(p) = new_phone {
                if !replaced_phone {
                    out.push(format!("TEL;TYPE=CELL,VOICE:{p}"));
                }
            }
            if let Some(m) = new_email {
                if !replaced_email {
                    out.push(format!("EMAIL;TYPE=INTERNET,PREF:{m}"));
                }
            }
            if let Some(o) = new_org {
                if !replaced_org {
                    out.push(format!("ORG:{}", escape_vcard_value(o)));
                }
            }
            if !replaced_rev {
                out.push(format!("REV:{now}"));
            }
            out.push("END:VCARD".to_string());
            continue;
        }

        if let Some((lhs, _)) = line.split_once(':') {
            let prop_part = lhs.split('.').next_back().unwrap_or(lhs);
            let prop_name = prop_part.split(';').next().unwrap_or("").trim().to_ascii_uppercase();

            match prop_name.as_str() {
                "BDAY" if new_bday.is_some() => {
                    if !replaced_bday {
                        out.push(format!("BDAY:{}", new_bday.as_ref().unwrap()));
                        replaced_bday = true;
                    }
                    continue;
                }
                "TEL" if new_phone.is_some() && !replaced_phone => {
                    out.push(format!("{lhs}:{}", new_phone.unwrap()));
                    replaced_phone = true;
                    continue;
                }
                "EMAIL" if new_email.is_some() && !replaced_email => {
                    out.push(format!("{lhs}:{}", new_email.unwrap()));
                    replaced_email = true;
                    continue;
                }
                "ORG" if new_org.is_some() && !replaced_org => {
                    out.push(format!("ORG:{}", escape_vcard_value(new_org.unwrap())));
                    replaced_org = true;
                    continue;
                }
                "REV" => {
                    out.push(format!("REV:{now}"));
                    replaced_rev = true;
                    continue;
                }
                _ => {}
            }
        }
        out.push(line);
    }

    out.join("\r\n") + "\r\n"
}

// ==================== CardDAV WebDAV HTTP Operations ====================

fn xml_unescape(s: &str) -> String {
    // Decode numeric XML entities (Nextcloud/SabreDAV encodes CR in vCards as `&#13;`)
    let mut out = s
        .replace("&#13;", "\r")
        .replace("&#xD;", "\r")
        .replace("&#xd;", "\r")
        .replace("&#x0D;", "\r")
        .replace("&#x0d;", "\r")
        .replace("&#10;", "\n")
        .replace("&#xA;", "\n")
        .replace("&#xa;", "\n")
        .replace("&#x0A;", "\n")
        .replace("&#x0a;", "\n")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&apos;", "'");

    // Decode any remaining numeric entities &#NNN; or &#xHHH;
    if out.contains("&#") {
        let num_re = Regex::new(r"&#(x[0-9a-fA-F]+|[0-9]+);").unwrap();
        out = num_re
            .replace_all(&out, |caps: &regex::Captures| {
                let tok = &caps[1];
                let code = if let Some(hex) = tok.strip_prefix('x').or_else(|| tok.strip_prefix('X')) {
                    u32::from_str_radix(hex, 16).ok()
                } else {
                    tok.parse::<u32>().ok()
                };
                code.and_then(char::from_u32)
                    .map(|c| c.to_string())
                    .unwrap_or_else(|| caps[0].to_string())
            })
            .into_owned();
    }

    // Unescape &amp; last so double-encoded entities stay accurate
    out.replace("&amp;", "&")
}

fn strip_corrupt_cr_entity(s: &str) -> String {
    s.replace("&#13;", "").replace("&#13", "").trim().to_string()
}

fn parse_carddav_multistatus(xml: &str) -> Vec<ParsedVcard> {
    let resp_re = Regex::new(r"(?is)<(?:[a-z0-9_-]+:)?response\b[^>]*>(.*?)</(?:[a-z0-9_-]+:)?response>").unwrap();
    let href_re = Regex::new(r"(?is)<(?:[a-z0-9_-]+:)?href\b[^>]*>(.*?)</(?:[a-z0-9_-]+:)?href>").unwrap();
    let data_re = Regex::new(r"(?is)<(?:[a-z0-9_-]+:)?address-data\b[^>]*>(.*?)</(?:[a-z0-9_-]+:)?address-data>").unwrap();

    let mut contacts = Vec::new();
    for cap in resp_re.captures_iter(xml) {
        let block = cap.get(1).map(|m| m.as_str()).unwrap_or("");
        let Some(href_m) = href_re.captures(block).and_then(|c| c.get(1)) else {
            continue;
        };
        let Some(data_m) = data_re.captures(block).and_then(|c| c.get(1)) else {
            continue;
        };
        let href = xml_unescape(href_m.as_str()).trim().to_string();
        let raw_data = xml_unescape(data_m.as_str());
        if let Some(vc) = parse_vcard(&raw_data, &href) {
            contacts.push(vc);
        }
    }
    contacts.sort_by(|a, b| a.full_name.to_lowercase().cmp(&b.full_name.to_lowercase()));
    contacts
}

pub async fn fetch_all_contacts(cfg: &CarddavConfig) -> Result<Vec<ParsedVcard>, String> {
    let client = build_client()?;
    let report = Method::from_bytes(b"REPORT").map_err(|e| format!("HTTP-Methode: {e}"))?;
    let body = r#"<?xml version="1.0" encoding="utf-8"?>
<c:addressbook-query xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:carddav">
  <d:prop>
    <d:getetag/>
    <c:address-data/>
  </d:prop>
</c:addressbook-query>"#;

    let resp = client
        .request(report, &cfg.addressbook_url)
        .basic_auth(&cfg.username, Some(&cfg.password))
        .header("Depth", "1")
        .header("Content-Type", "application/xml; charset=utf-8")
        .body(body)
        .send()
        .await
        .map_err(|e| format!("Nextcloud CardDAV nicht erreichbar: {e}"))?;

    let status = resp.status();
    let text = resp.text().await.unwrap_or_default();
    if !(status.is_success() || status.as_u16() == 207) {
        return Err(format!(
            "Nextcloud CardDAV Fehler (HTTP {} für {}): Prüfe ob die Contacts-App in Nextcloud aktiv ist und der Adressbuch-Slug „{}“ existiert.",
            status, cfg.addressbook_url, cfg.addressbook_label
        ));
    }

    Ok(parse_carddav_multistatus(&text))
}

async fn put_vcard(cfg: &CarddavConfig, target_url: &str, vcard_body: &str) -> Result<(), String> {
    let client = build_client()?;
    let resp = client
        .put(target_url)
        .basic_auth(&cfg.username, Some(&cfg.password))
        .header("Content-Type", "text/vcard; charset=utf-8")
        .body(vcard_body.to_string())
        .send()
        .await
        .map_err(|e| format!("CardDAV PUT fehlgeschlagen: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("CardDAV Speichern fehlgeschlagen (HTTP {})", resp.status()));
    }
    Ok(())
}

fn resolve_contact_url(cfg: &CarddavConfig, href: &str) -> String {
    if href.starts_with("http://") || href.starts_with("https://") {
        href.to_string()
    } else if href.starts_with('/') {
        format!("{}{}", url_origin(&cfg.addressbook_url), href)
    } else {
        format!("{}{}", cfg.addressbook_url, href)
    }
}

// ==================== Seshat DB Mapping & Sync ====================

struct ContactSchema {
    type_person_id: String,
    type_company_id: Option<String>,
    pred_uid_id: String,
    pred_birthday_id: String,
    pred_phone_id: String,
    pred_email_id: String,
    pred_address_id: String,
    pred_org_id: String,
}

fn is_company_type_title(title: &str) -> bool {
    matches!(
        title.trim().to_lowercase().as_str(),
        "firma"
            | "firmen"
            | "unternehmen"
            | "company"
            | "organisation"
            | "organization"
            | "verein"
            | "behörde"
            | "behoerde"
            | "praxis"
            | "lieferant"
            | "versicherung"
            | "bank"
    )
}

fn is_person_type_title(title: &str) -> bool {
    matches!(
        title.trim().to_lowercase().as_str(),
        "person" | "personen" | "mensch"
    )
}

fn find_pred_by_aliases(preds: &[PredicateDef], aliases: &[&str]) -> Option<PredicateDef> {
    for alias in aliases {
        if let Some(p) = preds
            .iter()
            .find(|p| p.slug.eq_ignore_ascii_case(alias) || p.title.eq_ignore_ascii_case(alias))
        {
            return Some(p.clone());
        }
    }
    None
}

#[allow(clippy::too_many_arguments)]
fn ensure_contact_pred(
    db: &SeshatDb,
    preds: &[PredicateDef],
    aliases: &[&str],
    title: &str,
    slug: &str,
    icon: &str,
    color: &str,
    value_type: ValueType,
    temporal_mode: TemporalMode,
    person_type_id: &str,
) -> Result<PredicateDef, String> {
    if let Some(found) = find_pred_by_aliases(preds, aliases) {
        let _ = db.ensure_predicate_default_type(&found.id, person_type_id);
        return db.get_predicate(&found.id).map_err(|e| e.to_string());
    }
    db.create_predicate(CreatePredicateInput {
        title: title.to_string(),
        slug: Some(slug.to_string()),
        icon: Some(icon.to_string()),
        color: Some(color.to_string()),
        value_type,
        temporal_mode,
        unit: None,
        default_for_type_id: Some(person_type_id.to_string()),
        default_for_type_ids: Some(vec![person_type_id.to_string()]),
        target_type_id: None,
        target_type_ids: None,
        formula: None,
        inverse_label: None,
        cardinality: None,
        show_as_tab: None,
        hide_when_empty: None,
        options: None,
    })
    .map_err(|e| e.to_string())
}

fn ensure_contact_schema(db: &SeshatDb) -> Result<ContactSchema, String> {
    let types = db.list_type_badges().map_err(|e| e.to_string())?;
    let type_person_id = if let Some(found) = types.iter().find(|t| {
        t.title.eq_ignore_ascii_case("Person")
            || t.title.eq_ignore_ascii_case("Kontakt")
            || t.title.eq_ignore_ascii_case("Mensch")
    }) {
        found.id.clone()
    } else {
        let created = db
            .create_entity(CreateEntityInput {
                kind: EntityKind::Type,
                title: "Person".to_string(),
                icon: Some("👤".to_string()),
                color: Some("#6366f1".to_string()),
                type_ids: None,
                doc_json: None,
            })
            .map_err(|e| e.to_string())?;
        created.id
    };

    let type_company_id = types
        .iter()
        .find(|t| is_company_type_title(&t.title))
        .map(|t| t.id.clone());

    let preds = db.list_predicates().map_err(|e| e.to_string())?;
    let pred_uid = ensure_contact_pred(
        db,
        &preds,
        &["carddav-uid", "CardDAV-UID", "kontakt-uid"],
        "CardDAV-UID",
        "carddav-uid",
        "📇",
        "#64748b",
        ValueType::Text,
        TemporalMode::Fixed,
        &type_person_id,
    )?;
    let pred_birthday = ensure_contact_pred(
        db,
        &preds,
        &["geburtsdatum", "geburtstag", "birthday", "birthdate"],
        "Geburtsdatum",
        "geburtsdatum",
        "🎂",
        "#ec4899",
        ValueType::Date,
        TemporalMode::Snapshot,
        &type_person_id,
    )?;
    let pred_phone = ensure_contact_pred(
        db,
        &preds,
        &["telefon", "phone", "handy", "mobil", "telefonnummer"],
        "Telefon",
        "telefon",
        "📞",
        "#0ea5e9",
        ValueType::Text,
        TemporalMode::Snapshot,
        &type_person_id,
    )?;
    let pred_email = ensure_contact_pred(
        db,
        &preds,
        &["e-mail", "email", "mail"],
        "E-Mail",
        "e-mail",
        "✉️",
        "#3b82f6",
        ValueType::Text,
        TemporalMode::Snapshot,
        &type_person_id,
    )?;
    let pred_address = ensure_contact_pred(
        db,
        &preds,
        &["adresse", "address", "anschrift"],
        "Adresse",
        "adresse",
        "🏠",
        "#10b981",
        ValueType::Text,
        TemporalMode::Snapshot,
        &type_person_id,
    )?;
    let pred_org = ensure_contact_pred(
        db,
        &preds,
        &["organisation", "firma", "company", "arbeitgeber"],
        "Organisation",
        "organisation",
        "🏢",
        "#8b5cf6",
        ValueType::Text,
        TemporalMode::Snapshot,
        &type_person_id,
    )?;

    if let Some(ref company_tid) = type_company_id {
        let _ = db.ensure_predicate_default_type(&pred_uid.id, company_tid);
        let _ = db.ensure_predicate_default_type(&pred_phone.id, company_tid);
        let _ = db.ensure_predicate_default_type(&pred_email.id, company_tid);
        let _ = db.ensure_predicate_default_type(&pred_address.id, company_tid);
    }

    Ok(ContactSchema {
        type_person_id,
        type_company_id,
        pred_uid_id: pred_uid.id,
        pred_birthday_id: pred_birthday.id,
        pred_phone_id: pred_phone.id,
        pred_email_id: pred_email.id,
        pred_address_id: pred_address.id,
        pred_org_id: pred_org.id,
    })
}

pub fn read_entity_contact_fields(db: &SeshatDb, entity_id: &str) -> Result<EntityContactFields, String> {
    let detail = db.get_entity_detail(entity_id).map_err(|e| e.to_string())?;
    let has_company_type = detail.types.iter().any(|t| is_company_type_title(&t.title));
    let has_person_type = detail.types.iter().any(|t| is_person_type_title(&t.title));
    let mut fields = EntityContactFields {
        title: detail.entity.title.clone(),
        is_company: has_company_type && !has_person_type,
        ..Default::default()
    };
    for prop in &detail.properties {
        let Some(ref fact) = prop.latest_fact else {
            continue;
        };
        let Some(val) = fact.value_text.as_deref().map(str::trim).filter(|s| !s.is_empty()) else {
            continue;
        };
        let slug = prop.predicate.slug.to_lowercase();
        let title = prop.predicate.title.to_lowercase();
        if matches!(slug.as_str(), "carddav-uid" | "kontakt-uid") || title == "carddav-uid" {
            fields.carddav_uid = Some(val.to_string());
        } else if matches!(slug.as_str(), "geburtsdatum" | "geburtstag" | "birthday" | "birthdate")
            || matches!(title.as_str(), "geburtsdatum" | "geburtstag" | "birthday")
        {
            fields.birthday = normalize_vcard_bday(val).or_else(|| Some(val.to_string()));
        } else if matches!(slug.as_str(), "telefon" | "phone" | "handy" | "mobil" | "telefonnummer")
            || matches!(title.as_str(), "telefon" | "phone" | "handy" | "mobil")
        {
            fields.phone = Some(val.to_string());
        } else if matches!(slug.as_str(), "e-mail" | "email" | "mail")
            || matches!(title.as_str(), "e-mail" | "email")
        {
            fields.email = Some(val.to_string());
        } else if matches!(slug.as_str(), "adresse" | "address" | "anschrift")
            || matches!(title.as_str(), "adresse" | "address" | "anschrift")
        {
            fields.address = Some(val.to_string());
        } else if matches!(slug.as_str(), "organisation" | "firma" | "company" | "arbeitgeber")
            || matches!(title.as_str(), "organisation" | "firma" | "company")
        {
            fields.organization = Some(val.to_string());
        }
    }
    Ok(fields)
}

fn find_linked_entities_by_uid(db: &SeshatDb) -> HashMap<String, (String, String)> {
    let mut map = HashMap::new();
    let Ok(preds) = db.list_predicates() else {
        return map;
    };
    let Some(uid_pred) = find_pred_by_aliases(&preds, &["carddav-uid", "CardDAV-UID", "kontakt-uid"]) else {
        return map;
    };
    let Ok(ov) = db.workspace_overview() else {
        return map;
    };
    for ent in ov.entities {
        if let Ok(Some((Some(uid), _))) = db.latest_fact_values(&ent.id, &uid_pred.id) {
            let t = strip_corrupt_cr_entity(&uid);
            if !t.is_empty() {
                map.insert(t, (ent.id, ent.title));
            }
        }
    }
    map
}

fn to_summary(vc: &ParsedVcard, linked: &HashMap<String, (String, String)>) -> CarddavContactSummary {
    let link = linked.get(&vc.uid);
    CarddavContactSummary {
        uid: vc.uid.clone(),
        href: vc.href.clone(),
        full_name: vc.full_name.clone(),
        birthday: vc.birthday.clone(),
        phone: vc.phone.clone(),
        email: vc.email.clone(),
        address: vc.address.clone(),
        organization: vc.organization.clone(),
        categories: vc.categories.clone(),
        note: vc.note.clone(),
        linked_entity_id: link.map(|(id, _)| id.clone()),
        linked_entity_title: link.map(|(_, t)| t.clone()),
    }
}

fn name_match_score(entity_title: &str, contact_name: &str) -> i32 {
    let a = entity_title.trim().to_lowercase();
    let b = contact_name.trim().to_lowercase();
    if a.is_empty() || b.is_empty() {
        return 0;
    }
    if a == b {
        return 100;
    }
    if b.contains(&a) || a.contains(&b) {
        return 70;
    }
    let a_tokens: HashSet<&str> = a.split_whitespace().filter(|t| t.len() >= 2).collect();
    let b_tokens: HashSet<&str> = b.split_whitespace().filter(|t| t.len() >= 2).collect();
    let overlap = a_tokens.intersection(&b_tokens).count() as i32;
    overlap * 30
}

fn contact_differs(local: &EntityContactFields, remote: &ParsedVcard) -> bool {
    let cmp = |a: &Option<String>, b: &Option<String>| -> bool {
        match (
            a.as_deref().map(str::trim).filter(|s| !s.is_empty()),
            b.as_deref().map(str::trim).filter(|s| !s.is_empty()),
        ) {
            (Some(x), Some(y)) => !x.eq_ignore_ascii_case(y),
            (None, Some(_)) | (Some(_), None) => true,
            (None, None) => false,
        }
    };
    let org_differs = if local.is_company
        && local
            .organization
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .is_none()
        && remote
            .organization
            .as_deref()
            .map(str::trim)
            .is_some_and(|ro| ro.eq_ignore_ascii_case(local.title.trim()))
    {
        false
    } else {
        cmp(&local.organization, &remote.organization)
    };

    cmp(&local.birthday, &remote.birthday)
        || cmp(&local.phone, &remote.phone)
        || cmp(&local.email, &remote.email)
        || cmp(&local.address, &remote.address)
        || org_differs
}

fn apply_contact_to_entity(
    db: &SeshatDb,
    schema: &ContactSchema,
    entity_id: &str,
    local: &EntityContactFields,
    remote: &ParsedVcard,
) -> Result<usize, String> {
    let mut updated = 0usize;

    // Self-heal any previously imported facts contaminated with literal `&#13`
    if let Ok(detail) = db.get_entity_detail(entity_id) {
        for prop in &detail.properties {
            if let Some(ref f) = prop.latest_fact {
                if let Some(ref txt) = f.value_text {
                    if txt.contains("&#13") {
                        let cleaned = strip_corrupt_cr_entity(txt);
                        if cleaned.is_empty() {
                            let _ = db.retract_fact(&f.id);
                            updated += 1;
                        }
                    }
                }
            }
        }
    }

    let mut set_if_changed = |pred_id: &str, current: &Option<String>, next: &Option<String>| -> Result<(), String> {
        let Some(nv) = next.as_deref().map(str::trim).filter(|s| !s.is_empty()) else {
            return Ok(());
        };
        if current
            .as_deref()
            .map(str::trim)
            .is_some_and(|cv| cv.eq_ignore_ascii_case(nv) && !cv.contains("&#13"))
        {
            return Ok(());
        }
        db.record_fact(RecordFactInput {
            subject_id: entity_id.to_string(),
            predicate_id: pred_id.to_string(),
            value_number: None,
            value_text: Some(nv.to_string()),
            value_bool: None,
            value_entity_id: None,
            observed_at: None,
            note: Some("Synchronisiert aus Nextcloud CardDAV".to_string()),
            meta_json: None,
            supersedes_fact_id: None,
        })
        .map_err(|e| e.to_string())?;
        updated += 1;
        Ok(())
    };

    // Attach core contact properties (UID, Phone, Email, Address) to this entity's own type(s)
    // so non-Person contact types (e.g. Firma, Verein, Praxis) immediately display them.
    if let Ok(detail) = db.get_entity_detail(entity_id) {
        for et in detail.types {
            let _ = db.ensure_predicate_default_type(&schema.pred_uid_id, &et.id);
            let _ = db.ensure_predicate_default_type(&schema.pred_phone_id, &et.id);
            let _ = db.ensure_predicate_default_type(&schema.pred_email_id, &et.id);
            let _ = db.ensure_predicate_default_type(&schema.pred_address_id, &et.id);
        }
    }

    // Always link UID first
    let uid_opt = Some(remote.uid.clone());
    set_if_changed(&schema.pred_uid_id, &local.carddav_uid, &uid_opt)?;
    set_if_changed(&schema.pred_birthday_id, &local.birthday, &remote.birthday)?;
    set_if_changed(&schema.pred_phone_id, &local.phone, &remote.phone)?;
    set_if_changed(&schema.pred_email_id, &local.email, &remote.email)?;
    set_if_changed(&schema.pred_address_id, &local.address, &remote.address)?;
    let skip_redundant_org = local.is_company
        && remote
            .organization
            .as_deref()
            .map(str::trim)
            .is_some_and(|ro| ro.eq_ignore_ascii_case(local.title.trim()));
    if !skip_redundant_org {
        set_if_changed(&schema.pred_org_id, &local.organization, &remote.organization)?;
    }

    Ok(updated)
}

pub async fn list_contacts(
    state: &ServerState,
    cfg: &CarddavConfig,
    query: Option<&str>,
) -> Result<Vec<CarddavContactSummary>, String> {
    let all = fetch_all_contacts(cfg).await?;
    let linked = {
        let view = state.view.lock().map_err(|e| format!("DB-Lock: {e}"))?;
        find_linked_entities_by_uid(&view)
    };
    let q_low = query
        .map(|s| s.trim().to_lowercase())
        .filter(|s| !s.is_empty());

    let out: Vec<CarddavContactSummary> = all
        .iter()
        .filter(|c| {
            if let Some(ref q) = q_low {
                c.full_name.to_lowercase().contains(q)
                    || c.email.as_deref().unwrap_or("").to_lowercase().contains(q)
                    || c.phone.as_deref().unwrap_or("").to_lowercase().contains(q)
                    || c.organization.as_deref().unwrap_or("").to_lowercase().contains(q)
                    || c.categories.iter().any(|cat| cat.to_lowercase().contains(q))
            } else {
                true
            }
        })
        .map(|c| to_summary(c, &linked))
        .collect();
    Ok(out)
}

pub async fn get_entity_status(
    state: &ServerState,
    cfg: Option<&CarddavConfig>,
    entity_id: &str,
) -> Result<EntityCarddavStatus, String> {
    let (local_fields, linked_map) = {
        let view = state.view.lock().map_err(|e| format!("DB-Lock: {e}"))?;
        let lf = read_entity_contact_fields(&view, entity_id)?;
        let lm = find_linked_entities_by_uid(&view);
        (lf, lm)
    };

    let Some(cfg) = cfg else {
        return Ok(EntityCarddavStatus {
            configured: false,
            addressbook: "contacts".to_string(),
            linked: local_fields.carddav_uid.is_some(),
            contact: None,
            suggested_matches: Vec::new(),
            local_fields,
            has_diff: false,
        });
    };

    let all_contacts = fetch_all_contacts(cfg).await?;
    if let Some(ref uid) = local_fields.carddav_uid {
        let clean_uid = strip_corrupt_cr_entity(uid);
        if let Some(found) = all_contacts.iter().find(|c| c.uid == clean_uid) {
            let diff = contact_differs(&local_fields, found) || uid.contains("&#13");
            return Ok(EntityCarddavStatus {
                configured: true,
                addressbook: cfg.addressbook_label.clone(),
                linked: true,
                contact: Some(to_summary(found, &linked_map)),
                suggested_matches: Vec::new(),
                local_fields,
                has_diff: diff,
            });
        }
    }

    // Suggest top matching contacts by name (and organization for companies)
    let mut scored: Vec<(i32, &ParsedVcard)> = all_contacts
        .iter()
        .map(|c| {
            let mut score = name_match_score(&local_fields.title, &c.full_name);
            if let Some(ref org) = c.organization {
                score = score.max(name_match_score(&local_fields.title, org));
            }
            (score, c)
        })
        .filter(|(s, _)| *s > 0)
        .collect();
    scored.sort_by(|a, b| b.0.cmp(&a.0));
    let suggestions: Vec<CarddavContactSummary> = scored
        .into_iter()
        .take(5)
        .map(|(_, c)| to_summary(c, &linked_map))
        .collect();

    Ok(EntityCarddavStatus {
        configured: true,
        addressbook: cfg.addressbook_label.clone(),
        linked: false,
        contact: None,
        suggested_matches: suggestions,
        local_fields,
        has_diff: false,
    })
}

pub async fn sync_entity_contact(
    state: &ServerState,
    cfg: &CarddavConfig,
    entity_id: &str,
    req: &SyncEntityContactRequest,
) -> Result<SyncEntityContactResult, String> {
    let local_fields = {
        let view = state.view.lock().map_err(|e| format!("DB-Lock: {e}"))?;
        read_entity_contact_fields(&view, entity_id)?
    };

    let target_uid = req
        .contact_uid
        .as_deref()
        .map(strip_corrupt_cr_entity)
        .filter(|s| !s.is_empty())
        .or_else(|| local_fields.carddav_uid.as_deref().map(strip_corrupt_cr_entity).filter(|s| !s.is_empty()));

    let all_contacts = fetch_all_contacts(cfg).await?;
    let existing_remote = target_uid.as_deref().and_then(|u| {
        all_contacts.iter().find(|c| c.uid == u)
    }).or_else(|| {
        req.contact_href
            .as_deref()
            .and_then(|h| all_contacts.iter().find(|c| c.href == h))
    });

    let mode = req.mode.trim().to_lowercase();
    let mut updated_facts = 0usize;
    let mut pushed_to_carddav = false;
    let action: String;

    if let Some(remote) = existing_remote {
        if mode == "pull" || mode == "both" {
            let count = {
                let view = state.view.lock().map_err(|e| format!("DB-Lock: {e}"))?;
                let schema = ensure_contact_schema(&view)?;
        if let Ok(age_pred) = view.ensure_builtin_computed_predicates() {
            let _ = view.ensure_predicate_default_type(&age_pred.id, &schema.type_person_id);
        }
                apply_contact_to_entity(&view, &schema, entity_id, &local_fields, remote)?
            };
            updated_facts += count;
            if count > 0 {
                state.flush_web_ops_to_store()?;
            }
        }

        if mode == "push" || mode == "both" {
            let fresh_local = {
                let view = state.view.lock().map_err(|e| format!("DB-Lock: {e}"))?;
                let schema = ensure_contact_schema(&view)?;
        if let Ok(age_pred) = view.ensure_builtin_computed_predicates() {
            let _ = view.ensure_predicate_default_type(&age_pred.id, &schema.type_person_id);
        }
                // Ensure UID is recorded locally even on push-only
                if local_fields.carddav_uid.as_deref() != Some(remote.uid.as_str()) {
                    let _ = view.record_fact(RecordFactInput {
                        subject_id: entity_id.to_string(),
                        predicate_id: schema.pred_uid_id.clone(),
                        value_number: None,
                        value_text: Some(remote.uid.clone()),
                        value_bool: None,
                        value_entity_id: None,
                        observed_at: None,
                        note: None,
                        meta_json: None,
                        supersedes_fact_id: None,
                    });
                }
                read_entity_contact_fields(&view, entity_id)?
            };
            state.flush_web_ops_to_store()?;

            // In "both" mode, only push if local actually has data that remote lacks or differs
            let should_push = mode == "push" || contact_differs(&fresh_local, remote);
            if should_push {
                let patched = patch_existing_vcard(&remote.raw_vcard, &fresh_local);
                let url = resolve_contact_url(cfg, &remote.href);
                put_vcard(cfg, &url, &patched).await?;
                pushed_to_carddav = true;
            }
        }

        action = match mode.as_str() {
            "pull" => format!("Daten aus Kontakt „{}“ übernommen", remote.full_name),
            "push" => format!("Kontakt „{}“ in Nextcloud aktualisiert", remote.full_name),
            _ => format!("Bidirektional mit „{}“ abgeglichen", remote.full_name),
        };
    } else if req.create_in_carddav || mode == "push" {
        let new_uid = format!("seshat-{}", Uuid::new_v4());
        let grp = if cfg.default_sync_group.is_empty() {
            None
        } else {
            Some(cfg.default_sync_group.as_str())
        };
        let vcard = build_new_vcard(&new_uid, &local_fields, grp);
        let target_url = format!("{}{}.vcf", cfg.addressbook_url, new_uid);
        put_vcard(cfg, &target_url, &vcard).await?;
        pushed_to_carddav = true;

        {
            let view = state.view.lock().map_err(|e| format!("DB-Lock: {e}"))?;
            let schema = ensure_contact_schema(&view)?;
        if let Ok(age_pred) = view.ensure_builtin_computed_predicates() {
            let _ = view.ensure_predicate_default_type(&age_pred.id, &schema.type_person_id);
        }
            view.record_fact(RecordFactInput {
                subject_id: entity_id.to_string(),
                predicate_id: schema.pred_uid_id,
                value_number: None,
                value_text: Some(new_uid),
                value_bool: None,
                value_entity_id: None,
                observed_at: None,
                note: Some("Kontakt in Nextcloud CardDAV angelegt".to_string()),
                meta_json: None,
                supersedes_fact_id: None,
            })
            .map_err(|e| e.to_string())?;
        }
        updated_facts += 1;
        state.flush_web_ops_to_store()?;
        action = format!("Neuen Kontakt „{}“ in Nextcloud angelegt", local_fields.title);
    } else {
        return Err("Bitte wähle einen Nextcloud-Kontakt zum Verknüpfen aus oder lege einen neuen Kontakt an.".to_string());
    }

    let status = get_entity_status(state, Some(cfg), entity_id).await?;
    Ok(SyncEntityContactResult {
        ok: true,
        action,
        updated_facts,
        pushed_to_carddav,
        status,
    })
}

pub fn unlink_entity_contact(state: &ServerState, entity_id: &str) -> Result<(), String> {
    let retracted = {
        let view = state.view.lock().map_err(|e| format!("DB-Lock: {e}"))?;
        let detail = view.get_entity_detail(entity_id).map_err(|e| e.to_string())?;
        let mut count = 0usize;
        for prop in &detail.properties {
            let slug = prop.predicate.slug.to_lowercase();
            if matches!(slug.as_str(), "carddav-uid" | "kontakt-uid") {
                if let Some(ref f) = prop.latest_fact {
                    view.retract_fact(&f.id).map_err(|e| e.to_string())?;
                    count += 1;
                }
            }
        }
        count
    };
    if retracted > 0 {
        state.flush_web_ops_to_store()?;
    }
    Ok(())
}

pub async fn bulk_sync_contacts(
    state: &ServerState,
    cfg: &CarddavConfig,
    req: &BulkSyncContactsRequest,
) -> Result<BulkSyncContactsResult, String> {
    let all_contacts = fetch_all_contacts(cfg).await?;
    let mut categories_set: HashSet<String> = HashSet::new();
    for c in &all_contacts {
        for cat in &c.categories {
            categories_set.insert(cat.clone());
        }
    }
    let mut categories_found: Vec<String> = categories_set.into_iter().collect();
    categories_found.sort();

    let scope = req.scope.trim().to_lowercase();
    let explicit_uids: HashSet<&str> = req.contact_uids.iter().map(String::as_str).collect();
    let cat_filter = req
        .category
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .or_else(|| {
            if cfg.default_sync_group.is_empty() {
                None
            } else {
                Some(cfg.default_sync_group.as_str())
            }
        });

    let mut created_persons = 0usize;
    let mut updated_persons = 0usize;
    let mut updated_facts = 0usize;
    let mut unchanged = 0usize;
    let mut matched_contacts = 0usize;

    let configured_contact_type_ids: HashSet<String> = state
        .settings
        .lock()
        .map(|s| s.workspace_model.contact_type_ids.iter().cloned().collect())
        .unwrap_or_default();

    {
        let view = state.view.lock().map_err(|e| format!("DB-Lock: {e}"))?;
        let schema = ensure_contact_schema(&view)?;
        if let Ok(age_pred) = view.ensure_builtin_computed_predicates() {
            let _ = view.ensure_predicate_default_type(&age_pred.id, &schema.type_person_id);
        }
        let sensitive_pred = if req.mark_sensitive {
            Some(view.ensure_sensitive_data_predicate().map_err(|e| e.to_string())?)
        } else {
            None
        };
        let linked = find_linked_entities_by_uid(&view);

        // Build exact-title lookup across all contact-like objects (Person, Firma & configured contact types)
        let overview = view.workspace_overview().map_err(|e| e.to_string())?;
        let mut contact_by_title: HashMap<String, String> = HashMap::new();
        for ent in &overview.entities {
            let is_contact_ent = ent.types.iter().any(|t| {
                t.id == schema.type_person_id
                    || schema.type_company_id.as_deref() == Some(t.id.as_str())
                    || configured_contact_type_ids.contains(&t.id)
                    || is_company_type_title(&t.title)
                    || is_person_type_title(&t.title)
            });
            if is_contact_ent {
                contact_by_title.insert(ent.title.trim().to_lowercase(), ent.id.clone());
            }
        }

        for contact in &all_contacts {
            let is_linked = linked.contains_key(&contact.uid);
            let include = if !explicit_uids.is_empty() {
                explicit_uids.contains(contact.uid.as_str())
            } else {
                match scope.as_str() {
                    "all" => true,
                    "with_birthday" => contact.birthday.is_some() || is_linked,
                    "category" => {
                        is_linked
                            || cat_filter.is_some_and(|cf| {
                                contact
                                    .categories
                                    .iter()
                                    .any(|c| c.eq_ignore_ascii_case(cf))
                            })
                    }
                    _ => is_linked, // "linked_only"
                }
            };
            if !include {
                continue;
            }
            matched_contacts += 1;

            let title_key = contact.full_name.trim().to_lowercase();
            let entity_id = if let Some((eid, _)) = linked.get(&contact.uid) {
                eid.clone()
            } else if let Some(eid) = contact_by_title.get(&title_key) {
                eid.clone()
            } else {
                let (target_type_id, target_icon, target_color) =
                    if contact.is_company {
                        if let Some(ref cid) = schema.type_company_id {
                            (cid.clone(), "🏢".to_string(), "#0ea5e9".to_string())
                        } else {
                            (schema.type_person_id.clone(), "🏢".to_string(), "#6366f1".to_string())
                        }
                    } else {
                        (schema.type_person_id.clone(), "👤".to_string(), "#6366f1".to_string())
                    };
                let created = view
                    .create_entity(CreateEntityInput {
                        kind: EntityKind::Object,
                        title: contact.full_name.clone(),
                        icon: Some(target_icon),
                        color: Some(target_color),
                        type_ids: Some(vec![target_type_id]),
                        doc_json: None,
                    })
                    .map_err(|e| e.to_string())?;
                if let Some(ref sp) = sensitive_pred {
                    let _ = view.record_fact(RecordFactInput {
                        subject_id: created.id.clone(),
                        predicate_id: sp.id.clone(),
                        value_number: None,
                        value_text: None,
                        value_bool: Some(true),
                        value_entity_id: None,
                        observed_at: None,
                        note: None,
                        meta_json: None,
                        supersedes_fact_id: None,
                    });
                }
                created_persons += 1;
                created.id
            };

            let local = read_entity_contact_fields(&view, &entity_id)?;
            let delta = apply_contact_to_entity(&view, &schema, &entity_id, &local, contact)?;
            if delta > 0 {
                updated_facts += delta;
                if linked.contains_key(&contact.uid) || contact_by_title.contains_key(&title_key) {
                    updated_persons += 1;
                }
            } else {
                unchanged += 1;
            }
        }
    }

    if created_persons > 0 || updated_facts > 0 {
        state.flush_web_ops_to_store()?;
    }

    Ok(BulkSyncContactsResult {
        ok: true,
        total_contacts_in_addressbook: all_contacts.len(),
        matched_contacts,
        created_persons,
        updated_persons,
        updated_facts,
        unchanged,
        categories_found,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_vcard_with_folded_lines_bday_and_categories() {
        let raw = "BEGIN:VCARD\r\n\
VERSION:3.0\r\n\
UID:abc-123\r\n\
FN:Max Mustermann\r\n\
N:Mustermann;Max;;;\r\n\
BDAY;VALUE=DATE:19850615\r\n\
TEL;TYPE=HOME:+49 30 111111\r\n\
TEL;TYPE=CELL,PREF:+49 170 9876543\r\n\
EMAIL;TYPE=INTERNET,PREF:max@example.org\r\n\
ADR;TYPE=HOME:;;Musterstr. 12;Berlin;;10115;Deutschland\r\n\
ORG:Beispiel GmbH\r\n\
CATEGORIES:Familie,Seshat\r\n\
NOTE:Sehr hilfsbereit\\, wohnt um \r\n die Ecke\r\n\
END:VCARD\r\n";

        let vc = parse_vcard(raw, "/remote.php/dav/addressbooks/users/u/contacts/abc-123.vcf")
            .expect("parsed vcard");
        assert_eq!(vc.uid, "abc-123");
        assert_eq!(vc.full_name, "Max Mustermann");
        assert_eq!(vc.birthday.as_deref(), Some("1985-06-15"));
        assert_eq!(vc.phone.as_deref(), Some("+49 170 9876543"));
        assert_eq!(vc.email.as_deref(), Some("max@example.org"));
        assert_eq!(vc.address.as_deref(), Some("Musterstr. 12, 10115 Berlin, Deutschland"));
        assert_eq!(vc.organization.as_deref(), Some("Beispiel GmbH"));
        assert_eq!(vc.categories, vec!["Familie", "Seshat"]);
        assert_eq!(vc.note.as_deref(), Some("Sehr hilfsbereit, wohnt um die Ecke"));
    }

    #[test]
    fn patch_existing_vcard_preserves_photo_and_updates_fields() {
        let raw = "BEGIN:VCARD\r\n\
VERSION:3.0\r\n\
UID:uid-99\r\n\
FN:Erika Muster\r\n\
PHOTO;ENCODING=b;TYPE=JPEG:/9j/4AAQSkZJRg==\r\n\
CATEGORIES:Seshat\r\n\
TEL;TYPE=CELL:+49 151 0000\r\n\
END:VCARD\r\n";

        let patched = patch_existing_vcard(
            raw,
            &EntityContactFields {
                title: "Erika Muster".into(),
                carddav_uid: Some("uid-99".into()),
                birthday: Some("1990-03-21".into()),
                phone: Some("+49 151 9999".into()),
                email: Some("erika@example.org".into()),
                address: None,
                organization: Some("ACME".into()),
                is_company: false,
            },
        );

        assert!(patched.contains("PHOTO;ENCODING=b;TYPE=JPEG:/9j/4AAQSkZJRg=="));
        assert!(patched.contains("CATEGORIES:Seshat"));
        let reparsed = parse_vcard(&patched, "/x.vcf").unwrap();
        assert_eq!(reparsed.birthday.as_deref(), Some("1990-03-21"));
        assert_eq!(reparsed.phone.as_deref(), Some("+49 151 9999"));
        assert_eq!(reparsed.email.as_deref(), Some("erika@example.org"));
        assert_eq!(reparsed.organization.as_deref(), Some("ACME"));
    }

    #[test]
    fn apply_contact_to_entity_is_idempotent() {
        let db = SeshatDb::open_in_memory().unwrap();
        let schema = ensure_contact_schema(&db).unwrap();
        let person = db
            .create_entity(CreateEntityInput {
                kind: EntityKind::Object,
                title: "Anna Beispiel".into(),
                icon: Some("👤".into()),
                color: None,
                type_ids: Some(vec![schema.type_person_id.clone()]),
                doc_json: None,
            })
            .unwrap();

        let vc = ParsedVcard {
            uid: "vc-1".into(),
            href: "/vc-1.vcf".into(),
            full_name: "Anna Beispiel".into(),
            birthday: Some("1988-11-04".into()),
            phone: Some("+49 160 12345".into()),
            email: Some("anna@example.org".into()),
            address: Some("Hauptstr. 1, 80331 München".into()),
            organization: None,
            categories: vec!["Seshat".into()],
            note: None,
            is_company: false,
            raw_vcard: String::new(),
        };

        let local1 = read_entity_contact_fields(&db, &person.id).unwrap();
        let n1 = apply_contact_to_entity(&db, &schema, &person.id, &local1, &vc).unwrap();
        assert_eq!(n1, 5); // uid + bday + phone + email + address

        let local2 = read_entity_contact_fields(&db, &person.id).unwrap();
        assert_eq!(local2.birthday.as_deref(), Some("1988-11-04"));
        assert_eq!(local2.phone.as_deref(), Some("+49 160 12345"));

        // Running again with identical values creates 0 new facts
        let n2 = apply_contact_to_entity(&db, &schema, &person.id, &local2, &vc).unwrap();
        assert_eq!(n2, 0);
    }

    #[test]
    fn parses_nextcloud_sabredav_xml_with_cr_entities() {
        let xml = r#"<?xml version="1.0"?>
<d:multistatus xmlns:d="DAV:" xmlns:card="urn:ietf:params:xml:ns:carddav">
  <d:response>
    <d:href>/remote.php/dav/addressbooks/users/alice/contacts/bf643081.vcf</d:href>
    <d:propstat>
      <d:prop>
        <card:address-data>BEGIN:VCARD&#13;
VERSION:3.0&#13;
UID:bf643081-6b3e-461d-9843-9cff71e423ae&#13;
FN:Jane Doe&#13;
BDAY:1975-04-12&#13;
EMAIL;TYPE=INTERNET:jane@example.org&#13;
ADR;TYPE=HOME:;;;;;;&#13;
END:VCARD&#13;
</card:address-data>
      </d:prop>
    </d:propstat>
  </d:response>
</d:multistatus>"#;

        let list = parse_carddav_multistatus(xml);
        assert_eq!(list.len(), 1);
        let c = &list[0];
        assert_eq!(c.uid, "bf643081-6b3e-461d-9843-9cff71e423ae");
        assert_eq!(c.full_name, "Jane Doe");
        assert_eq!(c.birthday.as_deref(), Some("1975-04-12"));
        assert_eq!(c.email.as_deref(), Some("jane@example.org"));
        assert_eq!(c.address, None);
        assert!(!c.is_company);
    }

    #[test]
    fn company_vcard_build_parse_and_sync_without_false_diff() {
        let db = SeshatDb::open_in_memory().unwrap();
        let firma_type = db
            .create_entity(CreateEntityInput {
                kind: EntityKind::Type,
                title: "Firma".into(),
                icon: Some("🏢".into()),
                color: None,
                type_ids: None,
                doc_json: None,
            })
            .unwrap();
        let schema = ensure_contact_schema(&db).unwrap();
        assert_eq!(schema.type_company_id.as_deref(), Some(firma_type.id.as_str()));

        let company = db
            .create_entity(CreateEntityInput {
                kind: EntityKind::Object,
                title: "DHL".into(),
                icon: Some("🏢".into()),
                color: None,
                type_ids: Some(vec![firma_type.id.clone()]),
                doc_json: None,
            })
            .unwrap();

        let fields = read_entity_contact_fields(&db, &company.id).unwrap();
        assert!(fields.is_company);

        let vcard = build_new_vcard(
            "seshat-dhl",
            &EntityContactFields {
                title: "DHL".into(),
                phone: Some("+49 228 4333112".into()),
                email: Some("service@dhl.de".into()),
                address: Some("Charles-de-Gaulle-Str. 20, 53113 Bonn".into()),
                is_company: true,
                ..Default::default()
            },
            Some("Seshat"),
        );
        assert!(vcard.contains("N:;;;;"));
        assert!(vcard.contains("ORG:DHL"));
        assert!(vcard.contains("X-ABShowAs:COMPANY"));
        assert!(vcard.contains("TEL;TYPE=WORK,VOICE:+49 228 4333112"));

        let parsed = parse_vcard(&vcard, "/dhl.vcf").unwrap();
        assert!(parsed.is_company);
        assert_eq!(parsed.full_name, "DHL");

        let count = apply_contact_to_entity(&db, &schema, &company.id, &fields, &parsed).unwrap();
        // uid + phone + email + address (skips redundant ORG == title)
        assert_eq!(count, 4);

        let after = read_entity_contact_fields(&db, &company.id).unwrap();
        assert!(!contact_differs(&after, &parsed));
    }
}
