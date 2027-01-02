use std::collections::{BTreeMap, HashMap, HashSet};
use std::time::Duration;

use chrono::{Datelike, Local, NaiveDate};
use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value as JsonValue};
use seshat_core::db::SeshatDb;
use seshat_core::models::{
    CreateEntityInput, EntityKind, RecordFactInput, TimelineFilter, UpdateEntityInput, ValueType,
};

use crate::nextcloud_caldav::{self, NextcloudCaldavConfig};
use crate::settings::{IntegrationTestResult, PublicAiSettings, StoredServerSettings};
use crate::ServerState;

const DEFAULT_GEMINI_MODEL: &str = "gemini-3.5-flash-lite";
const DEFAULT_OPENAI_MODEL: &str = "gpt-4o-mini";
const DEFAULT_OPENROUTER_MODEL: &str = "google/gemini-2.5-flash";
const DEFAULT_OLLAMA_MODEL: &str = "qwen2.5:7b";
const DEFAULT_ANTHROPIC_MODEL: &str = "claude-sonnet-4-20250514";
const MAX_TOOL_ROUNDS: usize = 6;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AiProviderKind {
    Gemini,
    OpenAiCompatible,
    Anthropic,
}

#[derive(Debug, Clone)]
pub struct AssistantConfig {
    pub provider_id: String, // "gemini" | "openai" | "openrouter" | "ollama" | "anthropic" | "custom"
    pub kind: AiProviderKind,
    pub api_key: String,
    pub model: String,
    pub base_url: String,
    pub source: String, // "ui" | "env"
}

fn default_model_for_provider(provider_id: &str) -> &'static str {
    match provider_id {
        "openai" => DEFAULT_OPENAI_MODEL,
        "openrouter" => DEFAULT_OPENROUTER_MODEL,
        "ollama" => DEFAULT_OLLAMA_MODEL,
        "anthropic" => DEFAULT_ANTHROPIC_MODEL,
        "custom" => DEFAULT_OPENAI_MODEL,
        _ => DEFAULT_GEMINI_MODEL,
    }
}

fn default_base_url_for_provider(provider_id: &str) -> &'static str {
    match provider_id {
        "openai" => "https://api.openai.com/v1",
        "openrouter" => "https://openrouter.ai/api/v1",
        "ollama" => "http://localhost:11434/v1",
        "anthropic" => "https://api.anthropic.com",
        _ => "",
    }
}

fn provider_kind(provider_id: &str) -> AiProviderKind {
    match provider_id {
        "gemini" => AiProviderKind::Gemini,
        "anthropic" => AiProviderKind::Anthropic,
        _ => AiProviderKind::OpenAiCompatible,
    }
}

fn env_non_empty(keys: &[&str]) -> Option<String> {
    for key in keys {
        if let Ok(val) = std::env::var(key) {
            let trimmed = val.trim();
            if !trimmed.is_empty() {
                return Some(trimmed.to_string());
            }
        }
    }
    None
}

impl AssistantConfig {
    pub fn from_env() -> Option<Self> {
        let explicit_provider = env_non_empty(&["AI_PROVIDER", "SESHAT_AI_PROVIDER"])
            .map(|s| s.to_lowercase());

        let provider_id = if let Some(p) = explicit_provider {
            p
        } else if env_non_empty(&["GEMINI_API_KEY", "SESHAT_GEMINI_API_KEY"]).is_some() {
            "gemini".to_string()
        } else if env_non_empty(&["OPENAI_API_KEY", "SESHAT_OPENAI_API_KEY"]).is_some() {
            "openai".to_string()
        } else if env_non_empty(&["ANTHROPIC_API_KEY", "SESHAT_ANTHROPIC_API_KEY"]).is_some() {
            "anthropic".to_string()
        } else if env_non_empty(&["AI_BASE_URL", "SESHAT_AI_BASE_URL"]).is_some() {
            "custom".to_string()
        } else {
            return None;
        };

        let kind = provider_kind(&provider_id);
        let api_key = match provider_id.as_str() {
            "gemini" => env_non_empty(&["GEMINI_API_KEY", "SESHAT_GEMINI_API_KEY", "AI_API_KEY"])
                .unwrap_or_default(),
            "anthropic" => {
                env_non_empty(&["ANTHROPIC_API_KEY", "SESHAT_ANTHROPIC_API_KEY", "AI_API_KEY"])
                    .unwrap_or_default()
            }
            "openrouter" => env_non_empty(&["OPENROUTER_API_KEY", "AI_API_KEY", "OPENAI_API_KEY"])
                .unwrap_or_default(),
            _ => env_non_empty(&["AI_API_KEY", "OPENAI_API_KEY", "SESHAT_OPENAI_API_KEY"])
                .unwrap_or_default(),
        };

        let base_url = env_non_empty(&["AI_BASE_URL", "SESHAT_AI_BASE_URL"])
            .map(|s| s.trim_end_matches('/').to_string())
            .unwrap_or_else(|| default_base_url_for_provider(&provider_id).to_string());

        let model = env_non_empty(&[
            "AI_MODEL",
            "SESHAT_AI_MODEL",
            "GEMINI_MODEL",
            "SESHAT_GEMINI_MODEL",
            "OPENAI_MODEL",
            "ANTHROPIC_MODEL",
        ])
        .unwrap_or_else(|| default_model_for_provider(&provider_id).to_string());

        let requires_key = !matches!(provider_id.as_str(), "ollama" | "custom");
        if requires_key && api_key.is_empty() {
            return None;
        }
        if kind == AiProviderKind::OpenAiCompatible && base_url.is_empty() {
            return None;
        }

        Some(Self {
            provider_id,
            kind,
            api_key,
            model,
            base_url,
            source: "env".to_string(),
        })
    }

    pub fn resolve(stored: &StoredServerSettings) -> Option<Self> {
        let env_cfg = Self::from_env();
        let ui = &stored.ai;
        let has_ui_override = !ui.provider.is_empty()
            || !ui.api_key.is_empty()
            || !ui.model.is_empty()
            || !ui.base_url.is_empty();

        if !has_ui_override {
            return env_cfg;
        }

        let provider_id = if !ui.provider.is_empty() {
            ui.provider.clone()
        } else if let Some(ref e) = env_cfg {
            e.provider_id.clone()
        } else {
            "gemini".to_string()
        };
        let kind = provider_kind(&provider_id);

        let api_key = if !ui.api_key.is_empty() {
            ui.api_key.clone()
        } else if let Some(ref e) = env_cfg {
            if e.provider_id == provider_id {
                e.api_key.clone()
            } else {
                String::new()
            }
        } else {
            String::new()
        };

        let base_url = if !ui.base_url.is_empty() {
            ui.base_url.trim_end_matches('/').to_string()
        } else if let Some(ref e) = env_cfg {
            if e.provider_id == provider_id && !e.base_url.is_empty() {
                e.base_url.clone()
            } else {
                default_base_url_for_provider(&provider_id).to_string()
            }
        } else {
            default_base_url_for_provider(&provider_id).to_string()
        };

        let model = if !ui.model.is_empty() {
            ui.model.clone()
        } else if let Some(ref e) = env_cfg {
            if e.provider_id == provider_id {
                e.model.clone()
            } else {
                default_model_for_provider(&provider_id).to_string()
            }
        } else {
            default_model_for_provider(&provider_id).to_string()
        };

        let requires_key = !matches!(provider_id.as_str(), "ollama" | "custom");
        if requires_key && api_key.is_empty() {
            return None;
        }
        if kind == AiProviderKind::OpenAiCompatible && base_url.is_empty() {
            return None;
        }

        Some(Self {
            provider_id,
            kind,
            api_key,
            model,
            base_url,
            source: "ui".to_string(),
        })
    }

    pub fn resolve_from_state(state: &ServerState) -> Option<Self> {
        let guard = state.settings.lock().ok()?;
        Self::resolve(&guard)
    }

    /// Resolves the dedicated AI configuration for "Sensible Daten" (typically local Ollama).
    /// NEVER falls back to the standard/cloud AI configuration (fail-closed!).
    pub fn from_env_sensitive() -> Option<Self> {
        let provider_id = env_non_empty(&["SESHAT_SENSITIVE_AI_PROVIDER"])
            .map(|s| s.to_lowercase())
            .or_else(|| {
                if env_non_empty(&["SESHAT_SENSITIVE_AI_BASE_URL", "SESHAT_SENSITIVE_AI_MODEL"])
                    .is_some()
                {
                    Some("ollama".to_string())
                } else {
                    None
                }
            })?;
        let kind = provider_kind(&provider_id);
        let api_key = env_non_empty(&["SESHAT_SENSITIVE_AI_API_KEY"]).unwrap_or_default();
        let base_url = env_non_empty(&["SESHAT_SENSITIVE_AI_BASE_URL"])
            .map(|s| s.trim_end_matches('/').to_string())
            .unwrap_or_else(|| default_base_url_for_provider(&provider_id).to_string());
        let model = env_non_empty(&["SESHAT_SENSITIVE_AI_MODEL"])
            .unwrap_or_else(|| default_model_for_provider(&provider_id).to_string());

        let requires_key = !matches!(provider_id.as_str(), "ollama" | "custom");
        if requires_key && api_key.is_empty() {
            return None;
        }
        if kind == AiProviderKind::OpenAiCompatible && base_url.is_empty() {
            return None;
        }
        Some(Self {
            provider_id,
            kind,
            api_key,
            model,
            base_url,
            source: "env".to_string(),
        })
    }

    pub fn resolve_sensitive(stored: &StoredServerSettings) -> Option<Self> {
        let env_cfg = Self::from_env_sensitive();
        let ui = &stored.sensitive_ai;
        let has_ui_override = !ui.provider.is_empty()
            || !ui.api_key.is_empty()
            || !ui.model.is_empty()
            || !ui.base_url.is_empty();

        if !has_ui_override {
            return env_cfg;
        }

        let provider_id = if !ui.provider.is_empty() {
            ui.provider.clone()
        } else if let Some(ref e) = env_cfg {
            e.provider_id.clone()
        } else {
            "ollama".to_string()
        };
        if provider_id == "none" || provider_id == "disabled" {
            return None;
        }
        let kind = provider_kind(&provider_id);
        let api_key = if !ui.api_key.is_empty() {
            ui.api_key.clone()
        } else if let Some(ref e) = env_cfg {
            if e.provider_id == provider_id {
                e.api_key.clone()
            } else {
                String::new()
            }
        } else {
            String::new()
        };
        let base_url = if !ui.base_url.is_empty() {
            ui.base_url.trim_end_matches('/').to_string()
        } else if let Some(ref e) = env_cfg {
            if e.provider_id == provider_id && !e.base_url.is_empty() {
                e.base_url.clone()
            } else {
                default_base_url_for_provider(&provider_id).to_string()
            }
        } else {
            default_base_url_for_provider(&provider_id).to_string()
        };
        let model = if !ui.model.is_empty() {
            ui.model.clone()
        } else if let Some(ref e) = env_cfg {
            if e.provider_id == provider_id && !e.model.is_empty() {
                e.model.clone()
            } else {
                default_model_for_provider(&provider_id).to_string()
            }
        } else {
            default_model_for_provider(&provider_id).to_string()
        };

        let requires_key = !matches!(provider_id.as_str(), "ollama" | "custom");
        if requires_key && api_key.is_empty() {
            return None;
        }
        if kind == AiProviderKind::OpenAiCompatible && base_url.is_empty() {
            return None;
        }
        Some(Self {
            provider_id,
            kind,
            api_key,
            model,
            base_url,
            source: "ui".to_string(),
        })
    }

    pub fn resolve_sensitive_from_state(state: &ServerState) -> Option<Self> {
        let guard = state.settings.lock().ok()?;
        Self::resolve_sensitive(&guard)
    }
}

pub fn public_sensitive_ai_settings(stored: &StoredServerSettings) -> PublicAiSettings {
    if let Some(cfg) = AssistantConfig::resolve_sensitive(stored) {
        return PublicAiSettings {
            provider: cfg.provider_id,
            model: cfg.model,
            base_url: cfg.base_url,
            has_api_key: !cfg.api_key.is_empty(),
            configured: true,
            source: cfg.source,
        };
    }
    let ui = &stored.sensitive_ai;
    let provider = if !ui.provider.is_empty() {
        ui.provider.clone()
    } else {
        "ollama".to_string()
    };
    PublicAiSettings {
        provider: provider.clone(),
        model: if !ui.model.is_empty() {
            ui.model.clone()
        } else {
            default_model_for_provider(&provider).to_string()
        },
        base_url: if !ui.base_url.is_empty() {
            ui.base_url.clone()
        } else {
            "http://localhost:11434/v1".to_string()
        },
        has_api_key: !ui.api_key.is_empty(),
        configured: false,
        source: "none".to_string(),
    }
}

pub fn public_ai_settings(stored: &StoredServerSettings) -> PublicAiSettings {
    if let Some(cfg) = AssistantConfig::resolve(stored) {
        return PublicAiSettings {
            provider: cfg.provider_id,
            model: cfg.model,
            base_url: cfg.base_url,
            has_api_key: !cfg.api_key.is_empty(),
            configured: true,
            source: cfg.source,
        };
    }
    let ui = &stored.ai;
    let provider = if !ui.provider.is_empty() {
        ui.provider.clone()
    } else {
        "gemini".to_string()
    };
    PublicAiSettings {
        provider: provider.clone(),
        model: if !ui.model.is_empty() {
            ui.model.clone()
        } else {
            default_model_for_provider(&provider).to_string()
        },
        base_url: if !ui.base_url.is_empty() {
            ui.base_url.clone()
        } else {
            default_base_url_for_provider(&provider).to_string()
        },
        has_api_key: !ui.api_key.is_empty(),
        configured: false,
        source: "none".to_string(),
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssistantStatus {
    pub configured: bool,
    pub provider: String,
    pub model: String,
    #[serde(default)]
    pub sensitive_configured: bool,
    #[serde(default)]
    pub sensitive_provider: String,
    #[serde(default)]
    pub sensitive_model: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssistantChatMessage {
    pub role: String, // "user" | "assistant"
    pub text: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssistantChatRequest {
    pub messages: Vec<AssistantChatMessage>,
    #[serde(default)]
    pub locale: Option<String>,
    #[serde(default)]
    pub active_entity_id: Option<String>,
    #[serde(default)]
    pub active_entity_title: Option<String>,
    /// When true, uses the dedicated Sensitive-Data AI model (e.g. local Ollama) and allows
    /// access to objects marked with the system property "Sensible Daten".
    /// When false (default), sensitive objects are strictly blocked across all tools & context.
    #[serde(default)]
    pub include_sensitive: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssistantActionLog {
    pub tool: String,
    pub summary: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub entity_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub entity_title: Option<String>,
    pub mutated: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssistantChatResponse {
    pub reply: String,
    pub model: String,
    pub actions: Vec<AssistantActionLog>,
    pub mutated: bool,
    #[serde(default)]
    pub sensitive_mode: bool,
}

pub fn get_status(
    cfg: Option<&AssistantConfig>,
    sensitive_cfg: Option<&AssistantConfig>,
) -> AssistantStatus {
    let (configured, provider, model) = match cfg {
        Some(c) => (true, c.provider_id.clone(), c.model.clone()),
        None => (false, "gemini".to_string(), DEFAULT_GEMINI_MODEL.to_string()),
    };
    let (sensitive_configured, sensitive_provider, sensitive_model) = match sensitive_cfg {
        Some(c) => (true, c.provider_id.clone(), c.model.clone()),
        None => (false, "ollama".to_string(), DEFAULT_OLLAMA_MODEL.to_string()),
    };
    AssistantStatus {
        configured,
        provider,
        model,
        sensitive_configured,
        sensitive_provider,
        sensitive_model,
    }
}

fn lowercase_schema_types(val: &JsonValue) -> JsonValue {
    match val {
        JsonValue::Object(map) => {
            let mut out = serde_json::Map::new();
            for (k, v) in map {
                if k == "type" {
                    if let Some(s) = v.as_str() {
                        out.insert(k.clone(), JsonValue::String(s.to_lowercase()));
                        continue;
                    }
                }
                out.insert(k.clone(), lowercase_schema_types(v));
            }
            JsonValue::Object(out)
        }
        JsonValue::Array(arr) => {
            JsonValue::Array(arr.iter().map(lowercase_schema_types).collect())
        }
        other => other.clone(),
    }
}

fn openai_tool_declarations() -> JsonValue {
    let decls = gemini_tool_declarations()[0]["functionDeclarations"]
        .as_array()
        .cloned()
        .unwrap_or_default();
    let tools: Vec<JsonValue> = decls
        .into_iter()
        .map(|d| {
            json!({
                "type": "function",
                "function": {
                    "name": d["name"],
                    "description": d["description"],
                    "parameters": lowercase_schema_types(&d["parameters"]),
                }
            })
        })
        .collect();
    JsonValue::Array(tools)
}

fn anthropic_tool_declarations() -> JsonValue {
    let decls = gemini_tool_declarations()[0]["functionDeclarations"]
        .as_array()
        .cloned()
        .unwrap_or_default();
    let tools: Vec<JsonValue> = decls
        .into_iter()
        .map(|d| {
            json!({
                "name": d["name"],
                "description": d["description"],
                "input_schema": lowercase_schema_types(&d["parameters"]),
            })
        })
        .collect();
    JsonValue::Array(tools)
}

fn gemini_tool_declarations() -> JsonValue {
    json!([{
        "functionDeclarations": [
            {
                "name": "search_workspace",
                "description": "Full-text search across all Seshat objects, notes, facts, and attachments.",
                "parameters": {
                    "type": "OBJECT",
                    "properties": {
                        "query": { "type": "STRING", "description": "Search query string." },
                        "limit": { "type": "INTEGER", "description": "Max hits to return (default 15, max 40)." }
                    },
                    "required": ["query"]
                }
            },
            {
                "name": "list_types",
                "description": "List all object types/traits in the workspace with object counts and default properties.",
                "parameters": { "type": "OBJECT", "properties": {} }
            },
            {
                "name": "list_entities",
                "description": "List objects in the workspace, optionally filtered by type name and/or search text.",
                "parameters": {
                    "type": "OBJECT",
                    "properties": {
                        "type_name": { "type": "STRING", "description": "Optional type name filter (e.g. 'Hund', 'Journal', 'Artikel')." },
                        "query": { "type": "STRING", "description": "Optional substring filter on title." },
                        "limit": { "type": "INTEGER", "description": "Max results (default 30, max 100)." }
                    }
                }
            },
            {
                "name": "get_entity",
                "description": "Read a Seshat object including its types, structured properties, full markdown note, and backlinks.",
                "parameters": {
                    "type": "OBJECT",
                    "properties": {
                        "entity_id": { "type": "STRING", "description": "UUID of the object (preferred if known)." },
                        "title": { "type": "STRING", "description": "Title (or part of title) if entity_id is unknown." }
                    }
                }
            },
            {
                "name": "get_timeline",
                "description": "Query structured facts / time-series measurements (e.g. weight history, vet visits, prices) with optional filters.",
                "parameters": {
                    "type": "OBJECT",
                    "properties": {
                        "entity_id": { "type": "STRING", "description": "Optional subject object UUID." },
                        "entity_title": { "type": "STRING", "description": "Optional subject object title." },
                        "predicate_name": { "type": "STRING", "description": "Optional property name or slug (e.g. 'Gewicht', 'Tierarztbesuch', 'Preis')." },
                        "from": { "type": "STRING", "description": "Optional start date YYYY-MM-DD." },
                        "to": { "type": "STRING", "description": "Optional end date YYYY-MM-DD." },
                        "limit": { "type": "INTEGER", "description": "Max entries (default 40, max 150)." }
                    }
                }
            },
            {
                "name": "create_entity",
                "description": "Create a new object in Seshat with optional type names and emoji icon.",
                "parameters": {
                    "type": "OBJECT",
                    "properties": {
                        "title": { "type": "STRING", "description": "Title of the new object." },
                        "type_names": {
                            "type": "ARRAY",
                            "items": { "type": "STRING" },
                            "description": "Optional list of type names (e.g. ['Task'], ['Hund'], ['Page'])."
                        },
                        "icon": { "type": "STRING", "description": "Optional emoji icon (defaults to type icon or 📄)." }
                    },
                    "required": ["title"]
                }
            },
            {
                "name": "record_fact",
                "description": "Record a structured property, measurement, or relation (Fact) on a Seshat object. Supports numbers, text, dates, booleans, and entity references (resolved by target object title or UUID).",
                "parameters": {
                    "type": "OBJECT",
                    "properties": {
                        "entity_id": { "type": "STRING", "description": "Target object UUID (preferred if known)." },
                        "entity_title": { "type": "STRING", "description": "Target object title if entity_id is unknown." },
                        "predicate_name": { "type": "STRING", "description": "Property name or slug (e.g. 'Gewicht', 'Tierarztbesuch', 'Geburtsdatum', 'Preis')." },
                        "value": { "type": "STRING", "description": "Value as string (number like '6.45', date 'YYYY-MM-DD' or 'DD.MM.YYYY', boolean 'true'/'false', text, or target object title/UUID for entity_ref)." },
                        "observed_at": { "type": "STRING", "description": "Optional ISO-8601 timestamp or YYYY-MM-DD date for backdated entries." },
                        "note": { "type": "STRING", "description": "Optional note / reason for this fact." }
                    },
                    "required": ["predicate_name", "value"]
                }
            },
            {
                "name": "append_note",
                "description": "Append formatted Markdown blocks (headings, paragraphs, bullet lists, '- [ ]' checkboxes, and '@ObjectTitle' mentions) to an existing Seshat object's note.",
                "parameters": {
                    "type": "OBJECT",
                    "properties": {
                        "entity_id": { "type": "STRING", "description": "Target object UUID (preferred if known)." },
                        "entity_title": { "type": "STRING", "description": "Target object title if entity_id is unknown." },
                        "markdown": { "type": "STRING", "description": "Markdown text to append to the note." }
                    },
                    "required": ["markdown"]
                }
            },
            {
                "name": "open_journal_day",
                "description": "Get or create a daily Journal object for a date ('today', 'tomorrow', 'yesterday', or 'YYYY-MM-DD') so notes or checkboxes can be read or appended to it.",
                "parameters": {
                    "type": "OBJECT",
                    "properties": {
                        "day": { "type": "STRING", "description": "'today', 'tomorrow', 'yesterday', or 'YYYY-MM-DD' (default 'today')." }
                    }
                }
            },
            {
                "name": "query_type_facts",
                "description": "Query and accurately aggregate structured objects of a given type (especially 'Überweisung' / bank transfers, orders, or expenses). Computes exact sums, income/expense totals, averages, and optional grouping by month, category, or counterparty directly in SQLite. Always use this tool for financial totals, monthly comparisons, or spending analysis instead of adding numbers manually.",
                "parameters": {
                    "type": "OBJECT",
                    "properties": {
                        "type_name": { "type": "STRING", "description": "Object type name, e.g. 'Überweisung' or 'Konto'." },
                        "from": { "type": "STRING", "description": "Optional start date YYYY-MM-DD (inclusive)." },
                        "to": { "type": "STRING", "description": "Optional end date YYYY-MM-DD (inclusive)." },
                        "search": { "type": "STRING", "description": "Optional text filter matched against title, Gegenpartei, Verwendungszweck, Kategorie, and Buchungsart." },
                        "category": { "type": "STRING", "description": "Optional exact or partial filter on Kategorie." },
                        "counterparty": { "type": "STRING", "description": "Optional filter on Gegenpartei." },
                        "direction": { "type": "STRING", "description": "Optional filter for numeric values: 'all' (default), 'income' (>0), or 'expense' (<0)." },
                        "numeric_predicate": { "type": "STRING", "description": "Optional numeric property name to aggregate (defaults to 'Betrag' / 'Preis' / first numeric property)." },
                        "group_by": { "type": "STRING", "description": "Optional grouping: 'none' (default), 'month', 'category', or 'counterparty'." },
                        "limit": { "type": "INTEGER", "description": "Max individual matching rows to return (default 20, max 60)." }
                    },
                    "required": ["type_name"]
                }
            },
            {
                "name": "sync_nextcloud_tasks",
                "description": "Trigger an immediate bidirectional sync of current month's journal @-checkboxes with Nextcloud Tasks.",
                "parameters": { "type": "OBJECT", "properties": {} }
            }
        ]
    }])
}

fn build_system_instruction(req: &AssistantChatRequest, active_entity_is_sensitive: bool) -> String {
    let now = Local::now();
    let today_iso = now.format("%Y-%m-%d").to_string();
    let weekday = now.format("%A").to_string();
    let lang = req.locale.as_deref().unwrap_or("de");
    let is_en = lang.eq_ignore_ascii_case("en");

    let mut prompt = if is_en {
        format!(
            "You are Seshat's built-in personal knowledge assistant. \
             Today is {today_iso} ({weekday}). \
             ALWAYS respond in English — concisely, helpfully, and accurately. \
             Use the provided Seshat tools to look up facts, notes, time series, types, and objects before answering questions about the user's workspace. \
             When analyzing bank transfers ('Überweisung') or computing sums/totals/monthly breakdowns, ALWAYS call 'query_type_facts' with type_name='Überweisung' and group_by='month' (or 'category'/'counterparty'). \
             Copy all numbers, totals, date ranges, and summary tables 1:1 from the tool result — NEVER do mental arithmetic and NEVER invent values.\n\
             When recording facts or editing notes:\n\
             - Always verify existing objects and property names via tools first.\n\
             - Never invent data that was not found in the workspace.\n\
             - For checkboxes in daily journals, use '- [ ] @ObjectTitle ...' syntax in append_note.\n\
             - Summarize clearly what you read or changed."
        )
    } else {
        format!(
            "Du bist der integrierte persönliche Wissens-Assistent von Seshat. \
             Heute ist {today_iso} ({weekday}). \
             WICHTIG: Antworte AUSSCHLIESSLICH auf Deutsch — niemals auf Chinesisch oder Englisch! \
             Nutze immer zuerst die bereitgestellten Seshat-Tools, um Fakten, Notizen, Zeitreihen, Typen und Objekte abzufragen. \
             Regeln für Bankdaten & Auswertungen:\n\
             - Für Einnahmen/Ausgaben, Summen, Monatsvergleiche oder Kategorien rufe IMMER 'query_type_facts' mit type_name=\"Überweisung\" auf (bei Monatsvergleich unbedingt group_by=\"month\", bei Kategorien group_by=\"category\", bei Empfängern group_by=\"counterparty\").\n\
             - Übernimm alle Beträge, Zeiträume und die fertige 'summaryTable' exakt 1:1 aus dem Tool-Ergebnis. Rechne NIEMALS selbst im Kopf, erfinde NIEMALS Zahlen und verwechsle niemals einzelne Beispielzeilen ('items') mit der Gesamtsumme.\n\
             - Prüfe bei Änderungen zuerst existierende Objekte/Eigenschaften und nutze für Aufgaben in Tagesjournalen '- [ ] @Objektname ...' in append_note.\n\
             - Fasse klar, kompakt und übersichtlich auf Deutsch zusammen."
        )
    };

    if req.include_sensitive {
        if is_en {
            prompt.push_str(
                "\n\nPrivacy mode: You are running as the dedicated private 'Sensible Daten' assistant with full access to sensitive objects (such as bank accounts and bank transfers).",
            );
        } else {
            prompt.push_str(
                "\n\nDatenschutz-Modus: Du läufst als privater lokaler Assistent für 'Sensible Daten' und hast Zugriff auf als sensibel markierte Objekte (z. B. Bankkonten und Überweisungen). Antworte stets auf Deutsch.",
            );
        }
    } else if is_en {
        prompt.push_str(
            "\n\nPrivacy guard: Objects marked with the system property 'Sensible Daten' are strictly hidden from you by the server. If the user asks about bank transfers or other sensitive objects, politely explain that they can switch to the local 'Sensible Daten' assistant mode in the chat header.",
        );
    } else {
        prompt.push_str(
            "\n\nDatenschutz-Schutz: Objekte mit der Eigenschaft 'Sensible Daten' sind für dich serverseitig streng ausgeblendet. Wenn der Nutzer nach Bankdaten oder sensiblen Objekten fragt, weise freundlich darauf hin, oben im Chat auf den lokalen Modus 'Sensible Daten' umzuschalten.",
        );
    }

    if let Some(active_id) = req
        .active_entity_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        if !req.include_sensitive && active_entity_is_sensitive {
            prompt.push_str(
                "\n\nHinweis: Das aktuell geöffnete Objekt ist als 'Sensible Daten' markiert und wird nicht an den Standard-Assistenten übermittelt.",
            );
        } else {
            let title = req
                .active_entity_title
                .as_deref()
                .unwrap_or("(unbenannt)")
                .trim();
            prompt.push_str(&format!(
                "\n\nAktuell geöffnetes Objekt in der UI: \"{title}\" (entity_id: {active_id}). \
                 Bezieht sich der Nutzer auf 'dieses Objekt' oder 'hier', ist dieses Objekt gemeint — bei allgemeinen Fragen (z. B. Bankdaten / Überweisungen) aber immer das passende Tool wie query_type_facts nutzen."
            ));
        }
    }

    prompt
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiModelOption {
    pub id: String,
    pub label: String,
}

pub async fn list_available_models(cfg: &AssistantConfig) -> Result<Vec<AiModelOption>, String> {
    let client = Client::builder()
        .timeout(Duration::from_secs(20))
        .build()
        .map_err(|e| format!("HTTP-Client Fehler: {e}"))?;

    match cfg.kind {
        AiProviderKind::Gemini => {
            let url = "https://generativelanguage.googleapis.com/v1beta/models?pageSize=100";
            let resp = client
                .get(url)
                .header("x-goog-api-key", &cfg.api_key)
                .send()
                .await
                .map_err(|e| format!("Gemini Modelle nicht abrufbar: {e}"))?;
            let status = resp.status();
            let text = resp.text().await.unwrap_or_default();
            if !status.is_success() {
                return Err(format!("Gemini HTTP {status}: {}", text.chars().take(180).collect::<String>()));
            }
            let parsed: JsonValue =
                serde_json::from_str(&text).map_err(|e| format!("Ungültige JSON-Antwort: {e}"))?;
            let mut out = Vec::new();
            if let Some(arr) = parsed.get("models").and_then(|v| v.as_array()) {
                for m in arr {
                    let methods = m
                        .get("supportedGenerationMethods")
                        .and_then(|v| v.as_array())
                        .map(|a| a.iter().filter_map(|x| x.as_str()).collect::<Vec<_>>())
                        .unwrap_or_default();
                    if !methods.iter().any(|s| *s == "generateContent") {
                        continue;
                    }
                    let id = m
                        .get("name")
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .trim_start_matches("models/")
                        .to_string();
                    let low = id.to_lowercase();
                    if !low.contains("gemini")
                        || low.contains("tts")
                        || low.contains("image")
                        || low.contains("transcribe")
                        || low.contains("robotics")
                        || low.contains("computer-use")
                        || low.contains("nano-banana")
                        || low.contains("embedding")
                    {
                        continue;
                    }
                    let display = m
                        .get("displayName")
                        .and_then(|v| v.as_str())
                        .unwrap_or(&id)
                        .trim()
                        .to_string();
                    out.push(AiModelOption {
                        id: id.clone(),
                        label: if display.is_empty() || display == id {
                            id
                        } else {
                            format!("{display} ({id})")
                        },
                    });
                }
            }
            out.reverse();
            Ok(out)
        }
        AiProviderKind::Anthropic => {
            let url = format!("{}/v1/models", cfg.base_url.trim_end_matches('/'));
            let resp = client
                .get(&url)
                .header("x-api-key", &cfg.api_key)
                .header("anthropic-version", "2023-06-01")
                .send()
                .await
                .map_err(|e| format!("Anthropic Modelle nicht abrufbar: {e}"))?;
            let status = resp.status();
            let text = resp.text().await.unwrap_or_default();
            if !status.is_success() {
                return Err(format!("Anthropic HTTP {status}"));
            }
            let parsed: JsonValue =
                serde_json::from_str(&text).map_err(|e| format!("Ungültige JSON-Antwort: {e}"))?;
            let mut out = Vec::new();
            if let Some(arr) = parsed.get("data").and_then(|v| v.as_array()) {
                for m in arr {
                    if let Some(id) = m.get("id").and_then(|v| v.as_str()) {
                        let display = m
                            .get("display_name")
                            .and_then(|v| v.as_str())
                            .unwrap_or(id);
                        out.push(AiModelOption {
                            id: id.to_string(),
                            label: if display == id {
                                id.to_string()
                            } else {
                                format!("{display} ({id})")
                            },
                        });
                    }
                }
            }
            Ok(out)
        }
        AiProviderKind::OpenAiCompatible => {
            let url = format!("{}/models", cfg.base_url.trim_end_matches('/'));
            let mut req = client.get(&url);
            if !cfg.api_key.is_empty() {
                req = req.bearer_auth(&cfg.api_key);
            }
            let resp = req
                .send()
                .await
                .map_err(|e| format!("Modelle nicht abrufbar: {e}"))?;
            let status = resp.status();
            let text = resp.text().await.unwrap_or_default();
            if !status.is_success() {
                return Err(format!("HTTP {status}"));
            }
            let parsed: JsonValue =
                serde_json::from_str(&text).map_err(|e| format!("Ungültige JSON-Antwort: {e}"))?;
            let mut out = Vec::new();
            if let Some(arr) = parsed.get("data").and_then(|v| v.as_array()) {
                for m in arr.iter().take(120) {
                    if let Some(id) = m.get("id").and_then(|v| v.as_str()) {
                        let name = m.get("name").and_then(|v| v.as_str()).unwrap_or(id);
                        out.push(AiModelOption {
                            id: id.to_string(),
                            label: if name == id {
                                id.to_string()
                            } else {
                                format!("{name} ({id})")
                            },
                        });
                    }
                }
            }
            out.sort_by(|a, b| a.id.cmp(&b.id));
            Ok(out)
        }
    }
}

pub async fn test_connection(cfg: &AssistantConfig) -> IntegrationTestResult {
    let timeout_secs = if matches!(cfg.provider_id.as_str(), "ollama" | "custom") {
        90
    } else {
        20
    };
    let client = match Client::builder().timeout(Duration::from_secs(timeout_secs)).build() {
        Ok(c) => c,
        Err(e) => {
            return IntegrationTestResult {
                ok: false,
                message: format!("HTTP-Client Fehler: {e}"),
            }
        }
    };

    let ping_res: Result<String, String> = match cfg.kind {
        AiProviderKind::Gemini => {
            let url = format!(
                "https://generativelanguage.googleapis.com/v1beta/models/{}:generateContent",
                cfg.model
            );
            let payload = json!({
                "contents": [{ "role": "user", "parts": [{ "text": "Reply with OK." }] }],
                "generationConfig": { "maxOutputTokens": 8 }
            });
            match client
                .post(&url)
                .header("x-goog-api-key", &cfg.api_key)
                .header("Content-Type", "application/json")
                .body(payload.to_string())
                .send()
                .await
            {
                Ok(resp) if resp.status().is_success() => Ok(format!(
                    "Verbunden mit Gemini ({})",
                    cfg.model
                )),
                Ok(resp) => {
                    let st = resp.status();
                    let body = resp.text().await.unwrap_or_default();
                    let msg = serde_json::from_str::<JsonValue>(&body)
                        .ok()
                        .and_then(|v| v.pointer("/error/message").and_then(|m| m.as_str()).map(str::to_string))
                        .unwrap_or_else(|| body.chars().take(180).collect());
                    Err(format!("HTTP {st}: {msg}"))
                }
                Err(e) => Err(format!("Nicht erreichbar: {e}")),
            }
        }
        AiProviderKind::OpenAiCompatible => {
            let url = format!("{}/chat/completions", cfg.base_url.trim_end_matches('/'));
            let payload = json!({
                "model": cfg.model,
                "messages": [{ "role": "user", "content": "Reply with OK." }],
                "max_tokens": 8
            });
            let mut req_builder = client
                .post(&url)
                .header("Content-Type", "application/json");
            if !cfg.api_key.is_empty() {
                req_builder = req_builder.bearer_auth(&cfg.api_key);
            }
            match req_builder.body(payload.to_string()).send().await {
                Ok(resp) if resp.status().is_success() => Ok(format!(
                    "Verbunden mit {} ({})",
                    cfg.provider_id, cfg.model
                )),
                Ok(resp) => {
                    let st = resp.status();
                    let body = resp.text().await.unwrap_or_default();
                    let msg = serde_json::from_str::<JsonValue>(&body)
                        .ok()
                        .and_then(|v| v.pointer("/error/message").and_then(|m| m.as_str()).map(str::to_string))
                        .unwrap_or_else(|| body.chars().take(180).collect());
                    Err(format!("HTTP {st}: {msg}"))
                }
                Err(e) => Err(format!("Nicht erreichbar: {e}")),
            }
        }
        AiProviderKind::Anthropic => {
            let url = format!("{}/v1/messages", cfg.base_url.trim_end_matches('/'));
            let payload = json!({
                "model": cfg.model,
                "max_tokens": 8,
                "messages": [{ "role": "user", "content": "Reply with OK." }]
            });
            match client
                .post(&url)
                .header("x-api-key", &cfg.api_key)
                .header("anthropic-version", "2023-06-01")
                .header("Content-Type", "application/json")
                .body(payload.to_string())
                .send()
                .await
            {
                Ok(resp) if resp.status().is_success() => Ok(format!(
                    "Verbunden mit Anthropic ({})",
                    cfg.model
                )),
                Ok(resp) => {
                    let st = resp.status();
                    let body = resp.text().await.unwrap_or_default();
                    let msg = serde_json::from_str::<JsonValue>(&body)
                        .ok()
                        .and_then(|v| v.pointer("/error/message").and_then(|m| m.as_str()).map(str::to_string))
                        .unwrap_or_else(|| body.chars().take(180).collect());
                    Err(format!("HTTP {st}: {msg}"))
                }
                Err(e) => Err(format!("Nicht erreichbar: {e}")),
            }
        }
    };

    match ping_res {
        Ok(message) => IntegrationTestResult { ok: true, message },
        Err(message) => IntegrationTestResult { ok: false, message },
    }
}

fn check_active_entity_sensitive(state: &ServerState, req: &AssistantChatRequest) -> bool {
    let Some(active_id) = req
        .active_entity_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    else {
        return false;
    };
    state
        .view
        .lock()
        .ok()
        .and_then(|db| db.is_entity_sensitive(active_id).ok())
        .unwrap_or(false)
}

fn strip_thinking_blocks(raw: &str) -> String {
    let mut out = raw.to_string();
    while let (Some(start), Some(end)) = (out.find("<think>"), out.find("</think>")) {
        if end > start {
            out.replace_range(start..end + "</think>".len(), "");
        } else {
            break;
        }
    }
    out.trim().to_string()
}

pub async fn run_chat(
    state: &ServerState,
    cfg: &AssistantConfig,
    req: &AssistantChatRequest,
) -> Result<AssistantChatResponse, String> {
    if req.messages.is_empty() {
        return Err("Nachricht darf nicht leer sein.".to_string());
    }
    let active_sensitive = check_active_entity_sensitive(state, req);
    let mut resp = match cfg.kind {
        AiProviderKind::Gemini => run_chat_gemini(state, cfg, req, active_sensitive).await?,
        AiProviderKind::OpenAiCompatible if cfg.provider_id == "ollama" => {
            run_chat_ollama(state, cfg, req, active_sensitive).await?
        }
        AiProviderKind::OpenAiCompatible => run_chat_openai(state, cfg, req, active_sensitive).await?,
        AiProviderKind::Anthropic => run_chat_anthropic(state, cfg, req, active_sensitive).await?,
    };
    resp.reply = strip_thinking_blocks(&resp.reply);
    resp.sensitive_mode = req.include_sensitive;
    Ok(resp)
}

/// Native Ollama `/api/chat` client.
/// Unlike Ollama's OpenAI-compatible `/v1/chat/completions` endpoint, `/api/chat` honors
/// `options.num_ctx` (16384) so tool schemas + bank results never truncate the system prompt!
async fn run_chat_ollama(
    state: &ServerState,
    cfg: &AssistantConfig,
    req: &AssistantChatRequest,
    active_sensitive: bool,
) -> Result<AssistantChatResponse, String> {
    let client = Client::builder()
        .timeout(Duration::from_secs(180))
        .build()
        .map_err(|e| format!("HTTP-Client Fehler: {e}"))?;

    let system_instruction = build_system_instruction(req, active_sensitive);
    let mut messages: Vec<JsonValue> = vec![json!({
        "role": "system",
        "content": system_instruction
    })];
    for m in &req.messages {
        if m.text.trim().is_empty() {
            continue;
        }
        let role = if m.role == "assistant" || m.role == "model" {
            "assistant"
        } else {
            "user"
        };
        messages.push(json!({ "role": role, "content": m.text }));
    }

    let tools = openai_tool_declarations();
    let root = cfg
        .base_url
        .trim_end_matches('/')
        .strip_suffix("/v1")
        .unwrap_or(cfg.base_url.trim_end_matches('/'))
        .trim_end_matches('/');
    let url = format!("{root}/api/chat");
    let mut actions: Vec<AssistantActionLog> = Vec::new();
    let mut any_mutated = false;

    for _round in 0..MAX_TOOL_ROUNDS {
        let payload = json!({
            "model": cfg.model,
            "messages": messages,
            "tools": tools,
            "stream": false,
            "options": {
                "num_ctx": 16384,
                "temperature": 0.15
            }
        });

        let mut req_builder = client
            .post(&url)
            .header("Content-Type", "application/json");
        if !cfg.api_key.is_empty() {
            req_builder = req_builder.bearer_auth(&cfg.api_key);
        }

        let resp = req_builder
            .body(payload.to_string())
            .send()
            .await
            .map_err(|e| format!("Ollama-Server nicht erreichbar: {e}"))?;
        let status = resp.status();
        let body_text = resp.text().await.unwrap_or_default();
        if !status.is_success() {
            let err_msg = serde_json::from_str::<JsonValue>(&body_text)
                .ok()
                .and_then(|v| v.get("error").and_then(|m| m.as_str()).map(str::to_string))
                .unwrap_or_else(|| body_text.chars().take(240).collect());
            return Err(format!("Ollama Fehler (HTTP {status}): {err_msg}"));
        }

        let parsed: JsonValue = serde_json::from_str(&body_text)
            .map_err(|e| format!("Ungültiges Ollama-JSON: {e}"))?;
        let Some(msg) = parsed.get("message").cloned() else {
            return Err("Ollama lieferte keine Antwort.".to_string());
        };

        let tool_calls = msg
            .get("tool_calls")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();

        if tool_calls.is_empty() {
            let reply = msg
                .get("content")
                .and_then(|c| c.as_str())
                .unwrap_or("Erledigt.")
                .trim()
                .to_string();
            return Ok(AssistantChatResponse {
                reply,
                model: cfg.model.clone(),
                actions,
                mutated: any_mutated,
                sensitive_mode: req.include_sensitive,
            });
        }

        messages.push(msg);

        for tc in tool_calls {
            let fn_name = tc
                .pointer("/function/name")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let args_val: JsonValue = match tc.pointer("/function/arguments") {
                Some(JsonValue::String(s)) => serde_json::from_str(s).unwrap_or_else(|_| json!({})),
                Some(v @ JsonValue::Object(_)) => v.clone(),
                _ => json!({}),
            };

            let (tool_result, action_log) =
                execute_tool(state, fn_name, &args_val, req.include_sensitive).await;
            if let Some(log) = action_log {
                if log.mutated {
                    any_mutated = true;
                }
                actions.push(log);
            }
            messages.push(json!({
                "role": "tool",
                "tool_name": fn_name,
                "content": serde_json::to_string(&tool_result).unwrap_or_else(|_| "{}".to_string())
            }));
        }
    }

    Ok(AssistantChatResponse {
        reply: "Ich habe die angeforderten Schritte ausgeführt.".to_string(),
        model: cfg.model.clone(),
        actions,
        mutated: any_mutated,
        sensitive_mode: req.include_sensitive,
    })
}

async fn run_chat_openai(
    state: &ServerState,
    cfg: &AssistantConfig,
    req: &AssistantChatRequest,
    active_sensitive: bool,
) -> Result<AssistantChatResponse, String> {
    let timeout_secs = if matches!(cfg.provider_id.as_str(), "ollama" | "custom") {
        180
    } else {
        60
    };
    let client = Client::builder()
        .timeout(Duration::from_secs(timeout_secs))
        .build()
        .map_err(|e| format!("HTTP-Client Fehler: {e}"))?;

    let system_instruction = build_system_instruction(req, active_sensitive);
    let mut messages: Vec<JsonValue> = vec![json!({
        "role": "system",
        "content": system_instruction
    })];
    for m in &req.messages {
        if m.text.trim().is_empty() {
            continue;
        }
        let role = if m.role == "assistant" || m.role == "model" {
            "assistant"
        } else {
            "user"
        };
        messages.push(json!({ "role": role, "content": m.text }));
    }

    let tools = openai_tool_declarations();
    let url = format!("{}/chat/completions", cfg.base_url.trim_end_matches('/'));
    let mut actions: Vec<AssistantActionLog> = Vec::new();
    let mut any_mutated = false;

    for _round in 0..MAX_TOOL_ROUNDS {
        let payload = json!({
            "model": cfg.model,
            "messages": messages,
            "tools": tools,
            "temperature": 0.25
        });

        let mut req_builder = client
            .post(&url)
            .header("Content-Type", "application/json");
        if !cfg.api_key.is_empty() {
            req_builder = req_builder.bearer_auth(&cfg.api_key);
        }

        let resp = req_builder
            .body(payload.to_string())
            .send()
            .await
            .map_err(|e| format!("KI-Server nicht erreichbar: {e}"))?;
        let status = resp.status();
        let body_text = resp.text().await.unwrap_or_default();
        if !status.is_success() {
            let err_msg = serde_json::from_str::<JsonValue>(&body_text)
                .ok()
                .and_then(|v| v.pointer("/error/message").and_then(|m| m.as_str()).map(str::to_string))
                .unwrap_or_else(|| body_text.chars().take(240).collect());
            return Err(format!("KI API Fehler (HTTP {status}): {err_msg}"));
        }

        let parsed: JsonValue = serde_json::from_str(&body_text)
            .map_err(|e| format!("Ungültiges KI-JSON: {e}"))?;
        let Some(msg) = parsed.pointer("/choices/0/message").cloned() else {
            return Err("KI lieferte keine Antwort.".to_string());
        };

        let tool_calls = msg
            .get("tool_calls")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();

        if tool_calls.is_empty() {
            let reply = msg
                .get("content")
                .and_then(|c| c.as_str())
                .unwrap_or("Erledigt.")
                .trim()
                .to_string();
            return Ok(AssistantChatResponse {
                reply,
                model: cfg.model.clone(),
                actions,
                mutated: any_mutated,
                sensitive_mode: req.include_sensitive,
            });
        }

        messages.push(msg);

        for tc in tool_calls {
            let tc_id = tc.get("id").and_then(|v| v.as_str()).unwrap_or("call_1");
            let fn_name = tc
                .pointer("/function/name")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let args_val: JsonValue = match tc.pointer("/function/arguments") {
                Some(JsonValue::String(s)) => serde_json::from_str(s).unwrap_or_else(|_| json!({})),
                Some(v @ JsonValue::Object(_)) => v.clone(),
                _ => json!({}),
            };

            let (tool_result, action_log) =
                execute_tool(state, fn_name, &args_val, req.include_sensitive).await;
            if let Some(log) = action_log {
                if log.mutated {
                    any_mutated = true;
                }
                actions.push(log);
            }
            messages.push(json!({
                "role": "tool",
                "tool_call_id": tc_id,
                "content": tool_result.to_string()
            }));
        }
    }

    Ok(AssistantChatResponse {
        reply: "Ich habe mehrere Werkzeuge ausgeführt, konnte die Antwort aber innerhalb des Schritt-Limits nicht abschließen.".to_string(),
        model: cfg.model.clone(),
        actions,
        mutated: any_mutated,
        sensitive_mode: req.include_sensitive,
    })
}

async fn run_chat_anthropic(
    state: &ServerState,
    cfg: &AssistantConfig,
    req: &AssistantChatRequest,
    active_sensitive: bool,
) -> Result<AssistantChatResponse, String> {
    let client = Client::builder()
        .timeout(Duration::from_secs(60))
        .build()
        .map_err(|e| format!("HTTP-Client Fehler: {e}"))?;

    let system_instruction = build_system_instruction(req, active_sensitive);
    let mut messages: Vec<JsonValue> = req
        .messages
        .iter()
        .filter(|m| !m.text.trim().is_empty())
        .map(|m| {
            let role = if m.role == "assistant" || m.role == "model" {
                "assistant"
            } else {
                "user"
            };
            json!({ "role": role, "content": m.text })
        })
        .collect();

    let tools = anthropic_tool_declarations();
    let url = format!("{}/v1/messages", cfg.base_url.trim_end_matches('/'));
    let mut actions: Vec<AssistantActionLog> = Vec::new();
    let mut any_mutated = false;

    for _round in 0..MAX_TOOL_ROUNDS {
        let payload = json!({
            "model": cfg.model,
            "max_tokens": 2048,
            "system": system_instruction,
            "messages": messages,
            "tools": tools
        });

        let resp = client
            .post(&url)
            .header("x-api-key", &cfg.api_key)
            .header("anthropic-version", "2023-06-01")
            .header("Content-Type", "application/json")
            .body(payload.to_string())
            .send()
            .await
            .map_err(|e| format!("Anthropic API nicht erreichbar: {e}"))?;
        let status = resp.status();
        let body_text = resp.text().await.unwrap_or_default();
        if !status.is_success() {
            let err_msg = serde_json::from_str::<JsonValue>(&body_text)
                .ok()
                .and_then(|v| v.pointer("/error/message").and_then(|m| m.as_str()).map(str::to_string))
                .unwrap_or_else(|| body_text.chars().take(240).collect());
            return Err(format!("Anthropic API Fehler (HTTP {status}): {err_msg}"));
        }

        let parsed: JsonValue = serde_json::from_str(&body_text)
            .map_err(|e| format!("Ungültiges Anthropic-JSON: {e}"))?;
        let content_blocks = parsed
            .get("content")
            .and_then(|c| c.as_array())
            .cloned()
            .unwrap_or_default();

        let mut tool_uses: Vec<(String, String, JsonValue)> = Vec::new();
        let mut text_chunks: Vec<String> = Vec::new();
        for block in &content_blocks {
            match block.get("type").and_then(|t| t.as_str()) {
                Some("tool_use") => {
                    let id = block.get("id").and_then(|v| v.as_str()).unwrap_or("").to_string();
                    let name = block.get("name").and_then(|v| v.as_str()).unwrap_or("").to_string();
                    let input = block.get("input").cloned().unwrap_or_else(|| json!({}));
                    if !name.is_empty() {
                        tool_uses.push((id, name, input));
                    }
                }
                Some("text") => {
                    if let Some(t) = block.get("text").and_then(|v| v.as_str()) {
                        if !t.is_empty() {
                            text_chunks.push(t.to_string());
                        }
                    }
                }
                _ => {}
            }
        }

        if tool_uses.is_empty() {
            let reply = if text_chunks.is_empty() {
                "Erledigt.".to_string()
            } else {
                text_chunks.join("\n").trim().to_string()
            };
            return Ok(AssistantChatResponse {
                reply,
                model: cfg.model.clone(),
                actions,
                mutated: any_mutated,
                sensitive_mode: req.include_sensitive,
            });
        }

        messages.push(json!({ "role": "assistant", "content": content_blocks }));

        let mut result_blocks: Vec<JsonValue> = Vec::new();
        for (tool_id, tool_name, tool_input) in tool_uses {
            let (tool_result, action_log) =
                execute_tool(state, &tool_name, &tool_input, req.include_sensitive).await;
            if let Some(log) = action_log {
                if log.mutated {
                    any_mutated = true;
                }
                actions.push(log);
            }
            result_blocks.push(json!({
                "type": "tool_result",
                "tool_use_id": tool_id,
                "content": tool_result.to_string()
            }));
        }
        messages.push(json!({ "role": "user", "content": result_blocks }));
    }

    Ok(AssistantChatResponse {
        reply: "Ich habe mehrere Werkzeuge ausgeführt, konnte die Antwort aber innerhalb des Schritt-Limits nicht abschließen.".to_string(),
        model: cfg.model.clone(),
        actions,
        mutated: any_mutated,
        sensitive_mode: req.include_sensitive,
    })
}

async fn run_chat_gemini(
    state: &ServerState,
    cfg: &AssistantConfig,
    req: &AssistantChatRequest,
    active_sensitive: bool,
) -> Result<AssistantChatResponse, String> {

    let client = Client::builder()
        .timeout(Duration::from_secs(45))
        .build()
        .map_err(|e| format!("HTTP-Client Fehler: {e}"))?;

    let mut contents: Vec<JsonValue> = req
        .messages
        .iter()
        .filter(|m| !m.text.trim().is_empty())
        .map(|m| {
            let role = if m.role == "assistant" || m.role == "model" {
                "model"
            } else {
                "user"
            };
            json!({
                "role": role,
                "parts": [{ "text": m.text }]
            })
        })
        .collect();

    if contents.is_empty() {
        return Err("Nachricht darf nicht leer sein.".to_string());
    }

    let system_instruction = build_system_instruction(req, active_sensitive);
    let tools = gemini_tool_declarations();
    let url = format!(
        "https://generativelanguage.googleapis.com/v1beta/models/{}:generateContent",
        cfg.model
    );

    let mut actions: Vec<AssistantActionLog> = Vec::new();
    let mut any_mutated = false;

    for _round in 0..MAX_TOOL_ROUNDS {
        let payload = json!({
            "systemInstruction": {
                "parts": [{ "text": system_instruction }]
            },
            "contents": contents,
            "tools": tools,
            "generationConfig": {
                "temperature": 0.25
            }
        });

        let resp = client
            .post(&url)
            .header("x-goog-api-key", &cfg.api_key)
            .header("Content-Type", "application/json")
            .body(payload.to_string())
            .send()
            .await
            .map_err(|e| format!("Gemini API nicht erreichbar: {e}"))?;

        let status = resp.status();
        let body_text = resp
            .text()
            .await
            .map_err(|e| format!("Gemini-Antwort unlesbar: {e}"))?;

        if !status.is_success() {
            let err_msg = serde_json::from_str::<JsonValue>(&body_text)
                .ok()
                .and_then(|v| {
                    v.pointer("/error/message")
                        .and_then(|m| m.as_str())
                        .map(str::to_string)
                })
                .unwrap_or_else(|| body_text.chars().take(240).collect());
            return Err(format!("Gemini API Fehler (HTTP {status}): {err_msg}"));
        }

        let parsed: JsonValue = serde_json::from_str(&body_text)
            .map_err(|e| format!("Ungültiges Gemini-JSON: {e}"))?;

        let Some(candidate_content) = parsed.pointer("/candidates/0/content").cloned() else {
            let reason = parsed
                .pointer("/candidates/0/finishReason")
                .and_then(|r| r.as_str())
                .unwrap_or("UNKNOWN");
            return Err(format!("Gemini lieferte keine Antwort (Grund: {reason})."));
        };

        let parts = candidate_content
            .get("parts")
            .and_then(|p| p.as_array())
            .cloned()
            .unwrap_or_default();

        let mut function_calls: Vec<(String, JsonValue)> = Vec::new();
        let mut text_chunks: Vec<String> = Vec::new();

        for part in &parts {
            if let Some(fc) = part.get("functionCall") {
                let name = fc
                    .get("name")
                    .and_then(|n| n.as_str())
                    .unwrap_or("")
                    .to_string();
                let args = fc.get("args").cloned().unwrap_or_else(|| json!({}));
                if !name.is_empty() {
                    function_calls.push((name, args));
                }
            } else if let Some(t) = part.get("text").and_then(|t| t.as_str()) {
                // Skip internal Gemini thinking parts if present
                let is_thought = part
                    .get("thought")
                    .and_then(|b| b.as_bool())
                    .unwrap_or(false);
                if !is_thought && !t.is_empty() {
                    text_chunks.push(t.to_string());
                }
            }
        }

        if function_calls.is_empty() {
            let reply = if text_chunks.is_empty() {
                "Erledigt.".to_string()
            } else {
                text_chunks.join("\n").trim().to_string()
            };
            return Ok(AssistantChatResponse {
                reply,
                model: cfg.model.clone(),
                actions,
                mutated: any_mutated,
                sensitive_mode: req.include_sensitive,
            });
        }

        // Preserve exact model turn (including thoughtSignature if present)
        contents.push(candidate_content);

        let mut response_parts: Vec<JsonValue> = Vec::new();
        for (tool_name, tool_args) in function_calls {
            let (tool_result, action_log) =
                execute_tool(state, &tool_name, &tool_args, req.include_sensitive).await;
            if let Some(log) = action_log {
                if log.mutated {
                    any_mutated = true;
                }
                actions.push(log);
            }
            response_parts.push(json!({
                "functionResponse": {
                    "name": tool_name,
                    "response": { "result": tool_result }
                }
            }));
        }

        contents.push(json!({
            "role": "user",
            "parts": response_parts
        }));
    }

    Ok(AssistantChatResponse {
        reply: "Ich habe mehrere Werkzeuge ausgeführt, konnte die Antwort aber innerhalb des Schritt-Limits nicht abschließen. Bitte frag kurz nach, falls noch etwas fehlt.".to_string(),
        model: cfg.model.clone(),
        actions,
        mutated: any_mutated,
        sensitive_mode: req.include_sensitive,
    })
}

async fn execute_tool(
    state: &ServerState,
    name: &str,
    args: &JsonValue,
    allow_sensitive: bool,
) -> (JsonValue, Option<AssistantActionLog>) {
    if name == "sync_nextcloud_tasks" {
        let Some(nc_cfg) = NextcloudCaldavConfig::resolve_from_state(state) else {
            return (
                json!({ "error": "CalDAV is not configured on this server." }),
                None,
            );
        };
        return match nextcloud_caldav::run_bidirectional_journal_tasks_sync(state, &nc_cfg).await {
            Ok(res) => {
                let mutated = res.completed_in_seshat > 0;
                let summary = format!(
                    "Kalender abgeglichen (+{} neu, {} verknüpft, {} erledigt)",
                    res.created_in_nextcloud,
                    res.linked_existing,
                    res.completed_in_nextcloud + res.completed_in_seshat
                );
                (
                    serde_json::to_value(&res).unwrap_or_else(|_| json!({ "ok": true })),
                    Some(AssistantActionLog {
                        tool: name.to_string(),
                        summary,
                        entity_id: None,
                        entity_title: None,
                        mutated,
                    }),
                )
            }
            Err(e) => (json!({ "error": e }), None),
        };
    }

    let exec_result: Result<(JsonValue, Option<AssistantActionLog>, bool), String> = {
        let view_guard = state.view.lock();
        match view_guard {
            Ok(db) => execute_db_tool(&db, name, args, allow_sensitive),
            Err(e) => Err(format!("Datenbank-Lock fehlgeschlagen: {e}")),
        }
    };

    match exec_result {
        Ok((val, log, mutated)) => {
            if mutated {
                if let Err(e) = state.flush_web_ops_to_store() {
                    return (json!({ "error": format!("Sync-Flush fehlgeschlagen: {e}") }), log);
                }
            }
            (val, log)
        }
        Err(err) => (json!({ "error": err }), None),
    }
}

const SENSITIVE_DENIED_MSG: &str = "Zugriff verweigert: Dieses Objekt ist als 'Sensible Daten' markiert und für den regulären KI-Assistenten gesperrt. Bitte wechsle im Assistenten auf den Modus „Sensible Daten“ (lokales Modell).";

pub fn execute_db_tool(
    db: &SeshatDb,
    name: &str,
    args: &JsonValue,
    allow_sensitive: bool,
) -> Result<(JsonValue, Option<AssistantActionLog>, bool), String> {
    let sensitive_ids: HashSet<String> = if allow_sensitive {
        HashSet::new()
    } else {
        db.sensitive_entity_ids().map_err(|e| e.to_string())?
    };

    match name {
        "search_workspace" => {
            let query = args.get("query").and_then(|v| v.as_str()).unwrap_or("").trim();
            let limit = args
                .get("limit")
                .and_then(|v| v.as_u64())
                .unwrap_or(15)
                .clamp(1, 40) as usize;
            let fetch_limit = if allow_sensitive { limit } else { (limit * 3).min(120) };
            let hits = db
                .search_workspace(query, fetch_limit)
                .map_err(|e| e.to_string())?;
            let items: Vec<JsonValue> = hits
                .into_iter()
                .filter(|h| allow_sensitive || !sensitive_ids.contains(&h.entity_id))
                .take(limit)
                .map(|h| {
                    json!({
                        "kind": h.kind,
                        "entityId": h.entity_id,
                        "entityTitle": h.entity_title,
                        "entityIcon": h.entity_icon,
                        "snippet": h.snippet,
                        "timestamp": h.timestamp,
                    })
                })
                .collect();
            Ok((json!({ "count": items.len(), "hits": items }), None, false))
        }
        "list_types" => {
            let overview = db.workspace_overview().map_err(|e| e.to_string())?;
            let mut counts: HashMap<String, usize> = HashMap::new();
            for ent in &overview.entities {
                if !allow_sensitive && sensitive_ids.contains(&ent.id) {
                    continue;
                }
                for t in &ent.types {
                    *counts.entry(t.id.clone()).or_default() += 1;
                }
            }
            let types: Vec<JsonValue> = overview
                .types
                .iter()
                .filter(|t| allow_sensitive || !sensitive_ids.contains(&t.id))
                .map(|t| {
                    let preds: Vec<JsonValue> = overview
                        .predicates
                        .iter()
                        .filter(|p| {
                            p.default_for_type_id.as_deref() == Some(t.id.as_str())
                                || p.default_for_type_ids.iter().any(|tid| tid == &t.id)
                        })
                        .map(|p| {
                            json!({
                                "title": p.title,
                                "slug": p.slug,
                                "valueType": p.value_type,
                                "unit": p.unit,
                                "temporalMode": p.temporal_mode,
                                "formula": p.formula,
                            })
                        })
                        .collect();
                    json!({
                        "id": t.id,
                        "title": t.title,
                        "icon": t.icon,
                        "count": counts.get(&t.id).copied().unwrap_or(0),
                        "defaultProperties": preds,
                    })
                })
                .collect();
            Ok((json!({ "types": types }), None, false))
        }
        "list_entities" => {
            let type_name = args
                .get("type_name")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty());
            let query = args
                .get("query")
                .and_then(|v| v.as_str())
                .map(|s| s.trim().to_lowercase())
                .filter(|s| !s.is_empty());
            let limit = args
                .get("limit")
                .and_then(|v| v.as_u64())
                .unwrap_or(30)
                .clamp(1, 100) as usize;
            let overview = db.workspace_overview().map_err(|e| e.to_string())?;
            let mut matched = Vec::new();
            for ent in &overview.entities {
                if !allow_sensitive && sensitive_ids.contains(&ent.id) {
                    continue;
                }
                if let Some(tn) = type_name {
                    if !ent.types.iter().any(|t| t.title.eq_ignore_ascii_case(tn)) {
                        continue;
                    }
                }
                if let Some(ref q) = query {
                    if !ent.title.to_lowercase().contains(q) {
                        continue;
                    }
                }
                matched.push(json!({
                    "id": ent.id,
                    "title": ent.title,
                    "icon": ent.icon,
                    "types": ent.types.iter().map(|t| t.title.as_str()).collect::<Vec<_>>(),
                    "updatedAt": ent.updated_at,
                }));
                if matched.len() >= limit {
                    break;
                }
            }
            Ok((
                json!({ "count": matched.len(), "entities": matched }),
                None,
                false,
            ))
        }
        "get_entity" => {
            let entity_id = resolve_entity_id(
                db,
                args.get("entity_id").and_then(|v| v.as_str()),
                args.get("title").and_then(|v| v.as_str()),
                &sensitive_ids,
                allow_sensitive,
            )?;
            if !allow_sensitive && sensitive_ids.contains(&entity_id) {
                return Err(SENSITIVE_DENIED_MSG.to_string());
            }
            let detail = db.get_entity_detail(&entity_id).map_err(|e| e.to_string())?;
            let md = db
                .export_entity_markdown(&entity_id)
                .unwrap_or_default();
            let truncated_md = if md.len() > 14_000 {
                let end = md.floor_char_boundary(14_000);
                format!("{}\n\n[… gekürzt ({} Zeichen gesamt)]", &md[..end], md.len())
            } else {
                md
            };
            let props: Vec<JsonValue> = detail
                .properties
                .iter()
                .map(|p| {
                    let ref_id = p
                        .latest_fact
                        .as_ref()
                        .and_then(|f| f.value_entity_id.as_deref())
                        .filter(|id| allow_sensitive || !sensitive_ids.contains(*id));
                    json!({
                        "title": p.predicate.title,
                        "valueType": p.predicate.value_type,
                        "unit": p.predicate.unit,
                        "temporalMode": p.predicate.temporal_mode,
                        "formula": p.predicate.formula,
                        "latestNumber": p.latest_fact.as_ref().and_then(|f| f.value_number),
                        "latestText": p.latest_fact.as_ref().and_then(|f| f.value_text.as_deref()),
                        "latestBool": p.latest_fact.as_ref().and_then(|f| f.value_bool),
                        "latestEntityId": ref_id,
                        "observedAt": p.latest_fact.as_ref().map(|f| f.observed_at.as_str()),
                        "totalCount": p.total_count,
                    })
                })
                .collect();
            Ok((
                json!({
                    "id": detail.entity.id,
                    "title": detail.entity.title,
                    "icon": detail.entity.icon,
                    "types": detail.types.iter().map(|t| t.title.as_str()).collect::<Vec<_>>(),
                    "properties": props,
                    "markdown": truncated_md,
                }),
                None,
                false,
            ))
        }
        "get_timeline" => {
            let entity_id = if args.get("entity_id").is_some() || args.get("entity_title").is_some() {
                let id = resolve_entity_id(
                    db,
                    args.get("entity_id").and_then(|v| v.as_str()),
                    args.get("entity_title").and_then(|v| v.as_str()),
                    &sensitive_ids,
                    allow_sensitive,
                )?;
                if !allow_sensitive && sensitive_ids.contains(&id) {
                    return Err(SENSITIVE_DENIED_MSG.to_string());
                }
                Some(id)
            } else {
                None
            };
            let predicate_id = if let Some(pname) = args
                .get("predicate_name")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                let preds = db.list_predicates().map_err(|e| e.to_string())?;
                preds
                    .into_iter()
                    .find(|p| {
                        p.title.eq_ignore_ascii_case(pname) || p.slug.eq_ignore_ascii_case(pname)
                    })
                    .map(|p| p.id)
            } else {
                None
            };
            let limit = args
                .get("limit")
                .and_then(|v| v.as_u64())
                .unwrap_or(40)
                .clamp(1, 150) as usize;
            let fetch_limit = if allow_sensitive { limit } else { (limit * 3).min(400) };
            let entries = db
                .list_timeline_filtered(TimelineFilter {
                    entity_id,
                    predicate_id,
                    from: args
                        .get("from")
                        .and_then(|v| v.as_str())
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(str::to_string),
                    to: args
                        .get("to")
                        .and_then(|v| v.as_str())
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(str::to_string),
                    query: None,
                    limit: Some(fetch_limit),
                })
                .map_err(|e| e.to_string())?;

            let overview = db.workspace_overview().map_err(|e| e.to_string())?;
            let title_by_id: HashMap<String, String> = overview
                .entities
                .into_iter()
                .filter(|e| allow_sensitive || !sensitive_ids.contains(&e.id))
                .map(|e| (e.id, e.title))
                .collect();

            let items: Vec<JsonValue> = entries
                .into_iter()
                .filter(|row| {
                    if allow_sensitive {
                        return true;
                    }
                    if sensitive_ids.contains(&row.subject.id) {
                        return false;
                    }
                    if let Some(ref ve) = row.fact.value_entity_id {
                        if sensitive_ids.contains(ve) {
                            return false;
                        }
                    }
                    true
                })
                .take(limit)
                .map(|row| {
                    let ref_title = row
                        .fact
                        .value_entity_id
                        .as_ref()
                        .and_then(|id| title_by_id.get(id))
                        .cloned();
                    json!({
                        "observedAt": row.fact.observed_at,
                        "subjectId": row.subject.id,
                        "subjectTitle": row.subject.title,
                        "predicate": row.predicate.title,
                        "unit": row.predicate.unit,
                        "valueNumber": row.fact.value_number,
                        "valueText": row.fact.value_text,
                        "valueBool": row.fact.value_bool,
                        "valueEntityId": row.fact.value_entity_id,
                        "valueEntityTitle": ref_title,
                        "note": row.fact.note,
                    })
                })
                .collect();
            Ok((json!({ "count": items.len(), "entries": items }), None, false))
        }
        "query_type_facts" => {
            execute_query_type_facts(db, args, &sensitive_ids, allow_sensitive)
        }
        "create_entity" => {
            let title = args
                .get("title")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| "title ist erforderlich.".to_string())?
                .to_string();
            let requested_types: Vec<String> = args
                .get("type_names")
                .and_then(|v| v.as_array())
                .map(|arr| {
                    arr.iter()
                        .filter_map(|x| x.as_str().map(|s| s.trim().to_string()))
                        .filter(|s| !s.is_empty())
                        .collect()
                })
                .unwrap_or_default();

            let all_types = db.list_type_badges().map_err(|e| e.to_string())?;
            let mut type_ids = Vec::new();
            let mut default_icon: Option<String> = None;
            for req_t in &requested_types {
                if let Some(found) = all_types
                    .iter()
                    .find(|t| t.title.eq_ignore_ascii_case(req_t))
                {
                    if default_icon.is_none() {
                        default_icon = Some(found.icon.clone());
                    }
                    type_ids.push(found.id.clone());
                }
            }
            let icon = args
                .get("icon")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .or(default_icon);

            let created = db
                .create_entity(CreateEntityInput {
                    title: title.clone(),
                    kind: EntityKind::Object,
                    icon,
                    color: None,
                    type_ids: Some(type_ids),
                    doc_json: None,
                })
                .map_err(|e| e.to_string())?;

            let log = AssistantActionLog {
                tool: name.to_string(),
                summary: format!("Objekt „{}“ angelegt", created.title),
                entity_id: Some(created.id.clone()),
                entity_title: Some(created.title.clone()),
                mutated: true,
            };
            Ok((
                json!({ "id": created.id, "title": created.title, "icon": created.icon }),
                Some(log),
                true,
            ))
        }
        "record_fact" => {
            let entity_id = resolve_entity_id(
                db,
                args.get("entity_id").and_then(|v| v.as_str()),
                args.get("entity_title").and_then(|v| v.as_str()),
                &sensitive_ids,
                allow_sensitive,
            )?;
            if !allow_sensitive && sensitive_ids.contains(&entity_id) {
                return Err(SENSITIVE_DENIED_MSG.to_string());
            }
            let entity = db.get_entity(&entity_id).map_err(|e| e.to_string())?;
            let pred_name = args
                .get("predicate_name")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| "predicate_name ist erforderlich.".to_string())?;
            let raw_val = args
                .get("value")
                .and_then(|v| {
                    v.as_str()
                        .map(str::to_string)
                        .or_else(|| v.as_f64().map(|n| n.to_string()))
                        .or_else(|| v.as_bool().map(|b| b.to_string()))
                })
                .ok_or_else(|| "value ist erforderlich.".to_string())?;

            let preds = db.list_predicates().map_err(|e| e.to_string())?;
            let pred = preds
                .into_iter()
                .find(|p| {
                    p.title.eq_ignore_ascii_case(pred_name)
                        || p.slug.eq_ignore_ascii_case(pred_name)
                })
                .ok_or_else(|| format!("Eigenschaft „{pred_name}“ nicht gefunden."))?;

            let observed_at = args
                .get("observed_at")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(normalize_observed_at);

            let note = args
                .get("note")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string);

            let mut value_number = None;
            let mut value_text = None;
            let mut value_bool = None;
            let mut value_entity_id = None;
            let display_value: String;

            match pred.value_type {
                ValueType::Number => {
                    let num = parse_number_value(&raw_val).ok_or_else(|| {
                        format!("Ungültige Zahl „{raw_val}“ für Eigenschaft „{}“.", pred.title)
                    })?;
                    value_number = Some(num);
                    display_value = match pred.unit.as_deref() {
                        Some(u) if !u.is_empty() => format!("{num} {u}"),
                        _ => num.to_string(),
                    };
                }
                ValueType::Rating => {
                    let num = parse_number_value(&raw_val).ok_or_else(|| {
                        format!("Ungültige Bewertung „{raw_val}“ (1–5) für Eigenschaft „{}“.", pred.title)
                    })?;
                    let clamped = num.round().clamp(1.0, 5.0);
                    value_number = Some(clamped);
                    display_value = format!("{}/5 ★", clamped as i64);
                }
                ValueType::Boolean => {
                    let low = raw_val.trim().to_lowercase();
                    let b = matches!(low.as_str(), "true" | "1" | "ja" | "yes" | "y");
                    value_bool = Some(b);
                    display_value = if b { "Ja" } else { "Nein" }.to_string();
                }
                ValueType::EntityRef => {
                    let target_ids: Vec<&str> = if !pred.target_type_ids.is_empty() {
                        pred.target_type_ids.iter().map(String::as_str).collect()
                    } else {
                        pred.target_type_id.as_deref().into_iter().collect()
                    };
                    let target_id = resolve_entity_ref(
                        db,
                        &raw_val,
                        &target_ids,
                        &sensitive_ids,
                        allow_sensitive,
                    )?;
                    if !allow_sensitive && sensitive_ids.contains(&target_id) {
                        return Err(SENSITIVE_DENIED_MSG.to_string());
                    }
                    let target_ent = db.get_entity(&target_id).map_err(|e| e.to_string())?;
                    value_entity_id = Some(target_id);
                    display_value = target_ent.title;
                }
                ValueType::Date => {
                    let normalized = normalize_date_str(&raw_val).unwrap_or_else(|| raw_val.trim().to_string());
                    value_text = Some(normalized.clone());
                    display_value = normalized;
                }
                ValueType::Time
                | ValueType::Datetime
                | ValueType::Url
                | ValueType::Email
                | ValueType::Phone
                | ValueType::Select
                | ValueType::MultiSelect
                | ValueType::Text => {
                    let trimmed = raw_val.trim().to_string();
                    value_text = Some(trimmed.clone());
                    display_value = trimmed;
                }
            }

            let fact = db
                .record_fact(RecordFactInput {
                    subject_id: entity.id.clone(),
                    predicate_id: pred.id.clone(),
                    value_number,
                    value_text,
                    value_bool,
                    value_entity_id,
                    observed_at,
                    note,
                    meta_json: None,
                    supersedes_fact_id: None,
                })
                .map_err(|e| e.to_string())?;

            let log = AssistantActionLog {
                tool: name.to_string(),
                summary: format!("{} = {} ({})", pred.title, display_value, entity.title),
                entity_id: Some(entity.id.clone()),
                entity_title: Some(entity.title.clone()),
                mutated: true,
            };
            Ok((
                json!({
                    "factId": fact.id,
                    "entityId": entity.id,
                    "entityTitle": entity.title,
                    "predicate": pred.title,
                    "value": display_value,
                    "observedAt": fact.observed_at,
                }),
                Some(log),
                true,
            ))
        }
        "append_note" => {
            let entity_id = resolve_entity_id(
                db,
                args.get("entity_id").and_then(|v| v.as_str()),
                args.get("entity_title").and_then(|v| v.as_str()),
                &sensitive_ids,
                allow_sensitive,
            )?;
            if !allow_sensitive && sensitive_ids.contains(&entity_id) {
                return Err(SENSITIVE_DENIED_MSG.to_string());
            }
            let markdown = args
                .get("markdown")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| "markdown ist erforderlich.".to_string())?;

            let entity = db.get_entity(&entity_id).map_err(|e| e.to_string())?;
            let overview = db.workspace_overview().map_err(|e| e.to_string())?;
            let entity_lookup: HashMap<String, (String, String)> = overview
                .entities
                .into_iter()
                .map(|e| (e.title.trim().to_lowercase(), (e.id, e.title)))
                .collect();

            let new_blocks = markdown_to_tiptap_nodes(markdown, &entity_lookup);
            let added = new_blocks.len();

            let mut existing_blocks = entity
                .doc_json
                .get("content")
                .and_then(|c| c.as_array())
                .cloned()
                .unwrap_or_default();
            // Drop single trailing empty paragraph if the note was blank
            if existing_blocks.len() == 1
                && existing_blocks[0].get("type").and_then(|v| v.as_str()) == Some("paragraph")
                && existing_blocks[0].get("content").is_none()
            {
                existing_blocks.clear();
            }
            existing_blocks.extend(new_blocks);

            db.update_entity(UpdateEntityInput {
                id: entity.id.clone(),
                title: None,
                icon: None,
                color: None,
                doc_json: Some(json!({ "type": "doc", "content": existing_blocks })),
                archived: None,
            })
            .map_err(|e| e.to_string())?;

            let log = AssistantActionLog {
                tool: name.to_string(),
                summary: format!("Notiz in „{}“ ergänzt (+{} Blöcke)", entity.title, added),
                entity_id: Some(entity.id.clone()),
                entity_title: Some(entity.title.clone()),
                mutated: true,
            };
            Ok((
                json!({
                    "entityId": entity.id,
                    "entityTitle": entity.title,
                    "addedBlocks": added,
                }),
                Some(log),
                true,
            ))
        }
        "open_journal_day" => {
            let day_arg = args
                .get("day")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or("today");
            let date = resolve_day_arg(day_arg)?;
            let day_title = date.format("%Y-%m-%d").to_string();

            let overview = db.workspace_overview().map_err(|e| e.to_string())?;
            let journal_type = overview
                .types
                .iter()
                .find(|t| t.title.eq_ignore_ascii_case("journal"));

            if let Some(existing) = overview.entities.iter().find(|e| {
                e.title.trim() == day_title
                    && journal_type
                        .map(|jt| e.types.iter().any(|t| t.id == jt.id))
                        .unwrap_or(true)
            }) {
                return Ok((
                    json!({
                        "id": existing.id,
                        "title": existing.title,
                        "created": false,
                    }),
                    None,
                    false,
                ));
            }

            let type_ids = journal_type
                .map(|jt| vec![jt.id.clone()])
                .unwrap_or_default();
            let icon = journal_type
                .map(|jt| jt.icon.clone())
                .or_else(|| Some("📅".to_string()));

            let created = db
                .create_entity(CreateEntityInput {
                    title: day_title.clone(),
                    kind: EntityKind::Object,
                    icon,
                    color: None,
                    type_ids: Some(type_ids),
                    doc_json: None,
                })
                .map_err(|e| e.to_string())?;

            // Also set Jahr / Monat if predicates exist
            let year_str = date.year().to_string();
            let month_name = german_month_name(date.month());
            let obs = format!("{day_title}T12:00:00Z");
            for pred in &overview.predicates {
                let k = pred.title.trim().to_lowercase();
                if k == "jahr" {
                    let _ = db.record_fact(RecordFactInput {
                        subject_id: created.id.clone(),
                        predicate_id: pred.id.clone(),
                        value_number: None,
                        value_text: Some(year_str.clone()),
                        value_bool: None,
                        value_entity_id: None,
                        observed_at: Some(obs.clone()),
                        note: None,
                        meta_json: None,
                        supersedes_fact_id: None,
                    });
                } else if k == "monat" {
                    let _ = db.record_fact(RecordFactInput {
                        subject_id: created.id.clone(),
                        predicate_id: pred.id.clone(),
                        value_number: None,
                        value_text: Some(month_name.to_string()),
                        value_bool: None,
                        value_entity_id: None,
                        observed_at: Some(obs.clone()),
                        note: None,
                        meta_json: None,
                        supersedes_fact_id: None,
                    });
                }
            }

            let log = AssistantActionLog {
                tool: name.to_string(),
                summary: format!("Tages-Journal „{}“ angelegt", created.title),
                entity_id: Some(created.id.clone()),
                entity_title: Some(created.title.clone()),
                mutated: true,
            };
            Ok((
                json!({
                    "id": created.id,
                    "title": created.title,
                    "created": true,
                }),
                Some(log),
                true,
            ))
        }
        other => Err(format!("Unbekanntes Tool: {other}")),
    }
}

fn execute_query_type_facts(
    db: &SeshatDb,
    args: &JsonValue,
    sensitive_ids: &HashSet<String>,
    allow_sensitive: bool,
) -> Result<(JsonValue, Option<AssistantActionLog>, bool), String> {
    let type_name = args
        .get("type_name")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "type_name ist erforderlich.".to_string())?;

    let all_types = db.list_type_badges().map_err(|e| e.to_string())?;
    let target_type = all_types
        .iter()
        .find(|t| t.title.eq_ignore_ascii_case(type_name))
        .or_else(|| {
            let low = type_name.to_lowercase();
            all_types
                .iter()
                .find(|t| t.title.to_lowercase().contains(&low))
        })
        .ok_or_else(|| format!("Typ „{type_name}“ nicht gefunden."))?;

    if !allow_sensitive && sensitive_ids.contains(&target_type.id) {
        return Err(SENSITIVE_DENIED_MSG.to_string());
    }

    let view = db
        .get_type_database_view(&target_type.id)
        .map_err(|e| e.to_string())?;

    let from_date = args
        .get("from")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .and_then(|s| normalize_date_str(s).or_else(|| Some(s.to_string())));
    let to_date = args
        .get("to")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .and_then(|s| normalize_date_str(s).or_else(|| Some(s.to_string())));
    let search_q = args
        .get("search")
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_lowercase())
        .filter(|s| !s.is_empty());
    let category_q = args
        .get("category")
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_lowercase())
        .filter(|s| !s.is_empty());
    let counterparty_q = args
        .get("counterparty")
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_lowercase())
        .filter(|s| !s.is_empty());
    let direction = args
        .get("direction")
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_lowercase())
        .unwrap_or_else(|| "all".to_string());
    let group_by = args
        .get("group_by")
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_lowercase())
        .unwrap_or_else(|| "none".to_string());
    let explicit_limit = args.get("limit").and_then(|v| v.as_u64());
    let limit = explicit_limit.unwrap_or(15).clamp(1, 60) as usize;

    let find_pred_id = |names: &[&str]| -> Option<String> {
        for name in names {
            if let Some(p) = view
                .predicates
                .iter()
                .find(|p| p.slug.eq_ignore_ascii_case(name) || p.title.eq_ignore_ascii_case(name))
            {
                return Some(p.id.clone());
            }
        }
        None
    };

    let requested_num = args
        .get("numeric_predicate")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let num_pred = requested_num
        .and_then(|rn| {
            view.predicates
                .iter()
                .find(|p| p.title.eq_ignore_ascii_case(rn) || p.slug.eq_ignore_ascii_case(rn))
        })
        .or_else(|| {
            view.predicates.iter().find(|p| {
                p.value_type == ValueType::Number
                    && matches!(p.slug.as_str(), "betrag" | "preis" | "amount" | "kontostand")
            })
        })
        .or_else(|| {
            view.predicates
                .iter()
                .find(|p| p.value_type == ValueType::Number)
        });
    let num_pred_id = num_pred.map(|p| p.id.clone());
    let num_pred_title = num_pred.map(|p| p.title.clone());
    let num_pred_unit = num_pred.and_then(|p| p.unit.clone());

    let date_pred_id = find_pred_id(&["buchungsdatum", "datum", "date", "wertstellung"]);
    let counterparty_pred_id = find_pred_id(&["gegenpartei", "empfaenger", "auftraggeber"]);
    let purpose_pred_id = find_pred_id(&["verwendungszweck", "beschreibung"]);
    let category_pred_id = find_pred_id(&["kategorie", "category"]);
    let booking_type_pred_id = find_pred_id(&["buchungsart", "buchungstext"]);
    let account_pred_id = find_pred_id(&["konto", "bank"]);

    let mut hidden_sensitive_count = 0usize;
    let mut matched_count = 0usize;
    let mut total_sum = 0.0f64;
    let mut income_sum = 0.0f64;
    let mut expense_sum = 0.0f64;
    let mut min_val: Option<f64> = None;
    let mut max_val: Option<f64> = None;
    let mut min_date: Option<String> = None;
    let mut max_date: Option<String> = None;
    let mut num_count = 0usize;

    // Group stats: key -> (count, sum, income_sum, expense_sum)
    let mut groups: BTreeMap<String, (usize, f64, f64, f64)> = BTreeMap::new();
    let mut matched_rows: Vec<(String, JsonValue)> = Vec::new();

    for row in &view.rows {
        if !allow_sensitive && sensitive_ids.contains(&row.entity_id) {
            hidden_sensitive_count += 1;
            continue;
        }

        let get_text = |pid: &Option<String>| -> String {
            pid.as_ref()
                .and_then(|id| row.values.get(id))
                .and_then(|v| v.value_text.as_deref().or(v.value_entity_title.as_deref()))
                .unwrap_or("")
                .trim()
                .to_string()
        };

        let row_date = {
            let d = get_text(&date_pred_id);
            if !d.is_empty() {
                d
            } else {
                num_pred_id
                    .as_ref()
                    .and_then(|id| row.values.get(id))
                    .map(|v| v.observed_at.chars().take(10).collect::<String>())
                    .unwrap_or_else(|| row.updated_at.chars().take(10).collect())
            }
        };

        if let Some(ref f) = from_date {
            if row_date.as_str() < f.as_str() {
                continue;
            }
        }
        if let Some(ref t) = to_date {
            if row_date.as_str() > t.as_str() {
                continue;
            }
        }

        let counterparty = get_text(&counterparty_pred_id);
        let purpose = get_text(&purpose_pred_id);
        let category = get_text(&category_pred_id);
        let booking_type = get_text(&booking_type_pred_id);
        let account = get_text(&account_pred_id);

        if let Some(ref cq) = category_q {
            if !category.to_lowercase().contains(cq) {
                continue;
            }
        }
        if let Some(ref cpq) = counterparty_q {
            if !counterparty.to_lowercase().contains(cpq) {
                continue;
            }
        }
        if let Some(ref sq) = search_q {
            let hay = format!(
                "{} {} {} {} {} {}",
                row.title, counterparty, purpose, category, booking_type, account
            )
            .to_lowercase();
            if !hay.contains(sq) {
                continue;
            }
        }

        let num_val = num_pred_id
            .as_ref()
            .and_then(|id| row.values.get(id))
            .and_then(|v| v.value_number);

        if direction == "income" && num_val.is_none_or(|n| n <= 0.0) {
            continue;
        }
        if direction == "expense" && num_val.is_none_or(|n| n >= 0.0) {
            continue;
        }

        matched_count += 1;
        if row_date.len() >= 10 {
            if min_date.as_deref().is_none_or(|d| row_date.as_str() < d) {
                min_date = Some(row_date.clone());
            }
            if max_date.as_deref().is_none_or(|d| row_date.as_str() > d) {
                max_date = Some(row_date.clone());
            }
        }
        if let Some(n) = num_val {
            total_sum += n;
            if n >= 0.0 {
                income_sum += n;
            } else {
                expense_sum += n;
            }
            min_val = Some(min_val.map_or(n, |m| m.min(n)));
            max_val = Some(max_val.map_or(n, |m| m.max(n)));
            num_count += 1;
        }

        if group_by != "none" {
            let key = match group_by.as_str() {
                "month" => {
                    if row_date.len() >= 7 {
                        row_date[..7].to_string()
                    } else {
                        "Unbekannt".to_string()
                    }
                }
                "category" => {
                    if category.is_empty() {
                        "Unkategorisiert".to_string()
                    } else {
                        category.clone()
                    }
                }
                "counterparty" => {
                    if counterparty.is_empty() {
                        row.title.clone()
                    } else {
                        counterparty.clone()
                    }
                }
                _ => "Alle".to_string(),
            };
            let entry = groups.entry(key).or_insert((0, 0.0, 0.0, 0.0));
            entry.0 += 1;
            if let Some(n) = num_val {
                entry.1 += n;
                if n >= 0.0 {
                    entry.2 += n;
                } else {
                    entry.3 += n;
                }
            }
        }

        matched_rows.push((
            row_date.clone(),
            json!({
                "id": row.entity_id,
                "title": row.title,
                "date": row_date,
                "amount": num_val,
                "counterparty": if counterparty.is_empty() { JsonValue::Null } else { json!(counterparty) },
                "purpose": if purpose.is_empty() { JsonValue::Null } else { json!(purpose) },
                "category": if category.is_empty() { JsonValue::Null } else { json!(category) },
                "bookingType": if booking_type.is_empty() { JsonValue::Null } else { json!(booking_type) },
                "account": if account.is_empty() { JsonValue::Null } else { json!(account) },
            }),
        ));
    }

    // Sort items newest first. When group_by is active and no explicit limit was requested,
    // omit raw items so small local LLMs focus strictly on the exact aggregated group totals!
    matched_rows.sort_by(|a, b| b.0.cmp(&a.0));
    let items: Vec<JsonValue> = if group_by != "none" && explicit_limit.is_none() {
        Vec::new()
    } else {
        matched_rows.into_iter().take(limit).map(|(_, v)| v).collect()
    };

    let round2 = |v: f64| (v * 100.0).round() / 100.0;
    let unit_str = num_pred_unit.as_deref().unwrap_or("€");

    let mut group_list: Vec<JsonValue> = groups
        .into_iter()
        .map(|(k, (cnt, sum, inc, exp))| {
            json!({
                "key": k,
                "count": cnt,
                "sum": round2(sum),
                "incomeSum": round2(inc),
                "expenseSum": round2(exp),
            })
        })
        .collect();
    if group_by == "category" || group_by == "counterparty" {
        // Sort by absolute total descending so the biggest categories/merchants come first
        group_list.sort_by(|a, b| {
            let av = a["sum"].as_f64().unwrap_or(0.0).abs();
            let bv = b["sum"].as_f64().unwrap_or(0.0).abs();
            bv.partial_cmp(&av).unwrap_or(std::cmp::Ordering::Equal)
        });
        if group_list.len() > 25 {
            group_list.truncate(25);
        }
    }

    let summary_table = if !group_list.is_empty() {
        let col_label = match group_by.as_str() {
            "month" => "Monat",
            "category" => "Kategorie",
            "counterparty" => "Gegenpartei",
            _ => "Gruppe",
        };
        let mut md = format!(
            "| {col_label} | Buchungen | Einnahmen ({unit_str}) | Ausgaben ({unit_str}) | Saldo ({unit_str}) |\n| --- | ---: | ---: | ---: | ---: |\n"
        );
        for g in &group_list {
            let key = g["key"].as_str().unwrap_or("-");
            let cnt = g["count"].as_u64().unwrap_or(0);
            let inc = g["incomeSum"].as_f64().unwrap_or(0.0);
            let exp = g["expenseSum"].as_f64().unwrap_or(0.0);
            let net = g["sum"].as_f64().unwrap_or(0.0);
            md.push_str(&format!(
                "| {key} | {cnt} | {inc:.2} | {exp:.2} | {net:.2} |\n"
            ));
        }
        md.push_str(&format!(
            "| **Gesamt** | **{matched_count}** | **{:.2}** | **{:.2}** | **{:.2}** |",
            round2(income_sum),
            round2(expense_sum),
            round2(total_sum),
        ));
        Some(md)
    } else {
        None
    };

    let avg = if num_count > 0 {
        Some(round2(total_sum / num_count as f64))
    } else {
        None
    };

    let mut result = json!({
        "type": target_type.title,
        "matchedCount": matched_count,
        "dateFrom": min_date,
        "dateTo": max_date,
        "numericProperty": num_pred_title,
        "unit": num_pred_unit,
        "sum": round2(total_sum),
        "incomeSum": round2(income_sum),
        "expenseSum": round2(expense_sum),
        "avg": avg,
        "min": min_val.map(round2),
        "max": max_val.map(round2),
        "groups": group_list,
    });
    if let Some(tbl) = summary_table {
        result["summaryTable"] = json!(tbl);
    }
    if !items.is_empty() {
        result["items"] = json!(items);
        if matched_count > items.len() {
            result["itemsNote"] = json!(format!(
                "Zeigt nur die {} neuesten von {} passenden Buchungen. Die Summen (incomeSum, expenseSum, sum) gelten für ALLE {} Buchungen im Zeitraum {:?} bis {:?}.",
                items.len(),
                matched_count,
                matched_count,
                min_date,
                max_date
            ));
        }
    }
    if !allow_sensitive && hidden_sensitive_count > 0 {
        result["hiddenSensitiveCount"] = json!(hidden_sensitive_count);
        result["privacyNote"] = json!(
            "Einige oder alle Objekte dieses Typs sind als 'Sensible Daten' markiert und für die Standard-KI ausgeblendet. Bitte wechsle auf den lokalen Sensible-Daten-Assistenten."
        );
    }

    let log = AssistantActionLog {
        tool: "query_type_facts".to_string(),
        summary: format!(
            "Auswertung {}: {} Treffer (Summe {:.2} {})",
            target_type.title,
            matched_count,
            round2(total_sum),
            num_pred_unit.as_deref().unwrap_or("")
        )
        .trim()
        .to_string(),
        entity_id: None,
        entity_title: None,
        mutated: false,
    };

    Ok((result, Some(log), false))
}

fn resolve_entity_id(
    db: &SeshatDb,
    entity_id: Option<&str>,
    title: Option<&str>,
    sensitive_ids: &HashSet<String>,
    allow_sensitive: bool,
) -> Result<String, String> {
    if let Some(id) = entity_id.map(str::trim).filter(|s| !s.is_empty()) {
        if db.get_entity(id).is_ok() {
            if !allow_sensitive && sensitive_ids.contains(id) {
                return Err(SENSITIVE_DENIED_MSG.to_string());
            }
            return Ok(id.to_string());
        }
    }
    let q = title
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "Bitte entity_id oder title angeben.".to_string())?;
    let q_low = q.to_lowercase();
    let overview = db.workspace_overview().map_err(|e| e.to_string())?;
    if let Some(exact) = overview
        .entities
        .iter()
        .filter(|e| allow_sensitive || !sensitive_ids.contains(&e.id))
        .find(|e| e.title.trim().to_lowercase() == q_low)
    {
        return Ok(exact.id.clone());
    }
    if let Some(partial) = overview
        .entities
        .iter()
        .filter(|e| allow_sensitive || !sensitive_ids.contains(&e.id))
        .find(|e| e.title.to_lowercase().contains(&q_low))
    {
        return Ok(partial.id.clone());
    }
    Err(format!("Objekt „{q}“ nicht gefunden."))
}

fn resolve_entity_ref(
    db: &SeshatDb,
    raw: &str,
    target_type_ids: &[&str],
    sensitive_ids: &HashSet<String>,
    allow_sensitive: bool,
) -> Result<String, String> {
    let trimmed = raw.trim();
    if db.get_entity(trimmed).is_ok() {
        if !allow_sensitive && sensitive_ids.contains(trimmed) {
            return Err(SENSITIVE_DENIED_MSG.to_string());
        }
        return Ok(trimmed.to_string());
    }
    let q_low = trimmed.to_lowercase();
    let overview = db.workspace_overview().map_err(|e| e.to_string())?;
    let candidates: Vec<_> = overview
        .entities
        .iter()
        .filter(|e| allow_sensitive || !sensitive_ids.contains(&e.id))
        .filter(|e| {
            if target_type_ids.is_empty() {
                true
            } else {
                e.types
                    .iter()
                    .any(|t| target_type_ids.contains(&t.id.as_str()))
            }
        })
        .collect();
    if let Some(exact) = candidates
        .iter()
        .find(|e| e.title.trim().to_lowercase() == q_low)
    {
        return Ok(exact.id.clone());
    }
    if let Some(partial) = candidates
        .iter()
        .find(|e| e.title.to_lowercase().contains(&q_low))
    {
        return Ok(partial.id.clone());
    }
    Err(format!("Ziel-Objekt „{trimmed}“ nicht gefunden."))
}

fn parse_number_value(raw: &str) -> Option<f64> {
    let cleaned = raw.trim().replace('\u{00a0}', " ");
    let mut num_str = String::new();
    let mut started = false;
    for ch in cleaned.chars() {
        if (ch == '-' || ch == '+') && !started {
            num_str.push(ch);
            started = true;
        } else if ch.is_ascii_digit() || ch == '.' || ch == ',' {
            num_str.push(if ch == ',' { '.' } else { ch });
            started = true;
        } else if started {
            break;
        }
    }
    num_str.parse::<f64>().ok().filter(|n| n.is_finite())
}

fn normalize_date_str(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if let Ok(d) = NaiveDate::parse_from_str(trimmed, "%Y-%m-%d") {
        return Some(d.format("%Y-%m-%d").to_string());
    }
    if let Ok(d) = NaiveDate::parse_from_str(trimmed, "%d.%m.%Y") {
        return Some(d.format("%Y-%m-%d").to_string());
    }
    None
}

fn normalize_observed_at(raw: &str) -> String {
    let trimmed = raw.trim();
    if let Some(ymd) = normalize_date_str(trimmed) {
        return format!("{ymd}T12:00:00Z");
    }
    trimmed.to_string()
}

fn resolve_day_arg(raw: &str) -> Result<NaiveDate, String> {
    let today = Local::now().date_naive();
    match raw.trim().to_lowercase().as_str() {
        "today" | "heute" => Ok(today),
        "tomorrow" | "morgen" => Ok(today + chrono::Duration::days(1)),
        "yesterday" | "gestern" => Ok(today - chrono::Duration::days(1)),
        other => NaiveDate::parse_from_str(other, "%Y-%m-%d")
            .or_else(|_| NaiveDate::parse_from_str(other, "%d.%m.%Y"))
            .map_err(|_| format!("Ungültiges Datum „{other}“. Erwartet: YYYY-MM-DD.")),
    }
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

/// Lightweight Markdown -> TipTap JSON block converter (supports headings, task lists,
/// bullet lists, paragraphs, **bold**, and `@ObjectTitle` mentions).
pub fn markdown_to_tiptap_nodes(
    markdown: &str,
    entity_lookup: &HashMap<String, (String, String)>,
) -> Vec<JsonValue> {
    let lines: Vec<&str> = markdown.lines().collect();
    let mut nodes: Vec<JsonValue> = Vec::new();
    let mut i = 0;

    while i < lines.len() {
        let trimmed = lines[i].trim();
        if trimmed.is_empty() {
            i += 1;
            continue;
        }

        // Heading (# / ## / ###)
        if let Some(rest) = trimmed.strip_prefix("### ") {
            nodes.push(json!({
                "type": "heading",
                "attrs": { "level": 3 },
                "content": parse_inline_nodes(rest.trim(), entity_lookup)
            }));
            i += 1;
            continue;
        }
        if let Some(rest) = trimmed.strip_prefix("## ") {
            nodes.push(json!({
                "type": "heading",
                "attrs": { "level": 2 },
                "content": parse_inline_nodes(rest.trim(), entity_lookup)
            }));
            i += 1;
            continue;
        }
        if let Some(rest) = trimmed.strip_prefix("# ") {
            nodes.push(json!({
                "type": "heading",
                "attrs": { "level": 1 },
                "content": parse_inline_nodes(rest.trim(), entity_lookup)
            }));
            i += 1;
            continue;
        }

        // Task list (- [ ] / - [x])
        if parse_task_line(trimmed).is_some() {
            let mut items = Vec::new();
            while i < lines.len() {
                if let Some((checked, text)) = parse_task_line(lines[i].trim()) {
                    items.push(json!({
                        "type": "taskItem",
                        "attrs": { "checked": checked },
                        "content": [{
                            "type": "paragraph",
                            "content": parse_inline_nodes(text, entity_lookup)
                        }]
                    }));
                    i += 1;
                } else {
                    break;
                }
            }
            nodes.push(json!({ "type": "taskList", "content": items }));
            continue;
        }

        // Bullet list (- / *)
        if trimmed.starts_with("- ") || trimmed.starts_with("* ") {
            let mut items = Vec::new();
            while i < lines.len() {
                let t = lines[i].trim();
                if parse_task_line(t).is_some() {
                    break;
                }
                if let Some(rest) = t.strip_prefix("- ").or_else(|| t.strip_prefix("* ")) {
                    items.push(json!({
                        "type": "listItem",
                        "content": [{
                            "type": "paragraph",
                            "content": parse_inline_nodes(rest.trim(), entity_lookup)
                        }]
                    }));
                    i += 1;
                } else {
                    break;
                }
            }
            nodes.push(json!({ "type": "bulletList", "content": items }));
            continue;
        }

        // Plain paragraph
        nodes.push(json!({
            "type": "paragraph",
            "content": parse_inline_nodes(trimmed, entity_lookup)
        }));
        i += 1;
    }

    nodes
}

fn parse_task_line(line: &str) -> Option<(bool, &str)> {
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

fn parse_inline_nodes(
    text: &str,
    entity_lookup: &HashMap<String, (String, String)>,
) -> Vec<JsonValue> {
    let mut out: Vec<JsonValue> = Vec::new();
    let mut rest = text;
    let mut plain_buf = String::new();

    let flush_plain = |buf: &mut String, out: &mut Vec<JsonValue>| {
        if !buf.is_empty() {
            out.push(json!({ "type": "text", "text": std::mem::take(buf) }));
        }
    };

    while !rest.is_empty() {
        // Bold **...**
        if let Some(after_open) = rest.strip_prefix("**") {
            if let Some(close_idx) = after_open.find("**") {
                if close_idx > 0 {
                    flush_plain(&mut plain_buf, &mut out);
                    let bold_text = &after_open[..close_idx];
                    out.push(json!({
                        "type": "text",
                        "text": bold_text,
                        "marks": [{ "type": "bold" }]
                    }));
                    rest = &after_open[close_idx + 2..];
                    continue;
                }
            }
        }

        // @Mention matching existing entity title (longest title match wins)
        if let Some(after_at) = rest.strip_prefix('@') {
            let after_low = after_at.to_lowercase();
            let mut best_match: Option<(&String, &String, usize)> = None;
            for (title_low, (id, canon)) in entity_lookup {
                if title_low.is_empty() || !after_low.starts_with(title_low.as_str()) {
                    continue;
                }
                let match_len = canon.len().min(after_at.len());
                // Ensure boundary after match (end of string, whitespace, or punctuation)
                let boundary_ok = after_at.get(match_len..).is_none_or(|tail| {
                    tail.is_empty()
                        || tail
                            .chars()
                            .next()
                            .is_some_and(|c| !c.is_alphanumeric() && c != '_')
                });
                if boundary_ok
                    && best_match.is_none_or(|(_, _, prev_len)| match_len > prev_len)
                {
                    best_match = Some((id, canon, match_len));
                }
            }
            if let Some((id, canon, match_len)) = best_match {
                flush_plain(&mut plain_buf, &mut out);
                out.push(json!({
                    "type": "seshatMention",
                    "attrs": { "id": id, "label": canon }
                }));
                rest = &after_at[match_len..];
                continue;
            }
        }

        let mut chars = rest.chars();
        if let Some(ch) = chars.next() {
            plain_buf.push(ch);
            rest = chars.as_str();
        }
    }

    flush_plain(&mut plain_buf, &mut out);
    if out.is_empty() {
        out.push(json!({ "type": "text", "text": text }));
    }
    out
}

// ==================== Multimodal AI-OCR for Images & Scanned PDFs ====================

pub async fn ocr_attachment_bytes(
    cfg: &AssistantConfig,
    filename: &str,
    mime_type: &str,
    data_base64: &str,
) -> Result<String, String> {
    let lower_mime = mime_type.trim().to_lowercase();
    let is_image = lower_mime.starts_with("image/");
    let is_pdf = lower_mime == "application/pdf" || filename.to_lowercase().ends_with(".pdf");
    if !is_image && !is_pdf {
        return Err(format!(
            "KI-OCR unterstützt Bilder (JPEG/PNG/WebP) und PDFs, nicht „{mime_type}“."
        ));
    }

    let prompt = "Extrahiere den gesamten sichtbaren Text aus diesem Dokument bzw. Bild so exakt wie möglich (inkl. Zahlen, Daten, Beträge, Namen, Überschriften und Tabellen). Gib ausschließlich den erkannten Text ohne einleitenden oder abschließenden Kommentar aus.";

    let client = Client::builder()
        .timeout(Duration::from_secs(75))
        .build()
        .map_err(|e| format!("HTTP-Client-Fehler: {e}"))?;

    let raw_text = match cfg.kind {
        AiProviderKind::Gemini => {
            let url = format!(
                "https://generativelanguage.googleapis.com/v1beta/models/{}:generateContent?key={}",
                cfg.model, cfg.api_key
            );
            let body = json!({
                "contents": [{
                    "role": "user",
                    "parts": [
                        { "text": prompt },
                        {
                            "inline_data": {
                                "mime_type": if is_pdf { "application/pdf" } else { mime_type },
                                "data": data_base64
                            }
                        }
                    ]
                }],
                "generationConfig": { "temperature": 0.0 }
            });
            let resp = client
                .post(&url)
                .header("Content-Type", "application/json")
                .body(body.to_string())
                .send()
                .await
                .map_err(|e| format!("Gemini OCR fehlgeschlagen: {e}"))?;
            let status = resp.status();
            let text = resp.text().await.unwrap_or_default();
            if !status.is_success() {
                return Err(format!("Gemini OCR HTTP {status}: {}", text.chars().take(240).collect::<String>()));
            }
            let parsed: JsonValue =
                serde_json::from_str(&text).map_err(|e| format!("Gemini JSON-Fehler: {e}"))?;
            parsed
                .pointer("/candidates/0/content/parts")
                .and_then(|v| v.as_array())
                .map(|parts| {
                    parts
                        .iter()
                        .filter_map(|p| p.get("text").and_then(|t| t.as_str()))
                        .collect::<Vec<_>>()
                        .join("\n")
                })
                .unwrap_or_default()
        }
        AiProviderKind::Anthropic => {
            let url = format!("{}/v1/messages", cfg.base_url.trim_end_matches('/'));
            let media_block = if is_pdf {
                json!({
                    "type": "document",
                    "source": {
                        "type": "base64",
                        "media_type": "application/pdf",
                        "data": data_base64
                    }
                })
            } else {
                json!({
                    "type": "image",
                    "source": {
                        "type": "base64",
                        "media_type": mime_type,
                        "data": data_base64
                    }
                })
            };
            let body = json!({
                "model": cfg.model,
                "max_tokens": 4096,
                "messages": [{
                    "role": "user",
                    "content": [
                        media_block,
                        { "type": "text", "text": prompt }
                    ]
                }]
            });
            let resp = client
                .post(&url)
                .header("Content-Type", "application/json")
                .header("x-api-key", &cfg.api_key)
                .header("anthropic-version", "2023-06-01")
                .body(body.to_string())
                .send()
                .await
                .map_err(|e| format!("Anthropic OCR fehlgeschlagen: {e}"))?;
            let status = resp.status();
            let text = resp.text().await.unwrap_or_default();
            if !status.is_success() {
                return Err(format!("Anthropic OCR HTTP {status}: {}", text.chars().take(240).collect::<String>()));
            }
            let parsed: JsonValue =
                serde_json::from_str(&text).map_err(|e| format!("Anthropic JSON-Fehler: {e}"))?;
            parsed
                .get("content")
                .and_then(|v| v.as_array())
                .map(|parts| {
                    parts
                        .iter()
                        .filter_map(|p| p.get("text").and_then(|t| t.as_str()))
                        .collect::<Vec<_>>()
                        .join("\n")
                })
                .unwrap_or_default()
        }
        AiProviderKind::OpenAiCompatible => {
            if is_pdf {
                return Err(
                    "Für gescannte PDFs ohne Textebene wird ein multimodaler PDF-Provider (z. B. Gemini oder Anthropic) benötigt."
                        .into(),
                );
            }
            let url = format!("{}/chat/completions", cfg.base_url.trim_end_matches('/'));
            let data_url = format!("data:{mime_type};base64,{data_base64}");
            let body = json!({
                "model": cfg.model,
                "temperature": 0.0,
                "messages": [{
                    "role": "user",
                    "content": [
                        { "type": "text", "text": prompt },
                        { "type": "image_url", "image_url": { "url": data_url } }
                    ]
                }]
            });
            let mut req = client
                .post(&url)
                .header("Content-Type", "application/json")
                .body(body.to_string());
            if !cfg.api_key.is_empty() {
                req = req.bearer_auth(&cfg.api_key);
            }
            let resp = req
                .send()
                .await
                .map_err(|e| format!("OpenAI OCR fehlgeschlagen: {e}"))?;
            let status = resp.status();
            let text = resp.text().await.unwrap_or_default();
            if !status.is_success() {
                return Err(format!("OpenAI OCR HTTP {status}: {}", text.chars().take(240).collect::<String>()));
            }
            let parsed: JsonValue =
                serde_json::from_str(&text).map_err(|e| format!("OpenAI JSON-Fehler: {e}"))?;
            parsed
                .pointer("/choices/0/message/content")
                .and_then(|v| v.as_str())
                .unwrap_or_default()
                .to_string()
        }
    };

    let cleaned = raw_text.trim().to_string();
    if cleaned.is_empty() {
        return Err("Kein lesbarer Text erkannt.".into());
    }
    Ok(cleaned)
}

/// Translates a message or note faithfully into `target_lang` using the configured AI provider
/// (Gemini, Anthropic, OpenAI-compatible, or local Ollama). Preserves tone, paragraphs, numbers,
/// dates, names, and links, returning only the translated text.
pub async fn translate_text(
    cfg: &AssistantConfig,
    text: &str,
    source_lang: Option<&str>,
    target_lang: &str,
    context_hint: Option<&str>,
) -> Result<String, String> {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return Err("Kein Text zum Übersetzen vorhanden.".into());
    }
    let target = target_lang.trim();
    if target.is_empty() {
        return Err("Zielsprache fehlt.".into());
    }

    let source_clause = match source_lang.map(str::trim).filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("auto")) {
        Some(src) => format!("aus dem {src} "),
        None => String::new(),
    };
    let context_clause = match context_hint.map(str::trim).filter(|s| !s.is_empty()) {
        Some(ctx) => format!(" Kontext: {ctx}."),
        None => String::new(),
    };

    let system_prompt = format!(
        "Du bist ein präziser, natürlicher Übersetzer für persönliche und geschäftliche Korrespondenz. \
         Übersetze den folgenden Text {source_clause}ins {target}.{context_clause} \
         Bewahre Tonfall, Höflichkeitsform (Du/Sie), Absätze, Zeilenumbrüche, Aufzählungen, Namen, Zahlen, Daten und Links exakt. \
         Gib ausschließlich die fertige Übersetzung ohne Einleitung, Anführungszeichen oder Kommentare aus."
    );

    let timeout_secs = if matches!(cfg.provider_id.as_str(), "ollama" | "custom") {
        120
    } else {
        60
    };
    let client = Client::builder()
        .timeout(Duration::from_secs(timeout_secs))
        .build()
        .map_err(|e| format!("HTTP-Client-Fehler: {e}"))?;

    let raw_text = match cfg.kind {
        AiProviderKind::Gemini => {
            let url = format!(
                "https://generativelanguage.googleapis.com/v1beta/models/{}:generateContent",
                cfg.model
            );
            let body = json!({
                "system_instruction": {
                    "parts": [{ "text": system_prompt }]
                },
                "contents": [{
                    "role": "user",
                    "parts": [{ "text": trimmed }]
                }],
                "generationConfig": { "temperature": 0.15 }
            });
            let resp = client
                .post(&url)
                .header("x-goog-api-key", &cfg.api_key)
                .header("Content-Type", "application/json")
                .body(body.to_string())
                .send()
                .await
                .map_err(|e| format!("Gemini-Übersetzung fehlgeschlagen: {e}"))?;
            let status = resp.status();
            let resp_text = resp.text().await.unwrap_or_default();
            if !status.is_success() {
                return Err(format!(
                    "Gemini-Übersetzung HTTP {status}: {}",
                    resp_text.chars().take(240).collect::<String>()
                ));
            }
            let parsed: JsonValue = serde_json::from_str(&resp_text)
                .map_err(|e| format!("Gemini JSON-Fehler: {e}"))?;
            parsed
                .pointer("/candidates/0/content/parts")
                .and_then(|v| v.as_array())
                .map(|parts| {
                    parts
                        .iter()
                        .filter_map(|p| p.get("text").and_then(|t| t.as_str()))
                        .collect::<Vec<_>>()
                        .join("\n")
                })
                .unwrap_or_default()
        }
        AiProviderKind::Anthropic => {
            let url = format!("{}/v1/messages", cfg.base_url.trim_end_matches('/'));
            let body = json!({
                "model": cfg.model,
                "max_tokens": 4096,
                "temperature": 0.15,
                "system": system_prompt,
                "messages": [{ "role": "user", "content": trimmed }]
            });
            let resp = client
                .post(&url)
                .header("Content-Type", "application/json")
                .header("x-api-key", &cfg.api_key)
                .header("anthropic-version", "2023-06-01")
                .body(body.to_string())
                .send()
                .await
                .map_err(|e| format!("Anthropic-Übersetzung fehlgeschlagen: {e}"))?;
            let status = resp.status();
            let resp_text = resp.text().await.unwrap_or_default();
            if !status.is_success() {
                return Err(format!(
                    "Anthropic-Übersetzung HTTP {status}: {}",
                    resp_text.chars().take(240).collect::<String>()
                ));
            }
            let parsed: JsonValue = serde_json::from_str(&resp_text)
                .map_err(|e| format!("Anthropic JSON-Fehler: {e}"))?;
            parsed
                .get("content")
                .and_then(|v| v.as_array())
                .map(|parts| {
                    parts
                        .iter()
                        .filter_map(|p| p.get("text").and_then(|t| t.as_str()))
                        .collect::<Vec<_>>()
                        .join("\n")
                })
                .unwrap_or_default()
        }
        AiProviderKind::OpenAiCompatible => {
            let url = format!("{}/chat/completions", cfg.base_url.trim_end_matches('/'));
            let body = json!({
                "model": cfg.model,
                "temperature": 0.15,
                "messages": [
                    { "role": "system", "content": system_prompt },
                    { "role": "user", "content": trimmed }
                ]
            });
            let mut req = client
                .post(&url)
                .header("Content-Type", "application/json")
                .body(body.to_string());
            if !cfg.api_key.is_empty() {
                req = req.bearer_auth(&cfg.api_key);
            }
            let resp = req
                .send()
                .await
                .map_err(|e| format!("KI-Übersetzung fehlgeschlagen: {e}"))?;
            let status = resp.status();
            let resp_text = resp.text().await.unwrap_or_default();
            if !status.is_success() {
                return Err(format!(
                    "KI-Übersetzung HTTP {status}: {}",
                    resp_text.chars().take(240).collect::<String>()
                ));
            }
            let parsed: JsonValue = serde_json::from_str(&resp_text)
                .map_err(|e| format!("KI JSON-Fehler: {e}"))?;
            parsed
                .pointer("/choices/0/message/content")
                .and_then(|v| v.as_str())
                .unwrap_or_default()
                .to_string()
        }
    };

    let cleaned = raw_text.trim().to_string();
    if cleaned.is_empty() {
        return Err("Die KI hat keine Übersetzung zurückgegeben.".into());
    }
    Ok(cleaned)
}

#[cfg(test)]
mod tests {
    use super::*;
    use seshat_core::seed::seed_demo_data;

    #[test]
    fn parses_numbers_and_dates() {
        assert_eq!(parse_number_value("6,45 kg"), Some(6.45));
        assert_eq!(parse_number_value("11.4"), Some(11.4));
        assert_eq!(normalize_date_str("03.04.2016").as_deref(), Some("2016-04-03"));
        assert_eq!(normalize_date_str("2026-12-24").as_deref(), Some("2026-12-24"));
    }

    #[test]
    fn converts_markdown_checkboxes_and_mentions_to_tiptap() {
        let mut lookup = HashMap::new();
        lookup.insert(
            "steuererklärung".to_string(),
            ("id-steuer".to_string(), "Steuererklärung".to_string()),
        );
        let nodes = markdown_to_tiptap_nodes(
            "## Aufgaben\n- [ ] @Steuererklärung abgeben\n- **Wichtig** prüfen",
            &lookup,
        );
        assert_eq!(nodes.len(), 3);
        assert_eq!(nodes[0]["type"], "heading");
        assert_eq!(nodes[1]["type"], "taskList");
        let first_task_content = &nodes[1]["content"][0]["content"][0]["content"];
        assert_eq!(first_task_content[0]["type"], "seshatMention");
        assert_eq!(first_task_content[0]["attrs"]["id"], "id-steuer");
        assert_eq!(nodes[2]["type"], "bulletList");
    }

    #[test]
    fn executes_db_tools_against_workspace() {
        let db = SeshatDb::open_in_memory().unwrap();
        seed_demo_data(&db).unwrap();

        let (types_res, _, mutated) = execute_db_tool(&db, "list_types", &json!({}), false).unwrap();
        assert!(!mutated);
        assert!(!types_res["types"].as_array().unwrap().is_empty());

        let (rec_res, log, mutated) = execute_db_tool(
            &db,
            "record_fact",
            &json!({
                "entity_title": "Luna",
                "predicate_name": "Gewicht",
                "value": "11,55",
                "note": "Nach Spaziergang"
            }),
            false,
        )
        .unwrap();
        assert!(mutated);
        assert_eq!(rec_res["predicate"], "Gewicht");
        assert!(log.unwrap().mutated);

        let (j_res, _, j_mut) =
            execute_db_tool(&db, "open_journal_day", &json!({ "day": "2026-12-25" }), false).unwrap();
        assert!(j_mut);
        assert_eq!(j_res["title"], "2026-12-25");

        let (_, _, a_mut) = execute_db_tool(
            &db,
            "append_note",
            &json!({
                "entity_id": j_res["id"],
                "markdown": "- [ ] @Luna wiegen"
            }),
            false,
        )
        .unwrap();
        assert!(a_mut);
    }

    #[test]
    fn standard_assistant_blocks_sensitive_bank_transfers_while_sensitive_mode_aggregates_them() {
        use seshat_core::import_bank::{import_bank_bytes, BankImportInput};
        use seshat_core::util::base64_encode;

        let db = SeshatDb::open_in_memory().unwrap();
        seed_demo_data(&db).unwrap();

        let csv = concat!(
            "IBAN;DE89 3704 0044 0532 0130 00\n",
            "Kontoname;ING Giro\n",
            "Buchung;Wertstellungsdatum;Auftraggeber/Empfänger;Buchungstext;Verwendungszweck;Saldo;Währung;Betrag;Währung\n",
            "24.12.2026;24.12.2026;REWE Markt;Lastschrift;Weihnachten;2000,00;EUR;-80,50;EUR\n",
            "22.12.2026;22.12.2026;REWE Markt;Lastschrift;Wocheneinkauf;2080,50;EUR;-45,00;EUR\n",
            "20.12.2026;20.12.2026;Arbeitgeber GmbH;Gehalt;Lohn Dez;2125,50;EUR;3000,00;EUR\n"
        );
        import_bank_bytes(
            &db,
            BankImportInput {
                filename: "ing.csv".into(),
                data_base64: base64_encode(csv.as_bytes()),
                account_name_override: None,
                account_iban_override: None,
                mark_sensitive: true,
                auto_categorize: true,
                skip_existing: true,
                update_account_balance: true,
            },
        )
        .unwrap();

        // Standard assistant (allow_sensitive = false) MUST NOT see bank transfers
        let (search_std, _, _) =
            execute_db_tool(&db, "search_workspace", &json!({ "query": "REWE" }), false).unwrap();
        assert_eq!(search_std["count"], 0);

        let (list_std, _, _) = execute_db_tool(
            &db,
            "list_entities",
            &json!({ "type_name": "Überweisung" }),
            false,
        )
        .unwrap();
        assert_eq!(list_std["count"], 0);

        let (agg_std, _, _) = execute_db_tool(
            &db,
            "query_type_facts",
            &json!({ "type_name": "Überweisung" }),
            false,
        )
        .unwrap();
        assert_eq!(agg_std["matchedCount"], 0);
        assert_eq!(agg_std["hiddenSensitiveCount"], 3);

        // Even direct UUID get_entity must be denied for standard assistant
        let sensitive_ids = db.sensitive_entity_ids().unwrap();
        let any_sensitive_id = sensitive_ids.iter().next().unwrap().clone();
        let denied = execute_db_tool(
            &db,
            "get_entity",
            &json!({ "entity_id": any_sensitive_id }),
            false,
        );
        assert!(denied.is_err());

        // Sensitive assistant (allow_sensitive = true) sees and aggregates accurately
        let (agg_priv, _, _) = execute_db_tool(
            &db,
            "query_type_facts",
            &json!({
                "type_name": "Überweisung",
                "group_by": "category"
            }),
            true,
        )
        .unwrap();
        assert_eq!(agg_priv["matchedCount"], 3);
        assert!((agg_priv["incomeSum"].as_f64().unwrap() - 3000.0).abs() < 0.01);
        assert!((agg_priv["expenseSum"].as_f64().unwrap() + 125.50).abs() < 0.01);
        assert!((agg_priv["sum"].as_f64().unwrap() - 2874.50).abs() < 0.01);
    }
}
