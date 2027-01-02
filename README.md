<p align="center">
  <img src="public/icon-192.png" alt="Seshat Logo" width="88" height="88" />
</p>

<h1 align="center">Seshat</h1>

<p align="center">
  <strong>Local-First Personal Knowledge, Bitemporal Time-Series &amp; Self-Hosted Life Hub</strong><br />
  <em>Objects, notes, live time-series, dual-AI privacy, and homelab integrations (Nextcloud, Immich, Banking, OCR) in one tiny Rust + SQLite stack.</em>
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-AGPL--3.0-blue.svg" alt="License: AGPL-3.0" /></a>
  <a href="https://github.com/perankh27/seshat/actions/workflows/ci.yml"><img src="https://github.com/perankh27/seshat/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="https://github.com/perankh27/seshat/releases"><img src="https://img.shields.io/github/v/release/perankh27/seshat?include_prereleases" alt="Latest Release" /></a>
  <img src="https://img.shields.io/badge/Languages-EN%20%7C%20DE-success" alt="Bilingual EN / DE" />
</p>

<p align="center">
  <strong>English</strong> · <a href="README.de.md">Deutsch</a> · <a href="docs/USER_GUIDE.md">User Guide (EN)</a> · <a href="docs/USER_GUIDE.de.md">Handbuch (DE)</a> · <a href="docs/self-hosting.md">Self-Hosting Guide</a> · <a href="docs/QUICKSTART.md">Schnellstart (DE)</a>
</p>

---

**Stop juggling note apps, spreadsheets, and isolated silos.** Seshat combines multi-type objects, rich-text notes, `[[wiki-links]]`, and a dynamic daily journal with **first-class bitemporal time-series, computed `ƒx` formulas, strict local-AI privacy boundaries, and native homelab integrations** — all stored in a single open SQLite database.

Run it purely offline on **Desktop (Linux, Windows, macOS)** and **Android**, or pair it with the tiny self-hosted **Rust sync server (~30 MB RAM)** for instant WebSocket sync and an installable **Web UI / iOS PWA**.

### Screenshots

![Seshat Desktop Workspace](docs/screenshots/desktop-workspace.png)

| Meter-Delta (`Δ`) & Time-Series Charts | Local Knowledge Graph (Dark Mode) |
| :---: | :---: |
| ![Meter-Delta & Time-Series Chart](docs/screenshots/timeseries-chart.png) | ![Local Knowledge Graph (Dark Mode)](docs/screenshots/knowledge-graph.png) |

| Interactive ERD Schema | Per-Type Kanban & Saved Views |
| :---: | :---: |
| ![Interactive ERD Schema](docs/screenshots/erd-schema.png) | ![Per-Type Kanban Board](docs/screenshots/kanban-board.png) |

| Quick Capture (`Ctrl+K`) | Mobile / Offline iOS PWA |
| :---: | :---: |
| ![Quick Capture](docs/screenshots/quick-capture.png) | ![Mobile PWA](docs/screenshots/mobile-pwa.png) |

---

## Why Seshat? What Makes It Unique

Most PKM tools focus only on markdown files or static object pages. Seshat bridges **structured knowledge**, **quantified time-series**, and **real-world daily data** in one self-hosted, open-source app:

1. **Native Bitemporal Facts, Time-Series & Computed Formulas (`ƒx`):** Properties aren't just static fields — they are first-class append-only facts (`timeseries`, `cumulative`, `snapshot`, `event`, `fixed`) with `observed_at` + `recorded_at`, sparklines, interactive charts, and live formulas (e.g. automatic `🎂 Age`, `days_until_anniversary`, arithmetic).
2. **Privacy-First Dual-AI with Fail-Closed „Sensitive Data“ Isolation:** Mark sensitive objects or types (bank accounts, transfers, contracts, health records) with the built-in `🔒 Sensitive Data` property. Cloud LLMs and Cloud OCR are **strictly blocked** from reading them; a dedicated **local LLM (Ollama)** handles sensitive analysis with zero silent cloud fallback.
3. **All-in-One Homelab & Life Hub (Out of the Box):**
   - Bidirectional **Nextcloud CalDAV** (calendar events, `@`-tagged journal tasks & yearly birthdays)
   - Bidirectional **CardDAV Contact Sync** for both **Persons & Companies** (proper `X-ABShowAs:COMPANY` vCards synced straight to your phone via DAVx5)
   - **Immich** daily photo strip directly inside every daily journal (with lightbox & 1-click insert)
   - Built-in **Bank Statement Importer** (CSV & CAMT.052/053 XML), **Official WhatsApp Chat Importer** (`.zip`/`.txt`), plus **Anytype** & **Obsidian** vault importers
   - **Offline Tesseract OCR** (`deu+eng`) on images & PDF full-text indexing — completely local and private
4. **Dynamic Daily Journal as an Automatic Aggregator:** Configure your workspace metamodel (*Journal*, *Communication*, *Contact types*, *Journal tabs*) so daily journals automatically surface related objects by date as dedicated tabs with expandable live cards — no manual linking required.
5. **Lightweight Rust + SQLite Local-First Stack:** One fast native Tauri 2 app (Linux, Windows, macOS, Android) + one ~30 MB RAM Rust sync server + installable Web/iOS PWA. Zero vendor lock-in, AGPL-3.0 licensed, full ZIP/JSON/Markdown/CSV export anytime.

### At a Glance: How Seshat Compares

| Capability | Seshat | Obsidian | Anytype | Capacities / Tana |
| :--- | :---: | :---: | :---: | :---: |
| **Multi-type Objects & Multi-target Relations** | ✅ Native | 🧩 Via plugins | ✅ Native | ✅ Native |
| **Bitemporal Facts & Time-Series Charts** | ✅ Native | ❌ | ❌ | ❌ |
| **Live Computed Formulas (`ƒx`, e.g. Age)** | ✅ Native | 🧩 Dataview | ❌ | ⚠️ Limited |
| **Fail-Closed Dual-AI (`🔒 Sensitive` → Local Ollama)** | ✅ Native | 🧩 Plugins | ❌ | ❌ Cloud-only |
| **Nextcloud CalDAV + CardDAV (Persons & Companies)** | ✅ Native | ❌ | ❌ | ❌ |
| **Immich Daily Journal Photo Strip** | ✅ Native | ❌ | ❌ | ❌ |
| **Bank CSV/CAMT + WhatsApp + Offline Tesseract OCR** | ✅ Native | ❌ | ❌ | ❌ |
| **100% Open Source & Lightweight SQLite Self-Hosting** | ✅ AGPL-3.0 (~30 MB) | ❌ Proprietary | ⚠️ Heavy P2P | ❌ Closed Cloud |

---

## Key Features

- **Everything is a Connected Entity:** Unify objects, multi-type traits (e.g. *Person*, *Company*, *Dog*, *Project*), and typed properties/predicates with M:N defaults, custom icons, multi-target relations (`entity_ref`), and grouped incoming relations.
- **Bitemporal, Append-Only Facts & Computed `ƒx` Properties:** Every measurement or event stores `observed_at` and `recorded_at`, optional notes, and non-destructive soft-retraction — plus deterministic live formulas (`age`, `age_text`, `days_until_anniversary`, `days_since`, arithmetic) evaluated in object views, type tables, and AI tools.
- **Adaptive Property Views:** Automatically renders properties by temporal mode:
  - `timeseries` — interactive charts, trend deltas, and inline sparklines
  - `cumulative` — automatic daily totals (e.g. calories, food, water, focus minutes)
  - `snapshot` — latest state with full change history
  - `event` — chronological event log
  - `fixed` — static metadata & clickable URLs
- **2-Second Quick Capture (`Ctrl+K`):** Type `Luna weight 11.45 yesterday vet scale` or `Luna food 180` — Seshat parses entity, property, value, relative date (EN/DE), and note automatically and updates charts immediately.
- **Rich-Text Editor & Knowledge Graph:** TipTap block editor with drag-and-drop & touch multi-select, staged `Ctrl+A` / `Alt+Click` table cell selection, slash commands (`/checkbox`, `/foto`, `/datum`, `/uhrzeit`, `/link`), `[[wiki-links]]`, `@mentions` with instant create-and-link, inline live object embeds, offline image OCR, automatic backlinks, revision history, in-page find (`Ctrl+F`), and global search (`Ctrl+Shift+F`, with instant create-from-search).
- **Dynamic Daily Journal, Tasks & Homelab Sync:** Continuous **Journal Stream** with automatic date-linked tabs, **Immich** daily photo strip, and bidirectional **CalDAV** (tasks & yearly birthdays) + **CardDAV** (Persons & Companies) sync with Nextcloud/Radicale/Baïkal.
- **Dual-AI Assistant (Cloud + Local Ollama) & Local MCP Server:**
  - Optional in-app AI assistant supporting **Google Gemini, OpenAI, Anthropic Claude, and local Ollama** with structured DB & SQL-aggregation tools (`query_type_facts`), plus strict fail-closed isolation of `🔒 Sensitive Data` to your local model.
  - Zero-dependency local stdio **MCP server** (`tools/seshat-mcp/`) for external AI coding & desktop agents.
- **True Local-First, Importers & Zero Lock-In:** 100% offline SQLite storage, no account required, no telemetry. Full export anytime as **ZIP backup (with all original media/attachments)**, Workspace JSON, Markdown, or CSV — plus built-in importers for **Anytype**, **Obsidian**, **Bank CSV/CAMT.053**, and **WhatsApp (`.zip`/`.txt`)**.
- **Lightweight Multi-Device Sync:** Single Rust binary (`seshat-server`, ~20–50 MB RAM) serving HTTP op-log sync, resilient WebSockets with keepalive & wakeup recovery, and the installable Web/iOS PWA.
- **Bilingual & Ergonomic:** Built-in **English & German** UI (auto-detected + instant switcher) and **42 customizable keyboard shortcuts** (`Ctrl+,`).

---

## Quick Start

### Option 1: Try Locally (Desktop / Android, No Server Required)

1. Download the latest release for **Linux** (`.AppImage` / `.deb` / `.rpm`), **Windows** (`.msi` / `.exe`), **macOS** (Apple Silicon & Intel `.dmg`), or **Android** (`.apk`) from the [GitHub Releases](https://github.com/perankh27/seshat/releases) page.
2. Open Seshat and click **"Create local demo workspace"** to explore a sample setup (*Luna*, time-series weight chart, daily food totals, vet visits), or start with a blank workspace.

> **First-launch note (macOS & Windows):** Community releases are currently unsigned (no paid Apple/EV code-signing certificate).
> - **macOS (Gatekeeper):** After dragging `Seshat.app` into `/Applications`, run `xattr -cr /Applications/Seshat.app` in Terminal once (or allow it in *System Settings → Privacy & Security → Open Anyway*).
> - **Windows (SmartScreen):** Click **More info → Run anyway** on the first launch.

### Option 2: Self-Hosted Sync Server + Web UI / iPhone PWA (2 Minutes)

Requires only Docker (runs effortlessly on a Raspberry Pi, home server, or small VPS):

```bash
# 1. Clone the repository
git clone https://github.com/perankh27/seshat.git
cd seshat

# 2. Create configuration & generate a strong sync token
cp .env.example .env
sed -i "s|change-me-generate-with-openssl-rand-hex-32|$(openssl rand -hex 32)|" .env

# 3. Start seshat-server (Web UI + Sync API on port 8080)
docker compose up -d --build
```

> **Prebuilt Multi-Arch Images (`amd64` + `arm64`):** Once a release tag is published, you can also run `ghcr.io/perankh27/seshat-server:latest` directly without building locally.

Open `http://localhost:8080`, enter your `SESHAT_SYNC_TOKEN`, and connect Desktop/Android clients via **Sync Settings** (or add to your iPhone Home Screen in Safari as a standalone PWA).

See [docs/self-hosting.md](docs/self-hosting.md) for HTTPS reverse proxy configs (Caddy / Nginx), automated SQLite WAL-safe backups, environment variables, and PaaS deployment notes.

### Option 3: Build from Source

Prerequisites: **Rust** (`stable`), **Node.js 22**, and **pnpm** (on Linux desktop additionally WebKitGTK 4.1 development headers, e.g. Fedora: `sudo dnf install webkit2gtk4.1-devel librsvg2-devel libappindicator-gtk3-devel`).

```bash
pnpm install

# Run native Desktop app in development mode
pnpm tauri dev

# Build Desktop release binary
pnpm tauri build

# Run full test suite (Rust core, Sync server, Frontend build, MCP server)
cargo test -p seshat-core --lib
cargo test -p seshat-server
pnpm build
python3 -m unittest discover -s tools/seshat-mcp -v
```

---

## Ecosystem & Integrations

- **MCP Server for AI Agents:** [tools/seshat-mcp/README.md](tools/seshat-mcp/README.md) — pure Python 3 standard-library stdio MCP server (JSON-RPC 2.0) with read/search/write/fact tools.
- **Browser Archiver Extension (Chromium / Chrome / Vivaldi):** [browser-extension/seshat-archiver/README.md](browser-extension/seshat-archiver/README.md) — Manifest V3 extension to archive eBay & Etsy orders (including product photos and structured facts) directly into Seshat.
- **CalDAV Tasks & Birthdays:** Configure optional CalDAV credentials in `.env` or inside **Settings** to sync `@`-tagged journal checkboxes and yearly birthdays with Nextcloud or any standard CalDAV server.

---

## Project Structure

| Path | Description |
| --- | --- |
| `crates/seshat-core/` | Pure Rust core engine (SQLite schema, bitemporal queries, Quick-Capture parser, Anytype importer, full-text search, backlinks, attachments, export, op-log sync) |
| `crates/seshat-server/` | Lightweight Axum sync server (HTTP push/pull, live WebSocket, Web UI REST API, CalDAV & AI assistant proxy, static PWA hosting) |
| `src-tauri/` | Tauri 2 native shell for Linux, Windows, macOS, and Android + background sync client |
| `src/` | React + TypeScript + TipTap frontend (EN/DE i18n) |
| `tools/seshat-mcp/` | Local stdio MCP server for AI agents (zero third-party Python dependencies) |
| `browser-extension/` | Manifest V3 browser extension for archiving web orders |
| `deployment/` | Multi-stage `Dockerfile` and WAL-safe SQLite online backup script (`backup.sh` + systemd timer units) |

---

## License

Seshat is free and open-source software licensed under the **[GNU Affero General Public License v3.0 (AGPL-3.0-or-later)](LICENSE)**.
