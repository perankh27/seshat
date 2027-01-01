use std::collections::HashMap;

use chrono::{Datelike, Local, NaiveDate};
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::Value as JsonValue;
use seshat_core::db::SeshatDb;
use seshat_core::models::{TimelineFilter, UpdateEntityInput};
use seshat_core::util::extract_wiki_links;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JournalSummary {
    pub id: String,
    pub title: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JournalCheckboxEntry {
    pub journal_id: String,
    pub journal_title: String,
    pub task_item_index: usize,
    pub checked: bool,
    pub object_id: String,
    pub object_title: String,
    pub mention_label: String,
    /// YYYYMMDD (CalDAV DATE format)
    pub cal_dav_date: String,
    /// RFC 5545 priority (1 = high/important via `!` marker, 0 = none)
    #[serde(default)]
    pub priority: i32,
}

/// Recognizes a standalone `!` priority marker at the start (`! Task`) or end (`Task !`).
pub fn has_priority_marker(text: &str) -> bool {
    let trimmed = text.trim();
    trimmed == "!" || trimmed.starts_with("! ") || trimmed.ends_with(" !")
}

/// Strips a leading `! ` or trailing ` !` priority marker for clean Nextcloud SUMMARY matching.
pub fn strip_priority_marker(text: &str) -> &str {
    let mut s = text.trim();
    while let Some(rest) = s.strip_prefix("! ") {
        s = rest.trim_start();
    }
    while let Some(rest) = s.strip_suffix(" !") {
        s = rest.trim_end();
    }
    if s == "!" {
        ""
    } else {
        s
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JournalCheckboxesResponse {
    pub journals: Vec<JournalSummary>,
    pub checkboxes: Vec<JournalCheckboxEntry>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CheckoffTarget {
    pub journal_id: String,
    #[serde(default)]
    pub task_item_index: Option<usize>,
    #[serde(default)]
    pub object_id: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JournalCheckoffRequest {
    pub items: Vec<CheckoffTarget>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JournalCheckoffResponse {
    pub updated_journals: usize,
    pub checked_items: usize,
}

pub fn scan_journal_checkboxes(
    db: &SeshatDb,
    year: i32,
    month: u32,
) -> Result<JournalCheckboxesResponse, String> {
    let types = db.list_type_badges().map_err(|e| e.to_string())?;
    let Some(journal_type) = types
        .iter()
        .find(|t| t.title.eq_ignore_ascii_case("journal"))
    else {
        return Ok(JournalCheckboxesResponse {
            journals: Vec::new(),
            checkboxes: Vec::new(),
        });
    };

    let overview = db.workspace_overview().map_err(|e| e.to_string())?;
    let title_by_id: HashMap<String, String> = overview
        .entities
        .iter()
        .map(|e| (e.id.clone(), e.title.clone()))
        .collect();
    let id_by_title_lower: HashMap<String, (String, String)> = overview
        .entities
        .iter()
        .map(|e| (e.title.trim().to_lowercase(), (e.id.clone(), e.title.clone())))
        .collect();

    let month_name = german_month_name(month);
    let month_num = format!("{month:02}");
    let month_short = month.to_string();
    let year_str = year.to_string();
    let daily_prefix = format!("{year:04}-{month:02}-");
    let fallback_date = NaiveDate::from_ymd_opt(year, month, Local::now().day().min(28))
        .unwrap_or_else(|| Local::now().date_naive())
        .format("%Y%m%d")
        .to_string();

    let mut matched_journals = Vec::new();
    let mut checkboxes = Vec::new();

    // Load latest Jahr / Monat facts once in O(1) indexed queries instead of calling
    // get_entity_detail() (which computes full workspace backlinks) for every historical journal.
    let mut year_by_entity: HashMap<String, String> = HashMap::new();
    let mut month_by_entity: HashMap<String, String> = HashMap::new();
    for pred in &overview.predicates {
        let k = pred.title.trim().to_lowercase();
        let s = pred.slug.trim().to_lowercase();
        let target_map = if k == "jahr" || s == "jahr" {
            Some(&mut year_by_entity)
        } else if k == "monat" || s == "monat" {
            Some(&mut month_by_entity)
        } else {
            None
        };
        if let Some(map) = target_map {
            if let Ok(entries) = db.list_timeline_filtered(TimelineFilter {
                predicate_id: Some(pred.id.clone()),
                limit: Some(10_000),
                ..Default::default()
            }) {
                for row in entries {
                    if map.contains_key(&row.subject.id) {
                        continue;
                    }
                    let val = row
                        .fact
                        .value_text
                        .as_deref()
                        .map(str::trim)
                        .map(str::to_string)
                        .or_else(|| row.fact.value_number.map(|n| (n as i64).to_string()))
                        .unwrap_or_default();
                    if !val.is_empty() {
                        map.insert(row.subject.id, val);
                    }
                }
            }
        }
    }

    for ent in &overview.entities {
        if !ent.types.iter().any(|t| t.id == journal_type.id) {
            continue;
        }

        let title_trimmed = ent.title.trim();
        let is_daily_for_month = title_trimmed.starts_with(&daily_prefix)
            && title_trimmed.len() == 10
            && NaiveDate::parse_from_str(title_trimmed, "%Y-%m-%d").is_ok();

        let is_monthly_for_month = if !is_daily_for_month {
            matches_monthly_journal(
                title_trimmed,
                year_by_entity.get(&ent.id).map(String::as_str).unwrap_or(""),
                month_by_entity.get(&ent.id).map(String::as_str).unwrap_or(""),
                &year_str,
                &month_num,
                &month_short,
                month_name,
            )
        } else {
            false
        };

        if !is_daily_for_month && !is_monthly_for_month {
            continue;
        }

        let Ok(entity) = db.get_entity(&ent.id) else {
            continue;
        };

        matched_journals.push(JournalSummary {
            id: ent.id.clone(),
            title: ent.title.clone(),
        });

        let initial_date = if is_daily_for_month {
            title_trimmed.replace('-', "")
        } else {
            fallback_date.clone()
        };

        let found = extract_checkboxes_from_doc(
            &entity.doc_json,
            &ent.id,
            &ent.title,
            &initial_date,
            year,
            &title_by_id,
            &id_by_title_lower,
        );
        checkboxes.extend(found);
    }

    Ok(JournalCheckboxesResponse {
        journals: matched_journals,
        checkboxes,
    })
}

pub fn checkoff_journal_items(
    db: &SeshatDb,
    req: &JournalCheckoffRequest,
) -> Result<JournalCheckoffResponse, String> {
    set_journal_items_checked(db, req, true)
}

pub fn set_journal_items_checked(
    db: &SeshatDb,
    req: &JournalCheckoffRequest,
    target_checked: bool,
) -> Result<JournalCheckoffResponse, String> {
    let mut by_journal: HashMap<String, Vec<&CheckoffTarget>> = HashMap::new();
    for item in &req.items {
        if !item.journal_id.trim().is_empty() {
            by_journal
                .entry(item.journal_id.trim().to_string())
                .or_default()
                .push(item);
        }
    }

    let mut updated_journals = 0usize;
    let mut checked_items = 0usize;

    for (journal_id, targets) in by_journal {
        let Ok(entity) = db.get_entity(&journal_id) else {
            continue;
        };
        let mut doc = entity.doc_json.clone();
        let mut task_counter = 0usize;
        let mut changed_here = 0usize;
        apply_checkoff_recursive(
            &mut doc,
            &targets,
            target_checked,
            &mut task_counter,
            &mut changed_here,
        );

        if changed_here > 0 {
            db.update_entity(UpdateEntityInput {
                id: journal_id,
                title: None,
                icon: None,
                color: None,
                doc_json: Some(doc),
                archived: None,
            })
            .map_err(|e| e.to_string())?;
            updated_journals += 1;
            checked_items += changed_here;
        }
    }

    Ok(JournalCheckoffResponse {
        updated_journals,
        checked_items,
    })
}

// ==================== AST Walking & Date Parsing ====================

fn extract_checkboxes_from_doc(
    doc: &JsonValue,
    journal_id: &str,
    journal_title: &str,
    initial_cal_dav_date: &str,
    fallback_year: i32,
    title_by_id: &HashMap<String, String>,
    id_by_title_lower: &HashMap<String, (String, String)>,
) -> Vec<JournalCheckboxEntry> {
    let mut out = Vec::new();
    let mut current_date = initial_cal_dav_date.to_string();
    let mut task_counter = 0usize;

    walk_doc_nodes(
        doc,
        journal_id,
        journal_title,
        fallback_year,
        &mut current_date,
        &mut task_counter,
        title_by_id,
        id_by_title_lower,
        &mut out,
    );

    out
}

#[allow(clippy::too_many_arguments)]
fn walk_doc_nodes(
    node: &JsonValue,
    journal_id: &str,
    journal_title: &str,
    fallback_year: i32,
    current_date: &mut String,
    task_counter: &mut usize,
    title_by_id: &HashMap<String, String>,
    id_by_title_lower: &HashMap<String, (String, String)>,
    out: &mut Vec<JournalCheckboxEntry>,
) {
    let node_type = node.get("type").and_then(|v| v.as_str()).unwrap_or("");

    if node_type == "heading" {
        let heading_text = plain_text_of(node);
        if let Some(d) = parse_heading_date_yyyymmdd(&heading_text, fallback_year) {
            *current_date = d;
        }
        return;
    }

    if node_type == "taskItem" {
        let idx = *task_counter;
        *task_counter += 1;
        let checked = node
            .pointer("/attrs/checked")
            .and_then(|v| v.as_bool())
            .unwrap_or(false);

        // Extract mentions directly inside this taskItem (excluding nested sub-taskLists)
        let mut mentions: Vec<(String, String)> = Vec::new();
        collect_own_mentions(node, id_by_title_lower, &mut mentions);
        let own_text = own_text_of(node);
        let priority = if has_priority_marker(&own_text) { 1 } else { 0 };

        for (obj_id, label) in mentions {
            let canonical_title = title_by_id
                .get(&obj_id)
                .cloned()
                .unwrap_or_else(|| label.clone());
            out.push(JournalCheckboxEntry {
                journal_id: journal_id.to_string(),
                journal_title: journal_title.to_string(),
                task_item_index: idx,
                checked,
                object_id: obj_id,
                object_title: canonical_title,
                mention_label: label,
                cal_dav_date: current_date.clone(),
                priority,
            });
        }

        // Still recurse into nested taskLists inside this taskItem
        if let Some(children) = node.get("content").and_then(|c| c.as_array()) {
            for child in children {
                if child.get("type").and_then(|v| v.as_str()) == Some("taskList") {
                    walk_doc_nodes(
                        child,
                        journal_id,
                        journal_title,
                        fallback_year,
                        current_date,
                        task_counter,
                        title_by_id,
                        id_by_title_lower,
                        out,
                    );
                }
            }
        }
        return;
    }

    if let Some(children) = node.get("content").and_then(|c| c.as_array()) {
        for child in children {
            walk_doc_nodes(
                child,
                journal_id,
                journal_title,
                fallback_year,
                current_date,
                task_counter,
                title_by_id,
                id_by_title_lower,
                out,
            );
        }
    }
}

fn own_text_of(node: &JsonValue) -> String {
    let mut out = String::new();
    fn walk(n: &JsonValue, buf: &mut String) {
        let nt = n.get("type").and_then(|v| v.as_str()).unwrap_or("");
        if nt == "taskList" {
            return;
        }
        if nt == "text" {
            if let Some(t) = n.get("text").and_then(|v| v.as_str()) {
                buf.push_str(t);
            }
            return;
        }
        if nt == "seshatMention" {
            if let Some(l) = n.pointer("/attrs/label").and_then(|v| v.as_str()) {
                buf.push('@');
                buf.push_str(l);
            }
            return;
        }
        if let Some(children) = n.get("content").and_then(|c| c.as_array()) {
            for c in children {
                walk(c, buf);
            }
        }
    }
    walk(node, &mut out);
    out
}

fn collect_own_mentions(
    node: &JsonValue,
    id_by_title_lower: &HashMap<String, (String, String)>,
    out: &mut Vec<(String, String)>,
) {
    let node_type = node.get("type").and_then(|v| v.as_str()).unwrap_or("");
    if node_type == "taskList" {
        return;
    }
    if node_type == "seshatMention" {
        let id = node
            .pointer("/attrs/id")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .unwrap_or("");
        let label = node
            .pointer("/attrs/label")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .unwrap_or("");
        if !id.is_empty() && !out.iter().any(|(existing, _)| existing == id) {
            out.push((id.to_string(), label.to_string()));
        }
        return;
    }
    if node_type == "text" {
        if let Some(txt) = node.get("text").and_then(|v| v.as_str()) {
            for target in extract_wiki_links(txt) {
                if let Some((id, canonical)) = id_by_title_lower.get(&target.to_lowercase()) {
                    if !out.iter().any(|(existing, _)| existing == id) {
                        out.push((id.clone(), canonical.clone()));
                    }
                }
            }
        }
    }
    if let Some(children) = node.get("content").and_then(|c| c.as_array()) {
        for child in children {
            collect_own_mentions(child, id_by_title_lower, out);
        }
    }
}

fn apply_checkoff_recursive(
    node: &mut JsonValue,
    targets: &[&CheckoffTarget],
    target_checked: bool,
    task_counter: &mut usize,
    changed: &mut usize,
) {
    let is_task_item = node.get("type").and_then(|v| v.as_str()) == Some("taskItem");
    if is_task_item {
        let idx = *task_counter;
        *task_counter += 1;

        let already_checked = node
            .pointer("/attrs/checked")
            .and_then(|v| v.as_bool())
            .unwrap_or(false);

        if already_checked != target_checked {
            let mut own_ids = Vec::new();
            collect_own_mention_ids(node, &mut own_ids);

            let matches = targets.iter().any(|t| {
                let idx_match = t.task_item_index.map(|ti| ti == idx).unwrap_or(false);
                let obj_match = t
                    .object_id
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(|oid| own_ids.iter().any(|id| id == oid))
                    .unwrap_or(false);
                match (t.task_item_index, t.object_id.as_deref().filter(|s| !s.trim().is_empty())) {
                    (Some(_), Some(_)) => (idx_match && obj_match) || obj_match,
                    (Some(_), None) => idx_match,
                    (None, Some(_)) => obj_match,
                    (None, None) => false,
                }
            });

            if matches {
                if let Some(obj) = node.as_object_mut() {
                    let attrs = obj
                        .entry("attrs")
                        .or_insert_with(|| JsonValue::Object(serde_json::Map::new()));
                    if let Some(amap) = attrs.as_object_mut() {
                        amap.insert("checked".into(), JsonValue::Bool(target_checked));
                        *changed += 1;
                    }
                }
            }
        }
    }

    if let Some(children) = node.get_mut("content").and_then(|c| c.as_array_mut()) {
        for child in children {
            apply_checkoff_recursive(child, targets, target_checked, task_counter, changed);
        }
    }
}

fn collect_own_mention_ids(node: &JsonValue, out: &mut Vec<String>) {
    let node_type = node.get("type").and_then(|v| v.as_str()).unwrap_or("");
    if node_type == "taskList" {
        return;
    }
    if node_type == "seshatMention" {
        if let Some(id) = node
            .pointer("/attrs/id")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            out.push(id.to_string());
        }
        return;
    }
    if let Some(children) = node.get("content").and_then(|c| c.as_array()) {
        for child in children {
            collect_own_mention_ids(child, out);
        }
    }
}

fn plain_text_of(node: &JsonValue) -> String {
    let mut out = String::new();
    fn rec(n: &JsonValue, out: &mut String) {
        if let Some(t) = n.get("text").and_then(|v| v.as_str()) {
            out.push_str(t);
        }
        if let Some(children) = n.get("content").and_then(|c| c.as_array()) {
            for ch in children {
                rec(ch, out);
            }
        }
    }
    rec(node, &mut out);
    out.trim().to_string()
}

pub fn parse_heading_date_yyyymmdd(heading_text: &str, fallback_year: i32) -> Option<String> {
    let trimmed = heading_text.trim();
    if trimmed.is_empty() {
        return None;
    }
    let re = Regex::new(r"(\d{1,2})\.(\d{1,2})\.(\d{2,4})").unwrap();
    let cap = re.captures(trimmed)?;
    let day: u32 = cap[1].parse().ok()?;
    let month: u32 = cap[2].parse().ok()?;
    let year_str = &cap[3];
    let mut year: i32 = year_str.parse().ok()?;
    if year_str.len() == 2 {
        year += 2000;
    } else if year < 100 {
        year = fallback_year;
    }
    let nd = NaiveDate::from_ymd_opt(year, month, day)?;
    Some(nd.format("%Y%m%d").to_string())
}

fn matches_monthly_journal(
    title: &str,
    prop_year: &str,
    prop_month: &str,
    year_str: &str,
    month_num: &str,
    month_short: &str,
    month_name: &str,
) -> bool {
    if !prop_year.is_empty() && !prop_month.is_empty() {
        let year_ok = prop_year.eq_ignore_ascii_case(year_str);
        let month_ok = prop_month.eq_ignore_ascii_case(month_num)
            || prop_month.eq_ignore_ascii_case(month_short)
            || prop_month.eq_ignore_ascii_case(month_name);
        if year_ok && month_ok {
            return true;
        }
    }

    let low = title.to_lowercase();
    low.contains(&month_name.to_lowercase()) && low.contains(year_str)
}

fn german_month_name(month: u32) -> &'static str {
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

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use seshat_core::models::{CreateEntityInput, EntityKind};

    #[test]
    fn scans_only_at_linked_checkboxes_and_checks_off_cleanly() {
        let db = SeshatDb::open_in_memory().unwrap();
        let journal_type = db
            .create_entity(CreateEntityInput {
                kind: EntityKind::Type,
                title: "Journal".into(),
                icon: Some("📅".into()),
                color: None,
                type_ids: None,
                doc_json: None,
            })
            .unwrap();

        let target_obj = db
            .create_entity(CreateEntityInput {
                kind: EntityKind::Object,
                title: "Zahnarzt Malinowski".into(),
                icon: Some("🦷".into()),
                color: None,
                type_ids: None,
                doc_json: None,
            })
            .unwrap();

        let doc = json!({
            "type": "doc",
            "content": [
                {
                    "type": "heading",
                    "attrs": { "level": 2 },
                    "content": [{ "type": "text", "text": "Mittwoch, 23.12.2026" }]
                },
                {
                    "type": "taskList",
                    "content": [
                        {
                            "type": "taskItem",
                            "attrs": { "checked": false },
                            "content": [{
                                "type": "paragraph",
                                "content": [{ "type": "text", "text": "Normale Aufgabe ohne @Link" }]
                            }]
                        },
                        {
                            "type": "taskItem",
                            "attrs": { "checked": false },
                            "content": [{
                                "type": "paragraph",
                                "content": [
                                    { "type": "text", "text": "Termin klären " },
                                    {
                                        "type": "seshatMention",
                                        "attrs": { "id": target_obj.id, "label": "Zahnarzt Malinowski" }
                                    }
                                ]
                            }]
                        }
                    ]
                }
            ]
        });

        let journal = db
            .create_entity(CreateEntityInput {
                kind: EntityKind::Object,
                title: "Journal Dezember 2026".into(),
                icon: Some("📅".into()),
                color: None,
                type_ids: Some(vec![journal_type.id]),
                doc_json: Some(doc),
            })
            .unwrap();

        let scanned = scan_journal_checkboxes(&db, 2026, 12).unwrap();
        assert_eq!(scanned.journals.len(), 1);
        assert_eq!(scanned.checkboxes.len(), 1);
        let item = &scanned.checkboxes[0];
        assert!(!item.checked);
        assert_eq!(item.object_id, target_obj.id);
        assert_eq!(item.object_title, "Zahnarzt Malinowski");
        assert_eq!(item.cal_dav_date, "20261223");
        assert_eq!(item.task_item_index, 1);

        // Check off via API
        let res = checkoff_journal_items(
            &db,
            &JournalCheckoffRequest {
                items: vec![CheckoffTarget {
                    journal_id: journal.id.clone(),
                    task_item_index: Some(1),
                    object_id: Some(target_obj.id.clone()),
                }],
            },
        )
        .unwrap();
        assert_eq!(res.updated_journals, 1);
        assert_eq!(res.checked_items, 1);

        let after = scan_journal_checkboxes(&db, 2026, 12).unwrap();
        assert_eq!(after.checkboxes.len(), 1);
        assert!(after.checkboxes[0].checked);
    }

    #[test]
    fn priority_marker_detection_and_stripping() {
        assert!(has_priority_marker("! Steuererklärung prüfen"));
        assert!(has_priority_marker("Steuererklärung prüfen !"));
        assert!(has_priority_marker("!"));
        assert!(!has_priority_marker("Alles Gute!"));
        assert!(!has_priority_marker("Normale Aufgabe"));

        assert_eq!(strip_priority_marker("! Zahnarzt anrufen"), "Zahnarzt anrufen");
        assert_eq!(strip_priority_marker("Zahnarzt anrufen !"), "Zahnarzt anrufen");
        assert_eq!(strip_priority_marker("Normale Aufgabe"), "Normale Aufgabe");
    }
}
