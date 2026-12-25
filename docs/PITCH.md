# Seshat — Notizen, Wissen & Zeitreihen. Local-First. Ohne Cloud-Zwang.

> **Wenn Obsidian auf eine persönliche Zeitreihen-Datenbank trifft — schnell, offline-fähig und zu 100 % in deiner Hand.**

---

## Warum Seshat? (Auf einen Blick)

- **Notizen + strukturierte Messwerte an einem Ort:** Kein Hin-und-Her mehr zwischen Notiz-App und Excel. Jedes Objekt (Hund, Gesundheit, Projekt, Bestellung, Auto, …) verbindet Rich-Text-Notizen direkt mit **Zeitreihen-Charts, Tagessummen, Zuständen, Fixwerten und Ereignissen**.
- **In 2 Sekunden erfasst (`Strg+K`):** Einfach eintippen — z. B. `Luna gewicht 11,45 gestern Tierarzt` — Seshat erkennt Objekt, Eigenschaft, Wert, Datum & Notiz automatisch und aktualisiert den Graphen sofort.
- **Lückenlose Historie (bitemporal):** Messwerte lassen sich jederzeit rückdatieren oder korrigieren, ohne den Verlauf zu verlieren.
- **Vernetztes Denken ohne Chaos:** Flexible Typen/Traits (Mehrfachzuordnung), echte Objekt-Relationen (z. B. *Tierarztbesuch → Tierarztpraxis*), `[[Wiki-Links]]`, `@`-Erwähnungen, automatische Backlinks und ein integriertes **Daily Journal** (inkl. Wochen-, Monats- & Jahres-Leseansicht).
- **100 % Local-First & kein Lock-in:** Alle Daten liegen lokal in einer offenen **SQLite**-Datenbank — blitzschnell, komplett offline nutzbar, ohne Konto, ohne Abo, ohne Tracking. Export jederzeit als **ZIP-Vollbackup, JSON, Markdown oder CSV** (inkl. Anytype-Importer).
- **Überall synchron — unter deiner Kontrolle:** Läuft als native App (Desktop & Android) und als **Web-UI / iPhone-PWA**. Der optionale Self-Hosted Sync-Server in Rust braucht nur **~30 MB RAM** und startet per Docker in 2 Minuten.
- **Bereit für Alltag & KI:** Integrierter **MCP-Server** für AI-Agenten, optionale **Nextcloud-Kalender/Tasks-Synchronisation** sowie **Deutsch & Englisch** direkt eingebaut.
- **Freie Open-Source-Software (AGPL-3.0):** Transparent, dauerhaft kostenlos nutzbar — unterstützt durch die Community.

---

## Kurz-Pitch (3 Sätze — z. B. für Foren, Mastodon, Freunde)

**Seshat** ist dein local-first Wissens-, Tagebuch- und Zeitreihen-Workspace: Rich-Text-Notizen, Wiki-Links, Backlinks und strukturierte Verläufe (Gewicht, Gesundheit, Projekte, Einkäufe) in einer schnellen SQLite-App. Per `Strg+K` erfasst du Messwerte in 2 Sekunden, bleibst komplett offline-fähig und synchronisierst auf Wunsch live zwischen Desktop, Android und iPhone-PWA über deinen eigenen winzigen Rust-Server (~30 MB RAM). 100 % Open Source (AGPL-3.0), zweisprachig (DE/EN), ohne Cloud-Zwang und ohne Lock-in.

---

## English Elevator Pitch (for GitHub, Reddit `r/selfhosted`, Hacker News)

### Seshat — Local-First Knowledge, Notes & Bitemporal Time-Series

**Stop juggling note apps and spreadsheets.** Seshat combines rich-text notes, `[[wiki-links]]`, automatic backlinks, and a daily journal with first-class **bitemporal facts & time-series charts** — all stored locally in SQLite.

- **2-second Quick Capture (`Ctrl+K`):** Type `Luna weight 11.45 yesterday vet scale` — instant chart update, backdating built in.
- **Everything is a connected entity:** Multi-typing traits, typed object relations, automatic backlinks, inline photos & attachments, and instant full-text search with type filters.
- **True Local-First & Zero Lock-In:** Works 100 % offline on SQLite. No account, no subscription, no tracking. Full export anytime (ZIP with media, JSON, Markdown, CSV) + built-in Anytype importer.
- **Lightweight Self-Hosted Live Sync:** Native Desktop & Android apps + installable Web/iPhone PWA powered by a single Rust sync server (~30 MB RAM, `docker compose up -d` in 2 minutes).
- **AI & Ecosystem Ready:** Built-in stdio **MCP server** for AI agents, optional Nextcloud CalDAV birthday & task sync, bilingual UI (**EN / DE**), and **AGPL-3.0 Open Source**.
