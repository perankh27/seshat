use std::collections::{HashMap, HashSet};
use std::fs::File;
use std::io::{BufWriter, Read, Write};
use std::path::Path;

use chrono::{Datelike, Timelike, Utc};
use flate2::read::DeflateDecoder;
use flate2::write::DeflateEncoder;
use flate2::{Compression, Crc};
use rusqlite::{params, OptionalExtension};
use serde_json::{json, Value as JsonValue};

use crate::db::{encode_select_options_json, SeshatDb};
use crate::models::{
    Entity, EntityKind, EntityRefBadge, Fact, PredicateDef, TimelineFilter, ValueType,
    ZipExportResult, ZipRestorePreview, ZipRestoreResult,
};
use crate::sync::SyncOpPayload;
use crate::util::{base64_encode, render_doc_markdown, sha256_hex};
use crate::{CoreError, Result};

impl SeshatDb {
    /// Exports the full workspace (entities, types, predicates, active facts, attachment metadata) as pretty JSON.
    pub fn export_workspace_json(&self) -> Result<String> {
        let overview = self.workspace_overview()?;
        let active_entities = self.list_all_entities_full(false)?;
        let archived_entities = self.list_all_entities_full(true)?;
        let facts = self.list_timeline_filtered(TimelineFilter {
            entity_id: None,
            predicate_id: None,
            from: None,
            to: None,
            query: None,
            limit: Some(100_000),
        })?;
        let attachments = self.list_all_attachments_meta()?;
        let entity_type_pairs: Vec<JsonValue> = self
            .list_all_entity_type_pairs()?
            .into_iter()
            .map(|(entity_id, type_id)| json!({ "entityId": entity_id, "typeId": type_id }))
            .collect();

        let payload = json!({
            "format": "seshat-export-v1",
            "exportedAt": Utc::now().to_rfc3339(),
            "deviceId": self.device_id()?,
            "types": overview.types,
            "archivedTypes": overview.archived_types,
            "predicates": overview.predicates,
            "archivedPredicates": overview.archived_predicates,
            "entities": active_entities,
            "archivedEntities": archived_entities,
            "entityTypes": entity_type_pairs,
            "facts": facts,
            "attachments": attachments,
        });
        Ok(serde_json::to_string_pretty(&payload)?)
    }

    /// Exports a single entity (properties, notes, backlinks, attachments, fact log) as clean Markdown.
    pub fn export_entity_markdown(&self, entity_id: &str) -> Result<String> {
        let detail = self.get_entity_detail(entity_id)?;
        let mut md = String::new();
        md.push_str(&format!("# {} {}\n\n", detail.entity.icon, detail.entity.title));

        if !detail.types.is_empty() {
            let badges: Vec<String> = detail
                .types
                .iter()
                .map(|t| format!("{} {}", t.icon, t.title))
                .collect();
            md.push_str(&format!("**Typen:** {}\n\n", badges.join(", ")));
        }

        if detail.entity.archived {
            md.push_str("> Status: Archiviert\n\n");
        }

        if !detail.properties.is_empty() {
            md.push_str("## Eigenschaften & Messwerte\n\n");
            md.push_str("| Eigenschaft | Aktueller Wert | Modus | Einträge |\n");
            md.push_str("| --- | --- | --- | ---: |\n");
            for prop in &detail.properties {
                let latest = prop
                    .latest_fact
                    .as_ref()
                    .map(|f| format_fact_plain(f, &prop.predicate))
                    .unwrap_or_else(|| "—".into());
                md.push_str(&format!(
                    "| {} {} | {} | {} | {} |\n",
                    prop.predicate.icon,
                    escape_md_cell(&prop.predicate.title),
                    escape_md_cell(&latest),
                    prop.predicate.temporal_mode.as_str(),
                    prop.total_count
                ));
            }
            md.push('\n');
        }

        let doc_md = render_doc_markdown(&detail.entity.doc_json);
        if !doc_md.is_empty() {
            md.push_str("## Notizen\n\n");
            md.push_str(&doc_md);
            md.push_str("\n\n");
        }

        if !detail.outgoing_links.is_empty() || !detail.backlinks.is_empty() {
            md.push_str("## Verknüpfungen\n\n");
            if !detail.outgoing_links.is_empty() {
                let links: Vec<String> = detail
                    .outgoing_links
                    .iter()
                    .map(|e| format!("[[{}]]", e.title))
                    .collect();
                md.push_str(&format!("- **Verweist auf:** {}\n", links.join(", ")));
            }
            for bl in &detail.backlinks {
                md.push_str(&format!(
                    "- **Backlink von {} {}:** {}\n",
                    bl.source_entity.icon, bl.source_entity.title, bl.snippet
                ));
            }
            md.push('\n');
        }

        if !detail.attachments.is_empty() {
            md.push_str("## Anhänge\n\n");
            for att in &detail.attachments {
                md.push_str(&format!(
                    "- `{}` ({}, {} Bytes){}\n",
                    att.filename,
                    att.mime_type,
                    att.size_bytes,
                    att.note
                        .as_ref()
                        .map(|n| format!(" — {n}"))
                        .unwrap_or_default()
                ));
            }
            md.push('\n');
        }

        if !detail.recent_events.is_empty() {
            md.push_str("## Protokollierte Facts\n\n");
            md.push_str("| Beobachtet | Eigenschaft | Wert | Notiz |\n");
            md.push_str("| --- | --- | --- | --- |\n");
            for entry in &detail.recent_events {
                let val = if let Some(ref ve) = entry.value_entity {
                    format!("{} {}", ve.icon, ve.title)
                } else {
                    format_fact_plain(&entry.fact, &entry.predicate)
                };
                md.push_str(&format!(
                    "| {} | {} {} | {} | {} |\n",
                    escape_md_cell(&entry.fact.observed_at),
                    entry.predicate.icon,
                    escape_md_cell(&entry.predicate.title),
                    escape_md_cell(&val),
                    escape_md_cell(entry.fact.note.as_deref().unwrap_or("")),
                ));
            }
            md.push('\n');
        }

        Ok(md)
    }

    /// Exports active facts (optionally filtered by entity and/or predicate) as RFC 4180 CSV.
    pub fn export_facts_csv(
        &self,
        entity_id: Option<&str>,
        predicate_id: Option<&str>,
    ) -> Result<String> {
        let entries = self.list_timeline_filtered(TimelineFilter {
            entity_id: entity_id.map(str::to_string),
            predicate_id: predicate_id.map(str::to_string),
            from: None,
            to: None,
            query: None,
            limit: Some(100_000),
        })?;

        let mut csv = String::from(
            "observed_at,recorded_at,subject,predicate,slug,value,unit,note\n",
        );
        for entry in entries {
            let value = if let Some(ref ve) = entry.value_entity {
                ve.title.clone()
            } else if let Some(n) = entry.fact.value_number {
                n.to_string()
            } else if let Some(b) = entry.fact.value_bool {
                if b { "true".into() } else { "false".into() }
            } else {
                entry.fact.value_text.clone().unwrap_or_default()
            };

            let cols = [
                entry.fact.observed_at,
                entry.fact.recorded_at,
                entry.subject.title,
                entry.predicate.title,
                entry.predicate.slug,
                value,
                entry.predicate.unit.unwrap_or_default(),
                entry.fact.note.unwrap_or_default(),
            ];
            let line: Vec<String> = cols.iter().map(|c| escape_csv(c)).collect();
            csv.push_str(&line.join(","));
            csv.push('\n');
        }
        Ok(csv)
    }
}

fn format_fact_plain(fact: &Fact, pred: &PredicateDef) -> String {
    if let Some(n) = fact.value_number {
        if let Some(ref unit) = pred.unit {
            return format!("{n} {unit}");
        }
        return n.to_string();
    }
    if let Some(b) = fact.value_bool {
        return if b { "Ja".into() } else { "Nein".into() };
    }
    if let Some(ref t) = fact.value_text {
        return t.clone();
    }
    if pred.value_type == ValueType::EntityRef {
        return fact.value_entity_id.clone().unwrap_or_else(|| "—".into());
    }
    "—".into()
}

fn escape_md_cell(s: &str) -> String {
    s.replace('|', "\\|").replace('\n', " ")
}

fn escape_csv(s: &str) -> String {
    if s.contains(',') || s.contains('"') || s.contains('\n') || s.contains('\r') {
        format!("\"{}\"", s.replace('"', "\"\""))
    } else {
        s.to_string()
    }
}

pub fn entity_kind_label(kind: EntityKind) -> &'static str {
    kind.as_str()
}

// ==================== Full ZIP Backup (Workspace JSON + All Binary Attachments) ====================

struct ZipCentralEntry {
    name_bytes: Vec<u8>,
    method: u16,
    crc32: u32,
    comp_size: u32,
    uncomp_size: u32,
    local_offset: u32,
    dos_time: u16,
    dos_date: u16,
}

struct SimpleZipWriter<W: Write> {
    inner: W,
    written: u64,
    entries: Vec<ZipCentralEntry>,
    dos_time: u16,
    dos_date: u16,
}

impl<W: Write> SimpleZipWriter<W> {
    fn new(inner: W) -> Self {
        let now = Utc::now();
        let year = now.year().clamp(1980, 2107) as u16;
        let dos_date = ((year - 1980) << 9) | ((now.month() as u16) << 5) | (now.day() as u16);
        let dos_time =
            ((now.hour() as u16) << 11) | ((now.minute() as u16) << 5) | ((now.second() as u16) / 2);
        Self {
            inner,
            written: 0,
            entries: Vec::new(),
            dos_time,
            dos_date,
        }
    }

    fn write_all_counted(&mut self, data: &[u8]) -> Result<()> {
        self.inner.write_all(data)?;
        self.written += data.len() as u64;
        Ok(())
    }

    fn add_entry(&mut self, name: &str, data: &[u8], compress: bool) -> Result<()> {
        let local_offset = u32::try_from(self.written).map_err(|_| {
            CoreError::InvalidInput("ZIP-Archiv überschreitet das 4-GB-Limit.".into())
        })?;
        let uncomp_size = u32::try_from(data.len()).map_err(|_| {
            CoreError::InvalidInput(format!("Datei '{name}' überschreitet das 4-GB-Limit."))
        })?;

        let mut crc = Crc::new();
        crc.update(data);
        let crc32 = crc.sum();

        let (method, payload_owned): (u16, Option<Vec<u8>>) = if compress && !data.is_empty() {
            let mut enc = DeflateEncoder::new(Vec::new(), Compression::default());
            enc.write_all(data)?;
            let deflated = enc.finish()?;
            if deflated.len() < data.len() {
                (8u16, Some(deflated))
            } else {
                (0u16, None)
            }
        } else {
            (0u16, None)
        };

        let body: &[u8] = payload_owned.as_deref().unwrap_or(data);
        let comp_size = u32::try_from(body.len()).map_err(|_| {
            CoreError::InvalidInput(format!("Komprimierte Datei '{name}' überschreitet 4 GB."))
        })?;
        let name_bytes = name.as_bytes().to_vec();
        let name_len = u16::try_from(name_bytes.len())
            .map_err(|_| CoreError::InvalidInput("Dateiname zu lang für ZIP.".into()))?;

        // Local file header (PK\x03\x04) with UTF-8 flag (bit 11 = 0x0800)
        let mut header = Vec::with_capacity(30 + name_bytes.len());
        header.extend_from_slice(&0x0403_4b50u32.to_le_bytes());
        header.extend_from_slice(&20u16.to_le_bytes()); // version needed: 2.0
        header.extend_from_slice(&0x0800u16.to_le_bytes()); // general purpose bit flag: UTF-8
        header.extend_from_slice(&method.to_le_bytes());
        header.extend_from_slice(&self.dos_time.to_le_bytes());
        header.extend_from_slice(&self.dos_date.to_le_bytes());
        header.extend_from_slice(&crc32.to_le_bytes());
        header.extend_from_slice(&comp_size.to_le_bytes());
        header.extend_from_slice(&uncomp_size.to_le_bytes());
        header.extend_from_slice(&name_len.to_le_bytes());
        header.extend_from_slice(&0u16.to_le_bytes()); // extra len
        header.extend_from_slice(&name_bytes);

        self.write_all_counted(&header)?;
        self.write_all_counted(body)?;

        self.entries.push(ZipCentralEntry {
            name_bytes,
            method,
            crc32,
            comp_size,
            uncomp_size,
            local_offset,
            dos_time: self.dos_time,
            dos_date: self.dos_date,
        });
        Ok(())
    }

    fn finish(mut self) -> Result<u64> {
        let cd_offset = u32::try_from(self.written).map_err(|_| {
            CoreError::InvalidInput("ZIP-Archiv überschreitet das 4-GB-Limit.".into())
        })?;
        let cd_start = self.written;

        for e in std::mem::take(&mut self.entries) {
            let name_len = e.name_bytes.len() as u16;
            let mut cd = Vec::with_capacity(46 + e.name_bytes.len());
            cd.extend_from_slice(&0x0201_4b50u32.to_le_bytes());
            cd.extend_from_slice(&20u16.to_le_bytes()); // version made by
            cd.extend_from_slice(&20u16.to_le_bytes()); // version needed
            cd.extend_from_slice(&0x0800u16.to_le_bytes()); // UTF-8 flag
            cd.extend_from_slice(&e.method.to_le_bytes());
            cd.extend_from_slice(&e.dos_time.to_le_bytes());
            cd.extend_from_slice(&e.dos_date.to_le_bytes());
            cd.extend_from_slice(&e.crc32.to_le_bytes());
            cd.extend_from_slice(&e.comp_size.to_le_bytes());
            cd.extend_from_slice(&e.uncomp_size.to_le_bytes());
            cd.extend_from_slice(&name_len.to_le_bytes());
            cd.extend_from_slice(&0u16.to_le_bytes()); // extra len
            cd.extend_from_slice(&0u16.to_le_bytes()); // comment len
            cd.extend_from_slice(&0u16.to_le_bytes()); // disk number
            cd.extend_from_slice(&0u16.to_le_bytes()); // internal attrs
            cd.extend_from_slice(&0u32.to_le_bytes()); // external attrs
            cd.extend_from_slice(&e.local_offset.to_le_bytes());
            cd.extend_from_slice(&e.name_bytes);
            self.write_all_counted(&cd)?;
            self.entries.push(e);
        }

        let cd_size = u32::try_from(self.written - cd_start).map_err(|_| {
            CoreError::InvalidInput("ZIP Central Directory überschreitet 4 GB.".into())
        })?;
        let entry_count = u16::try_from(self.entries.len()).map_err(|_| {
            CoreError::InvalidInput("Zu viele Dateien für Standard-ZIP (> 65535).".into())
        })?;

        let mut eocd = Vec::with_capacity(22);
        eocd.extend_from_slice(&0x0605_4b50u32.to_le_bytes());
        eocd.extend_from_slice(&0u16.to_le_bytes()); // disk
        eocd.extend_from_slice(&0u16.to_le_bytes()); // cd start disk
        eocd.extend_from_slice(&entry_count.to_le_bytes());
        eocd.extend_from_slice(&entry_count.to_le_bytes());
        eocd.extend_from_slice(&cd_size.to_le_bytes());
        eocd.extend_from_slice(&cd_offset.to_le_bytes());
        eocd.extend_from_slice(&0u16.to_le_bytes()); // comment len
        self.write_all_counted(&eocd)?;
        self.inner.flush()?;
        Ok(self.written)
    }
}

fn sanitize_zip_filename(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .map(|c| match c {
            '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' | '\0' => '_',
            c if c.is_control() => '_',
            c => c,
        })
        .collect();
    let trimmed = cleaned.trim().trim_matches('.');
    if trimmed.is_empty() {
        "file.bin".into()
    } else {
        trimmed.chars().take(120).collect()
    }
}

fn should_compress_attachment(mime_type: &str, filename: &str) -> bool {
    let m = mime_type.to_ascii_lowercase();
    if m.starts_with("text/")
        || m.contains("json")
        || m.contains("xml")
        || m.contains("svg")
        || m.contains("csv")
    {
        return true;
    }
    let f = filename.to_ascii_lowercase();
    !(f.ends_with(".jpg")
        || f.ends_with(".jpeg")
        || f.ends_with(".png")
        || f.ends_with(".webp")
        || f.ends_with(".gif")
        || f.ends_with(".heic")
        || f.ends_with(".heif")
        || f.ends_with(".avif")
        || f.ends_with(".pdf")
        || f.ends_with(".zip")
        || f.ends_with(".gz")
        || f.ends_with(".mp4")
        || f.ends_with(".mp3")
        || f.ends_with(".m4a"))
}

impl SeshatDb {
    /// Streams a complete backup ZIP archive containing `workspace.json`, `README.txt`,
    /// and every active binary attachment under `attachments/<id>_<filename>`.
    pub fn export_workspace_zip_to_writer<W: Write>(&self, writer: W) -> Result<ZipExportResult> {
        let overview = self.workspace_overview()?;
        let active_entities = self.list_all_entities_full(false)?;
        let archived_entities = self.list_all_entities_full(true)?;
        let facts = self.list_timeline_filtered(TimelineFilter {
            entity_id: None,
            predicate_id: None,
            from: None,
            to: None,
            query: None,
            limit: Some(100_000),
        })?;
        let attachments_meta = self.list_all_attachments_meta()?;
        let exported_at = Utc::now().to_rfc3339();

        let attachments_manifest: Vec<serde_json::Value> = attachments_meta
            .iter()
            .map(|att| {
                let zip_path = format!("attachments/{}_{}", att.id, sanitize_zip_filename(&att.filename));
                json!({
                    "id": att.id,
                    "entityId": att.entity_id,
                    "factId": att.fact_id,
                    "filename": att.filename,
                    "mimeType": att.mime_type,
                    "sizeBytes": att.size_bytes,
                    "sha256": att.sha256,
                    "note": att.note,
                    "extractedText": att.extracted_text,
                    "createdAt": att.created_at,
                    "zipPath": zip_path,
                })
            })
            .collect();
        let entity_type_pairs: Vec<JsonValue> = self
            .list_all_entity_type_pairs()?
            .into_iter()
            .map(|(entity_id, type_id)| json!({ "entityId": entity_id, "typeId": type_id }))
            .collect();

        let payload = json!({
            "format": "seshat-full-backup-v1",
            "exportedAt": exported_at,
            "deviceId": self.device_id()?,
            "types": overview.types,
            "archivedTypes": overview.archived_types,
            "predicates": overview.predicates,
            "archivedPredicates": overview.archived_predicates,
            "entities": active_entities,
            "archivedEntities": archived_entities,
            "entityTypes": entity_type_pairs,
            "facts": facts,
            "attachments": attachments_manifest,
        });
        let workspace_json_bytes = serde_json::to_vec_pretty(&payload)?;

        let mut zip = SimpleZipWriter::new(writer);
        zip.add_entry("workspace.json", &workspace_json_bytes, true)?;

        let mut attachment_count = 0usize;
        let mut attachment_bytes = 0u64;
        for att in &attachments_meta {
            let Ok((_meta, bytes)) = self.get_attachment_bytes(&att.id) else {
                continue;
            };
            let zip_path = format!("attachments/{}_{}", att.id, sanitize_zip_filename(&att.filename));
            let compress = should_compress_attachment(&att.mime_type, &att.filename);
            zip.add_entry(&zip_path, &bytes, compress)?;
            attachment_count += 1;
            attachment_bytes += bytes.len() as u64;
        }

        let readme = format!(
            "Seshat Vollbackup (seshat-full-backup-v1)\n\
             Exportiert am: {exported_at}\n\
             Aktive Objekte: {}\n\
             Archivierte Objekte: {}\n\
             Facts: {}\n\
             Anhänge / Bilder: {} ({:.2} MB)\n\n\
             Inhalt:\n\
             - workspace.json : Alle Typen, Eigenschaften, Objekte (TipTap-Notizen), Facts & Anhang-Metadaten (inkl. zipPath)\n\
             - attachments/   : Alle originalen Bilder und Dateianhänge\n",
            active_entities.len(),
            archived_entities.len(),
            facts.len(),
            attachment_count,
            attachment_bytes as f64 / 1_048_576.0,
        );
        zip.add_entry("README.txt", readme.as_bytes(), true)?;

        let size_bytes = zip.finish()?;
        Ok(ZipExportResult {
            path: String::new(),
            size_bytes,
            entity_count: active_entities.len(),
            archived_entity_count: archived_entities.len(),
            fact_count: facts.len(),
            attachment_count,
            attachment_bytes,
        })
    }

    /// Writes a complete backup ZIP archive directly to `path` via an atomic temporary file.
    pub fn export_workspace_zip_to_path(&self, path: &Path) -> Result<ZipExportResult> {
        if let Some(parent) = path.parent() {
            if !parent.as_os_str().is_empty() {
                std::fs::create_dir_all(parent)?;
            }
        }
        let tmp_name = format!(
            ".{}.tmp-{}",
            path.file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("seshat-backup.zip"),
            std::process::id()
        );
        let tmp_path = path.with_file_name(tmp_name);
        let res = (|| {
            let file = File::create(&tmp_path)?;
            let writer = BufWriter::with_capacity(256 * 1024, file);
            self.export_workspace_zip_to_writer(writer)
        })();
        match res {
            Ok(mut summary) => {
                std::fs::rename(&tmp_path, path)?;
                summary.path = path.to_string_lossy().to_string();
                Ok(summary)
            }
            Err(err) => {
                let _ = std::fs::remove_file(&tmp_path);
                Err(err)
            }
        }
    }
}

// ==================== 1-Click ZIP / JSON Backup Restore ====================

fn read_backup_zip_entries(bytes: &[u8]) -> Result<HashMap<String, Vec<u8>>> {
    if bytes.len() < 22 || &bytes[0..4] != b"PK\x03\x04" {
        return Err(CoreError::InvalidInput(
            "Ungültige ZIP-Datei (kein PK-Header).".into(),
        ));
    }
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

    let mut map = HashMap::new();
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
        map.insert(name, data);
    }
    Ok(map)
}

struct ParsedBackup {
    format: String,
    exported_at: Option<String>,
    types: Vec<(EntityRefBadge, bool)>, // (badge, archived)
    predicates: Vec<(PredicateDef, bool)>,
    entities: Vec<Entity>,
    entity_types: Vec<(String, String)>,
    facts: Vec<Fact>,
    attachments: Vec<BackupAttachmentEntry>,
    binary_files: HashMap<String, Vec<u8>>,
}

struct BackupAttachmentEntry {
    id: String,
    entity_id: String,
    fact_id: Option<String>,
    filename: String,
    mime_type: String,
    note: Option<String>,
    extracted_text: Option<String>,
    created_at: String,
    zip_path: Option<String>,
}

fn parse_backup_bytes(bytes: &[u8]) -> Result<ParsedBackup> {
    let (json_bytes, binary_files) = if bytes.len() >= 4 && &bytes[0..4] == b"PK\x03\x04" {
        let mut entries = read_backup_zip_entries(bytes)?;
        let ws = entries
            .remove("workspace.json")
            .or_else(|| {
                let key = entries
                    .keys()
                    .find(|k| k.ends_with("/workspace.json") || k.as_str() == "workspace.json")
                    .cloned();
                key.and_then(|k| entries.remove(&k))
            })
            .ok_or_else(|| {
                CoreError::InvalidInput(
                    "In diesem ZIP-Archiv wurde keine workspace.json gefunden.".into(),
                )
            })?;
        (ws, entries)
    } else {
        (bytes.to_vec(), HashMap::new())
    };

    let root: JsonValue = serde_json::from_slice(&json_bytes).map_err(|e| {
        CoreError::InvalidInput(format!("workspace.json ist kein gültiges JSON: {e}"))
    })?;
    let format = root
        .get("format")
        .and_then(JsonValue::as_str)
        .unwrap_or("unknown")
        .to_string();
    if !format.starts_with("seshat-") {
        return Err(CoreError::InvalidInput(format!(
            "Unbekanntes Backup-Format: '{format}' (erwartet seshat-full-backup-v1 oder seshat-export-v1)."
        )));
    }
    let exported_at = root
        .get("exportedAt")
        .and_then(JsonValue::as_str)
        .map(str::to_string);

    let mut types = Vec::new();
    if let Some(arr) = root.get("types").and_then(JsonValue::as_array) {
        for v in arr {
            if let Ok(b) = serde_json::from_value::<EntityRefBadge>(v.clone()) {
                types.push((b, false));
            }
        }
    }
    if let Some(arr) = root.get("archivedTypes").and_then(JsonValue::as_array) {
        for v in arr {
            if let Ok(b) = serde_json::from_value::<EntityRefBadge>(v.clone()) {
                types.push((b, true));
            }
        }
    }

    let mut predicates = Vec::new();
    if let Some(arr) = root.get("predicates").and_then(JsonValue::as_array) {
        for v in arr {
            if let Ok(p) = serde_json::from_value::<PredicateDef>(v.clone()) {
                predicates.push((p, false));
            }
        }
    }
    if let Some(arr) = root.get("archivedPredicates").and_then(JsonValue::as_array) {
        for v in arr {
            if let Ok(p) = serde_json::from_value::<PredicateDef>(v.clone()) {
                predicates.push((p, true));
            }
        }
    }

    let mut entities = Vec::new();
    for key in ["entities", "archivedEntities"] {
        if let Some(arr) = root.get(key).and_then(JsonValue::as_array) {
            for v in arr {
                if let Ok(e) = serde_json::from_value::<Entity>(v.clone()) {
                    entities.push(e);
                }
            }
        }
    }

    let mut entity_types = Vec::new();
    if let Some(arr) = root.get("entityTypes").and_then(JsonValue::as_array) {
        for v in arr {
            if let (Some(eid), Some(tid)) = (
                v.get("entityId").and_then(JsonValue::as_str),
                v.get("typeId").and_then(JsonValue::as_str),
            ) {
                entity_types.push((eid.to_string(), tid.to_string()));
            }
        }
    }

    let mut facts = Vec::new();
    if let Some(arr) = root.get("facts").and_then(JsonValue::as_array) {
        for v in arr {
            if let Some(inner) = v.get("fact") {
                if let Ok(f) = serde_json::from_value::<Fact>(inner.clone()) {
                    facts.push(f);
                    continue;
                }
            }
            if let Ok(f) = serde_json::from_value::<Fact>(v.clone()) {
                facts.push(f);
            }
        }
    }

    let mut attachments = Vec::new();
    if let Some(arr) = root.get("attachments").and_then(JsonValue::as_array) {
        for v in arr {
            let (Some(id), Some(entity_id), Some(filename)) = (
                v.get("id").and_then(JsonValue::as_str),
                v.get("entityId").and_then(JsonValue::as_str),
                v.get("filename").and_then(JsonValue::as_str),
            ) else {
                continue;
            };
            attachments.push(BackupAttachmentEntry {
                id: id.to_string(),
                entity_id: entity_id.to_string(),
                fact_id: v.get("factId").and_then(JsonValue::as_str).map(str::to_string),
                filename: filename.to_string(),
                mime_type: v
                    .get("mimeType")
                    .and_then(JsonValue::as_str)
                    .unwrap_or("application/octet-stream")
                    .to_string(),
                note: v.get("note").and_then(JsonValue::as_str).map(str::to_string),
                extracted_text: v
                    .get("extractedText")
                    .and_then(JsonValue::as_str)
                    .map(str::to_string),
                created_at: v
                    .get("createdAt")
                    .and_then(JsonValue::as_str)
                    .map(str::to_string)
                    .unwrap_or_else(|| Utc::now().to_rfc3339()),
                zip_path: v.get("zipPath").and_then(JsonValue::as_str).map(str::to_string),
            });
        }
    }

    Ok(ParsedBackup {
        format,
        exported_at,
        types,
        predicates,
        entities,
        entity_types,
        facts,
        attachments,
        binary_files,
    })
}

impl SeshatDb {
    fn existing_id_set(&self, table: &str, col: &str) -> Result<HashSet<String>> {
        let sql = format!("SELECT {col} FROM {table}");
        let mut stmt = self.conn.prepare(&sql)?;
        let set = stmt
            .query_map([], |r| r.get::<_, String>(0))?
            .collect::<std::result::Result<HashSet<_>, _>>()?;
        Ok(set)
    }

    /// Previews what a Seshat ZIP (or JSON) backup contains and how many items are new vs. already present.
    pub fn preview_workspace_zip_bytes(&self, bytes: &[u8]) -> Result<ZipRestorePreview> {
        let backup = parse_backup_bytes(bytes)?;
        let existing_entities = self.existing_id_set("entities", "id")?;
        let existing_facts = self.existing_id_set("facts", "id")?;
        let existing_atts = self.existing_id_set("attachments", "id")?;

        let new_types = backup
            .types
            .iter()
            .filter(|(t, _)| !existing_entities.contains(&t.id))
            .count();
        let new_predicates = backup
            .predicates
            .iter()
            .filter(|(p, _)| !existing_entities.contains(&p.id))
            .count();
        let new_entities = backup
            .entities
            .iter()
            .filter(|e| !existing_entities.contains(&e.id))
            .count();
        let new_facts = backup
            .facts
            .iter()
            .filter(|f| !existing_facts.contains(&f.id))
            .count();
        let available_atts: Vec<&BackupAttachmentEntry> = backup
            .attachments
            .iter()
            .filter(|a| {
                a.zip_path
                    .as_ref()
                    .is_some_and(|p| backup.binary_files.contains_key(p))
                    || backup
                        .binary_files
                        .contains_key(&format!("attachments/{}_{}", a.id, sanitize_zip_filename(&a.filename)))
            })
            .collect();
        let new_attachments = available_atts
            .iter()
            .filter(|a| !existing_atts.contains(&a.id))
            .count();

        Ok(ZipRestorePreview {
            format: backup.format,
            exported_at: backup.exported_at,
            total_types: backup.types.len(),
            new_types,
            total_predicates: backup.predicates.len(),
            new_predicates,
            total_entities: backup.entities.len(),
            new_entities,
            total_facts: backup.facts.len(),
            new_facts,
            total_attachments: available_atts.len(),
            new_attachments,
        })
    }

    /// Idempotently restores / merges a Seshat ZIP (or JSON) backup into the current workspace
    /// and emits sync ops so restored data propagates across all devices.
    pub fn import_workspace_zip_bytes(
        &self,
        bytes: &[u8],
        overwrite_existing: bool,
    ) -> Result<ZipRestoreResult> {
        let backup = parse_backup_bytes(bytes)?;
        let now = Utc::now().to_rfc3339();
        let mut res = ZipRestoreResult {
            types_restored: 0,
            predicates_restored: 0,
            entities_restored: 0,
            entities_updated: 0,
            facts_restored: 0,
            attachments_restored: 0,
            skipped: 0,
        };

        self.with_transaction(|db| {
            // 1. Types
            for (badge, archived) in &backup.types {
                let exists: Option<i64> = db
                    .conn
                    .query_row(
                        "SELECT 1 FROM entities WHERE id = ?1",
                        params![badge.id],
                        |r| r.get(0),
                    )
                    .optional()?;
                if exists.is_some() && !overwrite_existing {
                    res.skipped += 1;
                    continue;
                }
                let doc = json!({"type": "doc", "content": []});
                let doc_str = serde_json::to_string(&doc)?;
                db.conn.execute(
                    "INSERT INTO entities (id, kind, title, icon, color, doc_json, created_at, updated_at, archived, deleted_at)
                     VALUES (?1, 'type', ?2, ?3, ?4, ?5, ?6, ?6, ?7, NULL)
                     ON CONFLICT(id) DO UPDATE SET
                       title = excluded.title,
                       icon = excluded.icon,
                       color = excluded.color,
                       updated_at = excluded.updated_at,
                       archived = excluded.archived,
                       deleted_at = NULL",
                    params![
                        badge.id,
                        badge.title,
                        badge.icon,
                        badge.color,
                        doc_str,
                        now,
                        if *archived { 1i64 } else { 0i64 }
                    ],
                )?;
                db.append_local_op(SyncOpPayload::UpsertEntity {
                    id: badge.id.clone(),
                    kind: EntityKind::Type,
                    title: badge.title.clone(),
                    icon: badge.icon.clone(),
                    color: badge.color.clone(),
                    doc_json: doc,
                    created_at: now.clone(),
                    updated_at: now.clone(),
                    archived: *archived,
                    parent_op_ids: Vec::new(),
                })?;
                res.types_restored += 1;
            }

            // 2. Predicates
            for (pred, archived) in &backup.predicates {
                let exists: Option<i64> = db
                    .conn
                    .query_row(
                        "SELECT 1 FROM entities WHERE id = ?1",
                        params![pred.id],
                        |r| r.get(0),
                    )
                    .optional()?;
                if exists.is_some() && !overwrite_existing {
                    res.skipped += 1;
                    continue;
                }
                // Guard against slug collision with a different predicate id
                let slug_taken: Option<String> = db
                    .conn
                    .query_row(
                        "SELECT predicate_id FROM predicate_defs WHERE slug = ?1 AND predicate_id != ?2",
                        params![pred.slug, pred.id],
                        |r| r.get(0),
                    )
                    .optional()?;
                let effective_slug = if slug_taken.is_some() {
                    format!("{}-{}", pred.slug, &pred.id[..pred.id.len().min(6)])
                } else {
                    pred.slug.clone()
                };
                let doc = json!({"type": "doc", "content": []});
                let doc_str = serde_json::to_string(&doc)?;
                db.conn.execute(
                    "INSERT INTO entities (id, kind, title, icon, color, doc_json, created_at, updated_at, archived, deleted_at)
                     VALUES (?1, 'predicate', ?2, ?3, ?4, ?5, ?6, ?6, ?7, NULL)
                     ON CONFLICT(id) DO UPDATE SET
                       title = excluded.title,
                       icon = excluded.icon,
                       color = excluded.color,
                       updated_at = excluded.updated_at,
                       archived = excluded.archived,
                       deleted_at = NULL",
                    params![
                        pred.id,
                        pred.title,
                        pred.icon,
                        pred.color,
                        doc_str,
                        now,
                        if *archived { 1i64 } else { 0i64 }
                    ],
                )?;

                let valid_default_ids: Vec<String> = {
                    let mut list = pred.default_for_type_ids.clone();
                    if let Some(ref primary) = pred.default_for_type_id {
                        if !list.contains(primary) {
                            list.insert(0, primary.clone());
                        }
                    }
                    list.into_iter()
                        .filter(|tid| {
                            db.conn
                                .query_row(
                                    "SELECT 1 FROM entities WHERE id = ?1",
                                    params![tid],
                                    |r| r.get::<_, i64>(0),
                                )
                                .optional()
                                .unwrap_or(None)
                                .is_some()
                        })
                        .collect()
                };
                let valid_target_ids: Vec<String> = {
                    let mut list = pred.target_type_ids.clone();
                    if let Some(ref primary) = pred.target_type_id {
                        if !list.contains(primary) {
                            list.insert(0, primary.clone());
                        }
                    }
                    list.into_iter()
                        .filter(|tid| {
                            db.conn
                                .query_row(
                                    "SELECT 1 FROM entities WHERE id = ?1",
                                    params![tid],
                                    |r| r.get::<_, i64>(0),
                                )
                                .optional()
                                .unwrap_or(None)
                                .is_some()
                        })
                        .collect()
                };
                let primary_default = valid_default_ids.first().cloned();
                let primary_target = valid_target_ids.first().cloned();
                let options_json = encode_select_options_json(&pred.options);

                db.conn.execute(
                    "INSERT INTO predicate_defs (
                        predicate_id, slug, value_type, temporal_mode, unit,
                        default_for_type_id, target_type_id, formula, inverse_label,
                        cardinality, show_as_tab, hide_when_empty, options_json
                     ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)
                     ON CONFLICT(predicate_id) DO UPDATE SET
                       slug = excluded.slug,
                       value_type = excluded.value_type,
                       temporal_mode = excluded.temporal_mode,
                       unit = excluded.unit,
                       default_for_type_id = excluded.default_for_type_id,
                       target_type_id = excluded.target_type_id,
                       formula = excluded.formula,
                       inverse_label = excluded.inverse_label,
                       cardinality = excluded.cardinality,
                       show_as_tab = excluded.show_as_tab,
                       hide_when_empty = excluded.hide_when_empty,
                       options_json = excluded.options_json",
                    params![
                        pred.id,
                        effective_slug,
                        pred.value_type.as_str(),
                        pred.temporal_mode.as_str(),
                        pred.unit,
                        primary_default,
                        primary_target,
                        pred.formula,
                        pred.inverse_label,
                        pred.cardinality,
                        if pred.show_as_tab { 1i64 } else { 0i64 },
                        if pred.hide_when_empty { 1i64 } else { 0i64 },
                        options_json
                    ],
                )?;
                db.set_default_types_for_predicate(&pred.id, &valid_default_ids)?;
                db.set_target_types_for_predicate(&pred.id, &valid_target_ids)?;

                db.append_local_op(SyncOpPayload::UpsertEntity {
                    id: pred.id.clone(),
                    kind: EntityKind::Predicate,
                    title: pred.title.clone(),
                    icon: pred.icon.clone(),
                    color: pred.color.clone(),
                    doc_json: doc,
                    created_at: now.clone(),
                    updated_at: now.clone(),
                    archived: *archived,
                    parent_op_ids: Vec::new(),
                })?;
                db.append_local_op(SyncOpPayload::UpsertPredicate {
                    predicate_id: pred.id.clone(),
                    slug: effective_slug,
                    value_type: pred.value_type,
                    temporal_mode: pred.temporal_mode,
                    unit: pred.unit.clone(),
                    default_for_type_id: primary_default,
                    default_for_type_ids: Some(valid_default_ids),
                    target_type_id: primary_target,
                    target_type_ids: Some(valid_target_ids),
                    formula: pred.formula.clone(),
                    inverse_label: pred.inverse_label.clone(),
                    cardinality: pred.cardinality.clone(),
                    show_as_tab: Some(pred.show_as_tab),
                    hide_when_empty: Some(pred.hide_when_empty),
                    options: Some(pred.options.clone()),
                })?;
                res.predicates_restored += 1;
            }

            // 3. Entities (active + archived)
            for ent in &backup.entities {
                let exists: Option<i64> = db
                    .conn
                    .query_row(
                        "SELECT 1 FROM entities WHERE id = ?1",
                        params![ent.id],
                        |r| r.get(0),
                    )
                    .optional()?;
                if exists.is_some() && !overwrite_existing {
                    res.skipped += 1;
                    continue;
                }
                let doc_str = serde_json::to_string(&ent.doc_json)?;
                db.conn.execute(
                    "INSERT INTO entities (id, kind, title, icon, color, doc_json, created_at, updated_at, archived, deleted_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, NULL)
                     ON CONFLICT(id) DO UPDATE SET
                       kind = excluded.kind,
                       title = excluded.title,
                       icon = excluded.icon,
                       color = excluded.color,
                       doc_json = excluded.doc_json,
                       updated_at = excluded.updated_at,
                       archived = excluded.archived,
                       deleted_at = NULL",
                    params![
                        ent.id,
                        ent.kind.as_str(),
                        ent.title,
                        ent.icon,
                        ent.color,
                        doc_str,
                        ent.created_at,
                        ent.updated_at,
                        if ent.archived { 1i64 } else { 0i64 }
                    ],
                )?;
                db.append_local_op(SyncOpPayload::UpsertEntity {
                    id: ent.id.clone(),
                    kind: ent.kind,
                    title: ent.title.clone(),
                    icon: ent.icon.clone(),
                    color: ent.color.clone(),
                    doc_json: ent.doc_json.clone(),
                    created_at: ent.created_at.clone(),
                    updated_at: ent.updated_at.clone(),
                    archived: ent.archived,
                    parent_op_ids: Vec::new(),
                })?;
                if exists.is_some() {
                    res.entities_updated += 1;
                } else {
                    res.entities_restored += 1;
                }
            }

            // 4. Entity <-> Type assignments
            for (eid, tid) in &backup.entity_types {
                let both_exist: i64 = db
                    .conn
                    .query_row(
                        "SELECT COUNT(*) FROM entities WHERE id IN (?1, ?2)",
                        params![eid, tid],
                        |r| r.get(0),
                    )
                    .unwrap_or(0);
                if both_exist < 2 {
                    continue;
                }
                let inserted = db.conn.execute(
                    "INSERT OR IGNORE INTO entity_types (entity_id, type_id, created_at) VALUES (?1, ?2, ?3)",
                    params![eid, tid, now],
                )?;
                if inserted > 0 {
                    db.append_local_op(SyncOpPayload::SetEntityType {
                        entity_id: eid.clone(),
                        type_id: tid.clone(),
                        assigned: true,
                        changed_at: now.clone(),
                    })?;
                }
            }

            // 5. Facts
            for f in &backup.facts {
                if f.retracted_at.is_some() {
                    continue;
                }
                let exists: Option<i64> = db
                    .conn
                    .query_row("SELECT 1 FROM facts WHERE id = ?1", params![f.id], |r| r.get(0))
                    .optional()?;
                if exists.is_some() {
                    res.skipped += 1;
                    continue;
                }
                // Ensure both subject and predicate exist
                let subj_ok: Option<i64> = db
                    .conn
                    .query_row(
                        "SELECT 1 FROM entities WHERE id = ?1",
                        params![f.subject_id],
                        |r| r.get(0),
                    )
                    .optional()?;
                let pred_ok: Option<i64> = db
                    .conn
                    .query_row(
                        "SELECT 1 FROM entities WHERE id = ?1",
                        params![f.predicate_id],
                        |r| r.get(0),
                    )
                    .optional()?;
                if subj_ok.is_none() || pred_ok.is_none() {
                    res.skipped += 1;
                    continue;
                }
                let val_ent = f.value_entity_id.as_ref().and_then(|vid| {
                    db.conn
                        .query_row("SELECT 1 FROM entities WHERE id = ?1", params![vid], |r| {
                            r.get::<_, i64>(0)
                        })
                        .optional()
                        .unwrap_or(None)
                        .map(|_| vid.clone())
                });
                let meta_str = serde_json::to_string(&f.meta_json)?;
                db.conn.execute(
                    "INSERT INTO facts (
                        id, subject_id, predicate_id, value_number, value_text, value_bool,
                        value_entity_id, observed_at, recorded_at, note, meta_json, retracted_at, supersedes_fact_id
                     ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, NULL, ?12)",
                    params![
                        f.id,
                        f.subject_id,
                        f.predicate_id,
                        f.value_number,
                        f.value_text,
                        f.value_bool.map(|b| if b { 1i64 } else { 0i64 }),
                        val_ent,
                        f.observed_at,
                        f.recorded_at,
                        f.note,
                        meta_str,
                        f.supersedes_fact_id
                    ],
                )?;
                db.append_local_op(SyncOpPayload::RecordFact {
                    id: f.id.clone(),
                    subject_id: f.subject_id.clone(),
                    predicate_id: f.predicate_id.clone(),
                    value_number: f.value_number,
                    value_text: f.value_text.clone(),
                    value_bool: f.value_bool,
                    value_entity_id: val_ent,
                    observed_at: f.observed_at.clone(),
                    recorded_at: f.recorded_at.clone(),
                    note: f.note.clone(),
                    meta_json: f.meta_json.clone(),
                    supersedes_fact_id: f.supersedes_fact_id.clone(),
                })?;
                res.facts_restored += 1;
            }

            // 6. Binary Attachments
            for att in &backup.attachments {
                let exists: Option<i64> = db
                    .conn
                    .query_row(
                        "SELECT 1 FROM attachments WHERE id = ?1",
                        params![att.id],
                        |r| r.get(0),
                    )
                    .optional()?;
                if exists.is_some() {
                    res.skipped += 1;
                    continue;
                }
                let ent_ok: Option<i64> = db
                    .conn
                    .query_row(
                        "SELECT 1 FROM entities WHERE id = ?1",
                        params![att.entity_id],
                        |r| r.get(0),
                    )
                    .optional()?;
                if ent_ok.is_none() {
                    res.skipped += 1;
                    continue;
                }
                let fallback_key = format!(
                    "attachments/{}_{}",
                    att.id,
                    sanitize_zip_filename(&att.filename)
                );
                let data_opt = att
                    .zip_path
                    .as_ref()
                    .and_then(|p| backup.binary_files.get(p))
                    .or_else(|| backup.binary_files.get(&fallback_key));
                let Some(blob) = data_opt else {
                    res.skipped += 1;
                    continue;
                };
                let fact_id_ok = att.fact_id.as_ref().and_then(|fid| {
                    db.conn
                        .query_row("SELECT 1 FROM facts WHERE id = ?1", params![fid], |r| {
                            r.get::<_, i64>(0)
                        })
                        .optional()
                        .unwrap_or(None)
                        .map(|_| fid.clone())
                });
                let sha = sha256_hex(blob);
                let size_bytes = blob.len() as i64;
                let extracted = att.extracted_text.clone().or_else(|| {
                    crate::pdf_text::extract_attachment_text(&att.filename, &att.mime_type, blob)
                });
                db.conn.execute(
                    "INSERT INTO attachments (
                        id, entity_id, fact_id, filename, mime_type, size_bytes, sha256,
                        data_blob, note, extracted_text, created_at, deleted_at
                     ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, NULL)",
                    params![
                        att.id,
                        att.entity_id,
                        fact_id_ok,
                        att.filename,
                        att.mime_type,
                        size_bytes,
                        sha,
                        blob,
                        att.note,
                        extracted,
                        att.created_at
                    ],
                )?;
                db.append_local_op(SyncOpPayload::AddAttachment {
                    id: att.id.clone(),
                    entity_id: att.entity_id.clone(),
                    fact_id: fact_id_ok,
                    filename: att.filename.clone(),
                    mime_type: att.mime_type.clone(),
                    size_bytes,
                    sha256: sha,
                    data_base64: base64_encode(blob),
                    note: att.note.clone(),
                    extracted_text: extracted,
                    created_at: att.created_at.clone(),
                })?;
                res.attachments_restored += 1;
            }

            Ok(())
        })?;

        Ok(res)
    }
}

#[cfg(test)]
mod tests {
    use std::io::Read;

    use flate2::read::DeflateDecoder;

    use crate::db::SeshatDb;
    use crate::models::{AddAttachmentInput, CreateEntityInput, EntityKind};
    use crate::util::base64_encode;

    #[test]
    fn export_workspace_zip_contains_json_and_binary_attachments() {
        let db = SeshatDb::open_in_memory().unwrap();
        let ent = db
            .create_entity(CreateEntityInput {
                kind: EntityKind::Object,
                title: "Testobjekt Ümlaut".into(),
                icon: Some("📦".into()),
                color: None,
                type_ids: None,
                doc_json: None,
            })
            .unwrap();

        let fake_png: Vec<u8> = vec![0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4, 5];
        let att = db
            .add_attachment(AddAttachmentInput {
                entity_id: ent.id.clone(),
                fact_id: None,
                filename: "foto_ü.png".into(),
                mime_type: "image/png".into(),
                data_base64: base64_encode(&fake_png),
                note: Some("Testfoto".into()),
            })
            .unwrap();

        let mut buf: Vec<u8> = Vec::new();
        let summary = db.export_workspace_zip_to_writer(&mut buf).unwrap();
        assert_eq!(summary.entity_count, 1);
        assert_eq!(summary.attachment_count, 1);
        assert_eq!(summary.attachment_bytes, fake_png.len() as u64);
        assert_eq!(summary.size_bytes, buf.len() as u64);
        assert_eq!(&buf[0..4], b"PK\x03\x04");

        // Parse local file headers sequentially to verify every entry decompresses cleanly
        let mut cursor = 0usize;
        let mut found_json = false;
        let mut found_att = false;
        while cursor + 30 <= buf.len() && &buf[cursor..cursor + 4] == b"PK\x03\x04" {
            let method = u16::from_le_bytes([buf[cursor + 8], buf[cursor + 9]]);
            let comp_size = u32::from_le_bytes([
                buf[cursor + 18],
                buf[cursor + 19],
                buf[cursor + 20],
                buf[cursor + 21],
            ]) as usize;
            let name_len = u16::from_le_bytes([buf[cursor + 26], buf[cursor + 27]]) as usize;
            let extra_len = u16::from_le_bytes([buf[cursor + 28], buf[cursor + 29]]) as usize;
            let name_start = cursor + 30;
            let name = std::str::from_utf8(&buf[name_start..name_start + name_len]).unwrap();
            let data_start = name_start + name_len + extra_len;
            let raw = &buf[data_start..data_start + comp_size];

            let uncomp = if method == 8 {
                let mut dec = DeflateDecoder::new(raw);
                let mut out = Vec::new();
                dec.read_to_end(&mut out).unwrap();
                out
            } else {
                raw.to_vec()
            };

            if name == "workspace.json" {
                let parsed: serde_json::Value = serde_json::from_slice(&uncomp).unwrap();
                assert_eq!(parsed["format"], "seshat-full-backup-v1");
                assert_eq!(parsed["attachments"].as_array().unwrap().len(), 1);
                found_json = true;
            } else if name == format!("attachments/{}_foto_ü.png", att.id) {
                assert_eq!(uncomp, fake_png);
                found_att = true;
            }
            cursor = data_start + comp_size;
        }
        assert!(found_json, "workspace.json missing from ZIP");
        assert!(found_att, "binary attachment missing from ZIP");
    }

    #[test]
    fn zip_backup_roundtrip_preview_and_idempotent_restore() {
        use crate::models::{CreatePredicateInput, RecordFactInput, TemporalMode, ValueType};

        let src = SeshatDb::open_in_memory().unwrap();
        let ty = src
            .create_entity(CreateEntityInput {
                kind: EntityKind::Type,
                title: "Zähler".into(),
                icon: Some("⚡".into()),
                color: Some("#2563eb".into()),
                type_ids: None,
                doc_json: None,
            })
            .unwrap();
        let pred = src
            .create_predicate(CreatePredicateInput {
                title: "Zählerstand".into(),
                slug: Some("zaehlerstand".into()),
                icon: Some("🔢".into()),
                color: None,
                value_type: ValueType::Number,
                temporal_mode: TemporalMode::Timeseries,
                unit: Some("kWh".into()),
                default_for_type_id: Some(ty.id.clone()),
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
        let ent = src
            .create_entity(CreateEntityInput {
                kind: EntityKind::Object,
                title: "Stromzähler Keller".into(),
                icon: Some("🔌".into()),
                color: None,
                type_ids: Some(vec![ty.id.clone()]),
                doc_json: None,
            })
            .unwrap();
        src.record_fact(RecordFactInput {
            subject_id: ent.id.clone(),
            predicate_id: pred.id.clone(),
            value_number: Some(6136.0),
            value_text: None,
            value_bool: None,
            value_entity_id: None,
            observed_at: Some("2027-01-01T10:00:00Z".into()),
            note: Some("Ablesung".into()),
            meta_json: None,
            supersedes_fact_id: None,
        })
        .unwrap();
        let fake_pdf = b"%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF".to_vec();
        let att = src
            .add_attachment(AddAttachmentInput {
                entity_id: ent.id.clone(),
                fact_id: None,
                filename: "ablesung.pdf".into(),
                mime_type: "application/pdf".into(),
                data_base64: base64_encode(&fake_pdf),
                note: Some("Beleg".into()),
            })
            .unwrap();

        let mut zip_bytes = Vec::new();
        src.export_workspace_zip_to_writer(&mut zip_bytes).unwrap();

        let dst = SeshatDb::open_in_memory().unwrap();
        let preview = dst.preview_workspace_zip_bytes(&zip_bytes).unwrap();
        assert_eq!(preview.format, "seshat-full-backup-v1");
        assert_eq!(preview.new_types, 1);
        assert_eq!(preview.new_predicates, 1);
        assert_eq!(preview.new_entities, 1);
        assert_eq!(preview.new_facts, 1);
        assert_eq!(preview.new_attachments, 1);

        let r1 = dst.import_workspace_zip_bytes(&zip_bytes, false).unwrap();
        assert_eq!(r1.types_restored, 1);
        assert_eq!(r1.predicates_restored, 1);
        assert_eq!(r1.entities_restored, 1);
        assert_eq!(r1.facts_restored, 1);
        assert_eq!(r1.attachments_restored, 1);

        let detail = dst.get_entity_detail(&ent.id).unwrap();
        assert_eq!(detail.entity.title, "Stromzähler Keller");
        assert_eq!(detail.types.len(), 1);
        assert_eq!(detail.types[0].id, ty.id);
        assert_eq!(detail.properties[0].latest_fact.as_ref().unwrap().value_number, Some(6136.0));
        let (_meta, restored_blob) = dst.get_attachment_bytes(&att.id).unwrap();
        assert_eq!(restored_blob, fake_pdf);

        // Idempotent second restore should skip everything cleanly
        let r2 = dst.import_workspace_zip_bytes(&zip_bytes, false).unwrap();
        assert_eq!(r2.entities_restored, 0);
        assert_eq!(r2.facts_restored, 0);
        assert_eq!(r2.attachments_restored, 0);
        assert!(r2.skipped >= 5);
    }
}
