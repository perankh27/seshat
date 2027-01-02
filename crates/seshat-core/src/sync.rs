use serde::{Deserialize, Serialize};
use serde_json::Value as JsonValue;

use crate::models::{EntityKind, SelectOption, TemporalMode, ValueType};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum SyncOpPayload {
    UpsertEntity {
        id: String,
        kind: EntityKind,
        title: String,
        icon: String,
        color: Option<String>,
        doc_json: JsonValue,
        created_at: String,
        updated_at: String,
        archived: bool,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        parent_op_ids: Vec<String>,
    },
    SetEntityType {
        entity_id: String,
        type_id: String,
        assigned: bool,
        changed_at: String,
    },
    UpsertPredicate {
        predicate_id: String,
        slug: String,
        value_type: ValueType,
        temporal_mode: TemporalMode,
        unit: Option<String>,
        default_for_type_id: Option<String>,
        #[serde(default)]
        default_for_type_ids: Option<Vec<String>>,
        #[serde(default)]
        target_type_id: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        target_type_ids: Option<Vec<String>>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        formula: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        inverse_label: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        cardinality: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        show_as_tab: Option<bool>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        hide_when_empty: Option<bool>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        options: Option<Vec<SelectOption>>,
    },
    RecordFact {
        id: String,
        subject_id: String,
        predicate_id: String,
        value_number: Option<f64>,
        value_text: Option<String>,
        value_bool: Option<bool>,
        value_entity_id: Option<String>,
        observed_at: String,
        recorded_at: String,
        note: Option<String>,
        meta_json: JsonValue,
        supersedes_fact_id: Option<String>,
    },
    UpdateFactNote {
        fact_id: String,
        note: Option<String>,
        updated_at: String,
    },
    RetractFact {
        fact_id: String,
        retracted_at: String,
    },
    DeleteEntity {
        id: String,
        deleted_at: String,
    },
    RestoreEntity {
        id: String,
        restored_at: String,
    },
    PurgeEntity {
        id: String,
        purged_at: String,
    },
    AddAttachment {
        id: String,
        entity_id: String,
        fact_id: Option<String>,
        filename: String,
        mime_type: String,
        size_bytes: i64,
        sha256: String,
        data_base64: String,
        note: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        extracted_text: Option<String>,
        created_at: String,
    },
    UpdateAttachmentText {
        id: String,
        extracted_text: Option<String>,
        updated_at: String,
    },
    DeleteAttachment {
        id: String,
        deleted_at: String,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncOp {
    pub op_id: String,
    pub device_id: String,
    pub payload: SyncOpPayload,
    pub created_at: String,
    pub server_seq: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PushRequest {
    pub device_id: String,
    pub ops: Vec<SyncOp>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AckedOp {
    pub op_id: String,
    pub server_seq: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PushResponse {
    pub acked: Vec<AckedOp>,
    pub latest_seq: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PullResponse {
    pub ops: Vec<SyncOp>,
    pub latest_seq: i64,
    pub has_more: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncConfig {
    pub server_url: String,
    pub lan_url: String,
    pub token: String,
    pub auto_sync: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncStatus {
    pub device_id: String,
    pub server_url: String,
    pub lan_url: String,
    pub has_token: bool,
    pub auto_sync: bool,
    pub pending_ops: i64,
    pub last_pulled_seq: i64,
    pub last_sync_at: Option<String>,
    pub last_error: Option<String>,
    pub active_endpoint: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncRunResult {
    pub pushed: usize,
    pub pulled: usize,
    pub latest_seq: i64,
    pub synced_at: String,
    pub endpoint: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WsNotification {
    pub latest_seq: i64,
    pub from_device: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HealthResponse {
    pub status: String,
    pub configured: bool,
    pub latest_seq: i64,
    pub version: String,
}
