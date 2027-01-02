//! Weather forecast, DWD RADVOR 5-minute rain radar nowcast, Bright Sky DWD
//! station actuals, persistent forecast-vs-actual accuracy tracking, and optional
//! daily Journal fact recording.
//!
//! Data sources (all free, no API key required):
//! - Open-Meteo (`icon_d2` up to ~48h with automatic `ecmwf_ifs025` fallback + `uv_index` + geocoding)
//! - DWD OpenData RADVOR composite (`opendata.dwd.de/weather/radar/composite/rv/`, DE1200 1km grid)
//! - Bright Sky (`api.brightsky.dev`, official DWD observation station actuals)

use std::collections::{HashMap, HashSet};
use std::io::Read;
use std::path::Path;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use chrono::{Datelike, Duration as ChronoDuration, NaiveDate, NaiveDateTime, Timelike, Utc};
use flate2::read::ZlibDecoder;
use regex::Regex;
use reqwest::Client;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use seshat_core::models::{
    CreatePredicateInput, EntityKind, RecordFactInput, TemporalMode, ValueType,
};

use crate::settings::{PublicWeatherSettings, StoredServerSettings, StoredWeatherSettings};
use crate::ServerState;

// Fixed deterministic UUIDs for weather journal predicates so multi-device sync never collides on slug.
pub const WEATHER_SUMMARY_PRED_ID: &str = "00000000-0000-4000-8000-000000000060";
pub const WEATHER_TEMP_MAX_PRED_ID: &str = "00000000-0000-4000-8000-000000000061";
pub const WEATHER_TEMP_MIN_PRED_ID: &str = "00000000-0000-4000-8000-000000000062";
pub const WEATHER_PRECIP_PRED_ID: &str = "00000000-0000-4000-8000-000000000063";

const LEAD_DAYS_TO_CAPTURE: [i64; 5] = [0, 1, 2, 3, 5];

// DWD RV / DE1200 (1100x1200, 1 km) WGS84 stereographic projection parameters
const RV_NX: usize = 1100;
const RV_NY: usize = 1200;
const RV_NODATA: u32 = 4_294_967_295;
const RV_GAIN: f64 = 0.001;
const RV_OFFSET: f64 = -0.001;
const CARDINALS: [&str; 8] = ["N", "NO", "O", "SO", "S", "SW", "W", "NW"];

#[derive(Debug, Clone)]
pub struct ResolvedWeatherConfig {
    pub enabled: bool,
    pub location_name: String,
    pub latitude: Option<f64>,
    pub longitude: Option<f64>,
    pub write_journal_facts: bool,
    pub enable_radvor: bool,
    pub source: String, // "ui" | "env" | "none"
}

impl ResolvedWeatherConfig {
    pub fn is_ready(&self) -> bool {
        self.enabled && self.latitude.is_some() && self.longitude.is_some()
    }
}

pub fn resolve_weather_config(stored: &StoredWeatherSettings) -> ResolvedWeatherConfig {
    let env_lat = std::env::var("SESHAT_WEATHER_LAT")
        .ok()
        .and_then(|s| s.trim().parse::<f64>().ok());
    let env_lon = std::env::var("SESHAT_WEATHER_LON")
        .ok()
        .and_then(|s| s.trim().parse::<f64>().ok());
    let env_loc = std::env::var("SESHAT_WEATHER_LOCATION")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let env_facts = std::env::var("SESHAT_WEATHER_WRITE_FACTS")
        .ok()
        .map(|s| matches!(s.trim().to_lowercase().as_str(), "1" | "true" | "yes" | "on"));

    let has_ui = stored.latitude.is_some()
        || stored.longitude.is_some()
        || !stored.location_name.trim().is_empty()
        || stored.enabled.is_some()
        || stored.write_journal_facts.is_some()
        || stored.enable_radvor.is_some();

    let latitude = stored.latitude.or(env_lat);
    let longitude = stored.longitude.or(env_lon);
    let location_name = if !stored.location_name.trim().is_empty() {
        stored.location_name.trim().to_string()
    } else {
        env_loc.unwrap_or_default()
    };
    let enabled = stored
        .enabled
        .unwrap_or_else(|| latitude.is_some() && longitude.is_some());
    let write_journal_facts = stored
        .write_journal_facts
        .or(env_facts)
        .unwrap_or(false);
    let enable_radvor = stored.enable_radvor.unwrap_or(true);

    let source = if has_ui {
        "ui"
    } else if env_lat.is_some() && env_lon.is_some() {
        "env"
    } else {
        "none"
    }
    .to_string();

    ResolvedWeatherConfig {
        enabled,
        location_name,
        latitude,
        longitude,
        write_journal_facts,
        enable_radvor,
        source,
    }
}

pub fn public_weather_settings(stored: &StoredServerSettings) -> PublicWeatherSettings {
    let cfg = resolve_weather_config(&stored.weather);
    PublicWeatherSettings {
        enabled: cfg.enabled,
        location_name: cfg.location_name,
        latitude: cfg.latitude,
        longitude: cfg.longitude,
        write_journal_facts: cfg.write_journal_facts,
        enable_radvor: cfg.enable_radvor,
        configured: cfg.latitude.is_some() && cfg.longitude.is_some(),
        source: cfg.source,
    }
}

// ==================== API DTOs ====================

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WeatherHourPoint {
    pub time: String, // "YYYY-MM-DDTHH:MM"
    pub temp: Option<f64>,
    pub precip: Option<f64>,
    pub precip_prob: Option<f64>,
    pub cloud_cover: Option<f64>,
    pub wind_speed: Option<f64>,
    pub wind_gust: Option<f64>,
    pub wind_dir: Option<f64>,
    pub weather_code: Option<i32>,
    pub uv_index: Option<f64>,
    pub source: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WeatherDaySummary {
    pub target_date: String,
    pub model: String,
    pub temp_min: Option<f64>,
    pub temp_max: Option<f64>,
    pub precip_sum: Option<f64>,
    pub precip_prob_max: Option<f64>,
    pub wind_max: Option<f64>,
    pub gust_max: Option<f64>,
    pub uv_max: Option<f64>,
    pub weather_code: Option<i32>,
    pub wind_severity: u8, // 0 = calm, 1 = breezy, 2 = windy
    pub hours: Vec<WeatherHourPoint>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WeatherSnapshotRecord {
    pub target_date: String,
    pub forecast_date: String,
    pub lead_days: i64,
    pub captured_at: String,
    pub model: String,
    pub temp_min: Option<f64>,
    pub temp_max: Option<f64>,
    pub precip_sum: Option<f64>,
    pub precip_prob_max: Option<f64>,
    pub wind_max: Option<f64>,
    pub gust_max: Option<f64>,
    pub uv_max: Option<f64>,
    pub weather_code: Option<i32>,
    pub hours: Vec<WeatherHourPoint>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WeatherActualRecord {
    pub target_date: String,
    pub fetched_at: String,
    pub station_name: Option<String>,
    pub temp_min: Option<f64>,
    pub temp_max: Option<f64>,
    pub temp_avg: Option<f64>,
    pub precip_sum: Option<f64>,
    pub wind_max: Option<f64>,
    pub cloud_avg: Option<f64>,
    pub weather_code: Option<i32>,
    pub hours: Vec<WeatherHourPoint>,
    pub journal_facts_written_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WeatherComparisonItem {
    pub lead_days: i64,
    pub forecast_date: String,
    pub model: String,
    pub forecast_temp_min: Option<f64>,
    pub forecast_temp_max: Option<f64>,
    pub forecast_precip_sum: Option<f64>,
    pub forecast_weather_code: Option<i32>,
    pub delta_temp_min: Option<f64>,
    pub delta_temp_max: Option<f64>,
    pub delta_precip_mm: Option<f64>,
    pub rain_predicted: bool,
    pub rain_actual: bool,
    pub rain_hit: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RadvorStep {
    pub timestamp: String, // "YYYY-MM-DDTHH:MM" (Europe/Berlin local)
    pub precip_mm: f64,
    pub precip_rate_mmh: f64,
    pub precip_max_15km_mmh: f64,
    pub coverage_15km: f64,
    pub nearest_dist_km: Option<f64>,
    pub nearest_cardinal: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RainAlertInfo {
    pub status: String, // "raining" | "upcoming" | "dry"
    pub source: String, // "radvor" | "forecast" | "none"
    pub headline_de: String,
    pub headline_en: String,
    pub detail_de: String,
    pub detail_en: String,
    pub starts_in_minutes: Option<i64>,
    pub ends_in_minutes: Option<i64>,
    pub nearest_dist_km: Option<f64>,
    pub nearest_cardinal: Option<String>,
    pub steps: Vec<RadvorStep>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WeatherDayResponse {
    pub configured: bool,
    pub enabled: bool,
    pub location_name: String,
    pub station_name: Option<String>,
    pub date: String,
    pub day_kind: String, // "past" | "today" | "future"
    pub write_journal_facts: bool,
    pub live_forecast: Option<WeatherDaySummary>,
    pub rain_alert: Option<RainAlertInfo>,
    pub snapshots: Vec<WeatherSnapshotRecord>,
    pub actual: Option<WeatherActualRecord>,
    pub comparisons: Vec<WeatherComparisonItem>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WeatherLeadAccuracy {
    pub lead_days: i64,
    pub sample_count: usize,
    pub mae_temp_max: Option<f64>,
    pub mae_temp_min: Option<f64>,
    pub bias_temp_max: Option<f64>,
    pub mae_precip_mm: Option<f64>,
    pub rain_hits: usize,
    pub rain_total: usize,
    pub rain_accuracy_pct: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WeatherAccuracyDayRow {
    pub target_date: String,
    pub actual_temp_min: Option<f64>,
    pub actual_temp_max: Option<f64>,
    pub actual_precip_sum: Option<f64>,
    pub actual_weather_code: Option<i32>,
    pub lead1_temp_max: Option<f64>,
    pub lead1_precip_sum: Option<f64>,
    pub lead1_delta_max: Option<f64>,
    pub lead1_rain_hit: Option<bool>,
    pub lead3_temp_max: Option<f64>,
    pub lead3_precip_sum: Option<f64>,
    pub lead3_delta_max: Option<f64>,
    pub lead3_rain_hit: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WeatherAccuracyResponse {
    pub days: usize,
    pub location_name: String,
    pub total_actual_days: usize,
    pub by_lead: Vec<WeatherLeadAccuracy>,
    pub recent_days: Vec<WeatherAccuracyDayRow>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GeocodeResultItem {
    pub name: String,
    pub latitude: f64,
    pub longitude: f64,
    pub country: String,
    pub region: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WeatherSyncSummary {
    pub snapshots_saved: usize,
    pub actuals_saved: usize,
    pub journal_facts_written: usize,
    pub station_name: Option<String>,
    pub message: String,
}

// ==================== SQLite WeatherStore ====================

struct RadvorCacheEntry {
    key: String,
    fetched_at: Instant,
    steps: Vec<RadvorStep>,
}

pub struct WeatherStore {
    conn: Connection,
    radvor_cache: Mutex<Option<RadvorCacheEntry>>,
}

impl WeatherStore {
    pub fn open(path: impl AsRef<Path>) -> Result<Self, String> {
        if let Some(parent) = path.as_ref().parent() {
            std::fs::create_dir_all(parent)
                .map_err(|e| format!("Konnte Wetter-DB-Ordner nicht anlegen: {e}"))?;
        }
        let conn =
            Connection::open(path).map_err(|e| format!("Konnte Wetter-DB nicht öffnen: {e}"))?;
        let store = Self {
            conn,
            radvor_cache: Mutex::new(None),
        };
        store.init_schema()?;
        Ok(store)
    }

    pub fn open_in_memory() -> Result<Self, String> {
        let conn = Connection::open_in_memory()
            .map_err(|e| format!("Konnte In-Memory-Wetter-DB nicht öffnen: {e}"))?;
        let store = Self {
            conn,
            radvor_cache: Mutex::new(None),
        };
        store.init_schema()?;
        Ok(store)
    }

    fn init_schema(&self) -> Result<(), String> {
        self.conn
            .execute_batch(
                "
                PRAGMA journal_mode = WAL;
                PRAGMA synchronous = NORMAL;

                CREATE TABLE IF NOT EXISTS weather_snapshots (
                    target_date TEXT NOT NULL,
                    forecast_date TEXT NOT NULL,
                    lead_days INTEGER NOT NULL,
                    captured_at TEXT NOT NULL,
                    model TEXT NOT NULL,
                    temp_min REAL,
                    temp_max REAL,
                    precip_sum REAL,
                    precip_prob_max REAL,
                    wind_max REAL,
                    gust_max REAL,
                    uv_max REAL,
                    weather_code INTEGER,
                    hourly_json TEXT NOT NULL DEFAULT '[]',
                    PRIMARY KEY (target_date, forecast_date)
                );

                CREATE INDEX IF NOT EXISTS idx_weather_snapshots_target
                    ON weather_snapshots (target_date, lead_days);

                CREATE TABLE IF NOT EXISTS weather_actuals (
                    target_date TEXT PRIMARY KEY,
                    fetched_at TEXT NOT NULL,
                    station_name TEXT,
                    temp_min REAL,
                    temp_max REAL,
                    temp_avg REAL,
                    precip_sum REAL,
                    wind_max REAL,
                    cloud_avg REAL,
                    weather_code INTEGER,
                    hourly_json TEXT NOT NULL DEFAULT '[]',
                    journal_facts_written_at TEXT
                );
                ",
            )
            .map_err(|e| format!("Wetter-DB Schema-Fehler: {e}"))
    }

    /// Saves a forecast snapshot for `(target_date, forecast_date)` if not already captured today,
    /// preserving the original morning forecast so later intraday updates don't overwrite history.
    pub fn insert_snapshot_if_missing(&self, snap: &WeatherSnapshotRecord) -> Result<bool, String> {
        let hourly_json =
            serde_json::to_string(&snap.hours).unwrap_or_else(|_| "[]".to_string());
        let rows = self
            .conn
            .execute(
                "INSERT OR IGNORE INTO weather_snapshots (
                    target_date, forecast_date, lead_days, captured_at, model,
                    temp_min, temp_max, precip_sum, precip_prob_max,
                    wind_max, gust_max, uv_max, weather_code, hourly_json
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)",
                params![
                    snap.target_date,
                    snap.forecast_date,
                    snap.lead_days,
                    snap.captured_at,
                    snap.model,
                    snap.temp_min,
                    snap.temp_max,
                    snap.precip_sum,
                    snap.precip_prob_max,
                    snap.wind_max,
                    snap.gust_max,
                    snap.uv_max,
                    snap.weather_code,
                    hourly_json,
                ],
            )
            .map_err(|e| format!("Snapshot speichern fehlgeschlagen: {e}"))?;
        Ok(rows > 0)
    }

    pub fn upsert_actual(&self, act: &WeatherActualRecord) -> Result<(), String> {
        let hourly_json =
            serde_json::to_string(&act.hours).unwrap_or_else(|_| "[]".to_string());
        self.conn
            .execute(
                "INSERT INTO weather_actuals (
                    target_date, fetched_at, station_name, temp_min, temp_max, temp_avg,
                    precip_sum, wind_max, cloud_avg, weather_code, hourly_json, journal_facts_written_at
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)
                 ON CONFLICT(target_date) DO UPDATE SET
                    fetched_at = excluded.fetched_at,
                    station_name = COALESCE(excluded.station_name, weather_actuals.station_name),
                    temp_min = excluded.temp_min,
                    temp_max = excluded.temp_max,
                    temp_avg = excluded.temp_avg,
                    precip_sum = excluded.precip_sum,
                    wind_max = excluded.wind_max,
                    cloud_avg = excluded.cloud_avg,
                    weather_code = excluded.weather_code,
                    hourly_json = excluded.hourly_json",
                params![
                    act.target_date,
                    act.fetched_at,
                    act.station_name,
                    act.temp_min,
                    act.temp_max,
                    act.temp_avg,
                    act.precip_sum,
                    act.wind_max,
                    act.cloud_avg,
                    act.weather_code,
                    hourly_json,
                    act.journal_facts_written_at,
                ],
            )
            .map_err(|e| format!("Ist-Wetter speichern fehlgeschlagen: {e}"))?;
        Ok(())
    }

    pub fn mark_journal_facts_written(&self, target_date: &str, when: &str) -> Result<(), String> {
        self.conn
            .execute(
                "UPDATE weather_actuals SET journal_facts_written_at = ?1 WHERE target_date = ?2",
                params![when, target_date],
            )
            .map_err(|e| format!("Journal-Fact-Status speichern fehlgeschlagen: {e}"))?;
        Ok(())
    }

    pub fn get_snapshots_for_date(
        &self,
        target_date: &str,
    ) -> Result<Vec<WeatherSnapshotRecord>, String> {
        let mut stmt = self
            .conn
            .prepare(
                "SELECT target_date, forecast_date, lead_days, captured_at, model,
                        temp_min, temp_max, precip_sum, precip_prob_max,
                        wind_max, gust_max, uv_max, weather_code, hourly_json
                 FROM weather_snapshots
                 WHERE target_date = ?1
                 ORDER BY lead_days ASC, forecast_date DESC",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![target_date], |r| {
                let hourly_str: String = r.get(13)?;
                let hours: Vec<WeatherHourPoint> =
                    serde_json::from_str(&hourly_str).unwrap_or_default();
                Ok(WeatherSnapshotRecord {
                    target_date: r.get(0)?,
                    forecast_date: r.get(1)?,
                    lead_days: r.get(2)?,
                    captured_at: r.get(3)?,
                    model: r.get(4)?,
                    temp_min: r.get(5)?,
                    temp_max: r.get(6)?,
                    precip_sum: r.get(7)?,
                    precip_prob_max: r.get(8)?,
                    wind_max: r.get(9)?,
                    gust_max: r.get(10)?,
                    uv_max: r.get(11)?,
                    weather_code: r.get(12)?,
                    hours,
                })
            })
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(|e| e.to_string())?);
        }
        Ok(out)
    }

    pub fn get_actual_for_date(
        &self,
        target_date: &str,
    ) -> Result<Option<WeatherActualRecord>, String> {
        self.conn
            .query_row(
                "SELECT target_date, fetched_at, station_name, temp_min, temp_max, temp_avg,
                        precip_sum, wind_max, cloud_avg, weather_code, hourly_json, journal_facts_written_at
                 FROM weather_actuals
                 WHERE target_date = ?1",
                params![target_date],
                |r| {
                    let hourly_str: String = r.get(10)?;
                    let hours: Vec<WeatherHourPoint> =
                        serde_json::from_str(&hourly_str).unwrap_or_default();
                    Ok(WeatherActualRecord {
                        target_date: r.get(0)?,
                        fetched_at: r.get(1)?,
                        station_name: r.get(2)?,
                        temp_min: r.get(3)?,
                        temp_max: r.get(4)?,
                        temp_avg: r.get(5)?,
                        precip_sum: r.get(6)?,
                        wind_max: r.get(7)?,
                        cloud_avg: r.get(8)?,
                        weather_code: r.get(9)?,
                        hours,
                        journal_facts_written_at: r.get(11)?,
                    })
                },
            )
            .optional()
            .map_err(|e| e.to_string())
    }

    pub fn compute_accuracy(
        &self,
        days: usize,
        location_name: &str,
        today_berlin: NaiveDate,
    ) -> Result<WeatherAccuracyResponse, String> {
        let clamped_days = days.clamp(7, 365);
        let since = (today_berlin - ChronoDuration::days(clamped_days as i64))
            .format("%Y-%m-%d")
            .to_string();
        let until = (today_berlin - ChronoDuration::days(1))
            .format("%Y-%m-%d")
            .to_string();

        let mut stmt = self
            .conn
            .prepare(
                "SELECT target_date, fetched_at, station_name, temp_min, temp_max, temp_avg,
                        precip_sum, wind_max, cloud_avg, weather_code, hourly_json, journal_facts_written_at
                 FROM weather_actuals
                 WHERE target_date >= ?1 AND target_date <= ?2
                 ORDER BY target_date DESC",
            )
            .map_err(|e| e.to_string())?;
        let actual_rows = stmt
            .query_map(params![since, until], |r| {
                Ok(WeatherActualRecord {
                    target_date: r.get(0)?,
                    fetched_at: r.get(1)?,
                    station_name: r.get(2)?,
                    temp_min: r.get(3)?,
                    temp_max: r.get(4)?,
                    temp_avg: r.get(5)?,
                    precip_sum: r.get(6)?,
                    wind_max: r.get(7)?,
                    cloud_avg: r.get(8)?,
                    weather_code: r.get(9)?,
                    hours: Vec::new(),
                    journal_facts_written_at: r.get(11)?,
                })
            })
            .map_err(|e| e.to_string())?;

        let mut actuals = Vec::new();
        for row in actual_rows {
            actuals.push(row.map_err(|e| e.to_string())?);
        }

        #[derive(Default)]
        struct LeadBucket {
            count: usize,
            abs_max_sum: f64,
            abs_max_n: usize,
            bias_max_sum: f64,
            abs_min_sum: f64,
            abs_min_n: usize,
            abs_precip_sum: f64,
            abs_precip_n: usize,
            rain_hits: usize,
            rain_total: usize,
        }

        let mut buckets: HashMap<i64, LeadBucket> = HashMap::new();
        let mut recent_days = Vec::new();

        for act in &actuals {
            let snaps = self.get_snapshots_for_date(&act.target_date)?;
            let comps = build_comparisons(&snaps, act);
            let mut lead1: Option<&WeatherComparisonItem> = None;
            let mut lead3: Option<&WeatherComparisonItem> = None;

            for c in &comps {
                if c.lead_days == 1 {
                    lead1 = Some(c);
                } else if c.lead_days == 3 {
                    lead3 = Some(c);
                }
                let b = buckets.entry(c.lead_days).or_default();
                b.count += 1;
                if let Some(d) = c.delta_temp_max {
                    b.abs_max_sum += d.abs();
                    b.bias_max_sum += d;
                    b.abs_max_n += 1;
                }
                if let Some(d) = c.delta_temp_min {
                    b.abs_min_sum += d.abs();
                    b.abs_min_n += 1;
                }
                if let Some(d) = c.delta_precip_mm {
                    b.abs_precip_sum += d.abs();
                    b.abs_precip_n += 1;
                }
                b.rain_total += 1;
                if c.rain_hit {
                    b.rain_hits += 1;
                }
            }

            if recent_days.len() < 30 {
                recent_days.push(WeatherAccuracyDayRow {
                    target_date: act.target_date.clone(),
                    actual_temp_min: act.temp_min,
                    actual_temp_max: act.temp_max,
                    actual_precip_sum: act.precip_sum,
                    actual_weather_code: act.weather_code,
                    lead1_temp_max: lead1.and_then(|c| c.forecast_temp_max),
                    lead1_precip_sum: lead1.and_then(|c| c.forecast_precip_sum),
                    lead1_delta_max: lead1.and_then(|c| c.delta_temp_max),
                    lead1_rain_hit: lead1.map(|c| c.rain_hit),
                    lead3_temp_max: lead3.and_then(|c| c.forecast_temp_max),
                    lead3_precip_sum: lead3.and_then(|c| c.forecast_precip_sum),
                    lead3_delta_max: lead3.and_then(|c| c.delta_temp_max),
                    lead3_rain_hit: lead3.map(|c| c.rain_hit),
                });
            }
        }

        let mut by_lead = Vec::new();
        for lead in LEAD_DAYS_TO_CAPTURE {
            if let Some(b) = buckets.get(&lead) {
                if b.count > 0 {
                    by_lead.push(WeatherLeadAccuracy {
                        lead_days: lead,
                        sample_count: b.count,
                        mae_temp_max: (b.abs_max_n > 0)
                            .then(|| round1(b.abs_max_sum / b.abs_max_n as f64)),
                        mae_temp_min: (b.abs_min_n > 0)
                            .then(|| round1(b.abs_min_sum / b.abs_min_n as f64)),
                        bias_temp_max: (b.abs_max_n > 0)
                            .then(|| round1(b.bias_max_sum / b.abs_max_n as f64)),
                        mae_precip_mm: (b.abs_precip_n > 0)
                            .then(|| round1(b.abs_precip_sum / b.abs_precip_n as f64)),
                        rain_hits: b.rain_hits,
                        rain_total: b.rain_total,
                        rain_accuracy_pct: (b.rain_total > 0).then(|| {
                            round1((b.rain_hits as f64 / b.rain_total as f64) * 100.0)
                        }),
                    });
                }
            }
        }

        Ok(WeatherAccuracyResponse {
            days: clamped_days,
            location_name: location_name.to_string(),
            total_actual_days: actuals.len(),
            by_lead,
            recent_days,
        })
    }

    pub fn get_cached_radvor(&self, key: &str) -> Option<Vec<RadvorStep>> {
        let guard = self.radvor_cache.lock().ok()?;
        let entry = guard.as_ref()?;
        if entry.key == key && entry.fetched_at.elapsed() < Duration::from_secs(180) {
            return Some(entry.steps.clone());
        }
        None
    }

    pub fn put_cached_radvor(&self, key: String, steps: Vec<RadvorStep>) {
        if let Ok(mut guard) = self.radvor_cache.lock() {
            *guard = Some(RadvorCacheEntry {
                key,
                fetched_at: Instant::now(),
                steps,
            });
        }
    }
}

// ==================== Timezone (Europe/Berlin DST helper) ====================

/// Computes current Europe/Berlin local `NaiveDateTime` without pulling in `chrono-tz`.
/// Uses EU DST rule: last Sunday of March 01:00 UTC to last Sunday of October 01:00 UTC.
pub fn now_berlin() -> NaiveDateTime {
    utc_to_berlin(Utc::now().naive_utc())
}

pub fn utc_to_berlin(utc: NaiveDateTime) -> NaiveDateTime {
    let offset_hours = if is_eu_dst(utc) { 2 } else { 1 };
    utc + ChronoDuration::hours(offset_hours)
}

fn last_sunday_of_month(year: i32, month: u32) -> NaiveDate {
    let next_month_first = if month == 12 {
        NaiveDate::from_ymd_opt(year + 1, 1, 1).unwrap()
    } else {
        NaiveDate::from_ymd_opt(year, month + 1, 1).unwrap()
    };
    let last_day = next_month_first - ChronoDuration::days(1);
    let back = last_day.weekday().num_days_from_sunday() as i64;
    last_day - ChronoDuration::days(back)
}

fn is_eu_dst(utc: NaiveDateTime) -> bool {
    let year = utc.date().year();
    let dst_start = last_sunday_of_month(year, 3)
        .and_hms_opt(1, 0, 0)
        .unwrap();
    let dst_end = last_sunday_of_month(year, 10)
        .and_then_safe_hms(1, 0, 0);
    utc >= dst_start && utc < dst_end
}

trait NaiveDateExt {
    fn and_then_safe_hms(self, h: u32, m: u32, s: u32) -> NaiveDateTime;
}

impl NaiveDateExt for NaiveDate {
    fn and_then_safe_hms(self, h: u32, m: u32, s: u32) -> NaiveDateTime {
        self.and_hms_opt(h, m, s).unwrap()
    }
}

fn round1(v: f64) -> f64 {
    (v * 10.0).round() / 10.0
}

fn round2(v: f64) -> f64 {
    (v * 100.0).round() / 100.0
}

/// Wind severity 0..=2 using walk-friendly thresholds:
/// sustained <12 / <25 / >=25 km/h; gusts <30 / <55 / >=55 km/h.
pub fn wind_severity(speed: Option<f64>, gust: Option<f64>) -> u8 {
    let s = match speed {
        None => 0,
        Some(v) if v < 12.0 => 0,
        Some(v) if v < 25.0 => 1,
        Some(_) => 2,
    };
    let g = match gust {
        None => 0,
        Some(v) if v < 30.0 => 0,
        Some(v) if v < 55.0 => 1,
        Some(_) => 2,
    };
    s.max(g)
}

pub fn wmo_icon_and_label(code: Option<i32>) -> (&'static str, &'static str) {
    match code.unwrap_or(-1) {
        0 => ("☀️", "Klar"),
        1 => ("🌤️", "Überwiegend klar"),
        2 => ("⛅", "Teils bewölkt"),
        3 => ("☁️", "Bedeckt"),
        45 | 48 => ("🌫️", "Nebel"),
        51 | 53 => ("🌦️", "Nieselregen"),
        55 | 56 | 57 => ("🌧️", "Starker Niesel"),
        61 => ("🌦️", "Leichter Regen"),
        63 => ("🌧️", "Regen"),
        65 | 66 | 67 => ("🌧️", "Starker Regen"),
        71 | 73 | 77 => ("🌨️", "Schneefall"),
        75 => ("❄️", "Starker Schneefall"),
        80 => ("🌦️", "Leichte Schauer"),
        81 => ("🌧️", "Schauer"),
        82 => ("⛈️", "Heftige Schauer"),
        85 | 86 => ("🌨️", "Schneeschauer"),
        95 | 96 | 99 => ("⛈️", "Gewitter"),
        _ => ("🌡️", "Wetter"),
    }
}

fn brightsky_icon_to_wmo(icon: Option<&str>, condition: Option<&str>, precip: f64, cloud: Option<f64>) -> Option<i32> {
    if let Some(c) = condition {
        match c {
            "thunderstorm" => return Some(95),
            "snow" | "sleet" | "hail" => return Some(73),
            "rain" => return Some(if precip >= 5.0 { 65 } else if precip >= 1.0 { 63 } else { 61 }),
            "fog" => return Some(45),
            _ => {}
        }
    }
    if let Some(ic) = icon {
        match ic {
            "thunderstorm" => return Some(95),
            "snow" | "sleet" | "hail" => return Some(73),
            "rain" => return Some(if precip >= 5.0 { 65 } else if precip >= 1.0 { 63 } else { 61 }),
            "fog" => return Some(45),
            "clear-day" | "clear-night" => return Some(0),
            "partly-cloudy-day" | "partly-cloudy-night" => return Some(2),
            "cloudy" | "wind" => return Some(3),
            _ => {}
        }
    }
    if precip >= 0.5 {
        Some(61)
    } else if let Some(cl) = cloud {
        if cl < 20.0 {
            Some(0)
        } else if cl < 65.0 {
            Some(2)
        } else {
            Some(3)
        }
    } else {
        None
    }
}

// ==================== HTTP Clients (Open-Meteo & Bright Sky) ====================

fn http_client(timeout_secs: u64) -> Result<Client, String> {
    Client::builder()
        .connect_timeout(Duration::from_secs(8))
        .timeout(Duration::from_secs(timeout_secs))
        .user_agent("Seshat-Weather/0.5")
        .build()
        .map_err(|e| format!("HTTP-Client Fehler: {e}"))
}

#[derive(Debug, Deserialize)]
struct OpenMeteoResp {
    #[serde(default)]
    utc_offset_seconds: Option<i64>,
    hourly: Option<OpenMeteoHourly>,
    minutely_15: Option<OpenMeteoMinutely15>,
}

#[derive(Debug, Deserialize)]
struct OpenMeteoMinutely15 {
    time: Option<Vec<String>>,
    precipitation: Option<Vec<Option<f64>>>,
}

#[derive(Debug, Clone)]
pub struct ForecastBundle {
    pub hours: Vec<WeatherHourPoint>,
    pub minutely_15: Vec<RadvorStep>,
    pub utc_offset_seconds: Option<i64>,
}

/// Returns true if `(lat, lon)` falls inside DWD's DE1200 radar composite coverage
/// (Germany plus neighboring parts of AT/CH/NL/BE/FR/PL/CZ/DK).
pub fn is_in_dwd_radvor_grid(lat: f64, lon: f64) -> bool {
    let (gx, gy) = latlon_to_rv_grid(lat, lon);
    gx >= 0 && gx < RV_NX as isize && gy >= 0 && gy < RV_NY as isize
}

/// Returns true if `(lat, lon)` is inside DWD ICON-D2's high-resolution Central Europe domain.
pub fn is_in_icon_d2_domain(lat: f64, lon: f64) -> bool {
    (43.5..=58.0).contains(&lat) && (-3.0..=20.5).contains(&lon)
}

/// Computes local wall-clock time for a UTC offset in seconds (falls back to Europe/Berlin).
pub fn now_for_utc_offset(utc_offset_seconds: Option<i64>) -> NaiveDateTime {
    match utc_offset_seconds {
        Some(secs) => Utc::now().naive_utc() + ChronoDuration::seconds(secs),
        None => now_berlin(),
    }
}

#[derive(Debug, Deserialize)]
struct OpenMeteoHourly {
    time: Option<Vec<String>>,
    temperature_2m: Option<Vec<Option<f64>>>,
    precipitation: Option<Vec<Option<f64>>>,
    precipitation_probability: Option<Vec<Option<f64>>>,
    cloud_cover: Option<Vec<Option<f64>>>,
    wind_speed_10m: Option<Vec<Option<f64>>>,
    wind_gusts_10m: Option<Vec<Option<f64>>>,
    wind_direction_10m: Option<Vec<Option<f64>>>,
    weather_code: Option<Vec<Option<i32>>>,
    uv_index: Option<Vec<Option<f64>>>,
}

#[derive(Debug, Deserialize)]
struct OpenMeteoGeoResp {
    results: Option<Vec<OpenMeteoGeoItem>>,
}

#[derive(Debug, Deserialize)]
struct OpenMeteoGeoItem {
    name: String,
    latitude: f64,
    longitude: f64,
    #[serde(default)]
    country: String,
    #[serde(default)]
    admin1: String,
}

pub async fn geocode_location(query: &str) -> Result<Vec<GeocodeResultItem>, String> {
    let trimmed = query.trim();
    if trimmed.len() < 2 {
        return Ok(Vec::new());
    }
    let client = http_client(10)?;
    let resp = client
        .get("https://geocoding-api.open-meteo.com/v1/search")
        .query(&[
            ("name", trimmed),
            ("count", "6"),
            ("language", "de"),
            ("format", "json"),
        ])
        .send()
        .await
        .map_err(|e| format!("Open-Meteo Geocoding fehlgeschlagen: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("Open-Meteo Geocoding HTTP {}", resp.status()));
    }
    let text = resp.text().await.map_err(|e| e.to_string())?;
    let parsed: OpenMeteoGeoResp = serde_json::from_str(&text).map_err(|e| e.to_string())?;
    Ok(parsed
        .results
        .unwrap_or_default()
        .into_iter()
        .map(|r| GeocodeResultItem {
            name: r.name,
            latitude: r.latitude,
            longitude: r.longitude,
            country: r.country,
            region: r.admin1,
        })
        .collect())
}

async fn fetch_open_meteo_raw(
    client: &Client,
    base_url: &str,
    lat: f64,
    lon: f64,
    start_date: NaiveDate,
    end_date: NaiveDate,
    model: Option<&str>,
    hourly_fields: &str,
    include_minutely_15: bool,
) -> Result<OpenMeteoResp, String> {
    let start_s = start_date.format("%Y-%m-%d").to_string();
    let end_s = end_date.format("%Y-%m-%d").to_string();
    let lat_s = format!("{lat:.5}");
    let lon_s = format!("{lon:.5}");

    let mut req = client.get(base_url).query(&[
        ("latitude", lat_s.as_str()),
        ("longitude", lon_s.as_str()),
        ("hourly", hourly_fields),
        ("timezone", "auto"),
        ("start_date", start_s.as_str()),
        ("end_date", end_s.as_str()),
    ]);
    if let Some(m) = model {
        req = req.query(&[("models", m)]);
    }
    if include_minutely_15 {
        req = req.query(&[("minutely_15", "precipitation")]);
    }
    let resp = req
        .send()
        .await
        .map_err(|e| format!("Open-Meteo Anfrage fehlgeschlagen: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("Open-Meteo HTTP {}", resp.status()));
    }
    let text = resp.text().await.map_err(|e| e.to_string())?;
    serde_json::from_str(&text).map_err(|e| format!("Open-Meteo JSON-Fehler: {e}"))
}

async fn fetch_open_meteo_model(
    client: &Client,
    lat: f64,
    lon: f64,
    start_date: NaiveDate,
    end_date: NaiveDate,
    model: Option<&str>,
    hourly_fields: &str,
) -> Result<(OpenMeteoHourly, Option<i64>), String> {
    let parsed = fetch_open_meteo_raw(
        client,
        "https://api.open-meteo.com/v1/forecast",
        lat,
        lon,
        start_date,
        end_date,
        model,
        hourly_fields,
        false,
    )
    .await?;
    let hourly = parsed
        .hourly
        .ok_or_else(|| "Open-Meteo lieferte keine Stundendaten.".to_string())?;
    Ok((hourly, parsed.utc_offset_seconds))
}

fn opt_at<T: Copy>(vec: &Option<Vec<Option<T>>>, idx: usize) -> Option<T> {
    vec.as_ref().and_then(|v| v.get(idx)).and_then(|x| *x)
}

fn parse_minutely_15_steps(m15: Option<OpenMeteoMinutely15>) -> Vec<RadvorStep> {
    let Some(m) = m15 else { return Vec::new() };
    let (Some(times), Some(precips)) = (m.time, m.precipitation) else {
        return Vec::new();
    };
    times
        .into_iter()
        .zip(precips.into_iter())
        .filter_map(|(t, p_opt)| {
            let p = p_opt?;
            let mm = p.max(0.0);
            Some(RadvorStep {
                timestamp: t,
                precip_mm: (mm * 1000.0).round() / 1000.0,
                precip_rate_mmh: round2(mm * 4.0),
                precip_max_15km_mmh: round2(mm * 4.0),
                coverage_15km: if mm > 0.0 { 100.0 } else { 0.0 },
                nearest_dist_km: None,
                nearest_cardinal: None,
            })
        })
        .collect()
}

/// Worldwide forecast fetcher:
/// - Inside Central Europe (ICON-D2 domain): Open-Meteo `icon_d2` + automatic `ecmwf_ifs025` fallback + `uv_index`.
/// - Worldwide outside ICON-D2: Open-Meteo `best_match` (automatically selects NOAA HRRR/GFS,
///   UK Met Office, Météo-France AROME, JMA, ECMWF, etc.) + `uv_index` + `minutely_15` nowcast.
pub async fn fetch_forecast_bundle(
    lat: f64,
    lon: f64,
    start_date: NaiveDate,
    end_date: NaiveDate,
    include_minutely_15: bool,
) -> Result<ForecastBundle, String> {
    const FIELDS: &str = "temperature_2m,precipitation,precipitation_probability,cloud_cover,wind_speed_10m,wind_gusts_10m,wind_direction_10m,weather_code";
    const FIELDS_WITH_UV: &str = "temperature_2m,precipitation,precipitation_probability,cloud_cover,wind_speed_10m,wind_gusts_10m,wind_direction_10m,weather_code,uv_index";
    let client = http_client(15)?;

    if !is_in_icon_d2_domain(lat, lon) {
        let parsed = fetch_open_meteo_raw(
            &client,
            "https://api.open-meteo.com/v1/forecast",
            lat,
            lon,
            start_date,
            end_date,
            None, // best_match picks the best local high-res model worldwide
            FIELDS_WITH_UV,
            include_minutely_15,
        )
        .await?;
        let utc_offset_seconds = parsed.utc_offset_seconds;
        let minutely_15 = parse_minutely_15_steps(parsed.minutely_15);
        let h = parsed
            .hourly
            .ok_or_else(|| "Open-Meteo lieferte keine Stundendaten.".to_string())?;
        let mut hours = Vec::new();
        if let Some(ref times) = h.time {
            for (i, time) in times.iter().enumerate() {
                hours.push(WeatherHourPoint {
                    time: time.clone(),
                    temp: opt_at(&h.temperature_2m, i),
                    precip: opt_at(&h.precipitation, i),
                    precip_prob: opt_at(&h.precipitation_probability, i),
                    cloud_cover: opt_at(&h.cloud_cover, i),
                    wind_speed: opt_at(&h.wind_speed_10m, i),
                    wind_gust: opt_at(&h.wind_gusts_10m, i),
                    wind_dir: opt_at(&h.wind_direction_10m, i),
                    weather_code: opt_at(&h.weather_code, i),
                    uv_index: opt_at(&h.uv_index, i),
                    source: "Best-Match".to_string(),
                });
            }
        }
        return Ok(ForecastBundle {
            hours,
            minutely_15,
            utc_offset_seconds,
        });
    }

    let icon_res =
        fetch_open_meteo_model(&client, lat, lon, start_date, end_date, Some("icon_d2"), FIELDS)
            .await;

    let mut utc_offset_seconds: Option<i64> = None;
    let (primary, needs_fallback) = match icon_res {
        Ok((h, off)) => {
            utc_offset_seconds = off;
            let has_null = h
                .temperature_2m
                .as_ref()
                .map(|v| v.iter().any(|x| x.is_none()))
                .unwrap_or(true);
            (Some(h), has_null)
        }
        Err(_) => (None, true),
    };

    let ecmwf = if needs_fallback {
        match fetch_open_meteo_model(
            &client,
            lat,
            lon,
            start_date,
            end_date,
            Some("ecmwf_ifs025"),
            FIELDS,
        )
        .await
        {
            Ok((h, off)) => {
                if utc_offset_seconds.is_none() {
                    utc_offset_seconds = off;
                }
                Some(h)
            }
            Err(_) => None,
        }
    } else {
        None
    };

    let uv_raw = fetch_open_meteo_raw(
        &client,
        "https://api.open-meteo.com/v1/forecast",
        lat,
        lon,
        start_date,
        end_date,
        None,
        "uv_index",
        include_minutely_15,
    )
    .await
    .ok();

    let minutely_15 = uv_raw
        .as_ref()
        .and_then(|r| {
            r.minutely_15.as_ref().map(|m| OpenMeteoMinutely15 {
                time: m.time.clone(),
                precipitation: m.precipitation.clone(),
            })
        })
        .map(|m| parse_minutely_15_steps(Some(m)))
        .unwrap_or_default();

    let uv_map: HashMap<String, f64> = uv_raw
        .and_then(|r| r.hourly)
        .map(|uv| {
            let mut m = HashMap::new();
            if let (Some(times), Some(vals)) = (uv.time, uv.uv_index) {
                for (t, v) in times.into_iter().zip(vals.into_iter()) {
                    if let Some(val) = v {
                        m.insert(t, val);
                    }
                }
            }
            m
        })
        .unwrap_or_default();

    let mut ecmwf_idx: HashMap<String, usize> = HashMap::new();
    if let Some(ref ec) = ecmwf {
        if let Some(ref times) = ec.time {
            for (i, t) in times.iter().enumerate() {
                ecmwf_idx.insert(t.clone(), i);
            }
        }
    }

    let mut hours = Vec::new();
    if let Some(ref icon) = primary {
        if let Some(ref times) = icon.time {
            for (i, time) in times.iter().enumerate() {
                let mut temp = opt_at(&icon.temperature_2m, i);
                let mut precip = opt_at(&icon.precipitation, i);
                let mut precip_prob = opt_at(&icon.precipitation_probability, i);
                let mut cloud = opt_at(&icon.cloud_cover, i);
                let mut wind_speed = opt_at(&icon.wind_speed_10m, i);
                let mut wind_gust = opt_at(&icon.wind_gusts_10m, i);
                let mut wind_dir = opt_at(&icon.wind_direction_10m, i);
                let mut code = opt_at(&icon.weather_code, i);
                let mut source = "ICON-D2".to_string();

                if temp.is_none() {
                    if let (Some(ec), Some(&j)) = (&ecmwf, ecmwf_idx.get(time)) {
                        temp = opt_at(&ec.temperature_2m, j);
                        precip = opt_at(&ec.precipitation, j);
                        precip_prob = opt_at(&ec.precipitation_probability, j);
                        cloud = opt_at(&ec.cloud_cover, j);
                        wind_speed = opt_at(&ec.wind_speed_10m, j);
                        wind_gust = opt_at(&ec.wind_gusts_10m, j);
                        wind_dir = opt_at(&ec.wind_direction_10m, j);
                        code = opt_at(&ec.weather_code, j);
                        source = "ECMWF".to_string();
                    }
                }

                hours.push(WeatherHourPoint {
                    time: time.clone(),
                    temp,
                    precip,
                    precip_prob,
                    cloud_cover: cloud,
                    wind_speed,
                    wind_gust,
                    wind_dir,
                    weather_code: code,
                    uv_index: uv_map.get(time).copied(),
                    source,
                });
            }
        }
    } else if let Some(ref ec) = ecmwf {
        if let Some(ref times) = ec.time {
            for (j, time) in times.iter().enumerate() {
                hours.push(WeatherHourPoint {
                    time: time.clone(),
                    temp: opt_at(&ec.temperature_2m, j),
                    precip: opt_at(&ec.precipitation, j),
                    precip_prob: opt_at(&ec.precipitation_probability, j),
                    cloud_cover: opt_at(&ec.cloud_cover, j),
                    wind_speed: opt_at(&ec.wind_speed_10m, j),
                    wind_gust: opt_at(&ec.wind_gusts_10m, j),
                    wind_dir: opt_at(&ec.wind_direction_10m, j),
                    weather_code: opt_at(&ec.weather_code, j),
                    uv_index: uv_map.get(time).copied(),
                    source: "ECMWF".to_string(),
                });
            }
        }
    } else {
        return Err("Weder ICON-D2 noch ECMWF lieferten Vorhersagedaten.".into());
    }

    Ok(ForecastBundle {
        hours,
        minutely_15,
        utc_offset_seconds,
    })
}

pub async fn fetch_forecast_hours(
    lat: f64,
    lon: f64,
    start_date: NaiveDate,
    end_date: NaiveDate,
) -> Result<Vec<WeatherHourPoint>, String> {
    Ok(fetch_forecast_bundle(lat, lon, start_date, end_date, false)
        .await?
        .hours)
}

pub fn summarize_day_hours(target_date: &str, hours: Vec<WeatherHourPoint>) -> WeatherDaySummary {
    let mut temp_min: Option<f64> = None;
    let mut temp_max: Option<f64> = None;
    let mut precip_sum: f64 = 0.0;
    let mut has_precip = false;
    let mut precip_prob_max: Option<f64> = None;
    let mut wind_max: Option<f64> = None;
    let mut gust_max: Option<f64> = None;
    let mut uv_max: Option<f64> = None;
    let mut models: HashSet<String> = HashSet::new();
    let mut daytime_codes: Vec<i32> = Vec::new();
    let mut all_codes: Vec<i32> = Vec::new();

    for h in &hours {
        models.insert(h.source.clone());
        if let Some(t) = h.temp {
            temp_min = Some(temp_min.map_or(t, |m| m.min(t)));
            temp_max = Some(temp_max.map_or(t, |m| m.max(t)));
        }
        if let Some(p) = h.precip {
            precip_sum += p.max(0.0);
            has_precip = true;
        }
        if let Some(pp) = h.precip_prob {
            precip_prob_max = Some(precip_prob_max.map_or(pp, |m| m.max(pp)));
        }
        if let Some(w) = h.wind_speed {
            wind_max = Some(wind_max.map_or(w, |m| m.max(w)));
        }
        if let Some(g) = h.wind_gust {
            gust_max = Some(gust_max.map_or(g, |m| m.max(g)));
        }
        if let Some(uv) = h.uv_index {
            uv_max = Some(uv_max.map_or(uv, |m| m.max(uv)));
        }
        if let Some(c) = h.weather_code {
            all_codes.push(c);
            if let Some(hh) = h.time.get(11..13).and_then(|s| s.parse::<u32>().ok()) {
                if (7..=21).contains(&hh) {
                    daytime_codes.push(c);
                }
            }
        }
    }

    let weather_code = pick_representative_wmo(&daytime_codes)
        .or_else(|| pick_representative_wmo(&all_codes));
    let model = if models.contains("ICON-D2") && models.contains("ECMWF") {
        "ICON-D2+ECMWF".to_string()
    } else if models.contains("ICON-D2") {
        "ICON-D2".to_string()
    } else if models.contains("ECMWF") {
        "ECMWF".to_string()
    } else if models.contains("Best-Match") {
        "Open-Meteo (Best Match)".to_string()
    } else {
        "Open-Meteo".to_string()
    };

    WeatherDaySummary {
        target_date: target_date.to_string(),
        model,
        temp_min: temp_min.map(round1),
        temp_max: temp_max.map(round1),
        precip_sum: has_precip.then(|| round1(precip_sum)),
        precip_prob_max: precip_prob_max.map(round1),
        wind_max: wind_max.map(round1),
        gust_max: gust_max.map(round1),
        uv_max: uv_max.map(round1),
        weather_code,
        wind_severity: wind_severity(wind_max, gust_max),
        hours,
    }
}

fn pick_representative_wmo(codes: &[i32]) -> Option<i32> {
    // Prefer the most significant weather condition (thunderstorm > rain/snow > fog > cloudy > clear)
    codes
        .iter()
        .copied()
        .max_by_key(|&c| match c {
            95..=99 => 90,
            82 | 65 | 67 | 75 => 80,
            61..=66 | 71..=77 | 80..=86 => 70,
            51..=57 => 60,
            45 | 48 => 40,
            3 => 30,
            2 => 20,
            1 => 10,
            0 => 5,
            _ => 0,
        })
}

// ==================== Bright Sky (DWD Measurements) ====================

#[derive(Debug, Deserialize)]
struct BrightSkyWeatherResp {
    weather: Option<Vec<BrightSkyRecord>>,
    sources: Option<Vec<BrightSkySource>>,
}

#[derive(Debug, Deserialize)]
struct BrightSkyRecord {
    timestamp: Option<String>,
    temperature: Option<f64>,
    precipitation: Option<f64>,
    wind_speed: Option<f64>,
    wind_gust_speed: Option<f64>,
    wind_direction: Option<f64>,
    cloud_cover: Option<f64>,
    condition: Option<String>,
    icon: Option<String>,
}

#[derive(Debug, Deserialize)]
struct BrightSkySourcesResp {
    sources: Option<Vec<BrightSkySource>>,
}

#[derive(Debug, Deserialize)]
struct BrightSkySource {
    station_name: Option<String>,
    observation_type: Option<String>,
    distance: Option<f64>,
}

pub async fn fetch_nearest_dwd_station(lat: f64, lon: f64) -> Option<String> {
    let client = http_client(10).ok()?;
    let resp = client
        .get("https://api.brightsky.dev/sources")
        .query(&[("lat", format!("{lat:.5}")), ("lon", format!("{lon:.5}"))])
        .send()
        .await
        .ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let text = resp.text().await.ok()?;
    let parsed: BrightSkySourcesResp = serde_json::from_str(&text).ok()?;
    let mut best: Option<(f64, String)> = None;
    for s in parsed.sources.unwrap_or_default() {
        let obs = s.observation_type.as_deref().unwrap_or("");
        if obs != "historical" && obs != "synop" {
            continue;
        }
        let (Some(name), Some(dist)) = (s.station_name, s.distance) else {
            continue;
        };
        if best.as_ref().map_or(true, |(d, _)| dist < *d) {
            best = Some((dist, name));
        }
    }
    best.map(|(dist, name)| format!("{name} ({:.1} km)", dist / 1000.0))
}

pub async fn fetch_brightsky_day_actual(
    lat: f64,
    lon: f64,
    date: NaiveDate,
) -> Result<Option<WeatherActualRecord>, String> {
    let client = http_client(15)?;
    let date_str = date.format("%Y-%m-%d").to_string();
    let start_iso = format!("{date_str}T00:00:00");
    let end_iso = format!("{date_str}T23:59:59");

    let resp = client
        .get("https://api.brightsky.dev/weather")
        .query(&[
            ("lat", format!("{lat:.5}")),
            ("lon", format!("{lon:.5}")),
            ("date", start_iso),
            ("last_date", end_iso),
            ("tz", "Europe/Berlin".to_string()),
        ])
        .send()
        .await
        .map_err(|e| format!("Bright Sky Anfrage fehlgeschlagen: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("Bright Sky HTTP {}", resp.status()));
    }
    let text = resp.text().await.map_err(|e| e.to_string())?;
    let parsed: BrightSkyWeatherResp =
        serde_json::from_str(&text).map_err(|e| format!("Bright Sky JSON-Fehler: {e}"))?;
    let records = parsed.weather.unwrap_or_default();
    if records.is_empty() {
        return Ok(None);
    }

    let station_name = parsed
        .sources
        .unwrap_or_default()
        .into_iter()
        .filter(|s| {
            matches!(
                s.observation_type.as_deref(),
                Some("historical") | Some("synop")
            )
        })
        .min_by(|a, b| {
            a.distance
                .unwrap_or(f64::MAX)
                .total_cmp(&b.distance.unwrap_or(f64::MAX))
        })
        .and_then(|s| {
            s.station_name.map(|n| match s.distance {
                Some(d) => format!("{n} ({:.1} km)", d / 1000.0),
                None => n,
            })
        });

    let mut temp_min: Option<f64> = None;
    let mut temp_max: Option<f64> = None;
    let mut temp_sum = 0.0;
    let mut temp_n = 0usize;
    let mut precip_sum = 0.0;
    let mut has_precip = false;
    let mut wind_max: Option<f64> = None;
    let mut cloud_sum = 0.0;
    let mut cloud_n = 0usize;
    let mut codes = Vec::new();
    let mut hours = Vec::new();

    for rec in records {
        let Some(ts_raw) = rec.timestamp else {
            continue;
        };
        let hour_key = ts_raw.get(0..16).unwrap_or(&ts_raw).to_string();
        if !hour_key.starts_with(&date_str) {
            continue;
        }
        if let Some(t) = rec.temperature {
            temp_min = Some(temp_min.map_or(t, |m| m.min(t)));
            temp_max = Some(temp_max.map_or(t, |m| m.max(t)));
            temp_sum += t;
            temp_n += 1;
        }
        if let Some(p) = rec.precipitation {
            precip_sum += p.max(0.0);
            has_precip = true;
        }
        if let Some(w) = rec.wind_speed {
            wind_max = Some(wind_max.map_or(w, |m| m.max(w)));
        }
        if let Some(cl) = rec.cloud_cover {
            cloud_sum += cl;
            cloud_n += 1;
        }
        let wmo = brightsky_icon_to_wmo(
            rec.icon.as_deref(),
            rec.condition.as_deref(),
            rec.precipitation.unwrap_or(0.0),
            rec.cloud_cover,
        );
        if let Some(c) = wmo {
            codes.push(c);
        }
        hours.push(WeatherHourPoint {
            time: hour_key,
            temp: rec.temperature.map(round1),
            precip: rec.precipitation.map(round1),
            precip_prob: None,
            cloud_cover: rec.cloud_cover.map(round1),
            wind_speed: rec.wind_speed.map(round1),
            wind_gust: rec.wind_gust_speed.map(round1),
            wind_dir: rec.wind_direction,
            weather_code: wmo,
            uv_index: None,
            source: "DWD".to_string(),
        });
    }

    if temp_n == 0 && !has_precip {
        return Ok(None);
    }

    Ok(Some(WeatherActualRecord {
        target_date: date_str,
        fetched_at: Utc::now().to_rfc3339(),
        station_name,
        temp_min: temp_min.map(round1),
        temp_max: temp_max.map(round1),
        temp_avg: (temp_n > 0).then(|| round1(temp_sum / temp_n as f64)),
        precip_sum: has_precip.then(|| round1(precip_sum)),
        wind_max: wind_max.map(round1),
        cloud_avg: (cloud_n > 0).then(|| round1(cloud_sum / cloud_n as f64)),
        weather_code: pick_representative_wmo(&codes),
        hours,
        journal_facts_written_at: None,
    }))
}

/// Worldwide fallback for actual historical/observed weather via Open-Meteo
/// (uses forecast past-days assimilation for recent days <= 5d ago, ERA5 archive for older days).
pub async fn fetch_open_meteo_day_actual(
    lat: f64,
    lon: f64,
    date: NaiveDate,
) -> Result<Option<WeatherActualRecord>, String> {
    const FIELDS: &str =
        "temperature_2m,precipitation,cloud_cover,wind_speed_10m,wind_gusts_10m,wind_direction_10m,weather_code";
    let client = http_client(15)?;
    let today_utc = Utc::now().date_naive();
    let days_ago = (today_utc - date).num_days();
    let base_url = if days_ago > 5 {
        "https://archive-api.open-meteo.com/v1/archive"
    } else {
        "https://api.open-meteo.com/v1/forecast"
    };
    let parsed =
        fetch_open_meteo_raw(&client, base_url, lat, lon, date, date, None, FIELDS, false).await?;
    let Some(h) = parsed.hourly else {
        return Ok(None);
    };
    let Some(times) = h.time else {
        return Ok(None);
    };
    let date_str = date.format("%Y-%m-%d").to_string();
    let mut temp_min: Option<f64> = None;
    let mut temp_max: Option<f64> = None;
    let mut temp_sum = 0.0;
    let mut temp_n = 0usize;
    let mut precip_sum = 0.0;
    let mut has_precip = false;
    let mut wind_max: Option<f64> = None;
    let mut cloud_sum = 0.0;
    let mut cloud_n = 0usize;
    let mut codes = Vec::new();
    let mut hours = Vec::new();

    for (i, time) in times.iter().enumerate() {
        if !time.starts_with(&date_str) {
            continue;
        }
        let temp = opt_at(&h.temperature_2m, i);
        let precip = opt_at(&h.precipitation, i);
        let wind = opt_at(&h.wind_speed_10m, i);
        let gust = opt_at(&h.wind_gusts_10m, i);
        let dir = opt_at(&h.wind_direction_10m, i);
        let cloud = opt_at(&h.cloud_cover, i);
        let code = opt_at(&h.weather_code, i);
        if let Some(t) = temp {
            temp_min = Some(temp_min.map_or(t, |m| m.min(t)));
            temp_max = Some(temp_max.map_or(t, |m| m.max(t)));
            temp_sum += t;
            temp_n += 1;
        }
        if let Some(p) = precip {
            precip_sum += p.max(0.0);
            has_precip = true;
        }
        if let Some(w) = wind {
            wind_max = Some(wind_max.map_or(w, |m| m.max(w)));
        }
        if let Some(cl) = cloud {
            cloud_sum += cl;
            cloud_n += 1;
        }
        if let Some(c) = code {
            codes.push(c);
        }
        hours.push(WeatherHourPoint {
            time: time.clone(),
            temp: temp.map(round1),
            precip: precip.map(round1),
            precip_prob: None,
            cloud_cover: cloud.map(round1),
            wind_speed: wind.map(round1),
            wind_gust: gust.map(round1),
            wind_dir: dir,
            weather_code: code,
            uv_index: None,
            source: "Open-Meteo".to_string(),
        });
    }

    if temp_n == 0 && !has_precip {
        return Ok(None);
    }

    Ok(Some(WeatherActualRecord {
        target_date: date_str,
        fetched_at: Utc::now().to_rfc3339(),
        station_name: Some(if days_ago > 5 {
            "Open-Meteo (ERA5 Archive)".to_string()
        } else {
            "Open-Meteo (Observed)".to_string()
        }),
        temp_min: temp_min.map(round1),
        temp_max: temp_max.map(round1),
        temp_avg: (temp_n > 0).then(|| round1(temp_sum / temp_n as f64)),
        precip_sum: has_precip.then(|| round1(precip_sum)),
        wind_max: wind_max.map(round1),
        cloud_avg: (cloud_n > 0).then(|| round1(cloud_sum / cloud_n as f64)),
        weather_code: pick_representative_wmo(&codes),
        hours,
        journal_facts_written_at: None,
    }))
}

/// Fetches actual observed weather for `date` worldwide:
/// - Inside DWD coverage: tries official DWD station measurements (Bright Sky) first.
/// - Anywhere else (or if Bright Sky has no station data): falls back seamlessly to Open-Meteo.
pub async fn fetch_day_actual(
    lat: f64,
    lon: f64,
    date: NaiveDate,
) -> Result<Option<WeatherActualRecord>, String> {
    if is_in_dwd_radvor_grid(lat, lon) {
        if let Ok(Some(act)) = fetch_brightsky_day_actual(lat, lon, date).await {
            return Ok(Some(act));
        }
    }
    fetch_open_meteo_day_actual(lat, lon, date).await
}

// ==================== DWD RADVOR 5-Minute Radar Nowcast (Pure Rust) ====================

/// Projects WGS84 `(lat_deg, lon_deg)` to DWD RV / DE1200 `(grid_x, grid_y)` (1100x1200, 1 km).
/// Uses the official DWD DE1200 polar-stereographic projection formula.
pub fn latlon_to_rv_grid(lat_deg: f64, lon_deg: f64) -> (isize, isize) {
    let a = 6_378_137.0_f64;
    let b = 6_356_752.314_245_18_f64;
    let e = (1.0 - (b * b) / (a * a)).sqrt();
    let lat_ts = 60.0_f64.to_radians();
    let lon_0 = 10.0_f64.to_radians();
    let x_0 = 543_196.835_217_764_f64;
    let y_0 = 3_622_588.861_931_002_f64;

    let t_fn = |phi: f64| -> f64 {
        let sin_p = e * phi.sin();
        (std::f64::consts::FRAC_PI_4 - phi / 2.0).tan()
            / ((1.0 - sin_p) / (1.0 + sin_p)).powf(e / 2.0)
    };

    let m_c = lat_ts.cos() / (1.0 - (e * lat_ts.sin()).powi(2)).sqrt();
    let t_c = t_fn(lat_ts);

    let phi = lat_deg.to_radians();
    let lam = lon_deg.to_radians();
    let rho = a * m_c * t_fn(phi) / t_c;

    let x_km = (rho * (lam - lon_0).sin() + x_0) / 1000.0;
    let y_km = (-rho * (lam - lon_0).cos() + y_0) / 1000.0;

    let grid_x = x_km.round() as isize;
    let grid_y = ((RV_NY as f64 - 1.0) + y_km).round() as isize;
    (grid_x, grid_y)
}

/// Parses POSIX ustar TAR entries `(filename, bytes)` without external crate dependencies.
pub fn parse_posix_tar(data: &[u8]) -> Vec<(String, &[u8])> {
    let mut entries = Vec::new();
    let mut pos = 0usize;
    while pos + 512 <= data.len() {
        let header = &data[pos..pos + 512];
        if header.iter().all(|&b| b == 0) {
            break;
        }
        let name_end = header[0..100]
            .iter()
            .position(|&b| b == 0)
            .unwrap_or(100);
        let name = String::from_utf8_lossy(&header[0..name_end]).to_string();
        let size_raw = String::from_utf8_lossy(&header[124..136]);
        let size_str = size_raw.trim_matches(|c: char| c == '\0' || c.is_ascii_whitespace());
        let size = usize::from_str_radix(size_str, 8).unwrap_or(0);
        let data_start = pos + 512;
        let data_end = (data_start + size).min(data.len());
        if size > 0 && data_end <= data.len() {
            entries.push((name, &data[data_start..data_end]));
        }
        let blocks = size.div_ceil(512);
        pos = data_start + blocks * 512;
    }
    entries
}

fn extract_hdf5_deflate_payload(raw_bytes: &[u8], expected_len: usize) -> Option<Vec<u8>> {
    if raw_bytes.len() <= 512 {
        return None;
    }
    let mut pos = 512usize;
    while pos + 2 < raw_bytes.len() {
        if raw_bytes[pos] == 0x78
            && matches!(raw_bytes[pos + 1], 0x01 | 0x5E | 0x9C | 0xDA)
        {
            let mut dec = ZlibDecoder::new(&raw_bytes[pos..]);
            let mut out = Vec::with_capacity(expected_len);
            if dec.read_to_end(&mut out).is_ok() && out.len() == expected_len {
                return Some(out);
            }
        }
        pos += 1;
    }
    None
}

fn decode_rv_u32(raw: u32) -> f64 {
    if raw == 0 || raw == RV_NODATA {
        0.0
    } else {
        (raw as f64 * RV_GAIN + RV_OFFSET).max(0.0)
    }
}

fn analyze_rv_hdf5(
    raw_bytes: &[u8],
    grid_x: isize,
    grid_y: isize,
    timestamp: String,
) -> Option<RadvorStep> {
    if grid_x < 0 || grid_x >= RV_NX as isize || grid_y < 0 || grid_y >= RV_NY as isize {
        return None;
    }
    let expected_len = RV_NX * RV_NY * 4;
    let payload = extract_hdf5_deflate_payload(raw_bytes, expected_len)?;

    let read_u32 = |x: usize, y: usize| -> u32 {
        let off = (y * RV_NX + x) * 4;
        u32::from_le_bytes([
            payload[off],
            payload[off + 1],
            payload[off + 2],
            payload[off + 3],
        ])
    };

    let center_val = decode_rv_u32(read_u32(grid_x as usize, grid_y as usize));
    let max_r: isize = 25;
    let radius_f: f64 = 15.0;
    let mut max_val_15km = 0.0_f64;
    let mut rain_cells_15km = 0usize;
    let mut total_cells_15km = 0usize;
    let mut nearest_dist = 999.0_f64;
    let mut nearest_dx = 0isize;
    let mut nearest_dy = 0isize;

    for dy in -max_r..=max_r {
        let y = grid_y + dy;
        if y < 0 || y >= RV_NY as isize {
            continue;
        }
        for dx in -max_r..=max_r {
            let x = grid_x + dx;
            if x < 0 || x >= RV_NX as isize {
                continue;
            }
            let d2 = (dx * dx + dy * dy) as f64;
            if d2 > (max_r * max_r) as f64 {
                continue;
            }
            let raw = read_u32(x as usize, y as usize);
            if raw == RV_NODATA {
                continue;
            }
            let dist = d2.sqrt();
            let val = decode_rv_u32(raw);
            if dist <= radius_f {
                total_cells_15km += 1;
                if val > 0.0 {
                    rain_cells_15km += 1;
                    if val > max_val_15km {
                        max_val_15km = val;
                    }
                }
            }
            // 0.05 mm in 5 min (~0.6 mm/h) threshold for approaching rain cell
            if val > 0.04 && dist < nearest_dist {
                nearest_dist = dist;
                nearest_dx = dx;
                nearest_dy = dy;
            }
        }
    }

    let nearest_cardinal = if nearest_dist < 999.0 {
        let deg = ((nearest_dx as f64).atan2(nearest_dy as f64).to_degrees() + 360.0) % 360.0;
        let idx = ((deg / 45.0).round() as usize) % 8;
        Some(CARDINALS[idx].to_string())
    } else {
        None
    };

    let coverage = if total_cells_15km > 0 {
        round1((rain_cells_15km as f64 / total_cells_15km as f64) * 100.0)
    } else {
        0.0
    };

    Some(RadvorStep {
        timestamp,
        precip_mm: (center_val * 1000.0).round() / 1000.0,
        precip_rate_mmh: round2(center_val * 12.0),
        precip_max_15km_mmh: round2(max_val_15km * 12.0),
        coverage_15km: coverage,
        nearest_dist_km: (nearest_dist < 999.0).then(|| round1(nearest_dist)),
        nearest_cardinal,
    })
}

pub async fn fetch_radvor_steps(lat: f64, lon: f64) -> Result<Vec<RadvorStep>, String> {
    let (grid_x, grid_y) = latlon_to_rv_grid(lat, lon);
    if grid_x < 0 || grid_x >= RV_NX as isize || grid_y < 0 || grid_y >= RV_NY as isize {
        return Ok(Vec::new());
    }

    let client = http_client(18)?;
    let dir_url = "https://opendata.dwd.de/weather/radar/composite/rv/";
    let html = client
        .get(dir_url)
        .send()
        .await
        .map_err(|e| format!("DWD RADVOR Verzeichnis fehlgeschlagen: {e}"))?
        .text()
        .await
        .map_err(|e| e.to_string())?;

    let re = Regex::new(r"composite_rv_(\d{8}_\d{4})\.tar").unwrap();
    let mut runs: Vec<String> = re
        .captures_iter(&html)
        .filter_map(|c| c.get(1).map(|m| m.as_str().to_string()))
        .collect();
    runs.sort();
    runs.dedup();
    let Some(latest_run) = runs.pop() else {
        return Ok(Vec::new());
    };

    let base_utc = NaiveDateTime::parse_from_str(&latest_run, "%Y%m%d_%H%M")
        .map_err(|e| format!("Ungültiger RADVOR-Zeitstempel: {e}"))?;

    let tar_url = format!("{dir_url}composite_rv_{latest_run}.tar");
    let tar_bytes = client
        .get(&tar_url)
        .send()
        .await
        .map_err(|e| format!("DWD RADVOR Download fehlgeschlagen: {e}"))?
        .bytes()
        .await
        .map_err(|e| e.to_string())?;

    // Run CPU-bound HDF5 zlib decompression off the async worker thread
    let steps = tokio::task::spawn_blocking(move || {
        let step_re = Regex::new(r"_(\d{3})_").unwrap();
        let mut parsed_steps: Vec<(i64, RadvorStep)> = Vec::new();
        for (name, content) in parse_posix_tar(&tar_bytes) {
            if !name.ends_with(".h5") && !name.contains("DE1200_RV") {
                continue;
            }
            let lead_min: i64 = step_re
                .captures(&name)
                .and_then(|c| c.get(1))
                .and_then(|m| m.as_str().parse::<i64>().ok())
                .unwrap_or(0);
            let step_local = utc_to_berlin(base_utc + ChronoDuration::minutes(lead_min));
            let ts = step_local.format("%Y-%m-%dT%H:%M").to_string();
            if let Some(step) = analyze_rv_hdf5(content, grid_x, grid_y, ts) {
                parsed_steps.push((lead_min, step));
            }
        }
        parsed_steps.sort_by_key(|(m, _)| *m);
        parsed_steps.into_iter().map(|(_, s)| s).collect::<Vec<_>>()
    })
    .await
    .map_err(|e| format!("RADVOR-Verarbeitung fehlgeschlagen: {e}"))?;

    Ok(steps)
}

// ==================== Two-Tier Rain Alert ====================

fn is_raining_step(step: &RadvorStep) -> bool {
    step.precip_rate_mmh >= 0.2 || step.precip_mm > 0.015
}

fn parse_local_hm(s: &str) -> Option<NaiveDateTime> {
    NaiveDateTime::parse_from_str(s, "%Y-%m-%dT%H:%M").ok()
}

pub fn evaluate_rain_alert(
    now_local: NaiveDateTime,
    radvor_steps: &[RadvorStep],
    hourly_forecast: &[WeatherHourPoint],
) -> RainAlertInfo {
    evaluate_rain_alert_with_nowcast(now_local, radvor_steps, "radvor", hourly_forecast)
}

/// Three-tier rain alert:
/// - Tier 1: DWD RADVOR 5-minute radar (`nowcast_source == "radvor"`, Germany/Central Europe, ~2h)
/// - Tier 2: Open-Meteo 15-minute nowcast (`nowcast_source == "minutely15"`, Europe & North America, ~2–3h)
/// - Tier 3: Hourly forecast fallback up to 6h ahead (worldwide)
pub fn evaluate_rain_alert_with_nowcast(
    now_local: NaiveDateTime,
    nowcast_steps: &[RadvorStep],
    nowcast_source: &str,
    hourly_forecast: &[WeatherHourPoint],
) -> RainAlertInfo {
    let is_radvor = nowcast_source == "radvor";
    let mut nearest_dist_km: Option<f64> = None;
    let mut nearest_cardinal: Option<String> = None;

    // Filter nowcast steps to a ~2h–3h window around now
    let active_steps: Vec<RadvorStep> = nowcast_steps
        .iter()
        .filter(|s| {
            parse_local_hm(&s.timestamp)
                .map(|st| {
                    let diff = (st - now_local).num_minutes();
                    diff >= -15 && diff <= 150
                })
                .unwrap_or(false)
        })
        .cloned()
        .collect();

    let nowcast_available = !active_steps.is_empty();
    let nowcast_end_time = active_steps
        .last()
        .and_then(|s| parse_local_hm(&s.timestamp))
        .unwrap_or_else(|| now_local + ChronoDuration::minutes(120));

    let src_detail_de = if is_radvor {
        "Laut DWD-5-Minuten-Radar (RADVOR)."
    } else {
        "Laut Open-Meteo 15-Minuten-Regenvorhersage."
    };
    let src_detail_en = if is_radvor {
        "Based on DWD 5-minute radar (RADVOR)."
    } else {
        "Based on Open-Meteo 15-minute rain nowcast."
    };

    if nowcast_available {
        for s in &active_steps {
            if let Some(st) = parse_local_hm(&s.timestamp) {
                let diff = (st - now_local).num_minutes();
                if (-5..=15).contains(&diff) && s.nearest_dist_km.is_some() {
                    nearest_dist_km = s.nearest_dist_km;
                    nearest_cardinal = s.nearest_cardinal.clone();
                    break;
                }
            }
        }

        let current_window_max = if is_radvor { 10 } else { 15 };
        let current_window_min = if is_radvor { -3 } else { -15 };
        let mut currently_raining_idx: Option<usize> = None;
        for (i, s) in active_steps.iter().enumerate() {
            if let Some(st) = parse_local_hm(&s.timestamp) {
                let diff = (st - now_local).num_minutes();
                if (current_window_min..=current_window_max).contains(&diff) && is_raining_step(s)
                {
                    currently_raining_idx = Some(i);
                    break;
                }
            }
        }

        if let Some(start_idx) = currently_raining_idx {
            let end_idx = active_steps[start_idx..]
                .iter()
                .position(|s| !is_raining_step(s))
                .map(|off| start_idx + off);
            if let Some(ei) = end_idx {
                let end_dt = parse_local_hm(&active_steps[ei].timestamp).unwrap_or(nowcast_end_time);
                let end_diff = (end_dt - now_local).num_minutes().max(0);
                let hhmm = format!("{:02}:{:02}", end_dt.hour(), end_dt.minute());
                return RainAlertInfo {
                    status: "raining".into(),
                    source: nowcast_source.into(),
                    headline_de: format!("Regen aktuell · endet in ca. {end_diff} Min. ({hhmm} Uhr)"),
                    headline_en: format!("Raining now · ends in ~{end_diff} min ({hhmm})"),
                    detail_de: src_detail_de.into(),
                    detail_en: src_detail_en.into(),
                    starts_in_minutes: Some(0),
                    ends_in_minutes: Some(end_diff),
                    nearest_dist_km,
                    nearest_cardinal,
                    steps: active_steps,
                };
            } else {
                return RainAlertInfo {
                    status: "raining".into(),
                    source: nowcast_source.into(),
                    headline_de: "Regen aktuell · hält voraussichtlich die nächsten 2 Std. an".into(),
                    headline_en: "Raining now · expected to continue for the next 2 hours".into(),
                    detail_de: src_detail_de.into(),
                    detail_en: src_detail_en.into(),
                    starts_in_minutes: Some(0),
                    ends_in_minutes: None,
                    nearest_dist_km,
                    nearest_cardinal,
                    steps: active_steps,
                };
            }
        }

        let upcoming_idx = active_steps.iter().enumerate().find_map(|(i, s)| {
            let st = parse_local_hm(&s.timestamp)?;
            let diff = (st - now_local).num_minutes();
            (diff > current_window_max && diff <= 120 && is_raining_step(s)).then_some(i)
        });
        if let Some(fi) = upcoming_idx {
            let start_dt = parse_local_hm(&active_steps[fi].timestamp).unwrap_or(now_local);
            let start_diff = (start_dt - now_local).num_minutes().max(1);
            let start_hhmm = format!("{:02}:{:02}", start_dt.hour(), start_dt.minute());
            let end_idx = active_steps[fi..]
                .iter()
                .position(|s| !is_raining_step(s))
                .map(|off| fi + off);
            if let Some(ei) = end_idx {
                let end_dt = parse_local_hm(&active_steps[ei].timestamp).unwrap_or(nowcast_end_time);
                let dur = (end_dt - start_dt).num_minutes().max(5);
                let end_hhmm = format!("{:02}:{:02}", end_dt.hour(), end_dt.minute());
                return RainAlertInfo {
                    status: "upcoming".into(),
                    source: nowcast_source.into(),
                    headline_de: format!(
                        "Regen in ca. {start_diff} Min. ({start_hhmm}–{end_hhmm} Uhr, ~{dur} Min.)"
                    ),
                    headline_en: format!(
                        "Rain in ~{start_diff} min ({start_hhmm}–{end_hhmm}, ~{dur} min)"
                    ),
                    detail_de: src_detail_de.into(),
                    detail_en: src_detail_en.into(),
                    starts_in_minutes: Some(start_diff),
                    ends_in_minutes: Some((end_dt - now_local).num_minutes().max(start_diff)),
                    nearest_dist_km,
                    nearest_cardinal,
                    steps: active_steps,
                };
            } else {
                return RainAlertInfo {
                    status: "upcoming".into(),
                    source: nowcast_source.into(),
                    headline_de: format!(
                        "Regen in ca. {start_diff} Min. erwartet (ab {start_hhmm} Uhr)"
                    ),
                    headline_en: format!(
                        "Rain expected in ~{start_diff} min (from {start_hhmm})"
                    ),
                    detail_de: src_detail_de.into(),
                    detail_en: src_detail_en.into(),
                    starts_in_minutes: Some(start_diff),
                    ends_in_minutes: None,
                    nearest_dist_km,
                    nearest_cardinal,
                    steps: active_steps,
                };
            }
        }
    }

    // Tier 3: Hourly forecast fallback up to 6h ahead (never contradicting a dry nowcast window!)
    let min_allowed_diff = if nowcast_available {
        120.max((nowcast_end_time - now_local).num_minutes())
    } else {
        -45
    };
    let mut best_rain: Option<(i64, NaiveDateTime, f64)> = None;
    for h in hourly_forecast {
        let Some(p) = h.precip else { continue };
        if p <= 0.1 {
            continue;
        }
        let Some(ht) = parse_local_hm(&h.time) else {
            continue;
        };
        let diff = (ht - now_local).num_minutes();
        if diff >= min_allowed_diff && diff <= 360 {
            if best_rain.as_ref().map_or(true, |(best_d, _, _)| diff < *best_d) {
                best_rain = Some((diff, ht, p));
            }
        }
    }

    if let Some((diff, dt, mm)) = best_rain {
        let hhmm = format!("{:02}:{:02}", dt.hour(), dt.minute());
        let (headline_de, headline_en) = if diff <= 0 {
            (
                format!("Regen aktuell oder in Kürze ({:.1} mm/h)", mm),
                format!("Rain now or shortly ({:.1} mm/h)", mm),
            )
        } else {
            let hrs = diff / 60;
            let mins = diff % 60;
            let t_de = if hrs > 0 {
                format!("{hrs} Std. {mins} Min.")
            } else {
                format!("{mins} Min.")
            };
            let t_en = if hrs > 0 {
                format!("{hrs}h {mins}m")
            } else {
                format!("{mins} min")
            };
            (
                format!("Regen in ca. {t_de} ({hhmm} Uhr · {:.1} mm)", mm),
                format!("Rain in ~{t_en} ({hhmm} · {:.1} mm)", mm),
            )
        };
        return RainAlertInfo {
            status: if diff <= 0 { "raining" } else { "upcoming" }.into(),
            source: "forecast".into(),
            headline_de,
            headline_en,
            detail_de: if nowcast_available {
                if is_radvor {
                    "Nächste 2 Std. laut DWD-Radar trocken; später laut Stundenprognose Regen.".into()
                } else {
                    "Nächste 2 Std. laut 15-Min.-Nowcast trocken; später laut Stundenprognose Regen.".into()
                }
            } else {
                "Laut stündlicher Wetterprognose.".into()
            },
            detail_en: if nowcast_available {
                if is_radvor {
                    "Dry for the next 2h per DWD radar; rain expected later per hourly forecast.".into()
                } else {
                    "Dry for the next 2h per 15-min nowcast; rain expected later per hourly forecast.".into()
                }
            } else {
                "Based on hourly weather forecast.".into()
            },
            starts_in_minutes: Some(diff.max(0)),
            ends_in_minutes: None,
            nearest_dist_km,
            nearest_cardinal,
            steps: active_steps,
        };
    }

    let detail_de = if let (Some(d), Some(dir)) = (nearest_dist_km, &nearest_cardinal) {
        format!("DWD-Radar trocken für die nächsten 2 Std. (nächste Schauerzelle {d:.1} km {dir}).")
    } else if nowcast_available {
        if is_radvor {
            "Laut DWD-Radar (2 Std.) und Stundenprognose (6 Std.) trocken.".into()
        } else {
            "Laut 15-Min.-Nowcast (2 Std.) und Stundenprognose (6 Std.) trocken.".into()
        }
    } else {
        "Kein Regen in den nächsten 6 Stunden erwartet.".into()
    };
    let detail_en = if let (Some(d), Some(dir)) = (nearest_dist_km, &nearest_cardinal) {
        format!("DWD radar dry for the next 2h (nearest rain cell {d:.1} km {dir}).")
    } else if nowcast_available {
        if is_radvor {
            "Dry per DWD radar (2h) and hourly forecast (6h).".into()
        } else {
            "Dry per 15-min nowcast (2h) and hourly forecast (6h).".into()
        }
    } else {
        "No rain expected in the next 6 hours.".into()
    };

    RainAlertInfo {
        status: "dry".into(),
        source: if nowcast_available {
            nowcast_source.into()
        } else {
            "forecast".into()
        },
        headline_de: "Trocken – kein Regen in Sicht".into(),
        headline_en: "Dry – no rain expected".into(),
        detail_de,
        detail_en,
        starts_in_minutes: None,
        ends_in_minutes: None,
        nearest_dist_km,
        nearest_cardinal,
        steps: active_steps,
    }
}

// ==================== Forecast vs. Actual Comparison ====================

pub fn build_comparisons(
    snapshots: &[WeatherSnapshotRecord],
    actual: &WeatherActualRecord,
) -> Vec<WeatherComparisonItem> {
    let rain_actual = actual.precip_sum.unwrap_or(0.0) >= 0.3;
    snapshots
        .iter()
        .map(|s| {
            let rain_predicted = s.precip_sum.unwrap_or(0.0) >= 0.5
                || s.precip_prob_max.unwrap_or(0.0) >= 60.0;
            let delta_temp_max = match (actual.temp_max, s.temp_max) {
                (Some(a), Some(f)) => Some(round1(a - f)),
                _ => None,
            };
            let delta_temp_min = match (actual.temp_min, s.temp_min) {
                (Some(a), Some(f)) => Some(round1(a - f)),
                _ => None,
            };
            let delta_precip_mm = match (actual.precip_sum, s.precip_sum) {
                (Some(a), Some(f)) => Some(round1(a - f)),
                _ => None,
            };
            WeatherComparisonItem {
                lead_days: s.lead_days,
                forecast_date: s.forecast_date.clone(),
                model: s.model.clone(),
                forecast_temp_min: s.temp_min,
                forecast_temp_max: s.temp_max,
                forecast_precip_sum: s.precip_sum,
                forecast_weather_code: s.weather_code,
                delta_temp_min,
                delta_temp_max,
                delta_precip_mm,
                rain_predicted,
                rain_actual,
                rain_hit: rain_predicted == rain_actual,
            }
        })
        .collect()
}

// ==================== Optional Journal Facts Writer ====================

/// Ensures the 4 compact weather predicates exist (reusing existing slugs if present, or creating
/// with fixed deterministic UUIDs so multi-device sync never collides).
fn ensure_weather_predicates(
    db: &seshat_core::db::SeshatDb,
    journal_type_id: Option<&str>,
) -> Result<(String, String, String, String), String> {
    let ov = db.workspace_overview().map_err(|e| e.to_string())?;
    let find_or_create = |slug: &str,
                          title: &str,
                          icon: &str,
                          vt: ValueType,
                          unit: Option<&str>|
     -> Result<String, String> {
        if let Some(existing) = ov
            .predicates
            .iter()
            .find(|p| p.slug.eq_ignore_ascii_case(slug))
        {
            return Ok(existing.id.clone());
        }
        let created = db
            .create_predicate(CreatePredicateInput {
                title: title.to_string(),
                slug: Some(slug.to_string()),
                icon: Some(icon.to_string()),
                color: Some("#0ea5e9".to_string()),
                value_type: vt,
                temporal_mode: TemporalMode::Fixed,
                unit: unit.map(str::to_string),
                default_for_type_id: journal_type_id.map(str::to_string),
                default_for_type_ids: journal_type_id.map(|id| vec![id.to_string()]),
                target_type_id: None,
                target_type_ids: None,
                formula: None,
                inverse_label: None,
                cardinality: None,
                show_as_tab: Some(false),
                hide_when_empty: None,
                options: None,
            })
            .map_err(|e| e.to_string())?;
        Ok(created.id)
    };

    let p_summary = find_or_create("wetter", "Wetter", "🌦️", ValueType::Text, None)?;
    let p_tmax = find_or_create(
        "temperatur-max",
        "Temperatur Max",
        "🌡️",
        ValueType::Number,
        Some("°C"),
    )?;
    let p_tmin = find_or_create(
        "temperatur-min",
        "Temperatur Min",
        "❄️",
        ValueType::Number,
        Some("°C"),
    )?;
    let p_precip = find_or_create(
        "niederschlag",
        "Niederschlag",
        "🌧️",
        ValueType::Number,
        Some("mm"),
    )?;
    Ok((p_summary, p_tmax, p_tmin, p_precip))
}

/// Writes the actual weather measurements for `target_date` as compact facts on the matching
/// daily Journal entity (`YYYY-MM-DD`). Only writes to an existing Journal entity (to avoid
/// cluttering unused days), unless `create_journal_if_missing` is explicitly true.
pub fn write_actual_to_journal_facts(
    state: &ServerState,
    actual: &WeatherActualRecord,
    create_journal_if_missing: bool,
) -> Result<bool, String> {
    let journal_type_id_cfg = {
        let s = state.settings.lock().map_err(|e| e.to_string())?;
        let id = s.workspace_model.journal_type_id.trim().to_string();
        if id.is_empty() { None } else { Some(id) }
    };

    let wrote = {
        let db = state.view.lock().map_err(|e| format!("View lock: {e}"))?;
        let ov = db.workspace_overview().map_err(|e| e.to_string())?;
        let journal_type_id = journal_type_id_cfg.or_else(|| {
            ov.types
                .iter()
                .find(|t| {
                    let low = t.title.trim().to_lowercase();
                    low == "journal" || low == "tagebuch" || low == "daily note"
                })
                .map(|t| t.id.clone())
        });

        let existing_journal = ov
            .entities
            .iter()
            .find(|e| e.title.trim() == actual.target_date)
            .map(|e| e.id.clone());

        let journal_id = match existing_journal {
            Some(id) => id,
            None if create_journal_if_missing => {
                let created = db
                    .create_entity(seshat_core::models::CreateEntityInput {
                        kind: EntityKind::Object,
                        title: actual.target_date.clone(),
                        icon: Some("📅".to_string()),
                        color: None,
                        type_ids: journal_type_id.as_ref().map(|id| vec![id.clone()]),
                        doc_json: None,
                    })
                    .map_err(|e| e.to_string())?;
                created.id
            }
            None => return Ok(false),
        };

        let (p_summary, p_tmax, p_tmin, p_precip) =
            ensure_weather_predicates(&db, journal_type_id.as_deref())?;

        let observed_at = format!("{}T12:00:00+00:00", actual.target_date);
        let (icon, label) = wmo_icon_and_label(actual.weather_code);
        let mut parts = vec![format!("{icon} {label}")];
        if let (Some(tmin), Some(tmax)) = (actual.temp_min, actual.temp_max) {
            parts.push(format!("{tmin:.1}–{tmax:.1} °C"));
        } else if let Some(tmax) = actual.temp_max {
            parts.push(format!("max {tmax:.1} °C"));
        }
        if let Some(p) = actual.precip_sum {
            parts.push(format!("{p:.1} mm"));
        }
        let summary_text = parts.join(" · ");
        let note = actual
            .station_name
            .as_ref()
            .map(|s| format!("DWD: {s}"));

        db.record_fact(RecordFactInput {
            subject_id: journal_id.clone(),
            predicate_id: p_summary,
            value_number: None,
            value_text: Some(summary_text),
            value_bool: None,
            value_entity_id: None,
            observed_at: Some(observed_at.clone()),
            note: note.clone(),
            meta_json: None,
            supersedes_fact_id: None,
        })
        .map_err(|e| e.to_string())?;

        if let Some(tmax) = actual.temp_max {
            db.record_fact(RecordFactInput {
                subject_id: journal_id.clone(),
                predicate_id: p_tmax,
                value_number: Some(tmax),
                value_text: None,
                value_bool: None,
                value_entity_id: None,
                observed_at: Some(observed_at.clone()),
                note: note.clone(),
                meta_json: None,
                supersedes_fact_id: None,
            })
            .map_err(|e| e.to_string())?;
        }
        if let Some(tmin) = actual.temp_min {
            db.record_fact(RecordFactInput {
                subject_id: journal_id.clone(),
                predicate_id: p_tmin,
                value_number: Some(tmin),
                value_text: None,
                value_bool: None,
                value_entity_id: None,
                observed_at: Some(observed_at.clone()),
                note: note.clone(),
                meta_json: None,
                supersedes_fact_id: None,
            })
            .map_err(|e| e.to_string())?;
        }
        if let Some(p) = actual.precip_sum {
            db.record_fact(RecordFactInput {
                subject_id: journal_id,
                predicate_id: p_precip,
                value_number: Some(p),
                value_text: None,
                value_bool: None,
                value_entity_id: None,
                observed_at: Some(observed_at),
                note,
                meta_json: None,
                supersedes_fact_id: None,
            })
            .map_err(|e| e.to_string())?;
        }
        true
    };

    if wrote {
        state.flush_web_ops_to_store()?;
        if let Ok(ws) = state.weather.lock() {
            let _ = ws.mark_journal_facts_written(&actual.target_date, &Utc::now().to_rfc3339());
        }
    }
    Ok(wrote)
}

// ==================== High-Level Orchestration & Background Scheduler ====================

pub async fn run_weather_sync(state: &ServerState) -> Result<WeatherSyncSummary, String> {
    let cfg = {
        let s = state.settings.lock().map_err(|e| e.to_string())?;
        resolve_weather_config(&s.weather)
    };
    if !cfg.is_ready() {
        return Err("Wetter-Integration ist nicht aktiviert oder es fehlen Koordinaten.".into());
    }
    let (lat, lon) = (cfg.latitude.unwrap(), cfg.longitude.unwrap());
    let approx_today = now_berlin().date();
    let fetch_start = approx_today - ChronoDuration::days(1);
    let fetch_end = approx_today + ChronoDuration::days(6);
    let captured_at = Utc::now().to_rfc3339();

    let bundle = fetch_forecast_bundle(lat, lon, fetch_start, fetch_end, false).await?;
    let today = now_for_utc_offset(bundle.utc_offset_seconds).date();
    let today_str = today.format("%Y-%m-%d").to_string();
    let mut by_day: HashMap<String, Vec<WeatherHourPoint>> = HashMap::new();
    for h in bundle.hours {
        if let Some(d) = h.time.get(0..10) {
            by_day.entry(d.to_string()).or_default().push(h);
        }
    }

    let mut snapshots_saved = 0usize;
    for lead in LEAD_DAYS_TO_CAPTURE {
        let target = today + ChronoDuration::days(lead);
        let target_str = target.format("%Y-%m-%d").to_string();
        if let Some(day_hours) = by_day.remove(&target_str) {
            let summary = summarize_day_hours(&target_str, day_hours);
            let snap = WeatherSnapshotRecord {
                target_date: target_str,
                forecast_date: today_str.clone(),
                lead_days: lead,
                captured_at: captured_at.clone(),
                model: summary.model,
                temp_min: summary.temp_min,
                temp_max: summary.temp_max,
                precip_sum: summary.precip_sum,
                precip_prob_max: summary.precip_prob_max,
                wind_max: summary.wind_max,
                gust_max: summary.gust_max,
                uv_max: summary.uv_max,
                weather_code: summary.weather_code,
                hours: summary.hours,
            };
            let inserted = {
                let ws = state.weather.lock().map_err(|e| e.to_string())?;
                ws.insert_snapshot_if_missing(&snap)?
            };
            if inserted {
                snapshots_saved += 1;
            }
        }
    }

    // Fetch DWD actuals for the past 3 completed days if missing
    let mut actuals_saved = 0usize;
    let mut journal_facts_written = 0usize;
    let mut station_name: Option<String> = None;

    for back in 1..=3 {
        let past_date = today - ChronoDuration::days(back);
        let past_str = past_date.format("%Y-%m-%d").to_string();
        let existing = {
            let ws = state.weather.lock().map_err(|e| e.to_string())?;
            ws.get_actual_for_date(&past_str)?
        };
        let actual = if let Some(ex) = existing {
            if station_name.is_none() {
                station_name = ex.station_name.clone();
            }
            Some(ex)
        } else {
            match fetch_day_actual(lat, lon, past_date).await {
                Ok(Some(act)) => {
                    if station_name.is_none() {
                        station_name = act.station_name.clone();
                    }
                    {
                        let ws = state.weather.lock().map_err(|e| e.to_string())?;
                        ws.upsert_actual(&act)?;
                    }
                    actuals_saved += 1;
                    Some(act)
                }
                Ok(None) => None,
                Err(e) => {
                    tracing::warn!("[Weather] Ist-Wetter-Abruf für {past_str} fehlgeschlagen: {e}");
                    None
                }
            }
        };

        if cfg.write_journal_facts {
            if let Some(ref act) = actual {
                if act.journal_facts_written_at.is_none() {
                    if write_actual_to_journal_facts(state, act, false).unwrap_or(false) {
                        journal_facts_written += 1;
                    }
                }
            }
        }
    }

    if station_name.is_none() && is_in_dwd_radvor_grid(lat, lon) {
        station_name = fetch_nearest_dwd_station(lat, lon).await;
    }

    let message = format!(
        "Wetter synchronisiert: +{snapshots_saved} Vorhersage-Snapshots, +{actuals_saved} Ist-Tage, +{journal_facts_written} Journal-Tage aktualisiert."
    );
    Ok(WeatherSyncSummary {
        snapshots_saved,
        actuals_saved,
        journal_facts_written,
        station_name,
        message,
    })
}

pub async fn get_weather_for_day(
    state: &ServerState,
    date_str: &str,
) -> Result<WeatherDayResponse, String> {
    let cfg = {
        let s = state.settings.lock().map_err(|e| e.to_string())?;
        resolve_weather_config(&s.weather)
    };
    let target_date = NaiveDate::parse_from_str(date_str.trim(), "%Y-%m-%d")
        .map_err(|_| format!("Ungültiges Datum: {date_str} (erwartet YYYY-MM-DD)"))?;
    let now_local = now_berlin();
    let today = now_local.date();
    let day_kind = if target_date < today {
        "past"
    } else if target_date == today {
        "today"
    } else {
        "future"
    }
    .to_string();

    if !cfg.is_ready() {
        return Ok(WeatherDayResponse {
            configured: cfg.latitude.is_some() && cfg.longitude.is_some(),
            enabled: cfg.enabled,
            location_name: cfg.location_name,
            station_name: None,
            date: date_str.to_string(),
            day_kind,
            write_journal_facts: cfg.write_journal_facts,
            live_forecast: None,
            rain_alert: None,
            snapshots: Vec::new(),
            actual: None,
            comparisons: Vec::new(),
            error: None,
        });
    }

    let (lat, lon) = (cfg.latitude.unwrap(), cfg.longitude.unwrap());
    let mut snapshots = {
        let ws = state.weather.lock().map_err(|e| e.to_string())?;
        ws.get_snapshots_for_date(date_str)?
    };
    let mut actual = {
        let ws = state.weather.lock().map_err(|e| e.to_string())?;
        ws.get_actual_for_date(date_str)?
    };

    let mut live_forecast: Option<WeatherDaySummary> = None;
    let mut rain_alert: Option<RainAlertInfo> = None;
    let mut error: Option<String> = None;
    let mut station_name = actual.as_ref().and_then(|a| a.station_name.clone());

    if target_date < today {
        // Past day: fetch actuals (DWD Bright Sky in Germany, Open-Meteo worldwide) on demand
        if actual.is_none() {
            match fetch_day_actual(lat, lon, target_date).await {
                Ok(Some(act)) => {
                    station_name = act.station_name.clone();
                    {
                        let ws = state.weather.lock().map_err(|e| e.to_string())?;
                        let _ = ws.upsert_actual(&act);
                    }
                    if cfg.write_journal_facts {
                        let _ = write_actual_to_journal_facts(state, &act, false);
                    }
                    actual = Some(act);
                }
                Ok(None) => {}
                Err(e) => {
                    error = Some(e);
                }
            }
        } else if cfg.write_journal_facts {
            if let Some(ref act) = actual {
                if act.journal_facts_written_at.is_none() {
                    if write_actual_to_journal_facts(state, act, false).unwrap_or(false) {
                        if let Ok(ws) = state.weather.lock() {
                            actual = ws.get_actual_for_date(date_str).unwrap_or(actual);
                        }
                    }
                }
            }
        }
    } else if (target_date - today).num_days() <= 10 {
        // Today or near future: fetch live forecast (with minutely_15 when today)
        let fetch_end = if target_date == today {
            today + ChronoDuration::days(1)
        } else {
            target_date
        };
        let want_m15 = target_date == today;
        match fetch_forecast_bundle(lat, lon, target_date, fetch_end, want_m15).await {
            Ok(bundle) => {
                let effective_now = now_for_utc_offset(bundle.utc_offset_seconds);
                let all_hours = bundle.hours;
                let day_hours: Vec<WeatherHourPoint> = all_hours
                    .iter()
                    .filter(|h| h.time.starts_with(date_str))
                    .cloned()
                    .collect();
                if !day_hours.is_empty() {
                    let summary = summarize_day_hours(date_str, day_hours);
                    // Opportunistically capture today's snapshot if missing for tracked lead days
                    let lead = (target_date - today).num_days();
                    if LEAD_DAYS_TO_CAPTURE.contains(&lead) {
                        let snap = WeatherSnapshotRecord {
                            target_date: date_str.to_string(),
                            forecast_date: today.format("%Y-%m-%d").to_string(),
                            lead_days: lead,
                            captured_at: Utc::now().to_rfc3339(),
                            model: summary.model.clone(),
                            temp_min: summary.temp_min,
                            temp_max: summary.temp_max,
                            precip_sum: summary.precip_sum,
                            precip_prob_max: summary.precip_prob_max,
                            wind_max: summary.wind_max,
                            gust_max: summary.gust_max,
                            uv_max: summary.uv_max,
                            weather_code: summary.weather_code,
                            hours: summary.hours.clone(),
                        };
                        if let Ok(ws) = state.weather.lock() {
                            if ws.insert_snapshot_if_missing(&snap).unwrap_or(false) {
                                snapshots = ws
                                    .get_snapshots_for_date(date_str)
                                    .unwrap_or(snapshots);
                            }
                        }
                    }
                    live_forecast = Some(summary);
                }

                if target_date == today {
                    // Tier 1: DWD RADVOR 5-minute radar (only inside DE1200 coverage)
                    let radvor_steps = if cfg.enable_radvor && is_in_dwd_radvor_grid(lat, lon) {
                        let cache_key = format!("{lat:.3},{lon:.3}");
                        let cached = state
                            .weather
                            .lock()
                            .ok()
                            .and_then(|ws| ws.get_cached_radvor(&cache_key));
                        if let Some(steps) = cached {
                            steps
                        } else {
                            match fetch_radvor_steps(lat, lon).await {
                                Ok(steps) => {
                                    if let Ok(ws) = state.weather.lock() {
                                        ws.put_cached_radvor(cache_key, steps.clone());
                                    }
                                    steps
                                }
                                Err(e) => {
                                    tracing::warn!("[Weather] RADVOR Abruf fehlgeschlagen: {e}");
                                    Vec::new()
                                }
                            }
                        }
                    } else {
                        Vec::new()
                    };

                    rain_alert = if !radvor_steps.is_empty() {
                        Some(evaluate_rain_alert_with_nowcast(
                            effective_now,
                            &radvor_steps,
                            "radvor",
                            &all_hours,
                        ))
                    } else if !bundle.minutely_15.is_empty() {
                        Some(evaluate_rain_alert_with_nowcast(
                            effective_now,
                            &bundle.minutely_15,
                            "minutely15",
                            &all_hours,
                        ))
                    } else {
                        Some(evaluate_rain_alert_with_nowcast(
                            effective_now,
                            &[],
                            "forecast",
                            &all_hours,
                        ))
                    };

                    // Also fetch today's partial measurements so far (for live comparison in DWD region)
                    if is_in_dwd_radvor_grid(lat, lon) {
                        if let Ok(Some(today_act)) = fetch_brightsky_day_actual(lat, lon, today).await {
                            if station_name.is_none() {
                                station_name = today_act.station_name.clone();
                            }
                            actual = Some(today_act);
                        }
                    }
                }
            }
            Err(e) => {
                error = Some(e);
            }
        }
    }

    if station_name.is_none() && is_in_dwd_radvor_grid(lat, lon) {
        station_name = fetch_nearest_dwd_station(lat, lon).await;
    }

    let comparisons = if day_kind == "past" {
        actual
            .as_ref()
            .map(|act| build_comparisons(&snapshots, act))
            .unwrap_or_default()
    } else {
        Vec::new()
    };

    Ok(WeatherDayResponse {
        configured: true,
        enabled: true,
        location_name: cfg.location_name,
        station_name,
        date: date_str.to_string(),
        day_kind,
        write_journal_facts: cfg.write_journal_facts,
        live_forecast,
        rain_alert,
        snapshots,
        actual,
        comparisons,
        error,
    })
}

pub fn spawn_weather_scheduler(state: ServerState) {
    tokio::spawn(async move {
        // Wait 30s after boot so startup stays fast
        tokio::time::sleep(Duration::from_secs(30)).await;
        loop {
            let ready = state
                .settings
                .lock()
                .ok()
                .map(|s| resolve_weather_config(&s.weather).is_ready())
                .unwrap_or(false);
            if ready {
                match run_weather_sync(&state).await {
                    Ok(summary) => {
                        if summary.snapshots_saved > 0
                            || summary.actuals_saved > 0
                            || summary.journal_facts_written > 0
                        {
                            tracing::info!("[Weather] {}", summary.message);
                        }
                    }
                    Err(e) => {
                        tracing::warn!("[Weather] Hintergrund-Sync fehlgeschlagen: {e}");
                    }
                }
            }
            tokio::time::sleep(Duration::from_secs(60 * 60)).await;
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn radvor_projection_maps_germany_inside_de1200_grid() {
        // Central Germany (Frankfurt) and Southern Germany (Munich)
        let (fx, fy) = latlon_to_rv_grid(50.1109, 8.6821);
        assert!(fx > 100 && fx < 1000, "fx={fx}");
        assert!(fy > 100 && fy < 1100, "fy={fy}");
        let (mx, my) = latlon_to_rv_grid(48.1351, 11.5820);
        assert!(mx > fx, "Munich should be east of Frankfurt");
        assert!(my < fy, "Munich should be south of Frankfurt (higher y is north in DE1200? wait: check ordering)");
    }

    #[test]
    fn rain_alert_prefers_dry_radvor_over_contradicting_hourly_model() {
        let now = NaiveDateTime::parse_from_str("2026-06-15T14:00", "%Y-%m-%dT%H:%M").unwrap();
        // Radar says completely dry for next 2h (14:00 .. 16:00)
        let radvor: Vec<RadvorStep> = (0..=24)
            .map(|i| {
                let ts = (now + ChronoDuration::minutes(i * 5))
                    .format("%Y-%m-%dT%H:%M")
                    .to_string();
                RadvorStep {
                    timestamp: ts,
                    precip_mm: 0.0,
                    precip_rate_mmh: 0.0,
                    precip_max_15km_mmh: 0.0,
                    coverage_15km: 0.0,
                    nearest_dist_km: None,
                    nearest_cardinal: None,
                }
            })
            .collect();
        // Hourly model claims rain at 15:00 (inside radar window -> must be ignored!) and 17:00 (outside -> allowed)
        let hours = vec![
            WeatherHourPoint {
                time: "2026-06-15T15:00".into(),
                temp: Some(20.0),
                precip: Some(1.4),
                precip_prob: Some(80.0),
                cloud_cover: Some(90.0),
                wind_speed: Some(10.0),
                wind_gust: Some(20.0),
                wind_dir: Some(270.0),
                weather_code: Some(61),
                uv_index: Some(2.0),
                source: "ICON-D2".into(),
            },
            WeatherHourPoint {
                time: "2026-06-15T17:00".into(),
                temp: Some(19.0),
                precip: Some(2.2),
                precip_prob: Some(85.0),
                cloud_cover: Some(95.0),
                wind_speed: Some(14.0),
                wind_gust: Some(25.0),
                wind_dir: Some(270.0),
                weather_code: Some(63),
                uv_index: Some(1.0),
                source: "ICON-D2".into(),
            },
        ];

        let alert = evaluate_rain_alert(now, &radvor, &hours);
        assert_eq!(alert.status, "upcoming");
        assert_eq!(alert.source, "forecast");
        assert_eq!(alert.starts_in_minutes, Some(180)); // 17:00, NOT 15:00!
    }

    #[test]
    fn weather_store_persists_snapshots_actuals_and_computes_accuracy() {
        let store = WeatherStore::open_in_memory().unwrap();
        let snap1 = WeatherSnapshotRecord {
            target_date: "2026-06-14".into(),
            forecast_date: "2026-06-13".into(),
            lead_days: 1,
            captured_at: "2026-06-13T07:00:00Z".into(),
            model: "ICON-D2".into(),
            temp_min: Some(11.0),
            temp_max: Some(22.0),
            precip_sum: Some(4.0),
            precip_prob_max: Some(80.0),
            wind_max: Some(18.0),
            gust_max: Some(32.0),
            uv_max: Some(6.0),
            weather_code: Some(61),
            hours: vec![],
        };
        assert!(store.insert_snapshot_if_missing(&snap1).unwrap());
        // Second insert for same (target_date, forecast_date) must not overwrite morning snapshot
        let mut snap1_later = snap1.clone();
        snap1_later.temp_max = Some(29.0);
        assert!(!store.insert_snapshot_if_missing(&snap1_later).unwrap());

        let actual = WeatherActualRecord {
            target_date: "2026-06-14".into(),
            fetched_at: "2026-06-15T06:00:00Z".into(),
            station_name: Some("Test Station (3.2 km)".into()),
            temp_min: Some(12.0),
            temp_max: Some(24.0),
            temp_avg: Some(18.0),
            precip_sum: Some(2.5),
            wind_max: Some(16.0),
            cloud_avg: Some(65.0),
            weather_code: Some(61),
            hours: vec![],
            journal_facts_written_at: None,
        };
        store.upsert_actual(&actual).unwrap();

        let today = NaiveDate::from_ymd_opt(2026, 6, 15).unwrap();
        let acc = store.compute_accuracy(30, "Teststadt", today).unwrap();
        assert_eq!(acc.total_actual_days, 1);
        assert_eq!(acc.by_lead.len(), 1);
        assert_eq!(acc.by_lead[0].lead_days, 1);
        assert_eq!(acc.by_lead[0].mae_temp_max, Some(2.0));
        assert_eq!(acc.by_lead[0].bias_temp_max, Some(2.0));
        assert_eq!(acc.by_lead[0].rain_accuracy_pct, Some(100.0));
    }

    #[test]
    fn region_detection_distinguishes_dwd_and_worldwide_locations() {
        // Berlin & Munich: inside DWD radar + ICON-D2
        assert!(is_in_dwd_radvor_grid(52.52, 13.405));
        assert!(is_in_icon_d2_domain(48.1351, 11.582));
        // New York & Tokyo: outside DWD -> automatically use Open-Meteo Best Match + minutely_15 + worldwide actuals
        assert!(!is_in_dwd_radvor_grid(40.7128, -74.006));
        assert!(!is_in_icon_d2_domain(40.7128, -74.006));
        assert!(!is_in_dwd_radvor_grid(35.6762, 139.6503));
        assert!(!is_in_icon_d2_domain(35.6762, 139.6503));
    }

    #[test]
    fn rain_alert_uses_minutely_15_nowcast_worldwide() {
        let now = NaiveDateTime::parse_from_str("2026-06-15T14:00", "%Y-%m-%dT%H:%M").unwrap();
        let m15 = vec![
            RadvorStep {
                timestamp: "2026-06-15T14:00".into(),
                precip_mm: 0.0,
                precip_rate_mmh: 0.0,
                precip_max_15km_mmh: 0.0,
                coverage_15km: 0.0,
                nearest_dist_km: None,
                nearest_cardinal: None,
            },
            RadvorStep {
                timestamp: "2026-06-15T14:30".into(),
                precip_mm: 0.6,
                precip_rate_mmh: 2.4,
                precip_max_15km_mmh: 2.4,
                coverage_15km: 100.0,
                nearest_dist_km: None,
                nearest_cardinal: None,
            },
            RadvorStep {
                timestamp: "2026-06-15T15:00".into(),
                precip_mm: 0.0,
                precip_rate_mmh: 0.0,
                precip_max_15km_mmh: 0.0,
                coverage_15km: 0.0,
                nearest_dist_km: None,
                nearest_cardinal: None,
            },
        ];
        let alert = evaluate_rain_alert_with_nowcast(now, &m15, "minutely15", &[]);
        assert_eq!(alert.status, "upcoming");
        assert_eq!(alert.source, "minutely15");
        assert_eq!(alert.starts_in_minutes, Some(30));
    }
}
