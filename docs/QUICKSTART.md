# Seshat ausprobieren — Schnellstart-Anleitung

Willkommen bei **Seshat**!  
Seshat ist dein **local-first** Wissens-, Notiz-, Tagebuch- und Zeitreihen-Workspace. Alle deine Daten gehören dir (gespeichert in einer lokalen SQLite-Datenbank) — optional mit eigenem Live-Sync-Server für Desktop, Android und iPhone-PWA.

Du hast **3 einfache Wege**, Seshat auszuprobieren — je nachdem, wie du starten möchtest:

---

## Option 1: Sofort lokal ausprobieren (ohne Server, 1 Minute)

Ideal zum unverbindlichen Testen auf dem eigenen Rechner oder Android-Smartphone.

1. **App herunterladen** *(von der GitHub-Releases-Seite)*:
   - **Linux:** `.AppImage` oder `.deb` herunterladen & starten
   - **Windows / macOS:** Installer herunterladen & starten
   - **Android:** `.apk` herunterladen & installieren
2. **Seshat öffnen** → Beim ersten Start ist dein Workspace noch leer.
3. Klicke auf **„Demo-Beispieldaten lokal anlegen“**:
   - Seshat legt ein kleines Beispiel-Setup an (Objekt **🐕 Luna**, Typ **Hund**, **Tierarztpraxis Dr. Weber**, **Futterplan** inkl. Gewichts-Zeitreihe, Tages-Futtermenge und Termin-Ereignis).
   - Oder klicke auf **„+ Neues Objekt“**, um direkt komplett leer zu starten.

> Alle Daten bleiben zu 100 % lokal auf deinem Gerät. Du brauchst kein Konto, keine E-Mail und keine Cloud.

---

## Option 2: Eigener Sync-Server + Web-UI/PWA per Docker (2 Minuten)

Wenn du Seshat gleichzeitig auf **Desktop, Smartphone (Android/iPhone) und im Browser** synchron nutzen möchtest. Benötigt nur Docker (läuft problemlos auf einem Raspberry Pi, Mini-PC oder einem 4-€-VPS mit ~30 MB RAM).

```bash
# 1. Repository klonen
git clone https://github.com/perankh27/seshat.git
cd seshat

# 2. Konfigurationsdatei anlegen & sicheren Sync-Token erzeugen
cp .env.example .env
sed -i "s|change-me-generate-with-openssl-rand-hex-32|$(openssl rand -hex 32)|" .env

# 3. Server + Web-UI starten
docker compose up -d
```

Danach:
1. Öffne **`http://localhost:8080`** im Browser (oder deine HTTPS-Domain hinter Caddy/Nginx).
2. Gib deinen `SESHAT_SYNC_TOKEN` aus der `.env`-Datei ein → fertig!
3. **Auf dem iPhone:** In Safari öffnen → *Teilen* → **„Zum Home-Bildschirm“** (läuft als eigenständige PWA).
4. **Desktop / Android verbinden:** In der App auf **Sync** klicken → Server-URL & `SESHAT_SYNC_TOKEN` eintragen → ab sofort synchronisieren alle Geräte live per WebSocket (auch offline-fähig).

> Mehr Details zu HTTPS-Reverse-Proxy (Caddy/Nginx), Backups und optionalem Nextcloud-Kalender-Sync stehen in [docs/self-hosting.md](self-hosting.md).

---

## Option 3: 1-Click Cloud ohne eigenen Server *(sobald auf PikaPods gelistet)*

Für alle, die keinen eigenen Server pflegen möchten, aber trotzdem ihre **eigene, private Instanz** wollen:

1. Auf den **„Run on PikaPods“**-Button im Repository klicken.
2. Eigene Seshat-Instanz in ~60 Sekunden starten (ab ca. 1,50–2,50 $/Monat direkt bei PikaPods — inkl. HTTPS, automatischer Updates & Backups; ein kleiner Anteil unterstützt automatisch die Weiterentwicklung von Seshat).
3. In den Pod-Einstellungen dein `SESHAT_SYNC_TOKEN` ablesen und im Browser / in der App anmelden.

---

## Erste Schritte in Seshat (in 60 Sekunden)

1. **Schnellerfassung (`Strg+K`):**  
   Tippe z. B. `Luna gewicht 11,45 gestern Tierarzt-Waage` oder `Luna futter 180` → Seshat erkennt Objekt, Eigenschaft, Zahl, Datum und Notiz automatisch und aktualisiert den Graphen sofort.
2. **Notizen & Verknüpfungen:**  
   Schreibe in jeder Notiz `[[` oder `@`, um andere Objekte zu verknüpfen (Backlinks entstehen automatisch), oder nutze `/` für Checkboxen (`/checkbox`), Fotos (`/foto`), Datum (`/datum`) und Links.
3. **Tages-Journal:**  
   Klicke links auf **Heute** oder **Morgen**, um tägliche Notizen, Aufgaben und Ereignisse festzuhalten.
4. **Globale Suche (`Strg+Umschalt+F`):**  
   Durchsucht sofort alle Objekte, Notizen, Messwerte und Dateianhänge — auf Wunsch direkt nach Typ gefiltert.
5. **Deine Daten gehören dir:**  
   Jederzeit exportierbar als **Workspace-ZIP/JSON**, **Markdown** oder **CSV** — und wenn du aus **Anytype** kommst, gibt es einen eingebauten Anytype-Importer.

---

## Selbst aus dem Quellcode bauen (für Entwickler)

Voraussetzungen: Rust (aktuelles `stable`), Node.js 22 + `pnpm` (für Linux-Desktop zusätzlich `webkit2gtk4.1-devel`).

```bash
pnpm install

# Desktop-App im Entwicklungsmodus starten:
pnpm tauri dev

# Tests ausführen:
cargo test -p seshat-core --lib
cargo test -p seshat-server
pnpm build
```
