# Seshat MCP Server

Lokaler Model-Context-Protocol-Server (stdio, JSON-RPC 2.0, reine Python-3-Standardbibliothek ohne externe Pakete), der AI-Agenten strukturierten Lese- und Schreibzugriff auf Seshat über die `seshat-server`-REST-API gibt — inkl. Live-Sync auf Desktop, Android und iOS.

## Konfiguration

Es werden **keine Secrets im Repository** gespeichert. `seshat_mcp.py` sucht Zugangsdaten automatisch in dieser Reihenfolge:

1. Umgebungsvariablen: `SESHAT_SERVER_URL`, `SESHAT_LAN_URL`, `SESHAT_SYNC_TOKEN`
2. Optionale Datei `~/.config/seshat/mcp.env` (`chmod 600`)
3. Lokale Seshat-Desktop-SQLite-DB `~/.local/share/local.seshat.app/seshat.db` (read-only aus `sync_meta`)

## Verfügbare Tools

- `seshat_list_types` — Typen/Traits inkl. Objektanzahl & Standardeigenschaften
- `seshat_list_entities` — Objekte nach Typ (z. B. `DesktopLinux`) oder Suchbegriff auflisten
- `seshat_search` — Volltextsuche über Objekte, Notizen, Facts & Anhänge
- `seshat_get_entity` — Objekt inkl. Überschriften, Eigenschaften & Markdown abrufen
- `seshat_create_entity` — Neues Objekt mit Typen, Icon & Markdown (oder `.md`-Datei) anlegen
- `seshat_write_markdown` — Markdown oder lokale `.md`-Datei in eine Notiz schreiben (`append`, `under_heading`, `replace`)
- `seshat_record_fact` — Strukturierte Eigenschaft / Messwert protokollieren
- `seshat_today_journal` — Heutiges Daily Journal lesen oder ergänzen
- `seshat_create_type` — Neuen Typ/Trait idempotent anlegen
- `seshat_create_predicate` — Neue Eigenschaft (inkl. Zeitreihe, Einheit, Standard-Typen, Verlaufs-Tab) idempotent anlegen
- `seshat_assign_type` — Bestehendem Objekt einen Typ zuweisen oder entfernen
- `seshat_add_attachment` — Lokale Datei (z. B. Foto/PDF) als Anhang an ein Objekt hochladen

Bewusst **kein** Lösch-Tool enthalten (Schutz vor versehentlichem Datenverlust).

## Tests

```bash
python3 -m unittest discover -s tools/seshat-mcp -v
python3 tools/seshat-mcp/seshat_mcp.py --check
```
