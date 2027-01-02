<p align="center">
  <img src="public/icon-192.png" alt="Seshat Logo" width="88" height="88" />
</p>

<h1 align="center">Seshat</h1>

<p align="center">
  <strong>Local-First Wissens-, Zeitreihen- &amp; selbstgehosteter Personal-Life-Hub</strong><br />
  <em>Objekte, Notizen, bitemporale Zeitreihen, Dual-KI-Datenschutz und Homelab-Integrationen (Nextcloud, Immich, Bankdaten, OCR) in einem winzigen Rust- + SQLite-Stack.</em>
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/Lizenz-AGPL--3.0-blue.svg" alt="Lizenz: AGPL-3.0" /></a>
  <a href="https://github.com/perankh27/seshat/actions/workflows/ci.yml"><img src="https://github.com/perankh27/seshat/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="https://github.com/perankh27/seshat/releases"><img src="https://img.shields.io/github/v/release/perankh27/seshat?include_prereleases" alt="Aktuelles Release" /></a>
  <img src="https://img.shields.io/badge/Sprachen-DE%20%7C%20EN-success" alt="Zweisprachig DE / EN" />
</p>

<p align="center">
  <a href="README.md">English</a> · <strong>Deutsch</strong> · <a href="docs/USER_GUIDE.de.md">Benutzerhandbuch (DE)</a> · <a href="docs/USER_GUIDE.md">User Guide (EN)</a> · <a href="docs/QUICKSTART.md">Schnellstart</a> · <a href="docs/self-hosting.md">Self-Hosting (EN)</a>
</p>

---

**Schluss mit dem Hin-und-Her zwischen Notiz-App, Excel-Tabellen und isolierten Datensilos.** Seshat verbindet typisierte Objekte, Rich-Text-Notizen, `[[Wiki-Links]]` und ein dynamisches Tagebuch mit **bitemporalen Zeitreihen, berechneten `ƒx`-Formeln, strikter Dual-KI-Datenschutz-Trennung und nativen Homelab-Integrationen** — alles in einer einzigen offenen SQLite-Datenbank.

Nutze Seshat komplett offline auf **Desktop (Linux, Windows, macOS)** und **Android**, oder verbinde alle Geräte über den winzigen selbstgehosteten **Rust-Sync-Server (~30 MB RAM)** inkl. **Web-UI / installierbarer iPhone-PWA**.

### Screenshots

![Seshat Desktop Workspace](docs/screenshots/desktop-workspace.png)

| Zähler-Delta (`Δ`) & Zeitreihen-Charts | Lokaler Wissensgraph (Dark Mode) |
| :---: | :---: |
| ![Zähler-Delta & Zeitreihen-Chart](docs/screenshots/timeseries-chart.png) | ![Lokaler Wissensgraph (Dark Mode)](docs/screenshots/knowledge-graph.png) |

| Interaktives ERD-Schema | Typ-Kanban & Gespeicherte Ansichten |
| :---: | :---: |
| ![Interaktives ERD-Schema](docs/screenshots/erd-schema.png) | ![Kanban-Board](docs/screenshots/kanban-board.png) |

| Quick-Capture (`Strg+K`) | Mobil / Offline-iPhone-PWA |
| :---: | :---: |
| ![Quick-Capture](docs/screenshots/quick-capture.png) | ![Mobile PWA](docs/screenshots/mobile-pwa.png) |

---

## Warum Seshat? Was Seshat einzigartig macht

Die meisten PKM-Tools bleiben reine Markdown-Sammlungen oder statische Notiz-Datenbanken. Seshat verbindet **strukturiertes Wissen**, **echte Zeitreihen** und **reale Alltags- & Homelab-Daten** in einer einzigen Open-Source-App:

1. **Bitemporale Fakten, Zeitreihen & Live-Formeln (`ƒx`) als First-Class-Bürger:** Eigenschaften sind nicht nur statische Felder, sondern echte Append-Only-Zeitreihen (`timeseries`, `cumulative`, `snapshot`, `event`, `fixed`) mit Beobachtungs- & Erfassungszeit, Sparklines, interaktiven Charts und dynamischen Formeln (z. B. automatisches `🎂 Alter`, `days_until_anniversary`, Rechenausdrücke).
2. **Privatsphäre-Architektur mit Dual-KI („🔒 Sensible Daten“ fail-closed):** Einzelne Objekte oder ganze Typen (Bankkonten, Überweisungen, Verträge, Gesundheit) sind systemseitig als *sensibel* markierbar. Cloud-KI und Cloud-OCR bleiben **strikt ausgesperrt**; ein eigenes **lokales LLM (Ollama)** übernimmt Auswertungen — garantiert ohne stillen Cloud-Fallback.
3. **Echter Homelab- & Alltags-Hub (Out of the Box):**
   - Bidirektionales **Nextcloud CalDAV** (Kalender, `@`-verknüpfte Journal-Aufgaben & jährliche Geburtstage)
   - Bidirektionaler **CardDAV-Kontakt-Sync** für **Personen & Firmen** (echte `X-ABShowAs:COMPANY`-vCards bis aufs Smartphone via DAVx5)
   - **Immich**-Tagesfotos als kompakte Fotoleiste direkt in jedem Tagesjournal (inkl. Lightbox & 1-Klick-Einfügen)
   - Eingebaute Importer für **Bankdaten (CSV & CAMT.052/053 XML)**, **offizielle WhatsApp-Exporte (`.zip`/`.txt`)**, **Anytype** und **Obsidian**
   - **Offline-Tesseract-OCR** (`deu+eng`) auf Bildern & PDF-Volltextindex — komplett lokal und privat
4. **Dynamisches Tagesjournal als automatischer Aggregator:** Über das konfigurierbare Metamodell (*Journal*, *Kommunikation*, *Kontakt-Typen*, *Journal-Tabs*) bündelt jedes Tagesjournal automatisch alle zugehörigen Tages-Objekte als eigene Tabs mit aufklappbaren Live-Karten — ganz ohne manuelles Verlinken.
5. **Schlanker Local-First-Stack (Rust + SQLite + Tauri + PWA):** Eine schnelle native App (Linux, Windows, macOS, Android) + ein ~30 MB RAM Rust-Sync-Server + Web-/iOS-PWA. 100 % Open Source (AGPL-3.0), kein Konto, kein Tracking, voller Export (ZIP/JSON/Markdown/CSV).

### Auf einen Blick: Vergleich mit bekannten Tools

| Funktion | Seshat | Obsidian | Anytype | Capacities / Tana |
| :--- | :---: | :---: | :---: | :---: |
| **Multi-Typ-Objekte & Multi-Ziel-Relationen** | ✅ Nativ | 🧩 Über Plugins | ✅ Nativ | ✅ Nativ |
| **Bitemporale Facts & Zeitreihen-Charts** | ✅ Nativ | ❌ | ❌ | ❌ |
| **Live-Formeln (`ƒx`, z. B. Alter)** | ✅ Nativ | 🧩 Dataview | ❌ | ⚠️ Eingeschränkt |
| **Dual-KI fail-closed (`🔒 Sensibel` → lokales Ollama)** | ✅ Nativ | 🧩 Plugins | ❌ | ❌ Cloud-only |
| **Nextcloud CalDAV + CardDAV (Personen & Firmen)** | ✅ Nativ | ❌ | ❌ | ❌ |
| **Immich-Tagesfotos direkt im Journal** | ✅ Nativ | ❌ | ❌ | ❌ |
| **Bank-CSV/CAMT + WhatsApp + Offline-Tesseract-OCR** | ✅ Nativ | ❌ | ❌ | ❌ |
| **100 % Open Source & schlankes SQLite-Self-Hosting** | ✅ AGPL-3.0 (~30 MB) | ❌ Proprietär | ⚠️ Schweres P2P | ❌ Closed Cloud |

---

## Highlights & Funktionen

- **Alles ist eine vernetzte Entity:** Objekte, Mehrfach-Typen/Traits (z. B. *Person*, *Firma*, *Hund*, *Projekt*) und typisierte Eigenschaften/Prädikate mit M:N-Standardzuordnungen, konfigurierbaren Typ-Rollen, eigenen Icons, Mehrziel-Relationen (`entity_ref`) und gruppierten Rück-Relationen.
- **Bitemporale, Append-Only Facts & berechnete `ƒx`-Eigenschaften:** Jeder Messwert speichert Beobachtungszeit (`observed_at`), Erfassungszeit (`recorded_at`), Notiz und Soft-Retract — ergänzt durch sichere Live-Formeln (`age`, `age_text`, `days_until_anniversary`, `days_since`, Arithmetik) in Objektansicht, Typ-Datenbank und KI-Assistent.
- **Adaptive Darstellung je Eigenschaft:**
  - `timeseries` — interaktive Charts, Trend-Deltas und Inline-Sparklines
  - `cumulative` — automatische Tagessummen (z. B. Futtermenge, Wasser, Fokuszeit)
  - `snapshot` — aktueller Zustand mit Änderungshistorie
  - `event` — chronologisches Ereignisprotokoll
  - `fixed` — feste Metadaten & klickbare URLs
- **Schnellerfassung in 2 Sekunden (`Strg+K`):** Einfach `Luna gewicht 11,45 gestern Tierarzt-Waage` oder `Luna futter 180` eintippen — Seshat erkennt Objekt, Eigenschaft, Zahl, Datum (DE/EN) und Notiz automatisch und aktualisiert den Graphen sofort.
- **Rich-Text-Editor & Wissensgraph:** TipTap-Block-Editor mit Drag-&-Drop & Touch-Mehrfachauswahl, gestuftem `Strg+A` / `Alt+Klick` für Tabellenzellen, Slash-Menü (`/checkbox`, `/foto`, `/datum`, `/uhrzeit`, `/link`), `[[Wiki-Links]]`, `@`-Erwähnungen (inkl. Direkt-Anlegen), Live-Embeds, Offline-Bild-OCR, Revisionshistorie, Seitensuche (`Strg+F`) und globaler Volltextsuche (`Strg+Umschalt+F`, inkl. Direkt-Anlegen bei fehlendem Treffer).
- **Dynamisches Tagesjournal, Aufgaben & Homelab-Sync:** Durchgängiger **Journal-Stream** mit automatischen Tages-Tabs, **Immich**-Fotoleiste sowie bidirektionalem **CalDAV-Sync** (Aufgaben & Geburtstage) und **CardDAV-Sync** (Personen & Firmen) mit Nextcloud, Radicale oder Baïkal.
- **Dual-KI-Assistent (Cloud + lokales Ollama) & lokaler MCP-Server:**
  - Optionaler In-App-Assistent für **Google Gemini, OpenAI, Anthropic Claude oder lokales Ollama** mit strukturierten DB- & SQL-Auswertungstools (`query_type_facts`) und strikter Isolation sensibler Daten auf das lokale Modell.
  - Abhängigkeitsfreier lokaler stdio-**MCP-Server** (`tools/seshat-mcp/`) für externe AI-Agenten.
- **100 % Local-First, Importer & kein Lock-in:** Funktioniert komplett offline auf SQLite — ohne Konto, ohne Tracking. Export jederzeit als **ZIP-Vollbackup (inkl. aller Original-Anhänge)**, JSON, Markdown oder CSV — plus eingebaute Importer für **Anytype**, **Obsidian**, **Bankdaten (CSV/CAMT.053)** und **WhatsApp (`.zip`/`.txt`)**.
- **Sparsamer Multi-Device-Sync:** Ein einzelnes Rust-Binary (`seshat-server`, ~20–50 MB RAM) für HTTP-Op-Log-Sync, robusten Live-WebSocket inkl. Standby-Recovery und die Web-UI/iPhone-PWA.
- **Zweisprachig & Tastatur-freundlich:** **Deutsch & Englisch** direkt eingebaut sowie **42 frei konfigurierbare Tastenkürzel** (`Strg+,`).

---

## Schnellstart

Eine ausführliche deutsche Schritt-für-Schritt-Anleitung findest du in **[docs/QUICKSTART.md](docs/QUICKSTART.md)**.

### 1. Lokal ausprobieren (Desktop / Android, ohne Server)
1. Aktuelles Release für **Linux** (`.AppImage` / `.deb` / `.rpm`), **Windows** (`.msi` / `.exe`), **macOS** (Apple Silicon & Intel `.dmg`) oder **Android** (`.apk`) unter [GitHub Releases](https://github.com/perankh27/seshat/releases) herunterladen.
2. Seshat öffnen und **„Demo-Beispieldaten lokal anlegen“** klicken (legt das Beispiel-Setup rund um *Luna* mit Gewichts-Zeitreihe, Futtermenge & Terminen an) oder direkt leer starten.

> **Hinweis beim ersten Start (macOS & Windows):** Die Community-Builds sind aktuell nicht kostenpflichtig code-signiert/notarisiert.
> - **macOS (Gatekeeper):** Nach dem Kopieren von `Seshat.app` in `/Applications` einmalig `xattr -cr /Applications/Seshat.app` im Terminal ausführen (oder unter *Systemeinstellungen → Datenschutz & Sicherheit → Dennoch öffnen* freigeben).
> - **Windows (SmartScreen):** Beim ersten Start auf **Weitere Informationen → Trotzdem ausführen** klicken.

### 2. Eigener Sync-Server + Web-UI / iPhone-PWA (2 Minuten via Docker)
```bash
git clone https://github.com/perankh27/seshat.git
cd seshat

cp .env.example .env
sed -i "s|change-me-generate-with-openssl-rand-hex-32|$(openssl rand -hex 32)|" .env

docker compose up -d --build
```
Danach `http://localhost:8080` öffnen und mit deinem `SESHAT_SYNC_TOKEN` anmelden (auf dem iPhone in Safari: *Teilen → Zum Home-Bildschirm*). Vorgebaute Multi-Arch-Images (`amd64` + `arm64`) erscheinen ab dem ersten Release-Tag zusätzlich unter `ghcr.io/perankh27/seshat-server:latest`.

Details zu HTTPS-Reverse-Proxy (Caddy/Nginx), Backups und Umgebungsvariablen stehen in [docs/self-hosting.md](docs/self-hosting.md).

### 3. Selbst bauen & testen
```bash
# Linux (Fedora) Systemabhängigkeiten:
# sudo dnf install webkit2gtk4.1-devel librsvg2-devel libappindicator-gtk3-devel

pnpm install
pnpm tauri dev

# Tests & Build:
cargo test -p seshat-core --lib
cargo test -p seshat-server
pnpm build
python3 -m unittest discover -s tools/seshat-mcp -v
```

---

## Ökosystem & Erweiterungen

- **MCP-Server für AI-Agenten:** [tools/seshat-mcp/README.md](tools/seshat-mcp/README.md)
- **Browser-Extension (`seshat-archiver`):** [browser-extension/seshat-archiver/README.md](browser-extension/seshat-archiver/README.md)
- **Lokales Linux-Installationsskript:** `scripts/install-desktop.sh` (`~/.local/bin/seshat` + `.desktop`-Starter & Icons)

---

## Lizenz

Seshat ist freie Open-Source-Software unter der **[GNU Affero General Public License v3.0 (AGPL-3.0-or-later)](LICENSE)**.
