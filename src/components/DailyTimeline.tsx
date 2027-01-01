import { useEffect, useMemo, useState } from "react";
import {
  ArrowDownUp,
  BookOpen,
  CalendarClock,
  CalendarDays,
  CalendarRange,
  CheckSquare,
  ChevronLeft,
  ChevronRight,
  Download,
  ExternalLink,
  ListChecks,
  Paperclip,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Trash2,
  X,
  Zap,
} from "lucide-react";
import { api } from "../api";
import { getIntlLocale, useI18n, type Locale } from "../i18n";
import type {
  Entity,
  EntityListItem,
  JournalNoteEntry,
  PredicateDef,
  TimelineEntry,
  TimelineFilter,
  UpdateFactInput,
} from "../types";
import {
  downloadTextFile,
  formatDateTime,
  formatDayHeading,
  formatFactValue,
  toLocalDayKey,
} from "../utils/format";
import { EntityPicker } from "./EntityPicker";
import { FactEditInlineForm } from "./FactEditInlineForm";
import { JournalTasksPanel } from "./JournalTasksPanel";
import { NextcloudTasksTab } from "./NextcloudTasksTab";
import { SearchableSelect } from "./SearchableSelect";
import {
  extractDocPlainText,
  hasMeaningfulNoteContent,
  ReadOnlyDocView,
  sliceMonthlyDocForRange,
} from "./ReadOnlyDocView";

type ProtocolMode = "facts" | "week" | "month" | "year" | "tasks";
type TasksSubTab = "journal" | "caldav";

const TASKS_SUBTAB_STORAGE_KEY = "seshat_tasks_subtab";

function loadTasksSubTab(): TasksSubTab {
  try {
    return localStorage.getItem(TASKS_SUBTAB_STORAGE_KEY) === "caldav" ? "caldav" : "journal";
  } catch {
    return "journal";
  }
}

interface DailyTimelineProps {
  entries: TimelineEntry[];
  entities: EntityListItem[];
  predicates: PredicateDef[];
  filter: TimelineFilter;
  dailyRefreshTick?: number;
  initialMode?: ProtocolMode;
  initialModeTick?: number;
  onChangeFilter: (next: TimelineFilter) => void;
  onSelectEntity: (entityId: string) => void;
  onOpenJournalDay?: (dayKey: string) => void;
  onEnsureJournalDay?: (dayKey: string) => Promise<Entity | null>;
  onJournalDocsMutated?: (updatedEntities: Entity[]) => Promise<void>;
  onSyncJournalNextcloud?: () => Promise<void>;
  journalNextcloudSyncing?: boolean;
  journalNextcloudFeedback?: { ok: boolean; text: string } | null;
  onDismissJournalNextcloudFeedback?: () => void;
  onUpdateFact?: (input: UpdateFactInput) => Promise<void>;
  onRetractFact: (factId: string) => Promise<void>;
  onOpenQuickCapture: () => void;
}

const MONTH_NAMES_SHORT_DE = [
  "Jan", "Feb", "Mär", "Apr", "Mai", "Jun", "Jul", "Aug", "Sep", "Okt", "Nov", "Dez",
];
const MONTH_NAMES_SHORT_EN = [
  "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
];

const MONTH_NAMES_LONG_DE = [
  "Januar", "Februar", "März", "April", "Mai", "Juni",
  "Juli", "August", "September", "Oktober", "November", "Dezember",
];
const MONTH_NAMES_LONG_EN = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

function getIsoWeekNumber(date: Date): number {
  const d = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
  const dayNum = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  return Math.ceil(((d.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
}

function getMondayOfWeek(d: Date): Date {
  const copy = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const day = copy.getDay(); // 0=Sun..6=Sat
  const diff = day === 0 ? -6 : 1 - day;
  copy.setDate(copy.getDate() + diff);
  return copy;
}

function computePeriodRange(
  mode: "week" | "month" | "year",
  anchor: Date,
  locale: Locale,
): { from: string; to: string; label: string } {
  const y = anchor.getFullYear();
  const m = anchor.getMonth();
  const longMonths = locale === "en" ? MONTH_NAMES_LONG_EN : MONTH_NAMES_LONG_DE;

  if (mode === "week") {
    const mon = getMondayOfWeek(anchor);
    const sun = new Date(mon.getFullYear(), mon.getMonth(), mon.getDate() + 6);
    const kw = getIsoWeekNumber(mon);
    const startFmt = new Intl.DateTimeFormat(getIntlLocale(locale), {
      day: "2-digit",
      month: mon.getMonth() === sun.getMonth() ? undefined : "short",
    }).format(mon);
    const endFmt = new Intl.DateTimeFormat(getIntlLocale(locale), {
      day: "2-digit",
      month: "short",
      year: "numeric",
    }).format(sun);
    return {
      from: toLocalDayKey(mon),
      to: toLocalDayKey(sun),
      label: `${locale === "en" ? "W" : "KW "}${kw} · ${startFmt}–${endFmt}`,
    };
  }

  if (mode === "month") {
    const first = new Date(y, m, 1);
    const last = new Date(y, m + 1, 0);
    return {
      from: toLocalDayKey(first),
      to: toLocalDayKey(last),
      label: `${longMonths[m]} ${y}`,
    };
  }

  return {
    from: `${y}-01-01`,
    to: `${y}-12-31`,
    label: locale === "en" ? `Year ${y}` : `Jahr ${y}`,
  };
}

function shiftAnchor(mode: "week" | "month" | "year", anchor: Date, delta: number): Date {
  const y = anchor.getFullYear();
  const m = anchor.getMonth();
  const d = anchor.getDate();
  if (mode === "week") return new Date(y, m, d + delta * 7);
  if (mode === "month") return new Date(y, m + delta, 1);
  return new Date(y + delta, 0, 1);
}

function formatJournalEntryHeading(entry: JournalNoteEntry, locale: Locale): string {
  if (entry.scope === "daily") {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(entry.dayKey);
    if (m) {
      const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
      return new Intl.DateTimeFormat(getIntlLocale(locale), {
        weekday: "long",
        day: "2-digit",
        month: "long",
        year: "numeric",
      }).format(d);
    }
  }
  return entry.title;
}

export function DailyTimeline({
  entries,
  entities,
  predicates,
  filter,
  dailyRefreshTick = 0,
  initialMode,
  initialModeTick = 0,
  onChangeFilter,
  onSelectEntity,
  onOpenJournalDay,
  onEnsureJournalDay,
  onJournalDocsMutated,
  onSyncJournalNextcloud,
  journalNextcloudSyncing = false,
  journalNextcloudFeedback = null,
  onDismissJournalNextcloudFeedback,
  onUpdateFact,
  onRetractFact,
  onOpenQuickCapture,
}: DailyTimelineProps) {
  const { locale, tx } = useI18n();
  const [editingFactId, setEditingFactId] = useState<string | null>(null);
  const monthNamesShort = locale === "en" ? MONTH_NAMES_SHORT_EN : MONTH_NAMES_SHORT_DE;
  const monthNamesLong = locale === "en" ? MONTH_NAMES_LONG_EN : MONTH_NAMES_LONG_DE;
  const [mode, setMode] = useState<ProtocolMode>(initialMode ?? "facts");
  const [tasksSubTab, setTasksSubTab] = useState<TasksSubTab>(loadTasksSubTab);
  const [journalTaskCount, setJournalTaskCount] = useState<number | null>(null);
  const [anchorDate, setAnchorDate] = useState<Date>(() => new Date());

  const handleSetTasksSubTab = (next: TasksSubTab) => {
    setTasksSubTab(next);
    try {
      localStorage.setItem(TASKS_SUBTAB_STORAGE_KEY, next);
    } catch {
      // ignore storage errors
    }
  };

  useEffect(() => {
    if (initialMode && initialModeTick > 0) {
      setMode(initialMode);
    }
  }, [initialMode, initialModeTick]);
  const [journalNotes, setJournalNotes] = useState<JournalNoteEntry[]>([]);
  const [notesLoading, setNotesLoading] = useState(false);
  const [notesQuery, setNotesQuery] = useState("");
  const [onlyNonEmpty, setOnlyNonEmpty] = useState(true);
  const [newestFirst, setNewestFirst] = useState(true);

  const periodRange = useMemo(
    () =>
      mode === "facts" || mode === "tasks"
        ? null
        : computePeriodRange(mode, anchorDate, locale),
    [mode, anchorDate, locale],
  );

  useEffect(() => {
    if (mode === "facts" || mode === "tasks" || !periodRange) return;
    let cancelled = false;
    setNotesLoading(true);
    api
      .listJournalNotes(periodRange.from, periodRange.to)
      .then((res) => {
        if (!cancelled) setJournalNotes(res);
      })
      .catch(() => {
        if (!cancelled) setJournalNotes([]);
      })
      .finally(() => {
        if (!cancelled) setNotesLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [mode, periodRange, dailyRefreshTick]);

  const preparedNotes = useMemo(() => {
    if (mode === "facts" || mode === "tasks" || !periodRange) return [];
    const q = notesQuery.trim().toLowerCase();
    const out: Array<JournalNoteEntry & { effectiveDoc: Record<string, unknown> }> = [];

    for (const entry of journalNotes) {
      // In week view, skip yearly overview notes and slice monthly journals to matching day headings
      if (mode === "week" && entry.scope === "yearly") continue;
      let effectiveDoc = entry.docJson;
      if (mode === "week" && entry.scope === "monthly") {
        const sliced = sliceMonthlyDocForRange(entry.docJson, periodRange.from, periodRange.to);
        if (!sliced) continue;
        effectiveDoc = sliced;
      }
      if (onlyNonEmpty && !hasMeaningfulNoteContent(effectiveDoc)) continue;
      if (q) {
        const hay = `${entry.title} ${extractDocPlainText(effectiveDoc)}`.toLowerCase();
        if (!hay.includes(q)) continue;
      }
      out.push({ ...entry, effectiveDoc });
    }

    out.sort((a, b) => {
      const cmp = a.dayKey.localeCompare(b.dayKey);
      if (cmp !== 0) return newestFirst ? -cmp : cmp;
      return a.title.localeCompare(b.title, "de");
    });
    return out;
  }, [mode, periodRange, journalNotes, notesQuery, onlyNonEmpty, newestFirst]);

  // Month jump bar data for Year view
  const yearMonthCounts = useMemo(() => {
    const counts = new Array<number>(12).fill(0);
    if (mode !== "year") return counts;
    for (const item of preparedNotes) {
      const m = Number(item.dayKey.slice(5, 7));
      if (m >= 1 && m <= 12) counts[m - 1] += 1;
    }
    return counts;
  }, [mode, preparedNotes]);

  const hasFilter = Boolean(
    filter.entityId || filter.predicateId || filter.from || filter.to || filter.query?.trim(),
  );

  // Group fact entries by local day
  const groups = new Map<string, { heading: string; items: TimelineEntry[] }>();
  for (const entry of entries) {
    const dayKey = toLocalDayKey(new Date(entry.fact.observedAt));
    let group = groups.get(dayKey);
    if (!group) {
      group = { heading: formatDayHeading(entry.fact.observedAt), items: [] };
      groups.set(dayKey, group);
    }
    group.items.push(entry);
  }

  const handleExportCsv = async () => {
    const csv = await api.exportFactsCsv(filter.entityId, filter.predicateId);
    const today = toLocalDayKey(new Date());
    downloadTextFile(`seshat-protokoll-${today}.csv`, csv, "text/csv;charset=utf-8");
  };

  const todayKey = toLocalDayKey(new Date());
  const tomorrowKey = (() => {
    const d = new Date();
    d.setDate(d.getDate() + 1);
    return toLocalDayKey(d);
  })();

  return (
    <div className="main-inner">
      <div className="section-bar" style={{ marginBlockEnd: 0 }}>
        <div>
          <h1 style={{ margin: 0, fontSize: "1.6rem", letterSpacing: "-0.02em" }}>
            {tx("Tagesprotokoll", "Daily Log")}
          </h1>
          <p style={{ margin: "0.2rem 0 0", color: "var(--text-muted)", fontSize: "0.86rem" }}>
            {mode === "facts"
              ? tx(
                  "Alle bitemporalen Facts quer über alle Objekte — sortiert nach Beobachtungszeitpunkt.",
                  "All bitemporal facts across all objects — sorted by observation time.",
                )
              : mode === "tasks"
                ? tx(
                    "Offene Aufgaben aus deinen Tagesjournalen der letzten Tage bündeln, abhaken oder per Mehrfachauswahl verschieben.",
                    "Review open tasks from recent daily journals, check them off, or bulk-move them to another day.",
                  )
                : tx(
                    "Alle Journal-Notizen des gewählten Zeitraums kompakt untereinander (reine Leseansicht ohne Anhänge & Eigenschaften).",
                    "All journal notes for the selected period in one clean reader view.",
                  )}
          </p>
        </div>
        <div style={{ display: "flex", gap: "0.45rem", flexWrap: "wrap" }}>
          {onSyncJournalNextcloud && (
            <button
              type="button"
              className="btn"
              disabled={journalNextcloudSyncing}
              onClick={() => {
                onSyncJournalNextcloud().catch(() => {});
              }}
              title={tx("Offene & abgehakte @-Checkboxen sofort mit Nextcloud-Aufgaben abgleichen", "Sync open & checked @-checkboxes with Nextcloud Tasks")}
            >
              <RefreshCw size={15} className={journalNextcloudSyncing ? "spin" : undefined} />
              {journalNextcloudSyncing ? tx("Gleiche ab…", "Syncing…") : tx("Mit Kalender abgleichen", "Sync with calendar")}
            </button>
          )}
          {mode === "facts" ? (
            <>
              <button
                type="button"
                className="btn"
                onClick={handleExportCsv}
                title={tx("Gefilterte Facts als CSV", "Export filtered facts as CSV")}
              >
                <Download size={15} />
                CSV
              </button>
              <button type="button" className="btn btn-primary" onClick={onOpenQuickCapture}>
                <Zap size={15} />
                {tx("Quick-Capture", "Quick capture")}
              </button>
            </>
          ) : (
            onOpenJournalDay && (
              <>
                <button
                  type="button"
                  className="btn"
                  onClick={() => onOpenJournalDay(todayKey)}
                  title={tx("Heutiges Tages-Journal öffnen oder anlegen", "Open or create today's daily journal")}
                >
                  <CalendarDays size={15} />
                  {tx("Heute", "Today")}
                </button>
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => onOpenJournalDay(tomorrowKey)}
                  title={tx("Tages-Journal für morgen vorplanen", "Plan tomorrow's daily journal")}
                >
                  <Plus size={15} />
                  {tx("Morgen", "Tomorrow")}
                </button>
              </>
            )
          )}
        </div>
      </div>

      {/* Mode Tabs: Facts | Woche | Monat | Jahr */}
      {journalNextcloudFeedback && (
        <div
          className={journalNextcloudFeedback.ok ? "bday-cal-feedback" : "bday-cal-error"}
          role="status"
        >
          <span>{journalNextcloudFeedback.text}</span>
          {onDismissJournalNextcloudFeedback && (
            <button
              type="button"
              className="icon-btn"
              onClick={onDismissJournalNextcloudFeedback}
              aria-label={tx("Hinweis schließen", "Dismiss notice")}
            >
              <X size={13} />
            </button>
          )}
        </div>
      )}
      <div className="entity-tabs" role="tablist" aria-label={tx("Tagesprotokoll-Ansicht", "Daily log view")}>
        <button
          type="button"
          role="tab"
          aria-selected={mode === "facts"}
          className="entity-tab"
          data-active={mode === "facts"}
          onClick={() => setMode("facts")}
        >
          <CalendarClock size={15} />
          <span>Facts</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={mode === "tasks"}
          className="entity-tab"
          data-active={mode === "tasks"}
          onClick={() => setMode("tasks")}
        >
          <CheckSquare size={15} />
          <span>{tx("Aufgaben", "Tasks")}</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={mode === "week"}
          className="entity-tab"
          data-active={mode === "week"}
          onClick={() => setMode("week")}
        >
          <CalendarDays size={15} />
          <span>{tx("Woche", "Week")}</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={mode === "month"}
          className="entity-tab"
          data-active={mode === "month"}
          onClick={() => setMode("month")}
        >
          <CalendarRange size={15} />
          <span>{tx("Monat", "Month")}</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={mode === "year"}
          className="entity-tab"
          data-active={mode === "year"}
          onClick={() => setMode("year")}
        >
          <BookOpen size={15} />
          <span>{tx("Jahr", "Year")}</span>
        </button>
      </div>

      {mode === "tasks" ? (
        <div className="jt-tasks-container">
          {onEnsureJournalDay && (
            <div
              className="jt-tasks-subtabs"
              role="tablist"
              aria-label={tx("Aufgaben-Quelle wählen", "Choose task source")}
            >
              <button
                type="button"
                role="tab"
                aria-selected={tasksSubTab === "journal"}
                className="jt-tasks-subtab"
                data-active={tasksSubTab === "journal"}
                onClick={() => handleSetTasksSubTab("journal")}
              >
                <ListChecks size={14} />
                <span>{tx("Journal-Aufgaben", "Journal tasks")}</span>
                {journalTaskCount !== null && (
                  <span className="entity-tab-count">{journalTaskCount}</span>
                )}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={tasksSubTab === "caldav"}
                className="jt-tasks-subtab"
                data-active={tasksSubTab === "caldav"}
                onClick={() => handleSetTasksSubTab("caldav")}
              >
                <CheckSquare size={14} />
                <span>{tx("Kalender / Nextcloud", "Calendar / Nextcloud")}</span>
              </button>
            </div>
          )}

          {tasksSubTab === "journal" && onEnsureJournalDay ? (
            <JournalTasksPanel
              variant="page"
              allEntities={entities}
              dailyRefreshTick={dailyRefreshTick}
              onEnsureJournalDay={onEnsureJournalDay}
              onOpenJournalDay={onOpenJournalDay}
              onSelectEntity={onSelectEntity}
              onJournalDocsMutated={onJournalDocsMutated}
              onCountChange={setJournalTaskCount}
            />
          ) : (
            <NextcloudTasksTab
              dailyRefreshTick={dailyRefreshTick}
              onSelectEntity={onSelectEntity}
              onSyncJournalNextcloud={onSyncJournalNextcloud}
              journalNextcloudSyncing={journalNextcloudSyncing}
            />
          )}
        </div>
      ) : mode === "facts" ? (
        <>
          {/* Filter Bar */}
          <div className="filter-bar" role="region" aria-label={tx("Protokoll filtern", "Filter log")}>
            <div className="filter-search">
              <Search size={14} className="filter-search-icon" />
              <input
                className="input filter-search-input"
                value={filter.query ?? ""}
                onChange={(e) => onChangeFilter({ ...filter, query: e.target.value })}
                onKeyDown={(e) => {
                  if (e.key === "Escape" && filter.query) {
                    e.preventDefault();
                    onChangeFilter({ ...filter, query: "" });
                  }
                }}
                placeholder={tx("Text / Notiz filtern…", "Filter text / note…")}
                aria-label={tx("Text filtern", "Filter text")}
              />
              {filter.query && (
                <button
                  type="button"
                  className="search-clear-btn"
                  aria-label={tx("Textfilter leeren", "Clear text filter")}
                  onClick={() => onChangeFilter({ ...filter, query: "" })}
                >
                  <X size={13} />
                </button>
              )}
            </div>

            <EntityPicker
              className="timeline-entity-picker"
              entities={entities}
              value={filter.entityId ?? ""}
              onChange={(next) =>
                onChangeFilter({ ...filter, entityId: next || undefined })
              }
              placeholder={tx("Alle Objekte", "All objects")}
              clearLabel={tx("Alle Objekte", "All objects")}
              ariaLabel={tx("Nach Objekt filtern", "Filter by object")}
            />

            <SearchableSelect
              className="timeline-predicate-picker"
              options={predicates.map((p) => ({
                value: p.id,
                label: p.title,
                icon: p.icon,
                keywords: p.slug,
              }))}
              value={filter.predicateId ?? ""}
              onChange={(next) =>
                onChangeFilter({ ...filter, predicateId: next || undefined })
              }
              allowClear
              placeholder={tx("Alle Eigenschaften", "All properties")}
              searchPlaceholder={tx("Eigenschaft filtern…", "Filter property…")}
              clearLabel={tx("Alle Eigenschaften", "All properties")}
              ariaLabel={tx("Nach Eigenschaft filtern", "Filter by property")}
            />

            <input
              type="date"
              className="input"
              value={filter.from ?? ""}
              onChange={(e) => onChangeFilter({ ...filter, from: e.target.value || undefined })}
              title={tx("Von Datum", "From date")}
              aria-label={tx("Von Datum", "From date")}
            />

            <input
              type="date"
              className="input"
              value={filter.to ?? ""}
              onChange={(e) => onChangeFilter({ ...filter, to: e.target.value || undefined })}
              title={tx("Bis Datum", "To date")}
              aria-label={tx("Bis Datum", "To date")}
            />

            {hasFilter && (
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => onChangeFilter({ limit: filter.limit })}
                title={tx("Filter zurücksetzen", "Reset filters")}
              >
                <RotateCcw size={13} />
                {tx("Zurücksetzen", "Reset")}
              </button>
            )}
          </div>

          {entries.length === 0 ? (
            <div className="empty-state">
              {hasFilter
                ? tx("Keine Einträge für die aktuellen Filter gefunden.", "No entries match the current filters.")
                : tx("Noch keine Einträge im Protokoll.", "No entries in the log yet.")}
            </div>
          ) : (
            <div className="timeline-list">
              {[...groups.entries()].map(([dayKey, group]) => (
                <section key={dayKey} className="timeline-day-group">
                  <h2 className="timeline-day-heading">
                    {group.heading} ({group.items.length})
                  </h2>
                  {group.items.map((entry) => {
                    const isEditing = editingFactId === entry.fact.id;
                    const isNoteOnlyNumeric =
                      entry.predicate.valueType === "number" &&
                      entry.fact.valueNumber === null &&
                      Boolean(entry.fact.note);
                    if (isEditing && onUpdateFact) {
                      return (
                        <div key={entry.fact.id} className="timeline-row timeline-row-editing">
                          <FactEditInlineForm
                            fact={entry.fact}
                            predicate={entry.predicate}
                            subjectId={entry.subject.id}
                            allEntities={entities}
                            onSave={onUpdateFact}
                            onCancel={() => setEditingFactId(null)}
                          />
                        </div>
                      );
                    }
                    return (
                      <div key={entry.fact.id} className="timeline-row">
                        <span>{entry.predicate.icon}</span>
                        <div className="timeline-main">
                          <div className="timeline-headline">
                            <button
                              type="button"
                              className="timeline-subject-btn"
                              onClick={() => onSelectEntity(entry.subject.id)}
                            >
                              <span>{entry.subject.icon}</span>
                              <span>{entry.subject.title}</span>
                            </button>
                            <span style={{ color: "var(--text-muted)" }}>
                              {entry.predicate.title}:
                            </span>
                            {entry.valueEntity ? (
                              <button
                                type="button"
                                className="timeline-subject-btn"
                                onClick={() => onSelectEntity(entry.valueEntity!.id)}
                              >
                                <span>{entry.valueEntity.icon}</span>
                                <span>{entry.valueEntity.title}</span>
                              </button>
                            ) : (
                              <span className="timeline-value" style={{ whiteSpace: "pre-wrap" }}>
                                {formatFactValue(entry.fact, entry.predicate)}
                              </span>
                            )}
                          </div>
                          {entry.fact.note && !isNoteOnlyNumeric && (
                            <div className="timeline-note">{entry.fact.note}</div>
                          )}
                        </div>
                        <div className="timeline-meta">{formatDateTime(entry.fact.observedAt)}</div>
                        {onUpdateFact && (
                          <button
                            type="button"
                            className="icon-btn"
                            title={tx("Fact bearbeiten", "Edit fact")}
                            aria-label={tx("Fact bearbeiten", "Edit fact")}
                            onClick={() => setEditingFactId(entry.fact.id)}
                          >
                            <Pencil size={14} />
                          </button>
                        )}
                        <button
                          type="button"
                          className="icon-btn btn-danger"
                          title={tx("Fact widerrufen", "Retract fact")}
                          aria-label={tx("Fact widerrufen", "Retract fact")}
                          onClick={() => onRetractFact(entry.fact.id)}
                        >
                          <Trash2 size={14} />
                        </button>
                      </div>
                    );
                  })}
                </section>
              ))}
            </div>
          )}
        </>
      ) : (
        /* Journal Notes Reader View: Week / Month / Year */
        <div className="journal-period-view">
          <div className="journal-period-bar">
            <div className="journal-period-nav">
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => setAnchorDate((d) => shiftAnchor(mode, d, -1))}
                aria-label={tx("Vorheriger Zeitraum", "Previous period")}
              >
                <ChevronLeft size={15} />
              </button>
              <strong className="journal-period-title">{periodRange?.label}</strong>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => setAnchorDate((d) => shiftAnchor(mode, d, 1))}
                aria-label={tx("Nächster Zeitraum", "Next period")}
              >
                <ChevronRight size={15} />
              </button>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => setAnchorDate(new Date())}
              >
                {tx("Aktuell", "Current")}
              </button>
            </div>

            <div className="journal-period-controls">
              <div className="filter-search" style={{ minInlineSize: "170px" }}>
                <Search size={13} className="filter-search-icon" />
                <input
                  className="input filter-search-input"
                  value={notesQuery}
                  spellCheck={false}
                  onChange={(e) => setNotesQuery(e.target.value)}
                  placeholder={tx("In Notizen filtern…", "Filter notes…")}
                  aria-label={tx("Notizen im Zeitraum filtern", "Filter notes in period")}
                />
                {notesQuery && (
                  <button
                    type="button"
                    className="search-clear-btn"
                    aria-label={tx("Filter leeren", "Clear filter")}
                    onClick={() => setNotesQuery("")}
                  >
                    <X size={13} />
                  </button>
                )}
              </div>

              <button
                type="button"
                className="btn btn-sm"
                onClick={() => setNewestFirst((v) => !v)}
                title={tx("Sortierreihenfolge wechseln", "Toggle sort order")}
              >
                <ArrowDownUp size={13} />
                <span>{newestFirst ? tx("Neueste oben", "Newest first") : tx("Chronologisch", "Oldest first")}</span>
              </button>

              <label className="recent-archive-toggle">
                <input
                  type="checkbox"
                  checked={onlyNonEmpty}
                  onChange={(e) => setOnlyNonEmpty(e.target.checked)}
                />
                <span>{tx("Nur mit Inhalt", "Non-empty only")}</span>
              </label>
            </div>
          </div>

          {mode === "year" && (
            <div className="journal-year-months" aria-label={tx("Monats-Sprungleiste", "Jump to month")}>
              {monthNamesShort.map((label, idx) => {
                const count = yearMonthCounts[idx];
                const monthKey = `${anchorDate.getFullYear()}-${String(idx + 1).padStart(2, "0")}`;
                return (
                  <button
                    key={label}
                    type="button"
                    className={count > 0 ? "pill pill-toggle" : "pill"}
                    disabled={count === 0}
                    style={count === 0 ? { opacity: 0.4 } : undefined}
                    onClick={() => {
                      const target = document.getElementById(`journal-month-${monthKey}`);
                      target?.scrollIntoView({ behavior: "smooth", block: "start" });
                    }}
                  >
                    <span>{label}</span>
                    {count > 0 && <span style={{ opacity: 0.7 }}>{count}</span>}
                  </button>
                );
              })}
            </div>
          )}

          {notesLoading ? (
            <div className="empty-state">{tx("Lade Journal-Notizen…", "Loading journal notes…")}</div>
          ) : preparedNotes.length === 0 ? (
            <div className="empty-state">
              {notesQuery.trim()
                ? tx(
                    `Keine Journal-Notizen für „${notesQuery.trim()}“ in diesem Zeitraum.`,
                    `No journal notes match "${notesQuery.trim()}" in this period.`,
                  )
                : tx(
                    `Keine Journal-Notizen in ${periodRange?.label ?? "diesem Zeitraum"} gefunden.`,
                    `No journal notes found for ${periodRange?.label ?? "this period"}.`,
                  )}
            </div>
          ) : (
            <div className="journal-notes-feed">
              {preparedNotes.map((entry, idx) => {
                const monthKey = entry.dayKey.slice(0, 7);
                const prevMonthKey = idx > 0 ? preparedNotes[idx - 1].dayKey.slice(0, 7) : null;
                const showMonthAnchor = mode === "year" && monthKey !== prevMonthKey;
                const monthIdx = Number(monthKey.slice(5, 7)) - 1;

                return (
                  <div key={`${entry.entityId}-${entry.dayKey}`}>
                    {showMonthAnchor && (
                      <h2 id={`journal-month-${monthKey}`} className="journal-year-month-heading">
                        {monthNamesLong[monthIdx] ?? monthKey} {monthKey.slice(0, 4)}
                      </h2>
                    )}
                    <article className="journal-note-card">
                      <header className="journal-note-card-head">
                        <button
                          type="button"
                          className="journal-note-title-btn"
                          onClick={() => onSelectEntity(entry.entityId)}
                          title={tx("Im Editor öffnen", "Open in editor")}
                        >
                          <span className="journal-note-icon">{entry.icon}</span>
                          <span>{formatJournalEntryHeading(entry, locale)}</span>
                          {entry.scope === "monthly" && (
                            <span className="mode-badge">{tx("Monats-Journal", "Monthly journal")}</span>
                          )}
                          {entry.scope === "yearly" && (
                            <span className="mode-badge">{tx("Jahres-Journal", "Yearly journal")}</span>
                          )}
                        </button>
                        <div className="journal-note-head-meta">
                          {entry.attachmentCount > 0 && (
                            <span
                              className="journal-note-att-badge"
                              title={tx(
                                `${entry.attachmentCount} Bild(er)/Anhänge im Objekt`,
                                `${entry.attachmentCount} media/attachment(s) on this object`,
                              )}
                            >
                              <Paperclip size={12} />
                              {entry.attachmentCount}
                            </span>
                          )}
                          <button
                            type="button"
                            className="btn btn-sm"
                            onClick={() => onSelectEntity(entry.entityId)}
                          >
                            <ExternalLink size={13} />
                            <span>{tx("Öffnen", "Open")}</span>
                          </button>
                        </div>
                      </header>
                      <div className="journal-note-card-body">
                        <ReadOnlyDocView
                          docJson={entry.effectiveDoc}
                          onSelectEntity={onSelectEntity}
                        />
                      </div>
                    </article>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
