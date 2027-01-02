use chrono::NaiveDate;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value as JsonValue};
use seshat_core::db::SeshatDb;
use seshat_core::models::{
    CreateEntityInput, CreatePredicateInput, EntityKind, PredicateDef, RecordFactInput,
    TemporalMode, UpdateEntityInput, ValueType,
};

const MAIL_BOT_VERSION: &str = "paket-abgleich";

// ==================== DTOs ====================

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OrderIndexEntry {
    pub id: String,
    pub title: String,
    pub item_number: String,
    pub seller: String,
    pub kaufpreis: String,
    /// YYYYMMDD (used by external order-index / parcel-matching clients)
    pub purchase_date: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OrderIndexResponse {
    pub orders: Vec<OrderIndexEntry>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ParcelListItem {
    pub id: String,
    pub title: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ParcelListResponse {
    pub parcels: Vec<ParcelListItem>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpsertMailItemRequest {
    pub title: String,
    #[serde(default)]
    pub item_number: String,
    #[serde(default)]
    pub seller: String,
    #[serde(default)]
    pub shop: String,
    #[serde(default)]
    pub platform: Option<String>,
    #[serde(default)]
    pub order_number: String,
    #[serde(default)]
    pub tracking_number: String,
    #[serde(default)]
    pub item_details: String,
    /// YYYYMMDD or YYYY-MM-DD
    #[serde(default)]
    pub purchase_date: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpsertEntityResponse {
    pub entity_id: String,
    pub title: String,
    pub created: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpsertParcelRequest {
    #[serde(default)]
    pub entity_id: Option<String>,
    #[serde(default)]
    pub previous_name: Option<String>,
    pub title: String,
    #[serde(default)]
    pub item: String,
    #[serde(default)]
    pub item_details: String,
    #[serde(default)]
    pub seller: String,
    #[serde(default)]
    pub shop: String,
    #[serde(default)]
    pub carrier: String,
    #[serde(default)]
    pub tracking_number: String,
    #[serde(default)]
    pub tracking_url: String,
    #[serde(default)]
    pub carrier_url: String,
    #[serde(default)]
    pub order_number: String,
    #[serde(default)]
    pub item_number: String,
    /// YYYYMMDD or YYYY-MM-DD
    #[serde(default)]
    pub delivery_date: String,
    /// Human-readable status label, e.g. "Unterwegs", "Zugestellt"
    #[serde(default)]
    pub status_label: String,
    #[serde(default)]
    pub order_object_id: Option<String>,
    #[serde(default)]
    pub history: Vec<String>,
}

// ==================== Handlers Logic ====================

pub fn list_order_index(db: &SeshatDb) -> Result<OrderIndexResponse, String> {
    let types = db.list_type_badges().map_err(|e| e.to_string())?;
    let Some(artikel_type) = types.iter().find(|t| t.title.eq_ignore_ascii_case("artikel")) else {
        return Ok(OrderIndexResponse { orders: Vec::new() });
    };

    let (objs, facts) = db
        .list_objects_and_text_facts_for_type(&artikel_type.id)
        .map_err(|e| e.to_string())?;

    let mut by_id: std::collections::HashMap<String, (String, String, String, String)> =
        std::collections::HashMap::with_capacity(objs.len());
    for (subject_id, pred_title, pred_slug, raw_val) in facts {
        let val = raw_val.trim();
        if val.is_empty() {
            continue;
        }
        let title_low = pred_title.trim().to_lowercase();
        let slug_low = pred_slug.trim().to_lowercase();
        let entry = by_id.entry(subject_id).or_default();
        if title_low == "artikelnummer" || slug_low == "artikelnummer" {
            entry.0 = val.to_string();
        } else if matches!(title_low.as_str(), "verkäufer" | "verkaufer" | "verkaeufer")
            || matches!(slug_low.as_str(), "verkäufer" | "verkaufer" | "verkaeufer")
        {
            entry.1 = val.to_string();
        } else if matches!(title_low.as_str(), "preis" | "kaufpreis")
            || matches!(slug_low.as_str(), "preis" | "kaufpreis")
        {
            if entry.2.is_empty() || title_low == "preis" {
                entry.2 = if val.parse::<f64>().is_ok() {
                    format!("{val} EUR")
                } else {
                    val.to_string()
                };
            }
        } else if title_low == "kaufdatum" || slug_low == "kaufdatum" {
            entry.3 = to_yyyymmdd(val);
        }
    }

    let orders = objs
        .into_iter()
        .map(|(id, title)| {
            let (item_number, seller, kaufpreis, purchase_date) =
                by_id.remove(&id).unwrap_or_default();
            OrderIndexEntry {
                id,
                title,
                item_number,
                seller,
                kaufpreis,
                purchase_date,
            }
        })
        .collect();

    Ok(OrderIndexResponse { orders })
}

pub fn list_parcels(db: &SeshatDb) -> Result<ParcelListResponse, String> {
    let types = db.list_type_badges().map_err(|e| e.to_string())?;
    let Some(paket_type) = types.iter().find(|t| t.title.eq_ignore_ascii_case("paket")) else {
        return Ok(ParcelListResponse {
            parcels: Vec::new(),
        });
    };

    let overview = db.workspace_overview().map_err(|e| e.to_string())?;
    let parcels = overview
        .entities
        .into_iter()
        .filter(|e| e.types.iter().any(|t| t.id == paket_type.id))
        .map(|e| ParcelListItem {
            id: e.id,
            title: e.title,
        })
        .collect();

    Ok(ParcelListResponse { parcels })
}

pub fn upsert_mail_item(
    db: &SeshatDb,
    req: &UpsertMailItemRequest,
) -> Result<UpsertEntityResponse, String> {
    let artikel_type_id = find_or_create_type(db, "Artikel", "🛒")?;

    let pred_item_nr = find_or_create_pred(
        db,
        &["artikelnummer"],
        "Artikelnummer",
        "🏷️",
        ValueType::Text,
        TemporalMode::Fixed,
        &artikel_type_id,
        None,
    )?;
    let pred_seller = find_or_create_pred(
        db,
        &["verkäufer", "verkaufer", "verkaeufer"],
        "Verkäufer",
        "🏪",
        ValueType::Text,
        TemporalMode::Fixed,
        &artikel_type_id,
        None,
    )?;
    let pred_date = find_or_create_pred(
        db,
        &["kaufdatum"],
        "Kaufdatum",
        "📅",
        ValueType::Date,
        TemporalMode::Fixed,
        &artikel_type_id,
        None,
    )?;
    let pred_platform = find_or_create_pred(
        db,
        &["platform", "plattform"],
        "Platform",
        "🏷️",
        ValueType::Text,
        TemporalMode::Fixed,
        &artikel_type_id,
        None,
    )?;
    let pred_bot = find_or_create_pred(
        db,
        &["botversion"],
        "botversion",
        "🏷️",
        ValueType::Text,
        TemporalMode::Fixed,
        &artikel_type_id,
        None,
    )?;

    // Deduplicate against existing active Artikel objects
    let index = list_order_index(db)?;
    let item_nr = req.item_number.trim();
    if !item_nr.is_empty() {
        if let Some(hit) = index.orders.iter().find(|o| o.item_number == item_nr) {
            return Ok(UpsertEntityResponse {
                entity_id: hit.id.clone(),
                title: hit.title.clone(),
                created: false,
            });
        }
    }

    let wanted_title = if !req.title.trim().is_empty() {
        req.title.trim().to_string()
    } else if !item_nr.is_empty() {
        format!("Artikel {item_nr}")
    } else {
        "Artikel".to_string()
    };
    let seller_eff = if !req.seller.trim().is_empty() {
        req.seller.trim()
    } else {
        req.shop.trim()
    };

    let norm_title = normalize_key(&wanted_title);
    let norm_seller = normalize_key(seller_eff);
    if !norm_title.is_empty() && !norm_seller.is_empty() {
        if let Some(hit) = index.orders.iter().find(|o| {
            normalize_key(&o.title) == norm_title && normalize_key(&o.seller) == norm_seller
        }) {
            return Ok(UpsertEntityResponse {
                entity_id: hit.id.clone(),
                title: hit.title.clone(),
                created: false,
            });
        }
    }

    let doc_json = build_mail_item_doc(req, seller_eff);
    let created = db
        .create_entity(CreateEntityInput {
            kind: EntityKind::Object,
            title: wanted_title.clone(),
            icon: Some("🛒".into()),
            color: None,
            type_ids: Some(vec![artikel_type_id]),
            doc_json: Some(doc_json),
        })
        .map_err(|e| e.to_string())?;

    let iso_date = normalize_iso_date(&req.purchase_date);
    let observed_at = iso_date.as_ref().map(|d| format!("{d}T12:00:00Z"));

    if !item_nr.is_empty() {
        record_text(db, &created.id, &pred_item_nr.id, item_nr, observed_at.as_deref());
    }
    if !seller_eff.is_empty() {
        record_text(db, &created.id, &pred_seller.id, seller_eff, observed_at.as_deref());
    }
    if let Some(ref iso) = iso_date {
        record_text(db, &created.id, &pred_date.id, iso, observed_at.as_deref());
    }
    if let Some(platform) = req.platform.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        record_text(db, &created.id, &pred_platform.id, platform, observed_at.as_deref());
    }
    record_text(
        db,
        &created.id,
        &pred_bot.id,
        MAIL_BOT_VERSION,
        observed_at.as_deref(),
    );

    Ok(UpsertEntityResponse {
        entity_id: created.id,
        title: wanted_title,
        created: true,
    })
}

pub fn upsert_parcel(
    db: &SeshatDb,
    req: &UpsertParcelRequest,
) -> Result<UpsertEntityResponse, String> {
    let paket_type_id = find_or_create_type(db, "Paket", "📦")?;
    let artikel_type_id = find_or_create_type(db, "Artikel", "🛒")?;

    let pred_tracking = find_or_create_pred(
        db,
        &["sendungsnummer"],
        "Sendungsnummer",
        "📦",
        ValueType::Text,
        TemporalMode::Fixed,
        &paket_type_id,
        None,
    )?;
    let pred_shop = find_or_create_pred(
        db,
        &["shop"],
        "Shop",
        "🏪",
        ValueType::Text,
        TemporalMode::Fixed,
        &paket_type_id,
        None,
    )?;
    let pred_seller = find_or_create_pred(
        db,
        &["verkäufer", "verkaufer", "verkaeufer"],
        "Verkäufer",
        "🏪",
        ValueType::Text,
        TemporalMode::Fixed,
        &paket_type_id,
        None,
    )?;
    let pred_order_nr = find_or_create_pred(
        db,
        &["bestellnummer"],
        "Bestellnummer",
        "📦",
        ValueType::Text,
        TemporalMode::Fixed,
        &paket_type_id,
        None,
    )?;
    let pred_item_nr = find_or_create_pred(
        db,
        &["artikelnummer"],
        "Artikelnummer",
        "🏷️",
        ValueType::Text,
        TemporalMode::Fixed,
        &paket_type_id,
        None,
    )?;
    let pred_link = find_or_create_pred(
        db,
        &["sendungslink"],
        "Sendungslink",
        "🔗",
        ValueType::Text,
        TemporalMode::Fixed,
        &paket_type_id,
        None,
    )?;
    let pred_carrier = find_or_create_pred(
        db,
        &["dienstleister"],
        "Dienstleister",
        "🏷️",
        ValueType::Text,
        TemporalMode::Fixed,
        &paket_type_id,
        None,
    )?;
    let pred_status = find_or_create_pred(
        db,
        &["sendungsstatus"],
        "Sendungsstatus",
        "📦",
        ValueType::Text,
        TemporalMode::Snapshot,
        &paket_type_id,
        None,
    )?;
    let pred_delivery = find_or_create_pred(
        db,
        &["zustelldatum"],
        "Zustelldatum",
        "📅",
        ValueType::Date,
        TemporalMode::Fixed,
        &paket_type_id,
        None,
    )?;
    let pred_order_ref = find_or_create_pred(
        db,
        &["bestellung"],
        "Bestellung",
        "📦",
        ValueType::EntityRef,
        TemporalMode::Snapshot,
        &paket_type_id,
        Some(&artikel_type_id),
    )?;

    // 1. Resolve existing Parcel entity:
    //    a) Directly by entityId if it exists in Seshat
    //    b) Fallback match by Sendungsnummer or Bestellnummer+Title (auto-migrates old Anytype CIDs!)
    let mut existing_entity = req
        .entity_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .and_then(|id| db.get_entity(id).ok())
        .filter(|e| !e.archived);

    if existing_entity.is_none() {
        existing_entity = find_existing_parcel(
            db,
            &paket_type_id,
            &pred_tracking.id,
            &pred_order_nr.id,
            &req.tracking_number,
            &req.order_number,
            &req.title,
        )?;
    }

    let doc_json = build_parcel_doc(req);

    let (entity_id, final_title, created) = if let Some(existing) = existing_entity {
        // Respect manual renames: only update title if user hasn't renamed it away from previousName
        let prev = req.previous_name.as_deref().map(str::trim).unwrap_or("");
        let manually_renamed = !prev.is_empty() && existing.title != prev;
        let new_title = if !manually_renamed && !req.title.trim().is_empty() && existing.title != req.title.trim() {
            Some(req.title.trim().to_string())
        } else {
            None
        };
        let kept_title = new_title.clone().unwrap_or_else(|| existing.title.clone());
        db.update_entity(UpdateEntityInput {
            id: existing.id.clone(),
            title: new_title,
            icon: None,
            color: None,
            doc_json: Some(doc_json),
            archived: None,
        })
        .map_err(|e| e.to_string())?;
        (existing.id, kept_title, false)
    } else {
        let title = if req.title.trim().is_empty() {
            "Sendung".to_string()
        } else {
            req.title.trim().to_string()
        };
        let created_ent = db
            .create_entity(CreateEntityInput {
                kind: EntityKind::Object,
                title: title.clone(),
                icon: Some("📦".into()),
                color: None,
                type_ids: Some(vec![paket_type_id]),
                doc_json: Some(doc_json),
            })
            .map_err(|e| e.to_string())?;
        (created_ent.id, title, true)
    };

    // 2. Record properties (fast SQL check to avoid redundant snapshot facts)
    if !req.tracking_number.trim().is_empty() {
        record_text_if_changed(db, &entity_id, &pred_tracking.id, req.tracking_number.trim());
    }
    if !req.shop.trim().is_empty() {
        record_text_if_changed(db, &entity_id, &pred_shop.id, req.shop.trim());
    }
    if !req.seller.trim().is_empty() {
        record_text_if_changed(db, &entity_id, &pred_seller.id, req.seller.trim());
    }
    if !req.order_number.trim().is_empty() {
        record_text_if_changed(db, &entity_id, &pred_order_nr.id, req.order_number.trim());
    }
    if !req.item_number.trim().is_empty() {
        record_text_if_changed(db, &entity_id, &pred_item_nr.id, req.item_number.trim());
    }
    let link = if !req.tracking_url.trim().is_empty() {
        req.tracking_url.trim()
    } else {
        req.carrier_url.trim()
    };
    if !link.is_empty() {
        record_text_if_changed(db, &entity_id, &pred_link.id, link);
    }
    if !req.carrier.trim().is_empty() {
        record_text_if_changed(db, &entity_id, &pred_carrier.id, req.carrier.trim());
    }
    if !req.status_label.trim().is_empty() {
        record_text_if_changed(db, &entity_id, &pred_status.id, req.status_label.trim());
    }
    if let Some(iso_delivery) = normalize_iso_date(&req.delivery_date) {
        record_text_if_changed(db, &entity_id, &pred_delivery.id, &iso_delivery);
    }
    if let Some(order_id) = req
        .order_object_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        // Only link if the referenced entity actually exists in Seshat (ignores old Anytype CIDs)
        if db.get_entity(order_id).is_ok() {
            let already_linked = db
                .latest_fact_values(&entity_id, &pred_order_ref.id)
                .ok()
                .flatten()
                .and_then(|(_, eid)| eid)
                .as_deref()
                == Some(order_id);
            if !already_linked {
                let _ = db.record_fact(RecordFactInput {
                    subject_id: entity_id.clone(),
                    predicate_id: pred_order_ref.id.clone(),
                    value_number: None,
                    value_text: None,
                    value_bool: None,
                    value_entity_id: Some(order_id.to_string()),
                    observed_at: None,
                    note: None,
                    meta_json: None,
                    supersedes_fact_id: None,
                });
            }
        }
    }

    Ok(UpsertEntityResponse {
        entity_id,
        title: final_title,
        created,
    })
}

// ==================== Helpers ====================

fn find_existing_parcel(
    db: &SeshatDb,
    paket_type_id: &str,
    pred_tracking_id: &str,
    pred_order_nr_id: &str,
    tracking_number: &str,
    order_number: &str,
    title: &str,
) -> Result<Option<seshat_core::models::Entity>, String> {
    let tn = tracking_number.trim();
    if !tn.is_empty() {
        if let Some(id) = db
            .find_entity_id_by_text_fact(paket_type_id, pred_tracking_id, tn)
            .map_err(|e| e.to_string())?
        {
            return Ok(db.get_entity(&id).ok());
        }
    }

    let on = order_number.trim();
    if !on.is_empty() {
        if let Some(id) = db
            .find_entity_id_by_text_fact(paket_type_id, pred_order_nr_id, on)
            .map_err(|e| e.to_string())?
        {
            return Ok(db.get_entity(&id).ok());
        }
    }

    let title_norm = normalize_key(title);
    if !title_norm.is_empty() {
        let (objs, _) = db
            .list_objects_and_text_facts_for_type(paket_type_id)
            .map_err(|e| e.to_string())?;
        for (id, t) in objs {
            if normalize_key(&t) == title_norm {
                return Ok(db.get_entity(&id).ok());
            }
        }
    }
    Ok(None)
}

fn record_text_if_changed(
    db: &SeshatDb,
    entity_id: &str,
    predicate_id: &str,
    value: &str,
) {
    let same = db
        .latest_fact_values(entity_id, predicate_id)
        .ok()
        .flatten()
        .and_then(|(txt, _)| txt)
        .as_deref()
        .map(str::trim)
        == Some(value);
    if same {
        return;
    }
    record_text(db, entity_id, predicate_id, value, None);
}

fn record_text(
    db: &SeshatDb,
    entity_id: &str,
    predicate_id: &str,
    value: &str,
    observed_at: Option<&str>,
) {
    let _ = db.record_fact(RecordFactInput {
        subject_id: entity_id.to_string(),
        predicate_id: predicate_id.to_string(),
        value_number: None,
        value_text: Some(value.to_string()),
        value_bool: None,
        value_entity_id: None,
        observed_at: observed_at.map(str::to_string),
        note: None,
        meta_json: None,
        supersedes_fact_id: None,
    });
}

fn find_or_create_type(db: &SeshatDb, title: &str, icon: &str) -> Result<String, String> {
    let types = db.list_type_badges().map_err(|e| e.to_string())?;
    if let Some(found) = types.iter().find(|t| t.title.eq_ignore_ascii_case(title)) {
        return Ok(found.id.clone());
    }
    let created = db
        .create_entity(CreateEntityInput {
            kind: EntityKind::Type,
            title: title.into(),
            icon: Some(icon.into()),
            color: None,
            type_ids: None,
            doc_json: None,
        })
        .map_err(|e| e.to_string())?;
    Ok(created.id)
}

#[allow(clippy::too_many_arguments)]
fn find_or_create_pred(
    db: &SeshatDb,
    aliases: &[&str],
    title: &str,
    icon: &str,
    value_type: ValueType,
    temporal_mode: TemporalMode,
    type_id: &str,
    target_type_id: Option<&str>,
) -> Result<PredicateDef, String> {
    let preds = db.list_predicates().map_err(|e| e.to_string())?;
    for p in preds {
        let t_low = p.title.trim().to_lowercase();
        let s_low = p.slug.trim().to_lowercase();
        if aliases.iter().any(|a| t_low == *a || s_low == *a) {
            return Ok(p);
        }
    }
    let slug = aliases
        .first()
        .copied()
        .unwrap_or("feld")
        .replace('ä', "ae")
        .replace('ö', "oe")
        .replace('ü', "ue");
    db.create_predicate(CreatePredicateInput {
        title: title.into(),
        slug: Some(slug),
        icon: Some(icon.into()),
        color: None,
        value_type,
        temporal_mode,
        unit: None,
        default_for_type_id: Some(type_id.to_string()),
        default_for_type_ids: Some(vec![type_id.to_string()]),
        target_type_id: target_type_id.map(str::to_string),
        target_type_ids: None,
        formula: None,
        inverse_label: None,
        cardinality: None,
        show_as_tab: None,
        hide_when_empty: None,
        options: None,
    })
    .map_err(|e| e.to_string())
}

fn normalize_iso_date(raw: &str) -> Option<String> {
    let s = raw.trim();
    if s.len() == 8 && s.chars().all(|c| c.is_ascii_digit()) {
        let y: i32 = s[0..4].parse().ok()?;
        let m: u32 = s[4..6].parse().ok()?;
        let d: u32 = s[6..8].parse().ok()?;
        let nd = NaiveDate::from_ymd_opt(y, m, d)?;
        return Some(nd.format("%Y-%m-%d").to_string());
    }
    if s.len() >= 10 {
        if let Ok(nd) = NaiveDate::parse_from_str(&s[0..10], "%Y-%m-%d") {
            return Some(nd.format("%Y-%m-%d").to_string());
        }
    }
    None
}

fn to_yyyymmdd(raw: &str) -> String {
    normalize_iso_date(raw)
        .map(|iso| iso.replace('-', ""))
        .unwrap_or_default()
}

fn readable_date(raw: &str) -> String {
    normalize_iso_date(raw)
        .and_then(|iso| NaiveDate::parse_from_str(&iso, "%Y-%m-%d").ok())
        .map(|d| d.format("%d.%m.%Y").to_string())
        .unwrap_or_default()
}

fn normalize_key(s: &str) -> String {
    s.to_lowercase()
        .chars()
        .filter(|c| c.is_alphanumeric())
        .collect()
}

fn build_mail_item_doc(req: &UpsertMailItemRequest, seller: &str) -> JsonValue {
    let mut blocks: Vec<JsonValue> = Vec::new();
    if !req.item_details.trim().is_empty() {
        blocks.push(json!({
            "type": "paragraph",
            "content": [{ "type": "text", "text": req.item_details.trim() }]
        }));
    }

    let mut rows: Vec<(&str, &str)> = Vec::new();
    if !seller.is_empty() {
        rows.push(("Verkäufer", seller));
    }
    if !req.order_number.trim().is_empty() {
        rows.push(("Bestellnummer", req.order_number.trim()));
    }
    if !req.item_number.trim().is_empty() {
        rows.push(("Artikelnummer", req.item_number.trim()));
    }
    if !req.tracking_number.trim().is_empty() {
        rows.push(("Sendungsnummer", req.tracking_number.trim()));
    }
    if !rows.is_empty() {
        let items: Vec<JsonValue> = rows
            .into_iter()
            .map(|(k, v)| {
                json!({
                    "type": "listItem",
                    "content": [{
                        "type": "paragraph",
                        "content": [
                            { "type": "text", "text": format!("{k}: "), "marks": [{ "type": "bold" }] },
                            { "type": "text", "text": v }
                        ]
                    }]
                })
            })
            .collect();
        blocks.push(json!({ "type": "bulletList", "content": items }));
    }

    blocks.push(json!({
        "type": "paragraph",
        "content": [{
            "type": "text",
            "text": "Automatisch aus einer Versandmail angelegt (Paket-Abgleich). Das Kaufdatum ist der Tag der ersten Mail zu dieser Sendung, nicht zwingend der Kauftag.",
            "marks": [{ "type": "italic" }]
        }]
    }));
    blocks.push(json!({ "type": "paragraph" }));

    json!({ "type": "doc", "content": blocks })
}

fn build_parcel_doc(req: &UpsertParcelRequest) -> JsonValue {
    let mut blocks: Vec<JsonValue> = Vec::new();

    if !req.item.trim().is_empty() {
        blocks.push(json!({
            "type": "heading",
            "attrs": { "level": 2 },
            "content": [{ "type": "text", "text": req.item.trim() }]
        }));
        if !req.item_details.trim().is_empty() {
            blocks.push(json!({
                "type": "paragraph",
                "content": [{ "type": "text", "text": req.item_details.trim() }]
            }));
        }
    }

    let sender = if !req.seller.trim().is_empty() {
        req.seller.trim()
    } else {
        req.shop.trim()
    };
    let delivery_display = readable_date(&req.delivery_date);
    let mut rows: Vec<(&str, String)> = Vec::new();
    if !sender.is_empty() {
        rows.push(("Absender", sender.to_string()));
    }
    if !req.carrier.trim().is_empty() {
        rows.push(("Zusteller", req.carrier.trim().to_string()));
    }
    if !req.status_label.trim().is_empty() {
        rows.push(("Status", req.status_label.trim().to_string()));
    }
    if !req.tracking_number.trim().is_empty() {
        rows.push(("Sendungsnummer", req.tracking_number.trim().to_string()));
    }
    if !req.order_number.trim().is_empty() {
        rows.push(("Bestellnummer", req.order_number.trim().to_string()));
    }
    if !req.item_number.trim().is_empty() {
        rows.push(("Artikelnummer", req.item_number.trim().to_string()));
    }
    if !delivery_display.is_empty() {
        rows.push(("Zustelldatum", delivery_display));
    }
    if !req.tracking_url.trim().is_empty() {
        rows.push(("Sendungsverfolgung", req.tracking_url.trim().to_string()));
    } else if !req.carrier_url.trim().is_empty() {
        rows.push(("Versanddienstleister", req.carrier_url.trim().to_string()));
    }

    if !rows.is_empty() {
        let items: Vec<JsonValue> = rows
            .into_iter()
            .map(|(k, v)| {
                json!({
                    "type": "listItem",
                    "content": [{
                        "type": "paragraph",
                        "content": [
                            { "type": "text", "text": format!("{k}: "), "marks": [{ "type": "bold" }] },
                            { "type": "text", "text": v }
                        ]
                    }]
                })
            })
            .collect();
        blocks.push(json!({ "type": "bulletList", "content": items }));
    }

    if !req.history.is_empty() {
        blocks.push(json!({
            "type": "heading",
            "attrs": { "level": 3 },
            "content": [{ "type": "text", "text": "Verlauf" }]
        }));
        let h_items: Vec<JsonValue> = req
            .history
            .iter()
            .filter(|h| !h.trim().is_empty())
            .map(|h| {
                json!({
                    "type": "listItem",
                    "content": [{
                        "type": "paragraph",
                        "content": [{ "type": "text", "text": h.trim() }]
                    }]
                })
            })
            .collect();
        if !h_items.is_empty() {
            blocks.push(json!({ "type": "bulletList", "content": h_items }));
        }
    }

    blocks.push(json!({ "type": "paragraph" }));
    json!({ "type": "doc", "content": blocks })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mail_item_and_parcel_upsert_link_and_deduplicate() {
        let db = SeshatDb::open_in_memory().unwrap();

        let item = upsert_mail_item(
            &db,
            &UpsertMailItemRequest {
                title: "BOSS Ledergürtel Connio".into(),
                item_number: "9988776655".into(),
                seller: "OTTO".into(),
                shop: "OTTO".into(),
                platform: None,
                order_number: "ORD-123".into(),
                tracking_number: "00340434000011112222".into(),
                item_details: "Größe 95, Medium Brown".into(),
                purchase_date: "20261220".into(),
            },
        )
        .unwrap();
        assert!(item.created);

        // Order index returns the newly created Artikel
        let index = list_order_index(&db).unwrap();
        assert_eq!(index.orders.len(), 1);
        assert_eq!(index.orders[0].item_number, "9988776655");
        assert_eq!(index.orders[0].purchase_date, "20261220");

        // Creating parcel linked to that Artikel
        let parcel1 = upsert_parcel(
            &db,
            &UpsertParcelRequest {
                entity_id: None,
                previous_name: None,
                title: "OTTO · BOSS Ledergürtel Connio".into(),
                item: "BOSS Ledergürtel Connio".into(),
                item_details: "Größe 95".into(),
                seller: "OTTO".into(),
                shop: "OTTO".into(),
                carrier: "DHL".into(),
                tracking_number: "00340434000011112222".into(),
                tracking_url: "https://www.dhl.de/track/00340434000011112222".into(),
                carrier_url: "https://www.dhl.de/".into(),
                order_number: "ORD-123".into(),
                item_number: "9988776655".into(),
                delivery_date: "20261223".into(),
                status_label: "Unterwegs".into(),
                order_object_id: Some(item.entity_id.clone()),
                history: vec!["2026-12-21 | UNTERWEGS | Paket unterwegs".into()],
            },
        )
        .unwrap();
        assert!(parcel1.created);

        // Updating with an old/unknown Anytype CID auto-matches by tracking number (no duplicate!)
        let parcel2 = upsert_parcel(
            &db,
            &UpsertParcelRequest {
                entity_id: Some("bafyre-old-anytype-cid".into()),
                previous_name: Some("OTTO · BOSS Ledergürtel Connio".into()),
                title: "OTTO · BOSS Ledergürtel Connio".into(),
                item: "BOSS Ledergürtel Connio".into(),
                item_details: "Größe 95".into(),
                seller: "OTTO".into(),
                shop: "OTTO".into(),
                carrier: "DHL".into(),
                tracking_number: "00340434000011112222".into(),
                tracking_url: "https://www.dhl.de/track/00340434000011112222".into(),
                carrier_url: "https://www.dhl.de/".into(),
                order_number: "ORD-123".into(),
                item_number: "9988776655".into(),
                delivery_date: "20261223".into(),
                status_label: "Zugestellt".into(),
                order_object_id: Some(item.entity_id.clone()),
                history: vec![
                    "2026-12-21 | UNTERWEGS | Paket unterwegs".into(),
                    "2026-12-23 | ZUGESTELLT | Paket zugestellt".into(),
                ],
            },
        )
        .unwrap();
        assert!(!parcel2.created);
        assert_eq!(parcel1.entity_id, parcel2.entity_id);

        let parcels = list_parcels(&db).unwrap();
        assert_eq!(parcels.parcels.len(), 1);
    }
}
