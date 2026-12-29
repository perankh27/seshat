use std::io::ErrorKind;
use std::path::PathBuf;
use std::process::Command;

use uuid::Uuid;

/// Outcome of attempting local offline audio transcription via a local Whisper CLI.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum LocalTranscribeOutcome {
    /// Local CLI succeeded and produced transcribed speech.
    Text(String),
    /// Local CLI ran cleanly, but detected no speech.
    NoSpeechFound,
    /// No local Whisper CLI is installed or attachment is not an audio file.
    Unavailable,
}

/// Returns true if the MIME type or filename represents an audio file (incl. WhatsApp `.opus` / `.ogg`).
pub fn is_audio_attachment(mime_type: &str, filename: &str) -> bool {
    let lower_mime = mime_type.trim().to_lowercase();
    if lower_mime.starts_with("audio/") || lower_mime == "application/ogg" {
        return true;
    }
    let lower_name = filename.trim().to_lowercase();
    [".ogg", ".oga", ".opus", ".mp3", ".m4a", ".wav", ".webm", ".aac", ".flac"]
        .iter()
        .any(|ext| lower_name.ends_with(ext))
}

/// Returns a clean standard audio MIME type suitable for Whisper & Gemini multimodal APIs.
pub fn normalize_audio_mime(mime_type: &str, filename: &str) -> &'static str {
    let lower_mime = mime_type.trim().to_lowercase();
    let lower_name = filename.trim().to_lowercase();

    if lower_name.ends_with(".opus") || lower_name.ends_with(".ogg") || lower_name.ends_with(".oga")
        || lower_mime.contains("ogg") || lower_mime.contains("opus")
    {
        return "audio/ogg";
    }
    if lower_name.ends_with(".mp3") || lower_mime.contains("mpeg") || lower_mime.contains("mp3") {
        return "audio/mpeg";
    }
    if lower_name.ends_with(".m4a") || lower_mime.contains("mp4") || lower_mime.contains("m4a") {
        return "audio/mp4";
    }
    if lower_name.ends_with(".wav") || lower_mime.contains("wav") {
        return "audio/wav";
    }
    if lower_name.ends_with(".webm") || lower_mime.contains("webm") {
        return "audio/webm";
    }
    if lower_name.ends_with(".flac") || lower_mime.contains("flac") {
        return "audio/flac";
    }
    if lower_name.ends_with(".aac") || lower_mime.contains("aac") {
        return "audio/aac";
    }
    "audio/ogg"
}

fn extension_for_audio(mime_type: &str, filename: &str) -> &'static str {
    let lower_name = filename.trim().to_lowercase();
    for (ext, clean) in [
        (".opus", "opus"),
        (".ogg", "ogg"),
        (".oga", "ogg"),
        (".mp3", "mp3"),
        (".m4a", "m4a"),
        (".wav", "wav"),
        (".webm", "webm"),
        (".flac", "flac"),
        (".aac", "aac"),
    ] {
        if lower_name.ends_with(ext) {
            return clean;
        }
    }
    match normalize_audio_mime(mime_type, filename) {
        "audio/mpeg" => "mp3",
        "audio/mp4" => "m4a",
        "audio/wav" => "wav",
        "audio/webm" => "webm",
        "audio/flac" => "flac",
        "audio/aac" => "aac",
        _ => "ogg",
    }
}

struct TempPathGuard(PathBuf);

impl Drop for TempPathGuard {
    fn drop(&mut self) {
        if self.0.is_dir() {
            let _ = std::fs::remove_dir_all(&self.0);
        } else {
            let _ = std::fs::remove_file(&self.0);
        }
    }
}

pub fn clean_transcript_text(raw: &str) -> String {
    raw.replace("\r\n", "\n")
        .replace('\r', "\n")
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .collect::<Vec<_>>()
        .join("\n")
}

/// Optional offline CLI fallback: if `whisper` (Python openai-whisper) is installed on PATH,
/// transcribes the audio file into a temporary directory and cleans up immediately.
pub fn local_whisper_cli_bytes(
    bytes: &[u8],
    mime_type: &str,
    filename: &str,
    language: Option<&str>,
) -> Result<LocalTranscribeOutcome, String> {
    if bytes.is_empty() || !is_audio_attachment(mime_type, filename) {
        return Ok(LocalTranscribeOutcome::Unavailable);
    }

    let tmp_dir = std::env::temp_dir().join(format!("seshat-stt-{}", Uuid::now_v7()));
    std::fs::create_dir_all(&tmp_dir)
        .map_err(|e| format!("Temporärer Audio-Ordner konnte nicht erstellt werden: {e}"))?;
    let _dir_guard = TempPathGuard(tmp_dir.clone());

    let ext = extension_for_audio(mime_type, filename);
    let audio_path = tmp_dir.join(format!("input.{ext}"));
    std::fs::write(&audio_path, bytes)
        .map_err(|e| format!("Temporäre Audio-Datei konnte nicht geschrieben werden: {e}"))?;

    let mut cmd = Command::new("whisper");
    cmd.arg(&audio_path)
        .arg("--output_format")
        .arg("txt")
        .arg("--output_dir")
        .arg(&tmp_dir)
        .arg("--fp16")
        .arg("False");
    if let Some(lang) = language.map(str::trim).filter(|s| !s.is_empty()) {
        cmd.arg("--language").arg(lang);
    }

    let out = match cmd.output() {
        Ok(o) => o,
        Err(e) if e.kind() == ErrorKind::NotFound => {
            return Ok(LocalTranscribeOutcome::Unavailable);
        }
        Err(e) => {
            return Err(format!("Lokales Whisper-CLI fehlgeschlagen: {e}"));
        }
    };

    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
        return Err(if stderr.is_empty() {
            format!("Whisper-CLI beendet mit Exit {:?}", out.status.code())
        } else {
            format!("Whisper-CLI fehlgeschlagen: {}", stderr.chars().take(240).collect::<String>())
        });
    }

    let txt_path = tmp_dir.join("input.txt");
    let raw = std::fs::read_to_string(&txt_path)
        .unwrap_or_else(|_| String::from_utf8_lossy(&out.stdout).to_string());
    let cleaned = clean_transcript_text(&raw);
    if cleaned.chars().filter(|c| c.is_alphanumeric()).count() >= 2 {
        Ok(LocalTranscribeOutcome::Text(cleaned))
    } else {
        Ok(LocalTranscribeOutcome::NoSpeechFound)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_audio_extensions_and_mimes() {
        assert!(is_audio_attachment("audio/ogg", "PTT-20261228-WA0001.opus"));
        assert!(is_audio_attachment("application/octet-stream", "voice.m4a"));
        assert!(is_audio_attachment("audio/mpeg", "memo.bin"));
        assert!(!is_audio_attachment("image/jpeg", "photo.jpg"));
        assert!(!is_audio_attachment("application/pdf", "invoice.pdf"));
    }

    #[test]
    fn normalizes_audio_mimes() {
        assert_eq!(normalize_audio_mime("application/octet-stream", "note.opus"), "audio/ogg");
        assert_eq!(normalize_audio_mime("audio/x-m4a", "rec.m4a"), "audio/mp4");
        assert_eq!(normalize_audio_mime("audio/mpeg", "a.mp3"), "audio/mpeg");
        assert_eq!(normalize_audio_mime("audio/wav", "a.wav"), "audio/wav");
    }
}
