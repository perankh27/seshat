use chrono::{Duration, Local, NaiveDate, TimeZone, Utc};

use crate::models::{EntityListItem, EntityRefBadge, PredicateDef, QuickCapturePreview, ValueType};

/// Parses natural quick-capture strings such as:
/// - "Luna gewicht 11,4"
/// - "Luna gewicht 11.4 gestern Tierarzt-Waage"
/// - "@Luna .futter 180g morgens"
/// - "Luna tierarzt Impfung aufgefrischt"
pub fn parse_quick_capture(
    raw: &str,
    entities: &[EntityListItem],
    predicates: &[PredicateDef],
) -> QuickCapturePreview {
    let trimmed = raw.trim();
    let now_utc = Utc::now();
    let default_observed = now_utc.to_rfc3339();

    if trimmed.is_empty() {
        return QuickCapturePreview {
            raw: raw.to_string(),
            subject: None,
            predicate: None,
            value_number: None,
            value_text: None,
            observed_at: default_observed,
            note: None,
            ready: false,
            hint: "Beispiel: Luna gewicht 11,4  oder  Luna futter 180 gestern".to_string(),
        };
    }

    let tokens: Vec<&str> = trimmed.split_whitespace().collect();

    // 1. Match subject from leading token(s) (allowing optional leading '@')
    let first_clean = tokens[0].trim_start_matches('@').to_lowercase();
    let mut matched_subject: Option<EntityRefBadge> = None;
    let mut consumed = 0usize;

    // Try two-word entity title first, then one-word
    if tokens.len() >= 2 {
        let two = format!(
            "{} {}",
            tokens[0].trim_start_matches('@'),
            tokens[1]
        )
        .to_lowercase();
        if let Some(e) = find_entity(&two, entities) {
            matched_subject = Some(to_badge(e));
            consumed = 2;
        }
    }
    if matched_subject.is_none() {
        if let Some(e) = find_entity(&first_clean, entities) {
            matched_subject = Some(to_badge(e));
            consumed = 1;
        }
    }

    let Some(subject) = matched_subject else {
        return QuickCapturePreview {
            raw: raw.to_string(),
            subject: None,
            predicate: None,
            value_number: None,
            value_text: None,
            observed_at: default_observed,
            note: None,
            ready: false,
            hint: "Objekt nicht erkannt — beginne mit einem Objektnamen (z. B. Luna)".to_string(),
        };
    };

    let rest = &tokens[consumed..];
    if rest.is_empty() {
        return QuickCapturePreview {
            raw: raw.to_string(),
            subject: Some(subject),
            predicate: None,
            value_number: None,
            value_text: None,
            observed_at: default_observed,
            note: None,
            ready: false,
            hint: "Eigenschaft angeben (z. B. gewicht, futter, gassi, tierarzt)".to_string(),
        };
    }

    // 2. Match predicate (allowing optional leading '.' or '#')
    let pred_token = rest[0]
        .trim_start_matches('.')
        .trim_start_matches('#')
        .to_lowercase();
    let matched_predicate = find_predicate(&pred_token, predicates);

    let Some(predicate) = matched_predicate else {
        return QuickCapturePreview {
            raw: raw.to_string(),
            subject: Some(subject),
            predicate: None,
            value_number: None,
            value_text: None,
            observed_at: default_observed,
            note: None,
            ready: false,
            hint: format!("Eigenschaft '{}' nicht gefunden", rest[0]),
        };
    };

    let value_tokens = &rest[1..];
    if value_tokens.is_empty() {
        let example = match predicate.value_type {
            ValueType::Number => format!("Wert eingeben (z. B. 18,4 {})", predicate.unit.as_deref().unwrap_or("")),
            ValueType::Rating => "Bewertung eingeben (1–5)".to_string(),
            ValueType::Time => "Uhrzeit eingeben (z. B. 14:30)".to_string(),
            ValueType::Datetime => "Datum & Uhrzeit eingeben (z. B. 2027-01-02 14:30)".to_string(),
            ValueType::Url => "URL eingeben (z. B. https://example.com)".to_string(),
            ValueType::Email => "E-Mail eingeben (z. B. name@example.com)".to_string(),
            ValueType::Phone => "Telefonnummer eingeben (z. B. +49 941 12345)".to_string(),
            _ => "Text oder Beschreibung eingeben".to_string(),
        };
        return QuickCapturePreview {
            raw: raw.to_string(),
            subject: Some(subject),
            predicate: Some(predicate),
            value_number: None,
            value_text: None,
            observed_at: default_observed,
            note: None,
            ready: false,
            hint: example.trim().to_string(),
        };
    }

    // 3. Extract optional date token and value/note
    let mut observed_at = default_observed;
    let mut remaining: Vec<String> = Vec::new();
    for tok in value_tokens {
        if let Some(parsed_dt) = parse_date_keyword(tok) {
            observed_at = parsed_dt;
        } else {
            remaining.push((*tok).to_string());
        }
    }

    match predicate.value_type {
        ValueType::Number | ValueType::Rating => {
            let is_rating = predicate.value_type == ValueType::Rating;
            if remaining.is_empty() {
                return QuickCapturePreview {
                    raw: raw.to_string(),
                    subject: Some(subject),
                    predicate: Some(predicate),
                    value_number: None,
                    value_text: None,
                    observed_at,
                    note: None,
                    ready: false,
                    hint: if is_rating {
                        "Bewertung fehlt (1–5)".to_string()
                    } else {
                        "Zahlenwert fehlt (z. B. 18,4)".to_string()
                    },
                };
            }
            let first = &remaining[0];
            if let Some(num) = parse_number_with_optional_unit(first, predicate.unit.as_deref()) {
                let num = if is_rating {
                    num.round().clamp(1.0, 5.0)
                } else {
                    num
                };
                // Skip standalone unit token right after number (e.g. "18.4 kg")
                let mut note_start = 1usize;
                if let (Some(unit), Some(next_tok)) = (predicate.unit.as_deref(), remaining.get(1)) {
                    if next_tok.eq_ignore_ascii_case(unit) {
                        note_start = 2;
                    }
                }
                let note_str = remaining[note_start..].join(" ").trim().to_string();
                let note = if note_str.is_empty() { None } else { Some(note_str) };
                let hint = if predicate.value_type == ValueType::Rating {
                    format!(
                        "Speichert: {} · {} = {}/5 ★",
                        subject.title,
                        predicate.title,
                        num as i64
                    )
                } else {
                    let unit_disp = predicate.unit.as_deref().unwrap_or("");
                    format!(
                        "Speichert: {} · {} = {} {}",
                        subject.title,
                        predicate.title,
                        num,
                        unit_disp
                    )
                    .trim()
                    .to_string()
                };

                QuickCapturePreview {
                    raw: raw.to_string(),
                    subject: Some(subject),
                    predicate: Some(predicate),
                    value_number: Some(num),
                    value_text: None,
                    observed_at,
                    note,
                    ready: true,
                    hint,
                }
            } else {
                let hint = format!("'{}' ist keine gültige Zahl für {}", first, predicate.title);
                QuickCapturePreview {
                    raw: raw.to_string(),
                    subject: Some(subject),
                    predicate: Some(predicate),
                    value_number: None,
                    value_text: None,
                    observed_at,
                    note: None,
                    ready: false,
                    hint,
                }
            }
        }
        ValueType::Boolean => {
            let first = remaining.first().map(|s| s.to_lowercase()).unwrap_or_default();
            let text_val = remaining.join(" ");
            let ready = !first.is_empty();
            QuickCapturePreview {
                raw: raw.to_string(),
                subject: Some(subject),
                predicate: Some(predicate),
                value_number: None,
                value_text: if ready { Some(text_val) } else { None },
                observed_at,
                note: None,
                ready,
                hint: if ready { "Bereit zum Speichern".to_string() } else { "ja/nein eingeben".to_string() },
            }
        }
        _ => {
            let text_val = remaining.join(" ").trim().to_string();
            let ready = !text_val.is_empty();
            let hint = if ready {
                format!("Speichert: {} · {} = {}", subject.title, predicate.title, text_val)
            } else {
                "Text eingeben".to_string()
            };
            QuickCapturePreview {
                raw: raw.to_string(),
                subject: Some(subject),
                predicate: Some(predicate),
                value_number: None,
                value_text: if ready { Some(text_val) } else { None },
                observed_at,
                note: None,
                ready,
                hint,
            }
        }
    }
}

fn find_entity<'a>(needle: &str, entities: &'a [EntityListItem]) -> Option<&'a EntityListItem> {
    entities
        .iter()
        .find(|e| e.title.to_lowercase() == needle)
        .or_else(|| {
            entities
                .iter()
                .find(|e| e.title.to_lowercase().starts_with(needle) && needle.len() >= 2)
        })
}

fn find_predicate(needle: &str, predicates: &[PredicateDef]) -> Option<PredicateDef> {
    predicates
        .iter()
        .find(|p| p.slug.to_lowercase() == needle || p.title.to_lowercase() == needle)
        .or_else(|| {
            predicates.iter().find(|p| {
                needle.len() >= 2
                    && (p.slug.to_lowercase().starts_with(needle)
                        || p.title.to_lowercase().starts_with(needle))
            })
        })
        .cloned()
}

fn to_badge(e: &EntityListItem) -> EntityRefBadge {
    EntityRefBadge {
        id: e.id.clone(),
        title: e.title.clone(),
        icon: e.icon.clone(),
        color: e.color.clone(),
    }
}

fn parse_number_with_optional_unit(token: &str, unit: Option<&str>) -> Option<f64> {
    let mut cleaned = token.trim().to_string();
    if let Some(u) = unit {
        let low = cleaned.to_lowercase();
        let u_low = u.to_lowercase();
        if low.ends_with(&u_low) && cleaned.len() > u.len() {
            cleaned.truncate(cleaned.len() - u.len());
        }
    }
    // Also strip common units if typed (kg, g, min, ml, km)
    for suffix in ["kg", "mg", "ml", "min", "km", "cm", "g", "l", "h"] {
        let low = cleaned.to_lowercase();
        if low.ends_with(suffix) && cleaned.len() > suffix.len() {
            let prefix = &cleaned[..cleaned.len() - suffix.len()];
            if prefix.chars().all(|c| c.is_ascii_digit() || c == '.' || c == ',' || c == '-') {
                cleaned = prefix.to_string();
                break;
            }
        }
    }
    cleaned = cleaned.replace(',', ".");
    cleaned.parse::<f64>().ok().filter(|n| n.is_finite())
}

fn parse_date_keyword(token: &str) -> Option<String> {
    let low = token.to_lowercase();
    let now_local = Local::now();
    match low.as_str() {
        "heute" | "today" => Some(Utc::now().to_rfc3339()),
        "morgen" | "tomorrow" => Some((Utc::now() + Duration::days(1)).to_rfc3339()),
        "gestern" | "yesterday" => Some((Utc::now() - Duration::days(1)).to_rfc3339()),
        "vorgestern" => Some((Utc::now() - Duration::days(2)).to_rfc3339()),
        _ => {
            if let Ok(date) = NaiveDate::parse_from_str(&low, "%Y-%m-%d") {
                let dt = date.and_hms_opt(12, 0, 0)?;
                let local_dt = Local.from_local_datetime(&dt).single().unwrap_or(now_local);
                Some(local_dt.with_timezone(&Utc).to_rfc3339())
            } else {
                None
            }
        }
    }
}
