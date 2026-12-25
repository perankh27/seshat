<p align="center">
  <img src="public/icon-192.png" alt="Seshat Logo" width="88" height="88" />
</p>

<h1 align="center">Seshat</h1>

<p align="center">
  <strong>Local-First Knowledge, Notes &amp; Bitemporal Time-Series Workspace</strong><br />
  <em>When Obsidian meets a personal time-series database — fast, 100% offline-capable, zero cloud lock-in.</em>
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-AGPL--3.0-blue.svg" alt="License: AGPL-3.0" /></a>
  <a href="https://github.com/perankh27/seshat/actions/workflows/ci.yml"><img src="https://github.com/perankh27/seshat/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="https://github.com/perankh27/seshat/releases"><img src="https://img.shields.io/github/v/release/perankh27/seshat?include_prereleases" alt="Latest Release" /></a>
  <img src="https://img.shields.io/badge/Languages-EN%20%7C%20DE-success" alt="Bilingual EN / DE" />
</p>

<p align="center">
  <strong>English</strong> · <a href="README.de.md">Deutsch</a> · <a href="docs/self-hosting.md">Self-Hosting Guide</a> · <a href="docs/QUICKSTART.md">Schnellstart (DE)</a>
</p>

---

**Stop juggling note apps and spreadsheets.** Seshat combines rich-text notes, `[[wiki-links]]`, automatic backlinks, and a continuous daily journal with first-class **bitemporal facts & time-series charts** — all stored locally in a single open SQLite database.

Run it purely offline on **Desktop (Linux, Windows, macOS)** and **Android**, or pair it with the tiny self-hosted **Rust sync server (~30 MB RAM)** for instant WebSocket sync and an installable **Web UI / iOS PWA**.

### Screenshots

![Seshat Desktop Workspace](docs/screenshots/desktop-workspace.png)

| Time-Series & Bitemporal History | Quick Capture (`Ctrl+K`) | Mobile / iOS PWA |
| :---: | :---: | :---: |
| ![Time-Series Chart](docs/screenshots/timeseries-chart.png) | ![Quick Capture](docs/screenshots/quick-capture.png) | ![Mobile PWA](docs/screenshots/mobile-pwa.png) |

---

## Key Features

- **Everything is a Connected Entity:** Unify objects, multi-type traits (e.g. *Dog*, *Project*, *Device*), and typed properties/predicates with M:N defaults, custom icons, and typed entity relations (`entity_ref`).
- **Bitemporal, Append-Only Facts:** Every measurement or event stores both `observed_at` and `recorded_at`, optional notes, and non-destructive soft-retraction — backdate or correct values anytime without losing history.
- **Adaptive Property Views:** Automatically renders properties by temporal mode:
  - `timeseries` — interactive charts, trend deltas, and inline sparklines
  - `cumulative` — automatic daily totals (e.g. calories, food, water, focus minutes)
  - `snapshot` — latest state with full change history
  - `event` — chronological event log
  - `fixed` — static metadata & clickable URLs
- **2-Second Quick Capture (`Ctrl+K`):** Type `Luna weight 11.45 yesterday vet scale` or `Luna food 180` — Seshat parses entity, property, value, relative date (EN/DE), and note automatically and updates charts immediately.
- **Rich-Text Editor & Knowledge Graph:** TipTap block editor with drag-and-drop reordering, slash commands (`/checkbox`, `/foto`, `/datum`, `/uhrzeit`, `/link`), `[[wiki-links]]`, `@mentions` with instant create-and-link, inline photos, automatic backlinks, in-page find (`Ctrl+F`), and global full-text search (`Ctrl+Shift+F`) across objects, facts, and attachments.
- **Continuous Journal Stream & Tasks:** Editable **Journal Stream** (Today, Tomorrow, Date picker, Week / Month / Year views) plus a dedicated **Tasks** view with optional bidirectional **CalDAV** sync (Nextcloud, Radicale, Baïkal, etc.) for tasks and yearly birthdays.
- **Built-In AI Assistant & Local MCP Server:**
  - Optional in-app AI assistant supporting **Google Gemini, OpenAI, Anthropic Claude, and local Ollama** with structured tool access to search, read, append notes, and record facts.
  - Zero-dependency local stdio **MCP server** (`tools/seshat-mcp/`) for external AI coding & desktop agents.
- **True Local-First & Zero Lock-In:** 100% offline SQLite storage, no account required, no telemetry. Full export anytime as **ZIP backup (with all original media/attachments)**, Workspace JSON, Markdown, or CSV — plus a built-in **Anytype v1 JSON importer**.
- **Lightweight Multi-Device Sync:** Single Rust binary (`seshat-server`, ~20–50 MB RAM) serving HTTP op-log sync, live WebSockets, and the installable Web/iOS PWA.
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
