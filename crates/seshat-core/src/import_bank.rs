use std::collections::{HashMap, HashSet};

use chrono::{Datelike, NaiveDate};
use serde::{Deserialize, Serialize};
use serde_json::json;

use crate::db::{SeshatDb, SENSITIVE_DATA_PREDICATE_ID};
use crate::models::{
    CreateEntityInput, CreatePredicateInput, EntityKind, PredicateDef, RecordFactInput,
    TemporalMode, ValueType,
};
use crate::util::sha256_hex;
use crate::{CoreError, Result};

const SOURCE_NAME: &str = "bank";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BankTransactionPreview {
    pub booking_date: String,
    pub value_date: Option<String>,
    pub amount: f64,
    pub currency: String,
    pub counterparty: String,
    pub counterparty_iban: Option<String>,
    pub purpose: String,
    pub booking_type: Option<String>,
    pub category: Option<String>,
    pub balance_after: Option<f64>,
    pub already_imported: bool,
    pub fingerprint: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BankImportPreview {
    pub filename: String,
    pub detected_format: String, // "ing_csv" | "sparkasse_csv" | "camt_xml" | "generic_csv"
    pub detected_bank_label: String,
    pub account_name: Option<String>,
    pub account_iban: Option<String>,
    pub latest_balance: Option<f64>,
    pub latest_balance_date: Option<String>,
    pub total_count: usize,
    pub new_count: usize,
    pub duplicate_count: usize,
    pub date_from: Option<String>,
    pub date_to: Option<String>,
    pub income_sum: f64,
    pub expense_sum: f64,
    pub sample: Vec<BankTransactionPreview>,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BankImportInput {
    pub filename: String,
    pub data_base64: String,
    #[serde(default)]
    pub account_name_override: Option<String>,
    #[serde(default)]
    pub account_iban_override: Option<String>,
    #[serde(default = "default_true")]
    pub mark_sensitive: bool,
    #[serde(default = "default_true")]
    pub auto_categorize: bool,
    #[serde(default = "default_true")]
    pub skip_existing: bool,
    #[serde(default = "default_true")]
    pub update_account_balance: bool,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BankImportResult {
    pub detected_format: String,
    pub detected_bank_label: String,
    pub account_entity_id: Option<String>,
    pub account_entity_title: Option<String>,
    pub transactions_created: usize,
    pub transactions_skipped: usize,
    pub balance_recorded: bool,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BankImportProgress {
    /// "preparing" | "importing" | "committing"
    pub phase: String,
    pub processed: usize,
    pub total: usize,
    pub created: usize,
    pub skipped: usize,
}

#[derive(Debug, Clone)]
struct ParsedBankTx {
    booking_date: String, // YYYY-MM-DD
    value_date: Option<String>,
    amount: f64,
    currency: String,
    counterparty: String,
    counterparty_iban: Option<String>,
    purpose: String,
    booking_type: Option<String>,
    end_to_end_ref: Option<String>,
    balance_after: Option<f64>,
    fingerprint: String,
}

#[derive(Debug, Clone)]
struct ParsedBankFile {
    format_id: String,
    bank_label: String,
    account_name: Option<String>,
    account_iban: Option<String>,
    latest_balance: Option<f64>,
    latest_balance_date: Option<String>,
    transactions: Vec<ParsedBankTx>,
    warnings: Vec<String>,
}

/// Decodes UTF-8 (with optional BOM) or falls back cleanly to Windows-1252 (CP1252),
/// which is the standard encoding of German ING-DiBa and Sparkasse CSV exports.
pub fn decode_bank_bytes(bytes: &[u8]) -> String {
    let stripped = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(bytes);
    if let Ok(s) = std::str::from_utf8(stripped) {
        return s.to_string();
    }
    // Lossless Windows-1252 decode
    let mut out = String::with_capacity(stripped.len());
    for &b in stripped {
        let ch = match b {
            0x00..=0x7F => b as char,
            0x80 => '€',
            0x82 => '‚',
            0x83 => 'ƒ',
            0x84 => '„',
            0x85 => '…',
            0x86 => '†',
            0x87 => '‡',
            0x88 => 'ˆ',
            0x89 => '‰',
            0x8A => 'Š',
            0x8B => '‹',
            0x8C => 'Œ',
            0x8E => 'Ž',
            0x91 => '‘',
            0x92 => '’',
            0x93 => '“',
            0x94 => '”',
            0x95 => '•',
            0x96 => '–',
            0x97 => '—',
            0x98 => '˜',
            0x99 => '™',
            0x9A => 'š',
            0x9B => '›',
            0x9C => 'œ',
            0x9E => 'ž',
            0x9F => 'Ÿ',
            other => other as char, // ISO-8859-1 direct code points (äöüÄÖÜß etc.)
        };
        out.push(ch);
    }
    out
}

fn parse_csv_line(line: &str, delim: char) -> Vec<String> {
    let mut fields = Vec::new();
    let mut cur = String::new();
    let mut in_quotes = false;
    let mut chars = line.chars().peekable();
    while let Some(c) = chars.next() {
        if in_quotes {
            if c == '"' {
                if chars.peek() == Some(&'"') {
                    cur.push('"');
                    chars.next();
                } else {
                    in_quotes = false;
                }
            } else {
                cur.push(c);
            }
        } else if c == '"' && cur.is_empty() {
            in_quotes = true;
        } else if c == delim {
            fields.push(cur.trim().to_string());
            cur.clear();
        } else {
            cur.push(c);
        }
    }
    fields.push(cur.trim().to_string());
    fields
}

fn normalize_header_token(s: &str) -> String {
    s.trim()
        .trim_matches('"')
        .to_lowercase()
        .replace('ä', "ae")
        .replace('ö', "oe")
        .replace('ü', "ue")
        .replace('ß', "ss")
        .replace('\u{00a0}', " ")
}

fn normalize_iban(raw: &str) -> Option<String> {
    let cleaned: String = raw
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .map(|c| c.to_ascii_uppercase())
        .collect();
    if cleaned.len() >= 15 && cleaned.len() <= 34 && cleaned.chars().take(2).all(|c| c.is_ascii_alphabetic()) {
        Some(cleaned)
    } else {
        None
    }
}

/// Parses German (`-1.234,56`, `+500,00`) and international (`-1234.56`) amounts.
pub fn parse_bank_amount(raw: &str) -> Option<f64> {
    let cleaned = raw
        .trim()
        .replace('\u{00a0}', "")
        .replace(' ', "")
        .replace("EUR", "")
        .replace('€', "");
    if cleaned.is_empty() {
        return None;
    }

    let has_comma = cleaned.contains(',');
    let has_dot = cleaned.contains('.');

    let normalized = if has_comma && has_dot {
        // Whoever appears last is the decimal separator
        let last_comma = cleaned.rfind(',').unwrap_or(0);
        let last_dot = cleaned.rfind('.').unwrap_or(0);
        if last_comma > last_dot {
            // German: 1.234,56 -> 1234.56
            cleaned.replace('.', "").replace(',', ".")
        } else {
            // US: 1,234.56 -> 1234.56
            cleaned.replace(',', "")
        }
    } else if has_comma {
        // German decimal comma: -42,95 -> -42.95
        cleaned.replace(',', ".")
    } else {
        cleaned
    };

    normalized.parse::<f64>().ok().filter(|n| n.is_finite())
}

/// Parses German dates (`DD.MM.YYYY`, `DD.MM.YY`) and ISO dates (`YYYY-MM-DD`).
pub fn parse_bank_date(raw: &str) -> Option<String> {
    let t = raw.trim().trim_matches('"');
    if t.is_empty() {
        return None;
    }
    if t.len() == 10 && t.as_bytes()[4] == b'-' && t.as_bytes()[7] == b'-' {
        if let Ok(d) = NaiveDate::parse_from_str(t, "%Y-%m-%d") {
            return Some(d.format("%Y-%m-%d").to_string());
        }
    }
    // Check dot-separated German date DD.MM.YY vs DD.MM.YYYY explicitly
    // because chrono's %Y also accepts 2-digit years as 0026!
    let parts: Vec<&str> = t.split('.').collect();
    if parts.len() == 3 {
        if parts[2].len() == 4 {
            if let Ok(d) = NaiveDate::parse_from_str(t, "%d.%m.%Y") {
                return Some(d.format("%Y-%m-%d").to_string());
            }
        } else if parts[2].len() == 2 {
            if let Ok(d) = NaiveDate::parse_from_str(t, "%d.%m.%y") {
                let year = if d.year() < 1970 {
                    d.year() + 100
                } else {
                    d.year()
                };
                if let Some(fixed) = NaiveDate::from_ymd_opt(year, d.month(), d.day()) {
                    return Some(fixed.format("%Y-%m-%d").to_string());
                }
            }
        }
    }
    // Strip ISO timestamp prefix like 2026-12-24T00:00:00Z
    if t.len() >= 10 {
        if let Ok(d) = NaiveDate::parse_from_str(&t[..10], "%Y-%m-%d") {
            return Some(d.format("%Y-%m-%d").to_string());
        }
    }
    None
}

fn assign_fingerprints(account_iban: Option<&str>, txs: &mut [ParsedBankTx]) {
    let iban_key = account_iban.unwrap_or("").to_uppercase();
    let mut occurrence_counts: HashMap<String, usize> = HashMap::new();

    for tx in txs.iter_mut() {
        let base_key = if let Some(ref e2e) = tx
            .end_to_end_ref
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("NOTPROVIDED"))
        {
            format!(
                "v1|{}|{}|{}|{:.2}|e2e:{}",
                iban_key, tx.booking_date, tx.currency, tx.amount, e2e
            )
        } else {
            let norm_cp = tx
                .counterparty
                .to_lowercase()
                .split_whitespace()
                .collect::<Vec<_>>()
                .join(" ");
            let norm_purpose = tx
                .purpose
                .to_lowercase()
                .split_whitespace()
                .collect::<Vec<_>>()
                .join(" ");
            format!(
                "v1|{}|{}|{}|{:.2}|{}|{}|{}",
                iban_key,
                tx.booking_date,
                tx.value_date.as_deref().unwrap_or(""),
                tx.amount,
                tx.currency,
                norm_cp,
                norm_purpose
            )
        };

        let occ = occurrence_counts.entry(base_key.clone()).or_insert(0);
        *occ += 1;
        let full_key = if *occ == 1 {
            base_key
        } else {
            format!("{base_key}#{}", *occ)
        };
        let digest = sha256_hex(full_key.as_bytes());
        tx.fingerprint = format!("bank:{}", &digest[..24]);
    }
}

pub fn suggest_category(counterparty: &str, purpose: &str, booking_type: Option<&str>, amount: f64) -> Option<String> {
    let hay = format!(
        "{} {} {}",
        counterparty.to_lowercase(),
        purpose.to_lowercase(),
        booking_type.unwrap_or("").to_lowercase()
    );

    if amount > 0.0
        && (hay.contains("gehalt")
            || hay.contains("lohn")
            || hay.contains("bezuege")
            || hay.contains("bezüge")
            || hay.contains("salary")
            || hay.contains("entgelt"))
    {
        return Some("Gehalt & Einkommen".to_string());
    }
    if hay.contains("miete") || hay.contains("hausverwaltung") || hay.contains("wohnung") || hay.contains("nebenkosten") {
        return Some("Wohnen & Miete".to_string());
    }
    if hay.contains("rewe")
        || hay.contains("edeka")
        || hay.contains("aldi")
        || hay.contains("lidl")
        || hay.contains("kaufland")
        || hay.contains("penny")
        || hay.contains("netto")
        || hay.contains("dm-drogerie")
        || hay.contains("rossmann")
        || hay.contains("bäckerei")
        || hay.contains("baeckerei")
        || hay.contains("tegut")
        || hay.contains("alnatura")
    {
        return Some("Lebensmittel & Drogerie".to_string());
    }
    if hay.contains("stadtwerke")
        || hay.contains("strom")
        || hay.contains("gas")
        || hay.contains("telekom")
        || hay.contains("vodafone")
        || hay.contains("1&1")
        || hay.contains("o2 ")
        || hay.contains("rundfunk")
        || hay.contains("gez")
    {
        return Some("Energie & Telekommunikation".to_string());
    }
    if hay.contains("aral")
        || hay.contains("shell")
        || hay.contains("esso")
        || hay.contains("totalenergies")
        || hay.contains("jet tank")
        || hay.contains("deutsche bahn")
        || hay.contains("db vertrieb")
        || hay.contains("deutschlandticket")
        || hay.contains("tankstelle")
        || hay.contains("parkhaus")
    {
        return Some("Mobilität & Tanken".to_string());
    }
    if hay.contains("apotheke")
        || hay.contains("arzt")
        || hay.contains("zahnarzt")
        || hay.contains("tierarzt")
        || hay.contains("krankenkasse")
        || hay.contains("klinik")
    {
        return Some("Gesundheit".to_string());
    }
    if hay.contains("versicherung")
        || hay.contains("allianz")
        || hay.contains("huk-coburg")
        || hay.contains("ergo")
        || hay.contains("debeka")
        || hay.contains("axa")
    {
        return Some("Versicherungen".to_string());
    }
    if hay.contains("netflix")
        || hay.contains("spotify")
        || hay.contains("disney")
        || hay.contains("apple.com/bill")
        || hay.contains("google")
        || hay.contains("hetzner")
        || hay.contains("github")
        || hay.contains("openai")
        || hay.contains("audible")
    {
        return Some("Abos & Digitales".to_string());
    }
    if hay.contains("amazon")
        || hay.contains("paypal")
        || hay.contains("ebay")
        || hay.contains("etsy")
        || hay.contains("ikea")
        || hay.contains("mediamarkt")
        || hay.contains("saturn")
    {
        return Some("Online & Shopping".to_string());
    }
    if hay.contains("finanzamt") || hay.contains("steuer") {
        return Some("Steuern & Abgaben".to_string());
    }
    if hay.contains("geldautomat") || hay.contains("bargeldauszahlung") || hay.contains("atm") {
        return Some("Bargeld".to_string());
    }
    if hay.contains("restaurant")
        || hay.contains("cafe")
        || hay.contains("café")
        || hay.contains("lieferando")
        || hay.contains("pizza")
        || hay.contains("bistro")
    {
        return Some("Gastronomie".to_string());
    }
    None
}

// ==================== CAMT.052 / CAMT.053 XML Parser ====================

fn extract_xml_tag<'a>(xml: &'a str, tag: &str) -> Option<&'a str> {
    let open_plain = format!("<{tag}>");
    let open_prefix = format!("<{tag} ");
    let close = format!("</{tag}>");

    let start_pos = xml.find(&open_plain).or_else(|| xml.find(&open_prefix))?;
    let after_open_bracket = xml[start_pos..].find('>')?;
    let content_start = start_pos + after_open_bracket + 1;
    let end_rel = xml[content_start..].find(&close)?;
    Some(xml[content_start..content_start + end_rel].trim())
}

fn extract_all_xml_blocks<'a>(xml: &'a str, tag: &str) -> Vec<&'a str> {
    let open_plain = format!("<{tag}>");
    let open_prefix = format!("<{tag} ");
    let close = format!("</{tag}>");
    let mut out = Vec::new();
    let mut cursor = 0;

    while cursor < xml.len() {
        let rest = &xml[cursor..];
        let next_plain = rest.find(&open_plain);
        let next_prefix = rest.find(&open_prefix);
        let Some(rel_start) = (match (next_plain, next_prefix) {
            (Some(a), Some(b)) => Some(a.min(b)),
            (Some(a), None) => Some(a),
            (None, Some(b)) => Some(b),
            (None, None) => None,
        }) else {
            break;
        };
        let abs_start = cursor + rel_start;
        let Some(rel_end_open) = xml[abs_start..].find('>') else {
            break;
        };
        let content_start = abs_start + rel_end_open + 1;
        let Some(rel_close) = xml[content_start..].find(&close) else {
            break;
        };
        out.push(&xml[content_start..content_start + rel_close]);
        cursor = content_start + rel_close + close.len();
    }
    out
}

fn xml_unescape(s: &str) -> String {
    s.replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&apos;", "'")
        .trim()
        .to_string()
}

fn parse_camt_xml(text: &str) -> Result<ParsedBankFile> {
    let mut warnings = Vec::new();

    // Account IBAN from <Acct><Id><IBAN>
    let account_iban = extract_xml_tag(text, "Acct")
        .and_then(|acct| extract_xml_tag(acct, "IBAN"))
        .and_then(normalize_iban);

    let account_name = extract_xml_tag(text, "Acct")
        .and_then(|acct| extract_xml_tag(acct, "Nm"))
        .map(xml_unescape)
        .filter(|s| !s.is_empty());

    // Closing balance (<Bal> with CLBD / PRCD / ITBD)
    let mut latest_balance: Option<f64> = None;
    let mut latest_balance_date: Option<String> = None;
    for bal in extract_all_xml_blocks(text, "Bal") {
        let code = extract_xml_tag(bal, "Cd").unwrap_or("");
        if matches!(code, "CLBD" | "PRCD" | "ITBD") || latest_balance.is_none() {
            if let Some(amt_str) = extract_xml_tag(bal, "Amt") {
                if let Some(mut amt) = parse_bank_amount(amt_str) {
                    if extract_xml_tag(bal, "CdtDbtInd") == Some("DBIT") {
                        amt = -amt.abs();
                    }
                    latest_balance = Some(amt);
                    latest_balance_date = extract_xml_tag(bal, "Dt")
                        .and_then(|dt| extract_xml_tag(dt, "Dt").or(Some(dt)))
                        .and_then(parse_bank_date);
                }
            }
        }
    }

    let entries = extract_all_xml_blocks(text, "Ntry");
    let mut txs = Vec::new();

    for ntry in entries {
        let Some(amt_str) = extract_xml_tag(ntry, "Amt") else {
            continue;
        };
        let Some(mut amount) = parse_bank_amount(amt_str) else {
            continue;
        };
        let cdt_dbt = extract_xml_tag(ntry, "CdtDbtInd").unwrap_or("CRDT");
        if cdt_dbt == "DBIT" {
            amount = -amount.abs();
        } else {
            amount = amount.abs();
        }

        // Currency attribute Ccy="EUR"
        let currency = ntry
            .find("Ccy=\"")
            .and_then(|i| {
                let tail = &ntry[i + 5..];
                tail.find('"').map(|e| tail[..e].to_string())
            })
            .unwrap_or_else(|| "EUR".to_string());

        let booking_date = extract_xml_tag(ntry, "BookgDt")
            .and_then(|b| extract_xml_tag(b, "Dt").or_else(|| extract_xml_tag(b, "DtTm")))
            .and_then(parse_bank_date)
            .or_else(|| {
                extract_xml_tag(ntry, "ValDt")
                    .and_then(|b| extract_xml_tag(b, "Dt").or_else(|| extract_xml_tag(b, "DtTm")))
                    .and_then(parse_bank_date)
            });

        let Some(booking_date) = booking_date else {
            warnings.push("CAMT-Buchung ohne gültiges Buchungsdatum übersprungen.".to_string());
            continue;
        };

        let value_date = extract_xml_tag(ntry, "ValDt")
            .and_then(|b| extract_xml_tag(b, "Dt").or_else(|| extract_xml_tag(b, "DtTm")))
            .and_then(parse_bank_date);

        let tx_dtls = extract_xml_tag(ntry, "TxDtls").unwrap_or(ntry);
        let rltd_pties = extract_xml_tag(tx_dtls, "RltdPties").unwrap_or("");

        // For DBIT (outgoing), counterparty is Creditor (Cdtr); for CRDT (incoming), Debtor (Dbtr)
        let primary_party = if cdt_dbt == "DBIT" {
            extract_xml_tag(rltd_pties, "Cdtr").or_else(|| extract_xml_tag(rltd_pties, "Dbtr"))
        } else {
            extract_xml_tag(rltd_pties, "Dbtr").or_else(|| extract_xml_tag(rltd_pties, "Cdtr"))
        };
        let primary_acct = if cdt_dbt == "DBIT" {
            extract_xml_tag(rltd_pties, "CdtrAcct")
                .or_else(|| extract_xml_tag(rltd_pties, "DbtrAcct"))
        } else {
            extract_xml_tag(rltd_pties, "DbtrAcct")
                .or_else(|| extract_xml_tag(rltd_pties, "CdtrAcct"))
        };

        let counterparty = primary_party
            .and_then(|p| extract_xml_tag(p, "Nm"))
            .map(xml_unescape)
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "Unbekannt".to_string());

        let counterparty_iban = primary_acct
            .and_then(|a| extract_xml_tag(a, "IBAN"))
            .and_then(normalize_iban);

        let ustrd_parts: Vec<String> = extract_all_xml_blocks(tx_dtls, "Ustrd")
            .into_iter()
            .map(xml_unescape)
            .filter(|s| !s.is_empty())
            .collect();
        let purpose = ustrd_parts.join(" ");

        let booking_type = extract_xml_tag(ntry, "AddtlNtryInf")
            .or_else(|| extract_xml_tag(tx_dtls, "AddtlTxInf"))
            .map(xml_unescape)
            .filter(|s| !s.is_empty());

        let end_to_end_ref = extract_xml_tag(tx_dtls, "EndToEndId")
            .map(xml_unescape)
            .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("NOTPROVIDED"));

        txs.push(ParsedBankTx {
            booking_date,
            value_date,
            amount,
            currency,
            counterparty,
            counterparty_iban,
            purpose,
            booking_type,
            end_to_end_ref,
            balance_after: None,
            fingerprint: String::new(),
        });
    }

    assign_fingerprints(account_iban.as_deref(), &mut txs);

    Ok(ParsedBankFile {
        format_id: "camt_xml".to_string(),
        bank_label: "CAMT.052/053 (ISO 20022 XML)".to_string(),
        account_name,
        account_iban,
        latest_balance,
        latest_balance_date,
        transactions: txs,
        warnings,
    })
}

// ==================== CSV Parsers (ING-DiBa, Sparkasse, Generic) ====================

fn detect_delimiter(line: &str) -> char {
    let semi = line.matches(';').count();
    let tab = line.matches('\t').count();
    let comma = line.matches(',').count();
    if semi >= comma && semi >= tab && semi > 0 {
        ';'
    } else if tab >= comma && tab > 0 {
        '\t'
    } else if comma > 0 {
        ','
    } else {
        ';'
    }
}

fn find_col(headers: &[String], candidates: &[&str]) -> Option<usize> {
    for cand in candidates {
        if let Some(idx) = headers.iter().position(|h| h == cand) {
            return Some(idx);
        }
    }
    for cand in candidates {
        if let Some(idx) = headers.iter().position(|h| h.contains(cand)) {
            return Some(idx);
        }
    }
    None
}

fn parse_csv_bank_file(text: &str) -> Result<ParsedBankFile> {
    let lines: Vec<&str> = text.replace("\r\n", "\n").lines().map(str::to_string).collect::<Vec<_>>()
        .into_iter()
        .map(|_| "")
        .collect();
    let _ = lines;
    let owned_lines: Vec<String> = text
        .replace("\r\n", "\n")
        .replace('\r', "\n")
        .lines()
        .map(|l| l.to_string())
        .collect();

    let mut account_iban: Option<String> = None;
    let mut account_name: Option<String> = None;
    let mut header_balance: Option<f64> = None;
    let mut header_idx: Option<usize> = None;
    let mut delim = ';';
    let mut format_id = "generic_csv".to_string();
    let mut bank_label = "Bank-CSV".to_string();

    // Scan top lines for ING metadata + table header row
    for (idx, line) in owned_lines.iter().enumerate().take(40) {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let d = detect_delimiter(trimmed);
        let cols = parse_csv_line(trimmed, d);
        let norm_cols: Vec<String> = cols.iter().map(|c| normalize_header_token(c)).collect();

        // ING metadata lines before the actual table header
        if norm_cols.len() >= 2 && header_idx.is_none() {
            let k = norm_cols[0].as_str();
            if k == "iban" {
                if let Some(ib) = normalize_iban(&cols[1]) {
                    account_iban = Some(ib);
                }
            } else if k == "kontoname" || k == "konto" {
                let v = cols[1].trim();
                if !v.is_empty() {
                    account_name = Some(v.to_string());
                }
            } else if k == "saldo" {
                if let Some(b) = parse_bank_amount(&cols[1]) {
                    header_balance = Some(b);
                }
            }
        }

        // Detect ING-DiBa header: Buchung;Wertstellungsdatum;Auftraggeber/Empfänger;...;Betrag
        let has_booking = norm_cols.iter().any(|c| {
            c == "buchung"
                || c == "buchungstag"
                || c == "buchungsdatum"
                || c == "datum"
                || c == "date"
        });
        let has_amount = norm_cols
            .iter()
            .any(|c| c == "betrag" || c.starts_with("betrag ") || c == "amount" || c == "umsatz");

        if has_booking && has_amount && norm_cols.len() >= 4 {
            header_idx = Some(idx);
            delim = d;

            if norm_cols.iter().any(|c| c == "auftragskonto")
                || norm_cols
                    .iter()
                    .any(|c| c.contains("beguenstigter/zahlungspflichtiger"))
            {
                format_id = "sparkasse_csv".to_string();
                bank_label = "Sparkasse (CSV-CAMT)".to_string();
            } else if norm_cols.iter().any(|c| c == "buchung")
                && norm_cols.iter().any(|c| c == "wertstellungsdatum")
                && norm_cols
                    .iter()
                    .any(|c| c.contains("auftraggeber/empfaenger"))
            {
                format_id = "ing_csv".to_string();
                bank_label = "ING-DiBa (CSV)".to_string();
            } else {
                format_id = "generic_csv".to_string();
                bank_label = "Bank-CSV (automatisch erkannt)".to_string();
            }
            break;
        }
    }

    let Some(h_idx) = header_idx else {
        return Err(CoreError::InvalidInput(
            "Konnte keine gültige Bank-CSV-Kopfzeile erkennen (erwartet z. B. ING-DiBa CSV, Sparkasse CSV-CAMT oder CAMT.052/053 XML).".to_string(),
        ));
    };

    let header_raw = parse_csv_line(&owned_lines[h_idx], delim);
    let headers: Vec<String> = header_raw
        .iter()
        .map(|h| normalize_header_token(h))
        .collect();

    let col_account_iban = find_col(&headers, &["auftragskonto", "kontonummer auftraggeber"]);
    let col_booking_date = find_col(
        &headers,
        &["buchungstag", "buchung", "buchungsdatum", "datum", "date"],
    );
    let col_value_date = find_col(
        &headers,
        &["valutadatum", "wertstellungsdatum", "wertstellung", "valuta"],
    );
    let col_counterparty = find_col(
        &headers,
        &[
            "beguenstigter/zahlungspflichtiger",
            "auftraggeber/empfaenger",
            "empfaenger/auftraggeber",
            "name zahlungsbeteiligter",
            "empfaenger",
            "auftraggeber",
            "gegenpartei",
            "name",
        ],
    );
    let col_counterparty_iban = find_col(
        &headers,
        &[
            "kontonummer/iban",
            "iban zahlungsbeteiligter",
            "iban gegenkonto",
            "iban",
        ],
    );
    let col_booking_type = find_col(&headers, &["buchungstext", "buchungsart", "umsatzart", "typ"]);
    let col_purpose = find_col(
        &headers,
        &["verwendungszweck", "purpose", "beschreibung", "text"],
    );
    let col_amount = find_col(&headers, &["betrag", "umsatz", "amount"]);
    let col_balance = find_col(&headers, &["saldo", "kontostand", "balance"]);
    let col_e2e = find_col(
        &headers,
        &[
            "kundenreferenz (end-to-end)",
            "kundenreferenz",
            "end-to-end",
            "mandatsreferenz",
        ],
    );
    let col_info = find_col(&headers, &["info", "status"]);

    // Currency column: in ING CSV there are TWO "Währung" columns (one after Saldo, one after Betrag).
    // Prefer the one right after Betrag if available!
    let col_currency = col_amount
        .and_then(|ai| {
            headers
                .get(ai + 1)
                .filter(|h| *h == "waehrung" || *h == "currency")
                .map(|_| ai + 1)
        })
        .or_else(|| find_col(&headers, &["waehrung", "currency"]));

    let Some(col_booking_date) = col_booking_date else {
        return Err(CoreError::InvalidInput(
            "Spalte für Buchungsdatum fehlt in der CSV-Datei.".to_string(),
        ));
    };
    let Some(col_amount) = col_amount else {
        return Err(CoreError::InvalidInput(
            "Spalte für Betrag fehlt in der CSV-Datei.".to_string(),
        ));
    };

    let mut txs = Vec::new();
    let mut warnings = Vec::new();
    let mut latest_balance: Option<f64> = header_balance;
    let mut latest_balance_date: Option<String> = None;

    for (line_no, line) in owned_lines.iter().enumerate().skip(h_idx + 1) {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let cols = parse_csv_line(trimmed, delim);
        if cols.len() < 3 {
            continue;
        }
        let get = |idx: Option<usize>| -> &str {
            idx.and_then(|i| cols.get(i))
                .map(String::as_str)
                .unwrap_or("")
                .trim()
        };

        // Sparkasse sometimes marks pending/unbooked rows in "Info"
        let info_str = get(col_info).to_lowercase();
        if info_str.contains("vorgemerkt") {
            warnings.push(format!(
                "Zeile {}: Vorgemerkter Umsatz übersprungen (noch nicht endgültig gebucht).",
                line_no + 1
            ));
            continue;
        }

        if account_iban.is_none() {
            if let Some(ib) = normalize_iban(get(col_account_iban)) {
                account_iban = Some(ib);
            }
        }

        let Some(booking_date) = parse_bank_date(get(Some(col_booking_date))) else {
            continue;
        };
        let Some(amount) = parse_bank_amount(get(Some(col_amount))) else {
            warnings.push(format!(
                "Zeile {}: Ungültiger Betrag „{}“ übersprungen.",
                line_no + 1,
                get(Some(col_amount))
            ));
            continue;
        };

        let value_date = parse_bank_date(get(col_value_date));
        let currency_raw = get(col_currency);
        let currency = if currency_raw.is_empty() {
            "EUR".to_string()
        } else {
            currency_raw.to_uppercase()
        };

        let counterparty_raw = get(col_counterparty);
        let booking_type_raw = get(col_booking_type);
        let purpose = get(col_purpose).to_string();

        let counterparty = if !counterparty_raw.is_empty() {
            counterparty_raw.to_string()
        } else if !booking_type_raw.is_empty() {
            booking_type_raw.to_string()
        } else {
            "Unbekannt".to_string()
        };

        let counterparty_iban = normalize_iban(get(col_counterparty_iban));
        let booking_type = if booking_type_raw.is_empty() {
            None
        } else {
            Some(booking_type_raw.to_string())
        };
        let end_to_end_ref = {
            let e = get(col_e2e);
            if e.is_empty() || e.eq_ignore_ascii_case("NOTPROVIDED") {
                None
            } else {
                Some(e.to_string())
            }
        };
        let balance_after = parse_bank_amount(get(col_balance));

        // Track newest balance by booking_date
        if let Some(bal) = balance_after {
            let should_update = match latest_balance_date.as_deref() {
                None => true,
                Some(prev_dt) => booking_date.as_str() > prev_dt,
            };
            if should_update {
                latest_balance = Some(bal);
                latest_balance_date = Some(booking_date.clone());
            }
        }

        txs.push(ParsedBankTx {
            booking_date,
            value_date,
            amount,
            currency,
            counterparty,
            counterparty_iban,
            purpose,
            booking_type,
            end_to_end_ref,
            balance_after,
            fingerprint: String::new(),
        });
    }

    if txs.is_empty() {
        return Err(CoreError::InvalidInput(
            "Die Datei enthält keine importierbaren Buchungen.".to_string(),
        ));
    }

    if latest_balance_date.is_none() {
        latest_balance_date = txs.iter().map(|t| t.booking_date.clone()).max();
    }

    if account_name.is_none() {
        account_name = Some(match format_id.as_str() {
            "ing_csv" => "ING Girokonto".to_string(),
            "sparkasse_csv" => "Sparkasse Girokonto".to_string(),
            _ => "Girokonto".to_string(),
        });
    }

    assign_fingerprints(account_iban.as_deref(), &mut txs);

    Ok(ParsedBankFile {
        format_id,
        bank_label,
        account_name,
        account_iban,
        latest_balance,
        latest_balance_date,
        transactions: txs,
        warnings,
    })
}

fn parse_bank_bytes(filename: &str, bytes: &[u8]) -> Result<ParsedBankFile> {
    if bytes.is_empty() {
        return Err(CoreError::InvalidInput("Die Datei ist leer.".to_string()));
    }
    let text = decode_bank_bytes(bytes);
    let trimmed = text.trim_start();
    let lower_name = filename.to_lowercase();

    if lower_name.ends_with(".xml")
        || trimmed.starts_with("<?xml")
        || trimmed.contains("<BkToCstmrStmt")
        || trimmed.contains("<BkToCstmrAcctRpt")
        || trimmed.contains("<Ntry>")
    {
        return parse_camt_xml(&text);
    }

    parse_csv_bank_file(&text)
}

fn find_existing_fingerprints(db: &SeshatDb, txs: &[ParsedBankTx]) -> HashSet<String> {
    if txs.is_empty() {
        return HashSet::new();
    }
    let mut known = db
        .list_import_mapping_keys(SOURCE_NAME)
        .unwrap_or_default();

    let transfer_type_id = db.list_type_badges().ok().and_then(|types| {
        types
            .into_iter()
            .find(|t| {
                t.title.eq_ignore_ascii_case("Überweisung")
                    || t.title.eq_ignore_ascii_case("Buchung")
                    || t.title.eq_ignore_ascii_case("Transaktion")
            })
            .map(|t| t.id)
    });
    let import_pred_id = db.list_predicates().ok().and_then(|preds| {
        preds
            .into_iter()
            .find(|p| p.slug == "import-id" || p.title.eq_ignore_ascii_case("Import-ID"))
            .map(|p| p.id)
    });

    if let (Some(tid), Some(pid)) = (&transfer_type_id, &import_pred_id) {
        if let Ok(fact_vals) = db.list_text_fact_values_for_predicate(tid, pid) {
            known.extend(fact_vals);
        }
    }

    txs.iter()
        .filter(|tx| known.contains(&tx.fingerprint))
        .map(|tx| tx.fingerprint.clone())
        .collect()
}

pub fn preview_bank_bytes(db: &SeshatDb, filename: &str, bytes: &[u8]) -> Result<BankImportPreview> {
    let parsed = parse_bank_bytes(filename, bytes)?;
    let existing = find_existing_fingerprints(db, &parsed.transactions);

    let mut new_count = 0usize;
    let mut duplicate_count = 0usize;
    let mut income_sum = 0.0f64;
    let mut expense_sum = 0.0f64;
    let mut date_from: Option<String> = None;
    let mut date_to: Option<String> = None;

    for tx in &parsed.transactions {
        if existing.contains(&tx.fingerprint) {
            duplicate_count += 1;
        } else {
            new_count += 1;
        }
        if tx.amount >= 0.0 {
            income_sum += tx.amount;
        } else {
            expense_sum += tx.amount;
        }
        if date_from.as_deref().is_none_or(|d| tx.booking_date.as_str() < d) {
            date_from = Some(tx.booking_date.clone());
        }
        if date_to.as_deref().is_none_or(|d| tx.booking_date.as_str() > d) {
            date_to = Some(tx.booking_date.clone());
        }
    }

    let sample: Vec<BankTransactionPreview> = parsed
        .transactions
        .iter()
        .take(25)
        .map(|tx| BankTransactionPreview {
            booking_date: tx.booking_date.clone(),
            value_date: tx.value_date.clone(),
            amount: tx.amount,
            currency: tx.currency.clone(),
            counterparty: tx.counterparty.clone(),
            counterparty_iban: tx.counterparty_iban.clone(),
            purpose: tx.purpose.clone(),
            booking_type: tx.booking_type.clone(),
            category: suggest_category(
                &tx.counterparty,
                &tx.purpose,
                tx.booking_type.as_deref(),
                tx.amount,
            ),
            balance_after: tx.balance_after,
            already_imported: existing.contains(&tx.fingerprint),
            fingerprint: tx.fingerprint.clone(),
        })
        .collect();

    Ok(BankImportPreview {
        filename: filename.to_string(),
        detected_format: parsed.format_id,
        detected_bank_label: parsed.bank_label,
        account_name: parsed.account_name,
        account_iban: parsed.account_iban,
        latest_balance: parsed.latest_balance,
        latest_balance_date: parsed.latest_balance_date,
        total_count: parsed.transactions.len(),
        new_count,
        duplicate_count,
        date_from,
        date_to,
        income_sum: (income_sum * 100.0).round() / 100.0,
        expense_sum: (expense_sum * 100.0).round() / 100.0,
        sample,
        warnings: parsed.warnings,
    })
}

struct BankSchema {
    type_account_id: String,
    type_transfer_id: String,
    pred_sensitive_id: String,
    // Account predicates
    pred_balance_id: String,
    pred_account_iban_id: String,
    pred_bank_id: String,
    // Transfer predicates
    pred_amount_id: String,
    pred_booking_date_id: String,
    pred_value_date_id: String,
    pred_counterparty_id: String,
    pred_counterparty_iban_id: String,
    pred_purpose_id: String,
    pred_booking_type_id: String,
    pred_category_id: String,
    pred_account_ref_id: String,
    pred_import_id: String,
}

fn ensure_type(
    db: &SeshatDb,
    title: &str,
    aliases: &[&str],
    icon: &str,
    color: &str,
    description: &str,
) -> Result<String> {
    let types = db.list_type_badges()?;
    if let Some(found) = types.iter().find(|t| {
        t.title.eq_ignore_ascii_case(title)
            || aliases.iter().any(|a| t.title.eq_ignore_ascii_case(a))
    }) {
        return Ok(found.id.clone());
    }
    let created = db.create_entity(CreateEntityInput {
        kind: EntityKind::Type,
        title: title.to_string(),
        icon: Some(icon.to_string()),
        color: Some(color.to_string()),
        type_ids: None,
        doc_json: Some(json!({
            "type": "doc",
            "content": [{
                "type": "paragraph",
                "content": [{ "type": "text", "text": description }]
            }]
        })),
    })?;
    Ok(created.id)
}

#[allow(clippy::too_many_arguments)]
fn ensure_predicate(
    db: &SeshatDb,
    title: &str,
    slug: &str,
    icon: &str,
    color: &str,
    value_type: ValueType,
    temporal_mode: TemporalMode,
    unit: Option<&str>,
    default_type_id: &str,
    target_type_id: Option<&str>,
) -> Result<PredicateDef> {
    let preds = db.list_predicates()?;
    if let Some(found) = preds
        .into_iter()
        .find(|p| p.slug.eq_ignore_ascii_case(slug) || p.title.eq_ignore_ascii_case(title))
    {
        db.ensure_predicate_default_type(&found.id, default_type_id)?;
        return db.get_predicate(&found.id);
    }

    db.create_predicate(CreatePredicateInput {
        title: title.to_string(),
        slug: Some(slug.to_string()),
        icon: Some(icon.to_string()),
        color: Some(color.to_string()),
        value_type,
        temporal_mode,
        unit: unit.map(str::to_string),
        default_for_type_id: Some(default_type_id.to_string()),
        default_for_type_ids: Some(vec![default_type_id.to_string()]),
        target_type_id: target_type_id.map(str::to_string),
        target_type_ids: None,
        formula: None,
        inverse_label: None,
        cardinality: None,
        show_as_tab: None,
        hide_when_empty: None,
        options: None,
    })
}

fn ensure_bank_schema(db: &SeshatDb) -> Result<BankSchema> {
    let pred_sensitive = db.ensure_sensitive_data_predicate()?;

    let type_account_id = ensure_type(
        db,
        "Konto",
        &["Bankkonto", "Girokonto", "Account"],
        "🏦",
        "#6366f1",
        "Bank- oder Girokonto mit Kontostands-Zeitreihe und verknüpften Überweisungen.",
    )?;
    let type_transfer_id = ensure_type(
        db,
        "Überweisung",
        &["Buchung", "Transaktion", "Bank Transfer"],
        "💸",
        "#0ea5e9",
        "Importierte oder manuell erfasste Bankbuchung / Überweisung (standardmäßig als Sensible Daten markiert).",
    )?;

    // Attach built-in "Sensible Daten" property to both Konto & Überweisung
    db.ensure_predicate_default_type(&pred_sensitive.id, &type_account_id)?;
    db.ensure_predicate_default_type(&pred_sensitive.id, &type_transfer_id)?;

    // Account predicates
    let pred_balance = ensure_predicate(
        db,
        "Kontostand",
        "kontostand",
        "💰",
        "#10b981",
        ValueType::Number,
        TemporalMode::Timeseries,
        Some("€"),
        &type_account_id,
        None,
    )?;
    let pred_account_iban = ensure_predicate(
        db,
        "IBAN",
        "iban",
        "🏦",
        "#64748b",
        ValueType::Text,
        TemporalMode::Fixed,
        None,
        &type_account_id,
        None,
    )?;
    let pred_bank = ensure_predicate(
        db,
        "Bank",
        "bank",
        "🏛️",
        "#6366f1",
        ValueType::Text,
        TemporalMode::Fixed,
        None,
        &type_account_id,
        None,
    )?;

    // Transfer predicates
    let pred_amount = ensure_predicate(
        db,
        "Betrag",
        "betrag",
        "💶",
        "#0ea5e9",
        ValueType::Number,
        TemporalMode::Fixed,
        Some("€"),
        &type_transfer_id,
        None,
    )?;
    let pred_booking_date = ensure_predicate(
        db,
        "Buchungsdatum",
        "buchungsdatum",
        "📅",
        "#3b82f6",
        ValueType::Date,
        TemporalMode::Fixed,
        None,
        &type_transfer_id,
        None,
    )?;
    let pred_value_date = ensure_predicate(
        db,
        "Wertstellung",
        "wertstellung",
        "📆",
        "#64748b",
        ValueType::Date,
        TemporalMode::Fixed,
        None,
        &type_transfer_id,
        None,
    )?;
    let pred_counterparty = ensure_predicate(
        db,
        "Gegenpartei",
        "gegenpartei",
        "👤",
        "#8b5cf6",
        ValueType::Text,
        TemporalMode::Fixed,
        None,
        &type_transfer_id,
        None,
    )?;
    let pred_counterparty_iban = ensure_predicate(
        db,
        "Gegenkonto IBAN",
        "gegenkonto-iban",
        "💳",
        "#64748b",
        ValueType::Text,
        TemporalMode::Fixed,
        None,
        &type_transfer_id,
        None,
    )?;
    let pred_purpose = ensure_predicate(
        db,
        "Verwendungszweck",
        "verwendungszweck",
        "📝",
        "#64748b",
        ValueType::Text,
        TemporalMode::Fixed,
        None,
        &type_transfer_id,
        None,
    )?;
    let pred_booking_type = ensure_predicate(
        db,
        "Buchungsart",
        "buchungsart",
        "🏷️",
        "#f59e0b",
        ValueType::Text,
        TemporalMode::Fixed,
        None,
        &type_transfer_id,
        None,
    )?;
    let pred_category = ensure_predicate(
        db,
        "Kategorie",
        "kategorie",
        "📂",
        "#10b981",
        ValueType::Text,
        TemporalMode::Snapshot,
        None,
        &type_transfer_id,
        None,
    )?;
    let pred_account_ref = ensure_predicate(
        db,
        "Konto",
        "konto",
        "🏦",
        "#6366f1",
        ValueType::EntityRef,
        TemporalMode::Fixed,
        None,
        &type_transfer_id,
        Some(&type_account_id),
    )?;
    let pred_import = ensure_predicate(
        db,
        "Import-ID",
        "import-id",
        "🔑",
        "#94a3b8",
        ValueType::Text,
        TemporalMode::Fixed,
        None,
        &type_transfer_id,
        None,
    )?;

    Ok(BankSchema {
        type_account_id,
        type_transfer_id,
        pred_sensitive_id: pred_sensitive.id,
        pred_balance_id: pred_balance.id,
        pred_account_iban_id: pred_account_iban.id,
        pred_bank_id: pred_bank.id,
        pred_amount_id: pred_amount.id,
        pred_booking_date_id: pred_booking_date.id,
        pred_value_date_id: pred_value_date.id,
        pred_counterparty_id: pred_counterparty.id,
        pred_counterparty_iban_id: pred_counterparty_iban.id,
        pred_purpose_id: pred_purpose.id,
        pred_booking_type_id: pred_booking_type.id,
        pred_category_id: pred_category.id,
        pred_account_ref_id: pred_account_ref.id,
        pred_import_id: pred_import.id,
    })
}

fn format_eur(amount: f64, currency: &str) -> String {
    let sign = if amount < 0.0 { "-" } else { "+" };
    let abs = amount.abs();
    let formatted = format!("{abs:.2}").replace('.', ",");
    let sym = if currency == "EUR" { "€" } else { currency };
    format!("{sign}{formatted} {sym}")
}

fn build_transfer_doc(tx: &ParsedBankTx, category: Option<&str>) -> serde_json::Value {
    let mut lines = vec![
        format!("Betrag: {}", format_eur(tx.amount, &tx.currency)),
        format!("Buchungsdatum: {}", tx.booking_date),
    ];
    if let Some(ref vd) = tx.value_date {
        if vd != &tx.booking_date {
            lines.push(format!("Wertstellung: {vd}"));
        }
    }
    lines.push(format!("Gegenpartei: {}", tx.counterparty));
    if let Some(ref ib) = tx.counterparty_iban {
        lines.push(format!("Gegenkonto IBAN: {ib}"));
    }
    if let Some(ref bt) = tx.booking_type {
        lines.push(format!("Buchungsart: {bt}"));
    }
    if let Some(cat) = category {
        lines.push(format!("Kategorie: {cat}"));
    }
    if !tx.purpose.is_empty() {
        lines.push(format!("Verwendungszweck: {}", tx.purpose));
    }

    let items: Vec<serde_json::Value> = lines
        .into_iter()
        .map(|line| {
            json!({
                "type": "listItem",
                "content": [{
                    "type": "paragraph",
                    "content": [{ "type": "text", "text": line }]
                }]
            })
        })
        .collect();

    json!({
        "type": "doc",
        "content": [{
            "type": "bulletList",
            "content": items
        }]
    })
}

pub fn import_bank_bytes(db: &SeshatDb, input: BankImportInput) -> Result<BankImportResult> {
    import_bank_bytes_with_progress(db, input, |_| {})
}

pub fn import_bank_bytes_with_progress<F>(
    db: &SeshatDb,
    input: BankImportInput,
    mut on_progress: F,
) -> Result<BankImportResult>
where
    F: FnMut(BankImportProgress),
{
    let bytes = crate::util::base64_decode(&input.data_base64)
        .map_err(|e| CoreError::InvalidInput(format!("Ungültige Base64-Dateidaten: {e}")))?;
    let parsed = parse_bank_bytes(&input.filename, &bytes)?;
    let total = parsed.transactions.len();
    on_progress(BankImportProgress {
        phase: "preparing".to_string(),
        processed: 0,
        total,
        created: 0,
        skipped: 0,
    });

    db.with_transaction(|db| import_bank_parsed_in_tx(db, parsed, &input, &mut on_progress))
}

fn import_bank_parsed_in_tx<F>(
    db: &SeshatDb,
    parsed: ParsedBankFile,
    input: &BankImportInput,
    on_progress: &mut F,
) -> Result<BankImportResult>
where
    F: FnMut(BankImportProgress),
{
    let schema = ensure_bank_schema(db)?;

    let account_iban = input
        .account_iban_override
        .as_deref()
        .and_then(normalize_iban)
        .or_else(|| parsed.account_iban.clone());

    let account_title = input
        .account_name_override
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .or_else(|| parsed.account_name.clone())
        .unwrap_or_else(|| "Girokonto".to_string());

    // Find or create the Konto entity
    let existing_account_id = if let Some(ref ib) = account_iban {
        db.find_entity_id_by_text_fact(&schema.type_account_id, &schema.pred_account_iban_id, ib)?
    } else {
        None
    }
    .or_else(|| {
        db.workspace_overview().ok().and_then(|ov| {
            ov.entities
                .into_iter()
                .find(|e| {
                    e.title.eq_ignore_ascii_case(&account_title)
                        && e.types.iter().any(|t| t.id == schema.type_account_id)
                })
                .map(|e| e.id)
        })
    });

    let (account_id, account_entity_title) = if let Some(aid) = existing_account_id {
        let ent = db.get_entity(&aid)?;
        (aid, ent.title)
    } else {
        let created = db.create_entity(CreateEntityInput {
            kind: EntityKind::Object,
            title: account_title.clone(),
            icon: Some("🏦".to_string()),
            color: Some("#6366f1".to_string()),
            type_ids: Some(vec![schema.type_account_id.clone()]),
            doc_json: None,
        })?;
        if let Some(ref ib) = account_iban {
            let _ = db.record_fact(RecordFactInput {
                subject_id: created.id.clone(),
                predicate_id: schema.pred_account_iban_id.clone(),
                value_number: None,
                value_text: Some(ib.clone()),
                value_bool: None,
                value_entity_id: None,
                observed_at: None,
                note: None,
                meta_json: None,
                supersedes_fact_id: None,
            });
        }
        let _ = db.record_fact(RecordFactInput {
            subject_id: created.id.clone(),
            predicate_id: schema.pred_bank_id.clone(),
            value_number: None,
            value_text: Some(parsed.bank_label.clone()),
            value_bool: None,
            value_entity_id: None,
            observed_at: None,
            note: None,
            meta_json: None,
            supersedes_fact_id: None,
        });
        (created.id, created.title)
    };

    if input.mark_sensitive {
        let _ = db.record_fact(RecordFactInput {
            subject_id: account_id.clone(),
            predicate_id: schema.pred_sensitive_id.clone(),
            value_number: None,
            value_text: None,
            value_bool: Some(true),
            value_entity_id: None,
            observed_at: None,
            note: None,
            meta_json: None,
            supersedes_fact_id: None,
        });
    }

    // Record latest balance on Konto timeseries if available
    let mut balance_recorded = false;
    if input.update_account_balance {
        if let Some(bal) = parsed.latest_balance {
            let obs = parsed
                .latest_balance_date
                .as_deref()
                .map(|d| format!("{d}T12:00:00Z"));
            let _ = db.record_fact(RecordFactInput {
                subject_id: account_id.clone(),
                predicate_id: schema.pred_balance_id.clone(),
                value_number: Some(bal),
                value_text: None,
                value_bool: None,
                value_entity_id: None,
                observed_at: obs,
                note: Some(format!("Import: {}", input.filename)),
                meta_json: None,
                supersedes_fact_id: None,
            })?;
            balance_recorded = true;
        }
    }

    let existing_fps = if input.skip_existing {
        find_existing_fingerprints(db, &parsed.transactions)
    } else {
        HashSet::new()
    };

    let mut created_count = 0usize;
    let mut skipped_count = 0usize;
    let total_txs = parsed.transactions.len();
    let emit_step = if total_txs <= 40 { 1 } else { 15 };

    for (idx, tx) in parsed.transactions.iter().enumerate() {
        if input.skip_existing && existing_fps.contains(&tx.fingerprint) {
            skipped_count += 1;
            let processed = idx + 1;
            if processed % emit_step == 0 || processed == total_txs {
                on_progress(BankImportProgress {
                    phase: "importing".to_string(),
                    processed,
                    total: total_txs,
                    created: created_count,
                    skipped: skipped_count,
                });
            }
            continue;
        }

        let category = if input.auto_categorize {
            suggest_category(
                &tx.counterparty,
                &tx.purpose,
                tx.booking_type.as_deref(),
                tx.amount,
            )
        } else {
            None
        };

        let short_cp: String = tx.counterparty.chars().take(48).collect();
        let title = format!(
            "{} · {} ({})",
            tx.booking_date,
            short_cp.trim(),
            format_eur(tx.amount, &tx.currency)
        );
        let icon = if tx.amount >= 0.0 { "💚" } else { "💸" };
        let obs = format!("{}T12:00:00Z", tx.booking_date);

        let ent = db.create_entity(CreateEntityInput {
            kind: EntityKind::Object,
            title,
            icon: Some(icon.to_string()),
            color: Some(if tx.amount >= 0.0 {
                "#10b981".to_string()
            } else {
                "#0ea5e9".to_string()
            }),
            type_ids: Some(vec![schema.type_transfer_id.clone()]),
            doc_json: Some(build_transfer_doc(tx, category.as_deref())),
        })?;

        // 1. Mark sensitive FIRST (fail-safe: even if anything below fails, it's already protected!)
        if input.mark_sensitive {
            db.record_fact(RecordFactInput {
                subject_id: ent.id.clone(),
                predicate_id: schema.pred_sensitive_id.clone(),
                value_number: None,
                value_text: None,
                value_bool: Some(true),
                value_entity_id: None,
                observed_at: Some(obs.clone()),
                note: None,
                meta_json: None,
                supersedes_fact_id: None,
            })?;
        }

        // 2. Structured bank facts
        db.record_fact(RecordFactInput {
            subject_id: ent.id.clone(),
            predicate_id: schema.pred_amount_id.clone(),
            value_number: Some(tx.amount),
            value_text: None,
            value_bool: None,
            value_entity_id: None,
            observed_at: Some(obs.clone()),
            note: None,
            meta_json: None,
            supersedes_fact_id: None,
        })?;

        db.record_fact(RecordFactInput {
            subject_id: ent.id.clone(),
            predicate_id: schema.pred_booking_date_id.clone(),
            value_number: None,
            value_text: Some(tx.booking_date.clone()),
            value_bool: None,
            value_entity_id: None,
            observed_at: Some(obs.clone()),
            note: None,
            meta_json: None,
            supersedes_fact_id: None,
        })?;

        if let Some(ref vd) = tx.value_date {
            db.record_fact(RecordFactInput {
                subject_id: ent.id.clone(),
                predicate_id: schema.pred_value_date_id.clone(),
                value_number: None,
                value_text: Some(vd.clone()),
                value_bool: None,
                value_entity_id: None,
                observed_at: Some(obs.clone()),
                note: None,
                meta_json: None,
                supersedes_fact_id: None,
            })?;
        }

        db.record_fact(RecordFactInput {
            subject_id: ent.id.clone(),
            predicate_id: schema.pred_counterparty_id.clone(),
            value_number: None,
            value_text: Some(tx.counterparty.clone()),
            value_bool: None,
            value_entity_id: None,
            observed_at: Some(obs.clone()),
            note: None,
            meta_json: None,
            supersedes_fact_id: None,
        })?;

        if let Some(ref cp_iban) = tx.counterparty_iban {
            db.record_fact(RecordFactInput {
                subject_id: ent.id.clone(),
                predicate_id: schema.pred_counterparty_iban_id.clone(),
                value_number: None,
                value_text: Some(cp_iban.clone()),
                value_bool: None,
                value_entity_id: None,
                observed_at: Some(obs.clone()),
                note: None,
                meta_json: None,
                supersedes_fact_id: None,
            })?;
        }

        if !tx.purpose.is_empty() {
            db.record_fact(RecordFactInput {
                subject_id: ent.id.clone(),
                predicate_id: schema.pred_purpose_id.clone(),
                value_number: None,
                value_text: Some(tx.purpose.clone()),
                value_bool: None,
                value_entity_id: None,
                observed_at: Some(obs.clone()),
                note: None,
                meta_json: None,
                supersedes_fact_id: None,
            })?;
        }

        if let Some(ref bt) = tx.booking_type {
            db.record_fact(RecordFactInput {
                subject_id: ent.id.clone(),
                predicate_id: schema.pred_booking_type_id.clone(),
                value_number: None,
                value_text: Some(bt.clone()),
                value_bool: None,
                value_entity_id: None,
                observed_at: Some(obs.clone()),
                note: None,
                meta_json: None,
                supersedes_fact_id: None,
            })?;
        }

        if let Some(ref cat) = category {
            db.record_fact(RecordFactInput {
                subject_id: ent.id.clone(),
                predicate_id: schema.pred_category_id.clone(),
                value_number: None,
                value_text: Some(cat.clone()),
                value_bool: None,
                value_entity_id: None,
                observed_at: Some(obs.clone()),
                note: None,
                meta_json: None,
                supersedes_fact_id: None,
            })?;
        }

        db.record_fact(RecordFactInput {
            subject_id: ent.id.clone(),
            predicate_id: schema.pred_account_ref_id.clone(),
            value_number: None,
            value_text: None,
            value_bool: None,
            value_entity_id: Some(account_id.clone()),
            observed_at: Some(obs.clone()),
            note: None,
            meta_json: None,
            supersedes_fact_id: None,
        })?;

        db.record_fact(RecordFactInput {
            subject_id: ent.id.clone(),
            predicate_id: schema.pred_import_id.clone(),
            value_number: None,
            value_text: Some(tx.fingerprint.clone()),
            value_bool: None,
            value_entity_id: None,
            observed_at: Some(obs),
            note: None,
            meta_json: None,
            supersedes_fact_id: None,
        })?;

        db.set_import_mapping(SOURCE_NAME, &tx.fingerprint, &ent.id)?;
        created_count += 1;

        let processed = idx + 1;
        if processed % emit_step == 0 || processed == total_txs {
            on_progress(BankImportProgress {
                phase: "importing".to_string(),
                processed,
                total: total_txs,
                created: created_count,
                skipped: skipped_count,
            });
        }
    }

    on_progress(BankImportProgress {
        phase: "committing".to_string(),
        processed: total_txs,
        total: total_txs,
        created: created_count,
        skipped: skipped_count,
    });

    let _ = SENSITIVE_DATA_PREDICATE_ID; // keep import explicit

    Ok(BankImportResult {
        detected_format: parsed.format_id,
        detected_bank_label: parsed.bank_label,
        account_entity_id: Some(account_id),
        account_entity_title: Some(account_entity_title),
        transactions_created: created_count,
        transactions_skipped: skipped_count,
        balance_recorded,
        warnings: parsed.warnings,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::util::base64_encode;

    #[test]
    fn ing_csv_preview_import_idempotent_and_sensitive() {
        let db = SeshatDb::open_in_memory().unwrap();
        let csv = concat!(
            "Umsatzanzeige;Datei erstellt am: 27.12.2026 09:00\n",
            "IBAN;DE89 3704 0044 0532 0130 00\n",
            "Kontoname;Girokonto\n",
            "Saldo;2.450,75;EUR\n",
            "\n",
            "Buchung;Wertstellungsdatum;Auftraggeber/Empfänger;Buchungstext;Verwendungszweck;Saldo;Währung;Betrag;Währung\n",
            "24.12.2026;24.12.2026;REWE Markt GmbH;Lastschrift;Einkauf Weihnachten;2.450,75;EUR;-84,50;EUR\n",
            "20.12.2026;20.12.2026;Musterfirma GmbH;Gehalt/Rente;Gehalt Dezember 2026;2.535,25;EUR;3.200,00;EUR\n"
        );

        let pv = preview_bank_bytes(&db, "ing_umsatz.csv", csv.as_bytes()).unwrap();
        assert_eq!(pv.detected_format, "ing_csv");
        assert_eq!(pv.total_count, 2);
        assert_eq!(pv.new_count, 2);
        assert_eq!(pv.duplicate_count, 0);
        assert_eq!(pv.account_iban.as_deref(), Some("DE89370400440532013000"));
        assert!((pv.income_sum - 3200.0).abs() < 0.01);
        assert!((pv.expense_sum + 84.50).abs() < 0.01);

        let res = import_bank_bytes(
            &db,
            BankImportInput {
                filename: "ing_umsatz.csv".into(),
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
        assert_eq!(res.transactions_created, 2);
        assert_eq!(res.transactions_skipped, 0);
        assert!(res.balance_recorded);

        // Sensitive set must include the account and both transfers
        let sensitive = db.sensitive_entity_ids().unwrap();
        assert!(sensitive.len() >= 3);

        // Second import must skip both as duplicates
        let res2 = import_bank_bytes(
            &db,
            BankImportInput {
                filename: "ing_umsatz.csv".into(),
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
        assert_eq!(res2.transactions_created, 0);
        assert_eq!(res2.transactions_skipped, 2);
    }

    #[test]
    fn sparkasse_csv_camt_and_cp1252_umlauts() {
        let db = SeshatDb::open_in_memory().unwrap();
        // Windows-1252 encoded "Bäckerei Müller" (ä=0xE4, ü=0xFC)
        let mut raw = Vec::new();
        raw.extend_from_slice(
            b"\"Auftragskonto\";\"Buchungstag\";\"Valutadatum\";\"Buchungstext\";\"Verwendungszweck\";\"Beguenstigter/Zahlungspflichtiger\";\"Kontonummer/IBAN\";\"BIC (SWIFT-Code)\";\"Betrag\";\"Waehrung\";\"Info\"\n",
        );
        raw.extend_from_slice(
            b"\"DE02500105170137075030\";\"23.12.26\";\"23.12.26\";\"FOLGELASTSCHRIFT\";\"Br\xf6tchen\";\"B\xe4ckerei M\xfcller\";\"DE11500105175407324931\";\"INGDDEFFXXX\";\"-12,40\";\"EUR\";\"Umsatz gebucht\"\n",
        );

        let pv = preview_bank_bytes(&db, "sparkasse.csv", &raw).unwrap();
        assert_eq!(pv.detected_format, "sparkasse_csv");
        assert_eq!(pv.total_count, 1);
        assert_eq!(pv.sample[0].booking_date, "2026-12-23");
        assert_eq!(pv.sample[0].counterparty, "Bäckerei Müller");
        assert_eq!(pv.sample[0].purpose, "Brötchen");
        assert!((pv.sample[0].amount + 12.40).abs() < 0.001);
        assert_eq!(
            pv.sample[0].category.as_deref(),
            Some("Lebensmittel & Drogerie")
        );
    }

    #[test]
    fn camt053_xml_parses_debit_and_credit() {
        let db = SeshatDb::open_in_memory().unwrap();
        let xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.02">
  <BkToCstmrStmt>
    <Stmt>
      <Acct><Id><IBAN>DE02500105170137075030</IBAN></Id><Nm>Sparkasse Giro</Nm></Acct>
      <Bal><Tp><CdOrPrtry><Cd>CLBD</Cd></CdOrPrtry></Tp><Amt Ccy="EUR">1540.20</Amt><CdtDbtInd>CRDT</CdtDbtInd><Dt><Dt>2026-12-26</Dt></Dt></Bal>
      <Ntry>
        <Amt Ccy="EUR">59.99</Amt>
        <CdtDbtInd>DBIT</CdtDbtInd>
        <BookgDt><Dt>2026-12-22</Dt></BookgDt>
        <ValDt><Dt>2026-12-22</Dt></ValDt>
        <NtryDtls><TxDtls>
          <Refs><EndToEndId>E2E-12345</EndToEndId></Refs>
          <RltdPties>
            <Cdtr><Nm>Stadtwerke Beispiel</Nm></Cdtr>
            <CdtrAcct><Id><IBAN>DE44500105175407324931</IBAN></Id></CdtrAcct>
          </RltdPties>
          <RmtInf><Ustrd>Abschlag Strom Dezember</Ustrd></RmtInf>
        </TxDtls></NtryDtls>
      </Ntry>
    </Stmt>
  </BkToCstmrStmt>
</Document>"#;

        let pv = preview_bank_bytes(&db, "auszug.xml", xml.as_bytes()).unwrap();
        assert_eq!(pv.detected_format, "camt_xml");
        assert_eq!(pv.total_count, 1);
        assert_eq!(pv.account_name.as_deref(), Some("Sparkasse Giro"));
        assert!((pv.latest_balance.unwrap() - 1540.20).abs() < 0.01);
        assert!((pv.sample[0].amount + 59.99).abs() < 0.01);
        assert_eq!(pv.sample[0].counterparty, "Stadtwerke Beispiel");
        assert_eq!(
            pv.sample[0].category.as_deref(),
            Some("Energie & Telekommunikation")
        );
    }
}
