import { getLocale, type Locale } from "../i18n";

export type ShortcutCategory = "general" | "journal" | "views" | "editor" | "block";

export type EditorShortcutActionId =
  | "insertDate"
  | "insertTime"
  | "insertLink"
  | "insertImage"
  | "insertMention"
  | "insertInlineFact"
  | "jumpStart"
  | "jumpEnd"
  | "toggleAutoJumpEnd"
  | "blockCopy"
  | "blockCut"
  | "blockMoveUp"
  | "blockMoveDown"
  | "blockMoveToTomorrow"
  | "blockMoveToDate"
  | "blockDuplicate"
  | "blockDelete"
  | "blockFormatParagraph"
  | "blockFormatH1"
  | "blockFormatH2"
  | "blockFormatH3"
  | "blockFormatTaskList"
  | "blockFormatBulletList"
  | "blockFormatBlockquote";

export type ShortcutActionId =
  | "quickCapture"
  | "search"
  | "findInNote"
  | "todayJournal"
  | "tomorrowJournal"
  | "newObject"
  | "newType"
  | "openRecent"
  | "openTimeline"
  | "openTypes"
  | "openPredicates"
  | "openHistory"
  | "goBack"
  | "goForward"
  | "openImport"
  | "openExport"
  | "triggerSync"
  | "openSync"
  | "openHelp"
  | "openShortcuts"
  | "openAbout"
  | EditorShortcutActionId;

export const EDITOR_SHORTCUT_ACTION_IDS: EditorShortcutActionId[] = [
  "insertDate",
  "insertTime",
  "insertLink",
  "insertImage",
  "insertMention",
  "insertInlineFact",
  "jumpStart",
  "jumpEnd",
  "toggleAutoJumpEnd",
  "blockCopy",
  "blockCut",
  "blockMoveUp",
  "blockMoveDown",
  "blockMoveToTomorrow",
  "blockMoveToDate",
  "blockDuplicate",
  "blockDelete",
  "blockFormatParagraph",
  "blockFormatH1",
  "blockFormatH2",
  "blockFormatH3",
  "blockFormatTaskList",
  "blockFormatBulletList",
  "blockFormatBlockquote",
];

export interface ShortcutActionDef {
  id: ShortcutActionId;
  category: ShortcutCategory;
  label: string;
  description: string;
  defaultBinding: string;
}

export const SHORTCUT_CATEGORY_LABELS: Record<ShortcutCategory, string> = {
  general: "Allgemein, Suche & Datei-Menü",
  journal: "Journal & Erfassen",
  views: "Ansichten & Verlauf",
  editor: "Notiz-Editor",
  block: "Block-Menü (aktueller Block im Editor)",
};

export const SHORTCUT_CATEGORY_LABELS_EN: Record<ShortcutCategory, string> = {
  general: "General, Search & File Menu",
  journal: "Journal & Capture",
  views: "Views & History",
  editor: "Note Editor",
  block: "Block Menu (current block in editor)",
};

export function getShortcutCategoryLabel(
  category: ShortcutCategory,
  locale: Locale = getLocale(),
): string {
  return locale === "en"
    ? SHORTCUT_CATEGORY_LABELS_EN[category]
    : SHORTCUT_CATEGORY_LABELS[category];
}

const SHORTCUT_EN_META: Record<ShortcutActionId, { label: string; description: string }> = {
  search: { label: "Global search (Workspace)", description: "Search entire workspace for objects, facts, and attachments" },
  findInNote: { label: "Find in current object", description: "Open search bar inside the currently opened note or journal" },
  openImport: { label: "Import (Anytype)…", description: "Open Anytype import dialog (Desktop)" },
  openExport: { label: "Export / Full backup…", description: "Open export dialog (ZIP, JSON, Markdown, CSV)" },
  triggerSync: { label: "Sync now", description: "Trigger a manual sync with the server (Desktop)" },
  openSync: { label: "Sync settings…", description: "Open server & sync configuration (Desktop)" },
  openShortcuts: { label: "Configure shortcuts…", description: "Open keyboard shortcuts configuration dialog" },
  openHelp: { label: "Help & shortcuts", description: "Show help overview" },
  openAbout: { label: "About Seshat", description: "Show version & workspace info" },
  quickCapture: { label: "Quick capture (record fact)", description: "Open quick input for measurements and events" },
  todayJournal: { label: "Today (Daily Journal)", description: "Open or create today's daily journal" },
  tomorrowJournal: { label: "Tomorrow (plan ahead)", description: "Open or create tomorrow's daily journal" },
  newObject: { label: "Create new object", description: "Open dialog for a new object" },
  newType: { label: "New type / trait", description: "Open dialog for a new type" },
  openRecent: { label: "View: Recently modified", description: "Switch to recently modified objects" },
  openTimeline: { label: "View: Daily log", description: "Open daily log & week/month/year reader" },
  openTypes: { label: "View: Types / Traits", description: "Open type management" },
  openPredicates: { label: "View: Properties", description: "Open properties / predicates" },
  openHistory: { label: "History (recently visited)", description: "Open recently visited objects dialog" },
  goBack: { label: "History: Back", description: "Go back to previous tab / object" },
  goForward: { label: "History: Forward", description: "Go forward in history" },
  insertDate: { label: "Insert current date", description: "Insert the configured date format in the editor" },
  insertTime: { label: "Insert current time", description: "Insert the configured time format in the editor" },
  insertLink: { label: "Hyperlink / URL dialog", description: "Insert, edit, or auto-link URLs" },
  insertImage: { label: "Insert photo / image", description: "Open file picker to insert an inline photo" },
  insertMention: { label: "Link object (@)", description: "Open @ picker for a clickable object link" },
  insertInlineFact: { label: "Record inline fact", description: "Open quick capture for this object & insert result" },
  jumpStart: { label: "Jump to start of note", description: "Move cursor to start of note & scroll to top" },
  jumpEnd: { label: "Jump to end of note", description: "Move cursor to end of note & scroll to bottom" },
  toggleAutoJumpEnd: { label: "Toggle auto-jump to end", description: "Enable/disable automatic jump to end of note" },
  blockCopy: { label: "Copy block", description: "Copy the current paragraph/block to clipboard" },
  blockCut: { label: "Cut block", description: "Copy the current block and remove it safely" },
  blockMoveUp: { label: "Move block up", description: "Move current line / block up one position" },
  blockMoveDown: { label: "Move block down", description: "Move current line / block down one position" },
  blockMoveToTomorrow: { label: "Move block to tomorrow", description: "Move current block / checkbox to tomorrow's daily journal (or next day)" },
  blockMoveToDate: { label: "Move block to date…", description: "Move current block / checkbox to a chosen daily journal date" },
  blockDuplicate: { label: "Duplicate block", description: "Create a copy of the current block right below" },
  blockDelete: { label: "Delete block", description: "Remove the current block under the cursor" },
  blockFormatParagraph: { label: "Block format: Normal text", description: "Convert current block to a normal paragraph" },
  blockFormatH1: { label: "Block format: Heading 1", description: "Format current block as Heading 1" },
  blockFormatH2: { label: "Block format: Heading 2", description: "Format current block as Heading 2" },
  blockFormatH3: { label: "Block format: Heading 3", description: "Format current block as Heading 3" },
  blockFormatTaskList: { label: "Block format: Checkbox", description: "Convert current block to a task checkbox" },
  blockFormatBulletList: { label: "Block format: Bullet list", description: "Convert current block to a bullet list" },
  blockFormatBlockquote: { label: "Block format: Quote", description: "Format current block as a blockquote" },
};

export function getShortcutLabel(def: ShortcutActionDef, locale: Locale = getLocale()): string {
  return locale === "en" ? SHORTCUT_EN_META[def.id].label : def.label;
}

export function getShortcutDescription(
  def: ShortcutActionDef,
  locale: Locale = getLocale(),
): string {
  return locale === "en" ? SHORTCUT_EN_META[def.id].description : def.description;
}

export const SHORTCUT_ACTIONS: ShortcutActionDef[] = [
  // Allgemein, Suche & Datei-Menü
  {
    id: "search",
    category: "general",
    label: "Globale Suche (Workspace)",
    description: "Gesamten Workspace nach Objekten, Facts und Anhängen durchsuchen",
    defaultBinding: "Ctrl+Shift+F",
  },
  {
    id: "findInNote",
    category: "general",
    label: "Im aktuellen Objekt suchen",
    description: "Suchleiste in der aktuell geöffneten Notiz bzw. im Journal öffnen",
    defaultBinding: "Ctrl+F",
  },
  {
    id: "openImport",
    category: "general",
    label: "Importieren (Anytype)…",
    description: "Anytype-Import-Dialog öffnen (Desktop)",
    defaultBinding: "",
  },
  {
    id: "openExport",
    category: "general",
    label: "Exportieren / Vollbackup…",
    description: "Export-Dialog (ZIP, JSON, Markdown, CSV) öffnen",
    defaultBinding: "",
  },
  {
    id: "triggerSync",
    category: "general",
    label: "Jetzt synchronisieren",
    description: "Manuellen Sync mit dem Server anstoßen (Desktop)",
    defaultBinding: "Ctrl+Shift+S",
  },
  {
    id: "openSync",
    category: "general",
    label: "Sync-Einstellungen…",
    description: "Server- & Sync-Konfiguration öffnen (Desktop)",
    defaultBinding: "",
  },
  {
    id: "openShortcuts",
    category: "general",
    label: "Tastenkürzel einrichten…",
    description: "Diesen Einrichtungsdialog für Tastenkürzel öffnen",
    defaultBinding: "Ctrl+,",
  },
  {
    id: "openHelp",
    category: "general",
    label: "Hilfe & Tastenkürzel",
    description: "Hilfe-Übersicht anzeigen",
    defaultBinding: "F1",
  },
  {
    id: "openAbout",
    category: "general",
    label: "Über Seshat",
    description: "Versions- & Workspace-Info anzeigen",
    defaultBinding: "",
  },

  // Journal & Erfassen
  {
    id: "quickCapture",
    category: "journal",
    label: "Quick-Capture (Fact erfassen)",
    description: "Schnelleingabe für Messwerte und Ereignisse öffnen",
    defaultBinding: "Ctrl+K",
  },
  {
    id: "todayJournal",
    category: "journal",
    label: "Heute (Daily Journal)",
    description: "Heutiges Tages-Journal öffnen oder anlegen",
    defaultBinding: "Ctrl+Shift+D",
  },
  {
    id: "tomorrowJournal",
    category: "journal",
    label: "Morgen (Daily Journal vorplanen)",
    description: "Tages-Journal für morgen öffnen oder anlegen",
    defaultBinding: "Ctrl+Shift+M",
  },
  {
    id: "newObject",
    category: "journal",
    label: "Neues Objekt anlegen",
    description: "Dialog für ein neues Objekt öffnen",
    defaultBinding: "Ctrl+Shift+N",
  },
  {
    id: "newType",
    category: "journal",
    label: "Neuer Typ / Trait",
    description: "Dialog für einen neuen Typ öffnen",
    defaultBinding: "",
  },

  // Ansichten & Verlauf
  {
    id: "openRecent",
    category: "views",
    label: "Ansicht: Zuletzt geändert",
    description: "Zur Übersicht zuletzt bearbeiteter Objekte wechseln",
    defaultBinding: "",
  },
  {
    id: "openTimeline",
    category: "views",
    label: "Ansicht: Tagesprotokoll",
    description: "Tagesprotokoll & Wochen-/Monats-/Jahres-Ansicht öffnen",
    defaultBinding: "",
  },
  {
    id: "openTypes",
    category: "views",
    label: "Ansicht: Typen / Traits",
    description: "Typ-Verwaltung öffnen",
    defaultBinding: "",
  },
  {
    id: "openPredicates",
    category: "views",
    label: "Ansicht: Eigenschaften",
    description: "Eigenschaften / Prädikate öffnen",
    defaultBinding: "",
  },
  {
    id: "openHistory",
    category: "views",
    label: "Verlauf (zuletzt besucht)",
    description: "Dialog mit zuletzt besuchten Objekten öffnen",
    defaultBinding: "Ctrl+Shift+H",
  },
  {
    id: "goBack",
    category: "views",
    label: "Verlauf: Zurück",
    description: "Zum vorherigen Tab / Objekt zurückgehen",
    defaultBinding: "Alt+ArrowLeft",
  },
  {
    id: "goForward",
    category: "views",
    label: "Verlauf: Vor",
    description: "Im Verlauf wieder vorwärts gehen",
    defaultBinding: "Alt+ArrowRight",
  },

  // Notiz-Editor
  {
    id: "insertDate",
    category: "editor",
    label: "Aktuelles Datum einfügen",
    description: "Fügt das konfigurierte Datumsformat im Editor ein",
    defaultBinding: "Alt+D",
  },
  {
    id: "insertTime",
    category: "editor",
    label: "Aktuelle Uhrzeit einfügen",
    description: "Fügt das konfigurierte Uhrzeitformat im Editor ein",
    defaultBinding: "Alt+T",
  },
  {
    id: "insertLink",
    category: "editor",
    label: "Hyperlink / URL-Dialog",
    description: "Link setzen, bearbeiten oder URLs umwandeln",
    defaultBinding: "Ctrl+Shift+L",
  },
  {
    id: "insertImage",
    category: "editor",
    label: "Foto / Bild einfügen",
    description: "Dateiauswahl zum Einfügen eines Inline-Fotos öffnen",
    defaultBinding: "",
  },
  {
    id: "insertMention",
    category: "editor",
    label: "Objekt verknüpfen (@)",
    description: "@-Auswahl für eine klickbare Objekt-Verknüpfung öffnen",
    defaultBinding: "",
  },
  {
    id: "insertInlineFact",
    category: "editor",
    label: "Fact im Text erfassen",
    description: "Quick-Capture für dieses Objekt öffnen & Ergebnis einfügen",
    defaultBinding: "",
  },
  {
    id: "jumpStart",
    category: "editor",
    label: "An den Anfang der Notiz springen",
    description: "Cursor an den Anfang der aktuellen Notiz setzen & nach oben scrollen",
    defaultBinding: "Home",
  },
  {
    id: "jumpEnd",
    category: "editor",
    label: "Ans Ende der Notiz springen",
    description: "Cursor ans Ende der aktuellen Notiz setzen & nach unten scrollen",
    defaultBinding: "End",
  },
  {
    id: "toggleAutoJumpEnd",
    category: "editor",
    label: "Auto-Sprung ans Ende umschalten",
    description: "Automatisches Springen ans Notiz-Ende ein-/ausschalten",
    defaultBinding: "",
  },

  // Block-Menü (aktueller Block unter dem Cursor)
  {
    id: "blockCopy",
    category: "block",
    label: "Block kopieren",
    description: "Kopiert den aktuellen Absatz/Block in die Zwischenablage",
    defaultBinding: "",
  },
  {
    id: "blockCut",
    category: "block",
    label: "Block ausschneiden",
    description: "Kopiert den aktuellen Block und entfernt ihn sicher aus der Notiz",
    defaultBinding: "",
  },
  {
    id: "blockMoveUp",
    category: "block",
    label: "Block nach oben verschieben",
    description: "Verschiebt die aktuelle Zeile / den Block eine Position nach oben",
    defaultBinding: "Alt+ArrowUp",
  },
  {
    id: "blockMoveDown",
    category: "block",
    label: "Block nach unten verschieben",
    description: "Verschiebt die aktuelle Zeile / den Block eine Position nach unten",
    defaultBinding: "Alt+ArrowDown",
  },
  {
    id: "blockMoveToTomorrow",
    category: "block",
    label: "Block auf morgen verschieben",
    description: "Verschiebt den aktuellen Block bzw. die Checkbox ins morgige Tages-Journal (bzw. den nächsten Tag)",
    defaultBinding: "",
  },
  {
    id: "blockMoveToDate",
    category: "block",
    label: "Block auf Datum verschieben…",
    description: "Öffnet die Datumsauswahl, um den aktuellen Block in ein beliebiges Tages-Journal zu verschieben",
    defaultBinding: "",
  },
  {
    id: "blockDuplicate",
    category: "block",
    label: "Block duplizieren",
    description: "Erstellt eine Kopie des aktuellen Blocks direkt darunter",
    defaultBinding: "",
  },
  {
    id: "blockDelete",
    category: "block",
    label: "Block löschen",
    description: "Entfernt den aktuellen Block unter dem Cursor",
    defaultBinding: "",
  },
  {
    id: "blockFormatParagraph",
    category: "block",
    label: "Block-Format: Normaler Text",
    description: "Wandelt den aktuellen Block zurück in normalen Absatz um",
    defaultBinding: "",
  },
  {
    id: "blockFormatH1",
    category: "block",
    label: "Block-Format: Überschrift 1",
    description: "Formatiert den aktuellen Block als Überschrift 1",
    defaultBinding: "",
  },
  {
    id: "blockFormatH2",
    category: "block",
    label: "Block-Format: Überschrift 2",
    description: "Formatiert den aktuellen Block als Überschrift 2",
    defaultBinding: "",
  },
  {
    id: "blockFormatH3",
    category: "block",
    label: "Block-Format: Überschrift 3",
    description: "Formatiert den aktuellen Block als Überschrift 3",
    defaultBinding: "",
  },
  {
    id: "blockFormatTaskList",
    category: "block",
    label: "Block-Format: Checkbox",
    description: "Wandelt den aktuellen Block in eine abhakbare Checkbox um",
    defaultBinding: "",
  },
  {
    id: "blockFormatBulletList",
    category: "block",
    label: "Block-Format: Aufzählung",
    description: "Wandelt den aktuellen Block in eine Punkteliste um",
    defaultBinding: "",
  },
  {
    id: "blockFormatBlockquote",
    category: "block",
    label: "Block-Format: Zitat",
    description: "Formatiert den aktuellen Block als Zitat",
    defaultBinding: "",
  },
];

export type ShortcutMap = Record<ShortcutActionId, string>;

const STORAGE_KEY = "seshat_keyboard_shortcuts_v1";
export const SHORTCUTS_CHANGED_EVENT = "seshat:shortcuts-changed";

export function getDefaultShortcutMap(): ShortcutMap {
  const out = {} as ShortcutMap;
  for (const def of SHORTCUT_ACTIONS) {
    out[def.id] = def.defaultBinding;
  }
  return out;
}

export function loadShortcutMap(): ShortcutMap {
  const defaults = getDefaultShortcutMap();
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object") return defaults;
    for (const def of SHORTCUT_ACTIONS) {
      if (typeof parsed[def.id] === "string") {
        defaults[def.id] = normalizeBindingString(parsed[def.id] as string);
      }
    }
    // Migrate untouched legacy jumpEnd default (Ctrl+Shift+End -> End) when jumpStart is newly added
    if (parsed.jumpStart === undefined && defaults.jumpEnd === "Ctrl+Shift+End") {
      defaults.jumpEnd = "End";
    }
    // Ensure global search and in-note find never collide on Ctrl+F
    if (defaults.search === "Ctrl+F" && defaults.findInNote === "Ctrl+F") {
      defaults.search = "Ctrl+Shift+F";
    }
    return defaults;
  } catch {
    return defaults;
  }
}

export function saveShortcutMap(map: ShortcutMap): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(map));
    window.dispatchEvent(new Event(SHORTCUTS_CHANGED_EVENT));
  } catch {
    // ignore storage errors
  }
}

const MODIFIER_KEYS = new Set(["Control", "Shift", "Alt", "Meta", "AltGraph", "OS"]);

function normalizeKeyName(rawKey: string): string {
  if (!rawKey) return "";
  if (rawKey === " ") return "Space";
  if (rawKey.length === 1) return rawKey.toUpperCase();
  if (/^F([1-9]|1[0-2])$/i.test(rawKey)) return rawKey.toUpperCase();
  const known: Record<string, string> = {
    arrowleft: "ArrowLeft",
    arrowright: "ArrowRight",
    arrowup: "ArrowUp",
    arrowdown: "ArrowDown",
    enter: "Enter",
    escape: "Escape",
    tab: "Tab",
    backspace: "Backspace",
    delete: "Delete",
    home: "Home",
    end: "End",
    pageup: "PageUp",
    pagedown: "PageDown",
    space: "Space",
  };
  return known[rawKey.toLowerCase()] ?? rawKey;
}

export function normalizeBindingString(binding: string): string {
  const trimmed = binding.trim();
  if (!trimmed) return "";
  const parts = trimmed
    .split("+")
    .map((p) => p.trim())
    .filter(Boolean);
  let ctrl = false;
  let alt = false;
  let shift = false;
  let key = "";
  for (const p of parts) {
    const low = p.toLowerCase();
    if (low === "ctrl" || low === "control" || low === "strg" || low === "cmd" || low === "meta") {
      ctrl = true;
    } else if (low === "alt" || low === "option") {
      alt = true;
    } else if (low === "shift" || low === "umschalt") {
      shift = true;
    } else {
      key = normalizeKeyName(p);
    }
  }
  if (!key) return "";
  const out: string[] = [];
  if (ctrl) out.push("Ctrl");
  if (alt) out.push("Alt");
  if (shift) out.push("Shift");
  out.push(key);
  return out.join("+");
}

const STANDALONE_NAV_KEYS = new Set(["Home", "End", "PageUp", "PageDown"]);

export function eventToBinding(e: KeyboardEvent): string | null {
  if (MODIFIER_KEYS.has(e.key)) return null;
  const key = normalizeKeyName(e.key);
  if (!key) return null;
  const hasMod = e.ctrlKey || e.metaKey || e.altKey;
  const isFunctionKey = /^F([1-9]|1[0-2])$/.test(key);
  const isStandaloneNav = STANDALONE_NAV_KEYS.has(key);
  if (!hasMod && !isFunctionKey && !isStandaloneNav) {
    return null;
  }
  const out: string[] = [];
  if (e.ctrlKey || e.metaKey) out.push("Ctrl");
  if (e.altKey) out.push("Alt");
  if (e.shiftKey) out.push("Shift");
  out.push(key);
  return out.join("+");
}

export function matchesShortcut(e: KeyboardEvent, binding: string): boolean {
  if (!binding) return false;
  const parts = binding.split("+");
  const key = parts[parts.length - 1];
  const needCtrl = parts.includes("Ctrl");
  const needAlt = parts.includes("Alt");
  const needShift = parts.includes("Shift");

  if ((e.ctrlKey || e.metaKey) !== needCtrl) return false;
  if (e.altKey !== needAlt) return false;
  if (e.shiftKey !== needShift) return false;

  return normalizeKeyName(e.key) === key;
}

const DISPLAY_KEY_MAP_DE: Record<string, string> = {
  Ctrl: "Strg",
  Shift: "Umschalt",
  Alt: "Alt",
  ArrowLeft: "←",
  ArrowRight: "→",
  ArrowUp: "↑",
  ArrowDown: "↓",
  End: "Ende",
  Home: "Pos1",
  PageUp: "Bild↑",
  PageDown: "Bild↓",
  Space: "Leertaste",
  Delete: "Entf",
  Backspace: "⌫",
};

const DISPLAY_KEY_MAP_EN: Record<string, string> = {
  Ctrl: "Ctrl",
  Shift: "Shift",
  Alt: "Alt",
  ArrowLeft: "←",
  ArrowRight: "→",
  ArrowUp: "↑",
  ArrowDown: "↓",
  End: "End",
  Home: "Home",
  PageUp: "PgUp",
  PageDown: "PgDn",
  Space: "Space",
  Delete: "Del",
  Backspace: "⌫",
};

export function formatShortcutDisplay(binding: string, locale: Locale = getLocale()): string {
  if (!binding) return "";
  const map = locale === "en" ? DISPLAY_KEY_MAP_EN : DISPLAY_KEY_MAP_DE;
  return binding
    .split("+")
    .map((p) => map[p] ?? p)
    .join("+");
}
