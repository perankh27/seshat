use std::collections::{BTreeMap, HashMap, HashSet, VecDeque};
use std::path::Path;

use chrono::{DateTime, Datelike, Local, NaiveDate, Utc, Weekday};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value as JsonValue};
use uuid::Uuid;

use crate::formula::{evaluate_formula, validate_formula, FormulaContext, FormulaPropInput};
use crate::merge::merge_tiptap_docs;
use crate::models::{
    AddAttachmentInput, AttachmentData, AttachmentMeta, BacklinkItem, BacklinkSourceKind,
    CreateEntityInput, CreatePredicateInput, DailyBucket, DayEntityPropChip, DayRelatedEntity,
    Entity, EntityConflict, EntityConflictBranch, EntityDetail, EntityKind, EntityListItem,
    EntityRefBadge, EntityRevision, Fact, PredicateDef, PropertySummary, QuickCapturePreview,
    RecordFactInput, SearchHit, SearchHitKind, SelectOption, SeriesPoint, TemporalMode,
    TimelineEntry, TimelineFilter, TrashedEntityItem, TypeDatabaseRow, TypeDatabaseView,
    TypeTablePropertyValue, UpdateEntityInput, UpdateFactInput, UpdatePredicateInput, ValueType,
    WorkspaceOverview,
};
use crate::parser::parse_quick_capture;
use crate::sync::{AckedOp, SyncConfig, SyncOp, SyncOpPayload, SyncStatus};
use crate::util::{
    base64_decode, base64_encode, build_snippet, extract_doc_mention_ids, extract_doc_text,
    extract_wiki_links, sha256_hex,
};
use crate::{CoreError, Result};

pub const MAX_ATTACHMENT_BYTES: usize = 10 * 1024 * 1024;
pub const TRASH_RETENTION_DAYS: i64 = 30;

/// Deterministic UUID for the built-in system property "Sensible Daten" (Sensitive Data).
/// Using a fixed UUID ensures multi-device sync never creates duplicate slug collisions.
pub const SENSITIVE_DATA_PREDICATE_ID: &str = "00000000-0000-4000-8000-000000000053";
pub const SENSITIVE_DATA_PREDICATE_SLUG: &str = "sensible-daten";

fn normalize_select_options(raw: Vec<SelectOption>) -> Vec<SelectOption> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for opt in raw {
        let label = opt.label.trim().to_string();
        if label.is_empty() {
            continue;
        }
        let key = label.to_lowercase();
        if seen.insert(key) {
            let color = opt
                .color
                .map(|c| c.trim().to_string())
                .filter(|c| !c.is_empty());
            out.push(SelectOption { label, color });
        }
    }
    out
}

fn parse_select_options_json(raw: Option<&str>) -> Vec<SelectOption> {
    let Some(s) = raw.map(str::trim).filter(|s| !s.is_empty()) else {
        return Vec::new();
    };
    serde_json::from_str::<Vec<SelectOption>>(s)
        .map(normalize_select_options)
        .unwrap_or_default()
}

pub(crate) fn encode_select_options_json(opts: &[SelectOption]) -> Option<String> {
    if opts.is_empty() {
        None
    } else {
        serde_json::to_string(opts).ok()
    }
}

/// Deterministic UUID for the built-in computed property "Alter" (`age(geburtsdatum)`).
pub const AGE_PREDICATE_ID: &str = "00000000-0000-4000-8000-000000000054";
pub const AGE_PREDICATE_SLUG: &str = "alter";

pub struct SeshatDb {
    pub(crate) conn: Connection,
}

impl SeshatDb {
    pub fn open(path: impl AsRef<Path>) -> Result<Self> {
        if let Some(parent) = path.as_ref().parent() {
            std::fs::create_dir_all(parent)?;
        }
        let conn = Connection::open(path)?;
        let db = Self { conn };
        db.init_schema()?;
        Ok(db)
    }

    pub fn open_in_memory() -> Result<Self> {
        let conn = Connection::open_in_memory()?;
        let db = Self { conn };
        db.init_schema()?;
        Ok(db)
    }

    fn init_schema(&self) -> Result<()> {
        self.conn.execute_batch(
            "
            PRAGMA journal_mode = WAL;
            PRAGMA synchronous = NORMAL;
            PRAGMA temp_store = MEMORY;
            PRAGMA foreign_keys = ON;

            CREATE TABLE IF NOT EXISTS entities (
                id TEXT PRIMARY KEY,
                kind TEXT NOT NULL,
                title TEXT NOT NULL,
                icon TEXT NOT NULL DEFAULT '📄',
                color TEXT,
                doc_json TEXT NOT NULL DEFAULT '{}',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                archived INTEGER NOT NULL DEFAULT 0,
                deleted_at TEXT
            );

            CREATE TABLE IF NOT EXISTS entity_types (
                entity_id TEXT NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
                type_id TEXT NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
                created_at TEXT NOT NULL,
                PRIMARY KEY (entity_id, type_id)
            );

            CREATE TABLE IF NOT EXISTS predicate_defs (
                predicate_id TEXT PRIMARY KEY REFERENCES entities(id) ON DELETE CASCADE,
                slug TEXT NOT NULL UNIQUE,
                value_type TEXT NOT NULL,
                temporal_mode TEXT NOT NULL,
                unit TEXT,
                default_for_type_id TEXT REFERENCES entities(id) ON DELETE SET NULL,
                target_type_id TEXT REFERENCES entities(id) ON DELETE SET NULL,
                formula TEXT,
                inverse_label TEXT,
                cardinality TEXT,
                show_as_tab INTEGER NOT NULL DEFAULT 0,
                hide_when_empty INTEGER NOT NULL DEFAULT 0,
                options_json TEXT
            );

            CREATE TABLE IF NOT EXISTS predicate_default_types (
                predicate_id TEXT NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
                type_id TEXT NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
                PRIMARY KEY (predicate_id, type_id)
            );

            CREATE TABLE IF NOT EXISTS predicate_target_types (
                predicate_id TEXT NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
                type_id TEXT NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
                PRIMARY KEY (predicate_id, type_id)
            );

            CREATE TABLE IF NOT EXISTS facts (
                id TEXT PRIMARY KEY,
                subject_id TEXT NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
                predicate_id TEXT NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
                value_number REAL,
                value_text TEXT,
                value_bool INTEGER,
                value_entity_id TEXT REFERENCES entities(id) ON DELETE SET NULL,
                observed_at TEXT NOT NULL,
                recorded_at TEXT NOT NULL,
                note TEXT,
                meta_json TEXT NOT NULL DEFAULT '{}',
                retracted_at TEXT,
                supersedes_fact_id TEXT
            );

            CREATE INDEX IF NOT EXISTS idx_facts_subject_pred_obs
                ON facts (subject_id, predicate_id, observed_at DESC);
            CREATE INDEX IF NOT EXISTS idx_facts_obs
                ON facts (observed_at DESC);
            CREATE INDEX IF NOT EXISTS idx_entities_kind
                ON entities (kind, archived);

            CREATE TABLE IF NOT EXISTS sync_meta (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS sync_ops (
                op_id TEXT PRIMARY KEY,
                device_id TEXT NOT NULL,
                payload_json TEXT NOT NULL,
                created_at TEXT NOT NULL,
                server_seq INTEGER
            );

            CREATE INDEX IF NOT EXISTS idx_sync_ops_pending
                ON sync_ops (server_seq, created_at ASC);

            CREATE TABLE IF NOT EXISTS attachments (
                id TEXT PRIMARY KEY,
                entity_id TEXT NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
                fact_id TEXT REFERENCES facts(id) ON DELETE SET NULL,
                filename TEXT NOT NULL,
                mime_type TEXT NOT NULL,
                size_bytes INTEGER NOT NULL,
                sha256 TEXT NOT NULL,
                data_blob BLOB NOT NULL,
                note TEXT,
                extracted_text TEXT,
                created_at TEXT NOT NULL,
                deleted_at TEXT
            );

            CREATE INDEX IF NOT EXISTS idx_attachments_entity
                ON attachments (entity_id, deleted_at, created_at DESC);

            CREATE TABLE IF NOT EXISTS import_map (
                source TEXT NOT NULL,
                external_id TEXT NOT NULL,
                seshat_id TEXT NOT NULL,
                PRIMARY KEY (source, external_id)
            );
            ",
        )?;
        self.migrate_schema()?;
        self.ensure_device_id()?;
        self.bootstrap_sync_ops_if_needed()?;
        Ok(())
    }

    fn migrate_schema(&self) -> Result<()> {
        let mut stmt = self.conn.prepare("PRAGMA table_info(predicate_defs)")?;
        let cols: Vec<String> = stmt
            .query_map([], |r| r.get::<_, String>(1))?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        drop(stmt);

        if !cols.iter().any(|c| c == "target_type_id") {
            self.conn.execute(
                "ALTER TABLE predicate_defs ADD COLUMN target_type_id TEXT REFERENCES entities(id) ON DELETE SET NULL",
                [],
            )?;
        }
        if !cols.iter().any(|c| c == "formula") {
            self.conn.execute(
                "ALTER TABLE predicate_defs ADD COLUMN formula TEXT",
                [],
            )?;
        }
        if !cols.iter().any(|c| c == "inverse_label") {
            self.conn.execute(
                "ALTER TABLE predicate_defs ADD COLUMN inverse_label TEXT",
                [],
            )?;
        }
        if !cols.iter().any(|c| c == "cardinality") {
            self.conn.execute(
                "ALTER TABLE predicate_defs ADD COLUMN cardinality TEXT",
                [],
            )?;
        }
        if !cols.iter().any(|c| c == "show_as_tab") {
            self.conn.execute(
                "ALTER TABLE predicate_defs ADD COLUMN show_as_tab INTEGER NOT NULL DEFAULT 0",
                [],
            )?;
        }
        if !cols.iter().any(|c| c == "hide_when_empty") {
            self.conn.execute(
                "ALTER TABLE predicate_defs ADD COLUMN hide_when_empty INTEGER NOT NULL DEFAULT 0",
                [],
            )?;
        }
        if !cols.iter().any(|c| c == "options_json") {
            self.conn.execute(
                "ALTER TABLE predicate_defs ADD COLUMN options_json TEXT",
                [],
            )?;
        }

        let mut ent_stmt = self.conn.prepare("PRAGMA table_info(entities)")?;
        let ent_cols: Vec<String> = ent_stmt
            .query_map([], |r| r.get::<_, String>(1))?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        drop(ent_stmt);
        if !ent_cols.iter().any(|c| c == "deleted_at") {
            self.conn.execute(
                "ALTER TABLE entities ADD COLUMN deleted_at TEXT",
                [],
            )?;
        }
        self.conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_entities_deleted ON entities (deleted_at)",
            [],
        )?;

        let mut att_stmt = self.conn.prepare("PRAGMA table_info(attachments)")?;
        let att_cols: Vec<String> = att_stmt
            .query_map([], |r| r.get::<_, String>(1))?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        drop(att_stmt);
        if !att_cols.iter().any(|c| c == "extracted_text") {
            self.conn.execute(
                "ALTER TABLE attachments ADD COLUMN extracted_text TEXT",
                [],
            )?;
        }
        // Self-heal any dangling FK references left by remote DeleteEntity ops (applied with foreign_keys=OFF)
        self.conn.execute(
            "UPDATE predicate_defs
             SET default_for_type_id = NULL
             WHERE default_for_type_id IS NOT NULL
               AND default_for_type_id NOT IN (SELECT id FROM entities)",
            [],
        )?;
        self.conn.execute(
            "UPDATE predicate_defs
             SET target_type_id = NULL
             WHERE target_type_id IS NOT NULL
               AND target_type_id NOT IN (SELECT id FROM entities)",
            [],
        )?;
        self.conn.execute(
            "UPDATE facts
             SET value_entity_id = NULL
             WHERE value_entity_id IS NOT NULL
               AND value_entity_id NOT IN (SELECT id FROM entities)",
            [],
        )?;
        // Backfill M:N default types from legacy single default_for_type_id column
        self.conn.execute(
            "INSERT OR IGNORE INTO predicate_default_types (predicate_id, type_id)
             SELECT predicate_id, default_for_type_id
             FROM predicate_defs
             WHERE default_for_type_id IS NOT NULL
               AND TRIM(default_for_type_id) != ''
               AND default_for_type_id IN (SELECT id FROM entities)",
            [],
        )?;
        // Backfill M:N target types from legacy single target_type_id column
        self.conn.execute(
            "INSERT OR IGNORE INTO predicate_target_types (predicate_id, type_id)
             SELECT predicate_id, target_type_id
             FROM predicate_defs
             WHERE target_type_id IS NOT NULL
               AND TRIM(target_type_id) != ''
               AND target_type_id IN (SELECT id FROM entities)",
            [],
        )?;
        // Partial expression index for fast per-entity note revision history queries over sync_ops
        self.conn.execute_batch(
            "CREATE INDEX IF NOT EXISTS idx_sync_ops_entity_revisions
                ON sync_ops (json_extract(payload_json, '$.id'), created_at DESC)
                WHERE json_extract(payload_json, '$.type') = 'upsert_entity';

             CREATE TABLE IF NOT EXISTS entity_conflicts (
                entity_id TEXT PRIMARY KEY,
                conflict_count INTEGER NOT NULL DEFAULT 0,
                conflict_json TEXT NOT NULL,
                detected_at TEXT NOT NULL
             );",
        )?;
        Ok(())
    }

    fn get_default_types_for_predicate(&self, predicate_id: &str) -> Result<Vec<String>> {
        let mut stmt = self.conn.prepare(
            "SELECT pdt.type_id
             FROM predicate_default_types pdt
             JOIN entities t ON t.id = pdt.type_id
             WHERE pdt.predicate_id = ?1 AND t.archived = 0 AND t.deleted_at IS NULL
             ORDER BY t.title ASC",
        )?;
        let rows = stmt
            .query_map(params![predicate_id], |r| r.get::<_, String>(0))?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        Ok(rows)
    }

    pub(crate) fn set_default_types_for_predicate(&self, predicate_id: &str, type_ids: &[String]) -> Result<()> {
        self.conn.execute(
            "DELETE FROM predicate_default_types WHERE predicate_id = ?1",
            params![predicate_id],
        )?;
        for tid in type_ids {
            let trimmed = tid.trim();
            if !trimmed.is_empty() {
                self.conn.execute(
                    "INSERT OR IGNORE INTO predicate_default_types (predicate_id, type_id) VALUES (?1, ?2)",
                    params![predicate_id, trimmed],
                )?;
            }
        }
        Ok(())
    }

    fn get_target_types_for_predicate(&self, predicate_id: &str) -> Result<Vec<String>> {
        let mut stmt = self.conn.prepare(
            "SELECT ptt.type_id
             FROM predicate_target_types ptt
             JOIN entities t ON t.id = ptt.type_id
             WHERE ptt.predicate_id = ?1 AND t.archived = 0 AND t.deleted_at IS NULL
             ORDER BY t.title ASC",
        )?;
        let rows = stmt
            .query_map(params![predicate_id], |r| r.get::<_, String>(0))?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        Ok(rows)
    }

    pub(crate) fn set_target_types_for_predicate(&self, predicate_id: &str, type_ids: &[String]) -> Result<()> {
        self.conn.execute(
            "DELETE FROM predicate_target_types WHERE predicate_id = ?1",
            params![predicate_id],
        )?;
        for tid in type_ids {
            let trimmed = tid.trim();
            if !trimmed.is_empty() {
                self.conn.execute(
                    "INSERT OR IGNORE INTO predicate_target_types (predicate_id, type_id) VALUES (?1, ?2)",
                    params![predicate_id, trimmed],
                )?;
            }
        }
        Ok(())
    }

    pub fn with_transaction<T, F>(&self, f: F) -> Result<T>
    where
        F: FnOnce(&Self) -> Result<T>,
    {
        self.conn.execute_batch("SAVEPOINT seshat_tx;")?;
        match f(self) {
            Ok(val) => {
                self.conn.execute_batch("RELEASE SAVEPOINT seshat_tx;")?;
                Ok(val)
            }
            Err(err) => {
                let _ = self.conn.execute_batch(
                    "ROLLBACK TO SAVEPOINT seshat_tx; RELEASE SAVEPOINT seshat_tx;",
                );
                Err(err)
            }
        }
    }

    pub(crate) fn get_import_mapping(&self, source: &str, external_id: &str) -> Result<Option<String>> {
        self.conn
            .query_row(
                "SELECT seshat_id FROM import_map WHERE source = ?1 AND external_id = ?2",
                params![source, external_id],
                |r| r.get(0),
            )
            .optional()
            .map_err(Into::into)
    }

    pub(crate) fn list_import_mapping_keys(&self, source: &str) -> Result<HashSet<String>> {
        let mut stmt = self
            .conn
            .prepare("SELECT external_id FROM import_map WHERE source = ?1")?;
        let rows = stmt
            .query_map(params![source], |r| r.get::<_, String>(0))?
            .collect::<std::result::Result<HashSet<_>, _>>()?;
        Ok(rows)
    }

    pub(crate) fn set_import_mapping(
        &self,
        source: &str,
        external_id: &str,
        seshat_id: &str,
    ) -> Result<()> {
        self.conn.execute(
            "INSERT INTO import_map (source, external_id, seshat_id) VALUES (?1, ?2, ?3)
             ON CONFLICT(source, external_id) DO UPDATE SET seshat_id = excluded.seshat_id",
            params![source, external_id, seshat_id],
        )?;
        Ok(())
    }

    pub fn is_empty(&self) -> Result<bool> {
        let count: i64 = self
            .conn
            .query_row("SELECT COUNT(*) FROM entities", [], |r| r.get(0))?;
        Ok(count == 0)
    }

    pub fn workspace_overview(&self) -> Result<WorkspaceOverview> {
        let _ = self.purge_expired_trash(TRASH_RETENTION_DAYS);
        let entities = self.list_entities(Some(EntityKind::Object))?;
        let archived_entities = self.list_archived_entities(Some(EntityKind::Object))?;
        let types = self.list_type_badges()?;
        let archived_types = self.list_archived_type_badges()?;
        let predicates = self.list_predicates()?;
        let archived_predicates = self.list_archived_predicates()?;
        let trashed_count = self.count_trashed_entities().unwrap_or(0);
        Ok(WorkspaceOverview {
            entities,
            types,
            predicates,
            archived_entities,
            archived_types,
            archived_predicates,
            trashed_count,
        })
    }

    pub fn list_archived_entities(
        &self,
        kind_filter: Option<EntityKind>,
    ) -> Result<Vec<EntityListItem>> {
        let mut items = Vec::new();
        let sql = match kind_filter {
            Some(_) => {
                "SELECT e.id, e.kind, e.title, e.icon, e.color, e.updated_at,
                        (SELECT COUNT(*) FROM facts f WHERE f.subject_id = e.id AND f.retracted_at IS NULL) as fact_count,
                        EXISTS(SELECT 1 FROM entity_conflicts ec WHERE ec.entity_id = e.id) as has_conflict
                 FROM entities e
                 WHERE e.archived = 1 AND e.deleted_at IS NULL AND e.kind = ?1
                 ORDER BY e.updated_at DESC"
            }
            None => {
                "SELECT e.id, e.kind, e.title, e.icon, e.color, e.updated_at,
                        (SELECT COUNT(*) FROM facts f WHERE f.subject_id = e.id AND f.retracted_at IS NULL) as fact_count,
                        EXISTS(SELECT 1 FROM entity_conflicts ec WHERE ec.entity_id = e.id) as has_conflict
                 FROM entities e
                 WHERE e.archived = 1 AND e.deleted_at IS NULL
                 ORDER BY e.updated_at DESC"
            }
        };
        let mut stmt = self.conn.prepare(sql)?;
        let rows = if let Some(kind) = kind_filter {
            stmt.query_map(params![kind.as_str()], map_entity_list_row)?
                .collect::<std::result::Result<Vec<_>, _>>()?
        } else {
            stmt.query_map([], map_entity_list_row)?
                .collect::<std::result::Result<Vec<_>, _>>()?
        };
        for mut item in rows {
            item.types = self.get_types_for_entity(&item.id)?;
            items.push(item);
        }
        Ok(items)
    }

    pub fn list_all_entities_full(&self, archived: bool) -> Result<Vec<Entity>> {
        let archived_int = if archived { 1i64 } else { 0i64 };
        let mut stmt = self.conn.prepare(
            "SELECT id, kind, title, icon, color, doc_json, created_at, updated_at, archived
             FROM entities
             WHERE kind = 'object' AND archived = ?1 AND deleted_at IS NULL
             ORDER BY updated_at DESC",
        )?;
        let rows = stmt
            .query_map(params![archived_int], |r| {
                let doc_str: String = r.get(5)?;
                let doc_json: JsonValue =
                    serde_json::from_str(&doc_str).unwrap_or_else(|_| json!({}));
                Ok(Entity {
                    id: r.get(0)?,
                    kind: EntityKind::from_str(&r.get::<_, String>(1)?),
                    title: r.get(2)?,
                    icon: r.get(3)?,
                    color: r.get(4)?,
                    doc_json,
                    created_at: r.get(6)?,
                    updated_at: r.get(7)?,
                    archived: r.get::<_, i64>(8)? != 0,
                })
            })?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        Ok(rows)
    }

    pub fn list_archived_predicates(&self) -> Result<Vec<PredicateDef>> {
        let mut stmt = self.conn.prepare(
            "SELECT e.id, e.title, e.icon, e.color, p.slug, p.value_type, p.temporal_mode, p.unit, p.default_for_type_id, p.target_type_id, p.formula, p.inverse_label, p.cardinality, p.show_as_tab, p.hide_when_empty, p.options_json
             FROM predicate_defs p
             JOIN entities e ON e.id = p.predicate_id
             WHERE e.archived = 1 AND e.deleted_at IS NULL
             ORDER BY e.title ASC",
        )?;
        let mut rows = stmt
            .query_map([], |r| {
                let options_raw: Option<String> = r.get(15)?;
                Ok(PredicateDef {
                    id: r.get(0)?,
                    title: r.get(1)?,
                    icon: r.get(2)?,
                    color: r.get(3)?,
                    slug: r.get(4)?,
                    value_type: ValueType::from_str(&r.get::<_, String>(5)?),
                    temporal_mode: TemporalMode::from_str(&r.get::<_, String>(6)?),
                    unit: r.get(7)?,
                    default_for_type_id: r.get(8)?,
                    default_for_type_ids: Vec::new(),
                    target_type_id: r.get(9)?,
                    target_type_ids: Vec::new(),
                    formula: r.get(10)?,
                    inverse_label: r.get(11)?,
                    cardinality: r.get(12)?,
                    show_as_tab: r.get::<_, i64>(13).unwrap_or(0) != 0,
                    hide_when_empty: r.get::<_, i64>(14).unwrap_or(0) != 0,
                    options: parse_select_options_json(options_raw.as_deref()),
                })
            })?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        drop(stmt);
        for p in &mut rows {
            p.default_for_type_ids = self.get_default_types_for_predicate(&p.id)?;
            p.default_for_type_id = p.default_for_type_ids.first().cloned();
            p.target_type_ids = self.get_target_types_for_predicate(&p.id)?;
            p.target_type_id = p.target_type_ids.first().cloned();
        }
        Ok(rows)
    }

    pub fn list_entities(&self, kind_filter: Option<EntityKind>) -> Result<Vec<EntityListItem>> {
        let mut items = Vec::new();
        let sql = match kind_filter {
            Some(_) => {
                "SELECT e.id, e.kind, e.title, e.icon, e.color, e.updated_at,
                        (SELECT COUNT(*) FROM facts f WHERE f.subject_id = e.id AND f.retracted_at IS NULL) as fact_count,
                        EXISTS(SELECT 1 FROM entity_conflicts ec WHERE ec.entity_id = e.id) as has_conflict
                 FROM entities e
                 WHERE e.archived = 0 AND e.deleted_at IS NULL AND e.kind = ?1
                 ORDER BY e.updated_at DESC"
            }
            None => {
                "SELECT e.id, e.kind, e.title, e.icon, e.color, e.updated_at,
                        (SELECT COUNT(*) FROM facts f WHERE f.subject_id = e.id AND f.retracted_at IS NULL) as fact_count,
                        EXISTS(SELECT 1 FROM entity_conflicts ec WHERE ec.entity_id = e.id) as has_conflict
                 FROM entities e
                 WHERE e.archived = 0 AND e.deleted_at IS NULL
                 ORDER BY e.updated_at DESC"
            }
        };

        let mut stmt = self.conn.prepare(sql)?;
        let rows = if let Some(kind) = kind_filter {
            stmt.query_map(params![kind.as_str()], map_entity_list_row)?
                .collect::<std::result::Result<Vec<_>, _>>()?
        } else {
            stmt.query_map([], map_entity_list_row)?
                .collect::<std::result::Result<Vec<_>, _>>()?
        };

        for mut item in rows {
            item.types = self.get_types_for_entity(&item.id)?;
            items.push(item);
        }
        Ok(items)
    }

    /// Returns a fast, N+1-free database table/Kanban projection for all active objects of `type_id`,
    /// including all default & used predicates and each object's latest property values.
    pub fn get_type_database_view(&self, type_id: &str) -> Result<TypeDatabaseView> {
        let mut ent_stmt = self.conn.prepare(
            "SELECT e.id, e.title, e.icon, e.updated_at,
                    (SELECT COUNT(*) FROM facts f WHERE f.subject_id = e.id AND f.retracted_at IS NULL) as fact_count,
                    EXISTS(SELECT 1 FROM entity_conflicts ec WHERE ec.entity_id = e.id) as has_conflict
             FROM entities e
             JOIN entity_types et ON et.entity_id = e.id
             WHERE et.type_id = ?1 AND e.archived = 0 AND e.deleted_at IS NULL AND e.kind = 'object'
             ORDER BY e.updated_at DESC",
        )?;
        let raw_rows: Vec<(String, String, String, String, i64, bool)> = ent_stmt
            .query_map(params![type_id], |r| {
                Ok((
                    r.get(0)?,
                    r.get(1)?,
                    r.get(2)?,
                    r.get(3)?,
                    r.get(4)?,
                    r.get::<_, i64>(5).unwrap_or(0) != 0,
                ))
            })?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        drop(ent_stmt);

        // Fetch latest active facts for all entities of this type in a single query
        let mut fact_stmt = self.conn.prepare(
            "SELECT f.subject_id, f.predicate_id, f.value_number, f.value_text, f.value_bool,
                    f.value_entity_id, ve.title, ve.icon, f.observed_at
             FROM facts f
             JOIN entity_types et ON et.entity_id = f.subject_id
             JOIN entities e ON e.id = f.subject_id
             LEFT JOIN entities ve ON ve.id = f.value_entity_id
             WHERE et.type_id = ?1 AND e.archived = 0 AND e.deleted_at IS NULL AND f.retracted_at IS NULL
             ORDER BY f.observed_at DESC, f.recorded_at DESC",
        )?;
        let mut values_by_entity: HashMap<String, HashMap<String, TypeTablePropertyValue>> =
            HashMap::new();
        let mut used_pred_ids: HashSet<String> = HashSet::new();

        let mut fact_rows = fact_stmt.query(params![type_id])?;
        while let Some(r) = fact_rows.next()? {
            let subject_id: String = r.get(0)?;
            let predicate_id: String = r.get(1)?;
            let entry = values_by_entity.entry(subject_id).or_default();
            if entry.contains_key(&predicate_id) {
                continue;
            }
            used_pred_ids.insert(predicate_id.clone());
            entry.insert(
                predicate_id.clone(),
                TypeTablePropertyValue {
                    predicate_id,
                    value_number: r.get(2)?,
                    value_text: r.get(3)?,
                    value_bool: r.get::<_, Option<i64>>(4)?.map(|v| v != 0),
                    value_entity_id: r.get(5)?,
                    value_entity_title: r.get(6)?,
                    value_entity_icon: r.get(7)?,
                    observed_at: r.get(8)?,
                },
            );
        }
        drop(fact_rows);
        drop(fact_stmt);

        // Load all predicates: default predicates for this type first, then any used predicates
        let all_preds = self.list_predicates()?;
        let mut predicates: Vec<PredicateDef> = Vec::new();
        let mut seen_preds: HashSet<String> = HashSet::new();
        for p in &all_preds {
            let is_default = p.default_for_type_ids.iter().any(|tid| tid == type_id)
                || p.default_for_type_id.as_deref() == Some(type_id);
            if is_default && seen_preds.insert(p.id.clone()) {
                predicates.push(p.clone());
            }
        }
        for p in &all_preds {
            if used_pred_ids.contains(&p.id) && seen_preds.insert(p.id.clone()) {
                predicates.push(p.clone());
            }
        }

        // Load other types per entity in one batched query
        let mut ot_stmt = self.conn.prepare(
            "SELECT et_all.entity_id, t.id, t.title, t.icon, t.color
             FROM entity_types et_filter
             JOIN entity_types et_all ON et_all.entity_id = et_filter.entity_id
             JOIN entities t ON t.id = et_all.type_id
             WHERE et_filter.type_id = ?1 AND et_all.type_id != ?1 AND t.archived = 0 AND t.deleted_at IS NULL
             ORDER BY t.title ASC",
        )?;
        let mut other_types_map: HashMap<String, Vec<EntityRefBadge>> = HashMap::new();
        let mut ot_rows = ot_stmt.query(params![type_id])?;
        while let Some(r) = ot_rows.next()? {
            let eid: String = r.get(0)?;
            other_types_map.entry(eid).or_default().push(EntityRefBadge {
                id: r.get(1)?,
                title: r.get(2)?,
                icon: r.get(3)?,
                color: r.get(4)?,
            });
        }
        drop(ot_rows);
        drop(ot_stmt);

        // Evaluate any computed (formula) predicates for each row so tables can display & sort them live
        let computed_preds: Vec<&PredicateDef> = predicates
            .iter()
            .filter(|p| p.formula.as_deref().map(str::trim).is_some_and(|f| !f.is_empty()))
            .collect();
        if !computed_preds.is_empty() {
            let today_date = Local::now().date_naive();
            let now_rfc3339 = Utc::now().to_rfc3339();
            let slug_by_pred_id: HashMap<&str, &str> = all_preds
                .iter()
                .map(|p| (p.id.as_str(), p.slug.as_str()))
                .collect();
            let computed_pred_ids: HashSet<&str> =
                computed_preds.iter().map(|p| p.id.as_str()).collect();

            for (entity_id, _, _, _, _, _) in &raw_rows {
                let row_vals = values_by_entity.entry(entity_id.clone()).or_default();
                let mut ctx = FormulaContext::new(today_date);
                for (pid, tv) in row_vals.iter() {
                    if computed_pred_ids.contains(pid.as_str()) {
                        continue;
                    }
                    if let Some(slug) = slug_by_pred_id.get(pid.as_str()) {
                        ctx.insert(
                            slug,
                            FormulaPropInput {
                                value_number: tv.value_number,
                                value_text: tv.value_text.clone(),
                                value_bool: tv.value_bool,
                            },
                        );
                    }
                }
                let mut computed_done: HashSet<String> = HashSet::new();
                for _pass in 0..2 {
                    let mut changed = false;
                    for pred in &computed_preds {
                        if computed_done.contains(&pred.id) {
                            continue;
                        }
                        let Some(formula) =
                            pred.formula.as_deref().map(str::trim).filter(|f| !f.is_empty())
                        else {
                            continue;
                        };
                        if let Some(val) = evaluate_formula(formula, &ctx) {
                            let (vnum, vtxt, vbool) = val.into_fact_columns(pred.value_type);
                            ctx.insert(
                                &pred.slug,
                                FormulaPropInput {
                                    value_number: vnum,
                                    value_text: vtxt.clone(),
                                    value_bool: vbool,
                                },
                            );
                            row_vals.insert(
                                pred.id.clone(),
                                TypeTablePropertyValue {
                                    predicate_id: pred.id.clone(),
                                    value_number: vnum,
                                    value_text: vtxt,
                                    value_bool: vbool,
                                    value_entity_id: None,
                                    value_entity_title: None,
                                    value_entity_icon: None,
                                    observed_at: now_rfc3339.clone(),
                                },
                            );
                            computed_done.insert(pred.id.clone());
                            changed = true;
                        }
                    }
                    if !changed {
                        break;
                    }
                }
            }
        }

        let rows = raw_rows
            .into_iter()
            .map(|(id, title, icon, updated_at, fact_count, has_conflict)| TypeDatabaseRow {
                other_types: other_types_map.remove(&id).unwrap_or_default(),
                values: values_by_entity.remove(&id).unwrap_or_default(),
                entity_id: id,
                title,
                icon,
                updated_at,
                fact_count,
                has_conflict,
            })
            .collect();

        Ok(TypeDatabaseView {
            type_id: type_id.to_string(),
            predicates,
            rows,
        })
    }

    /// Returns all active objects belonging to any type in `type_ids` that relate to `day_key` (`YYYY-MM-DD`)
    /// via either a date-typed property (or date-like text property) matching that day or a title containing
    /// that date (`YYYY-MM-DD` / `DD.MM.YYYY`). Used for automatic Journal day-relation tabs.
    pub fn list_day_related_entities(
        &self,
        day_key: &str,
        type_ids: &[String],
    ) -> Result<Vec<DayRelatedEntity>> {
        let trimmed_day = day_key.trim();
        if trimmed_day.len() != 10 || type_ids.is_empty() {
            return Ok(Vec::new());
        }
        let Ok(target_date) = chrono::NaiveDate::parse_from_str(trimmed_day, "%Y-%m-%d") else {
            return Ok(Vec::new());
        };
        let german_date = target_date.format("%d.%m.%Y").to_string();

        let type_set: HashSet<&str> = type_ids
            .iter()
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
            .collect();
        if type_set.is_empty() {
            return Ok(Vec::new());
        }

        // Load candidate entities having at least one of the requested types
        let placeholders = (1..=type_set.len())
            .map(|i| format!("?{i}"))
            .collect::<Vec<_>>()
            .join(", ");
        let type_vec: Vec<String> = type_set.iter().map(|s| s.to_string()).collect();

        let ent_sql = format!(
            "SELECT DISTINCT e.id, e.title, e.icon, e.color, e.doc_json, e.updated_at
             FROM entities e
             JOIN entity_types et ON et.entity_id = e.id
             WHERE e.kind = 'object' AND e.archived = 0 AND e.deleted_at IS NULL
               AND et.type_id IN ({placeholders})
             ORDER BY e.updated_at DESC"
        );
        let mut ent_stmt = self.conn.prepare(&ent_sql)?;
        let candidates: Vec<(String, String, String, Option<String>, String, String)> = ent_stmt
            .query_map(rusqlite::params_from_iter(type_vec.iter()), |r| {
                Ok((
                    r.get(0)?,
                    r.get(1)?,
                    r.get(2)?,
                    r.get(3)?,
                    r.get(4)?,
                    r.get(5)?,
                ))
            })?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        drop(ent_stmt);

        if candidates.is_empty() {
            return Ok(Vec::new());
        }

        let all_preds = self.list_predicates()?;
        let pred_by_id: HashMap<&str, &PredicateDef> = all_preds
            .iter()
            .map(|p| (p.id.as_str(), p))
            .collect();

        let mut results: Vec<DayRelatedEntity> = Vec::new();

        for (eid, title, icon, color, doc_str, updated_at) in candidates {
            // Skip daily journal entities themselves
            if title.trim() == trimmed_day {
                continue;
            }

            let active_facts = self.list_active_facts_for_subject(&eid)?;
            // Deduplicate to latest active fact per predicate
            let mut latest_by_pred: Vec<Fact> = Vec::new();
            let mut seen_preds: HashSet<String> = HashSet::new();
            for f in active_facts {
                if seen_preds.insert(f.predicate_id.clone()) {
                    latest_by_pred.push(f);
                }
            }

            let mut matched_pred_title: Option<String> = None;
            let mut matched = false;

            for f in &latest_by_pred {
                let Some(pred) = pred_by_id.get(f.predicate_id.as_str()) else {
                    continue;
                };
                let is_date_pred =
                    matches!(pred.value_type, ValueType::Date | ValueType::Datetime)
                        || pred.slug.to_lowercase().contains("datum")
                        || pred.slug.to_lowercase().contains("date");
                if !is_date_pred {
                    continue;
                }
                if let Some(ref txt) = f.value_text {
                    let t = txt.trim();
                    if t.starts_with(trimmed_day) || t.starts_with(&german_date) {
                        matched = true;
                        matched_pred_title = Some(pred.title.clone());
                        break;
                    }
                }
            }

            if !matched && (title.contains(trimmed_day) || title.contains(&german_date)) {
                matched = true;
            }

            if !matched {
                continue;
            }

            let ent_types: Vec<String> = self
                .get_types_for_entity(&eid)?
                .into_iter()
                .map(|t| t.id)
                .collect();

            // Build up to 5 compact property chips (preferring entity_ref / non-date / non-sensitive props)
            let mut chips: Vec<DayEntityPropChip> = Vec::new();
            for f in &latest_by_pred {
                let Some(pred) = pred_by_id.get(f.predicate_id.as_str()) else {
                    continue;
                };
                if pred.id == SENSITIVE_DATA_PREDICATE_ID {
                    continue;
                }
                if pred.value_type == ValueType::Date {
                    continue;
                }
                let (display_value, entity_ref_id) = if let Some(ref ref_id) = f.value_entity_id {
                    if let Ok(target) = self.get_entity(ref_id) {
                        (format!("{} {}", target.icon, target.title), Some(target.id))
                    } else {
                        continue;
                    }
                } else if let Some(n) = f.value_number {
                    if pred.value_type == ValueType::Rating {
                        let stars = (n.round() as i64).clamp(0, 5) as usize;
                        (format!("{}{}", "★".repeat(stars), "☆".repeat(5 - stars)), None)
                    } else {
                        let num_str = if (n - n.round()).abs() < 1e-9 {
                            format!("{}", n.round() as i64)
                        } else {
                            format!("{n:.2}")
                        };
                        let val = match pred.unit.as_deref().filter(|u| !u.is_empty()) {
                            Some(u) => format!("{num_str} {u}"),
                            None => num_str,
                        };
                        (val, None)
                    }
                } else if let Some(b) = f.value_bool {
                    (if b { "Ja".into() } else { "Nein".into() }, None)
                } else if let Some(ref txt) = f.value_text {
                    let t = txt.trim();
                    if t.is_empty() {
                        continue;
                    }
                    let short: String = if pred.value_type == ValueType::Datetime
                        && t.starts_with(trimmed_day)
                        && t.len() >= 16
                    {
                        t[11..16].to_string()
                    } else if pred.value_type == ValueType::MultiSelect && t.starts_with('[') {
                        serde_json::from_str::<Vec<String>>(t)
                            .map(|items| items.join(", "))
                            .unwrap_or_else(|_| t.to_string())
                            .chars()
                            .take(48)
                            .collect()
                    } else {
                        t.chars().take(48).collect()
                    };
                    (short, None)
                } else {
                    continue;
                };

                chips.push(DayEntityPropChip {
                    predicate_id: pred.id.clone(),
                    title: pred.title.clone(),
                    icon: pred.icon.clone(),
                    display_value,
                    entity_ref_id,
                });
                if chips.len() >= 5 {
                    break;
                }
            }

            let doc_json: JsonValue = serde_json::from_str(&doc_str).unwrap_or_else(|_| json!({}));
            let raw_text = extract_doc_text(&doc_json);
            let snippet = if raw_text.chars().count() > 220 {
                let end = raw_text
                    .char_indices()
                    .nth(220)
                    .map(|(i, _)| i)
                    .unwrap_or(raw_text.len());
                format!("{}…", raw_text[..end].trim())
            } else {
                raw_text.trim().to_string()
            };

            results.push(DayRelatedEntity {
                entity_id: eid,
                title,
                icon,
                color,
                type_ids: ent_types,
                matched_date: trimmed_day.to_string(),
                matched_predicate_title: matched_pred_title,
                snippet,
                updated_at,
                properties: chips,
            });
        }

        // Sort deterministically by title ascending (times like "09:15" or "WhatsApp: ..." read cleanly)
        results.sort_by(|a, b| a.title.to_lowercase().cmp(&b.title.to_lowercase()));
        Ok(results)
    }

    pub fn list_type_badges(&self) -> Result<Vec<EntityRefBadge>> {
        let mut stmt = self.conn.prepare(
            "SELECT id, title, icon, color FROM entities WHERE kind = 'type' AND archived = 0 AND deleted_at IS NULL ORDER BY title ASC",
        )?;
        let rows = stmt
            .query_map([], |r| {
                Ok(EntityRefBadge {
                    id: r.get(0)?,
                    title: r.get(1)?,
                    icon: r.get(2)?,
                    color: r.get(3)?,
                })
            })?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        Ok(rows)
    }

    pub fn list_archived_type_badges(&self) -> Result<Vec<EntityRefBadge>> {
        let mut stmt = self.conn.prepare(
            "SELECT id, title, icon, color FROM entities WHERE kind = 'type' AND archived = 1 AND deleted_at IS NULL ORDER BY title ASC",
        )?;
        let rows = stmt
            .query_map([], |r| {
                Ok(EntityRefBadge {
                    id: r.get(0)?,
                    title: r.get(1)?,
                    icon: r.get(2)?,
                    color: r.get(3)?,
                })
            })?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        Ok(rows)
    }

    pub fn list_predicates(&self) -> Result<Vec<PredicateDef>> {
        let mut stmt = self.conn.prepare(
            "SELECT e.id, e.title, e.icon, e.color, p.slug, p.value_type, p.temporal_mode, p.unit, p.default_for_type_id, p.target_type_id, p.formula, p.inverse_label, p.cardinality, p.show_as_tab, p.hide_when_empty, p.options_json
             FROM predicate_defs p
             JOIN entities e ON e.id = p.predicate_id
             WHERE e.archived = 0 AND e.deleted_at IS NULL
             ORDER BY e.title ASC",
        )?;
        let mut rows = stmt
            .query_map([], |r| {
                let options_raw: Option<String> = r.get(15)?;
                Ok(PredicateDef {
                    id: r.get(0)?,
                    title: r.get(1)?,
                    icon: r.get(2)?,
                    color: r.get(3)?,
                    slug: r.get(4)?,
                    value_type: ValueType::from_str(&r.get::<_, String>(5)?),
                    temporal_mode: TemporalMode::from_str(&r.get::<_, String>(6)?),
                    unit: r.get(7)?,
                    default_for_type_id: r.get(8)?,
                    default_for_type_ids: Vec::new(),
                    target_type_id: r.get(9)?,
                    target_type_ids: Vec::new(),
                    formula: r.get(10)?,
                    inverse_label: r.get(11)?,
                    cardinality: r.get(12)?,
                    show_as_tab: r.get::<_, i64>(13).unwrap_or(0) != 0,
                    hide_when_empty: r.get::<_, i64>(14).unwrap_or(0) != 0,
                    options: parse_select_options_json(options_raw.as_deref()),
                })
            })?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        drop(stmt);
        for p in &mut rows {
            p.default_for_type_ids = self.get_default_types_for_predicate(&p.id)?;
            p.default_for_type_id = p.default_for_type_ids.first().cloned();
            p.target_type_ids = self.get_target_types_for_predicate(&p.id)?;
            p.target_type_id = p.target_type_ids.first().cloned();
        }
        Ok(rows)
    }

    pub fn create_entity(&self, input: CreateEntityInput) -> Result<Entity> {
        let id = Uuid::now_v7().to_string();
        let now = Utc::now().to_rfc3339();
        let icon = input.icon.unwrap_or_else(|| match input.kind {
            EntityKind::Object => "📄".into(),
            EntityKind::Type => "🏷️".into(),
            EntityKind::Predicate => "⚡".into(),
        });
        let doc_json = input.doc_json.unwrap_or_else(|| {
            json!({
                "type": "doc",
                "content": [{ "type": "paragraph" }]
            })
        });
        let doc_str = serde_json::to_string(&doc_json)?;

        self.conn.execute(
            "INSERT INTO entities (id, kind, title, icon, color, doc_json, created_at, updated_at, archived)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 0)",
            params![
                id,
                input.kind.as_str(),
                input.title.trim(),
                icon,
                input.color,
                doc_str,
                now,
                now
            ],
        )?;

        let entity = self.get_entity(&id)?;
        self.append_local_op(SyncOpPayload::UpsertEntity {
            id: entity.id.clone(),
            kind: entity.kind,
            title: entity.title.clone(),
            icon: entity.icon.clone(),
            color: entity.color.clone(),
            doc_json: entity.doc_json.clone(),
            created_at: entity.created_at.clone(),
            updated_at: entity.updated_at.clone(),
            archived: entity.archived,
            parent_op_ids: Vec::new(),
        })?;

        if let Some(type_ids) = input.type_ids {
            for type_id in type_ids {
                self.conn.execute(
                    "INSERT OR IGNORE INTO entity_types (entity_id, type_id, created_at) VALUES (?1, ?2, ?3)",
                    params![id, type_id, now],
                )?;
                self.append_local_op(SyncOpPayload::SetEntityType {
                    entity_id: id.clone(),
                    type_id,
                    assigned: true,
                    changed_at: now.clone(),
                })?;
            }
        }

        Ok(entity)
    }

    pub fn update_entity(&self, input: UpdateEntityInput) -> Result<Entity> {
        let current = self.get_entity(&input.id)?;
        let parent_op_ids = self.current_active_head_op_ids(&input.id)?;
        let now = Utc::now().to_rfc3339();
        let title = input
            .title
            .map(|t| t.trim().to_string())
            .filter(|t| !t.is_empty())
            .unwrap_or(current.title);
        let icon = input.icon.unwrap_or(current.icon);
        let color = input.color.or(current.color);
        let doc_json = input.doc_json.unwrap_or(current.doc_json);
        let archived = input.archived.unwrap_or(current.archived);
        let archived_int = if archived { 1i64 } else { 0i64 };
        let doc_str = serde_json::to_string(&doc_json)?;

        self.conn.execute(
            "UPDATE entities SET title = ?1, icon = ?2, color = ?3, doc_json = ?4, updated_at = ?5, archived = ?6 WHERE id = ?7",
            params![title, icon, color, doc_str, now, archived_int, input.id],
        )?;

        let entity = self.get_entity(&input.id)?;
        self.append_local_op(SyncOpPayload::UpsertEntity {
            id: entity.id.clone(),
            kind: entity.kind,
            title: entity.title.clone(),
            icon: entity.icon.clone(),
            color: entity.color.clone(),
            doc_json: entity.doc_json.clone(),
            created_at: entity.created_at.clone(),
            updated_at: entity.updated_at.clone(),
            archived: entity.archived,
            parent_op_ids,
        })?;

        // If the user manually cleaned up all conflict markers in the editor, clear the conflict record
        if !extract_doc_text(&entity.doc_json).contains("⚡ Konflikt") {
            let _ = self.conn.execute(
                "DELETE FROM entity_conflicts WHERE entity_id = ?1",
                params![entity.id],
            );
        }

        Ok(entity)
    }

    pub fn set_entity_archived(&self, id: &str, archived: bool) -> Result<Entity> {
        self.update_entity(UpdateEntityInput {
            id: id.to_string(),
            title: None,
            icon: None,
            color: None,
            doc_json: None,
            archived: Some(archived),
        })
    }

    /// Returns deduplicated historical snapshots of an entity's note (`doc_json` / `title`),
    /// newest first, derived directly from the append-only `sync_ops` log.
    pub fn list_entity_revisions(
        &self,
        entity_id: &str,
        limit: usize,
    ) -> Result<Vec<EntityRevision>> {
        let clamped_limit = limit.clamp(1, 500);
        let fetch_limit = (clamped_limit.saturating_mul(4)).max(50) as i64;
        let current_device_id = self.device_id().unwrap_or_default();

        let mut stmt = self.conn.prepare(
            "SELECT op_id, device_id, payload_json, created_at
             FROM sync_ops
             WHERE json_extract(payload_json, '$.type') = 'upsert_entity'
               AND json_extract(payload_json, '$.id') = ?1
             ORDER BY created_at DESC, rowid DESC
             LIMIT ?2",
        )?;

        let mut rows = stmt.query(params![entity_id, fetch_limit])?;
        let mut revisions: Vec<EntityRevision> = Vec::new();

        while let Some(row) = rows.next()? {
            let op_id: String = row.get(0)?;
            let device_id: String = row.get(1)?;
            let payload_str: String = row.get(2)?;
            let created_at: String = row.get(3)?;

            let Ok(SyncOpPayload::UpsertEntity {
                id,
                title,
                icon,
                doc_json,
                updated_at,
                ..
            }) = serde_json::from_str::<SyncOpPayload>(&payload_str)
            else {
                continue;
            };
            if id != entity_id {
                continue;
            }

            // Skip consecutive snapshots with identical title & document JSON
            if let Some(prev) = revisions.last() {
                if prev.title == title && prev.doc_json == doc_json {
                    continue;
                }
            }

            let plain_text = extract_doc_text(&doc_json);
            let char_count = plain_text.chars().count();
            let line_count = if plain_text.is_empty() {
                0
            } else {
                plain_text.lines().count()
            };

            revisions.push(EntityRevision {
                op_id,
                entity_id: id,
                created_at,
                updated_at,
                is_current_device: !current_device_id.is_empty() && device_id == current_device_id,
                device_id,
                title,
                icon,
                doc_json,
                plain_text,
                char_count,
                line_count,
                delta_chars: 0,
            });

            if revisions.len() >= clamped_limit {
                break;
            }
        }

        // Compute character deltas relative to the immediately older revision
        for i in 0..revisions.len() {
            let prev_chars = if i + 1 < revisions.len() {
                revisions[i + 1].char_count as i64
            } else {
                0
            };
            revisions[i].delta_chars = revisions[i].char_count as i64 - prev_chars;
        }

        Ok(revisions)
    }

    /// Restores an entity's document (and optionally title) from a historical `sync_ops` snapshot.
    /// The pre-restore state remains permanently preserved as a revision in `sync_ops`.
    pub fn restore_entity_revision(
        &self,
        entity_id: &str,
        op_id: &str,
        restore_title: bool,
    ) -> Result<Entity> {
        let payload_str: String = self
            .conn
            .query_row(
                "SELECT payload_json FROM sync_ops WHERE op_id = ?1",
                params![op_id],
                |r| r.get(0),
            )
            .optional()?
            .ok_or_else(|| CoreError::NotFound(format!("Revision not found: {op_id}")))?;

        let SyncOpPayload::UpsertEntity {
            id,
            title,
            doc_json,
            ..
        } = serde_json::from_str::<SyncOpPayload>(&payload_str)?
        else {
            return Err(CoreError::InvalidInput(
                "Operation is not an entity revision".into(),
            ));
        };

        if id != entity_id {
            return Err(CoreError::InvalidInput(
                "Revision belongs to a different entity".into(),
            ));
        }

        self.update_entity(UpdateEntityInput {
            id: entity_id.to_string(),
            title: if restore_title { Some(title) } else { None },
            icon: None,
            color: None,
            doc_json: Some(doc_json),
            archived: None,
        })
    }

    // ==================== Multi-Device DAG Conflict Detection & Resolution ====================

    fn fetch_recent_upsert_ops(&self, entity_id: &str, limit: usize) -> Result<Vec<RawUpsertOp>> {
        let mut stmt = self.conn.prepare(
            "SELECT op_id, device_id, payload_json, created_at
             FROM sync_ops
             WHERE json_extract(payload_json, '$.type') = 'upsert_entity'
               AND json_extract(payload_json, '$.id') = ?1
             ORDER BY created_at DESC, rowid DESC
             LIMIT ?2",
        )?;
        let mut rows = stmt.query(params![entity_id, limit as i64])?;
        let mut out = Vec::new();
        while let Some(row) = rows.next()? {
            let op_id: String = row.get(0)?;
            let device_id: String = row.get(1)?;
            let payload_str: String = row.get(2)?;
            let created_at: String = row.get(3)?;
            let Ok(SyncOpPayload::UpsertEntity {
                id,
                title,
                icon,
                color,
                doc_json,
                updated_at,
                archived,
                parent_op_ids,
                ..
            }) = serde_json::from_str::<SyncOpPayload>(&payload_str)
            else {
                continue;
            };
            if id != entity_id {
                continue;
            }
            out.push(RawUpsertOp {
                op_id,
                device_id,
                created_at,
                updated_at,
                title,
                icon,
                color,
                doc_json,
                archived,
                parent_op_ids,
            });
        }
        Ok(out)
    }

    fn fetch_upsert_op_by_id(&self, op_id: &str) -> Result<Option<RawUpsertOp>> {
        let row: Option<(String, String, String, String)> = self
            .conn
            .query_row(
                "SELECT op_id, device_id, payload_json, created_at FROM sync_ops WHERE op_id = ?1",
                params![op_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .optional()?;
        let Some((op_id, device_id, payload_str, created_at)) = row else {
            return Ok(None);
        };
        let Ok(SyncOpPayload::UpsertEntity {
            title,
            icon,
            color,
            doc_json,
            updated_at,
            archived,
            parent_op_ids,
            ..
        }) = serde_json::from_str::<SyncOpPayload>(&payload_str)
        else {
            return Ok(None);
        };
        Ok(Some(RawUpsertOp {
            op_id,
            device_id,
            created_at,
            updated_at,
            title,
            icon,
            color,
            doc_json,
            archived,
            parent_op_ids,
        }))
    }

    fn current_active_head_op_ids(&self, entity_id: &str) -> Result<Vec<String>> {
        let ops_desc = self.fetch_recent_upsert_ops(entity_id, 80)?;
        let heads = compute_active_heads(&ops_desc);
        Ok(heads.into_iter().map(|h| h.op_id.clone()).collect())
    }

    pub fn get_entity_conflict(&self, entity_id: &str) -> Result<Option<EntityConflict>> {
        let raw: Option<String> = self
            .conn
            .query_row(
                "SELECT conflict_json FROM entity_conflicts WHERE entity_id = ?1",
                params![entity_id],
                |r| r.get(0),
            )
            .optional()?;
        let Some(json_str) = raw else {
            return Ok(None);
        };
        let Ok(mut conflict) = serde_json::from_str::<EntityConflict>(&json_str) else {
            return Ok(None);
        };
        let cur_dev = self.device_id().unwrap_or_default();
        for b in &mut conflict.branches {
            b.is_current_device = !cur_dev.is_empty() && b.device_id == cur_dev;
        }
        Ok(Some(conflict))
    }

    fn reconcile_entity_heads(&self, entity_id: &str) -> Result<()> {
        // Skip if entity was deleted
        let exists: Option<i64> = self
            .conn
            .query_row(
                "SELECT 1 FROM entities WHERE id = ?1",
                params![entity_id],
                |r| r.get(0),
            )
            .optional()?;
        if exists.is_none() {
            let _ = self.conn.execute(
                "DELETE FROM entity_conflicts WHERE entity_id = ?1",
                params![entity_id],
            );
            return Ok(());
        }

        let ops_desc = self.fetch_recent_upsert_ops(entity_id, 80)?;
        let heads = compute_active_heads(&ops_desc);
        if heads.is_empty() {
            return Ok(());
        }

        if heads.len() == 1 {
            let h = heads[0];
            let doc_str = serde_json::to_string(&h.doc_json)?;
            let archived_int = if h.archived { 1i64 } else { 0i64 };
            self.conn.execute(
                "UPDATE entities SET title = ?1, icon = ?2, color = ?3, doc_json = ?4, updated_at = ?5, archived = ?6 WHERE id = ?7",
                params![h.title, h.icon, h.color, doc_str, h.updated_at, archived_int, entity_id],
            )?;
            let _ = self.conn.execute(
                "DELETE FROM entity_conflicts WHERE entity_id = ?1",
                params![entity_id],
            );
            return Ok(());
        }

        // Multiple concurrent heads — sorted canonically by (updated_at ASC, op_id ASC)
        let latest = heads[heads.len() - 1];
        let all_docs_identical = heads.iter().all(|h| h.doc_json == heads[0].doc_json);
        if all_docs_identical {
            let doc_str = serde_json::to_string(&latest.doc_json)?;
            let archived_int = if latest.archived { 1i64 } else { 0i64 };
            self.conn.execute(
                "UPDATE entities SET title = ?1, icon = ?2, color = ?3, doc_json = ?4, updated_at = ?5, archived = ?6 WHERE id = ?7",
                params![latest.title, latest.icon, latest.color, doc_str, latest.updated_at, archived_int, entity_id],
            )?;
            let _ = self.conn.execute(
                "DELETE FROM entity_conflicts WHERE entity_id = ?1",
                params![entity_id],
            );
            return Ok(());
        }

        let base_op_owned: Option<RawUpsertOp> = find_common_ancestor(&ops_desc, &heads)
            .cloned()
            .or_else(|| {
                heads
                    .iter()
                    .find_map(|h| h.parent_op_ids.first())
                    .and_then(|pid| self.fetch_upsert_op_by_id(pid).ok().flatten())
            });
        let base_doc = base_op_owned
            .as_ref()
            .map(|b| b.doc_json.clone())
            .unwrap_or_else(|| json!({ "type": "doc", "content": [] }));

        let mut merged_doc = heads[0].doc_json.clone();
        let mut total_conflicts = 0usize;
        for h in &heads[1..] {
            let res = merge_tiptap_docs(&base_doc, &merged_doc, &h.doc_json);
            merged_doc = res.doc_json;
            total_conflicts += res.conflict_count;
        }

        let doc_str = serde_json::to_string(&merged_doc)?;
        let archived_int = if latest.archived { 1i64 } else { 0i64 };
        self.conn.execute(
            "UPDATE entities SET title = ?1, icon = ?2, color = ?3, doc_json = ?4, updated_at = ?5, archived = ?6 WHERE id = ?7",
            params![latest.title, latest.icon, latest.color, doc_str, latest.updated_at, archived_int, entity_id],
        )?;

        if total_conflicts > 0 {
            let cur_dev = self.device_id().unwrap_or_default();
            let branches: Vec<EntityConflictBranch> = heads
                .iter()
                .map(|h| EntityConflictBranch {
                    op_id: h.op_id.clone(),
                    device_id: h.device_id.clone(),
                    is_current_device: !cur_dev.is_empty() && h.device_id == cur_dev,
                    created_at: h.created_at.clone(),
                    updated_at: h.updated_at.clone(),
                    title: h.title.clone(),
                    doc_json: h.doc_json.clone(),
                    plain_text: extract_doc_text(&h.doc_json),
                })
                .collect();

            let conflict = EntityConflict {
                entity_id: entity_id.to_string(),
                conflict_count: total_conflicts,
                base_op_id: base_op_owned.as_ref().map(|b| b.op_id.clone()),
                base_plain_text: extract_doc_text(&base_doc),
                merged_doc_json: merged_doc,
                branches,
            };
            let conflict_json = serde_json::to_string(&conflict)?;
            let now = Utc::now().to_rfc3339();
            self.conn.execute(
                "INSERT INTO entity_conflicts (entity_id, conflict_count, conflict_json, detected_at)
                 VALUES (?1, ?2, ?3, ?4)
                 ON CONFLICT(entity_id) DO UPDATE SET
                    conflict_count = excluded.conflict_count,
                    conflict_json = excluded.conflict_json,
                    detected_at = excluded.detected_at",
                params![entity_id, total_conflicts as i64, conflict_json, now],
            )?;
        } else {
            // Auto-merged cleanly with zero conflicting blocks!
            let _ = self.conn.execute(
                "DELETE FROM entity_conflicts WHERE entity_id = ?1",
                params![entity_id],
            );
        }

        Ok(())
    }

    /// Resolves an open multi-device sync conflict on an entity by writing a new merge-commit
    /// `UpsertEntity` op whose `parent_op_ids` supersede all conflicting heads across all devices.
    ///
    /// Supported `mode`:
    /// - `"branch"`: adopt the document (and optional title) from `branch_op_id`
    /// - `"keep_both"`: keep the merged document with `(⚡ Konflikt: …)` markers cleaned up
    /// - `"keep_current"`: accept the current document (or `custom_doc_json`) as resolved
    pub fn resolve_entity_conflict(
        &self,
        entity_id: &str,
        mode: &str,
        branch_op_id: Option<&str>,
        custom_doc_json: Option<JsonValue>,
    ) -> Result<Entity> {
        let current = self.get_entity(entity_id)?;
        let (target_doc, target_title) = match mode {
            "branch" => {
                let op_id = branch_op_id.ok_or_else(|| {
                    CoreError::InvalidInput("branch_op_id required for mode=branch".into())
                })?;
                let branch = self.fetch_upsert_op_by_id(op_id)?.ok_or_else(|| {
                    CoreError::NotFound(format!("Conflict branch not found: {op_id}"))
                })?;
                (branch.doc_json, Some(branch.title))
            }
            "keep_both" => {
                let source = custom_doc_json.unwrap_or(current.doc_json);
                (strip_conflict_markers_from_doc(&source), None)
            }
            _ => (custom_doc_json.unwrap_or(current.doc_json), None),
        };

        let updated = self.update_entity(UpdateEntityInput {
            id: entity_id.to_string(),
            title: target_title,
            icon: None,
            color: None,
            doc_json: Some(target_doc),
            archived: None,
        })?;

        let _ = self.conn.execute(
            "DELETE FROM entity_conflicts WHERE entity_id = ?1",
            params![entity_id],
        );

        Ok(updated)
    }

    pub fn delete_entity(&self, id: &str) -> Result<()> {
        // Ensure it exists (and isn't already trashed)
        let _ = self.get_entity(id)?;
        let now = Utc::now().to_rfc3339();
        self.conn.execute(
            "UPDATE entities SET deleted_at = ?2 WHERE id = ?1",
            params![id, now],
        )?;
        let _ = self.conn.execute(
            "DELETE FROM entity_conflicts WHERE entity_id = ?1",
            params![id],
        );
        self.append_local_op(SyncOpPayload::DeleteEntity {
            id: id.to_string(),
            deleted_at: now,
        })?;
        Ok(())
    }

    pub fn count_trashed_entities(&self) -> Result<usize> {
        let count: i64 = self.conn.query_row(
            "SELECT COUNT(*) FROM entities WHERE deleted_at IS NOT NULL",
            [],
            |r| r.get(0),
        )?;
        Ok(count.max(0) as usize)
    }

    pub fn list_trashed_entities(&self) -> Result<Vec<TrashedEntityItem>> {
        let _ = self.purge_expired_trash(TRASH_RETENTION_DAYS);
        let mut stmt = self.conn.prepare(
            "SELECT e.id, e.kind, e.title, e.icon, e.color, e.deleted_at, e.updated_at,
                    (SELECT COUNT(*) FROM facts f WHERE f.subject_id = e.id AND f.retracted_at IS NULL) as fact_count,
                    (SELECT COUNT(*) FROM attachments a WHERE a.entity_id = e.id AND a.deleted_at IS NULL) as att_count
             FROM entities e
             WHERE e.deleted_at IS NOT NULL
             ORDER BY e.deleted_at DESC",
        )?;
        let now = Utc::now();
        let raw_rows: Vec<(String, String, String, String, Option<String>, String, String, i64, i64)> =
            stmt.query_map([], |r| {
                Ok((
                    r.get(0)?,
                    r.get(1)?,
                    r.get(2)?,
                    r.get(3)?,
                    r.get(4)?,
                    r.get(5)?,
                    r.get(6)?,
                    r.get(7)?,
                    r.get(8)?,
                ))
            })?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        drop(stmt);

        let mut out = Vec::with_capacity(raw_rows.len());
        for (id, kind_str, title, icon, color, deleted_at, updated_at, fact_count, attachment_count) in raw_rows {
            let days_elapsed = DateTime::parse_from_rfc3339(&deleted_at)
                .map(|dt| (now - dt.with_timezone(&Utc)).num_days().max(0))
                .unwrap_or(0);
            let days_remaining = (TRASH_RETENTION_DAYS - days_elapsed).max(0);
            let types = self.get_types_for_entity(&id).unwrap_or_default();
            out.push(TrashedEntityItem {
                id,
                kind: EntityKind::from_str(&kind_str),
                title,
                icon,
                color,
                types,
                deleted_at,
                updated_at,
                fact_count,
                attachment_count,
                days_remaining,
            });
        }
        Ok(out)
    }

    pub fn restore_entity(&self, id: &str) -> Result<Entity> {
        let now = Utc::now().to_rfc3339();
        let changed = self.conn.execute(
            "UPDATE entities SET deleted_at = NULL, updated_at = ?2 WHERE id = ?1",
            params![id, now],
        )?;
        if changed == 0 {
            return Err(CoreError::NotFound(format!("Entity {id}")));
        }
        self.append_local_op(SyncOpPayload::RestoreEntity {
            id: id.to_string(),
            restored_at: now,
        })?;
        self.get_entity(id)
    }

    fn hard_delete_entity_rows(&self, id: &str) -> Result<usize> {
        self.conn.execute(
            "DELETE FROM entity_types WHERE entity_id = ?1 OR type_id = ?1",
            params![id],
        )?;
        self.conn.execute(
            "DELETE FROM predicate_default_types WHERE predicate_id = ?1 OR type_id = ?1",
            params![id],
        )?;
        self.conn.execute(
            "DELETE FROM predicate_target_types WHERE predicate_id = ?1 OR type_id = ?1",
            params![id],
        )?;
        self.conn.execute(
            "UPDATE predicate_defs SET default_for_type_id = NULL WHERE default_for_type_id = ?1",
            params![id],
        )?;
        self.conn.execute(
            "UPDATE predicate_defs SET target_type_id = NULL WHERE target_type_id = ?1",
            params![id],
        )?;
        self.conn.execute(
            "UPDATE facts SET value_entity_id = NULL WHERE value_entity_id = ?1",
            params![id],
        )?;
        self.conn.execute(
            "DELETE FROM predicate_defs WHERE predicate_id = ?1",
            params![id],
        )?;
        self.conn.execute(
            "DELETE FROM facts WHERE subject_id = ?1 OR predicate_id = ?1",
            params![id],
        )?;
        self.conn.execute(
            "DELETE FROM attachments WHERE entity_id = ?1",
            params![id],
        )?;
        let _ = self.conn.execute(
            "DELETE FROM entity_conflicts WHERE entity_id = ?1",
            params![id],
        );
        let removed = self
            .conn
            .execute("DELETE FROM entities WHERE id = ?1", params![id])?;
        Ok(removed)
    }

    pub fn purge_entity(&self, id: &str) -> Result<()> {
        let removed = self.hard_delete_entity_rows(id)?;
        if removed == 0 {
            return Err(CoreError::NotFound(format!("Entity {id}")));
        }
        let now = Utc::now().to_rfc3339();
        self.append_local_op(SyncOpPayload::PurgeEntity {
            id: id.to_string(),
            purged_at: now,
        })?;
        Ok(())
    }

    pub fn empty_trash(&self) -> Result<usize> {
        let mut stmt = self
            .conn
            .prepare("SELECT id FROM entities WHERE deleted_at IS NOT NULL")?;
        let ids: Vec<String> = stmt
            .query_map([], |r| r.get::<_, String>(0))?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        drop(stmt);
        let mut count = 0usize;
        for id in ids {
            if self.purge_entity(&id).is_ok() {
                count += 1;
            }
        }
        Ok(count)
    }

    pub fn purge_expired_trash(&self, retention_days: i64) -> Result<usize> {
        let cutoff = (Utc::now() - chrono::Duration::days(retention_days.max(1))).to_rfc3339();
        let mut stmt = self.conn.prepare(
            "SELECT id FROM entities WHERE deleted_at IS NOT NULL AND deleted_at < ?1",
        )?;
        let ids: Vec<String> = stmt
            .query_map(params![cutoff], |r| r.get::<_, String>(0))?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        drop(stmt);
        let mut count = 0usize;
        for id in ids {
            if self.hard_delete_entity_rows(&id).unwrap_or(0) > 0 {
                count += 1;
            }
        }
        Ok(count)
    }

    pub fn toggle_entity_type(&self, entity_id: &str, type_id: &str) -> Result<Vec<EntityRefBadge>> {
        let now = Utc::now().to_rfc3339();
        let exists: Option<i64> = self
            .conn
            .query_row(
                "SELECT 1 FROM entity_types WHERE entity_id = ?1 AND type_id = ?2",
                params![entity_id, type_id],
                |r| r.get(0),
            )
            .optional()?;
        let assigned = if exists.is_some() {
            self.conn.execute(
                "DELETE FROM entity_types WHERE entity_id = ?1 AND type_id = ?2",
                params![entity_id, type_id],
            )?;
            false
        } else {
            self.conn.execute(
                "INSERT INTO entity_types (entity_id, type_id, created_at) VALUES (?1, ?2, ?3)",
                params![entity_id, type_id, now],
            )?;
            true
        };
        self.append_local_op(SyncOpPayload::SetEntityType {
            entity_id: entity_id.to_string(),
            type_id: type_id.to_string(),
            assigned,
            changed_at: now,
        })?;
        self.touch_entity(entity_id)?;
        self.get_types_for_entity(entity_id)
    }

    pub fn create_predicate(&self, input: CreatePredicateInput) -> Result<PredicateDef> {
        let slug = input
            .slug
            .unwrap_or_else(|| slugify(&input.title))
            .to_lowercase();
        let entity = self.create_entity(CreateEntityInput {
            kind: EntityKind::Predicate,
            title: input.title,
            icon: input.icon.or_else(|| Some("⚡".into())),
            color: input.color,
            type_ids: None,
            doc_json: None,
        })?;

        let default_for_type_ids = normalize_id_list(
            input
                .default_for_type_ids
                .unwrap_or_else(|| input.default_for_type_id.into_iter().collect()),
        );
        let primary_default_type_id = default_for_type_ids.first().cloned();
        let target_type_ids = normalize_id_list(
            input
                .target_type_ids
                .unwrap_or_else(|| input.target_type_id.into_iter().collect()),
        );
        let primary_target_type_id = target_type_ids.first().cloned();
        let formula = match input.formula {
            None => None,
            Some(f) => {
                let trimmed = f.trim().to_string();
                if trimmed.is_empty() {
                    None
                } else {
                    validate_formula(&trimmed).map_err(CoreError::InvalidInput)?;
                    Some(trimmed)
                }
            }
        };

        let inverse_label = input
            .inverse_label
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        let cardinality = input
            .cardinality
            .map(|s| s.trim().to_lowercase())
            .filter(|s| s == "one" || s == "many");
        let show_as_tab = input.show_as_tab.unwrap_or(false);
        let show_as_tab_int = if show_as_tab { 1i64 } else { 0i64 };
        let hide_when_empty = input.hide_when_empty.unwrap_or(false);
        let hide_when_empty_int = if hide_when_empty { 1i64 } else { 0i64 };
        let options = normalize_select_options(input.options.unwrap_or_default());
        let options_json = encode_select_options_json(&options);

        self.conn.execute(
            "INSERT INTO predicate_defs (predicate_id, slug, value_type, temporal_mode, unit, default_for_type_id, target_type_id, formula, inverse_label, cardinality, show_as_tab, hide_when_empty, options_json)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)",
            params![
                entity.id,
                slug,
                input.value_type.as_str(),
                input.temporal_mode.as_str(),
                input.unit,
                primary_default_type_id,
                primary_target_type_id,
                formula,
                inverse_label,
                cardinality,
                show_as_tab_int,
                hide_when_empty_int,
                options_json
            ],
        )?;
        self.set_default_types_for_predicate(&entity.id, &default_for_type_ids)?;
        self.set_target_types_for_predicate(&entity.id, &target_type_ids)?;

        self.append_local_op(SyncOpPayload::UpsertPredicate {
            predicate_id: entity.id.clone(),
            slug,
            value_type: input.value_type,
            temporal_mode: input.temporal_mode,
            unit: input.unit,
            default_for_type_id: primary_default_type_id,
            default_for_type_ids: Some(default_for_type_ids),
            target_type_id: primary_target_type_id,
            target_type_ids: Some(target_type_ids),
            formula,
            inverse_label,
            cardinality,
            show_as_tab: Some(show_as_tab),
            hide_when_empty: Some(hide_when_empty),
            options: if options.is_empty() { None } else { Some(options) },
        })?;

        self.get_predicate(&entity.id)
    }

    pub fn update_predicate(&self, input: UpdatePredicateInput) -> Result<PredicateDef> {
        let current_entity = self.get_entity(&input.id)?;
        let current_pred = self.get_predicate(&input.id)?;

        let title = input
            .title
            .map(|t| t.trim().to_string())
            .filter(|t| !t.is_empty())
            .unwrap_or(current_entity.title);
        let icon = input
            .icon
            .map(|i| i.trim().to_string())
            .filter(|i| !i.is_empty())
            .unwrap_or(current_entity.icon);
        let color = input.color.or(current_entity.color);
        let archived = input.archived.unwrap_or(current_entity.archived);
        let slug = input
            .slug
            .map(|s| slugify(&s))
            .filter(|s| !s.is_empty())
            .unwrap_or(current_pred.slug);
        let value_type = input.value_type.unwrap_or(current_pred.value_type);
        let temporal_mode = input.temporal_mode.unwrap_or(current_pred.temporal_mode);
        let unit = match input.unit {
            None => current_pred.unit,
            Some(u) => {
                let trimmed = u.trim().to_string();
                if trimmed.is_empty() {
                    None
                } else {
                    Some(trimmed)
                }
            }
        };
        let default_for_type_ids = if let Some(ids) = input.default_for_type_ids {
            normalize_id_list(ids)
        } else if let Some(single) = input.default_for_type_id {
            let trimmed = single.trim().to_string();
            if trimmed.is_empty() {
                Vec::new()
            } else {
                vec![trimmed]
            }
        } else {
            current_pred.default_for_type_ids
        };
        let primary_default_type_id = default_for_type_ids.first().cloned();
        let target_type_ids = if let Some(ids) = input.target_type_ids {
            normalize_id_list(ids)
        } else if let Some(single) = input.target_type_id {
            let trimmed = single.trim().to_string();
            if trimmed.is_empty() {
                Vec::new()
            } else {
                vec![trimmed]
            }
        } else {
            current_pred.target_type_ids
        };
        let primary_target_type_id = target_type_ids.first().cloned();
        let formula = match input.formula {
            None => current_pred.formula,
            Some(f) => {
                let trimmed = f.trim().to_string();
                if trimmed.is_empty() {
                    None
                } else {
                    validate_formula(&trimmed).map_err(CoreError::InvalidInput)?;
                    Some(trimmed)
                }
            }
        };

        let inverse_label = match input.inverse_label {
            None => current_pred.inverse_label,
            Some(s) => {
                let trimmed = s.trim().to_string();
                if trimmed.is_empty() { None } else { Some(trimmed) }
            }
        };
        let cardinality = match input.cardinality {
            None => current_pred.cardinality,
            Some(s) => {
                let low = s.trim().to_lowercase();
                if low == "one" || low == "many" { Some(low) } else { None }
            }
        };
        let show_as_tab = input.show_as_tab.unwrap_or(current_pred.show_as_tab);
        let show_as_tab_int = if show_as_tab { 1i64 } else { 0i64 };
        let hide_when_empty = input.hide_when_empty.unwrap_or(current_pred.hide_when_empty);
        let hide_when_empty_int = if hide_when_empty { 1i64 } else { 0i64 };
        let options = match input.options {
            Some(opts) => normalize_select_options(opts),
            None => current_pred.options.clone(),
        };
        let options_json = encode_select_options_json(&options);

        let now = Utc::now().to_rfc3339();
        let archived_int = if archived { 1i64 } else { 0i64 };

        self.conn.execute(
            "UPDATE entities SET title = ?1, icon = ?2, color = ?3, updated_at = ?4, archived = ?5 WHERE id = ?6",
            params![title, icon, color, now, archived_int, input.id],
        )?;
        self.conn.execute(
            "UPDATE predicate_defs SET slug = ?1, value_type = ?2, temporal_mode = ?3, unit = ?4, default_for_type_id = ?5, target_type_id = ?6, formula = ?7, inverse_label = ?8, cardinality = ?9, show_as_tab = ?10, hide_when_empty = ?11, options_json = ?12 WHERE predicate_id = ?13",
            params![
                slug,
                value_type.as_str(),
                temporal_mode.as_str(),
                unit,
                primary_default_type_id,
                primary_target_type_id,
                formula,
                inverse_label,
                cardinality,
                show_as_tab_int,
                hide_when_empty_int,
                options_json,
                input.id
            ],
        )?;
        self.set_default_types_for_predicate(&input.id, &default_for_type_ids)?;
        self.set_target_types_for_predicate(&input.id, &target_type_ids)?;

        let updated_entity = self.get_entity(&input.id)?;
        let parent_op_ids = self.current_active_head_op_ids(&input.id)?;
        self.append_local_op(SyncOpPayload::UpsertEntity {
            id: updated_entity.id.clone(),
            kind: updated_entity.kind,
            title: updated_entity.title.clone(),
            icon: updated_entity.icon.clone(),
            color: updated_entity.color.clone(),
            doc_json: updated_entity.doc_json.clone(),
            created_at: updated_entity.created_at.clone(),
            updated_at: updated_entity.updated_at.clone(),
            archived: updated_entity.archived,
            parent_op_ids,
        })?;
        self.append_local_op(SyncOpPayload::UpsertPredicate {
            predicate_id: updated_entity.id.clone(),
            slug,
            value_type,
            temporal_mode,
            unit,
            default_for_type_id: primary_default_type_id,
            default_for_type_ids: Some(default_for_type_ids),
            target_type_id: primary_target_type_id,
            target_type_ids: Some(target_type_ids),
            formula,
            inverse_label,
            cardinality,
            show_as_tab: Some(show_as_tab),
            hide_when_empty: Some(hide_when_empty),
            options: Some(options),
        })?;

        self.get_predicate(&input.id)
    }

    pub fn record_fact(&self, input: RecordFactInput) -> Result<Fact> {
        let id = Uuid::now_v7().to_string();
        let now = Utc::now().to_rfc3339();
        let observed_at = input.observed_at.unwrap_or_else(|| now.clone());
        let meta_json = input.meta_json.unwrap_or_else(|| json!({}));
        let meta_str = serde_json::to_string(&meta_json)?;
        let value_bool_int = input.value_bool.map(|b| if b { 1i64 } else { 0i64 });

        // For Fixed (immutable/single-value) predicates, automatically soft-retract any previous
        // active fact on this subject+predicate so typo corrections always leave exactly one value.
        let mut supersedes_fact_id = input.supersedes_fact_id.clone();
        if let Ok(pred) = self.get_predicate(&input.predicate_id) {
            if pred
                .formula
                .as_deref()
                .map(str::trim)
                .is_some_and(|f| !f.is_empty())
            {
                return Err(CoreError::InvalidInput(format!(
                    "Die Eigenschaft „{}“ wird dynamisch per Formel berechnet und kann nicht manuell überschrieben werden.",
                    pred.title
                )));
            }
            if pred.temporal_mode == TemporalMode::Fixed {
                let mut prev_stmt = self.conn.prepare(
                    "SELECT id FROM facts
                     WHERE subject_id = ?1 AND predicate_id = ?2 AND retracted_at IS NULL
                     ORDER BY observed_at DESC, recorded_at DESC",
                )?;
                let prev_ids: Vec<String> = prev_stmt
                    .query_map(params![input.subject_id, input.predicate_id], |r| r.get(0))?
                    .collect::<std::result::Result<Vec<_>, _>>()?;
                drop(prev_stmt);

                if supersedes_fact_id.is_none() {
                    supersedes_fact_id = prev_ids.first().cloned();
                }
                for old_id in prev_ids {
                    self.retract_fact(&old_id)?;
                }
            }
        }

        // If explicitly superseding an existing active fact (e.g. inline edit or update_fact),
        // soft-retract the old fact so no duplicate remains active in history/summaries.
        if let Some(ref old_id) = supersedes_fact_id {
            let is_active: Option<i64> = self
                .conn
                .query_row(
                    "SELECT 1 FROM facts WHERE id = ?1 AND retracted_at IS NULL",
                    params![old_id],
                    |r| r.get(0),
                )
                .optional()?;
            if is_active.is_some() {
                self.retract_fact(old_id)?;
            }
        }

        self.conn.execute(
            "INSERT INTO facts (
                id, subject_id, predicate_id,
                value_number, value_text, value_bool, value_entity_id,
                observed_at, recorded_at, note, meta_json, retracted_at, supersedes_fact_id
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, NULL, ?12)",
            params![
                id,
                input.subject_id,
                input.predicate_id,
                input.value_number,
                input.value_text,
                value_bool_int,
                input.value_entity_id,
                observed_at,
                now,
                input.note,
                meta_str,
                supersedes_fact_id
            ],
        )?;

        let fact = self.get_fact(&id)?;
        self.append_local_op(SyncOpPayload::RecordFact {
            id: fact.id.clone(),
            subject_id: fact.subject_id.clone(),
            predicate_id: fact.predicate_id.clone(),
            value_number: fact.value_number,
            value_text: fact.value_text.clone(),
            value_bool: fact.value_bool,
            value_entity_id: fact.value_entity_id.clone(),
            observed_at: fact.observed_at.clone(),
            recorded_at: fact.recorded_at.clone(),
            note: fact.note.clone(),
            meta_json: fact.meta_json.clone(),
            supersedes_fact_id: fact.supersedes_fact_id.clone(),
        })?;

        self.touch_entity(&input.subject_id)?;
        if let Some(ref val_text) = fact.value_text {
            let _ = self.relocate_embedded_object_on_date_change(
                &input.subject_id,
                &input.predicate_id,
                val_text,
            );
        }
        Ok(fact)
    }

    pub fn update_fact(&self, input: UpdateFactInput) -> Result<Fact> {
        let existing = self.get_fact(&input.fact_id)?;
        let observed_at = input
            .observed_at
            .and_then(|s| {
                let t = s.trim().to_string();
                if t.is_empty() { None } else { Some(t) }
            })
            .unwrap_or_else(|| existing.observed_at.clone());
        let cleaned_note = input.note.and_then(|s| {
            let t = s.trim().to_string();
            if t.is_empty() { None } else { Some(t) }
        });
        let cleaned_text = input.value_text.and_then(|s| {
            let t = s.trim().to_string();
            if t.is_empty() { None } else { Some(t) }
        });
        let cleaned_entity = input.value_entity_id.and_then(|s| {
            let t = s.trim().to_string();
            if t.is_empty() { None } else { Some(t) }
        });
        self.record_fact(RecordFactInput {
            subject_id: existing.subject_id,
            predicate_id: existing.predicate_id,
            value_number: input.value_number,
            value_text: cleaned_text,
            value_bool: input.value_bool,
            value_entity_id: cleaned_entity,
            observed_at: Some(observed_at),
            note: cleaned_note,
            meta_json: Some(existing.meta_json),
            supersedes_fact_id: Some(existing.id),
        })
    }

    pub fn update_fact_note(&self, fact_id: &str, note: Option<String>) -> Result<Fact> {
        let now = Utc::now().to_rfc3339();
        let cleaned = note.and_then(|s| {
            let t = s.trim().to_string();
            if t.is_empty() { None } else { Some(t) }
        });
        self.conn.execute(
            "UPDATE facts SET note = ?1 WHERE id = ?2",
            params![cleaned, fact_id],
        )?;
        self.append_local_op(SyncOpPayload::UpdateFactNote {
            fact_id: fact_id.to_string(),
            note: cleaned,
            updated_at: now,
        })?;
        self.get_fact(fact_id)
    }

    pub fn retract_fact(&self, fact_id: &str) -> Result<()> {
        let now = Utc::now().to_rfc3339();
        let subject_id: Option<String> = self
            .conn
            .query_row(
                "SELECT subject_id FROM facts WHERE id = ?1",
                params![fact_id],
                |r| r.get(0),
            )
            .optional()?;
        self.conn.execute(
            "UPDATE facts SET retracted_at = ?1 WHERE id = ?2",
            params![now, fact_id],
        )?;
        self.append_local_op(SyncOpPayload::RetractFact {
            fact_id: fact_id.to_string(),
            retracted_at: now,
        })?;
        if let Some(sid) = subject_id {
            self.touch_entity(&sid)?;
        }
        Ok(())
    }

    pub fn get_entity(&self, id: &str) -> Result<Entity> {
        self.conn
            .query_row(
                "SELECT id, kind, title, icon, color, doc_json, created_at, updated_at, archived
                 FROM entities WHERE id = ?1 AND deleted_at IS NULL",
                params![id],
                |r| {
                    let doc_str: String = r.get(5)?;
                    let doc_json: JsonValue =
                        serde_json::from_str(&doc_str).unwrap_or_else(|_| json!({}));
                    Ok(Entity {
                        id: r.get(0)?,
                        kind: EntityKind::from_str(&r.get::<_, String>(1)?),
                        title: r.get(2)?,
                        icon: r.get(3)?,
                        color: r.get(4)?,
                        doc_json,
                        created_at: r.get(6)?,
                        updated_at: r.get(7)?,
                        archived: r.get::<_, i64>(8)? != 0,
                    })
                },
            )
            .optional()?
            .ok_or_else(|| CoreError::NotFound(format!("Entity {id}")))
    }

    pub fn get_predicate(&self, id: &str) -> Result<PredicateDef> {
        let mut pred = self
            .conn
            .query_row(
                "SELECT e.id, e.title, e.icon, e.color, p.slug, p.value_type, p.temporal_mode, p.unit, p.default_for_type_id, p.target_type_id, p.formula, p.inverse_label, p.cardinality, p.show_as_tab, p.hide_when_empty, p.options_json
                 FROM predicate_defs p
                 JOIN entities e ON e.id = p.predicate_id
                 WHERE p.predicate_id = ?1",
                params![id],
                |r| {
                    let options_raw: Option<String> = r.get(15)?;
                    Ok(PredicateDef {
                        id: r.get(0)?,
                        title: r.get(1)?,
                        icon: r.get(2)?,
                        color: r.get(3)?,
                        slug: r.get(4)?,
                        value_type: ValueType::from_str(&r.get::<_, String>(5)?),
                        temporal_mode: TemporalMode::from_str(&r.get::<_, String>(6)?),
                        unit: r.get(7)?,
                        default_for_type_id: r.get(8)?,
                        default_for_type_ids: Vec::new(),
                        target_type_id: r.get(9)?,
                        target_type_ids: Vec::new(),
                        formula: r.get(10)?,
                        inverse_label: r.get(11)?,
                        cardinality: r.get(12)?,
                        show_as_tab: r.get::<_, i64>(13).unwrap_or(0) != 0,
                        hide_when_empty: r.get::<_, i64>(14).unwrap_or(0) != 0,
                        options: parse_select_options_json(options_raw.as_deref()),
                    })
                },
            )
            .optional()?
            .ok_or_else(|| CoreError::NotFound(format!("Predicate {id}")))?;
        pred.default_for_type_ids = self.get_default_types_for_predicate(&pred.id)?;
        pred.default_for_type_id = pred.default_for_type_ids.first().cloned();
        pred.target_type_ids = self.get_target_types_for_predicate(&pred.id)?;
        pred.target_type_id = pred.target_type_ids.first().cloned();
        Ok(pred)
    }

    pub fn get_fact(&self, id: &str) -> Result<Fact> {
        self.conn
            .query_row(
                "SELECT id, subject_id, predicate_id, value_number, value_text, value_bool, value_entity_id,
                        observed_at, recorded_at, note, meta_json, retracted_at, supersedes_fact_id
                 FROM facts WHERE id = ?1",
                params![id],
                map_fact_row,
            )
            .optional()?
            .ok_or_else(|| CoreError::NotFound(format!("Fact {id}")))
    }

    pub fn get_entity_detail(&self, entity_id: &str) -> Result<EntityDetail> {
        let entity = self.get_entity(entity_id)?;
        let types = self.get_types_for_entity(entity_id)?;
        let type_ids: Vec<String> = types.iter().map(|t| t.id.clone()).collect();

        let all_predicates = self.list_predicates()?;
        let all_facts = self.list_active_facts_for_subject(entity_id)?;

        let mut facts_by_pred: BTreeMap<String, Vec<Fact>> = BTreeMap::new();
        for f in &all_facts {
            facts_by_pred
                .entry(f.predicate_id.clone())
                .or_default()
                .push(f.clone());
        }

        let today_date = Local::now().date_naive();
        let today_local = today_date.format("%Y-%m-%d").to_string();
        let now_rfc3339 = Utc::now().to_rfc3339();
        let mut properties = Vec::new();
        let mut formula_ctx = FormulaContext::new(today_date);
        let mut computed_candidates: Vec<(PredicateDef, bool, Vec<Fact>)> = Vec::new();

        for pred in &all_predicates {
            let is_computed = pred
                .formula
                .as_deref()
                .map(str::trim)
                .is_some_and(|f| !f.is_empty());
            let has_facts = facts_by_pred.contains_key(&pred.id);
            let is_default_for_type = pred
                .default_for_type_ids
                .iter()
                .any(|tid| type_ids.contains(tid));

            if is_computed {
                // Include if default for one of the entity's types, if legacy stored facts exist
                // (so converting an existing property to a formula never hides stored values),
                // or if it's the built-in Age predicate.
                let stored_facts = facts_by_pred.remove(&pred.id).unwrap_or_default();
                if is_default_for_type || !stored_facts.is_empty() || pred.id == AGE_PREDICATE_ID {
                    computed_candidates.push((pred.clone(), is_default_for_type, stored_facts));
                }
                continue;
            }

            if !has_facts && !is_default_for_type {
                continue;
            }
            let pred_facts = facts_by_pred.remove(&pred.id).unwrap_or_default();
            if let Some(latest) = pred_facts.first() {
                formula_ctx.insert(
                    &pred.slug,
                    FormulaPropInput {
                        value_number: latest.value_number,
                        value_text: latest.value_text.clone(),
                        value_bool: latest.value_bool,
                    },
                );
            }
            properties.push(build_property_summary(pred.clone(), pred_facts, &today_local));
        }

        // Evaluate dynamic / computed properties (up to 2 passes so formulas can chain)
        if !computed_candidates.is_empty() {
            let mut computed_facts: HashMap<String, Fact> = HashMap::new();
            for _pass in 0..2 {
                let mut changed = false;
                for (pred, _, _) in &computed_candidates {
                    if computed_facts.contains_key(&pred.id) {
                        continue;
                    }
                    let Some(formula) = pred.formula.as_deref().map(str::trim).filter(|f| !f.is_empty()) else {
                        continue;
                    };
                    if let Some(val) = evaluate_formula(formula, &formula_ctx) {
                        let (vnum, vtxt, vbool) = val.into_fact_columns(pred.value_type);
                        formula_ctx.insert(
                            &pred.slug,
                            FormulaPropInput {
                                value_number: vnum,
                                value_text: vtxt.clone(),
                                value_bool: vbool,
                            },
                        );
                        computed_facts.insert(
                            pred.id.clone(),
                            Fact {
                                id: format!("computed:{}", pred.id),
                                subject_id: entity_id.to_string(),
                                predicate_id: pred.id.clone(),
                                value_number: vnum,
                                value_text: vtxt,
                                value_bool: vbool,
                                value_entity_id: None,
                                observed_at: now_rfc3339.clone(),
                                recorded_at: now_rfc3339.clone(),
                                note: Some(format!("ƒx {formula}")),
                                meta_json: json!({ "computed": true, "formula": formula }),
                                retracted_at: None,
                                supersedes_fact_id: None,
                            },
                        );
                        changed = true;
                    }
                }
                if !changed {
                    break;
                }
            }

            for (pred, is_default_for_type, stored_facts) in computed_candidates {
                if let Some(synth) = computed_facts.remove(&pred.id) {
                    properties.push(PropertySummary {
                        predicate: pred,
                        latest_fact: Some(synth),
                        previous_fact: None,
                        delta: None,
                        delta_pct: None,
                        today_sum: None,
                        min_value: None,
                        max_value: None,
                        avg_value: None,
                        total_count: 1,
                        sparkline: Vec::new(),
                        daily_buckets: Vec::new(),
                        recent_facts: Vec::new(),
                    });
                } else if !stored_facts.is_empty() {
                    // Fallback to stored legacy facts when formula source property is missing
                    properties.push(build_property_summary(pred, stored_facts, &today_local));
                } else if is_default_for_type {
                    properties.push(PropertySummary {
                        predicate: pred,
                        latest_fact: None,
                        previous_fact: None,
                        delta: None,
                        delta_pct: None,
                        today_sum: None,
                        min_value: None,
                        max_value: None,
                        avg_value: None,
                        total_count: 0,
                        sparkline: Vec::new(),
                        daily_buckets: Vec::new(),
                        recent_facts: Vec::new(),
                    });
                }
            }
        }

        // Order: timeseries first, then cumulative, then fixed, then snapshot, then event
        properties.sort_by_key(|p| match p.predicate.temporal_mode {
            TemporalMode::Timeseries => 0,
            TemporalMode::Cumulative => 1,
            TemporalMode::Fixed => 2,
            TemporalMode::Snapshot => 3,
            TemporalMode::Event => 4,
        });

        let recent_events = self.list_timeline_for_subject(entity_id, 40)?;
        let outgoing_links = self.outgoing_links_for_entity(&entity)?;
        let backlinks = self.backlinks_for_entity(&entity)?;
        let attachments = self.list_attachments_for_entity(entity_id)?;
        let conflict = self.get_entity_conflict(entity_id)?;

        Ok(EntityDetail {
            entity,
            types,
            properties,
            recent_events,
            backlinks,
            outgoing_links,
            attachments,
            conflict,
        })
    }

    pub fn list_timeline(&self, limit: usize) -> Result<Vec<TimelineEntry>> {
        self.list_timeline_filtered(TimelineFilter {
            limit: Some(limit),
            ..Default::default()
        })
    }

    pub fn list_timeline_filtered(&self, filter: TimelineFilter) -> Result<Vec<TimelineEntry>> {
        let mut clauses: Vec<String> = vec!["f.retracted_at IS NULL".into()];
        let mut bind_values: Vec<rusqlite::types::Value> = Vec::new();

        if let Some(eid) = filter.entity_id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            clauses.push(format!("f.subject_id = ?{}", bind_values.len() + 1));
            bind_values.push(rusqlite::types::Value::Text(eid.to_string()));
        }
        if let Some(pid) = filter
            .predicate_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            clauses.push(format!("f.predicate_id = ?{}", bind_values.len() + 1));
            bind_values.push(rusqlite::types::Value::Text(pid.to_string()));
        }
        if let Some(from) = filter.from.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            let from_bound = if from.len() == 10 {
                format!("{from}T00:00:00Z")
            } else {
                from.to_string()
            };
            clauses.push(format!("f.observed_at >= ?{}", bind_values.len() + 1));
            bind_values.push(rusqlite::types::Value::Text(from_bound));
        }
        if let Some(to) = filter.to.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            let to_bound = if to.len() == 10 {
                format!("{to}T23:59:59.999Z")
            } else {
                to.to_string()
            };
            clauses.push(format!("f.observed_at <= ?{}", bind_values.len() + 1));
            bind_values.push(rusqlite::types::Value::Text(to_bound));
        }

        let query_tokens: Vec<String> = filter
            .query
            .as_deref()
            .unwrap_or("")
            .split_whitespace()
            .map(|t| t.to_lowercase())
            .filter(|t| !t.is_empty())
            .collect();

        let requested_limit = filter.limit.unwrap_or(120).clamp(1, 100_000);
        let sql_limit = if query_tokens.is_empty() {
            requested_limit
        } else {
            (requested_limit * 5).min(5000)
        };

        let sql = format!(
            "SELECT f.id, f.subject_id, f.predicate_id, f.value_number, f.value_text, f.value_bool, f.value_entity_id,
                    f.observed_at, f.recorded_at, f.note, f.meta_json, f.retracted_at, f.supersedes_fact_id
             FROM facts f
             JOIN entities s ON s.id = f.subject_id
             WHERE s.archived = 0 AND s.deleted_at IS NULL AND {}
             ORDER BY f.observed_at DESC, f.recorded_at DESC
             LIMIT ?{}",
            clauses.join(" AND "),
            bind_values.len() + 1
        );
        bind_values.push(rusqlite::types::Value::Integer(sql_limit as i64));

        let mut stmt = self.conn.prepare(&sql)?;
        let facts = stmt
            .query_map(rusqlite::params_from_iter(bind_values.iter()), map_fact_row)?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        let mut entries = self.enrich_timeline(facts)?;

        if !query_tokens.is_empty() {
            entries.retain(|e| {
                let mut hay = String::new();
                hay.push_str(&e.subject.title);
                hay.push(' ');
                hay.push_str(&e.predicate.title);
                hay.push(' ');
                hay.push_str(&e.predicate.slug);
                if let Some(n) = e.fact.value_number {
                    hay.push(' ');
                    hay.push_str(&n.to_string());
                }
                if let Some(ref t) = e.fact.value_text {
                    hay.push(' ');
                    hay.push_str(t);
                }
                if let Some(ref n) = e.fact.note {
                    hay.push(' ');
                    hay.push_str(n);
                }
                if let Some(ref ve) = e.value_entity {
                    hay.push(' ');
                    hay.push_str(&ve.title);
                }
                let lower = hay.to_lowercase();
                query_tokens.iter().all(|tok| lower.contains(tok))
            });
            entries.truncate(requested_limit);
        }

        Ok(entries)
    }

    pub fn search_workspace(&self, query: &str, limit: usize) -> Result<Vec<SearchHit>> {
        self.search_workspace_filtered(query, limit, None)
    }

    pub fn search_workspace_filtered(
        &self,
        query: &str,
        limit: usize,
        type_id: Option<&str>,
    ) -> Result<Vec<SearchHit>> {
        let query_lower = query.trim().to_lowercase();
        let tokens: Vec<String> = query_lower
            .split_whitespace()
            .map(str::to_string)
            .filter(|t| !t.is_empty())
            .collect();
        if tokens.is_empty() {
            return Ok(Vec::new());
        }
        let max_hits = limit.clamp(1, 200);
        let first_tok = tokens[0].as_str();
        let type_filter = type_id.map(str::trim).filter(|s| !s.is_empty());

        let allowed_entity_ids: Option<HashSet<String>> = if let Some(tid) = type_filter {
            let mut stmt = self
                .conn
                .prepare("SELECT entity_id FROM entity_types WHERE type_id = ?1")?;
            let ids = stmt
                .query_map([tid], |r| r.get::<_, String>(0))?
                .collect::<std::result::Result<HashSet<_>, _>>()?;
            Some(ids)
        } else {
            None
        };

        let mut entity_hits: Vec<(u8, SearchHit)> = Vec::new();
        let mut fact_hits: Vec<SearchHit> = Vec::new();
        let mut attachment_hits: Vec<SearchHit> = Vec::new();
        let mut matched_entity_ids: HashSet<String> = HashSet::new();

        // 1. Entities & TipTap documents
        let mut ent_stmt = self.conn.prepare(
            "SELECT id, title, icon, doc_json, updated_at
             FROM entities
             WHERE kind = 'object' AND archived = 0 AND deleted_at IS NULL
             ORDER BY updated_at DESC",
        )?;
        let ent_rows = ent_stmt
            .query_map([], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, String>(4)?,
                ))
            })?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        drop(ent_stmt);

        for (id, title, icon, doc_str, updated_at) in ent_rows {
            if let Some(ref allowed) = allowed_entity_ids {
                if !allowed.contains(&id) {
                    continue;
                }
            }
            let title_lower = title.to_lowercase();
            let doc_json: JsonValue = serde_json::from_str(&doc_str).unwrap_or_else(|_| json!({}));
            let doc_text = extract_doc_text(&doc_json);
            let combined = format!("{title_lower} {}", doc_text.to_lowercase());
            if tokens.iter().all(|tok| combined.contains(tok)) {
                let rank = if title_lower.trim() == query_lower {
                    0
                } else if title_lower.starts_with(&query_lower) {
                    1
                } else if tokens.iter().all(|tok| title_lower.contains(tok)) {
                    2
                } else {
                    3
                };
                let snippet = if doc_text.is_empty() {
                    "Objekt".into()
                } else {
                    build_snippet(&doc_text, first_tok, 130)
                };
                matched_entity_ids.insert(id.clone());
                entity_hits.push((
                    rank,
                    SearchHit {
                        kind: SearchHitKind::Entity,
                        entity_id: id,
                        entity_title: title,
                        entity_icon: icon,
                        fact_id: None,
                        predicate_title: None,
                        predicate_icon: None,
                        snippet,
                        timestamp: updated_at,
                    },
                ));
            }
        }

        // 2. Active Facts — include all facts matching the query (via subject title, predicate,
        //    value, or note) since the UI displays Facts in their own dedicated tab.
        //    Additionally, if a fact matches via its own content and the parent entity was not
        //    already found via title/note, surface the parent entity once in the Objects tab.
        let fact_scan_limit = if allowed_entity_ids.is_some() {
            (max_hits * 4).min(500)
        } else {
            max_hits
        };
        let facts = self.list_timeline_filtered(TimelineFilter {
            query: Some(query.to_string()),
            limit: Some(fact_scan_limit),
            ..Default::default()
        })?;
        for entry in facts {
            if let Some(ref allowed) = allowed_entity_ids {
                if !allowed.contains(&entry.subject.id) {
                    continue;
                }
            }
            let val_part = if let Some(ref ve) = entry.value_entity {
                format!("{} {}", ve.icon, ve.title)
            } else if let Some(n) = entry.fact.value_number {
                match &entry.predicate.unit {
                    Some(u) => format!("{n} {u}"),
                    None => n.to_string(),
                }
            } else if let Some(b) = entry.fact.value_bool {
                if b { "Ja".into() } else { "Nein".into() }
            } else {
                entry.fact.value_text.clone().unwrap_or_default()
            };
            let full_text = match &entry.fact.note {
                Some(n) if !n.trim().is_empty() => format!("{val_part} — {n}"),
                _ => val_part,
            };
            let fact_own_haystack =
                format!("{} {full_text}", entry.predicate.title).to_lowercase();
            let snippet = build_snippet(&full_text, first_tok, 130);

            if tokens.iter().any(|tok| fact_own_haystack.contains(tok))
                && matched_entity_ids.insert(entry.subject.id.clone())
            {
                entity_hits.push((
                    4,
                    SearchHit {
                        kind: SearchHitKind::Entity,
                        entity_id: entry.subject.id.clone(),
                        entity_title: entry.subject.title.clone(),
                        entity_icon: entry.subject.icon.clone(),
                        fact_id: None,
                        predicate_title: None,
                        predicate_icon: None,
                        snippet: format!(
                            "{} {}: {}",
                            entry.predicate.icon, entry.predicate.title, snippet
                        ),
                        timestamp: entry.fact.observed_at.clone(),
                    },
                ));
            }

            if fact_hits.len() < max_hits {
                fact_hits.push(SearchHit {
                    kind: SearchHitKind::Fact,
                    entity_id: entry.subject.id,
                    entity_title: entry.subject.title,
                    entity_icon: entry.subject.icon,
                    fact_id: Some(entry.fact.id),
                    predicate_title: Some(entry.predicate.title),
                    predicate_icon: Some(entry.predicate.icon),
                    snippet,
                    timestamp: entry.fact.observed_at,
                });
            }
        }

        // 3. Active Attachments — include all attachments matching via entity title, filename,
        //    MIME type, note, or extracted PDF/OCR full text.
        let mut att_stmt = self.conn.prepare(
            "SELECT a.id, a.entity_id, e.title, e.icon, a.filename, a.mime_type, a.note, a.extracted_text, a.created_at
             FROM attachments a
             JOIN entities e ON e.id = a.entity_id
             WHERE a.deleted_at IS NULL AND e.archived = 0 AND e.deleted_at IS NULL
             ORDER BY a.created_at DESC",
        )?;
        let att_rows = att_stmt
            .query_map([], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, String>(4)?,
                    r.get::<_, String>(5)?,
                    r.get::<_, Option<String>>(6)?,
                    r.get::<_, Option<String>>(7)?,
                    r.get::<_, String>(8)?,
                ))
            })?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        drop(att_stmt);

        for (_att_id, eid, etitle, eicon, filename, mime, note, extracted_text, created_at) in att_rows {
            if let Some(ref allowed) = allowed_entity_ids {
                if !allowed.contains(&eid) {
                    continue;
                }
            }
            let extracted_str = extracted_text.as_deref().unwrap_or("");
            let att_own = format!(
                "{filename} {mime} {} {extracted_str}",
                note.as_deref().unwrap_or("")
            )
            .to_lowercase();
            let combined = format!("{etitle} {att_own}").to_lowercase();
            if tokens.iter().all(|tok| combined.contains(tok)) {
                let extracted_lower = extracted_str.to_lowercase();
                let desc = if !extracted_str.is_empty()
                    && tokens.iter().any(|tok| extracted_lower.contains(tok))
                {
                    format!("{filename} — {}", build_snippet(extracted_str, first_tok, 140))
                } else {
                    match note {
                        Some(ref n) if !n.trim().is_empty() => format!("{filename} — {n}"),
                        _ => format!("{filename} ({mime})"),
                    }
                };
                if attachment_hits.len() < max_hits {
                    attachment_hits.push(SearchHit {
                        kind: SearchHitKind::Attachment,
                        entity_id: eid,
                        entity_title: etitle,
                        entity_icon: eicon,
                        fact_id: None,
                        predicate_title: Some("Anhang".into()),
                        predicate_icon: Some("📎".into()),
                        snippet: build_snippet(&desc, first_tok, 160),
                        timestamp: created_at,
                    });
                }
            }
        }

        entity_hits.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| b.1.timestamp.cmp(&a.1.timestamp)));
        let mut out: Vec<SearchHit> = entity_hits
            .into_iter()
            .take(max_hits)
            .map(|(_, h)| h)
            .collect();
        out.extend(fact_hits);
        out.extend(attachment_hits);
        Ok(out)
    }

    fn outgoing_links_for_entity(&self, entity: &Entity) -> Result<Vec<EntityRefBadge>> {
        let doc_text = extract_doc_text(&entity.doc_json);
        let raw_targets = extract_wiki_links(&doc_text);
        let mention_ids = extract_doc_mention_ids(&entity.doc_json);
        let mut seen = HashSet::new();
        let mut badges = Vec::new();

        // 1. UUID-based @-mentions in document
        for mid in mention_ids {
            if mid != entity.id && seen.insert(mid.clone()) {
                if let Ok(ent) = self.get_entity(&mid) {
                    if !ent.archived {
                        badges.push(EntityRefBadge {
                            id: ent.id,
                            title: ent.title,
                            icon: ent.icon,
                            color: ent.color,
                        });
                    }
                }
            }
        }

        // 2. Legacy [[Title]] wiki-links in document
        if !raw_targets.is_empty() {
            let mut stmt = self.conn.prepare(
                "SELECT id, title, icon, color FROM entities WHERE kind = 'object' AND archived = 0 AND deleted_at IS NULL",
            )?;
            let all_objects: Vec<EntityRefBadge> = stmt
                .query_map([], |r| {
                    Ok(EntityRefBadge {
                        id: r.get(0)?,
                        title: r.get(1)?,
                        icon: r.get(2)?,
                        color: r.get(3)?,
                    })
                })?
                .collect::<std::result::Result<Vec<_>, _>>()?;

            for target in raw_targets {
                let target_lower = target.to_lowercase();
                if let Some(found) = all_objects
                    .iter()
                    .find(|o| o.id != entity.id && o.title.to_lowercase() == target_lower)
                {
                    if seen.insert(found.id.clone()) {
                        badges.push(found.clone());
                    }
                }
            }
        }

        // Also include outgoing entity_ref facts on this entity
        let mut f_stmt = self.conn.prepare(
            "SELECT DISTINCT f.value_entity_id
             FROM facts f
             JOIN entities target ON target.id = f.value_entity_id
             WHERE f.subject_id = ?1 AND f.value_entity_id IS NOT NULL AND f.retracted_at IS NULL AND target.archived = 0 AND target.deleted_at IS NULL",
        )?;
        let ref_ids: Vec<String> = f_stmt
            .query_map(params![entity.id], |r| r.get(0))?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        for rid in ref_ids {
            if rid != entity.id && seen.insert(rid.clone()) {
                if let Ok(badge) = self.get_entity_badge(&rid) {
                    badges.push(badge);
                }
            }
        }

        Ok(badges)
    }

    fn backlinks_for_entity(&self, target: &Entity) -> Result<Vec<BacklinkItem>> {
        let mut backlinks = Vec::new();
        let target_lower = target.title.trim().to_lowercase();

        // 1. @-mention nodes & [[Title]] wiki-links in other entities' rich documents
        {
            let mut stmt = self.conn.prepare(
                "SELECT id, title, icon, color, doc_json, updated_at
                 FROM entities
                 WHERE kind = 'object' AND archived = 0 AND deleted_at IS NULL AND id != ?1
                 ORDER BY updated_at DESC",
            )?;
            let rows = stmt
                .query_map(params![target.id], |r| {
                    Ok((
                        EntityRefBadge {
                            id: r.get(0)?,
                            title: r.get(1)?,
                            icon: r.get(2)?,
                            color: r.get(3)?,
                        },
                        r.get::<_, String>(4)?,
                        r.get::<_, String>(5)?,
                    ))
                })?
                .collect::<std::result::Result<Vec<_>, _>>()?;
            drop(stmt);

            for (source_badge, doc_str, updated_at) in rows {
                let doc_json: JsonValue =
                    serde_json::from_str(&doc_str).unwrap_or_else(|_| json!({}));
                let plain = extract_doc_text(&doc_json);
                let mention_ids = extract_doc_mention_ids(&doc_json);
                let has_id_mention = mention_ids.iter().any(|id| id == &target.id);
                let has_wiki_link = !target_lower.is_empty()
                    && extract_wiki_links(&plain)
                        .iter()
                        .any(|l| l.to_lowercase() == target_lower);
                if has_id_mention || has_wiki_link {
                    let needle = if has_id_mention {
                        format!("@{}", target.title)
                    } else {
                        format!("[[{}]]", target.title)
                    };
                    let snippet = build_snippet(&plain, &needle, 140);
                    backlinks.push(BacklinkItem {
                        source_entity: source_badge,
                        source_kind: BacklinkSourceKind::Doc,
                        fact_id: None,
                        predicate: None,
                        snippet,
                        timestamp: updated_at,
                    });
                }
            }
        }

        // 2. Structured Fact references (facts where value_entity_id == target.id)
        let mut f_stmt = self.conn.prepare(
            "SELECT f.id, f.subject_id, f.predicate_id, f.value_number, f.value_text, f.value_bool, f.value_entity_id,
                    f.observed_at, f.recorded_at, f.note, f.meta_json, f.retracted_at, f.supersedes_fact_id
             FROM facts f
             JOIN entities s ON s.id = f.subject_id
             WHERE f.value_entity_id = ?1 AND f.retracted_at IS NULL AND s.archived = 0 AND s.deleted_at IS NULL
             ORDER BY f.observed_at DESC
             LIMIT 50",
        )?;
        let facts = f_stmt
            .query_map(params![target.id], map_fact_row)?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        drop(f_stmt);

        for fact in facts {
            if let (Ok(source_entity), Ok(predicate)) = (
                self.get_entity_badge(&fact.subject_id),
                self.get_predicate(&fact.predicate_id),
            ) {
                let snippet = fact
                    .note
                    .clone()
                    .filter(|n| !n.trim().is_empty())
                    .unwrap_or_else(|| format!("Verknüpft über „{}“", predicate.title));
                backlinks.push(BacklinkItem {
                    source_entity,
                    source_kind: BacklinkSourceKind::Fact,
                    fact_id: Some(fact.id),
                    predicate: Some(predicate),
                    snippet,
                    timestamp: fact.observed_at,
                });
            }
        }

        backlinks.sort_by(|a, b| b.timestamp.cmp(&a.timestamp));
        Ok(backlinks)
    }

    // ==================== Attachments ====================

    pub fn add_attachment(&self, input: AddAttachmentInput) -> Result<AttachmentMeta> {
        let _ = self.get_entity(&input.entity_id)?;
        let filename = input.filename.trim().to_string();
        if filename.is_empty() {
            return Err(CoreError::InvalidInput("Dateiname fehlt".into()));
        }
        let mime_type = if input.mime_type.trim().is_empty() {
            "application/octet-stream".to_string()
        } else {
            input.mime_type.trim().to_string()
        };
        let bytes = base64_decode(&input.data_base64)
            .map_err(|e| CoreError::InvalidInput(format!("Ungültige Dateidaten: {e}")))?;
        if bytes.is_empty() {
            return Err(CoreError::InvalidInput("Datei ist leer".into()));
        }
        if bytes.len() > MAX_ATTACHMENT_BYTES {
            return Err(CoreError::InvalidInput(format!(
                "Datei zu groß (max. {} MB)",
                MAX_ATTACHMENT_BYTES / (1024 * 1024)
            )));
        }

        let id = Uuid::now_v7().to_string();
        let now = Utc::now().to_rfc3339();
        let size_bytes = bytes.len() as i64;
        let sha256 = sha256_hex(&bytes);
        let note = input.note.and_then(|s| {
            let t = s.trim().to_string();
            if t.is_empty() { None } else { Some(t) }
        });
        let extracted_text = crate::pdf_text::extract_attachment_text(&filename, &mime_type, &bytes);

        self.conn.execute(
            "INSERT INTO attachments (id, entity_id, fact_id, filename, mime_type, size_bytes, sha256, data_blob, note, extracted_text, created_at, deleted_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, NULL)",
            params![
                id,
                input.entity_id,
                input.fact_id,
                filename,
                mime_type,
                size_bytes,
                sha256,
                bytes,
                note,
                extracted_text,
                now
            ],
        )?;

        self.append_local_op(SyncOpPayload::AddAttachment {
            id: id.clone(),
            entity_id: input.entity_id.clone(),
            fact_id: input.fact_id.clone(),
            filename: filename.clone(),
            mime_type: mime_type.clone(),
            size_bytes,
            sha256: sha256.clone(),
            data_base64: base64_encode(&bytes),
            note: note.clone(),
            extracted_text: extracted_text.clone(),
            created_at: now.clone(),
        })?;
        self.touch_entity(&input.entity_id)?;

        Ok(AttachmentMeta {
            id,
            entity_id: input.entity_id,
            fact_id: input.fact_id,
            filename,
            mime_type,
            size_bytes,
            sha256,
            note,
            extracted_text,
            created_at: now,
        })
    }

    pub fn update_attachment_text(
        &self,
        id: &str,
        extracted_text: Option<String>,
    ) -> Result<AttachmentMeta> {
        let cleaned = extracted_text.and_then(|s| {
            let t = s.trim().to_string();
            if t.is_empty() { None } else { Some(t) }
        });
        let now = Utc::now().to_rfc3339();
        let changed = self.conn.execute(
            "UPDATE attachments SET extracted_text = ?1 WHERE id = ?2 AND deleted_at IS NULL",
            params![cleaned, id],
        )?;
        if changed == 0 {
            return Err(CoreError::NotFound(format!("Attachment {id}")));
        }
        self.append_local_op(SyncOpPayload::UpdateAttachmentText {
            id: id.to_string(),
            extracted_text: cleaned,
            updated_at: now,
        })?;
        let meta = self.conn.query_row(
            "SELECT id, entity_id, fact_id, filename, mime_type, size_bytes, sha256, note, extracted_text, created_at
             FROM attachments
             WHERE id = ?1 AND deleted_at IS NULL",
            params![id],
            map_attachment_meta_row,
        )?;
        self.touch_entity(&meta.entity_id)?;
        Ok(meta)
    }

    pub fn list_attachments_for_entity(&self, entity_id: &str) -> Result<Vec<AttachmentMeta>> {
        let mut stmt = self.conn.prepare(
            "SELECT id, entity_id, fact_id, filename, mime_type, size_bytes, sha256, note, extracted_text, created_at
             FROM attachments
             WHERE entity_id = ?1 AND deleted_at IS NULL
             ORDER BY created_at DESC",
        )?;
        let rows = stmt
            .query_map(params![entity_id], map_attachment_meta_row)?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        Ok(rows)
    }

    pub fn list_all_attachments_meta(&self) -> Result<Vec<AttachmentMeta>> {
        let mut stmt = self.conn.prepare(
            "SELECT a.id, a.entity_id, a.fact_id, a.filename, a.mime_type, a.size_bytes, a.sha256, a.note, a.extracted_text, a.created_at
             FROM attachments a
             JOIN entities e ON e.id = a.entity_id
             WHERE a.deleted_at IS NULL AND e.deleted_at IS NULL
             ORDER BY a.created_at DESC",
        )?;
        let rows = stmt
            .query_map([], map_attachment_meta_row)?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        Ok(rows)
    }

    pub fn get_attachment_bytes(&self, id: &str) -> Result<(AttachmentMeta, Vec<u8>)> {
        self.conn
            .query_row(
                "SELECT id, entity_id, fact_id, filename, mime_type, size_bytes, sha256, note, extracted_text, created_at, data_blob
                 FROM attachments
                 WHERE id = ?1 AND deleted_at IS NULL",
                params![id],
                |r| {
                    let meta = map_attachment_meta_row(r)?;
                    let blob: Vec<u8> = r.get(10)?;
                    Ok((meta, blob))
                },
            )
            .optional()?
            .ok_or_else(|| CoreError::NotFound(format!("Attachment {id}")))
    }

    pub fn get_attachment_data(&self, id: &str) -> Result<AttachmentData> {
        let (meta, bytes) = self.get_attachment_bytes(id)?;
        Ok(AttachmentData {
            meta,
            data_base64: base64_encode(&bytes),
        })
    }

    pub fn delete_attachment(&self, id: &str) -> Result<()> {
        let entity_id: Option<String> = self
            .conn
            .query_row(
                "SELECT entity_id FROM attachments WHERE id = ?1",
                params![id],
                |r| r.get(0),
            )
            .optional()?;
        if entity_id.is_none() {
            return Err(CoreError::NotFound(format!("Attachment {id}")));
        }
        let now = Utc::now().to_rfc3339();
        self.conn.execute(
            "UPDATE attachments SET deleted_at = ?1 WHERE id = ?2",
            params![now, id],
        )?;
        self.append_local_op(SyncOpPayload::DeleteAttachment {
            id: id.to_string(),
            deleted_at: now,
        })?;
        if let Some(eid) = entity_id {
            self.touch_entity(&eid)?;
        }
        Ok(())
    }

    pub fn list_timeline_for_subject(&self, subject_id: &str, limit: usize) -> Result<Vec<TimelineEntry>> {
        let mut stmt = self.conn.prepare(
            "SELECT f.id, f.subject_id, f.predicate_id, f.value_number, f.value_text, f.value_bool, f.value_entity_id,
                    f.observed_at, f.recorded_at, f.note, f.meta_json, f.retracted_at, f.supersedes_fact_id
             FROM facts f
             WHERE f.subject_id = ?1 AND f.retracted_at IS NULL
             ORDER BY f.observed_at DESC, f.recorded_at DESC
             LIMIT ?2",
        )?;
        let facts = stmt
            .query_map(params![subject_id, limit as i64], map_fact_row)?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        self.enrich_timeline(facts)
    }

    pub fn preview_quick_capture(&self, raw: &str) -> Result<QuickCapturePreview> {
        let entities = self.list_entities(Some(EntityKind::Object))?;
        let predicates = self.list_predicates()?;
        Ok(parse_quick_capture(raw, &entities, &predicates))
    }

    pub fn commit_quick_capture(&self, raw: &str) -> Result<TimelineEntry> {
        let preview = self.preview_quick_capture(raw)?;
        if !preview.ready {
            return Err(CoreError::InvalidInput(preview.hint));
        }
        let subject = preview
            .subject
            .ok_or_else(|| CoreError::InvalidInput("Subjekt fehlt".into()))?;
        let predicate = preview
            .predicate
            .ok_or_else(|| CoreError::InvalidInput("Eigenschaft fehlt".into()))?;

        let value_bool = if predicate.value_type == ValueType::Boolean {
            preview.value_text.as_deref().map(|t| {
                matches!(t.to_lowercase().as_str(), "ja" | "true" | "1" | "yes" | "ok")
            })
        } else {
            None
        };

        let fact = self.record_fact(RecordFactInput {
            subject_id: subject.id.clone(),
            predicate_id: predicate.id.clone(),
            value_number: preview.value_number,
            value_text: if predicate.value_type == ValueType::Boolean {
                None
            } else {
                preview.value_text
            },
            value_bool,
            value_entity_id: None,
            observed_at: Some(preview.observed_at),
            note: preview.note,
            meta_json: None,
            supersedes_fact_id: None,
        })?;

        let mut entries = self.enrich_timeline(vec![fact])?;
        Ok(entries.remove(0))
    }

    fn enrich_timeline(&self, facts: Vec<Fact>) -> Result<Vec<TimelineEntry>> {
        let mut out = Vec::with_capacity(facts.len());
        for fact in facts {
            let subject = self.get_entity_badge(&fact.subject_id)?;
            let predicate = self.get_predicate(&fact.predicate_id)?;
            let value_entity = match &fact.value_entity_id {
                Some(eid) => self.get_entity_badge(eid).ok(),
                None => None,
            };
            out.push(TimelineEntry {
                fact,
                subject,
                predicate,
                value_entity,
            });
        }
        Ok(out)
    }

    fn get_entity_badge(&self, id: &str) -> Result<EntityRefBadge> {
        self.conn
            .query_row(
                "SELECT id, title, icon, color FROM entities WHERE id = ?1",
                params![id],
                |r| {
                    Ok(EntityRefBadge {
                        id: r.get(0)?,
                        title: r.get(1)?,
                        icon: r.get(2)?,
                        color: r.get(3)?,
                    })
                },
            )
            .optional()?
            .ok_or_else(|| CoreError::NotFound(format!("Entity badge {id}")))
    }

    fn get_types_for_entity(&self, entity_id: &str) -> Result<Vec<EntityRefBadge>> {
        let mut stmt = self.conn.prepare(
            "SELECT t.id, t.title, t.icon, t.color
             FROM entity_types et
             JOIN entities t ON t.id = et.type_id
             WHERE et.entity_id = ?1 AND t.archived = 0 AND t.deleted_at IS NULL
             ORDER BY t.title ASC",
        )?;
        let rows = stmt
            .query_map(params![entity_id], |r| {
                Ok(EntityRefBadge {
                    id: r.get(0)?,
                    title: r.get(1)?,
                    icon: r.get(2)?,
                    color: r.get(3)?,
                })
            })?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        Ok(rows)
    }

    fn list_active_facts_for_subject(&self, subject_id: &str) -> Result<Vec<Fact>> {
        let mut stmt = self.conn.prepare(
            "SELECT id, subject_id, predicate_id, value_number, value_text, value_bool, value_entity_id,
                    observed_at, recorded_at, note, meta_json, retracted_at, supersedes_fact_id
             FROM facts
             WHERE subject_id = ?1 AND retracted_at IS NULL
             ORDER BY observed_at DESC, recorded_at DESC",
        )?;
        let rows = stmt
            .query_map(params![subject_id], map_fact_row)?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        Ok(rows)
    }

    fn touch_entity(&self, entity_id: &str) -> Result<()> {
        let now = Utc::now().to_rfc3339();
        self.conn.execute(
            "UPDATE entities SET updated_at = ?1 WHERE id = ?2",
            params![now, entity_id],
        )?;
        Ok(())
    }

    // ==================== Local-First Sync Engine ====================

    fn get_meta(&self, key: &str) -> Result<Option<String>> {
        self.conn
            .query_row(
                "SELECT value FROM sync_meta WHERE key = ?1",
                params![key],
                |r| r.get(0),
            )
            .optional()
            .map_err(Into::into)
    }

    fn set_meta(&self, key: &str, value: &str) -> Result<()> {
        self.conn.execute(
            "INSERT INTO sync_meta (key, value) VALUES (?1, ?2)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![key, value],
        )?;
        Ok(())
    }

    fn ensure_device_id(&self) -> Result<String> {
        if let Some(existing) = self.get_meta("device_id")? {
            return Ok(existing);
        }
        let id = Uuid::new_v4().to_string();
        self.set_meta("device_id", &id)?;
        Ok(id)
    }

    pub fn device_id(&self) -> Result<String> {
        self.ensure_device_id()
    }

    /// Backfills sync_ops from existing Milestone-1 data if entities exist but sync_ops is empty.
    fn bootstrap_sync_ops_if_needed(&self) -> Result<()> {
        let ops_count: i64 =
            self.conn
                .query_row("SELECT COUNT(*) FROM sync_ops", [], |r| r.get(0))?;
        if ops_count > 0 {
            return Ok(());
        }
        let ent_count: i64 =
            self.conn
                .query_row("SELECT COUNT(*) FROM entities", [], |r| r.get(0))?;
        if ent_count == 0 {
            return Ok(());
        }

        // 1. Entities (types & predicates first, then objects)
        let mut ent_stmt = self.conn.prepare(
            "SELECT id, kind, title, icon, color, doc_json, created_at, updated_at, archived
             FROM entities
             ORDER BY CASE kind WHEN 'type' THEN 0 WHEN 'predicate' THEN 1 ELSE 2 END, created_at ASC",
        )?;
        let entities: Vec<Entity> = ent_stmt
            .query_map([], |r| {
                let doc_str: String = r.get(5)?;
                let doc_json: JsonValue =
                    serde_json::from_str(&doc_str).unwrap_or_else(|_| json!({}));
                Ok(Entity {
                    id: r.get(0)?,
                    kind: EntityKind::from_str(&r.get::<_, String>(1)?),
                    title: r.get(2)?,
                    icon: r.get(3)?,
                    color: r.get(4)?,
                    doc_json,
                    created_at: r.get(6)?,
                    updated_at: r.get(7)?,
                    archived: r.get::<_, i64>(8)? != 0,
                })
            })?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        drop(ent_stmt);

        for e in entities {
            self.append_local_op(SyncOpPayload::UpsertEntity {
                id: e.id,
                kind: e.kind,
                title: e.title,
                icon: e.icon,
                color: e.color,
                doc_json: e.doc_json,
                created_at: e.created_at,
                updated_at: e.updated_at,
                archived: e.archived,
                parent_op_ids: Vec::new(),
            })?;
        }

        // 2. Entity-Type links
        let mut et_stmt = self
            .conn
            .prepare("SELECT entity_id, type_id, created_at FROM entity_types")?;
        let et_rows: Vec<(String, String, String)> = et_stmt
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        drop(et_stmt);

        for (entity_id, type_id, created_at) in et_rows {
            self.append_local_op(SyncOpPayload::SetEntityType {
                entity_id,
                type_id,
                assigned: true,
                changed_at: created_at,
            })?;
        }

        // 3. Predicate definitions
        let preds = self.list_predicates()?;
        for p in preds {
            self.append_local_op(SyncOpPayload::UpsertPredicate {
                predicate_id: p.id,
                slug: p.slug,
                value_type: p.value_type,
                temporal_mode: p.temporal_mode,
                unit: p.unit,
                default_for_type_id: p.default_for_type_id,
                default_for_type_ids: Some(p.default_for_type_ids),
                target_type_id: p.target_type_id,
                target_type_ids: Some(p.target_type_ids),
                formula: p.formula,
                inverse_label: p.inverse_label,
                cardinality: p.cardinality,
                show_as_tab: Some(p.show_as_tab),
                hide_when_empty: Some(p.hide_when_empty),
                options: if p.options.is_empty() { None } else { Some(p.options) },
            })?;
        }

        // 4. Facts (including retracted ones)
        let mut f_stmt = self.conn.prepare(
            "SELECT id, subject_id, predicate_id, value_number, value_text, value_bool, value_entity_id,
                    observed_at, recorded_at, note, meta_json, retracted_at, supersedes_fact_id
             FROM facts ORDER BY recorded_at ASC",
        )?;
        let facts: Vec<Fact> = f_stmt
            .query_map([], map_fact_row)?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        drop(f_stmt);

        for f in facts {
            let retracted = f.retracted_at.clone();
            let fid = f.id.clone();
            self.append_local_op(SyncOpPayload::RecordFact {
                id: f.id,
                subject_id: f.subject_id,
                predicate_id: f.predicate_id,
                value_number: f.value_number,
                value_text: f.value_text,
                value_bool: f.value_bool,
                value_entity_id: f.value_entity_id,
                observed_at: f.observed_at,
                recorded_at: f.recorded_at,
                note: f.note,
                meta_json: f.meta_json,
                supersedes_fact_id: f.supersedes_fact_id,
            })?;
            if let Some(retracted_at) = retracted {
                self.append_local_op(SyncOpPayload::RetractFact {
                    fact_id: fid,
                    retracted_at,
                })?;
            }
        }

        Ok(())
    }

    pub(crate) fn list_all_entity_type_pairs(&self) -> Result<Vec<(String, String)>> {
        let mut stmt = self.conn.prepare(
            "SELECT et.entity_id, et.type_id
             FROM entity_types et
             JOIN entities e ON e.id = et.entity_id
             JOIN entities t ON t.id = et.type_id
             WHERE e.deleted_at IS NULL AND t.deleted_at IS NULL",
        )?;
        let rows = stmt
            .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        Ok(rows)
    }

    pub(crate) fn append_local_op(&self, payload: SyncOpPayload) -> Result<String> {
        let op_id = Uuid::now_v7().to_string();
        let device_id = self.ensure_device_id()?;
        let created_at = Utc::now().to_rfc3339();
        let payload_json = serde_json::to_string(&payload)?;
        self.conn.execute(
            "INSERT INTO sync_ops (op_id, device_id, payload_json, created_at, server_seq)
             VALUES (?1, ?2, ?3, ?4, NULL)",
            params![op_id, device_id, payload_json, created_at],
        )?;
        Ok(op_id)
    }

    pub fn pending_sync_ops(&self, limit: usize) -> Result<Vec<SyncOp>> {
        let mut stmt = self.conn.prepare(
            "SELECT op_id, device_id, payload_json, created_at, server_seq
             FROM sync_ops
             WHERE server_seq IS NULL
             ORDER BY op_id ASC
             LIMIT ?1",
        )?;
        let rows = stmt
            .query_map(params![limit as i64], |r| {
                let payload_str: String = r.get(2)?;
                let payload: SyncOpPayload = serde_json::from_str(&payload_str).map_err(|e| {
                    rusqlite::Error::FromSqlConversionFailure(
                        2,
                        rusqlite::types::Type::Text,
                        Box::new(e),
                    )
                })?;
                Ok(SyncOp {
                    op_id: r.get(0)?,
                    device_id: r.get(1)?,
                    payload,
                    created_at: r.get(3)?,
                    server_seq: r.get(4)?,
                })
            })?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        Ok(rows)
    }

    pub fn mark_ops_acked(&self, acked: &[AckedOp]) -> Result<()> {
        if acked.is_empty() {
            return Ok(());
        }
        self.with_transaction(|db| {
            let mut stmt = db
                .conn
                .prepare("UPDATE sync_ops SET server_seq = ?1 WHERE op_id = ?2")?;
            for ack in acked {
                stmt.execute(params![ack.server_seq, ack.op_id])?;
            }
            Ok(())
        })
    }

    pub fn last_pulled_seq(&self) -> Result<i64> {
        Ok(self
            .get_meta("last_pulled_seq")?
            .and_then(|s| s.parse::<i64>().ok())
            .unwrap_or(0))
    }

    pub fn apply_remote_ops(&self, ops: &[SyncOp]) -> Result<usize> {
        if ops.is_empty() {
            return Ok(0);
        }
        let mut applied = 0usize;
        let mut max_seq = self.last_pulled_seq()?;
        let mut touched_upsert_entities: Vec<String> = Vec::new();
        let mut touched_set: HashSet<String> = HashSet::new();

        // Disable FK checks during replay so out-of-order op batches never fail
        self.conn.execute_batch("PRAGMA foreign_keys = OFF;")?;
        let res = self.with_transaction(|db| -> Result<()> {
            for op in ops {
                if let Some(seq) = op.server_seq {
                    if seq > max_seq {
                        max_seq = seq;
                    }
                }

                // Skip ops we already know about (idempotency & self-echo skip)
                let exists: Option<i64> = db
                    .conn
                    .query_row(
                        "SELECT 1 FROM sync_ops WHERE op_id = ?1",
                        params![op.op_id],
                        |r| r.get(0),
                    )
                    .optional()?;
                if exists.is_some() {
                    if let Some(seq) = op.server_seq {
                        db.conn.execute(
                            "UPDATE sync_ops SET server_seq = ?1 WHERE op_id = ?2 AND server_seq IS NULL",
                            params![seq, op.op_id],
                        )?;
                    }
                    continue;
                }

                if let SyncOpPayload::UpsertEntity { ref id, .. } = op.payload {
                    if touched_set.insert(id.clone()) {
                        touched_upsert_entities.push(id.clone());
                    }
                } else if let SyncOpPayload::DeleteEntity { ref id, .. } = op.payload {
                    let _ = db.conn.execute(
                        "DELETE FROM entity_conflicts WHERE entity_id = ?1",
                        params![id],
                    );
                }

                db.apply_single_payload(&op.payload)?;

                let payload_json = serde_json::to_string(&op.payload)?;
                db.conn.execute(
                    "INSERT OR IGNORE INTO sync_ops (op_id, device_id, payload_json, created_at, server_seq)
                     VALUES (?1, ?2, ?3, ?4, ?5)",
                    params![
                        op.op_id,
                        op.device_id,
                        payload_json,
                        op.created_at,
                        op.server_seq
                    ],
                )?;
                applied += 1;
            }
            for eid in &touched_upsert_entities {
                db.reconcile_entity_heads(eid)?;
            }
            db.set_meta("last_pulled_seq", &max_seq.to_string())?;
            Ok(())
        });
        let _ = self.conn.execute_batch("PRAGMA foreign_keys = ON;");
        res?;
        Ok(applied)
    }

    fn resolve_remote_predicate_slug(
        &self,
        predicate_id: &str,
        desired_slug: &str,
    ) -> Result<String> {
        let conflicting_id: Option<String> = self
            .conn
            .query_row(
                "SELECT predicate_id FROM predicate_defs WHERE slug = ?1 AND predicate_id != ?2",
                params![desired_slug, predicate_id],
                |r| r.get(0),
            )
            .optional()?;

        match conflicting_id {
            None => Ok(desired_slug.to_string()),
            Some(other_id) => {
                if predicate_id < other_id.as_str() {
                    // Deterministic tie-breaker: smaller predicate_id (earlier UUIDv7) keeps
                    // the canonical slug, and the other predicate gets a stable suffix.
                    let other_slug =
                        self.find_available_disambiguated_slug(desired_slug, &other_id)?;
                    self.conn.execute(
                        "UPDATE predicate_defs SET slug = ?1 WHERE predicate_id = ?2",
                        params![other_slug, other_id],
                    )?;
                    Ok(desired_slug.to_string())
                } else {
                    self.find_available_disambiguated_slug(desired_slug, predicate_id)
                }
            }
        }
    }

    fn find_available_disambiguated_slug(
        &self,
        base_slug: &str,
        owner_id: &str,
    ) -> Result<String> {
        let clean: String = owner_id
            .chars()
            .filter(|c| c.is_ascii_alphanumeric())
            .collect::<String>()
            .to_lowercase();
        let suffix = if clean.len() >= 8 {
            &clean[clean.len() - 8..]
        } else if !clean.is_empty() {
            clean.as_str()
        } else {
            "dup"
        };
        let mut candidate = format!("{base_slug}-{suffix}");
        let mut n = 2usize;
        loop {
            let taken: Option<String> = self
                .conn
                .query_row(
                    "SELECT predicate_id FROM predicate_defs WHERE slug = ?1 AND predicate_id != ?2",
                    params![candidate, owner_id],
                    |r| r.get(0),
                )
                .optional()?;
            if taken.is_none() {
                return Ok(candidate);
            }
            candidate = format!("{base_slug}-{suffix}-{n}");
            n += 1;
        }
    }

    fn apply_single_payload(&self, payload: &SyncOpPayload) -> Result<()> {
        match payload {
            SyncOpPayload::UpsertEntity {
                id,
                kind,
                title,
                icon,
                color,
                doc_json,
                created_at,
                updated_at,
                archived,
                ..
            } => {
                let existing_updated: Option<String> = self
                    .conn
                    .query_row(
                        "SELECT updated_at FROM entities WHERE id = ?1",
                        params![id],
                        |r| r.get(0),
                    )
                    .optional()?;
                let doc_str = serde_json::to_string(doc_json)?;
                let archived_int = if *archived { 1i64 } else { 0i64 };
                match existing_updated {
                    None => {
                        self.conn.execute(
                            "INSERT INTO entities (id, kind, title, icon, color, doc_json, created_at, updated_at, archived)
                             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
                            params![
                                id,
                                kind.as_str(),
                                title,
                                icon,
                                color,
                                doc_str,
                                created_at,
                                updated_at,
                                archived_int
                            ],
                        )?;
                    }
                    Some(cur_upd) if updated_at.as_str() >= cur_upd.as_str() => {
                        self.conn.execute(
                            "UPDATE entities SET title = ?1, icon = ?2, color = ?3, doc_json = ?4, updated_at = ?5, archived = ?6 WHERE id = ?7",
                            params![title, icon, color, doc_str, updated_at, archived_int, id],
                        )?;
                    }
                    Some(_) => {}
                }
            }
            SyncOpPayload::SetEntityType {
                entity_id,
                type_id,
                assigned,
                changed_at,
            } => {
                if *assigned {
                    self.conn.execute(
                        "INSERT OR IGNORE INTO entity_types (entity_id, type_id, created_at) VALUES (?1, ?2, ?3)",
                        params![entity_id, type_id, changed_at],
                    )?;
                } else {
                    self.conn.execute(
                        "DELETE FROM entity_types WHERE entity_id = ?1 AND type_id = ?2",
                        params![entity_id, type_id],
                    )?;
                }
            }
            SyncOpPayload::UpsertPredicate {
                predicate_id,
                slug,
                value_type,
                temporal_mode,
                unit,
                default_for_type_id,
                default_for_type_ids,
                target_type_id,
                target_type_ids,
                formula,
                inverse_label,
                cardinality,
                show_as_tab,
                hide_when_empty,
                options,
            } => {
                let effective_ids = normalize_id_list(
                    default_for_type_ids
                        .clone()
                        .unwrap_or_else(|| default_for_type_id.clone().into_iter().collect()),
                );
                let primary_id = effective_ids.first().cloned();
                let effective_target_ids = normalize_id_list(
                    target_type_ids
                        .clone()
                        .unwrap_or_else(|| target_type_id.clone().into_iter().collect()),
                );
                let primary_target_id = effective_target_ids.first().cloned();
                let show_as_tab_int = if show_as_tab.unwrap_or(false) { 1i64 } else { 0i64 };
                let hide_when_empty_int = if hide_when_empty.unwrap_or(false) { 1i64 } else { 0i64 };
                let normalized_opts = normalize_select_options(options.clone().unwrap_or_default());
                let options_json = encode_select_options_json(&normalized_opts);
                let effective_slug = self.resolve_remote_predicate_slug(predicate_id, slug)?;
                self.conn.execute(
                    "INSERT INTO predicate_defs (predicate_id, slug, value_type, temporal_mode, unit, default_for_type_id, target_type_id, formula, inverse_label, cardinality, show_as_tab, hide_when_empty, options_json)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)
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
                        predicate_id,
                        effective_slug,
                        value_type.as_str(),
                        temporal_mode.as_str(),
                        unit,
                        primary_id,
                        primary_target_id,
                        formula,
                        inverse_label,
                        cardinality,
                        show_as_tab_int,
                        hide_when_empty_int,
                        options_json
                    ],
                )?;
                self.set_default_types_for_predicate(predicate_id, &effective_ids)?;
                self.set_target_types_for_predicate(predicate_id, &effective_target_ids)?;
            }
            SyncOpPayload::RecordFact {
                id,
                subject_id,
                predicate_id,
                value_number,
                value_text,
                value_bool,
                value_entity_id,
                observed_at,
                recorded_at,
                note,
                meta_json,
                supersedes_fact_id,
            } => {
                let meta_str = serde_json::to_string(meta_json)?;
                let vb = value_bool.map(|b| if b { 1i64 } else { 0i64 });
                self.conn.execute(
                    "INSERT OR IGNORE INTO facts (
                        id, subject_id, predicate_id,
                        value_number, value_text, value_bool, value_entity_id,
                        observed_at, recorded_at, note, meta_json, retracted_at, supersedes_fact_id
                     ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, NULL, ?12)",
                    params![
                        id,
                        subject_id,
                        predicate_id,
                        value_number,
                        value_text,
                        vb,
                        value_entity_id,
                        observed_at,
                        recorded_at,
                        note,
                        meta_str,
                        supersedes_fact_id
                    ],
                )?;
            }
            SyncOpPayload::UpdateFactNote { fact_id, note, .. } => {
                self.conn.execute(
                    "UPDATE facts SET note = ?1 WHERE id = ?2",
                    params![note, fact_id],
                )?;
            }
            SyncOpPayload::RetractFact {
                fact_id,
                retracted_at,
            } => {
                self.conn.execute(
                    "UPDATE facts SET retracted_at = COALESCE(retracted_at, ?1) WHERE id = ?2",
                    params![retracted_at, fact_id],
                )?;
            }
            SyncOpPayload::DeleteEntity { id, deleted_at } => {
                self.conn.execute(
                    "UPDATE entities SET deleted_at = ?2 WHERE id = ?1",
                    params![id, deleted_at],
                )?;
                let _ = self.conn.execute(
                    "DELETE FROM entity_conflicts WHERE entity_id = ?1",
                    params![id],
                );
            }
            SyncOpPayload::RestoreEntity { id, restored_at } => {
                self.conn.execute(
                    "UPDATE entities
                     SET deleted_at = NULL,
                         updated_at = CASE WHEN updated_at < ?2 THEN ?2 ELSE updated_at END
                     WHERE id = ?1",
                    params![id, restored_at],
                )?;
            }
            SyncOpPayload::PurgeEntity { id, .. } => {
                let _ = self.hard_delete_entity_rows(id)?;
            }
            SyncOpPayload::AddAttachment {
                id,
                entity_id,
                fact_id,
                filename,
                mime_type,
                size_bytes,
                sha256,
                data_base64,
                note,
                extracted_text,
                created_at,
            } => {
                if let Ok(bytes) = base64_decode(data_base64) {
                    let text_val = extracted_text
                        .clone()
                        .or_else(|| crate::pdf_text::extract_attachment_text(filename, mime_type, &bytes));
                    self.conn.execute(
                        "INSERT OR IGNORE INTO attachments (
                            id, entity_id, fact_id, filename, mime_type, size_bytes, sha256, data_blob, note, extracted_text, created_at, deleted_at
                         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, NULL)",
                        params![
                            id,
                            entity_id,
                            fact_id,
                            filename,
                            mime_type,
                            size_bytes,
                            sha256,
                            bytes,
                            note,
                            text_val,
                            created_at
                        ],
                    )?;
                }
            }
            SyncOpPayload::UpdateAttachmentText {
                id,
                extracted_text,
                ..
            } => {
                self.conn.execute(
                    "UPDATE attachments SET extracted_text = ?1 WHERE id = ?2",
                    params![extracted_text, id],
                )?;
            }
            SyncOpPayload::DeleteAttachment { id, deleted_at } => {
                self.conn.execute(
                    "UPDATE attachments SET deleted_at = COALESCE(deleted_at, ?1) WHERE id = ?2",
                    params![deleted_at, id],
                )?;
            }
        }
        Ok(())
    }

    pub fn get_sync_config(&self) -> Result<SyncConfig> {
        Ok(SyncConfig {
            server_url: self.get_meta("server_url")?.unwrap_or_default(),
            lan_url: self.get_meta("lan_url")?.unwrap_or_default(),
            token: self.get_meta("sync_token")?.unwrap_or_default(),
            auto_sync: self
                .get_meta("auto_sync")?
                .map(|v| v == "true")
                .unwrap_or(true),
        })
    }

    pub fn save_sync_config(&self, cfg: &SyncConfig) -> Result<()> {
        let prev_url = self.get_meta("server_url")?.unwrap_or_default();
        let new_url = cfg.server_url.trim().trim_end_matches('/').to_string();
        let new_lan = cfg.lan_url.trim().trim_end_matches('/').to_string();
        self.set_meta("server_url", &new_url)?;
        self.set_meta("lan_url", &new_lan)?;
        if !cfg.token.trim().is_empty() {
            self.set_meta("sync_token", cfg.token.trim())?;
        }
        self.set_meta("auto_sync", if cfg.auto_sync { "true" } else { "false" })?;

        // If switching to a brand new server URL, reset sequence watermarks so full sync occurs cleanly
        if !prev_url.is_empty() && !new_url.is_empty() && prev_url != new_url {
            self.set_meta("last_pulled_seq", "0")?;
            self.conn.execute("UPDATE sync_ops SET server_seq = NULL", [])?;
        }
        Ok(())
    }

    pub fn record_sync_success(&self, synced_at: &str) -> Result<()> {
        self.set_meta("last_sync_at", synced_at)
    }

    pub fn get_sync_status(
        &self,
        last_error: Option<String>,
        active_endpoint: Option<String>,
    ) -> Result<SyncStatus> {
        let cfg = self.get_sync_config()?;
        let pending_ops: i64 = self.conn.query_row(
            "SELECT COUNT(*) FROM sync_ops WHERE server_seq IS NULL",
            [],
            |r| r.get(0),
        )?;
        Ok(SyncStatus {
            device_id: self.ensure_device_id()?,
            server_url: cfg.server_url,
            lan_url: cfg.lan_url,
            has_token: !cfg.token.is_empty(),
            auto_sync: cfg.auto_sync,
            pending_ops,
            last_pulled_seq: self.last_pulled_seq()?,
            last_sync_at: self.get_meta("last_sync_at")?,
            last_error,
            active_endpoint,
        })
    }
}

fn build_property_summary(
    predicate: PredicateDef,
    facts_desc: Vec<Fact>,
    today_local: &str,
) -> PropertySummary {
    let total_count = facts_desc.len();
    let latest_fact = facts_desc.first().cloned();
    let previous_fact = facts_desc.get(1).cloned();

    let mut delta = None;
    let mut delta_pct = None;
    if let (Some(l), Some(p)) = (&latest_fact, &previous_fact) {
        if let (Some(lv), Some(pv)) = (l.value_number, p.value_number) {
            let d = lv - pv;
            delta = Some((d * 1000.0).round() / 1000.0);
            if pv.abs() > f64::EPSILON {
                delta_pct = Some(((d / pv) * 1000.0).round() / 10.0);
            }
        }
    }

    // Build chronological numeric sparkline & stats
    let mut sparkline: Vec<SeriesPoint> = facts_desc
        .iter()
        .rev()
        .filter_map(|f| {
            f.value_number.map(|v| SeriesPoint {
                fact_id: f.id.clone(),
                observed_at: f.observed_at.clone(),
                value: v,
                note: f.note.clone(),
            })
        })
        .collect();

    // Daily buckets (especially useful for Cumulative predicates)
    let mut daily_map: BTreeMap<String, (f64, usize)> = BTreeMap::new();
    for f in &facts_desc {
        if let Some(v) = f.value_number {
            let day = to_local_day(&f.observed_at);
            let entry = daily_map.entry(day).or_insert((0.0, 0));
            entry.0 += v;
            entry.1 += 1;
        }
    }

    let daily_buckets: Vec<DailyBucket> = daily_map
        .into_iter()
        .map(|(date, (sum, count))| DailyBucket {
            date,
            sum: (sum * 1000.0).round() / 1000.0,
            count,
        })
        .collect();

    let today_sum = if predicate.temporal_mode == TemporalMode::Cumulative {
        let sum = daily_buckets
            .iter()
            .find(|b| b.date == today_local)
            .map(|b| b.sum)
            .unwrap_or(0.0);
        Some(sum)
    } else {
        None
    };

    // For cumulative predicates, sparkline shows daily totals if available
    if predicate.temporal_mode == TemporalMode::Cumulative && !daily_buckets.is_empty() {
        sparkline = daily_buckets
            .iter()
            .map(|b| SeriesPoint {
                fact_id: format!("day-{}", b.date),
                observed_at: format!("{}T12:00:00Z", b.date),
                value: b.sum,
                note: Some(format!("{} Einträge", b.count)),
            })
            .collect();
    }

    let nums: Vec<f64> = sparkline.iter().map(|s| s.value).collect();
    let min_value = nums.iter().copied().reduce(f64::min);
    let max_value = nums.iter().copied().reduce(f64::max);
    let avg_value = if nums.is_empty() {
        None
    } else {
        let avg = nums.iter().sum::<f64>() / (nums.len() as f64);
        Some((avg * 100.0).round() / 100.0)
    };

    PropertySummary {
        predicate,
        latest_fact,
        previous_fact,
        delta,
        delta_pct,
        today_sum,
        min_value,
        max_value,
        avg_value,
        total_count,
        sparkline,
        daily_buckets,
        recent_facts: facts_desc.into_iter().take(500).collect(),
    }
}

fn to_local_day(rfc3339: &str) -> String {
    if let Ok(dt) = DateTime::parse_from_rfc3339(rfc3339) {
        dt.with_timezone(&Local).format("%Y-%m-%d").to_string()
    } else {
        rfc3339.chars().take(10).collect()
    }
}

fn map_entity_list_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<EntityListItem> {
    Ok(EntityListItem {
        id: r.get(0)?,
        kind: EntityKind::from_str(&r.get::<_, String>(1)?),
        title: r.get(2)?,
        icon: r.get(3)?,
        color: r.get(4)?,
        types: Vec::new(),
        updated_at: r.get(5)?,
        fact_count: r.get(6)?,
        has_conflict: r.get::<_, i64>(7).unwrap_or(0) != 0,
    })
}

#[derive(Debug, Clone)]
struct RawUpsertOp {
    op_id: String,
    device_id: String,
    created_at: String,
    updated_at: String,
    title: String,
    icon: String,
    color: Option<String>,
    doc_json: JsonValue,
    archived: bool,
    parent_op_ids: Vec<String>,
}

/// Computes the active non-superseded DAG heads from newest-first `UpsertEntity` ops,
/// sorted deterministically by `(updated_at ASC, op_id ASC)` so every device merges identically.
fn compute_active_heads<'a>(ops_desc: &'a [RawUpsertOp]) -> Vec<&'a RawUpsertOp> {
    if ops_desc.is_empty() {
        return Vec::new();
    }
    let mut superseded: HashSet<&str> = HashSet::new();
    for op in ops_desc {
        for pid in &op.parent_op_ids {
            superseded.insert(pid.as_str());
        }
    }
    let mut heads: Vec<&RawUpsertOp> = Vec::new();
    for (idx, op) in ops_desc.iter().enumerate() {
        if superseded.contains(op.op_id.as_str()) {
            continue;
        }
        // Pre-DAG legacy ops (no parent_op_ids) never create retroactive false conflicts
        if op.parent_op_ids.is_empty() && idx > 0 {
            continue;
        }
        heads.push(op);
    }
    if heads.is_empty() {
        heads.push(&ops_desc[0]);
    }
    heads.sort_by(|a, b| {
        a.updated_at
            .cmp(&b.updated_at)
            .then_with(|| a.op_id.cmp(&b.op_id))
    });
    heads
}

fn find_common_ancestor<'a>(
    ops_desc: &'a [RawUpsertOp],
    heads: &[&'a RawUpsertOp],
) -> Option<&'a RawUpsertOp> {
    if heads.is_empty() {
        return None;
    }
    let by_id: HashMap<&str, &RawUpsertOp> =
        ops_desc.iter().map(|o| (o.op_id.as_str(), o)).collect();

    let mut common: Option<HashSet<&str>> = None;
    for head in heads {
        let mut visited: HashSet<&str> = HashSet::new();
        let mut queue: VecDeque<&str> = VecDeque::new();
        for pid in &head.parent_op_ids {
            queue.push_back(pid.as_str());
        }
        while let Some(cur) = queue.pop_front() {
            if !visited.insert(cur) {
                continue;
            }
            if let Some(node) = by_id.get(cur) {
                for pid in &node.parent_op_ids {
                    queue.push_back(pid.as_str());
                }
            }
        }
        common = Some(match common {
            None => visited,
            Some(prev) => prev.intersection(&visited).copied().collect(),
        });
    }

    let shared = common?;
    // Pick the newest op in ops_desc that is an ancestor of all heads
    ops_desc
        .iter()
        .find(|op| shared.contains(op.op_id.as_str()))
}

pub fn strip_conflict_markers_from_doc(doc: &JsonValue) -> JsonValue {
    fn clean_node(node: &JsonValue) -> Option<JsonValue> {
        let obj = node.as_object()?;
        let ntype = obj.get("type").and_then(|v| v.as_str()).unwrap_or("");

        // Drop standalone conflict header paragraphs
        if ntype == "paragraph" {
            let txt = extract_doc_text(node);
            if txt.trim() == "⚡ Konflikt-Alternative (anderes Gerät):" {
                return None;
            }
        }

        if ntype == "text" {
            if let Some(txt) = obj.get("text").and_then(|v| v.as_str()) {
                if txt.contains("⚡ Konflikt: auf anderem Gerät gelöscht") {
                    return None;
                }
                if let Some(inner) = txt
                    .trim()
                    .strip_prefix("(⚡ Konflikt:")
                    .and_then(|s| s.strip_suffix(')'))
                {
                    let cleaned = inner.trim();
                    if cleaned.is_empty() {
                        return None;
                    }
                    let mut cloned = obj.clone();
                    cloned.remove("marks");
                    cloned.insert("text".into(), JsonValue::String(format!(" / {cleaned}")));
                    return Some(JsonValue::Object(cloned));
                }
            }
            return Some(node.clone());
        }

        let mut cloned = obj.clone();
        if let Some(children) = obj.get("content").and_then(|c| c.as_array()) {
            let cleaned_children: Vec<JsonValue> =
                children.iter().filter_map(clean_node).collect();
            cloned.insert("content".into(), JsonValue::Array(cleaned_children));
        }
        Some(JsonValue::Object(cloned))
    }

    clean_node(doc).unwrap_or_else(|| doc.clone())
}

fn map_attachment_meta_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<AttachmentMeta> {
    Ok(AttachmentMeta {
        id: r.get(0)?,
        entity_id: r.get(1)?,
        fact_id: r.get(2)?,
        filename: r.get(3)?,
        mime_type: r.get(4)?,
        size_bytes: r.get(5)?,
        sha256: r.get(6)?,
        note: r.get(7)?,
        extracted_text: r.get(8)?,
        created_at: r.get(9)?,
    })
}

fn map_fact_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<Fact> {
    let meta_str: String = r.get(10)?;
    let meta_json: JsonValue = serde_json::from_str(&meta_str).unwrap_or_else(|_| json!({}));
    Ok(Fact {
        id: r.get(0)?,
        subject_id: r.get(1)?,
        predicate_id: r.get(2)?,
        value_number: r.get(3)?,
        value_text: r.get(4)?,
        value_bool: r.get::<_, Option<i64>>(5)?.map(|v| v != 0),
        value_entity_id: r.get(6)?,
        observed_at: r.get(7)?,
        recorded_at: r.get(8)?,
        note: r.get(9)?,
        meta_json,
        retracted_at: r.get(11)?,
        supersedes_fact_id: r.get(12)?,
    })
}

fn normalize_id_list(ids: Vec<String>) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for raw in ids {
        let trimmed = raw.trim().to_string();
        if !trimmed.is_empty() && seen.insert(trimmed.clone()) {
            out.push(trimmed);
        }
    }
    out
}

fn slugify(input: &str) -> String {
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
        format!("pred-{}", &Uuid::new_v4().to_string()[..6])
    } else {
        trimmed
    }
}

impl SeshatDb {
    /// Fast indexed SQL lookup of an active object of `type_id` having an active text fact
    /// matching `value` for `predicate_id`.
    pub fn find_entity_id_by_text_fact(
        &self,
        type_id: &str,
        predicate_id: &str,
        value: &str,
    ) -> Result<Option<String>> {
        let trimmed = value.trim();
        if trimmed.is_empty() {
            return Ok(None);
        }
        let id = self
            .conn
            .query_row(
                "SELECT e.id
                 FROM entities e
                 JOIN entity_types et ON et.entity_id = e.id AND et.type_id = ?1
                 JOIN facts f ON f.subject_id = e.id
                 WHERE e.archived = 0
                   AND e.deleted_at IS NULL
                   AND e.kind = 'object'
                   AND f.predicate_id = ?2
                   AND f.retracted_at IS NULL
                   AND trim(COALESCE(f.value_text, '')) = ?3
                 ORDER BY f.observed_at DESC, f.recorded_at DESC
                 LIMIT 1",
                params![type_id, predicate_id, trimmed],
                |r| r.get::<_, String>(0),
            )
            .optional()?;
        Ok(id)
    }

    /// Fast SQL lookup of an active object across all types having an active text fact
    /// matching `value` (trimmed) for `predicate_id`.
    pub fn find_entity_id_by_any_text_fact(
        &self,
        predicate_id: &str,
        value: &str,
    ) -> Result<Option<String>> {
        let trimmed = value.trim();
        if trimmed.is_empty() {
            return Ok(None);
        }
        let id = self
            .conn
            .query_row(
                "SELECT e.id
                 FROM facts f
                 JOIN entities e ON e.id = f.subject_id
                 WHERE f.predicate_id = ?1
                   AND f.retracted_at IS NULL
                   AND e.archived = 0
                   AND e.deleted_at IS NULL
                   AND e.kind = 'object'
                   AND trim(COALESCE(f.value_text, '')) = ?2
                 ORDER BY f.observed_at DESC, f.recorded_at DESC
                 LIMIT 1",
                params![predicate_id, trimmed],
                |r| r.get::<_, String>(0),
            )
            .optional()?;
        Ok(id)
    }

    /// Fast SQL lookup of an active entity having an active text fact for `predicate_id`
    /// containing `needle` (case-insensitive for ASCII). Returns `(id, title, icon)`.
    pub fn find_entity_by_text_fact_contains(
        &self,
        predicate_id: &str,
        needle: &str,
    ) -> Result<Option<(String, String, String)>> {
        let target = needle.trim().to_lowercase();
        if target.is_empty() {
            return Ok(None);
        }
        let found = self
            .conn
            .query_row(
                "SELECT e.id, e.title, e.icon
                 FROM facts f
                 JOIN entities e ON e.id = f.subject_id
                 WHERE f.predicate_id = ?1
                   AND f.retracted_at IS NULL
                   AND e.archived = 0
                   AND e.deleted_at IS NULL
                   AND instr(lower(COALESCE(f.value_text, '')), ?2) > 0
                 ORDER BY e.updated_at DESC, f.observed_at DESC, f.recorded_at DESC
                 LIMIT 1",
                params![predicate_id, target],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()?;
        Ok(found)
    }

    /// Fast Unicode-aware case-insensitive title lookup across active entities.
    /// Returns `(id, title, icon)` without loading entity details or types.
    pub fn find_entity_by_title_ci(
        &self,
        title: &str,
    ) -> Result<Option<(String, String, String)>> {
        let target = title.trim().to_lowercase();
        if target.is_empty() {
            return Ok(None);
        }
        let mut stmt = self.conn.prepare(
            "SELECT id, title, icon
             FROM entities
             WHERE archived = 0 AND deleted_at IS NULL
             ORDER BY updated_at DESC",
        )?;
        let mut rows = stmt.query([])?;
        while let Some(row) = rows.next()? {
            let row_title: String = row.get(1)?;
            if row_title.trim().to_lowercase() == target {
                return Ok(Some((row.get(0)?, row_title, row.get(2)?)));
            }
        }
        Ok(None)
    }

    /// Fast SQL lookup of any active object entity (across all types) having an active text fact
    /// for `predicate_id` matching `url` (trimmed, ignoring trailing `/`).
    pub fn find_entity_id_by_url_fact(
        &self,
        predicate_id: &str,
        url: &str,
    ) -> Result<Option<String>> {
        let norm = url.trim().trim_end_matches('/');
        if norm.is_empty() {
            return Ok(None);
        }
        let id = self
            .conn
            .query_row(
                "SELECT e.id
                 FROM facts f
                 JOIN entities e ON e.id = f.subject_id
                 WHERE f.predicate_id = ?1
                   AND f.retracted_at IS NULL
                   AND e.archived = 0
                   AND e.deleted_at IS NULL
                   AND e.kind = 'object'
                   AND rtrim(trim(COALESCE(f.value_text, '')), '/') = ?2
                 ORDER BY f.observed_at DESC, f.recorded_at DESC
                 LIMIT 1",
                params![predicate_id, norm],
                |r| r.get::<_, String>(0),
            )
            .optional()?;
        Ok(id)
    }

    pub fn list_active_url_facts(&self, predicate_id: &str) -> Result<Vec<(String, String)>> {
        let mut stmt = self.conn.prepare(
            "SELECT e.id, COALESCE(f.value_text, '')
             FROM facts f
             JOIN entities e ON e.id = f.subject_id
             WHERE f.predicate_id = ?1
               AND f.retracted_at IS NULL
               AND e.archived = 0
               AND e.deleted_at IS NULL
               AND e.kind = 'object'
               AND trim(COALESCE(f.value_text, '')) <> ''
             ORDER BY f.observed_at DESC, f.recorded_at DESC",
        )?;
        let rows = stmt
            .query_map(params![predicate_id], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
            })?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        Ok(rows)
    }

    pub fn list_text_fact_values_for_predicate(
        &self,
        type_id: &str,
        predicate_id: &str,
    ) -> Result<HashSet<String>> {
        let mut stmt = self.conn.prepare(
            "SELECT DISTINCT trim(f.value_text)
             FROM facts f
             JOIN entity_types et ON et.entity_id = f.subject_id AND et.type_id = ?1
             JOIN entities e ON e.id = f.subject_id
             WHERE e.archived = 0
               AND e.deleted_at IS NULL
               AND e.kind = 'object'
               AND f.predicate_id = ?2
               AND f.retracted_at IS NULL
               AND f.value_text IS NOT NULL
               AND trim(f.value_text) != ''",
        )?;
        let vals = stmt
            .query_map(params![type_id, predicate_id], |r| r.get::<_, String>(0))?
            .collect::<std::result::Result<HashSet<_>, _>>()?;
        Ok(vals)
    }

    /// Fast single-query fetch of all active `(entity_id, entity_title)` for a given `type_id`,
    /// together with their active text facts `(entity_id, pred_title, pred_slug, value_text)`
    /// ordered oldest-to-newest so callers can simply keep the last value per `(entity_id, pred)`.
    pub fn list_objects_and_text_facts_for_type(
        &self,
        type_id: &str,
    ) -> Result<(Vec<(String, String)>, Vec<(String, String, String, String)>)> {
        let mut obj_stmt = self.conn.prepare(
            "SELECT e.id, e.title
             FROM entities e
             JOIN entity_types et ON et.entity_id = e.id AND et.type_id = ?1
             WHERE e.archived = 0 AND e.deleted_at IS NULL AND e.kind = 'object'
             ORDER BY e.updated_at DESC",
        )?;
        let objs = obj_stmt
            .query_map(params![type_id], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
            })?
            .collect::<std::result::Result<Vec<_>, _>>()?;

        let mut fact_stmt = self.conn.prepare(
            "SELECT f.subject_id, pe.title, pd.slug, COALESCE(f.value_text, '')
             FROM facts f
             JOIN entities e ON e.id = f.subject_id AND e.archived = 0 AND e.deleted_at IS NULL AND e.kind = 'object'
             JOIN entity_types et ON et.entity_id = e.id AND et.type_id = ?1
             JOIN entities pe ON pe.id = f.predicate_id
             JOIN predicate_defs pd ON pd.predicate_id = f.predicate_id
             WHERE f.retracted_at IS NULL AND f.value_text IS NOT NULL AND f.value_text != ''
             ORDER BY f.observed_at ASC, f.recorded_at ASC",
        )?;
        let facts = fact_stmt
            .query_map(params![type_id], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                ))
            })?
            .collect::<std::result::Result<Vec<_>, _>>()?;

        Ok((objs, facts))
    }

    /// Fast lookup of the latest active `(value_text, value_entity_id)` for a subject and predicate.
    pub fn latest_fact_values(
        &self,
        subject_id: &str,
        predicate_id: &str,
    ) -> Result<Option<(Option<String>, Option<String>)>> {
        let res = self
            .conn
            .query_row(
                "SELECT value_text, value_entity_id
                 FROM facts
                 WHERE subject_id = ?1 AND predicate_id = ?2 AND retracted_at IS NULL
                 ORDER BY observed_at DESC, recorded_at DESC
                 LIMIT 1",
                params![subject_id, predicate_id],
                |r| Ok((r.get::<_, Option<String>>(0)?, r.get::<_, Option<String>>(1)?)),
            )
            .optional()?;
        Ok(res)
    }

    /// Ensures the built-in system property "Sensible Daten" (`sensible-daten`, Boolean) exists.
    /// Idempotent across devices via deterministic UUID `SENSITIVE_DATA_PREDICATE_ID`.
    pub fn ensure_sensitive_data_predicate(&self) -> Result<PredicateDef> {
        let existing_id: Option<String> = self
            .conn
            .query_row(
                "SELECT p.predicate_id
                 FROM predicate_defs p
                 JOIN entities e ON e.id = p.predicate_id
                 WHERE p.predicate_id = ?1
                    OR lower(p.slug) IN ('sensible-daten', 'sensitive-data')
                 LIMIT 1",
                params![SENSITIVE_DATA_PREDICATE_ID],
                |r| r.get(0),
            )
            .optional()?;

        if let Some(pid) = existing_id {
            // If it was archived previously, restore it so the system property remains accessible.
            let archived: i64 = self
                .conn
                .query_row(
                    "SELECT archived FROM entities WHERE id = ?1",
                    params![&pid],
                    |r| r.get(0),
                )
                .unwrap_or(0);
            if archived != 0 {
                let _ = self.set_entity_archived(&pid, false);
            }
            return self.get_predicate(&pid);
        }

        let now = Utc::now().to_rfc3339();
        let id = SENSITIVE_DATA_PREDICATE_ID.to_string();
        let title = "Sensible Daten".to_string();
        let icon = "🔒".to_string();
        let color = Some("#ef4444".to_string());
        let doc = json!({
            "type": "doc",
            "content": [{
                "type": "paragraph",
                "content": [{
                    "type": "text",
                    "text": "Systemeigenschaft: Markiert Objekte mit sensiblen Daten (z. B. Banküberweisungen, Verträge, Gesundheit). Der reguläre KI-Assistent hat keinen Zugriff auf markierte Objekte; nur das konfigurierte lokale Sensible-Daten-Modell darf sie auswerten."
                }]
            }]
        });
        let doc_str = serde_json::to_string(&doc)?;

        self.conn.execute(
            "INSERT OR IGNORE INTO entities (id, kind, title, icon, color, doc_json, created_at, updated_at, archived)
             VALUES (?1, 'predicate', ?2, ?3, ?4, ?5, ?6, ?6, 0)",
            params![&id, &title, &icon, &color, &doc_str, &now],
        )?;
        self.conn.execute(
            "INSERT OR IGNORE INTO predicate_defs (predicate_id, slug, value_type, temporal_mode, unit, default_for_type_id, target_type_id)
             VALUES (?1, ?2, 'boolean', 'snapshot', NULL, NULL, NULL)",
            params![&id, SENSITIVE_DATA_PREDICATE_SLUG],
        )?;

        self.append_local_op(SyncOpPayload::UpsertEntity {
            id: id.clone(),
            kind: EntityKind::Predicate,
            title,
            icon,
            color,
            doc_json: doc,
            created_at: now.clone(),
            updated_at: now,
            archived: false,
            parent_op_ids: Vec::new(),
        })?;
        self.append_local_op(SyncOpPayload::UpsertPredicate {
            predicate_id: id.clone(),
            slug: SENSITIVE_DATA_PREDICATE_SLUG.to_string(),
            value_type: ValueType::Boolean,
            temporal_mode: TemporalMode::Snapshot,
            unit: None,
            default_for_type_id: None,
            default_for_type_ids: Some(Vec::new()),
            target_type_id: None,
            target_type_ids: Some(Vec::new()),
            formula: None,
            inverse_label: None,
            cardinality: None,
            show_as_tab: Some(false),
            hide_when_empty: None,
            options: None,
        })?;

        self.get_predicate(&id)
    }

    /// Ensures the built-in computed property "Alter" (`age(geburtsdatum)`, unit `Jahre`) exists
    /// and is attached by default to existing types that have a birthday predicate (e.g. Person, Lebewesen, Hund).
    /// Idempotent across devices via deterministic UUID `AGE_PREDICATE_ID`.
    pub fn ensure_builtin_computed_predicates(&self) -> Result<PredicateDef> {
        let existing_id: Option<String> = self
            .conn
            .query_row(
                "SELECT p.predicate_id
                 FROM predicate_defs p
                 JOIN entities e ON e.id = p.predicate_id
                 WHERE p.predicate_id = ?1
                    OR lower(p.slug) IN ('alter', 'age')
                 LIMIT 1",
                params![AGE_PREDICATE_ID],
                |r| r.get(0),
            )
            .optional()?;

        if let Some(pid) = existing_id {
            return self.get_predicate(&pid);
        }

        // Collect all active types that currently carry a birthday predicate as a default property
        let mut bday_type_stmt = self.conn.prepare(
            "SELECT DISTINCT pdt.type_id
             FROM predicate_defs p
             JOIN entities pe ON pe.id = p.predicate_id
             JOIN predicate_default_types pdt ON pdt.predicate_id = p.predicate_id
             JOIN entities te ON te.id = pdt.type_id
             WHERE pe.archived = 0 AND te.archived = 0
               AND (
                    lower(p.slug) IN ('geburtsdatum', 'geburtstag', 'birthday', 'birth-date', 'date-of-birth')
                 OR lower(trim(pe.title)) IN ('geburtsdatum', 'geburtstag', 'birthday', 'birth date')
               )
             ORDER BY te.title ASC",
        )?;
        let default_type_ids: Vec<String> = bday_type_stmt
            .query_map([], |r| r.get(0))?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        drop(bday_type_stmt);
        let primary_type_id = default_type_ids.first().cloned();

        let now = Utc::now().to_rfc3339();
        let id = AGE_PREDICATE_ID.to_string();
        let title = "Alter".to_string();
        let icon = "🎂".to_string();
        let color = Some("#8b5cf6".to_string());
        let formula = Some("age(geburtsdatum)".to_string());
        let unit = Some("Jahre".to_string());
        let doc = json!({
            "type": "doc",
            "content": [{
                "type": "paragraph",
                "content": [{
                    "type": "text",
                    "text": "Dynamische Eigenschaft (ƒx): Berechnet automatisch das aktuelle Alter in Jahren aus dem Geburtsdatum."
                }]
            }]
        });
        let doc_str = serde_json::to_string(&doc)?;

        self.conn.execute(
            "INSERT OR IGNORE INTO entities (id, kind, title, icon, color, doc_json, created_at, updated_at, archived)
             VALUES (?1, 'predicate', ?2, ?3, ?4, ?5, ?6, ?6, 0)",
            params![&id, &title, &icon, &color, &doc_str, &now],
        )?;
        self.conn.execute(
            "INSERT OR IGNORE INTO predicate_defs (predicate_id, slug, value_type, temporal_mode, unit, default_for_type_id, target_type_id, formula)
             VALUES (?1, ?2, 'number', 'snapshot', ?3, ?4, NULL, ?5)",
            params![&id, AGE_PREDICATE_SLUG, &unit, &primary_type_id, &formula],
        )?;
        self.set_default_types_for_predicate(&id, &default_type_ids)?;

        self.append_local_op(SyncOpPayload::UpsertEntity {
            id: id.clone(),
            kind: EntityKind::Predicate,
            title,
            icon,
            color,
            doc_json: doc,
            created_at: now.clone(),
            updated_at: now,
            archived: false,
            parent_op_ids: Vec::new(),
        })?;
        self.append_local_op(SyncOpPayload::UpsertPredicate {
            predicate_id: id.clone(),
            slug: AGE_PREDICATE_SLUG.to_string(),
            value_type: ValueType::Number,
            temporal_mode: TemporalMode::Snapshot,
            unit,
            default_for_type_id: primary_type_id,
            default_for_type_ids: Some(default_type_ids),
            target_type_id: None,
            target_type_ids: Some(Vec::new()),
            formula,
            inverse_label: None,
            cardinality: None,
            show_as_tab: Some(false),
            hide_when_empty: None,
            options: None,
        })?;

        self.get_predicate(&id)
    }

    /// Adds `type_id` to the default types of `predicate_id` without removing existing default types.
    pub fn ensure_predicate_default_type(&self, predicate_id: &str, type_id: &str) -> Result<()> {
        let pred = self.get_predicate(predicate_id)?;
        let mut ids = pred.default_for_type_ids.clone();
        if let Some(ref primary) = pred.default_for_type_id {
            if !ids.iter().any(|x| x == primary) {
                ids.push(primary.clone());
            }
        }
        if ids.iter().any(|x| x == type_id) {
            return Ok(());
        }
        ids.push(type_id.to_string());
        self.update_predicate(UpdatePredicateInput {
            id: predicate_id.to_string(),
            title: None,
            slug: None,
            icon: None,
            color: None,
            value_type: None,
            temporal_mode: None,
            unit: None,
            default_for_type_id: None,
            default_for_type_ids: Some(ids),
            target_type_id: None,
            target_type_ids: None,
            formula: None,
            inverse_label: None,
            cardinality: None,
            show_as_tab: None,
            hide_when_empty: None,
            options: None,
            archived: None,
        })?;
        Ok(())
    }

    /// Returns the set of all entity IDs marked as "Sensible Daten" (`sensible-daten` = true).
    /// Also marks every object whose assigned Type itself carries `Sensible Daten = true`.
    pub fn sensitive_entity_ids(&self) -> Result<HashSet<String>> {
        let mut pred_stmt = self.conn.prepare(
            "SELECT p.predicate_id
             FROM predicate_defs p
             JOIN entities e ON e.id = p.predicate_id
             WHERE p.predicate_id = ?1
                OR lower(p.slug) IN ('sensible-daten', 'sensitive-data')
                OR lower(trim(e.title)) IN ('sensible daten', 'sensitive data')",
        )?;
        let pred_ids: Vec<String> = pred_stmt
            .query_map(params![SENSITIVE_DATA_PREDICATE_ID], |r| r.get(0))?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        drop(pred_stmt);

        if pred_ids.is_empty() {
            return Ok(HashSet::new());
        }

        let pred_set: HashSet<String> = pred_ids.into_iter().collect();

        // Walk facts newest-first and keep only the latest non-retracted value per subject
        let mut stmt = self.conn.prepare(
            "SELECT f.subject_id, f.predicate_id, f.value_bool, f.value_text
             FROM facts f
             WHERE f.retracted_at IS NULL
             ORDER BY f.observed_at DESC, f.recorded_at DESC",
        )?;
        let mut seen_subjects: HashSet<String> = HashSet::new();
        let mut direct_sensitive: HashSet<String> = HashSet::new();

        let mut rows = stmt.query([])?;
        while let Some(r) = rows.next()? {
            let pid: String = r.get(1)?;
            if !pred_set.contains(&pid) {
                continue;
            }
            let sid: String = r.get(0)?;
            if !seen_subjects.insert(sid.clone()) {
                continue;
            }
            let val_bool: Option<i64> = r.get(2)?;
            let val_text: Option<String> = r.get(3)?;
            let is_true = match val_bool {
                Some(v) => v != 0,
                None => val_text
                    .as_deref()
                    .map(|s| matches!(s.trim().to_lowercase().as_str(), "true" | "1" | "ja" | "yes"))
                    .unwrap_or(false),
            };
            if is_true {
                direct_sensitive.insert(sid);
            }
        }
        drop(rows);
        drop(stmt);

        if direct_sensitive.is_empty() {
            return Ok(direct_sensitive);
        }

        // Defense-in-depth: if any Type entity is marked sensitive, include all its member objects
        let mut expanded = direct_sensitive.clone();
        let mut et_stmt = self
            .conn
            .prepare("SELECT entity_id, type_id FROM entity_types")?;
        let mut et_rows = et_stmt.query([])?;
        while let Some(r) = et_rows.next()? {
            let eid: String = r.get(0)?;
            let tid: String = r.get(1)?;
            if direct_sensitive.contains(&tid) {
                expanded.insert(eid);
            }
        }
        Ok(expanded)
    }

    pub fn is_entity_sensitive(&self, entity_id: &str) -> Result<bool> {
        let sensitive = self.sensitive_entity_ids()?;
        Ok(sensitive.contains(entity_id))
    }

    pub fn get_attachment_entity_id(&self, attachment_id: &str) -> Result<Option<String>> {
        let res = self
            .conn
            .query_row(
                "SELECT entity_id FROM attachments WHERE id = ?1 AND deleted_at IS NULL",
                params![attachment_id],
                |r| r.get::<_, String>(0),
            )
            .optional()?;
        Ok(res)
    }

    /// Returns all active journal notes (daily `YYYY-MM-DD`, monthly `[Journal ]<Monat> <YYYY>`,
    /// and yearly `Journal <YYYY>`) whose date span overlaps `[from_day, to_day]` (inclusive, `YYYY-MM-DD`).
    pub fn list_journal_notes(
        &self,
        from_day: &str,
        to_day: &str,
    ) -> Result<Vec<crate::models::JournalNoteEntry>> {
        let from_norm = from_day.trim();
        let to_norm = to_day.trim();
        let mut stmt = self.conn.prepare(
            "SELECT DISTINCT e.id, e.title, e.icon, e.doc_json, e.updated_at,
                    (SELECT COUNT(*) FROM attachments a WHERE a.entity_id = e.id AND a.deleted_at IS NULL)
             FROM entities e
             LEFT JOIN entity_types et ON et.entity_id = e.id
             LEFT JOIN entities t ON t.id = et.type_id
             WHERE e.kind = 'object'
               AND e.archived = 0
               AND e.deleted_at IS NULL
               AND (
                    lower(COALESCE(t.title, '')) IN ('journal', 'tagebuch', 'daily journal')
                    OR (length(trim(e.title)) = 10 AND substr(trim(e.title), 5, 1) = '-' AND substr(trim(e.title), 8, 1) = '-')
               )",
        )?;

        let rows = stmt
            .query_map([], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, String>(4)?,
                    r.get::<_, i64>(5)?,
                ))
            })?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        drop(stmt);

        let mut out = Vec::new();
        for (entity_id, title, icon, doc_str, updated_at, attachment_count) in rows {
            let Some((scope, span_start, span_end)) = parse_journal_title_span(&title) else {
                continue;
            };
            if !from_norm.is_empty() && span_end.as_str() < from_norm {
                continue;
            }
            if !to_norm.is_empty() && span_start.as_str() > to_norm {
                continue;
            }
            let doc_json: JsonValue =
                serde_json::from_str(&doc_str).unwrap_or_else(|_| json!({ "type": "doc", "content": [] }));
            out.push(crate::models::JournalNoteEntry {
                entity_id,
                title,
                icon,
                day_key: span_start,
                scope: scope.to_string(),
                doc_json,
                attachment_count,
                updated_at,
            });
        }

        out.sort_by(|a, b| {
            b.day_key
                .cmp(&a.day_key)
                .then_with(|| a.scope.cmp(&b.scope))
                .then_with(|| b.updated_at.cmp(&a.updated_at))
        });
        Ok(out)
    }

    /// If an object that is currently embedded via `seshatEmbed` inside one or more daily journals
    /// (`YYYY-MM-DD`) gets its primary `Datum`/`Date` property updated to another valid day,
    /// automatically move the embed node from the old daily journal(s) to the target daily journal
    /// (creating the target day if needed) and keep leading date prefix + Jahr/Monat in sync.
    fn relocate_embedded_object_on_date_change(
        &self,
        subject_id: &str,
        predicate_id: &str,
        raw_value: &str,
    ) -> Result<()> {
        let pred = self.get_predicate(predicate_id)?;
        if !is_primary_date_predicate(&pred) {
            return Ok(());
        }
        let Some(new_date) = parse_iso_day_value(raw_value) else {
            return Ok(());
        };
        let new_day_key = new_date.format("%Y-%m-%d").to_string();

        let subject = self.get_entity(subject_id)?;
        if subject.kind != EntityKind::Object || subject.archived {
            return Ok(());
        }
        // Daily journals themselves have a Datum property and must not relocate.
        if matches!(
            parse_journal_title_span(&subject.title),
            Some(("daily", _, _))
        ) {
            return Ok(());
        }

        let mut stmt = self.conn.prepare(
            "SELECT id, title, doc_json
             FROM entities
             WHERE kind = 'object'
               AND archived = 0
               AND deleted_at IS NULL
               AND id != ?1
               AND length(trim(title)) = 10
               AND substr(trim(title), 5, 1) = '-'
               AND substr(trim(title), 8, 1) = '-'
               AND instr(doc_json, '\"seshatEmbed\"') > 0
               AND instr(doc_json, ?1) > 0",
        )?;
        let candidates = stmt
            .query_map(params![subject_id], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                ))
            })?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        drop(stmt);

        let mut sources: Vec<(String, String, JsonValue)> = Vec::new();
        for (journal_id, title, doc_str) in candidates {
            let Some(("daily", day_key, _)) = parse_journal_title_span(&title) else {
                continue;
            };
            if day_key == new_day_key {
                continue;
            }
            let Ok(doc_json) = serde_json::from_str::<JsonValue>(&doc_str) else {
                continue;
            };
            if doc_contains_embed(&doc_json, subject_id) {
                sources.push((journal_id, day_key, doc_json));
            }
        }

        if sources.is_empty() {
            return Ok(());
        }

        // 1. Update leading YYYY-MM-DD prefix in the object's title if it matched an old day
        let mut effective_title = subject.title.clone();
        let mut matched_old_date: Option<NaiveDate> = None;
        for (_, old_day_key, _) in &sources {
            if matched_old_date.is_none() {
                matched_old_date = parse_iso_day_value(old_day_key);
            }
            if let Some(updated_title) =
                replace_leading_day_prefix(&effective_title, old_day_key, &new_day_key)
            {
                effective_title = updated_title;
                matched_old_date = parse_iso_day_value(old_day_key);
                break;
            }
        }
        if effective_title != subject.title {
            self.update_entity(UpdateEntityInput {
                id: subject.id.clone(),
                title: Some(effective_title.clone()),
                icon: None,
                color: None,
                doc_json: None,
                archived: None,
            })?;
        }

        // 2. Keep existing Jahr / Monat facts on the object consistent when crossing month/year
        if let Some(old_date) = matched_old_date {
            if old_date.year() != new_date.year() || old_date.month() != new_date.month() {
                self.sync_object_year_month_facts(&subject.id, old_date, new_date)?;
            }
        }

        // 3. Remove the embed from all old daily journals
        let mut preserved_collapsed = false;
        for (source_id, _, mut source_doc) in sources {
            let (removed, first_collapsed) = remove_embed_from_doc(&mut source_doc, subject_id);
            if removed > 0 {
                if let Some(c) = first_collapsed {
                    preserved_collapsed = c;
                }
                self.update_entity(UpdateEntityInput {
                    id: source_id,
                    title: None,
                    icon: None,
                    color: None,
                    doc_json: Some(source_doc),
                    archived: None,
                })?;
            }
        }

        // 4. Ensure target daily journal exists and insert (or refresh) the embed there
        let target_journal = self.ensure_daily_journal_entity(&new_day_key, new_date)?;
        let mut target_doc = target_journal.doc_json.clone();
        if doc_contains_embed(&target_doc, subject_id) {
            if update_embed_attrs_in_doc(&mut target_doc, subject_id, &effective_title, &subject.icon)
            {
                self.update_entity(UpdateEntityInput {
                    id: target_journal.id,
                    title: None,
                    icon: None,
                    color: None,
                    doc_json: Some(target_doc),
                    archived: None,
                })?;
            }
        } else {
            let embed_node = json!({
                "type": "seshatEmbed",
                "attrs": {
                    "entityId": subject.id,
                    "title": effective_title,
                    "icon": subject.icon,
                    "collapsed": preserved_collapsed,
                }
            });
            insert_embed_into_doc(&mut target_doc, embed_node);
            self.update_entity(UpdateEntityInput {
                id: target_journal.id,
                title: None,
                icon: None,
                color: None,
                doc_json: Some(target_doc),
                archived: None,
            })?;
        }

        Ok(())
    }

    fn sync_object_year_month_facts(
        &self,
        subject_id: &str,
        old_date: NaiveDate,
        new_date: NaiveDate,
    ) -> Result<()> {
        let mut stmt = self.conn.prepare(
            "SELECT DISTINCT f.predicate_id
             FROM facts f
             WHERE f.subject_id = ?1 AND f.retracted_at IS NULL",
        )?;
        let active_pred_ids: Vec<String> = stmt
            .query_map(params![subject_id], |r| r.get(0))?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        drop(stmt);

        let observed_at = new_date
            .and_hms_opt(12, 0, 0)
            .map(|dt| dt.and_utc().to_rfc3339());

        for pid in active_pred_ids {
            let Ok(pred) = self.get_predicate(&pid) else {
                continue;
            };
            if pred
                .formula
                .as_deref()
                .map(str::trim)
                .is_some_and(|f| !f.is_empty())
            {
                continue;
            }
            let title_key = pred.title.trim().to_lowercase();
            let slug_key = pred.slug.trim().to_lowercase();

            if old_date.year() != new_date.year()
                && (matches!(title_key.as_str(), "jahr" | "year")
                    || matches!(slug_key.as_str(), "jahr" | "year"))
            {
                match pred.value_type {
                    ValueType::Number => {
                        let _ = self.record_fact(RecordFactInput {
                            subject_id: subject_id.to_string(),
                            predicate_id: pred.id.clone(),
                            value_number: Some(new_date.year() as f64),
                            value_text: None,
                            value_bool: None,
                            value_entity_id: None,
                            observed_at: observed_at.clone(),
                            note: None,
                            meta_json: None,
                            supersedes_fact_id: None,
                        });
                    }
                    ValueType::Text => {
                        let _ = self.record_fact(RecordFactInput {
                            subject_id: subject_id.to_string(),
                            predicate_id: pred.id.clone(),
                            value_number: None,
                            value_text: Some(new_date.year().to_string()),
                            value_bool: None,
                            value_entity_id: None,
                            observed_at: observed_at.clone(),
                            note: None,
                            meta_json: None,
                            supersedes_fact_id: None,
                        });
                    }
                    _ => {}
                }
            } else if old_date.month() != new_date.month()
                && (matches!(title_key.as_str(), "monat" | "month")
                    || matches!(slug_key.as_str(), "monat" | "month"))
            {
                match pred.value_type {
                    ValueType::Number => {
                        let _ = self.record_fact(RecordFactInput {
                            subject_id: subject_id.to_string(),
                            predicate_id: pred.id.clone(),
                            value_number: Some(new_date.month() as f64),
                            value_text: None,
                            value_bool: None,
                            value_entity_id: None,
                            observed_at: observed_at.clone(),
                            note: None,
                            meta_json: None,
                            supersedes_fact_id: None,
                        });
                    }
                    ValueType::Text => {
                        let _ = self.record_fact(RecordFactInput {
                            subject_id: subject_id.to_string(),
                            predicate_id: pred.id.clone(),
                            value_number: None,
                            value_text: Some(german_month_name(new_date.month()).to_string()),
                            value_bool: None,
                            value_entity_id: None,
                            observed_at: observed_at.clone(),
                            note: None,
                            meta_json: None,
                            supersedes_fact_id: None,
                        });
                    }
                    _ => {}
                }
            }
        }
        Ok(())
    }

    pub fn ensure_daily_journal_entity(&self, day_key: &str, date: NaiveDate) -> Result<Entity> {
        let existing_id: Option<(String, i64)> = self
            .conn
            .query_row(
                "SELECT id, archived FROM entities
                 WHERE kind = 'object' AND deleted_at IS NULL AND trim(title) = ?1
                 ORDER BY archived ASC, updated_at DESC
                 LIMIT 1",
                params![day_key],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;

        if let Some((id, archived)) = existing_id {
            if archived != 0 {
                return self.set_entity_archived(&id, false);
            }
            return self.get_entity(&id);
        }

        let journal_type_id: String = match self
            .conn
            .query_row(
                "SELECT id FROM entities
                 WHERE kind = 'type' AND archived = 0 AND deleted_at IS NULL
                   AND lower(trim(title)) IN ('journal', 'tagebuch', 'daily journal')
                 ORDER BY created_at ASC
                 LIMIT 1",
                [],
                |r| r.get::<_, String>(0),
            )
            .optional()?
        {
            Some(id) => id,
            None => {
                let created_type = self.create_entity(CreateEntityInput {
                    kind: EntityKind::Type,
                    title: "Journal".to_string(),
                    icon: Some("📅".to_string()),
                    color: Some("#2563eb".to_string()),
                    type_ids: None,
                    doc_json: None,
                })?;
                created_type.id
            }
        };

        let created = self.create_entity(CreateEntityInput {
            kind: EntityKind::Object,
            title: day_key.to_string(),
            icon: Some("📅".to_string()),
            color: None,
            type_ids: Some(vec![journal_type_id.clone()]),
            doc_json: Some(json!({
                "type": "doc",
                "content": [{ "type": "paragraph" }]
            })),
        })?;

        // Auto-fill standard Journal properties (matching frontend autoFillJournalProperties)
        let predicates = self.list_predicates()?;
        let observed_at = date
            .and_hms_opt(12, 0, 0)
            .map(|dt| dt.and_utc().to_rfc3339());
        let year = date.year();
        let month = date.month();
        let iso_week = date.iso_week().week();
        let month_name = german_month_name(month);
        let weekday_name = german_weekday_name(date.weekday());

        for pred in predicates {
            if pred
                .formula
                .as_deref()
                .map(str::trim)
                .is_some_and(|f| !f.is_empty())
            {
                continue;
            }
            let is_journal_default = pred
                .default_for_type_ids
                .iter()
                .any(|tid| tid == &journal_type_id)
                || pred.default_for_type_id.as_deref() == Some(journal_type_id.as_str());
            let title_key = pred.title.trim().to_lowercase();
            let slug_key = pred.slug.trim().to_lowercase();

            let mut value_number: Option<f64> = None;
            let mut value_text: Option<String> = None;

            if matches!(title_key.as_str(), "jahr" | "year")
                || matches!(slug_key.as_str(), "jahr" | "year")
            {
                match pred.value_type {
                    ValueType::Number => value_number = Some(year as f64),
                    ValueType::Text => value_text = Some(year.to_string()),
                    ValueType::Date => value_text = Some(format!("{year:04}-01-01")),
                    _ => {}
                }
            } else if is_journal_default
                && (matches!(title_key.as_str(), "monat" | "month")
                    || matches!(slug_key.as_str(), "monat" | "month"))
            {
                match pred.value_type {
                    ValueType::Number => value_number = Some(month as f64),
                    ValueType::Text => value_text = Some(month_name.to_string()),
                    _ => {}
                }
            } else if is_journal_default
                && (matches!(title_key.as_str(), "datum" | "date")
                    || matches!(slug_key.as_str(), "datum" | "date"))
            {
                if matches!(pred.value_type, ValueType::Date | ValueType::Text) {
                    value_text = Some(day_key.to_string());
                }
            } else if is_journal_default
                && (matches!(title_key.as_str(), "wochentag" | "weekday")
                    || matches!(slug_key.as_str(), "wochentag" | "weekday"))
            {
                if pred.value_type == ValueType::Text {
                    value_text = Some(weekday_name.to_string());
                }
            } else if is_journal_default
                && (matches!(title_key.as_str(), "kalenderwoche" | "kw")
                    || matches!(slug_key.as_str(), "kalenderwoche" | "kw"))
            {
                match pred.value_type {
                    ValueType::Number => value_number = Some(iso_week as f64),
                    ValueType::Text => value_text = Some(format!("KW {iso_week}")),
                    _ => {}
                }
            }

            if value_number.is_some() || value_text.is_some() {
                let _ = self.record_fact(RecordFactInput {
                    subject_id: created.id.clone(),
                    predicate_id: pred.id,
                    value_number,
                    value_text,
                    value_bool: None,
                    value_entity_id: None,
                    observed_at: observed_at.clone(),
                    note: None,
                    meta_json: None,
                    supersedes_fact_id: None,
                });
            }
        }

        self.get_entity(&created.id)
    }
}

fn is_primary_date_predicate(pred: &PredicateDef) -> bool {
    let t = pred.title.trim().to_lowercase();
    let s = pred.slug.trim().to_lowercase();
    matches!(t.as_str(), "datum" | "date") || matches!(s.as_str(), "datum" | "date")
}

fn parse_iso_day_value(raw: &str) -> Option<NaiveDate> {
    let trimmed = raw.trim();
    if trimmed.len() < 10 {
        return None;
    }
    if trimmed.len() > 10 {
        let sep = trimmed.as_bytes()[10];
        if sep != b'T' && sep != b' ' {
            return None;
        }
    }
    NaiveDate::parse_from_str(&trimmed[..10], "%Y-%m-%d").ok()
}

fn replace_leading_day_prefix(title: &str, old_day: &str, new_day: &str) -> Option<String> {
    let trimmed = title.trim();
    let rest = trimmed.strip_prefix(old_day)?;
    if rest.is_empty()
        || rest.starts_with(|c: char| {
            c.is_whitespace() || matches!(c, '·' | '-' | '/' | ':' | ',')
        })
    {
        Some(format!("{new_day}{rest}"))
    } else {
        None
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

fn german_weekday_name(wd: Weekday) -> &'static str {
    match wd {
        Weekday::Mon => "Montag",
        Weekday::Tue => "Dienstag",
        Weekday::Wed => "Mittwoch",
        Weekday::Thu => "Donnerstag",
        Weekday::Fri => "Freitag",
        Weekday::Sat => "Samstag",
        Weekday::Sun => "Sonntag",
    }
}

fn doc_contains_embed(node: &JsonValue, entity_id: &str) -> bool {
    let Some(obj) = node.as_object() else {
        return false;
    };
    if obj.get("type").and_then(|v| v.as_str()) == Some("seshatEmbed")
        && obj
            .get("attrs")
            .and_then(|a| a.get("entityId"))
            .and_then(|v| v.as_str())
            == Some(entity_id)
    {
        return true;
    }
    if let Some(children) = obj.get("content").and_then(|v| v.as_array()) {
        return children.iter().any(|c| doc_contains_embed(c, entity_id));
    }
    false
}

fn remove_embed_from_doc(node: &mut JsonValue, entity_id: &str) -> (usize, Option<bool>) {
    let Some(obj) = node.as_object_mut() else {
        return (0, None);
    };
    let node_type = obj
        .get("type")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let Some(children) = obj.get_mut("content").and_then(|v| v.as_array_mut()) else {
        return (0, None);
    };

    let mut removed = 0usize;
    let mut first_collapsed: Option<bool> = None;
    let mut kept = Vec::with_capacity(children.len());

    for mut child in children.drain(..) {
        let is_match = child.get("type").and_then(|v| v.as_str()) == Some("seshatEmbed")
            && child
                .get("attrs")
                .and_then(|a| a.get("entityId"))
                .and_then(|v| v.as_str())
                == Some(entity_id);
        if is_match {
            if first_collapsed.is_none() {
                first_collapsed = Some(
                    child
                        .get("attrs")
                        .and_then(|a| a.get("collapsed"))
                        .and_then(|v| v.as_bool())
                        .unwrap_or(false),
                );
            }
            removed += 1;
        } else {
            let (sub_removed, sub_collapsed) = remove_embed_from_doc(&mut child, entity_id);
            removed += sub_removed;
            if first_collapsed.is_none() {
                first_collapsed = sub_collapsed;
            }
            kept.push(child);
        }
    }

    if kept.is_empty()
        && matches!(
            node_type.as_str(),
            "doc"
                | "blockquote"
                | "seshatToggle"
                | "seshatCallout"
                | "listItem"
                | "taskItem"
                | "tableCell"
                | "tableHeader"
        )
    {
        kept.push(json!({ "type": "paragraph" }));
    }

    *children = kept;
    (removed, first_collapsed)
}

fn update_embed_attrs_in_doc(
    node: &mut JsonValue,
    entity_id: &str,
    title: &str,
    icon: &str,
) -> bool {
    let Some(obj) = node.as_object_mut() else {
        return false;
    };
    let mut changed = false;
    if obj.get("type").and_then(|v| v.as_str()) == Some("seshatEmbed") {
        if let Some(attrs) = obj.get_mut("attrs").and_then(|a| a.as_object_mut()) {
            if attrs.get("entityId").and_then(|v| v.as_str()) == Some(entity_id) {
                if attrs.get("title").and_then(|v| v.as_str()) != Some(title) {
                    attrs.insert("title".to_string(), json!(title));
                    changed = true;
                }
                if attrs.get("icon").and_then(|v| v.as_str()) != Some(icon) {
                    attrs.insert("icon".to_string(), json!(icon));
                    changed = true;
                }
            }
        }
    }
    if let Some(children) = obj.get_mut("content").and_then(|v| v.as_array_mut()) {
        for child in children {
            if update_embed_attrs_in_doc(child, entity_id, title, icon) {
                changed = true;
            }
        }
    }
    changed
}

fn is_empty_paragraph(node: &JsonValue) -> bool {
    let Some(obj) = node.as_object() else {
        return false;
    };
    if obj.get("type").and_then(|v| v.as_str()) != Some("paragraph") {
        return false;
    }
    match obj.get("content") {
        None => true,
        Some(JsonValue::Array(arr)) => arr.iter().all(|c| {
            c.get("type").and_then(|v| v.as_str()) == Some("text")
                && c.get("text")
                    .and_then(|v| v.as_str())
                    .map(|s| s.trim().is_empty())
                    .unwrap_or(true)
        }),
        _ => false,
    }
}

fn insert_embed_into_doc(doc: &mut JsonValue, embed_node: JsonValue) {
    if !doc.is_object() {
        *doc = json!({ "type": "doc", "content": [] });
    }
    let obj = doc.as_object_mut().expect("doc is object");
    obj.entry("type".to_string())
        .or_insert_with(|| json!("doc"));
    let content = obj
        .entry("content".to_string())
        .or_insert_with(|| json!([]));
    if !content.is_array() {
        *content = json!([]);
    }
    let arr = content.as_array_mut().expect("content is array");

    if arr.iter().all(is_empty_paragraph) {
        arr.clear();
        arr.push(embed_node);
        arr.push(json!({ "type": "paragraph" }));
    } else if arr.last().is_some_and(is_empty_paragraph) {
        let insert_idx = arr.len() - 1;
        arr.insert(insert_idx, embed_node);
    } else {
        arr.push(embed_node);
        arr.push(json!({ "type": "paragraph" }));
    }
}

fn parse_journal_title_span(title: &str) -> Option<(&'static str, String, String)> {
    let trimmed = title.trim();
    // 1. Exact ISO day: YYYY-MM-DD
    if trimmed.len() == 10 {
        let bytes = trimmed.as_bytes();
        if bytes[4] == b'-'
            && bytes[7] == b'-'
            && trimmed[0..4].chars().all(|c| c.is_ascii_digit())
            && trimmed[5..7].chars().all(|c| c.is_ascii_digit())
            && trimmed[8..10].chars().all(|c| c.is_ascii_digit())
        {
            return Some(("daily", trimmed.to_string(), trimmed.to_string()));
        }
    }

    let lower = trimmed.to_lowercase();
    let stripped = lower
        .strip_prefix("journal ")
        .or_else(|| lower.strip_prefix("tagebuch "))
        .unwrap_or(&lower)
        .trim();

    // 2. Yearly journal: "Journal 2026"
    if stripped.len() == 4
        && stripped.chars().all(|c| c.is_ascii_digit())
        && lower != stripped
    {
        return Some((
            "yearly",
            format!("{stripped}-01-01"),
            format!("{stripped}-12-31"),
        ));
    }

    // 3. Monthly journal: "[Journal ]<Monat> <YYYY>"
    let parts: Vec<&str> = stripped.split_whitespace().collect();
    if parts.len() == 2 && parts[1].len() == 4 && parts[1].chars().all(|c| c.is_ascii_digit()) {
        let month_num = match parts[0] {
            "januar" | "jan" | "january" => Some(1),
            "februar" | "feb" | "february" => Some(2),
            "märz" | "maerz" | "marz" | "mär" | "mar" | "march" => Some(3),
            "april" | "apr" => Some(4),
            "mai" | "may" => Some(5),
            "juni" | "jun" | "june" => Some(6),
            "juli" | "jul" | "july" => Some(7),
            "august" | "aug" => Some(8),
            "september" | "sep" | "sept" => Some(9),
            "oktober" | "okt" | "oct" | "october" => Some(10),
            "november" | "nov" => Some(11),
            "dezember" | "dez" | "dec" | "december" => Some(12),
            _ => None,
        };
        if let Some(m) = month_num {
            let y: i32 = parts[1].parse().ok()?;
            let last_day = match m {
                1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
                4 | 6 | 9 | 11 => 30,
                2 => {
                    if (y % 4 == 0 && y % 100 != 0) || (y % 400 == 0) {
                        29
                    } else {
                        28
                    }
                }
                _ => 30,
            };
            return Some((
                "monthly",
                format!("{y:04}-{m:02}-01"),
                format!("{y:04}-{m:02}-{last_day:02}"),
            ));
        }
    }

    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::seed::seed_demo_data;

    #[test]
    fn seed_and_bitemporal_timeseries_summary() {
        let db = SeshatDb::open_in_memory().expect("in-memory db");
        seed_demo_data(&db).expect("seed");
        assert!(!db.is_empty().unwrap());

        let overview = db.workspace_overview().unwrap();
        let demo_dog = overview
            .entities
            .iter()
            .find(|e| e.title == "Luna")
            .expect("Luna seeded");
        assert_eq!(demo_dog.types.len(), 2);

        let detail = db.get_entity_detail(&demo_dog.id).unwrap();
        let weight_prop = detail
            .properties
            .iter()
            .find(|p| p.predicate.slug == "gewicht")
            .expect("Gewicht property");

        assert_eq!(weight_prop.total_count, 12);
        assert_eq!(
            weight_prop.latest_fact.as_ref().unwrap().value_number,
            Some(11.40)
        );
        assert!(weight_prop.delta.unwrap() < 0.0);
        assert_eq!(weight_prop.sparkline.len(), 12);
    }

    #[test]
    fn quick_capture_parses_and_commits_german_input() {
        let db = SeshatDb::open_in_memory().expect("in-memory db");
        seed_demo_data(&db).expect("seed");

        let preview = db
            .preview_quick_capture("Luna gewicht 11,35 gestern Personenwaage")
            .unwrap();
        assert!(preview.ready);
        assert_eq!(preview.value_number, Some(11.35));
        assert_eq!(preview.note.as_deref(), Some("Personenwaage"));

        let entry = db
            .commit_quick_capture("Luna gewicht 11,35 gestern Personenwaage")
            .unwrap();
        assert_eq!(entry.fact.value_number, Some(11.35));
        assert_eq!(entry.subject.title, "Luna");
        assert_eq!(entry.predicate.slug, "gewicht");

        // Soft retract keeps append-only semantics
        db.retract_fact(&entry.fact.id).unwrap();
        let retracted = db.get_fact(&entry.fact.id).unwrap();
        assert!(retracted.retracted_at.is_some());
    }

    #[test]
    fn cumulative_daily_sum_and_custom_predicate() {
        let db = SeshatDb::open_in_memory().expect("in-memory db");
        seed_demo_data(&db).expect("seed");

        let overview = db.workspace_overview().unwrap();
        let demo_dog = overview
            .entities
            .iter()
            .find(|e| e.title == "Luna")
            .unwrap();
        let food = overview
            .predicates
            .iter()
            .find(|p| p.slug == "futter")
            .unwrap();

        // Add a second feeding today
        db.record_fact(RecordFactInput {
            subject_id: demo_dog.id.clone(),
            predicate_id: food.id.clone(),
            value_number: Some(115.0),
            value_text: None,
            value_bool: None,
            value_entity_id: None,
            observed_at: None,
            note: Some("Abends".into()),
            meta_json: None,
            supersedes_fact_id: None,
        })
        .unwrap();

        let detail = db.get_entity_detail(&demo_dog.id).unwrap();
        let food_prop = detail
            .properties
            .iter()
            .find(|p| p.predicate.slug == "futter")
            .unwrap();
        assert_eq!(food_prop.today_sum, Some(225.0));

        // Create a brand new predicate on the fly
        let temp = db
            .create_predicate(CreatePredicateInput {
                title: "Körpertemperatur".into(),
                slug: None,
                icon: Some("🌡️".into()),
                color: Some("#ef4444".into()),
                value_type: ValueType::Number,
                temporal_mode: TemporalMode::Timeseries,
                unit: Some("°C".into()),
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
        assert_eq!(temp.slug, "koerpertemperatur");
    }

    #[test]
    fn two_devices_sync_offline_facts_without_conflicts() {
        let dev_a = SeshatDb::open_in_memory().unwrap();
        let dev_b = SeshatDb::open_in_memory().unwrap();
        seed_demo_data(&dev_a).unwrap();

        // Simulate server assigning monotonic server_seq to Device A's initial ops
        let mut seq = 0i64;
        let ops_a: Vec<SyncOp> = dev_a
            .pending_sync_ops(500)
            .unwrap()
            .into_iter()
            .map(|mut op| {
                seq += 1;
                op.server_seq = Some(seq);
                op
            })
            .collect();
        let acks: Vec<AckedOp> = ops_a
            .iter()
            .map(|op| AckedOp {
                op_id: op.op_id.clone(),
                server_seq: op.server_seq.unwrap(),
            })
            .collect();
        dev_a.mark_ops_acked(&acks).unwrap();

        // Device B starts empty and pulls everything from server
        let applied = dev_b.apply_remote_ops(&ops_a).unwrap();
        assert!(applied > 10);
        assert_eq!(dev_b.last_pulled_seq().unwrap(), seq);

        // Both devices now weigh Luna OFFLINE concurrently!
        let dog_a = dev_a
            .workspace_overview()
            .unwrap()
            .entities
            .into_iter()
            .find(|e| e.title == "Luna")
            .unwrap();
        let entry_a = dev_a.commit_quick_capture("Luna gewicht 11,36 morgens").unwrap();
        let entry_b = dev_b.commit_quick_capture("Luna gewicht 11,39 abends").unwrap();

        // Exchange offline ops via simulated server
        let mut offline_a = dev_a.pending_sync_ops(50).unwrap();
        let mut offline_b = dev_b.pending_sync_ops(50).unwrap();
        for op in &mut offline_a {
            seq += 1;
            op.server_seq = Some(seq);
        }
        for op in &mut offline_b {
            seq += 1;
            op.server_seq = Some(seq);
        }

        dev_a.apply_remote_ops(&offline_b).unwrap();
        dev_b.apply_remote_ops(&offline_a).unwrap();

        // Both devices must converge with 14 total weight facts (12 seeded + 2 offline)
        let detail_a = dev_a.get_entity_detail(&dog_a.id).unwrap();
        let detail_b = dev_b.get_entity_detail(&dog_a.id).unwrap();
        let w_a = detail_a
            .properties
            .iter()
            .find(|p| p.predicate.slug == "gewicht")
            .unwrap();
        let w_b = detail_b
            .properties
            .iter()
            .find(|p| p.predicate.slug == "gewicht")
            .unwrap();

        assert_eq!(w_a.total_count, 14);
        assert_eq!(w_b.total_count, 14);
        assert!(w_a.recent_facts.iter().any(|f| f.id == entry_b.fact.id));
        assert!(w_b.recent_facts.iter().any(|f| f.id == entry_a.fact.id));
    }

    #[test]
    fn milestone4_archive_delete_predicate_edit_search_backlinks_attachments_export() {
        let dev_a = SeshatDb::open_in_memory().unwrap();
        let dev_b = SeshatDb::open_in_memory().unwrap();
        seed_demo_data(&dev_a).unwrap();

        let ov = dev_a.workspace_overview().unwrap();
        let demo_dog = ov.entities.iter().find(|e| e.title == "Luna").unwrap().clone();
        let weight_pred = ov.predicates.iter().find(|p| p.slug == "gewicht").unwrap().clone();

        // 1. Update predicate (title, unit)
        let edited_pred = dev_a
            .update_predicate(UpdatePredicateInput {
                id: weight_pred.id.clone(),
                title: Some("Körpergewicht".into()),
                slug: None,
                icon: None,
                color: None,
                value_type: None,
                temporal_mode: None,
                unit: Some("kg".into()),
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
                archived: None,
            })
            .unwrap();
        assert_eq!(edited_pred.title, "Körpergewicht");

        // 2. Create second entity with [[Luna]] wiki-link + structured entity_ref fact -> test backlinks
        let vet = dev_a
            .create_entity(CreateEntityInput {
                kind: EntityKind::Object,
                title: "Dr. Sommer".into(),
                icon: Some("🩺".into()),
                color: None,
                type_ids: None,
                doc_json: Some(json!({
                    "type": "doc",
                    "content": [{
                        "type": "paragraph",
                        "content": [{ "type": "text", "text": "Haustierarzt von [[Luna]] seit 2025." }]
                    }]
                })),
            })
            .unwrap();

        let dog_detail = dev_a.get_entity_detail(&demo_dog.id).unwrap();
        assert!(
            dog_detail
                .backlinks
                .iter()
                .any(|b| b.source_entity.id == vet.id && b.source_kind == BacklinkSourceKind::Doc)
        );
        let vet_detail = dev_a.get_entity_detail(&vet.id).unwrap();
        assert!(vet_detail.outgoing_links.iter().any(|e| e.id == demo_dog.id));

        // 3. Attachment upload + roundtrip + search
        let att = dev_a
            .add_attachment(AddAttachmentInput {
                entity_id: demo_dog.id.clone(),
                fact_id: None,
                filename: "impfpass.txt".into(),
                mime_type: "text/plain".into(),
                data_base64: base64_encode(b"Tollwut 2026 gueltig"),
                note: Some("Impfausweis Scan".into()),
            })
            .unwrap();
        assert_eq!(att.size_bytes, 20);
        let loaded = dev_a.get_attachment_data(&att.id).unwrap();
        assert_eq!(base64_decode(&loaded.data_base64).unwrap(), b"Tollwut 2026 gueltig");

        // 4. Global search across entities, docs, facts, attachments
        let hits = dev_a.search_workspace("impfpass", 20).unwrap();
        assert!(hits.iter().any(|h| h.kind == SearchHitKind::Attachment && h.entity_id == demo_dog.id));
        let doc_hits = dev_a.search_workspace("Haustierarzt", 20).unwrap();
        assert!(doc_hits.iter().any(|h| h.kind == SearchHitKind::Entity && h.entity_id == vet.id));

        // 5. Filtered timeline
        let filtered = dev_a
            .list_timeline_filtered(TimelineFilter {
                entity_id: Some(demo_dog.id.clone()),
                predicate_id: Some(weight_pred.id.clone()),
                from: None,
                to: None,
                query: None,
                limit: Some(50),
            })
            .unwrap();
        assert_eq!(filtered.len(), 12);

        // 6. Export JSON, Markdown, CSV
        let json_out = dev_a.export_workspace_json().unwrap();
        assert!(json_out.contains("seshat-export-v1"));
        assert!(json_out.contains("impfpass.txt"));
        let md_out = dev_a.export_entity_markdown(&demo_dog.id).unwrap();
        assert!(md_out.contains("# 🐕 Luna"));
        assert!(md_out.contains("Dr. Sommer"));
        let csv_out = dev_a.export_facts_csv(Some(&demo_dog.id), Some(&weight_pred.id)).unwrap();
        assert!(csv_out.lines().count() >= 13);

        // 7. Archive + Delete entity and sync everything to Device B
        let temp_entity = dev_a
            .create_entity(CreateEntityInput {
                kind: EntityKind::Object,
                title: "Temporär".into(),
                icon: None,
                color: None,
                type_ids: None,
                doc_json: None,
            })
            .unwrap();
        dev_a.set_entity_archived(&vet.id, true).unwrap();
        dev_a.delete_entity(&temp_entity.id).unwrap();

        let mut seq = 0i64;
        let ops: Vec<SyncOp> = dev_a
            .pending_sync_ops(1000)
            .unwrap()
            .into_iter()
            .map(|mut op| {
                seq += 1;
                op.server_seq = Some(seq);
                op
            })
            .collect();
        dev_b.apply_remote_ops(&ops).unwrap();

        let ov_b = dev_b.workspace_overview().unwrap();
        assert!(ov_b.archived_entities.iter().any(|e| e.id == vet.id));
        assert!(!ov_b.entities.iter().any(|e| e.id == temp_entity.id));
        assert!(dev_b.get_entity(&temp_entity.id).is_err());
        assert_eq!(
            dev_b.get_predicate(&weight_pred.id).unwrap().title,
            "Körpergewicht"
        );
        let att_b = dev_b.get_attachment_data(&att.id).unwrap();
        assert_eq!(att_b.meta.sha256, att.sha256);
    }

    #[test]
    fn at_mention_nodes_produce_backlinks_even_after_rename() {
        let db = SeshatDb::open_in_memory().unwrap();
        let shop = db
            .create_entity(CreateEntityInput {
                kind: EntityKind::Object,
                title: "Fressnapf".into(),
                icon: Some("🏪".into()),
                color: None,
                type_ids: None,
                doc_json: None,
            })
            .unwrap();

        let item = db
            .create_entity(CreateEntityInput {
                kind: EntityKind::Object,
                title: "Rinti 800g".into(),
                icon: Some("🛒".into()),
                color: None,
                type_ids: None,
                doc_json: Some(json!({
                    "type": "doc",
                    "content": [{
                        "type": "paragraph",
                        "content": [
                            { "type": "text", "text": "Gekauft bei " },
                            {
                                "type": "seshatMention",
                                "attrs": { "id": shop.id, "label": "Fressnapf", "icon": "🏪" }
                            }
                        ]
                    }]
                })),
            })
            .unwrap();

        // Rename shop — UUID-based @-mention backlink must still resolve!
        db.update_entity(UpdateEntityInput {
            id: shop.id.clone(),
            title: Some("Fressnapf XXL".into()),
            icon: None,
            color: None,
            doc_json: None,
            archived: None,
        })
        .unwrap();

        let shop_detail = db.get_entity_detail(&shop.id).unwrap();
        assert!(shop_detail
            .backlinks
            .iter()
            .any(|b| b.source_entity.id == item.id && b.source_kind == BacklinkSourceKind::Doc));

        let item_detail = db.get_entity_detail(&item.id).unwrap();
        assert!(item_detail
            .outgoing_links
            .iter()
            .any(|e| e.id == shop.id && e.title == "Fressnapf XXL"));
    }

    #[test]
    fn predicate_target_type_id_persists_and_syncs() {
        let dev_a = SeshatDb::open_in_memory().unwrap();
        let dev_b = SeshatDb::open_in_memory().unwrap();

        let type_article = dev_a
            .create_entity(CreateEntityInput {
                kind: EntityKind::Type,
                title: "Artikel".into(),
                icon: Some("🛒".into()),
                color: None,
                type_ids: None,
                doc_json: None,
            })
            .unwrap();
        let type_seller = dev_a
            .create_entity(CreateEntityInput {
                kind: EntityKind::Type,
                title: "Verkäufer".into(),
                icon: Some("🏪".into()),
                color: None,
                type_ids: None,
                doc_json: None,
            })
            .unwrap();

        let seller_pred = dev_a
            .create_predicate(CreatePredicateInput {
                title: "Verkäufer".into(),
                slug: Some("verkaeufer".into()),
                icon: Some("🏪".into()),
                color: None,
                value_type: ValueType::EntityRef,
                temporal_mode: TemporalMode::Snapshot,
                unit: None,
                default_for_type_id: Some(type_article.id.clone()),
                default_for_type_ids: None,
                target_type_id: Some(type_seller.id.clone()),
                target_type_ids: Some(vec![type_seller.id.clone(), type_article.id.clone()]),
                formula: None,
                inverse_label: None,
                cardinality: None,
                show_as_tab: None,
                hide_when_empty: None,
            options: None,
            })
            .unwrap();
        assert_eq!(seller_pred.target_type_ids.len(), 2);
        assert!(seller_pred.target_type_ids.contains(&type_seller.id));
        assert!(seller_pred.target_type_ids.contains(&type_article.id));

        let mut seq = 0i64;
        let ops: Vec<SyncOp> = dev_a
            .pending_sync_ops(200)
            .unwrap()
            .into_iter()
            .map(|mut op| {
                seq += 1;
                op.server_seq = Some(seq);
                op
            })
            .collect();
        dev_b.apply_remote_ops(&ops).unwrap();

        let synced_pred = dev_b.get_predicate(&seller_pred.id).unwrap();
        assert_eq!(synced_pred.target_type_ids.len(), 2);
        assert!(synced_pred.target_type_ids.contains(&type_seller.id));
        assert!(synced_pred.target_type_ids.contains(&type_article.id));
    }

    #[test]
    fn fixed_mode_keeps_single_active_value_on_correction() {
        let db = SeshatDb::open_in_memory().unwrap();
        let item = db
            .create_entity(CreateEntityInput {
                kind: EntityKind::Object,
                title: "Akku-Bohrer".into(),
                icon: Some("🛒".into()),
                color: None,
                type_ids: None,
                doc_json: None,
            })
            .unwrap();
        let price = db
            .create_predicate(CreatePredicateInput {
                title: "Kaufpreis".into(),
                slug: Some("kaufpreis".into()),
                icon: Some("💶".into()),
                color: None,
                value_type: ValueType::Number,
                temporal_mode: TemporalMode::Fixed,
                unit: Some("€".into()),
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

        let first = db
            .record_fact(RecordFactInput {
                subject_id: item.id.clone(),
                predicate_id: price.id.clone(),
                value_number: Some(99.0),
                value_text: None,
                value_bool: None,
                value_entity_id: None,
                observed_at: None,
                note: None,
                meta_json: None,
                supersedes_fact_id: None,
            })
            .unwrap();

        let corrected = db
            .record_fact(RecordFactInput {
                subject_id: item.id.clone(),
                predicate_id: price.id.clone(),
                value_number: Some(89.99),
                value_text: None,
                value_bool: None,
                value_entity_id: None,
                observed_at: None,
                note: None,
                meta_json: None,
                supersedes_fact_id: None,
            })
            .unwrap();

        assert_eq!(corrected.supersedes_fact_id.as_deref(), Some(first.id.as_str()));
        assert!(db.get_fact(&first.id).unwrap().retracted_at.is_some());

        let detail = db.get_entity_detail(&item.id).unwrap();
        let prop = detail
            .properties
            .iter()
            .find(|p| p.predicate.id == price.id)
            .unwrap();
        assert_eq!(prop.total_count, 1);
        assert_eq!(prop.latest_fact.as_ref().unwrap().value_number, Some(89.99));
    }

    #[test]
    fn predicate_can_be_default_for_multiple_types_and_syncs() {
        let dev_a = SeshatDb::open_in_memory().unwrap();
        let dev_b = SeshatDb::open_in_memory().unwrap();

        let t_seller = dev_a
            .create_entity(CreateEntityInput {
                kind: EntityKind::Type,
                title: "Verkäufer".into(),
                icon: Some("🏪".into()),
                color: None,
                type_ids: None,
                doc_json: None,
            })
            .unwrap();
        let t_place = dev_a
            .create_entity(CreateEntityInput {
                kind: EntityKind::Type,
                title: "Ort".into(),
                icon: Some("📍".into()),
                color: None,
                type_ids: None,
                doc_json: None,
            })
            .unwrap();

        let website = dev_a
            .create_predicate(CreatePredicateInput {
                title: "Website".into(),
                slug: Some("website".into()),
                icon: Some("🔗".into()),
                color: None,
                value_type: ValueType::Text,
                temporal_mode: TemporalMode::Snapshot,
                unit: None,
                default_for_type_id: None,
                default_for_type_ids: Some(vec![t_seller.id.clone(), t_place.id.clone()]),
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
        assert_eq!(website.default_for_type_ids.len(), 2);

        let shop = dev_a
            .create_entity(CreateEntityInput {
                kind: EntityKind::Object,
                title: "Fressnapf".into(),
                icon: Some("🏪".into()),
                color: None,
                type_ids: Some(vec![t_seller.id.clone()]),
                doc_json: None,
            })
            .unwrap();
        let park = dev_a
            .create_entity(CreateEntityInput {
                kind: EntityKind::Object,
                title: "Stadtpark".into(),
                icon: Some("📍".into()),
                color: None,
                type_ids: Some(vec![t_place.id.clone()]),
                doc_json: None,
            })
            .unwrap();

        assert!(dev_a
            .get_entity_detail(&shop.id)
            .unwrap()
            .properties
            .iter()
            .any(|p| p.predicate.id == website.id));
        assert!(dev_a
            .get_entity_detail(&park.id)
            .unwrap()
            .properties
            .iter()
            .any(|p| p.predicate.id == website.id));

        // Sync to Device B and confirm both types are preserved
        let mut seq = 0i64;
        let ops: Vec<SyncOp> = dev_a
            .pending_sync_ops(200)
            .unwrap()
            .into_iter()
            .map(|mut op| {
                seq += 1;
                op.server_seq = Some(seq);
                op
            })
            .collect();
        dev_b.apply_remote_ops(&ops).unwrap();

        let synced = dev_b.get_predicate(&website.id).unwrap();
        assert_eq!(synced.default_for_type_ids.len(), 2);
        assert!(synced.default_for_type_ids.contains(&t_seller.id));
        assert!(synced.default_for_type_ids.contains(&t_place.id));
    }

    #[test]
    fn entity_revision_history_lists_deduplicates_and_restores_cleanly() {
        let db = SeshatDb::open_in_memory().unwrap();
        let ent = db
            .create_entity(CreateEntityInput {
                kind: EntityKind::Object,
                title: "Journal Test".into(),
                icon: Some("📅".into()),
                color: None,
                type_ids: None,
                doc_json: Some(json!({
                    "type": "doc",
                    "content": [{ "type": "paragraph", "content": [{ "type": "text", "text": "Erste Zeile" }] }]
                })),
            })
            .unwrap();

        // Update 1: add second line
        db.update_entity(UpdateEntityInput {
            id: ent.id.clone(),
            title: None,
            icon: None,
            color: None,
            doc_json: Some(json!({
                "type": "doc",
                "content": [
                    { "type": "paragraph", "content": [{ "type": "text", "text": "Erste Zeile" }] },
                    { "type": "paragraph", "content": [{ "type": "text", "text": "Wichtige Notiz" }] }
                ]
            })),
            archived: None,
        })
        .unwrap();

        // Update 2: identical doc (e.g., icon change only) should be deduplicated
        db.update_entity(UpdateEntityInput {
            id: ent.id.clone(),
            title: None,
            icon: Some("📝".into()),
            color: None,
            doc_json: None,
            archived: None,
        })
        .unwrap();

        // Update 3: accidental deletion
        db.update_entity(UpdateEntityInput {
            id: ent.id.clone(),
            title: None,
            icon: None,
            color: None,
            doc_json: Some(json!({
                "type": "doc",
                "content": [{ "type": "paragraph", "content": [{ "type": "text", "text": "Leer" }] }]
            })),
            archived: None,
        })
        .unwrap();

        let revs = db.list_entity_revisions(&ent.id, 50).unwrap();
        assert_eq!(revs.len(), 3);
        assert_eq!(revs[0].plain_text, "Leer");
        assert!(revs[0].delta_chars < 0);
        assert!(revs[1].plain_text.contains("Wichtige Notiz"));
        assert_eq!(revs[2].plain_text, "Erste Zeile");

        // Restore version 1 (with "Wichtige Notiz")
        let restored = db
            .restore_entity_revision(&ent.id, &revs[1].op_id, false)
            .unwrap();
        assert!(extract_doc_text(&restored.doc_json).contains("Wichtige Notiz"));

        // Pre-restore state ("Leer") is still preserved in history
        let revs_after = db.list_entity_revisions(&ent.id, 50).unwrap();
        assert_eq!(revs_after.len(), 4);
        assert!(revs_after[0].plain_text.contains("Wichtige Notiz"));
        assert_eq!(revs_after[1].plain_text, "Leer");
    }

    #[test]
    fn two_devices_concurrent_non_overlapping_note_edits_auto_merge_and_converge() {
        let dev_pc = SeshatDb::open_in_memory().unwrap();
        let dev_phone = SeshatDb::open_in_memory().unwrap();
        let server_view = SeshatDb::open_in_memory().unwrap();

        let p = |t: &str| json!({ "type": "paragraph", "content": [{ "type": "text", "text": t }] });

        let note = dev_pc
            .create_entity(CreateEntityInput {
                kind: EntityKind::Object,
                title: "Journal 2026-12-26".into(),
                icon: Some("📅".into()),
                color: None,
                type_ids: None,
                doc_json: Some(json!({
                    "type": "doc",
                    "content": [p("Frühstück"), p("Mittagessen"), p("Abendessen")]
                })),
            })
            .unwrap();

        // Sync initial note to server & phone
        let mut seq = 0i64;
        let init_ops: Vec<SyncOp> = dev_pc
            .pending_sync_ops(50)
            .unwrap()
            .into_iter()
            .map(|mut op| {
                seq += 1;
                op.server_seq = Some(seq);
                op
            })
            .collect();
        dev_pc
            .mark_ops_acked(
                &init_ops
                    .iter()
                    .map(|o| AckedOp {
                        op_id: o.op_id.clone(),
                        server_seq: o.server_seq.unwrap(),
                    })
                    .collect::<Vec<_>>(),
            )
            .unwrap();
        server_view.apply_remote_ops(&init_ops).unwrap();
        dev_phone.apply_remote_ops(&init_ops).unwrap();

        // Offline concurrent edits: PC edits first line + appends; Phone edits last line
        dev_pc
            .update_entity(UpdateEntityInput {
                id: note.id.clone(),
                title: None,
                icon: None,
                color: None,
                doc_json: Some(json!({
                    "type": "doc",
                    "content": [p("Frühstück mit Kaffee"), p("Mittagessen"), p("Abendessen"), p("PC Nachtrag")]
                })),
                archived: None,
            })
            .unwrap();

        dev_phone
            .update_entity(UpdateEntityInput {
                id: note.id.clone(),
                title: None,
                icon: None,
                color: None,
                doc_json: Some(json!({
                    "type": "doc",
                    "content": [p("Frühstück"), p("Mittagessen"), p("Abendessen unterwegs")]
                })),
                archived: None,
            })
            .unwrap();

        let pc_ops: Vec<SyncOp> = dev_pc
            .pending_sync_ops(50)
            .unwrap()
            .into_iter()
            .map(|mut op| {
                seq += 1;
                op.server_seq = Some(seq);
                op
            })
            .collect();
        let phone_ops: Vec<SyncOp> = dev_phone
            .pending_sync_ops(50)
            .unwrap()
            .into_iter()
            .map(|mut op| {
                seq += 1;
                op.server_seq = Some(seq);
                op
            })
            .collect();

        // Apply in DIFFERENT arrival orders across all 3 nodes
        server_view.apply_remote_ops(&pc_ops).unwrap();
        server_view.apply_remote_ops(&phone_ops).unwrap();
        dev_pc.apply_remote_ops(&phone_ops).unwrap();
        dev_phone.apply_remote_ops(&pc_ops).unwrap();

        let d_pc = dev_pc.get_entity_detail(&note.id).unwrap();
        let d_phone = dev_phone.get_entity_detail(&note.id).unwrap();
        let d_srv = server_view.get_entity_detail(&note.id).unwrap();

        // All 3 nodes converge bit-identically with ZERO conflict and ALL edits preserved!
        assert_eq!(d_pc.entity.doc_json, d_phone.entity.doc_json);
        assert_eq!(d_pc.entity.doc_json, d_srv.entity.doc_json);
        assert!(d_pc.conflict.is_none());
        assert!(d_phone.conflict.is_none());
        let text = extract_doc_text(&d_pc.entity.doc_json);
        assert!(text.contains("Frühstück mit Kaffee"));
        assert!(text.contains("Abendessen unterwegs"));
        assert!(text.contains("PC Nachtrag"));
    }

    #[test]
    fn two_devices_same_block_conflict_marks_inline_and_resolves_across_devices() {
        let dev_pc = SeshatDb::open_in_memory().unwrap();
        let dev_phone = SeshatDb::open_in_memory().unwrap();
        let p = |t: &str| json!({ "type": "paragraph", "content": [{ "type": "text", "text": t }] });

        let note = dev_pc
            .create_entity(CreateEntityInput {
                kind: EntityKind::Object,
                title: "Tierarzt".into(),
                icon: Some("🐶".into()),
                color: None,
                type_ids: None,
                doc_json: Some(json!({
                    "type": "doc",
                    "content": [p("Termin"), p("Notizen")]
                })),
            })
            .unwrap();

        let mut seq = 0i64;
        let init_ops: Vec<SyncOp> = dev_pc
            .pending_sync_ops(50)
            .unwrap()
            .into_iter()
            .map(|mut op| {
                seq += 1;
                op.server_seq = Some(seq);
                op
            })
            .collect();
        dev_pc
            .mark_ops_acked(
                &init_ops
                    .iter()
                    .map(|o| AckedOp {
                        op_id: o.op_id.clone(),
                        server_seq: o.server_seq.unwrap(),
                    })
                    .collect::<Vec<_>>(),
            )
            .unwrap();
        dev_phone.apply_remote_ops(&init_ops).unwrap();

        // Both edit the exact same paragraph differently
        dev_pc
            .update_entity(UpdateEntityInput {
                id: note.id.clone(),
                title: None,
                icon: None,
                color: None,
                doc_json: Some(json!({
                    "type": "doc",
                    "content": [p("Termin 14:00"), p("Notizen")]
                })),
                archived: None,
            })
            .unwrap();
        dev_phone
            .update_entity(UpdateEntityInput {
                id: note.id.clone(),
                title: None,
                icon: None,
                color: None,
                doc_json: Some(json!({
                    "type": "doc",
                    "content": [p("Termin 15:30"), p("Notizen")]
                })),
                archived: None,
            })
            .unwrap();

        let pc_ops: Vec<SyncOp> = dev_pc
            .pending_sync_ops(50)
            .unwrap()
            .into_iter()
            .map(|mut op| {
                seq += 1;
                op.server_seq = Some(seq);
                op
            })
            .collect();
        let phone_ops: Vec<SyncOp> = dev_phone
            .pending_sync_ops(50)
            .unwrap()
            .into_iter()
            .map(|mut op| {
                seq += 1;
                op.server_seq = Some(seq);
                op
            })
            .collect();
        dev_pc
            .mark_ops_acked(
                &pc_ops
                    .iter()
                    .map(|o| AckedOp {
                        op_id: o.op_id.clone(),
                        server_seq: o.server_seq.unwrap(),
                    })
                    .collect::<Vec<_>>(),
            )
            .unwrap();
        dev_phone
            .mark_ops_acked(
                &phone_ops
                    .iter()
                    .map(|o| AckedOp {
                        op_id: o.op_id.clone(),
                        server_seq: o.server_seq.unwrap(),
                    })
                    .collect::<Vec<_>>(),
            )
            .unwrap();

        dev_pc.apply_remote_ops(&phone_ops).unwrap();
        dev_phone.apply_remote_ops(&pc_ops).unwrap();

        let d_pc = dev_pc.get_entity_detail(&note.id).unwrap();
        let d_phone = dev_phone.get_entity_detail(&note.id).unwrap();

        // Both devices converge to the exact same conflict-marked doc and flag the conflict
        assert_eq!(d_pc.entity.doc_json, d_phone.entity.doc_json);
        let conflict = d_pc.conflict.as_ref().expect("conflict should be recorded");
        assert_eq!(conflict.conflict_count, 1);
        assert_eq!(conflict.branches.len(), 2);
        assert!(extract_doc_text(&d_pc.entity.doc_json).contains("⚡ Konflikt:"));

        // List overview flags has_conflict
        let overview = dev_pc.workspace_overview().unwrap();
        assert!(overview.entities.iter().any(|e| e.id == note.id && e.has_conflict));

        // Resolve on PC using keep_both (strips conflict marker cleanly)
        let resolved = dev_pc
            .resolve_entity_conflict(&note.id, "keep_both", None, None)
            .unwrap();
        let resolved_text = extract_doc_text(&resolved.doc_json);
        assert!(!resolved_text.contains("⚡ Konflikt"));
        assert!(resolved_text.contains("Termin 14:00"));
        assert!(resolved_text.contains("Termin 15:30"));
        assert!(dev_pc.get_entity_detail(&note.id).unwrap().conflict.is_none());

        // Sync resolution to Phone -> Phone also clears conflict and matches PC!
        let res_ops: Vec<SyncOp> = dev_pc
            .pending_sync_ops(50)
            .unwrap()
            .into_iter()
            .map(|mut op| {
                seq += 1;
                op.server_seq = Some(seq);
                op
            })
            .collect();
        dev_phone.apply_remote_ops(&res_ops).unwrap();
        let d_phone_after = dev_phone.get_entity_detail(&note.id).unwrap();
        assert!(d_phone_after.conflict.is_none());
        assert_eq!(d_phone_after.entity.doc_json, resolved.doc_json);
    }

    #[test]
    fn type_database_view_returns_latest_property_values_and_predicates() {
        let db = SeshatDb::open_in_memory().unwrap();
        let t_item = db
            .create_entity(CreateEntityInput {
                kind: EntityKind::Type,
                title: "Artikel".into(),
                icon: Some("🛒".into()),
                color: None,
                type_ids: None,
                doc_json: None,
            })
            .unwrap();
        let p_status = db
            .create_predicate(CreatePredicateInput {
                title: "Status".into(),
                icon: Some("🏷️".into()),
                color: None,
                slug: Some("status".into()),
                value_type: ValueType::Text,
                temporal_mode: TemporalMode::Snapshot,
                unit: None,
                default_for_type_id: Some(t_item.id.clone()),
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
        let p_price = db
            .create_predicate(CreatePredicateInput {
                title: "Preis".into(),
                icon: Some("💶".into()),
                color: None,
                slug: Some("preis".into()),
                value_type: ValueType::Number,
                temporal_mode: TemporalMode::Snapshot,
                unit: Some("€".into()),
                default_for_type_id: Some(t_item.id.clone()),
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
        let obj = db
            .create_entity(CreateEntityInput {
                kind: EntityKind::Object,
                title: "Wintermantel".into(),
                icon: Some("🧥".into()),
                color: None,
                type_ids: Some(vec![t_item.id.clone()]),
                doc_json: None,
            })
            .unwrap();
        db.record_fact(RecordFactInput {
            subject_id: obj.id.clone(),
            predicate_id: p_status.id.clone(),
            value_number: None,
            value_text: Some("Bestellt".into()),
            value_bool: None,
            value_entity_id: None,
            observed_at: Some("2026-12-20T10:00:00Z".into()),
            note: None,
            meta_json: None,
            supersedes_fact_id: None,
        })
        .unwrap();
        db.record_fact(RecordFactInput {
            subject_id: obj.id.clone(),
            predicate_id: p_status.id.clone(),
            value_number: None,
            value_text: Some("Geliefert".into()),
            value_bool: None,
            value_entity_id: None,
            observed_at: Some("2026-12-25T10:00:00Z".into()),
            note: None,
            meta_json: None,
            supersedes_fact_id: None,
        })
        .unwrap();
        db.record_fact(RecordFactInput {
            subject_id: obj.id.clone(),
            predicate_id: p_price.id.clone(),
            value_number: Some(49.9),
            value_text: None,
            value_bool: None,
            value_entity_id: None,
            observed_at: Some("2026-12-20T10:00:00Z".into()),
            note: None,
            meta_json: None,
            supersedes_fact_id: None,
        })
        .unwrap();

        let view = db.get_type_database_view(&t_item.id).unwrap();
        assert_eq!(view.predicates.len(), 2);
        assert_eq!(view.rows.len(), 1);
        assert_eq!(
            view.rows[0]
                .values
                .get(&p_status.id)
                .and_then(|v| v.value_text.as_deref()),
            Some("Geliefert")
        );
        assert_eq!(
            view.rows[0]
                .values
                .get(&p_price.id)
                .and_then(|v| v.value_number),
            Some(49.9)
        );
    }

    #[test]
    fn attachment_extracted_text_indexes_in_search_and_syncs_across_devices() {
        let dev_a = SeshatDb::open_in_memory().unwrap();
        let dev_b = SeshatDb::open_in_memory().unwrap();

        let ent = dev_a
            .create_entity(CreateEntityInput {
                kind: EntityKind::Object,
                title: "Tierarzt Akte".into(),
                icon: Some("🩺".into()),
                color: None,
                type_ids: None,
                doc_json: None,
            })
            .unwrap();

        let att = dev_a
            .add_attachment(AddAttachmentInput {
                entity_id: ent.id.clone(),
                fact_id: None,
                filename: "befund.txt".into(),
                mime_type: "text/plain".into(),
                data_base64: base64_encode(b"Blutbild unauffaellig, Kontrolle in 6 Monaten"),
                note: None,
            })
            .unwrap();
        assert!(att
            .extracted_text
            .as_deref()
            .unwrap_or("")
            .contains("Blutbild unauffaellig"));

        // Search finds attachment by extracted text
        let hits = dev_a.search_workspace("Blutbild", 20).unwrap();
        assert!(hits
            .iter()
            .any(|h| h.kind == SearchHitKind::Attachment && h.snippet.contains("Blutbild")));

        // Update OCR text and sync to device B
        let updated = dev_a
            .update_attachment_text(&att.id, Some("Ultraschall Befund: alles bestens".into()))
            .unwrap();
        assert_eq!(
            updated.extracted_text.as_deref(),
            Some("Ultraschall Befund: alles bestens")
        );

        let ops = dev_a.pending_sync_ops(100).unwrap();
        dev_b.apply_remote_ops(&ops).unwrap();

        let b_hits = dev_b.search_workspace("Ultraschall", 20).unwrap();
        assert!(b_hits
            .iter()
            .any(|h| h.kind == SearchHitKind::Attachment && h.snippet.contains("Ultraschall")));
    }

    #[test]
    fn computed_property_evaluates_in_detail_table_and_syncs_across_devices() {
        let dev_a = SeshatDb::open_in_memory().unwrap();
        let dev_b = SeshatDb::open_in_memory().unwrap();

        let t_person = dev_a
            .create_entity(CreateEntityInput {
                kind: EntityKind::Type,
                title: "Person".into(),
                icon: Some("👤".into()),
                color: None,
                type_ids: None,
                doc_json: None,
            })
            .unwrap();
        let p_bday = dev_a
            .create_predicate(CreatePredicateInput {
                title: "Geburtsdatum".into(),
                slug: Some("geburtsdatum".into()),
                icon: Some("🎂".into()),
                color: None,
                value_type: ValueType::Date,
                temporal_mode: TemporalMode::Fixed,
                unit: None,
                default_for_type_id: Some(t_person.id.clone()),
                default_for_type_ids: Some(vec![t_person.id.clone()]),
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

        // Built-in computed predicate "Alter" automatically attaches to Person (which has geburtsdatum)
        let p_age = dev_a.ensure_builtin_computed_predicates().unwrap();
        assert_eq!(p_age.id, AGE_PREDICATE_ID);
        assert_eq!(p_age.formula.as_deref(), Some("age(geburtsdatum)"));
        assert!(p_age.default_for_type_ids.contains(&t_person.id));

        // Custom computed formula: days_until_anniversary(geburtsdatum)
        let p_countdown = dev_a
            .create_predicate(CreatePredicateInput {
                title: "Tage bis Geburtstag".into(),
                slug: Some("tage-bis-geburtstag".into()),
                icon: Some("⏳".into()),
                color: None,
                value_type: ValueType::Number,
                temporal_mode: TemporalMode::Snapshot,
                unit: Some("Tage".into()),
                default_for_type_id: Some(t_person.id.clone()),
                default_for_type_ids: Some(vec![t_person.id.clone()]),
                target_type_id: None,
                target_type_ids: None,
                formula: Some("days_until_anniversary(geburtsdatum)".into()),
                inverse_label: None,
                cardinality: None,
                show_as_tab: None,
                hide_when_empty: None,
            options: None,
            })
            .unwrap();

        // Invalid formula must be rejected
        assert!(dev_a
            .create_predicate(CreatePredicateInput {
                title: "Kaputt".into(),
                slug: Some("kaputt".into()),
                icon: None,
                color: None,
                value_type: ValueType::Number,
                temporal_mode: TemporalMode::Snapshot,
                unit: None,
                default_for_type_id: None,
                default_for_type_ids: None,
                target_type_id: None,
                target_type_ids: None,
                formula: Some("not_a_func(x)".into()),
                inverse_label: None,
                cardinality: None,
                show_as_tab: None,
                hide_when_empty: None,
            options: None,
            })
            .is_err());

        let alice = dev_a
            .create_entity(CreateEntityInput {
                kind: EntityKind::Object,
                title: "Alice".into(),
                icon: Some("👤".into()),
                color: None,
                type_ids: Some(vec![t_person.id.clone()]),
                doc_json: None,
            })
            .unwrap();
        dev_a
            .record_fact(RecordFactInput {
                subject_id: alice.id.clone(),
                predicate_id: p_bday.id.clone(),
                value_number: None,
                value_text: Some("2000-01-01".into()),
                value_bool: None,
                value_entity_id: None,
                observed_at: None,
                note: None,
                meta_json: None,
                supersedes_fact_id: None,
            })
            .unwrap();

        // Manual writes to computed properties must be rejected
        assert!(dev_a
            .record_fact(RecordFactInput {
                subject_id: alice.id.clone(),
                predicate_id: p_age.id.clone(),
                value_number: Some(99.0),
                value_text: None,
                value_bool: None,
                value_entity_id: None,
                observed_at: None,
                note: None,
                meta_json: None,
                supersedes_fact_id: None,
            })
            .is_err());

        // Check EntityDetail evaluates both computed properties live
        let detail = dev_a.get_entity_detail(&alice.id).unwrap();
        let age_summary = detail
            .properties
            .iter()
            .find(|p| p.predicate.id == p_age.id)
            .expect("Alter property missing");
        let age_num = age_summary
            .latest_fact
            .as_ref()
            .and_then(|f| f.value_number)
            .expect("Alter value_number missing");
        assert!(age_num >= 24.0 && age_num <= 100.0);

        let cd_summary = detail
            .properties
            .iter()
            .find(|p| p.predicate.id == p_countdown.id)
            .expect("Countdown property missing");
        let cd_num = cd_summary
            .latest_fact
            .as_ref()
            .and_then(|f| f.value_number)
            .expect("Countdown value_number missing");
        assert!((0.0..=366.0).contains(&cd_num));

        // Check TypeDatabaseView includes computed values for table display & sorting
        let db_view = dev_a.get_type_database_view(&t_person.id).unwrap();
        let row = db_view
            .rows
            .iter()
            .find(|r| r.entity_id == alice.id)
            .expect("Alice row missing");
        assert_eq!(
            row.values.get(&p_age.id).and_then(|v| v.value_number),
            Some(age_num)
        );
        assert_eq!(
            row.values.get(&p_countdown.id).and_then(|v| v.value_number),
            Some(cd_num)
        );

        // Sync to device B and verify formulas & computed values match identically
        let ops = dev_a.pending_sync_ops(200).unwrap();
        dev_b.apply_remote_ops(&ops).unwrap();
        let synced_pred = dev_b.get_predicate(&p_countdown.id).unwrap();
        assert_eq!(
            synced_pred.formula.as_deref(),
            Some("days_until_anniversary(geburtsdatum)")
        );
        let detail_b = dev_b.get_entity_detail(&alice.id).unwrap();
        let age_b = detail_b
            .properties
            .iter()
            .find(|p| p.predicate.id == p_age.id)
            .and_then(|p| p.latest_fact.as_ref())
            .and_then(|f| f.value_number);
        assert_eq!(age_b, Some(age_num));
    }

    #[test]
    fn embedded_object_relocates_between_daily_journals_on_date_change() {
        let dev_a = SeshatDb::open_in_memory().unwrap();
        let dev_b = SeshatDb::open_in_memory().unwrap();

        let t_journal = dev_a
            .create_entity(CreateEntityInput {
                kind: EntityKind::Type,
                title: "Journal".into(),
                icon: Some("📅".into()),
                color: Some("#2563eb".into()),
                type_ids: None,
                doc_json: None,
            })
            .unwrap();
        let t_comm = dev_a
            .create_entity(CreateEntityInput {
                kind: EntityKind::Type,
                title: "Kommunikation".into(),
                icon: Some("💬".into()),
                color: None,
                type_ids: None,
                doc_json: None,
            })
            .unwrap();

        let p_datum = dev_a
            .create_predicate(CreatePredicateInput {
                title: "Datum".into(),
                slug: Some("datum".into()),
                icon: Some("📅".into()),
                color: None,
                value_type: ValueType::Date,
                temporal_mode: TemporalMode::Fixed,
                unit: None,
                default_for_type_id: Some(t_comm.id.clone()),
                default_for_type_ids: Some(vec![t_comm.id.clone(), t_journal.id.clone()]),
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
        let p_jahr = dev_a
            .create_predicate(CreatePredicateInput {
                title: "Jahr".into(),
                slug: Some("jahr".into()),
                icon: Some("🗓️".into()),
                color: None,
                value_type: ValueType::Number,
                temporal_mode: TemporalMode::Fixed,
                unit: None,
                default_for_type_id: Some(t_comm.id.clone()),
                default_for_type_ids: Some(vec![t_comm.id.clone(), t_journal.id.clone()]),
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
        let p_monat = dev_a
            .create_predicate(CreatePredicateInput {
                title: "Monat".into(),
                slug: Some("monat".into()),
                icon: Some("📆".into()),
                color: None,
                value_type: ValueType::Text,
                temporal_mode: TemporalMode::Fixed,
                unit: None,
                default_for_type_id: Some(t_comm.id.clone()),
                default_for_type_ids: Some(vec![t_comm.id.clone(), t_journal.id.clone()]),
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
        let p_birthday = dev_a
            .create_predicate(CreatePredicateInput {
                title: "Geburtsdatum".into(),
                slug: Some("geburtsdatum".into()),
                icon: Some("🎂".into()),
                color: None,
                value_type: ValueType::Date,
                temporal_mode: TemporalMode::Fixed,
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

        // Create communication object for 2026-12-28
        let comm = dev_a
            .create_entity(CreateEntityInput {
                kind: EntityKind::Object,
                title: "2026-12-28 · an Serhii".into(),
                icon: Some("💬".into()),
                color: None,
                type_ids: Some(vec![t_comm.id.clone()]),
                doc_json: Some(json!({
                    "type": "doc",
                    "content": [{ "type": "paragraph", "content": [{ "type": "text", "text": "Hallo!" }] }]
                })),
            })
            .unwrap();
        dev_a
            .record_fact(RecordFactInput {
                subject_id: comm.id.clone(),
                predicate_id: p_datum.id.clone(),
                value_number: None,
                value_text: Some("2026-12-28".into()),
                value_bool: None,
                value_entity_id: None,
                observed_at: None,
                note: None,
                meta_json: None,
                supersedes_fact_id: None,
            })
            .unwrap();
        dev_a
            .record_fact(RecordFactInput {
                subject_id: comm.id.clone(),
                predicate_id: p_jahr.id.clone(),
                value_number: Some(2026.0),
                value_text: None,
                value_bool: None,
                value_entity_id: None,
                observed_at: None,
                note: None,
                meta_json: None,
                supersedes_fact_id: None,
            })
            .unwrap();
        dev_a
            .record_fact(RecordFactInput {
                subject_id: comm.id.clone(),
                predicate_id: p_monat.id.clone(),
                value_number: None,
                value_text: Some("Dezember".into()),
                value_bool: None,
                value_entity_id: None,
                observed_at: None,
                note: None,
                meta_json: None,
                supersedes_fact_id: None,
            })
            .unwrap();

        // Embed communication into 2026-12-28 daily journal
        let day_old = dev_a
            .create_entity(CreateEntityInput {
                kind: EntityKind::Object,
                title: "2026-12-28".into(),
                icon: Some("📅".into()),
                color: None,
                type_ids: Some(vec![t_journal.id.clone()]),
                doc_json: Some(json!({
                    "type": "doc",
                    "content": [
                        { "type": "paragraph", "content": [{ "type": "text", "text": "Tagesnotiz" }] },
                        {
                            "type": "seshatEmbed",
                            "attrs": {
                                "entityId": comm.id,
                                "title": "2026-12-28 · an Serhii",
                                "icon": "💬",
                                "collapsed": true
                            }
                        },
                        { "type": "paragraph" }
                    ]
                })),
            })
            .unwrap();

        // Unrelated date predicate (Geburtsdatum) must NOT move the embed
        dev_a
            .record_fact(RecordFactInput {
                subject_id: comm.id.clone(),
                predicate_id: p_birthday.id.clone(),
                value_number: None,
                value_text: Some("1990-05-01".into()),
                value_bool: None,
                value_entity_id: None,
                observed_at: None,
                note: None,
                meta_json: None,
                supersedes_fact_id: None,
            })
            .unwrap();
        assert!(doc_contains_embed(&dev_a.get_entity(&day_old.id).unwrap().doc_json, &comm.id));

        // 1. Change Datum to 2027-01-03 (brand-new day across year & month boundary!)
        dev_a
            .record_fact(RecordFactInput {
                subject_id: comm.id.clone(),
                predicate_id: p_datum.id.clone(),
                value_number: None,
                value_text: Some("2027-01-03".into()),
                value_bool: None,
                value_entity_id: None,
                observed_at: None,
                note: None,
                meta_json: None,
                supersedes_fact_id: None,
            })
            .unwrap();

        // Old journal no longer contains embed, keeps its other text
        let day_old_after = dev_a.get_entity(&day_old.id).unwrap();
        assert!(!doc_contains_embed(&day_old_after.doc_json, &comm.id));
        assert!(extract_doc_text(&day_old_after.doc_json).contains("Tagesnotiz"));

        // Target journal 2027-01-03 was auto-created and now embeds comm with preserved collapsed=true
        let journals_2027 = dev_a.list_journal_notes("2027-01-01", "2027-01-05").unwrap();
        let day_new = journals_2027
            .iter()
            .find(|j| j.day_key == "2027-01-03")
            .expect("2027-01-03 journal auto-created");
        assert!(doc_contains_embed(&day_new.doc_json, &comm.id));
        let first_block = &day_new.doc_json["content"][0];
        assert_eq!(first_block["type"], "seshatEmbed");
        assert_eq!(first_block["attrs"]["collapsed"], true);
        assert_eq!(first_block["attrs"]["title"], "2027-01-03 · an Serhii");

        // Subject title, Jahr, and Monat were updated in lockstep
        let comm_after = dev_a.get_entity_detail(&comm.id).unwrap();
        assert_eq!(comm_after.entity.title, "2027-01-03 · an Serhii");
        let jahr_val = comm_after
            .properties
            .iter()
            .find(|p| p.predicate.id == p_jahr.id)
            .and_then(|p| p.latest_fact.as_ref())
            .and_then(|f| f.value_number);
        assert_eq!(jahr_val, Some(2027.0));
        let monat_val = comm_after
            .properties
            .iter()
            .find(|p| p.predicate.id == p_monat.id)
            .and_then(|p| p.latest_fact.as_ref())
            .and_then(|f| f.value_text.as_deref());
        assert_eq!(monat_val, Some("Januar"));

        // 2. Move back to existing 2026-12-28 journal (must append before trailing empty paragraph)
        dev_a
            .record_fact(RecordFactInput {
                subject_id: comm.id.clone(),
                predicate_id: p_datum.id.clone(),
                value_number: None,
                value_text: Some("2026-12-28".into()),
                value_bool: None,
                value_entity_id: None,
                observed_at: None,
                note: None,
                meta_json: None,
                supersedes_fact_id: None,
            })
            .unwrap();
        assert!(!doc_contains_embed(
            &dev_a.get_entity(&day_new.entity_id).unwrap().doc_json,
            &comm.id
        ));
        let day_old_again = dev_a.get_entity(&day_old.id).unwrap();
        assert!(doc_contains_embed(&day_old_again.doc_json, &comm.id));
        assert_eq!(dev_a.get_entity(&comm.id).unwrap().title, "2026-12-28 · an Serhii");

        // 3. Non-embedded object date change must NOT create a daily journal
        let standalone = dev_a
            .create_entity(CreateEntityInput {
                kind: EntityKind::Object,
                title: "Standalone Notiz".into(),
                icon: Some("📄".into()),
                color: None,
                type_ids: Some(vec![t_comm.id.clone()]),
                doc_json: None,
            })
            .unwrap();
        dev_a
            .record_fact(RecordFactInput {
                subject_id: standalone.id.clone(),
                predicate_id: p_datum.id.clone(),
                value_number: None,
                value_text: Some("2028-06-15".into()),
                value_bool: None,
                value_entity_id: None,
                observed_at: None,
                note: None,
                meta_json: None,
                supersedes_fact_id: None,
            })
            .unwrap();
        assert!(dev_a
            .list_journal_notes("2028-06-14", "2028-06-16")
            .unwrap()
            .is_empty());

        // 4. Sync ops replicate the relocated embeds cleanly to another device
        let ops = dev_a.pending_sync_ops(500).unwrap();
        dev_b.apply_remote_ops(&ops).unwrap();
        assert!(doc_contains_embed(
            &dev_b.get_entity(&day_old.id).unwrap().doc_json,
            &comm.id
        ));
        assert!(!doc_contains_embed(
            &dev_b.get_entity(&day_new.entity_id).unwrap().doc_json,
            &comm.id
        ));
    }

    #[test]
    fn relation_metadata_persists_and_syncs() {
        let dev_a = SeshatDb::open_in_memory().unwrap();
        let dev_b = SeshatDb::open_in_memory().unwrap();

        let t_dog = dev_a
            .create_entity(CreateEntityInput {
                kind: EntityKind::Type,
                title: "Hund".into(),
                icon: Some("🐕".into()),
                color: None,
                type_ids: None,
                doc_json: None,
            })
            .unwrap();
        let t_person = dev_a
            .create_entity(CreateEntityInput {
                kind: EntityKind::Type,
                title: "Person".into(),
                icon: Some("👤".into()),
                color: None,
                type_ids: None,
                doc_json: None,
            })
            .unwrap();

        let pred = dev_a
            .create_predicate(CreatePredicateInput {
                title: "Besitzer".into(),
                slug: Some("besitzer".into()),
                icon: Some("👤".into()),
                color: None,
                value_type: ValueType::EntityRef,
                temporal_mode: TemporalMode::Snapshot,
                unit: None,
                default_for_type_id: None,
                default_for_type_ids: Some(vec![t_dog.id.clone()]),
                target_type_id: None,
                target_type_ids: Some(vec![t_person.id.clone()]),
                formula: None,
                inverse_label: Some("ist Besitzer von".into()),
                cardinality: Some("one".into()),
                show_as_tab: Some(true),
                hide_when_empty: None,
            options: None,
            })
            .unwrap();

        assert_eq!(pred.inverse_label.as_deref(), Some("ist Besitzer von"));
        assert_eq!(pred.cardinality.as_deref(), Some("one"));
        assert!(pred.show_as_tab);

        let updated = dev_a
            .update_predicate(UpdatePredicateInput {
                id: pred.id.clone(),
                title: None,
                slug: None,
                icon: None,
                color: None,
                value_type: None,
                temporal_mode: None,
                unit: None,
                default_for_type_id: None,
                default_for_type_ids: None,
                target_type_id: None,
                target_type_ids: None,
                formula: None,
                inverse_label: Some("Hunde".into()),
                cardinality: Some("many".into()),
                show_as_tab: Some(true),
                hide_when_empty: None,
            options: None,
                archived: None,
            })
            .unwrap();
        assert_eq!(updated.inverse_label.as_deref(), Some("Hunde"));
        assert_eq!(updated.cardinality.as_deref(), Some("many"));

        let ops = dev_a.pending_sync_ops(200).unwrap();
        dev_b.apply_remote_ops(&ops).unwrap();
        let synced = dev_b.get_predicate(&pred.id).unwrap();
        assert_eq!(synced.inverse_label.as_deref(), Some("Hunde"));
        assert_eq!(synced.cardinality.as_deref(), Some("many"));
        assert!(synced.show_as_tab);
    }

    #[test]
    fn update_fact_supersedes_without_duplicates_and_supports_note_only_cumulative() {
        let dev_a = SeshatDb::open_in_memory().unwrap();
        let dev_b = SeshatDb::open_in_memory().unwrap();

        let pet = dev_a
            .create_entity(CreateEntityInput {
                kind: EntityKind::Object,
                title: "Luna".into(),
                icon: Some("🐕".into()),
                color: None,
                type_ids: None,
                doc_json: Some(json!({
                    "type": "doc",
                    "content": [
                        {
                            "type": "seshatMermaid",
                            "attrs": {
                                "caption": "Ablauf",
                                "code": "flowchart TD\n    A[Start] --> B[Ende]"
                            }
                        }
                    ]
                })),
            })
            .unwrap();

        let obs_pred = dev_a
            .create_predicate(CreatePredicateInput {
                title: "Beobachtung".into(),
                slug: Some("beobachtung".into()),
                icon: Some("📝".into()),
                color: None,
                value_type: ValueType::Text,
                temporal_mode: TemporalMode::Event,
                unit: None,
                default_for_type_id: None,
                default_for_type_ids: None,
                target_type_id: None,
                target_type_ids: None,
                formula: None,
                inverse_label: None,
                cardinality: None,
                show_as_tab: Some(true),
                hide_when_empty: None,
            options: None,
            })
            .unwrap();
        assert!(obs_pred.show_as_tab);

        let food_pred = dev_a
            .create_predicate(CreatePredicateInput {
                title: "Futtermenge".into(),
                slug: Some("futtermenge".into()),
                icon: Some("🥣".into()),
                color: None,
                value_type: ValueType::Number,
                temporal_mode: TemporalMode::Cumulative,
                unit: Some("g".into()),
                default_for_type_id: None,
                default_for_type_ids: None,
                target_type_id: None,
                target_type_ids: None,
                formula: None,
                inverse_label: None,
                cardinality: None,
                show_as_tab: Some(true),
                hide_when_empty: None,
            options: None,
            })
            .unwrap();

        // Record & then edit an observation
        let f1 = dev_a
            .record_fact(RecordFactInput {
                subject_id: pet.id.clone(),
                predicate_id: obs_pred.id.clone(),
                value_number: None,
                value_text: Some("Gras gefresen".into()),
                value_bool: None,
                value_entity_id: None,
                observed_at: Some("2026-12-29T10:00:00Z".into()),
                note: None,
                meta_json: None,
                supersedes_fact_id: None,
            })
            .unwrap();

        let f1_edited = dev_a
            .update_fact(UpdateFactInput {
                fact_id: f1.id.clone(),
                value_number: None,
                value_text: Some("Gras gefressen und später gut getrunken".into()),
                value_bool: None,
                value_entity_id: None,
                observed_at: Some("2026-12-29T10:15:00Z".into()),
                note: Some("Park".into()),
            })
            .unwrap();
        assert_eq!(f1_edited.supersedes_fact_id.as_deref(), Some(f1.id.as_str()));

        // Mixed cumulative food entries: numeric + variety notes + note-only exception
        let today_iso = Utc::now().to_rfc3339();
        dev_a
            .record_fact(RecordFactInput {
                subject_id: pet.id.clone(),
                predicate_id: food_pred.id.clone(),
                value_number: Some(100.0),
                value_text: None,
                value_bool: None,
                value_entity_id: None,
                observed_at: Some(today_iso.clone()),
                note: Some("Dose Sorte 1 (morgens)".into()),
                meta_json: None,
                supersedes_fact_id: None,
            })
            .unwrap();
        dev_a
            .record_fact(RecordFactInput {
                subject_id: pet.id.clone(),
                predicate_id: food_pred.id.clone(),
                value_number: None,
                value_text: None,
                value_bool: None,
                value_entity_id: None,
                observed_at: Some(today_iso.clone()),
                note: Some("ausnahmsweise etwas Rindfleisch".into()),
                meta_json: None,
                supersedes_fact_id: None,
            })
            .unwrap();
        dev_a
            .record_fact(RecordFactInput {
                subject_id: pet.id.clone(),
                predicate_id: food_pred.id.clone(),
                value_number: Some(120.0),
                value_text: None,
                value_bool: None,
                value_entity_id: None,
                observed_at: Some(today_iso),
                note: Some("Dose Sorte 2 (abends)".into()),
                meta_json: None,
                supersedes_fact_id: None,
            })
            .unwrap();

        let detail = dev_a.get_entity_detail(&pet.id).unwrap();
        let obs_prop = detail
            .properties
            .iter()
            .find(|p| p.predicate.id == obs_pred.id)
            .unwrap();
        assert_eq!(obs_prop.total_count, 1);
        assert_eq!(
            obs_prop.latest_fact.as_ref().and_then(|f| f.value_text.as_deref()),
            Some("Gras gefressen und später gut getrunken")
        );

        let food_prop = detail
            .properties
            .iter()
            .find(|p| p.predicate.id == food_pred.id)
            .unwrap();
        assert_eq!(food_prop.total_count, 3);
        assert_eq!(food_prop.today_sum, Some(220.0));

        // Mermaid markdown export check
        let md = dev_a.export_entity_markdown(&pet.id).unwrap();
        assert!(md.contains("```mermaid\nflowchart TD"));

        // Sync check to Device B (uses existing RetractFact + RecordFact ops!)
        let ops = dev_a.pending_sync_ops(200).unwrap();
        dev_b.apply_remote_ops(&ops).unwrap();
        let detail_b = dev_b.get_entity_detail(&pet.id).unwrap();
        let obs_prop_b = detail_b
            .properties
            .iter()
            .find(|p| p.predicate.id == obs_pred.id)
            .unwrap();
        assert_eq!(obs_prop_b.total_count, 1);
        assert_eq!(
            obs_prop_b.latest_fact.as_ref().and_then(|f| f.value_text.as_deref()),
            Some("Gras gefressen und später gut getrunken")
        );
    }

    #[test]
    fn concurrent_predicate_slug_collision_converges_deterministically_during_sync() {
        let dev_a = SeshatDb::open_in_memory().unwrap();
        let dev_b = SeshatDb::open_in_memory().unwrap();
        let dev_c = SeshatDb::open_in_memory().unwrap();

        // Device A and Device B independently create a "Kanal" predicate with slug "kanal"
        let pred_a = dev_a
            .create_predicate(CreatePredicateInput {
                title: "Kanal".into(),
                slug: Some("kanal".into()),
                icon: Some("📡".into()),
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
        let ent_a = dev_a
            .create_entity(CreateEntityInput {
                kind: EntityKind::Object,
                title: "E-Mail Nachricht".into(),
                icon: None,
                color: None,
                type_ids: None,
                doc_json: None,
            })
            .unwrap();
        dev_a
            .record_fact(RecordFactInput {
                subject_id: ent_a.id.clone(),
                predicate_id: pred_a.id.clone(),
                value_number: None,
                value_text: Some("E-Mail".into()),
                value_bool: None,
                value_entity_id: None,
                observed_at: None,
                note: None,
                meta_json: None,
                supersedes_fact_id: None,
            })
            .unwrap();

        let pred_b = dev_b
            .create_predicate(CreatePredicateInput {
                title: "Kanal".into(),
                slug: Some("kanal".into()),
                icon: Some("📡".into()),
                color: None,
                value_type: ValueType::Text,
                temporal_mode: TemporalMode::Fixed,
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
        let ent_b = dev_b
            .create_entity(CreateEntityInput {
                kind: EntityKind::Object,
                title: "WhatsApp Chat".into(),
                icon: None,
                color: None,
                type_ids: None,
                doc_json: None,
            })
            .unwrap();
        dev_b
            .record_fact(RecordFactInput {
                subject_id: ent_b.id.clone(),
                predicate_id: pred_b.id.clone(),
                value_number: None,
                value_text: Some("WhatsApp".into()),
                value_bool: None,
                value_entity_id: None,
                observed_at: None,
                note: None,
                meta_json: None,
                supersedes_fact_id: None,
            })
            .unwrap();

        let ops_a = dev_a.pending_sync_ops(200).unwrap();
        let ops_b = dev_b.pending_sync_ops(200).unwrap();

        // Cross-sync both directions AND apply to a fresh third device in B-then-A order
        dev_a.apply_remote_ops(&ops_b).unwrap();
        dev_b.apply_remote_ops(&ops_a).unwrap();
        dev_c.apply_remote_ops(&ops_b).unwrap();
        dev_c.apply_remote_ops(&ops_a).unwrap();

        // All three devices must converge to identical slugs and preserve both facts
        let (winner_id, loser_id) = if pred_a.id < pred_b.id {
            (&pred_a.id, &pred_b.id)
        } else {
            (&pred_b.id, &pred_a.id)
        };
        for db in [&dev_a, &dev_b, &dev_c] {
            let winner = db.get_predicate(winner_id).unwrap();
            let loser = db.get_predicate(loser_id).unwrap();
            assert_eq!(winner.slug, "kanal");
            assert!(loser.slug.starts_with("kanal-"), "got {}", loser.slug);
            assert_eq!(
                db.get_entity_detail(&ent_a.id)
                    .unwrap()
                    .properties
                    .iter()
                    .find(|p| p.predicate.id == pred_a.id)
                    .and_then(|p| p.latest_fact.as_ref())
                    .and_then(|f| f.value_text.as_deref()),
                Some("E-Mail")
            );
            assert_eq!(
                db.get_entity_detail(&ent_b.id)
                    .unwrap()
                    .properties
                    .iter()
                    .find(|p| p.predicate.id == pred_b.id)
                    .and_then(|p| p.latest_fact.as_ref())
                    .and_then(|f| f.value_text.as_deref()),
                Some("WhatsApp")
            );
        }
        assert_eq!(
            dev_a.get_predicate(loser_id).unwrap().slug,
            dev_b.get_predicate(loser_id).unwrap().slug
        );
        assert_eq!(
            dev_b.get_predicate(loser_id).unwrap().slug,
            dev_c.get_predicate(loser_id).unwrap().slug
        );
    }

    #[test]
    fn computed_property_falls_back_to_stored_fact_and_supports_coalesce() {
        let db = SeshatDb::open_in_memory().unwrap();
        let item_type = db
            .create_entity(CreateEntityInput {
                kind: EntityKind::Type,
                title: "Beleg".into(),
                icon: Some("🧾".into()),
                color: None,
                type_ids: None,
                doc_json: None,
            })
            .unwrap();
        let datum_pred = db
            .create_predicate(CreatePredicateInput {
                title: "Datum".into(),
                slug: None,
                icon: Some("📅".into()),
                color: None,
                value_type: ValueType::Date,
                temporal_mode: TemporalMode::Fixed,
                unit: None,
                default_for_type_id: None,
                default_for_type_ids: Some(vec![item_type.id.clone()]),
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
        let kauf_pred = db
            .create_predicate(CreatePredicateInput {
                title: "Kaufdatum".into(),
                slug: None,
                icon: Some("🛒".into()),
                color: None,
                value_type: ValueType::Date,
                temporal_mode: TemporalMode::Fixed,
                unit: None,
                default_for_type_id: None,
                default_for_type_ids: Some(vec![item_type.id.clone()]),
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
        let jahr_pred = db
            .create_predicate(CreatePredicateInput {
                title: "Jahr".into(),
                slug: None,
                icon: Some("🗓️".into()),
                color: None,
                value_type: ValueType::Text,
                temporal_mode: TemporalMode::Snapshot,
                unit: None,
                default_for_type_id: None,
                default_for_type_ids: Some(vec![item_type.id.clone()]),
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

        // 1) Legacy object: stored Jahr="2024", NO Datum/Kaufdatum
        let legacy = db
            .create_entity(CreateEntityInput {
                kind: EntityKind::Object,
                title: "Altbeleg".into(),
                icon: None,
                color: None,
                type_ids: Some(vec![item_type.id.clone()]),
                doc_json: None,
            })
            .unwrap();
        db.record_fact(RecordFactInput {
            subject_id: legacy.id.clone(),
            predicate_id: jahr_pred.id.clone(),
            value_number: None,
            value_text: Some("2024".into()),
            value_bool: None,
            value_entity_id: None,
            observed_at: None,
            note: None,
            meta_json: None,
            supersedes_fact_id: None,
        })
        .unwrap();

        // 2) Object with stale stored Jahr="2024" AND fresh Datum="2026-05-10"
        let with_datum = db
            .create_entity(CreateEntityInput {
                kind: EntityKind::Object,
                title: "Neubeleg".into(),
                icon: None,
                color: None,
                type_ids: Some(vec![item_type.id.clone()]),
                doc_json: None,
            })
            .unwrap();
        db.record_fact(RecordFactInput {
            subject_id: with_datum.id.clone(),
            predicate_id: jahr_pred.id.clone(),
            value_number: None,
            value_text: Some("2024".into()),
            value_bool: None,
            value_entity_id: None,
            observed_at: None,
            note: None,
            meta_json: None,
            supersedes_fact_id: None,
        })
        .unwrap();
        db.record_fact(RecordFactInput {
            subject_id: with_datum.id.clone(),
            predicate_id: datum_pred.id.clone(),
            value_number: None,
            value_text: Some("2026-05-10".into()),
            value_bool: None,
            value_entity_id: None,
            observed_at: None,
            note: None,
            meta_json: None,
            supersedes_fact_id: None,
        })
        .unwrap();

        // 3) Object with Kaufdatum="2025-11-02" only (tests coalesce)
        let with_kauf = db
            .create_entity(CreateEntityInput {
                kind: EntityKind::Object,
                title: "Einkauf".into(),
                icon: None,
                color: None,
                type_ids: Some(vec![item_type.id.clone()]),
                doc_json: None,
            })
            .unwrap();
        db.record_fact(RecordFactInput {
            subject_id: with_kauf.id.clone(),
            predicate_id: kauf_pred.id.clone(),
            value_number: None,
            value_text: Some("2025-11-02".into()),
            value_bool: None,
            value_entity_id: None,
            observed_at: None,
            note: None,
            meta_json: None,
            supersedes_fact_id: None,
        })
        .unwrap();

        // Convert Jahr into a coalesce formula
        db.update_predicate(UpdatePredicateInput {
            id: jahr_pred.id.clone(),
            title: None,
            slug: None,
            icon: None,
            color: None,
            archived: None,
            value_type: None,
            temporal_mode: None,
            unit: None,
            default_for_type_id: None,
            default_for_type_ids: None,
            target_type_id: None,
            target_type_ids: None,
            formula: Some("year(coalesce(datum, kaufdatum))".into()),
            inverse_label: None,
            cardinality: None,
            show_as_tab: None,
            hide_when_empty: None,
            options: None,
        })
        .unwrap();

        let get_detail_jahr = |eid: &str| {
            db.get_entity_detail(eid)
                .unwrap()
                .properties
                .into_iter()
                .find(|p| p.predicate.id == jahr_pred.id)
                .and_then(|p| p.latest_fact)
                .and_then(|f| f.value_text)
        };
        assert_eq!(get_detail_jahr(&legacy.id).as_deref(), Some("2024"));
        assert_eq!(get_detail_jahr(&with_datum.id).as_deref(), Some("2026"));
        assert_eq!(get_detail_jahr(&with_kauf.id).as_deref(), Some("2025"));

        // Verify TypeDatabaseView agrees on all 3 objects
        let view = db.get_type_database_view(&item_type.id).unwrap();
        let get_table_jahr = |eid: &str| {
            view.rows
                .iter()
                .find(|r| r.entity_id == eid)
                .and_then(|r| r.values.get(&jahr_pred.id))
                .and_then(|v| v.value_text.as_deref())
        };
        assert_eq!(get_table_jahr(&legacy.id), Some("2024"));
        assert_eq!(get_table_jahr(&with_datum.id), Some("2026"));
        assert_eq!(get_table_jahr(&with_kauf.id), Some("2025"));
    }

    #[test]
    fn predicate_hide_when_empty_persists_updates_and_syncs() {
        let dev_a = SeshatDb::open_in_memory().unwrap();
        let dev_b = SeshatDb::open_in_memory().unwrap();

        let pred = dev_a
            .create_predicate(CreatePredicateInput {
                title: "Sterbedatum".into(),
                slug: None,
                icon: Some("🕯️".into()),
                color: None,
                value_type: ValueType::Date,
                temporal_mode: TemporalMode::Fixed,
                unit: None,
                default_for_type_id: None,
                default_for_type_ids: None,
                target_type_id: None,
                target_type_ids: None,
                formula: None,
                inverse_label: None,
                cardinality: None,
                show_as_tab: None,
                hide_when_empty: Some(true),
                options: None,
            })
            .unwrap();
        assert!(pred.hide_when_empty);

        let ops = dev_a.pending_sync_ops(100).unwrap();
        dev_b.apply_remote_ops(&ops).unwrap();
        assert!(dev_b.get_predicate(&pred.id).unwrap().hide_when_empty);

        let updated = dev_a
            .update_predicate(UpdatePredicateInput {
                id: pred.id.clone(),
                title: None,
                slug: None,
                icon: None,
                color: None,
                archived: None,
                value_type: None,
                temporal_mode: None,
                unit: None,
                default_for_type_id: None,
                default_for_type_ids: None,
                target_type_id: None,
                target_type_ids: None,
                formula: None,
                inverse_label: None,
                cardinality: None,
                show_as_tab: None,
                hide_when_empty: Some(false),
                options: None,
            })
            .unwrap();
        assert!(!updated.hide_when_empty);

        let ops2 = dev_a.pending_sync_ops(100).unwrap();
        dev_b.apply_remote_ops(&ops2).unwrap();
        assert!(!dev_b.get_predicate(&pred.id).unwrap().hide_when_empty);
    }

    #[test]
    fn predicate_select_options_persist_update_and_sync() {
        let dev_a = SeshatDb::open_in_memory().unwrap();
        let dev_b = SeshatDb::open_in_memory().unwrap();

        let pred = dev_a
            .create_predicate(CreatePredicateInput {
                title: "Status".into(),
                slug: None,
                icon: Some("🏷️".into()),
                color: None,
                value_type: ValueType::Select,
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
                options: Some(vec![
                    SelectOption { label: "Offen".into(), color: Some("#3b82f6".into()) },
                    SelectOption { label: "Erledigt".into(), color: Some("#10b981".into()) },
                ]),
            })
            .unwrap();
        assert_eq!(pred.value_type, ValueType::Select);
        assert_eq!(pred.options.len(), 2);
        assert_eq!(pred.options[0].label, "Offen");

        let ops = dev_a.pending_sync_ops(100).unwrap();
        dev_b.apply_remote_ops(&ops).unwrap();
        let synced = dev_b.get_predicate(&pred.id).unwrap();
        assert_eq!(synced.options.len(), 2);
        assert_eq!(synced.options[1].color.as_deref(), Some("#10b981"));

        let updated = dev_a
            .update_predicate(UpdatePredicateInput {
                id: pred.id.clone(),
                title: None,
                slug: None,
                icon: None,
                color: None,
                archived: None,
                value_type: Some(ValueType::MultiSelect),
                temporal_mode: None,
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
                options: Some(vec![
                    SelectOption { label: "Offen".into(), color: Some("#3b82f6".into()) },
                    SelectOption { label: "Wartet".into(), color: Some("#f59e0b".into()) },
                    SelectOption { label: "Erledigt".into(), color: Some("#10b981".into()) },
                ]),
            })
            .unwrap();
        assert_eq!(updated.value_type, ValueType::MultiSelect);
        assert_eq!(updated.options.len(), 3);

        let ops2 = dev_a.pending_sync_ops(100).unwrap();
        dev_b.apply_remote_ops(&ops2).unwrap();
        let synced2 = dev_b.get_predicate(&pred.id).unwrap();
        assert_eq!(synced2.value_type, ValueType::MultiSelect);
        assert_eq!(synced2.options.len(), 3);
        assert_eq!(synced2.options[1].label, "Wartet");
    }

    #[test]
    fn trash_soft_delete_restore_purge_and_sync() {
        let dev_a = SeshatDb::open_in_memory().unwrap();
        let dev_b = SeshatDb::open_in_memory().unwrap();

        let ent = dev_a
            .create_entity(CreateEntityInput {
                kind: EntityKind::Object,
                title: "Wichtige Notiz".into(),
                icon: Some("📝".into()),
                color: None,
                type_ids: None,
                doc_json: None,
            })
            .unwrap();

        let ops_create = dev_a.pending_sync_ops(100).unwrap();
        dev_b.apply_remote_ops(&ops_create).unwrap();
        assert!(dev_b.get_entity(&ent.id).is_ok());

        // Soft-delete on A
        dev_a.delete_entity(&ent.id).unwrap();
        assert!(dev_a.get_entity(&ent.id).is_err());
        let trashed = dev_a.list_trashed_entities().unwrap();
        assert_eq!(trashed.len(), 1);
        assert_eq!(trashed[0].id, ent.id);
        assert!(trashed[0].days_remaining >= 29);

        // Sync delete to B -> should also move to trash on B
        let ops_del = dev_a.pending_sync_ops(100).unwrap();
        dev_b.apply_remote_ops(&ops_del).unwrap();
        assert!(dev_b.get_entity(&ent.id).is_err());
        assert_eq!(dev_b.list_trashed_entities().unwrap().len(), 1);

        // Restore on A -> syncs restore to B
        dev_a.restore_entity(&ent.id).unwrap();
        assert!(dev_a.get_entity(&ent.id).is_ok());
        assert_eq!(dev_a.list_trashed_entities().unwrap().len(), 0);
        let ops_restore = dev_a.pending_sync_ops(100).unwrap();
        dev_b.apply_remote_ops(&ops_restore).unwrap();
        assert!(dev_b.get_entity(&ent.id).is_ok());
        assert_eq!(dev_b.list_trashed_entities().unwrap().len(), 0);

        // Soft-delete + Purge on A -> permanently gone on both A and B
        dev_a.delete_entity(&ent.id).unwrap();
        dev_a.purge_entity(&ent.id).unwrap();
        assert_eq!(dev_a.list_trashed_entities().unwrap().len(), 0);
        let ops_purge = dev_a.pending_sync_ops(100).unwrap();
        dev_b.apply_remote_ops(&ops_purge).unwrap();
        assert!(dev_b.get_entity(&ent.id).is_err());
        assert_eq!(dev_b.list_trashed_entities().unwrap().len(), 0);
    }
}
