use std::collections::HashMap;

use serde::{Deserialize, Serialize};
use serde_json::Value as JsonValue;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EntityKind {
    Object,
    Type,
    Predicate,
}

impl EntityKind {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Object => "object",
            Self::Type => "type",
            Self::Predicate => "predicate",
        }
    }

    pub fn from_str(s: &str) -> Self {
        match s {
            "type" => Self::Type,
            "predicate" => Self::Predicate,
            _ => Self::Object,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ValueType {
    Number,
    Text,
    Boolean,
    EntityRef,
    Date,
    Time,
    Datetime,
    Url,
    Email,
    Phone,
    Rating,
    Select,
    MultiSelect,
}

impl ValueType {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Number => "number",
            Self::Text => "text",
            Self::Boolean => "boolean",
            Self::EntityRef => "entity_ref",
            Self::Date => "date",
            Self::Time => "time",
            Self::Datetime => "datetime",
            Self::Url => "url",
            Self::Email => "email",
            Self::Phone => "phone",
            Self::Rating => "rating",
            Self::Select => "select",
            Self::MultiSelect => "multi_select",
        }
    }

    pub fn from_str(s: &str) -> Self {
        match s {
            "number" => Self::Number,
            "boolean" => Self::Boolean,
            "entity_ref" => Self::EntityRef,
            "date" => Self::Date,
            "time" => Self::Time,
            "datetime" => Self::Datetime,
            "url" => Self::Url,
            "email" => Self::Email,
            "phone" => Self::Phone,
            "rating" => Self::Rating,
            "select" => Self::Select,
            "multi_select" => Self::MultiSelect,
            _ => Self::Text,
        }
    }

    pub fn is_numeric(&self) -> bool {
        matches!(self, Self::Number | Self::Rating)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TemporalMode {
    Snapshot,
    Fixed,
    Timeseries,
    Cumulative,
    Event,
}

impl TemporalMode {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Snapshot => "snapshot",
            Self::Fixed => "fixed",
            Self::Timeseries => "timeseries",
            Self::Cumulative => "cumulative",
            Self::Event => "event",
        }
    }

    pub fn from_str(s: &str) -> Self {
        match s {
            "fixed" => Self::Fixed,
            "timeseries" => Self::Timeseries,
            "cumulative" => Self::Cumulative,
            "event" => Self::Event,
            _ => Self::Snapshot,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Entity {
    pub id: String,
    pub kind: EntityKind,
    pub title: String,
    pub icon: String,
    pub color: Option<String>,
    pub doc_json: JsonValue,
    pub created_at: String,
    pub updated_at: String,
    pub archived: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EntityRevision {
    pub op_id: String,
    pub entity_id: String,
    pub created_at: String,
    pub updated_at: String,
    pub device_id: String,
    pub is_current_device: bool,
    pub title: String,
    pub icon: String,
    pub doc_json: JsonValue,
    pub plain_text: String,
    pub char_count: usize,
    pub line_count: usize,
    pub delta_chars: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EntityConflictBranch {
    pub op_id: String,
    pub device_id: String,
    pub is_current_device: bool,
    pub created_at: String,
    pub updated_at: String,
    pub title: String,
    pub doc_json: JsonValue,
    pub plain_text: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EntityConflict {
    pub entity_id: String,
    pub conflict_count: usize,
    pub base_op_id: Option<String>,
    pub base_plain_text: String,
    pub merged_doc_json: JsonValue,
    pub branches: Vec<EntityConflictBranch>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EntityRefBadge {
    pub id: String,
    pub title: String,
    pub icon: String,
    pub color: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EntityListItem {
    pub id: String,
    pub kind: EntityKind,
    pub title: String,
    pub icon: String,
    pub color: Option<String>,
    pub types: Vec<EntityRefBadge>,
    pub fact_count: i64,
    pub updated_at: String,
    #[serde(default)]
    pub has_conflict: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SelectOption {
    pub label: String,
    #[serde(default)]
    pub color: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PredicateDef {
    pub id: String,
    pub title: String,
    pub icon: String,
    pub color: Option<String>,
    pub slug: String,
    pub value_type: ValueType,
    pub temporal_mode: TemporalMode,
    pub unit: Option<String>,
    pub default_for_type_id: Option<String>,
    #[serde(default)]
    pub default_for_type_ids: Vec<String>,
    #[serde(default)]
    pub target_type_id: Option<String>,
    #[serde(default)]
    pub target_type_ids: Vec<String>,
    #[serde(default)]
    pub formula: Option<String>,
    #[serde(default)]
    pub inverse_label: Option<String>,
    #[serde(default)]
    pub cardinality: Option<String>,
    #[serde(default)]
    pub show_as_tab: bool,
    #[serde(default)]
    pub hide_when_empty: bool,
    #[serde(default)]
    pub options: Vec<SelectOption>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Fact {
    pub id: String,
    pub subject_id: String,
    pub predicate_id: String,
    pub value_number: Option<f64>,
    pub value_text: Option<String>,
    pub value_bool: Option<bool>,
    pub value_entity_id: Option<String>,
    pub observed_at: String,
    pub recorded_at: String,
    pub note: Option<String>,
    pub meta_json: JsonValue,
    pub retracted_at: Option<String>,
    pub supersedes_fact_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SeriesPoint {
    pub fact_id: String,
    pub observed_at: String,
    pub value: f64,
    pub note: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DailyBucket {
    pub date: String,
    pub sum: f64,
    pub count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PropertySummary {
    pub predicate: PredicateDef,
    pub latest_fact: Option<Fact>,
    pub previous_fact: Option<Fact>,
    pub delta: Option<f64>,
    pub delta_pct: Option<f64>,
    pub today_sum: Option<f64>,
    pub min_value: Option<f64>,
    pub max_value: Option<f64>,
    pub avg_value: Option<f64>,
    pub total_count: usize,
    pub sparkline: Vec<SeriesPoint>,
    pub daily_buckets: Vec<DailyBucket>,
    pub recent_facts: Vec<Fact>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EntityDetail {
    pub entity: Entity,
    pub types: Vec<EntityRefBadge>,
    pub properties: Vec<PropertySummary>,
    pub recent_events: Vec<TimelineEntry>,
    #[serde(default)]
    pub backlinks: Vec<BacklinkItem>,
    #[serde(default)]
    pub outgoing_links: Vec<EntityRefBadge>,
    #[serde(default)]
    pub attachments: Vec<AttachmentMeta>,
    #[serde(default)]
    pub conflict: Option<EntityConflict>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TimelineEntry {
    pub fact: Fact,
    pub subject: EntityRefBadge,
    pub predicate: PredicateDef,
    pub value_entity: Option<EntityRefBadge>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateEntityInput {
    pub kind: EntityKind,
    pub title: String,
    pub icon: Option<String>,
    pub color: Option<String>,
    pub type_ids: Option<Vec<String>>,
    pub doc_json: Option<JsonValue>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateEntityInput {
    pub id: String,
    pub title: Option<String>,
    pub icon: Option<String>,
    pub color: Option<String>,
    pub doc_json: Option<JsonValue>,
    pub archived: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreatePredicateInput {
    pub title: String,
    pub slug: Option<String>,
    pub icon: Option<String>,
    pub color: Option<String>,
    pub value_type: ValueType,
    pub temporal_mode: TemporalMode,
    pub unit: Option<String>,
    pub default_for_type_id: Option<String>,
    #[serde(default)]
    pub default_for_type_ids: Option<Vec<String>>,
    #[serde(default)]
    pub target_type_id: Option<String>,
    #[serde(default)]
    pub target_type_ids: Option<Vec<String>>,
    #[serde(default)]
    pub formula: Option<String>,
    #[serde(default)]
    pub inverse_label: Option<String>,
    #[serde(default)]
    pub cardinality: Option<String>,
    #[serde(default)]
    pub show_as_tab: Option<bool>,
    #[serde(default)]
    pub hide_when_empty: Option<bool>,
    #[serde(default)]
    pub options: Option<Vec<SelectOption>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdatePredicateInput {
    pub id: String,
    pub title: Option<String>,
    pub slug: Option<String>,
    pub icon: Option<String>,
    pub color: Option<String>,
    pub value_type: Option<ValueType>,
    pub temporal_mode: Option<TemporalMode>,
    /// Empty string clears the unit; None keeps the current value.
    pub unit: Option<String>,
    /// Empty string clears default_for_type_id; None keeps the current value.
    pub default_for_type_id: Option<String>,
    /// When set, replaces the full list of default types for this predicate.
    #[serde(default)]
    pub default_for_type_ids: Option<Vec<String>>,
    /// Empty string clears target_type_id; None keeps the current value.
    #[serde(default)]
    pub target_type_id: Option<String>,
    /// When set, replaces the full list of target types for this entity_ref predicate.
    #[serde(default)]
    pub target_type_ids: Option<Vec<String>>,
    /// Empty string clears formula (switches back to manual property); None keeps the current value.
    #[serde(default)]
    pub formula: Option<String>,
    /// Empty string clears inverse_label; None keeps the current value.
    #[serde(default)]
    pub inverse_label: Option<String>,
    /// "one" (1:1 / N:1) or "many" (1:N / M:N); empty clears to default ("one"); None keeps current.
    #[serde(default)]
    pub cardinality: Option<String>,
    /// Whether this entity_ref relation should appear as a dedicated tab on source & target objects.
    #[serde(default)]
    pub show_as_tab: Option<bool>,
    /// Whether this property should be hidden on objects & in creation dialogs while empty (e.g. date of death).
    #[serde(default)]
    pub hide_when_empty: Option<bool>,
    /// Predefined colored options for `select` / `multi_select` value types.
    #[serde(default)]
    pub options: Option<Vec<SelectOption>>,
    pub archived: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordFactInput {
    pub subject_id: String,
    pub predicate_id: String,
    pub value_number: Option<f64>,
    pub value_text: Option<String>,
    pub value_bool: Option<bool>,
    pub value_entity_id: Option<String>,
    pub observed_at: Option<String>,
    pub note: Option<String>,
    pub meta_json: Option<JsonValue>,
    pub supersedes_fact_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateFactInput {
    pub fact_id: String,
    pub value_number: Option<f64>,
    pub value_text: Option<String>,
    pub value_bool: Option<bool>,
    pub value_entity_id: Option<String>,
    pub observed_at: Option<String>,
    pub note: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuickCapturePreview {
    pub raw: String,
    pub subject: Option<EntityRefBadge>,
    pub predicate: Option<PredicateDef>,
    pub value_number: Option<f64>,
    pub value_text: Option<String>,
    pub observed_at: String,
    pub note: Option<String>,
    pub ready: bool,
    pub hint: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TypeTablePropertyValue {
    pub predicate_id: String,
    pub value_number: Option<f64>,
    pub value_text: Option<String>,
    pub value_bool: Option<bool>,
    pub value_entity_id: Option<String>,
    pub value_entity_title: Option<String>,
    pub value_entity_icon: Option<String>,
    pub observed_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TypeDatabaseRow {
    pub entity_id: String,
    pub title: String,
    pub icon: String,
    pub updated_at: String,
    pub fact_count: i64,
    pub has_conflict: bool,
    pub other_types: Vec<EntityRefBadge>,
    pub values: HashMap<String, TypeTablePropertyValue>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TypeDatabaseView {
    pub type_id: String,
    pub predicates: Vec<PredicateDef>,
    pub rows: Vec<TypeDatabaseRow>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceOverview {
    pub entities: Vec<EntityListItem>,
    pub types: Vec<EntityRefBadge>,
    pub predicates: Vec<PredicateDef>,
    #[serde(default)]
    pub archived_entities: Vec<EntityListItem>,
    #[serde(default)]
    pub archived_types: Vec<EntityRefBadge>,
    #[serde(default)]
    pub archived_predicates: Vec<PredicateDef>,
    #[serde(default)]
    pub trashed_count: usize,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TimelineFilter {
    pub entity_id: Option<String>,
    pub predicate_id: Option<String>,
    pub from: Option<String>,
    pub to: Option<String>,
    pub query: Option<String>,
    pub limit: Option<usize>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SearchHitKind {
    Entity,
    Fact,
    Attachment,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchHit {
    pub kind: SearchHitKind,
    pub entity_id: String,
    pub entity_title: String,
    pub entity_icon: String,
    pub fact_id: Option<String>,
    pub predicate_title: Option<String>,
    pub predicate_icon: Option<String>,
    pub snippet: String,
    pub timestamp: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BacklinkSourceKind {
    Doc,
    Fact,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BacklinkItem {
    pub source_entity: EntityRefBadge,
    pub source_kind: BacklinkSourceKind,
    pub fact_id: Option<String>,
    pub predicate: Option<PredicateDef>,
    pub snippet: String,
    pub timestamp: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AttachmentMeta {
    pub id: String,
    pub entity_id: String,
    pub fact_id: Option<String>,
    pub filename: String,
    pub mime_type: String,
    pub size_bytes: i64,
    pub sha256: String,
    pub note: Option<String>,
    #[serde(default)]
    pub extracted_text: Option<String>,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AttachmentData {
    pub meta: AttachmentMeta,
    pub data_base64: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AddAttachmentInput {
    pub entity_id: String,
    pub fact_id: Option<String>,
    pub filename: String,
    pub mime_type: String,
    pub data_base64: String,
    pub note: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ZipExportResult {
    pub path: String,
    pub size_bytes: u64,
    pub entity_count: usize,
    pub archived_entity_count: usize,
    pub fact_count: usize,
    pub attachment_count: usize,
    pub attachment_bytes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrashedEntityItem {
    pub id: String,
    pub kind: EntityKind,
    pub title: String,
    pub icon: String,
    pub color: Option<String>,
    pub types: Vec<EntityRefBadge>,
    pub deleted_at: String,
    pub updated_at: String,
    pub fact_count: i64,
    pub attachment_count: i64,
    pub days_remaining: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ZipRestorePreview {
    pub format: String,
    pub exported_at: Option<String>,
    pub total_types: usize,
    pub new_types: usize,
    pub total_predicates: usize,
    pub new_predicates: usize,
    pub total_entities: usize,
    pub new_entities: usize,
    pub total_facts: usize,
    pub new_facts: usize,
    pub total_attachments: usize,
    pub new_attachments: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ZipRestoreResult {
    pub types_restored: usize,
    pub predicates_restored: usize,
    pub entities_restored: usize,
    pub entities_updated: usize,
    pub facts_restored: usize,
    pub attachments_restored: usize,
    pub skipped: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JournalNoteEntry {
    pub entity_id: String,
    pub title: String,
    pub icon: String,
    pub day_key: String,
    pub scope: String,
    pub doc_json: JsonValue,
    pub attachment_count: i64,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DayEntityPropChip {
    pub predicate_id: String,
    pub title: String,
    pub icon: String,
    pub display_value: String,
    pub entity_ref_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DayRelatedEntity {
    pub entity_id: String,
    pub title: String,
    pub icon: String,
    pub color: Option<String>,
    pub type_ids: Vec<String>,
    pub matched_date: String,
    pub matched_predicate_title: Option<String>,
    pub snippet: String,
    pub updated_at: String,
    pub properties: Vec<DayEntityPropChip>,
}
