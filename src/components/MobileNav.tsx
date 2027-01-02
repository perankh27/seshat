import { useMemo, useRef, useState } from "react";
import {
  Archive,
  ArrowLeftRight,
  CalendarClock,
  CalendarDays,
  CalendarPlus,
  CheckSquare,
  Clock,
  Cloud,
  CloudOff,
  Download,
  LogOut,
  Menu,
  Monitor,
  Moon,
  Plus,
  RefreshCw,
  Search,
  Settings,
  SlidersHorizontal,
  Sparkles,
  Terminal,
  Star,
  Sun,
  Tags,
  Trash2,
  X,
  Zap,
} from "lucide-react";
import { isTauriRuntime } from "../api";
import { useI18n } from "../i18n";
import type { EntityListItem, EntityRefBadge, SyncStatus } from "../types";
import { toLocalDayKey } from "../utils/format";
import { cycleThemePreference, useThemePreference } from "../utils/theme";
import type { ActiveNav } from "./Sidebar";
import { ModalDialog } from "./ModalDialog";

function getTomorrowDayKey(): string {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  return toLocalDayKey(d);
}

interface MobileNavProps {
  entities: EntityListItem[];
  archivedEntities: EntityListItem[];
  types: EntityRefBadge[];
  favoriteIds: string[];
  nav: ActiveNav;
  syncStatus: SyncStatus | null;
  syncing: boolean;
  onSelectNav: (nav: ActiveNav) => void;
  onToggleFavorite: (entityId: string) => void;
  onOpenTodayJournal: () => void;
  onOpenJournalDay: (dayKey: string) => void;
  onQuickSwitchPrevious?: () => void;
  onOpenQuickSwitch?: () => void;
  previousPageLabel?: string | null;
  onOpenTasks?: () => void;
  onOpenQuickCapture: () => void;
  onOpenSearch: () => void;
  onOpenAssistant?: () => void;
  onOpenRemote?: () => void;
  onOpenExport: () => void;
  onOpenTrash?: () => void;
  trashedCount?: number;
  onOpenImport?: () => void;
  onOpenHelp: () => void;
  onOpenAbout: () => void;
  onCheckUpdates?: () => void;
  appUpdateVersion?: string | null;
  pwaUpdateVersion?: string | null;
  pwaUpdating?: boolean;
  pwaUpdateError?: string | null;
  onApplyPwaUpdate?: () => void;
  onNewObject: () => void;
  onNewType: () => void;
  onOpenSync: () => void;
  onOpenSettings: () => void;
  onTriggerSync: () => void;
  onWebLogout?: () => void;
}

export function MobileNav({
  entities,
  archivedEntities,
  types,
  favoriteIds,
  nav,
  syncStatus,
  syncing,
  onSelectNav,
  onToggleFavorite,
  onOpenTodayJournal,
  onOpenJournalDay,
  onQuickSwitchPrevious,
  onOpenQuickSwitch,
  previousPageLabel = null,
  onOpenTasks,
  onOpenQuickCapture,
  onOpenSearch,
  onOpenAssistant,
  onOpenRemote,
  onOpenExport,
  onOpenTrash,
  trashedCount = 0,
  onOpenImport,
  onOpenHelp,
  onOpenAbout,
  onCheckUpdates,
  appUpdateVersion = null,
  pwaUpdateVersion = null,
  pwaUpdating = false,
  pwaUpdateError = null,
  onApplyPwaUpdate,
  onNewObject,
  onNewType,
  onOpenSync,
  onOpenSettings,
  onTriggerSync,
  onWebLogout,
}: MobileNavProps) {
  const { locale, setLocale, tx } = useI18n();
  const [themePref] = useThemePreference();
  const [objectsOpen, setObjectsOpen] = useState(false);
  const [selectedTypeFilter, setSelectedTypeFilter] = useState("");
  const [typeQuery, setTypeQuery] = useState("");
  const [objectQuery, setObjectQuery] = useState("");
  const [visibleLimit, setVisibleLimit] = useState(60);
  const longPressTimerRef = useRef<number | null>(null);
  const longPressFiredRef = useRef(false);
  const isDesktop = isTauriRuntime();

  const typeCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const e of entities) {
      for (const t of e.types) {
        map.set(t.id, (map.get(t.id) ?? 0) + 1);
      }
    }
    return map;
  }, [entities]);

  const activeFilterTypes = useMemo(() => {
    const q = typeQuery.trim().toLowerCase();
    return types
      .filter((t) => (typeCounts.get(t.id) ?? 0) > 0)
      .filter((t) => !q || t.title.toLowerCase().includes(q))
      .sort((a, b) => (typeCounts.get(b.id) ?? 0) - (typeCounts.get(a.id) ?? 0));
  }, [types, typeCounts, typeQuery]);

  const favoriteEntities = useMemo(() => {
    const byId = new Map<string, EntityListItem>();
    for (const e of entities) byId.set(e.id, e);
    for (const e of archivedEntities) byId.set(e.id, e);
    return favoriteIds
      .map((id) => byId.get(id))
      .filter((e): e is EntityListItem => Boolean(e));
  }, [entities, archivedEntities, favoriteIds]);

  const filteredEntities = useMemo(() => {
    const q = objectQuery.trim().toLowerCase();
    return entities.filter((e) => {
      if (selectedTypeFilter && !e.types.some((t) => t.id === selectedTypeFilter)) return false;
      if (q && !e.title.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [entities, selectedTypeFilter, objectQuery]);
  const visibleEntities = filteredEntities.slice(0, visibleLimit);
  const remainingCount = Math.max(0, filteredEntities.length - visibleEntities.length);
  const syncConfigured = Boolean(
    syncStatus && (syncStatus.serverUrl || syncStatus.lanUrl) && syncStatus.hasToken,
  );

  const activeEntity =
    nav.view === "entity"
      ? entities.find((e) => e.id === nav.entityId) ??
        archivedEntities.find((e) => e.id === nav.entityId)
      : null;

  const todayKey = toLocalDayKey(new Date());
  const isTodayEntityActive =
    nav.view === "entity" &&
    Boolean(activeEntity && activeEntity.title.trim() === todayKey);

  const headerTitle =
    nav.view === "journal"
      ? tx("Fließ-Journal", "Journal stream")
      : nav.view === "entity" && activeEntity
        ? `${activeEntity.icon} ${activeEntity.title}`
        : nav.view === "recent"
          ? tx("Zuletzt geändert", "Recently modified")
          : nav.view === "types"
            ? tx("Typen / Traits", "Types / Traits")
            : nav.view === "predicates"
              ? tx("Eigenschaften", "Properties")
              : tx("Tagesprotokoll", "Daily log");

  return (
    <>
      <header className="mobile-topbar">
        <button
          type="button"
          className="mobile-brand-btn"
          onClick={() => setObjectsOpen(true)}
          aria-label={tx("Objekte wechseln", "Switch objects")}
        >
          <img src="/seshat-icon.png" alt="" width={24} height={24} className="brand-icon" />
          <span className="mobile-topbar-title">{headerTitle}</span>
        </button>

        <div style={{ display: "flex", alignItems: "center", gap: "0.3rem" }}>
          {onOpenQuickSwitch && (
            <button
              type="button"
              className="icon-btn"
              onClick={onOpenQuickSwitch}
              title={tx("Letzte 5 Seiten (Schnellwechsel)", "Last 5 pages (Quick switch)")}
              aria-label={tx("Letzte 5 Seiten öffnen", "Open last 5 pages")}
            >
              <ArrowLeftRight size={17} />
            </button>
          )}
          {onOpenAssistant && (
            <button
              type="button"
              className="icon-btn mobile-assistant-btn"
              onClick={onOpenAssistant}
              title={tx("Seshat Assistent", "Seshat Assistant")}
              aria-label={tx("Seshat Assistent", "Seshat Assistant")}
            >
              <Sparkles size={18} className="assistant-sparkle-icon" />
            </button>
          )}
          {onOpenRemote && (
            <button
              type="button"
              className="icon-btn"
              onClick={onOpenRemote}
              title={tx("Remote PC (agy)", "Remote PC (agy)")}
              aria-label={tx("Remote PC (agy)", "Remote PC (agy)")}
            >
              <Terminal size={17} />
            </button>
          )}

          {isDesktop ? (
            <>
              {syncConfigured && (
                <button
                  type="button"
                  className="icon-btn"
                  disabled={syncing}
                  onClick={onTriggerSync}
                  aria-label={tx("Jetzt synchronisieren", "Sync now")}
                >
                  <RefreshCw size={18} className={syncing ? "spin" : undefined} />
                </button>
              )}
              <button
                type="button"
                className="icon-btn"
                onClick={onOpenSync}
                aria-label={tx("Sync-Einstellungen", "Sync settings")}
              >
                {syncConfigured ? (
                  <Cloud size={19} style={{ color: syncStatus?.lastError ? "var(--danger)" : "var(--success)" }} />
                ) : (
                  <CloudOff size={19} />
                )}
              </button>
            </>
          ) : null}
        </div>
      </header>

      <nav className="mobile-bottombar" aria-label={tx("Mobile Navigation", "Mobile navigation")}>
        <button
          type="button"
          className="mobile-tab"
          data-active={isTodayEntityActive || nav.view === "journal"}
          onClick={onOpenTodayJournal}
        >
          <CalendarDays size={20} />
          <span>{tx("Journal", "Journal")}</span>
        </button>

        <button
          type="button"
          className="mobile-tab"
          onClick={onOpenSearch}
        >
          <Search size={20} />
          <span>{tx("Suchen", "Search")}</span>
        </button>

        <button
          type="button"
          className="mobile-tab"
          onClick={onOpenQuickCapture}
        >
          <Zap size={20} />
          <span>{tx("Erfassen", "Capture")}</span>
        </button>

        {onQuickSwitchPrevious && (
          <button
            type="button"
            className="mobile-tab"
            disabled={!previousPageLabel && !onOpenQuickSwitch}
            title={
              previousPageLabel
                ? tx(
                    `Tippen: ${previousPageLabel} · Lang drücken: letzte 5`,
                    `Tap: ${previousPageLabel} · Long press: last 5`,
                  )
                : tx("Letzte Seiten", "Recent pages")
            }
            onPointerDown={() => {
              longPressFiredRef.current = false;
              if (longPressTimerRef.current) window.clearTimeout(longPressTimerRef.current);
              if (onOpenQuickSwitch) {
                longPressTimerRef.current = window.setTimeout(() => {
                  longPressFiredRef.current = true;
                  onOpenQuickSwitch();
                }, 320);
              }
            }}
            onPointerUp={() => {
              if (longPressTimerRef.current) {
                window.clearTimeout(longPressTimerRef.current);
                longPressTimerRef.current = null;
              }
            }}
            onPointerCancel={() => {
              if (longPressTimerRef.current) {
                window.clearTimeout(longPressTimerRef.current);
                longPressTimerRef.current = null;
              }
            }}
            onContextMenu={(e) => {
              if (onOpenQuickSwitch) {
                e.preventDefault();
                longPressFiredRef.current = true;
                onOpenQuickSwitch();
              }
            }}
            onClick={() => {
              if (longPressFiredRef.current) {
                longPressFiredRef.current = false;
                return;
              }
              if (previousPageLabel) {
                onQuickSwitchPrevious();
              } else {
                onOpenQuickSwitch?.();
              }
            }}
          >
            <ArrowLeftRight size={20} />
            <span>{tx("Zuletzt", "Switch")}</span>
          </button>
        )}

        <button
          type="button"
          className="mobile-tab"
          data-active={
            objectsOpen ||
            (nav.view === "entity" && !isTodayEntityActive) ||
            nav.view === "timeline" ||
            nav.view === "recent" ||
            nav.view === "types" ||
            nav.view === "predicates"
          }
          onClick={() => setObjectsOpen(true)}
        >
          <Menu size={20} />
          <span>{tx("Mehr", "More")}</span>
        </button>
      </nav>

      <ModalDialog
        open={objectsOpen}
        onClose={() => setObjectsOpen(false)}
        title={tx("Objekte & Menü", "Objects & Menu")}
      >
        <div className="dialog-body">
          <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap" }}>
            <button
              type="button"
              className="btn btn-primary"
              style={{ flex: 1 }}
              onClick={() => {
                setObjectsOpen(false);
                onNewObject();
              }}
            >
              <Plus size={15} />
              {tx("Neues Objekt", "New object")}
            </button>
            {onOpenTasks && (
              <button
                type="button"
                className="btn"
                onClick={() => {
                  setObjectsOpen(false);
                  onOpenTasks();
                }}
              >
                <CheckSquare size={15} />
                {tx("Aufgaben", "Tasks")}
              </button>
            )}
            <button
              type="button"
              className="btn"
              onClick={() => {
                setObjectsOpen(false);
                onSelectNav({ view: "timeline" });
              }}
            >
              <CalendarClock size={15} />
              {tx("Tagesprotokoll", "Daily log")}
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => {
                setObjectsOpen(false);
                onOpenJournalDay(getTomorrowDayKey());
              }}
            >
              <CalendarPlus size={15} />
              {tx("Morgen-Journal", "Tomorrow")}
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => {
                setObjectsOpen(false);
                onSelectNav({ view: "journal" });
              }}
            >
              <CalendarDays size={15} />
              {tx("Fließ-Journal", "Journal stream")}
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => {
                setObjectsOpen(false);
                onSelectNav({ view: "recent" });
              }}
            >
              <Clock size={15} />
              {tx("Zuletzt geändert", "Recent")}
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => {
                setObjectsOpen(false);
                onSelectNav({ view: "types" });
              }}
            >
              <Tags size={15} />
              {tx("Typen", "Types")}
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => {
                setObjectsOpen(false);
                onSelectNav({ view: "predicates" });
              }}
            >
              <SlidersHorizontal size={15} />
              {tx("Felder", "Fields")}
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => {
                setObjectsOpen(false);
                onNewType();
              }}
            >
              <Plus size={15} />
              {tx("Typ", "Type")}
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => {
                setObjectsOpen(false);
                onOpenSettings();
              }}
            >
              <Settings size={15} />
              {tx("Einstellungen", "Settings")}
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => {
                setObjectsOpen(false);
                onOpenExport();
              }}
            >
              <Download size={15} />
              {tx("Backup / Export", "Backup / Export")}
            </button>
            {onOpenTrash && (
              <button
                type="button"
                className="btn"
                onClick={() => {
                  setObjectsOpen(false);
                  onOpenTrash();
                }}
              >
                <Trash2 size={15} />
                {trashedCount > 0
                  ? tx(`Papierkorb (${trashedCount})`, `Trash (${trashedCount})`)
                  : tx("Papierkorb", "Trash")}
              </button>
            )}
            <button
              type="button"
              className="btn"
              onClick={() => cycleThemePreference()}
            >
              {themePref === "light" ? (
                <Sun size={15} />
              ) : themePref === "dark" ? (
                <Moon size={15} />
              ) : (
                <Monitor size={15} />
              )}
              {themePref === "light"
                ? tx("Design: Hell", "Theme: Light")
                : themePref === "dark"
                  ? tx("Design: Dunkel", "Theme: Dark")
                  : tx("Design: System", "Theme: System")}
            </button>
            {onOpenImport && (
              <button
                type="button"
                className="btn"
                onClick={() => {
                  setObjectsOpen(false);
                  onOpenImport();
                }}
              >
                Import
              </button>
            )}
          </div>

          {favoriteEntities.length > 0 && (
            <div className="nav-group">
              <div className="nav-section-header">
                <span className="nav-section-title-icon">
                  <Star size={12} fill="currentColor" style={{ color: "var(--warning)" }} />
                  <span>{tx(`Favoriten (${favoriteEntities.length})`, `Favorites (${favoriteEntities.length})`)}</span>
                </span>
              </div>
              {favoriteEntities.map((item) => (
                <div key={item.id} className="nav-fav-row">
                  <button
                    type="button"
                    className="nav-item"
                    style={{ padding: "0.65rem 0.75rem" }}
                    data-active={nav.view === "entity" && nav.entityId === item.id}
                    onClick={() => {
                      onSelectNav({ view: "entity", entityId: item.id });
                      setObjectsOpen(false);
                    }}
                  >
                    <span style={{ fontSize: "1.1rem" }}>{item.icon}</span>
                    <span className="nav-item-label">{item.title}</span>
                  </button>
                  <button
                    type="button"
                    className="icon-btn nav-fav-unpin"
                    style={{ opacity: 1 }}
                    title={tx("Aus Favoriten entfernen", "Remove from favorites")}
                    aria-label={tx(`„${item.title}“ aus Favoriten entfernen`, `Remove "${item.title}" from favorites`)}
                    onClick={() => onToggleFavorite(item.id)}
                  >
                    <Star size={14} fill="currentColor" />
                  </button>
                </div>
              ))}
            </div>
          )}

          {entities.length > 6 && (
            <div className="filter-search">
              <Search size={14} className="filter-search-icon" />
              <input
                className="input filter-search-input"
                value={objectQuery}
                onChange={(e) => {
                  setObjectQuery(e.target.value);
                  setVisibleLimit(60);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Escape" && objectQuery) {
                    e.preventDefault();
                    e.stopPropagation();
                    setObjectQuery("");
                  }
                }}
                placeholder={tx("Objekte filtern…", "Filter objects…")}
                aria-label={tx("Objekte filtern", "Filter objects")}
              />
              {objectQuery && (
                <button
                  type="button"
                  className="search-clear-btn"
                  aria-label={tx("Objekt-Filter leeren", "Clear object filter")}
                  onClick={() => setObjectQuery("")}
                >
                  <X size={13} />
                </button>
              )}
            </div>
          )}

          {types.length > 0 && (
            <div style={{ display: "flex", flexDirection: "column", gap: "0.4rem" }}>
              {types.length > 8 && (
                <div className="filter-search">
                  <Search size={14} className="filter-search-icon" />
                  <input
                    className="input filter-search-input"
                    value={typeQuery}
                    onChange={(e) => setTypeQuery(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Escape" && typeQuery) {
                        e.preventDefault();
                        e.stopPropagation();
                        setTypeQuery("");
                      }
                    }}
                    placeholder={tx("Typ filtern…", "Filter types…")}
                    aria-label={tx("Typ filtern", "Filter types")}
                  />
                  {typeQuery && (
                    <button
                      type="button"
                      className="search-clear-btn"
                      aria-label={tx("Typ-Filter leeren", "Clear type filter")}
                      onClick={() => setTypeQuery("")}
                    >
                      <X size={13} />
                    </button>
                  )}
                </div>
              )}
              <div className="type-pills" style={{ maxBlockSize: "120px", overflowY: "auto" }}>
                <button
                  type="button"
                  className={selectedTypeFilter === "" ? "pill pill-active" : "pill pill-toggle"}
                  onClick={() => {
                    setSelectedTypeFilter("");
                    setVisibleLimit(60);
                  }}
                >
                  {tx(`Alle (${entities.length})`, `All (${entities.length})`)}
                </button>
                {activeFilterTypes.map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    className={selectedTypeFilter === t.id ? "pill pill-active" : "pill pill-toggle"}
                    onClick={() => {
                      setSelectedTypeFilter((prev) => (prev === t.id ? "" : t.id));
                      setVisibleLimit(60);
                    }}
                  >
                    <span>{t.icon}</span>
                    <span>{t.title}</span>
                    <span style={{ opacity: 0.7 }}>{typeCounts.get(t.id)}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="nav-group">
            {visibleEntities.length === 0 ? (
              <div className="empty-state">{tx("Keine passenden Objekte gefunden.", "No matching objects found.")}</div>
            ) : (
              visibleEntities.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className="nav-item"
                  style={{ padding: "0.7rem 0.75rem" }}
                  data-active={nav.view === "entity" && nav.entityId === item.id}
                  onClick={() => {
                    onSelectNav({ view: "entity", entityId: item.id });
                    setObjectsOpen(false);
                  }}
                >
                  <span style={{ fontSize: "1.15rem" }}>{item.icon}</span>
                  <span className="nav-item-label">{item.title}</span>
                  {item.factCount > 0 && <span className="nav-item-count">{item.factCount}</span>}
                </button>
              ))
            )}
            {remainingCount > 0 && (
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => setVisibleLimit((n) => n + 60)}
              >
                {tx(
                  `+ ${Math.min(60, remainingCount)} weitere (${remainingCount} übrig)`,
                  `+ ${Math.min(60, remainingCount)} more (${remainingCount} left)`,
                )}
              </button>
            )}
          </div>

          {archivedEntities.length > 0 && (
            <div className="nav-group">
              <div className="nav-section-header">
                <span>
                  <Archive size={12} style={{ verticalAlign: "-1px", marginInlineEnd: "4px" }} />
                  {tx(`Archiv (${archivedEntities.length})`, `Archive (${archivedEntities.length})`)}
                </span>
              </div>
              {archivedEntities.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className="nav-item"
                  style={{ opacity: 0.72, padding: "0.6rem 0.75rem" }}
                  data-active={nav.view === "entity" && nav.entityId === item.id}
                  onClick={() => {
                    onSelectNav({ view: "entity", entityId: item.id });
                    setObjectsOpen(false);
                  }}
                >
                  <span>{item.icon}</span>
                  <span className="nav-item-label">{item.title}</span>
                </button>
              ))}
            </div>
          )}

          <div className="mobile-help-footer">
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => {
                setObjectsOpen(false);
                onOpenHelp();
              }}
            >
              {tx("Hilfe", "Help")}
            </button>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => {
                setObjectsOpen(false);
                onOpenAbout();
              }}
            >
              {tx(`Über (v${__APP_VERSION__})`, `About (v${__APP_VERSION__})`)}
            </button>
            {onCheckUpdates && (
              <button
                type="button"
                className={appUpdateVersion ? "btn btn-primary btn-sm" : "btn btn-sm"}
                onClick={() => {
                  setObjectsOpen(false);
                  onCheckUpdates();
                }}
              >
                <RefreshCw size={13} />
                {appUpdateVersion ? `Update v${appUpdateVersion}` : tx("Updates", "Updates")}
              </button>
            )}
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => setLocale(locale === "de" ? "en" : "de")}
              title={locale === "de" ? "Switch to English" : "Auf Deutsch wechseln"}
            >
              {locale === "de" ? "EN" : "DE"}
            </button>
            {onApplyPwaUpdate && (
              <button
                type="button"
                className={pwaUpdateVersion ? "btn btn-primary btn-sm" : "btn btn-sm"}
                disabled={pwaUpdating}
                onClick={onApplyPwaUpdate}
                title={tx("PWA auf neueste Version aktualisieren", "Update PWA to latest version")}
              >
                <RefreshCw size={13} className={pwaUpdating ? "spin" : undefined} />
                {pwaUpdating
                  ? tx("Aktualisiere…", "Updating…")
                  : pwaUpdateVersion
                    ? `Update v${pwaUpdateVersion}`
                    : tx("Neu laden", "Reload")}
              </button>
            )}
            {!isDesktop && onWebLogout && (
              <button
                type="button"
                className="btn btn-sm btn-danger"
                onClick={() => {
                  const confirmed = window.confirm(
                    tx(
                      "Wirklich abmelden? Danach muss das Seshat Sync-Token erneut eingegeben werden.",
                      "Really sign out? You will need to enter your Seshat sync token again.",
                    ),
                  );
                  if (confirmed) {
                    setObjectsOpen(false);
                    onWebLogout();
                  }
                }}
              >
                <LogOut size={13} />
                {tx("Abmelden", "Sign out")}
              </button>
            )}
          </div>
          {pwaUpdateError && <div className="pwa-update-error">{pwaUpdateError}</div>}
        </div>
      </ModalDialog>
    </>
  );
}
