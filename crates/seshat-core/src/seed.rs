use chrono::{Duration, Utc};
use serde_json::json;

use crate::db::SeshatDb;
use crate::models::{
    CreateEntityInput, CreatePredicateInput, EntityKind, RecordFactInput, TemporalMode, ValueType,
};
use crate::Result;

pub fn seed_demo_data(db: &SeshatDb) -> Result<()> {
    seed_demo_data_for_locale(db, "de")
}

pub fn seed_demo_data_for_locale(db: &SeshatDb, locale: &str) -> Result<()> {
    if !db.is_empty()? {
        return Ok(());
    }

    let en = locale.trim().to_lowercase().starts_with("en");
    let t = |de: &str, en_str: &str| -> String {
        if en { en_str.to_string() } else { de.to_string() }
    };

    // 1. Types (Traits)
    let type_dog = db.create_entity(CreateEntityInput {
        kind: EntityKind::Type,
        title: t("Hund", "Dog"),
        icon: Some("🐕".into()),
        color: Some("#f59e0b".into()),
        type_ids: None,
        doc_json: Some(tiptap_doc(&[&t(
            "Typ für Hunde — trägt standardmäßig Gewicht, Futtermenge, Gassi-Zeit und Tierarzt-Ereignisse.",
            "Type for dogs — tracks weight, daily food, walks, and vet visits by default.",
        )])),
    })?;

    let type_being = db.create_entity(CreateEntityInput {
        kind: EntityKind::Type,
        title: t("Lebewesen", "Living Being"),
        icon: Some("🐾".into()),
        color: Some("#10b981".into()),
        type_ids: None,
        doc_json: None,
    })?;

    let type_place = db.create_entity(CreateEntityInput {
        kind: EntityKind::Type,
        title: t("Kontakt / Ort", "Contact / Place"),
        icon: Some("📍".into()),
        color: Some("#6366f1".into()),
        type_ids: None,
        doc_json: None,
    })?;

    // 2. Predicates (also first-class Entities!)
    let pred_weight = db.create_predicate(CreatePredicateInput {
        title: t("Gewicht", "Weight"),
        slug: Some(t("gewicht", "weight")),
        icon: Some("⚖️".into()),
        color: Some("#3b82f6".into()),
        value_type: ValueType::Number,
        temporal_mode: TemporalMode::Timeseries,
        unit: Some("kg".into()),
        default_for_type_id: Some(type_dog.id.clone()),
        default_for_type_ids: None,
        target_type_id: None,
        target_type_ids: None,
        formula: None,
        inverse_label: None,
        cardinality: None,
        show_as_tab: None,
        hide_when_empty: None,
        options: None,
    })?;

    let pred_food = db.create_predicate(CreatePredicateInput {
        title: t("Futtermenge", "Food"),
        slug: Some(t("futter", "food")),
        icon: Some("🥣".into()),
        color: Some("#f59e0b".into()),
        value_type: ValueType::Number,
        temporal_mode: TemporalMode::Cumulative,
        unit: Some("g".into()),
        default_for_type_id: Some(type_dog.id.clone()),
        default_for_type_ids: None,
        target_type_id: None,
        target_type_ids: None,
        formula: None,
        inverse_label: None,
        cardinality: None,
        show_as_tab: None,
        hide_when_empty: None,
        options: None,
    })?;

    let pred_walk = db.create_predicate(CreatePredicateInput {
        title: t("Gassi", "Walk"),
        slug: Some(t("gassi", "walk")),
        icon: Some("🥾".into()),
        color: Some("#10b981".into()),
        value_type: ValueType::Number,
        temporal_mode: TemporalMode::Cumulative,
        unit: Some("min".into()),
        default_for_type_id: Some(type_dog.id.clone()),
        default_for_type_ids: None,
        target_type_id: None,
        target_type_ids: None,
        formula: None,
        inverse_label: None,
        cardinality: None,
        show_as_tab: None,
        hide_when_empty: None,
        options: None,
    })?;

    let pred_breed = db.create_predicate(CreatePredicateInput {
        title: t("Rasse", "Breed"),
        slug: Some(t("rasse", "breed")),
        icon: Some("🏷️".into()),
        color: Some("#64748b".into()),
        value_type: ValueType::Text,
        temporal_mode: TemporalMode::Snapshot,
        unit: None,
        default_for_type_id: Some(type_dog.id.clone()),
        default_for_type_ids: None,
        target_type_id: None,
        target_type_ids: None,
        formula: None,
        inverse_label: None,
        cardinality: None,
        show_as_tab: None,
        hide_when_empty: None,
        options: None,
    })?;

    let pred_birthday = db.create_predicate(CreatePredicateInput {
        title: t("Geburtsdatum", "Birthday"),
        slug: Some(t("geburtstag", "birthday")),
        icon: Some("🎂".into()),
        color: Some("#ec4899".into()),
        value_type: ValueType::Date,
        temporal_mode: TemporalMode::Snapshot,
        unit: None,
        default_for_type_id: Some(type_being.id.clone()),
        default_for_type_ids: None,
        target_type_id: None,
        target_type_ids: None,
        formula: None,
        inverse_label: None,
        cardinality: None,
        show_as_tab: None,
        hide_when_empty: None,
        options: None,
    })?;

    let pred_vet = db.create_predicate(CreatePredicateInput {
        title: t("Tierarztbesuch", "Vet visit"),
        slug: Some(t("tierarzt", "vet")),
        icon: Some("🩺".into()),
        color: Some("#ef4444".into()),
        value_type: ValueType::Text,
        temporal_mode: TemporalMode::Event,
        unit: None,
        default_for_type_id: Some(type_dog.id.clone()),
        default_for_type_ids: None,
        target_type_id: None,
        target_type_ids: None,
        formula: None,
        inverse_label: None,
        cardinality: None,
        show_as_tab: None,
        hide_when_empty: None,
        options: None,
    })?;

    let pred_note = db.create_predicate(CreatePredicateInput {
        title: t("Beobachtung", "Observation"),
        slug: Some(t("beobachtung", "observation")),
        icon: Some("📝".into()),
        color: Some("#8b5cf6".into()),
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
        show_as_tab: None,
        hide_when_empty: None,
        options: None,
    })?;

    let pred_phone = db.create_predicate(CreatePredicateInput {
        title: t("Telefon", "Phone"),
        slug: Some(t("telefon", "phone")),
        icon: Some("📞".into()),
        color: Some("#0ea5e9".into()),
        value_type: ValueType::Text,
        temporal_mode: TemporalMode::Snapshot,
        unit: None,
        default_for_type_id: Some(type_place.id.clone()),
        default_for_type_ids: None,
        target_type_id: None,
        target_type_ids: None,
        formula: None,
        inverse_label: None,
        cardinality: None,
        show_as_tab: None,
        hide_when_empty: None,
        options: None,
    })?;

    // 3. Objects (neutral demo workspace)
    let demo_dog = db.create_entity(CreateEntityInput {
        kind: EntityKind::Object,
        title: "Luna".into(),
        icon: Some("🐕".into()),
        color: Some("#f59e0b".into()),
        type_ids: Some(vec![type_dog.id.clone(), type_being.id.clone()]),
        doc_json: Some(json!({
            "type": "doc",
            "content": [
                {
                    "type": "heading",
                    "attrs": { "level": 2 },
                    "content": [{ "type": "text", "text": t("Profil & Vorlieben", "Profile & Preferences") }]
                },
                {
                    "type": "paragraph",
                    "content": [{
                        "type": "text",
                        "text": t(
                            "Luna liebt lange Morgenrunden und verträgt getreidefreies Nassfutter am besten. Zielgewicht laut Tierarzt liegt bei etwa 11,2–11,8 kg.",
                            "Luna loves long morning walks and does best on grain-free wet food. Target weight recommended by the vet is around 11.2–11.8 kg."
                        )
                    }]
                },
                {
                    "type": "heading",
                    "attrs": { "level": 3 },
                    "content": [{ "type": "text", "text": t("Nächste Aufgaben", "Next Tasks") }]
                },
                {
                    "type": "taskList",
                    "content": [
                        {
                            "type": "taskItem",
                            "attrs": { "checked": true },
                            "content": [{ "type": "paragraph", "content": [{ "type": "text", "text": t("Neues Nassfutter testen und Gewicht täglich wiegen", "Try new wet food and log weight daily") }] }]
                        },
                        {
                            "type": "taskItem",
                            "attrs": { "checked": false },
                            "content": [{ "type": "paragraph", "content": [{ "type": "text", "text": t("Krallen schneiden Ende des Monats", "Trim nails at the end of the month") }] }]
                        },
                        {
                            "type": "taskItem",
                            "attrs": { "checked": false },
                            "content": [{ "type": "paragraph", "content": [{ "type": "text", "text": t("Impfpass vor Urlaub prüfen", "Check vaccination passport before trip") }] }]
                        }
                    ]
                }
            ]
        })),
    })?;

    let vet = db.create_entity(CreateEntityInput {
        kind: EntityKind::Object,
        title: t("Tierarztpraxis Dr. Weber", "Dr. Weber Vet Clinic"),
        icon: Some("🏥".into()),
        color: Some("#0ea5e9".into()),
        type_ids: Some(vec![type_place.id.clone()]),
        doc_json: Some(tiptap_doc(&[&t(
            "Stamm-Tierarztpraxis für Luna. Parkplätze direkt im Hof. Offene Sprechstunde Di & Do 16–18 Uhr.",
            "Primary vet clinic for Luna. Courtyard parking available. Walk-in hours Tue & Thu 4–6 PM.",
        )])),
    })?;

    let _food_plan = db.create_entity(CreateEntityInput {
        kind: EntityKind::Object,
        title: t("Futterplan", "Feeding Plan"),
        icon: Some("🥣".into()),
        color: Some("#10b981".into()),
        type_ids: None,
        doc_json: Some(json!({
            "type": "doc",
            "content": [
                {
                    "type": "heading",
                    "attrs": { "level": 2 },
                    "content": [{ "type": "text", "text": t("Tagesration", "Daily Ration") }]
                },
                {
                    "type": "bulletList",
                    "content": [
                        { "type": "listItem", "content": [{ "type": "paragraph", "content": [{ "type": "text", "text": t("Morgens: 110 g Nassfutter + Lachsöl", "Morning: 110 g wet food + salmon oil") }] }] },
                        { "type": "listItem", "content": [{ "type": "paragraph", "content": [{ "type": "text", "text": t("Abends: 110 g Nassfutter", "Evening: 110 g wet food") }] }] },
                        { "type": "listItem", "content": [{ "type": "paragraph", "content": [{ "type": "text", "text": t("Training / Leckerli: max. 20 g", "Training / treats: max. 20 g") }] }] }
                    ]
                }
            ]
        })),
    })?;

    // 4. Seed Facts for Luna
    let now = Utc::now();

    db.record_fact(RecordFactInput {
        subject_id: demo_dog.id.clone(),
        predicate_id: pred_breed.id.clone(),
        value_number: None,
        value_text: Some("Beagle".into()),
        value_bool: None,
        value_entity_id: None,
        observed_at: Some((now - Duration::days(60)).to_rfc3339()),
        note: None,
        meta_json: None,
        supersedes_fact_id: None,
    })?;

    db.record_fact(RecordFactInput {
        subject_id: demo_dog.id.clone(),
        predicate_id: pred_birthday.id.clone(),
        value_number: None,
        value_text: Some("2021-06-15".into()),
        value_bool: None,
        value_entity_id: None,
        observed_at: Some((now - Duration::days(60)).to_rfc3339()),
        note: None,
        meta_json: None,
        supersedes_fact_id: None,
    })?;

    db.record_fact(RecordFactInput {
        subject_id: vet.id.clone(),
        predicate_id: pred_phone.id.clone(),
        value_number: None,
        value_text: Some("+49 30 555 2410".into()),
        value_bool: None,
        value_entity_id: None,
        observed_at: Some((now - Duration::days(45)).to_rfc3339()),
        note: Some(t(
            "Notfallnummer auch am Wochenende",
            "Emergency line available on weekends",
        )),
        meta_json: None,
        supersedes_fact_id: None,
    })?;

    // Weight time-series (12 realistic points over the last 30 days)
    let weight_points: &[(i64, f64, Option<(&str, &str)>)] = &[
        (28, 11.95, Some(("Start nach Urlaub", "After vacation"))),
        (24, 11.90, None),
        (20, 11.82, None),
        (17, 11.85, Some(("Abends nach Fressen", "Evening after meal"))),
        (14, 11.74, Some(("Futterumstellung gestartet", "Started new diet"))),
        (11, 11.68, None),
        (8, 11.62, None),
        (5, 11.55, Some(("Tierarzt-Waage", "Vet scale"))),
        (3, 11.52, None),
        (2, 11.56, None),
        (1, 11.46, Some(("Morgens nüchtern", "Morning before meal"))),
        (0, 11.40, Some(("Morgens nach Gassi", "Morning after walk"))),
    ];

    for (days_ago, val, note) in weight_points {
        db.record_fact(RecordFactInput {
            subject_id: demo_dog.id.clone(),
            predicate_id: pred_weight.id.clone(),
            value_number: Some(*val),
            value_text: None,
            value_bool: None,
            value_entity_id: None,
            observed_at: Some((now - Duration::days(*days_ago) - Duration::hours(2)).to_rfc3339()),
            note: note.map(|(de, en_s)| t(de, en_s)),
            meta_json: None,
            supersedes_fact_id: None,
        })?;
    }

    // Cumulative food entries (last 5 days, multiple per day!)
    let food_entries: &[(i64, i64, f64, (&str, &str))] = &[
        (4, 9, 115.0, ("Morgens", "Morning")),
        (4, 1, 120.0, ("Abends", "Evening")),
        (3, 9, 110.0, ("Morgens", "Morning")),
        (3, 1, 115.0, ("Abends", "Evening")),
        (2, 9, 110.0, ("Morgens", "Morning")),
        (2, 1, 110.0, ("Abends", "Evening")),
        (1, 9, 110.0, ("Morgens", "Morning")),
        (1, 2, 110.0, ("Abends + 15g Leckerli", "Evening + 15g treats")),
        (0, 0, 110.0, ("Morgens Nassfutter", "Morning wet food")),
    ];
    for (days_ago, hours_ago, grams, (de_note, en_note)) in food_entries {
        let obs = if *days_ago == 0 && *hours_ago == 0 {
            now
        } else {
            now - Duration::days(*days_ago) - Duration::hours(*hours_ago)
        };
        db.record_fact(RecordFactInput {
            subject_id: demo_dog.id.clone(),
            predicate_id: pred_food.id.clone(),
            value_number: Some(*grams),
            value_text: None,
            value_bool: None,
            value_entity_id: None,
            observed_at: Some(obs.to_rfc3339()),
            note: Some(t(de_note, en_note)),
            meta_json: None,
            supersedes_fact_id: None,
        })?;
    }

    // Cumulative walks
    let walk_entries: &[(i64, f64, (&str, &str))] = &[
        (3, 45.0, ("Parkrunde", "Park loop")),
        (2, 60.0, ("Waldweg", "Forest trail")),
        (1, 35.0, ("Morgenrunde", "Morning walk")),
        (1, 30.0, ("Abendrunde", "Evening walk")),
        (0, 40.0, ("Morgenrunde bei Sonne", "Sunny morning walk")),
    ];
    for (days_ago, mins, (de_note, en_note)) in walk_entries {
        db.record_fact(RecordFactInput {
            subject_id: demo_dog.id.clone(),
            predicate_id: pred_walk.id.clone(),
            value_number: Some(*mins),
            value_text: None,
            value_bool: None,
            value_entity_id: None,
            observed_at: Some((now - Duration::days(*days_ago) - Duration::hours(1)).to_rfc3339()),
            note: Some(t(de_note, en_note)),
            meta_json: None,
            supersedes_fact_id: None,
        })?;
    }

    // Events
    db.record_fact(RecordFactInput {
        subject_id: demo_dog.id.clone(),
        predicate_id: pred_vet.id.clone(),
        value_number: None,
        value_text: Some(t(
            "Jahres-Checkup & Impfung aufgefrischt",
            "Annual checkup & vaccination booster",
        )),
        value_bool: None,
        value_entity_id: Some(vet.id.clone()),
        observed_at: Some((now - Duration::days(5)).to_rfc3339()),
        note: Some(t(
            "Zähne top, Gewicht genau auf Kurs.",
            "Teeth look great, weight right on track.",
        )),
        meta_json: None,
        supersedes_fact_id: None,
    })?;

    db.record_fact(RecordFactInput {
        subject_id: demo_dog.id.clone(),
        predicate_id: pred_note.id.clone(),
        value_number: None,
        value_text: Some(t(
            "Futterumstellung auf getreidefreies Nassfutter",
            "Switched to grain-free wet food",
        )),
        value_bool: None,
        value_entity_id: None,
        observed_at: Some((now - Duration::days(14)).to_rfc3339()),
        note: Some(t(
            "Sehr gut angenommen, Fell glänzt.",
            "Very well received, shiny coat.",
        )),
        meta_json: None,
        supersedes_fact_id: None,
    })?;

    // Ensure built-in system predicates (e.g. "Sensible Daten", computed "Alter") exist
    let _ = db.ensure_sensitive_data_predicate()?;
    let _ = db.ensure_builtin_computed_predicates()?;

    Ok(())
}

fn tiptap_doc(paragraphs: &[&str]) -> serde_json::Value {
    let content: Vec<serde_json::Value> = paragraphs
        .iter()
        .map(|p| {
            json!({
                "type": "paragraph",
                "content": [{ "type": "text", "text": p }]
            })
        })
        .collect();
    json!({
        "type": "doc",
        "content": content
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn seed_demo_data_supports_english_locale() {
        let db = SeshatDb::open_in_memory().expect("in-memory db");
        seed_demo_data_for_locale(&db, "en").expect("seed en");
        let ov = db.workspace_overview().unwrap();
        assert!(ov.types.iter().any(|t| t.title == "Dog"));
        assert!(ov.predicates.iter().any(|p| p.slug == "weight"));
        assert!(ov.entities.iter().any(|e| e.title == "Luna"));
        assert!(ov.entities.iter().any(|e| e.title == "Dr. Weber Vet Clinic"));
    }
}
