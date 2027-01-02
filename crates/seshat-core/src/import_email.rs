use chrono::{DateTime, NaiveDate};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value as JsonValue};

use crate::db::{SeshatDb, MAX_ATTACHMENT_BYTES};
use crate::models::{
    AddAttachmentInput, CreateEntityInput, CreatePredicateInput, EntityKind, PredicateDef,
    RecordFactInput, TemporalMode, ValueType,
};
use crate::util::{base64_decode, base64_encode, sha256_hex};
use crate::{CoreError, Result};

const IMPORT_SOURCE: &str = "email";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EmailMatchedContact {
    pub id: String,
    pub title: String,
    pub icon: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EmailAttachmentPreview {
    pub filename: String,
    pub mime_type: String,
    pub size_bytes: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EmailImportPreview {
    pub filename: String,
    pub subject: String,
    pub from_name: String,
    pub from_email: String,
    pub to: String,
    pub date: String,       // YYYY-MM-DD
    pub time: String,       // HH:MM
    pub message_id: String,
    pub snippet: String,
    pub already_imported: bool,
    pub matched_contact: Option<EmailMatchedContact>,
    pub attachments: Vec<EmailAttachmentPreview>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportEmailRequest {
    pub filename: String,
    pub data_base64: String,
    #[serde(default)]
    pub contact_entity_id: Option<String>,
    #[serde(default)]
    pub communication_type_id: Option<String>,
    #[serde(default)]
    pub direction: Option<String>, // "von" | "an"
    #[serde(default = "default_true")]
    pub include_attachments: bool,
    #[serde(default)]
    pub mark_sensitive: bool,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EmailImportResult {
    pub entity_id: String,
    pub title: String,
    pub skipped_duplicate: bool,
    pub attachments_imported: usize,
    pub matched_contact_id: Option<String>,
}

#[derive(Debug, Clone)]
pub struct ParsedEmailAttachment {
    pub filename: String,
    pub mime_type: String,
    pub bytes: Vec<u8>,
}

#[derive(Debug, Clone)]
pub struct ParsedEmail {
    pub subject: String,
    pub from_raw: String,
    pub from_name: String,
    pub from_email: String,
    pub to_raw: String,
    pub cc_raw: String,
    pub date_iso: String, // YYYY-MM-DD
    pub time_hm: String,  // HH:MM
    pub message_id: String,
    pub body_text: String,
    pub attachments: Vec<ParsedEmailAttachment>,
}

// ==================== Pure-Rust RFC 5322 / MIME Parser ====================

fn split_headers_body(raw: &[u8]) -> (&[u8], &[u8]) {
    for i in 0..raw.len() {
        if i + 3 < raw.len() && &raw[i..i + 4] == b"\r\n\r\n" {
            return (&raw[..i], &raw[i + 4..]);
        }
        if i + 1 < raw.len() && &raw[i..i + 2] == b"\n\n" {
            return (&raw[..i], &raw[i + 2..]);
        }
    }
    (raw, &[])
}

fn parse_headers(header_bytes: &[u8]) -> Vec<(String, String)> {
    let text = String::from_utf8_lossy(header_bytes).replace("\r\n", "\n");
    let mut headers: Vec<(String, String)> = Vec::new();
    for line in text.split('\n') {
        if line.starts_with(' ') || line.starts_with('\t') {
            if let Some(last) = headers.last_mut() {
                last.1.push(' ');
                last.1.push_str(line.trim());
            }
        } else if let Some((name, val)) = line.split_once(':') {
            headers.push((name.trim().to_lowercase(), val.trim().to_string()));
        }
    }
    headers
}

fn get_header<'a>(headers: &'a [(String, String)], key: &str) -> Option<&'a str> {
    headers
        .iter()
        .find(|(k, _)| k.eq_ignore_ascii_case(key))
        .map(|(_, v)| v.as_str())
}

fn decode_latin1_or_utf8(bytes: &[u8], charset: &str) -> String {
    let lower = charset.trim().to_lowercase();
    if lower.is_empty() || lower.contains("utf-8") || lower.contains("utf8") || lower == "us-ascii" {
        if let Ok(s) = std::str::from_utf8(bytes) {
            return s.to_string();
        }
    }
    // ISO-8859-1 / Windows-1252 byte-to-char mapping
    bytes
        .iter()
        .map(|&b| match b {
            0x80 => '€',
            0x82 => '‚',
            0x84 => '„',
            0x85 => '…',
            0x91 => '‘',
            0x92 => '’',
            0x93 => '“',
            0x94 => '”',
            0x95 => '•',
            0x96 => '–',
            0x97 => '—',
            _ => b as char,
        })
        .collect()
}

fn decode_quoted_printable_bytes(input: &[u8], underscore_as_space: bool) -> Vec<u8> {
    let mut out = Vec::with_capacity(input.len());
    let mut i = 0;
    while i < input.len() {
        let b = input[i];
        if b == b'=' {
            if i + 2 < input.len() && input[i + 1] == b'\r' && input[i + 2] == b'\n' {
                i += 3;
                continue;
            }
            if i + 1 < input.len() && input[i + 1] == b'\n' {
                i += 2;
                continue;
            }
            if i + 2 < input.len() {
                let h1 = (input[i + 1] as char).to_digit(16);
                let h2 = (input[i + 2] as char).to_digit(16);
                if let (Some(a), Some(b2)) = (h1, h2) {
                    out.push(((a << 4) | b2) as u8);
                    i += 3;
                    continue;
                }
            }
        }
        if underscore_as_space && b == b'_' {
            out.push(b' ');
        } else {
            out.push(b);
        }
        i += 1;
    }
    out
}

/// Decodes RFC 2047 encoded-words such as `=?UTF-8?Q?Rechnung_M=C3=A4rz?=` and `=?UTF-8?B?...?=`.
pub fn decode_rfc2047(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut rest = input;
    while let Some(start) = rest.find("=?") {
        let prefix = &rest[..start];
        // RFC 2047: whitespace solely between adjacent encoded-words is ignored
        if !(out.ends_with('\u{200B}') && prefix.trim().is_empty()) {
            out.push_str(prefix);
        }
        let after_start = &rest[start + 2..];
        let mut parts = after_start.splitn(3, '?');
        let (Some(charset), Some(enc), Some(tail)) = (parts.next(), parts.next(), parts.next()) else {
            out.push_str("=?");
            rest = after_start;
            continue;
        };
        let Some(end_idx) = tail.find("?=") else {
            out.push_str("=?");
            rest = after_start;
            continue;
        };
        let encoded = &tail[..end_idx];
        let decoded_bytes = if enc.eq_ignore_ascii_case("B") {
            base64_decode(encoded).unwrap_or_else(|_| encoded.as_bytes().to_vec())
        } else if enc.eq_ignore_ascii_case("Q") {
            decode_quoted_printable_bytes(encoded.as_bytes(), true)
        } else {
            encoded.as_bytes().to_vec()
        };
        let decoded_str = decode_latin1_or_utf8(&decoded_bytes, charset);
        out.push_str(&decoded_str);
        out.push('\u{200B}'); // sentinel for adjacent encoded-word whitespace removal
        rest = &tail[end_idx + 2..];
    }
    out.push_str(rest);
    out.replace('\u{200B}', "")
}

fn extract_header_param(header_val: &str, param_name: &str) -> Option<String> {
    let lower_target = param_name.to_lowercase();
    for segment in header_val.split(';').skip(1) {
        let seg = segment.trim();
        if let Some((k, v)) = seg.split_once('=') {
            let clean_k = k.trim().trim_end_matches('*').to_lowercase();
            if clean_k == lower_target {
                let unquoted = v.trim().trim_matches('"').trim_matches('\'');
                // Handle RFC 5987 `UTF-8''filename`
                if let Some(idx) = unquoted.find("''") {
                    let pct = &unquoted[idx + 2..];
                    return Some(percent_decode(pct));
                }
                return Some(decode_rfc2047(unquoted));
            }
        }
    }
    None
}

fn percent_decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(a), Some(b)) = (
                (bytes[i + 1] as char).to_digit(16),
                (bytes[i + 2] as char).to_digit(16),
            ) {
                out.push(((a << 4) | b) as u8);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).to_string()
}

fn parse_mailbox(raw: &str) -> (String, String) {
    let decoded = decode_rfc2047(raw).trim().to_string();
    if let (Some(lt), Some(gt)) = (decoded.rfind('<'), decoded.rfind('>')) {
        if lt < gt {
            let email = decoded[lt + 1..gt].trim().to_lowercase();
            let name = decoded[..lt].trim().trim_matches('"').trim_matches('\'').trim().to_string();
            return (name, email);
        }
    }
    if decoded.contains('@') {
        return (String::new(), decoded.to_lowercase());
    }
    (decoded, String::new())
}

fn parse_email_date(raw: Option<&str>) -> (String, String) {
    if let Some(s) = raw.map(str::trim).filter(|v| !v.is_empty()) {
        // Strip trailing parenthesized timezone comments like "(CET)"
        let clean = s.split('(').next().unwrap_or(s).trim();
        if let Ok(dt) = DateTime::parse_from_rfc2822(clean) {
            return (
                dt.format("%Y-%m-%d").to_string(),
                dt.format("%H:%M").to_string(),
            );
        }
        if let Ok(dt) = DateTime::parse_from_rfc3339(clean) {
            return (
                dt.format("%Y-%m-%d").to_string(),
                dt.format("%H:%M").to_string(),
            );
        }
    }
    let now = chrono::Local::now();
    (now.format("%Y-%m-%d").to_string(), now.format("%H:%M").to_string())
}

fn decode_transfer_encoding(body: &[u8], encoding: &str) -> Vec<u8> {
    match encoding.trim().to_lowercase().as_str() {
        "base64" => {
            let compact: String = body
                .iter()
                .filter(|b| !b.is_ascii_whitespace())
                .map(|&b| b as char)
                .collect();
            base64_decode(&compact).unwrap_or_else(|_| body.to_vec())
        }
        "quoted-printable" => decode_quoted_printable_bytes(body, false),
        _ => body.to_vec(),
    }
}

fn strip_html_to_text(html: &str) -> String {
    let mut cleaned = html.replace("\r\n", "\n");
    // Drop <style> and <script> blocks
    for tag in ["style", "script", "head"] {
        let open = format!("<{tag}");
        let close = format!("</{tag}>");
        loop {
            let lower = cleaned.to_lowercase();
            let Some(s) = lower.find(&open) else { break };
            let Some(e_rel) = lower[s..].find(&close) else { break };
            cleaned.replace_range(s..s + e_rel + close.len(), "");
        }
    }
    let mut out = String::with_capacity(cleaned.len());
    let mut in_tag = false;
    let mut tag_buf = String::new();
    for ch in cleaned.chars() {
        if ch == '<' {
            in_tag = true;
            tag_buf.clear();
            continue;
        }
        if in_tag {
            if ch == '>' {
                in_tag = false;
                let t = tag_buf.trim().to_lowercase();
                if t.starts_with("br")
                    || t.starts_with("/p")
                    || t.starts_with("/div")
                    || t.starts_with("/li")
                    || t.starts_with("/tr")
                    || t.starts_with("/h")
                {
                    out.push('\n');
                }
            } else {
                tag_buf.push(ch);
            }
            continue;
        }
        out.push(ch);
    }
    let decoded = out
        .replace("&nbsp;", " ")
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&euro;", "€");
    let mut lines: Vec<String> = Vec::new();
    let mut prev_blank = false;
    for l in decoded.lines() {
        let t = l.trim();
        if t.is_empty() {
            if !lines.is_empty() && !prev_blank {
                lines.push(String::new());
                prev_blank = true;
            }
        } else {
            lines.push(t.to_string());
            prev_blank = false;
        }
    }
    lines.join("\n").trim().to_string()
}

fn split_multipart_parts<'a>(body: &'a [u8], boundary: &str) -> Vec<&'a [u8]> {
    let marker = format!("--{boundary}");
    let marker_bytes = marker.as_bytes();
    let mut positions = Vec::new();
    let mut i = 0;
    while i + marker_bytes.len() <= body.len() {
        if &body[i..i + marker_bytes.len()] == marker_bytes {
            positions.push(i);
            i += marker_bytes.len();
        } else {
            i += 1;
        }
    }
    let mut parts = Vec::new();
    for win in positions.windows(2) {
        let mut start = win[0] + marker_bytes.len();
        if start + 1 < body.len() && &body[start..start + 2] == b"--" {
            break;
        }
        if start + 1 < body.len() && &body[start..start + 2] == b"\r\n" {
            start += 2;
        } else if start < body.len() && body[start] == b'\n' {
            start += 1;
        }
        let mut end = win[1];
        if end >= 2 && &body[end - 2..end] == b"\r\n" {
            end -= 2;
        } else if end >= 1 && body[end - 1] == b'\n' {
            end -= 1;
        }
        if start < end {
            parts.push(&body[start..end]);
        }
    }
    parts
}

fn collect_mime_parts(
    raw_part: &[u8],
    plain_parts: &mut Vec<String>,
    html_parts: &mut Vec<String>,
    attachments: &mut Vec<ParsedEmailAttachment>,
    depth: usize,
) {
    if depth > 8 {
        return;
    }
    let (hdr_bytes, body_bytes) = split_headers_body(raw_part);
    let headers = parse_headers(hdr_bytes);
    let ct_raw = get_header(&headers, "content-type").unwrap_or("text/plain; charset=utf-8");
    let ct_main = ct_raw
        .split(';')
        .next()
        .unwrap_or("text/plain")
        .trim()
        .to_lowercase();
    let cd_raw = get_header(&headers, "content-disposition").unwrap_or("");
    let cte = get_header(&headers, "content-transfer-encoding").unwrap_or("7bit");
    let charset = extract_header_param(ct_raw, "charset").unwrap_or_else(|| "utf-8".into());

    if ct_main.starts_with("multipart/") {
        if let Some(boundary) = extract_header_param(ct_raw, "boundary") {
            for part in split_multipart_parts(body_bytes, &boundary) {
                collect_mime_parts(part, plain_parts, html_parts, attachments, depth + 1);
            }
        }
        return;
    }

    let decoded = decode_transfer_encoding(body_bytes, cte);
    let filename = extract_header_param(cd_raw, "filename")
        .or_else(|| extract_header_param(ct_raw, "name"));
    let is_attachment = cd_raw.to_lowercase().contains("attachment")
        || (filename.is_some() && !ct_main.starts_with("text/"));

    if is_attachment {
        let fname = filename.unwrap_or_else(|| "anhang.bin".to_string());
        if !decoded.is_empty() && decoded.len() <= MAX_ATTACHMENT_BYTES {
            attachments.push(ParsedEmailAttachment {
                filename: fname,
                mime_type: ct_main,
                bytes: decoded,
            });
        }
        return;
    }

    if ct_main == "text/plain" {
        let txt = decode_latin1_or_utf8(&decoded, &charset)
            .replace("\r\n", "\n")
            .trim()
            .to_string();
        if !txt.is_empty() {
            plain_parts.push(txt);
        }
    } else if ct_main == "text/html" {
        let html = decode_latin1_or_utf8(&decoded, &charset);
        let txt = strip_html_to_text(&html);
        if !txt.is_empty() {
            html_parts.push(txt);
        }
    }
}

pub fn parse_eml_bytes(raw: &[u8]) -> Result<ParsedEmail> {
    if raw.is_empty() {
        return Err(CoreError::InvalidInput("Leere .eml-Datei.".into()));
    }
    let (hdr_bytes, _) = split_headers_body(raw);
    let headers = parse_headers(hdr_bytes);
    if headers.is_empty() {
        return Err(CoreError::InvalidInput("Ungültiges E-Mail-Format (keine Header).".into()));
    }

    let subject = get_header(&headers, "subject")
        .map(decode_rfc2047)
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "(Ohne Betreff)".to_string());

    let from_raw = get_header(&headers, "from").map(decode_rfc2047).unwrap_or_default();
    let (from_name, from_email) = parse_mailbox(&from_raw);
    let to_raw = get_header(&headers, "to").map(decode_rfc2047).unwrap_or_default();
    let cc_raw = get_header(&headers, "cc").map(decode_rfc2047).unwrap_or_default();
    let (date_iso, time_hm) = parse_email_date(get_header(&headers, "date"));
    let message_id = get_header(&headers, "message-id")
        .map(|s| s.trim().trim_matches('<').trim_matches('>').to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| format!("sha256:{}", &sha256_hex(raw)[..24]));

    let mut plain_parts = Vec::new();
    let mut html_parts = Vec::new();
    let mut attachments = Vec::new();
    collect_mime_parts(raw, &mut plain_parts, &mut html_parts, &mut attachments, 0);

    let body_text = if !plain_parts.is_empty() {
        plain_parts.join("\n\n")
    } else {
        html_parts.join("\n\n")
    };

    Ok(ParsedEmail {
        subject,
        from_raw,
        from_name,
        from_email,
        to_raw,
        cc_raw,
        date_iso,
        time_hm,
        message_id,
        body_text,
        attachments,
    })
}

fn month_name_de(month: u32) -> &'static str {
    match month {
        1 => "Januar",
        2 => "Februar",
        3 => "März",
        4 => "April",
        5 => "Mai",
        6 => "Juni",
        7 => "Juli",
        8 => "August",
        9 => "September",
        10 => "Oktober",
        11 => "November",
        12 => "Dezember",
        _ => "",
    }
}

fn find_or_create_comm_type(db: &SeshatDb, explicit_id: Option<&str>) -> Result<String> {
    let types = db.list_type_badges()?;
    if let Some(id) = explicit_id.map(str::trim).filter(|s| !s.is_empty()) {
        if types.iter().any(|t| t.id == id) {
            return Ok(id.to_string());
        }
    }
    if let Some(found) = types.iter().find(|t| {
        let lower = t.title.trim().to_lowercase();
        lower == "kommunikation" || lower == "communication"
    }) {
        return Ok(found.id.clone());
    }
    let created = db.create_entity(CreateEntityInput {
        kind: EntityKind::Type,
        title: "Kommunikation".into(),
        icon: Some("💬".into()),
        color: None,
        type_ids: None,
        doc_json: None,
    })?;
    Ok(created.id)
}

fn find_or_create_pred(
    db: &SeshatDb,
    aliases: &[&str],
    title: &str,
    icon: &str,
    value_type: ValueType,
    temporal_mode: TemporalMode,
    type_id: &str,
) -> Result<PredicateDef> {
    let preds = db.list_predicates()?;
    if let Some(found) = preds.into_iter().find(|p| {
        let lower = p.title.trim().to_lowercase();
        aliases.iter().any(|a| lower == *a)
    }) {
        return Ok(found);
    }
    db.create_predicate(CreatePredicateInput {
        title: title.to_string(),
        slug: None,
        icon: Some(icon.to_string()),
        color: None,
        value_type,
        temporal_mode,
        unit: None,
        default_for_type_id: Some(type_id.to_string()),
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
}

fn match_contact_for_email(db: &SeshatDb, email: &str, display_name: &str) -> Option<EmailMatchedContact> {
    let target_email = email.trim().to_lowercase();
    let target_name = display_name.trim();

    // 1. Fast SQL email match via E-Mail predicate facts (avoids N+1 get_entity_detail calls)
    if !target_email.is_empty() {
        let preds = db.list_predicates().ok()?;
        if let Some(ep) = preds.iter().find(|p| {
            let l = p.title.trim().to_lowercase();
            l == "e-mail" || l == "email" || l == "mail"
        }) {
            if let Ok(Some((id, title, icon))) =
                db.find_entity_by_text_fact_contains(&ep.id, &target_email)
            {
                return Some(EmailMatchedContact { id, title, icon });
            }
        }
    }

    // 2. Display name match against entity titles (Unicode case-insensitive)
    if target_name.chars().count() >= 3 {
        if let Ok(Some((id, title, icon))) = db.find_entity_by_title_ci(target_name) {
            return Some(EmailMatchedContact { id, title, icon });
        }
    }
    None
}

fn find_existing_email_entity(db: &SeshatDb, message_id: &str) -> Option<String> {
    let preds = db.list_predicates().ok()?;
    let mid_pred = preds.iter().find(|p| {
        let l = p.title.trim().to_lowercase();
        l == "nachrichten-id" || l == "message-id" || l == "e-mail-id"
    })?;
    db.find_entity_id_by_any_text_fact(&mid_pred.id, message_id)
        .ok()
        .flatten()
}

fn build_email_doc_json(parsed: &ParsedEmail) -> JsonValue {
    let mut meta_lines = vec![
        format!("Von: {}", if parsed.from_raw.is_empty() { "–" } else { &parsed.from_raw }),
        format!("An: {}", if parsed.to_raw.is_empty() { "–" } else { &parsed.to_raw }),
    ];
    if !parsed.cc_raw.is_empty() {
        meta_lines.push(format!("CC: {}", parsed.cc_raw));
    }
    meta_lines.push(format!("Datum: {} {}", parsed.date_iso, parsed.time_hm));

    let mut content: Vec<JsonValue> = vec![json!({
        "type": "blockquote",
        "content": meta_lines.into_iter().map(|line| json!({
            "type": "paragraph",
            "content": [{ "type": "text", "text": line }]
        })).collect::<Vec<_>>()
    })];

    let body = parsed.body_text.trim();
    if body.is_empty() {
        content.push(json!({
            "type": "paragraph",
            "content": [{ "type": "text", "text": "(Kein Textinhalt)" }]
        }));
    } else {
        for para in body.split("\n\n") {
            let trimmed = para.trim();
            if trimmed.is_empty() {
                continue;
            }
            content.push(json!({
                "type": "paragraph",
                "content": [{ "type": "text", "text": trimmed }]
            }));
        }
    }

    json!({
        "type": "doc",
        "content": content
    })
}

fn text_fact(
    subject_id: &str,
    predicate_id: String,
    text: String,
    observed_at: Option<String>,
    note: Option<String>,
) -> RecordFactInput {
    RecordFactInput {
        subject_id: subject_id.to_string(),
        predicate_id,
        value_number: None,
        value_text: Some(text),
        value_bool: None,
        value_entity_id: None,
        observed_at,
        note,
        meta_json: Some(json!({ "source": IMPORT_SOURCE })),
        supersedes_fact_id: None,
    }
}

impl SeshatDb {
    pub fn preview_email_bytes(&self, filename: &str, raw: &[u8]) -> Result<EmailImportPreview> {
        let parsed = parse_eml_bytes(raw)?;
        let already_imported = find_existing_email_entity(self, &parsed.message_id).is_some();
        let matched_contact = match_contact_for_email(self, &parsed.from_email, &parsed.from_name);
        let snippet: String = parsed
            .body_text
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ")
            .chars()
            .take(220)
            .collect();

        Ok(EmailImportPreview {
            filename: filename.to_string(),
            subject: parsed.subject,
            from_name: parsed.from_name,
            from_email: parsed.from_email,
            to: parsed.to_raw,
            date: parsed.date_iso,
            time: parsed.time_hm,
            message_id: parsed.message_id,
            snippet,
            already_imported,
            matched_contact,
            attachments: parsed
                .attachments
                .iter()
                .map(|a| EmailAttachmentPreview {
                    filename: a.filename.clone(),
                    mime_type: a.mime_type.clone(),
                    size_bytes: a.bytes.len(),
                })
                .collect(),
        })
    }

    pub fn import_email_bytes(&self, req: ImportEmailRequest) -> Result<EmailImportResult> {
        let raw = base64_decode(&req.data_base64)
            .map_err(|e| CoreError::InvalidInput(format!("Ungültiges Base64: {e}")))?;
        self.import_email_raw_bytes(&raw, &req)
    }

    pub fn import_email_raw_bytes(
        &self,
        raw: &[u8],
        req: &ImportEmailRequest,
    ) -> Result<EmailImportResult> {
        let parsed = parse_eml_bytes(raw)?;
        if let Some(existing_id) = find_existing_email_entity(self, &parsed.message_id) {
            return Ok(EmailImportResult {
                entity_id: existing_id,
                title: parsed.subject,
                skipped_duplicate: true,
                attachments_imported: 0,
                matched_contact_id: None,
            });
        }

        let comm_type_id = find_or_create_comm_type(self, req.communication_type_id.as_deref())?;
        let pred_date = find_or_create_pred(
            self,
            &["datum", "date"],
            "Datum",
            "📅",
            ValueType::Date,
            TemporalMode::Fixed,
            &comm_type_id,
        )?;
        let pred_year = find_or_create_pred(
            self,
            &["jahr", "year"],
            "Jahr",
            "📅",
            ValueType::Text,
            TemporalMode::Snapshot,
            &comm_type_id,
        )?;
        let pred_month = find_or_create_pred(
            self,
            &["monat", "month"],
            "Monat",
            "📅",
            ValueType::Text,
            TemporalMode::Snapshot,
            &comm_type_id,
        )?;
        let pred_time = find_or_create_pred(
            self,
            &["uhrzeit", "time"],
            "Uhrzeit",
            "🕒",
            ValueType::Time,
            TemporalMode::Snapshot,
            &comm_type_id,
        )?;
        let pred_dir = find_or_create_pred(
            self,
            &["richtung", "direction"],
            "Richtung",
            "⇄",
            ValueType::Text,
            TemporalMode::Snapshot,
            &comm_type_id,
        )?;
        let pred_contact = find_or_create_pred(
            self,
            &["kontakt", "contact"],
            "Kontakt",
            "👤",
            ValueType::EntityRef,
            TemporalMode::Snapshot,
            &comm_type_id,
        )?;
        let pred_channel = find_or_create_pred(
            self,
            &["kanal", "channel"],
            "Kanal",
            "✉️",
            ValueType::Text,
            TemporalMode::Snapshot,
            &comm_type_id,
        )?;
        let pred_msg_id = find_or_create_pred(
            self,
            &["nachrichten-id", "message-id", "e-mail-id"],
            "Nachrichten-ID",
            "🔖",
            ValueType::Text,
            TemporalMode::Snapshot,
            &comm_type_id,
        )?;

        let title = format!("{} · {}", parsed.date_iso, parsed.subject)
            .chars()
            .take(160)
            .collect::<String>();

        let entity = self.create_entity(CreateEntityInput {
            kind: EntityKind::Object,
            title: title.clone(),
            icon: Some("✉️".into()),
            color: None,
            type_ids: Some(vec![comm_type_id]),
            doc_json: Some(build_email_doc_json(&parsed)),
        })?;

        let valid_from = Some(format!("{}T{}:00Z", parsed.date_iso, parsed.time_hm));
        let _ = self.record_fact(text_fact(
            &entity.id,
            pred_date.id,
            parsed.date_iso.clone(),
            valid_from.clone(),
            None,
        ));

        if let Ok(nd) = NaiveDate::parse_from_str(&parsed.date_iso, "%Y-%m-%d") {
            let _ = self.record_fact(text_fact(
                &entity.id,
                pred_year.id,
                nd.format("%Y").to_string(),
                valid_from.clone(),
                None,
            ));
            let month_idx = nd.format("%m").to_string().parse::<u32>().unwrap_or(1);
            let _ = self.record_fact(text_fact(
                &entity.id,
                pred_month.id,
                month_name_de(month_idx).to_string(),
                valid_from.clone(),
                None,
            ));
        }

        let _ = self.record_fact(text_fact(
            &entity.id,
            pred_time.id,
            parsed.time_hm.clone(),
            valid_from.clone(),
            None,
        ));

        let dir_val = req
            .direction
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("von");
        let _ = self.record_fact(text_fact(
            &entity.id,
            pred_dir.id,
            dir_val.to_string(),
            valid_from.clone(),
            None,
        ));

        let _ = self.record_fact(text_fact(
            &entity.id,
            pred_channel.id,
            "E-Mail".to_string(),
            valid_from.clone(),
            None,
        ));

        let _ = self.record_fact(text_fact(
            &entity.id,
            pred_msg_id.id,
            parsed.message_id.clone(),
            valid_from.clone(),
            None,
        ));

        let matched_contact_id = req
            .contact_entity_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .or_else(|| {
                match_contact_for_email(self, &parsed.from_email, &parsed.from_name)
                    .map(|c| c.id)
            });

        if let Some(cid) = &matched_contact_id {
            let _ = self.record_fact(RecordFactInput {
                subject_id: entity.id.clone(),
                predicate_id: pred_contact.id,
                value_number: None,
                value_text: None,
                value_bool: None,
                value_entity_id: Some(cid.clone()),
                observed_at: valid_from.clone(),
                note: Some(parsed.from_raw.clone()),
                meta_json: Some(json!({ "source": IMPORT_SOURCE })),
                supersedes_fact_id: None,
            });
        }

        if req.mark_sensitive {
            if let Ok(preds) = self.list_predicates() {
                if let Some(sp) = preds.into_iter().find(|p| {
                    p.id == "pred_sensitive" || p.title.trim().to_lowercase() == "sensible daten"
                }) {
                    let _ = self.record_fact(RecordFactInput {
                        subject_id: entity.id.clone(),
                        predicate_id: sp.id,
                        value_number: None,
                        value_text: None,
                        value_bool: Some(true),
                        value_entity_id: None,
                        observed_at: valid_from,
                        note: None,
                        meta_json: Some(json!({ "source": IMPORT_SOURCE })),
                        supersedes_fact_id: None,
                    });
                }
            }
        }

        let mut attachments_imported = 0usize;
        if req.include_attachments {
            for att in &parsed.attachments {
                let b64 = base64_encode(&att.bytes);
                if self
                    .add_attachment(AddAttachmentInput {
                        entity_id: entity.id.clone(),
                        fact_id: None,
                        filename: att.filename.clone(),
                        mime_type: att.mime_type.clone(),
                        data_base64: b64,
                        note: Some("E-Mail-Anhang".into()),
                    })
                    .is_ok()
                {
                    attachments_imported += 1;
                }
            }
        }

        Ok(EmailImportResult {
            entity_id: entity.id,
            title,
            skipped_duplicate: false,
            attachments_imported,
            matched_contact_id,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SAMPLE_EML: &str = concat!(
        "From: =?UTF-8?Q?Dr._M=C3=BCller?= <mueller@example.org>\r\n",
        "To: user@example.com\r\n",
        "Subject: =?UTF-8?B?UmVjaG51bmcgTcOkcnogMjAyNg==?=\r\n",
        "Date: Mon, 28 Dec 2026 14:35:00 +0100\r\n",
        "Message-ID: <msg-42@example.org>\r\n",
        "MIME-Version: 1.0\r\n",
        "Content-Type: multipart/mixed; boundary=\"BOUND123\"\r\n",
        "\r\n",
        "--BOUND123\r\n",
        "Content-Type: text/plain; charset=UTF-8\r\n",
        "Content-Transfer-Encoding: quoted-printable\r\n",
        "\r\n",
        "Hallo,\r\n\r\nanbei die Rechnung =C3=BCber 49,90 EUR.\r\n",
        "--BOUND123\r\n",
        "Content-Type: application/pdf; name=\"rechnung.pdf\"\r\n",
        "Content-Disposition: attachment; filename=\"rechnung.pdf\"\r\n",
        "Content-Transfer-Encoding: base64\r\n",
        "\r\n",
        "JVBERi0xLjQK\r\n",
        "--BOUND123--\r\n"
    );

    #[test]
    fn parses_multipart_eml_with_rfc2047_and_attachment() {
        let parsed = parse_eml_bytes(SAMPLE_EML.as_bytes()).unwrap();
        assert_eq!(parsed.subject, "Rechnung März 2026");
        assert_eq!(parsed.from_name, "Dr. Müller");
        assert_eq!(parsed.from_email, "mueller@example.org");
        assert_eq!(parsed.date_iso, "2026-12-28");
        assert_eq!(parsed.time_hm, "14:35");
        assert_eq!(parsed.message_id, "msg-42@example.org");
        assert!(parsed.body_text.contains("über 49,90 EUR"));
        assert_eq!(parsed.attachments.len(), 1);
        assert_eq!(parsed.attachments[0].filename, "rechnung.pdf");
        assert_eq!(parsed.attachments[0].bytes, b"%PDF-1.4\n");
    }

    #[test]
    fn imports_eml_and_deduplicates_by_message_id() {
        let db = SeshatDb::open_in_memory().unwrap();
        let req = ImportEmailRequest {
            filename: "rechnung.eml".into(),
            data_base64: base64_encode(SAMPLE_EML.as_bytes()),
            contact_entity_id: None,
            communication_type_id: None,
            direction: None,
            include_attachments: true,
            mark_sensitive: false,
        };
        let first = db.import_email_bytes(req.clone()).unwrap();
        assert!(!first.skipped_duplicate);
        assert_eq!(first.attachments_imported, 1);

        let second = db.import_email_bytes(req).unwrap();
        assert!(second.skipped_duplicate);
        assert_eq!(second.entity_id, first.entity_id);
    }

    #[test]
    fn matches_contacts_by_email_fact_and_unicode_title() {
        let db = SeshatDb::open_in_memory().unwrap();
        let email_pred = db
            .create_predicate(CreatePredicateInput {
                title: "E-Mail".into(),
                slug: None,
                icon: None,
                color: None,
                value_type: ValueType::Text,
                temporal_mode: TemporalMode::Snapshot,
                unit: None,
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
        let contact = db
            .create_entity(CreateEntityInput {
                kind: EntityKind::Object,
                title: "Praxis Dr. Müller".into(),
                icon: Some("👤".into()),
                color: None,
                type_ids: None,
                doc_json: None,
            })
            .unwrap();
        db.record_fact(text_fact(
            &contact.id,
            email_pred.id,
            "Mueller@Example.ORG".into(),
            None,
            None,
        ))
        .unwrap();

        let by_email = match_contact_for_email(&db, "mueller@example.org", "Unbekannt").unwrap();
        assert_eq!(by_email.id, contact.id);

        let by_title = match_contact_for_email(&db, "other@example.org", "praxis dr. müller").unwrap();
        assert_eq!(by_title.id, contact.id);

        assert!(match_contact_for_email(&db, "nobody@example.org", "Niemand").is_none());
    }
}
