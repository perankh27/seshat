use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value as JsonValue};

use crate::db::{SeshatDb, MAX_ATTACHMENT_BYTES};
use crate::models::{
    AddAttachmentInput, CreateEntityInput, CreatePredicateInput, EntityKind, RecordFactInput,
    TemporalMode, UpdateEntityInput, ValueType,
};
use crate::util::{base64_encode, extract_wiki_links};
use crate::{CoreError, Result};

const SOURCE_NAME: &str = "obsidian";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ObsidianTypeBucket {
    pub name: String,
    pub count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ObsidianPreview {
    pub source_path: String,
    pub markdown_count: usize,
    pub already_imported_count: usize,
    pub media_count: usize,
    pub media_bytes: u64,
    pub detected_types: Vec<ObsidianTypeBucket>,
    pub detected_properties: Vec<String>,
    pub wiki_link_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ObsidianImportInput {
    pub path: String,
    #[serde(default)]
    pub default_type_name: Option<String>,
    #[serde(default = "default_true")]
    pub use_folders_as_types: bool,
    #[serde(default = "default_true")]
    pub use_tags_as_types: bool,
    #[serde(default = "default_true")]
    pub import_frontmatter_facts: bool,
    #[serde(default = "default_true")]
    pub include_media: bool,
    #[serde(default = "default_true")]
    pub skip_existing: bool,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ObsidianImportResult {
    pub types_created: usize,
    pub types_reused: usize,
    pub predicates_created: usize,
    pub predicates_reused: usize,
    pub entities_created: usize,
    pub entities_skipped: usize,
    pub facts_created: usize,
    pub attachments_created: usize,
    pub attachments_skipped: usize,
    pub links_resolved: usize,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone)]
enum YamlVal {
    Scalar(String),
    List(Vec<String>),
}

#[derive(Debug, Clone)]
struct ParsedMarkdownNote {
    rel_path: String,
    stem: String,
    title: String,
    icon: Option<String>,
    top_folder: Option<String>,
    yaml_types: Vec<String>,
    yaml_tags: Vec<String>,
    frontmatter: BTreeMap<String, YamlVal>,
    body: String,
}

#[derive(Debug, Clone)]
struct ScannedVault {
    root: PathBuf,
    notes: Vec<ParsedMarkdownNote>,
    media_files: Vec<(String, PathBuf, u64)>, // (rel_path, abs_path, size)
}

fn expand_path(raw: &str) -> PathBuf {
    let trimmed = raw.trim();
    if let Some(rest) = trimmed.strip_prefix("~/") {
        if let Ok(home) = std::env::var("HOME") {
            return PathBuf::from(home).join(rest);
        }
    }
    PathBuf::from(trimmed)
}

fn is_ignored_dir(name: &str) -> bool {
    name.starts_with('.') || name == "node_modules" || name == "__MACOSX"
}

fn is_supported_media(ext: &str) -> bool {
    matches!(
        ext,
        "png" | "jpg" | "jpeg" | "webp" | "gif" | "svg" | "pdf" | "txt" | "csv" | "json"
    )
}

fn mime_for_ext(ext: &str) -> &'static str {
    match ext {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "gif" => "image/gif",
        "svg" => "image/svg+xml",
        "pdf" => "application/pdf",
        "txt" => "text/plain",
        "csv" => "text/csv",
        "json" => "application/json",
        _ => "application/octet-stream",
    }
}

fn walk_vault(root: &Path) -> Result<ScannedVault> {
    if !root.exists() {
        return Err(CoreError::InvalidInput(format!(
            "Pfad existiert nicht: {}",
            root.display()
        )));
    }
    if !root.is_dir() {
        return Err(CoreError::InvalidInput(format!(
            "Bitte einen Ordner (Obsidian-Vault / Markdown-Verzeichnis) angeben: {}",
            root.display()
        )));
    }

    let mut notes = Vec::new();
    let mut media_files = Vec::new();
    let mut stack = vec![root.to_path_buf()];

    while let Some(dir) = stack.pop() {
        let Ok(entries) = fs::read_dir(&dir) else {
            continue;
        };
        let mut children: Vec<PathBuf> = entries.flatten().map(|e| e.path()).collect();
        children.sort();
        for path in children {
            let fname = path
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or_default();
            if path.is_dir() {
                if !is_ignored_dir(fname) {
                    stack.push(path);
                }
                continue;
            }
            let rel = path
                .strip_prefix(root)
                .unwrap_or(&path)
                .to_string_lossy()
                .replace('\\', "/");
            let ext = path
                .extension()
                .and_then(|s| s.to_str())
                .unwrap_or("")
                .to_lowercase();
            if ext == "md" || ext == "markdown" {
                if let Ok(raw) = fs::read_to_string(&path) {
                    notes.push(parse_markdown_file(&rel, &path, &raw));
                }
            } else if is_supported_media(&ext) {
                let sz = fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
                media_files.push((rel, path, sz));
            }
        }
    }

    notes.sort_by(|a, b| a.rel_path.cmp(&b.rel_path));
    Ok(ScannedVault {
        root: root.to_path_buf(),
        notes,
        media_files,
    })
}

fn strip_quotes(s: &str) -> String {
    let t = s.trim();
    if t.len() >= 2
        && ((t.starts_with('"') && t.ends_with('"')) || (t.starts_with('\'') && t.ends_with('\'')))
    {
        t[1..t.len() - 1].trim().to_string()
    } else {
        t.to_string()
    }
}

fn parse_frontmatter(raw: &str) -> (BTreeMap<String, YamlVal>, String) {
    let normalized = raw.replace("\r\n", "\n");
    let stripped = normalized.strip_prefix('\u{feff}').unwrap_or(&normalized);
    if !stripped.starts_with("---\n") {
        return (BTreeMap::new(), stripped.to_string());
    }
    let rest = &stripped[4..];
    let Some(end_idx) = rest.find("\n---") else {
        return (BTreeMap::new(), stripped.to_string());
    };
    let yaml_block = &rest[..end_idx];
    let after_marker = &rest[end_idx + 4..];
    let body = after_marker
        .strip_prefix('\n')
        .unwrap_or(after_marker)
        .to_string();

    let mut map: BTreeMap<String, YamlVal> = BTreeMap::new();
    let mut current_list_key: Option<String> = None;

    for line in yaml_block.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        if let Some(item_rest) = trimmed.strip_prefix("- ") {
            if let Some(ref key) = current_list_key {
                let val = strip_quotes(item_rest);
                if !val.is_empty() {
                    match map.entry(key.clone()) {
                        std::collections::btree_map::Entry::Occupied(mut occ) => {
                            if let YamlVal::List(list) = occ.get_mut() {
                                list.push(val);
                            }
                        }
                        std::collections::btree_map::Entry::Vacant(vac) => {
                            vac.insert(YamlVal::List(vec![val]));
                        }
                    }
                }
            }
            continue;
        }

        current_list_key = None;
        let Some((raw_k, raw_v)) = line.split_once(':') else {
            continue;
        };
        let key = raw_k.trim().to_string();
        if key.is_empty() || key.contains(' ') {
            continue;
        }
        let v = raw_v.trim();
        if v.is_empty() {
            current_list_key = Some(key.clone());
            map.insert(key, YamlVal::List(Vec::new()));
        } else if v.starts_with('[') && v.ends_with(']') {
            let items: Vec<String> = v[1..v.len() - 1]
                .split(',')
                .map(strip_quotes)
                .filter(|s| !s.is_empty())
                .collect();
            map.insert(key, YamlVal::List(items));
        } else {
            map.insert(key, YamlVal::Scalar(strip_quotes(v)));
        }
    }

    (map, body)
}

fn parse_markdown_file(rel_path: &str, abs_path: &Path, raw: &str) -> ParsedMarkdownNote {
    let stem = abs_path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("Notiz")
        .trim()
        .to_string();
    let top_folder = rel_path
        .split('/')
        .next()
        .filter(|_| rel_path.contains('/'))
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    let (frontmatter, body) = parse_frontmatter(raw);

    let mut title = stem.clone();
    let mut icon = None;
    let mut yaml_types = Vec::new();
    let mut yaml_tags = Vec::new();

    for (k, v) in &frontmatter {
        let low = k.to_lowercase();
        match low.as_str() {
            "title" | "titel" => {
                if let YamlVal::Scalar(s) = v {
                    if !s.trim().is_empty() {
                        title = s.trim().to_string();
                    }
                }
            }
            "icon" | "emoji" => {
                if let YamlVal::Scalar(s) = v {
                    if !s.trim().is_empty() {
                        icon = Some(s.trim().to_string());
                    }
                }
            }
            "type" | "types" | "typ" | "category" | "kategorie" => match v {
                YamlVal::Scalar(s) if !s.trim().is_empty() => yaml_types.push(s.trim().to_string()),
                YamlVal::List(items) => {
                    for it in items {
                        if !it.trim().is_empty() {
                            yaml_types.push(it.trim().to_string());
                        }
                    }
                }
                _ => {}
            },
            "tag" | "tags" => match v {
                YamlVal::Scalar(s) => {
                    for part in s.split(|c: char| c == ',' || c.is_whitespace()) {
                        let clean = part.trim().trim_start_matches('#').trim();
                        if !clean.is_empty() {
                            yaml_tags.push(clean.to_string());
                        }
                    }
                }
                YamlVal::List(items) => {
                    for it in items {
                        let clean = it.trim().trim_start_matches('#').trim();
                        if !clean.is_empty() {
                            yaml_tags.push(clean.to_string());
                        }
                    }
                }
            },
            _ => {}
        }
    }

    ParsedMarkdownNote {
        rel_path: rel_path.to_string(),
        stem,
        title,
        icon,
        top_folder,
        yaml_types,
        yaml_tags,
        frontmatter,
        body,
    }
}

fn is_reserved_frontmatter_key(key: &str) -> bool {
    matches!(
        key.to_lowercase().as_str(),
        "title"
            | "titel"
            | "icon"
            | "emoji"
            | "type"
            | "types"
            | "typ"
            | "category"
            | "kategorie"
            | "tag"
            | "tags"
            | "aliases"
            | "alias"
            | "cssclasses"
            | "cssclass"
            | "publish"
    )
}

fn infer_value_type(raw: &str) -> (ValueType, Option<f64>, Option<bool>, Option<String>) {
    let trimmed = raw.trim();
    if trimmed.eq_ignore_ascii_case("true") || trimmed.eq_ignore_ascii_case("false") {
        return (
            ValueType::Boolean,
            None,
            Some(trimmed.eq_ignore_ascii_case("true")),
            None,
        );
    }
    if trimmed.len() == 10
        && trimmed.as_bytes()[4] == b'-'
        && trimmed.as_bytes()[7] == b'-'
        && trimmed[0..4].chars().all(|c| c.is_ascii_digit())
        && trimmed[5..7].chars().all(|c| c.is_ascii_digit())
        && trimmed[8..10].chars().all(|c| c.is_ascii_digit())
    {
        return (ValueType::Date, None, None, Some(trimmed.to_string()));
    }
    if let Ok(num) = trimmed.replace(',', ".").parse::<f64>() {
        if num.is_finite() {
            return (ValueType::Number, Some(num), None, None);
        }
    }
    (ValueType::Text, None, None, Some(trimmed.to_string()))
}

fn pretty_prop_title(key: &str) -> String {
    let mut chars = key.replace('_', " ").replace('-', " ");
    if let Some(first) = chars.get_mut(0..1) {
        first.make_ascii_uppercase();
    }
    chars
}

impl SeshatDb {
    fn lookup_obsidian_import_id(&self, rel_path: &str) -> Result<Option<String>> {
        self.get_import_mapping(SOURCE_NAME, rel_path)
    }

    fn save_obsidian_import_id(&self, rel_path: &str, seshat_id: &str) -> Result<()> {
        self.set_import_mapping(SOURCE_NAME, rel_path, seshat_id)
    }

    pub fn preview_obsidian_vault(&self, raw_path: &str) -> Result<ObsidianPreview> {
        let root = expand_path(raw_path);
        let vault = walk_vault(&root)?;

        let mut already_imported_count = 0usize;
        let mut type_counts: BTreeMap<String, usize> = BTreeMap::new();
        let mut prop_keys: BTreeSet<String> = BTreeSet::new();
        let mut wiki_link_count = 0usize;

        for note in &vault.notes {
            if self.lookup_obsidian_import_id(&note.rel_path)?.is_some() {
                already_imported_count += 1;
            }
            let mut note_buckets: BTreeSet<String> = BTreeSet::new();
            for t in &note.yaml_types {
                note_buckets.insert(t.clone());
            }
            for tag in &note.yaml_tags {
                note_buckets.insert(tag.clone());
            }
            if let Some(ref folder) = note.top_folder {
                note_buckets.insert(folder.clone());
            }
            for b in note_buckets {
                *type_counts.entry(b).or_insert(0) += 1;
            }
            for key in note.frontmatter.keys() {
                if !is_reserved_frontmatter_key(key) {
                    prop_keys.insert(key.clone());
                }
            }
            wiki_link_count += extract_wiki_links(&note.body.replace("![[", "")).len();
        }

        let mut detected_types: Vec<ObsidianTypeBucket> = type_counts
            .into_iter()
            .map(|(name, count)| ObsidianTypeBucket { name, count })
            .collect();
        detected_types.sort_by(|a, b| b.count.cmp(&a.count).then_with(|| a.name.cmp(&b.name)));

        let media_bytes = vault.media_files.iter().map(|(_, _, sz)| *sz).sum();

        Ok(ObsidianPreview {
            source_path: vault.root.to_string_lossy().to_string(),
            markdown_count: vault.notes.len(),
            already_imported_count,
            media_count: vault.media_files.len(),
            media_bytes,
            detected_types,
            detected_properties: prop_keys.into_iter().collect(),
            wiki_link_count,
        })
    }

    pub fn import_obsidian_vault(&self, input: ObsidianImportInput) -> Result<ObsidianImportResult> {
        let root = expand_path(&input.path);
        let vault = walk_vault(&root)?;

        let mut types_created = 0usize;
        let mut types_reused = 0usize;
        let mut predicates_created = 0usize;
        let mut predicates_reused = 0usize;
        let mut entities_created = 0usize;
        let mut entities_skipped = 0usize;
        let mut facts_created = 0usize;
        let mut attachments_created = 0usize;
        let mut attachments_skipped = 0usize;
        let mut links_resolved = 0usize;
        let mut warnings = Vec::new();

        // Build caches for existing types, predicates, entities, and vault media
        let mut type_by_lower: HashMap<String, (String, String)> = HashMap::new();
        for t in self.list_type_badges()? {
            type_by_lower.insert(t.title.trim().to_lowercase(), (t.id, t.icon));
        }
        let mut pred_by_lower: HashMap<String, (String, ValueType)> = HashMap::new();
        for p in self.list_predicates()? {
            pred_by_lower.insert(p.title.trim().to_lowercase(), (p.id.clone(), p.value_type));
            pred_by_lower.insert(p.slug.trim().to_lowercase(), (p.id, p.value_type));
        }

        // Entity lookup for resolving [[Wiki-Links]] (existing + newly imported)
        let mut entity_lookup: HashMap<String, (String, String, String)> = HashMap::new();
        for e in self.list_entities(Some(EntityKind::Object))? {
            entity_lookup.insert(
                e.title.trim().to_lowercase(),
                (e.id, e.title, e.icon),
            );
        }

        // Media lookup by lowercase relative path and basename
        let mut media_by_rel: HashMap<String, PathBuf> = HashMap::new();
        let mut media_by_name: HashMap<String, PathBuf> = HashMap::new();
        for (rel, abs, _) in &vault.media_files {
            media_by_rel.insert(rel.to_lowercase(), abs.clone());
            if let Some(fname) = abs.file_name().and_then(|s| s.to_str()) {
                media_by_name
                    .entry(fname.to_lowercase())
                    .or_insert_with(|| abs.clone());
            }
        }

        let ensure_type = |name: &str,
                           type_by_lower: &mut HashMap<String, (String, String)>,
                           types_created: &mut usize,
                           types_reused: &mut usize|
         -> Result<(String, String)> {
            let key = name.trim().to_lowercase();
            if let Some(found) = type_by_lower.get(&key) {
                *types_reused += 1;
                return Ok(found.clone());
            }
            let icon = match key.as_str() {
                "page" | "note" | "notiz" => "📄",
                "journal" | "daily" => "📓",
                "project" | "projekt" => "📁",
                "book" | "buch" => "📚",
                "person" | "people" => "👤",
                _ => "🏷️",
            };
            let created = self.create_entity(CreateEntityInput {
                kind: EntityKind::Type,
                title: name.trim().to_string(),
                icon: Some(icon.to_string()),
                color: None,
                type_ids: None,
                doc_json: None,
            })?;
            *types_created += 1;
            let pair = (created.id, created.icon);
            type_by_lower.insert(key, pair.clone());
            Ok(pair)
        };

        let default_type_name = input
            .default_type_name
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("Page")
            .to_string();

        // ==================== Pass 1: Create Entities & Frontmatter Facts ====================
        let mut imported_notes: Vec<(String, &ParsedMarkdownNote)> = Vec::new();

        for note in &vault.notes {
            if let Some(existing_id) = self.lookup_obsidian_import_id(&note.rel_path)? {
                if input.skip_existing {
                    entities_skipped += 1;
                    // Still register in lookup so newly imported notes can link to it
                    if let Ok(detail) = self.get_entity_detail(&existing_id) {
                        let triple = (
                            detail.entity.id.clone(),
                            detail.entity.title.clone(),
                            detail.entity.icon.clone(),
                        );
                        entity_lookup.insert(note.stem.to_lowercase(), triple.clone());
                        entity_lookup.insert(note.title.to_lowercase(), triple.clone());
                        let rel_no_ext = note
                            .rel_path
                            .trim_end_matches(".md")
                            .trim_end_matches(".markdown")
                            .to_lowercase();
                        entity_lookup.insert(rel_no_ext, triple);
                    }
                    continue;
                }
            }

            let mut type_names: Vec<String> = Vec::new();
            for t in &note.yaml_types {
                if !type_names.iter().any(|x| x.eq_ignore_ascii_case(t)) {
                    type_names.push(t.clone());
                }
            }
            if input.use_folders_as_types {
                if let Some(ref folder) = note.top_folder {
                    if !type_names.iter().any(|x| x.eq_ignore_ascii_case(folder)) {
                        type_names.push(folder.clone());
                    }
                }
            }
            if input.use_tags_as_types {
                for tag in note.yaml_tags.iter().take(4) {
                    if !type_names.iter().any(|x| x.eq_ignore_ascii_case(tag)) {
                        type_names.push(tag.clone());
                    }
                }
            }
            if type_names.is_empty() {
                type_names.push(default_type_name.clone());
            }

            let mut type_ids = Vec::new();
            let mut primary_icon = note.icon.clone();
            for tn in &type_names {
                let (tid, ticon) =
                    ensure_type(tn, &mut type_by_lower, &mut types_created, &mut types_reused)?;
                if primary_icon.is_none() {
                    primary_icon = Some(ticon);
                }
                type_ids.push(tid);
            }

            let created = self.create_entity(CreateEntityInput {
                kind: EntityKind::Object,
                title: note.title.clone(),
                icon: Some(primary_icon.unwrap_or_else(|| "📄".to_string())),
                color: None,
                type_ids: Some(type_ids.clone()),
                doc_json: None,
            })?;
            self.save_obsidian_import_id(&note.rel_path, &created.id)?;
            entities_created += 1;

            let triple = (created.id.clone(), created.title.clone(), created.icon.clone());
            entity_lookup.insert(note.stem.to_lowercase(), triple.clone());
            entity_lookup.insert(note.title.to_lowercase(), triple.clone());
            let rel_no_ext = note
                .rel_path
                .trim_end_matches(".md")
                .trim_end_matches(".markdown")
                .to_lowercase();
            entity_lookup.insert(rel_no_ext, triple);

            // Frontmatter properties -> Facts
            if input.import_frontmatter_facts {
                for (raw_key, val) in &note.frontmatter {
                    if is_reserved_frontmatter_key(raw_key) {
                        continue;
                    }
                    let scalar_str = match val {
                        YamlVal::Scalar(s) => s.trim().to_string(),
                        YamlVal::List(items) => items.join(", "),
                    };
                    if scalar_str.is_empty() {
                        continue;
                    }
                    let (inferred_vt, val_num, val_bool, val_text) = infer_value_type(&scalar_str);
                    let prop_key_low = raw_key.trim().to_lowercase();
                    let (pred_id, pred_vt) = if let Some(existing) = pred_by_lower.get(&prop_key_low) {
                        predicates_reused += 1;
                        existing.clone()
                    } else {
                        let ptitle = pretty_prop_title(raw_key);
                        let p = self.create_predicate(CreatePredicateInput {
                            title: ptitle.clone(),
                            slug: None,
                            icon: Some("🏷️".into()),
                            color: None,
                            value_type: inferred_vt,
                            temporal_mode: TemporalMode::Fixed,
                            unit: None,
                            default_for_type_id: type_ids.first().cloned(),
                            default_for_type_ids: type_ids.first().cloned().map(|id| vec![id]),
                            target_type_id: None,
                            target_type_ids: None,
                            formula: None,
                            inverse_label: None,
                            cardinality: None,
                            show_as_tab: None,
                            hide_when_empty: None,
                            options: None,
                        })?;
                        predicates_created += 1;
                        let pair = (p.id.clone(), p.value_type);
                        pred_by_lower.insert(prop_key_low, pair.clone());
                        pred_by_lower.insert(ptitle.to_lowercase(), pair.clone());
                        pair
                    };

                    let (vnum, vbool, vtxt) = match pred_vt {
                        ValueType::Number | ValueType::Rating => (val_num, None, None),
                        ValueType::Boolean => (None, val_bool, None),
                        ValueType::Date
                        | ValueType::Time
                        | ValueType::Datetime
                        | ValueType::Url
                        | ValueType::Email
                        | ValueType::Phone
                        | ValueType::Select
                        | ValueType::MultiSelect
                        | ValueType::Text => (None, None, val_text.or(Some(scalar_str))),
                        ValueType::EntityRef => (None, None, None),
                    };
                    if vnum.is_some() || vbool.is_some() || vtxt.is_some() {
                        let _ = self.record_fact(RecordFactInput {
                            subject_id: created.id.clone(),
                            predicate_id: pred_id,
                            value_number: vnum,
                            value_text: vtxt,
                            value_bool: vbool,
                            value_entity_id: None,
                            observed_at: None,
                            note: None,
                            meta_json: None,
                            supersedes_fact_id: None,
                        });
                        facts_created += 1;
                    }
                }
            }

            imported_notes.push((created.id, note));
        }

        // ==================== Pass 2: Convert Markdown Bodies, Resolve [[Links]] & Embed Media ====================
        for (entity_id, note) in imported_notes {
            let mut attach_media = |raw_target: &str| -> Option<(String, String)> {
                if !input.include_media {
                    return None;
                }
                let cleaned = raw_target
                    .trim()
                    .split('|')
                    .next()
                    .unwrap_or(raw_target)
                    .trim()
                    .replace('\\', "/");
                let cleaned_low = cleaned.to_lowercase();
                let found_path = media_by_rel
                    .get(&cleaned_low)
                    .or_else(|| {
                        let fname = Path::new(&cleaned)
                            .file_name()
                            .and_then(|s| s.to_str())
                            .unwrap_or(&cleaned)
                            .to_lowercase();
                        media_by_name.get(&fname)
                    })
                    .cloned()?;

                let bytes = match fs::read(&found_path) {
                    Ok(b) if !b.is_empty() && b.len() <= MAX_ATTACHMENT_BYTES => b,
                    Ok(_) => {
                        attachments_skipped += 1;
                        warnings.push(format!("Datei übersprungen (>10 MB/leer): {cleaned}"));
                        return None;
                    }
                    Err(_) => {
                        attachments_skipped += 1;
                        return None;
                    }
                };
                let filename = found_path
                    .file_name()
                    .and_then(|s| s.to_str())
                    .unwrap_or("attachment")
                    .to_string();
                let ext = found_path
                    .extension()
                    .and_then(|s| s.to_str())
                    .unwrap_or("")
                    .to_lowercase();
                let mime = mime_for_ext(&ext).to_string();
                match self.add_attachment(AddAttachmentInput {
                    entity_id: entity_id.clone(),
                    fact_id: None,
                    filename: filename.clone(),
                    mime_type: mime.clone(),
                    data_base64: base64_encode(&bytes),
                    note: None,
                }) {
                    Ok(meta) => {
                        attachments_created += 1;
                        if mime.starts_with("image/") {
                            Some((meta.id, meta.filename))
                        } else {
                            None
                        }
                    }
                    Err(e) => {
                        attachments_skipped += 1;
                        warnings.push(format!("Anhang fehlgeschlagen ({filename}): {e}"));
                        None
                    }
                }
            };

            let (doc_json, resolved_here) =
                markdown_to_tiptap(&note.body, &entity_lookup, &mut attach_media);
            links_resolved += resolved_here;

            self.update_entity(UpdateEntityInput {
                id: entity_id,
                title: None,
                icon: None,
                color: None,
                doc_json: Some(doc_json),
                archived: None,
            })?;
        }

        Ok(ObsidianImportResult {
            types_created,
            types_reused,
            predicates_created,
            predicates_reused,
            entities_created,
            entities_skipped,
            facts_created,
            attachments_created,
            attachments_skipped,
            links_resolved,
            warnings,
        })
    }
}

fn markdown_to_tiptap<F>(
    markdown: &str,
    entity_lookup: &HashMap<String, (String, String, String)>,
    attach_media: &mut F,
) -> (JsonValue, usize)
where
    F: FnMut(&str) -> Option<(String, String)>,
{
    let lines: Vec<&str> = markdown.lines().collect();
    let mut blocks: Vec<JsonValue> = Vec::new();
    let mut links_resolved = 0usize;
    let mut i = 0usize;

    while i < lines.len() {
        let raw_line = lines[i];
        let trimmed = raw_line.trim();
        if trimmed.is_empty() {
            i += 1;
            continue;
        }

        // Fenced code block ```
        if trimmed.starts_with("```") {
            i += 1;
            let mut code_lines = Vec::new();
            while i < lines.len() && !lines[i].trim().starts_with("```") {
                code_lines.push(lines[i]);
                i += 1;
            }
            if i < lines.len() {
                i += 1;
            }
            blocks.push(json!({
                "type": "codeBlock",
                "content": [{ "type": "text", "text": code_lines.join("\n") }]
            }));
            continue;
        }

        // Horizontal rule
        if trimmed == "---" || trimmed == "***" || trimmed == "___" {
            blocks.push(json!({ "type": "horizontalRule" }));
            i += 1;
            continue;
        }

        // Obsidian embedded media on its own line: ![[file.png]] or ![alt](path)
        if let Some(target) = parse_embed_line(trimmed) {
            if let Some((att_id, filename)) = attach_media(&target) {
                blocks.push(json!({
                    "type": "seshatImage",
                    "attrs": { "attachmentId": att_id, "filename": filename, "caption": "" }
                }));
                i += 1;
                continue;
            }
        }

        // Headings # .. ###
        if let Some((lvl, heading_text)) = parse_heading_line(trimmed) {
            let (inlines, res) = parse_md_inlines(heading_text, entity_lookup);
            links_resolved += res;
            blocks.push(json!({
                "type": "heading",
                "attrs": { "level": lvl },
                "content": inlines
            }));
            i += 1;
            continue;
        }

        // Obsidian callout: > [!tip] Optional title
        if let Some((tone, emoji, callout_title)) = parse_callout_header(trimmed) {
            i += 1;
            let mut callout_blocks: Vec<JsonValue> = Vec::new();
            if !callout_title.is_empty() {
                callout_blocks.push(json!({
                    "type": "paragraph",
                    "content": [{ "type": "text", "text": callout_title, "marks": [{ "type": "bold" }] }]
                }));
            }
            while i < lines.len() {
                let t = lines[i].trim();
                if let Some(rest) = t.strip_prefix("> ").or_else(|| t.strip_prefix('>')) {
                    let line_txt = rest.trim();
                    if !line_txt.is_empty() {
                        let (inlines, res) = parse_md_inlines(line_txt, entity_lookup);
                        links_resolved += res;
                        callout_blocks.push(json!({ "type": "paragraph", "content": inlines }));
                    }
                    i += 1;
                } else {
                    break;
                }
            }
            if callout_blocks.is_empty() {
                callout_blocks.push(json!({ "type": "paragraph" }));
            }
            blocks.push(json!({
                "type": "seshatCallout",
                "attrs": { "tone": tone, "emoji": emoji },
                "content": callout_blocks
            }));
            continue;
        }

        // Blockquote >
        if trimmed.starts_with('>') {
            let mut quote_lines = Vec::new();
            while i < lines.len() && lines[i].trim().starts_with('>') {
                let q = lines[i]
                    .trim()
                    .strip_prefix("> ")
                    .or_else(|| lines[i].trim().strip_prefix('>'))
                    .unwrap_or("")
                    .trim();
                if !q.is_empty() {
                    quote_lines.push(q);
                }
                i += 1;
            }
            if !quote_lines.is_empty() {
                let joined = quote_lines.join(" ");
                let (inlines, res) = parse_md_inlines(&joined, entity_lookup);
                links_resolved += res;
                blocks.push(json!({
                    "type": "blockquote",
                    "content": [{ "type": "paragraph", "content": inlines }]
                }));
            }
            continue;
        }

        // GFM Table
        if trimmed.starts_with('|')
            && i + 1 < lines.len()
            && is_md_table_separator(lines[i + 1].trim())
        {
            let mut rows: Vec<JsonValue> = Vec::new();
            let header_cells = split_md_table_row(trimmed);
            rows.push(json!({
                "type": "tableRow",
                "content": header_cells.into_iter().map(|cell| {
                    let (inlines, res) = parse_md_inlines(&cell, entity_lookup);
                    links_resolved += res;
                    json!({ "type": "tableHeader", "content": [{ "type": "paragraph", "content": inlines }] })
                }).collect::<Vec<_>>()
            }));
            i += 2; // skip header + separator
            while i < lines.len() && lines[i].trim().starts_with('|') {
                let body_cells = split_md_table_row(lines[i].trim());
                rows.push(json!({
                    "type": "tableRow",
                    "content": body_cells.into_iter().map(|cell| {
                        let (inlines, res) = parse_md_inlines(&cell, entity_lookup);
                        links_resolved += res;
                        json!({ "type": "tableCell", "content": [{ "type": "paragraph", "content": inlines }] })
                    }).collect::<Vec<_>>()
                }));
                i += 1;
            }
            blocks.push(json!({ "type": "table", "content": rows }));
            continue;
        }

        // Task list (- [ ] / - [x])
        if parse_md_task(trimmed).is_some() {
            let mut items = Vec::new();
            while i < lines.len() {
                if let Some((checked, txt)) = parse_md_task(lines[i].trim()) {
                    let (inlines, res) = parse_md_inlines(txt, entity_lookup);
                    links_resolved += res;
                    items.push(json!({
                        "type": "taskItem",
                        "attrs": { "checked": checked },
                        "content": [{ "type": "paragraph", "content": inlines }]
                    }));
                    i += 1;
                } else {
                    break;
                }
            }
            blocks.push(json!({ "type": "taskList", "content": items }));
            continue;
        }

        // Bullet list (- / *)
        if trimmed.starts_with("- ") || trimmed.starts_with("* ") {
            let mut items = Vec::new();
            while i < lines.len() {
                let t = lines[i].trim();
                if parse_md_task(t).is_some() {
                    break;
                }
                if let Some(rest) = t.strip_prefix("- ").or_else(|| t.strip_prefix("* ")) {
                    let (inlines, res) = parse_md_inlines(rest.trim(), entity_lookup);
                    links_resolved += res;
                    items.push(json!({
                        "type": "listItem",
                        "content": [{ "type": "paragraph", "content": inlines }]
                    }));
                    i += 1;
                } else {
                    break;
                }
            }
            blocks.push(json!({ "type": "bulletList", "content": items }));
            continue;
        }

        // Ordered list (1. ...)
        if parse_ordered_item(trimmed).is_some() {
            let mut items = Vec::new();
            while i < lines.len() {
                if let Some(rest) = parse_ordered_item(lines[i].trim()) {
                    let (inlines, res) = parse_md_inlines(rest, entity_lookup);
                    links_resolved += res;
                    items.push(json!({
                        "type": "listItem",
                        "content": [{ "type": "paragraph", "content": inlines }]
                    }));
                    i += 1;
                } else {
                    break;
                }
            }
            blocks.push(json!({ "type": "orderedList", "content": items }));
            continue;
        }

        // Normal paragraph
        let (inlines, res) = parse_md_inlines(trimmed, entity_lookup);
        links_resolved += res;
        blocks.push(json!({ "type": "paragraph", "content": inlines }));
        i += 1;
    }

    if blocks.is_empty() {
        blocks.push(json!({ "type": "paragraph" }));
    }
    (json!({ "type": "doc", "content": blocks }), links_resolved)
}

fn parse_embed_line(trimmed: &str) -> Option<String> {
    if trimmed.starts_with("![[") && trimmed.ends_with("]]") {
        let inner = trimmed[3..trimmed.len() - 2].trim();
        if !inner.is_empty() && !inner.contains('\n') {
            return Some(inner.to_string());
        }
    }
    if trimmed.starts_with("![") && trimmed.ends_with(')') {
        if let Some(mid) = trimmed.find("](") {
            let target = trimmed[mid + 2..trimmed.len() - 1].trim();
            if !target.is_empty() && !target.starts_with("http://") && !target.starts_with("https://") {
                return Some(target.to_string());
            }
        }
    }
    None
}

fn parse_heading_line(trimmed: &str) -> Option<(u64, &str)> {
    let hashes = trimmed.bytes().take_while(|&b| b == b'#').count();
    if hashes == 0 || hashes > 6 {
        return None;
    }
    let rest = trimmed[hashes..].strip_prefix(' ')?;
    Some((hashes.clamp(1, 3) as u64, rest.trim()))
}

fn parse_callout_header(trimmed: &str) -> Option<(&'static str, &'static str, String)> {
    let rest = trimmed.strip_prefix("> [!")?.trim();
    let close = rest.find(']')?;
    let kind = rest[..close].trim().to_lowercase();
    let title = rest[close + 1..].trim().to_string();
    let (tone, emoji) = match kind.as_str() {
        "tip" | "hint" | "success" => ("tip", "💡"),
        "warning" | "caution" | "danger" | "important" => ("warning", "⚠️"),
        "note" | "abstract" | "summary" => ("note", "📌"),
        _ => ("info", "ℹ️"),
    };
    Some((tone, emoji, title))
}

fn is_md_table_separator(line: &str) -> bool {
    line.starts_with('|')
        && line.contains('-')
        && line
            .chars()
            .all(|c| matches!(c, '|' | '-' | ':' | ' ' | '\t'))
}

fn split_md_table_row(line: &str) -> Vec<String> {
    let trimmed = line.trim().trim_start_matches('|').trim_end_matches('|');
    trimmed.split('|').map(|c| c.trim().to_string()).collect()
}

fn parse_md_task(line: &str) -> Option<(bool, &str)> {
    if let Some(rest) = line.strip_prefix("- [ ] ").or_else(|| line.strip_prefix("* [ ] ")) {
        return Some((false, rest.trim()));
    }
    if let Some(rest) = line
        .strip_prefix("- [x] ")
        .or_else(|| line.strip_prefix("- [X] "))
        .or_else(|| line.strip_prefix("* [x] "))
        .or_else(|| line.strip_prefix("* [X] "))
    {
        return Some((true, rest.trim()));
    }
    None
}

fn parse_ordered_item(line: &str) -> Option<&str> {
    let digits = line.bytes().take_while(|b| b.is_ascii_digit()).count();
    if digits == 0 {
        return None;
    }
    line[digits..].strip_prefix(". ").map(str::trim)
}

fn parse_md_inlines(
    text: &str,
    entity_lookup: &HashMap<String, (String, String, String)>,
) -> (Vec<JsonValue>, usize) {
    let mut out: Vec<JsonValue> = Vec::new();
    let mut plain = String::new();
    let mut rest = text;
    let mut links_resolved = 0usize;

    let flush = |buf: &mut String, out: &mut Vec<JsonValue>| {
        if !buf.is_empty() {
            out.push(json!({ "type": "text", "text": std::mem::take(buf) }));
        }
    };

    while !rest.is_empty() {
        // [[Wiki-Link]] or [[Target|Alias]]
        if let Some(after) = rest.strip_prefix("[[") {
            if let Some(end) = after.find("]]") {
                let inner = &after[..end];
                let (target, alias) = match inner.split_once('|') {
                    Some((t, a)) => (t.trim(), Some(a.trim())),
                    None => (inner.trim(), None),
                };
                let target_clean = target.split('#').next().unwrap_or(target).trim();
                let key = target_clean.to_lowercase();
                if let Some((eid, etitle, eicon)) = entity_lookup.get(&key) {
                    flush(&mut plain, &mut out);
                    out.push(json!({
                        "type": "seshatMention",
                        "attrs": {
                            "id": eid,
                            "label": alias.filter(|a| !a.is_empty()).unwrap_or(etitle),
                            "icon": eicon
                        }
                    }));
                    links_resolved += 1;
                } else {
                    plain.push_str(alias.filter(|a| !a.is_empty()).unwrap_or(target_clean));
                }
                rest = &after[end + 2..];
                continue;
            }
        }

        // Markdown link [label](https://...)
        if let Some(after_open) = rest.strip_prefix('[') {
            if let Some(mid) = after_open.find("](") {
                let label = &after_open[..mid];
                let after_mid = &after_open[mid + 2..];
                if let Some(close) = after_mid.find(')') {
                    let href = after_mid[..close].trim();
                    if href.starts_with("http://") || href.starts_with("https://") {
                        flush(&mut plain, &mut out);
                        out.push(json!({
                            "type": "text",
                            "text": if label.is_empty() { href } else { label },
                            "marks": [{
                                "type": "link",
                                "attrs": { "href": href, "target": "_blank", "rel": "noopener noreferrer" }
                            }]
                        }));
                        rest = &after_mid[close + 1..];
                        continue;
                    }
                }
            }
        }

        // Bold **text**
        if let Some(after) = rest.strip_prefix("**") {
            if let Some(end) = after.find("**") {
                if end > 0 {
                    flush(&mut plain, &mut out);
                    out.push(json!({
                        "type": "text",
                        "text": &after[..end],
                        "marks": [{ "type": "bold" }]
                    }));
                    rest = &after[end + 2..];
                    continue;
                }
            }
        }

        // Inline code `text`
        if let Some(after) = rest.strip_prefix('`') {
            if let Some(end) = after.find('`') {
                if end > 0 {
                    flush(&mut plain, &mut out);
                    out.push(json!({
                        "type": "text",
                        "text": &after[..end],
                        "marks": [{ "type": "code" }]
                    }));
                    rest = &after[end + 1..];
                    continue;
                }
            }
        }

        // Strikethrough ~~text~~
        if let Some(after) = rest.strip_prefix("~~") {
            if let Some(end) = after.find("~~") {
                if end > 0 {
                    flush(&mut plain, &mut out);
                    out.push(json!({
                        "type": "text",
                        "text": &after[..end],
                        "marks": [{ "type": "strike" }]
                    }));
                    rest = &after[end + 2..];
                    continue;
                }
            }
        }

        let mut chars = rest.chars();
        if let Some(ch) = chars.next() {
            plain.push(ch);
            rest = chars.as_str();
        }
    }

    flush(&mut plain, &mut out);
    (out, links_resolved)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preview_and_import_obsidian_vault_resolves_links_frontmatter_and_is_idempotent() {
        let dir = std::env::temp_dir().join(format!("seshat-obsidian-test-{}", uuid::Uuid::now_v7()));
        fs::create_dir_all(dir.join("Projekte")).unwrap();
        fs::create_dir_all(dir.join("Assets")).unwrap();

        // 1x1 PNG bytes
        let tiny_png: &[u8] = &[
            0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D, 0x49, 0x48,
            0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00,
            0x00, 0x1F, 0x15, 0xC4, 0x89, 0x00, 0x00, 0x00, 0x0A, 0x49, 0x44, 0x41, 0x54, 0x78,
            0x9C, 0x63, 0x00, 0x01, 0x00, 0x00, 0x05, 0x00, 0x01, 0x0D, 0x0A, 0x2D, 0xB4, 0x00,
            0x00, 0x00, 0x00, 0x49, 0x45, 0x4E, 0x44, 0xAE, 0x42, 0x60, 0x82,
        ];
        fs::write(dir.join("Assets/diagramm.png"), tiny_png).unwrap();

        fs::write(
            dir.join("Projekte/Seshat Roadmap.md"),
            r#"---
type: Projekt
tags: [rust, local-first]
budget: 150
aktiv: true
startdatum: 2026-12-01
---
# Übersicht

Verknüpft mit [[Architektur Notiz]].

> [!tip] Wichtig
> Alles bleibt lokal in SQLite.

| Bereich | Status |
| --- | --- |
| Sync | Fertig |

- [x] Diff3 Merge
- [ ] Release bauen

![[diagramm.png]]
"#,
        )
        .unwrap();

        fs::write(
            dir.join("Architektur Notiz.md"),
            "# Architektur\n\nSiehe [[Seshat Roadmap|Roadmap]].\n",
        )
        .unwrap();

        let db = SeshatDb::open_in_memory().unwrap();
        let preview = db.preview_obsidian_vault(&dir.to_string_lossy()).unwrap();
        assert_eq!(preview.markdown_count, 2);
        assert_eq!(preview.media_count, 1);
        assert_eq!(preview.wiki_link_count, 2);
        assert!(preview.detected_properties.iter().any(|p| p == "budget"));

        let res = db
            .import_obsidian_vault(ObsidianImportInput {
                path: dir.to_string_lossy().to_string(),
                default_type_name: Some("Page".into()),
                use_folders_as_types: true,
                use_tags_as_types: true,
                import_frontmatter_facts: true,
                include_media: true,
                skip_existing: true,
            })
            .unwrap();
        assert_eq!(res.entities_created, 2);
        assert_eq!(res.entities_skipped, 0);
        assert_eq!(res.links_resolved, 2);
        assert_eq!(res.attachments_created, 1);
        assert!(res.facts_created >= 3);

        // Verify backlink resolved via seshatMention
        let entities = db.list_entities(Some(EntityKind::Object)).unwrap();
        let arch = entities.iter().find(|e| e.title == "Architektur Notiz").unwrap();
        let detail = db.get_entity_detail(&arch.id).unwrap();
        assert!(detail
            .backlinks
            .iter()
            .any(|b| b.source_entity.title == "Seshat Roadmap"));

        // Re-running import is 100% idempotent
        let second = db
            .import_obsidian_vault(ObsidianImportInput {
                path: dir.to_string_lossy().to_string(),
                default_type_name: Some("Page".into()),
                use_folders_as_types: true,
                use_tags_as_types: true,
                import_frontmatter_facts: true,
                include_media: true,
                skip_existing: true,
            })
            .unwrap();
        assert_eq!(second.entities_created, 0);
        assert_eq!(second.entities_skipped, 2);

        let _ = fs::remove_dir_all(&dir);
    }
}
