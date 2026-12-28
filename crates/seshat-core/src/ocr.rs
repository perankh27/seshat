use std::io::ErrorKind;
use std::path::PathBuf;
use std::process::Command;

use uuid::Uuid;

/// Outcome of attempting local offline OCR via the `tesseract` CLI.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum LocalOcrOutcome {
    /// Tesseract ran and extracted meaningful text.
    Text(String),
    /// Tesseract ran cleanly, but found no readable printed text in the image.
    NoTextFound,
    /// `tesseract` binary is not installed or this attachment is not an image.
    Unavailable,
}

/// Checks whether the `tesseract` CLI is available on `PATH`.
pub fn is_tesseract_available() -> bool {
    Command::new("tesseract")
        .arg("--version")
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false)
}

/// Returns true if the MIME type or filename represents a raster image supported by Tesseract/Leptonica.
pub fn is_ocr_image(mime_type: &str, filename: &str) -> bool {
    let lower_mime = mime_type.trim().to_lowercase();
    if lower_mime.starts_with("image/") && lower_mime != "image/svg+xml" {
        return true;
    }
    let lower_name = filename.trim().to_lowercase();
    [".png", ".jpg", ".jpeg", ".webp", ".bmp", ".tif", ".tiff", ".gif"]
        .iter()
        .any(|ext| lower_name.ends_with(ext))
}

fn extension_for_image(mime_type: &str, filename: &str) -> &'static str {
    let lower_mime = mime_type.trim().to_lowercase();
    if lower_mime.contains("png") {
        return "png";
    }
    if lower_mime.contains("jpeg") || lower_mime.contains("jpg") {
        return "jpg";
    }
    if lower_mime.contains("webp") {
        return "webp";
    }
    if lower_mime.contains("tiff") || lower_mime.contains("tif") {
        return "tiff";
    }
    if lower_mime.contains("bmp") {
        return "bmp";
    }
    if lower_mime.contains("gif") {
        return "gif";
    }
    let lower_name = filename.trim().to_lowercase();
    if lower_name.ends_with(".png") {
        "png"
    } else if lower_name.ends_with(".webp") {
        "webp"
    } else if lower_name.ends_with(".tiff") || lower_name.ends_with(".tif") {
        "tiff"
    } else if lower_name.ends_with(".bmp") {
        "bmp"
    } else if lower_name.ends_with(".gif") {
        "gif"
    } else {
        "jpg"
    }
}

struct TempFileGuard(PathBuf);

impl Drop for TempFileGuard {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

/// Cleans Tesseract output by normalizing line endings, dropping form-feeds/control chars,
/// and collapsing excessive blank lines.
pub fn clean_ocr_text(raw: &str) -> String {
    let mut lines: Vec<String> = Vec::new();
    let mut prev_blank = false;

    for raw_line in raw.replace("\r\n", "\n").replace('\r', "\n").replace('\x0c', "\n").lines() {
        let cleaned: String = raw_line
            .chars()
            .filter(|&c| !c.is_control() || c == '\t')
            .collect();
        let trimmed = cleaned.trim();
        if trimmed.is_empty() {
            if !lines.is_empty() && !prev_blank {
                lines.push(String::new());
                prev_blank = true;
            }
        } else {
            lines.push(trimmed.to_string());
            prev_blank = false;
        }
    }

    while lines.last().is_some_and(|l| l.is_empty()) {
        lines.pop();
    }

    lines.join("\n")
}

/// Runs local offline OCR using `tesseract` (`deu+eng`, with automatic fallback to `eng`).
/// Always cleans up its temporary file via RAII drop guard.
pub fn tesseract_ocr_image_bytes(
    bytes: &[u8],
    mime_type: &str,
    filename: &str,
) -> Result<LocalOcrOutcome, String> {
    if bytes.is_empty() || !is_ocr_image(mime_type, filename) {
        return Ok(LocalOcrOutcome::Unavailable);
    }

    let ext = extension_for_image(mime_type, filename);
    let tmp_path = std::env::temp_dir().join(format!("seshat-ocr-{}.{ext}", Uuid::now_v7()));
    std::fs::write(&tmp_path, bytes)
        .map_err(|e| format!("Temporäre OCR-Datei konnte nicht geschrieben werden: {e}"))?;
    let _guard = TempFileGuard(tmp_path.clone());

    // Try German + English first, then fall back to English-only if `deu` traineddata isn't installed
    let mut last_err = String::new();
    for lang in ["deu+eng", "eng"] {
        let out = match Command::new("tesseract")
            .arg(&tmp_path)
            .arg("stdout")
            .arg("-l")
            .arg(lang)
            .arg("--oem")
            .arg("1")
            .arg("--psm")
            .arg("3")
            .output()
        {
            Ok(o) => o,
            Err(e) if e.kind() == ErrorKind::NotFound => {
                return Ok(LocalOcrOutcome::Unavailable);
            }
            Err(e) => {
                return Err(format!("Tesseract konnte nicht gestartet werden: {e}"));
            }
        };

        if out.status.success() {
            let raw = String::from_utf8_lossy(&out.stdout);
            let cleaned = clean_ocr_text(&raw);
            let alnum_count = cleaned.chars().filter(|c| c.is_alphanumeric()).count();
            if alnum_count >= 2 {
                return Ok(LocalOcrOutcome::Text(cleaned));
            }
            return Ok(LocalOcrOutcome::NoTextFound);
        }

        let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
        if lang == "deu+eng"
            && (stderr.contains("Failed loading language") || stderr.contains("Error opening data file"))
        {
            last_err = stderr;
            continue;
        }
        return Err(if stderr.is_empty() {
            format!("Tesseract fehlgeschlagen (Exit {:?}).", out.status.code())
        } else {
            format!("Tesseract fehlgeschlagen: {}", stderr.chars().take(240).collect::<String>())
        });
    }

    Err(format!(
        "Tesseract-Sprachdaten fehlen: {}",
        last_err.chars().take(240).collect::<String>()
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clean_ocr_text_normalizes_whitespace_and_form_feeds() {
        let raw = "  Rechnung Nr. 42 \r\n\r\n\r\n  Betrag: 19,99 €  \x0c\n\n  Danke! \n\n";
        assert_eq!(clean_ocr_text(raw), "Rechnung Nr. 42\n\nBetrag: 19,99 €\n\nDanke!");
    }

    #[test]
    fn is_ocr_image_accepts_raster_and_rejects_svg_and_pdf() {
        assert!(is_ocr_image("image/jpeg", "foto.jpg"));
        assert!(is_ocr_image("image/png", "shot.png"));
        assert!(is_ocr_image("image/webp", "pic.webp"));
        assert!(is_ocr_image("application/octet-stream", "scan.PNG"));
        assert!(!is_ocr_image("image/svg+xml", "icon.svg"));
        assert!(!is_ocr_image("application/pdf", "doc.pdf"));
    }
}
