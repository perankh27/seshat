use serde_json::{json, Value as JsonValue};

use crate::util::extract_doc_text;

#[derive(Debug, Clone)]
pub struct DocMergeResult {
    pub doc_json: JsonValue,
    pub conflict_count: usize,
}

fn is_empty_paragraph(node: &JsonValue) -> bool {
    if node.get("type").and_then(|v| v.as_str()) != Some("paragraph") {
        return false;
    }
    match node.get("content").and_then(|v| v.as_array()) {
        None => true,
        Some(arr) if arr.is_empty() => true,
        Some(arr) => arr.iter().all(|c| {
            c.get("type").and_then(|v| v.as_str()) == Some("text")
                && c.get("text")
                    .and_then(|t| t.as_str())
                    .map(|s| s.trim().is_empty())
                    .unwrap_or(true)
        }),
    }
}

fn trim_trailing_empty_paragraphs(blocks: &[JsonValue]) -> Vec<JsonValue> {
    let mut end = blocks.len();
    while end > 0 && is_empty_paragraph(&blocks[end - 1]) {
        end -= 1;
    }
    blocks[..end].to_vec()
}

fn extract_blocks(doc: &JsonValue) -> Vec<JsonValue> {
    let raw = doc
        .get("content")
        .and_then(|v| v.as_array())
        .map(|a| a.as_slice())
        .unwrap_or(&[]);
    trim_trailing_empty_paragraphs(raw)
}

fn wrap_blocks_in_doc(blocks: Vec<JsonValue>) -> JsonValue {
    let content = if blocks.is_empty() {
        vec![json!({ "type": "paragraph" })]
    } else {
        blocks
    };
    json!({
        "type": "doc",
        "content": content,
    })
}

fn canonical_block_key(node: &JsonValue) -> String {
    serde_json::to_string(node).unwrap_or_default()
}

/// Computes the Longest Common Subsequence index pairs between two key slices.
fn lcs_pairs_keys<T: Eq>(keys_a: &[T], keys_b: &[T]) -> Vec<(usize, usize)> {
    let m = keys_a.len();
    let n = keys_b.len();
    if m == 0 || n == 0 {
        return Vec::new();
    }

    // Guard against huge docs: match prefix/suffix first
    let mut prefix = 0usize;
    while prefix < m && prefix < n && keys_a[prefix] == keys_b[prefix] {
        prefix += 1;
    }
    let mut suffix = 0usize;
    while suffix + prefix < m
        && suffix + prefix < n
        && keys_a[m - 1 - suffix] == keys_b[n - 1 - suffix]
    {
        suffix += 1;
    }

    let mut pairs = Vec::with_capacity(prefix + suffix + 16);
    for i in 0..prefix {
        pairs.push((i, i));
    }

    let mid_a = &keys_a[prefix..m - suffix];
    let mid_b = &keys_b[prefix..n - suffix];
    let mm = mid_a.len();
    let mn = mid_b.len();

    if mm > 0 && mn > 0 && mm.saturating_mul(mn) <= 250_000 {
        let mut dp = vec![vec![0u32; mn + 1]; mm + 1];
        for i in (0..mm).rev() {
            for j in (0..mn).rev() {
                dp[i][j] = if mid_a[i] == mid_b[j] {
                    dp[i + 1][j + 1] + 1
                } else {
                    dp[i + 1][j].max(dp[i][j + 1])
                };
            }
        }
        let mut i = 0;
        let mut j = 0;
        while i < mm && j < mn {
            if mid_a[i] == mid_b[j] {
                pairs.push((prefix + i, prefix + j));
                i += 1;
                j += 1;
            } else if dp[i + 1][j] >= dp[i][j + 1] {
                i += 1;
            } else {
                j += 1;
            }
        }
    }

    for s in (0..suffix).rev() {
        pairs.push((m - 1 - s, n - 1 - s));
    }
    pairs
}

/// Computes the Longest Common Subsequence index pairs between two block slices.
fn lcs_pairs(a: &[JsonValue], b: &[JsonValue]) -> Vec<(usize, usize)> {
    let keys_a: Vec<String> = a.iter().map(canonical_block_key).collect();
    let keys_b: Vec<String> = b.iter().map(canonical_block_key).collect();
    lcs_pairs_keys(&keys_a, &keys_b)
}

/// Losslessly splits text into alternating whitespace and non-whitespace runs.
/// Keeping non-whitespace runs atomic ensures numbers, times (e.g. `14:00`), and words
/// are never spliced mid-token.
fn tokenize_preserving_ws(text: &str) -> Vec<&str> {
    let mut tokens = Vec::new();
    let mut iter = text.char_indices().peekable();
    while let Some((start, ch)) = iter.next() {
        let is_ws = ch.is_whitespace();
        let mut end = start + ch.len_utf8();
        while let Some(&(next_idx, next_ch)) = iter.peek() {
            if next_ch.is_whitespace() == is_ws {
                end = next_idx + next_ch.len_utf8();
                iter.next();
            } else {
                break;
            }
        }
        tokens.push(&text[start..end]);
    }
    tokens
}

/// Conservative 3-way word-level text merge.
/// Returns `Some(merged)` only when both edits affect disjoint spans separated by at least
/// one unchanged non-whitespace token. Any overlapping edit or colliding insertion returns `None`
/// so the caller falls back cleanly to an explicit `(⚡ Konflikt: …)` marker.
fn try_merge_plain_text_3way(base: &str, left: &str, right: &str) -> Option<String> {
    if left == right {
        return Some(left.to_string());
    }
    if left == base {
        return Some(right.to_string());
    }
    if right == base {
        return Some(left.to_string());
    }
    if base.is_empty() || left.is_empty() || right.is_empty() {
        return None;
    }

    let b = tokenize_preserving_ws(base);
    let l = tokenize_preserving_ws(left);
    let r = tokenize_preserving_ws(right);

    if b.len() > 4000 || l.len() > 4000 || r.len() > 4000 {
        return None;
    }

    let pairs_l = lcs_pairs_keys(&b, &l);
    let pairs_r = lcs_pairs_keys(&b, &r);

    let mut base_to_l = vec![None; b.len()];
    for (bi, li) in pairs_l {
        base_to_l[bi] = Some(li);
    }
    let mut base_to_r = vec![None; b.len()];
    for (bi, ri) in pairs_r {
        base_to_r[bi] = Some(ri);
    }

    // Require at least one unchanged non-whitespace anchor token shared across all three versions
    let has_shared_word_anchor = (0..b.len()).any(|i| {
        base_to_l[i].is_some() && base_to_r[i].is_some() && !b[i].chars().all(char::is_whitespace)
    });
    if !has_shared_word_anchor {
        return None;
    }

    let merge_insertion = |out: &mut String, ins_l: &[&str], ins_r: &[&str]| -> bool {
        if ins_l == ins_r || ins_r.is_empty() {
            for tok in ins_l {
                out.push_str(tok);
            }
            true
        } else if ins_l.is_empty() {
            for tok in ins_r {
                out.push_str(tok);
            }
            true
        } else {
            false
        }
    };

    let mut out = String::with_capacity(left.len().max(right.len()) + 32);
    let mut cur_b = 0usize;
    let mut cur_l = 0usize;
    let mut cur_r = 0usize;

    while cur_b < b.len() {
        match (base_to_l[cur_b], base_to_r[cur_b]) {
            (Some(li), Some(ri)) => {
                if !merge_insertion(&mut out, &l[cur_l..li], &r[cur_r..ri]) {
                    return None;
                }
                out.push_str(b[cur_b]);
                cur_b += 1;
                cur_l = li + 1;
                cur_r = ri + 1;
            }
            (Some(li), None) => {
                // Left kept this span unchanged; Right edited or deleted it.
                let mut end_b = cur_b + 1;
                while end_b < b.len()
                    && base_to_l[end_b] == Some(li + (end_b - cur_b))
                    && base_to_r[end_b].is_none()
                {
                    end_b += 1;
                }
                let end_l = li + (end_b - cur_b);
                if end_b == b.len() {
                    if cur_l < li {
                        return None;
                    }
                    for tok in &r[cur_r..] {
                        out.push_str(tok);
                    }
                    cur_b = end_b;
                    cur_l = end_l;
                    cur_r = r.len();
                } else if let Some(next_r) = base_to_r[end_b] {
                    if cur_l < li {
                        return None;
                    }
                    for tok in &r[cur_r..next_r] {
                        out.push_str(tok);
                    }
                    cur_b = end_b;
                    cur_l = end_l;
                    cur_r = next_r;
                } else {
                    return None;
                }
            }
            (None, Some(ri)) => {
                // Right kept this span unchanged; Left edited or deleted it.
                let mut end_b = cur_b + 1;
                while end_b < b.len()
                    && base_to_r[end_b] == Some(ri + (end_b - cur_b))
                    && base_to_l[end_b].is_none()
                {
                    end_b += 1;
                }
                let end_r = ri + (end_b - cur_b);
                if end_b == b.len() {
                    if cur_r < ri {
                        return None;
                    }
                    for tok in &l[cur_l..] {
                        out.push_str(tok);
                    }
                    cur_b = end_b;
                    cur_l = l.len();
                    cur_r = end_r;
                } else if let Some(next_l) = base_to_l[end_b] {
                    if cur_r < ri {
                        return None;
                    }
                    for tok in &l[cur_l..next_l] {
                        out.push_str(tok);
                    }
                    cur_b = end_b;
                    cur_l = next_l;
                    cur_r = end_r;
                } else {
                    return None;
                }
            }
            (None, None) => {
                return None;
            }
        }
    }

    if cur_l < l.len() || cur_r < r.len() {
        if !merge_insertion(&mut out, &l[cur_l..], &r[cur_r..]) {
            return None;
        }
    }

    Some(out)
}

fn extract_plain_inline_text(block: &JsonValue) -> Option<String> {
    if !is_inline_text_block(block) {
        return None;
    }
    let content = match block.get("content") {
        None => return Some(String::new()),
        Some(v) => v.as_array()?,
    };
    let mut text = String::new();
    for node in content {
        if node.get("type").and_then(|v| v.as_str()) != Some("text") {
            return None;
        }
        if let Some(marks) = node.get("marks").and_then(|m| m.as_array()) {
            if !marks.is_empty() {
                return None;
            }
        }
        text.push_str(node.get("text").and_then(|t| t.as_str())?);
    }
    Some(text)
}

fn with_plain_inline_text(template: &JsonValue, text: String) -> JsonValue {
    let mut cloned = template.clone();
    if let Some(obj) = cloned.as_object_mut() {
        if text.is_empty() {
            obj.remove("content");
        } else {
            obj.insert(
                "content".into(),
                json!([{ "type": "text", "text": text }]),
            );
        }
    }
    cloned
}

/// Attempts a lossless word-level 3-way merge for plain `paragraph`, `heading`,
/// `taskItem`, or `listItem` blocks without marks or custom inline nodes.
fn try_merge_text_block_3way(
    base: &JsonValue,
    left: &JsonValue,
    right: &JsonValue,
) -> Option<JsonValue> {
    let ty = base.get("type").and_then(|v| v.as_str())?;
    if left.get("type").and_then(|v| v.as_str()) != Some(ty)
        || right.get("type").and_then(|v| v.as_str()) != Some(ty)
    {
        return None;
    }

    if is_inline_text_block(base) {
        if base.get("attrs") != left.get("attrs") || base.get("attrs") != right.get("attrs") {
            return None;
        }
        let bt = extract_plain_inline_text(base)?;
        let lt = extract_plain_inline_text(left)?;
        let rt = extract_plain_inline_text(right)?;
        let merged = try_merge_plain_text_3way(&bt, &lt, &rt)?;
        return Some(with_plain_inline_text(left, merged));
    }

    if matches!(ty, "taskItem" | "listItem") {
        let b_children = base.get("content")?.as_array()?;
        let l_children = left.get("content")?.as_array()?;
        let r_children = right.get("content")?.as_array()?;
        if b_children.len() != 1 || l_children.len() != 1 || r_children.len() != 1 {
            return None;
        }
        let bt = extract_plain_inline_text(&b_children[0])?;
        let lt = extract_plain_inline_text(&l_children[0])?;
        let rt = extract_plain_inline_text(&r_children[0])?;
        let merged_text = try_merge_plain_text_3way(&bt, &lt, &rt)?;

        let mut merged_item = left.clone();
        if ty == "taskItem" {
            let b_chk = base.pointer("/attrs/checked").and_then(|v| v.as_bool()).unwrap_or(false);
            let l_chk = left.pointer("/attrs/checked").and_then(|v| v.as_bool()).unwrap_or(false);
            let r_chk = right.pointer("/attrs/checked").and_then(|v| v.as_bool()).unwrap_or(false);
            let merged_chk = if l_chk == b_chk {
                r_chk
            } else if r_chk == b_chk {
                l_chk
            } else {
                l_chk || r_chk
            };
            if let Some(amap) = merged_item
                .as_object_mut()
                .and_then(|o| o.entry("attrs").or_insert_with(|| json!({})).as_object_mut())
            {
                amap.insert("checked".into(), JsonValue::Bool(merged_chk));
            }
        }
        if let Some(children) = merged_item.get_mut("content").and_then(|c| c.as_array_mut()) {
            children[0] = with_plain_inline_text(&l_children[0], merged_text);
        }
        return Some(merged_item);
    }

    None
}

fn is_list_container(node: &JsonValue) -> bool {
    matches!(
        node.get("type").and_then(|v| v.as_str()),
        Some("taskList" | "bulletList" | "orderedList")
    )
}

fn is_inline_text_block(node: &JsonValue) -> bool {
    matches!(
        node.get("type").and_then(|v| v.as_str()),
        Some("paragraph" | "heading")
    )
}

fn append_conflict_inline_to_block(base_block: &JsonValue, suffix_text: &str) -> JsonValue {
    let mut cloned = base_block.clone();
    let Some(obj) = cloned.as_object_mut() else {
        return cloned;
    };
    let content = obj
        .entry("content")
        .or_insert_with(|| JsonValue::Array(Vec::new()));
    if let Some(arr) = content.as_array_mut() {
        if !arr.is_empty() {
            arr.push(json!({ "type": "text", "text": " " }));
        }
        arr.push(json!({
            "type": "text",
            "marks": [{ "type": "italic" }],
            "text": suffix_text,
        }));
    }
    cloned
}

/// Builds a readable pragmatic conflict representation for two colliding blocks `a` and `b`.
fn build_block_conflict(a: &JsonValue, b: &JsonValue) -> Vec<JsonValue> {
    let text_b = extract_doc_text(b);
    let text_a = extract_doc_text(a);

    // Same simple block type (e.g. both paragraphs or both headings): show conflict cleanly in parentheses inline!
    if is_inline_text_block(a)
        && a.get("type") == b.get("type")
        && !text_b.is_empty()
        && !text_b.contains('\n')
    {
        let marker = format!("(⚡ Konflikt: {text_b})");
        return vec![append_conflict_inline_to_block(a, &marker)];
    }

    // Both are taskItem / listItem with a single paragraph child: annotate inline in parentheses inside the item!
    if matches!(
        a.get("type").and_then(|v| v.as_str()),
        Some("taskItem" | "listItem")
    ) && a.get("type") == b.get("type")
    {
        let a_checked = a.pointer("/attrs/checked").and_then(|v| v.as_bool());
        let b_checked = b.pointer("/attrs/checked").and_then(|v| v.as_bool());
        // If text is identical and ONLY checkbox state differs, prefer checked=true cleanly without corrupting text
        if text_a == text_b && a_checked != b_checked {
            let mut merged_item = a.clone();
            if let Some(amap) = merged_item
                .as_object_mut()
                .and_then(|o| o.get_mut("attrs"))
                .and_then(|v| v.as_object_mut())
            {
                amap.insert("checked".into(), JsonValue::Bool(true));
            }
            return vec![merged_item];
        }
        if !text_b.is_empty() && !text_b.contains('\n') {
            let mut merged_item = a.clone();
            if let Some(children) = merged_item
                .get_mut("content")
                .and_then(|c| c.as_array_mut())
            {
                if let Some(first_p) = children.first_mut() {
                    if is_inline_text_block(first_p) {
                        let marker = format!("(⚡ Konflikt: {text_b})");
                        *first_p = append_conflict_inline_to_block(first_p, &marker);
                        return vec![merged_item];
                    }
                }
            }
        }
    }

    // Fallback for structurally different blocks (e.g. heading vs list, multi-line blocks):
    // keep both blocks with a clear conflict note paragraph between/after them.
    let mut out = vec![a.clone()];
    if !text_b.is_empty() || a != b {
        out.push(json!({
            "type": "paragraph",
            "content": [{
                "type": "text",
                "marks": [{ "type": "bold" }],
                "text": "⚡ Konflikt-Alternative (anderes Gerät):"
            }]
        }));
        out.push(b.clone());
    }
    out
}

fn build_delete_edit_conflict(edited: &JsonValue) -> JsonValue {
    let marker = "(⚡ Konflikt: auf anderem Gerät gelöscht)";
    if is_inline_text_block(edited) {
        return append_conflict_inline_to_block(edited, marker);
    }
    if matches!(
        edited.get("type").and_then(|v| v.as_str()),
        Some("taskItem" | "listItem")
    ) {
        let mut cloned = edited.clone();
        if let Some(children) = cloned.get_mut("content").and_then(|c| c.as_array_mut()) {
            if let Some(first_p) = children.first_mut() {
                if is_inline_text_block(first_p) {
                    *first_p = append_conflict_inline_to_block(first_p, marker);
                    return cloned;
                }
            }
        }
    }
    edited.clone()
}

fn push_pure_insertions(out: &mut Vec<JsonValue>, ins_l: &[JsonValue], ins_r: &[JsonValue]) {
    if ins_l == ins_r {
        out.extend_from_slice(ins_l);
    } else {
        out.extend_from_slice(ins_l);
        out.extend_from_slice(ins_r);
    }
}

fn resolve_conflict_segment(
    seg_b: &[JsonValue],
    seg_l: &[JsonValue],
    seg_r: &[JsonValue],
    out: &mut Vec<JsonValue>,
) -> usize {
    if seg_l == seg_r {
        out.extend_from_slice(seg_l);
        return 0;
    }
    if seg_l == seg_b {
        out.extend_from_slice(seg_r);
        return 0;
    }
    if seg_r == seg_b {
        out.extend_from_slice(seg_l);
        return 0;
    }
    if seg_b.is_empty() {
        push_pure_insertions(out, seg_l, seg_r);
        return 0;
    }
    if seg_l.is_empty() {
        for blk in seg_r {
            out.push(build_delete_edit_conflict(blk));
        }
        return 1;
    }
    if seg_r.is_empty() {
        for blk in seg_l {
            out.push(build_delete_edit_conflict(blk));
        }
        return 1;
    }
    if seg_b.len() == 1
        && seg_l.len() == 1
        && seg_r.len() == 1
        && is_list_container(&seg_b[0])
        && seg_b[0].get("type") == seg_l[0].get("type")
        && seg_b[0].get("type") == seg_r[0].get("type")
    {
        let b_items = seg_b[0]
            .get("content")
            .and_then(|c| c.as_array())
            .map(|a| a.as_slice())
            .unwrap_or(&[]);
        let l_items = seg_l[0]
            .get("content")
            .and_then(|c| c.as_array())
            .map(|a| a.as_slice())
            .unwrap_or(&[]);
        let r_items = seg_r[0]
            .get("content")
            .and_then(|c| c.as_array())
            .map(|a| a.as_slice())
            .unwrap_or(&[]);
        let (merged_items, sub_conflicts) = merge_block_slices(b_items, l_items, r_items);
        let mut merged_list = seg_l[0].clone();
        if let Some(obj) = merged_list.as_object_mut() {
            obj.insert("content".into(), JsonValue::Array(merged_items));
        }
        out.push(merged_list);
        return sub_conflicts;
    }
    if seg_l.len() == 1 && seg_r.len() == 1 {
        if seg_b.len() == 1 {
            if let Some(merged_block) = try_merge_text_block_3way(&seg_b[0], &seg_l[0], &seg_r[0]) {
                out.push(merged_block);
                return 0;
            }
        }
        let resolved = build_block_conflict(&seg_l[0], &seg_r[0]);
        let text_l = extract_doc_text(&seg_l[0]);
        let text_r = extract_doc_text(&seg_r[0]);
        let only_checkbox_toggle = seg_l[0].get("type").and_then(|v| v.as_str())
            == Some("taskItem")
            && seg_r[0].get("type").and_then(|v| v.as_str()) == Some("taskItem")
            && text_l == text_r;
        out.extend(resolved);
        return if only_checkbox_toggle { 0 } else { 1 };
    }
    let (merged_sub, sub_c) = merge_overlapping_multi_blocks(seg_l, seg_r);
    out.extend(merged_sub);
    sub_c.max(1)
}

/// Recursively merges two slices of ProseMirror blocks (`left` and `right`) relative to `base`
/// using standard diff3 chunking so adjacent one-sided edits and concurrent appends merge cleanly.
fn merge_block_slices(
    base: &[JsonValue],
    left: &[JsonValue],
    right: &[JsonValue],
) -> (Vec<JsonValue>, usize) {
    if left == right {
        return (left.to_vec(), 0);
    }
    if left == base {
        return (right.to_vec(), 0);
    }
    if right == base {
        return (left.to_vec(), 0);
    }

    let pairs_l = lcs_pairs(base, left);
    let pairs_r = lcs_pairs(base, right);

    let mut base_to_l = vec![None; base.len()];
    for (bi, li) in pairs_l {
        base_to_l[bi] = Some(li);
    }
    let mut base_to_r = vec![None; base.len()];
    for (bi, ri) in pairs_r {
        base_to_r[bi] = Some(ri);
    }

    let mut out: Vec<JsonValue> = Vec::new();
    let mut conflicts = 0usize;

    let mut cur_b = 0usize;
    let mut cur_l = 0usize;
    let mut cur_r = 0usize;

    while cur_b < base.len() {
        match (base_to_l[cur_b], base_to_r[cur_b]) {
            (Some(li), Some(ri)) => {
                // Pure insertions before this shared unchanged base block
                push_pure_insertions(&mut out, &left[cur_l..li], &right[cur_r..ri]);
                out.push(base[cur_b].clone());
                cur_b += 1;
                cur_l = li + 1;
                cur_r = ri + 1;
            }
            (Some(li), None) => {
                // Left kept base[cur_b] unchanged; Right edited or deleted it
                let mut end_b = cur_b + 1;
                while end_b < base.len()
                    && base_to_l[end_b] == Some(li + (end_b - cur_b))
                    && base_to_r[end_b].is_none()
                {
                    end_b += 1;
                }
                let end_l = li + (end_b - cur_b);
                if end_b == base.len() {
                    if cur_l < li {
                        out.extend_from_slice(&left[cur_l..li]);
                    }
                    out.extend_from_slice(&right[cur_r..]);
                    cur_b = end_b;
                    cur_l = end_l;
                    cur_r = right.len();
                    continue;
                }
                if let Some(next_r) = base_to_r[end_b] {
                    if cur_l < li {
                        out.extend_from_slice(&left[cur_l..li]);
                    }
                    out.extend_from_slice(&right[cur_r..next_r]);
                    cur_b = end_b;
                    cur_l = end_l;
                    cur_r = next_r;
                    continue;
                }
                // Next block was also edited by both -> merge entire overlapping hunk up to next sync point
                let mut sync_b = end_b;
                while sync_b < base.len()
                    && !(base_to_l[sync_b].is_some() && base_to_r[sync_b].is_some())
                {
                    sync_b += 1;
                }
                let sync_l = if sync_b < base.len() {
                    base_to_l[sync_b].unwrap()
                } else {
                    left.len()
                };
                let sync_r = if sync_b < base.len() {
                    base_to_r[sync_b].unwrap()
                } else {
                    right.len()
                };
                conflicts += resolve_conflict_segment(
                    &base[cur_b..sync_b],
                    &left[cur_l..sync_l],
                    &right[cur_r..sync_r],
                    &mut out,
                );
                cur_b = sync_b;
                cur_l = sync_l;
                cur_r = sync_r;
            }
            (None, Some(ri)) => {
                // Right kept base[cur_b] unchanged; Left edited or deleted it
                let mut end_b = cur_b + 1;
                while end_b < base.len()
                    && base_to_r[end_b] == Some(ri + (end_b - cur_b))
                    && base_to_l[end_b].is_none()
                {
                    end_b += 1;
                }
                let end_r = ri + (end_b - cur_b);
                if end_b == base.len() {
                    if cur_r < ri {
                        out.extend_from_slice(&right[cur_r..ri]);
                    }
                    out.extend_from_slice(&left[cur_l..]);
                    cur_b = end_b;
                    cur_l = left.len();
                    cur_r = end_r;
                    continue;
                }
                if let Some(next_l) = base_to_l[end_b] {
                    if cur_r < ri {
                        out.extend_from_slice(&right[cur_r..ri]);
                    }
                    out.extend_from_slice(&left[cur_l..next_l]);
                    cur_b = end_b;
                    cur_l = next_l;
                    cur_r = end_r;
                    continue;
                }
                let mut sync_b = end_b;
                while sync_b < base.len()
                    && !(base_to_l[sync_b].is_some() && base_to_r[sync_b].is_some())
                {
                    sync_b += 1;
                }
                let sync_l = if sync_b < base.len() {
                    base_to_l[sync_b].unwrap()
                } else {
                    left.len()
                };
                let sync_r = if sync_b < base.len() {
                    base_to_r[sync_b].unwrap()
                } else {
                    right.len()
                };
                conflicts += resolve_conflict_segment(
                    &base[cur_b..sync_b],
                    &left[cur_l..sync_l],
                    &right[cur_r..sync_r],
                    &mut out,
                );
                cur_b = sync_b;
                cur_l = sync_l;
                cur_r = sync_r;
            }
            (None, None) => {
                // Both sides modified or deleted base[cur_b]
                let mut sync_b = cur_b + 1;
                while sync_b < base.len()
                    && !(base_to_l[sync_b].is_some() && base_to_r[sync_b].is_some())
                {
                    sync_b += 1;
                }
                let sync_l = if sync_b < base.len() {
                    base_to_l[sync_b].unwrap()
                } else {
                    left.len()
                };
                let sync_r = if sync_b < base.len() {
                    base_to_r[sync_b].unwrap()
                } else {
                    right.len()
                };
                conflicts += resolve_conflict_segment(
                    &base[cur_b..sync_b],
                    &left[cur_l..sync_l],
                    &right[cur_r..sync_r],
                    &mut out,
                );
                cur_b = sync_b;
                cur_l = sync_l;
                cur_r = sync_r;
            }
        }
    }

    // Trailing pure insertions after the last base block
    if cur_l < left.len() || cur_r < right.len() {
        push_pure_insertions(&mut out, &left[cur_l..], &right[cur_r..]);
    }

    (out, conflicts)
}

fn merge_overlapping_multi_blocks(
    left: &[JsonValue],
    right: &[JsonValue],
) -> (Vec<JsonValue>, usize) {
    // Check if left and right still share unchanged prefix/suffix blocks
    let mut prefix = 0;
    while prefix < left.len() && prefix < right.len() && left[prefix] == right[prefix] {
        prefix += 1;
    }
    let mut suffix = 0;
    while suffix + prefix < left.len()
        && suffix + prefix < right.len()
        && left[left.len() - 1 - suffix] == right[right.len() - 1 - suffix]
    {
        suffix += 1;
    }

    let mut out = Vec::new();
    out.extend_from_slice(&left[..prefix]);

    let mid_l = &left[prefix..left.len() - suffix];
    let mid_r = &right[prefix..right.len() - suffix];

    let mut conflicts = 0usize;
    if mid_l.len() == 1 && mid_r.len() == 1 {
        out.extend(build_block_conflict(&mid_l[0], &mid_r[0]));
        conflicts += 1;
    } else if !mid_l.is_empty() && !mid_r.is_empty() {
        out.extend_from_slice(mid_l);
        out.push(json!({
            "type": "paragraph",
            "content": [{
                "type": "text",
                "marks": [{ "type": "bold" }],
                "text": "⚡ Konflikt-Alternative (anderes Gerät):"
            }]
        }));
        out.extend_from_slice(mid_r);
        conflicts += 1;
    } else {
        out.extend_from_slice(mid_l);
        out.extend_from_slice(mid_r);
    }

    out.extend_from_slice(&left[left.len() - suffix..]);
    (out, conflicts)
}

/// Deterministic 3-way merge for TipTap / ProseMirror JSON documents.
/// Non-overlapping edits (including concurrent appends and different checkboxes in the same taskList)
/// merge cleanly with `conflict_count == 0`. Colliding edits on the same block preserve both versions
/// visibly in parentheses `(⚡ Konflikt: …)` with `conflict_count > 0`.
pub fn merge_tiptap_docs(
    base_doc: &JsonValue,
    left_doc: &JsonValue,
    right_doc: &JsonValue,
) -> DocMergeResult {
    let base_blocks = extract_blocks(base_doc);
    let left_blocks = extract_blocks(left_doc);
    let right_blocks = extract_blocks(right_doc);

    let (merged_blocks, conflict_count) =
        merge_block_slices(&base_blocks, &left_blocks, &right_blocks);

    DocMergeResult {
        doc_json: wrap_blocks_in_doc(merged_blocks),
        conflict_count,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn p(text: &str) -> JsonValue {
        json!({
            "type": "paragraph",
            "content": [{ "type": "text", "text": text }]
        })
    }

    fn doc(blocks: Vec<JsonValue>) -> JsonValue {
        json!({ "type": "doc", "content": blocks })
    }

    fn task_item(text: &str, checked: bool) -> JsonValue {
        json!({
            "type": "taskItem",
            "attrs": { "checked": checked },
            "content": [p(text)]
        })
    }

    #[test]
    fn merges_non_overlapping_edits_cleanly() {
        let base = doc(vec![p("Zeile 1"), p("Zeile 2"), p("Zeile 3")]);
        let left = doc(vec![p("Zeile 1 (PC)"), p("Zeile 2"), p("Zeile 3")]);
        let right = doc(vec![p("Zeile 1"), p("Zeile 2"), p("Zeile 3 (Handy)")]);

        let merged = merge_tiptap_docs(&base, &left, &right);
        assert_eq!(merged.conflict_count, 0);
        let text = extract_doc_text(&merged.doc_json);
        assert!(text.contains("Zeile 1 (PC)"));
        assert!(text.contains("Zeile 2"));
        assert!(text.contains("Zeile 3 (Handy)"));
    }

    #[test]
    fn merges_concurrent_appends_at_end_losslessly() {
        let base = doc(vec![p("Morgens Gassi")]);
        let left = doc(vec![p("Morgens Gassi"), p("Mittags am PC notiert")]);
        let right = doc(vec![p("Morgens Gassi"), p("Nachmittags am Handy notiert")]);

        let merged = merge_tiptap_docs(&base, &left, &right);
        assert_eq!(merged.conflict_count, 0);
        let text = extract_doc_text(&merged.doc_json);
        assert!(text.contains("Morgens Gassi"));
        assert!(text.contains("Mittags am PC notiert"));
        assert!(text.contains("Nachmittags am Handy notiert"));
    }

    #[test]
    fn merges_different_checkboxes_in_same_tasklist_cleanly() {
        let base = doc(vec![json!({
            "type": "taskList",
            "content": [task_item("Futter bestellen", false), task_item("Tierarzt anrufen", false)]
        })]);
        let left = doc(vec![json!({
            "type": "taskList",
            "content": [task_item("Futter bestellen", true), task_item("Tierarzt anrufen", false)]
        })]);
        let right = doc(vec![json!({
            "type": "taskList",
            "content": [
                task_item("Futter bestellen", false),
                task_item("Tierarzt anrufen", true),
                task_item("Steuer prüfen", false)
            ]
        })]);

        let merged = merge_tiptap_docs(&base, &left, &right);
        assert_eq!(merged.conflict_count, 0);
        let items = merged.doc_json["content"][0]["content"].as_array().unwrap();
        assert_eq!(items.len(), 3);
        assert_eq!(items[0]["attrs"]["checked"], true);
        assert_eq!(items[1]["attrs"]["checked"], true);
        assert_eq!(items[2]["attrs"]["checked"], false);
    }

    #[test]
    fn marks_same_paragraph_collision_inline_in_parentheses() {
        let base = doc(vec![p("Einleitung"), p("Tierarzt Termin"), p("Schluss")]);
        let left = doc(vec![p("Einleitung"), p("Tierarzt Termin 14:00"), p("Schluss")]);
        let right = doc(vec![p("Einleitung"), p("Tierarzt Termin 15:30"), p("Schluss")]);

        let merged = merge_tiptap_docs(&base, &left, &right);
        assert_eq!(merged.conflict_count, 1);
        let text = extract_doc_text(&merged.doc_json);
        assert!(text.contains("Tierarzt Termin 14:00 (⚡ Konflikt: Tierarzt Termin 15:30)"));
        assert!(text.contains("Einleitung"));
        assert!(text.contains("Schluss"));
    }

    #[test]
    fn preserves_edited_block_when_other_device_deleted_it() {
        let base = doc(vec![p("A"), p("Wichtig"), p("C")]);
        let left = doc(vec![p("A"), p("C")]);
        let right = doc(vec![p("A"), p("Wichtig ergänzt"), p("C")]);

        let merged = merge_tiptap_docs(&base, &left, &right);
        assert_eq!(merged.conflict_count, 1);
        let text = extract_doc_text(&merged.doc_json);
        assert!(text.contains("Wichtig ergänzt (⚡ Konflikt: auf anderem Gerät gelöscht)"));
    }

    #[test]
    fn merges_disjoint_word_edits_inside_same_paragraph_cleanly() {
        let base = doc(vec![p("Heute einkaufen und später spazieren gehen")]);
        let left = doc(vec![p("Heute früh einkaufen und später spazieren gehen")]);
        let right = doc(vec![p("Heute einkaufen und später lange spazieren gehen")]);

        let merged = merge_tiptap_docs(&base, &left, &right);
        assert_eq!(merged.conflict_count, 0);
        assert_eq!(
            extract_doc_text(&merged.doc_json),
            "Heute früh einkaufen und später lange spazieren gehen"
        );
    }

    #[test]
    fn merges_disjoint_replacements_and_deletions_inside_same_paragraph() {
        let base = doc(vec![p("Morgens ganz früh Kaffee getrunken, abends gekocht.")]);
        let left = doc(vec![p("Morgens früh Espresso getrunken, abends gekocht.")]);
        let right = doc(vec![p("Morgens ganz früh Kaffee getrunken, abends Pizza gekocht.")]);

        let merged = merge_tiptap_docs(&base, &left, &right);
        assert_eq!(merged.conflict_count, 0);
        assert_eq!(
            extract_doc_text(&merged.doc_json),
            "Morgens früh Espresso getrunken, abends Pizza gekocht."
        );
    }

    #[test]
    fn merges_disjoint_edit_and_checkbox_in_same_task_item() {
        let base = doc(vec![json!({
            "type": "taskList",
            "content": [task_item("Einkaufen Milch und Käse", false)]
        })]);
        let left = doc(vec![json!({
            "type": "taskList",
            "content": [task_item("Einkaufen Bio-Milch und Käse", true)]
        })]);
        let right = doc(vec![json!({
            "type": "taskList",
            "content": [task_item("Einkaufen Milch und Ziegenkäse", false)]
        })]);

        let merged = merge_tiptap_docs(&base, &left, &right);
        assert_eq!(merged.conflict_count, 0);
        let item = &merged.doc_json["content"][0]["content"][0];
        assert_eq!(item["attrs"]["checked"], true);
        assert_eq!(
            extract_doc_text(item),
            "Einkaufen Bio-Milch und Ziegenkäse"
        );
    }

    #[test]
    fn keeps_conflict_marker_for_overlapping_word_or_number_edits() {
        let base = doc(vec![p("Termin um 14:00 Uhr im Büro")]);
        let left = doc(vec![p("Termin um 15:00 Uhr im Büro")]);
        let right = doc(vec![p("Termin um 16:30 Uhr im Büro")]);

        let merged = merge_tiptap_docs(&base, &left, &right);
        assert_eq!(merged.conflict_count, 1);
        let text = extract_doc_text(&merged.doc_json);
        assert!(text.contains("Termin um 15:00 Uhr im Büro (⚡ Konflikt: Termin um 16:30 Uhr im Büro)"));
    }

    #[test]
    fn merges_prepend_and_append_around_shared_anchor() {
        let base = doc(vec![p("Besprechung")]);
        let left = doc(vec![p("Wichtige Besprechung")]);
        let right = doc(vec![p("Besprechung morgen")]);

        let merged = merge_tiptap_docs(&base, &left, &right);
        assert_eq!(merged.conflict_count, 0);
        assert_eq!(
            extract_doc_text(&merged.doc_json),
            "Wichtige Besprechung morgen"
        );
    }

    #[test]
    fn falls_back_to_block_conflict_when_inline_marks_present() {
        let base = doc(vec![json!({
            "type": "paragraph",
            "content": [
                { "type": "text", "text": "Heute " },
                { "type": "text", "marks": [{ "type": "bold" }], "text": "wichtig" },
                { "type": "text", "text": " und ruhig" }
            ]
        })]);
        let left = doc(vec![json!({
            "type": "paragraph",
            "content": [
                { "type": "text", "text": "Heute früh " },
                { "type": "text", "marks": [{ "type": "bold" }], "text": "wichtig" },
                { "type": "text", "text": " und ruhig" }
            ]
        })]);
        let right = doc(vec![json!({
            "type": "paragraph",
            "content": [
                { "type": "text", "text": "Heute " },
                { "type": "text", "marks": [{ "type": "bold" }], "text": "wichtig" },
                { "type": "text", "text": " und sehr ruhig" }
            ]
        })]);

        let merged = merge_tiptap_docs(&base, &left, &right);
        assert_eq!(merged.conflict_count, 1);
    }
}
