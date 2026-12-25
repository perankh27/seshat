<p align="center">
  <img src="public/icon-192.png" alt="Seshat Logo" width="88" height="88" />
</p>

<h1 align="center">Seshat</h1>

<p align="center">
  <strong>Local-First Wissens-, Notiz- und bitemporaler Zeitreihen-Workspace</strong><br />
  <em>Wenn Obsidian auf eine persönliche Zeitreihen-Datenbank trifft — schnell, 100 % offline-fähig, ohne Cloud-Zwang.</em>
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/Lizenz-AGPL--3.0-blue.svg" alt="Lizenz: AGPL-3.0" /></a>
  <a href="https://github.com/perankh27/seshat/actions/workflows/ci.yml"><img src="https://github.com/perankh27/seshat/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="https://github.com/perankh27/seshat/releases"><img src="https://img.shields.io/github/v/release/perankh27/seshat?include_prereleases" alt="Aktuelles Release" /></a>
  <img src="https://img.shields.io/badge/Sprachen-DE%20%7C%20EN-success" alt="Zweisprachig DE / EN" />
</p>

<p align="center">
  <a href="README.md">English</a> · <strong>Deutsch</strong> · <a href="docs/QUICKSTART.md">Schnellstart-Anleitung</a> · <a href="docs/self-hosting.md">Self-Hosting (EN)</a>
</p>

---

**Schluss mit dem Hin-und-Her zwischen Notiz-App und Excel-Tabellen.** Seshat verbindet Rich-Text-Notizen, `[[Wiki-Links]]`, automatische Backlinks und ein durchgängiges Tagebuch mit erstklassigen **bitemporalen Messwerten & Zeitreihen-Charts** — lokal gespeichert in einer offenen SQLite-Datenbank.

Nutze Seshat komplett offline auf **Desktop (Linux, Windows, macOS)** und **Android**, oder verbinde alle Geräte über den winzigen selbstgehosteten **Rust-Sync-Server (~30 MB RAM)** inkl. **Web-UI / installierbarer iPhone-PWA**.

### Screenshots

![Seshat Desktop Workspace](docs/screenshots/desktop-workspace.png)

| Zeitreihen & Verlauf | Quick-Capture (`Strg+K`) | Mobil / iPhone-PWA |
| :---: | :---: | :---: |
| ![Zeitreihen-Chart](docs/screenshots/timeseries-chart.png) | ![Quick-Capture](docs/screenshots/quick-capture.png) | ![Mobile PWA](docs/screenshots/mobile-pwa.png) |

---

## Highlights & Funktionen

- **Alles ist eine vernetzte Entity:** Objekte, Mehrfach-Typen/Traits (z. B. *Hund*, *Projekt*, *Gerät*) und typisierte Eigenschaften/Prädikate mit M:N-Standardzuordnungen, eigenen Icons und echten Objekt-Verknüpfungen (`entity_ref`).
- **Bitemporale, Append-Only Facts:** Jeder Messwert speichert sowohl Beobachtungszeitpunkt (`observed_at`) als auch Erfassungszeitpunkt (`recorded_at`), optionale Notiz und verlustfreies Zurückziehen (Soft-Retract) — ideal zum Rückdatieren und Korrigieren ohne Datenverlust.
- **Adaptive Darstellung je Eigenschaft:**
  - `timeseries` — interaktive Charts, Trend-Deltas und Inline-Sparklines
  - `cumulative` — automatische Tagessummen (z. B. Futtermenge, Wasser, Fokuszeit)
  - `snapshot` — aktueller Zustand mit Änderungshistorie
  - `event` — chronologisches Ereignisprotokoll
  - `fixed` — feste Metadaten & klickbare URLs
- **Schnellerfassung in 2 Sekunden (`Strg+K`):** Einfach `Luna gewicht 11,45 gestern Tierarzt-Waage` oder `Luna futter 180` eintippen — Seshat erkennt Objekt, Eigenschaft, Zahl, Datum (DE/EN) und Notiz automatisch und aktualisiert den Graphen sofort.
- **Rich-Text-Editor & Wissensgraph:** TipTap-Block-Editor mit Drag-&-Drop, Slash-Menü (`/checkbox`, `/foto`, `/datum`, `/uhrzeit`, `/link`), `[[Wiki-Links]]`, `@`-Erwähnungen (inkl. Direkt-Anlegen), Inline-Fotos, automatischen Backlinks, Seitensuche (`Strg+F`) und globaler Volltextsuche (`Strg+Umschalt+F`).
- **Durchgängiger Journal-Stream & Aufgaben:** Editierbarer **Journal-Stream** (Heute, Morgen, Datums-Wähler, Woche/Monat/Jahr) sowie eigene **Aufgaben**-Ansicht mit optionalem bidirektionalem **CalDAV-Sync** (Nextcloud, Radicale, Baïkal u. a.) für Aufgaben und jährliche Geburtstage.
- **Integrierter KI-Assistent & lokaler MCP-Server:**
  - Optionaler In-App-Assistent für **Google Gemini, OpenAI, Anthropic Claude oder lokales Ollama** mit direktem Zugriff auf Suche, Notizen und Fact-Protokollierung.
  - Abhängigkeitsfreier lokaler stdio-**MCP-Server** (`tools/seshat-mcp/`) für externe AI-Agenten.
- **100 % Local-First & kein Lock-in:** Funktioniert komplett offline auf SQLite — ohne Konto, ohne Tracking. Export jederzeit als **ZIP-Vollbackup (inkl. aller Original-Anhänge)**, JSON, Markdown oder CSV — plus eingebauter **Anytype-v1-Importer**.
- **Sparsamer Multi-Device-Sync:** Ein einzelnes Rust-Binary (`seshat-server`, ~20–50 MB RAM) für HTTP-Op-Log-Sync, Live-WebSocket und die Web-UI/iPhone-PWA.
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
