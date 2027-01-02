# Changelog

Alle wesentlichen Änderungen an **Seshat** werden in dieser Datei dokumentiert.

Das Format orientiert sich an [Keep a Changelog](https://keepachangelog.com/de/1.1.0/) und [Semantic Versioning](https://semver.org/).

## [0.8.0] - 2027-01-02

### Hinzugefügt
- **8 neue Eigenschaftstypen (`time`, `datetime`, `url`, `email`, `phone`, `rating`, `select`, `multi_select`):** Vollständig über Core, SQLite, Sync, Importer, MCP und UI unterstützt – inkl. farbiger Select-/Multi-Select-Optionen mit Presets (*Status / Priorität / Kanal*), Sternbewertungen, klickbaren Links/Mail/Telefon und automatischer Kanban-Spaltensortierung.
- **Chart- & Zeitreihen-Upgrade (Zähler-Delta, Zoom, Balken & Vergleich):** Im Zeitreihen-Dialog lässt sich jetzt zwischen *Linie*, *Balken* und *Δ Zähler* (Verbrauch pro Abschnitt, Ø/Tag & Jahreshochrechnung, z. B. für Strom/Gas/Wasser) umschalten, der Zeitraum zoomen (`30T` / `90T` / `1J` / `Alle`) und eine zweite Messreihe normalisiert darüberlegen.
- **Tabellen-Summenzeile, `/query`-Live-Block & synchronisierte Ansichten:** Typ-Datenbanken zeigen jetzt eine klickbare Fußzeile (`Σ Summe` / `Ø Schnitt` / `Min` / `Max` / `# Anzahl`) über alle gefilterten Zeilen; der neue `/query`-Slash-Command bettet gefilterte Live-Datenbanktabellen direkt in Notizen ein; gespeicherte Filter-/Sortier-Ansichten synchronisieren geräteübergreifend und lassen sich in der Sidebar anpinnen.
- **30-Tage-Papierkorb & 1-Klick-ZIP-Backup-Wiederherstellung:** Gelöschte Objekte landen zuerst im synchronisierten 30-Tage-Papierkorb mit 1-Klick-Wiederherstellung und automatischem Ablauf; exportierte Seshat-ZIP-Vollbackups (inkl. aller Bilder & PDFs) lassen sich mit Vorschau idempotent wiederherstellen oder zusammenführen.
- **Manueller Theme-Umschalter, Druck-/PDF-Ansicht & Inline-PDF-Vorschau:** Expliziter Umschalter `Hell / Dunkel / System` in Menüleiste und Mobilmenü, sauberes `@media print`-Stylesheet (*Drucken / als PDF speichern*) sowie eingebettete Inline-PDF-Vorschau im Anhänge-Tab.
- **Wiederkehrende Aufgaben, Erinnerungen & lokaler Wissensgraph:** Journal-Aufgaben unterstützen Wiederholungen (`↻ täglich`, `↻ wöchentlich`, `↻ alle 14 Tage`, `↻ monatlich`, `↻ jährlich`) mit automatischer Termin-Neuanlage beim Abhaken inkl. Undo; optionale tägliche Benachrichtigungen für fällige Aufgaben & Geburtstage; interaktiver lokaler 1-/2-Hop-Wissensgraph im Tab *Verknüpfungen*.
- **Home-Assistant / Webhook Fact-Ingest, iOS-PWA-Offline-Modus & Multi-Workspace-Server:** Neue Webhook-Endpunkte `POST /api/v1/ingest/fact` und `/api/v1/ingest/facts` mit fertigen Home-Assistant-YAML- & `curl`-Vorlagen in den Einstellungen; sicherer PWA-Service-Worker (`sw.js`) + IndexedDB-Read-Cache & persistente Offline-Schreibwarteschlange mit Auto-Sync; Multi-Workspace-Server (`SESHAT_WORKSPACES` / `workspaces.json`) mit isolierten SQLite-DBs pro Token und Workspace-Profil-Switcher beim Login.
- **Home-Screen-Fenster pro Objekt, kopierbare `@`-Objekt-Links & Remote-Console:** Jedes Objekt lässt sich direkt als eigenes Home-Screen-App-Fenster anlegen (`/shortcut`) und als klickbarer Link kopieren, der beim Einfügen in Notizen automatisch zum `@`-Verweis wird; zusätzlich ist die Remote-Console (SSH / tmux / Wake-on-LAN) integriert.

### Verbessert & Behoben
- **Block-Copy/Cut/Paste & Sticky-Formatierungsleiste:** Beim Kopieren/Ausschneiden von Blöcken bleiben `<br>`-Zeilenumbrüche, Absätze und die komplette TipTap-Struktur beim Einfügen (`Strg+V` / mobil) in anderen Objekten vollständig erhalten (`text/html` + `text/plain` + Rich-Buffer); die erste Formatierungszeile klebt beim Scrollen exakt unterhalb der einzeiligen Kopfleiste; iPhone-Mehrfachauswahl blendet Tastatur und überflüssige Leisten sauber aus.

## [0.7.0] - 2027-01-01

### Hinzugefügt
- **Selektiver Browser-Verlauf-Import (`seshat-archiver` v1.3.0 & Server):** Neuer 3. Tab **„🕒 Verlauf“** in der Browser-Extension mit optionaler `history`-Berechtigung, Zeitraum-/Domain-Filter, Tracking-Parameter-Bereinigung, Duplikat-Erkennung und drei Import-Modi (*Tages-Journal*, *Webclip-Metadaten*, *Vollständige Webclips*) über `POST /api/v1/web/import/history/preview` und `POST /api/v1/web/import/history`.
- **Aufgaben-Priorisierung mit `!` & Nextcloud CalDAV `PRIORITY`:** Ein eigenständiges `!` am Anfang oder Ende einer Journal-Checkbox (`! Aufgabe` / `Aufgabe !`) wird auf RFC-5545 `PRIORITY:1` in Nextcloud Tasks gemappt (ohne `!` im Nextcloud-`SUMMARY` und ohne Duplikate beim nachträglichen Priorisieren) und im Tab **„☑ Offen“** nach oben sortiert sowie mit rotem `!`-Badge hervorgehoben.
- **UI-Ergonomie-Paket (Desktop & Mobil):** Einheitlicher kompakter 1-zeiliger Sticky-Header mit dynamischem „Mehr“-Overflow für alle Objekte und das Tagesjournal, durchsuchbare Picker & `#typ`-Suche, Inline-Objekterstellung mit Zieltyp-Auswahl direkt aus dem EntityPicker, Sticky-Filter, Split-View-Fokus sowie iOS-/Touch-Feinschliff.
- **Kommunikation & Übersetzung:** Schlanker Quick-Create-Dialog (Richtung & Kontakt) mit Auto-Expand & Fokus, Gruppierung im Journal-Tab *Kommunikation* nach Kontakt (`von`/`an` als Split auf Desktop bzw. Tabs mobil) sowie zweisprachiger Übersetzungs-Tab.
- **Eigenschaften, Formeln & MCP:** Option `hide_when_empty` pro Eigenschaft (inkl. Sync), `coalesce()`-Formelfunktion mit Stored-Fact-Fallback und automatischer Abhängigkeits-Erkennung sowie neue MCP-Tools (`create_type`, `create_predicate`, `assign_type`, `add_attachment`).

### Verbessert & Behoben
- **Formatierung & Editor:** Tausenderpunkte für Jahreszahlen, IDs/PLZ und 4-stellige deutsche Zahlen entfallen (DIN 5008); unbeschnittene Mehrfachauswahl-Marker + linker Rand auf iPhone; Such-Löschbutton im Verlauf-Dialog; höhere 400-Block/Node-Limits im Clipper für lange KI-Chats (v1.2.3).

## [0.6.1] - 2026-12-31

### Hinzugefügt
- **Weltweite Wettervorhersage, 15-Minuten-Regen-Nowcast & globale Ist-Werte:** Das Wettermodul erkennt automatisch anhand der Koordinaten die beste Datenquelle – in Deutschland/Mitteleuropa weiterhin mit voller DWD-Präzision (`ICON-D2`, DWD-5-Minuten-Radar RADVOR, Bright Sky), weltweit automatisch über Open-Meteo `best_match` (u. a. NOAA HRRR/GFS, Met Office, Météo-France AROME, JMA, ECMWF), `timezone=auto`, 15-Minuten-Regen-Nowcast (`minutely_15`) sowie historische Ist-Werte über Open-Meteo `forecast`/`archive`.
- **Mobiler Web-Clipper (Android Share-Target, PWA & iOS-Kurzbefehl):** Die Android-App (`ACTION_SEND`) und die installierte PWA (`share_target`) erscheinen jetzt direkt im Teilen-Menü. `POST /api/v1/web/clip-page` unterstützt nun auch reine URL-Clips mit serverseitigem SSRF-geschütztem Abruf, Metadaten-/Inhaltsextraktion und `og:image`-Download (inkl. Anleitung für iPhone/iPad-Kurzbefehle in `browser-extension/seshat-archiver/MOBILE.md`).
- **Smartphone-Touch-Hilfe & neue Datums-Formelfunktionen:** Dedizierte mobile Touch-Übersicht im Hilfe-Dialog sowie die neuen Formel-Funktionen `year()`, `month()` und `month_name()` in `seshat-core`.

### Verbessert & Behoben
- **Richtungs-Picker (`von` / `an`), persistente Tabellen-Spalten & CardDAV-Retry:** Eigenschaften mit Titel/Slug `Richtung`/`Direction` bieten jetzt direkt ein Dropdown (`von`/`an`); pro Typ gewählte Tabellen-Spalten werden dauerhaft gespeichert; Standard-Ereignis-Eigenschaften erscheinen auch vor dem ersten Eintrag in der Eigenschaftstabelle; frisch angelegte Kontakte laden ihren CardDAV-Sync-Status automatisch mit Retry nach.

## [0.6.0] - 2026-12-31

### Hinzugefügt
- **Wettervorhersage, DWD-Regenradar & Prognose-vs.-Ist-Abgleich:** Neues, API-Key-freies Wettermodul in `seshat-server` (Open-Meteo `ICON-D2` mit automatischem `ECMWF`-Fallback + UV-Index, reiner Rust-Parser für das DWD-5-Minuten-Regenradar RADVOR DE1200 sowie Bright Sky DWD-Stationsmessungen). Friert täglich automatisch Vorhersage-Snapshots (`+0d`, `+1d`, `+2d`, `+3d`, `+5d`) ein und vergleicht sie nach Tagesende mit den tatsächlichen Messwerten inkl. Prognose-Güte-Statistik (7 / 30 / 90 Tage), kompaktem Journal-Banner, dediziertem `🌦️ Wetter`-Tab und optionalem Schalter zum automatischen Speichern der Ist-Werte als Journal-Facts.
- **Offline LaTeX-Formeln im Editor (KaTeX):** Neue Inline- (`$…$`, mit Währungsschutz) und Block-Formeln (`$$ … $$`, `/latex` oder `∑`-Toolbar-Button) mit Split-/Vorschau-/Code-Modus, Live-Rendering, Syntaxfehler-Anzeige, ReadOnly-Rendering sowie Volltextsuche & Markdown-Export.
- **Persistentes Typ-Kanban & Workflow-Sortierung:** Pro Typ gespeicherte Ansicht (*Tabelle / Kanban / Karten*), Gruppierungseigenschaft, manuell angelegte Spalten und per `←` / `→` anpassbare Spaltenreihenfolge inkl. intelligenter Workflow-Standardsortierung (*Idee → Offen → In Arbeit → Wartet → Review → Erledigt*).
- **1-Klick-Sammeln bei Mehrfachauswahl (`⤒` / `⤓`):** Zieht verstreut markierte Blöcke im Blockauswahl-Modus mit einem Klick sauber als zusammenhängenden Block nach oben oder unten.
- **Inkrementelles KI-Chat-Append (Browser-Clipper v1.2.2):** Wiederholtes Clippen eines fortgesetzten KI-Chats ergänzt nur die neuen Nachrichten, erhält manuelle Notizen & `@`-Verknüpfungen und bewahrt Absätze, Überschriften und Listen auch innerhalb von Angular Custom Elements (Gemini).

### Verbessert & Behoben
- **Deterministische Auflösung konkurrierender Eigenschafts-Slugs beim Sync:** Gleichzeitig auf mehreren Geräten angelegte Eigenschaften mit demselben Slug (z. B. `kanal`) blockieren den Sync-Pull nicht mehr mit `UNIQUE constraint failed`, sondern konvergieren auf allen Geräten deterministisch ohne Datenverlust; lokale Apply-Fehler werden nun sichtbar im Sync-Status gemeldet.
- **Mehrfachauswahl `↑` / `↓` am Dokumentrand:** Verschiebt weiterhin alle markierten Blöcke mit freiem Platz, auch wenn der oberste oder unterste markierte Block bereits am Rand steht.
- **3-Wege-Wort-Merge innerhalb von Textblöcken** & neutrale `Notiz (optional)`-Platzhalter in allen Eigenschaftsfeldern.

## [0.5.2] - 2026-12-30

### Hinzugefügt
- **Zweisprachiges Benutzerhandbuch (DE/EN) direkt im Hilfe-Dialog:** Neue ausführliche Handbücher (`docs/USER_GUIDE.de.md` & `docs/USER_GUIDE.md`) inklusive durchsuchbarem Reader, Kapitel-Navigation, Mermaid-Diagrammen und Download-Option direkt unter *Hilfe → Benutzerhandbuch & Hilfe* (sowie im README verlinkt).
- **Editierbare Fakten, Eigenschafts-Verlauf-Tabs & UX-Paket:** Inline-Bearbeitung bestehender Fakten (`FactEditInlineForm`), dedizierte Verlauf-Tabs (`PropertyHistoryTab`), flexiblere Food-/Notiz-Erfassung, Block-Paste/-Insert, mehrzeiliges Block-Verschieben, Mermaid-Diagramme im Editor sowie `Strg+F` in der Split-Ansicht.
- **Kompakte, durchsuchbare Eigenschaften-Übersicht:** Sortierbare Tabelle als Standard (`[Tabelle | Karten]`-Umschalter) mit Live-Suche, Typ-Dropdown, Kategorie-Filtern (`Alle`, `Relationen`, `Formeln (ƒx)`, `Zeitreihen`, `Ohne Typ`) und 1-Klick-`📑 Tab`-Toggle.
- **Zeitstempel-Fußzeile auf Objektseiten:** Zeigt `Erstellt`, `Zuletzt geändert` und einen Schnelllink zur Historie.

### Verbessert & Behoben
- **E-Mail-Import (IMAP / `.eml`) drastisch beschleunigt:** Kontakt-Zuordnung (`match_contact_for_email`) und Duplikat-Prüfung (`find_existing_email_entity`) nutzen jetzt direkte SQL-Abfragen statt einer `get_entity_detail`-Schleife über alle Entitäten (verhindert mehrminütiges Blockieren des Servers bei größeren Workspaces).
- **CI/CD auf Node 24 aktualisiert:** GitHub-Actions-Workflows auf Node-24-kompatible Action-Majors angehoben.

## [0.5.1] - 2026-12-29

### Hinzugefügt
- **1-Klick-Button „💬 Kommunikation protokollieren“ auf allen Kontakt-Objekten:** Auf allen als Kontakt-Typ markierten Objekten (`Person`, `Firma`, `Arzt`, …) öffnet ein Klick direkt den Erstellen-Dialog mit Typ `💬 Kommunikation`, vorbelegtem `Kontakt` sowie heutigem `Datum`, `Jahr` und `Monat` (ideal für Anrufe, reinkopierte Chats, E-Mail-Auszüge oder Besuche).
- **Kompakter 1-Zeilen-Sticky-Header im Tagesjournal (Desktop & Smartphone):** Datum (direkt als klickbarer Date-Picker), `‹` / `›`-Navigation mit Tooltips, `Heute`-Anker und das gebündelte `⋯`-Aktionsmenü (*Fließ-Journal*, *Morgen vorplanen*, *Mit Kalender abgleichen*, *Typ ändern*, *Export/Archiv/Löschen*) sitzen jetzt in einer einzigen schlanken, beim Scrollen immer sichtbaren Zeile.
- **Eigener `📷 Fotos`-Tab (Immich) & On-Demand-Tab `☑ Offen`:** Die Immich-Fotoleiste wandert als eigenes Lazy-Grid (inkl. Lightbox & 1-Klick-Einfügen) in den Tab `📷 Fotos (N)` und die offenen Aufgaben aus vorherigen Tagen in den On-Demand-Tab `☑ Offen (N)` — für über 340 px mehr Fokus-Fläche direkt über der Notiz.

## [0.5.0] - 2026-12-29

### Hinzugefügt
- **Interaktives, editierbares ERD-Schema & benannte 1:1-/1:N-Relationen:** Eigenschaften vom Typ *Objekt-Verweis (Relation)* unterstützen jetzt `inverseLabel` (z. B. „ist Besitzer von“), Kardinalität (`1:1` / `1:N`) und `showAsTab` (inkl. SQLite-Migration & Multi-Device-Sync). Unter *Typen → ERD-Schema* lässt sich das gesamte Metamodell visuell betrachten, per Drag & Drop anordnen, zoomen und über blaue `+`-Handles direkt um neue Relationen erweitern.
- **Automatische Relations-Tabs an allen Objekten:** Sowohl ausgehende als auch eingehende strukturierte Relationen (1:1 & 1:N) erscheinen automatisch als eigene Tabs am Objekt mit aufklappbaren Live-Embed-Karten, Inline-Verknüpfung, Quick-Create (`+ Neu`) und 1-Klick-Lösen.
- **Inline-Messwert-Chips (`@Objekt #Eigenschaft`) & Journal-Quick-Create:** In Aufgaben und Notizen schlägt `#` direkt nach einer `@`-Erwähnung (z. B. `@Luna #Gewicht`) die Eigenschaften des Objekts vor und fügt ein interaktives Eingabefeld ein, das den Fact per `Enter` zum Journal-Tag speichert und die zugehörige Checkbox automatisch abhakt. Tagesjournal-Tabs bieten zudem `+ Neu` mit vorbelegtem Typ & Tagesdatum.
- **Blitzschneller MRU-Seitenwechsel (Desktop & Smartphone):** `Alt+Q` (kurz antippen = Ping-Pong letzte 2 Seiten; `Alt` halten + `Q`/`1–5` = letzte 5 Seiten), Desktop-TabBar-Button `⇄` sowie Smartphone-Tab `⇄ Zuletzt` (Tippen = Ping-Pong, Gedrückthalten = Daumen-Sheet der letzten 5 Seiten).
- **Offene Journal-Aufgaben & Carryover-Panel:** Sammelt offene Checkbox-Aufgaben aus vergangenen Tagesjournalen (3 / 7 / 14 / 30 Tage), zeigt sie als kompaktes Carryover-Banner im Journal sowie im Aufgaben-Tab und erlaubt Abhaken, Verschieben auf heute/morgen/Wunschdatum sowie Undo.
- **1-Klick KI-Chat-Archivierung:** Die Browser-Extension (v1.2.0) erkennt **Gemini**, **ChatGPT**, **Claude** und **Perplexity** automatisch und archiviert Unterhaltungen bereinigt als `🤖 KI-Chat` (inkl. URL-Deduplizierung); der eingebaute Seshat KI-Assistent bietet zudem **„Chat als Objekt speichern“** (inkl. automatischer `Sensible Daten`-Markierung im Privat-Modus).
- **Audio-Transkription (Whisper lokal + Gemini Multimodal):** Audio-Anhänge (`.ogg`, `.opus` z. B. WhatsApp-Sprachnachrichten, `.mp3`, `.m4a`, `.wav`, `.webm`, `.flac`) erhalten einen Inline-Audioplayer und einen **Transkribieren**-Button mit Volltextindexierung — wahlweise über einen lokalen OpenAI-kompatiblen Whisper-Server (`Einstellungen → Audio (Whisper)`), lokales `whisper`-CLI oder Gemini Multimodal (bei sensiblen Objekten strikt nur lokal).
- **Selektiver E-Mail-Import (`.eml` & IMAP-Ordner):** Neuer Dialog *Datei → Importieren (E-Mail .eml / IMAP)…* zum Drag-&-Drop-Import von `.eml`-Dateien (inkl. RFC-2047-Header, Anhängen, Message-ID-Deduplizierung & automatischer Kontakt-Zuordnung) sowie selektiver IMAPS-Abruf aus einem eigenen Mail-Ordner (z. B. `Seshat`, konfigurierbar unter *Einstellungen → E-Mail (IMAP)*).

### Verbessert & Behoben
- **Tagesjournal als Startansicht & Blöcke zwischen Tagen verschieben:** Seshat öffnet standardmäßig direkt das heutige Tagesjournal; einzelne Blöcke und Checkboxen lassen sich per Menü/Toolbar auf morgen oder ein beliebiges Datum verschieben.
- **Robuste Release-Pipeline:** Vorab-Prüfung des Tauri-Updater-Signier-Keys in `release.yml` mit sauberem Fallback und Diagnose-Warnung, damit Desktop-Releases für Linux, Windows und macOS zuverlässig durchlaufen.

## [0.4.1] - 2026-12-28

### Hinzugefügt
- **CardDAV-Sync auch für `🏢 Firma` & konfigurierbare Kontakt-Typen:** Alle unter *Struktur & Journal* bzw. direkt am Typ als Kontakt-Typ markierten Typen (z. B. `Person`, `Firma`, `Verein`, `Praxis`) lassen sich nun mit Nextcloud / Pixel synchronisieren. Firmen werden als echte Firmen-vCards (`N:;;;;`, `ORG`, `X-ABShowAs:COMPANY`, `TEL;TYPE=WORK,VOICE`, `ADR;TYPE=WORK`) erzeugt und beim Bulk-Sync automatisch erkannt.
- **Klickbare Typ-Badges & Rechtsklick-Schnellliste:** Ein Linksklick auf den Typ-Badge eines Objekts (z. B. `👤 Person 42`) öffnet direkt die vollständige Objektliste dieses Typs im eigenen Tab (`Strg+Klick`/Mittelklick öffnet sie in der Split-Ansicht); per Rechtsklick öffnet sich ein Kontextmenü mit durchsuchbarer Schnellliste aller Objekte dieses Typs.
- **Typ-Rollen & Standard-Eigenschaften direkt im „Typ bearbeiten“-Dialog:** Kontakt-Typ, Journal-Tab, Tagesjournal-Typ, Kommunikations-Typ sowie alle Standard-Eigenschaften eines Typs können jetzt direkt beim Bearbeiten eines Typs (auch aus der Typ-Objektliste heraus) konfiguriert werden; Rollen-Badges zeigen aktive Rollen auf einen Blick.
- **Direktes Anlegen aus der Workspace-Suche:** Wenn eine Suche keine (oder keine exakten) Treffer liefert, bietet der Suchdialog einen **„Anlegen“**-Button (und `Enter`-Auslösung bei 0 Treffern), der den Erstellen-Dialog mit Suchbegriff und aktivem Typ-Filter vorausfüllt.
- **Inline-Typ-Filter beim Erstellen neuer Objekte:** Im „Neues Objekt erstellen“-Dialog steht direkt ein Typ-Filterfeld bereit (z. B. `fi` → `Enter` wählt sofort `🏢 Firma`).
- **Ergonomische Tabellenzellen-Markierung im Editor:** Gestuftes `Strg+A` (1× Zelle → 2× ganze Tabelle → 3× ganze Notiz), `Alt+Klick` auf eine Zelle sowie Button **„Zelle markieren“** in der Tabellen-Toolbar.

### Verbessert & Behoben
- **Automatische Vorbelegung von Datum, Jahr & Monat beim Anlegen:** Neue Objekte belegen `Datum` (außer `Geburtsdatum`), `Jahr` und `Monat` sofort als echte Werte auf heute/aktuell vor und ziehen Jahr/Monat bei Datumsänderung automatisch mit (damit neue Kommunikations-/Datums-Objekte sofort im Tagesjournal erscheinen).
- **Alle 5 Einstellungs-Tabs immer sichtbar:** Die Tab-Leiste im Dialog *Einstellungen & Integrationen* bricht nun sauber um, sodass *Fotos (Immich)* und *Struktur & Journal* nicht mehr abgeschnitten werden.

## [0.4.0] - 2026-12-28

### Hinzugefügt
- **Dynamische Eigenschaften (`ƒx`-Formeln) & eingebautes `🎂 Alter`:** Sichere, deterministische Formel-Engine in `seshat-core` für Datums- & Jubiläumsfunktionen (`age`, `age_text`, `days_until_anniversary`, `days_since`, `days_until`, `months_since`) sowie Rechenausdrücke (`+`, `-`, `*`, `/`, `round`, `abs`, `floor`, `ceil`, `min`, `max`). Live-Auswertung in der Objekt-Ansicht, in Typ-Datenbank-Tabellen (inkl. Sortieren & Filtern) und im KI-Assistenten; 1-Klick-Vorlagen im Eigenschaften-Dialog und automatisches `🎂 Alter` (`age(geburtsdatum)`) für Typen mit Geburtstagsfeld.
- **Offline-Bild-OCR (Tesseract) & Inline-Bild-OCR-Menü:** Lokale, kostenlose Offline-Texterkennung per `tesseract-ocr` (`deu+eng`, direkt im `seshat-server`-Container sowie lokal auf dem Desktop — auch für Objekte mit „Sensible Daten“). Jedes Bild im Editor bietet jetzt ein Rechtsklick-Kontextmenü, einen Touch-fähigen `ScanText`-Button im Bild-Overlay, Lightbox-OCR, ein aufklappbares Text-Panel mit *Kopieren* & *Unter Bild einfügen*, 1-Klick *Mit KI-OCR verfeinern* sowie optionales stilles Auto-OCR für neu eingefügte Fotos & Screenshots.
- **Automatische Tagesjournal-Tabs (Relationen nach Datum):** Im Tagesjournal lassen sich per ⚙-Button (oder unter *Einstellungen → Struktur & Journal*) beliebige datumsbezogene Typen (z. B. `💬 Kommunikation`, `💶 Überweisung`, `📦 Paket`) als eigene Tabs mit Live-Zähler und aufklappbaren Live-Embed-Karten einblenden — ganz ohne manuelle Embeds im Notiztext.
- **Workspace-Metamodell („Struktur & Journal“):** Zentrale, schlanke Rollen-Konfiguration für Journal-Typ, Kommunikations-Typ und kontaktfähige Typen (Mehrfachauswahl, z. B. `Person`, `Firma`, `Arzt`). Live-Embed-Erkennung (`an/von …` / `@…`) und Importer matchen Kontakte jetzt strikt gegen die gewählten Kontakt-Typen.
- **Mehrere Ziel-Typen pro Relation & gruppierte Rück-Relationen:** Eigenschaften vom Typ `Objekt-Verweis (Relation)` unterstützen jetzt beliebig viele Ziel-Typen (`targetTypeIds`, inkl. 1-Klick *Alle Kontakt-Typen*), und der Tab **Verknüpfungen** gruppiert eingehende strukturierte Relationen übersichtlich nach Eigenschaft (getrennt von Text-Erwähnungen).
- **Offizieller WhatsApp-Chat-Importer (`.zip` / `.txt`):** Neuer Import-Dialog (**Datei → Importieren (WhatsApp-Chat .zip / .txt)…**) für offizielle Android- & iOS-WhatsApp-Exporte inkl. mehrzeiliger Nachrichten, Medien aus der `.zip`, Kontakt-Zuordnung, Zeitraum-Filter, `🔒 Sensible Daten`-Standardmarkierung und 100 % idempotenter, inkrementeller Deduplizierung (1 `💬 Kommunikation`-Objekt pro aktivem Chat-Tag).

### Verbessert & Behoben
- **Zuverlässiger Hintergrund-Sync nach Standby/Ruhezustand:** 30-Sekunden-WebSocket-Keepalive (`Ping`/`Pong`) auf Client & Server, automatische Erkennung toter Sockets und Systemzeit-Sprünge (Suspend/Wakeup), 60-Sekunden-Sicherheitsnetz-Sync, sofortiger Catch-up-Sync bei Fenster-Fokus / Netzwerk-Reconnect sowie flackerfreies UI-Update (nur bei tatsächlich gezogenen Änderungen).
- **Immich v4 Kompatibilität:** Unterstützt sowohl Ganzzahl-Millisekunden als auch Zeitstrings für Videodauern (`duration`) in Immich v4+.
- **Web-Clipper gehärtet:** Behebt einen O(N²)-Hänger bei der URL-Auflösung und begrenzt tief verschachtelte HTML-Bäume sauber beim Clipping.

## [0.3.0] - 2026-12-27

### Hinzugefügt
- **Bankdaten-Importer (CSV & CAMT.052/053 XML):** Neuer Import-Dialog (**Datei → Importieren (Bankdaten CSV / CAMT)…**) für Desktop & Web mit Auto-Erkennung für ING-DiBa CSV, Sparkasse CSV-CAMT (V2/V8), CAMT.052/053 XML sowie generische Bank-CSVs (inkl. Windows-1252-Umlauten, Live-Fortschrittsanzeige, Vorschau-Tabelle, Auto-Kategorisierung, Kontostands-Zeitreihe und idempotenter Duplikaterkennung per Fingerprint).
- **System-Eigenschaft „🔒 Sensible Daten“ & strikte Dual-KI-Trennung:** Eingebaute System-Eigenschaft (`sensible-daten`), die Objekte (wie Konten & Überweisungen) strikt vom Standard-/Cloud-KI-Assistenten sowie von Cloud-OCR isoliert. Im neuen Einstellungs-Tab **Sensible Daten (KI)** lässt sich ein eigenes lokales Modell (z. B. Ollama) konfigurieren; der Assistent bietet einen Modus-Umschalter mit getrennten Chat-Verläufen und das neue SQL-Aggregations-Tool `query_type_facts` für exakte Finanz- und Typ-Auswertungen.
- **Nextcloud CardDAV Kontakt-Sync für `Person`-Objekte:** Bidirektionaler Abgleich von Kontakten (Name, Geburtsdatum, Telefon, E-Mail, Adresse, Organisation) direkt am Objekt über **👤 Kontakt verknüpfen / abgleichen** (verlustfreies vCard-Update erhält Fotos & Zusatzfelder) sowie Gruppen-/Mehrfach-Abgleich unter **Datei → Kontakte abgleichen (CardDAV)…**.
- **Immich-Fotoleiste im Tages-Journal:** Neuer Einstellungs-Tab **Fotos (Immich)** sowie automatische Tages-Fotoleiste über dem Journal-Editor (mit Lightbox-Vorschau, Orts-/Zeitangaben und 1-Klick-Einfügen als Anhang & Inline-Bild).
- **GitHub Stable-Release Auto-Updater & Touch-Mehrfachauswahl:** Eingebaute Update-Prüfung gegen GitHub Releases inkl. signierter Artefakte sowie touch-freundlicher Mehrfach-Block-Auswahlmodus im Editor für Desktop und Mobile.

### Verbessert & Behoben
- **50–100× schnellerer Massen-Import & Bulk-Sync:** Gebatchte SQLite-Transaktionen und Bulk-Duplikat-Lookups für große Bank- und Vault-Importe.
- **Ergonomischer Einstellungs-Dialog:** Tab-Leiste und Status-/Testergebnis-Zeile bleiben beim Scrollen oben fixiert, Dirty-State zeigt ungespeicherte Änderungen klar an, und **Speichern** schließt den Dialog nach kurzem `✓ Gespeichert`-Feedback automatisch.
- **CardDAV XML-Dekodierung:** Dekodiert numerische XML-Entities wie `&#13;` (Nextcloud/SabreDAV) sauber inkl. vCard-4.0-Geburtstagen ohne Geburtsjahr (`--MM-DD`).

## [0.1.19] - 2026-12-24

### Hinzugefügt
- **Eigenschaften direkt beim Anlegen eines neuen Objekts:** Im Dialog **Neues Objekt erstellen** erscheinen nach der Typ-Auswahl direkt die zugehörigen Standard-Eigenschaften (Text, Zahl inkl. Einheit, Datum, Ja/Nein, Objekt-Verweis) sowie ein „+ Weitere Eigenschaft hinzufügen…“-Menü; ausgefüllte Werte werden beim Anlegen sofort als Facts mitgespeichert.

### Behoben
- **Hover-Kontrast auf roten Löschen-Buttons (`.btn-danger-solid:hover`):** Beim Überfahren mit der Maus bleiben Hintergrund (`var(--danger)`) und weiße Beschriftung jetzt dauerhaft sichtbar statt durch `.btn:hover` auf Hellgrau umzuschalten.
- **SQLite-FK-Selbstheilung nach Remote-Typ-Löschung:** `apply_remote_ops` (`DeleteEntity`) nullt jetzt `predicate_defs.default_for_type_id`, `target_type_id` und `facts.value_entity_id` sauber mit, und `migrate_schema()` heilt verwaiste Verweise beim Start automatisch.

## [0.1.18] - 2026-12-24

### Hinzugefügt
- **Typen-Objektliste mit Mehrfachauswahl & Massenlöschen:** Unter **Typen / Traits** lässt sich für jeden Typ per Klick auf den Typ-Titel oder *„Liste & Mehrfachauswahl“* eine dedizierte Tabellenansicht aller zugeordneten Objekte öffnen (mit Suche, Sortierung, Checkboxen, `Umschalt+Klick`-Bereichsauswahl, *Alle auswählen*, *Typ lösen*, *Archivieren* sowie *Auswahl löschen* / *Alle löschen* inkl. Fortschrittsanzeige). Außerdem bietet der Dialog **Typ löschen** jetzt optional das Mitlöschen aller zugeordneten Objekte.
- **Neues Objekt anlegen — Typ-Filter & automatisches Typ-Icon:** Im Dialog **Neues Objekt erstellen** gibt es jetzt ein Such-/Filterfeld für Typen/Traits, und beim Auswählen eines Typs wird dessen Icon automatisch übernommen (solange kein eigenes Icon manuell gewählt wurde).
- **Editor-Navigation „Anfang“ & `Pos1`/`Ende`-Shortcuts:** Neuer **Anfang**-Button direkt neben **Ende** in der Editor-Toolbar sowie frei belegbare Tastenkürzel für *An den Anfang / Ans Ende der Notiz springen* (Standard: **`Pos1` (`Home`)** und **`Ende` (`End`)**; `Home`/`End`/`PageUp`/`PageDown` sind jetzt auch direkt ohne `Strg`/`Alt` belegbar).

### Behoben
- **Falscher Seitenwechsel nach Neuanlegen eines Objekts (Auto-Sync-Race-Condition):** Veraltete `nav`-Closures im 1,2-s-Auto-Sync-Timer sowie überholte `getWorkspaceOverview()`/`getEntityDetail()`-Antworten konnten ein frisch angelegtes Objekt kurz nach dem Öffnen wieder durch die vorherige Seite ersetzen — behoben durch aktuelle `navRef`-/`timelineFilterRef`-Referenzen und Sequenz-Zähler.

## [0.1.17] - 2026-12-24

### Hinzugefügt
- **Eigener Tab „Verknüpfungen“ im Objekt-Header:** Ausgehende Verweise (*Verweist auf*) und eingehende Backlinks liegen jetzt in einem eigenen Reiter **Verknüpfungen** (mit Zähler) neben *Eigenschaften*, sodass die Notizansicht darunter frei bleibt.
- **Durchstreichen-Button in der Editor-Toolbar:** Neuer `S̶`-Button (*Durchgestrichen*, `Strg+Umschalt+S`) direkt neben *Fett* und *Kursiv* zum Durchstreichen markierter Stellen sowie zum 1-Klick-Entfernen innerhalb durchgestrichener Textbereiche — inkl. `onMouseDown`-Fokusschutz für WebKitGTK/Safari auf allen Formatierungs-Buttons.

## [0.1.16] - 2026-12-24

### Hinzugefügt
- **Ergonomische Tabellenansicht für Eigenschaften:** Im Reiter **Eigenschaften** werden Felder jetzt standardmäßig als kompakte, klar gescannte Tabelle (`Eigenschaft | Wert | Stand | Aktionen`) dargestellt — gesetzte Felder stehen oben, leere Felder kompakt darunter (optional per 1-Klick ausblendbar), Werte lassen sich direkt inline per Klick bearbeiten (`Enter`/`Esc`), URLs sind direkt klickbar, Zeitreihen/Tagessummen zeigen Delta & Mini-Sparkline inline, ab 8 Eigenschaften gibt es einen Schnellfilter und über `[Tabelle | Karten]` lässt sich jederzeit zurück auf große Karten wechseln (vollständig responsiv inkl. iPhone-Layout).

### Behoben
- **iPhone / iOS Standalone-PWA Update-Button & Versionserkennung:**
  - `applyPwaUpdate()` navigiert jetzt synchron innerhalb des Click-Handlers (ohne blockierendes `await` auf `serviceWorker.getRegistrations()` / `caches.keys()`, die in iOS-Standalone-PWAs nach App-Resume hängen bleiben können), verwendet eine relative Same-Origin-URL (`/?_refresh=…`) mit gestaffelten Fallbacks (`replace` → `assign` → `reload`) sowie sofortigem Lade-/Fehler-Feedback auf allen Update-Buttons.
  - `vite.config.ts` bettet `<meta name="seshat-version">` in `index.html` ein und `GET /api/v1/web/version` liefert diese exakte Web-Bundle-Version (inkl. entfernter `ETag`/`Last-Modified`-Header für `index.html` und `scope: "/"` im Manifest). Zudem verhindert `checkForPwaUpdate()` Phantom-Update-Schleifen, wenn das aktive Vite-Entry-Bundle bereits identisch mit dem Server ist (behob die `v0.1.13`-vs-`v0.1.15`-Versionsabweichung).

## [0.1.15] - 2026-12-24

### Hinzugefügt
- **Tastenkürzel für alle Menü- & Block-Menü-Einträge (42 Aktionen):** Das Tastenkürzel-Setup (`Strg+,`) umfasst jetzt zusätzlich sämtliche Einträge aus Datei-/Hilfe-Menü (**Importieren**, **Sync-Einstellungen**, **Über Seshat**), alle **Editor-Aktionen** (**Foto einfügen**, **Objekt verknüpfen `@`**, **Fact im Text**, **Auto-Sprung umschalten**) sowie das komplette **Block-Menü** (**Block kopieren**, **Block ausschneiden**, **Nach oben/unten**, **Duplizieren**, **Löschen** und alle **Block-Formate** von Normaler Text bis Zitat) — inkl. Live-Anzeige der belegten Tastenkürzel direkt im Block-Menü und in der Menüleiste.

## [0.1.14] - 2026-12-24

### Hinzugefügt
- **Frei konfigurierbare Tastenkürzel (Shortcuts-Setup):** Neuer Einrichtungsdialog unter **Datei → Tastenkürzel einrichten…**, **Hilfe → Tastenkürzel einrichten…** oder `Strg+,` zum individuellen Belegen, Ändern, Löschen und Zurücksetzen von 22 Aktionen (Suche, Quick-Capture, Heute/Morgen-Journal, Neues Objekt/Typ, Ansichten, Verlauf, Sync, Export sowie Editor-Aktionen wie Datum `Alt+D`, Uhrzeit `Alt+T`, Hyperlink `Strg+Umschalt+L`, Ende der Notiz) inkl. Live-Tastenaufnahme, Konflikterkennung sowie automatischer Anzeige der aktiven Kürzel in Menüleiste und Hilfe.

## [0.1.13] - 2026-12-24

### Hinzugefügt
- **Tagesprotokoll: Wochen-, Monats- & Jahres-Notizansicht:** Neue Direkt-Tabs **Woche**, **Monat** und **Jahr** neben **Facts** im Tagesprotokoll. Zeigt alle Journal-Notizen des gewählten Zeitraums (sowohl tägliche `YYYY-MM-DD`-Journale als auch importierte Monats-/Jahres-Journale wie `Journal Dezember 2026`, in der Wochenansicht automatisch auf die passenden Tagesabschnitte zugeschnitten) sauber untereinander in einer schnellen Leseansicht ohne Anhänge/Eigenschaften — inkl. Zeitraum-Navigation (`◀`/`▶`/`Aktuell`), Textfilter, Sortierung (*Neueste oben* / *Chronologisch*), *Nur mit Inhalt*-Filter, Monats-Sprungleiste in der Jahresansicht sowie neuem Endpunkt `GET /api/v1/web/journal/notes` + Tauri-Befehl `list_journal_notes`.

## [0.1.12] - 2026-12-24

### Hinzugefügt
- **Vollständiges ZIP-Backup inkl. aller Bilder & Dateien im UI:** Neuer Export-Eintrag ganz oben im **Exportieren**-Dialog (`seshat-vollbackup-YYYY-MM-DD.zip`) mit `workspace.json` (inkl. `zipPath`-Zuordnung), `README.txt` und sämtlichen originalen Binäranhängen unter `attachments/` — auf Linux Desktop direkt & speicherschonend per Streaming auf die Festplatte (`~/Downloads/` oder eigener Zielpfad), in der Web-UI/PWA über den neuen Endpunkt `GET /api/v1/web/export/zip`.

## [0.1.11] - 2026-12-24

### Behoben
- **Fokus im Suchdialog & allen Modalen (Linux Desktop / WebKitGTK):** Beim Öffnen von **Workspace durchsuchen** (und anderen Dialogen mit Eingabefeld) erhält das Suchfeld sofort zuverlässig den Eingabefokus (statt des Schließen-Buttons) und markiert ggf. einen vorherigen Suchbegriff zum direkten Überschreiben.

## [0.1.10] - 2026-12-24

### Behoben
- **Suche (`Facts`- & `Anhänge`-Tabs):** Da `Objekte`, `Facts` und `Anhänge` jetzt sauber in getrennten Tabs angezeigt werden, liefert `search_workspace` im `Facts`- und `Anhänge`-Tab wieder alle passenden Facts und Anhänge eines gefundenen Objekts, während der Standard-Tab **Objekte** weiterhin übersichtlich nur die deduplizierten Objekte zeigt.

## [0.1.9] - 2026-12-24

### Verbessert
- **Tages-Journal: „An diesem Tag protokolliert“ als eigener Tab:** Auf `YYYY-MM-DD`-Journal-Seiten werden die am jeweiligen Tag erfassten Facts nicht mehr unter der Notiz angezeigt, sondern sauber im eigenen Tab **Protokolliert (N)** neben **Notizen**, **Bilder & Anhänge** und **Eigenschaften**.

## [0.1.8] - 2026-12-24

### Hinzugefügt
- **Editor: „Block ausschneiden“:** Neuer Menüpunkt **Block ausschneiden** direkt unter **Block kopieren** im Block-Menü (sowie zusätzlich per `Umschalt+Klick` auf „Block kopieren“). Der Block wird sicher erst nach erfolgreichem Kopieren in die Zwischenablage entfernt und zeigt kurz `Ausgeschnitten ✓` an.

## [0.1.7] - 2026-12-24

### Hinzugefügt
- **Editor: Datum & Uhrzeit einfügen (konfigurierbar):** Neue Toolbar-Buttons (**Datum**, **Uhrzeit**) sowie `/datum` und `/uhrzeit` im Slash-Menü. Standardformate `Donnerstag, 24.12.2026` (`dddd, DD.MM.YYYY`) und `22:14` (`HH:mm`, 24h ohne „Uhr“), frei anpassbar über den Format-Dialog mit Presets, Live-Vorschau und Platzhalter-Legende.
- **Editor: Hyperlinks (optional klickbar & umwandelbar):** Neue `SeshatLinkMark`-Extension mit Toolbar-Button **URL** (`/link`), aktiver Link-Kontextleiste (Öffnen / Bearbeiten / Link entfernen), Ein-Klick-Konverter **„Alle URLs in Links umwandeln“**, optionalem Direkt-Klick vs. Bearbeiten (`Strg+Klick` öffnet immer), optionalem Auto-Link beim Einfügen, externem Browser-Start in Tauri (`open_external_url`) sowie Markdown-Export als `[Text](URL)`.
- **Vorausschauendes Tages-Journal:** Neuer **Morgen**-Button und Datums-Wähler direkt neben **Heute** in der Seitenleiste, in der Mobile-Navigation, im **Datei**-Menü sowie im Journal-Header — ideal zum Vorplanen kommender Aufgaben.
- **Eigener Tab „Bilder & Anhänge“:** Anhänge und Bilder werden in Objekten nicht mehr unter der Notiz angezeigt, sondern sauber im eigenen Tab **Bilder & Anhänge** neben **Notizen** und **Eigenschaften** (inkl. Pfeiltasten-Navigation).
- **Suche nach Objekten / Facts / Anhängen getrennt:** Der Suchdialog (`Strg+Umschalt+F`) trennt Treffer jetzt in eigene Tabs (**Objekte** als Standard, **Facts**, **Anhänge** inkl. `Alt+1–3`-Wechsel). Außerdem filtert `search_workspace` Rauschen heraus (keine irrelevanten `botversion`/`Jahr`-Facts mehr bei reinen Objekttitel-Treffern) und findet Objekte auch direkt über ihre strukturierten Fact-Werte.

### Verbessert
- **Skalierbare Typen-Ergonomie (auch bei hunderten Typen):** Doppelte 2. Typliste am Ende der Seitenleiste (und im Mobile-Sheet) entfernt; unter **Objekte** erscheinen kompakt die häufigsten 6 Typen plus ein durchsuchbarer Typ-Picker (`+X Typen…`). Auch `Typen / Traits` und `Zuletzt geändert` erhielten Such-/Klapp-Filter für große Typ-Sammlungen.

## [0.1.6] - 2026-12-24

### Verbessert
- **1000× schnellere Artikel- & Paket-Abfragen:** Direkte SQL-Lookups (`find_entity_id_by_text_fact`, `list_objects_and_text_facts_for_type`, `latest_fact_values`) statt N+1 `get_entity_detail`-Scans in `archive.rs` & `parcels.rs` — verhindert DB-Lock-Staus beim `--resync` und macht Archiver, Verbindungstest & Paket-Abgleich instant (< 5 ms).

## [0.1.5] - 2026-12-24

### Hinzugefügt
- **Bidirektionale Journal-`@`-Checkbox-Sync-API (`seshat-server`):** Neue Endpunkte `GET /api/v1/web/journal/checkboxes` und `POST /api/v1/web/journal/checkoff` für den bidirektionalen Nextcloud-Tasks-Abgleich über den TipTap-AST (`taskItem` + `seshatMention`) — unterstützt sowohl Monats-Journale (mit Tagesüberschriften) als auch Tages-Journale (`YYYY-MM-DD`) inkl. Live-Sync auf alle Geräte.

## [0.1.4] - 2026-12-24

### Hinzugefügt
- **eBay/Etsy-Archiver direkt in `seshat-server`:** Neuer authentifizierter Endpunkt `POST /api/v1/web/archive/order` zum Parsen eingeloggter eBay- und Etsy-Bestellseiten (Titel, Artikelnummer, Bestellnummer, Verkäufer, Kaufdatum, Preise, URL, Produktbilder), automatischer Bild-Download & Anhang als Inline-`seshatImage`, Deduplizierung über die Artikelnummer, Speicherung am Typ **🛒 Artikel** inkl. aller strukturierten Facts und sofortigem Live-Sync.
- **Vivaldi/Chrome Browser-Extension (`browser-extension/seshat-archiver/`):** Manifest-V3-Nachfolger des `anytype-archiver`-Plugins mit Seshat-Icons (`16`/`48`/`128` px), Sofort-Ergebniskarte, Verlauf der letzten Archivierungen, Verbindungstest und direktem Deep-Link **In Seshat öffnen →** (`/?entity=<id>`).
- **Web-UI Deep-Linking (`?entity=<uuid>`):** Öffnet verlinkte Objekte direkt beim Aufruf.
- **Paket- & Mail-Abgleich-API in `seshat-server`:** Neue Endpunkte `GET /api/v1/web/parcels/orders`, `GET /api/v1/web/parcels/list`, `POST /api/v1/web/parcels/item` und `POST /api/v1/web/parcels/upsert` für die E-Mail-Überwachung (inkl. `Bestellung`-Verknüpfung `Paket → Artikel`, Auto-Migration alter Anytype-IDs ohne Duplikate und Live-Sync).

## [0.1.3] - 2026-12-23

### Hinzugefügt
- **Live-Fortschrittsanzeige beim Anytype-Import:** Echtzeit-Fortschrittsbalken inkl. Prozentanzeige, aktuellem Schritt und Objektnamen sowohl beim Analysieren der Vorschau als auch beim Import von Typen, Objekten, Medien und Facts (`anytype-import-progress`).
- **Menü „Datei → Importieren (Anytype)…“:** Immer prominent direkt vor „Exportieren…“ im Datei-Menü sichtbar.
- **Android-APK (`v0.1.3`):** Aktualisierte Universal-Release-APK inkl. aller Neuerungen seit `v0.1.0`.

## [0.1.2] - 2026-12-23

### Hinzugefügt
- **Sofort-Update für iPhone / Standalone-PWA:**
  - `seshat-server` liefert `index.html`, `/manifest.webmanifest` und SPA-Routen mit striktem `Cache-Control: no-cache, no-store, must-revalidate` aus, während gehashte `/assets/*`-Bundles `immutable` gecacht werden.
  - Neuer Endpunkt `GET /api/v1/web/version` (`Cache-Control: no-store`) mit Server-Version und aktuellem `entryScript`-Asset-Hash.
  - Automatischer Update-Check beim Öffnen / Zurückkehren in die iPhone-PWA (`visibilitychange`, `pageshow`, `online`) mit 1-Tap-Update-Banner sowie **„Nach Updates suchen“ / „App neu laden“** direkt in **Über Seshat** und in der mobilen Navigation.

## [0.1.1] - 2026-12-23

### Hinzugefügt
- **Ansicht „Zuletzt geändert“:** Neue Hauptansicht (Sidebar, Tab-Leiste, Ansicht-Menü und Mobile-Navigation), die alle Objekte nach letzter Änderung gruppiert nach Tag anzeigt — inkl. Live-Filter, Typ-Chips, Favoriten-Button und optionalem Archiv-Toggle.
- **Auf Seite suchen in Notizen (`Strg+F`):** Inline-Suchleiste direkt im Rich-Text-Editor mit Live-Hervorhebung aller Treffer (ProseMirror-Decorations), Trefferzähler, Vor-/Zurück-Sprung (`Enter` / `Umschalt+Enter`), Groß-/Kleinschreibung (`Aa`) und automatischem Scrollen zum aktiven Treffer.
- **Anwendungs-Menüleiste (`Datei`, `Ansicht`, `Hilfe`):** Obere Desktop- und Web-Menüleiste mit Tastaturnavigation (`role="menubar"`), direktem Zugriff auf Aktionen, `F1`-Shortcut für Hilfe und Versionsanzeige (`v0.1.1`).
- **Hilfe- & Über-Dialoge:** Neuer **Hilfe & Tastenkürzel**-Dialog sowie **Über Seshat**-Dialog mit aktueller Versionsnummer, Laufzeit-Info, Workspace-Statistiken und Sync-Status (auch auf Mobile im Navigations-Sheet erreichbar).

### Behoben
- **Linux / KDE Wayland Fenster-Icon:** `g_set_prgname("local.seshat.app")` vor dem GTK/Tauri-Start + explizites `window.set_icon(...)` sowie `kbuildsycoca6`-Refresh in `scripts/install-desktop.sh`, damit KDE Plasma das Seshat-Icon statt des generischen Wayland-„W“-Icons anzeigt.

## [0.1.0] - 2026-12-23

Erstes vollständiges Release von Seshat (Desktop, Android, Web-UI/PWA, Self-Hosted Sync-Server und MCP-Server).

### Kern & Datenmodell (`seshat-core`)
- **Alles ist eine Entity:** Objekte, Typen/Traits und Eigenschaften/Prädikate in einem einheitlichen SQLite-Modell inkl. Archivieren, Wiederherstellen und endgültigem Löschen.
- **Bitemporale, Append-Only Facts:** Protokollierung mit `observed_at`, `recorded_at`, Notiz, Metadaten und Soft-Retract.
- **Adaptive Temporal- & Wert-Modi:** `timeseries` (Sparkline, Chart, Delta), `cumulative` (Tagessummen), `snapshot`, `event`, `fixed` sowie `entity_ref` mit optionalem `targetTypeId`.
- **M:N-Standardeigenschaften pro Typ:** Prädikate können mehreren Standard-Typen zugeordnet werden (inkl. Migration und Sync).
- **Anytype v1 JSON-Importer:** Selektiver Import nach Typen inkl. Eigenschaften, Checkboxes, Blöcken und Dateianhängen.
- **Suche, Backlinks, Anhänge & Export:** Volltextsuche, eingehende/ausgehende Verknüpfungen, Dateianhänge bis 10 MB sowie Export als Workspace-JSON, Objekt-Markdown und Fact-CSV.

### Frontend, Desktop & Mobile (`src`, `src-tauri`)
- **Tauri 2 Desktop (Linux) & Android-App:** Release-Builds für Fedora Linux und Android (Universal-APK) sowie PWA-Manifest für iOS/Mobile.
- **Rich-Text-Editor (TipTap):** Checklisten, Anytype-kompatible Checkboxen, Slash-Menü (`/checkbox`, `/foto`), klickbare `@`-Mentions & `[[Objekt]]`-Links, Inline-Fotos, Block-Drag-&-Reorder, Block-Kopie/Formatierung und Sticky-Toolbar.
- **Navigation & Produktivität:** Workspace-Tabs, Vor-/Zurück-History, Favoriten, filterbare Sidebar, dedizierte `TypesView` mit archivierten Typen & durchsuchbarem Emoji-Picker, Read-only Typ-Badges mit Bearbeitungsdialog, **Heute** Daily Journal mit Auto-Eigenschaften sowie Quick-Capture (`Ctrl+K`).
- **Desktop-Installationsskript:** `scripts/install-desktop.sh` für lokale Benutzerinstallation (`~/.local/bin/seshat`, Icons und `.desktop`-Starter).

### Sync-Server & Betrieb (`seshat-server`, `deployment`)
- **Self-Hosted Axum-Server:** Local-first Op-Log-Sync (HTTP Push/Pull + Live-WebSocket), Web-UI REST-API und statische PWA-Auslieferung.
- **Container-Build & Automatisierte Backups:** Multi-Stage-`Dockerfile` sowie täglicher WAL-sicherer SQLite-Online-Backup-Timer (`deployment/backup.sh`, `seshat-backup.timer`).

### AI-Integration (`tools/seshat-mcp`)
- **Seshat MCP-Server:** Lokaler stdio-MCP-Server (JSON-RPC 2.0, reine Python-3-Standardbibliothek) mit 8 Lese-/Schreib-Tools, Markdown-zu-TipTap-Konverter und automatischer Konfigurationsauflösung ohne Secrets im Repository.
