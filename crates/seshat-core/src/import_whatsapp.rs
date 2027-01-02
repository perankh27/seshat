use std::collections::{BTreeMap, HashMap, HashSet};
use std::io::Read;

use chrono::NaiveDate;
use flate2::read::DeflateDecoder;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value as JsonValue};

use crate::db::{SeshatDb, MAX_ATTACHMENT_BYTES};
use crate::models::{
    AddAttachmentInput, CreateEntityInput, CreatePredicateInput, EntityKind, PredicateDef,
    RecordFactInput, TemporalMode, UpdateEntityInput, ValueType,
};
use crate::util::{base64_decode, base64_encode, sha256_hex};
use crate::{CoreError, Result};

const IMPORT_SOURCE: &str = "whatsapp";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WhatsappDayPreview {
    pub date: String,
    pub message_count: usize,
    pub media_count: usize,
    pub already_imported: bool,
    pub sample: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WhatsappMatchedContact {
    pub id: String,
    pub title: String,
    pub icon: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WhatsappImportPreview {
    pub filename: String,
    pub chat_name: String,
    pub senders: Vec<String>,
    pub total_messages: usize,
    pub total_days: usize,
    pub media_files_in_archive: usize,
    pub first_date: Option<String>,
    pub last_date: Option<String>,
    pub matched_contact: Option<WhatsappMatchedContact>,
    pub days: Vec<WhatsappDayPreview>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportWhatsappRequest {
    pub filename: String,
    pub data_base64: String,
    #[serde(default)]
    pub chat_name_override: Option<String>,
    #[serde(default)]
    pub contact_entity_id: Option<String>,
    #[serde(default)]
    pub communication_type_id: Option<String>,
    #[serde(default)]
    pub from_date: Option<String>,
    #[serde(default)]
    pub to_date: Option<String>,
    #[serde(default = "default_true")]
    pub include_media: bool,
    #[serde(default = "default_true")]
    pub mark_sensitive: bool,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WhatsappImportResult {
    pub chat_name: String,
    pub communication_type_id: String,
    pub days_created: usize,
    pub days_updated: usize,
    pub messages_imported: usize,
    pub messages_skipped: usize,
    pub attachments_imported: usize,
    pub created_entity_ids: Vec<String>,
}

#[derive(Debug, Clone)]
struct ParsedMessage {
    date: String, // YYYY-MM-DD
    time: String, // HH:MM
    sender: String,
    text: String,
    attachment_name: Option<String>,
}

struct ParsedExport {
    chat_name: String,
    messages: Vec<ParsedMessage>,
    media_files: HashMap<String, Vec<u8>>, // lowercase basename -> bytes
    media_original_names: HashMap<String, String>, // lowercase basename -> original filename
}

// ==================== Minimal Central-Directory ZIP Reader ====================

fn read_zip_entries(bytes: &[u8]) -> Result<Vec<(String, Vec<u8>)>> {
    if bytes.len() < 22 || &bytes[0..4] != b"PK\x03\x04" {
        return Err(CoreError::InvalidInput("Keine gültige ZIP-Datei.".into()));
    }

    // Locate End of Central Directory (PK\x05\x06) searching backwards within last 64 KiB
    let search_start = bytes.len().saturating_sub(65_557);
    let mut eocd_pos: Option<usize> = None;
    for pos in (search_start..=bytes.len() - 22).rev() {
        if &bytes[pos..pos + 4] == b"PK\x05\x06" {
            eocd_pos = Some(pos);
            break;
        }
    }
    let eocd = eocd_pos.ok_or_else(|| {
        CoreError::InvalidInput("ZIP-Verzeichnis (EOCD) nicht gefunden.".into())
    })?;

    let entry_count = u16::from_le_bytes([bytes[eocd + 10], bytes[eocd + 11]]) as usize;
    let cd_offset = u32::from_le_bytes([
        bytes[eocd + 16],
        bytes[eocd + 17],
        bytes[eocd + 18],
        bytes[eocd + 19],
    ]) as usize;

    let mut entries = Vec::new();
    let mut cursor = cd_offset;

    for _ in 0..entry_count {
        if cursor + 46 > bytes.len() || &bytes[cursor..cursor + 4] != b"PK\x01\x02" {
            break;
        }
        let method = u16::from_le_bytes([bytes[cursor + 10], bytes[cursor + 11]]);
        let comp_size = u32::from_le_bytes([
            bytes[cursor + 20],
            bytes[cursor + 21],
            bytes[cursor + 22],
            bytes[cursor + 23],
        ]) as usize;
        let name_len = u16::from_le_bytes([bytes[cursor + 28], bytes[cursor + 29]]) as usize;
        let extra_len = u16::from_le_bytes([bytes[cursor + 30], bytes[cursor + 31]]) as usize;
        let comment_len = u16::from_le_bytes([bytes[cursor + 32], bytes[cursor + 33]]) as usize;
        let local_offset = u32::from_le_bytes([
            bytes[cursor + 42],
            bytes[cursor + 43],
            bytes[cursor + 44],
            bytes[cursor + 45],
        ]) as usize;

        if cursor + 46 + name_len > bytes.len() {
            break;
        }
        let name = String::from_utf8_lossy(&bytes[cursor + 46..cursor + 46 + name_len]).to_string();
        cursor += 46 + name_len + extra_len + comment_len;

        if name.ends_with('/') || name.starts_with("__MACOSX/") {
            continue;
        }
        if local_offset + 30 > bytes.len() || &bytes[local_offset..local_offset + 4] != b"PK\x03\x04" {
            continue;
        }
        let lh_name_len =
            u16::from_le_bytes([bytes[local_offset + 26], bytes[local_offset + 27]]) as usize;
        let lh_extra_len =
            u16::from_le_bytes([bytes[local_offset + 28], bytes[local_offset + 29]]) as usize;
        let data_start = local_offset + 30 + lh_name_len + lh_extra_len;
        let data_end = data_start.saturating_add(comp_size);
        if data_end > bytes.len() {
            continue;
        }
        let raw = &bytes[data_start..data_end];
        let data = match method {
            0 => raw.to_vec(),
            8 => {
                let mut dec = DeflateDecoder::new(raw);
                let mut out = Vec::new();
                if dec.read_to_end(&mut out).is_err() {
                    continue;
                }
                out
            }
            _ => continue,
        };
        entries.push((name, data));
    }

    Ok(entries)
}

// ==================== WhatsApp Chat Text Parser ====================

fn strip_bidi_controls(s: &str) -> String {
    s.chars()
        .filter(|&c| {
            !matches!(
                c,
                '\u{feff}' | '\u{200e}' | '\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}'
            )
        })
        .map(|c| if c == '\u{00a0}' || c == '\u{202f}' { ' ' } else { c })
        .collect()
}

fn infer_chat_name_from_filename(filename: &str) -> String {
    let base = filename
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or(filename)
        .trim();
    let stem = base
        .strip_suffix(".zip")
        .or_else(|| base.strip_suffix(".ZIP"))
        .or_else(|| base.strip_suffix(".txt"))
        .or_else(|| base.strip_suffix(".TXT"))
        .unwrap_or(base)
        .trim();

    for prefix in [
        "WhatsApp Chat mit ",
        "WhatsApp-Chat mit ",
        "WhatsApp Chat with ",
        "WhatsApp-Chat with ",
        "Chat mit ",
        "Chat with ",
        "_chat",
    ] {
        if let Some(rest) = stem.strip_prefix(prefix) {
            let cleaned = rest.trim();
            if !cleaned.is_empty() {
                return cleaned.to_string();
            }
        }
    }
    if stem.eq_ignore_ascii_case("_chat") || stem.is_empty() {
        "WhatsApp-Chat".to_string()
    } else {
        stem.to_string()
    }
}

fn parse_date_parts(raw: &str, has_ampm: bool) -> Option<String> {
    let s = raw.trim();
    if s.contains('.') {
        let parts: Vec<&str> = s.split('.').collect();
        if parts.len() != 3 {
            return None;
        }
        let d: u32 = parts[0].trim().parse().ok()?;
        let m: u32 = parts[1].trim().parse().ok()?;
        let y_raw: i32 = parts[2].trim().parse().ok()?;
        let y = if parts[2].trim().len() <= 2 {
            2000 + y_raw
        } else {
            y_raw
        };
        let date = NaiveDate::from_ymd_opt(y, m, d)?;
        return Some(date.format("%Y-%m-%d").to_string());
    }
    if s.contains('/') {
        let parts: Vec<&str> = s.split('/').collect();
        if parts.len() != 3 {
            return None;
        }
        let p0: u32 = parts[0].trim().parse().ok()?;
        let p1: u32 = parts[1].trim().parse().ok()?;
        let y_raw: i32 = parts[2].trim().parse().ok()?;
        let y = if parts[2].trim().len() <= 2 {
            2000 + y_raw
        } else {
            y_raw
        };
        let (m, d) = if p0 > 12 {
            (p1, p0)
        } else if p1 > 12 || has_ampm {
            (p0, p1)
        } else {
            (p1, p0)
        };
        let date = NaiveDate::from_ymd_opt(y, m, d)?;
        return Some(date.format("%Y-%m-%d").to_string());
    }
    if s.contains('-') && s.len() == 10 {
        let date = NaiveDate::parse_from_str(s, "%Y-%m-%d").ok()?;
        return Some(date.format("%Y-%m-%d").to_string());
    }
    None
}

fn parse_time_hhmm(raw: &str) -> Option<(String, bool)> {
    let trimmed = raw.trim();
    let lower = trimmed.to_lowercase();
    let (time_part, is_pm, is_am) = if let Some(rest) = lower.strip_suffix("pm") {
        (rest.trim(), true, false)
    } else if let Some(rest) = lower.strip_suffix("am") {
        (rest.trim(), false, true)
    } else {
        (trimmed, false, false)
    };
    let parts: Vec<&str> = time_part.split(':').collect();
    if parts.len() < 2 || parts.len() > 3 {
        return None;
    }
    let mut hour: u32 = parts[0].trim().parse().ok()?;
    let min: u32 = parts[1].trim().parse().ok()?;
    if min >= 60 {
        return None;
    }
    if is_pm && hour < 12 {
        hour += 12;
    } else if is_am && hour == 12 {
        hour = 0;
    }
    if hour >= 24 {
        return None;
    }
    Some((format!("{hour:02}:{min:02}"), is_am || is_pm))
}

/// Attempts to parse the start of a WhatsApp message line:
/// - `[DD.MM.YY, HH:MM:SS] Sender: Body` (iOS)
/// - `DD.MM.YY, HH:MM - Sender: Body` (Android)
/// Returns `(date_iso, time_hhmm, rest_after_header)`.
fn parse_line_header(line: &str) -> Option<(String, String, &str)> {
    // 1. Bracketed iOS format: [date, time] body
    if let Some(rest_after_open) = line.strip_prefix('[') {
        let close_idx = rest_after_open.find(']')?;
        let ts_block = &rest_after_open[..close_idx];
        let body = rest_after_open[close_idx + 1..].trim_start();
        let (date_raw, time_raw) = split_date_time(ts_block)?;
        let (time, has_ampm) = parse_time_hhmm(time_raw)?;
        let date = parse_date_parts(date_raw, has_ampm)?;
        return Some((date, time, body));
    }

    // 2. Android format: date, time - body  (or date time - body)
    let dash_idx = line.find(" - ")?;
    if dash_idx > 32 {
        return None;
    }
    let ts_block = &line[..dash_idx];
    let body = &line[dash_idx + 3..];
    let (date_raw, time_raw) = split_date_time(ts_block)?;
    let (time, has_ampm) = parse_time_hhmm(time_raw)?;
    let date = parse_date_parts(date_raw, has_ampm)?;
    Some((date, time, body))
}

fn split_date_time(ts_block: &str) -> Option<(&str, &str)> {
    let trimmed = ts_block.trim();
    if let Some((d, t)) = trimmed.split_once(',') {
        return Some((d.trim(), t.trim()));
    }
    if let Some((d, t)) = trimmed.split_once(' ') {
        return Some((d.trim(), t.trim()));
    }
    None
}

fn detect_attachment_in_text(text: &str) -> Option<String> {
    let trimmed = text.trim();
    // Android DE / EN: "IMG-20261228-WA0001.jpg (Datei angehängt)" / "(file attached)"
    for suffix in ["(Datei angehängt)", "(file attached)", "(Datei angehaengt)"] {
        if let Some(before) = trimmed.strip_suffix(suffix) {
            let fname = before.trim();
            if !fname.is_empty() && !fname.contains('\n') && fname.contains('.') {
                return Some(fname.to_string());
            }
        }
    }
    // iOS DE / EN: "<angehängt: 00000012-PHOTO-2026-12-28.jpg>" / "<attached: ...>"
    for prefix in ["<angehängt:", "<attached:", "<Anhang:"] {
        if let Some(rest) = trimmed.strip_prefix(prefix) {
            if let Some(end_idx) = rest.find('>') {
                let fname = rest[..end_idx].trim();
                if !fname.is_empty() && fname.contains('.') {
                    return Some(fname.to_string());
                }
            }
        }
    }
    None
}

fn parse_chat_text(raw_text: &str) -> Vec<ParsedMessage> {
    let mut messages: Vec<ParsedMessage> = Vec::new();
    let normalized = raw_text.replace("\r\n", "\n").replace('\r', "\n");

    for raw_line in normalized.lines() {
        let line = strip_bidi_controls(raw_line);
        let trimmed_start = line.trim_start();
        if let Some((date, time, body)) = parse_line_header(trimmed_start) {
            // Split sender and message on first ": "
            if let Some((sender_raw, msg_raw)) = body.split_once(": ") {
                let sender = sender_raw.trim().to_string();
                let msg_text = strip_bidi_controls(msg_raw).trim().to_string();
                if sender.is_empty() {
                    continue;
                }
                let attachment_name = detect_attachment_in_text(&msg_text);
                messages.push(ParsedMessage {
                    date,
                    time,
                    sender,
                    text: msg_text,
                    attachment_name,
                });
            }
            // Lines with valid timestamp but no ": " are WhatsApp system notices -> skip cleanly
        } else if let Some(last) = messages.last_mut() {
            // Multi-line continuation of the previous message
            let cont = line.trim_end();
            if !cont.is_empty() || !last.text.is_empty() {
                if !last.text.is_empty() {
                    last.text.push('\n');
                }
                last.text.push_str(cont);
            }
        }
    }

    messages
}

fn parse_whatsapp_bytes(filename: &str, bytes: &[u8]) -> Result<ParsedExport> {
    let is_zip = bytes.len() >= 4 && &bytes[0..4] == b"PK\x03\x04";
    if is_zip {
        let entries = read_zip_entries(bytes)?;
        let mut chat_txt: Option<(String, String)> = None;
        let mut media_files: HashMap<String, Vec<u8>> = HashMap::new();
        let mut media_original_names: HashMap<String, String> = HashMap::new();

        for (entry_name, data) in entries {
            let base = entry_name
                .rsplit(['/', '\\'])
                .next()
                .unwrap_or(&entry_name)
                .to_string();
            let lower = base.to_lowercase();
            if lower.ends_with(".txt")
                && (chat_txt.is_none()
                    || lower == "_chat.txt"
                    || lower.starts_with("whatsapp chat")
                    || lower.starts_with("whatsapp-chat"))
            {
                let text = String::from_utf8_lossy(&data).to_string();
                chat_txt = Some((base, text));
            } else if !base.is_empty() && !data.is_empty() {
                media_original_names.insert(lower.clone(), base);
                media_files.insert(lower, data);
            }
        }

        let (txt_name, txt_content) = chat_txt.ok_or_else(|| {
            CoreError::InvalidInput(
                "In der ZIP-Datei wurde keine WhatsApp-Chat-Textdatei (.txt) gefunden.".into(),
            )
        })?;
        let messages = parse_chat_text(&txt_content);
        if messages.is_empty() {
            return Err(CoreError::InvalidInput(
                "Keine WhatsApp-Nachrichten im Export erkannt.".into(),
            ));
        }

        let chat_name = {
            let from_zip = infer_chat_name_from_filename(filename);
            if from_zip == "WhatsApp-Chat" {
                infer_chat_name_from_filename(&txt_name)
            } else {
                from_zip
            }
        };

        Ok(ParsedExport {
            chat_name,
            messages,
            media_files,
            media_original_names,
        })
    } else {
        let text = String::from_utf8_lossy(bytes).to_string();
        let messages = parse_chat_text(&text);
        if messages.is_empty() {
            return Err(CoreError::InvalidInput(
                "Keine WhatsApp-Nachrichten in dieser Datei erkannt. Erwartet wird ein offizieller WhatsApp-Export (.txt oder .zip).".into(),
            ));
        }
        Ok(ParsedExport {
            chat_name: infer_chat_name_from_filename(filename),
            messages,
            media_files: HashMap::new(),
            media_original_names: HashMap::new(),
        })
    }
}

fn guess_mime_from_filename(filename: &str) -> &'static str {
    let low = filename.to_lowercase();
    if low.ends_with(".jpg") || low.ends_with(".jpeg") {
        "image/jpeg"
    } else if low.ends_with(".png") {
        "image/png"
    } else if low.ends_with(".webp") {
        "image/webp"
    } else if low.ends_with(".gif") {
        "image/gif"
    } else if low.ends_with(".pdf") {
        "application/pdf"
    } else if low.ends_with(".opus") || low.ends_with(".ogg") {
        "audio/ogg"
    } else if low.ends_with(".m4a") {
        "audio/mp4"
    } else if low.ends_with(".mp3") {
        "audio/mpeg"
    } else if low.ends_with(".mp4") {
        "video/mp4"
    } else if low.ends_with(".vcf") {
        "text/vcard"
    } else {
        "application/octet-stream"
    }
}

fn slugify_key(s: &str) -> String {
    let mut out = String::new();
    let mut prev_dash = false;
    for c in s.trim().to_lowercase().chars() {
        let mapped = match c {
            'ä' => "ae",
            'ö' => "oe",
            'ü' => "ue",
            'ß' => "ss",
            _ => "",
        };
        if !mapped.is_empty() {
            out.push_str(mapped);
            prev_dash = false;
        } else if c.is_ascii_alphanumeric() {
            out.push(c);
            prev_dash = false;
        } else if !prev_dash && !out.is_empty() {
            out.push('-');
            prev_dash = true;
        }
    }
    out.trim_matches('-').to_string()
}

fn format_german_date(iso: &str) -> String {
    if let Ok(d) = NaiveDate::parse_from_str(iso, "%Y-%m-%d") {
        d.format("%d.%m.%Y").to_string()
    } else {
        iso.to_string()
    }
}

fn message_dedup_key(chat_slug: &str, msg: &ParsedMessage) -> String {
    let raw = format!(
        "{}|{}|{}|{}|{}",
        chat_slug, msg.date, msg.time, msg.sender, msg.text
    );
    let h = sha256_hex(raw.as_bytes());
    format!("msg:{}", &h[..16])
}

fn day_entity_key(chat_slug: &str, date: &str) -> String {
    format!("day:{chat_slug}:{date}")
}

fn match_contact_entity(
    db: &SeshatDb,
    chat_name: &str,
    senders: &[String],
    contact_type_ids: &[String],
) -> Result<Option<WhatsappMatchedContact>> {
    let entities = db.list_entities(Some(EntityKind::Object))?;
    let contact_set: HashSet<&str> = contact_type_ids
        .iter()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .collect();

    // Filter strictly to configured contact types (or default Person/Firma/Kontakt/Arzt/Verkäufer)
    let candidates: Vec<_> = entities
        .into_iter()
        .filter(|e| {
            if !contact_set.is_empty() {
                e.types.iter().any(|t| contact_set.contains(t.id.as_str()))
            } else {
                e.types.iter().any(|t| {
                    let low = t.title.trim().to_lowercase();
                    matches!(
                        low.as_str(),
                        "person"
                            | "kontakt"
                            | "contact"
                            | "firma"
                            | "unternehmen"
                            | "company"
                            | "arzt"
                            | "tierarzt"
                            | "verkäufer"
                            | "verkaeufer"
                    )
                })
            }
        })
        .collect();

    if candidates.is_empty() {
        return Ok(None);
    }

    let mut queries: Vec<String> = vec![chat_name.trim().to_lowercase()];
    for s in senders {
        let sl = s.trim().to_lowercase();
        if !sl.is_empty() && !queries.contains(&sl) {
            queries.push(sl);
        }
    }

    // 1. Exact title match against chat_name first, then senders
    for q in &queries {
        if let Some(found) = candidates
            .iter()
            .find(|e| e.title.trim().to_lowercase() == *q)
        {
            return Ok(Some(WhatsappMatchedContact {
                id: found.id.clone(),
                title: found.title.clone(),
                icon: found.icon.clone(),
            }));
        }
    }

    // 2. Prefix / whole-word match against chat_name only (to avoid matching self-name)
    let chat_low = chat_name.trim().to_lowercase();
    if chat_low.len() >= 2 {
        if let Some(found) = candidates.iter().find(|e| {
            let tl = e.title.trim().to_lowercase();
            tl.starts_with(&chat_low)
                || chat_low.starts_with(&tl)
                || tl
                    .split(|c: char| !c.is_alphanumeric())
                    .any(|w| w == chat_low)
        }) {
            return Ok(Some(WhatsappMatchedContact {
                id: found.id.clone(),
                title: found.title.clone(),
                icon: found.icon.clone(),
            }));
        }
    }

    Ok(None)
}

// ==================== Schema Helper ====================

struct CommSchema {
    type_comm_id: String,
    pred_date: PredicateDef,
    pred_contact: PredicateDef,
    pred_channel: PredicateDef,
    pred_chat: PredicateDef,
    pred_msg_count: PredicateDef,
    pred_sensitive: PredicateDef,
}

fn ensure_comm_predicate(
    db: &SeshatDb,
    preds: &[PredicateDef],
    aliases: &[&str],
    title: &str,
    slug: &str,
    icon: &str,
    color: &str,
    value_type: ValueType,
    temporal_mode: TemporalMode,
    comm_type_id: &str,
) -> Result<PredicateDef> {
    if let Some(found) = preds.iter().find(|p| {
        aliases
            .iter()
            .any(|a| p.slug.eq_ignore_ascii_case(a) || p.title.eq_ignore_ascii_case(a))
    }) {
        db.ensure_predicate_default_type(&found.id, comm_type_id)?;
        return db.get_predicate(&found.id);
    }
    db.create_predicate(CreatePredicateInput {
        title: title.to_string(),
        slug: Some(slug.to_string()),
        icon: Some(icon.to_string()),
        color: Some(color.to_string()),
        value_type,
        temporal_mode,
        unit: None,
        default_for_type_id: Some(comm_type_id.to_string()),
        default_for_type_ids: Some(vec![comm_type_id.to_string()]),
        target_type_id: None,
        target_type_ids: None,
        formula: None,
        inverse_label: None,
        cardinality: None,
        show_as_tab: None,
        hide_when_empty: None,
        options: None,
    })
}

fn ensure_communication_schema(
    db: &SeshatDb,
    preferred_type_id: Option<&str>,
) -> Result<CommSchema> {
    let types = db.list_type_badges()?;
    let type_comm_id = if let Some(pref) = preferred_type_id
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .and_then(|id| types.iter().find(|t| t.id == id))
    {
        pref.id.clone()
    } else if let Some(existing) = types.iter().find(|t| {
        let low = t.title.trim().to_lowercase();
        matches!(low.as_str(), "kommunikation" | "communication" | "nachricht")
    }) {
        existing.id.clone()
    } else {
        let created = db.create_entity(CreateEntityInput {
            kind: EntityKind::Type,
            title: "Kommunikation".into(),
            icon: Some("💬".into()),
            color: Some("#10b981".into()),
            type_ids: None,
            doc_json: Some(json!({
                "type": "doc",
                "content": [{
                    "type": "paragraph",
                    "content": [{
                        "type": "text",
                        "text": "Gespräche, WhatsApp-Chats, Telefonate, E-Mails und Nachrichten mit Datum und Kontakt-Zuordnung."
                    }]
                }]
            })),
        })?;
        created.id
    };

    let preds = db.list_predicates()?;
    let pred_date = ensure_comm_predicate(
        db,
        &preds,
        &["datum", "date"],
        "Datum",
        "datum",
        "📅",
        "#2563eb",
        ValueType::Date,
        TemporalMode::Fixed,
        &type_comm_id,
    )?;
    let pred_contact = ensure_comm_predicate(
        db,
        &preds,
        &["kontakt", "contact", "person", "gespraechspartner"],
        "Kontakt",
        "kontakt",
        "👤",
        "#8b5cf6",
        ValueType::EntityRef,
        TemporalMode::Snapshot,
        &type_comm_id,
    )?;
    let pred_channel = ensure_comm_predicate(
        db,
        &preds,
        &["kanal", "channel", "medium"],
        "Kanal",
        "kanal",
        "📡",
        "#10b981",
        ValueType::Text,
        TemporalMode::Fixed,
        &type_comm_id,
    )?;
    let pred_chat = ensure_comm_predicate(
        db,
        &preds,
        &["chat", "gruppe", "chat-name"],
        "Chat",
        "chat",
        "💬",
        "#0ea5e9",
        ValueType::Text,
        TemporalMode::Fixed,
        &type_comm_id,
    )?;
    let pred_msg_count = ensure_comm_predicate(
        db,
        &preds,
        &["nachrichten", "messages", "anzahl-nachrichten"],
        "Nachrichten",
        "nachrichten",
        "🔢",
        "#64748b",
        ValueType::Number,
        TemporalMode::Snapshot,
        &type_comm_id,
    )?;
    let pred_sensitive = db.ensure_sensitive_data_predicate()?;

    Ok(CommSchema {
        type_comm_id,
        pred_date,
        pred_contact,
        pred_channel,
        pred_chat,
        pred_msg_count,
        pred_sensitive,
    })
}

fn build_message_tiptap_nodes(
    msg: &ParsedMessage,
    uploaded_attachment: Option<(&str, &str, bool)>, // (attachment_id, filename, is_image)
) -> Vec<JsonValue> {
    let mut nodes: Vec<JsonValue> = Vec::new();
    let mut inline: Vec<JsonValue> = vec![
        json!({
            "type": "text",
            "marks": [{ "type": "code" }],
            "text": msg.time
        }),
        json!({ "type": "text", "text": " " }),
        json!({
            "type": "text",
            "marks": [{ "type": "bold" }],
            "text": format!("{}:", msg.sender)
        }),
    ];

    let display_text = if uploaded_attachment.is_some() {
        // Don't repeat the noisy "IMG-xxx.jpg (Datei angehängt)" placeholder when we embed the real attachment
        ""
    } else {
        msg.text.as_str()
    };

    if !display_text.is_empty() {
        let lines: Vec<&str> = display_text.split('\n').collect();
        inline.push(json!({ "type": "text", "text": format!(" {}", lines[0]) }));
        for extra in &lines[1..] {
            inline.push(json!({ "type": "hardBreak" }));
            if !extra.is_empty() {
                inline.push(json!({ "type": "text", "text": *extra }));
            }
        }
    } else if let Some((_, fname, is_image)) = uploaded_attachment {
        if !is_image {
            inline.push(json!({ "type": "text", "text": format!(" 📎 {fname}") }));
        }
    }

    nodes.push(json!({
        "type": "paragraph",
        "content": inline
    }));

    if let Some((att_id, fname, true)) = uploaded_attachment {
        nodes.push(json!({
            "type": "seshatImage",
            "attrs": {
                "attachmentId": att_id,
                "filename": fname,
                "caption": format!("{} · {}", msg.time, msg.sender)
            }
        }));
    }

    nodes
}

// ==================== Public API on SeshatDb ====================

impl SeshatDb {
    pub fn preview_whatsapp_export(
        &self,
        filename: &str,
        data_base64: &str,
        contact_type_ids: &[String],
    ) -> Result<WhatsappImportPreview> {
        let bytes = base64_decode(data_base64)
            .map_err(|e| CoreError::InvalidInput(format!("Ungültige Base64-Datei: {e}")))?;
        let parsed = parse_whatsapp_bytes(filename, &bytes)?;
        let chat_slug = slugify_key(&parsed.chat_name);
        let existing_keys = self.list_import_mapping_keys(IMPORT_SOURCE)?;

        let mut senders: Vec<String> = Vec::new();
        let mut by_day: BTreeMap<String, Vec<&ParsedMessage>> = BTreeMap::new();
        for m in &parsed.messages {
            if !senders.contains(&m.sender) {
                senders.push(m.sender.clone());
            }
            by_day.entry(m.date.clone()).or_default().push(m);
        }

        let first_date = by_day.keys().next().cloned();
        let last_date = by_day.keys().next_back().cloned();
        let matched_contact = match_contact_entity(self, &parsed.chat_name, &senders, contact_type_ids)?;

        let mut days: Vec<WhatsappDayPreview> = Vec::new();
        for (date, msgs) in by_day.iter().rev() {
            let media_count = msgs.iter().filter(|m| m.attachment_name.is_some()).count();
            let already_imported = existing_keys.contains(&day_entity_key(&chat_slug, date));
            let sample_msg = msgs.first().map(|m| {
                let raw = format!("{}: {}", m.sender, m.text.replace('\n', " "));
                if raw.chars().count() > 90 {
                    let end = raw
                        .char_indices()
                        .nth(90)
                        .map(|(i, _)| i)
                        .unwrap_or(raw.len());
                    format!("{}…", &raw[..end])
                } else {
                    raw
                }
            }).unwrap_or_default();

            days.push(WhatsappDayPreview {
                date: date.clone(),
                message_count: msgs.len(),
                media_count,
                already_imported,
                sample: sample_msg,
            });
        }

        Ok(WhatsappImportPreview {
            filename: filename.to_string(),
            chat_name: parsed.chat_name,
            senders,
            total_messages: parsed.messages.len(),
            total_days: days.len(),
            media_files_in_archive: parsed.media_files.len(),
            first_date,
            last_date,
            matched_contact,
            days,
        })
    }

    pub fn import_whatsapp_export(&self, req: ImportWhatsappRequest) -> Result<WhatsappImportResult> {
        let bytes = base64_decode(&req.data_base64)
            .map_err(|e| CoreError::InvalidInput(format!("Ungültige Base64-Datei: {e}")))?;
        let parsed = parse_whatsapp_bytes(&req.filename, &bytes)?;

        let chat_name = req
            .chat_name_override
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(&parsed.chat_name)
            .to_string();
        let chat_slug = slugify_key(&chat_name);
        let schema = ensure_communication_schema(self, req.communication_type_id.as_deref())?;

        let from_filter = req.from_date.as_deref().map(str::trim).filter(|s| s.len() == 10);
        let to_filter = req.to_date.as_deref().map(str::trim).filter(|s| s.len() == 10);

        let mut by_day: BTreeMap<String, Vec<&ParsedMessage>> = BTreeMap::new();
        for m in &parsed.messages {
            if let Some(from) = from_filter {
                if m.date.as_str() < from {
                    continue;
                }
            }
            if let Some(to) = to_filter {
                if m.date.as_str() > to {
                    continue;
                }
            }
            by_day.entry(m.date.clone()).or_default().push(m);
        }

        let mut existing_keys = self.list_import_mapping_keys(IMPORT_SOURCE)?;
        let mut days_created = 0usize;
        let mut days_updated = 0usize;
        let mut messages_imported = 0usize;
        let mut messages_skipped = 0usize;
        let mut attachments_imported = 0usize;
        let mut created_entity_ids: Vec<String> = Vec::new();

        for (date, day_msgs) in by_day {
            let mut new_msgs: Vec<(&ParsedMessage, String)> = Vec::new();
            for m in &day_msgs {
                let mkey = message_dedup_key(&chat_slug, m);
                if existing_keys.contains(&mkey) {
                    messages_skipped += 1;
                } else {
                    new_msgs.push((*m, mkey));
                }
            }
            if new_msgs.is_empty() {
                continue;
            }

            let dkey = day_entity_key(&chat_slug, &date);
            let existing_entity_id = self.get_import_mapping(IMPORT_SOURCE, &dkey)?;

            let (entity_id, mut blocks, is_new) = if let Some(eid) = existing_entity_id {
                if let Ok(ent) = self.get_entity(&eid) {
                    let blocks = ent
                        .doc_json
                        .get("content")
                        .and_then(|c| c.as_array())
                        .cloned()
                        .unwrap_or_default();
                    (eid, blocks, false)
                } else {
                    let title = format!("WhatsApp: {} · {}", chat_name, format_german_date(&date));
                    let created = self.create_entity(CreateEntityInput {
                        kind: EntityKind::Object,
                        title,
                        icon: Some("💬".into()),
                        color: Some("#10b981".into()),
                        type_ids: Some(vec![schema.type_comm_id.clone()]),
                        doc_json: Some(json!({ "type": "doc", "content": [] })),
                    })?;
                    self.set_import_mapping(IMPORT_SOURCE, &dkey, &created.id)?;
                    (created.id, Vec::new(), true)
                }
            } else {
                let title = format!("WhatsApp: {} · {}", chat_name, format_german_date(&date));
                let created = self.create_entity(CreateEntityInput {
                    kind: EntityKind::Object,
                    title,
                    icon: Some("💬".into()),
                    color: Some("#10b981".into()),
                    type_ids: Some(vec![schema.type_comm_id.clone()]),
                    doc_json: Some(json!({ "type": "doc", "content": [] })),
                })?;
                self.set_import_mapping(IMPORT_SOURCE, &dkey, &created.id)?;
                (created.id, Vec::new(), true)
            };

            // Upload media attachments & append message nodes
            for (msg, mkey) in &new_msgs {
                let mut uploaded_info: Option<(String, String, bool)> = None;
                if req.include_media {
                    if let Some(ref att_name) = msg.attachment_name {
                        let key = att_name.trim().to_lowercase();
                        if let Some(media_bytes) = parsed.media_files.get(&key) {
                            if !media_bytes.is_empty() && media_bytes.len() <= MAX_ATTACHMENT_BYTES {
                                let orig_name = parsed
                                    .media_original_names
                                    .get(&key)
                                    .cloned()
                                    .unwrap_or_else(|| att_name.clone());
                                let mime = guess_mime_from_filename(&orig_name);
                                let is_img = mime.starts_with("image/");
                                if let Ok(att) = self.add_attachment(AddAttachmentInput {
                                    entity_id: entity_id.clone(),
                                    fact_id: None,
                                    filename: orig_name.clone(),
                                    mime_type: mime.to_string(),
                                    data_base64: base64_encode(media_bytes),
                                    note: Some(format!("WhatsApp · {} {}", date, msg.time)),
                                }) {
                                    attachments_imported += 1;
                                    uploaded_info = Some((att.id, att.filename, is_img));
                                }
                            }
                        }
                    }
                }

                let msg_nodes = build_message_tiptap_nodes(
                    msg,
                    uploaded_info
                        .as_ref()
                        .map(|(id, name, is_img)| (id.as_str(), name.as_str(), *is_img)),
                );
                blocks.extend(msg_nodes);
                self.set_import_mapping(IMPORT_SOURCE, mkey, &entity_id)?;
                existing_keys.insert(mkey.clone());
                messages_imported += 1;
            }

            if blocks.is_empty() {
                blocks.push(json!({ "type": "paragraph" }));
            }
            self.update_entity(UpdateEntityInput {
                id: entity_id.clone(),
                title: None,
                icon: None,
                color: None,
                doc_json: Some(json!({ "type": "doc", "content": blocks })),
                archived: None,
            })?;

            let observed_at = format!("{date}T12:00:00Z");
            if is_new {
                let _ = self.record_fact(RecordFactInput {
                    subject_id: entity_id.clone(),
                    predicate_id: schema.pred_date.id.clone(),
                    value_number: None,
                    value_text: Some(date.clone()),
                    value_bool: None,
                    value_entity_id: None,
                    observed_at: Some(observed_at.clone()),
                    note: None,
                    meta_json: None,
                    supersedes_fact_id: None,
                });
                let _ = self.record_fact(RecordFactInput {
                    subject_id: entity_id.clone(),
                    predicate_id: schema.pred_channel.id.clone(),
                    value_number: None,
                    value_text: Some("WhatsApp".into()),
                    value_bool: None,
                    value_entity_id: None,
                    observed_at: Some(observed_at.clone()),
                    note: None,
                    meta_json: None,
                    supersedes_fact_id: None,
                });
                let _ = self.record_fact(RecordFactInput {
                    subject_id: entity_id.clone(),
                    predicate_id: schema.pred_chat.id.clone(),
                    value_number: None,
                    value_text: Some(chat_name.clone()),
                    value_bool: None,
                    value_entity_id: None,
                    observed_at: Some(observed_at.clone()),
                    note: None,
                    meta_json: None,
                    supersedes_fact_id: None,
                });
                if let Some(ref contact_id) = req
                    .contact_entity_id
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    let _ = self.record_fact(RecordFactInput {
                        subject_id: entity_id.clone(),
                        predicate_id: schema.pred_contact.id.clone(),
                        value_number: None,
                        value_text: None,
                        value_bool: None,
                        value_entity_id: Some((*contact_id).to_string()),
                        observed_at: Some(observed_at.clone()),
                        note: None,
                        meta_json: None,
                        supersedes_fact_id: None,
                    });
                }
                if req.mark_sensitive {
                    let _ = self.record_fact(RecordFactInput {
                        subject_id: entity_id.clone(),
                        predicate_id: schema.pred_sensitive.id.clone(),
                        value_number: None,
                        value_text: None,
                        value_bool: Some(true),
                        value_entity_id: None,
                        observed_at: Some(observed_at.clone()),
                        note: Some("WhatsApp-Import".into()),
                        meta_json: None,
                        supersedes_fact_id: None,
                    });
                }
                days_created += 1;
                created_entity_ids.push(entity_id.clone());
            } else {
                days_updated += 1;
            }

            // Update total message count for this day
            let _ = self.record_fact(RecordFactInput {
                subject_id: entity_id,
                predicate_id: schema.pred_msg_count.id.clone(),
                value_number: Some(day_msgs.len() as f64),
                value_text: None,
                value_bool: None,
                value_entity_id: None,
                observed_at: Some(observed_at),
                note: None,
                meta_json: None,
                supersedes_fact_id: None,
            });
        }

        Ok(WhatsappImportResult {
            chat_name,
            communication_type_id: schema.type_comm_id,
            days_created,
            days_updated,
            messages_imported,
            messages_skipped,
            attachments_imported,
            created_entity_ids,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_german_android_and_ios_whatsapp_exports_with_multiline() {
        let android = "\u{feff}27.12.26, 09:10 - Nachrichten und Anrufe sind Ende-zu-Ende-verschlüsselt.\n\
27.12.26, 09:15 - Sabine: Hallo!\nWie geht es dir?\n\
27.12.26, 09:18 - Ich: Alles super, treffen wir uns um 15 Uhr?\n\
28.12.26, 10:05 - Sabine: IMG-20261228-WA0001.jpg (Datei angehängt)\n";

        let msgs = parse_chat_text(android);
        assert_eq!(msgs.len(), 3);
        assert_eq!(msgs[0].date, "2026-12-27");
        assert_eq!(msgs[0].time, "09:15");
        assert_eq!(msgs[0].sender, "Sabine");
        assert_eq!(msgs[0].text, "Hallo!\nWie geht es dir?");
        assert_eq!(msgs[2].date, "2026-12-28");
        assert_eq!(
            msgs[2].attachment_name.as_deref(),
            Some("IMG-20261228-WA0001.jpg")
        );

        let ios = "[28.12.2026, 14:22:05] Dr. Weber: Befund sieht gut aus!\n\
[28.12.2026, 14:25:10] Dr. Weber: \u{200e}<angehängt: 00000001-PHOTO.jpg>\n";
        let ios_msgs = parse_chat_text(ios);
        assert_eq!(ios_msgs.len(), 2);
        assert_eq!(ios_msgs[0].date, "2026-12-28");
        assert_eq!(ios_msgs[0].time, "14:22");
        assert_eq!(
            ios_msgs[1].attachment_name.as_deref(),
            Some("00000001-PHOTO.jpg")
        );
    }

    #[test]
    fn whatsapp_import_creates_communication_day_entities_deduplicates_and_appears_in_journal_day_query() {
        let db = SeshatDb::open_in_memory().unwrap();
        let t_person = db
            .create_entity(CreateEntityInput {
                kind: EntityKind::Type,
                title: "Person".into(),
                icon: Some("👤".into()),
                color: None,
                type_ids: None,
                doc_json: None,
            })
            .unwrap();
        let sabine = db
            .create_entity(CreateEntityInput {
                kind: EntityKind::Object,
                title: "Sabine".into(),
                icon: Some("👤".into()),
                color: None,
                type_ids: Some(vec![t_person.id.clone()]),
                doc_json: None,
            })
            .unwrap();

        let chat_v1 = "27.12.26, 09:15 - Sabine: Hallo!\n28.12.26, 10:00 - Sabine: Guten Morgen\n";
        let b64_v1 = base64_encode(chat_v1.as_bytes());

        let preview = db
            .preview_whatsapp_export("WhatsApp Chat mit Sabine.txt", &b64_v1, &[t_person.id.clone()])
            .unwrap();
        assert_eq!(preview.chat_name, "Sabine");
        assert_eq!(preview.total_days, 2);
        assert_eq!(preview.matched_contact.as_ref().map(|c| c.id.as_str()), Some(sabine.id.as_str()));

        let res1 = db
            .import_whatsapp_export(ImportWhatsappRequest {
                filename: "WhatsApp Chat mit Sabine.txt".into(),
                data_base64: b64_v1,
                chat_name_override: None,
                contact_entity_id: Some(sabine.id.clone()),
                communication_type_id: None,
                from_date: None,
                to_date: None,
                include_media: true,
                mark_sensitive: true,
            })
            .unwrap();
        assert_eq!(res1.days_created, 2);
        assert_eq!(res1.messages_imported, 2);
        assert_eq!(res1.messages_skipped, 0);

        // Verify Journal day-relation query finds the communication object for 2026-12-28!
        let day_items = db
            .list_day_related_entities("2026-12-28", &[res1.communication_type_id.clone()])
            .unwrap();
        assert_eq!(day_items.len(), 1);
        assert!(day_items[0].title.contains("Sabine"));
        assert!(day_items[0].snippet.contains("Guten Morgen"));
        assert!(db.is_entity_sensitive(&day_items[0].entity_id).unwrap());

        // Incremental re-import with 1 new message on 2026-12-28 -> no duplicates, appends cleanly!
        let chat_v2 = "27.12.26, 09:15 - Sabine: Hallo!\n28.12.26, 10:00 - Sabine: Guten Morgen\n28.12.26, 11:30 - Ich: Bis später!\n";
        let res2 = db
            .import_whatsapp_export(ImportWhatsappRequest {
                filename: "WhatsApp Chat mit Sabine.txt".into(),
                data_base64: base64_encode(chat_v2.as_bytes()),
                chat_name_override: None,
                contact_entity_id: Some(sabine.id.clone()),
                communication_type_id: Some(res1.communication_type_id.clone()),
                from_date: None,
                to_date: None,
                include_media: true,
                mark_sensitive: true,
            })
            .unwrap();
        assert_eq!(res2.days_created, 0);
        assert_eq!(res2.days_updated, 1);
        assert_eq!(res2.messages_imported, 1);
        assert_eq!(res2.messages_skipped, 2);
    }
}
