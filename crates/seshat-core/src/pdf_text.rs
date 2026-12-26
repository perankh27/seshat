use lopdf::Document;

const MAX_EXTRACTED_CHARS: usize = 120_000;

/// Extracts readable UTF-8 text from a PDF byte buffer using pure-Rust `lopdf`.
/// Returns `None` if the PDF has no embedded text layer (e.g. a pure scan) or cannot be parsed.
pub fn extract_pdf_text(bytes: &[u8]) -> Option<String> {
    if bytes.len() < 8 {
        return None;
    }
    let doc = Document::load_mem(bytes).ok()?;
    let pages = doc.get_pages();
    if pages.is_empty() {
        return None;
    }

    let mut page_nums: Vec<u32> = pages.keys().copied().collect();
    page_nums.sort_unstable();

    let mut out = String::new();
    for page_num in page_nums {
        if out.chars().count() >= MAX_EXTRACTED_CHARS {
            break;
        }
        if let Ok(raw) = doc.extract_text(&[page_num]) {
            let cleaned = normalize_extracted_text(&raw);
            if !cleaned.is_empty() {
                if !out.is_empty() {
                    out.push_str("\n\n");
                }
                out.push_str(&cleaned);
            }
        }
    }

    finalize_extracted_text(out)
}

/// Automatically extracts searchable plain text from supported attachments (PDFs and text files).
pub fn extract_attachment_text(filename: &str, mime_type: &str, bytes: &[u8]) -> Option<String> {
    let lower_name = filename.to_lowercase();
    let lower_mime = mime_type.to_lowercase();

    if lower_mime == "application/pdf" || lower_name.ends_with(".pdf") {
        return extract_pdf_text(bytes);
    }

    if lower_mime.starts_with("text/")
        || lower_mime == "application/json"
        || lower_name.ends_with(".txt")
        || lower_name.ends_with(".md")
        || lower_name.ends_with(".csv")
        || lower_name.ends_with(".json")
    {
        let text = String::from_utf8_lossy(bytes);
        return finalize_extracted_text(normalize_extracted_text(&text));
    }

    None
}

fn normalize_extracted_text(raw: &str) -> String {
    let mut lines: Vec<String> = Vec::new();
    let mut prev_blank = false;
    for line in raw.lines() {
        let trimmed: String = line
            .chars()
            .filter(|c| !c.is_control() || *c == '\t')
            .collect::<String>()
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ");
        if trimmed.is_empty() {
            if !prev_blank && !lines.is_empty() {
                lines.push(String::new());
                prev_blank = true;
            }
        } else {
            lines.push(trimmed);
            prev_blank = false;
        }
    }
    lines.join("\n").trim().to_string()
}

fn finalize_extracted_text(text: String) -> Option<String> {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return None;
    }
    if trimmed.chars().count() <= MAX_EXTRACTED_CHARS {
        Some(trimmed.to_string())
    } else {
        Some(trimmed.chars().take(MAX_EXTRACTED_CHARS).collect())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use lopdf::content::{Content, Operation};
    use lopdf::{dictionary, Object, Stream};

    fn make_sample_pdf(text: &str) -> Vec<u8> {
        let mut doc = Document::with_version("1.5");
        let pages_id = doc.new_object_id();
        let font_id = doc.add_object(dictionary! {
            "Type" => "Font",
            "Subtype" => "Type1",
            "BaseFont" => "Helvetica",
        });
        let resources_id = doc.add_object(dictionary! {
            "Font" => dictionary! {
                "F1" => font_id,
            },
        });
        let content = Content {
            operations: vec![
                Operation::new("BT", vec![]),
                Operation::new("Tf", vec!["F1".into(), 12.into()]),
                Operation::new("Td", vec![50.into(), 700.into()]),
                Operation::new("Tj", vec![Object::string_literal(text)]),
                Operation::new("ET", vec![]),
            ],
        };
        let content_id = doc.add_object(Stream::new(dictionary! {}, content.encode().unwrap()));
        let page_id = doc.add_object(dictionary! {
            "Type" => "Page",
            "Parent" => pages_id,
            "Contents" => content_id,
            "Resources" => resources_id,
            "MediaBox" => vec![0.into(), 0.into(), 595.into(), 842.into()],
        });
        let pages = dictionary! {
            "Type" => "Pages",
            "Kids" => vec![page_id.into()],
            "Count" => 1,
        };
        doc.objects.insert(pages_id, Object::Dictionary(pages));
        let catalog_id = doc.add_object(dictionary! {
            "Type" => "Catalog",
            "Pages" => pages_id,
        });
        doc.trailer.set("Root", catalog_id);
        let mut buf = Vec::new();
        doc.save_to(&mut buf).unwrap();
        buf
    }

    #[test]
    fn extracts_text_from_generated_pdf() {
        let pdf_bytes = make_sample_pdf("Rechnung Tierarztpraxis 84,50 EUR");
        let extracted = extract_attachment_text("rechnung.pdf", "application/pdf", &pdf_bytes)
            .expect("should extract text from PDF");
        assert!(extracted.contains("Rechnung Tierarztpraxis 84,50 EUR"));
    }
}
