use std::fs::File;
use std::io::{BufWriter, Write};
use std::path::Path;

use chrono::{Datelike, Timelike, Utc};
use flate2::write::DeflateEncoder;
use flate2::{Compression, Crc};
use serde_json::json;

use crate::db::SeshatDb;
use crate::models::{EntityKind, Fact, PredicateDef, TimelineFilter, ValueType, ZipExportResult};
use crate::util::render_doc_markdown;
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

        let payload = json!({
            "format": "seshat-export-v1",
            "exportedAt": Utc::now().to_rfc3339(),
            "deviceId": self.device_id()?,
            "types": overview.types,
            "predicates": overview.predicates,
            "archivedPredicates": overview.archived_predicates,
            "entities": active_entities,
            "archivedEntities": archived_entities,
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
                    "createdAt": att.created_at,
                    "zipPath": zip_path,
                })
            })
            .collect();

        let payload = json!({
            "format": "seshat-full-backup-v1",
            "exportedAt": exported_at,
            "deviceId": self.device_id()?,
            "types": overview.types,
            "predicates": overview.predicates,
            "archivedPredicates": overview.archived_predicates,
            "entities": active_entities,
            "archivedEntities": archived_entities,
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
}
