import json
import unittest

import seshat_mcp as m


class TestMarkdownAndMerge(unittest.TestCase):
    def test_markdown_blocks_and_inline(self) -> None:
        md = """# Tastatur-Setup

Normaler Text mit **fett**, *kursiv*, `code` und [ArchWiki](https://wiki.archlinux.org).

## Shortcuts

- [ ] CapsLock auf Escape legen
- [x] Compose-Key aktivieren

- Punkt A
- Punkt B

1. Schritt eins
2. Schritt zwei

> Wichtig: Nach Änderung neu anmelden.

```bash
setxkbmap -option caps:escape
```

---
"""
        nodes = m.markdown_to_tiptap_nodes(md)
        types = [n["type"] for n in nodes]
        self.assertEqual(
            types,
            [
                "heading",
                "paragraph",
                "heading",
                "taskList",
                "bulletList",
                "orderedList",
                "blockquote",
                "codeBlock",
                "horizontalRule",
            ],
        )
        self.assertEqual(nodes[0]["attrs"]["level"], 1)
        self.assertEqual(nodes[2]["attrs"]["level"], 2)
        self.assertFalse(nodes[3]["content"][0]["attrs"]["checked"])
        self.assertTrue(nodes[3]["content"][1]["attrs"]["checked"])
        self.assertEqual(nodes[7]["attrs"]["language"], "bash")

        # Verify inline marks in paragraph 1
        para_content = nodes[1]["content"]
        marks_found = {
            mk["type"]
            for tok in para_content
            for mk in tok.get("marks", [])
        }
        self.assertEqual(marks_found, {"bold", "italic", "code"})
        full_text = "".join(tok["text"] for tok in para_content)
        self.assertIn("ArchWiki (https://wiki.archlinux.org)", full_text)

    def test_merge_under_heading_existing_and_missing(self) -> None:
        existing = {
            "type": "doc",
            "content": m.markdown_to_tiptap_nodes(
                "## Maus\n\nDPI 800\n\n## Tastatur\n\nAlt-Layout\n\n## Monitor\n\n4K"
            ),
        }
        added = m.markdown_to_tiptap_nodes("- Neues Keymap-Script")
        merged = m.merge_tiptap_doc(existing, added, mode="under_heading", heading="Tastatur")
        texts = [m._node_plain_text(n).strip() for n in merged["content"]]
        self.assertEqual(
            texts,
            ["Maus", "DPI 800", "Tastatur", "Alt-Layout", "Neues Keymap-Script", "Monitor", "4K"],
        )

        # Missing heading creates a new H2 section at end
        merged2 = m.merge_tiptap_doc(merged, m.markdown_to_tiptap_nodes("USB-DAC"), mode="under_heading", heading="Audio")
        texts2 = [m._node_plain_text(n).strip() for n in merged2["content"]]
        self.assertEqual(texts2[-2:], ["Audio", "USB-DAC"])

    def test_mcp_jsonrpc_handshake_and_tools_list(self) -> None:
        init_resp = m.handle_rpc_request(
            {"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {"protocolVersion": "2025-03-26"}}
        )
        self.assertIsNotNone(init_resp)
        assert init_resp is not None
        self.assertEqual(init_resp["result"]["serverInfo"]["name"], "seshat-mcp")

        list_resp = m.handle_rpc_request({"jsonrpc": "2.0", "id": 2, "method": "tools/list"})
        assert list_resp is not None
        names = [t["name"] for t in list_resp["result"]["tools"]]
        self.assertIn("seshat_write_markdown", names)
        self.assertIn("seshat_list_entities", names)
        self.assertIn("seshat_create_type", names)
        self.assertIn("seshat_create_predicate", names)
        self.assertIn("seshat_assign_type", names)
        self.assertIn("seshat_add_attachment", names)
        self.assertNotIn("seshat_delete_entity", names)

    def test_create_type_predicate_assign_and_attachment_idempotency(self) -> None:
        import tempfile
        from pathlib import Path
        from unittest import mock

        fake_overview = {
            "types": [{"id": "t-1", "title": "Zähler", "icon": "⚡", "color": "#2563eb"}],
            "predicates": [
                {
                    "id": "p-1",
                    "title": "Zählerstand",
                    "slug": "zaehlerstand",
                    "valueType": "number",
                    "temporalMode": "timeseries",
                    "unit": "kWh",
                }
            ],
            "entities": [{"id": "e-1", "title": "Stromzähler", "icon": "⚡", "types": []}],
        }

        with mock.patch.object(m.CLIENT, "get_overview", return_value=fake_overview), \
             mock.patch.object(m.CLIENT, "create_entity") as mock_create_ent, \
             mock.patch.object(m.CLIENT, "create_predicate") as mock_create_pred, \
             mock.patch.object(m.CLIENT, "get_entity_detail", return_value={"types": []}), \
             mock.patch.object(
                 m.CLIENT,
                 "toggle_entity_type",
                 return_value=[{"id": "t-1", "title": "Zähler"}],
             ) as mock_toggle, \
             mock.patch.object(
                 m.CLIENT,
                 "add_attachment",
                 return_value={"id": "att-1", "filename": "meter.jpg", "mimeType": "image/jpeg", "sizeBytes": 4},
             ) as mock_attach:
            # Idempotent existing type
            res_t = m.tool_create_type({"title": "Zähler", "icon": "⚡"})
            self.assertEqual(res_t["status"], "already_exists")
            mock_create_ent.assert_not_called()

            # Idempotent existing predicate
            res_p = m.tool_create_predicate(
                {"title": "Zählerstand", "value_type": "number", "temporal_mode": "timeseries", "unit": "kWh"}
            )
            self.assertEqual(res_p["status"], "already_exists")
            mock_create_pred.assert_not_called()

            # Assign type
            res_a = m.tool_assign_type({"entity_id": "e-1", "type_name": "Zähler"})
            self.assertEqual(res_a["status"], "assigned")
            mock_toggle.assert_called_once_with("e-1", "t-1")

            # Add attachment from temporary file
            with tempfile.NamedTemporaryFile(suffix=".jpg", delete=False) as tf:
                tf.write(b"\xff\xd8\xff\xe0")
                tmp_path = tf.name
            try:
                res_att = m.tool_add_attachment(
                    {"entity_id": "e-1", "file_path": tmp_path, "filename": "meter.jpg", "note": "6136 kWh"}
                )
                self.assertEqual(res_att["status"], "attached")
                self.assertEqual(res_att["attachmentId"], "att-1")
                mock_attach.assert_called_once()
            finally:
                Path(tmp_path).unlink(missing_ok=True)


if __name__ == "__main__":
    unittest.main()
