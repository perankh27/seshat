import { useCallback, useEffect, useRef, useState } from "react";
import { Monitor, Moon, Sun } from "lucide-react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useI18n } from "../i18n";
import { formatShortcutDisplay, type ShortcutMap } from "../utils/shortcuts";
import { cycleThemePreference, useThemePreference } from "../utils/theme";
import type { ActiveNav } from "./Sidebar";

interface MenuItemAction {
  type: "item";
  id: string;
  label: string;
  shortcut?: string;
  disabled?: boolean;
  onSelect: () => void;
}

interface MenuItemSeparator {
  type: "separator";
  id: string;
}

type MenuItem = MenuItemAction | MenuItemSeparator;

interface MenuGroup {
  id: string;
  label: string;
  items: MenuItem[];
}

interface MenuBarProps {
  isDesktop: boolean;
  shortcuts: ShortcutMap;
  canFindInNote: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  onNewObject: () => void;
  onNewType: () => void;
  onOpenQuickCapture: () => void;
  onOpenTodayJournal: () => void;
  onOpenTomorrowJournal: () => void;
  onOpenTasks: () => void;
  onOpenSettings: () => void;
  onOpenFindInNote: () => void;
  onOpenSearch: () => void;
  onOpenHistory: () => void;
  onGoBack: () => void;
  onGoForward: () => void;
  onSelectNav: (nav: ActiveNav) => void;
  splitActive?: boolean;
  onToggleSplit?: () => void;
  onOpenExport: () => void;
  onOpenTrash?: () => void;
  trashedCount?: number;
  onOpenImport?: () => void;
  onOpenImportObsidian?: () => void;
  onOpenImportBank?: () => void;
  onOpenImportWhatsapp?: () => void;
  onOpenImportEmail?: () => void;
  onOpenCarddavSync?: () => void;
  onSyncJournalNextcloud?: () => void;
  onTriggerSync?: () => void;
  onOpenSync?: () => void;
  onWebLogout?: () => void;
  onOpenHelp: () => void;
  onOpenShortcuts: () => void;
  onCheckUpdates?: () => void;
  hasAppUpdate?: boolean;
  onOpenAbout: () => void;
}

export function MenuBar({
  isDesktop,
  shortcuts,
  canFindInNote,
  canGoBack,
  canGoForward,
  onNewObject,
  onNewType,
  onOpenQuickCapture,
  onOpenTodayJournal,
  onOpenTomorrowJournal,
  onOpenTasks,
  onOpenSettings,
  onOpenFindInNote,
  onOpenSearch,
  onOpenHistory,
  onGoBack,
  onGoForward,
  onSelectNav,
  splitActive = false,
  onToggleSplit,
  onOpenExport,
  onOpenTrash,
  trashedCount = 0,
  onOpenImport,
  onOpenImportObsidian,
  onOpenImportBank,
  onOpenImportWhatsapp,
  onOpenImportEmail,
  onOpenCarddavSync,
  onSyncJournalNextcloud,
  onTriggerSync,
  onOpenSync,
  onWebLogout,
  onOpenHelp,
  onOpenShortcuts,
  onCheckUpdates,
  hasAppUpdate = false,
  onOpenAbout,
}: MenuBarProps) {
  const { locale, setLocale, tx } = useI18n();
  const [themePref, setThemePref] = useThemePreference();
  const [openMenuId, setOpenMenuId] = useState<string | null>(null);
  const [rovingIdx, setRovingIdx] = useState(0);
  const barRef = useRef<HTMLDivElement>(null);
  const triggerRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const dropdownRef = useRef<HTMLDivElement | null>(null);

  const handleQuit = useCallback(() => {
    if (!isDesktop) return;
    getCurrentWindow()
      .close()
      .catch(() => {
        window.close();
      });
  }, [isDesktop]);

  const sc = (binding: string) => formatShortcutDisplay(binding, locale) || undefined;

  const fileItems: MenuItem[] = [
    {
      type: "item",
      id: "new-object",
      label: tx("Neues Objekt…", "New object…"),
      shortcut: sc(shortcuts.newObject),
      onSelect: onNewObject,
    },
    {
      type: "item",
      id: "new-type",
      label: tx("Neuer Typ / Trait…", "New type / trait…"),
      shortcut: sc(shortcuts.newType),
      onSelect: onNewType,
    },
    { type: "separator", id: "sep-file-1" },
    {
      type: "item",
      id: "quick-capture",
      label: tx("Quick-Capture…", "Quick capture…"),
      shortcut: sc(shortcuts.quickCapture),
      onSelect: onOpenQuickCapture,
    },
    {
      type: "item",
      id: "today-journal",
      label: tx("Heute (Daily Journal)", "Today (Daily Journal)"),
      shortcut: sc(shortcuts.todayJournal),
      onSelect: onOpenTodayJournal,
    },
    {
      type: "item",
      id: "tomorrow-journal",
      label: tx("Morgen (Daily Journal vorplanen)", "Tomorrow (plan daily journal)"),
      shortcut: sc(shortcuts.tomorrowJournal),
      onSelect: onOpenTomorrowJournal,
    },
    ...(onSyncJournalNextcloud
      ? [
          {
            type: "item" as const,
            id: "sync-journal-nextcloud",
            label: tx(
              "Journal ↔ Nextcloud-Kalender abgleichen",
              "Sync journal ↔ Nextcloud calendar",
            ),
            onSelect: onSyncJournalNextcloud,
          },
        ]
      : []),
    { type: "separator", id: "sep-file-2" },
    {
      type: "item",
      id: "import-anytype",
      label: onOpenImport
        ? tx("Importieren (Anytype)…", "Import (Anytype)…")
        : tx("Importieren (Anytype — nur Desktop)", "Import (Anytype — Desktop only)"),
      shortcut: onOpenImport ? sc(shortcuts.openImport) : undefined,
      disabled: !onOpenImport,
      onSelect: () => onOpenImport?.(),
    },
    {
      type: "item",
      id: "import-obsidian",
      label: onOpenImportObsidian
        ? tx("Importieren (Obsidian / Markdown)…", "Import (Obsidian / Markdown)…")
        : tx("Importieren (Obsidian / Markdown — nur Desktop)", "Import (Obsidian / Markdown — Desktop only)"),
      disabled: !onOpenImportObsidian,
      onSelect: () => onOpenImportObsidian?.(),
    },
    {
      type: "item",
      id: "import-bank",
      label: tx("Importieren (Bankdaten CSV / CAMT)…", "Import (Bank CSV / CAMT)…"),
      disabled: !onOpenImportBank,
      onSelect: () => onOpenImportBank?.(),
    },
    {
      type: "item",
      id: "import-whatsapp",
      label: tx("Importieren (WhatsApp-Chat .zip / .txt)…", "Import (WhatsApp Chat .zip / .txt)…"),
      disabled: !onOpenImportWhatsapp,
      onSelect: () => onOpenImportWhatsapp?.(),
    },
    {
      type: "item",
      id: "import-email",
      label: tx("Importieren (E-Mail .eml / IMAP)…", "Import (Email .eml / IMAP)…"),
      disabled: !onOpenImportEmail,
      onSelect: () => onOpenImportEmail?.(),
    },
    {
      type: "item",
      id: "sync-carddav-contacts",
      label: tx("Kontakte abgleichen (CardDAV)…", "Sync contacts (CardDAV)…"),
      disabled: !onOpenCarddavSync,
      onSelect: () => onOpenCarddavSync?.(),
    },
    {
      type: "item",
      id: "export",
      label: tx("Exportieren / Backup & Wiederherstellen…", "Export / Backup & Restore…"),
      shortcut: sc(shortcuts.openExport),
      onSelect: onOpenExport,
    },
    ...(onOpenTrash
      ? [
          {
            type: "item" as const,
            id: "open-trash",
            label:
              trashedCount > 0
                ? tx(`Papierkorb (${trashedCount})…`, `Trash (${trashedCount})…`)
                : tx("Papierkorb…", "Trash…"),
            onSelect: onOpenTrash,
          },
        ]
      : []),
    { type: "separator", id: "sep-file-shortcuts" },
    {
      type: "item",
      id: "file-settings",
      label: tx("Einstellungen & Integrationen…", "Settings & Integrations…"),
      onSelect: onOpenSettings,
    },
    {
      type: "item",
      id: "file-shortcuts",
      label: tx("Tastenkürzel einrichten…", "Configure shortcuts…"),
      shortcut: sc(shortcuts.openShortcuts),
      onSelect: onOpenShortcuts,
    },
  ];

  if (isDesktop && (onTriggerSync || onOpenSync)) {
    fileItems.push({ type: "separator", id: "sep-file-3" });
    if (onTriggerSync) {
      fileItems.push({
        type: "item",
        id: "sync-now",
        label: tx("Jetzt synchronisieren", "Sync now"),
        shortcut: sc(shortcuts.triggerSync),
        onSelect: onTriggerSync,
      });
    }
    if (onOpenSync) {
      fileItems.push({
        type: "item",
        id: "sync-settings",
        label: tx("Sync-Einstellungen…", "Sync settings…"),
        shortcut: sc(shortcuts.openSync),
        onSelect: onOpenSync,
      });
    }
  } else if (onWebLogout) {
    fileItems.push({ type: "separator", id: "sep-file-web" });
    fileItems.push({
      type: "item",
      id: "web-logout",
      label: tx("Abmelden", "Sign out"),
      onSelect: onWebLogout,
    });
  }

  if (isDesktop) {
    fileItems.push({ type: "separator", id: "sep-file-quit" });
    fileItems.push({
      type: "item",
      id: "quit",
      label: tx("Beenden", "Quit"),
      shortcut: "Alt+F4",
      onSelect: handleQuit,
    });
  }

  const menus: MenuGroup[] = [
    { id: "file", label: tx("Datei", "File"), items: fileItems },
    {
      id: "view",
      label: tx("Ansicht", "View"),
      items: [
        {
          type: "item",
          id: "find-in-note",
          label: tx("Im aktuellen Objekt suchen…", "Find in current object…"),
          shortcut: sc(shortcuts.findInNote),
          disabled: !canFindInNote,
          onSelect: onOpenFindInNote,
        },
        {
          type: "item",
          id: "search",
          label: tx("Globale Suche (Workspace)…", "Global search (Workspace)…"),
          shortcut: sc(shortcuts.search),
          onSelect: onOpenSearch,
        },
        {
          type: "item",
          id: "history",
          label: tx("Verlauf (zuletzt besucht)…", "History (recently visited)…"),
          shortcut: sc(shortcuts.openHistory),
          onSelect: onOpenHistory,
        },
        ...(onToggleSplit
          ? [
              {
                type: "item" as const,
                id: "toggle-split-view",
                label: splitActive
                  ? tx("Geteilte Ansicht (Split-View) schließen", "Close Split-View")
                  : tx("Geteilte Ansicht (Split-View) öffnen", "Open Split-View"),
                onSelect: onToggleSplit,
              },
            ]
          : []),
        { type: "separator", id: "sep-view-1" },
        {
          type: "item",
          id: "back",
          label: tx("Zurück", "Back"),
          shortcut: sc(shortcuts.goBack),
          disabled: !canGoBack,
          onSelect: onGoBack,
        },
        {
          type: "item",
          id: "forward",
          label: tx("Vor", "Forward"),
          shortcut: sc(shortcuts.goForward),
          disabled: !canGoForward,
          onSelect: onGoForward,
        },
        { type: "separator", id: "sep-view-2" },
        {
          type: "item",
          id: "view-journal",
          label: tx("Heute (Daily Journal)", "Today (Daily Journal)"),
          shortcut: sc(shortcuts.todayJournal),
          onSelect: onOpenTodayJournal,
        },
        {
          type: "item",
          id: "view-journal-stream",
          label: tx("Fließ-Journal (fortlaufend)", "Journal stream (continuous)"),
          onSelect: () => onSelectNav({ view: "journal" }),
        },
        {
          type: "item",
          id: "view-tasks",
          label: tx("Aufgaben (Kalender / CalDAV)", "Tasks (Calendar / CalDAV)"),
          onSelect: onOpenTasks,
        },
        {
          type: "item",
          id: "recent",
          label: tx("Zuletzt geändert", "Recently modified"),
          shortcut: sc(shortcuts.openRecent),
          onSelect: () => onSelectNav({ view: "recent" }),
        },
        {
          type: "item",
          id: "timeline",
          label: tx("Tagesprotokoll", "Daily log"),
          shortcut: sc(shortcuts.openTimeline),
          onSelect: () => onSelectNav({ view: "timeline" }),
        },
        {
          type: "item",
          id: "types",
          label: tx("Typen / Traits", "Types / Traits"),
          shortcut: sc(shortcuts.openTypes),
          onSelect: () => onSelectNav({ view: "types" }),
        },
        {
          type: "item",
          id: "predicates",
          label: tx("Eigenschaften", "Properties"),
          shortcut: sc(shortcuts.openPredicates),
          onSelect: () => onSelectNav({ view: "predicates" }),
        },
        { type: "separator", id: "sep-view-lang" },
        {
          type: "item",
          id: "theme-light",
          label: `${themePref === "light" ? "✓ " : ""}${tx("Design: Hell", "Theme: Light")}`,
          onSelect: () => setThemePref("light"),
        },
        {
          type: "item",
          id: "theme-dark",
          label: `${themePref === "dark" ? "✓ " : ""}${tx("Design: Dunkel", "Theme: Dark")}`,
          onSelect: () => setThemePref("dark"),
        },
        {
          type: "item",
          id: "theme-system",
          label: `${themePref === "system" ? "✓ " : ""}${tx("Design: System", "Theme: System")}`,
          onSelect: () => setThemePref("system"),
        },
        {
          type: "item",
          id: "toggle-locale",
          label: locale === "de" ? "Sprache: English wechseln" : "Language: Switch to Deutsch",
          onSelect: () => setLocale(locale === "de" ? "en" : "de"),
        },
      ],
    },
    {
      id: "help",
      label: tx("Hilfe", "Help"),
      items: [
        {
          type: "item",
          id: "help-guide",
          label: tx("Benutzerhandbuch & Hilfe", "User Guide & Help"),
          shortcut: sc(shortcuts.openHelp),
          onSelect: onOpenHelp,
        },
        {
          type: "item",
          id: "help-shortcuts",
          label: tx("Tastenkürzel einrichten…", "Configure shortcuts…"),
          shortcut: sc(shortcuts.openShortcuts),
          onSelect: onOpenShortcuts,
        },
        { type: "separator", id: "sep-help-1" },
        ...(onCheckUpdates
          ? [
              {
                type: "item" as const,
                id: "check-updates",
                label: hasAppUpdate
                  ? tx("Nach Updates suchen… (Update verfügbar)", "Check for updates… (Update available)")
                  : tx("Nach Updates suchen…", "Check for updates…"),
                onSelect: onCheckUpdates,
              },
            ]
          : []),
        {
          type: "item",
          id: "about",
          label: tx("Über Seshat", "About Seshat"),
          shortcut: sc(shortcuts.openAbout),
          onSelect: onOpenAbout,
        },
      ],
    },
  ];

  // Close menu on outside pointerdown, Escape, or window blur
  useEffect(() => {
    if (!openMenuId) return;
    const onPointerDown = (e: PointerEvent) => {
      if (barRef.current && !barRef.current.contains(e.target as Node)) {
        setOpenMenuId(null);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setOpenMenuId(null);
        triggerRefs.current[rovingIdx]?.focus({ preventScroll: true });
      }
    };
    const onWindowBlur = () => setOpenMenuId(null);
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    window.addEventListener("blur", onWindowBlur);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("blur", onWindowBlur);
    };
  }, [openMenuId, rovingIdx]);

  const focusMenuItem = (edge: "first" | "last") => {
    requestAnimationFrame(() => {
      const container = dropdownRef.current;
      if (!container) return;
      const items = Array.from(
        container.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]:not(:disabled)'),
      );
      if (items.length === 0) return;
      const target = edge === "first" ? items[0] : items[items.length - 1];
      target.focus({ preventScroll: true });
    });
  };

  const moveTopTrigger = (fromIdx: number, delta: number, keepOpen: boolean) => {
    const nextIdx = (fromIdx + delta + menus.length) % menus.length;
    setRovingIdx(nextIdx);
    setOpenMenuId(keepOpen ? menus[nextIdx].id : null);
    triggerRefs.current[nextIdx]?.focus({ preventScroll: true });
  };

  const handleTriggerKeyDown = (idx: number, e: React.KeyboardEvent<HTMLButtonElement>) => {
    const menu = menus[idx];
    if (e.key === "ArrowRight") {
      e.preventDefault();
      moveTopTrigger(idx, 1, openMenuId !== null);
    } else if (e.key === "ArrowLeft") {
      e.preventDefault();
      moveTopTrigger(idx, -1, openMenuId !== null);
    } else if (e.key === "ArrowDown" || e.key === "Home") {
      e.preventDefault();
      setRovingIdx(idx);
      setOpenMenuId(menu.id);
      focusMenuItem("first");
    } else if (e.key === "End") {
      e.preventDefault();
      setRovingIdx(idx);
      setOpenMenuId(menu.id);
      focusMenuItem("last");
    } else if (e.key === "Tab") {
      setOpenMenuId(null);
    }
  };

  const handleDropdownKeyDown = (idx: number, e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "ArrowRight") {
      e.preventDefault();
      moveTopTrigger(idx, 1, true);
      return;
    }
    if (e.key === "ArrowLeft") {
      e.preventDefault();
      moveTopTrigger(idx, -1, true);
      return;
    }
    if (e.key === "Tab") {
      setOpenMenuId(null);
      return;
    }
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) return;
    const container = dropdownRef.current;
    if (!container) return;
    const items = Array.from(
      container.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]:not(:disabled)'),
    );
    if (items.length === 0) return;
    const current = items.indexOf(document.activeElement as HTMLButtonElement);
    let next = 0;
    if (e.key === "Home") next = 0;
    else if (e.key === "End") next = items.length - 1;
    else if (e.key === "ArrowDown") next = current < 0 ? 0 : (current + 1) % items.length;
    else if (e.key === "ArrowUp")
      next = current <= 0 ? items.length - 1 : (current - 1 + items.length) % items.length;
    e.preventDefault();
    items[next].focus({ preventScroll: true });
  };

  return (
    <header className="app-menubar-shell" ref={barRef}>
      <div className="app-menubar" role="menubar" aria-label={tx("Anwendungsmenü", "Application menu")}>
        {menus.map((menu, idx) => {
          const isOpen = openMenuId === menu.id;
          return (
            <div key={menu.id} className="menubar-group">
              <button
                ref={(el) => {
                  triggerRefs.current[idx] = el;
                }}
                id={`menubar-trigger-${menu.id}`}
                type="button"
                role="menuitem"
                aria-haspopup="menu"
                aria-expanded={isOpen}
                tabIndex={rovingIdx === idx ? 0 : -1}
                className="menubar-trigger"
                data-open={isOpen}
                onClick={() => {
                  setRovingIdx(idx);
                  setOpenMenuId((prev) => (prev === menu.id ? null : menu.id));
                }}
                onPointerEnter={() => {
                  if (openMenuId !== null && openMenuId !== menu.id) {
                    setRovingIdx(idx);
                    setOpenMenuId(menu.id);
                  }
                }}
                onKeyDown={(e) => handleTriggerKeyDown(idx, e)}
              >
                {menu.label}
              </button>

              {isOpen && (
                <div
                  ref={dropdownRef}
                  className="menubar-dropdown"
                  role="menu"
                  aria-labelledby={`menubar-trigger-${menu.id}`}
                  onKeyDown={(e) => handleDropdownKeyDown(idx, e)}
                >
                  {menu.items.map((item) =>
                    item.type === "separator" ? (
                      <hr key={item.id} className="menubar-sep" />
                    ) : (
                      <button
                        key={item.id}
                        type="button"
                        role="menuitem"
                        className="menubar-item"
                        disabled={item.disabled}
                        onClick={() => {
                          setOpenMenuId(null);
                          item.onSelect();
                        }}
                      >
                        <span className="menubar-item-label">{item.label}</span>
                        {item.shortcut && (
                          <span className="menubar-item-shortcut">{item.shortcut}</span>
                        )}
                      </button>
                    ),
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>

      <div style={{ display: "flex", alignItems: "center", gap: "0.35rem" }}>
        <button
          type="button"
          className="menubar-version-btn"
          style={{ display: "inline-flex", alignItems: "center", gap: "0.22rem" }}
          onClick={() => cycleThemePreference()}
          title={
            themePref === "light"
              ? tx("Design: Hell (klicken für Dunkel)", "Theme: Light (click for Dark)")
              : themePref === "dark"
                ? tx("Design: Dunkel (klicken für System)", "Theme: Dark (click for System)")
                : tx("Design: System (klicken für Hell)", "Theme: System (click for Light)")
          }
          aria-label={tx("Farbschema wechseln", "Switch color theme")}
        >
          {themePref === "light" ? (
            <Sun size={12} />
          ) : themePref === "dark" ? (
            <Moon size={12} />
          ) : (
            <Monitor size={12} />
          )}
        </button>
        <button
          type="button"
          className="menubar-version-btn"
          onClick={() => setLocale(locale === "de" ? "en" : "de")}
          title={locale === "de" ? "Switch language to English" : "Sprache auf Deutsch umstellen"}
        >
          {locale.toUpperCase()}
        </button>
        <button
          type="button"
          className="menubar-version-btn"
          onClick={onOpenAbout}
          title={tx("Über Seshat anzeigen", "About Seshat")}
        >
          v{__APP_VERSION__}
        </button>
      </div>
    </header>
  );
}
