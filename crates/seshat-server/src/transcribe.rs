use std::time::Duration;

use reqwest::Client;
use serde_json::{Value as JsonValue, json};
use seshat_core::transcribe::{clean_transcript_text, normalize_audio_mime};
use uuid::Uuid;

use crate::assistant::{AiProviderKind, AssistantConfig};
use crate::settings::{
    IntegrationTestResult, PublicTranscriptionSettings, StoredServerSettings,
};

#[derive(Debug, Clone)]
pub struct TranscriptionConfig {
    pub whisper_url: String,
    pub whisper_model: String,
    pub whisper_api_key: String,
    pub language: String,
    pub allow_cloud_fallback: bool,
    pub source: String,
}

impl TranscriptionConfig {
    pub fn resolve(stored: &StoredServerSettings) -> Self {
        let ui = &stored.transcription;
        let env_url = std::env::var("SESHAT_WHISPER_URL")
            .ok()
            .map(|s| s.trim().trim_end_matches('/').to_string())
            .unwrap_or_default();
        let env_model = std::env::var("SESHAT_WHISPER_MODEL")
            .ok()
            .map(|s| s.trim().to_string())
            .unwrap_or_default();
        let env_key = std::env::var("SESHAT_WHISPER_API_KEY")
            .ok()
            .map(|s| s.trim().to_string())
            .unwrap_or_default();
        let env_lang = std::env::var("SESHAT_WHISPER_LANGUAGE")
            .ok()
            .map(|s| s.trim().to_string())
            .unwrap_or_default();
        let env_cloud = std::env::var("SESHAT_WHISPER_ALLOW_CLOUD")
            .ok()
            .map(|s| matches!(s.trim().to_lowercase().as_str(), "1" | "true" | "yes" | "on"));

        let whisper_url = if !ui.whisper_url.trim().is_empty() {
            ui.whisper_url.trim().trim_end_matches('/').to_string()
        } else {
            env_url
        };
        let whisper_model = if !ui.whisper_model.trim().is_empty() {
            ui.whisper_model.trim().to_string()
        } else if !env_model.is_empty() {
            env_model
        } else {
            "whisper-1".to_string()
        };
        let whisper_api_key = if !ui.whisper_api_key.trim().is_empty() {
            ui.whisper_api_key.trim().to_string()
        } else {
            env_key
        };
        let language = if !ui.language.trim().is_empty() {
            ui.language.trim().to_string()
        } else if !env_lang.is_empty() {
            env_lang
        } else {
            "de".to_string()
        };
        let allow_cloud_fallback = ui.allow_cloud_fallback.or(env_cloud).unwrap_or(true);
        let source = if !ui.whisper_url.trim().is_empty() || ui.allow_cloud_fallback.is_some() {
            "ui".to_string()
        } else if !whisper_url.is_empty() {
            "env".to_string()
        } else {
            "none".to_string()
        };

        Self {
            whisper_url,
            whisper_model,
            whisper_api_key,
            language,
            allow_cloud_fallback,
            source,
        }
    }

    pub fn whisper_endpoint(&self) -> Option<String> {
        let base = self.whisper_url.trim().trim_end_matches('/');
        if base.is_empty() {
            return None;
        }
        if base.ends_with("/audio/transcriptions") || base.ends_with("/inference") {
            Some(base.to_string())
        } else if base.ends_with("/v1") {
            Some(format!("{base}/audio/transcriptions"))
        } else {
            Some(format!("{base}/v1/audio/transcriptions"))
        }
    }
}

pub fn public_transcription_settings(stored: &StoredServerSettings) -> PublicTranscriptionSettings {
    let cfg = TranscriptionConfig::resolve(stored);
    PublicTranscriptionSettings {
        whisper_url: cfg.whisper_url.clone(),
        whisper_model: cfg.whisper_model.clone(),
        has_whisper_api_key: !cfg.whisper_api_key.is_empty(),
        language: cfg.language.clone(),
        allow_cloud_fallback: cfg.allow_cloud_fallback,
        configured: !cfg.whisper_url.is_empty(),
        source: cfg.source,
    }
}

/// Builds a standards-compliant `multipart/form-data` payload for OpenAI-compatible
/// Whisper servers (`faster-whisper-server`, `speaches`, `whisper.cpp --server`, OpenAI Audio API).
pub fn build_whisper_multipart_body(
    boundary: &str,
    filename: &str,
    mime_type: &str,
    bytes: &[u8],
    model: &str,
    language: Option<&str>,
) -> Vec<u8> {
    let safe_name = filename.replace(['"', '\r', '\n'], "_");
    let mut body: Vec<u8> = Vec::with_capacity(bytes.len() + 512);

    // file field
    body.extend_from_slice(format!("--{boundary}\r\n").as_bytes());
    body.extend_from_slice(
        format!(
            "Content-Disposition: form-data; name=\"file\"; filename=\"{safe_name}\"\r\nContent-Type: {mime_type}\r\n\r\n"
        )
        .as_bytes(),
    );
    body.extend_from_slice(bytes);
    body.extend_from_slice(b"\r\n");

    // model field
    if !model.trim().is_empty() {
        body.extend_from_slice(format!("--{boundary}\r\n").as_bytes());
        body.extend_from_slice(b"Content-Disposition: form-data; name=\"model\"\r\n\r\n");
        body.extend_from_slice(model.trim().as_bytes());
        body.extend_from_slice(b"\r\n");
    }

    // language field
    if let Some(lang) = language.map(str::trim).filter(|s| !s.is_empty() && *s != "auto") {
        body.extend_from_slice(format!("--{boundary}\r\n").as_bytes());
        body.extend_from_slice(b"Content-Disposition: form-data; name=\"language\"\r\n\r\n");
        body.extend_from_slice(lang.as_bytes());
        body.extend_from_slice(b"\r\n");
    }

    // response_format = json
    body.extend_from_slice(format!("--{boundary}\r\n").as_bytes());
    body.extend_from_slice(b"Content-Disposition: form-data; name=\"response_format\"\r\n\r\njson\r\n");

    body.extend_from_slice(format!("--{boundary}--\r\n").as_bytes());
    body
}

pub async fn transcribe_via_whisper_http(
    cfg: &TranscriptionConfig,
    filename: &str,
    mime_type: &str,
    bytes: &[u8],
) -> Result<String, String> {
    let endpoint = cfg
        .whisper_endpoint()
        .ok_or_else(|| "Keine Whisper-URL konfiguriert.".to_string())?;
    let clean_mime = normalize_audio_mime(mime_type, filename);
    let boundary = format!("SeshatWhisper{}", Uuid::new_v4().simple());
    let payload = build_whisper_multipart_body(
        &boundary,
        filename,
        clean_mime,
        bytes,
        &cfg.whisper_model,
        if cfg.language.trim().is_empty() {
            None
        } else {
            Some(cfg.language.as_str())
        },
    );

    let client = Client::builder()
        .timeout(Duration::from_secs(180))
        .build()
        .map_err(|e| format!("HTTP-Client-Fehler: {e}"))?;

    let mut req = client
        .post(&endpoint)
        .header(
            "Content-Type",
            format!("multipart/form-data; boundary={boundary}"),
        )
        .body(payload);
    if !cfg.whisper_api_key.is_empty() {
        req = req.bearer_auth(&cfg.whisper_api_key);
    }

    let resp = req
        .send()
        .await
        .map_err(|e| format!("Whisper-Server ({endpoint}) nicht erreichbar: {e}"))?;
    let status = resp.status();
    let text = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(format!(
            "Whisper HTTP {status}: {}",
            text.chars().take(240).collect::<String>()
        ));
    }

    if let Ok(parsed) = serde_json::from_str::<JsonValue>(&text) {
        if let Some(t) = parsed.get("text").and_then(|v| v.as_str()) {
            let cleaned = clean_transcript_text(t);
            if !cleaned.is_empty() {
                return Ok(cleaned);
            }
            return Err("Whisper hat keine Sprache in der Audiodatei erkannt.".into());
        }
    }

    let cleaned = clean_transcript_text(&text);
    if cleaned.is_empty() {
        Err("Whisper lieferte eine leere Antwort.".into())
    } else {
        Ok(cleaned)
    }
}

pub async fn transcribe_via_gemini(
    ai_cfg: &AssistantConfig,
    filename: &str,
    mime_type: &str,
    bytes: &[u8],
    language: &str,
) -> Result<String, String> {
    if !matches!(ai_cfg.kind, AiProviderKind::Gemini) {
        return Err("Cloud-Audio-Transkription unterstützt aktuell nur Google Gemini (oder einen lokalen Whisper-Server).".into());
    }
    let clean_mime = normalize_audio_mime(mime_type, filename);
    let data_base64 = seshat_core::util::base64_encode(bytes);
    let lang_lower = language.trim().to_lowercase();
    let lang_hint = match lang_lower.as_str() {
        "" | "auto" => "in der Originalsprache",
        "de" => "auf Deutsch (bzw. in der gesprochenen Sprache)",
        "en" => "auf Englisch (bzw. in der gesprochenen Sprache)",
        other => other,
    };
    let prompt = format!(
        "Transkribiere diese Sprachaufnahme bzw. Audiodatei wortgetreu {lang_hint} mit sauberer Zeichensetzung und Absätzen. Gib ausschließlich das Transkript ohne einleitenden oder abschließenden Kommentar aus."
    );

    let client = Client::builder()
        .timeout(Duration::from_secs(120))
        .build()
        .map_err(|e| format!("HTTP-Client-Fehler: {e}"))?;

    let url = format!(
        "https://generativelanguage.googleapis.com/v1beta/models/{}:generateContent?key={}",
        ai_cfg.model, ai_cfg.api_key
    );
    let body = json!({
        "contents": [{
            "role": "user",
            "parts": [
                { "text": prompt },
                {
                    "inline_data": {
                        "mime_type": clean_mime,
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
        .map_err(|e| format!("Gemini Audio-Transkription fehlgeschlagen: {e}"))?;
    let status = resp.status();
    let text = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(format!(
            "Gemini Audio HTTP {status}: {}",
            text.chars().take(240).collect::<String>()
        ));
    }

    let parsed: JsonValue =
        serde_json::from_str(&text).map_err(|e| format!("Gemini JSON-Fehler: {e}"))?;
    let raw = parsed
        .pointer("/candidates/0/content/parts")
        .and_then(|v| v.as_array())
        .map(|parts| {
            parts
                .iter()
                .filter_map(|p| p.get("text").and_then(|t| t.as_str()))
                .collect::<Vec<_>>()
                .join("\n")
        })
        .unwrap_or_default();
    let cleaned = clean_transcript_text(&raw);
    if cleaned.is_empty() {
        Err("Keine Sprache in der Audiodatei erkannt.".into())
    } else {
        Ok(cleaned)
    }
}

pub async fn test_transcription_connection(
    stored: &StoredServerSettings,
) -> IntegrationTestResult {
    let cfg = TranscriptionConfig::resolve(stored);
    if let Some(endpoint) = cfg.whisper_endpoint() {
        let base = cfg.whisper_url.trim().trim_end_matches('/');
        let probe_urls = [
            format!("{base}/health"),
            format!("{base}/v1/models"),
            base.to_string(),
        ];
        let client = match Client::builder().timeout(Duration::from_secs(10)).build() {
            Ok(c) => c,
            Err(e) => {
                return IntegrationTestResult {
                    ok: false,
                    message: format!("HTTP-Client-Fehler: {e}"),
                };
            }
        };
        for probe in probe_urls {
            let mut req = client.get(&probe);
            if !cfg.whisper_api_key.is_empty() {
                req = req.bearer_auth(&cfg.whisper_api_key);
            }
            if let Ok(resp) = req.send().await {
                if resp.status().is_success() || resp.status().as_u16() == 405 {
                    return IntegrationTestResult {
                        ok: true,
                        message: format!(
                            "Whisper-Server erreichbar ({endpoint}, Modell: {}).",
                            cfg.whisper_model
                        ),
                    };
                }
            }
        }
        return IntegrationTestResult {
            ok: false,
            message: format!("Whisper-Server unter {base} nicht erreichbar."),
        };
    }

    if cfg.allow_cloud_fallback {
        if let Some(ai) = AssistantConfig::resolve(stored) {
            if matches!(ai.kind, AiProviderKind::Gemini) {
                return IntegrationTestResult {
                    ok: true,
                    message: format!(
                        "Kein lokaler Whisper-Server eingetragen — Gemini Multimodal ({}) steht als Fallback für nicht-sensible Objekte bereit.",
                        ai.model
                    ),
                };
            }
        }
    }

    IntegrationTestResult {
        ok: false,
        message: "Kein Whisper-Server konfiguriert (und kein Gemini-Fallback aktiv). Trage z. B. http://whisper:8000 ein.".into(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn whisper_endpoint_normalizes_paths() {
        let mut cfg = TranscriptionConfig {
            whisper_url: "http://whisper:8000".into(),
            whisper_model: "whisper-1".into(),
            whisper_api_key: String::new(),
            language: "de".into(),
            allow_cloud_fallback: true,
            source: "ui".into(),
        };
        assert_eq!(
            cfg.whisper_endpoint().as_deref(),
            Some("http://whisper:8000/v1/audio/transcriptions")
        );
        cfg.whisper_url = "http://whisper:8000/v1".into();
        assert_eq!(
            cfg.whisper_endpoint().as_deref(),
            Some("http://whisper:8000/v1/audio/transcriptions")
        );
        cfg.whisper_url = "http://whisper:8080/inference".into();
        assert_eq!(
            cfg.whisper_endpoint().as_deref(),
            Some("http://whisper:8080/inference")
        );
    }

    #[test]
    fn builds_valid_multipart_body() {
        let body = build_whisper_multipart_body(
            "TESTBOUNDARY",
            "voice.opus",
            "audio/ogg",
            b"OggS1234",
            "whisper-1",
            Some("de"),
        );
        let s = String::from_utf8_lossy(&body);
        assert!(s.contains("--TESTBOUNDARY\r\n"));
        assert!(s.contains("name=\"file\"; filename=\"voice.opus\""));
        assert!(s.contains("Content-Type: audio/ogg"));
        assert!(s.contains("OggS1234"));
        assert!(s.contains("name=\"model\"\r\n\r\nwhisper-1"));
        assert!(s.contains("name=\"language\"\r\n\r\nde"));
        assert!(s.ends_with("--TESTBOUNDARY--\r\n"));
    }
}
