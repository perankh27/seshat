# Seshat — Benutzerhandbuch

Willkommen bei **Seshat**, deinem local-first Wissens-, Notiz-, Journal- und Zeitreihen-System.  
Dieses Handbuch erklärt alle wichtigen Konzepte, Alltags-Workflows, Integrationen und Tipps – kompakt, praxisnah und vollständig offline verfügbar.

---

## 1. Grundkonzept: Alles ist ein verbundenes Objekt

Seshat vereint klassische Notizen, strukturierte Datenbanken und bitemporale Messwerte in einem einzigen, offenen SQLite-Datenmodell:

- **Objekte (Entities):** Jede Person, jedes Haustier, jedes Projekt, jede Arztpraxis, jedes Tagesjournal oder jede Kommunikation ist ein Objekt mit Titel, Icon, Rich-Text-Notiz, Eigenschaften, Verknüpfungen und Anhängen.
- **Typen / Traits:** Ein Objekt kann **einen oder mehrere Typen** tragen (z. B. `👤 Person`, `🩺 Arzt / Praxis`, `🐕 Hund`, `💬 Kommunikation`, `📁 Projekt`). Typen bestimmen Standard-Eigenschaften, Vorlagen und besondere Rollen.
- **Eigenschaften (Prädikate):** Definieren Datentyp (`Zahl`, `Text`, `Datum`, `Ja/Nein`, `Objekt-Verweis / Relation`), zeitliches Verhalten (`Zeitreihe`, `Tagessumme`, `Zustand`, `Ereignis`, `Fixwert`), optionale Einheiten (`kg`, `g`, `min`, `€`) oder dynamische Formeln (`ƒx`).
- **Bitemporale Facts:** Jeder erfasste Wert speichert sowohl **wann etwas passiert ist** (`observed_at`, auch rückdatierbar) als auch **wann es eingetragen wurde** (`recorded_at`), plus optionale Notiz. Änderungen erfolgen verlustfrei über Soft-Retract / Superseding.
- **Local-First & Sync:** Auf Desktop und Android liegen alle Daten lokal in SQLite und funktionieren komplett offline. Optional synchronisiert der schlanke Self-Hosted `seshat-server` Änderungen live per WebSocket & Op-Log zwischen allen Geräten (inkl. Web-Oberfläche / iOS-PWA).

---

## 2. Navigation, Tabs & Split-View

### Seitenleiste & Ansichten
- **Heute / Morgen / Datums-Wähler:** Öffnet oder erstellt direkt das passende Tagesjournal (auch vorausschauend für die nächsten Tage).
- **Fließ-Journal:** Chronologischer Stream deiner Tagesjournale.
- **Tagesprotokoll & Aufgaben:** Bündelt alle Facts quer über alle Objekte, offene Journal-Aufgaben, Nextcloud-Aufgaben sowie die **Woche / Monat / Jahr**-Leseansicht.
- **Zuletzt geändert:** Schnellzugriff auf kürzlich bearbeitete Objekte (inkl. Archiv-Filter).
- **Typen:** Datenbank-Tabellenansicht pro Typ, Rollen-Konfiguration und interaktives **ERD-Schema**.
- **Eigenschaften:** Durchsuchbare, sortierbare Übersicht aller Prädikate mit Kategorie-Filtern (`Alle`, `Relationen`, `Formeln (ƒx)`, `Zeitreihen`, `Ohne Typ`) und 1-Klick-**`📑 Als Tab`**-Umschalter.

### Tabs, Verlauf & Split-View
- **Workspace-Tabs:** Öffne mehrere Objekte parallel. **Mittelklick** schließt einen Tab; Rechtsklick bietet *In Split-View öffnen*.
- **Split-View:** Über den Split-Button oben rechts kannst du zwei Ansichten oder Objekte nebeneinander bearbeiten und die Trennlinie frei verschieben (Doppelklick setzt auf 50/50 zurück).
- **Schnellsprung (`Strg+Tab`):** Wechselt wie im Editor nach zuletzt genutzten Objekten (MRU).
- **Globale Suche (`Strg+Umschalt+F`):** Durchsucht Titel, Notizen, OCR-Text aus Fotos, PDF-Text und Facts – und kann fehlende Objekte direkt aus der Suche anlegen.
- **In-Notiz-Suche (`Strg+F`):** Durchsucht die aktuell fokussierte Notiz – im **Split-View** automatisch in der linken **oder rechten** Hälfte, je nachdem welches Fenster den Fokus hat.

---

## 3. Rich-Text-Editor, Blöcke & Mermaid-Diagramme

### Slash-Befehle (`/`) & „Block einfügen“
Tippe **`/`** am Zeilenanfang (oder klicke auf **`+ Block`** in der Toolbar bzw. auf das **`+`** links neben einem Block), um das Block-Menü zu öffnen:

| Befehl | Funktion |
| --- | --- |
| `/checkbox` | Abhakbare Aufgabenliste einfügen |
| `/foto` | Bild/Foto hochladen, inline anzeigen & optional per Offline-OCR texterkennen |
| `/objekt` | Neues echtes Objekt anlegen & live inline einbetten |
| `/kommunikation` | Neue Kommunikation mit Richtung, Kontakt & Uhrzeit live einbetten |
| `/fact` | Messwert oder Ereignis direkt im Text protokollieren |
| `/tabelle` | Strukturierte Tabelle (3×3) mit Zeilen-/Spalten-Werkzeugen |
| `/toggle` | Einklappbarer Abschnitt für lange Details |
| `/callout` | Farbige Hinweis-, Tipp- oder Warnbox |
| `/mermaid` | Interaktives **Mermaid-Diagramm** einfügen |
| `/datum`, `/uhrzeit` | Aktuelles Datum / Uhrzeit im frei wählbaren Format einfügen |
| `/link` | Hyperlink setzen oder alle URLs im Dokument automatisch verlinken |

### Blöcke verschieben, kopieren, einfügen & Mehrfachauswahl
- **Linker Block-Rand (`+` und `⋮⋮`):**
  - Klick auf **`+`** legt direkt darunter einen neuen Block an und öffnet das `/`-Menü.
  - Ziehen an **`⋮⋮`** ordnet Blöcke per Drag & Drop neu an.
  - Klick auf **`⋮⋮`** öffnet das Block-Menü: Format ändern, **Block markieren**, **Mehrere Blöcke auswählen**, **Block kopieren**, **Block ausschneiden**, **Block einfügen** (fügt kopierte Blöcke inkl. Struktur wie Checkboxen, Callouts oder Diagramme direkt darunter ein), **Neuer Block darunter**, Nach oben/unten, In ein anderes Tagesjournal verschieben, Duplizieren und Löschen.
- **Mehrfachauswahl im Notiztext verschieben:** Markiere einfach mehrere Zeilen, Absätze oder Checkboxen im Text und drücke **`Alt+↑`** / **`Alt+↓`** (oder klicke **`↑`** / **`↓`** in der Toolbar). Der gesamte markierte Bereich wandert geschlossen nach oben oder unten und bleibt dabei markiert.
- **Block-Mehrfachauswahl-Modus (`Blöcke` in der Toolbar):** Ideal für größere Umstrukturierungen oder am Smartphone – markiere mehrere Blöcke per Klick/Tippen, formatiere, kopiere, füge ein oder verschiebe sie gemeinsam auf einen anderen Tag.

### Verknüpfungen (`@` und `[[…]]`) & Inline-Eigenschaften (`@Objekt #Eigenschaft`)
- Tippe **`@Name`** oder **`[[Name]]`**, um andere Objekte zu verlinken (oder noch nicht vorhandene direkt anzulegen). Backlinks erscheinen automatisch auf dem Zielobjekt.
- Tippe **`@Objekt #Eigenschaft`** (z. B. `@Luna #Gewicht`, `@Luna #Beobachtung` oder `@Luna #Futtermenge`), um ein **Inline-Eingabefeld** direkt im Text oder in einer Checkbox einzufügen:
  - Für **Freitext-Eigenschaften** (z. B. `Beobachtung`) öffnet sich eine mehrzeilige, mitwachsende Textarea (`Enter` speichert, `Umschalt+Enter` macht einen Zeilenumbruch).
  - Für **Zahlen-Eigenschaften** (z. B. `Futtermenge`, `Gewicht`) stehen ein Mengenfeld und ein direktes **`Sorte / Notiz`**-Feld nebeneinander. Du kannst auch nur eine Notiz ohne Zahl speichern (z. B. `ausnahmsweise etwas Rindfleisch`).
  - Nach dem Speichern wird eine umschließende Checkbox automatisch abgehakt. Über das **✏️-Symbol** (oder Doppelklick) lässt sich der Eintrag jederzeit nachträglich korrigieren, ohne Duplikate anzulegen.

### Mermaid-Diagramme
Seshat rendert **Mermaid-Diagramme komplett offline** direkt im Editor und in allen Leseansichten:
- Einfügen über **`/mermaid`**, das **Mermaid-Symbol** in der Toolbar oder durch Tippen von ```` ```mermaid ```` + Leerzeichen.
- Im Block-Kopf wechselst du zwischen **Diagramm**, **Split (Code + Live-Vorschau)** und **Code** und kannst aus **8 Vorlagen** wählen (Flowchart, Sequenz, Mindmap, Timeline, Zustand, Gantt, ER-Diagramm, Kreisdiagramm).
- Das Design passt sich automatisch an Hell-/Dunkelmodus an; das Vergrößern-Symbol öffnet eine **Vollbild-Ansicht**. Beim Markdown-Export werden Diagramme als Standard-```` ```mermaid ````-Codeblock ausgegeben.

```mermaid
flowchart LR
    A[Notiz im Journal] --> B{Strukturieren?}
    B -->|Messwert| C["@Objekt #Eigenschaft"]
    B -->|Verknüpfung| D["@Objekt / Relation"]
    B -->|Prozess| E[Mermaid-Diagramm]
```

---

## 4. Eigenschaften, Zeitreihen, Formeln & eigene Objekt-Tabs

### Die 5 zeitlichen Modi
| Modus | Ideal für | Verhalten |
| --- | --- | --- |
| **Zeitreihe (`timeseries`)** | Gewicht, Blutdruck, Stromzähler | Verlaufskurve, Sparkline, Delta zum Vorwert, Ø / Min / Max |
| **Tagessumme (`cumulative`)** | Futtermenge, Wasser, Gassi, Lernzeit | Summiert alle Zahlenwerte pro Tag (Balkendiagramm + Tages-Aufschlüsselung) |
| **Zustand (`snapshot`)** | Adresse, Status, Beruf | Zeigt aktuellen Stand, behält frühere Zustände in der Historie |
| **Ereignis (`event`)** | Beobachtung, Arztbesuch, Wartung | Chronologisches Ereignisprotokoll mit Zeitstempel |
| **Fixwert (`fixed`)** | Geburtsdatum, Rasse, Seriennummer | Genau ein aktiver Wert; Korrekturen ersetzen den alten sauber |

### Flexible Eingabe bei Zahlen & Tagessummen (z. B. Futtermenge)
Bei numerischen Eigenschaften reicht oft eine bloße Zahl nicht aus. Seshat unterstützt daher überall **Zahl + Sorte/Notiz** sowie **reine Text-Ausnahmen**:
- `100g Dose Sorte 1` → speichert `100 g` mit Notiz `Dose Sorte 1`
- `120 Dose Sorte 2` → speichert `120 g` mit Notiz `Dose Sorte 2` (Tagessumme: `220 g`)
- `ausnahmsweise etwas Rindfleisch` → speichert eine reine Textnotiz **ohne** künstliche `0`, sichtbar in der Tages-Aufschlüsselung und im Verlauf, ohne die numerische Tagessumme zu verfälschen.

### Nachträgliches Bearbeiten von Einträgen
Jeder erfasste Fact (z. B. eine Beobachtung, Futtermenge oder ein Gewicht) lässt sich über das **✏️-Symbol** direkt inline bearbeiten (Wert/Freitext, Datum & Uhrzeit, Notiz) – im Verlaufs-Tab, im Diagramm-Dialog, unter *Letzte Facts*, im *Tagesprotokoll* und direkt im Inline-Chip.

### Eigenschaften & Relationen als eigenen Tab am Objekt einblenden (`📑 Als Tab`)
Du kannst jede **Relation** (z. B. `Kontakt` → Tab `💬 Kommunikation` bei Personen, Firmen & Ärzten) **und jede Verlaufs-Eigenschaft** (z. B. `📝 Beobachtung`, `🥣 Futtermenge`, `⚖️ Gewicht`) als eigenen Tab direkt am Objekt anzeigen:
1. Öffne links **`Eigenschaften`** und suche die gewünschte Eigenschaft (z. B. `Beobachtung` oder `Kontakt`).
2. Klicke in der Tabelle direkt auf **`📑 Als Tab`** → der Status wechselt auf **`📑 Tab aktiv`**.
   *(Alternativ im Eigenschafts-Dialog das Häkchen bei „Als eigenen Tab auf Objekten anzeigen“ setzen oder im Diagramm-Dialog auf `📑 Als Objekt-Tab anzeigen` klicken.)*
3. Bei Relationen (wie `Kontakt`) unter **Ziel-Typen für Verknüpfung** prüfen, dass die gewünschten Ziel-Typen (z. B. `Person`, `Firma`, `Arzt / Praxis` – oder *Alle erlauben*) aktiv sind. Optional kannst du ein **Inverses Label** vergeben (z. B. `Kommunikation`).

Im **Eigenschaften-Verlauf-Tab** erhältst du direkt am Objekt:
- ein eigenes Eingabeformular (inkl. mehrzeiliger Textarea bzw. Menge + Sorte/Notiz + Zeitpunkt),
- eine Suchleiste für ältere Einträge,
- bei Tagessummen eine übersichtliche **Tages-Gruppierung mit Tagessumme (`∑`)**,
- **Bearbeiten (✏️)**, **Löschen (🗑️)** und **CSV-Export**.

### Berechnete Formeln (`ƒx`)
Unter **Eigenschaften → Neue Eigenschaft → Dynamisch berechnet (`ƒx`)** kannst du automatisch berechnete Felder anlegen:
- `age(geburtsdatum)` — aktuelles Alter in Jahren
- `age_text(geburtsdatum)` — ausgeschriebenes Alter (z. B. *9 Monate* oder *4 Jahre, 2 Monate*)
- `days_until_anniversary(geburtsdatum)` — Tage bis zum nächsten Geburtstag/Jahrestag
- `days_since(slug)` / `days_until(slug)` — Tage seit bzw. bis zu einem Datumsfeld
- Eigene Rechenformeln wie `gewicht / ((groesse / 100) * (groesse / 100))`

### Quick-Capture (`Strg+K`)
Für blitzschnelle Eingaben von überall:
- `Luna gewicht 11,45 gestern Tierarzt-Waage` → Messwert mit relativem Datum & Notiz
- `Luna futter 180 Dose Sorte 1` → addiert sofort zur heutigen Tagessumme inkl. Notiz

---

## 5. Typen, Rollen & Kommunikation

Unter **Einstellungen → Struktur & Journal** (oder direkt beim Bearbeiten eines Typs unter **Typen**) legst du fest, welche Typen besondere Rollen übernehmen:
- **📓 Journal-Typ:** Haupttyp für Tagesjournale (Sticky-Datumsleiste, Immich-Fotos, offene Aufgaben).
- **💬 Kommunikations-Typ:** Zieltyp für 1-Klick-Kommunikation, E-Mail- und WhatsApp-Importe.
- **📇 Kontakt-fähige Typen** (z. B. `Person`, `Firma`, `Arzt / Praxis`):
  - Aktiviert auf diesen Objekten den 1-Klick-Button **`💬 Kommunikation protokollieren`** (öffnet den Dialog direkt mit **vorausgefülltem Kontakt** und heutigem Datum).
  - Aktiviert **CardDAV-Kontakt-Sync** und sauberes Kontakt-Matching bei Live-Embeds & Importen.
- **📅 Automatische Tagesjournal-Tabs:** Ausgewählte Typen (z. B. `Kommunikation`, `Überweisungen`, `Pakete`) erscheinen automatisch als eigener Tab im Tagesjournal des passenden Datums.

---

## 6. Tagesjournal, Aufgaben & Protokoll

- **Kompakte Journal-Leiste:** Mit `‹` / `›`, klickbarem Datum, **`Heute`** und dem `⋯`-Menü navigierst du schnell durch Tage.
- **`☑ Offen`-Tab:** Sammelt alle unerledigten Checkbox-Aufgaben der letzten Tage. Du kannst sie dort direkt abhaken, auf heute verschieben oder per Mehrfachauswahl umplanen (inkl. Rückgängig).
- **`📷 Fotos`-Tab:** Zeigt (bei angebundenem Immich) automatisch alle Fotos dieses Tages mit Lightbox und 1-Klick-Einfügen in die Notiz.
- **Tagesprotokoll → Woche / Monat / Jahr:** Reine, ablenkungsfreie Leseansicht deiner Journal-Notizen über längere Zeiträume mit Volltextfilter und Monats-Sprungleiste.

---

## 7. Integrationen & Importe

Alle Server-Integrationen werden zentral unter **Einstellungen** konfiguriert und über **`Verbindung testen`** geprüft:

- **Nextcloud CalDAV:** Synchronisiert `@`-verlinkte Journal-Checkboxen bidirektional mit Nextcloud-Aufgaben und trägt Geburtstage jährlich wiederkehrend in deinen Kalender ein.
- **Nextcloud CardDAV:** Bidirektionaler Kontakt-Abgleich für Personen, Firmen & Praxen (inkl. korrekter Firmen-vCards für Android/DAVx5).
- **Immich:** Zeigt passende Tagesfotos direkt im Tab `📷 Fotos` jedes Tagesjournals.
- **Selektiver E-Mail-Import (IMAP / `.eml`):**
  - Importiere einzelne `.eml`-Dateien per Drag & Drop oder verbinde ein IMAP-Postfach (automatisch per **IMAPS / SSL/TLS auf Port 993**).
  - **Konzept des Quell-Ordners:** Lege in deinem Mailprogramm einen Ordner (Standard: **`Seshat`**) an und verschiebe nur die E-Mails hinein, die du archivieren möchtest. So bleibt Seshat frei von Newslettern & Spam. *(Hinweis: Anbieter wie T-Online oder Gmail verlangen für IMAP ein separates App-/E-Mail-Passwort.)*
- **WhatsApp-Chat-Import:** Exportiere einen Chat am Smartphone (*Mehr → Chat exportieren*, `.zip` oder `.txt`) und importiere ihn – Seshat bündelt Nachrichten pro aktivem Tag als `Kommunikation` und dedupliziert bei späteren Exporten.
- **Bankdaten-Import (CSV & CAMT.052/053):** Erstellt `Überweisung`-Objekte und markiert sie standardmäßig als **`🔒 Sensible Daten`**.
- **Obsidian- & Anytype-Importer:** Übernimmt ganze Vaults/Exporte inkl. Wiki-Links, Frontmatter, Typen und Anhängen.
- **Audio-Transkription & Offline-OCR:** Sprachnotizen lassen sich über lokalen Whisper-Server (oder optional Gemini) transkribieren; Bilder werden lokal per Tesseract OCR (`deu+eng`) durchsuchbar.
- **Browser-Extension (`seshat-archiver`):** Webseiten-Clipping sowie 1-Klick-Archivierung von KI-Chats (Gemini, ChatGPT, Claude, Perplexity).

---

## 8. Privatsphäre & Dual-KI (`🔒 Sensible Daten`)

Seshat trennt normale und vertrauliche Daten strikt (**Fail-Closed**):
- Jedes Objekt (oder ganze Typen wie `Konto`, `Überweisung`, `Gesundheit`) kann über die System-Eigenschaft **`🔒 Sensible Daten`** geschützt werden.
- **Cloud-KI, Cloud-OCR und Cloud-Transkription sind für sensible Objekte strikt blockiert (`403`)** – es gibt keinen stillen Fallback in die Cloud.
- Unter **Einstellungen → KI (Sensible Daten / Lokal)** kannst du ein eigenes lokales **Ollama**-Modell konfigurieren, das ausschließlich im eigenen Netz läuft und auch sensible Daten privat auswerten darf.

---

## 9. Sync, Konflikte, Backup & MCP

- **Live-Sync & Konflikt-Auflösung:** Geräte synchronisieren atomare Operationen (Op-Log) über deinen `seshat-server`. Bearbeiten zwei Geräte offline unterschiedliche Stellen derselben Notiz, führt Seshat sie automatisch zusammen. Bei echten Überlappungen bleibt nichts verloren – ein Banner bietet den visuellen Vergleich (*Beide behalten* oder eine Version wählen).
- **Versionshistorie:** Über **`Historie`** in der Toolbar oder in der Objekt-Fußzeile siehst du frühere Stände jeder Notiz und kannst sie wiederherstellen.
- **Export & Backup:** Unter **Datei → Export / Backup** exportierst du den gesamten Workspace als **ZIP-Vollbackup (inkl. aller Bilder/Anhänge)**, JSON, Markdown oder CSV.
- **MCP-Server (`tools/seshat-mcp`):** Ermöglicht lokalen KI-Assistenten strukturierten Lese-/Schreibzugriff auf Objekte, Tagesjournale und Facts.

---

## 10. Bedienung auf dem Handy (Touch) & Tastenkürzel (Desktop)

### Handy / Tablet (Touch)

Auf Smartphones gibt es keine Funktionstasten wie `F1`. Die wichtigsten Aktionen findest du direkt in der unteren Navigationsleiste:

| Bereich / Geste | Aktion |
| --- | --- |
| **Journal** | Heutiges Tagesjournal öffnen |
| **Suchen** | Globale Suche über Objekte, Texte, Anhänge & Facts |
| **Erfassen** | Quick-Capture (Messwert oder Notiz direkt speichern) |
| **Zuletzt** (tippen / lang drücken) | Zurück zum vorigen Objekt · **Lang drücken:** Liste der letzten 5 Seiten |
| **Mehr → Hilfe** | Dieses Benutzerhandbuch & Touch-Übersicht öffnen |
| **Mehr → Neues Objekt / Archiv / Über** | Objekte verwalten, Archiv öffnen, App-Version & Updates prüfen |
| **Block-Aktionen im Editor** | Über das Block-Menü (Kopieren, Duplizieren, Verschieben, Mehrfachauswahl) |
| **Webseite übernehmen (Android)** | Im Browser **Teilen → Seshat** (clippt die Seite direkt in Seshat) |

### Desktop (Tastenkürzel, Standard)

Auf dem Desktop lassen sich alle Tastenkürzel unter **Hilfe → Tastenkürzel einrichten…** frei anpassen:

| Aktion | Tastenkürzel |
| --- | --- |
| Quick-Capture (Fact erfassen) | `Strg+K` |
| Globale Suche | `Strg+Umschalt+F` |
| In aktueller Notiz suchen (inkl. Split-View-Fokus) | `Strg+F` |
| Schnellsprung (letzte Objekte) | `Strg+Tab` |
| Heutiges / Morgiges Journal | `Strg+J` / `Strg+Umschalt+J` |
| Zeile oder Text-Mehrfachauswahl nach oben / unten | `Alt+↑` / `Alt+↓` |
| Block kopieren / ausschneiden / duplizieren | über Block-Menü oder eigene Shortcuts |
| Hilfe & Handbuch | `F1` |
