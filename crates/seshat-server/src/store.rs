use std::path::Path;

use chrono::Utc;
use rusqlite::{params, Connection, OptionalExtension};
use seshat_core::sync::{AckedOp, PullResponse, PushResponse, SyncOp, SyncOpPayload};

pub struct ServerOpStore {
    conn: Connection,
}

impl ServerOpStore {
    pub fn open(path: impl AsRef<Path>) -> Result<Self, rusqlite::Error> {
        if let Some(parent) = path.as_ref().parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        let conn = Connection::open(path)?;
        let store = Self { conn };
        store.init_schema()?;
        Ok(store)
    }

    pub fn open_in_memory() -> Result<Self, rusqlite::Error> {
        let conn = Connection::open_in_memory()?;
        let store = Self { conn };
        store.init_schema()?;
        Ok(store)
    }

    fn init_schema(&self) -> Result<(), rusqlite::Error> {
        self.conn.execute_batch(
            "
            PRAGMA journal_mode = WAL;
            PRAGMA synchronous = NORMAL;

            CREATE TABLE IF NOT EXISTS server_ops (
                seq INTEGER PRIMARY KEY AUTOINCREMENT,
                op_id TEXT NOT NULL UNIQUE,
                device_id TEXT NOT NULL,
                payload_json TEXT NOT NULL,
                created_at TEXT NOT NULL,
                received_at TEXT NOT NULL
            );

            CREATE INDEX IF NOT EXISTS idx_server_ops_seq ON server_ops (seq ASC);
            ",
        )?;
        Ok(())
    }

    pub fn latest_seq(&self) -> Result<i64, rusqlite::Error> {
        self.conn
            .query_row("SELECT COALESCE(MAX(seq), 0) FROM server_ops", [], |r| {
                r.get(0)
            })
    }

    pub fn push_ops(&mut self, ops: &[SyncOp]) -> Result<(PushResponse, usize), String> {
        let now = Utc::now().to_rfc3339();
        let tx = self.conn.transaction().map_err(|e| e.to_string())?;
        let mut acked = Vec::with_capacity(ops.len());
        let mut newly_inserted = 0usize;

        for op in ops {
            let existing_seq: Option<i64> = tx
                .query_row(
                    "SELECT seq FROM server_ops WHERE op_id = ?1",
                    params![op.op_id],
                    |r| r.get(0),
                )
                .optional()
                .map_err(|e| e.to_string())?;

            let seq = if let Some(s) = existing_seq {
                s
            } else {
                let payload_json =
                    serde_json::to_string(&op.payload).map_err(|e| e.to_string())?;
                tx.execute(
                    "INSERT INTO server_ops (op_id, device_id, payload_json, created_at, received_at)
                     VALUES (?1, ?2, ?3, ?4, ?5)",
                    params![op.op_id, op.device_id, payload_json, op.created_at, now],
                )
                .map_err(|e| e.to_string())?;
                newly_inserted += 1;
                tx.last_insert_rowid()
            };

            acked.push(AckedOp {
                op_id: op.op_id.clone(),
                server_seq: seq,
            });
        }

        let latest_seq: i64 = tx
            .query_row("SELECT COALESCE(MAX(seq), 0) FROM server_ops", [], |r| {
                r.get(0)
            })
            .map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;

        Ok((PushResponse { acked, latest_seq }, newly_inserted))
    }

    pub fn pull_ops(&self, after_seq: i64, limit: usize) -> Result<PullResponse, String> {
        let fetch_limit = (limit.clamp(1, 2000) + 1) as i64;
        let mut stmt = self
            .conn
            .prepare(
                "SELECT seq, op_id, device_id, payload_json, created_at
                 FROM server_ops
                 WHERE seq > ?1
                 ORDER BY seq ASC
                 LIMIT ?2",
            )
            .map_err(|e| e.to_string())?;

        let mut rows: Vec<SyncOp> = stmt
            .query_map(params![after_seq, fetch_limit], |r| {
                let payload_str: String = r.get(3)?;
                let payload: SyncOpPayload = serde_json::from_str(&payload_str).map_err(|e| {
                    rusqlite::Error::FromSqlConversionFailure(
                        3,
                        rusqlite::types::Type::Text,
                        Box::new(e),
                    )
                })?;
                Ok(SyncOp {
                    server_seq: Some(r.get(0)?),
                    op_id: r.get(1)?,
                    device_id: r.get(2)?,
                    payload,
                    created_at: r.get(4)?,
                })
            })
            .map_err(|e| e.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;

        let has_more = rows.len() > limit.clamp(1, 2000);
        if has_more {
            rows.pop();
        }
        let latest_seq = self.latest_seq().map_err(|e| e.to_string())?;

        Ok(PullResponse {
            ops: rows,
            latest_seq,
            has_more,
        })
    }
}
