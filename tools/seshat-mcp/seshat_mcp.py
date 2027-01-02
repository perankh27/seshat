#!/usr/bin/env python3
"""
Seshat MCP Server (Model Context Protocol over stdio, JSON-RPC 2.0).

Pure Python 3 standard-library server that gives AI agents safe, structured
read/write access to a Seshat workspace via the seshat-server REST API
(including live WebSocket sync to Desktop, Android, and iOS clients).

Configuration resolution order:
  1. Environment variables: SESHAT_SERVER_URL, SESHAT_LAN_URL, SESHAT_SYNC_TOKEN
  2. ~/.config/seshat/mcp.env (KEY=VALUE)
  3. Local Seshat Desktop SQLite DB (~/.local/share/local.seshat.app/seshat.db, read-only)
"""

from __future__ import annotations

import base64
import datetime as dt
import json
import mimetypes
import os
import re
import sqlite3
import sys
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any

SERVER_NAME = "seshat-mcp"
SERVER_VERSION = "0.2.0"
DEFAULT_PROTOCOL_VERSION = "2025-03-26"

DEFAULT_ENV_FILE = Path.home() / ".config" / "seshat" / "mcp.env"
DEFAULT_DESKTOP_DB = Path.home() / ".local" / "share" / "local.seshat.app" / "seshat.db"


# ==================== Configuration & HTTP Client ====================


def _parse_env_file(path: Path) -> dict[str, str]:
    values: dict[str, str] = {}
    if not path.is_file():
        return values
    try:
        for raw in path.read_text(encoding="utf-8").splitlines():
            line = raw.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            k, v = line.split("=", 1)
            k = k.strip()
            v = v.strip()
            if len(v) >= 2 and v[0] == v[-1] and v[0] in ("'", '"'):
                v = v[1:-1]
            values[k] = v
    except OSError:
        pass
    return values


def _read_desktop_sync_meta(db_path: Path) -> dict[str, str]:
    values: dict[str, str] = {}
    if not db_path.is_file():
        return values
    try:
        uri = f"file:{urllib.parse.quote(str(db_path))}?mode=ro"
        conn = sqlite3.connect(uri, uri=True, timeout=5.0)
        try:
            cur = conn.execute(
                "SELECT key, value FROM sync_meta WHERE key IN ('server_url', 'lan_url', 'sync_token')"
            )
            for key, val in cur.fetchall():
                if isinstance(key, str) and isinstance(val, str) and val.strip():
                    values[key] = val.strip()
        finally:
            conn.close()
    except sqlite3.Error as exc:
        print(f"[seshat-mcp] warning reading desktop db: {exc}", file=sys.stderr)
    return values


def load_config() -> dict[str, Any]:
    env_file = Path(os.environ.get("SESHAT_MCP_ENV_FILE", str(DEFAULT_ENV_FILE)))
    db_path = Path(os.environ.get("SESHAT_DESKTOP_DB", str(DEFAULT_DESKTOP_DB)))

    from_db = _read_desktop_sync_meta(db_path)
    from_file = _parse_env_file(env_file)

    def pick(env_key: str, file_key: str, db_key: str) -> str:
        return (
            os.environ.get(env_key, "").strip()
            or from_file.get(file_key, "").strip()
            or from_db.get(db_key, "").strip()
        )

    lan_url = pick("SESHAT_LAN_URL", "SESHAT_LAN_URL", "lan_url").rstrip("/")
    server_url = pick("SESHAT_SERVER_URL", "SESHAT_SERVER_URL", "server_url").rstrip("/")
    token = pick("SESHAT_SYNC_TOKEN", "SESHAT_SYNC_TOKEN", "sync_token")

    endpoints: list[str] = []
    for u in (lan_url, server_url):
        if u and u not in endpoints:
            endpoints.append(u)

    return {
        "endpoints": endpoints,
        "token": token,
    }


class SeshatClient:
    def __init__(self) -> None:
        self._active_endpoint: str | None = None

    def _request(
        self,
        method: str,
        path: str,
        body: dict[str, Any] | None = None,
        expect_json: bool = True,
    ) -> Any:
        cfg = load_config()
        endpoints: list[str] = cfg["endpoints"]
        token: str = cfg["token"]
        if not endpoints:
            raise RuntimeError(
                "Keine Seshat-Server-URL gefunden. Bitte Sync in der Seshat-Desktop-App konfigurieren "
                "oder SESHAT_SERVER_URL in ~/.config/seshat/mcp.env setzen."
            )
        if not token:
            raise RuntimeError(
                "Kein SESHAT_SYNC_TOKEN gefunden. Bitte Sync in der Seshat-Desktop-App konfigurieren "
                "oder SESHAT_SYNC_TOKEN in ~/.config/seshat/mcp.env setzen."
            )

        ordered = list(endpoints)
        if self._active_endpoint and self._active_endpoint in ordered:
            ordered.remove(self._active_endpoint)
            ordered.insert(0, self._active_endpoint)

        data = json.dumps(body, ensure_ascii=False).encode("utf-8") if body is not None else None
        last_err: Exception | None = None

        for idx, base in enumerate(ordered):
            url = f"{base}{path}"
            headers = {"Authorization": f"Bearer {token}"}
            if data is not None:
                headers["Content-Type"] = "application/json"
            req = urllib.request.Request(url, data=data, headers=headers, method=method)
            timeout = 4.0 if (idx == 0 and len(ordered) > 1) else 15.0
            try:
                with urllib.request.urlopen(req, timeout=timeout) as resp:
                    self._active_endpoint = base
                    raw = resp.read()
                    if not expect_json:
                        return raw.decode("utf-8", errors="replace")
                    if not raw:
                        return None
                    return json.loads(raw.decode("utf-8"))
            except urllib.error.HTTPError as exc:
                err_body = exc.read().decode("utf-8", errors="replace")
                raise RuntimeError(f"Seshat API HTTP {exc.code} auf {path}: {err_body}") from exc
            except (urllib.error.URLError, TimeoutError, OSError) as exc:
                last_err = exc
                continue

        raise RuntimeError(f"Seshat-Server nicht erreichbar ({ordered}): {last_err}")

    def get_overview(self) -> dict[str, Any]:
        return self._request("GET", "/api/v1/web/overview")

    def search(self, query: str, limit: int = 30) -> list[dict[str, Any]]:
        qs = urllib.parse.urlencode({"q": query, "limit": limit})
        return self._request("GET", f"/api/v1/web/search?{qs}")

    def get_entity_detail(self, entity_id: str) -> dict[str, Any]:
        return self._request("GET", f"/api/v1/web/entities/{urllib.parse.quote(entity_id)}")

    def export_entity_markdown(self, entity_id: str) -> str:
        return self._request(
            "GET",
            f"/api/v1/web/export/markdown/{urllib.parse.quote(entity_id)}",
            expect_json=False,
        )

    def create_entity(self, payload: dict[str, Any]) -> dict[str, Any]:
        return self._request("POST", "/api/v1/web/entities", payload)

    def update_entity(self, entity_id: str, payload: dict[str, Any]) -> dict[str, Any]:
        return self._request(
            "PUT",
            f"/api/v1/web/entities/{urllib.parse.quote(entity_id)}",
            payload,
        )

    def record_fact(self, payload: dict[str, Any]) -> dict[str, Any]:
        return self._request("POST", "/api/v1/web/facts", payload)

    def create_predicate(self, payload: dict[str, Any]) -> dict[str, Any]:
        return self._request("POST", "/api/v1/web/predicates", payload)

    def toggle_entity_type(self, entity_id: str, type_id: str) -> list[dict[str, Any]]:
        return self._request(
            "POST",
            f"/api/v1/web/entities/{urllib.parse.quote(entity_id)}/types/{urllib.parse.quote(type_id)}",
            {},
        )

    def add_attachment(self, entity_id: str, payload: dict[str, Any]) -> dict[str, Any]:
        return self._request(
            "POST",
            f"/api/v1/web/entities/{urllib.parse.quote(entity_id)}/attachments",
            payload,
        )


# ==================== Markdown <-> TipTap JSON Converter ====================

_INLINE_TOKEN_RE = re.compile(
    r"(`[^`\n]+`)"
    r"|(\*\*[^*\n]+\*\*)"
    r"|(__[^_\n]+__)"
    r"|(~~[^~\n]+~~)"
    r"|(\[[^\]\n]+\]\([^)\n]+\))"
    r"|(\*[^*\n]+\*)"
    r"|((?<!\w)_[^_\n]+_(?!\w))"
)


def parse_inline_markdown(text: str) -> list[dict[str, Any]]:
    """Converts inline Markdown (code, bold, italic, strike, links) into TipTap text nodes."""
    if not text:
        return []
    nodes: list[dict[str, Any]] = []
    pos = 0

    def push_text(s: str, marks: list[dict[str, Any]] | None = None) -> None:
        if not s:
            return
        node: dict[str, Any] = {"type": "text", "text": s}
        if marks:
            node["marks"] = marks
        nodes.append(node)

    for m in _INLINE_TOKEN_RE.finditer(text):
        if m.start() > pos:
            push_text(text[pos : m.start()])
        tok = m.group(0)
        if m.group(1):  # `code`
            push_text(tok[1:-1], [{"type": "code"}])
        elif m.group(2) or m.group(3):  # **bold** or __bold__
            push_text(tok[2:-2], [{"type": "bold"}])
        elif m.group(4):  # ~~strike~~
            push_text(tok[2:-2], [{"type": "strike"}])
        elif m.group(5):  # [label](url)
            inner = tok[1:-1]
            label, url = inner.rsplit("](", 1)
            if label.strip() == url.strip():
                push_text(url.strip())
            else:
                push_text(f"{label} ({url})")
        elif m.group(6) or m.group(7):  # *italic* or _italic_
            push_text(tok[1:-1], [{"type": "italic"}])
        pos = m.end()

    if pos < len(text):
        push_text(text[pos:])

    return nodes


def _make_paragraph(text: str) -> dict[str, Any]:
    inline = parse_inline_markdown(text)
    if inline:
        return {"type": "paragraph", "content": inline}
    return {"type": "paragraph"}


_HEADING_RE = re.compile(r"^(#{1,6})\s+(.*)$")
_HR_RE = re.compile(r"^([-*_])\s*\1\s*\1[\s\-*_]*$")
_FENCE_RE = re.compile(r"^```([a-zA-Z0-9_+-]*)\s*$")
_TASK_RE = re.compile(r"^\s*[-*+]\s+\[([ xX])\]\s*(.*)$")
_BULLET_RE = re.compile(r"^\s*[-*+]\s+(.*)$")
_ORDERED_RE = re.compile(r"^\s*\d+[.)]\s+(.*)$")
_QUOTE_RE = re.compile(r"^\s*>\s?(.*)$")


def _is_block_start(line: str) -> bool:
    return bool(
        not line.strip()
        or _HEADING_RE.match(line)
        or _HR_RE.match(line.strip())
        or _FENCE_RE.match(line.strip())
        or _TASK_RE.match(line)
        or _BULLET_RE.match(line)
        or _ORDERED_RE.match(line)
        or _QUOTE_RE.match(line)
    )


def _is_table_sep(line: str) -> bool:
    stripped = line.strip().strip("|")
    if not stripped or "-" not in stripped:
        return False
    parts = [p.strip() for p in stripped.split("|")]
    return all(bool(re.match(r"^:?-{2,}:?$", p)) for p in parts if p)


def markdown_to_tiptap_nodes(markdown: str) -> list[dict[str, Any]]:
    """Converts a Markdown document into a list of TipTap/ProseMirror top-level block nodes."""
    lines = markdown.replace("\r\n", "\n").replace("\r", "\n").split("\n")
    nodes: list[dict[str, Any]] = []
    i = 0
    n = len(lines)

    while i < n:
        line = lines[i]
        stripped = line.strip()

        if not stripped:
            i += 1
            continue

        # Fenced code block
        fence_m = _FENCE_RE.match(stripped)
        if fence_m:
            lang = fence_m.group(1) or None
            code_lines: list[str] = []
            i += 1
            while i < n and not lines[i].strip().startswith("```"):
                code_lines.append(lines[i])
                i += 1
            if i < n:
                i += 1  # consume closing ```
            code_text = "\n".join(code_lines)
            node: dict[str, Any] = {"type": "codeBlock"}
            if lang:
                node["attrs"] = {"language": lang}
            if code_text:
                node["content"] = [{"type": "text", "text": code_text}]
            nodes.append(node)
            continue

        # Heading
        head_m = _HEADING_RE.match(line)
        if head_m:
            level = min(3, len(head_m.group(1)))
            inline = parse_inline_markdown(head_m.group(2).strip())
            hnode: dict[str, Any] = {"type": "heading", "attrs": {"level": level}}
            if inline:
                hnode["content"] = inline
            nodes.append(hnode)
            i += 1
            continue

        # Horizontal rule
        if _HR_RE.match(stripped):
            nodes.append({"type": "horizontalRule"})
            i += 1
            continue

        # Markdown table -> preserved as clean code block so columns stay aligned
        if "|" in line and i + 1 < n and _is_table_sep(lines[i + 1]):
            table_lines = [line, lines[i + 1]]
            i += 2
            while i < n and lines[i].strip() and "|" in lines[i]:
                table_lines.append(lines[i])
                i += 1
            nodes.append(
                {
                    "type": "codeBlock",
                    "content": [{"type": "text", "text": "\n".join(table_lines)}],
                }
            )
            continue

        # Blockquote
        if _QUOTE_RE.match(line):
            q_lines: list[str] = []
            while i < n:
                qm = _QUOTE_RE.match(lines[i])
                if not qm:
                    break
                q_lines.append(qm.group(1))
                i += 1
            inner = markdown_to_tiptap_nodes("\n".join(q_lines)) or [{"type": "paragraph"}]
            nodes.append({"type": "blockquote", "content": inner})
            continue

        # Task list (- [ ] / - [x])
        if _TASK_RE.match(line):
            items: list[dict[str, Any]] = []
            while i < n:
                tm = _TASK_RE.match(lines[i])
                if not tm:
                    break
                checked = tm.group(1).lower() == "x"
                items.append(
                    {
                        "type": "taskItem",
                        "attrs": {"checked": checked},
                        "content": [_make_paragraph(tm.group(2).strip())],
                    }
                )
                i += 1
            nodes.append({"type": "taskList", "content": items})
            continue

        # Bullet list
        if _BULLET_RE.match(line):
            items = []
            while i < n:
                if _TASK_RE.match(lines[i]):
                    break
                bm = _BULLET_RE.match(lines[i])
                if not bm:
                    break
                items.append(
                    {
                        "type": "listItem",
                        "content": [_make_paragraph(bm.group(1).strip())],
                    }
                )
                i += 1
            nodes.append({"type": "bulletList", "content": items})
            continue

        # Ordered list
        if _ORDERED_RE.match(line):
            items = []
            while i < n:
                om = _ORDERED_RE.match(lines[i])
                if not om:
                    break
                items.append(
                    {
                        "type": "listItem",
                        "content": [_make_paragraph(om.group(1).strip())],
                    }
                )
                i += 1
            nodes.append({"type": "orderedList", "content": items})
            continue

        # Normal paragraph (collect consecutive non-block lines)
        para_lines = [stripped]
        i += 1
        while i < n and not _is_block_start(lines[i]):
            if "|" in lines[i] and i + 1 < n and _is_table_sep(lines[i + 1]):
                break
            para_lines.append(lines[i].strip())
            i += 1
        nodes.append(_make_paragraph(" ".join(para_lines)))

    return nodes


def _node_plain_text(node: dict[str, Any]) -> str:
    if node.get("type") == "text":
        return str(node.get("text", ""))
    parts = [_node_plain_text(ch) for ch in node.get("content", []) if isinstance(ch, dict)]
    return "".join(parts)


def _is_empty_paragraph(node: dict[str, Any]) -> bool:
    if node.get("type") != "paragraph":
        return False
    return not _node_plain_text(node).strip() and not node.get("content")


def extract_headings(doc: dict[str, Any]) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    for idx, node in enumerate(doc.get("content") or []):
        if isinstance(node, dict) and node.get("type") == "heading":
            level = int((node.get("attrs") or {}).get("level", 2))
            text = _node_plain_text(node).strip()
            if text:
                out.append({"index": idx, "level": level, "text": text})
    return out


def merge_tiptap_doc(
    existing_doc: dict[str, Any] | None,
    new_nodes: list[dict[str, Any]],
    mode: str = "append",
    heading: str | None = None,
) -> dict[str, Any]:
    """Merges new TipTap nodes into an existing doc cleanly (append, replace, under_heading)."""
    if mode == "replace":
        return {"type": "doc", "content": new_nodes if new_nodes else [{"type": "paragraph"}]}

    existing: list[dict[str, Any]] = [
        n for n in ((existing_doc or {}).get("content") or []) if isinstance(n, dict)
    ]

    if not new_nodes:
        return {"type": "doc", "content": existing if existing else [{"type": "paragraph"}]}

    if mode == "under_heading" and heading and heading.strip():
        target = heading.strip().lower()
        match_idx: int | None = None
        match_level = 2

        # Exact match first, then substring match
        for idx, node in enumerate(existing):
            if node.get("type") == "heading":
                txt = _node_plain_text(node).strip().lower()
                if txt == target:
                    match_idx = idx
                    match_level = int((node.get("attrs") or {}).get("level", 2))
                    break
        if match_idx is None:
            for idx, node in enumerate(existing):
                if node.get("type") == "heading":
                    txt = _node_plain_text(node).strip().lower()
                    if target in txt:
                        match_idx = idx
                        match_level = int((node.get("attrs") or {}).get("level", 2))
                        break

        if match_idx is not None:
            insert_at = len(existing)
            for idx in range(match_idx + 1, len(existing)):
                node = existing[idx]
                if node.get("type") == "heading":
                    lvl = int((node.get("attrs") or {}).get("level", 2))
                    if lvl <= match_level:
                        insert_at = idx
                        break
            # Trim empty trailing placeholder right before insert point
            while insert_at > match_idx + 1 and _is_empty_paragraph(existing[insert_at - 1]):
                existing.pop(insert_at - 1)
                insert_at -= 1
            merged = existing[:insert_at] + new_nodes + existing[insert_at:]
            return {"type": "doc", "content": merged}

        # Heading didn't exist yet -> append new H2 section cleanly
        while existing and _is_empty_paragraph(existing[-1]):
            existing.pop()
        section_heading = {
            "type": "heading",
            "attrs": {"level": 2},
            "content": [{"type": "text", "text": heading.strip()}],
        }
        return {"type": "doc", "content": existing + [section_heading] + new_nodes}

    # Default: append
    while existing and _is_empty_paragraph(existing[-1]):
        existing.pop()
    return {"type": "doc", "content": existing + new_nodes}


# ==================== Tool Implementations ====================

CLIENT = SeshatClient()


def _resolve_entity(
    overview: dict[str, Any],
    entity_id: str | None = None,
    title: str | None = None,
    type_name: str | None = None,
) -> dict[str, Any]:
    all_ents = list(overview.get("entities") or []) + list(overview.get("archivedEntities") or [])
    if entity_id:
        for e in all_ents:
            if e.get("id") == entity_id:
                return e
        raise ValueError(f"Objekt mit ID '{entity_id}' nicht gefunden.")

    if not title or not title.strip():
        raise ValueError("Bitte entweder 'entity_id' oder 'title' angeben.")

    candidates = list(overview.get("entities") or [])
    if type_name and type_name.strip():
        tn = type_name.strip().lower()
        candidates = [
            e
            for e in candidates
            if any(str(t.get("title", "")).strip().lower() == tn for t in (e.get("types") or []))
        ]

    q = title.strip().lower()
    exact = [e for e in candidates if str(e.get("title", "")).strip().lower() == q]
    if len(exact) == 1:
        return exact[0]
    if len(exact) > 1:
        ids = ", ".join(f"{e['title']} ({e['id']})" for e in exact[:5])
        raise ValueError(f"Mehrere exakte Treffer für '{title}': {ids}. Bitte 'entity_id' angeben.")

    partial = [e for e in candidates if q in str(e.get("title", "")).strip().lower()]
    if len(partial) == 1:
        return partial[0]
    if len(partial) > 1:
        ids = ", ".join(f"{e['title']} ({e['id']})" for e in partial[:8])
        raise ValueError(
            f"Mehrere passende Objekte für '{title}' gefunden: {ids}. "
            "Bitte genaueren 'title' oder 'entity_id' angeben."
        )
    raise ValueError(
        f"Kein Objekt für '{title}'"
        + (f" unter Typ '{type_name}'" if type_name else "")
        + " gefunden."
    )


def _read_markdown_source(markdown: str | None, file_path: str | None) -> str:
    if file_path and file_path.strip():
        p = Path(os.path.expanduser(file_path.strip()))
        if not p.is_file():
            raise ValueError(f"Markdown-Datei nicht gefunden: {p}")
        return p.read_text(encoding="utf-8")
    if markdown is not None:
        return markdown
    raise ValueError("Bitte entweder 'markdown' oder 'file_path' angeben.")


def tool_list_types(_args: dict[str, Any]) -> dict[str, Any]:
    ov = CLIENT.get_overview()
    preds = ov.get("predicates") or []
    counts: dict[str, int] = {}
    for e in ov.get("entities") or []:
        for t in e.get("types") or []:
            tid = t.get("id")
            if tid:
                counts[tid] = counts.get(tid, 0) + 1

    types_out = []
    for t in ov.get("types") or []:
        tid = t["id"]
        default_props = [
            {
                "id": p["id"],
                "title": p["title"],
                "valueType": p["valueType"],
                "temporalMode": p["temporalMode"],
                "unit": p.get("unit"),
            }
            for p in preds
            if tid in (p.get("defaultForTypeIds") or []) or p.get("defaultForTypeId") == tid
        ]
        types_out.append(
            {
                "id": tid,
                "title": t["title"],
                "icon": t["icon"],
                "objectCount": counts.get(tid, 0),
                "defaultProperties": default_props,
            }
        )
    types_out.sort(key=lambda x: (-x["objectCount"], x["title"].lower()))
    return {"count": len(types_out), "types": types_out}


def tool_list_entities(args: dict[str, Any]) -> dict[str, Any]:
    ov = CLIENT.get_overview()
    type_name = str(args.get("type_name") or "").strip().lower()
    query = str(args.get("query") or "").strip().lower()
    limit = max(1, min(200, int(args.get("limit") or 50)))

    ents = ov.get("entities") or []
    filtered = []
    for e in ents:
        if type_name:
            if not any(str(t.get("title", "")).strip().lower() == type_name for t in (e.get("types") or [])):
                continue
        if query and query not in str(e.get("title", "")).lower():
            continue
        filtered.append(
            {
                "id": e["id"],
                "title": e["title"],
                "icon": e["icon"],
                "types": [t["title"] for t in (e.get("types") or [])],
                "factCount": e.get("factCount", 0),
                "updatedAt": e.get("updatedAt"),
            }
        )
    return {
        "totalMatches": len(filtered),
        "returned": min(len(filtered), limit),
        "entities": filtered[:limit],
    }


def tool_search(args: dict[str, Any]) -> dict[str, Any]:
    query = str(args.get("query") or "").strip()
    if not query:
        raise ValueError("Suchbegriff 'query' darf nicht leer sein.")
    limit = max(1, min(100, int(args.get("limit") or 30)))
    hits = CLIENT.search(query, limit)
    return {"count": len(hits), "hits": hits}


def tool_get_entity(args: dict[str, Any]) -> dict[str, Any]:
    ov = CLIENT.get_overview()
    ent_item = _resolve_entity(
        ov,
        entity_id=args.get("entity_id"),
        title=args.get("title"),
        type_name=args.get("type_name"),
    )
    detail = CLIENT.get_entity_detail(ent_item["id"])
    markdown = CLIENT.export_entity_markdown(ent_item["id"])
    ent = detail["entity"]
    props = []
    for p in detail.get("properties") or []:
        pred = p["predicate"]
        latest = p.get("latestFact")
        val = None
        if latest:
            val = (
                latest.get("valueNumber")
                if latest.get("valueNumber") is not None
                else latest.get("valueText")
                if latest.get("valueText") is not None
                else latest.get("valueBool")
                if latest.get("valueBool") is not None
                else latest.get("valueEntityId")
            )
        props.append(
            {
                "predicateId": pred["id"],
                "title": pred["title"],
                "valueType": pred["valueType"],
                "temporalMode": pred["temporalMode"],
                "unit": pred.get("unit"),
                "latestValue": val,
                "observedAt": latest.get("observedAt") if latest else None,
            }
        )
    return {
        "id": ent["id"],
        "title": ent["title"],
        "icon": ent["icon"],
        "archived": ent.get("archived", False),
        "types": [t["title"] for t in (detail.get("types") or [])],
        "headings": extract_headings(ent.get("docJson") or {}),
        "properties": props,
        "markdown": markdown,
    }


def tool_create_entity(args: dict[str, Any]) -> dict[str, Any]:
    title = str(args.get("title") or "").strip()
    if not title:
        raise ValueError("'title' darf nicht leer sein.")
    ov = CLIENT.get_overview()

    type_ids: list[str] = []
    for raw_tn in args.get("type_names") or []:
        tn = str(raw_tn).strip().lower()
        if not tn:
            continue
        match = next(
            (t for t in (ov.get("types") or []) if str(t.get("title", "")).strip().lower() == tn),
            None,
        )
        if not match:
            avail = ", ".join(t["title"] for t in (ov.get("types") or [])[:20])
            raise ValueError(f"Typ '{raw_tn}' nicht gefunden. Verfügbare Typen: {avail}")
        type_ids.append(match["id"])

    doc_json: dict[str, Any] | None = None
    if args.get("file_path") or args.get("markdown") is not None:
        md = _read_markdown_source(args.get("markdown"), args.get("file_path"))
        nodes = markdown_to_tiptap_nodes(md)
        doc_json = {"type": "doc", "content": nodes if nodes else [{"type": "paragraph"}]}

    payload: dict[str, Any] = {
        "kind": "object",
        "title": title,
        "typeIds": type_ids,
    }
    if args.get("icon"):
        payload["icon"] = str(args["icon"]).strip()
    if doc_json is not None:
        payload["docJson"] = doc_json

    created = CLIENT.create_entity(payload)
    return {
        "status": "created",
        "id": created["id"],
        "title": created["title"],
        "icon": created["icon"],
        "typeIds": type_ids,
    }


def tool_write_markdown(args: dict[str, Any]) -> dict[str, Any]:
    mode = str(args.get("mode") or "append").strip().lower()
    if mode not in ("append", "under_heading", "replace"):
        raise ValueError("'mode' muss 'append', 'under_heading' oder 'replace' sein.")
    heading = args.get("heading")
    if mode == "under_heading" and not (heading and str(heading).strip()):
        raise ValueError("Bei mode='under_heading' muss 'heading' angegeben werden.")

    md = _read_markdown_source(args.get("markdown"), args.get("file_path"))
    new_nodes = markdown_to_tiptap_nodes(md)

    ov = CLIENT.get_overview()
    ent_item = _resolve_entity(
        ov,
        entity_id=args.get("entity_id"),
        title=args.get("title"),
        type_name=args.get("type_name"),
    )
    detail = CLIENT.get_entity_detail(ent_item["id"])
    existing_doc = detail["entity"].get("docJson") or {"type": "doc", "content": []}
    merged_doc = merge_tiptap_doc(existing_doc, new_nodes, mode=mode, heading=heading)

    updated = CLIENT.update_entity(ent_item["id"], {"id": ent_item["id"], "docJson": merged_doc})
    return {
        "status": "updated",
        "id": updated["id"],
        "title": updated["title"],
        "mode": mode,
        "heading": heading,
        "addedBlocks": len(new_nodes),
        "totalBlocks": len(merged_doc.get("content") or []),
    }


def tool_record_fact(args: dict[str, Any]) -> dict[str, Any]:
    ov = CLIENT.get_overview()
    ent_item = _resolve_entity(
        ov,
        entity_id=args.get("entity_id"),
        title=args.get("entity_title"),
        type_name=args.get("type_name"),
    )
    pred_name = str(args.get("predicate_name") or "").strip().lower()
    if not pred_name:
        raise ValueError("'predicate_name' darf nicht leer sein.")
    pred = next(
        (
            p
            for p in (ov.get("predicates") or [])
            if str(p.get("title", "")).strip().lower() == pred_name
            or str(p.get("slug", "")).strip().lower() == pred_name
        ),
        None,
    )
    if not pred:
        avail = ", ".join(p["title"] for p in (ov.get("predicates") or [])[:25])
        raise ValueError(f"Eigenschaft '{args.get('predicate_name')}' nicht gefunden. Verfügbar: {avail}")

    raw_val = args.get("value")
    if raw_val is None:
        raise ValueError("'value' darf nicht fehlen.")

    payload: dict[str, Any] = {
        "subjectId": ent_item["id"],
        "predicateId": pred["id"],
    }
    vtype = pred["valueType"]
    if vtype in ("number", "rating"):
        payload["valueNumber"] = float(str(raw_val).replace(",", "."))
    elif vtype == "boolean":
        if isinstance(raw_val, bool):
            payload["valueBool"] = raw_val
        else:
            payload["valueBool"] = str(raw_val).strip().lower() in ("true", "1", "ja", "yes")
    elif vtype == "entity_ref":
        target = _resolve_entity(ov, title=str(raw_val))
        payload["valueEntityId"] = target["id"]
    else:
        payload["valueText"] = str(raw_val)

    if args.get("note"):
        payload["note"] = str(args["note"])
    if args.get("observed_at"):
        payload["observedAt"] = str(args["observed_at"])

    fact = CLIENT.record_fact(payload)
    return {
        "status": "recorded",
        "factId": fact["id"],
        "entity": ent_item["title"],
        "predicate": pred["title"],
        "value": raw_val,
    }


def tool_today_journal(args: dict[str, Any]) -> dict[str, Any]:
    day_key = str(args.get("date") or dt.date.today().isoformat()).strip()
    ov = CLIENT.get_overview()
    journal_type = next(
        (
            t
            for t in (ov.get("types") or [])
            if str(t.get("title", "")).strip().lower() in ("journal", "tagebuch", "daily journal")
        ),
        None,
    )

    existing = next(
        (
            e
            for e in (list(ov.get("entities") or []) + list(ov.get("archivedEntities") or []))
            if str(e.get("title", "")).strip() == day_key
        ),
        None,
    )
    if existing:
        entity_id = existing["id"]
    else:
        if not journal_type:
            journal_type = CLIENT.create_entity(
                {"kind": "type", "title": "Journal", "icon": "📅", "color": "#2563eb"}
            )
        template_doc = {
            "type": "doc",
            "content": [
                {"type": "heading", "attrs": {"level": 2}, "content": [{"type": "text", "text": "Tagesnotizen"}]},
                {"type": "paragraph"},
                {"type": "heading", "attrs": {"level": 2}, "content": [{"type": "text", "text": "Aufgaben"}]},
                {"type": "taskList", "content": [{"type": "taskItem", "attrs": {"checked": False}, "content": [{"type": "paragraph"}]}]},
                {"type": "heading", "attrs": {"level": 2}, "content": [{"type": "text", "text": "Highlights & Reflexion"}]},
                {"type": "paragraph"},
            ],
        }
        created = CLIENT.create_entity(
            {
                "kind": "object",
                "title": day_key,
                "icon": "📅",
                "typeIds": [journal_type["id"]],
                "docJson": template_doc,
            }
        )
        entity_id = created["id"]
        # Auto-fill Jahr if predicate exists
        m = re.match(r"^(\d{4})-(\d{2})-(\d{2})$", day_key)
        if m:
            year = int(m.group(1))
            for p in ov.get("predicates") or []:
                tk = str(p.get("title", "")).strip().lower()
                sk = str(p.get("slug", "")).strip().lower()
                if tk in ("jahr", "year") or sk in ("jahr", "year"):
                    fp: dict[str, Any] = {"subjectId": entity_id, "predicateId": p["id"]}
                    if p["valueType"] == "number":
                        fp["valueNumber"] = year
                    elif p["valueType"] == "text":
                        fp["valueText"] = str(year)
                    elif p["valueType"] == "date":
                        fp["valueText"] = f"{year}-01-01"
                    else:
                        continue
                    try:
                        CLIENT.record_fact(fp)
                    except Exception:
                        pass

    if args.get("append_markdown"):
        heading = args.get("heading")
        mode = "under_heading" if heading else "append"
        return tool_write_markdown(
            {
                "entity_id": entity_id,
                "markdown": args["append_markdown"],
                "mode": mode,
                "heading": heading,
            }
        )

    return tool_get_entity({"entity_id": entity_id})


def _resolve_type_ids_by_names(ov: dict[str, Any], names: list[str] | None) -> list[str]:
    if not names:
        return []
    types = ov.get("types") or []
    out: list[str] = []
    for raw in names:
        norm = str(raw).strip().lower()
        if not norm:
            continue
        match = next(
            (t for t in types if str(t.get("title", "")).strip().lower() == norm),
            None,
        )
        if not match:
            avail = ", ".join(t["title"] for t in types[:25])
            raise ValueError(f"Typ '{raw}' nicht gefunden. Verfügbare Typen: {avail}")
        if match["id"] not in out:
            out.append(match["id"])
    return out


def tool_create_type(args: dict[str, Any]) -> dict[str, Any]:
    title = str(args.get("title") or "").strip()
    if not title:
        raise ValueError("'title' darf nicht leer sein.")
    ov = CLIENT.get_overview()
    existing = next(
        (t for t in (ov.get("types") or []) if str(t.get("title", "")).strip().lower() == title.lower()),
        None,
    )
    if existing:
        return {
            "status": "already_exists",
            "id": existing["id"],
            "title": existing["title"],
            "icon": existing.get("icon"),
            "color": existing.get("color"),
        }

    payload: dict[str, Any] = {
        "kind": "type",
        "title": title,
        "icon": str(args.get("icon") or "🏷️").strip() or "🏷️",
    }
    if args.get("color"):
        payload["color"] = str(args["color"]).strip()

    created = CLIENT.create_entity(payload)
    return {
        "status": "created",
        "id": created["id"],
        "title": created["title"],
        "icon": created.get("icon"),
        "color": created.get("color"),
    }


def tool_create_predicate(args: dict[str, Any]) -> dict[str, Any]:
    title = str(args.get("title") or "").strip()
    if not title:
        raise ValueError("'title' darf nicht leer sein.")
    value_type = str(args.get("value_type") or "text").strip().lower()
    allowed_vtypes = ("number", "text", "boolean", "entity_ref", "date", "time", "datetime", "url", "email", "phone", "rating", "select", "multi_select")
    if value_type not in allowed_vtypes:
        raise ValueError(f"Ungültiger value_type '{value_type}'. Erlaubt: {', '.join(allowed_vtypes)}.")
    temporal_mode = str(args.get("temporal_mode") or "snapshot").strip().lower()
    if temporal_mode not in ("snapshot", "fixed", "timeseries", "cumulative", "event"):
        raise ValueError(
            f"Ungültiger temporal_mode '{temporal_mode}'. Erlaubt: snapshot, fixed, timeseries, cumulative, event."
        )

    ov = CLIENT.get_overview()
    slug_in = str(args.get("slug") or "").strip().lower()
    existing = next(
        (
            p
            for p in (ov.get("predicates") or [])
            if str(p.get("title", "")).strip().lower() == title.lower()
            or (slug_in and str(p.get("slug", "")).strip().lower() == slug_in)
        ),
        None,
    )
    if existing:
        return {
            "status": "already_exists",
            "id": existing["id"],
            "title": existing["title"],
            "slug": existing.get("slug"),
            "valueType": existing.get("valueType"),
            "temporalMode": existing.get("temporalMode"),
            "unit": existing.get("unit"),
        }

    default_type_ids = _resolve_type_ids_by_names(ov, args.get("default_for_types"))
    target_type_ids = _resolve_type_ids_by_names(ov, args.get("target_types"))

    payload: dict[str, Any] = {
        "title": title,
        "valueType": value_type,
        "temporalMode": temporal_mode,
    }
    if slug_in:
        payload["slug"] = slug_in
    if args.get("icon"):
        payload["icon"] = str(args["icon"]).strip()
    if args.get("color"):
        payload["color"] = str(args["color"]).strip()
    if args.get("unit"):
        payload["unit"] = str(args["unit"]).strip()
    if default_type_ids:
        payload["defaultForTypeId"] = default_type_ids[0]
        payload["defaultForTypeIds"] = default_type_ids
    if target_type_ids:
        payload["targetTypeId"] = target_type_ids[0]
        payload["targetTypeIds"] = target_type_ids
    if args.get("formula"):
        payload["formula"] = str(args["formula"]).strip()
    if args.get("inverse_label"):
        payload["inverseLabel"] = str(args["inverse_label"]).strip()
    if args.get("cardinality"):
        payload["cardinality"] = str(args["cardinality"]).strip()
    if args.get("show_as_tab") is not None:
        payload["showAsTab"] = bool(args["show_as_tab"])
    if args.get("hide_when_empty") is not None:
        payload["hideWhenEmpty"] = bool(args["hide_when_empty"])

    created = CLIENT.create_predicate(payload)
    return {
        "status": "created",
        "id": created["id"],
        "title": created["title"],
        "slug": created.get("slug"),
        "valueType": created.get("valueType"),
        "temporalMode": created.get("temporalMode"),
        "unit": created.get("unit"),
        "showAsTab": created.get("showAsTab", False),
    }


def tool_assign_type(args: dict[str, Any]) -> dict[str, Any]:
    type_name = str(args.get("type_name") or "").strip()
    if not type_name:
        raise ValueError("'type_name' darf nicht leer sein.")
    assign = True if args.get("assign") is None else bool(args["assign"])

    ov = CLIENT.get_overview()
    ent_item = _resolve_entity(
        ov,
        entity_id=args.get("entity_id"),
        title=args.get("title"),
        type_name=args.get("filter_type_name"),
    )
    type_ids = _resolve_type_ids_by_names(ov, [type_name])
    target_type_id = type_ids[0]

    detail = CLIENT.get_entity_detail(ent_item["id"])
    current_types = detail.get("types") or []
    has_type = any(t.get("id") == target_type_id for t in current_types)

    if assign and has_type:
        return {
            "status": "unchanged",
            "entityId": ent_item["id"],
            "title": ent_item["title"],
            "types": [t["title"] for t in current_types],
        }
    if not assign and not has_type:
        return {
            "status": "unchanged",
            "entityId": ent_item["id"],
            "title": ent_item["title"],
            "types": [t["title"] for t in current_types],
        }

    updated_types = CLIENT.toggle_entity_type(ent_item["id"], target_type_id)
    return {
        "status": "assigned" if assign else "removed",
        "entityId": ent_item["id"],
        "title": ent_item["title"],
        "types": [t["title"] for t in (updated_types or [])],
    }


MAX_ATTACHMENT_BYTES = 15 * 1024 * 1024


def tool_add_attachment(args: dict[str, Any]) -> dict[str, Any]:
    raw_path = str(args.get("file_path") or "").strip()
    if not raw_path:
        raise ValueError("'file_path' darf nicht leer sein.")
    p = Path(raw_path).expanduser().resolve()
    if not p.is_file():
        raise FileNotFoundError(f"Datei nicht gefunden: {p}")
    raw_bytes = p.read_bytes()
    if len(raw_bytes) > MAX_ATTACHMENT_BYTES:
        raise ValueError(
            f"Datei ist zu groß ({len(raw_bytes)} Bytes, max. {MAX_ATTACHMENT_BYTES} Bytes)."
        )

    ov = CLIENT.get_overview()
    ent_item = _resolve_entity(
        ov,
        entity_id=args.get("entity_id"),
        title=args.get("title"),
        type_name=args.get("type_name"),
    )

    filename = str(args.get("filename") or p.name).strip() or p.name
    guessed_mime, _ = mimetypes.guess_type(filename)
    mime_type = str(args.get("mime_type") or guessed_mime or "application/octet-stream").strip()
    data_b64 = base64.b64encode(raw_bytes).decode("ascii")

    payload: dict[str, Any] = {
        "entityId": ent_item["id"],
        "filename": filename,
        "mimeType": mime_type,
        "dataBase64": data_b64,
    }
    if args.get("note"):
        payload["note"] = str(args["note"]).strip()

    created = CLIENT.add_attachment(ent_item["id"], payload)
    return {
        "status": "attached",
        "attachmentId": created.get("id"),
        "entityId": ent_item["id"],
        "entityTitle": ent_item["title"],
        "filename": created.get("filename", filename),
        "mimeType": created.get("mimeType", mime_type),
        "sizeBytes": created.get("sizeBytes", len(raw_bytes)),
    }


# ==================== MCP Tool Registry & JSON-RPC Loop ====================

TOOLS: list[dict[str, Any]] = [
    {
        "name": "seshat_list_types",
        "description": "Listet alle Typen/Traits im Seshat-Workspace inkl. Objekt-Anzahl und Standardeigenschaften auf.",
        "inputSchema": {"type": "object", "properties": {}},
    },
    {
        "name": "seshat_list_entities",
        "description": "Listet aktive Objekte in Seshat auf, optional gefiltert nach Typ-Name (z. B. 'DesktopLinux') und/oder Titel-Suche.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "type_name": {"type": "string", "description": "Exakter Name eines Typs, z. B. 'DesktopLinux' oder 'Hund'."},
                "query": {"type": "string", "description": "Optionaler Suchbegriff im Titel."},
                "limit": {"type": "integer", "description": "Maximale Anzahl (Standard 50, max 200)."},
            },
        },
    },
    {
        "name": "seshat_search",
        "description": "Volltextsuche über alle Objekte, Notizen, Facts und Anhänge in Seshat.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "query": {"type": "string", "description": "Suchbegriff."},
                "limit": {"type": "integer", "description": "Maximale Trefferzahl (Standard 30)."},
            },
            "required": ["query"],
        },
    },
    {
        "name": "seshat_get_entity",
        "description": "Liest ein Seshat-Objekt inkl. Überschriften-Struktur, Eigenschaften und vollständigem Markdown-Inhalt.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "entity_id": {"type": "string", "description": "UUID des Objekts (bevorzugt, falls bekannt)."},
                "title": {"type": "string", "description": "Titel (oder Teil des Titels), falls entity_id nicht bekannt ist."},
                "type_name": {"type": "string", "description": "Optionaler Typ-Filter bei Suche per Titel (z. B. 'DesktopLinux')."},
            },
        },
    },
    {
        "name": "seshat_create_entity",
        "description": "Legt ein neues Objekt in Seshat an (mit Typen, Icon und optional Markdown-Text oder lokaler Markdown-Datei).",
        "inputSchema": {
            "type": "object",
            "properties": {
                "title": {"type": "string", "description": "Titel des neuen Objekts."},
                "type_names": {
                    "type": "array",
                    "items": {"type": "string"},
                    "description": "Liste von Typ-Namen, z. B. ['DesktopLinux'].",
                },
                "icon": {"type": "string", "description": "Optionales Emoji-Icon, z. B. '⌨️'."},
                "markdown": {"type": "string", "description": "Optionaler Markdown-Inhalt."},
                "file_path": {"type": "string", "description": "Optionaler Pfad zu einer lokalen Markdown-Datei."},
            },
            "required": ["title"],
        },
    },
    {
        "name": "seshat_write_markdown",
        "description": (
            "Schreibt Markdown-Text oder den Inhalt einer lokalen .md-Datei sauber als TipTap-Blöcke in ein bestehendes Seshat-Objekt. "
            "Unterstützt mode='append' (Standard, hängt unten an), mode='under_heading' (fügt gezielt unter einer Überschrift ein) "
            "und mode='replace' (ersetzt das gesamte Dokument)."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "entity_id": {"type": "string", "description": "UUID des Ziel-Objekts."},
                "title": {"type": "string", "description": "Titel des Ziel-Objekts (falls entity_id unbekannt)."},
                "type_name": {"type": "string", "description": "Optionaler Typ-Filter bei Suche per Titel (z. B. 'DesktopLinux')."},
                "markdown": {"type": "string", "description": "Markdown-Inhalt (alternativ zu file_path)."},
                "file_path": {"type": "string", "description": "Pfad zu einer lokalen .md-Datei (alternativ zu markdown)."},
                "mode": {
                    "type": "string",
                    "enum": ["append", "under_heading", "replace"],
                    "description": "Standard 'append'. Bei 'under_heading' wird unterhalb der angegebenen Überschrift eingefügt.",
                },
                "heading": {
                    "type": "string",
                    "description": "Überschrift für mode='under_heading' (z. B. 'Tastatur'). Wird angelegt, falls noch nicht vorhanden.",
                },
            },
        },
    },
    {
        "name": "seshat_record_fact",
        "description": "Protokolliert eine strukturierte Eigenschaft / einen Messwert (Fact) an einem Seshat-Objekt.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "entity_id": {"type": "string", "description": "UUID des Objekts."},
                "entity_title": {"type": "string", "description": "Titel des Objekts (falls entity_id unbekannt)."},
                "type_name": {"type": "string", "description": "Optionaler Typ-Filter bei Suche per Titel."},
                "predicate_name": {"type": "string", "description": "Name oder Slug der Eigenschaft, z. B. 'Gewicht', 'Preis', 'Jahr'."},
                "value": {"description": "Wert (Zahl, Text, Boolean oder Zielobjekt-Titel bei entity_ref)."},
                "note": {"type": "string", "description": "Optionale Notiz zum Fact."},
                "observed_at": {"type": "string", "description": "Optionaler ISO-8601-Zeitstempel (für rückdatierte Einträge)."},
            },
            "required": ["predicate_name", "value"],
        },
    },
    {
        "name": "seshat_today_journal",
        "description": "Liest das heutige Daily Journal (YYYY-MM-DD, legt es inkl. Jahr-Eigenschaft an falls nötig) oder hängt Markdown an.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "date": {"type": "string", "description": "Optionales Datum YYYY-MM-DD (Standard: heute)."},
                "append_markdown": {"type": "string", "description": "Optionaler Markdown-Text zum Anhängen."},
                "heading": {"type": "string", "description": "Optionale Ziel-Überschrift im Journal (z. B. 'Tagesnotizen' oder 'Aufgaben')."},
            },
        },
    },
    {
        "name": "seshat_create_type",
        "description": "Legt einen neuen Typ/Trait in Seshat an (idempotent: gibt vorhandenen Typ zurück, falls bereits vorhanden).",
        "inputSchema": {
            "type": "object",
            "properties": {
                "title": {"type": "string", "description": "Name des Typs, z. B. 'Zähler' oder 'Verkäufer'."},
                "icon": {"type": "string", "description": "Optionales Emoji-Icon, z. B. '⚡'."},
                "color": {"type": "string", "description": "Optionale Hex-Akzentfarbe, z. B. '#2563eb'."},
            },
            "required": ["title"],
        },
    },
    {
        "name": "seshat_create_predicate",
        "description": (
            "Legt eine neue Eigenschaft (Predicate) in Seshat an (idempotent: gibt vorhandene zurück, falls bereits vorhanden). "
            "Unterstützt Zeitreihen (temporal_mode='timeseries'), Einheiten, Standard-Typen, Relationen und eigene Verlaufs-Tabs."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "title": {"type": "string", "description": "Name der Eigenschaft, z. B. 'Zählerstand'."},
                "slug": {"type": "string", "description": "Optionaler Slug, z. B. 'zaehlerstand'."},
                "icon": {"type": "string", "description": "Optionales Emoji-Icon, z. B. '⚡'."},
                "value_type": {
                    "type": "string",
                    "enum": ["number", "text", "boolean", "entity_ref", "date", "time", "datetime", "url", "email", "phone", "rating", "select", "multi_select"],
                    "description": "Wertetyp (Standard: 'text').",
                },
                "temporal_mode": {
                    "type": "string",
                    "enum": ["snapshot", "fixed", "timeseries", "cumulative", "event"],
                    "description": "Zeitmodus (Standard: 'snapshot'; für Messverläufe 'timeseries').",
                },
                "unit": {"type": "string", "description": "Optionale Einheit, z. B. 'kWh', 'kg', '€'."},
                "default_for_types": {
                    "type": "array",
                    "items": {"type": "string"},
                    "description": "Typ-Namen, für die diese Eigenschaft Standard ist (z. B. ['Zähler']).",
                },
                "target_types": {
                    "type": "array",
                    "items": {"type": "string"},
                    "description": "Erlaubte Ziel-Typ-Namen bei value_type='entity_ref'.",
                },
                "formula": {"type": "string", "description": "Optionale Berechnungsformel (fx), z. B. 'year(datum)'."},
                "show_as_tab": {"type": "boolean", "description": "Eigenschaft als eigenen Tab am Objekt einblenden."},
                "hide_when_empty": {"type": "boolean", "description": "Eigenschaft ausblenden, solange sie leer ist."},
            },
            "required": ["title", "value_type"],
        },
    },
    {
        "name": "seshat_assign_type",
        "description": "Weist einem bestehenden Seshat-Objekt einen Typ zu (assign=true, Standard) oder entfernt ihn (assign=false). Idempotent.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "entity_id": {"type": "string", "description": "UUID des Objekts (bevorzugt)."},
                "title": {"type": "string", "description": "Titel des Objekts (falls entity_id unbekannt)."},
                "type_name": {"type": "string", "description": "Name des zuzuweisenden Typs, z. B. 'Zähler'."},
                "assign": {"type": "boolean", "description": "true = zuweisen (Standard), false = entfernen."},
            },
            "required": ["type_name"],
        },
    },
    {
        "name": "seshat_add_attachment",
        "description": "Lädt eine lokale Datei (z. B. Foto oder PDF, max. 15 MB) als Anhang an ein Seshat-Objekt hoch.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "entity_id": {"type": "string", "description": "UUID des Ziel-Objekts (bevorzugt)."},
                "title": {"type": "string", "description": "Titel des Ziel-Objekts (falls entity_id unbekannt)."},
                "type_name": {"type": "string", "description": "Optionaler Typ-Filter bei Suche per Titel."},
                "file_path": {"type": "string", "description": "Absoluter Pfad zur lokalen Datei."},
                "filename": {"type": "string", "description": "Optionaler Ziel-Dateiname in Seshat."},
                "mime_type": {"type": "string", "description": "Optionaler MIME-Type (wird sonst automatisch erkannt)."},
                "note": {"type": "string", "description": "Optionale Notiz zum Anhang."},
            },
            "required": ["file_path"],
        },
    },
]

TOOL_HANDLERS = {
    "seshat_list_types": tool_list_types,
    "seshat_list_entities": tool_list_entities,
    "seshat_search": tool_search,
    "seshat_get_entity": tool_get_entity,
    "seshat_create_entity": tool_create_entity,
    "seshat_write_markdown": tool_write_markdown,
    "seshat_record_fact": tool_record_fact,
    "seshat_today_journal": tool_today_journal,
    "seshat_create_type": tool_create_type,
    "seshat_create_predicate": tool_create_predicate,
    "seshat_assign_type": tool_assign_type,
    "seshat_add_attachment": tool_add_attachment,
}


def handle_rpc_request(req: dict[str, Any]) -> dict[str, Any] | None:
    req_id = req.get("id")
    method = req.get("method")
    params = req.get("params") or {}

    if method == "initialize":
        proto = params.get("protocolVersion") or DEFAULT_PROTOCOL_VERSION
        return {
            "jsonrpc": "2.0",
            "id": req_id,
            "result": {
                "protocolVersion": proto,
                "capabilities": {"tools": {}},
                "serverInfo": {"name": SERVER_NAME, "version": SERVER_VERSION},
            },
        }

    if method in ("notifications/initialized", "notifications/cancelled"):
        return None

    if method == "ping":
        return {"jsonrpc": "2.0", "id": req_id, "result": {}}

    if method == "tools/list":
        return {"jsonrpc": "2.0", "id": req_id, "result": {"tools": TOOLS}}

    if method == "tools/call":
        name = params.get("name")
        arguments = params.get("arguments") or {}
        handler = TOOL_HANDLERS.get(name)
        if not handler:
            return {
                "jsonrpc": "2.0",
                "id": req_id,
                "result": {
                    "content": [{"type": "text", "text": f"Unbekanntes Tool: {name}"}],
                    "isError": True,
                },
            }
        try:
            result = handler(arguments)
            return {
                "jsonrpc": "2.0",
                "id": req_id,
                "result": {
                    "content": [
                        {"type": "text", "text": json.dumps(result, ensure_ascii=False, indent=2)}
                    ],
                    "isError": False,
                },
            }
        except Exception as exc:
            return {
                "jsonrpc": "2.0",
                "id": req_id,
                "result": {
                    "content": [{"type": "text", "text": f"Fehler in {name}: {exc}"}],
                    "isError": True,
                },
            }

    if req_id is None:
        return None

    return {
        "jsonrpc": "2.0",
        "id": req_id,
        "error": {"code": -32601, "message": f"Method not found: {method}"},
    }


def serve_stdio() -> None:
    for raw_line in sys.stdin:
        line = raw_line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
        except json.JSONDecodeError as exc:
            err = {
                "jsonrpc": "2.0",
                "id": None,
                "error": {"code": -32700, "message": f"Parse error: {exc}"},
            }
            sys.stdout.write(json.dumps(err, ensure_ascii=False) + "\n")
            sys.stdout.flush()
            continue

        resp = handle_rpc_request(req)
        if resp is not None:
            sys.stdout.write(json.dumps(resp, ensure_ascii=False) + "\n")
            sys.stdout.flush()


if __name__ == "__main__":
    if len(sys.argv) > 1 and sys.argv[1] == "--check":
        cfg = load_config()
        print(
            json.dumps(
                {
                    "endpoints": cfg["endpoints"],
                    "hasToken": bool(cfg["token"]),
                    "tools": [t["name"] for t in TOOLS],
                },
                ensure_ascii=False,
                indent=2,
            )
        )
    else:
        serve_stdio()
