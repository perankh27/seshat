use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};

use chrono::{DateTime, Utc};
use flate2::read::DeflateDecoder;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value as JsonValue};

use crate::db::{SeshatDb, MAX_ATTACHMENT_BYTES};
use crate::models::{
    AddAttachmentInput, CreateEntityInput, CreatePredicateInput, EntityKind, RecordFactInput,
    TemporalMode, UpdateEntityInput, UpdatePredicateInput, ValueType,
};
use crate::util::base64_encode;
use crate::{CoreError, Result};

const IMPORT_SOURCE: &str = "anytype";

// ==================== Public DTOs ====================

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AnytypeTypeSummary {
    pub anytype_id: String,
    pub name: String,
    pub icon: String,
    pub object_count: usize,
    pub already_imported_count: usize,
    pub property_names: Vec<String>,
    pub is_system_type: bool,
    pub media_count: usize,
    pub media_bytes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AnytypePreview {
    pub source_path: String,
    pub total_objects: usize,
    pub total_files: usize,
    pub total_media_bytes: u64,
    pub oversized_files: usize,
    pub types: Vec<AnytypeTypeSummary>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AnytypeImportInput {
    pub path: String,
    pub selected_type_ids: Vec<String>,
    pub include_media: bool,
    #[serde(default = "default_true")]
    pub skip_existing: bool,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AnytypeImportProgress {
    pub stage: String,
    pub message: String,
    pub current: usize,
    pub total: usize,
    pub percent: u8,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AnytypeImportResult {
    pub types_created: usize,
    pub types_reused: usize,
    pub predicates_created: usize,
    pub predicates_reused: usize,
    pub entities_created: usize,
    pub entities_skipped: usize,
    pub facts_created: usize,
    pub attachments_created: usize,
    pub attachments_skipped: usize,
    pub warnings: Vec<String>,
}

// ==================== Minimal Pure-Rust ZIP / Directory Reader ====================

struct ZipEntryMeta {
    method: u16,
    compressed_size: u64,
    uncompressed_size: u64,
    local_header_offset: u64,
}

struct SimpleZip {
    file: File,
    entries: HashMap<String, ZipEntryMeta>,
    names: Vec<String>,
}

impl SimpleZip {
    fn open(path: &Path) -> Result<Self> {
        let mut file = File::open(path)?;
        let file_len = file.metadata()?.len();
        if file_len < 22 {
            return Err(CoreError::InvalidInput("ZIP-Datei ist zu klein/ungültig".into()));
        }

        // Locate End of Central Directory (EOCD) signature 0x06054b50 in last 65KB
        let search_len = file_len.min(65_557) as usize;
        file.seek(SeekFrom::End(-(search_len as i64)))?;
        let mut tail = vec![0u8; search_len];
        file.read_exact(&mut tail)?;

        let mut eocd_pos = None;
        for i in (0..=tail.len().saturating_sub(22)).rev() {
            if tail[i..i + 4] == [0x50, 0x4b, 0x05, 0x06] {
                let comment_len = u16::from_le_bytes([tail[i + 20], tail[i + 21]]) as usize;
                if i + 22 + comment_len == tail.len() {
                    eocd_pos = Some(i);
                    break;
                }
            }
        }
        let eocd = eocd_pos.ok_or_else(|| {
            CoreError::InvalidInput("Kein gültiges ZIP-Verzeichnis (EOCD) gefunden".into())
        })?;

        let cd_size = u32::from_le_bytes([
            tail[eocd + 12],
            tail[eocd + 13],
            tail[eocd + 14],
            tail[eocd + 15],
        ]) as u64;
        let cd_offset = u32::from_le_bytes([
            tail[eocd + 16],
            tail[eocd + 17],
            tail[eocd + 18],
            tail[eocd + 19],
        ]) as u64;

        file.seek(SeekFrom::Start(cd_offset))?;
        let mut cd = vec![0u8; cd_size as usize];
        file.read_exact(&mut cd)?;

        let mut entries = HashMap::new();
        let mut names = Vec::new();
        let mut pos = 0usize;
        while pos + 46 <= cd.len() {
            if cd[pos..pos + 4] != [0x50, 0x4b, 0x01, 0x02] {
                break;
            }
            let method = u16::from_le_bytes([cd[pos + 10], cd[pos + 11]]);
            let compressed_size = u32::from_le_bytes([
                cd[pos + 20],
                cd[pos + 21],
                cd[pos + 22],
                cd[pos + 23],
            ]) as u64;
            let uncompressed_size = u32::from_le_bytes([
                cd[pos + 24],
                cd[pos + 25],
                cd[pos + 26],
                cd[pos + 27],
            ]) as u64;
            let name_len = u16::from_le_bytes([cd[pos + 28], cd[pos + 29]]) as usize;
            let extra_len = u16::from_le_bytes([cd[pos + 30], cd[pos + 31]]) as usize;
            let comment_len = u16::from_le_bytes([cd[pos + 32], cd[pos + 33]]) as usize;
            let local_header_offset = u32::from_le_bytes([
                cd[pos + 42],
                cd[pos + 43],
                cd[pos + 44],
                cd[pos + 45],
            ]) as u64;

            let name_end = pos + 46 + name_len;
            if name_end > cd.len() {
                break;
            }
            let name = String::from_utf8_lossy(&cd[pos + 46..name_end]).to_string();
            names.push(name.clone());
            entries.insert(
                name,
                ZipEntryMeta {
                    method,
                    compressed_size,
                    uncompressed_size,
                    local_header_offset,
                },
            );
            pos = name_end + extra_len + comment_len;
        }

        Ok(Self {
            file,
            entries,
            names,
        })
    }

    fn read_bytes(&mut self, name: &str) -> Result<Vec<u8>> {
        let meta = self
            .entries
            .get(name)
            .ok_or_else(|| CoreError::NotFound(format!("ZIP entry {name}")))?;
        let offset = meta.local_header_offset;
        let comp_size = meta.compressed_size as usize;
        let method = meta.method;

        self.file.seek(SeekFrom::Start(offset))?;
        let mut lfh = [0u8; 30];
        self.file.read_exact(&mut lfh)?;
        if lfh[0..4] != [0x50, 0x4b, 0x03, 0x04] {
            return Err(CoreError::InvalidInput(format!(
                "Ungültiger ZIP Local-Header für {name}"
            )));
        }
        let name_len = u16::from_le_bytes([lfh[26], lfh[27]]) as i64;
        let extra_len = u16::from_le_bytes([lfh[28], lfh[29]]) as i64;
        self.file.seek(SeekFrom::Current(name_len + extra_len))?;

        let mut comp = vec![0u8; comp_size];
        self.file.read_exact(&mut comp)?;

        match method {
            0 => Ok(comp),
            8 => {
                let mut decoder = DeflateDecoder::new(&comp[..]);
                let mut out = Vec::new();
                decoder.read_to_end(&mut out)?;
                Ok(out)
            }
            other => Err(CoreError::InvalidInput(format!(
                "Nicht unterstützte ZIP-Kompression {other} für {name}"
            ))),
        }
    }

    fn entry_size(&self, name: &str) -> Option<u64> {
        self.entries.get(name).map(|e| e.uncompressed_size)
    }
}

enum AnytypeSource {
    Zip(SimpleZip),
    Dir { root: PathBuf, files: Vec<String> },
}

impl AnytypeSource {
    fn open(path_str: &str) -> Result<Self> {
        let path = PathBuf::from(path_str.trim());
        if !path.exists() {
            return Err(CoreError::NotFound(format!(
                "Pfad nicht gefunden: {}",
                path.display()
            )));
        }
        if path.is_file() {
            Ok(Self::Zip(SimpleZip::open(&path)?))
        } else if path.is_dir() {
            let mut files = Vec::new();
            collect_dir_files(&path, &path, &mut files)?;
            Ok(Self::Dir { root: path, files })
        } else {
            Err(CoreError::InvalidInput(
                "Bitte eine Anytype .zip-Datei oder einen entpackten Export-Ordner angeben.".into(),
            ))
        }
    }

    fn list_names(&self) -> Vec<String> {
        match self {
            Self::Zip(z) => z.names.clone(),
            Self::Dir { files, .. } => files.clone(),
        }
    }

    fn read_bytes(&mut self, rel: &str) -> Result<Vec<u8>> {
        match self {
            Self::Zip(z) => z.read_bytes(rel),
            Self::Dir { root, .. } => Ok(std::fs::read(root.join(rel))?),
        }
    }

    fn read_json(&mut self, rel: &str) -> Result<JsonValue> {
        let bytes = self.read_bytes(rel)?;
        Ok(serde_json::from_slice(&bytes)?)
    }

    fn file_size(&self, rel: &str) -> Option<u64> {
        match self {
            Self::Zip(z) => z.entry_size(rel),
            Self::Dir { root, .. } => std::fs::metadata(root.join(rel)).ok().map(|m| m.len()),
        }
    }
}

fn collect_dir_files(root: &Path, dir: &Path, out: &mut Vec<String>) -> Result<()> {
    for entry in std::fs::read_dir(dir)? {
        let entry = entry?;
        let p = entry.path();
        if p.is_dir() {
            collect_dir_files(root, &p, out)?;
        } else if let Ok(rel) = p.strip_prefix(root) {
            out.push(rel.to_string_lossy().replace('\\', "/"));
        }
    }
    Ok(())
}

// ==================== Parsed Anytype Space Representation ====================

struct AnytypeTypeInfo {
    name: String,
    icon: String,
    recommended_relations: Vec<String>,
    is_system_type: bool,
}

struct AnytypeRelInfo {
    id: String,
    key: String,
    name: String,
    format: i64,
    is_hidden: bool,
    read_only: bool,
    target_type_ids: Vec<String>,
}

struct AnytypeFileInfo {
    source_rel: String,
    mime_type: String,
    filename: String,
    size_bytes: u64,
}

struct ParsedExportMeta {
    types: HashMap<String, AnytypeTypeInfo>,
    rels_by_id: HashMap<String, AnytypeRelInfo>,
    rels_by_key: HashMap<String, AnytypeRelInfo>,
    options_by_id: HashMap<String, String>,
    files_by_id: HashMap<String, AnytypeFileInfo>,
    object_paths: Vec<String>,
    total_files: usize,
    total_media_bytes: u64,
    oversized_files: usize,
}

const SYSTEM_TYPE_NAMES: &[&str] = &[
    "Collection",
    "Query",
    "Dashboard",
    "Space member",
    "Space settings",
    "Template",
    "Relation",
    "Type",
    "File",
    "Image",
    "Audio",
    "Video",
    "PDF",
];

const IGNORED_REL_KEYS: &[&str] = &[
    "id",
    "name",
    "type",
    "layout",
    "resolvedLayout",
    "createdDate",
    "lastModifiedDate",
    "lastOpenedDate",
    "lastUsedDate",
    "addedDate",
    "creator",
    "lastModifiedBy",
    "backlinks",
    "links",
    "mentions",
    "snippet",
    "spaceId",
    "syncDate",
    "syncError",
    "syncStatus",
    "iconEmoji",
    "iconImage",
    "iconName",
    "iconOption",
    "coverId",
    "coverScale",
    "coverType",
    "coverX",
    "coverY",
    "restrictions",
    "internalFlags",
    "isArchived",
    "isDeleted",
    "isFavorite",
    "isHidden",
    "isReadonly",
    "importType",
    "origin",
    "sourceObject",
    "featuredRelations",
    "recommendedRelations",
    "recommendedFeaturedRelations",
    "recommendedHiddenRelations",
    "orderId",
    "uniqueKey",
    "apiObjectKey",
    "workspaceId",
];

fn default_icon_for_type(name: &str, anytype_emoji: &str) -> String {
    let trimmed = anytype_emoji.trim();
    if !trimmed.is_empty() {
        return trimmed.to_string();
    }
    match name.to_lowercase().as_str() {
        "artikel" | "article" | "einkaufsliste" => "🛒".into(),
        "paket" | "package" => "📦".into(),
        "verkäufer" | "verkaeufer" | "shop" => "🏪".into(),
        "hund" | "dog" | "hundtraininggesundheit" => "🐕".into(),
        "person" => "👤".into(),
        "journal" | "physiojournal" => "📅".into(),
        "rezept" | "recipe" => "🍲".into(),
        "task" | "aufgabe" => "✅".into(),
        "bookmark" => "🔖".into(),
        "firma" | "company" => "🏢".into(),
        "desktoplinux" | "serverlinux" | "computer" => "💻".into(),
        "kisong" | "kisong2" | "sunostil" => "🎵".into(),
        "kivideo" => "🎬".into(),
        "gesundheit" => "🩺".into(),
        "kommunikation" => "💬".into(),
        "trading" => "📈".into(),
        "project" | "projekt" => "🗂️".into(),
        "note" | "page" => "📄".into(),
        _ => "🏷️".into(),
    }
}

fn default_icon_for_relation(name: &str, format: i64) -> String {
    let lower = name.to_lowercase();
    if lower.contains("preis") || lower.contains("kosten") {
        return "💶".into();
    }
    if lower.contains("verkäufer") || lower.contains("verkaeufer") || lower.contains("shop") {
        return "🏪".into();
    }
    if lower.contains("datum") || lower.contains("date") || lower.contains("jahr") || lower.contains("monat") {
        return "📅".into();
    }
    if lower.contains("url") || lower.contains("link") || lower.contains("source") || lower.contains("website") {
        return "🔗".into();
    }
    if lower.contains("sendung") || lower.contains("paket") || lower.contains("bestell") {
        return "📦".into();
    }
    if lower.contains("telefon") || lower.contains("mobil") || lower.contains("phone") {
        return "📞".into();
    }
    match format {
        2 => "🔢".into(),
        4 => "📅".into(),
        6 => "☑️".into(),
        7 => "🔗".into(),
        100 => "🔗".into(),
        _ => "🏷️".into(),
    }
}

fn is_user_relation(rel: &AnytypeRelInfo) -> bool {
    if rel.is_hidden || rel.read_only {
        return false;
    }
    if rel.name.trim().is_empty() || rel.key.trim().is_empty() {
        return false;
    }
    if IGNORED_REL_KEYS.contains(&rel.key.as_str()) {
        return false;
    }
    // Skip File/Attachment relation (we import files as Seshat attachments directly!)
    if rel.format == 5 {
        return false;
    }
    // Skip system relation names
    let lower = rel.name.to_lowercase();
    if matches!(
        lower.as_str(),
        "backlinks"
            | "links"
            | "creation date"
            | "created by"
            | "last modified date"
            | "last modified by"
            | "last opened date"
            | "added date"
            | "tag"
    ) {
        return false;
    }
    true
}

fn map_relation_format(rel: &AnytypeRelInfo) -> (ValueType, TemporalMode) {
    let lower = rel.name.to_lowercase();
    match rel.format {
        2 => (ValueType::Number, TemporalMode::Fixed),
        4 => (ValueType::Date, TemporalMode::Fixed),
        6 => (ValueType::Boolean, TemporalMode::Snapshot),
        100 => (ValueType::EntityRef, TemporalMode::Snapshot),
        _ => {
            let mode = if lower.contains("status") || lower.contains("zustand") {
                TemporalMode::Snapshot
            } else {
                TemporalMode::Fixed
            };
            (ValueType::Text, mode)
        }
    }
}

fn load_export_meta(src: &mut AnytypeSource) -> Result<ParsedExportMeta> {
    let all_names = src.list_names();

    let mut types = HashMap::new();
    let mut rels_by_id = HashMap::new();
    let mut rels_by_key = HashMap::new();
    let mut options_by_id = HashMap::new();
    let mut files_by_id = HashMap::new();
    let mut object_paths = Vec::new();

    let mut total_files = 0usize;
    let mut total_media_bytes = 0u64;
    let mut oversized_files = 0usize;

    for name in &all_names {
        if name.starts_with("files/") && !name.ends_with('/') {
            total_files += 1;
            let sz = src.file_size(name).unwrap_or(0);
            total_media_bytes += sz;
            if sz > MAX_ATTACHMENT_BYTES as u64 {
                oversized_files += 1;
            }
        } else if name.starts_with("objects/") && name.ends_with(".json") {
            object_paths.push(name.clone());
        }
    }

    for name in &all_names {
        if name.starts_with("types/") && name.ends_with(".json") {
            if let Ok(v) = src.read_json(name) {
                if let Some(det) = v.pointer("/snapshot/data/details") {
                    if let Some(id) = det.get("id").and_then(|s| s.as_str()) {
                        let tname = det
                            .get("name")
                            .and_then(|s| s.as_str())
                            .unwrap_or(id)
                            .to_string();
                        let emoji = det.get("iconEmoji").and_then(|s| s.as_str()).unwrap_or("");
                        let rec = det
                            .get("recommendedRelations")
                            .and_then(|a| a.as_array())
                            .map(|arr| {
                                arr.iter()
                                    .filter_map(|x| x.as_str().map(str::to_string))
                                    .collect()
                            })
                            .unwrap_or_default();
                        let is_sys = SYSTEM_TYPE_NAMES.iter().any(|s| s.eq_ignore_ascii_case(&tname));
                        types.insert(
                            id.to_string(),
                            AnytypeTypeInfo {
                                icon: default_icon_for_type(&tname, emoji),
                                name: tname,
                                recommended_relations: rec,
                                is_system_type: is_sys,
                            },
                        );
                    }
                }
            }
        } else if name.starts_with("relations/") && name.ends_with(".json") {
            if let Ok(v) = src.read_json(name) {
                if let Some(det) = v.pointer("/snapshot/data/details") {
                    if let (Some(id), Some(key)) = (
                        det.get("id").and_then(|s| s.as_str()),
                        det.get("relationKey").and_then(|s| s.as_str()),
                    ) {
                        let rname = det
                            .get("name")
                            .and_then(|s| s.as_str())
                            .unwrap_or(key)
                            .to_string();
                        let format = det.get("relationFormat").and_then(|n| n.as_i64()).unwrap_or(0);
                        let is_hidden = det.get("isHidden").and_then(|b| b.as_bool()).unwrap_or(false);
                        let read_only = det.get("readOnly").and_then(|b| b.as_bool()).unwrap_or(false);
                        let target_type_ids = det
                            .get("relationFormatObjectTypes")
                            .and_then(|a| a.as_array())
                            .map(|arr| {
                                arr.iter()
                                    .filter_map(|x| x.as_str().map(str::to_string))
                                    .collect()
                            })
                            .unwrap_or_default();
                        let info = AnytypeRelInfo {
                            id: id.to_string(),
                            key: key.to_string(),
                            name: rname,
                            format,
                            is_hidden,
                            read_only,
                            target_type_ids,
                        };
                        rels_by_key.insert(
                            key.to_string(),
                            AnytypeRelInfo {
                                id: info.id.clone(),
                                key: info.key.clone(),
                                name: info.name.clone(),
                                format: info.format,
                                is_hidden: info.is_hidden,
                                read_only: info.read_only,
                                target_type_ids: info.target_type_ids.clone(),
                            },
                        );
                        rels_by_id.insert(id.to_string(), info);
                    }
                }
            }
        } else if name.starts_with("relationsOptions/") && name.ends_with(".json") {
            if let Ok(v) = src.read_json(name) {
                if let Some(det) = v.pointer("/snapshot/data/details") {
                    if let (Some(id), Some(opt_name)) = (
                        det.get("id").and_then(|s| s.as_str()),
                        det.get("name").and_then(|s| s.as_str()),
                    ) {
                        options_by_id.insert(id.to_string(), opt_name.to_string());
                    }
                }
            }
        } else if name.starts_with("filesObjects/") && name.ends_with(".json") {
            if let Ok(v) = src.read_json(name) {
                if let Some(det) = v.pointer("/snapshot/data/details") {
                    if let (Some(id), Some(source_rel)) = (
                        det.get("id").and_then(|s| s.as_str()),
                        det.get("source").and_then(|s| s.as_str()),
                    ) {
                        let mime_type = det
                            .get("fileMimeType")
                            .and_then(|s| s.as_str())
                            .filter(|s| !s.is_empty())
                            .unwrap_or("application/octet-stream")
                            .to_string();
                        let raw_name = det
                            .get("name")
                            .and_then(|s| s.as_str())
                            .map(str::trim)
                            .filter(|s| !s.is_empty())
                            .map(str::to_string)
                            .unwrap_or_else(|| {
                                Path::new(source_rel)
                                    .file_name()
                                    .map(|f| f.to_string_lossy().to_string())
                                    .unwrap_or_else(|| "attachment".into())
                            });
                        let size_bytes = src
                            .file_size(source_rel)
                            .or_else(|| det.get("sizeInBytes").and_then(|n| n.as_u64()))
                            .unwrap_or(0);
                        files_by_id.insert(
                            id.to_string(),
                            AnytypeFileInfo {
                                source_rel: source_rel.to_string(),
                                mime_type,
                                filename: raw_name,
                                size_bytes,
                            },
                        );
                    }
                }
            }
        }
    }

    Ok(ParsedExportMeta {
        types,
        rels_by_id,
        rels_by_key,
        options_by_id,
        files_by_id,
        object_paths,
        total_files,
        total_media_bytes,
        oversized_files,
    })
}

fn collect_object_file_ids(data: &JsonValue) -> Vec<String> {
    let mut ids = Vec::new();
    let mut seen = HashSet::new();
    if let Some(blocks) = data.get("blocks").and_then(|b| b.as_array()) {
        for b in blocks {
            if let Some(fid) = b
                .pointer("/file/targetObjectId")
                .and_then(|s| s.as_str())
                .filter(|s| !s.is_empty())
            {
                if seen.insert(fid.to_string()) {
                    ids.push(fid.to_string());
                }
            }
        }
    }
    ids
}

// ==================== SeshatDb Preview & Import ====================

impl SeshatDb {
    pub fn preview_anytype_export(&self, path: &str) -> Result<AnytypePreview> {
        self.preview_anytype_export_with_progress(path, |_| {})
    }

    pub fn preview_anytype_export_with_progress<F>(
        &self,
        path: &str,
        mut on_progress: F,
    ) -> Result<AnytypePreview>
    where
        F: FnMut(AnytypeImportProgress),
    {
        on_progress(AnytypeImportProgress {
            stage: "preview".into(),
            message: "Öffne Anytype-Archiv & lese Metadaten…".into(),
            current: 0,
            total: 0,
            percent: 5,
        });
        let mut src = AnytypeSource::open(path)?;
        let meta = load_export_meta(&mut src)?;

        let mut counts: HashMap<String, (usize, usize, HashSet<String>)> = HashMap::new();
        let mut total_objects = 0usize;
        let total_paths = meta.object_paths.len();
        let step = (total_paths / 60).max(1);

        on_progress(AnytypeImportProgress {
            stage: "preview".into(),
            message: format!("Analysiere {} Dateien im Export…", total_paths),
            current: 0,
            total: total_paths,
            percent: 15,
        });

        for (idx, obj_path) in meta.object_paths.iter().enumerate() {
            if idx == 0 || (idx + 1) % step == 0 || idx + 1 == total_paths {
                let pct = if total_paths == 0 {
                    95
                } else {
                    15 + (((idx + 1) * 80) / total_paths).min(80)
                } as u8;
                on_progress(AnytypeImportProgress {
                    stage: "preview".into(),
                    message: format!("Analysiere Export ({} / {})…", idx + 1, total_paths),
                    current: idx + 1,
                    total: total_paths,
                    percent: pct,
                });
            }
            let Ok(v) = src.read_json(obj_path) else {
                continue;
            };
            let Some(data) = v.pointer("/snapshot/data") else {
                continue;
            };
            let Some(det) = data.get("details") else {
                continue;
            };
            if det.get("isArchived").and_then(|b| b.as_bool()).unwrap_or(false)
                || det.get("isDeleted").and_then(|b| b.as_bool()).unwrap_or(false)
            {
                continue;
            }
            let Some(obj_id) = det.get("id").and_then(|s| s.as_str()) else {
                continue;
            };
            let Some(type_id) = det.get("type").and_then(|s| s.as_str()) else {
                continue;
            };

            total_objects += 1;
            let already = self
                .get_import_mapping(IMPORT_SOURCE, obj_id)?
                .is_some();
            let entry = counts
                .entry(type_id.to_string())
                .or_insert_with(|| (0, 0, HashSet::new()));
            entry.0 += 1;
            if already {
                entry.1 += 1;
            }
            for fid in collect_object_file_ids(data) {
                entry.2.insert(fid);
            }
        }

        let mut summaries = Vec::new();
        for (type_id, (obj_count, already_count, file_ids)) in counts {
            let (name, icon, is_sys, prop_names) = if let Some(t) = meta.types.get(&type_id) {
                let props: Vec<String> = t
                    .recommended_relations
                    .iter()
                    .filter_map(|rid| meta.rels_by_id.get(rid).or_else(|| meta.rels_by_key.get(rid)))
                    .filter(|r| is_user_relation(r))
                    .map(|r| r.name.clone())
                    .collect();
                (t.name.clone(), t.icon.clone(), t.is_system_type, props)
            } else {
                (type_id.clone(), "🏷️".into(), false, Vec::new())
            };

            let mut media_bytes = 0u64;
            for fid in &file_ids {
                if let Some(fi) = meta.files_by_id.get(fid) {
                    media_bytes += fi.size_bytes;
                }
            }

            summaries.push(AnytypeTypeSummary {
                anytype_id: type_id,
                name,
                icon,
                object_count: obj_count,
                already_imported_count: already_count,
                property_names: prop_names,
                is_system_type: is_sys,
                media_count: file_ids.len(),
                media_bytes,
            });
        }

        // Non-system types first, sorted by object count descending
        summaries.sort_by(|a, b| {
            a.is_system_type
                .cmp(&b.is_system_type)
                .then_with(|| b.object_count.cmp(&a.object_count))
                .then_with(|| a.name.cmp(&b.name))
        });

        on_progress(AnytypeImportProgress {
            stage: "done".into(),
            message: format!(
                "Vorschau bereit: {} Objekte in {} Typen gefunden.",
                total_objects,
                summaries.len()
            ),
            current: total_paths,
            total: total_paths,
            percent: 100,
        });

        Ok(AnytypePreview {
            source_path: path.trim().to_string(),
            total_objects,
            total_files: meta.total_files,
            total_media_bytes: meta.total_media_bytes,
            oversized_files: meta.oversized_files,
            types: summaries,
        })
    }

    pub fn import_anytype_export(&self, input: AnytypeImportInput) -> Result<AnytypeImportResult> {
        self.import_anytype_export_with_progress(input, |_| {})
    }

    pub fn import_anytype_export_with_progress<F>(
        &self,
        input: AnytypeImportInput,
        mut on_progress: F,
    ) -> Result<AnytypeImportResult>
    where
        F: FnMut(AnytypeImportProgress),
    {
        if input.selected_type_ids.is_empty() {
            return Err(CoreError::InvalidInput(
                "Bitte mindestens einen Typ für den Import auswählen.".into(),
            ));
        }

        on_progress(AnytypeImportProgress {
            stage: "scan".into(),
            message: "Öffne Anytype-Archiv & lade Metadaten…".into(),
            current: 0,
            total: 0,
            percent: 3,
        });

        let selected_set: HashSet<String> = input.selected_type_ids.iter().cloned().collect();
        let mut src = AnytypeSource::open(&input.path)?;
        let meta = load_export_meta(&mut src)?;

        let mut res = AnytypeImportResult {
            types_created: 0,
            types_reused: 0,
            predicates_created: 0,
            predicates_reused: 0,
            entities_created: 0,
            entities_skipped: 0,
            facts_created: 0,
            attachments_created: 0,
            attachments_skipped: 0,
            warnings: Vec::new(),
        };

        // Existing Seshat types & predicates for name-based reuse (avoids duplicates like Artikel!)
        let existing_types = self.list_type_badges()?;
        let existing_preds = self.list_predicates()?;

        // Phase 1: Create or reuse selected Types
        on_progress(AnytypeImportProgress {
            stage: "types".into(),
            message: format!("Erstelle/prüfe {} Typen…", input.selected_type_ids.len()),
            current: 0,
            total: input.selected_type_ids.len(),
            percent: 8,
        });
        let mut anytype_type_to_seshat: HashMap<String, String> = HashMap::new();
        for at_type_id in &input.selected_type_ids {
            if let Some(mapped) = self.get_import_mapping(IMPORT_SOURCE, at_type_id)? {
                if self.get_entity(&mapped).is_ok() {
                    anytype_type_to_seshat.insert(at_type_id.clone(), mapped);
                    res.types_reused += 1;
                    continue;
                }
            }
            let (tname, ticon) = match meta.types.get(at_type_id) {
                Some(t) => (t.name.clone(), t.icon.clone()),
                None => (at_type_id.clone(), "🏷️".into()),
            };
            if let Some(found) = existing_types
                .iter()
                .find(|et| et.title.eq_ignore_ascii_case(&tname))
            {
                self.set_import_mapping(IMPORT_SOURCE, at_type_id, &found.id)?;
                anytype_type_to_seshat.insert(at_type_id.clone(), found.id.clone());
                res.types_reused += 1;
            } else {
                let created = self.create_entity(CreateEntityInput {
                    kind: EntityKind::Type,
                    title: tname,
                    icon: Some(ticon),
                    color: None,
                    type_ids: None,
                    doc_json: None,
                })?;
                self.set_import_mapping(IMPORT_SOURCE, at_type_id, &created.id)?;
                anytype_type_to_seshat.insert(at_type_id.clone(), created.id);
                res.types_created += 1;
            }
        }

        // Load all objects belonging to selected types
        let mut objects_to_import: Vec<JsonValue> = Vec::new();
        let mut used_rel_keys_by_type: HashMap<String, HashSet<String>> = HashMap::new();
        let total_paths = meta.object_paths.len();
        let scan_step = (total_paths / 40).max(1);

        for (idx, obj_path) in meta.object_paths.iter().enumerate() {
            if idx == 0 || (idx + 1) % scan_step == 0 || idx + 1 == total_paths {
                let pct = if total_paths == 0 {
                    28
                } else {
                    12 + (((idx + 1) * 16) / total_paths).min(16)
                } as u8;
                on_progress(AnytypeImportProgress {
                    stage: "scan".into(),
                    message: format!("Lese Export-Dateien ({} / {})…", idx + 1, total_paths),
                    current: idx + 1,
                    total: total_paths,
                    percent: pct,
                });
            }
            let Ok(v) = src.read_json(obj_path) else {
                continue;
            };
            let Some(data) = v.pointer("/snapshot/data") else {
                continue;
            };
            let Some(det) = data.get("details") else {
                continue;
            };
            if det.get("isArchived").and_then(|b| b.as_bool()).unwrap_or(false)
                || det.get("isDeleted").and_then(|b| b.as_bool()).unwrap_or(false)
            {
                continue;
            }
            let Some(type_id) = det.get("type").and_then(|s| s.as_str()) else {
                continue;
            };
            if !selected_set.contains(type_id) {
                continue;
            }

            if let Some(map) = det.as_object() {
                let rel_set = used_rel_keys_by_type.entry(type_id.to_string()).or_default();
                for (k, val) in map {
                    if is_non_empty_json(val) && meta.rels_by_key.get(k).is_some_and(is_user_relation) {
                        rel_set.insert(k.clone());
                    }
                }
            }
            objects_to_import.push(data.clone());
        }

        // Also include recommendedRelations on the selected types
        for at_type_id in &input.selected_type_ids {
            if let Some(t) = meta.types.get(at_type_id) {
                let rel_set = used_rel_keys_by_type.entry(at_type_id.clone()).or_default();
                for rid in &t.recommended_relations {
                    if let Some(rel) = meta.rels_by_id.get(rid).or_else(|| meta.rels_by_key.get(rid)) {
                        if is_user_relation(rel) {
                            rel_set.insert(rel.key.clone());
                        }
                    }
                }
            }
        }

        // Build rel_key -> Vec<seshat_type_id> (M:N default types!)
        let mut rel_default_types: BTreeMap<String, Vec<String>> = BTreeMap::new();
        for (at_type_id, keys) in &used_rel_keys_by_type {
            if let Some(seshat_tid) = anytype_type_to_seshat.get(at_type_id) {
                for rk in keys {
                    let list = rel_default_types.entry(rk.clone()).or_default();
                    if !list.contains(seshat_tid) {
                        list.push(seshat_tid.clone());
                    }
                }
            }
        }

        // Phase 2: Create or reuse Predicates
        let mut rel_key_to_pred: HashMap<String, (String, ValueType)> = HashMap::new();
        for (rk, default_tids) in &rel_default_types {
            let Some(rel) = meta.rels_by_key.get(rk) else {
                continue;
            };
            let (vtype, tmode) = map_relation_format(rel);
            let target_type_id = if vtype == ValueType::EntityRef {
                rel.target_type_ids
                    .first()
                    .and_then(|at_tid| {
                        anytype_type_to_seshat
                            .get(at_tid)
                            .cloned()
                            .or_else(|| self.get_import_mapping(IMPORT_SOURCE, at_tid).ok().flatten())
                    })
            } else {
                None
            };

            let pred_key_map = format!("rel:{}", rel.key);
            let existing_pred = if let Some(mapped_pid) =
                self.get_import_mapping(IMPORT_SOURCE, &pred_key_map)?
            {
                self.get_predicate(&mapped_pid).ok()
            } else {
                existing_preds
                    .iter()
                    .find(|ep| ep.title.eq_ignore_ascii_case(&rel.name))
                    .cloned()
            };

            if let Some(ep) = existing_pred {
                // Merge default types M:N without losing existing ones
                let mut merged = ep.default_for_type_ids.clone();
                for tid in default_tids {
                    if !merged.contains(tid) {
                        merged.push(tid.clone());
                    }
                }
                if merged.len() != ep.default_for_type_ids.len() {
                    let _ = self.update_predicate(UpdatePredicateInput {
                        id: ep.id.clone(),
                        title: None,
                        slug: None,
                        icon: None,
                        color: None,
                        value_type: None,
                        temporal_mode: None,
                        unit: None,
                        default_for_type_id: None,
                        default_for_type_ids: Some(merged),
                        target_type_id: None,
                        target_type_ids: None,
                        formula: None,
                        inverse_label: None,
                        cardinality: None,
                        show_as_tab: None,
                        hide_when_empty: None,
                    options: None,
                        archived: None,
                    });
                }
                self.set_import_mapping(IMPORT_SOURCE, &pred_key_map, &ep.id)?;
                rel_key_to_pred.insert(rk.clone(), (ep.id.clone(), ep.value_type));
                res.predicates_reused += 1;
            } else {
                let unique_slug = self.allocate_unique_slug(&rel.name)?;
                let created = self.create_predicate(CreatePredicateInput {
                    title: rel.name.clone(),
                    slug: Some(unique_slug),
                    icon: Some(default_icon_for_relation(&rel.name, rel.format)),
                    color: None,
                    value_type: vtype,
                    temporal_mode: tmode,
                    unit: None,
                    default_for_type_id: None,
                    default_for_type_ids: Some(default_tids.clone()),
                    target_type_id,
                    target_type_ids: None,
                    formula: None,
                    inverse_label: None,
                    cardinality: None,
                    show_as_tab: None,
                    hide_when_empty: None,
                    options: None,
                })?;
                self.set_import_mapping(IMPORT_SOURCE, &pred_key_map, &created.id)?;
                rel_key_to_pred.insert(rk.clone(), (created.id, created.value_type));
                res.predicates_created += 1;
            }
        }

        // Phase 3: Create Objects (Pass 1) so all cross-references have real Seshat UUIDs
        let mut obj_map: HashMap<String, (String, String, String)> = HashMap::new(); // anytype_id -> (seshat_id, title, icon)
        let mut pending_pass2: Vec<(String, String, JsonValue)> = Vec::new(); // (anytype_id, seshat_id, data)
        let total_pass1 = objects_to_import.len();
        let pass1_step = (total_pass1 / 30).max(1);

        for (idx, data) in objects_to_import.into_iter().enumerate() {
            if idx == 0 || (idx + 1) % pass1_step == 0 || idx + 1 == total_pass1 {
                let pct = if total_pass1 == 0 {
                    52
                } else {
                    36 + (((idx + 1) * 16) / total_pass1).min(16)
                } as u8;
                on_progress(AnytypeImportProgress {
                    stage: "objects".into(),
                    message: format!("Lege Objekte an ({} / {})…", idx + 1, total_pass1),
                    current: idx + 1,
                    total: total_pass1,
                    percent: pct,
                });
            }
            let Some(det) = data.get("details") else {
                continue;
            };
            let Some(at_id) = det.get("id").and_then(|s| s.as_str()) else {
                continue;
            };
            let Some(at_type_id) = det.get("type").and_then(|s| s.as_str()) else {
                continue;
            };
            let title = det
                .get("name")
                .and_then(|s| s.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or("Unbenannt")
                .to_string();
            let type_icon = meta
                .types
                .get(at_type_id)
                .map(|t| t.icon.clone())
                .unwrap_or_else(|| "📄".into());
            let icon = det
                .get("iconEmoji")
                .and_then(|s| s.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .unwrap_or(type_icon);

            if let Some(existing_sid) = self.get_import_mapping(IMPORT_SOURCE, at_id)? {
                if self.get_entity(&existing_sid).is_ok() {
                    obj_map.insert(at_id.to_string(), (existing_sid, title.clone(), icon.clone()));
                    if input.skip_existing {
                        res.entities_skipped += 1;
                        continue;
                    }
                }
            }

            let seshat_type_ids = anytype_type_to_seshat
                .get(at_type_id)
                .map(|tid| vec![tid.clone()]);

            let created = self.create_entity(CreateEntityInput {
                kind: EntityKind::Object,
                title: title.clone(),
                icon: Some(icon.clone()),
                color: None,
                type_ids: seshat_type_ids,
                doc_json: None,
            })?;
            self.set_import_mapping(IMPORT_SOURCE, at_id, &created.id)?;
            obj_map.insert(at_id.to_string(), (created.id.clone(), title, icon));
            pending_pass2.push((at_id.to_string(), created.id, data));
            res.entities_created += 1;
        }

        // Phase 4: Media attachments, TipTap document blocks & Facts (Pass 2)
        let total_pass2 = pending_pass2.len();
        for (idx, (at_id, seshat_id, data)) in pending_pass2.into_iter().enumerate() {
            let obj_title = obj_map
                .get(&at_id)
                .map(|(_, t, _)| t.as_str())
                .unwrap_or("Objekt");
            let pct = if total_pass2 == 0 {
                98
            } else {
                54 + (((idx + 1) * 44) / total_pass2).min(44)
            } as u8;
            on_progress(AnytypeImportProgress {
                stage: "content".into(),
                message: format!(
                    "Importiere Inhalte, Fotos & Facts ({} / {}): {}",
                    idx + 1,
                    total_pass2,
                    obj_title
                ),
                current: idx + 1,
                total: total_pass2,
                percent: pct,
            });
            // 4a. Import files referenced by this object
            let mut file_id_to_att_id: HashMap<String, (String, String, String)> = HashMap::new(); // fileObjId -> (attId, filename, mime)
            if input.include_media {
                let mut referenced_fids = collect_object_file_ids(&data);
                // Also check format=5 (File/Attachment) relations in details
                if let Some(det_map) = data.get("details").and_then(|d| d.as_object()) {
                    for (k, val) in det_map {
                        if meta.rels_by_key.get(k).is_some_and(|r| r.format == 5) {
                            for fid in extract_string_list(val) {
                                if !referenced_fids.contains(&fid) {
                                    referenced_fids.push(fid);
                                }
                            }
                        }
                    }
                }

                for fid in referenced_fids {
                    let Some(fi) = meta.files_by_id.get(&fid) else {
                        continue;
                    };
                    if fi.size_bytes == 0 || fi.size_bytes > MAX_ATTACHMENT_BYTES as u64 {
                        res.attachments_skipped += 1;
                        if fi.size_bytes > MAX_ATTACHMENT_BYTES as u64 && res.warnings.len() < 20 {
                            res.warnings.push(format!(
                                "Datei übersprungen (>10 MB): {}",
                                fi.filename
                            ));
                        }
                        continue;
                    }
                    match src.read_bytes(&fi.source_rel) {
                        Ok(bytes) if !bytes.is_empty() && bytes.len() <= MAX_ATTACHMENT_BYTES => {
                            let b64 = base64_encode(&bytes);
                            match self.add_attachment(AddAttachmentInput {
                                entity_id: seshat_id.clone(),
                                fact_id: None,
                                filename: fi.filename.clone(),
                                mime_type: fi.mime_type.clone(),
                                data_base64: b64,
                                note: None,
                            }) {
                                Ok(att) => {
                                    file_id_to_att_id.insert(
                                        fid,
                                        (att.id, att.filename, att.mime_type),
                                    );
                                    res.attachments_created += 1;
                                }
                                Err(_) => {
                                    res.attachments_skipped += 1;
                                }
                            }
                        }
                        _ => {
                            res.attachments_skipped += 1;
                        }
                    }
                }
            }

            // 4b. Convert Anytype block tree -> TipTap JSON
            let doc_json = convert_blocks_to_tiptap(
                &data,
                &obj_map,
                &file_id_to_att_id,
                self,
            );
            if doc_has_content(&doc_json) {
                let _ = self.update_entity(UpdateEntityInput {
                    id: seshat_id.clone(),
                    title: None,
                    icon: None,
                    color: None,
                    doc_json: Some(doc_json),
                    archived: None,
                });
            }

            // 4c. Record property Facts from details
            if let Some(det) = data.get("details").and_then(|d| d.as_object()) {
                let created_iso = det
                    .get("createdDate")
                    .and_then(|v| v.as_i64())
                    .and_then(unix_to_rfc3339);

                for (rk, val) in det {
                    if !is_non_empty_json(val) {
                        continue;
                    }
                    let Some((pred_id, vtype)) = rel_key_to_pred.get(rk) else {
                        continue;
                    };
                    let rel_fmt = meta.rels_by_key.get(rk).map(|r| r.format).unwrap_or(0);

                    match vtype {
                        ValueType::Number | ValueType::Rating => {
                            if let Some(num) = json_to_f64(val) {
                                if self
                                    .record_fact(RecordFactInput {
                                        subject_id: seshat_id.clone(),
                                        predicate_id: pred_id.clone(),
                                        value_number: Some(num),
                                        value_text: None,
                                        value_bool: None,
                                        value_entity_id: None,
                                        observed_at: created_iso.clone(),
                                        note: None,
                                        meta_json: None,
                                        supersedes_fact_id: None,
                                    })
                                    .is_ok()
                                {
                                    res.facts_created += 1;
                                }
                            }
                        }
                        ValueType::Boolean => {
                            if let Some(b) = val.as_bool() {
                                if self
                                    .record_fact(RecordFactInput {
                                        subject_id: seshat_id.clone(),
                                        predicate_id: pred_id.clone(),
                                        value_number: None,
                                        value_text: None,
                                        value_bool: Some(b),
                                        value_entity_id: None,
                                        observed_at: created_iso.clone(),
                                        note: None,
                                        meta_json: None,
                                        supersedes_fact_id: None,
                                    })
                                    .is_ok()
                                {
                                    res.facts_created += 1;
                                }
                            }
                        }
                        ValueType::Date => {
                            let date_str = if let Some(ts) = val.as_i64() {
                                unix_to_iso_date(ts)
                            } else {
                                val.as_str().map(str::to_string)
                            };
                            if let Some(ds) = date_str {
                                if self
                                    .record_fact(RecordFactInput {
                                        subject_id: seshat_id.clone(),
                                        predicate_id: pred_id.clone(),
                                        value_number: None,
                                        value_text: Some(ds),
                                        value_bool: None,
                                        value_entity_id: None,
                                        observed_at: created_iso.clone(),
                                        note: None,
                                        meta_json: None,
                                        supersedes_fact_id: None,
                                    })
                                    .is_ok()
                                {
                                    res.facts_created += 1;
                                }
                            }
                        }
                        ValueType::EntityRef => {
                            for target_at_id in extract_string_list(val) {
                                let resolved = obj_map
                                    .get(&target_at_id)
                                    .map(|(sid, _, _)| sid.clone())
                                    .or_else(|| {
                                        self.get_import_mapping(IMPORT_SOURCE, &target_at_id)
                                            .ok()
                                            .flatten()
                                    });
                                if let Some(target_sid) = resolved {
                                    if self
                                        .record_fact(RecordFactInput {
                                            subject_id: seshat_id.clone(),
                                            predicate_id: pred_id.clone(),
                                            value_number: None,
                                            value_text: None,
                                            value_bool: None,
                                            value_entity_id: Some(target_sid),
                                            observed_at: created_iso.clone(),
                                            note: None,
                                            meta_json: None,
                                            supersedes_fact_id: None,
                                        })
                                        .is_ok()
                                    {
                                        res.facts_created += 1;
                                    }
                                }
                            }
                        }
                        ValueType::Text
                        | ValueType::Time
                        | ValueType::Datetime
                        | ValueType::Url
                        | ValueType::Email
                        | ValueType::Phone
                        | ValueType::Select
                        | ValueType::MultiSelect => {
                            let resolved_text = if rel_fmt == 3 || rel_fmt == 11 {
                                let labels: Vec<String> = extract_string_list(val)
                                    .into_iter()
                                    .map(|s| {
                                        meta.options_by_id
                                            .get(&s)
                                            .cloned()
                                            .unwrap_or(s)
                                    })
                                    .collect();
                                if labels.is_empty() {
                                    None
                                } else {
                                    Some(labels.join(", "))
                                }
                            } else {
                                json_to_display_text(val)
                            };
                            if let Some(txt) = resolved_text.filter(|s| !s.trim().is_empty()) {
                                if self
                                    .record_fact(RecordFactInput {
                                        subject_id: seshat_id.clone(),
                                        predicate_id: pred_id.clone(),
                                        value_number: None,
                                        value_text: Some(txt),
                                        value_bool: None,
                                        value_entity_id: None,
                                        observed_at: created_iso.clone(),
                                        note: None,
                                        meta_json: None,
                                        supersedes_fact_id: None,
                                    })
                                    .is_ok()
                                {
                                    res.facts_created += 1;
                                }
                            }
                        }
                    }
                }
            }
        }

        on_progress(AnytypeImportProgress {
            stage: "done".into(),
            message: format!(
                "Abgeschlossen: {} Objekte, {} Facts, {} Anhänge importiert.",
                res.entities_created, res.facts_created, res.attachments_created
            ),
            current: res.entities_created,
            total: res.entities_created,
            percent: 100,
        });

        Ok(res)
    }

    fn allocate_unique_slug(&self, title: &str) -> Result<String> {
        let base = simple_slug(title);
        let existing: HashSet<String> = self
            .list_predicates()?
            .into_iter()
            .chain(self.list_archived_predicates()?)
            .map(|p| p.slug)
            .collect();
        if !existing.contains(&base) {
            return Ok(base);
        }
        for i in 2..1000 {
            let candidate = format!("{base}-{i}");
            if !existing.contains(&candidate) {
                return Ok(candidate);
            }
        }
        Ok(format!("{base}-{}", &uuid::Uuid::new_v4().to_string()[..6]))
    }
}

// ==================== Block Tree -> TipTap JSON Conversion ====================

fn convert_blocks_to_tiptap(
    data: &JsonValue,
    obj_map: &HashMap<String, (String, String, String)>,
    file_map: &HashMap<String, (String, String, String)>,
    db: &SeshatDb,
) -> JsonValue {
    let Some(blocks) = data.get("blocks").and_then(|b| b.as_array()) else {
        return json!({ "type": "doc", "content": [{ "type": "paragraph" }] });
    };

    let by_id: HashMap<&str, &JsonValue> = blocks
        .iter()
        .filter_map(|b| b.get("id").and_then(|s| s.as_str()).map(|id| (id, b)))
        .collect();

    let root = blocks
        .iter()
        .find(|b| b.get("smartblock").is_some())
        .or_else(|| blocks.first());

    let mut flat_nodes: Vec<JsonValue> = Vec::new();
    let mut visited = HashSet::new();

    if let Some(root_block) = root {
        if let Some(children) = root_block.get("childrenIds").and_then(|c| c.as_array()) {
            for cid in children.iter().filter_map(|c| c.as_str()) {
                if cid == "header" || cid == "featuredRelations" {
                    continue;
                }
                walk_block(cid, &by_id, &mut visited, &mut flat_nodes, obj_map, file_map, db);
            }
        }
    }

    // Group consecutive list/task items cleanly
    let grouped = group_list_nodes(flat_nodes);
    if grouped.is_empty() {
        json!({ "type": "doc", "content": [{ "type": "paragraph" }] })
    } else {
        json!({ "type": "doc", "content": grouped })
    }
}

fn walk_block<'a>(
    block_id: &'a str,
    by_id: &HashMap<&'a str, &'a JsonValue>,
    visited: &mut HashSet<String>,
    out: &mut Vec<JsonValue>,
    obj_map: &HashMap<String, (String, String, String)>,
    file_map: &HashMap<String, (String, String, String)>,
    db: &SeshatDb,
) {
    if !visited.insert(block_id.to_string()) {
        return;
    }
    let Some(block) = by_id.get(block_id) else {
        return;
    };

    if let Some(text_obj) = block.get("text") {
        let style = text_obj
            .get("style")
            .and_then(|s| s.as_str())
            .unwrap_or("Paragraph");
        let raw_text = text_obj.get("text").and_then(|s| s.as_str()).unwrap_or("");
        let marks = text_obj
            .pointer("/marks/marks")
            .and_then(|m| m.as_array())
            .cloned()
            .unwrap_or_default();
        let checked = text_obj
            .get("checked")
            .and_then(|b| b.as_bool())
            .unwrap_or(false);

        if style == "Title" {
            // Skip duplicate header title block
        } else if !raw_text.trim().is_empty() || !marks.is_empty() || style == "Checkbox" {
            let inline = build_inline_content(raw_text, &marks, obj_map, db);
            match style {
                "Header1" => out.push(json!({
                    "type": "heading",
                    "attrs": { "level": 1 },
                    "content": inline
                })),
                "Header2" => out.push(json!({
                    "type": "heading",
                    "attrs": { "level": 2 },
                    "content": inline
                })),
                "Header3" => out.push(json!({
                    "type": "heading",
                    "attrs": { "level": 3 },
                    "content": inline
                })),
                "Marked" => out.push(json!({
                    "type": "__bullet",
                    "content": [{ "type": "paragraph", "content": inline }]
                })),
                "Numbered" => out.push(json!({
                    "type": "__ordered",
                    "content": [{ "type": "paragraph", "content": inline }]
                })),
                "Checkbox" => out.push(json!({
                    "type": "__task",
                    "attrs": { "checked": checked },
                    "content": [{ "type": "paragraph", "content": inline }]
                })),
                "Quote" | "Callout" => out.push(json!({
                    "type": "blockquote",
                    "content": [{ "type": "paragraph", "content": inline }]
                })),
                "Code" => out.push(json!({
                    "type": "codeBlock",
                    "content": [{ "type": "text", "text": raw_text }]
                })),
                _ => out.push(json!({
                    "type": "paragraph",
                    "content": inline
                })),
            }
        }
    } else if let Some(file_obj) = block.get("file") {
        if let Some(target_fid) = file_obj.get("targetObjectId").and_then(|s| s.as_str()) {
            if let Some((att_id, fname, mime)) = file_map.get(target_fid) {
                if mime.starts_with("image/") {
                    out.push(json!({
                        "type": "seshatImage",
                        "attrs": {
                            "attachmentId": att_id,
                            "filename": fname,
                            "caption": ""
                        }
                    }));
                } else {
                    out.push(json!({
                        "type": "paragraph",
                        "content": [{ "type": "text", "text": format!("📎 {fname}") }]
                    }));
                }
            }
        }
    } else if let Some(link_obj) = block.get("link") {
        if let Some(target_at_id) = link_obj.get("targetBlockId").and_then(|s| s.as_str()) {
            if let Some((sid, label, icon)) = resolve_mention_target(target_at_id, obj_map, db) {
                out.push(json!({
                    "type": "paragraph",
                    "content": [{
                        "type": "seshatMention",
                        "attrs": { "id": sid, "label": label, "icon": icon }
                    }]
                }));
            }
        }
    } else if let Some(bm) = block.get("bookmark") {
        let url = bm.get("url").and_then(|s| s.as_str()).unwrap_or("");
        let title = bm.get("title").and_then(|s| s.as_str()).unwrap_or(url);
        if !url.is_empty() {
            let line = if title != url && !title.is_empty() {
                format!("🔗 {title} — {url}")
            } else {
                format!("🔗 {url}")
            };
            out.push(json!({
                "type": "paragraph",
                "content": [{ "type": "text", "text": line }]
            }));
        }
    } else if block.get("div").is_some() {
        out.push(json!({ "type": "horizontalRule" }));
    }

    if let Some(children) = block.get("childrenIds").and_then(|c| c.as_array()) {
        for cid in children.iter().filter_map(|c| c.as_str()) {
            if cid != "header" && cid != "featuredRelations" {
                walk_block(cid, by_id, visited, out, obj_map, file_map, db);
            }
        }
    }
}

fn resolve_mention_target(
    anytype_id: &str,
    obj_map: &HashMap<String, (String, String, String)>,
    db: &SeshatDb,
) -> Option<(String, String, String)> {
    if let Some(hit) = obj_map.get(anytype_id) {
        return Some(hit.clone());
    }
    if let Ok(Some(sid)) = db.get_import_mapping(IMPORT_SOURCE, anytype_id) {
        if let Ok(ent) = db.get_entity(&sid) {
            return Some((ent.id, ent.title, ent.icon));
        }
    }
    None
}

fn build_inline_content(
    raw_text: &str,
    marks: &[JsonValue],
    obj_map: &HashMap<String, (String, String, String)>,
    db: &SeshatDb,
) -> Vec<JsonValue> {
    let chars: Vec<char> = raw_text.chars().collect();
    if chars.is_empty() {
        return Vec::new();
    }
    if marks.is_empty() {
        return vec![json!({ "type": "text", "text": raw_text })];
    }

    // Collect boundary cut points
    let mut cuts: Vec<usize> = vec![0, chars.len()];
    for m in marks {
        if let Some(r) = m.get("range") {
            let from = r.get("from").and_then(|n| n.as_u64()).unwrap_or(0) as usize;
            let to = r.get("to").and_then(|n| n.as_u64()).unwrap_or(0) as usize;
            cuts.push(from.min(chars.len()));
            cuts.push(to.min(chars.len()));
        }
    }
    cuts.sort_unstable();
    cuts.dedup();

    let mut nodes: Vec<JsonValue> = Vec::new();
    let mut emitted_mentions: HashSet<(usize, usize)> = HashSet::new();

    for win in cuts.windows(2) {
        let (a, b) = (win[0], win[1]);
        if a >= b {
            continue;
        }
        let seg: String = chars[a..b].iter().collect();

        // Check if this segment is covered by a Mention / Object mark pointing to an imported entity
        let mut handled_mention = false;
        for m in marks {
            let mtype = m.get("type").and_then(|s| s.as_str()).unwrap_or("");
            if mtype == "Mention" || mtype == "Object" {
                let mf = m.pointer("/range/from").and_then(|n| n.as_u64()).unwrap_or(0) as usize;
                let mt = m.pointer("/range/to").and_then(|n| n.as_u64()).unwrap_or(0) as usize;
                if a >= mf && b <= mt {
                    if let Some(target_at_id) = m.get("param").and_then(|s| s.as_str()) {
                        if let Some((sid, label, icon)) =
                            resolve_mention_target(target_at_id, obj_map, db)
                        {
                            if emitted_mentions.insert((mf, mt)) {
                                nodes.push(json!({
                                    "type": "seshatMention",
                                    "attrs": { "id": sid, "label": label, "icon": icon }
                                }));
                            }
                            handled_mention = true;
                            break;
                        }
                    }
                }
            }
        }
        if handled_mention {
            continue;
        }

        let mut tiptap_marks: Vec<JsonValue> = Vec::new();
        let mut link_url: Option<String> = None;
        for m in marks {
            let mf = m.pointer("/range/from").and_then(|n| n.as_u64()).unwrap_or(0) as usize;
            let mt = m.pointer("/range/to").and_then(|n| n.as_u64()).unwrap_or(0) as usize;
            if a >= mf && b <= mt {
                match m.get("type").and_then(|s| s.as_str()).unwrap_or("") {
                    "Bold" => tiptap_marks.push(json!({ "type": "bold" })),
                    "Italic" => tiptap_marks.push(json!({ "type": "italic" })),
                    "Strikethrough" => tiptap_marks.push(json!({ "type": "strike" })),
                    "Keyboard" => tiptap_marks.push(json!({ "type": "code" })),
                    "Link" => {
                        if b == mt.min(chars.len()) {
                            if let Some(url) = m
                                .get("param")
                                .and_then(|s| s.as_str())
                                .filter(|s| !s.is_empty() && !seg.contains(s))
                            {
                                link_url = Some(url.to_string());
                            }
                        }
                    }
                    _ => {}
                }
            }
        }

        if tiptap_marks.is_empty() {
            nodes.push(json!({ "type": "text", "text": seg }));
        } else {
            nodes.push(json!({ "type": "text", "marks": tiptap_marks, "text": seg }));
        }
        if let Some(url) = link_url {
            nodes.push(json!({ "type": "text", "text": format!(" ({url})") }));
        }
    }

    nodes
}

fn group_list_nodes(flat: Vec<JsonValue>) -> Vec<JsonValue> {
    let mut out: Vec<JsonValue> = Vec::new();
    for node in flat {
        let ntype = node.get("type").and_then(|s| s.as_str()).unwrap_or("");
        match ntype {
            "__bullet" => {
                let item = json!({ "type": "listItem", "content": node["content"] });
                if let Some(last) = out.last_mut() {
                    if last.get("type").and_then(|s| s.as_str()) == Some("bulletList") {
                        last["content"].as_array_mut().unwrap().push(item);
                        continue;
                    }
                }
                out.push(json!({ "type": "bulletList", "content": [item] }));
            }
            "__ordered" => {
                let item = json!({ "type": "listItem", "content": node["content"] });
                if let Some(last) = out.last_mut() {
                    if last.get("type").and_then(|s| s.as_str()) == Some("orderedList") {
                        last["content"].as_array_mut().unwrap().push(item);
                        continue;
                    }
                }
                out.push(json!({ "type": "orderedList", "content": [item] }));
            }
            "__task" => {
                let item = json!({
                    "type": "taskItem",
                    "attrs": node["attrs"],
                    "content": node["content"]
                });
                if let Some(last) = out.last_mut() {
                    if last.get("type").and_then(|s| s.as_str()) == Some("taskList") {
                        last["content"].as_array_mut().unwrap().push(item);
                        continue;
                    }
                }
                out.push(json!({ "type": "taskList", "content": [item] }));
            }
            _ => out.push(node),
        }
    }
    out
}

fn doc_has_content(doc: &JsonValue) -> bool {
    doc.get("content")
        .and_then(|c| c.as_array())
        .is_some_and(|arr| {
            !(arr.len() == 1
                && arr[0].get("type").and_then(|s| s.as_str()) == Some("paragraph")
                && arr[0].get("content").is_none())
        })
}

// ==================== Helpers ====================

fn is_non_empty_json(val: &JsonValue) -> bool {
    match val {
        JsonValue::Null => false,
        JsonValue::String(s) => !s.trim().is_empty(),
        JsonValue::Array(a) => !a.is_empty(),
        _ => true,
    }
}

fn extract_string_list(val: &JsonValue) -> Vec<String> {
    match val {
        JsonValue::String(s) if !s.trim().is_empty() => vec![s.trim().to_string()],
        JsonValue::Array(arr) => arr
            .iter()
            .filter_map(|v| v.as_str().map(str::trim).filter(|s| !s.is_empty()).map(str::to_string))
            .collect(),
        _ => Vec::new(),
    }
}

fn json_to_f64(val: &JsonValue) -> Option<f64> {
    if let Some(n) = val.as_f64() {
        return Some(n);
    }
    if let Some(s) = val.as_str() {
        let cleaned = s.trim().replace(',', ".");
        return cleaned.parse::<f64>().ok();
    }
    None
}

fn json_to_display_text(val: &JsonValue) -> Option<String> {
    match val {
        JsonValue::String(s) => Some(s.trim().to_string()),
        JsonValue::Number(n) => Some(n.to_string()),
        JsonValue::Bool(b) => Some(if *b { "Ja".into() } else { "Nein".into() }),
        JsonValue::Array(arr) => {
            let parts: Vec<String> = arr.iter().filter_map(json_to_display_text).collect();
            if parts.is_empty() {
                None
            } else {
                Some(parts.join(", "))
            }
        }
        _ => None,
    }
}

fn unix_to_rfc3339(ts: i64) -> Option<String> {
    if ts <= 0 {
        return None;
    }
    DateTime::<Utc>::from_timestamp(ts, 0).map(|dt| dt.to_rfc3339())
}

fn unix_to_iso_date(ts: i64) -> Option<String> {
    if ts <= 0 {
        return None;
    }
    DateTime::<Utc>::from_timestamp(ts, 0).map(|dt| dt.format("%Y-%m-%d").to_string())
}

fn simple_slug(input: &str) -> String {
    let mut out = String::new();
    let mut prev_dash = false;
    for ch in input.trim().to_lowercase().chars() {
        let mapped = match ch {
            'ä' => Some("ae"),
            'ö' => Some("oe"),
            'ü' => Some("ue"),
            'ß' => Some("ss"),
            _ => None,
        };
        if let Some(m) = mapped {
            out.push_str(m);
            prev_dash = false;
        } else if ch.is_ascii_alphanumeric() {
            out.push(ch);
            prev_dash = false;
        } else if !prev_dash && !out.is_empty() {
            out.push('-');
            prev_dash = true;
        }
    }
    let trimmed = out.trim_matches('-').to_string();
    if trimmed.is_empty() {
        "prop".into()
    } else {
        trimmed
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preview_and_import_anytype_directory_is_complete_and_idempotent() {
        let dir = std::env::temp_dir().join(format!("seshat-anytype-test-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(dir.join("types")).unwrap();
        std::fs::create_dir_all(dir.join("relations")).unwrap();
        std::fs::create_dir_all(dir.join("relationsOptions")).unwrap();
        std::fs::create_dir_all(dir.join("objects")).unwrap();
        std::fs::create_dir_all(dir.join("filesObjects")).unwrap();
        std::fs::create_dir_all(dir.join("files")).unwrap();

        // Type: Artikel
        std::fs::write(
            dir.join("types/t1.pb.json"),
            serde_json::to_string(&json!({
                "snapshot": { "data": { "details": {
                    "id": "type-artikel",
                    "name": "Artikel",
                    "iconEmoji": "🛒",
                    "recommendedRelations": ["rel-price", "rel-platform"]
                }}}
            }))
            .unwrap(),
        )
        .unwrap();

        // Relations
        std::fs::write(
            dir.join("relations/r1.pb.json"),
            serde_json::to_string(&json!({
                "snapshot": { "data": { "details": {
                    "id": "rel-price",
                    "relationKey": "k_price",
                    "name": "Kaufpreis",
                    "relationFormat": 2
                }}}
            }))
            .unwrap(),
        )
        .unwrap();
        std::fs::write(
            dir.join("relations/r2.pb.json"),
            serde_json::to_string(&json!({
                "snapshot": { "data": { "details": {
                    "id": "rel-platform",
                    "relationKey": "k_platform",
                    "name": "Plattform",
                    "relationFormat": 3
                }}}
            }))
            .unwrap(),
        )
        .unwrap();

        // Option
        std::fs::write(
            dir.join("relationsOptions/o1.pb.json"),
            serde_json::to_string(&json!({
                "snapshot": { "data": { "details": {
                    "id": "opt-ebay",
                    "name": "eBay"
                }}}
            }))
            .unwrap(),
        )
        .unwrap();

        // File + FileObject
        std::fs::write(dir.join("files/beleg.png"), b"fakepngbytes").unwrap();
        std::fs::write(
            dir.join("filesObjects/f1.pb.json"),
            serde_json::to_string(&json!({
                "snapshot": { "data": { "details": {
                    "id": "file-1",
                    "name": "beleg.png",
                    "source": "files/beleg.png",
                    "fileMimeType": "image/png"
                }}}
            }))
            .unwrap(),
        )
        .unwrap();

        // Object
        std::fs::write(
            dir.join("objects/obj1.pb.json"),
            serde_json::to_string(&json!({
                "snapshot": { "data": {
                    "details": {
                        "id": "obj-1",
                        "type": "type-artikel",
                        "name": "Hundejacke Blau",
                        "k_price": 49.90,
                        "k_platform": "opt-ebay",
                        "createdDate": 1777155628
                    },
                    "blocks": [
                        { "id": "root", "smartblock": {}, "childrenIds": ["b1", "b2", "b3"] },
                        { "id": "b1", "childrenIds": [], "text": { "style": "Checkbox", "text": "Größe passt", "checked": true, "marks": { "marks": [] } } },
                        { "id": "b2", "childrenIds": [], "text": { "style": "Paragraph", "text": "Super Stoff", "marks": { "marks": [{ "type": "Bold", "range": { "from": 0, "to": 5 } }] } } },
                        { "id": "b3", "childrenIds": [], "file": { "targetObjectId": "file-1" } }
                    ]
                }}
            }))
            .unwrap(),
        )
        .unwrap();

        let db = SeshatDb::open_in_memory().unwrap();
        let preview = db.preview_anytype_export(dir.to_str().unwrap()).unwrap();
        assert_eq!(preview.total_objects, 1);
        assert_eq!(preview.types.len(), 1);
        assert_eq!(preview.types[0].name, "Artikel");
        assert_eq!(preview.types[0].media_count, 1);

        let res = db
            .import_anytype_export(AnytypeImportInput {
                path: dir.to_str().unwrap().to_string(),
                selected_type_ids: vec!["type-artikel".into()],
                include_media: true,
                skip_existing: true,
            })
            .unwrap();
        assert_eq!(res.types_created, 1);
        assert_eq!(res.predicates_created, 2);
        assert_eq!(res.entities_created, 1);
        assert_eq!(res.facts_created, 2);
        assert_eq!(res.attachments_created, 1);

        let ov = db.workspace_overview().unwrap();
        let jacket = ov.entities.iter().find(|e| e.title == "Hundejacke Blau").unwrap();
        let detail = db.get_entity_detail(&jacket.id).unwrap();
        assert_eq!(detail.attachments.len(), 1);
        assert!(detail
            .properties
            .iter()
            .any(|p| p.predicate.title == "Plattform" && p.latest_fact.as_ref().unwrap().value_text.as_deref() == Some("eBay")));

        // Re-running import must be idempotent (skip existing)
        let res2 = db
            .import_anytype_export(AnytypeImportInput {
                path: dir.to_str().unwrap().to_string(),
                selected_type_ids: vec!["type-artikel".into()],
                include_media: true,
                skip_existing: true,
            })
            .unwrap();
        assert_eq!(res2.entities_created, 0);
        assert_eq!(res2.entities_skipped, 1);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn real_anytype_zip_smoke_test_when_env_set() {
        let Ok(zip_path) = std::env::var("SESHAT_TEST_ANYTYPE_ZIP") else {
            return;
        };
        let db = SeshatDb::open_in_memory().unwrap();
        let preview = db.preview_anytype_export(&zip_path).expect("preview zip");
        assert!(preview.total_objects > 100);
        let artikel = preview
            .types
            .iter()
            .find(|t| t.name == "Artikel")
            .expect("Artikel type in real zip");
        let journal = preview
            .types
            .iter()
            .find(|t| t.name == "Journal")
            .expect("Journal type in real zip");
        let res = db
            .import_anytype_export(AnytypeImportInput {
                path: zip_path,
                selected_type_ids: vec![artikel.anytype_id.clone(), journal.anytype_id.clone()],
                include_media: true,
                skip_existing: true,
            })
            .expect("import Artikel + Journal");
        eprintln!(
            "Real ZIP smoke test OK: total_in_zip={}, imported_entities={}, facts={}, attachments={}, warnings={}",
            preview.total_objects,
            res.entities_created,
            res.facts_created,
            res.attachments_created,
            res.warnings.len()
        );
        assert_eq!(res.entities_created, artikel.object_count + journal.object_count);
    }
}
