use std::collections::HashSet;
use std::sync::OnceLock;
use std::time::Duration;

use chrono::{Datelike, Local, NaiveDate};
use regex::Regex;
use scraper::{ElementRef, Html, Selector};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value as JsonValue};
use seshat_core::db::{SeshatDb, MAX_ATTACHMENT_BYTES};
use seshat_core::models::{
    AddAttachmentInput, CreateEntityInput, CreatePredicateInput, EntityKind, PredicateDef,
    RecordFactInput, TemporalMode, UpdateEntityInput, ValueType,
};
use seshat_core::util::{base64_encode, sha256_hex};

const ARCHIVER_BOT_VERSION: &str = "seshat-archiver v1";
const MAX_IMAGES_PER_ORDER: usize = 8;
const MAX_CLIP_HTML_BYTES: usize = 4 * 1024 * 1024;
const MAX_CLIP_BLOCKS: usize = 4_000;
const MAX_HTML_NODES_VISITED: usize = 120_000;
const MAX_HTML_BLOCK_DEPTH: usize = 48;
const MAX_HTML_INLINE_DEPTH: usize = 24;
const MAX_INLINE_NODES_PER_BLOCK: usize = 300;
const MAX_FETCH_REDIRECTS: usize = 5;

#[derive(Debug, Clone, Default)]
pub struct FetchedWebPage {
    pub final_url: String,
    pub title: Option<String>,
    pub author: Option<String>,
    pub site_name: Option<String>,
    pub excerpt: Option<String>,
    pub content_html: Option<String>,
    pub content_text: Option<String>,
    pub image_urls: Vec<String>,
}

fn is_safe_public_ip(ip: std::net::IpAddr) -> bool {
    match ip {
        std::net::IpAddr::V4(v4) => {
            !(v4.is_loopback()
                || v4.is_private()
                || v4.is_link_local()
                || v4.is_broadcast()
                || v4.is_documentation()
                || v4.is_unspecified()
                || v4.is_multicast()
                // CGNAT 100.64.0.0/10
                || (v4.octets()[0] == 100 && (64..=127).contains(&v4.octets()[1])))
        }
        std::net::IpAddr::V6(v6) => {
            if let Some(mapped) = v6.to_ipv4_mapped() {
                return is_safe_public_ip(std::net::IpAddr::V4(mapped));
            }
            let seg0 = v6.segments()[0];
            !(v6.is_loopback()
                || v6.is_unspecified()
                || v6.is_multicast()
                // Unique local fc00::/7
                || (seg0 & 0xfe00) == 0xfc00
                // Link-local fe80::/10
                || (seg0 & 0xffc0) == 0xfe80)
        }
    }
}

pub fn is_safe_public_url(raw_url: &str) -> Result<reqwest::Url, String> {
    let parsed = reqwest::Url::parse(raw_url.trim())
        .map_err(|e| format!("Ungültige URL: {e}"))?;
    match parsed.scheme() {
        "http" | "https" => {}
        other => return Err(format!("Nicht unterstütztes URL-Schema: {other}")),
    }
    let host = parsed
        .host_str()
        .ok_or_else(|| "URL enthält keinen Host".to_string())?;
    let host_lower = host.trim_end_matches('.').to_lowercase();
    if host_lower == "localhost"
        || host_lower.ends_with(".localhost")
        || host_lower.ends_with(".local")
        || host_lower.ends_with(".internal")
    {
        return Err("Lokale/interne URLs dürfen nicht serverseitig abgerufen werden.".into());
    }
    if let Ok(ip) = host_lower.trim_matches(['[', ']']).parse::<std::net::IpAddr>() {
        if !is_safe_public_ip(ip) {
            return Err("Private oder lokale IP-Adressen sind nicht erlaubt.".into());
        }
    }
    Ok(parsed)
}

async fn validate_url_dns_public(parsed: &reqwest::Url) -> Result<(), String> {
    let host = parsed
        .host_str()
        .ok_or_else(|| "URL enthält keinen Host".to_string())?
        .trim_matches(['[', ']']);
    if let Ok(ip) = host.parse::<std::net::IpAddr>() {
        if !is_safe_public_ip(ip) {
            return Err("Private oder lokale IP-Adressen sind nicht erlaubt.".into());
        }
        return Ok(());
    }
    let port = parsed.port_or_known_default().unwrap_or(80);
    let addrs = tokio::net::lookup_host((host, port))
        .await
        .map_err(|e| format!("DNS-Auflösung fehlgeschlagen: {e}"))?;
    let mut saw_any = false;
    for addr in addrs {
        saw_any = true;
        if !is_safe_public_ip(addr.ip()) {
            return Err("Ziel-Host verweist auf eine private oder lokale IP-Adresse.".into());
        }
    }
    if !saw_any {
        return Err("DNS-Auflösung lieferte keine IP-Adresse.".into());
    }
    Ok(())
}

pub fn extract_page_metadata_from_html(html: &str, base_url: &str) -> FetchedWebPage {
    let bounded = truncate_utf8_bytes(html, MAX_CLIP_HTML_BYTES);
    let doc = Html::parse_document(bounded);

    let meta_content = |selector: &str| -> Option<String> {
        let sel = Selector::parse(selector).ok()?;
        doc.select(&sel)
            .find_map(|el| el.value().attr("content"))
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToOwned::to_owned)
    };

    let title = meta_content(r#"meta[property="og:title"]"#)
        .or_else(|| meta_content(r#"meta[name="twitter:title"]"#))
        .or_else(|| {
            let sel = Selector::parse("title").ok()?;
            doc.select(&sel)
                .next()
                .map(|el| el.text().collect::<String>())
                .map(|s| s.split_whitespace().collect::<Vec<_>>().join(" "))
                .filter(|s| !s.is_empty())
        });

    let site_name = meta_content(r#"meta[property="og:site_name"]"#).or_else(|| {
        reqwest::Url::parse(base_url)
            .ok()
            .and_then(|u| u.host_str().map(|h| h.trim_start_matches("www.").to_string()))
    });

    let author = meta_content(r#"meta[name="author"]"#)
        .or_else(|| meta_content(r#"meta[property="article:author"]"#));

    let excerpt = meta_content(r#"meta[property="og:description"]"#)
        .or_else(|| meta_content(r#"meta[name="description"]"#));

    let mut image_urls = Vec::new();
    if let Some(og_img) = meta_content(r#"meta[property="og:image"]"#)
        .or_else(|| meta_content(r#"meta[name="twitter:image"]"#))
    {
        if let Ok(base) = reqwest::Url::parse(base_url) {
            if let Ok(joined) = base.join(&og_img) {
                if is_safe_public_url(joined.as_str()).is_ok() {
                    image_urls.push(joined.to_string());
                }
            }
        }
    }

    let content_html = ["article", "main", r#"[role="main"]"#, "body"]
        .iter()
        .find_map(|sel_str| {
            let sel = Selector::parse(sel_str).ok()?;
            doc.select(&sel).next().map(|el| el.inner_html())
        })
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    FetchedWebPage {
        final_url: base_url.to_string(),
        title,
        author,
        site_name,
        excerpt,
        content_html,
        content_text: None,
        image_urls,
    }
}

pub async fn fetch_web_page_for_clip(raw_url: &str) -> Result<FetchedWebPage, String> {
    let mut current_url = is_safe_public_url(raw_url)?;
    validate_url_dns_public(&current_url).await?;

    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(6))
        .timeout(Duration::from_secs(12))
        .redirect(reqwest::redirect::Policy::none())
        .user_agent(
            "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
        )
        .build()
        .map_err(|e| format!("HTTP-Client fehlgeschlagen: {e}"))?;

    let resp = {
        let mut hops = 0usize;
        loop {
            let r = client
                .get(current_url.clone())
                .send()
                .await
                .map_err(|e| format!("Seite konnte nicht geladen werden: {e}"))?;
            if r.status().is_redirection() {
                if hops >= MAX_FETCH_REDIRECTS {
                    return Err("Zu viele Weiterleitungen beim Laden der URL.".into());
                }
                let loc = r
                    .headers()
                    .get(reqwest::header::LOCATION)
                    .and_then(|v| v.to_str().ok())
                    .ok_or_else(|| "Weiterleitung ohne Location-Header.".to_string())?;
                let next_url = current_url
                    .join(loc)
                    .map_err(|e| format!("Ungültige Redirect-URL: {e}"))?;
                let checked = is_safe_public_url(next_url.as_str())?;
                validate_url_dns_public(&checked).await?;
                current_url = checked;
                hops += 1;
                continue;
            }
            break r;
        }
    };

    if !resp.status().is_success() {
        return Err(format!(
            "Seite antwortete mit HTTP {} ({})",
            resp.status().as_u16(),
            current_url
        ));
    }

    let content_type = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .map(|s| s.split(';').next().unwrap_or("").trim().to_lowercase())
        .unwrap_or_default();

    let mut body = Vec::new();
    let mut stream = resp;
    while let Some(chunk) = stream
        .chunk()
        .await
        .map_err(|e| format!("Fehler beim Lesen der Antwort: {e}"))?
    {
        let remaining = MAX_CLIP_HTML_BYTES.saturating_sub(body.len());
        if remaining == 0 {
            break;
        }
        let take = remaining.min(chunk.len());
        body.extend_from_slice(&chunk[..take]);
        if body.len() >= MAX_CLIP_HTML_BYTES {
            break;
        }
    }

    let text = String::from_utf8_lossy(&body).into_owned();
    let final_url = current_url.to_string();

    if content_type.starts_with("text/plain") {
        return Ok(FetchedWebPage {
            final_url: final_url.clone(),
            site_name: current_url
                .host_str()
                .map(|h| h.trim_start_matches("www.").to_string()),
            content_text: Some(text),
            ..Default::default()
        });
    }

    if !content_type.is_empty()
        && !content_type.contains("html")
        && !content_type.contains("xml")
    {
        return Err(format!(
            "Inhaltstyp '{content_type}' wird für das automatische URL-Clipping nicht unterstützt."
        ));
    }

    let html_for_extract = text;
    let url_for_extract = final_url.clone();
    tokio::task::spawn_blocking(move || extract_page_metadata_from_html(&html_for_extract, &url_for_extract))
        .await
        .map_err(|e| format!("HTML-Extraktion fehlgeschlagen: {e}"))
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ArchiveOrderRequest {
    #[serde(alias = "html")]
    pub html_content: String,
    #[serde(default)]
    pub page_url: Option<String>,
    #[serde(default = "default_true")]
    pub download_images: bool,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ArchiveOrderResponse {
    pub entity_id: String,
    pub title: String,
    pub source: String,
    pub updated: bool,
    pub seller: String,
    pub total: String,
    pub purchase_date: Option<String>,
    pub item_number: String,
    pub order_number: String,
    pub url: String,
    pub attachments_created: usize,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClipPageRequest {
    pub url: String,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub author: Option<String>,
    #[serde(default)]
    pub site_name: Option<String>,
    #[serde(default)]
    pub excerpt: Option<String>,
    #[serde(default)]
    pub content_html: Option<String>,
    #[serde(default)]
    pub content_text: Option<String>,
    #[serde(default)]
    pub type_name: Option<String>,
    #[serde(default)]
    pub image_urls: Vec<String>,
    #[serde(default = "default_true")]
    pub download_images: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClipPageResponse {
    pub entity_id: String,
    pub title: String,
    pub type_name: String,
    pub url: String,
    pub updated: bool,
    pub attachments_created: usize,
    pub block_count: usize,
    pub warnings: Vec<String>,
    #[serde(default)]
    pub appended_turns: usize,
    #[serde(default)]
    pub unchanged: bool,
}

#[derive(Debug, Clone, Default)]
pub struct ParsedOrder {
    pub source: String, // "ebay" | "etsy"
    pub title: String,
    pub description: String,
    pub item_number: String,
    pub order_number: String,
    pub seller: String,
    pub url: String,
    pub image_urls: Vec<String>,
    pub raw_date: String,
    pub iso_date: Option<String>, // YYYY-MM-DD
    pub year: String,
    pub price: String,
    pub shipping: String,
    pub tax: String,
    pub discount: String,
    pub total: String,
    pub total_numeric: Option<f64>,
}

#[derive(Debug, Clone)]
pub struct DownloadedImage {
    pub filename: String,
    pub mime_type: String,
    pub bytes: Vec<u8>,
    pub sha256: String,
}

// ==================== Entry Point: Parse + Download + Persist ====================

pub fn parse_order_input(raw_input: &str, page_url: Option<&str>) -> ParsedOrder {
    let trimmed = raw_input.trim();
    let lower_url = page_url.unwrap_or("").to_lowercase();
    let lower_sample = trimmed
        .chars()
        .take(32_000)
        .collect::<String>()
        .to_lowercase();

    let is_etsy = lower_url.contains("etsy.")
        || (!lower_url.contains("ebay.")
            && (lower_sample.contains("etsy.context.data")
                || lower_sample.contains("etsystatic.com")
                || lower_sample.contains("receipt_transactions")
                || (lower_sample.contains("etsy") && !lower_sample.contains("ebay"))));

    let mut parsed = if is_etsy {
        parse_etsy_input(trimmed)
    } else {
        parse_ebay_html(trimmed)
    };

    if parsed.url.is_empty() {
        if let Some(u) = page_url.map(str::trim).filter(|s| !s.is_empty()) {
            parsed.url = u.to_string();
        }
    }
    if parsed.title.trim().is_empty() {
        let label = if parsed.source == "etsy" { "Etsy" } else { "eBay" };
        if !parsed.item_number.is_empty() {
            parsed.title = format!("{label} Artikel {}", parsed.item_number);
        } else if !parsed.order_number.is_empty() {
            parsed.title = format!("{label} Bestellung {}", parsed.order_number);
        } else {
            parsed.title = format!("{label} Artikel");
        }
    }
    if parsed.iso_date.is_none() && !parsed.raw_date.is_empty() {
        parsed.iso_date = parse_german_date_to_ymd(&parsed.raw_date);
    }
    if parsed.year.is_empty() || parsed.year == "unknown" {
        if let Some(ref iso) = parsed.iso_date {
            if iso.len() >= 4 {
                parsed.year = iso[..4].to_string();
            }
        }
    }
    if parsed.total_numeric.is_none() {
        parsed.total_numeric = parse_euro_amount(&parsed.total)
            .or_else(|| parse_euro_amount(&parsed.price));
    }

    parsed
}

pub async fn download_order_images(urls: &[String]) -> (Vec<DownloadedImage>, Vec<String>) {
    let mut downloaded = Vec::new();
    let mut warnings = Vec::new();
    if urls.is_empty() {
        return (downloaded, warnings);
    }

    let client = match reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(5))
        .timeout(Duration::from_secs(10))
        .user_agent(
            "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
        )
        .build()
    {
        Ok(c) => c,
        Err(e) => {
            warnings.push(format!("HTTP-Client für Bilder fehlgeschlagen: {e}"));
            return (downloaded, warnings);
        }
    };

    let mut set = tokio::task::JoinSet::new();
    for (idx, url) in urls.iter().take(MAX_IMAGES_PER_ORDER).enumerate() {
        if !(url.starts_with("https://") || url.starts_with("http://")) {
            continue;
        }
        let client = client.clone();
        let url = url.clone();
        set.spawn(async move {
            match client.get(&url).send().await {
                Ok(resp) if resp.status().is_success() => {
                    let ct = resp
                        .headers()
                        .get(reqwest::header::CONTENT_TYPE)
                        .and_then(|v| v.to_str().ok())
                        .map(|s| s.split(';').next().unwrap_or("").trim().to_lowercase())
                        .unwrap_or_default();
                    match resp.bytes().await {
                        Ok(bytes) => {
                            if bytes.is_empty() {
                                return (idx, Ok(None));
                            }
                            if bytes.len() > MAX_ATTACHMENT_BYTES {
                                return (
                                    idx,
                                    Err(format!("Bild {} übersprungen (>10 MB)", idx + 1)),
                                );
                            }
                            let (mime_type, ext) = detect_image_mime(&ct, &url, &bytes);
                            if !mime_type.starts_with("image/") {
                                return (
                                    idx,
                                    Err(format!(
                                        "Bild-URL lieferte kein Bild ({mime_type}): {url}"
                                    )),
                                );
                            }
                            let hash = sha256_hex(&bytes);
                            let filename = format!("artikel-bild-{}.{}", idx + 1, ext);
                            (
                                idx,
                                Ok(Some(DownloadedImage {
                                    filename,
                                    mime_type,
                                    bytes: bytes.to_vec(),
                                    sha256: hash,
                                })),
                            )
                        }
                        Err(e) => (idx, Err(format!("Bild-Download fehlgeschlagen: {e}"))),
                    }
                }
                Ok(resp) => (
                    idx,
                    Err(format!(
                        "Bild-Download HTTP {}: {}",
                        resp.status().as_u16(),
                        url
                    )),
                ),
                Err(e) => (idx, Err(format!("Bild nicht erreichbar ({url}): {e}"))),
            }
        });
    }

    let mut results: Vec<(usize, Result<Option<DownloadedImage>, String>)> = Vec::new();
    while let Some(joined) = set.join_next().await {
        if let Ok(item) = joined {
            results.push(item);
        }
    }
    results.sort_by_key(|(idx, _)| *idx);

    let mut seen_hashes = HashSet::new();
    for (_, res) in results {
        match res {
            Ok(Some(img)) => {
                if seen_hashes.insert(img.sha256.clone()) {
                    downloaded.push(img);
                }
            }
            Ok(None) => {}
            Err(w) => warnings.push(w),
        }
    }

    (downloaded, warnings)
}

fn detect_image_mime(content_type: &str, url: &str, bytes: &[u8]) -> (String, &'static str) {
    if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        return ("image/jpeg".into(), "jpg");
    }
    if bytes.starts_with(&[0x89, 0x50, 0x4E, 0x47]) {
        return ("image/png".into(), "png");
    }
    if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        return ("image/webp".into(), "webp");
    }
    if bytes.starts_with(b"GIF8") {
        return ("image/gif".into(), "gif");
    }
    if content_type.starts_with("image/") {
        let ext = match content_type {
            "image/png" => "png",
            "image/webp" => "webp",
            "image/gif" => "gif",
            _ => "jpg",
        };
        return (content_type.to_string(), ext);
    }
    let lower = url.to_lowercase();
    if lower.ends_with(".png") {
        ("image/png".into(), "png")
    } else if lower.ends_with(".webp") {
        ("image/webp".into(), "webp")
    } else if lower.ends_with(".gif") {
        ("image/gif".into(), "gif")
    } else if lower.ends_with(".jpg") || lower.ends_with(".jpeg") {
        ("image/jpeg".into(), "jpg")
    } else {
        (content_type.to_string(), "bin")
    }
}

// ==================== eBay HTML Parser ====================

pub fn parse_ebay_html(html: &str) -> ParsedOrder {
    let doc = Html::parse_document(html);
    let main_sel = Selector::parse("main, [role='main'], #mainContent").unwrap();
    let main_el = doc.select(&main_sel).next();

    let mut order = ParsedOrder {
        source: "ebay".into(),
        ..Default::default()
    };

    // 1. Purchase date
    let date_label_re =
        Regex::new(r"(?i)(Bestellt am|Gekauft am|Kaufdatum|Bestelldatum)").unwrap();
    let date_strip_re =
        Regex::new(r"(?i)(Bestellt am|Gekauft am|Kaufdatum|Bestelldatum):?").unwrap();
    let year_re = Regex::new(r"\b(20\d{2})\b").unwrap();

    let mut datum = String::new();
    let all_sel = Selector::parse("*").unwrap();
    let nodes: Vec<ElementRef<'_>> = match main_el {
        Some(m) => m.select(&all_sel).collect(),
        None => doc.select(&all_sel).collect(),
    };

    for el in &nodes {
        let own = own_text(*el);
        if own.is_empty() || !date_label_re.is_match(&own) {
            continue;
        }
        let container_text = el
            .parent()
            .and_then(ElementRef::wrap)
            .map(clean_element_text)
            .unwrap_or_else(|| clean_element_text(*el));
        if date_label_re.is_match(&container_text) {
            let candidate = date_strip_re
                .replace_all(&container_text, "")
                .trim()
                .to_string();
            if !candidate.is_empty() {
                datum = candidate.clone();
                if year_re.is_match(&datum) {
                    break;
                }
            }
        }
    }

    if datum.is_empty() {
        let subtext_sel = Selector::parse(".payment-instrument-subtext").unwrap();
        let subtext = match main_el {
            Some(m) => m.select(&subtext_sel).next(),
            None => doc.select(&subtext_sel).next(),
        };
        if let Some(el) = subtext {
            datum = clean_element_text(el);
        }
    }

    order.raw_date = datum.clone();
    order.iso_date = parse_german_date_to_ymd(&datum);
    if let Some(cap) = year_re.captures(&datum) {
        order.year = cap[1].to_string();
    } else if let Some(ref iso) = order.iso_date {
        order.year = iso[..4].to_string();
    } else {
        order.year = "unknown".into();
    }

    // 2. Seller
    let seller_sel = Selector::parse("a[href*='/usr/']").unwrap();
    let seller_el = match main_el {
        Some(m) => m.select(&seller_sel).next(),
        None => doc.select(&seller_sel).next(),
    };
    if let Some(el) = seller_el {
        order.seller = clean_element_text(el);
    }

    // 3. Title, item URL & item number
    let itm_sel = Selector::parse("a[href*='/itm/']").unwrap();
    let itm_num_re = Regex::new(r"/itm/(?:[^/?#]*/)?(\d{11,14})").unwrap();
    let itm_links: Vec<ElementRef<'_>> = match main_el {
        Some(m) => m.select(&itm_sel).collect(),
        None => doc.select(&itm_sel).collect(),
    };
    for a in itm_links {
        let text = clean_element_text(a);
        let lower = text.to_lowercase();
        if text.is_empty() || lower.contains("erinnerung") || lower.contains("ähnliche") {
            continue;
        }
        order.title = text;
        let href = a.value().attr("href").unwrap_or("").trim();
        let clean_link = href.split('?').next().unwrap_or(href).to_string();
        order.url = clean_link.clone();
        if let Some(cap) = itm_num_re.captures(&clean_link) {
            order.item_number = cap[1].to_string();
        }
        break;
    }

    // 4. Product images (upgrade s-lNNN.(jpg|webp) -> s-l1600.jpg)
    let img_upgrade_re = Regex::new(r"s-l\d+\.(jpg|webp)").unwrap();
    let carousel_sel = Selector::parse(".ux-image-carousel-item img").unwrap();
    let carousel_imgs: Vec<ElementRef<'_>> = match main_el {
        Some(m) => m.select(&carousel_sel).collect(),
        None => doc.select(&carousel_sel).collect(),
    };

    if carousel_imgs.is_empty() {
        let fallback_sel = Selector::parse(
            "a[href*='/itm/'] img, .app-item-card__image img, .item-title__image img, .order-item-image img",
        )
        .unwrap();
        let generic_sel = Selector::parse("img[src*='s-l']").unwrap();
        let found = match main_el {
            Some(m) => m
                .select(&fallback_sel)
                .next()
                .or_else(|| m.select(&generic_sel).next()),
            None => doc
                .select(&fallback_sel)
                .next()
                .or_else(|| doc.select(&generic_sel).next()),
        };
        if let Some(img) = found {
            if let Some(raw_url) = img
                .value()
                .attr("data-src")
                .or_else(|| img.value().attr("src"))
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                let upgraded = img_upgrade_re.replace_all(raw_url, "s-l1600.jpg").to_string();
                order.image_urls.push(upgraded);
            }
        }
    } else {
        for img in carousel_imgs {
            let raw_url = img
                .value()
                .attr("data-zoom-src")
                .or_else(|| img.value().attr("data-src"))
                .or_else(|| img.value().attr("src"))
                .map(str::trim)
                .unwrap_or("");
            if !raw_url.is_empty() {
                let upgraded = img_upgrade_re.replace_all(raw_url, "s-l1600.jpg").to_string();
                if !order.image_urls.contains(&upgraded) {
                    order.image_urls.push(upgraded);
                }
            }
        }
    }

    // 5. Prices from summary (.eui-label-value-line)
    order.price = extract_ebay_summary_price(&doc, r"artikel|zwischensumme|subtotal");
    order.shipping = extract_ebay_summary_price(&doc, r"versand|verpackung");
    order.tax = extract_ebay_summary_price(&doc, r"mwst\.?|umsatzsteuer|steuer|vat");
    order.total = extract_ebay_summary_price(&doc, r"gesamtbetrag|gesamtsumme|summe|total");

    // 6. Order number
    let order_label_re = Regex::new(r"(?i)(Bestellnummer|Bestell-?Nr|Order\s*number)").unwrap();
    let order_num_re =
        Regex::new(r"(?i)(?:Bestellnummer|Bestell-?Nr\.?|Order\s*number)[:\s]+([A-Za-z0-9\-_#]{5,25})")
            .unwrap();
    for el in &nodes {
        let own = own_text(*el);
        if own.is_empty() || !order_label_re.is_match(&own) {
            continue;
        }
        let txt = el
            .parent()
            .and_then(ElementRef::wrap)
            .map(clean_element_text)
            .unwrap_or_else(|| clean_element_text(*el));
        if let Some(cap) = order_num_re.captures(&txt) {
            order.order_number = cap[1].trim().to_string();
            break;
        }
    }
    if order.order_number.is_empty() {
        if let Some(cap) = order_num_re.captures(html) {
            order.order_number = cap[1].trim().to_string();
        }
    }

    order
}

fn extract_ebay_summary_price(doc: &Html, label_pattern: &str) -> String {
    let line_sel = Selector::parse(".eui-label-value-line").unwrap();
    let dt_sel = Selector::parse("dt").unwrap();
    let dd_sel = Selector::parse("dd").unwrap();
    let label_re = Regex::new(&format!(r"(?i)({label_pattern})")).unwrap();
    let amount_re = Regex::new(r"(\d+[.,]\d{2})").unwrap();

    for line in doc.select(&line_sel) {
        let (Some(dt), Some(dd)) = (line.select(&dt_sel).next(), line.select(&dd_sel).next()) else {
            continue;
        };
        let label = clean_element_text(dt);
        if label_re.is_match(&label) {
            let price_text = clean_element_text(dd);
            let lower = price_text.to_lowercase();
            if lower.contains("kostenlos") || lower.contains("free") {
                return "Kostenlos".into();
            }
            if let Some(cap) = amount_re.captures(&price_text) {
                let amount = cap[1].replace(',', ".");
                return format!("{amount} EUR");
            }
        }
    }
    "0.00 EUR".into()
}

// ==================== Etsy HTML / JSON Parser ====================

pub fn parse_etsy_input(input: &str) -> ParsedOrder {
    let mut order = ParsedOrder {
        source: "etsy".into(),
        ..Default::default()
    };

    let mut json_data: Option<JsonValue> = None;
    let mut doc: Option<Html> = None;

    if input.starts_with('{') {
        if let Ok(v) = serde_json::from_str::<JsonValue>(input) {
            json_data = Some(v);
        } else {
            doc = Some(Html::parse_document(input));
        }
    } else {
        doc = Some(Html::parse_document(input));
    }

    // Extract embedded Etsy.Context.data JSON from <script> tags
    if json_data.is_none() {
        if let Some(ref html_doc) = doc {
            let script_sel = Selector::parse("script").unwrap();
            for script in html_doc.select(&script_sel) {
                let content = script.text().collect::<String>();
                if !content.contains("Etsy.Context.data") {
                    continue;
                }
                if let Some(assign_idx) = content.find("Etsy.Context.data=assign(") {
                    let after_assign = &content[assign_idx..];
                    if let Some(rel_start) = after_assign.find("{}, {") {
                        let json_start = assign_idx + rel_start + 4;
                        if let Some(json_end) = content.rfind("});") {
                            if json_end > json_start {
                                let raw = content[json_start..=json_end]
                                    .replace("\\\n", "")
                                    .replace("\\\r", "")
                                    .replace(['\n', '\r'], "");
                                if let Ok(v) = serde_json::from_str::<JsonValue>(&raw) {
                                    json_data = Some(v);
                                    break;
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    if let Some(ref data) = json_data {
        if let Some(receipt) = data.get("receipt") {
            if let Some(rid) = receipt.get("receipt_id").and_then(|v| v.as_i64()) {
                if rid > 0 {
                    order.item_number = rid.to_string();
                    order.order_number = rid.to_string();
                }
            }
            if let Some(df) = receipt.get("create_date_formatted").and_then(|v| v.as_str()) {
                order.raw_date = df.trim().to_string();
            }
        }
        if let Some(shop_name) = data
            .pointer("/receipt_shop/name")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            order.seller = shop_name.to_string();
        }
        if let Some(tx) = data
            .pointer("/receipt_transactions/collection/0")
            .and_then(|v| v.as_object())
        {
            if let Some(t) = tx.get("title").and_then(|v| v.as_str()) {
                order.title = t.trim().to_string();
                order.description = order.title.clone();
            }
            if let Some(u) = tx.get("listing_url").and_then(|v| v.as_str()) {
                order.url = u.trim().to_string();
            }
            if let Some(img_src) = tx
                .get("image")
                .and_then(|img| {
                    img.get("src_fullxfull")
                        .or_else(|| img.get("src_794xN"))
                        .or_else(|| img.get("src_300x300"))
                })
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                order.image_urls.push(img_src.to_string());
            }
        }

        if order.total.is_empty() || order.total == "0.00 EUR" {
            let ds = data.to_string();
            let total_re =
                Regex::new(r#""(?:total|grand_total|amount)":"?(\d+[.,]\d{2})"?"#).unwrap();
            if let Some(cap) = total_re.captures(&ds) {
                order.total = format!("{} EUR", cap[1].replace(',', "."));
            }
        }
    }

    // DOM fallbacks
    if let Some(ref html_doc) = doc {
        if order.seller.is_empty() {
            let sel = Selector::parse(
                ".wt-text-title-large a, a[href*='/shop/'], .shop-name a, .shop-info a, .wt-text-link-no-underline[href*='/shop/']",
            )
            .unwrap();
            for el in html_doc.select(&sel) {
                let txt = clean_element_text(el);
                if !txt.is_empty() {
                    order.seller = txt;
                    break;
                }
            }
        }

        if order.title.is_empty() {
            let sel = Selector::parse(
                ".receipt-text-title a, .order-item-description h3, .item-title, .listing-title",
            )
            .unwrap();
            for el in html_doc.select(&sel) {
                let txt = clean_element_text(el);
                let lower = txt.to_lowercase();
                if txt.len() > 10 && !lower.contains("bewert") && !lower.contains("hilf") {
                    order.title = txt.clone();
                    order.description = txt;
                    if let Some(href) = el.value().attr("href").map(str::trim).filter(|s| !s.is_empty()) {
                        order.url = if href.starts_with('/') {
                            format!("https://www.etsy.com{href}")
                        } else {
                            href.to_string()
                        };
                    }
                    break;
                }
            }
        }

        if order.image_urls.is_empty() {
            let sel = Selector::parse(
                ".receipt-product-image, img[src*='etsystatic.com/il/'], .listing-image img, .wt-list-inline img",
            )
            .unwrap();
            for img in html_doc.select(&sel) {
                let src = img
                    .value()
                    .attr("src")
                    .or_else(|| img.value().attr("data-src"))
                    .map(str::trim)
                    .unwrap_or("");
                let lower = src.to_lowercase();
                if !src.is_empty() && !lower.contains("avatar") && !lower.contains("profile") {
                    order.image_urls.push(src.to_string());
                    break;
                }
            }
        }

        order.price = extract_etsy_dom_price(
            html_doc,
            &["artikel insgesamt", "item total", "artikel-summe"],
        );
        if order.price == "0.00 EUR" {
            order.price = extract_etsy_dom_price(html_doc, &["zwischensumme", "subtotal"]);
        }
        order.shipping = extract_etsy_dom_price(html_doc, &["versand", "shipping"]);
        let rabatt = extract_etsy_dom_price(html_doc, &["rabatt", "discount"]);
        order.discount = if rabatt != "0.00 EUR" && !rabatt.starts_with('-') {
            format!("-{rabatt}")
        } else {
            rabatt
        };
        order.tax = extract_etsy_dom_price(html_doc, &["ust", "tax", "vat"]);

        let total_sel =
            Selector::parse(".receipt-order-summary .receipt-price-row, .receipt-shop-total, li.total")
                .unwrap();
        let val_sel = Selector::parse(".currency-value, .value, span:last-child").unwrap();
        for el in html_doc.select(&total_sel) {
            let full = clean_element_text(el).to_lowercase();
            let is_shop_total = el
                .value()
                .attr("class")
                .unwrap_or("")
                .contains("receipt-shop-total");
            if full.contains("gesamtsumme") || is_shop_total {
                if let Some(val) = el.select(&val_sel).next() {
                    order.total = parse_etsy_price_text(&clean_element_text(val));
                    break;
                }
            }
        }
        if order.total.is_empty() || order.total == "0.00 EUR" {
            order.total = extract_etsy_dom_price(html_doc, &["gesamtsumme", "total", "summe"]);
        }
    }

    order.iso_date = parse_german_date_to_ymd(&order.raw_date);
    let year_re = Regex::new(r"\b(20\d{2})\b").unwrap();
    if let Some(cap) = year_re.captures(&order.raw_date) {
        order.year = cap[1].to_string();
    } else if let Some(ref iso) = order.iso_date {
        order.year = iso[..4].to_string();
    } else {
        order.year = Local::now().year().to_string();
    }

    order
}

fn extract_etsy_dom_price(doc: &Html, keywords: &[&str]) -> String {
    let row_sel = Selector::parse(
        "li.clearfix, tr, .wt-display-flex-xs, .receipt-price-row, .wt-justify-content-space-between",
    )
    .unwrap();
    let label_sel = Selector::parse(".label, td:first-child, .wt-text-caption, span:first-child").unwrap();
    let val_sel = Selector::parse(
        ".value, td:last-child, .wt-text-title-01, .wt-text-title-02, .currency-value, span:last-child",
    )
    .unwrap();

    for row in doc.select(&row_sel) {
        let (Some(label_el), Some(val_el)) = (row.select(&label_sel).next(), row.select(&val_sel).next())
        else {
            continue;
        };
        if label_el.id() == val_el.id() {
            continue;
        }
        let label = clean_element_text(label_el).to_lowercase();
        for kw in keywords {
            if label.contains(&kw.to_lowercase()) {
                let parsed = parse_etsy_price_text(&clean_element_text(val_el));
                if parsed.chars().any(|c| c.is_ascii_digit()) {
                    return parsed;
                }
            }
        }
    }
    "0.00 EUR".into()
}

fn parse_etsy_price_text(raw: &str) -> String {
    let cleaned = raw.replace('€', "EUR").replace(',', ".").trim().to_string();
    if cleaned.is_empty() {
        return "0.00 EUR".into();
    }
    let dec_re = Regex::new(r"(\d+\.\d{2})").unwrap();
    if let Some(cap) = dec_re.captures(&cleaned) {
        return format!("{} EUR", &cap[1]);
    }
    let int_re = Regex::new(r"(\d+)").unwrap();
    if let Some(cap) = int_re.captures(&cleaned) {
        return format!("{}.00 EUR", &cap[1]);
    }
    "0.00 EUR".into()
}

// ==================== Date & Number Helpers ====================

pub fn parse_german_date_to_ymd(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }

    // Already ISO YYYY-MM-DD
    let iso_re = Regex::new(r"\b(20\d{2})-(\d{2})-(\d{2})\b").unwrap();
    if let Some(cap) = iso_re.captures(trimmed) {
        return Some(format!("{}-{}-{}", &cap[1], &cap[2], &cap[3]));
    }

    // Numeric German DD.MM.YYYY
    let dmy_re = Regex::new(r"\b(\d{1,2})\.(\d{1,2})\.(20\d{2})\b").unwrap();
    if let Some(cap) = dmy_re.captures(trimmed) {
        let d: u32 = cap[1].parse().ok()?;
        let m: u32 = cap[2].parse().ok()?;
        let y: i32 = cap[3].parse().ok()?;
        let nd = NaiveDate::from_ymd_opt(y, m, d)?;
        return Some(nd.format("%Y-%m-%d").to_string());
    }

    let lower = trimmed.to_lowercase();
    if lower.contains("heute") {
        return Some(Local::now().date_naive().format("%Y-%m-%d").to_string());
    }
    if lower.contains("gestern") {
        let yest = Local::now().date_naive().pred_opt()?;
        return Some(yest.format("%Y-%m-%d").to_string());
    }

    let clean = trimmed
        .replace(['\u{00A0}', '.', ','], " ")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    let parts: Vec<&str> = clean.split_whitespace().collect();

    let year_re = Regex::new(r"^20\d{2}$").unwrap();
    let day_re = Regex::new(r"^\d{1,2}$").unwrap();

    let mut year: Option<i32> = None;
    let mut month: Option<u32> = None;
    let mut day: Option<u32> = None;

    for p in &parts {
        if year.is_none() && year_re.is_match(p) {
            year = p.parse().ok();
        }
    }
    for p in &parts {
        if month.is_none() {
            if let Some(m) = parse_month_name(p) {
                month = Some(m);
            }
        }
    }
    for p in &parts {
        if day.is_none() && day_re.is_match(p) {
            if let Ok(d) = p.parse::<u32>() {
                if (1..=31).contains(&d) {
                    day = Some(d);
                }
            }
        }
    }

    if month.is_none() && year.is_none() {
        return None;
    }

    let now = Local::now().date_naive();
    let y = year.unwrap_or_else(|| now.year());
    let m = month.unwrap_or_else(|| now.month());
    let d = day.unwrap_or(1);
    let nd = NaiveDate::from_ymd_opt(y, m, d).or_else(|| NaiveDate::from_ymd_opt(y, m, 1))?;
    Some(nd.format("%Y-%m-%d").to_string())
}

fn parse_month_name(token: &str) -> Option<u32> {
    let m = token.to_lowercase();
    if m.starts_with("jan") {
        Some(1)
    } else if m.starts_with("feb") {
        Some(2)
    } else if m.starts_with("mär") || m.starts_with("maer") || m.starts_with("mar") {
        Some(3)
    } else if m.starts_with("apr") {
        Some(4)
    } else if m.starts_with("mai") || m.starts_with("may") {
        Some(5)
    } else if m.starts_with("jun") {
        Some(6)
    } else if m.starts_with("jul") {
        Some(7)
    } else if m.starts_with("aug") {
        Some(8)
    } else if m.starts_with("sep") {
        Some(9)
    } else if m.starts_with("okt") || m.starts_with("oct") {
        Some(10)
    } else if m.starts_with("nov") {
        Some(11)
    } else if m.starts_with("dez") || m.starts_with("dec") {
        Some(12)
    } else {
        None
    }
}

fn parse_euro_amount(s: &str) -> Option<f64> {
    let re = Regex::new(r"(\d+[.,]\d{2})").unwrap();
    let cap = re.captures(s)?;
    let n: f64 = cap[1].replace(',', ".").parse().ok()?;
    if n > 0.0 {
        Some(n)
    } else {
        None
    }
}

fn clean_element_text(el: ElementRef<'_>) -> String {
    el.text()
        .collect::<Vec<_>>()
        .join(" ")
        .replace('\u{00A0}', " ")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

fn own_text(el: ElementRef<'_>) -> String {
    el.children()
        .filter_map(|child| child.value().as_text().map(|t| t.text.as_ref()))
        .collect::<Vec<_>>()
        .join(" ")
        .replace('\u{00A0}', " ")
        .trim()
        .to_string()
}

// ==================== Persist to SeshatDb ====================

pub fn save_order_to_seshat(
    db: &SeshatDb,
    order: &ParsedOrder,
    images: &[DownloadedImage],
    mut warnings: Vec<String>,
) -> Result<ArchiveOrderResponse, String> {
    // 1. Find or create type "Artikel" (🛒)
    let artikel_type_id = find_or_create_artikel_type(db)?;

    // 2. Resolve or create standard predicates on "Artikel"
    let pred_item_nr = find_or_create_pred(
        db,
        &["artikelnummer"],
        "Artikelnummer",
        "🏷️",
        ValueType::Text,
        None,
        &artikel_type_id,
    )?;
    let pred_date = find_or_create_pred(
        db,
        &["kaufdatum"],
        "Kaufdatum",
        "📅",
        ValueType::Date,
        None,
        &artikel_type_id,
    )?;
    let pred_preis = find_or_create_pred(
        db,
        &["preis"],
        "Preis",
        "💶",
        ValueType::Number,
        Some("€"),
        &artikel_type_id,
    )?;
    let pred_platform = find_or_create_pred(
        db,
        &["platform", "plattform"],
        "Platform",
        "🏷️",
        ValueType::Text,
        None,
        &artikel_type_id,
    )?;
    let pred_seller = find_or_create_pred(
        db,
        &["verkäufer", "verkaufer", "verkaeufer"],
        "Verkäufer",
        "🏪",
        ValueType::Text,
        None,
        &artikel_type_id,
    )?;
    let pred_url = find_or_create_pred(
        db,
        &["url"],
        "URL",
        "🔗",
        ValueType::Text,
        None,
        &artikel_type_id,
    )?;
    let pred_year = find_or_create_pred(
        db,
        &["jahr"],
        "Jahr",
        "📅",
        ValueType::Text,
        None,
        &artikel_type_id,
    )?;
    let pred_bot = find_or_create_pred(
        db,
        &["botversion"],
        "botversion",
        "🏷️",
        ValueType::Text,
        None,
        &artikel_type_id,
    )?;

    // 3. Deduplicate: look for an existing active "Artikel" with matching Artikelnummer or URL
    let existing_id = find_existing_article(
        db,
        &artikel_type_id,
        &pred_item_nr.id,
        &pred_url.id,
        &order.item_number,
        &order.url,
    )?;

    let (entity_id, updated) = if let Some(eid) = existing_id {
        (eid, true)
    } else {
        let created = db
            .create_entity(CreateEntityInput {
                kind: EntityKind::Object,
                title: order.title.clone(),
                icon: Some("🛒".into()),
                color: None,
                type_ids: Some(vec![artikel_type_id.clone()]),
                doc_json: None,
            })
            .map_err(|e| e.to_string())?;
        (created.id, false)
    };

    // 4. Upload images as Seshat attachments (deduplicated against existing attachments on update)
    let mut existing_att_hashes: HashSet<String> = HashSet::new();
    let mut attached_images: Vec<(String, String)> = Vec::new(); // (att_id, filename)
    if updated {
        if let Ok(detail) = db.get_entity_detail(&entity_id) {
            for att in &detail.attachments {
                if let Ok(data) = db.get_attachment_data(&att.id) {
                    if let Ok(raw) = seshat_core::util::base64_decode(&data.data_base64) {
                        existing_att_hashes.insert(sha256_hex(&raw));
                    }
                }
                if att.mime_type.starts_with("image/") {
                    attached_images.push((att.id.clone(), att.filename.clone()));
                }
            }
        }
    }

    let mut attachments_created = 0usize;
    for img in images {
        if existing_att_hashes.contains(&img.sha256) {
            continue;
        }
        match db.add_attachment(AddAttachmentInput {
            entity_id: entity_id.clone(),
            fact_id: None,
            filename: img.filename.clone(),
            mime_type: img.mime_type.clone(),
            data_base64: base64_encode(&img.bytes),
            note: None,
        }) {
            Ok(meta) => {
                attachments_created += 1;
                attached_images.push((meta.id, meta.filename));
            }
            Err(e) => warnings.push(format!("Anhang fehlgeschlagen ({}): {e}", img.filename)),
        }
    }

    // 5. Build clean TipTap document with order details + inline synced images
    let doc_json = build_order_tiptap_doc(order, &attached_images);
    db.update_entity(UpdateEntityInput {
        id: entity_id.clone(),
        title: Some(order.title.clone()),
        icon: None,
        color: None,
        doc_json: Some(doc_json),
        archived: None,
    })
    .map_err(|e| e.to_string())?;

    // 6. Record structured Facts (all in Fixed mode so updates cleanly supersede old values)
    let observed_at = order
        .iso_date
        .as_ref()
        .map(|d| format!("{d}T12:00:00Z"));

    if !order.item_number.is_empty() {
        record_text_fact(db, &entity_id, &pred_item_nr.id, &order.item_number, observed_at.as_deref());
    }
    if let Some(ref iso) = order.iso_date {
        record_text_fact(db, &entity_id, &pred_date.id, iso, observed_at.as_deref());
    }
    if let Some(num) = order.total_numeric {
        let non_eur_note = if !order.total.is_empty()
            && !order.total.to_uppercase().contains("EUR")
            && !order.total.contains('€')
        {
            Some(format!("Original: {}", order.total))
        } else {
            None
        };
        let _ = db.record_fact(RecordFactInput {
            subject_id: entity_id.clone(),
            predicate_id: pred_preis.id.clone(),
            value_number: Some(num),
            value_text: None,
            value_bool: None,
            value_entity_id: None,
            observed_at: observed_at.clone(),
            note: non_eur_note,
            meta_json: None,
            supersedes_fact_id: None,
        });
    }
    let platform = if order.source == "etsy" { "Etsy" } else { "eBay" };
    record_text_fact(db, &entity_id, &pred_platform.id, platform, observed_at.as_deref());
    if !order.seller.is_empty() {
        record_text_fact(db, &entity_id, &pred_seller.id, &order.seller, observed_at.as_deref());
    }
    if !order.url.is_empty() {
        record_text_fact(db, &entity_id, &pred_url.id, &order.url, observed_at.as_deref());
    }
    if !order.year.is_empty() && order.year != "unknown" {
        record_text_fact(db, &entity_id, &pred_year.id, &order.year, observed_at.as_deref());
    }
    record_text_fact(db, &entity_id, &pred_bot.id, ARCHIVER_BOT_VERSION, observed_at.as_deref());

    Ok(ArchiveOrderResponse {
        entity_id,
        title: order.title.clone(),
        source: order.source.clone(),
        updated,
        seller: order.seller.clone(),
        total: order.total.clone(),
        purchase_date: order.iso_date.clone(),
        item_number: order.item_number.clone(),
        order_number: order.order_number.clone(),
        url: order.url.clone(),
        attachments_created,
        warnings,
    })
}

fn record_text_fact(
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

fn find_or_create_artikel_type(db: &SeshatDb) -> Result<String, String> {
    let types = db.list_type_badges().map_err(|e| e.to_string())?;
    if let Some(found) = types
        .iter()
        .find(|t| t.title.eq_ignore_ascii_case("artikel"))
    {
        return Ok(found.id.clone());
    }
    let created = db
        .create_entity(CreateEntityInput {
            kind: EntityKind::Type,
            title: "Artikel".into(),
            icon: Some("🛒".into()),
            color: None,
            type_ids: None,
            doc_json: None,
        })
        .map_err(|e| e.to_string())?;
    Ok(created.id)
}

fn find_or_create_pred(
    db: &SeshatDb,
    aliases: &[&str],
    title: &str,
    icon: &str,
    value_type: ValueType,
    unit: Option<&str>,
    artikel_type_id: &str,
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
        temporal_mode: TemporalMode::Fixed,
        unit: unit.map(str::to_string),
        default_for_type_id: Some(artikel_type_id.to_string()),
        default_for_type_ids: Some(vec![artikel_type_id.to_string()]),
        target_type_id: None,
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

fn find_existing_article(
    db: &SeshatDb,
    artikel_type_id: &str,
    pred_item_nr_id: &str,
    pred_url_id: &str,
    item_number: &str,
    url: &str,
) -> Result<Option<String>, String> {
    let item_nr = item_number.trim();
    if !item_nr.is_empty() {
        return db
            .find_entity_id_by_text_fact(artikel_type_id, pred_item_nr_id, item_nr)
            .map_err(|e| e.to_string());
    }
    let url_trimmed = url.trim();
    if !url_trimmed.is_empty() {
        return db
            .find_entity_id_by_text_fact(artikel_type_id, pred_url_id, url_trimmed)
            .map_err(|e| e.to_string());
    }
    Ok(None)
}

fn build_order_tiptap_doc(order: &ParsedOrder, attached_images: &[(String, String)]) -> JsonValue {
    let mut blocks: Vec<JsonValue> = Vec::new();

    let display_date = order
        .iso_date
        .as_deref()
        .and_then(|iso| NaiveDate::parse_from_str(iso, "%Y-%m-%d").ok())
        .map(|d| d.format("%d.%m.%Y").to_string())
        .unwrap_or_else(|| {
            if order.raw_date.is_empty() {
                "Unbekannt".into()
            } else {
                order.raw_date.clone()
            }
        });

    let platform_label = if order.source == "etsy" { "Etsy" } else { "eBay" };

    blocks.push(json!({
        "type": "heading",
        "attrs": { "level": 2 },
        "content": [{ "type": "text", "text": format!("Bestelldetails ({platform_label})") }]
    }));

    let mut rows: Vec<(&str, String)> = vec![
        ("Datum", display_date),
        ("Plattform", platform_label.to_string()),
    ];
    if !order.seller.is_empty() {
        rows.push(("Verkäufer", order.seller.clone()));
    }
    rows.push(("Artikel", order.title.clone()));
    if !order.item_number.is_empty() {
        rows.push(("Artikelnummer", order.item_number.clone()));
    }
    if !order.order_number.is_empty() {
        rows.push(("Bestellnummer", order.order_number.clone()));
    }
    if !order.price.is_empty() {
        rows.push(("Preis", order.price.clone()));
    }
    if !order.shipping.is_empty() {
        rows.push(("Versand", order.shipping.clone()));
    }
    if !order.tax.is_empty() && order.tax != "0.00 EUR" {
        rows.push(("MwSt.", order.tax.clone()));
    }
    if !order.discount.is_empty() && order.discount != "0.00 EUR" {
        rows.push(("Rabatt", order.discount.clone()));
    }
    if !order.total.is_empty() {
        rows.push(("GESAMT", order.total.clone()));
    }
    if !order.url.is_empty() {
        rows.push(("Link", order.url.clone()));
    }

    let list_items: Vec<JsonValue> = rows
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

    blocks.push(json!({
        "type": "bulletList",
        "content": list_items
    }));

    if !attached_images.is_empty() {
        blocks.push(json!({
            "type": "heading",
            "attrs": { "level": 3 },
            "content": [{ "type": "text", "text": "Bilder" }]
        }));
        for (att_id, filename) in attached_images {
            blocks.push(json!({
                "type": "seshatImage",
                "attrs": {
                    "attachmentId": att_id,
                    "filename": filename,
                    "caption": ""
                }
            }));
        }
    }

    if !order.description.is_empty() && order.description != order.title {
        blocks.push(json!({
            "type": "heading",
            "attrs": { "level": 3 },
            "content": [{ "type": "text", "text": "Beschreibung" }]
        }));
        blocks.push(json!({
            "type": "paragraph",
            "content": [{ "type": "text", "text": order.description }]
        }));
    }

    blocks.push(json!({ "type": "paragraph" }));

    json!({
        "type": "doc",
        "content": blocks
    })
}

// ==================== Generic Web Page Clipper ====================

pub fn build_clip_content_blocks(
    content_html: Option<&str>,
    content_text: Option<&str>,
) -> Vec<JsonValue> {
    let mut content_blocks = if let Some(html) = content_html.filter(|s| !s.trim().is_empty()) {
        html_to_tiptap_blocks(html)
    } else {
        Vec::new()
    };

    if content_blocks.is_empty() {
        if let Some(text) = content_text.filter(|s| !s.trim().is_empty()) {
            for para in text.split("\n\n").take(MAX_CLIP_BLOCKS) {
                let cleaned = collapse_ws(para);
                if !cleaned.is_empty() {
                    content_blocks.push(json!({
                        "type": "paragraph",
                        "content": [{ "type": "text", "text": cleaned }]
                    }));
                }
            }
        }
    }
    content_blocks
}

pub fn save_clipped_page_to_seshat(
    db: &SeshatDb,
    req: &ClipPageRequest,
    images: &[DownloadedImage],
    warnings: Vec<String>,
) -> Result<ClipPageResponse, String> {
    save_clipped_page_to_seshat_with_blocks(db, req, images, warnings, None)
}

pub fn save_clipped_page_to_seshat_with_blocks(
    db: &SeshatDb,
    req: &ClipPageRequest,
    images: &[DownloadedImage],
    mut warnings: Vec<String>,
    preparsed_blocks: Option<Vec<JsonValue>>,
) -> Result<ClipPageResponse, String> {
    let url = req.url.trim().to_string();
    let requested_type = req
        .type_name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("Webclip");
    let (type_id, type_title, type_icon) = find_or_create_clip_type(db, requested_type)?;

    let pred_url = find_or_create_pred(db, &["url", "link"], "URL", "🔗", ValueType::Text, None, &type_id)?;
    let pred_source = find_or_create_pred(
        db,
        &["quelle", "source", "website"],
        "Quelle",
        "🌐",
        ValueType::Text,
        None,
        &type_id,
    )?;
    let pred_author = find_or_create_pred(
        db,
        &["autor", "author", "verfasser"],
        "Autor",
        "✍️",
        ValueType::Text,
        None,
        &type_id,
    )?;

    let title = req
        .title
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| {
            url.trim_start_matches("https://")
                .trim_start_matches("http://")
                .chars()
                .take(80)
                .collect()
        });

    let site_name = req
        .site_name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .or_else(|| extract_host_from_url(&url));

    let existing_id = find_existing_entity_by_url(db, &pred_url.id, &url)?;
    let mut existing_detail = None;
    let (entity_id, updated) = if let Some(eid) = existing_id {
        // Ensure target type is attached (fetch detail once and reuse for attachment dedup below)
        if let Ok(detail) = db.get_entity_detail(&eid) {
            if !detail.types.iter().any(|t| t.id == type_id) {
                let _ = db.toggle_entity_type(&eid, &type_id);
            }
            existing_detail = Some(detail);
        }
        (eid, true)
    } else {
        let created = db
            .create_entity(CreateEntityInput {
                kind: EntityKind::Object,
                title: title.clone(),
                icon: Some(type_icon),
                color: None,
                type_ids: Some(vec![type_id.clone()]),
                doc_json: None,
            })
            .map_err(|e| e.to_string())?;
        (created.id, false)
    };

    // Upload images as deduplicated attachments
    let mut existing_att_hashes: HashSet<String> = HashSet::new();
    let mut attached_images: Vec<(String, String)> = Vec::new();
    if let Some(detail) = existing_detail.as_ref() {
        for att in &detail.attachments {
            if let Ok(data) = db.get_attachment_data(&att.id) {
                if let Ok(raw) = seshat_core::util::base64_decode(&data.data_base64) {
                    existing_att_hashes.insert(sha256_hex(&raw));
                }
            }
            if att.mime_type.starts_with("image/") {
                attached_images.push((att.id.clone(), att.filename.clone()));
            }
        }
    }

    let mut attachments_created = 0usize;
    for img in images {
        if existing_att_hashes.contains(&img.sha256) {
            continue;
        }
        match db.add_attachment(AddAttachmentInput {
            entity_id: entity_id.clone(),
            fact_id: None,
            filename: img.filename.clone(),
            mime_type: img.mime_type.clone(),
            data_base64: base64_encode(&img.bytes),
            note: None,
        }) {
            Ok(meta) => {
                attachments_created += 1;
                attached_images.push((meta.id, meta.filename));
            }
            Err(e) => warnings.push(format!("Bildanhang fehlgeschlagen ({}): {e}", img.filename)),
        }
    }

    // Build rich TipTap document from clipped HTML or plain text
    let mut blocks: Vec<JsonValue> = Vec::new();

    // Source metadata callout at top (with visible, clickable full URL)
    let source_label = site_name.as_deref().unwrap_or(&url);
    let mut meta_inline: Vec<JsonValue> = vec![
        json!({ "type": "text", "text": "Quelle: ", "marks": [{ "type": "bold" }] }),
        json!({ "type": "text", "text": source_label }),
    ];
    if let Some(author) = req
        .author
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case(source_label))
    {
        meta_inline.push(json!({ "type": "text", "text": format!(" · Autor: {author}") }));
    }
    let today_str = Local::now().format("%d.%m.%Y").to_string();
    meta_inline.push(json!({ "type": "text", "text": format!(" · Geclippt am {today_str}") }));

    let mut callout_content: Vec<JsonValue> = vec![json!({
        "type": "paragraph",
        "content": meta_inline,
    })];
    if !url.is_empty() {
        callout_content.push(json!({
            "type": "paragraph",
            "content": [
                { "type": "text", "text": "Link: ", "marks": [{ "type": "bold" }] },
                {
                    "type": "text",
                    "text": url,
                    "marks": [{ "type": "link", "attrs": { "href": url, "target": "_blank", "rel": "noopener noreferrer" } }]
                }
            ]
        }));
    }

    blocks.push(json!({
        "type": "seshatCallout",
        "attrs": { "tone": "info", "emoji": "🌐" },
        "content": callout_content
    }));

    if let Some(excerpt) = req.excerpt.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        blocks.push(json!({
            "type": "blockquote",
            "content": [{ "type": "paragraph", "content": [{ "type": "text", "text": excerpt }] }]
        }));
    }

    let content_blocks = preparsed_blocks.unwrap_or_else(|| {
        build_clip_content_blocks(req.content_html.as_deref(), req.content_text.as_deref())
    });

    // Intelligent incremental append for existing AI chats (Gemini, ChatGPT, Claude, Perplexity):
    // Preserves all user annotations, @-mentions, custom title, and older lazy-loaded turns,
    // and appends ONLY genuinely new conversation turns at the bottom.
    if let Some(existing_det) = existing_detail.as_ref() {
        if let Some(merged) = merge_existing_ai_chat_doc(
            &existing_det.entity.doc_json,
            &content_blocks,
            &url,
            &attached_images,
        ) {
            let block_count = merged.blocks.len();
            if merged.doc_changed {
                db.update_entity(UpdateEntityInput {
                    id: entity_id.clone(),
                    title: None, // keep existing (possibly user-customized) title
                    icon: None,
                    color: None,
                    doc_json: Some(json!({ "type": "doc", "content": merged.blocks })),
                    archived: None,
                })
                .map_err(|e| e.to_string())?;
            }

            return Ok(ClipPageResponse {
                entity_id,
                title: existing_det.entity.title.clone(),
                type_name: type_title,
                url,
                updated: true,
                attachments_created,
                block_count,
                warnings,
                appended_turns: merged.appended_turns,
                unchanged: merged.appended_turns == 0 && attachments_created == 0,
            });
        }
    }

    blocks.extend(content_blocks);

    if !attached_images.is_empty() {
        blocks.push(json!({
            "type": "heading",
            "attrs": { "level": 3 },
            "content": [{ "type": "text", "text": "Bilder" }]
        }));
        for (att_id, filename) in &attached_images {
            blocks.push(json!({
                "type": "seshatImage",
                "attrs": {
                    "attachmentId": att_id,
                    "filename": filename,
                    "caption": ""
                }
            }));
        }
    }

    blocks.push(json!({ "type": "paragraph" }));
    let block_count = blocks.len();

    db.update_entity(UpdateEntityInput {
        id: entity_id.clone(),
        title: Some(title.clone()),
        icon: None,
        color: None,
        doc_json: Some(json!({ "type": "doc", "content": blocks })),
        archived: None,
    })
    .map_err(|e| e.to_string())?;

    record_text_fact(db, &entity_id, &pred_url.id, &url, None);
    if let Some(ref src) = site_name {
        record_text_fact(db, &entity_id, &pred_source.id, src, None);
    }
    if let Some(author) = req.author.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        record_text_fact(db, &entity_id, &pred_author.id, author, None);
    }

    Ok(ClipPageResponse {
        entity_id,
        title,
        type_name: type_title,
        url,
        updated,
        attachments_created,
        block_count,
        warnings,
        appended_turns: 0,
        unchanged: false,
    })
}

fn find_or_create_clip_type(db: &SeshatDb, name: &str) -> Result<(String, String, String), String> {
    let types = db.list_type_badges().map_err(|e| e.to_string())?;
    if let Some(found) = types.iter().find(|t| t.title.eq_ignore_ascii_case(name)) {
        return Ok((found.id.clone(), found.title.clone(), found.icon.clone()));
    }
    let icon = match name.to_lowercase().as_str() {
        "page" => "📄",
        "rezept" | "recipe" => "🍳",
        "artikel" | "article" => "📰",
        "ki-chat" | "ai-chat" | "chat" => "🤖",
        "kommunikation" | "communication" => "💬",
        _ => "🌐",
    };
    let created = db
        .create_entity(CreateEntityInput {
            kind: EntityKind::Type,
            title: name.to_string(),
            icon: Some(icon.into()),
            color: None,
            type_ids: None,
            doc_json: None,
        })
        .map_err(|e| e.to_string())?;
    Ok((created.id, created.title, created.icon))
}

fn canonicalize_ai_chat_url(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    let without_frag = trimmed.split('#').next().unwrap_or(trimmed);
    let without_query = without_frag.split('?').next().unwrap_or(without_frag);
    let clean = without_query.trim_end_matches('/');
    let rest = clean
        .strip_prefix("https://")
        .or_else(|| clean.strip_prefix("http://"))?;
    let mut parts = rest.splitn(2, '/');
    let host = parts.next()?.to_ascii_lowercase();
    let path = parts.next().unwrap_or("").trim_end_matches('/');

    if host == "gemini.google.com" {
        // Normalize account-scoped URLs like /u/0/app/<id> -> /app/<id>
        let segs: Vec<&str> = path.split('/').filter(|s| !s.is_empty()).collect();
        let norm_path = if segs.len() >= 4
            && segs[0] == "u"
            && segs[1].chars().all(|c| c.is_ascii_digit())
            && segs[2] == "app"
        {
            format!("app/{}", segs[3..].join("/"))
        } else {
            segs.join("/")
        };
        if norm_path.starts_with("app/") && norm_path.len() > 4 {
            return Some(format!("https://gemini.google.com/{norm_path}"));
        }
        return None;
    }

    if host == "chatgpt.com" || host == "chat.openai.com" {
        if path.starts_with("c/") && path.len() > 2 {
            return Some(format!("https://chatgpt.com/{path}"));
        }
        return None;
    }

    if host == "claude.ai" {
        if path.starts_with("chat/") && path.len() > 5 {
            return Some(format!("https://claude.ai/{path}"));
        }
        return None;
    }

    if host == "perplexity.ai" || host == "www.perplexity.ai" {
        if path.starts_with("search/") && path.len() > 7 {
            return Some(format!("https://www.perplexity.ai/{path}"));
        }
        return None;
    }

    None
}

fn find_existing_entity_by_url(
    db: &SeshatDb,
    pred_url_id: &str,
    url: &str,
) -> Result<Option<String>, String> {
    if let Some(exact) = db
        .find_entity_id_by_url_fact(pred_url_id, url)
        .map_err(|e| e.to_string())?
    {
        return Ok(Some(exact));
    }

    if let Some(target_canon) = canonicalize_ai_chat_url(url) {
        let rows = db
            .list_active_url_facts(pred_url_id)
            .map_err(|e| e.to_string())?;
        for (entity_id, stored_url) in rows {
            if canonicalize_ai_chat_url(&stored_url).as_deref() == Some(target_canon.as_str()) {
                return Ok(Some(entity_id));
            }
        }
    }

    Ok(None)
}

#[derive(Debug, Clone)]
struct AiTurnBlock {
    role: &'static str,
    body_norm: String,
    blocks: Vec<JsonValue>,
}

struct MergedAiChatDoc {
    blocks: Vec<JsonValue>,
    appended_turns: usize,
    doc_changed: bool,
}

fn normalize_turn_text(s: &str) -> String {
    s.split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase()
}

fn ai_turn_heading_role(block: &JsonValue) -> Option<&'static str> {
    if block.get("type").and_then(|t| t.as_str()) != Some("heading") {
        return None;
    }
    let level = block
        .get("attrs")
        .and_then(|a| a.get("level"))
        .and_then(|l| l.as_u64())
        .unwrap_or(0);
    if level != 2 {
        return None;
    }
    let txt = seshat_core::util::extract_doc_text(block);
    let trimmed = txt.trim();
    if trimmed.starts_with("🧑") || trimmed.starts_with("👤") {
        Some("user")
    } else if trimmed.starts_with("🤖") {
        Some("assistant")
    } else {
        None
    }
}

fn is_empty_paragraph(block: &JsonValue) -> bool {
    if block.get("type").and_then(|t| t.as_str()) != Some("paragraph") {
        return false;
    }
    match block.get("content") {
        None => true,
        Some(JsonValue::Array(arr)) => arr.is_empty(),
        _ => false,
    }
}

fn split_tiptap_ai_turns(blocks: &[JsonValue]) -> Vec<AiTurnBlock> {
    let mut turns: Vec<AiTurnBlock> = Vec::new();
    let mut cur_role: Option<&'static str> = None;
    let mut cur_blocks: Vec<JsonValue> = Vec::new();

    let flush = |turns: &mut Vec<AiTurnBlock>, role: &'static str, mut blk: Vec<JsonValue>| {
        while blk.len() > 1 && is_empty_paragraph(blk.last().unwrap()) {
            blk.pop();
        }
        let body_text = blk
            .iter()
            .skip(1)
            .map(seshat_core::util::extract_doc_text)
            .collect::<Vec<_>>()
            .join(" ");
        turns.push(AiTurnBlock {
            role,
            body_norm: normalize_turn_text(&body_text),
            blocks: blk,
        });
    };

    for block in blocks {
        if let Some(role) = ai_turn_heading_role(block) {
            if let Some(prev_role) = cur_role.take() {
                flush(&mut turns, prev_role, std::mem::take(&mut cur_blocks));
            }
            cur_role = Some(role);
            cur_blocks.push(block.clone());
            continue;
        }
        if let Some(role) = cur_role {
            // Stop collecting turns before a continuation divider or auto-appended "Bilder" section
            let kind = block.get("type").and_then(|t| t.as_str()).unwrap_or("");
            if kind == "horizontalRule" {
                flush(&mut turns, role, std::mem::take(&mut cur_blocks));
                cur_role = None;
                continue;
            }
            if kind == "heading" {
                let h_txt = seshat_core::util::extract_doc_text(block);
                if h_txt.trim().eq_ignore_ascii_case("bilder") {
                    flush(&mut turns, role, std::mem::take(&mut cur_blocks));
                    cur_role = None;
                    continue;
                }
            }
            cur_blocks.push(block.clone());
        }
    }
    if let Some(role) = cur_role {
        flush(&mut turns, role, cur_blocks);
    }

    turns
}

fn turn_matches(existing: &AiTurnBlock, incoming: &AiTurnBlock) -> bool {
    if existing.role != incoming.role {
        return false;
    }
    let a = existing.body_norm.as_str();
    let b = incoming.body_norm.as_str();
    if a == b {
        return true;
    }
    if a.is_empty() || b.is_empty() {
        return false;
    }
    // Tolerate user annotations added inside an existing turn in Seshat
    // (or slight HTML-to-text spacing diffs) for non-trivial turns.
    let min_len = a.len().min(b.len());
    if min_len >= 24 && (a.contains(b) || b.contains(a)) {
        return true;
    }
    let prefix_a: String = a.chars().take(80).collect();
    let prefix_b: String = b.chars().take(80).collect();
    prefix_a.chars().count() >= 32 && prefix_a == prefix_b
}

/// Finds the starting index in `incoming` of turns that are strictly newer than `existing`.
/// Uses sequence-aware tail anchoring so:
/// - repeated short user prompts ("ja bitte") later in the chat are NOT dropped,
/// - lazy-loaded browser DOMs (missing oldest turns at the top) still align cleanly,
/// - manual edits/annotations inside the last existing turn don't cause duplicate re-appends.
fn find_new_turns_start_index(existing: &[AiTurnBlock], incoming: &[AiTurnBlock]) -> usize {
    if existing.is_empty() || incoming.is_empty() {
        return 0;
    }
    let last_e = existing.len() - 1;

    // 1. Best match: anchor the last TWO existing turns consecutively in `incoming` (rightmost)
    if existing.len() >= 2 && incoming.len() >= 2 {
        for j in (1..incoming.len()).rev() {
            if turn_matches(&existing[last_e], &incoming[j])
                && turn_matches(&existing[last_e - 1], &incoming[j - 1])
            {
                return j + 1;
            }
        }
    }

    // 2. Anchor the single last existing turn (rightmost)
    for j in (0..incoming.len()).rev() {
        if turn_matches(&existing[last_e], &incoming[j]) {
            return j + 1;
        }
    }

    // 3. Fallback: if user heavily edited the very last turn in Seshat, anchor `existing[last - 1]`
    // and skip `incoming[j + 1]` if it has the same role as `existing[last]`
    if existing.len() >= 2 {
        for j in (0..incoming.len()).rev() {
            if turn_matches(&existing[last_e - 1], &incoming[j]) {
                if j + 1 < incoming.len() && incoming[j + 1].role == existing[last_e].role {
                    return j + 2;
                }
                return j + 1;
            }
        }
    }

    // 4. General fallback: find the rightmost turn in `incoming` that matches ANY earlier existing turn
    for e_idx in (0..existing.len()).rev() {
        for j in (0..incoming.len()).rev() {
            if turn_matches(&existing[e_idx], &incoming[j]) {
                let remaining_existing = last_e - e_idx;
                return (j + 1 + remaining_existing).min(incoming.len());
            }
        }
    }

    0
}

fn ensure_callout_has_visible_link(blocks: &mut [JsonValue], url: &str) -> bool {
    if url.trim().is_empty() {
        return false;
    }
    let Some(first) = blocks.first_mut() else {
        return false;
    };
    if first.get("type").and_then(|t| t.as_str()) != Some("seshatCallout") {
        return false;
    }
    let text = seshat_core::util::extract_doc_text(first);
    if text.contains(url) {
        return false;
    }
    if let Some(arr) = first.get_mut("content").and_then(|c| c.as_array_mut()) {
        arr.push(json!({
            "type": "paragraph",
            "content": [
                { "type": "text", "text": "Link: ", "marks": [{ "type": "bold" }] },
                {
                    "type": "text",
                    "text": url,
                    "marks": [{ "type": "link", "attrs": { "href": url, "target": "_blank", "rel": "noopener noreferrer" } }]
                }
            ]
        }));
        return true;
    }
    false
}

fn merge_existing_ai_chat_doc(
    existing_doc: &JsonValue,
    incoming_blocks: &[JsonValue],
    url: &str,
    _attached_images: &[(String, String)],
) -> Option<MergedAiChatDoc> {
    let existing_blocks = existing_doc
        .get("content")
        .and_then(|c| c.as_array())?
        .clone();
    let existing_turns = split_tiptap_ai_turns(&existing_blocks);
    let incoming_turns = split_tiptap_ai_turns(incoming_blocks);

    // Only activate intelligent append when both existing and incoming docs contain AI chat turns
    if existing_turns.is_empty() || incoming_turns.is_empty() {
        return None;
    }

    let start_idx = find_new_turns_start_index(&existing_turns, &incoming_turns);
    let new_turns = &incoming_turns[start_idx..];

    let mut merged_blocks = existing_blocks;
    let added_link = ensure_callout_has_visible_link(&mut merged_blocks, url);

    if new_turns.is_empty() {
        return Some(MergedAiChatDoc {
            blocks: merged_blocks,
            appended_turns: 0,
            doc_changed: added_link,
        });
    }

    // Trim trailing empty paragraphs before appending continuation
    while merged_blocks.last().is_some_and(is_empty_paragraph) {
        merged_blocks.pop();
    }

    let now_label = Local::now().format("%d.%m.%Y %H:%M").to_string();
    let msg_word = if new_turns.len() == 1 {
        "neue Nachricht"
    } else {
        "neue Nachrichten"
    };
    merged_blocks.push(json!({ "type": "horizontalRule" }));
    merged_blocks.push(json!({
        "type": "paragraph",
        "content": [{
            "type": "text",
            "text": format!("Ergänzt am {now_label} (+{} {msg_word})", new_turns.len()),
            "marks": [{ "type": "italic" }]
        }]
    }));

    for turn in new_turns {
        merged_blocks.extend(turn.blocks.iter().cloned());
    }
    merged_blocks.push(json!({ "type": "paragraph" }));

    Some(MergedAiChatDoc {
        blocks: merged_blocks,
        appended_turns: new_turns.len(),
        doc_changed: true,
    })
}

fn collapse_ws(s: &str) -> String {
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn extract_host_from_url(url: &str) -> Option<String> {
    let without_proto = url
        .trim()
        .strip_prefix("https://")
        .or_else(|| url.trim().strip_prefix("http://"))?;
    let host = without_proto.split('/').next()?.split(':').next()?.trim();
    if host.is_empty() {
        None
    } else {
        Some(host.trim_start_matches("www.").to_string())
    }
}

fn li_selector() -> &'static Selector {
    static SEL: OnceLock<Selector> = OnceLock::new();
    SEL.get_or_init(|| Selector::parse("li").unwrap())
}

fn tr_selector() -> &'static Selector {
    static SEL: OnceLock<Selector> = OnceLock::new();
    SEL.get_or_init(|| Selector::parse("tr").unwrap())
}

fn truncate_utf8_bytes(s: &str, max_bytes: usize) -> &str {
    if s.len() <= max_bytes {
        return s;
    }
    let mut end = max_bytes;
    while end > 0 && !s.is_char_boundary(end) {
        end -= 1;
    }
    &s[..end]
}

fn html_to_tiptap_blocks(html: &str) -> Vec<JsonValue> {
    let bounded = truncate_utf8_bytes(html, MAX_CLIP_HTML_BYTES);
    let doc = Html::parse_fragment(bounded);
    let mut blocks = Vec::new();
    let mut nodes_visited = 0usize;
    for child in doc.tree.root().children() {
        if let Some(el) = ElementRef::wrap(child) {
            collect_html_blocks(el, &mut blocks, 0, &mut nodes_visited);
        }
    }
    blocks
}

fn collect_html_blocks(
    el: ElementRef<'_>,
    out: &mut Vec<JsonValue>,
    depth: usize,
    nodes_visited: &mut usize,
) {
    if depth > MAX_HTML_BLOCK_DEPTH
        || out.len() >= MAX_CLIP_BLOCKS
        || *nodes_visited >= MAX_HTML_NODES_VISITED
    {
        return;
    }
    *nodes_visited += 1;
    let tag = el.value().name().to_lowercase();
    if matches!(
        tag.as_str(),
        "script"
            | "style"
            | "noscript"
            | "svg"
            | "iframe"
            | "form"
            | "nav"
            | "footer"
            | "button"
            | "input"
            | "template"
    ) {
        return;
    }

    match tag.as_str() {
        "h1" | "h2" | "h3" | "h4" | "h5" | "h6" => {
            let level = tag[1..].parse::<u64>().unwrap_or(2).clamp(1, 3);
            let txt = clean_element_text(el);
            if !txt.is_empty() {
                out.push(json!({
                    "type": "heading",
                    "attrs": { "level": level },
                    "content": [{ "type": "text", "text": txt }]
                }));
            }
        }
        "p" => {
            let inlines = collect_html_inlines(el, &[], 0, nodes_visited);
            if !inlines.is_empty() {
                out.push(json!({ "type": "paragraph", "content": inlines }));
            }
        }
        "ul" | "ol" => {
            let li_sel = li_selector();
            let mut items = Vec::new();
            for li in el.children().filter_map(ElementRef::wrap).take(120) {
                if *nodes_visited >= MAX_HTML_NODES_VISITED {
                    break;
                }
                if li.value().name().eq_ignore_ascii_case("li") {
                    let inlines = collect_html_inlines(li, &[], 0, nodes_visited);
                    if !inlines.is_empty() {
                        items.push(json!({
                            "type": "listItem",
                            "content": [{ "type": "paragraph", "content": inlines }]
                        }));
                    }
                }
            }
            if items.is_empty() {
                for li in el.select(li_sel).take(120) {
                    if *nodes_visited >= MAX_HTML_NODES_VISITED {
                        break;
                    }
                    let inlines = collect_html_inlines(li, &[], 0, nodes_visited);
                    if !inlines.is_empty() {
                        items.push(json!({
                            "type": "listItem",
                            "content": [{ "type": "paragraph", "content": inlines }]
                        }));
                    }
                }
            }
            if !items.is_empty() {
                let list_type = if tag == "ol" { "orderedList" } else { "bulletList" };
                out.push(json!({ "type": list_type, "content": items }));
            }
        }
        "blockquote" => {
            let txt = clean_element_text(el);
            if !txt.is_empty() {
                out.push(json!({
                    "type": "blockquote",
                    "content": [{ "type": "paragraph", "content": [{ "type": "text", "text": txt }] }]
                }));
            }
        }
        "pre" => {
            let code_txt = el.text().collect::<String>();
            let trimmed = code_txt.trim_matches('\n');
            if !trimmed.trim().is_empty() {
                out.push(json!({
                    "type": "codeBlock",
                    "content": [{ "type": "text", "text": trimmed }]
                }));
            }
        }
        "hr" => {
            out.push(json!({ "type": "horizontalRule" }));
        }
        "table" => {
            let tr_sel = tr_selector();
            let mut rows = Vec::new();
            for tr in el.select(tr_sel).take(80) {
                let mut cells = Vec::new();
                for cell in tr.children().filter_map(ElementRef::wrap) {
                    let cname = cell.value().name().to_lowercase();
                    if cname == "th" || cname == "td" {
                        let txt = clean_element_text(cell);
                        let cell_type = if cname == "th" { "tableHeader" } else { "tableCell" };
                        let content = if txt.is_empty() {
                            vec![json!({ "type": "paragraph" })]
                        } else {
                            vec![json!({ "type": "paragraph", "content": [{ "type": "text", "text": txt }] })]
                        };
                        cells.push(json!({ "type": cell_type, "content": content }));
                    }
                }
                if !cells.is_empty() {
                    rows.push(json!({ "type": "tableRow", "content": cells }));
                }
            }
            if !rows.is_empty() {
                out.push(json!({ "type": "table", "content": rows }));
            }
        }
        _ => {
            let mut has_block_child = false;
            for child in el.children().filter_map(ElementRef::wrap) {
                let cname = child.value().name().to_lowercase();
                if is_html_block_tag(&cname) {
                    has_block_child = true;
                    break;
                }
            }
            if has_block_child {
                let mut pending_inlines: Vec<JsonValue> = Vec::new();
                let flush_inlines = |pending: &mut Vec<JsonValue>, out: &mut Vec<JsonValue>| {
                    if !pending.is_empty() {
                        out.push(json!({ "type": "paragraph", "content": std::mem::take(pending) }));
                    }
                };
                for child in el.children() {
                    if *nodes_visited >= MAX_HTML_NODES_VISITED || out.len() >= MAX_CLIP_BLOCKS {
                        break;
                    }
                    match child.value() {
                        scraper::node::Node::Element(elem) => {
                            let Some(child_el) = ElementRef::wrap(child) else {
                                continue;
                            };
                            let cname = elem.name().to_lowercase();
                            if matches!(
                                cname.as_str(),
                                "script"
                                    | "style"
                                    | "noscript"
                                    | "svg"
                                    | "iframe"
                                    | "form"
                                    | "nav"
                                    | "footer"
                                    | "button"
                                    | "input"
                                    | "template"
                            ) {
                                continue;
                            }
                            if is_html_block_tag(&cname) {
                                flush_inlines(&mut pending_inlines, out);
                                collect_html_blocks(child_el, out, depth + 1, nodes_visited);
                            } else {
                                collect_html_inlines_into(
                                    child_el,
                                    &[],
                                    0,
                                    nodes_visited,
                                    &mut pending_inlines,
                                );
                            }
                        }
                        scraper::node::Node::Text(t) => {
                            let collapsed = collapse_ws(t);
                            if !collapsed.is_empty() {
                                let prefix = if !pending_inlines.is_empty()
                                    && t.starts_with(char::is_whitespace)
                                {
                                    " "
                                } else {
                                    ""
                                };
                                let suffix = if t.ends_with(char::is_whitespace) { " " } else { "" };
                                pending_inlines.push(json!({
                                    "type": "text",
                                    "text": format!("{prefix}{collapsed}{suffix}")
                                }));
                            }
                        }
                        _ => {}
                    }
                }
                flush_inlines(&mut pending_inlines, out);
            } else {
                let inlines = collect_html_inlines(el, &[], 0, nodes_visited);
                if !inlines.is_empty() {
                    out.push(json!({ "type": "paragraph", "content": inlines }));
                }
            }
        }
    }
}

fn is_html_block_tag(name: &str) -> bool {
    name.contains('-')
        || matches!(
            name,
            "p" | "div"
                | "section"
                | "article"
                | "main"
                | "aside"
                | "header"
                | "details"
                | "summary"
                | "h1"
                | "h2"
                | "h3"
                | "h4"
                | "h5"
                | "h6"
                | "ul"
                | "ol"
                | "li"
                | "dl"
                | "dt"
                | "dd"
                | "blockquote"
                | "pre"
                | "table"
                | "figure"
                | "figcaption"
                | "hr"
        )
}

fn collect_html_inlines(
    el: ElementRef<'_>,
    marks: &[JsonValue],
    depth: usize,
    nodes_visited: &mut usize,
) -> Vec<JsonValue> {
    let mut out = Vec::new();
    collect_html_inlines_into(el, marks, depth, nodes_visited, &mut out);
    out
}

fn collect_html_inlines_into(
    el: ElementRef<'_>,
    marks: &[JsonValue],
    depth: usize,
    nodes_visited: &mut usize,
    out: &mut Vec<JsonValue>,
) {
    if depth > MAX_HTML_INLINE_DEPTH
        || out.len() >= MAX_INLINE_NODES_PER_BLOCK
        || *nodes_visited >= MAX_HTML_NODES_VISITED
    {
        return;
    }
    *nodes_visited += 1;
    for child in el.children() {
        if out.len() >= MAX_INLINE_NODES_PER_BLOCK || *nodes_visited >= MAX_HTML_NODES_VISITED {
            break;
        }
        match child.value() {
            scraper::node::Node::Text(t) => {
                let collapsed = collapse_ws(t);
                if !collapsed.is_empty() {
                    let prefix_space = if !out.is_empty() && t.starts_with(char::is_whitespace) {
                        " "
                    } else {
                        ""
                    };
                    let suffix_space = if t.ends_with(char::is_whitespace) { " " } else { "" };
                    let text_val = format!("{prefix_space}{collapsed}{suffix_space}");
                    if marks.is_empty() {
                        out.push(json!({ "type": "text", "text": text_val }));
                    } else {
                        out.push(json!({ "type": "text", "text": text_val, "marks": marks }));
                    }
                }
            }
            scraper::node::Node::Element(elem) => {
                let Some(child_el) = ElementRef::wrap(child) else {
                    continue;
                };
                let tag = elem.name().to_lowercase();
                if matches!(
                    tag.as_str(),
                    "script" | "style" | "noscript" | "svg" | "button" | "template" | "input"
                ) {
                    continue;
                }
                if tag == "br" {
                    out.push(json!({ "type": "hardBreak" }));
                    continue;
                }
                let mut next_marks = marks.to_vec();
                match tag.as_str() {
                    "strong" | "b" => next_marks.push(json!({ "type": "bold" })),
                    "em" | "i" => next_marks.push(json!({ "type": "italic" })),
                    "s" | "del" | "strike" => next_marks.push(json!({ "type": "strike" })),
                    "code" => next_marks.push(json!({ "type": "code" })),
                    "a" => {
                        if let Some(href) = elem.attr("href").map(str::trim) {
                            if href.starts_with("https://") || href.starts_with("http://") {
                                next_marks.push(json!({
                                    "type": "link",
                                    "attrs": { "href": href, "target": "_blank", "rel": "noopener noreferrer" }
                                }));
                            }
                        }
                    }
                    _ => {}
                }
                collect_html_inlines_into(child_el, &next_marks, depth + 1, nodes_visited, out);
            }
            _ => {}
        }
    }
}

// ---------------------------------------------------------------------------
// Selective Browser History Import
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BrowserHistoryEntry {
    pub url: String,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub last_visit_time_ms: Option<f64>,
    #[serde(default)]
    pub visit_count: Option<u32>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryPreviewRequest {
    #[serde(default)]
    pub items: Vec<BrowserHistoryEntry>,
    #[serde(default = "default_true")]
    pub strip_tracking: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryPreviewItem {
    pub url: String,
    pub normalized_url: String,
    pub title: String,
    pub host: String,
    pub day_key: String,
    pub time_label: String,
    pub visit_count: u32,
    pub duplicate: bool,
    pub existing_entity_id: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryPreviewResponse {
    pub items: Vec<HistoryPreviewItem>,
    pub total: usize,
    pub duplicate_count: usize,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryImportRequest {
    #[serde(default)]
    pub items: Vec<BrowserHistoryEntry>,
    #[serde(default)]
    pub mode: Option<String>,
    #[serde(default)]
    pub type_name: Option<String>,
    #[serde(default = "default_true")]
    pub strip_tracking: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryImportResultItem {
    pub url: String,
    pub title: String,
    pub entity_id: String,
    pub entity_title: String,
    pub skipped_duplicate: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryImportResponse {
    pub imported_count: usize,
    pub skipped_count: usize,
    pub journal_days_updated: Vec<String>,
    pub items: Vec<HistoryImportResultItem>,
    pub primary_entity_id: Option<String>,
    pub primary_entity_title: Option<String>,
}

fn is_tracking_query_param(key: &str) -> bool {
    let k = key.to_ascii_lowercase();
    k.starts_with("utm_")
        || matches!(
            k.as_str(),
            "fbclid"
                | "gclid"
                | "dclid"
                | "msclkid"
                | "mc_cid"
                | "mc_eid"
                | "igshid"
                | "si"
                | "ref_src"
                | "ref_url"
                | "spm"
                | "_ga"
                | "_gl"
        )
}

pub fn normalize_history_url(raw: &str, strip_tracking: bool) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let mut parsed = reqwest::Url::parse(trimmed).ok()?;
    match parsed.scheme() {
        "http" | "https" => {}
        _ => return None,
    }
    if strip_tracking {
        let kept: Vec<(String, String)> = parsed
            .query_pairs()
            .filter(|(k, _)| !is_tracking_query_param(k))
            .map(|(k, v)| (k.into_owned(), v.into_owned()))
            .collect();
        if kept.is_empty() {
            parsed.set_query(None);
        } else {
            let mut qp = parsed.query_pairs_mut();
            qp.clear();
            for (k, v) in kept {
                qp.append_pair(&k, &v);
            }
            drop(qp);
        }
        parsed.set_fragment(None);
    }
    let out = parsed.to_string();
    if let Some(ai_canon) = canonicalize_ai_chat_url(&out) {
        return Some(ai_canon);
    }
    Some(out)
}

fn visit_local_date_and_time(ms: Option<f64>) -> (chrono::NaiveDate, String) {
    let dt_utc = ms
        .filter(|v| v.is_finite() && *v > 0.0)
        .and_then(|v| chrono::DateTime::from_timestamp_millis(v as i64))
        .unwrap_or_else(chrono::Utc::now);
    let local = dt_utc.with_timezone(&chrono::Local);
    (local.date_naive(), local.format("%H:%M").to_string())
}

fn is_ai_chat_url(url: &str) -> bool {
    canonicalize_ai_chat_url(url).is_some()
}

fn find_url_predicate_id(db: &SeshatDb) -> Option<String> {
    let preds = db.list_predicates().ok()?;
    preds
        .into_iter()
        .find(|p| {
            let slug = p.slug.to_ascii_lowercase();
            let title = p.title.to_ascii_lowercase();
            slug == "url" || slug == "link" || title == "url" || title == "link"
        })
        .map(|p| p.id)
}

fn collect_urls_in_doc_json(doc: &JsonValue, out: &mut HashSet<String>) {
    match doc {
        JsonValue::Object(map) => {
            if let Some(marks) = map.get("marks").and_then(|m| m.as_array()) {
                for mark in marks {
                    if mark.get("type").and_then(|t| t.as_str()) == Some("link") {
                        if let Some(href) = mark
                            .get("attrs")
                            .and_then(|a| a.get("href"))
                            .and_then(|h| h.as_str())
                        {
                            out.insert(href.to_string());
                            if let Some(norm) = normalize_history_url(href, true) {
                                out.insert(norm);
                            }
                        }
                    }
                }
            }
            for v in map.values() {
                collect_urls_in_doc_json(v, out);
            }
        }
        JsonValue::Array(arr) => {
            for v in arr {
                collect_urls_in_doc_json(v, out);
            }
        }
        _ => {}
    }
}

pub fn preview_browser_history(
    db: &SeshatDb,
    req: &HistoryPreviewRequest,
) -> Result<HistoryPreviewResponse, String> {
    let pred_url_id = find_url_predicate_id(db);
    let mut url_to_entity: std::collections::HashMap<String, String> =
        std::collections::HashMap::new();
    if let Some(pid) = pred_url_id.as_deref() {
        if let Ok(rows) = db.list_active_url_facts(pid) {
            for (entity_id, stored_url) in rows {
                url_to_entity
                    .entry(stored_url.clone())
                    .or_insert_with(|| entity_id.clone());
                if let Some(norm) = normalize_history_url(&stored_url, true) {
                    url_to_entity.entry(norm).or_insert_with(|| entity_id.clone());
                }
            }
        }
    }

    let mut seen_in_batch = HashSet::new();
    let mut items = Vec::new();
    let mut duplicate_count = 0usize;

    for raw in &req.items {
        let Some(norm_url) = normalize_history_url(&raw.url, req.strip_tracking) else {
            continue;
        };
        if !seen_in_batch.insert(norm_url.clone()) {
            continue;
        }
        let (date, time_label) = visit_local_date_and_time(raw.last_visit_time_ms);
        let day_key = date.format("%Y-%m-%d").to_string();
        let host = extract_host_from_url(&norm_url).unwrap_or_default();
        let title = raw
            .title
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .unwrap_or_else(|| {
                if !host.is_empty() {
                    host.clone()
                } else {
                    norm_url.clone()
                }
            });

        let existing_entity_id = url_to_entity
            .get(&norm_url)
            .or_else(|| url_to_entity.get(raw.url.trim()))
            .cloned();
        let duplicate = existing_entity_id.is_some();
        if duplicate {
            duplicate_count += 1;
        }

        items.push(HistoryPreviewItem {
            url: raw.url.trim().to_string(),
            normalized_url: norm_url,
            title,
            host,
            day_key,
            time_label,
            visit_count: raw.visit_count.unwrap_or(1),
            duplicate,
            existing_entity_id,
        });
    }

    let total = items.len();
    Ok(HistoryPreviewResponse {
        items,
        total,
        duplicate_count,
    })
}

fn append_history_items_to_journal_doc(
    doc: &JsonValue,
    entries: &[(String, String, String)], // (time_label, title, url)
) -> (JsonValue, usize, usize) {
    let mut blocks = doc
        .get("content")
        .and_then(|c| c.as_array())
        .cloned()
        .unwrap_or_default();

    let mut existing_urls = HashSet::new();
    collect_urls_in_doc_json(doc, &mut existing_urls);

    let mut new_list_items = Vec::new();
    let mut skipped = 0usize;
    for (time_label, title, url) in entries {
        let norm = normalize_history_url(url, true).unwrap_or_else(|| url.clone());
        if existing_urls.contains(url) || existing_urls.contains(&norm) {
            skipped += 1;
            continue;
        }
        existing_urls.insert(url.clone());
        existing_urls.insert(norm);
        new_list_items.push(json!({
            "type": "listItem",
            "content": [{
                "type": "paragraph",
                "content": [
                    { "type": "text", "text": format!("{time_label} · ") },
                    {
                        "type": "text",
                        "text": title,
                        "marks": [{
                            "type": "link",
                            "attrs": {
                                "href": url,
                                "target": "_blank",
                                "rel": "noopener noreferrer"
                            }
                        }]
                    }
                ]
            }]
        }));
    }

    let added = new_list_items.len();
    if added == 0 {
        return (doc.clone(), 0, skipped);
    }

    // Trim trailing empty paragraph before appending section if desired
    while blocks.last().map(is_empty_paragraph).unwrap_or(false) {
        blocks.pop();
    }

    // Find an existing "## Browser-Verlauf" heading
    let heading_idx = blocks.iter().position(|b| {
        b.get("type").and_then(|t| t.as_str()) == Some("heading")
            && seshat_core::util::extract_doc_text(b)
                .trim()
                .eq_ignore_ascii_case("browser-verlauf")
    });

    if let Some(h_idx) = heading_idx {
        // Insert into immediately following bulletList if present, else insert bulletList right after heading
        let next_idx = h_idx + 1;
        if let Some(next_block) = blocks.get_mut(next_idx) {
            if next_block.get("type").and_then(|t| t.as_str()) == Some("bulletList") {
                if let Some(arr) = next_block.get_mut("content").and_then(|c| c.as_array_mut()) {
                    arr.extend(new_list_items);
                }
            } else {
                blocks.insert(
                    next_idx,
                    json!({ "type": "bulletList", "content": new_list_items }),
                );
            }
        } else {
            blocks.push(json!({ "type": "bulletList", "content": new_list_items }));
        }
    } else {
        blocks.push(json!({
            "type": "heading",
            "attrs": { "level": 2 },
            "content": [{ "type": "text", "text": "Browser-Verlauf" }]
        }));
        blocks.push(json!({ "type": "bulletList", "content": new_list_items }));
    }

    blocks.push(json!({ "type": "paragraph" }));

    (
        json!({
            "type": "doc",
            "content": blocks
        }),
        added,
        skipped,
    )
}

pub fn import_browser_history_to_seshat(
    db: &SeshatDb,
    req: &HistoryImportRequest,
) -> Result<HistoryImportResponse, String> {
    let mode = req
        .mode
        .as_deref()
        .map(|s| s.trim().to_ascii_lowercase())
        .unwrap_or_else(|| "journal".to_string());

    let mut seen_urls = HashSet::new();
    let mut cleaned: Vec<(chrono::NaiveDate, String, String, String)> = Vec::new();
    for raw in &req.items {
        let Some(norm_url) = normalize_history_url(&raw.url, req.strip_tracking) else {
            continue;
        };
        if !seen_urls.insert(norm_url.clone()) {
            continue;
        }
        let (date, time_label) = visit_local_date_and_time(raw.last_visit_time_ms);
        let host = extract_host_from_url(&norm_url).unwrap_or_default();
        let title = raw
            .title
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .unwrap_or_else(|| {
                if !host.is_empty() {
                    host
                } else {
                    norm_url.clone()
                }
            });
        cleaned.push((date, time_label, title, norm_url));
    }

    let mut imported_count = 0usize;
    let mut skipped_count = 0usize;
    let mut journal_days_updated = Vec::new();
    let mut items = Vec::new();
    let mut primary_entity_id: Option<String> = None;
    let mut primary_entity_title: Option<String> = None;

    if mode == "webclip" {
        let requested_type = req
            .type_name
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty());

        for (date, time_label, title, norm_url) in cleaned {
            let target_type = match requested_type {
                Some(t) if !t.eq_ignore_ascii_case("webclip") => t,
                _ if is_ai_chat_url(&norm_url) => "KI-Chat",
                _ => "Webclip",
            };
            let (type_id, _type_title, type_icon) = find_or_create_clip_type(db, target_type)?;
            let pred_url =
                find_or_create_pred(db, &["url", "link"], "URL", "🔗", ValueType::Text, None, &type_id)?;
            if let Some(existing_id) = find_existing_entity_by_url(db, &pred_url.id, &norm_url)? {
                let existing = db.get_entity(&existing_id).map_err(|e| e.to_string())?;
                skipped_count += 1;
                if primary_entity_id.is_none() {
                    primary_entity_id = Some(existing.id.clone());
                    primary_entity_title = Some(existing.title.clone());
                }
                items.push(HistoryImportResultItem {
                    url: norm_url,
                    title,
                    entity_id: existing.id,
                    entity_title: existing.title,
                    skipped_duplicate: true,
                });
                continue;
            }

            let pred_source = find_or_create_pred(
                db,
                &["quelle", "source", "website"],
                "Quelle",
                "🌐",
                ValueType::Text,
                None,
                &type_id,
            )?;
            let host = extract_host_from_url(&norm_url).unwrap_or_default();
            let visit_str = format!("{} {time_label}", date.format("%Y-%m-%d"));
            let doc = json!({
                "type": "doc",
                "content": [
                    {
                        "type": "paragraph",
                        "content": [
                            { "type": "text", "text": "🔗 " },
                            {
                                "type": "text",
                                "text": norm_url,
                                "marks": [{
                                    "type": "link",
                                    "attrs": {
                                        "href": norm_url,
                                        "target": "_blank",
                                        "rel": "noopener noreferrer"
                                    }
                                }]
                            }
                        ]
                    },
                    {
                        "type": "paragraph",
                        "content": [
                            { "type": "text", "text": format!("Aus Browser-Verlauf importiert am {visit_str}") }
                        ]
                    },
                    { "type": "paragraph" }
                ]
            });

            let created = db
                .create_entity(CreateEntityInput {
                    kind: EntityKind::Object,
                    title: title.clone(),
                    icon: Some(type_icon),
                    color: None,
                    type_ids: Some(vec![type_id]),
                    doc_json: Some(doc),
                })
                .map_err(|e| e.to_string())?;

            let observed_at = date
                .and_hms_opt(12, 0, 0)
                .map(|dt| dt.and_utc().to_rfc3339());
            let _ = db.record_fact(RecordFactInput {
                subject_id: created.id.clone(),
                predicate_id: pred_url.id,
                value_number: None,
                value_text: Some(norm_url.clone()),
                value_bool: None,
                value_entity_id: None,
                observed_at: observed_at.clone(),
                note: None,
                meta_json: Some(json!({ "source": "browser-history" })),
                supersedes_fact_id: None,
            });
            if !host.is_empty() {
                let _ = db.record_fact(RecordFactInput {
                    subject_id: created.id.clone(),
                    predicate_id: pred_source.id,
                    value_number: None,
                    value_text: Some(host),
                    value_bool: None,
                    value_entity_id: None,
                    observed_at,
                    note: None,
                    meta_json: Some(json!({ "source": "browser-history" })),
                    supersedes_fact_id: None,
                });
            }

            imported_count += 1;
            if primary_entity_id.is_none() {
                primary_entity_id = Some(created.id.clone());
                primary_entity_title = Some(created.title.clone());
            }
            items.push(HistoryImportResultItem {
                url: norm_url,
                title,
                entity_id: created.id,
                entity_title: created.title,
                skipped_duplicate: false,
            });
        }
    } else {
        // Default: group by visit day and append under "## Browser-Verlauf" in daily journal
        let mut by_day: std::collections::BTreeMap<
            chrono::NaiveDate,
            Vec<(String, String, String)>,
        > = std::collections::BTreeMap::new();
        for (date, time_label, title, norm_url) in cleaned {
            by_day
                .entry(date)
                .or_default()
                .push((time_label, title, norm_url));
        }

        for (date, mut entries) in by_day {
            entries.sort_by(|a, b| a.0.cmp(&b.0));
            let day_key = date.format("%Y-%m-%d").to_string();
            let journal = db
                .ensure_daily_journal_entity(&day_key, date)
                .map_err(|e| e.to_string())?;
            let (updated_doc, added, skipped) =
                append_history_items_to_journal_doc(&journal.doc_json, &entries);
            skipped_count += skipped;
            if added > 0 {
                db.update_entity(UpdateEntityInput {
                    id: journal.id.clone(),
                    title: None,
                    icon: None,
                    color: None,
                    doc_json: Some(updated_doc),
                    archived: None,
                })
                .map_err(|e| e.to_string())?;
                imported_count += added;
                journal_days_updated.push(day_key.clone());
            }
            if primary_entity_id.is_none() {
                primary_entity_id = Some(journal.id.clone());
                primary_entity_title = Some(journal.title.clone());
            }
            for (_time, title, url) in entries {
                items.push(HistoryImportResultItem {
                    url,
                    title,
                    entity_id: journal.id.clone(),
                    entity_title: journal.title.clone(),
                    skipped_duplicate: added == 0,
                });
            }
        }
    }

    Ok(HistoryImportResponse {
        imported_count,
        skipped_count,
        journal_days_updated,
        items,
        primary_entity_id,
        primary_entity_title,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_ebay_order_html_extracts_all_fields() {
        let html = r#"
        <html><body><main>
          <div><span>Bestellt am</span> 19. Nov 2026</div>
          <div><span>Bestellnummer:</span> 23-15428-14475</div>
          <a href="https://www.ebay.de/usr/jidasek">jidasek</a>
          <a href="https://www.ebay.de/itm/336906099409?hash=abc">Deutsche Dogge Zinn-Guss</a>
          <div class="ux-image-carousel-item">
            <img data-src="https://i.ebayimg.com/images/g/abc/s-l500.webp" />
          </div>
          <dl>
            <div class="eui-label-value-line"><dt>Artikel (1)</dt><dd>23,00 €</dd></div>
            <div class="eui-label-value-line"><dt>Versand</dt><dd>3,90 €</dd></div>
            <div class="eui-label-value-line"><dt>Gesamtbetrag</dt><dd>26,90 €</dd></div>
          </dl>
        </main></body></html>
        "#;

        let order = parse_order_input(html, Some("https://www.ebay.de/vod/FetchOrderDetails"));
        assert_eq!(order.source, "ebay");
        assert_eq!(order.title, "Deutsche Dogge Zinn-Guss");
        assert_eq!(order.seller, "jidasek");
        assert_eq!(order.item_number, "336906099409");
        assert_eq!(order.order_number, "23-15428-14475");
        assert_eq!(order.iso_date.as_deref(), Some("2026-11-19"));
        assert_eq!(order.year, "2026");
        assert_eq!(order.price, "23.00 EUR");
        assert_eq!(order.shipping, "3.90 EUR");
        assert_eq!(order.total, "26.90 EUR");
        assert_eq!(order.total_numeric, Some(26.9));
        assert_eq!(
            order.image_urls,
            vec!["https://i.ebayimg.com/images/g/abc/s-l1600.jpg"]
        );
    }

    #[test]
    fn parse_etsy_order_json_and_deduplicate_in_seshat() {
        let etsy_json = r#"{
          "receipt": { "receipt_id": 4168873183, "create_date_formatted": "16. Apr 2026" },
          "receipt_shop": { "name": "Moniquebijoux1960" },
          "receipt_transactions": {
            "collection": [{
              "title": "Miniaturhund aus 800er Silber",
              "listing_url": "https://www.etsy.com/listing/123456789/silber-dogge",
              "image": { "src_300x300": "https://i.etsystatic.com/il/abc.jpg" }
            }]
          },
          "grand_total": "75.45"
        }"#;

        let order = parse_order_input(etsy_json, Some("https://www.etsy.com/your/purchases/4168873183"));
        assert_eq!(order.source, "etsy");
        assert_eq!(order.title, "Miniaturhund aus 800er Silber");
        assert_eq!(order.seller, "Moniquebijoux1960");
        assert_eq!(order.item_number, "4168873183");
        assert_eq!(order.iso_date.as_deref(), Some("2026-04-16"));
        assert_eq!(order.total, "75.45 EUR");

        let db = SeshatDb::open_in_memory().unwrap();
        let first = save_order_to_seshat(&db, &order, &[], vec![]).unwrap();
        assert!(!first.updated);

        // Archiving the same order again updates the existing Artikel instead of creating a duplicate
        let second = save_order_to_seshat(&db, &order, &[], vec![]).unwrap();
        assert!(second.updated);
        assert_eq!(first.entity_id, second.entity_id);
    }

    #[test]
    fn clip_web_page_converts_html_and_deduplicates_by_url() {
        let db = SeshatDb::open_in_memory().unwrap();
        let req = ClipPageRequest {
            url: "https://example.org/posts/seshat-guide".into(),
            title: Some("Seshat Architektur Guide".into()),
            author: Some("Ada Lovelace".into()),
            site_name: Some("Example Engineering".into()),
            excerpt: Some("Kurzüberblick über Local-First Sync.".into()),
            content_html: Some(
                r#"
                <article>
                  <h2>Warum Local-First?</h2>
                  <p>Mit <strong>SQLite</strong> und <a href="https://example.org/docs">Op-Log</a> bleibt alles schnell.</p>
                  <ul><li>Offline-fähig</li><li>Kein Vendor Lock-in</li></ul>
                  <blockquote>Daten gehören dir.</blockquote>
                  <script>alert('ignored')</script>
                </article>
                "#
                .into(),
            ),
            content_text: None,
            type_name: Some("Webclip".into()),
            image_urls: vec![],
            download_images: false,
        };

        let first = save_clipped_page_to_seshat(&db, &req, &[], vec![]).unwrap();
        assert!(!first.updated);
        assert_eq!(first.type_name, "Webclip");
        assert!(first.block_count >= 5);

        let detail = db.get_entity_detail(&first.entity_id).unwrap();
        let plain = seshat_core::util::extract_doc_text(&detail.entity.doc_json);
        assert!(plain.contains("Warum Local-First?"));
        assert!(plain.contains("SQLite"));
        assert!(plain.contains("Offline-fähig"));
        assert!(!plain.contains("alert('ignored')"));

        // Clipping the same URL again (even with trailing slash) updates cleanly instead of duplicating
        let mut req_slash = req.clone();
        req_slash.url = "https://example.org/posts/seshat-guide/".into();
        let second = save_clipped_page_to_seshat(&db, &req_slash, &[], vec![]).unwrap();
        assert!(second.updated);
        assert_eq!(first.entity_id, second.entity_id);
    }

    #[test]
    fn html_to_tiptap_blocks_bounds_deeply_nested_html() {
        let mut deep = String::new();
        for _ in 0..80 {
            deep.push_str("<span>");
        }
        deep.push_str("Tief verschachtelter Text");
        for _ in 0..80 {
            deep.push_str("</span>");
        }
        let html = format!("<div><p>{deep}</p><p>Normale Zeile</p></div>");
        let blocks = html_to_tiptap_blocks(&html);
        assert!(
            blocks
                .iter()
                .any(|b| b.to_string().contains("Normale Zeile"))
        );
    }

    #[test]
    fn ai_chat_reclip_appends_only_new_turns_preserving_user_notes_and_handles_lazy_dom() {
        let db = SeshatDb::open_in_memory().unwrap();
        let initial_req = ClipPageRequest {
            url: "https://gemini.google.com/app/8932b6aa9c38f250?hl=de".into(),
            title: Some("Gemini: Laptop Bootproblem".into()),
            author: Some("Gemini".into()),
            site_name: Some("Gemini".into()),
            excerpt: Some("Gemini-Unterhaltung (2 Nachrichten)".into()),
            content_html: Some(
                r#"
                <h2>🧑 Frage</h2>
                <p>Mein Laptop startet nicht mehr nach dem BIOS-Update.</p>
                <h2>🤖 Gemini</h2>
                <p>Prüfe zuerst die Boot-Reihenfolge im UEFI und schalte Secure Boot testweise aus.</p>
                "#
                .into(),
            ),
            content_text: None,
            type_name: Some("KI-Chat".into()),
            image_urls: vec![],
            download_images: false,
        };

        let first = save_clipped_page_to_seshat(&db, &initial_req, &[], vec![]).unwrap();
        assert!(!first.updated);
        assert_eq!(first.appended_turns, 0);

        // User adds a manual annotation & renames the note inside Seshat
        let mut detail = db.get_entity_detail(&first.entity_id).unwrap();
        let mut blocks = detail
            .entity
            .doc_json
            .get("content")
            .and_then(|c| c.as_array())
            .cloned()
            .unwrap();
        blocks.insert(
            1,
            json!({
                "type": "paragraph",
                "content": [{ "type": "text", "text": "Eigene Notiz: mit Max telefonieren" }]
            }),
        );
        db.update_entity(UpdateEntityInput {
            id: first.entity_id.clone(),
            title: Some("Gemini: Laptop Bootproblem (gelöst)".into()),
            icon: None,
            color: None,
            doc_json: Some(json!({ "type": "doc", "content": blocks })),
            archived: None,
        })
        .unwrap();

        // 1. Re-clipping unchanged chat (with normalized URL without ?hl=de and /u/0/) does NOT duplicate
        let mut same_req = initial_req.clone();
        same_req.url = "https://gemini.google.com/u/0/app/8932b6aa9c38f250".into();
        let same_res = save_clipped_page_to_seshat(&db, &same_req, &[], vec![]).unwrap();
        assert!(same_res.updated);
        assert_eq!(same_res.entity_id, first.entity_id);
        assert_eq!(same_res.appended_turns, 0);
        assert!(same_res.unchanged);

        // 2. Continue chat with 2 new turns (plus a repeated short prompt later)
        let follow_req = ClipPageRequest {
            url: "https://gemini.google.com/app/8932b6aa9c38f250".into(),
            title: Some("Gemini: Laptop Bootproblem".into()),
            author: Some("Gemini".into()),
            site_name: Some("Gemini".into()),
            excerpt: Some("Gemini-Unterhaltung (4 Nachrichten)".into()),
            content_html: Some(
                r#"
                <h2>🧑 Frage</h2>
                <p>Mein Laptop startet nicht mehr nach dem BIOS-Update.</p>
                <h2>🤖 Gemini</h2>
                <p>Prüfe zuerst die Boot-Reihenfolge im UEFI und schalte Secure Boot testweise aus.</p>
                <h2>🧑 Frage</h2>
                <p>ja bitte, wie komme ich ins UEFI?</p>
                <h2>🤖 Gemini</h2>
                <p>Halte direkt beim Einschalten F2 gedrückt, um das UEFI-Menü zu öffnen.</p>
                "#
                .into(),
            ),
            content_text: None,
            type_name: Some("KI-Chat".into()),
            image_urls: vec![],
            download_images: false,
        };

        let second = save_clipped_page_to_seshat(&db, &follow_req, &[], vec![]).unwrap();
        assert!(second.updated);
        assert_eq!(second.entity_id, first.entity_id);
        assert_eq!(second.appended_turns, 2);
        assert!(!second.unchanged);
        assert_eq!(second.title, "Gemini: Laptop Bootproblem (gelöst)");

        detail = db.get_entity_detail(&first.entity_id).unwrap();
        let plain = seshat_core::util::extract_doc_text(&detail.entity.doc_json);
        assert!(plain.contains("Eigene Notiz: mit Max telefonieren"));
        assert!(plain.contains("Ergänzt am "));
        assert!(plain.contains("Halte direkt beim Einschalten F2 gedrückt"));
        // Original question appears only once (no duplicate!)
        assert_eq!(
            plain.matches("startet nicht mehr nach dem BIOS-Update").count(),
            1
        );

        // 3. Lazy-loaded DOM: browser only has last 2 turns + 2 brand-new turns
        let lazy_req = ClipPageRequest {
            url: "https://gemini.google.com/app/8932b6aa9c38f250?hl=de".into(),
            title: Some("Gemini: Laptop Bootproblem".into()),
            author: Some("Gemini".into()),
            site_name: Some("Gemini".into()),
            excerpt: Some("Gemini-Unterhaltung (4 Nachrichten)".into()),
            content_html: Some(
                r#"
                <h2>🧑 Frage</h2>
                <p>ja bitte, wie komme ich ins UEFI?</p>
                <h2>🤖 Gemini</h2>
                <p>Halte direkt beim Einschalten F2 gedrückt, um das UEFI-Menü zu öffnen.</p>
                <h2>🧑 Frage</h2>
                <p>ja bitte, wie komme ich ins UEFI?</p>
                <h2>🤖 Gemini</h2>
                <p>Alternativ kannst du unter Windows über Erweiterter Start ins UEFI booten.</p>
                "#
                .into(),
            ),
            content_text: None,
            type_name: Some("KI-Chat".into()),
            image_urls: vec![],
            download_images: false,
        };

        let third = save_clipped_page_to_seshat(&db, &lazy_req, &[], vec![]).unwrap();
        assert_eq!(third.appended_turns, 2);
        detail = db.get_entity_detail(&first.entity_id).unwrap();
        let plain3 = seshat_core::util::extract_doc_text(&detail.entity.doc_json);
        // Oldest turn is STILL preserved even though lazy DOM omitted it!
        assert!(plain3.contains("startet nicht mehr nach dem BIOS-Update"));
        // Manual note STILL preserved!
        assert!(plain3.contains("Eigene Notiz: mit Max telefonieren"));
        // New turn appended!
        assert!(plain3.contains("Erweiterter Start ins UEFI booten"));
        // Previous F2 answer NOT duplicated!
        assert_eq!(plain3.matches("Halte direkt beim Einschalten F2 gedrückt").count(), 1);
    }

    #[test]
    fn html_to_tiptap_blocks_preserves_paragraphs_and_lists_inside_custom_elements() {
        let gemini_html = r#"
        <response-container>
          <message-content>
            <structured-content-container>
              <p>Für die Dosierung gilt folgender Richtwert.</p>
              <ul>
                <li><strong>Tagesmenge:</strong> 80 bis 120 ml</li>
                <li><strong>Pro Mahlzeit:</strong> 20 bis 30 ml</li>
              </ul>
              <h3>Tipps zur Anwendung</h3>
              <p>Gut schütteln und zimmerwarm füttern.</p>
            </structured-content-container>
          </message-content>
        </response-container>
        "#;
        let blocks = html_to_tiptap_blocks(gemini_html);
        let types: Vec<&str> = blocks
            .iter()
            .filter_map(|b| b.get("type").and_then(|t| t.as_str()))
            .collect();
        assert_eq!(types, vec!["paragraph", "bulletList", "heading", "paragraph"]);
    }

    #[test]
    fn safe_public_url_blocks_local_and_private_targets() {
        assert!(is_safe_public_url("https://example.com/article").is_ok());
        assert!(is_safe_public_url("http://93.184.216.34/page").is_ok());
        assert!(is_safe_public_url("http://localhost:8080/api").is_err());
        assert!(is_safe_public_url("http://127.0.0.1/secret").is_err());
        assert!(is_safe_public_url("http://192.168.1.1/").is_err());
        assert!(is_safe_public_url("http://10.0.0.1/").is_err());
        assert!(is_safe_public_url("http://100.64.0.1/").is_err());
        assert!(is_safe_public_url("http://[::1]/").is_err());
        assert!(is_safe_public_url("file:///etc/passwd").is_err());
    }

    #[test]
    fn extract_page_metadata_reads_og_tags_and_article_body() {
        let html = r#"
        <html>
          <head>
            <title>Fallback Title</title>
            <meta property="og:title" content="EG Testartikel">
            <meta property="og:site_name" content="Example Blog">
            <meta name="author" content="Ada Lovelace">
            <meta name="description" content="Kurze Beschreibung.">
            <meta property="og:image" content="/images/hero.jpg">
          </head>
          <body>
            <nav>Navigation</nav>
            <article><h1>EG Testartikel</h1><p>Erster Absatz des Artikels.</p></article>
          </body>
        </html>
        "#;
        let parsed = extract_page_metadata_from_html(html, "https://example.com/post/1");
        assert_eq!(parsed.title.as_deref(), Some("EG Testartikel"));
        assert_eq!(parsed.site_name.as_deref(), Some("Example Blog"));
        assert_eq!(parsed.author.as_deref(), Some("Ada Lovelace"));
        assert_eq!(parsed.excerpt.as_deref(), Some("Kurze Beschreibung."));
        assert_eq!(parsed.image_urls, vec!["https://example.com/images/hero.jpg"]);
        let body = parsed.content_html.unwrap_or_default();
        assert!(body.contains("Erster Absatz des Artikels."));
        assert!(!body.contains("Navigation"));
    }

    #[test]
    fn long_ai_chat_over_400_blocks_still_appends_new_turns() {
        let db = SeshatDb::open_in_memory().unwrap();
        let build_chat_html = |turn_pairs: usize| -> String {
            let mut html = String::new();
            for i in 1..=turn_pairs {
                html.push_str(&format!(
                    "<h2>🧑 Frage</h2><p>Frage Nummer {i} zur langen Unterhaltung.</p>\
                     <h2>🤖 Gemini</h2>\
                     <p>Antwort Nummer {i} Absatz eins mit konkreten Details.</p>\
                     <p>Antwort Nummer {i} Absatz zwei mit weiteren Schritten.</p>\
                     <p>Antwort Nummer {i} Absatz drei als Zusammenfassung.</p>"
                ));
            }
            html
        };

        // 80 pairs = 160 turns * ~3 blocks = 480 blocks (exceeded the old 400-block cap!)
        let first_req = ClipPageRequest {
            url: "https://gemini.google.com/app/longchat999".into(),
            title: Some("Gemini: Langer Chat".into()),
            author: Some("Gemini".into()),
            site_name: Some("Gemini".into()),
            excerpt: None,
            content_html: Some(build_chat_html(80)),
            content_text: None,
            image_urls: vec![],
            download_images: false,
            type_name: Some("KI-Chat".into()),
        };
        let r1 = save_clipped_page_to_seshat(&db, &first_req, &[], vec![]).unwrap();
        assert!(!r1.updated);
        assert!(r1.block_count > 450, "expected >450 blocks, got {}", r1.block_count);

        // User asks 2 brand-new questions (pairs 81 and 82 = 4 new turns)
        let second_req = ClipPageRequest {
            url: "https://gemini.google.com/app/longchat999".into(),
            title: Some("Gemini: Langer Chat".into()),
            author: Some("Gemini".into()),
            site_name: Some("Gemini".into()),
            excerpt: None,
            content_html: Some(build_chat_html(82)),
            content_text: None,
            image_urls: vec![],
            download_images: false,
            type_name: Some("KI-Chat".into()),
        };
        let r2 = save_clipped_page_to_seshat(&db, &second_req, &[], vec![]).unwrap();
        assert!(r2.updated);
        assert!(!r2.unchanged);
        assert_eq!(r2.appended_turns, 4);

        let det = db.get_entity_detail(&r1.entity_id).unwrap();
        let plain = seshat_core::util::extract_doc_text(&det.entity.doc_json);
        assert!(plain.contains("Frage Nummer 82 zur langen Unterhaltung"));
        assert!(plain.contains("Antwort Nummer 82 Absatz drei"));
        assert_eq!(plain.matches("Frage Nummer 80 zur langen Unterhaltung").count(), 1);
    }

    #[test]
    fn browser_history_normalizes_tracking_params_and_deduplicates_journal() {
        let cleaned = normalize_history_url(
            "https://example.com/article?id=42&utm_source=newsletter&fbclid=abc#section",
            true,
        )
        .unwrap();
        assert_eq!(cleaned, "https://example.com/article?id=42");

        let db = SeshatDb::open_in_memory().unwrap();
        let req = HistoryImportRequest {
            items: vec![
                BrowserHistoryEntry {
                    url: "https://example.com/article?id=42&utm_source=x".into(),
                    title: Some("Test Artikel".into()),
                    last_visit_time_ms: Some(1_767_225_600_000.0), // 2026-01-01
                    visit_count: Some(2),
                },
                BrowserHistoryEntry {
                    url: "chrome://settings".into(),
                    title: Some("Settings".into()),
                    last_visit_time_ms: Some(1_767_225_600_000.0),
                    visit_count: Some(1),
                },
            ],
            mode: Some("journal".into()),
            type_name: None,
            strip_tracking: true,
        };
        let r1 = import_browser_history_to_seshat(&db, &req).unwrap();
        assert_eq!(r1.imported_count, 1);
        assert_eq!(r1.skipped_count, 0);

        let pv = preview_browser_history(
            &db,
            &HistoryPreviewRequest {
                items: req.items.clone(),
                strip_tracking: true,
            },
        )
        .unwrap();
        assert_eq!(pv.total, 1);

        // Second journal import must skip duplicate link
        let r2 = import_browser_history_to_seshat(&db, &req).unwrap();
        assert_eq!(r2.imported_count, 0);
        assert_eq!(r2.skipped_count, 1);
    }
}
