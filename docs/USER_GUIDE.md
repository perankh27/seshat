# Seshat — User Guide

Welcome to **Seshat**, your local-first personal knowledge, journaling, and bitemporal time-series hub.  
This guide covers all core concepts, daily workflows, integrations, and tips — concise, practical, and fully available offline.

---

## 1. Core Concepts: Everything Is a Connected Entity

Seshat unifies free-form notes, structured databases, and bitemporal measurements in a single open SQLite data model:

- **Objects (Entities):** Every person, pet, project, doctor's office, daily journal, or communication log is an object with a title, icon, rich-text note, properties, links, and attachments.
- **Types / Traits:** Any object can carry **one or multiple types** (e.g. `👤 Person`, `🩺 Doctor / Clinic`, `🐕 Dog`, `💬 Communication`, `📁 Project`). Types define default properties, note templates, and special workspace roles.
- **Properties (Predicates):** Define data type (`Number`, `Text`, `Date`, `Yes/No`, `Object reference / Relation`), temporal mode (`Time series`, `Daily total`, `Status`, `Event`, `Fixed`), optional units (`kg`, `g`, `min`, `€`), or dynamic formulas (`ƒx`).
- **Bitemporal Facts:** Every recorded fact stores both **when it happened** (`observed_at`, supports backdating) and **when it was recorded** (`recorded_at`), plus an optional note. Corrections are non-destructive via soft-retraction and superseding.
- **Local-First & Sync:** Desktop and Android store everything locally in SQLite and work 100% offline. Optionally, pair with the lightweight self-hosted `seshat-server` for instant WebSocket & op-log sync across all devices (including Web UI / iOS PWA).

---

## 2. Navigation, Tabs & Split View

### Sidebar & Views
- **Today / Tomorrow / Date Picker:** Opens or creates the corresponding daily journal (including planning ahead for future days).
- **Journal Stream:** Continuous scrollable feed of your daily journals.
- **Daily Log & Tasks:** Combines all facts across all objects, open journal tasks, Nextcloud tasks, and **Week / Month / Year** note reader views.
- **Recently Modified:** Quick access to recently edited objects (with archive filter).
- **Types:** Database table view per type, role configuration, and interactive **ERD Schema** diagram.
- **Properties:** Searchable, sortable table of all predicates with category filters (`All`, `Relations`, `Formulas (ƒx)`, `Time series`, `Unassigned`) and 1-click **`📑 Show tab`** toggle.

### Tabs, History & Split View
- **Workspace Tabs:** Keep multiple objects open in parallel. **Middle-click** closes a tab; right-click offers *Open in Split View*.
- **Split View:** Click the split toggle in the top right to edit two views or objects side by side, and drag the divider to resize (double-click resets to 50/50).
- **Quick Switch (`Ctrl+Tab`):** Jumps between most-recently-used objects (MRU).
- **Global Search (`Ctrl+Shift+F`):** Searches titles, notes, image OCR text, PDF text, and facts — and lets you create missing objects straight from search.
- **Find in Note (`Ctrl+F`):** Searches inside the currently focused note — in **Split View**, automatically targets either the left **or right** pane based on focus.

---

## 3. Rich-Text Editor, Blocks & Mermaid Diagrams

### Slash Commands (`/`) & Insert Block
Type **`/`** at the start of a line (or click **`+ Block`** in the toolbar, or the **`+`** button next to any block) to open the *Insert block* menu:

| Command | Action |
| --- | --- |
| `/checkbox` | Insert a checkable task list |
| `/photo` | Upload an image, show inline, and optionally run offline OCR |
| `/object` | Create a real searchable object & embed it live inline |
| `/communication` | Embed a new Communication object with direction, contact & time |
| `/fact` | Record a measurement or event inline |
| `/table` | Insert a structured 3×3 table with row/column tools |
| `/toggle` | Collapsible details section |
| `/callout` | Highlighted info, tip, or warning box |
| `/mermaid` | Insert an interactive **Mermaid diagram** |
| `/date`, `/time` | Insert current date/time using your customizable format |
| `/link` | Insert a hyperlink or auto-link all plain URLs in the note |

### Moving, Copying, Pasting & Multi-Selecting Blocks
- **Left Block Gutter (`+` and `⋮⋮`):**
  - Click **`+`** to insert a fresh block directly below and open the `/` menu.
  - Drag **`⋮⋮`** to reorder blocks smoothly.
  - Click **`⋮⋮`** for the Block Menu: change format, **Select block**, **Select multiple blocks**, **Copy block**, **Cut block**, **Paste block** (pastes copied blocks below while preserving rich structure like checkboxes, callouts, tables, or Mermaid diagrams), **Insert block below**, Move up/down, Move to another daily journal, Duplicate, and Delete.
- **Move Multi-Line Text Selections Up/Down:** Select multiple lines, paragraphs, or checkboxes in your note and press **`Alt+↑`** / **`Alt+↓`** (or click **`↑`** / **`↓`** in the toolbar). The entire selected passage moves together while keeping your text selection intact for repeated moves.
- **Block Multi-Select Mode (`Blocks` in toolbar):** Great for bulk reorganization or touch devices — tap multiple blocks to format, copy, paste, or move them to another day together.

### Links (`@` and `[[…]]`) & Inline Properties (`@Object #Property`)
- Type **`@Name`** or **`[[Name]]`** to link objects (or create-and-link on the fly). Backlinks are maintained automatically.
- Type **`@Object #Property`** (e.g. `@Luna #Weight`, `@Luna #Observation`, or `@Luna #Food`) to insert an **inline input chip** directly in text or inside a checkbox:
  - **Free-text properties** (e.g. `Observation`) open a generous, auto-growing multiline textarea (`Enter` saves, `Shift+Enter` adds a newline).
  - **Numeric properties** (e.g. `Food`, `Weight`) provide both an amount field and a companion **`Variety / note`** field right next to it — and also accept note-only entries without a number (e.g. `some beef as a treat`).
  - Saving automatically checks off an enclosing task checkbox. Click the **✏️** icon (or double-click) anytime to edit without creating duplicates.

### Mermaid Diagrams
Seshat renders **Mermaid diagrams 100% offline** in both the editor and all read-only views:
- Insert via **`/mermaid`**, the **Mermaid toolbar button**, or by typing ```` ```mermaid ```` + Space.
- Switch between **Preview**, **Split (Code + Live Preview)**, and **Code** right in the block header, and pick from **8 built-in templates** (Flowchart, Sequence, Mindmap, Timeline, State, Gantt, ER, Pie).
- Diagrams automatically follow Light/Dark mode, include a **fullscreen zoom** modal, and export as standard ```` ```mermaid ```` Markdown fences.

```mermaid
flowchart LR
    A[Journal Note] --> B{Structure it?}
    B -->|Measurement| C["@Object #Property"]
    B -->|Link| D["@Object / Relation"]
    B -->|Process| E[Mermaid Diagram]
```

---

## 4. Properties, Time-Series, Formulas & Object Tabs

### The 5 Temporal Modes
| Mode | Best for | Behavior |
| --- | --- | --- |
| **Time series (`timeseries`)** | Weight, blood pressure, meter readings | Trend chart, sparkline, delta from previous, Avg / Min / Max |
| **Daily total (`cumulative`)** | Food amount, water, walks, focus time | Sums numeric values per day (bar chart + daily breakdown) |
| **Status (`snapshot`)** | Address, status, job | Shows latest state while keeping full history |
| **Event (`event`)** | Observations, vet visits, maintenance | Chronological event log with timestamps |
| **Fixed (`fixed`)** | Birthday, breed, serial number | Single active value; corrections cleanly supersede the old one |

### Flexible Numeric & Daily-Total Input (e.g. Food Amount)
When tracking things like pet food, a bare number isn't always enough. Everywhere in Seshat, numeric properties support **number + detail/note** as well as **note-only exceptions**:
- `100g Brand 1 can` → records `100 g` with note `Brand 1 can`
- `120 Brand 2 can` → records `120 g` with note `Brand 2 can` (daily total: `220 g`)
- `some beef as an exception` → records a pure text note **without** needing a fake `0`, shown in the daily breakdown and history without skewing numeric totals.

### Editing Recorded Entries
Every recorded fact (observation, feeding, weight, etc.) can be edited inline via the **✏️** button (value/free text, date & time, note) — inside the Property History Tab, Chart Dialog, *Recent facts*, *Daily Log*, and inline editor chips.

### Showing Properties & Relations as Dedicated Object Tabs (`📑 Show tab`)
Any **relation** (e.g. `Contact` → `💬 Communication` tab on Persons, Companies & Clinics) **and any regular property** (e.g. `📝 Observation`, `🥣 Food`, `⚖️ Weight`) can appear as its own tab directly on objects:
1. Open **`Properties`** in the sidebar and search for the property (e.g. `Observation` or `Contact`).
2. Click **`📑 Show tab`** right in the table → it switches to **`📑 Tab on`**.
   *(Alternatively enable "Show as dedicated tab on objects" in the property edit dialog, or click `📑 Show as object tab` inside the property chart dialog.)*
3. For relations (like `Contact`), verify **Target types** include the desired types (e.g. `Person`, `Company`, `Doctor / Clinic` — or *Allow all*). Optionally set an **Inverse label** (e.g. `Communication`).

Inside a **Property History Tab**, you get:
- a dedicated quick-add form (multiline textarea for text, or amount + variety/note + timestamp for numbers),
- instant search across older entries,
- **day-grouped entries with daily totals (`∑`)** for cumulative properties,
- inline **Edit (✏️)**, **Delete (🗑️)**, and **CSV export**.

### Computed Formulas (`ƒx`)
Under **Properties → New property → Dynamically computed (`ƒx`)**, create live derived fields:
- `age(birthday)` — current age in years
- `age_text(birthday)` — human-readable age (e.g. *9 months* or *4 years, 2 months*)
- `days_until_anniversary(birthday)` — countdown to next birthday/anniversary
- `days_since(slug)` / `days_until(slug)` — days since/until any date property
- Custom arithmetic expressions such as `weight / ((height / 100) * (height / 100))`

### Quick Capture (`Ctrl+K`)
Fast logging from anywhere in the app:
- `Luna weight 11.45 yesterday vet scale` → measurement with relative date & note
- `Luna food 180 Brand 1 can` → adds straight to today's daily total with note

---

## 5. Types, Workspace Roles & Communication

In **Settings → Structure & Journal** (or directly on a type under **Types**), assign special roles without complex inheritance:
- **📓 Journal type:** Primary daily journal type (sticky date bar, Immich photos, open tasks).
- **💬 Communication type:** Target type for 1-click communication logging, email, and WhatsApp imports.
- **📇 Contact-capable types** (e.g. `Person`, `Company`, `Doctor / Clinic`):
  - Enables the 1-click **`💬 Log communication`** button on those objects (opens the dialog with the **contact and today's date visibly prefilled**).
  - Enables **CardDAV contact sync** and smart contact matching for live embeds & imports.
- **📅 Automatic Daily Journal Tabs:** Selected types (e.g. `Communication`, `Transfers`, `Parcels`) automatically appear as tabs in each matching day's journal.

---

## 6. Daily Journal, Tasks & Daily Log

- **Compact Sticky Journal Bar:** Navigate effortlessly with `‹` / `›`, clickable date picker, **`Today`**, and the `⋯` menu.
- **`☑ Open` Tab:** Surfaces open carryover checkboxes from recent days — check off, move to today, or bulk-reschedule with undo.
- **`📷 Photos` Tab:** When connected to Immich, shows that day's photos with lightbox and 1-click insert into the note.
- **Daily Log → Week / Month / Year:** Distraction-free note reader across longer timeframes with text filtering and month jump bar.

---

## 7. Integrations & Importers

Configure and test all server integrations under **Settings → Test connection**:

- **Nextcloud CalDAV:** Bidirectional sync of `@`-linked journal tasks with Nextcloud Tasks, plus recurring yearly birthday calendar events.
- **Nextcloud CardDAV:** Bidirectional contact sync for Persons, Companies & Clinics (proper company vCards for Android/DAVx5).
- **Immich:** Daily photo strip inside every daily journal's `📷 Photos` tab.
- **Selective Email Import (IMAP / `.eml`):**
  - Drag & drop `.eml` files or connect an IMAP mailbox (automatically uses **IMAPS / SSL/TLS on port 993**).
  - **Selective folder workflow:** Create a dedicated folder (default: **`Seshat`**) in your mail client and move only the emails you want archived into it — keeping newsletters and spam out of Seshat. *(Note: providers like Gmail or T-Online require a dedicated app/email password for IMAP.)*
- **WhatsApp Chat Importer:** Export a chat on your phone (*More → Export chat*, `.zip` or `.txt`) and import it — Seshat groups messages per active day as `Communication` objects and deduplicates future exports.
- **Bank Statement Importer (CSV & CAMT.052/053):** Creates `Transfer` objects automatically marked as **`🔒 Sensitive Data`**.
- **Obsidian & Anytype Importers:** Import full vaults/exports including wiki-links, frontmatter, types, and attachments.
- **Audio Transcription & Offline OCR:** Transcribe voice notes via local Whisper server (or optional Gemini fallback); images are indexed locally via Tesseract OCR (`deu+eng`).
- **Browser Extension (`seshat-archiver`):** Web clipping plus 1-click archiving of AI chats (Gemini, ChatGPT, Claude, Perplexity).

---

## 8. Privacy & Dual-AI (`🔒 Sensitive Data`)

Seshat enforces strict **fail-closed** privacy boundaries:
- Mark individual objects (or entire types like `Bank Account`, `Transfer`, `Health`) with the built-in **`🔒 Sensitive Data`** property.
- **Cloud LLMs, Cloud OCR, and Cloud transcription are strictly blocked (`403`)** for sensitive objects — with zero silent cloud fallback.
- Under **Settings → AI (Sensitive / Local)**, configure a dedicated local **Ollama** model that stays entirely on your own network and can safely analyze sensitive records.

---

## 9. Sync, Conflicts, Backup & MCP

- **Live Sync & Conflict Resolution:** Devices exchange atomic operations (op-log) via `seshat-server`. Non-overlapping offline edits merge automatically; true overlapping edits preserve both versions with a visual resolution banner.
- **Revision History:** Click **`History`** in the toolbar or object footer to inspect and restore earlier note versions.
- **Export & Backup:** Under **File → Export / Backup**, export your entire workspace as a **Full ZIP backup (including all binary attachments)**, JSON, Markdown, or CSV.
- **MCP Server (`tools/seshat-mcp`):** Gives local AI agents structured read/write access to objects, daily journals, and facts.

---

## 10. Mobile Touch Controls & Desktop Shortcuts

### Phone / Tablet (Touch)

Mobile devices do not have function keys like `F1`. Key actions are directly available from the bottom navigation bar:

| Control / Gesture | Action |
| --- | --- |
| **Journal** | Open today's daily journal |
| **Search** | Global search across objects, notes, attachments & facts |
| **Capture** | Open Quick Capture to log a measurement or note |
| **Switch** (tap / long press) | Jump back to previous object · **Long press:** show last 5 pages |
| **More → Help** | Open this User Guide & touch overview |
| **More → New object / Archive / About** | Manage objects, browse archive, check app version & updates |
| **Editor block actions** | Via the Block Menu (copy, duplicate, move, multi-select) |
| **Save web page (Android)** | In the browser, tap **Share → Seshat** to clip the page |

### Desktop (Keyboard Shortcuts, Defaults)

On desktop, customize any shortcut anytime under **Help → Configure shortcuts…**:

| Action | Shortcut |
| --- | --- |
| Quick Capture (record fact) | `Ctrl+K` |
| Global search | `Ctrl+Shift+F` |
| Find in current note (follows Split View focus) | `Ctrl+F` |
| Quick switch (recent objects) | `Ctrl+Tab` |
| Today's / Tomorrow's journal | `Ctrl+J` / `Ctrl+Shift+J` |
| Move line or multi-line text selection up / down | `Alt+↑` / `Alt+↓` |
| Copy / cut / duplicate block | via Block Menu or custom shortcuts |
| Help & User Guide | `F1` |
