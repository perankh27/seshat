use serde_json::Value as JsonValue;

// ==================== Base64 (RFC 4648) ====================

const B64_TABLE: &[u8; 64] =
    b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

pub fn base64_encode(input: &[u8]) -> String {
    let mut out = String::with_capacity(input.len().div_ceil(3) * 4);
    let mut chunks = input.chunks_exact(3);
    for c in &mut chunks {
        let n = ((c[0] as u32) << 16) | ((c[1] as u32) << 8) | (c[2] as u32);
        out.push(B64_TABLE[((n >> 18) & 63) as usize] as char);
        out.push(B64_TABLE[((n >> 12) & 63) as usize] as char);
        out.push(B64_TABLE[((n >> 6) & 63) as usize] as char);
        out.push(B64_TABLE[(n & 63) as usize] as char);
    }
    let rem = chunks.remainder();
    match rem.len() {
        1 => {
            let n = (rem[0] as u32) << 16;
            out.push(B64_TABLE[((n >> 18) & 63) as usize] as char);
            out.push(B64_TABLE[((n >> 12) & 63) as usize] as char);
            out.push('=');
            out.push('=');
        }
        2 => {
            let n = ((rem[0] as u32) << 16) | ((rem[1] as u32) << 8);
            out.push(B64_TABLE[((n >> 18) & 63) as usize] as char);
            out.push(B64_TABLE[((n >> 12) & 63) as usize] as char);
            out.push(B64_TABLE[((n >> 6) & 63) as usize] as char);
            out.push('=');
        }
        _ => {}
    }
    out
}

pub fn base64_decode(input: &str) -> Result<Vec<u8>, String> {
    let cleaned: Vec<u8> = input
        .bytes()
        .filter(|b| !b.is_ascii_whitespace())
        .collect();
    if cleaned.len() % 4 != 0 {
        return Err("Ungültige Base64-Länge".into());
    }
    let mut out = Vec::with_capacity((cleaned.len() / 4) * 3);
    for chunk in cleaned.chunks_exact(4) {
        let mut vals = [0u8; 4];
        let mut pad = 0usize;
        for (i, &b) in chunk.iter().enumerate() {
            if b == b'=' {
                pad += 1;
                vals[i] = 0;
            } else {
                vals[i] = match b {
                    b'A'..=b'Z' => b - b'A',
                    b'a'..=b'z' => b - b'a' + 26,
                    b'0'..=b'9' => b - b'0' + 52,
                    b'+' => 62,
                    b'/' => 63,
                    _ => return Err(format!("Ungültiges Base64-Zeichen: {}", b as char)),
                };
            }
        }
        let n = ((vals[0] as u32) << 18)
            | ((vals[1] as u32) << 12)
            | ((vals[2] as u32) << 6)
            | (vals[3] as u32);
        out.push(((n >> 16) & 0xff) as u8);
        if pad < 2 {
            out.push(((n >> 8) & 0xff) as u8);
        }
        if pad == 0 {
            out.push((n & 0xff) as u8);
        }
    }
    Ok(out)
}

// ==================== SHA-256 (FIPS 180-4) ====================

const SHA256_K: [u32; 64] = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];

pub fn sha256_hex(data: &[u8]) -> String {
    let mut h: [u32; 8] = [
        0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
        0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
    ];

    let bit_len = (data.len() as u64).wrapping_mul(8);
    let mut padded = Vec::with_capacity(data.len() + 72);
    padded.extend_from_slice(data);
    padded.push(0x80);
    while (padded.len() % 64) != 56 {
        padded.push(0);
    }
    padded.extend_from_slice(&bit_len.to_be_bytes());

    for block in padded.chunks_exact(64) {
        let mut w = [0u32; 64];
        for i in 0..16 {
            w[i] = u32::from_be_bytes([
                block[i * 4],
                block[i * 4 + 1],
                block[i * 4 + 2],
                block[i * 4 + 3],
            ]);
        }
        for i in 16..64 {
            let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
            let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
            w[i] = w[i - 16]
                .wrapping_add(s0)
                .wrapping_add(w[i - 7])
                .wrapping_add(s1);
        }

        let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut hh] = h;
        for i in 0..64 {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let ch = (e & f) ^ ((!e) & g);
            let temp1 = hh
                .wrapping_add(s1)
                .wrapping_add(ch)
                .wrapping_add(SHA256_K[i])
                .wrapping_add(w[i]);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let maj = (a & b) ^ (a & c) ^ (b & c);
            let temp2 = s0.wrapping_add(maj);

            hh = g;
            g = f;
            f = e;
            e = d.wrapping_add(temp1);
            d = c;
            c = b;
            b = a;
            a = temp1.wrapping_add(temp2);
        }

        h[0] = h[0].wrapping_add(a);
        h[1] = h[1].wrapping_add(b);
        h[2] = h[2].wrapping_add(c);
        h[3] = h[3].wrapping_add(d);
        h[4] = h[4].wrapping_add(e);
        h[5] = h[5].wrapping_add(f);
        h[6] = h[6].wrapping_add(g);
        h[7] = h[7].wrapping_add(hh);
    }

    let mut hex = String::with_capacity(64);
    for word in h {
        hex.push_str(&format!("{word:08x}"));
    }
    hex
}

// ==================== TipTap Doc Utilities ====================

/// Extracts readable plain text from a TipTap / ProseMirror JSON document.
pub fn extract_doc_text(doc: &JsonValue) -> String {
    let mut out = String::new();
    collect_text(doc, &mut out);
    out.trim().to_string()
}

fn collect_text(node: &JsonValue, out: &mut String) {
    let node_type = node.get("type").and_then(|t| t.as_str()).unwrap_or("");
    if node_type == "seshatMention" {
        if let Some(label) = node
            .get("attrs")
            .and_then(|a| a.get("label"))
            .and_then(|l| l.as_str())
        {
            out.push('@');
            out.push_str(label);
        }
    } else if node_type == "seshatImage" {
        if let Some(attrs) = node.get("attrs") {
            if let Some(cap) = attrs.get("caption").and_then(|c| c.as_str()).filter(|s| !s.trim().is_empty()) {
                out.push_str(cap);
                out.push('\n');
            } else if let Some(fname) = attrs.get("filename").and_then(|c| c.as_str()) {
                out.push_str(fname);
                out.push('\n');
            }
        }
    } else if node_type == "seshatToggle" {
        if let Some(summary) = node
            .get("attrs")
            .and_then(|a| a.get("summary"))
            .and_then(|s| s.as_str())
            .filter(|s| !s.trim().is_empty())
        {
            out.push_str(summary);
            out.push('\n');
        }
    } else if node_type == "seshatEmbed" {
        if let Some(title) = node
            .get("attrs")
            .and_then(|a| a.get("title"))
            .and_then(|s| s.as_str())
            .filter(|s| !s.trim().is_empty())
        {
            out.push_str(title);
            out.push('\n');
        }
    } else if node_type == "seshatMermaid" {
        if let Some(attrs) = node.get("attrs") {
            if let Some(cap) = attrs.get("caption").and_then(|s| s.as_str()).filter(|s| !s.trim().is_empty()) {
                out.push_str(cap);
                out.push('\n');
            }
            if let Some(code) = attrs.get("code").and_then(|s| s.as_str()).filter(|s| !s.trim().is_empty()) {
                out.push_str(code);
                out.push('\n');
            }
        }
    } else if node_type == "seshatMathBlock" {
        if let Some(attrs) = node.get("attrs") {
            if let Some(cap) = attrs.get("caption").and_then(|s| s.as_str()).filter(|s| !s.trim().is_empty()) {
                out.push_str(cap);
                out.push('\n');
            }
            if let Some(latex) = attrs.get("latex").and_then(|s| s.as_str()).filter(|s| !s.trim().is_empty()) {
                out.push_str(latex);
                out.push('\n');
            }
        }
    } else if node_type == "seshatMathInline" {
        if let Some(latex) = node
            .get("attrs")
            .and_then(|a| a.get("latex"))
            .and_then(|s| s.as_str())
            .filter(|s| !s.trim().is_empty())
        {
            out.push_str(latex);
        }
    } else if node_type == "seshatFactInput" {
        if let Some(attrs) = node.get("attrs") {
            let p_title = attrs.get("predicateTitle").and_then(|s| s.as_str()).unwrap_or("");
            let val = attrs.get("recordedValue").and_then(|s| s.as_str()).unwrap_or("");
            let unit = attrs.get("unit").and_then(|s| s.as_str()).unwrap_or("");
            let note = attrs.get("recordedNote").and_then(|s| s.as_str()).unwrap_or("");
            if !p_title.is_empty() {
                out.push_str(p_title);
                if !val.is_empty() {
                    out.push_str(": ");
                    out.push_str(val);
                    if !unit.is_empty() {
                        out.push(' ');
                        out.push_str(unit);
                    }
                }
                if !note.is_empty() {
                    out.push_str(" (");
                    out.push_str(note);
                    out.push(')');
                }
                out.push(' ');
            }
        }
    }
    if let Some(text) = node.get("text").and_then(|t| t.as_str()) {
        out.push_str(text);
    }
    if let Some(children) = node.get("content").and_then(|c| c.as_array()) {
        for child in children {
            collect_text(child, out);
        }
    }
    if matches!(
        node_type,
        "paragraph"
            | "heading"
            | "listItem"
            | "taskItem"
            | "blockquote"
            | "codeBlock"
            | "tableRow"
            | "seshatToggle"
            | "seshatCallout"
    ) && !out.ends_with('\n')
    {
        out.push('\n');
    } else if matches!(node_type, "tableCell" | "tableHeader") && !out.ends_with(' ') && !out.ends_with('\n') {
        out.push(' ');
    }
}

/// Extracts all entity IDs referenced via Anytype-style `@` mention nodes (`seshatMention`).
pub fn extract_doc_mention_ids(doc: &JsonValue) -> Vec<String> {
    let mut ids = Vec::new();
    collect_mention_ids(doc, &mut ids);
    ids
}

fn collect_mention_ids(node: &JsonValue, out: &mut Vec<String>) {
    let node_type = node.get("type").and_then(|t| t.as_str()).unwrap_or("");
    if node_type == "seshatMention" {
        if let Some(id) = node
            .get("attrs")
            .and_then(|a| a.get("id"))
            .and_then(|v| v.as_str())
            .filter(|s| !s.trim().is_empty())
        {
            out.push(id.to_string());
        }
    } else if node_type == "seshatEmbed" {
        if let Some(id) = node
            .get("attrs")
            .and_then(|a| a.get("entityId"))
            .and_then(|v| v.as_str())
            .filter(|s| !s.trim().is_empty())
        {
            out.push(id.to_string());
        }
    }
    if let Some(children) = node.get("content").and_then(|c| c.as_array()) {
        for child in children {
            collect_mention_ids(child, out);
        }
    }
}

/// Renders a TipTap JSON document into clean Markdown for export.
pub fn render_doc_markdown(doc: &JsonValue) -> String {
    let mut out = String::new();
    if let Some(children) = doc.get("content").and_then(|c| c.as_array()) {
        for child in children {
            render_block(child, &mut out, 0);
        }
    }
    out.trim().to_string()
}

fn render_block(node: &JsonValue, out: &mut String, indent: usize) {
    let kind = node.get("type").and_then(|t| t.as_str()).unwrap_or("");
    let pad = "  ".repeat(indent);
    match kind {
        "heading" => {
            let level = node
                .get("attrs")
                .and_then(|a| a.get("level"))
                .and_then(|l| l.as_u64())
                .unwrap_or(2)
                .clamp(1, 6) as usize;
            out.push_str(&"#".repeat(level));
            out.push(' ');
            render_inline_children(node, out);
            out.push_str("\n\n");
        }
        "paragraph" => {
            let mut line = String::new();
            render_inline_children(node, &mut line);
            if !line.trim().is_empty() {
                out.push_str(&pad);
                out.push_str(&line);
                out.push_str("\n\n");
            }
        }
        "bulletList" => {
            if let Some(items) = node.get("content").and_then(|c| c.as_array()) {
                for item in items {
                    let mut line = String::new();
                    collect_inline_text(item, &mut line);
                    out.push_str(&format!("{pad}- {}\n", line.trim()));
                }
                out.push('\n');
            }
        }
        "orderedList" => {
            if let Some(items) = node.get("content").and_then(|c| c.as_array()) {
                for (idx, item) in items.iter().enumerate() {
                    let mut line = String::new();
                    collect_inline_text(item, &mut line);
                    out.push_str(&format!("{pad}{}. {}\n", idx + 1, line.trim()));
                }
                out.push('\n');
            }
        }
        "taskList" => {
            if let Some(items) = node.get("content").and_then(|c| c.as_array()) {
                for item in items {
                    let checked = item
                        .get("attrs")
                        .and_then(|a| a.get("checked"))
                        .and_then(|b| b.as_bool())
                        .unwrap_or(false);
                    let mut line = String::new();
                    collect_inline_text(item, &mut line);
                    let mark = if checked { "x" } else { " " };
                    out.push_str(&format!("{pad}- [{mark}] {}\n", line.trim()));
                }
                out.push('\n');
            }
        }
        "blockquote" => {
            let text = extract_doc_text(node);
            for line in text.lines() {
                out.push_str(&format!("> {line}\n"));
            }
            out.push('\n');
        }
        "codeBlock" => {
            let lang = node
                .get("attrs")
                .and_then(|a| a.get("language"))
                .and_then(|s| s.as_str())
                .unwrap_or("");
            let text = extract_doc_text(node);
            out.push_str(&format!("```{lang}\n"));
            out.push_str(&text);
            out.push_str("\n```\n\n");
        }
        "seshatMermaid" => {
            let code = node
                .get("attrs")
                .and_then(|a| a.get("code"))
                .and_then(|s| s.as_str())
                .unwrap_or("");
            out.push_str("```mermaid\n");
            out.push_str(code.trim());
            out.push_str("\n```\n\n");
        }
        "seshatMathBlock" => {
            let latex = node
                .get("attrs")
                .and_then(|a| a.get("latex"))
                .and_then(|s| s.as_str())
                .unwrap_or("");
            out.push_str("$$\n");
            out.push_str(latex.trim());
            out.push_str("\n$$\n\n");
        }
        "horizontalRule" => {
            out.push_str("---\n\n");
        }
        "table" => {
            if let Some(rows) = node.get("content").and_then(|c| c.as_array()) {
                for (r_idx, row) in rows.iter().enumerate() {
                    let cells = row
                        .get("content")
                        .and_then(|c| c.as_array())
                        .cloned()
                        .unwrap_or_default();
                    let rendered: Vec<String> = cells
                        .iter()
                        .map(|cell| {
                            let mut txt = String::new();
                            collect_inline_text(cell, &mut txt);
                            txt.trim().replace('|', "\\|").replace('\n', " ")
                        })
                        .collect();
                    out.push_str(&format!("| {} |\n", rendered.join(" | ")));
                    if r_idx == 0 {
                        let sep = vec!["---"; rendered.len().max(1)].join(" | ");
                        out.push_str(&format!("| {sep} |\n"));
                    }
                }
                out.push('\n');
            }
        }
        "seshatToggle" => {
            let summary = node
                .get("attrs")
                .and_then(|a| a.get("summary"))
                .and_then(|s| s.as_str())
                .unwrap_or("Details");
            out.push_str(&format!("<details>\n<summary>{summary}</summary>\n\n"));
            if let Some(children) = node.get("content").and_then(|c| c.as_array()) {
                for child in children {
                    render_block(child, out, indent);
                }
            }
            out.push_str("</details>\n\n");
        }
        "seshatCallout" => {
            let tone = node
                .get("attrs")
                .and_then(|a| a.get("tone"))
                .and_then(|s| s.as_str())
                .unwrap_or("info")
                .to_uppercase();
            out.push_str(&format!("> [!{tone}]\n"));
            let text = extract_doc_text(node);
            for line in text.lines() {
                out.push_str(&format!("> {line}\n"));
            }
            out.push('\n');
        }
        "seshatImage" => {
            let attrs = node.get("attrs");
            let att_id = attrs
                .and_then(|a| a.get("attachmentId"))
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let fname = attrs
                .and_then(|a| a.get("filename"))
                .and_then(|v| v.as_str())
                .unwrap_or("image");
            let caption = attrs
                .and_then(|a| a.get("caption"))
                .and_then(|v| v.as_str())
                .filter(|s| !s.trim().is_empty())
                .unwrap_or(fname);
            out.push_str(&format!("![{caption}](attachment:{att_id})\n\n"));
        }
        "seshatEmbed" => {
            let title = node
                .get("attrs")
                .and_then(|a| a.get("title"))
                .and_then(|v| v.as_str())
                .filter(|s| !s.trim().is_empty())
                .unwrap_or("Objekt");
            out.push_str(&format!("![[{title}]]\n\n"));
        }
        _ => {
            if let Some(children) = node.get("content").and_then(|c| c.as_array()) {
                for child in children {
                    render_block(child, out, indent);
                }
            }
        }
    }
}

fn render_inline_children(node: &JsonValue, out: &mut String) {
    if let Some(children) = node.get("content").and_then(|c| c.as_array()) {
        for child in children {
            let kind = child.get("type").and_then(|t| t.as_str()).unwrap_or("");
            if kind == "text" {
                let text = child.get("text").and_then(|t| t.as_str()).unwrap_or("");
                let marks = child
                    .get("marks")
                    .and_then(|m| m.as_array())
                    .cloned()
                    .unwrap_or_default();
                let mut wrapped = text.to_string();
                for m in &marks {
                    match m.get("type").and_then(|t| t.as_str()).unwrap_or("") {
                        "code" => wrapped = format!("`{wrapped}`"),
                        "bold" => wrapped = format!("**{wrapped}**"),
                        "italic" => wrapped = format!("*{wrapped}*"),
                        "strike" => wrapped = format!("~~{wrapped}~~"),
                        "link" => {
                            if let Some(href) = m
                                .get("attrs")
                                .and_then(|a| a.get("href"))
                                .and_then(|h| h.as_str())
                                .filter(|h| !h.is_empty())
                            {
                                wrapped = format!("[{wrapped}]({href})");
                            }
                        }
                        _ => {}
                    }
                }
                out.push_str(&wrapped);
            } else if kind == "seshatMention" {
                let label = child
                    .get("attrs")
                    .and_then(|a| a.get("label"))
                    .and_then(|l| l.as_str())
                    .unwrap_or("Objekt");
                out.push_str(&format!("[[{label}]]"));
            } else if kind == "seshatMathInline" {
                let latex = child
                    .get("attrs")
                    .and_then(|a| a.get("latex"))
                    .and_then(|l| l.as_str())
                    .unwrap_or("");
                if !latex.trim().is_empty() {
                    out.push_str(&format!("${}$", latex.trim()));
                }
            } else if kind == "hardBreak" {
                out.push('\n');
            } else {
                render_inline_children(child, out);
            }
        }
    }
}

fn collect_inline_text(node: &JsonValue, out: &mut String) {
    if let Some(children) = node.get("content").and_then(|c| c.as_array()) {
        for child in children {
            let kind = child.get("type").and_then(|t| t.as_str()).unwrap_or("");
            if kind == "paragraph" {
                if !out.is_empty() {
                    out.push(' ');
                }
                render_inline_children(child, out);
            } else {
                collect_inline_text(child, out);
            }
        }
    }
}

/// Extracts `[[Target]]` wiki-link targets (supporting optional `[[Target|Alias]]`) from plain text.
pub fn extract_wiki_links(text: &str) -> Vec<String> {
    let mut results = Vec::new();
    let mut rest = text;
    while let Some(start) = rest.find("[[") {
        let after = &rest[start + 2..];
        let Some(end) = after.find("]]") else {
            break;
        };
        let raw_inner = after[..end].trim();
        if !raw_inner.is_empty() && !raw_inner.contains('\n') {
            let target = raw_inner
                .split('|')
                .next()
                .unwrap_or(raw_inner)
                .trim()
                .to_string();
            if !target.is_empty() {
                results.push(target);
            }
        }
        rest = &after[end + 2..];
    }
    results
}

/// Builds a short snippet centered around the first match of `needle` (case-insensitive).
pub fn build_snippet(haystack: &str, needle: &str, max_chars: usize) -> String {
    let compact: String = haystack
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    if compact.chars().count() <= max_chars {
        return compact;
    }

    let lower = compact.to_lowercase();
    let needle_lower = needle.to_lowercase();
    let chars: Vec<char> = compact.chars().collect();
    let match_char_idx = if let Some(byte_idx) = lower.find(&needle_lower) {
        lower[..byte_idx].chars().count()
    } else {
        0
    };

    let half = max_chars / 2;
    let start = match_char_idx.saturating_sub(half);
    let end = (start + max_chars).min(chars.len());
    let start = end.saturating_sub(max_chars);

    let mut snippet = String::new();
    if start > 0 {
        snippet.push('…');
    }
    for ch in &chars[start..end] {
        snippet.push(*ch);
    }
    if end < chars.len() {
        snippet.push('…');
    }
    snippet
}
