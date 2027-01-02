import { useEffect, useMemo, useRef, useState } from "react";
import {
  Archive,
  Bookmark,
  CalendarClock,
  CalendarDays,
  CalendarPlus,
  Check,
  CheckSquare,
  ChevronDown,
  ChevronRight,
  Clock,
  Cloud,
  CloudOff,
  Download,
  LogOut,
  Plus,
  RefreshCw,
  Search,
  Settings,
  SlidersHorizontal,
  Sparkles,
  Terminal,
  Star,
  Tags,
  Trash2,
  Upload,
  X,
  Zap,
} from "lucide-react";
import { isTauriRuntime } from "../api";
import { useI18n } from "../i18n";
import type { EntityListItem, EntityRefBadge, SavedTypeView, SyncStatus } from "../types";
import { toLocalDayKey } from "../utils/format";
import { loadCachedSavedViews, subscribeSavedViews } from "../utils/savedViews";

export type ActiveNav =
  | { view: "journal" }
  | { view: "entity"; entityId: string }
  | { view: "recent" }
  | { view: "timeline" }
  | { view: "types"; typeId?: string; savedViewId?: string }
  | { view: "predicates" };

const PAGE_SIZE = 60;
const TOP_TYPE_CHIPS = 6;

function getTomorrowDayKey(): string {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  return toLocalDayKey(d);
}

interface SidebarProps {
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
  onOpenTasks?: () => void;
  onOpenQuickCapture: () => void;
  onOpenSearch: () => void;
  searchShortcut?: string;
  onOpenAssistant?: () => void;
  onOpenRemote?: () => void;
  onOpenExport: () => void;
  onOpenTrash?: () => void;
  trashedCount?: number;
  onOpenImport?: () => void;
  onNewObject: (initialTypeId?: string) => void;
  onNewType: () => void;
  onOpenSync: () => void;
  onOpenSettings: () => void;
  onTriggerSync: () => void;
  onWebLogout?: () => void;
}

export function Sidebar({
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
  onOpenTasks,
  onOpenQuickCapture,
  onOpenSearch,
  searchShortcut = "Ctrl+Shift+F",
  onOpenAssistant,
  onOpenRemote,
  onOpenExport,
  onOpenTrash,
  trashedCount = 0,
  onOpenImport,
  onNewObject,
  onNewType,
  onOpenSync,
  onOpenSettings,
  onTriggerSync,
  onWebLogout,
}: SidebarProps) {
  const { tx } = useI18n();
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [selectedTypeFilter, setSelectedTypeFilter] = useState<string>("");
  const [typePickerOpen, setTypePickerOpen] = useState(false);
  const [typePickerQuery, setTypePickerQuery] = useState("");
  const [journalPickerOpen, setJournalPickerOpen] = useState(false);
  const [journalDateDraft, setJournalDateDraft] = useState<string>(getTomorrowDayKey);
  const [objectQuery, setObjectQuery] = useState("");
  const [visibleLimit, setVisibleLimit] = useState(PAGE_SIZE);
  const typeSearchInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (typePickerOpen) {
      requestAnimationFrame(() => typeSearchInputRef.current?.focus());
    }
  }, [typePickerOpen]);

  const isDesktop = isTauriRuntime();
  const syncConfigured = Boolean(
    syncStatus && (syncStatus.serverUrl || syncStatus.lanUrl) && syncStatus.hasToken,
  );

  let syncLabel = tx("Nur lokal", "Local only");
  if (syncing) {
    syncLabel = tx("Synce…", "Syncing…");
  } else if (syncStatus?.lastError) {
    syncLabel = tx("Sync-Fehler", "Sync error");
  } else if (syncConfigured && syncStatus) {
    syncLabel =
      syncStatus.pendingOps > 0
        ? tx(`${syncStatus.pendingOps} ausstehend`, `${syncStatus.pendingOps} pending`)
        : tx("Synchronisiert", "Synced");
  }

  // Count active objects per type for filter chips
  const typeCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const e of entities) {
      for (const t of e.types) {
        map.set(t.id, (map.get(t.id) ?? 0) + 1);
      }
    }
    return map;
  }, [entities]);

  const activeFilterTypes = useMemo(
    () =>
      types
        .filter((t) => (typeCounts.get(t.id) ?? 0) > 0)
        .sort((a, b) => (typeCounts.get(b.id) ?? 0) - (typeCounts.get(a.id) ?? 0)),
    [types, typeCounts],
  );

  const selectedTypeBadge = useMemo(
    () => activeFilterTypes.find((t) => t.id === selectedTypeFilter) ?? null,
    [activeFilterTypes, selectedTypeFilter],
  );

  const quickFilterTypes = useMemo(() => {
    const top = activeFilterTypes.slice(0, TOP_TYPE_CHIPS);
    if (selectedTypeBadge && !top.some((t) => t.id === selectedTypeBadge.id)) {
      return [selectedTypeBadge, ...top.slice(0, TOP_TYPE_CHIPS - 1)];
    }
    return top;
  }, [activeFilterTypes, selectedTypeBadge]);

  const hiddenTypeCount = Math.max(0, activeFilterTypes.length - quickFilterTypes.length);

  const searchedFilterTypes = useMemo(() => {
    const q = typePickerQuery.trim().toLowerCase();
    if (!q) return activeFilterTypes;
    return activeFilterTypes.filter((t) => t.title.toLowerCase().includes(q));
  }, [activeFilterTypes, typePickerQuery]);

  const filteredEntities = useMemo(() => {
    const q = objectQuery.trim().toLowerCase();
    return entities.filter((e) => {
      if (selectedTypeFilter && !e.types.some((t) => t.id === selectedTypeFilter)) {
        return false;
      }
      if (q && !e.title.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [entities, selectedTypeFilter, objectQuery]);

  const favoriteEntities = useMemo(() => {
    const byId = new Map<string, EntityListItem>();
    for (const e of entities) byId.set(e.id, e);
    for (const e of archivedEntities) byId.set(e.id, e);
    return favoriteIds
      .map((id) => byId.get(id))
      .filter((e): e is EntityListItem => Boolean(e));
  }, [entities, archivedEntities, favoriteIds]);

  const [savedViews, setSavedViews] = useState<SavedTypeView[]>(loadCachedSavedViews);
  useEffect(() => subscribeSavedViews(setSavedViews), []);
  const pinnedSavedViews = useMemo(
    () => savedViews.filter((v) => v.pinnedInSidebar),
    [savedViews],
  );

  const visibleEntities = filteredEntities.slice(0, visibleLimit);
  const remainingCount = Math.max(0, filteredEntities.length - visibleEntities.length);
  const todayKey = toLocalDayKey(new Date());
  const isTodayActive =
    nav.view === "entity" &&
    entities.some((e) => e.id === nav.entityId && e.title.trim() === todayKey);

  return (
    <aside className="sidebar" aria-label="Navigation">
      <div className="brand-row">
        <div className="brand">
          <img src="/seshat-icon.png" alt="" className="brand-icon" width={24} height={24} />
          <span>Seshat</span>
        </div>
        <span className="runtime-pill" title={isDesktop ? tx("Lokale SQLite DB", "Local SQLite DB") : tx("Seshat Web (Live-Sync)", "Seshat Web (Live Sync)")}>
          {isDesktop ? "SQLite" : "Web"}
        </span>
      </div>

      <div className="sidebar-triggers">
        <button
          type="button"
          className="quick-trigger sidebar-search-trigger"
          onClick={onOpenSearch}
          title={
            searchShortcut
              ? tx(
                  `Global im gesamten Workspace suchen (${searchShortcut})`,
                  `Search entire workspace (${searchShortcut})`,
                )
              : tx("Global im gesamten Workspace suchen", "Search entire workspace")
          }
        >
          <Search size={15} />
          <span>{tx("Global suchen…", "Global search…")}</span>
          {searchShortcut && (
            <span className="kbd">
              {searchShortcut
                .replace(/^Ctrl\+/i, tx("Strg+", "Ctrl+"))
                .replace(/Shift\+/i, "⇧")}
            </span>
          )}
        </button>

        <div className="sidebar-primary-actions">
          <button
            type="button"
            className="sidebar-new-btn"
            onClick={() => onNewObject()}
            title={tx("Neues Objekt anlegen (Ctrl+Shift+N)", "Create new object (Ctrl+Shift+N)")}
          >
            <Plus size={16} strokeWidth={2.4} />
            <span>{tx("Neues Objekt", "New object")}</span>
          </button>

          <button
            type="button"
            className="sidebar-fact-btn"
            onClick={onOpenQuickCapture}
            title={tx("Fact schnell erfassen (Ctrl+K)", "Quick capture fact (Ctrl+K)")}
          >
            <Zap size={14} />
            <span>Fact</span>
          </button>
        </div>

        {onOpenAssistant && (
          <button
            type="button"
            className="quick-trigger sidebar-assistant-trigger"
            onClick={onOpenAssistant}
            title={tx("Seshat KI-Assistent öffnen (Ctrl+Shift+A)", "Open Seshat AI Assistant (Ctrl+Shift+A)")}
          >
            <Sparkles size={15} className="assistant-sparkle-icon" />
            <span>{tx("Assistent", "Assistant")}</span>
            <span className="kbd">⇧A</span>
          </button>
        )}

        {onOpenRemote && (
          <button
            type="button"
            className="quick-trigger"
            onClick={onOpenRemote}
            title={tx("Remote PC & agy Konsole (WoL / SSH / tmux)", "Remote PC & agy Console (WoL / SSH / tmux)")}
          >
            <Terminal size={15} />
            <span>{tx("Remote PC (agy)", "Remote PC (agy)")}</span>
          </button>
        )}
      </div>

      <nav className="nav-group" aria-label={tx("Ansichten", "Views")}>
        <div className="nav-journal-row">
          <button
            type="button"
            className="nav-item nav-item-today"
            data-active={isTodayActive}
            onClick={onOpenTodayJournal}
            title={tx("Heutiges Tages-Journal öffnen (Ctrl+Shift+D)", "Open today's daily journal (Ctrl+Shift+D)")}
          >
            <CalendarDays size={15} />
            <span className="nav-item-label">{tx("Journal", "Journal")}</span>
            <span className="kbd">⇧D</span>
          </button>
          <button
            type="button"
            className="nav-journal-quick-btn"
            onClick={() => onOpenJournalDay(getTomorrowDayKey())}
            title={tx("Tages-Journal für morgen vorausschauend anlegen oder öffnen", "Open or plan tomorrow's daily journal")}
          >
            {tx("Morgen", "Tomorrow")}
          </button>
          <button
            type="button"
            className="icon-btn nav-journal-picker-btn"
            data-active={journalPickerOpen}
            onClick={() => {
              setJournalDateDraft(getTomorrowDayKey());
              setJournalPickerOpen((o) => !o);
            }}
            title={tx("Beliebigen Tag als Journal öffnen / vorplanen", "Open or plan journal for any date")}
            aria-label={tx("Beliebigen Tag als Journal wählen", "Pick any journal date")}
            aria-expanded={journalPickerOpen}
          >
            <CalendarPlus size={15} />
          </button>
        </div>
        {journalPickerOpen && (
          <form
            className="nav-journal-picker-row"
            onSubmit={(e) => {
              e.preventDefault();
              if (journalDateDraft) {
                onOpenJournalDay(journalDateDraft);
                setJournalPickerOpen(false);
              }
            }}
          >
            <input
              type="date"
              className="sidebar-date-input"
              value={journalDateDraft}
              onChange={(e) => setJournalDateDraft(e.target.value)}
              aria-label={tx("Journal-Datum wählen", "Select journal date")}
            />
            <button type="submit" className="btn btn-primary btn-sm">
              {tx("Öffnen", "Open")}
            </button>
          </form>
        )}
        {onOpenTasks && (
          <button
            type="button"
            className="nav-item"
            onClick={onOpenTasks}
            title={tx("Nextcloud-Aufgaben & @-Checkbox-Abgleich öffnen", "Open Nextcloud tasks & @-checkbox sync")}
          >
            <CheckSquare size={16} />
            <span className="nav-item-label">{tx("Aufgaben", "Tasks")}</span>
          </button>
        )}
        <button
          type="button"
          className="nav-item"
          data-active={nav.view === "recent"}
          onClick={() => onSelectNav({ view: "recent" })}
        >
          <Clock size={16} />
          <span className="nav-item-label">{tx("Zuletzt geändert", "Recently modified")}</span>
        </button>
        <button
          type="button"
          className="nav-item"
          data-active={nav.view === "timeline"}
          onClick={() => onSelectNav({ view: "timeline" })}
        >
          <CalendarClock size={16} />
          <span className="nav-item-label">{tx("Tagesprotokoll", "Daily log")}</span>
        </button>
        <div className="nav-item-with-action">
          <button
            type="button"
            className="nav-item"
            data-active={nav.view === "types"}
            onClick={() => onSelectNav({ view: "types" })}
          >
            <Tags size={16} />
            <span className="nav-item-label">{tx("Typen", "Types")}</span>
            {types.length > 0 && <span className="nav-item-count">{types.length}</span>}
          </button>
          <button
            type="button"
            className="icon-btn nav-inline-add"
            title={tx("Neuen Typ anlegen", "Create new type")}
            aria-label={tx("Neuen Typ anlegen", "Create new type")}
            onClick={onNewType}
          >
            <Plus size={14} />
          </button>
        </div>
        <button
          type="button"
          className="nav-item"
          data-active={nav.view === "predicates"}
          onClick={() => onSelectNav({ view: "predicates" })}
        >
          <SlidersHorizontal size={16} />
          <span className="nav-item-label">{tx("Eigenschaften", "Properties")}</span>
        </button>
      </nav>

      {pinnedSavedViews.length > 0 && (
        <div className="nav-group">
          <div className="nav-section-header">
            <span className="nav-section-title-icon">
              <Bookmark size={12} style={{ color: "var(--accent)" }} />
              <span>{tx(`Ansichten (${pinnedSavedViews.length})`, `Views (${pinnedSavedViews.length})`)}</span>
            </span>
          </div>
          {pinnedSavedViews.map((sv) => (
            <button
              key={sv.id}
              type="button"
              className="nav-item"
              data-active={nav.view === "types" && nav.savedViewId === sv.id}
              onClick={() =>
                onSelectNav({ view: "types", typeId: sv.typeId, savedViewId: sv.id })
              }
              title={sv.name}
            >
              <span className="nav-item-icon">{sv.icon || "🔖"}</span>
              <span className="nav-item-label">{sv.name}</span>
            </button>
          ))}
        </div>
      )}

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
                data-active={nav.view === "entity" && nav.entityId === item.id}
                onClick={() => onSelectNav({ view: "entity", entityId: item.id })}
              >
                <span>{item.icon}</span>
                <span className="nav-item-label">{item.title}</span>
              </button>
              <button
                type="button"
                className="icon-btn nav-fav-unpin"
                title={tx("Aus Favoriten entfernen", "Remove from favorites")}
                aria-label={tx(`„${item.title}“ aus Favoriten entfernen`, `Remove "${item.title}" from favorites`)}
                onClick={() => onToggleFavorite(item.id)}
              >
                <Star size={12} fill="currentColor" />
              </button>
            </div>
          ))}
        </div>
      )}

      <div className="nav-group sidebar-objects-section">
        <div className="nav-section-header">
          <span>
            {tx("Objekte", "Objects")} ({filteredEntities.length}
            {filteredEntities.length !== entities.length ? ` / ${entities.length}` : ""})
          </span>
          <button
            type="button"
            className="sidebar-section-add-btn"
            title={
              selectedTypeBadge
                ? tx(
                    `Neues Objekt vom Typ „${selectedTypeBadge.title}“ anlegen`,
                    `Create new "${selectedTypeBadge.title}" object`,
                  )
                : tx("Neues Objekt anlegen (Ctrl+Shift+N)", "Create new object (Ctrl+Shift+N)")
            }
            aria-label={tx("Neues Objekt anlegen", "Create new object")}
            onClick={() => onNewObject(selectedTypeFilter || undefined)}
          >
            <Plus size={13} strokeWidth={2.4} />
            <span>{tx("Neu", "New")}</span>
          </button>
        </div>

        {/* Live Object Filter & 1-Row Type Filter */}
        {entities.length > 6 && (
          <div className="sidebar-filter-wrap">
            <Search size={13} className="sidebar-filter-icon" />
            <input
              className="sidebar-filter-input"
              value={objectQuery}
              onChange={(e) => {
                setObjectQuery(e.target.value);
                setVisibleLimit(PAGE_SIZE);
              }}
              onKeyDown={(e) => {
                if (e.key === "Escape" && objectQuery) {
                  e.preventDefault();
                  setObjectQuery("");
                }
              }}
              placeholder={tx("Objekte filtern…", "Filter objects…")}
              aria-label={tx("Objekte filtern", "Filter objects")}
            />
            {objectQuery && (
              <button
                type="button"
                className="sidebar-filter-clear"
                onClick={() => setObjectQuery("")}
                aria-label={tx("Filter leeren", "Clear filter")}
              >
                <X size={12} />
              </button>
            )}
          </div>
        )}

        {activeFilterTypes.length > 0 && (
          <div className="sidebar-type-filter-wrap">
            <div className="sidebar-type-filter-row">
              <div className="sidebar-type-filter" role="group" aria-label={tx("Nach Typ filtern", "Filter by type")}>
                <button
                  type="button"
                  className={selectedTypeFilter === "" ? "pill pill-active" : "pill pill-toggle"}
                  onClick={() => {
                    setSelectedTypeFilter("");
                    setVisibleLimit(PAGE_SIZE);
                  }}
                >
                  {tx("Alle", "All")}
                </button>
                {quickFilterTypes.map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    className={selectedTypeFilter === t.id ? "pill pill-active" : "pill pill-toggle"}
                    onClick={() => {
                      setSelectedTypeFilter((prev) => (prev === t.id ? "" : t.id));
                      setVisibleLimit(PAGE_SIZE);
                    }}
                    title={tx(
                      `Nach Typ „${t.title}“ filtern (${typeCounts.get(t.id)})`,
                      `Filter by type "${t.title}" (${typeCounts.get(t.id)})`,
                    )}
                  >
                    <span>{t.icon}</span>
                    <span>{t.title}</span>
                  </button>
                ))}
              </div>
              {hiddenTypeCount > 0 && (
                <button
                  type="button"
                  className="sidebar-type-more-btn"
                  data-active={typePickerOpen}
                  onClick={() => {
                    setTypePickerQuery("");
                    setTypePickerOpen((o) => !o);
                  }}
                  aria-expanded={typePickerOpen}
                  title={tx("Alle Typen durchsuchen und filtern", "Search and filter all types")}
                >
                  <span>{typePickerOpen ? "×" : `+${hiddenTypeCount}`}</span>
                </button>
              )}
            </div>

            {typePickerOpen && (
              <div className="sidebar-type-picker" role="region" aria-label={tx("Typ-Filter durchsuchen", "Search type filter")}>
                <div className="sidebar-filter-wrap" style={{ marginBlockEnd: "0.3rem" }}>
                  <Search size={13} className="sidebar-filter-icon" />
                  <input
                    ref={typeSearchInputRef}
                    className="sidebar-filter-input"
                    value={typePickerQuery}
                    onChange={(e) => setTypePickerQuery(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Escape") {
                        setTypePickerOpen(false);
                      }
                    }}
                    placeholder={tx(
                      `Typ aus ${activeFilterTypes.length} suchen…`,
                      `Search ${activeFilterTypes.length} types…`,
                    )}
                    aria-label={tx("Typ suchen", "Search type")}
                  />
                  {typePickerQuery && (
                    <button
                      type="button"
                      className="sidebar-filter-clear"
                      onClick={() => setTypePickerQuery("")}
                      aria-label={tx("Typ-Suche leeren", "Clear type search")}
                    >
                      <X size={12} />
                    </button>
                  )}
                </div>
                <div className="sidebar-type-picker-list">
                  {searchedFilterTypes.length === 0 ? (
                    <div className="sidebar-type-picker-empty">{tx("Kein passender Typ.", "No matching type.")}</div>
                  ) : (
                    searchedFilterTypes.map((t) => {
                      const active = selectedTypeFilter === t.id;
                      return (
                        <button
                          key={t.id}
                          type="button"
                          className="sidebar-type-picker-item"
                          data-active={active}
                          onClick={() => {
                            setSelectedTypeFilter((prev) => (prev === t.id ? "" : t.id));
                            setVisibleLimit(PAGE_SIZE);
                            setTypePickerOpen(false);
                          }}
                        >
                          <span>{t.icon}</span>
                          <span className="nav-item-label">{t.title}</span>
                          <span className="nav-item-count">{typeCounts.get(t.id)}</span>
                          {active && <Check size={13} />}
                        </button>
                      );
                    })
                  )}
                </div>
              </div>
            )}
          </div>
        )}

        {visibleEntities.length === 0 ? (
          <div style={{ padding: "0.4rem 0.55rem", fontSize: "0.78rem", color: "var(--text-faint)" }}>
            {tx("Keine passenden Objekte.", "No matching objects.")}
          </div>
        ) : (
          visibleEntities.map((item) => (
            <button
              key={item.id}
              type="button"
              className="nav-item"
              data-active={nav.view === "entity" && nav.entityId === item.id}
              onClick={() => onSelectNav({ view: "entity", entityId: item.id })}
            >
              <span>{item.icon}</span>
              <span className="nav-item-label">{item.title}</span>
              {item.hasConflict && (
                <span
                  className="nav-item-conflict"
                  title={tx("Sync-Konflikt — öffnen zum Auflösen", "Sync conflict — open to resolve")}
                >
                  ⚡
                </span>
              )}
              {item.factCount > 0 && <span className="nav-item-count">{item.factCount}</span>}
            </button>
          ))
        )}

        {remainingCount > 0 && (
          <button
            type="button"
            className="btn btn-sm"
            style={{ marginBlockStart: "0.25rem", justifyContent: "center" }}
            onClick={() => setVisibleLimit((n) => n + PAGE_SIZE)}
          >
            {tx(
              `+ ${Math.min(PAGE_SIZE, remainingCount)} weitere (${remainingCount} übrig)`,
              `+ ${Math.min(PAGE_SIZE, remainingCount)} more (${remainingCount} left)`,
            )}
          </button>
        )}

        {archivedEntities.length > 0 && (
          <div style={{ marginBlockStart: "0.35rem" }}>
            <button
              type="button"
              className="nav-item"
              style={{ color: "var(--text-faint)", fontSize: "0.8rem" }}
              onClick={() => setArchiveOpen((o) => !o)}
            >
              {archiveOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
              <Archive size={13} />
              <span className="nav-item-label">{tx(`Archiv (${archivedEntities.length})`, `Archive (${archivedEntities.length})`)}</span>
            </button>
            {archiveOpen &&
              archivedEntities.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className="nav-item"
                  style={{ opacity: 0.72, paddingInlineStart: "1.4rem" }}
                  data-active={nav.view === "entity" && nav.entityId === item.id}
                  onClick={() => onSelectNav({ view: "entity", entityId: item.id })}
                >
                  <span>{item.icon}</span>
                  <span className="nav-item-label">{item.title}</span>
                </button>
              ))}
          </div>
        )}

        {onOpenTrash && (
          <div style={{ marginBlockStart: "0.25rem" }}>
            <button
              type="button"
              className="nav-item"
              style={{ color: trashedCount > 0 ? "var(--text-muted)" : "var(--text-faint)", fontSize: "0.8rem" }}
              onClick={onOpenTrash}
            >
              <Trash2 size={13} />
              <span className="nav-item-label">{tx("Papierkorb", "Trash")}</span>
              {trashedCount > 0 && <span className="nav-item-count">{trashedCount}</span>}
            </button>
          </div>
        )}
      </div>

      <div className="sync-footer" style={{ marginBlockStart: "auto" }}>
        {isDesktop ? (
          <>
            <button
              type="button"
              className="sync-status-btn"
              data-error={syncStatus?.lastError ? "true" : "false"}
              onClick={onOpenSync}
              title={tx("Sync-Einstellungen öffnen", "Open sync settings")}
            >
              {syncConfigured ? <Cloud size={15} /> : <CloudOff size={15} />}
              <span className="nav-item-label">{syncLabel}</span>
            </button>
            {onOpenImport && (
              <button
                type="button"
                className="icon-btn"
                onClick={onOpenImport}
                title={tx("Aus Anytype importieren", "Import from Anytype")}
                aria-label={tx("Aus Anytype importieren", "Import from Anytype")}
              >
                <Upload size={14} />
              </button>
            )}
            <button
              type="button"
              className="icon-btn"
              onClick={onOpenSettings}
              title={tx("Einstellungen & Integrationen (KI, CalDAV, Immich, Struktur)", "Settings & Integrations (AI, CalDAV, Immich, Structure)")}
              aria-label={tx("Einstellungen", "Settings")}
            >
              <Settings size={14} />
            </button>
            <button
              type="button"
              className="icon-btn"
              onClick={onOpenExport}
              title={tx("Daten exportieren (JSON / Markdown / CSV)", "Export data (JSON / Markdown / CSV)")}
              aria-label={tx("Daten exportieren", "Export data")}
            >
              <Download size={14} />
            </button>
            {syncConfigured && (
              <button
                type="button"
                className="icon-btn"
                disabled={syncing}
                onClick={onTriggerSync}
                title={tx("Jetzt synchronisieren", "Sync now")}
                aria-label={tx("Jetzt synchronisieren", "Sync now")}
              >
                <RefreshCw size={14} className={syncing ? "spin" : undefined} />
              </button>
            )}
          </>
        ) : (
          <>
            <div className="sync-status-btn" style={{ cursor: "default" }}>
              <Cloud size={15} style={{ color: "var(--success)" }} />
              <span className="nav-item-label">{tx("Live-Sync aktiv", "Live sync active")}</span>
            </div>
            <button
              type="button"
              className="icon-btn"
              onClick={onOpenSettings}
              title={tx("Einstellungen & Integrationen (KI, CalDAV, Immich, Struktur)", "Settings & Integrations (AI, CalDAV, Immich, Structure)")}
              aria-label={tx("Einstellungen", "Settings")}
            >
              <Settings size={14} />
            </button>
            <button
              type="button"
              className="icon-btn"
              onClick={onOpenExport}
              title={tx("Daten exportieren (JSON / Markdown / CSV)", "Export data (JSON / Markdown / CSV)")}
              aria-label={tx("Daten exportieren", "Export data")}
            >
              <Download size={14} />
            </button>
            {onWebLogout && (
              <button
                type="button"
                className="icon-btn"
                onClick={onWebLogout}
                title={tx("Abmelden (Token entfernen)", "Sign out (remove token)")}
                aria-label={tx("Abmelden", "Sign out")}
              >
                <LogOut size={14} />
              </button>
            )}
          </>
        )}
      </div>
    </aside>
  );
}
