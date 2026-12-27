use serde::{Deserialize, Serialize};
use serde_json::json;

use crate::settings::{IntegrationTestResult, PublicImmichSettings, StoredServerSettings};

#[derive(Debug, Clone)]
pub struct ImmichConfig {
    pub base_url: String,
    pub public_url: String,
    pub api_key: String,
    pub source: &'static str, // "ui" | "env"
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImmichPhotoItem {
    pub id: String,
    pub original_file_name: String,
    /// "IMAGE" | "VIDEO" | "AUDIO" | "OTHER"
    pub media_type: String,
    pub taken_at: String,
    pub local_time: Option<String>,
    pub city: Option<String>,
    pub country: Option<String>,
    pub description: Option<String>,
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub duration: Option<String>,
    pub web_url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImmichDayPhotosResponse {
    pub configured: bool,
    pub day_key: String,
    pub public_url: String,
    pub photos: Vec<ImmichPhotoItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImmichAssetDataResponse {
    pub asset_id: String,
    pub mime_type: String,
    pub data_base64: String,
}

fn env_opt(name: &str) -> Option<String> {
    std::env::var(name)
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

pub fn normalize_immich_base_url(raw: &str) -> String {
    let trimmed = raw.trim().trim_end_matches('/');
    trimmed
        .strip_suffix("/api")
        .unwrap_or(trimmed)
        .trim_end_matches('/')
        .to_string()
}

pub fn is_valid_asset_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 128
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

impl ImmichConfig {
    pub fn resolve(stored: &StoredServerSettings) -> Option<Self> {
        let ui_base = normalize_immich_base_url(&stored.immich.base_url);
        let ui_public = normalize_immich_base_url(&stored.immich.public_url);
        let ui_key = stored.immich.api_key.trim().to_string();

        let env_base = env_opt("IMMICH_BASE_URL")
            .or_else(|| env_opt("IMMICH_URL"))
            .map(|u| normalize_immich_base_url(&u))
            .unwrap_or_default();
        let env_public = env_opt("IMMICH_PUBLIC_URL")
            .map(|u| normalize_immich_base_url(&u))
            .unwrap_or_default();
        let env_key = env_opt("IMMICH_API_KEY").unwrap_or_default();

        let base_url = if !ui_base.is_empty() {
            ui_base
        } else {
            env_base
        };
        let api_key = if !ui_key.is_empty() { ui_key } else { env_key };
        let public_url = if !ui_public.is_empty() {
            ui_public
        } else if !env_public.is_empty() {
            env_public
        } else {
            base_url.clone()
        };

        if base_url.is_empty() || api_key.is_empty() {
            return None;
        }

        let source = if !stored.immich.base_url.trim().is_empty()
            || !stored.immich.api_key.trim().is_empty()
        {
            "ui"
        } else {
            "env"
        };

        Some(Self {
            base_url,
            public_url,
            api_key,
            source,
        })
    }
}

pub fn public_immich_settings(stored: &StoredServerSettings) -> PublicImmichSettings {
    let ui_base = normalize_immich_base_url(&stored.immich.base_url);
    let ui_public = normalize_immich_base_url(&stored.immich.public_url);
    let ui_has_key = !stored.immich.api_key.trim().is_empty();

    let env_base = env_opt("IMMICH_BASE_URL")
        .or_else(|| env_opt("IMMICH_URL"))
        .map(|u| normalize_immich_base_url(&u))
        .unwrap_or_default();
    let env_public = env_opt("IMMICH_PUBLIC_URL")
        .map(|u| normalize_immich_base_url(&u))
        .unwrap_or_default();
    let env_has_key = env_opt("IMMICH_API_KEY").is_some();

    let resolved = ImmichConfig::resolve(stored);
    let base_url = if !ui_base.is_empty() { ui_base } else { env_base };
    let public_url = if !ui_public.is_empty() {
        ui_public
    } else {
        env_public
    };
    let has_api_key = ui_has_key || env_has_key;
    let source = match resolved.as_ref().map(|c| c.source) {
        Some(s) => s.to_string(),
        None => "none".to_string(),
    };

    PublicImmichSettings {
        base_url,
        public_url,
        has_api_key,
        configured: resolved.is_some(),
        source,
    }
}

fn http_client(timeout_secs: u64) -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(timeout_secs))
        .build()
        .map_err(|e| format!("HTTP-Client-Fehler: {e}"))
}

pub async fn test_connection(cfg: &ImmichConfig) -> IntegrationTestResult {
    let client = match http_client(12) {
        Ok(c) => c,
        Err(e) => {
            return IntegrationTestResult {
                ok: false,
                message: e,
            };
        }
    };

    let me_url = format!("{}/api/users/me", cfg.base_url);
    let resp = match client
        .get(&me_url)
        .header("x-api-key", &cfg.api_key)
        .header("Accept", "application/json")
        .send()
        .await
    {
        Ok(r) => r,
        Err(e) => {
            return IntegrationTestResult {
                ok: false,
                message: format!("Immich-Server nicht erreichbar ({}): {e}", cfg.base_url),
            };
        }
    };

    let status = resp.status();
    let body = resp.text().await.unwrap_or_default();
    if status == reqwest::StatusCode::UNAUTHORIZED || status == reqwest::StatusCode::FORBIDDEN {
        return IntegrationTestResult {
            ok: false,
            message: format!(
                "Immich API-Key ungültig oder fehlende Rechte (HTTP {}).",
                status.as_u16()
            ),
        };
    }
    if !status.is_success() {
        return IntegrationTestResult {
            ok: false,
            message: format!("Immich antwortete mit HTTP {}.", status.as_u16()),
        };
    }

    let user_label = serde_json::from_str::<serde_json::Value>(&body)
        .ok()
        .and_then(|v| {
            v.get("name")
                .and_then(|s| s.as_str())
                .filter(|s| !s.trim().is_empty())
                .or_else(|| v.get("email").and_then(|s| s.as_str()))
                .map(str::to_string)
        })
        .unwrap_or_else(|| "API-Key OK".to_string());

    // Optional server version lookup for nicer confirmation message
    let version_suffix = match client
        .get(format!("{}/api/server/version", cfg.base_url))
        .header("x-api-key", &cfg.api_key)
        .send()
        .await
    {
        Ok(vr) if vr.status().is_success() => vr
            .text()
            .await
            .ok()
            .and_then(|t| serde_json::from_str::<serde_json::Value>(&t).ok())
            .and_then(|v| {
                let maj = v.get("major")?.as_u64()?;
                let min = v.get("minor")?.as_u64()?;
                let pat = v.get("patch")?.as_u64()?;
                Some(format!(" v{maj}.{min}.{pat}"))
            })
            .unwrap_or_default(),
        _ => String::new(),
    };

    IntegrationTestResult {
        ok: true,
        message: format!("Verbunden mit Immich{version_suffix} ({user_label})"),
    }
}

#[derive(Debug, Deserialize)]
struct ImmichSearchEnvelope {
    assets: Option<ImmichAssetPage>,
}

#[derive(Debug, Deserialize)]
struct ImmichAssetPage {
    #[serde(default)]
    items: Vec<ImmichRawAsset>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ImmichRawAsset {
    id: String,
    #[serde(default)]
    original_file_name: String,
    #[serde(rename = "type", default)]
    asset_type: String,
    #[serde(default)]
    file_created_at: String,
    #[serde(default)]
    local_date_time: Option<String>,
    #[serde(default)]
    duration: Option<serde_json::Value>,
    #[serde(default)]
    is_trashed: bool,
    #[serde(default)]
    exif_info: Option<ImmichRawExif>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ImmichRawExif {
    #[serde(default)]
    date_time_original: Option<String>,
    #[serde(default)]
    city: Option<String>,
    #[serde(default)]
    country: Option<String>,
    #[serde(default)]
    description: Option<String>,
    #[serde(default)]
    exif_image_width: Option<u32>,
    #[serde(default)]
    exif_image_height: Option<u32>,
}

fn extract_hhmm(iso: &str) -> Option<String> {
    let t_pos = iso.find('T')?;
    let time_part = &iso[t_pos + 1..];
    if time_part.len() >= 5 && time_part.as_bytes()[2] == b':' {
        Some(time_part[..5].to_string())
    } else {
        None
    }
}

fn clean_duration(raw: Option<serde_json::Value>) -> Option<String> {
    match raw? {
        serde_json::Value::Null => None,
        serde_json::Value::Number(num) => {
            // Immich v4+ returns video duration as integer milliseconds (e.g. 7662 -> "00:08")
            let ms = num.as_f64()?;
            if !ms.is_finite() || ms <= 0.0 {
                return None;
            }
            let total_secs = (ms / 1000.0).round() as u64;
            if total_secs == 0 {
                return Some("00:01".to_string());
            }
            let hours = total_secs / 3600;
            let mins = (total_secs % 3600) / 60;
            let secs = total_secs % 60;
            if hours > 0 {
                Some(format!("{hours}:{mins:02}:{secs:02}"))
            } else {
                Some(format!("{mins:02}:{secs:02}"))
            }
        }
        serde_json::Value::String(s) => {
            let d = s.trim().to_string();
            if d.is_empty() || d == "0:00:00.00000" || d == "0:00:00.000000" || d == "00:00:00" {
                return None;
            }
            let no_frac = d.split('.').next().unwrap_or(&d);
            if let Some(rest) = no_frac.strip_prefix("0:") {
                Some(rest.to_string())
            } else if let Some(rest) = no_frac.strip_prefix("00:") {
                Some(rest.to_string())
            } else {
                Some(no_frac.to_string())
            }
        }
        _ => None,
    }
}

pub fn parse_search_items(
    raw_json: &str,
    public_url: &str,
) -> Result<Vec<ImmichPhotoItem>, String> {
    let env: ImmichSearchEnvelope = serde_json::from_str(raw_json)
        .map_err(|e| format!("Ungültige Immich-Suchantwort: {e}"))?;
    let items = env.assets.map(|a| a.items).unwrap_or_default();
    let pub_base = normalize_immich_base_url(public_url);

    let mut photos: Vec<ImmichPhotoItem> = items
        .into_iter()
        .filter(|a| !a.is_trashed)
        .map(|a| {
            let exif = a.exif_info;
            let taken_at = a
                .local_date_time
                .as_deref()
                .filter(|s| !s.trim().is_empty())
                .or_else(|| {
                    exif.as_ref()
                        .and_then(|e| e.date_time_original.as_deref())
                        .filter(|s| !s.trim().is_empty())
                })
                .unwrap_or(&a.file_created_at)
                .to_string();

            let local_time = extract_hhmm(&taken_at);
            let media_type = if a.asset_type.trim().is_empty() {
                "IMAGE".to_string()
            } else {
                a.asset_type.to_uppercase()
            };
            let web_url = if pub_base.is_empty() {
                String::new()
            } else {
                format!("{pub_base}/photos/{}", a.id)
            };

            ImmichPhotoItem {
                id: a.id,
                original_file_name: if a.original_file_name.trim().is_empty() {
                    "photo.jpg".to_string()
                } else {
                    a.original_file_name
                },
                media_type,
                taken_at,
                local_time,
                city: exif
                    .as_ref()
                    .and_then(|e| e.city.clone())
                    .filter(|s| !s.trim().is_empty()),
                country: exif
                    .as_ref()
                    .and_then(|e| e.country.clone())
                    .filter(|s| !s.trim().is_empty()),
                description: exif
                    .as_ref()
                    .and_then(|e| e.description.clone())
                    .filter(|s| !s.trim().is_empty()),
                width: exif.as_ref().and_then(|e| e.exif_image_width),
                height: exif.as_ref().and_then(|e| e.exif_image_height),
                duration: clean_duration(a.duration),
                web_url,
            }
        })
        .collect();

    photos.sort_by(|a, b| a.taken_at.cmp(&b.taken_at));
    Ok(photos)
}

pub async fn list_day_photos(
    cfg: &ImmichConfig,
    day_key: &str,
    from_iso: Option<&str>,
    to_iso: Option<&str>,
) -> Result<ImmichDayPhotosResponse, String> {
    let day = day_key.trim();
    if day.len() != 10
        || day.as_bytes()[4] != b'-'
        || day.as_bytes()[7] != b'-'
        || !day
            .bytes()
            .enumerate()
            .all(|(i, b)| i == 4 || i == 7 || b.is_ascii_digit())
    {
        return Err("Ungültiges Datum (erwartet YYYY-MM-DD).".to_string());
    }

    let taken_after = from_iso
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| format!("{day}T00:00:00.000Z"));
    let taken_before = to_iso
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| format!("{day}T23:59:59.999Z"));

    let client = http_client(15)?;
    let url = format!("{}/api/search/metadata", cfg.base_url);
    let body = json!({
        "takenAfter": taken_after,
        "takenBefore": taken_before,
        "withExif": true,
        "isTrashed": false,
        "size": 100,
        "page": 1
    });

    let resp = client
        .post(&url)
        .header("x-api-key", &cfg.api_key)
        .header("Accept", "application/json")
        .header("Content-Type", "application/json")
        .body(body.to_string())
        .send()
        .await
        .map_err(|e| format!("Immich-Suche fehlgeschlagen: {e}"))?;

    let status = resp.status();
    let text = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(format!("Immich-Suche HTTP {}", status.as_u16()));
    }

    let photos = parse_search_items(&text, &cfg.public_url)?;
    Ok(ImmichDayPhotosResponse {
        configured: true,
        day_key: day.to_string(),
        public_url: cfg.public_url.clone(),
        photos,
    })
}

pub async fn fetch_asset_media(
    cfg: &ImmichConfig,
    asset_id: &str,
    size: &str,
) -> Result<(Vec<u8>, String), String> {
    if !is_valid_asset_id(asset_id) {
        return Err("Ungültige Immich Asset-ID.".to_string());
    }
    let clean_size = match size {
        "preview" => "preview",
        _ => "thumbnail",
    };

    let client = http_client(25)?;
    let url = format!(
        "{}/api/assets/{asset_id}/thumbnail?size={clean_size}",
        cfg.base_url
    );
    let resp = client
        .get(&url)
        .header("x-api-key", &cfg.api_key)
        .send()
        .await
        .map_err(|e| format!("Immich-Bildabruf fehlgeschlagen: {e}"))?;

    let status = resp.status();
    if !status.is_success() {
        return Err(format!("Immich-Asset HTTP {}", status.as_u16()));
    }

    let content_type = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .map(str::to_string)
        .unwrap_or_else(|| "image/webp".to_string());

    let bytes = resp
        .bytes()
        .await
        .map_err(|e| format!("Immich-Bilddaten unlesbar: {e}"))?;

    Ok((bytes.to_vec(), content_type))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_immich_base_urls_cleanly() {
        assert_eq!(
            normalize_immich_base_url("https://photos.example.com/"),
            "https://photos.example.com"
        );
        assert_eq!(
            normalize_immich_base_url("http://immich-server:2283/api/"),
            "http://immich-server:2283"
        );
    }

    #[test]
    fn parses_and_sorts_immich_search_response() {
        let raw = r#"{
          "assets": {
            "items": [
              {
                "id": "asset-2",
                "type": "VIDEO",
                "originalFileName": "PXL_20261224_181500.mp4",
                "fileCreatedAt": "2026-12-24T17:15:00.000Z",
                "localDateTime": "2026-12-24T18:15:00.000Z",
                "duration": "0:00:18.42000",
                "isTrashed": false,
                "exifInfo": { "city": "München", "country": "Deutschland" }
              },
              {
                "id": "asset-1",
                "type": "IMAGE",
                "originalFileName": "PXL_20261224_093000.jpg",
                "fileCreatedAt": "2026-12-24T08:30:00.000Z",
                "localDateTime": "2026-12-24T09:30:00.000Z",
                "duration": "0:00:00.00000",
                "isTrashed": false,
                "exifInfo": { "exifImageWidth": 4032, "exifImageHeight": 3024 }
              },
              {
                "id": "asset-trashed",
                "type": "IMAGE",
                "originalFileName": "deleted.jpg",
                "fileCreatedAt": "2026-12-24T10:00:00.000Z",
                "isTrashed": true
              }
            ]
          }
        }"#;

        let items = parse_search_items(raw, "https://photos.example.com/").unwrap();
        assert_eq!(items.len(), 2);
        assert_eq!(items[0].id, "asset-1");
        assert_eq!(items[0].local_time.as_deref(), Some("09:30"));
        assert_eq!(items[0].duration, None);
        assert_eq!(items[0].web_url, "https://photos.example.com/photos/asset-1");

        assert_eq!(items[1].id, "asset-2");
        assert_eq!(items[1].media_type, "VIDEO");
        assert_eq!(items[1].duration.as_deref(), Some("00:18"));
        assert_eq!(items[1].city.as_deref(), Some("München"));
    }

    #[test]
    fn parses_immich_v4_integer_millisecond_duration() {
        let raw = r#"{
          "assets": {
            "items": [
              {
                "id": "v4-vid",
                "type": "VIDEO",
                "originalFileName": "clip.mp4",
                "fileCreatedAt": "2026-12-26T12:00:00.000Z",
                "localDateTime": "2026-12-26T12:00:00.000Z",
                "duration": 10633,
                "isTrashed": false
              },
              {
                "id": "v4-img",
                "type": "IMAGE",
                "originalFileName": "photo.jpg",
                "fileCreatedAt": "2026-12-26T12:05:00.000Z",
                "localDateTime": "2026-12-26T12:05:00.000Z",
                "duration": null,
                "isTrashed": false
              }
            ]
          }
        }"#;

        let items = parse_search_items(raw, "https://photos.example.com").unwrap();
        assert_eq!(items.len(), 2);
        assert_eq!(items[0].duration.as_deref(), Some("00:11"));
        assert_eq!(items[1].duration, None);
    }
}
