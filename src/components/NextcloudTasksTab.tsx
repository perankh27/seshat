import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  Calendar,
  CalendarClock,
  CalendarX2,
  Check,
  CheckCircle2,
  CheckSquare,
  ChevronDown,
  ChevronRight,
  Circle,
  ExternalLink,
  Link2,
  Loader2,
  RefreshCw,
  RotateCcw,
  Search,
  Square,
  Undo2,
  X,
} from "lucide-react";
import { api, isTauriRuntime } from "../api";
import { useI18n } from "../i18n";
import type {
  JournalCheckboxSyncStatus,
  NextcloudTaskItem,
  NextcloudTasksOverview,
} from "../types";
import { toLocalDayKey } from "../utils/format";

interface NextcloudTasksTabProps {
  dailyRefreshTick?: number;
  onSelectEntity: (entityId: string) => void;
  onSyncJournalNextcloud?: () => Promise<void>;
  journalNextcloudSyncing?: boolean;
}

type ShiftSpec =
  | { kind: "today" }
  | { kind: "days"; amount: number; labelDe: string; labelEn: string }
  | { kind: "months"; amount: number; labelDe: string; labelEn: string }
  | { kind: "date"; date: string }
  | { kind: "clear" };

type UndoEntry =
  | {
      id: number;
      label: string;
      kind: "toggle";
      items: Array<{
        href: string;
        previousCompleted: boolean;
        linkedEntityId: string | null;
      }>;
    }
  | {
      id: number;
      label: string;
      kind: "reschedule";
      items: Array<{
        href: string;
        previousDueDate: string | null;
      }>;
    };

function formatDueDate(ymd: string, locale: "de" | "en"): string {
  const m = ymd.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return ymd;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return new Intl.DateTimeFormat(locale === "en" ? "en-US" : "de-DE", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  }).format(d);
}

function parseYmd(ymd: string): { y: number; m: number; d: number } | null {
  const match = ymd.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return null;
  return { y: Number(match[1]), m: Number(match[2]), d: Number(match[3]) };
}

function formatYmd(y: number, m: number, d: number): string {
  return `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

function addDaysYmd(ymd: string, days: number): string {
  const p = parseYmd(ymd);
  if (!p) return ymd;
  const dt = new Date(p.y, p.m - 1, p.d + days);
  return formatYmd(dt.getFullYear(), dt.getMonth() + 1, dt.getDate());
}

function addMonthsYmd(ymd: string, months: number): string {
  const p = parseYmd(ymd);
  if (!p) return ymd;
  const totalMonths = p.y * 12 + (p.m - 1) + months;
  const targetY = Math.floor(totalMonths / 12);
  const targetM = (totalMonths % 12) + 1;
  const maxDay = new Date(targetY, targetM, 0).getDate();
  return formatYmd(targetY, targetM, Math.min(p.d, maxDay));
}

function computeShiftedDueDate(
  currentDue: string | null,
  todayKey: string,
  shift: ShiftSpec,
): string | null {
  if (shift.kind === "clear") return null;
  if (shift.kind === "today") return todayKey;
  if (shift.kind === "date") return shift.date;
  // Base date: for overdue or undated tasks shift forward from today; for future tasks keep relative spacing.
  const base = currentDue && currentDue > todayKey ? currentDue : todayKey;
  if (shift.kind === "days") return addDaysYmd(base, shift.amount);
  return addMonthsYmd(base, shift.amount);
}

function isCheckboxOutOfSync(cb: JournalCheckboxSyncStatus): boolean {
  if (!cb.checked && !cb.inNextcloud) return true;
  if (cb.inNextcloud && cb.checked !== cb.nextcloudCompleted) return true;
  return false;
}

const SHIFT_PRESETS: Array<Extract<ShiftSpec, { kind: "days" | "months" }>> = [
  { kind: "days", amount: 1, labelDe: "+1 Tag", labelEn: "+1 day" },
  { kind: "days", amount: 3, labelDe: "+3 Tage", labelEn: "+3 days" },
  { kind: "days", amount: 7, labelDe: "+1 Woche", labelEn: "+1 week" },
  { kind: "months", amount: 1, labelDe: "+1 Monat", labelEn: "+1 month" },
];

export function NextcloudTasksTab({
  dailyRefreshTick = 0,
  onSelectEntity,
  onSyncJournalNextcloud,
  journalNextcloudSyncing = false,
}: NextcloudTasksTabProps) {
  const { locale, tx } = useI18n();
  const [data, setData] = useState<NextcloudTasksOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [onlyLinked, setOnlyLinked] = useState(false);
  const [showCompleted, setShowCompleted] = useState(false);
  const [showAllJournalChecks, setShowAllJournalChecks] = useState(false);
  const [togglingHref, setTogglingHref] = useState<string | null>(null);

  // Multi-select & bulk / single reschedule state
  const [selectionMode, setSelectionMode] = useState(false);
  const [selectedHrefs, setSelectedHrefs] = useState<Set<string>>(() => new Set());
  const [lastSelectedHref, setLastSelectedHref] = useState<string | null>(null);
  const [quickShiftHref, setQuickShiftHref] = useState<string | null>(null);
  const [customDate, setCustomDate] = useState("");
  const [singleCustomDate, setSingleCustomDate] = useState("");
  const [bulkBusy, setBulkBusy] = useState(false);

  // Undo stack & toast banner
  const [undoStack, setUndoStack] = useState<UndoEntry[]>([]);
  const [toastVisible, setToastVisible] = useState(false);
  const [undoing, setUndoing] = useState(false);
  const undoIdRef = useRef(1);
  const toastTimerRef = useRef<number | null>(null);

  const todayKey = toLocalDayKey(new Date());
  const isSelecting = selectionMode || selectedHrefs.size > 0;

  const scheduleToastAutoHide = useCallback(() => {
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    setToastVisible(true);
    toastTimerRef.current = window.setTimeout(() => {
      setToastVisible(false);
      toastTimerRef.current = null;
    }, 15000);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  const pushUndo = useCallback(
    (entry: Omit<UndoEntry, "id">) => {
      const withId = { ...entry, id: undoIdRef.current++ } as UndoEntry;
      setUndoStack((prev) => [withId, ...prev].slice(0, 10));
      scheduleToastAutoHide();
    },
    [scheduleToastAutoHide],
  );

  const loadTasks = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.getNextcloudTasks();
      setData(res);
      // Prune any selected hrefs that no longer exist on the server
      const validHrefs = new Set(res.tasks.map((t) => t.href));
      setSelectedHrefs((prev) => {
        if (prev.size === 0) return prev;
        let changed = false;
        const next = new Set<string>();
        for (const h of prev) {
          if (validHrefs.has(h)) next.add(h);
          else changed = true;
        }
        return changed ? next : prev;
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadTasks();
  }, [loadTasks, dailyRefreshTick]);

  const handleSyncAndRefresh = async () => {
    if (onSyncJournalNextcloud) {
      await onSyncJournalNextcloud();
    } else {
      await api.syncJournalNextcloudTasks();
    }
    await loadTasks();
  };

  const filteredTasks = useMemo(() => {
    if (!data) return [];
    const q = query.trim().toLowerCase();
    return data.tasks.filter((t) => {
      if (onlyLinked && !t.linkedEntityId && !t.inCurrentMonthJournal) return false;
      if (q) {
        const hay = `${t.summary} ${t.linkedEntityTitle ?? ""} ${t.dueDate ?? ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [data, query, onlyLinked]);

  const groups = useMemo(() => {
    const overdue: NextcloudTaskItem[] = [];
    const today: NextcloudTaskItem[] = [];
    const upcoming: NextcloudTaskItem[] = [];
    const noDue: NextcloudTaskItem[] = [];
    const completed: NextcloudTaskItem[] = [];

    for (const t of filteredTasks) {
      if (t.completed) {
        completed.push(t);
      } else if (!t.dueDate) {
        noDue.push(t);
      } else if (t.dueDate < todayKey) {
        overdue.push(t);
      } else if (t.dueDate === todayKey) {
        today.push(t);
      } else {
        upcoming.push(t);
      }
    }
    return { overdue, today, upcoming, noDue, completed };
  }, [filteredTasks, todayKey]);

  const visibleTasks = useMemo(() => {
    const open = [...groups.overdue, ...groups.today, ...groups.upcoming, ...groups.noDue];
    return showCompleted ? [...open, ...groups.completed] : open;
  }, [groups, showCompleted]);

  const selectedTasks = useMemo(() => {
    if (!data || selectedHrefs.size === 0) return [];
    return data.tasks.filter((t) => selectedHrefs.has(t.href));
  }, [data, selectedHrefs]);

  const openCount =
    groups.overdue.length + groups.today.length + groups.upcoming.length + groups.noDue.length;
  const linkedCount = useMemo(
    () =>
      (data?.tasks ?? []).filter(
        (t) => !t.completed && (t.linkedEntityId || t.inCurrentMonthJournal),
      ).length,
    [data],
  );

  const pendingJournalCheckboxes = useMemo(
    () => (data?.journalCheckboxes ?? []).filter(isCheckboxOutOfSync),
    [data],
  );
  const allJournalCheckboxes = data?.journalCheckboxes ?? [];

  const clearSelection = useCallback(() => {
    setSelectedHrefs(new Set());
    setSelectionMode(false);
    setLastSelectedHref(null);
    setCustomDate("");
  }, []);

  const toggleSelectTask = useCallback(
    (href: string, shiftKey = false) => {
      setSelectedHrefs((prev) => {
        const next = new Set(prev);
        if (shiftKey && lastSelectedHref && visibleTasks.length > 0) {
          const fromIdx = visibleTasks.findIndex((t) => t.href === lastSelectedHref);
          const toIdx = visibleTasks.findIndex((t) => t.href === href);
          if (fromIdx !== -1 && toIdx !== -1) {
            const start = Math.min(fromIdx, toIdx);
            const end = Math.max(fromIdx, toIdx);
            const shouldAdd = !prev.has(href);
            for (let i = start; i <= end; i++) {
              if (shouldAdd) next.add(visibleTasks[i].href);
              else next.delete(visibleTasks[i].href);
            }
            return next;
          }
        }
        if (next.has(href)) next.delete(href);
        else next.add(href);
        return next;
      });
      setLastSelectedHref(href);
    },
    [lastSelectedHref, visibleTasks],
  );

  const toggleSelectGroup = useCallback((items: NextcloudTaskItem[]) => {
    if (items.length === 0) return;
    setSelectionMode(true);
    setSelectedHrefs((prev) => {
      const allIn = items.every((t) => prev.has(t.href));
      const next = new Set(prev);
      for (const t of items) {
        if (allIn) next.delete(t.href);
        else next.add(t.href);
      }
      return next;
    });
  }, []);

  const selectAllVisible = useCallback(() => {
    setSelectionMode(true);
    setSelectedHrefs(new Set(visibleTasks.map((t) => t.href)));
  }, [visibleTasks]);

  const handleToggleTask = async (task: NextcloudTaskItem) => {
    if (togglingHref || bulkBusy || undoing) return;
    const nextCompleted = !task.completed;
    setTogglingHref(task.href);
    setError(null);
    try {
      const res = await api.toggleNextcloudTask({
        href: task.href,
        completed: nextCompleted,
        linkedEntityId: task.linkedEntityId,
      });
      setData((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          tasks: prev.tasks.map((t) =>
            t.href === task.href
              ? {
                  ...t,
                  completed: nextCompleted,
                  status: nextCompleted ? "COMPLETED" : "NEEDS-ACTION",
                  completedAt: nextCompleted ? todayKey : null,
                }
              : t,
          ),
        };
      });
      const shortTitle =
        task.summary.length > 42 ? `${task.summary.slice(0, 41)}…` : task.summary;
      pushUndo({
        kind: "toggle",
        label: nextCompleted
          ? tx(`„${shortTitle}“ erledigt`, `Completed "${shortTitle}"`)
          : tx(`„${shortTitle}“ wieder geöffnet`, `Reopened "${shortTitle}"`),
        items: [
          {
            href: task.href,
            previousCompleted: task.completed,
            linkedEntityId: task.linkedEntityId,
          },
        ],
      });
      if (res.checkedInSeshat > 0 && isTauriRuntime()) {
        api.triggerSync().catch(() => {});
      }
      await loadTasks();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setTogglingHref(null);
    }
  };

  const handleBulkToggle = async (targetCompleted: boolean) => {
    if (bulkBusy || undoing || selectedTasks.length === 0) return;
    const affected = selectedTasks.filter((t) => t.completed !== targetCompleted);
    if (affected.length === 0) return;

    setBulkBusy(true);
    setError(null);
    try {
      const res = await api.batchToggleNextcloudTasks(
        affected.map((t) => ({
          href: t.href,
          completed: targetCompleted,
          linkedEntityId: t.linkedEntityId,
        })),
      );
      const succeeded = new Set(res.results.filter((r) => r.ok).map((r) => r.href));
      const undoItems = affected
        .filter((t) => succeeded.has(t.href))
        .map((t) => ({
          href: t.href,
          previousCompleted: t.completed,
          linkedEntityId: t.linkedEntityId,
        }));
      if (undoItems.length > 0) {
        pushUndo({
          kind: "toggle",
          label: targetCompleted
            ? tx(
                `${undoItems.length} Aufgabe${undoItems.length === 1 ? "" : "n"} erledigt`,
                `Completed ${undoItems.length} task${undoItems.length === 1 ? "" : "s"}`,
              )
            : tx(
                `${undoItems.length} Aufgabe${undoItems.length === 1 ? "" : "n"} wieder geöffnet`,
                `Reopened ${undoItems.length} task${undoItems.length === 1 ? "" : "s"}`,
              ),
          items: undoItems,
        });
      }
      if (res.failed > 0) {
        setError(
          tx(
            `${res.failed} Aufgabe(n) konnten nicht aktualisiert werden.`,
            `${res.failed} task(s) could not be updated.`,
          ),
        );
      }
      if (res.checkedInSeshat > 0 && isTauriRuntime()) {
        api.triggerSync().catch(() => {});
      }
      clearSelection();
      await loadTasks();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBulkBusy(false);
    }
  };

  const describeShift = (shift: ShiftSpec): string => {
    if (shift.kind === "today") return tx("auf heute", "to today");
    if (shift.kind === "clear") return tx("ohne Datum", "cleared due date");
    if (shift.kind === "date") {
      return tx(
        `auf ${formatDueDate(shift.date, locale)}`,
        `to ${formatDueDate(shift.date, locale)}`,
      );
    }
    return tx(`um ${shift.labelDe}`, `by ${shift.labelEn}`);
  };

  const handleRescheduleTasks = async (
    targetTasks: NextcloudTaskItem[],
    shift: ShiftSpec,
    clearSelectionAfter: boolean,
  ) => {
    if (bulkBusy || undoing || targetTasks.length === 0) return;
    setBulkBusy(true);
    setError(null);
    try {
      const entries = targetTasks.map((t) => ({
        href: t.href,
        dueDate: computeShiftedDueDate(t.dueDate, todayKey, shift),
      }));
      const res = await api.rescheduleNextcloudTasks(entries);
      const succeeded = new Set(res.results.filter((r) => r.ok).map((r) => r.href));
      const undoItems = targetTasks
        .filter((t) => succeeded.has(t.href))
        .map((t) => ({
          href: t.href,
          previousDueDate: t.dueDate,
        }));

      if (undoItems.length > 0) {
        const shiftText = describeShift(shift);
        const label =
          undoItems.length === 1
            ? (() => {
                const title = targetTasks[0].summary;
                const shortTitle = title.length > 36 ? `${title.slice(0, 35)}…` : title;
                return shift.kind === "clear"
                  ? tx(`Datum von „${shortTitle}“ entfernt`, `Removed due date from "${shortTitle}"`)
                  : tx(`„${shortTitle}“ ${shiftText} verschoben`, `Moved "${shortTitle}" ${shiftText}`);
              })()
            : shift.kind === "clear"
              ? tx(
                  `Datum von ${undoItems.length} Aufgaben entfernt`,
                  `Removed due date from ${undoItems.length} tasks`,
                )
              : tx(
                  `${undoItems.length} Aufgaben ${shiftText} verschoben`,
                  `Moved ${undoItems.length} tasks ${shiftText}`,
                );

        pushUndo({
          kind: "reschedule",
          label,
          items: undoItems,
        });
      }

      if (res.failed > 0) {
        setError(
          tx(
            `${res.failed} Aufgabe(n) konnten nicht verschoben werden.`,
            `${res.failed} task(s) could not be rescheduled.`,
          ),
        );
      }

      setQuickShiftHref(null);
      setSingleCustomDate("");
      if (clearSelectionAfter) {
        clearSelection();
      }
      await loadTasks();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBulkBusy(false);
    }
  };

  const handleUndo = useCallback(async () => {
    if (undoing || bulkBusy || togglingHref || undoStack.length === 0) return;
    const latest = undoStack[0];
    setUndoing(true);
    setError(null);
    try {
      if (latest.kind === "toggle") {
        if (latest.items.length === 1) {
          const item = latest.items[0];
          const res = await api.toggleNextcloudTask({
            href: item.href,
            completed: item.previousCompleted,
            linkedEntityId: item.linkedEntityId,
          });
          if (res.checkedInSeshat > 0 && isTauriRuntime()) {
            api.triggerSync().catch(() => {});
          }
        } else {
          const res = await api.batchToggleNextcloudTasks(
            latest.items.map((i) => ({
              href: i.href,
              completed: i.previousCompleted,
              linkedEntityId: i.linkedEntityId,
            })),
          );
          if (res.checkedInSeshat > 0 && isTauriRuntime()) {
            api.triggerSync().catch(() => {});
          }
        }
      } else {
        await api.rescheduleNextcloudTasks(
          latest.items.map((i) => ({
            href: i.href,
            dueDate: i.previousDueDate,
          })),
        );
      }
      setUndoStack((prev) => {
        const next = prev.slice(1);
        if (next.length === 0) setToastVisible(false);
        return next;
      });
      await loadTasks();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setUndoing(false);
    }
  }, [undoing, bulkBusy, togglingHref, undoStack, loadTasks]);

  // Keyboard shortcuts: Ctrl/Cmd+Z for undo, Escape to exit selection / close quick-shift
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isTypingTarget =
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.isContentEditable);

      if (e.key === "Escape") {
        if (quickShiftHref) {
          setQuickShiftHref(null);
        } else if (isSelecting) {
          clearSelection();
        }
        return;
      }

      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === "z") {
        if (!isTypingTarget && undoStack.length > 0) {
          e.preventDefault();
          handleUndo().catch(() => {});
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [quickShiftHref, isSelecting, clearSelection, undoStack.length, handleUndo]);

  const allSelectedCompleted =
    selectedTasks.length > 0 && selectedTasks.every((t) => t.completed);
  const anySelectedHasDue = selectedTasks.some((t) => Boolean(t.dueDate));
  const latestUndo = undoStack[0] ?? null;

  const renderTaskRow = (task: NextcloudTaskItem) => {
    const isBusy = togglingHref === task.href;
    const isOverdue = !task.completed && Boolean(task.dueDate && task.dueDate < todayKey);
    const isToday = !task.completed && task.dueDate === todayKey;
    const isSelected = selectedHrefs.has(task.href);
    const isQuickOpen = quickShiftHref === task.href;

    const handleRowClick = (e: React.MouseEvent<HTMLDivElement>) => {
      if ((e.target as HTMLElement).closest("button, input, a")) return;
      if (isSelecting || e.ctrlKey || e.metaKey || e.shiftKey) {
        e.preventDefault();
        toggleSelectTask(task.href, e.shiftKey);
      }
    };

    return (
      <div
        key={task.href}
        className="nc-task-row-wrap"
        data-selected={isSelected}
        data-quick-open={isQuickOpen}
      >
        <div
          className="nc-task-row"
          data-completed={task.completed}
          data-overdue={isOverdue}
          data-selected={isSelected}
          data-selectable={isSelecting}
          onClick={handleRowClick}
        >
          {isSelecting && (
            <button
              type="button"
              className="nc-task-select-btn"
              onClick={(e) => {
                e.stopPropagation();
                toggleSelectTask(task.href, e.shiftKey);
              }}
              aria-pressed={isSelected}
              aria-label={
                isSelected
                  ? tx(`${task.summary} abwählen`, `Deselect ${task.summary}`)
                  : tx(`${task.summary} auswählen`, `Select ${task.summary}`)
              }
            >
              {isSelected ? (
                <CheckSquare size={17} className="nc-task-select-checked" />
              ) : (
                <Square size={17} className="nc-task-select-empty" />
              )}
            </button>
          )}

          <button
            type="button"
            className="nc-task-check-btn"
            disabled={isBusy || bulkBusy || undoing}
            onClick={() => handleToggleTask(task)}
            title={
              task.completed
                ? tx("Als offen markieren", "Mark as open")
                : tx("Im Kalender & in Seshat abhaken", "Complete in calendar & Seshat")
            }
            aria-label={
              task.completed
                ? tx(`${task.summary} wieder öffnen`, `Reopen ${task.summary}`)
                : tx(`${task.summary} erledigen`, `Complete ${task.summary}`)
            }
          >
            {isBusy ? (
              <Loader2 size={16} className="spin" />
            ) : task.completed ? (
              <CheckCircle2 size={17} className="nc-task-check-done" />
            ) : (
              <Circle size={17} className="nc-task-check-open" />
            )}
          </button>

          <div className="nc-task-main">
            <span className="nc-task-summary">{task.summary}</span>
            <div className="nc-task-meta">
              {task.dueDate && (
                <span
                  className="nc-task-due"
                  data-state={isOverdue ? "overdue" : isToday ? "today" : "normal"}
                >
                  <Calendar size={11} />
                  {isToday ? tx("Heute", "Today") : formatDueDate(task.dueDate, locale)}
                </span>
              )}
              {task.completed && task.completedAt && (
                <span className="nc-task-completed-at">
                  <Check size={11} />
                  {tx("Erledigt", "Done")} {formatDueDate(task.completedAt, locale)}
                </span>
              )}
              {task.linkedEntityId && (
                <button
                  type="button"
                  className="nc-task-entity-chip"
                  onClick={() => onSelectEntity(task.linkedEntityId!)}
                  title={tx("Verknüpftes Seshat-Objekt öffnen", "Open linked Seshat object")}
                >
                  <span>{task.linkedEntityIcon || "📄"}</span>
                  <span>{task.linkedEntityTitle || tx("Objekt öffnen", "Open object")}</span>
                </button>
              )}
              {task.inCurrentMonthJournal && (
                <span className="nc-task-journal-tag">Journal</span>
              )}
            </div>
          </div>

          {!isSelecting && !task.completed && (
            <button
              type="button"
              className="nc-task-shift-trigger"
              data-active={isQuickOpen}
              disabled={bulkBusy || undoing}
              onClick={() => {
                setQuickShiftHref((cur) => (cur === task.href ? null : task.href));
                setSingleCustomDate(task.dueDate ?? todayKey);
              }}
              title={tx("Fälligkeitsdatum verschieben", "Postpone due date")}
              aria-label={tx(`${task.summary} verschieben`, `Postpone ${task.summary}`)}
            >
              <CalendarClock size={14} />
              <span className="nc-task-shift-trigger-label">{tx("Verschieben", "Move")}</span>
            </button>
          )}
        </div>

        {isQuickOpen && !isSelecting && (
          <div className="nc-task-quick-shift" role="group" aria-label={tx("Aufgabe verschieben", "Postpone task")}>
            <span className="nc-task-quick-shift-label">
              {tx("Verschieben:", "Move:")}
            </span>
            <button
              type="button"
              className="btn btn-sm"
              disabled={bulkBusy}
              onClick={() => handleRescheduleTasks([task], { kind: "today" }, false)}
            >
              {tx("Heute", "Today")}
            </button>
            {SHIFT_PRESETS.map((preset) => (
              <button
                key={`${preset.kind}-${preset.amount}`}
                type="button"
                className="btn btn-sm"
                disabled={bulkBusy}
                onClick={() => handleRescheduleTasks([task], preset, false)}
              >
                {tx(preset.labelDe, preset.labelEn)}
              </button>
            ))}
            <input
              type="date"
              className="input nc-task-date-input"
              value={singleCustomDate}
              disabled={bulkBusy}
              onChange={(e) => {
                const v = e.target.value;
                setSingleCustomDate(v);
                if (v) {
                  handleRescheduleTasks([task], { kind: "date", date: v }, false);
                }
              }}
              aria-label={tx("Zieldatum wählen", "Pick target date")}
            />
            {task.dueDate && (
              <button
                type="button"
                className="btn btn-sm"
                disabled={bulkBusy}
                onClick={() => handleRescheduleTasks([task], { kind: "clear" }, false)}
                title={tx("Fälligkeitsdatum entfernen", "Clear due date")}
              >
                <CalendarX2 size={13} />
              </button>
            )}
            <button
              type="button"
              className="btn btn-sm nc-task-quick-close"
              onClick={() => setQuickShiftHref(null)}
              aria-label={tx("Schließen", "Close")}
            >
              <X size={13} />
            </button>
          </div>
        )}
      </div>
    );
  };

  const renderGroup = (
    title: string,
    items: NextcloudTaskItem[],
    tone: "overdue" | "today" | "normal" | "done" = "normal",
  ) => {
    if (items.length === 0) return null;
    const allGroupSelected =
      items.length > 0 && items.every((t) => selectedHrefs.has(t.href));

    return (
      <section className="nc-task-group" data-tone={tone}>
        <header className="nc-task-group-head">
          <div className="nc-task-group-head-left">
            <span className="nc-task-group-title">{title}</span>
            <span className="nc-task-group-count">{items.length}</span>
          </div>
          <button
            type="button"
            className="nc-task-group-select-btn"
            data-active={allGroupSelected}
            onClick={() => toggleSelectGroup(items)}
            title={
              allGroupSelected
                ? tx("Gruppe abwählen", "Deselect group")
                : tx("Alle in dieser Gruppe auswählen", "Select all in this group")
            }
          >
            {allGroupSelected ? <CheckSquare size={12} /> : <Square size={12} />}
            <span>
              {allGroupSelected
                ? tx("Abwählen", "Deselect")
                : tx("Alle wählen", "Select all")}
            </span>
          </button>
        </header>
        <div className="nc-task-list">{items.map(renderTaskRow)}</div>
      </section>
    );
  };

  return (
    <div className="nc-tasks-tab">
      {/* Action & Filter Toolbar */}
      <div className="nc-tasks-toolbar">
        <div className="nc-tasks-toolbar-left">
          <div className="filter-search nc-tasks-search">
            <Search size={14} className="filter-search-icon" />
            <input
              className="input filter-search-input"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={tx("Aufgaben filtern…", "Filter tasks…")}
              aria-label={tx("Aufgaben filtern", "Filter tasks")}
            />
          </div>

          {visibleTasks.length > 0 && (
            <button
              type="button"
              className="pill"
              data-active={isSelecting}
              onClick={() => {
                if (isSelecting) {
                  clearSelection();
                } else {
                  setSelectionMode(true);
                  setQuickShiftHref(null);
                }
              }}
              title={tx(
                "Mehrfachauswahl aktivieren, um mehrere Aufgaben gleichzeitig zu verschieben oder abzuhaken",
                "Toggle multi-select to reschedule or complete multiple tasks at once",
              )}
            >
              <CheckSquare size={12} />
              <span>
                {selectedHrefs.size > 0
                  ? tx(`Ausgewählt (${selectedHrefs.size})`, `Selected (${selectedHrefs.size})`)
                  : tx("Auswählen", "Select")}
              </span>
            </button>
          )}

          {linkedCount > 0 && (
            <button
              type="button"
              className="pill"
              data-active={onlyLinked}
              onClick={() => setOnlyLinked((v) => !v)}
              title={tx("Nur mit Seshat verknüpfte Aufgaben anzeigen", "Show only Seshat-linked tasks")}
            >
              <Link2 size={12} />
              <span>{tx(`Seshat (${linkedCount})`, `Seshat (${linkedCount})`)}</span>
            </button>
          )}

          {groups.completed.length > 0 && (
            <button
              type="button"
              className="pill"
              data-active={showCompleted}
              onClick={() => setShowCompleted((v) => !v)}
            >
              <Check size={12} />
              <span>
                {tx(`Erledigt (${groups.completed.length})`, `Completed (${groups.completed.length})`)}
              </span>
            </button>
          )}

          {latestUndo && !toastVisible && (
            <button
              type="button"
              className="pill nc-tasks-undo-pill"
              disabled={undoing || bulkBusy}
              onClick={() => handleUndo().catch(() => {})}
              title={`${tx("Rückgängig", "Undo")}: ${latestUndo.label} (Ctrl+Z)`}
            >
              {undoing ? <Loader2 size={12} className="spin" /> : <Undo2 size={12} />}
              <span>{tx("Rückgängig", "Undo")}</span>
            </button>
          )}
        </div>

        <div className="nc-tasks-toolbar-right">
          {data?.configured && (
            <button
              type="button"
              className="btn btn-sm btn-primary"
              disabled={journalNextcloudSyncing || loading}
              onClick={() => handleSyncAndRefresh().catch(() => {})}
              title={tx(
                "@-Checkboxen dieses Monats bidirektional mit CalDAV abgleichen",
                "Sync this month's @-checkboxes bidirectionally with CalDAV",
              )}
            >
              <RefreshCw size={13} className={journalNextcloudSyncing ? "spin" : undefined} />
              <span>
                {journalNextcloudSyncing
                  ? tx("Gleiche ab…", "Syncing…")
                  : tx("Mit Kalender abgleichen", "Sync with calendar")}
              </span>
            </button>
          )}

          <button
            type="button"
            className="btn btn-sm"
            disabled={loading}
            onClick={() => loadTasks().catch(() => {})}
            title={tx("Liste neu laden", "Reload list")}
          >
            <RefreshCw size={13} className={loading ? "spin" : undefined} />
          </button>

          {data?.nextcloudTasksUrl && (
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => api.openExternalUrl(data.nextcloudTasksUrl!)}
              title={tx("Nextcloud Aufgaben im Browser öffnen", "Open Nextcloud Tasks in browser")}
            >
              <ExternalLink size={13} />
              <span>{tx("Nextcloud Tasks", "Nextcloud Tasks")}</span>
            </button>
          )}

          {data?.nextcloudCalendarUrl && (
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => api.openExternalUrl(data.nextcloudCalendarUrl!)}
              title={tx("Nextcloud Kalender im Browser öffnen", "Open Nextcloud Calendar in browser")}
            >
              <Calendar size={13} />
              <span>{tx("Kalender", "Calendar")}</span>
            </button>
          )}
        </div>
      </div>

      {/* Sticky Bulk Action Bar */}
      {isSelecting && (
        <div className="nc-tasks-bulk-bar" role="region" aria-label={tx("Sammelaktionen für Aufgaben", "Bulk task actions")}>
          <div className="nc-tasks-bulk-top">
            <div className="nc-tasks-bulk-count">
              <CheckSquare size={15} />
              <strong>
                {tx(
                  `${selectedHrefs.size} ausgewählt`,
                  `${selectedHrefs.size} selected`,
                )}
              </strong>
              <button
                type="button"
                className="nc-tasks-bulk-link"
                onClick={selectAllVisible}
                disabled={visibleTasks.length === 0 || selectedHrefs.size === visibleTasks.length}
              >
                {tx(`Alle (${visibleTasks.length})`, `All (${visibleTasks.length})`)}
              </button>
              {selectedHrefs.size > 0 && (
                <button
                  type="button"
                  className="nc-tasks-bulk-link"
                  onClick={() => setSelectedHrefs(new Set())}
                >
                  {tx("Keine", "None")}
                </button>
              )}
            </div>

            <div className="nc-tasks-bulk-status-actions">
              {selectedHrefs.size > 0 && (
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={bulkBusy}
                  onClick={() => handleBulkToggle(!allSelectedCompleted)}
                >
                  {bulkBusy ? (
                    <Loader2 size={13} className="spin" />
                  ) : allSelectedCompleted ? (
                    <RotateCcw size={13} />
                  ) : (
                    <CheckCircle2 size={13} />
                  )}
                  <span>
                    {allSelectedCompleted
                      ? tx("Wieder öffnen", "Reopen")
                      : tx("Erledigen", "Complete")}
                  </span>
                </button>
              )}
              <button
                type="button"
                className="btn btn-sm"
                onClick={clearSelection}
                title={tx("Auswahlmodus beenden (Esc)", "Exit selection mode (Esc)")}
              >
                <X size={13} />
                <span>{tx("Fertig", "Done")}</span>
              </button>
            </div>
          </div>

          {selectedHrefs.size > 0 ? (
            <div className="nc-tasks-bulk-shift">
              <span className="nc-tasks-bulk-shift-label">
                <CalendarClock size={14} />
                <span>{tx("Verschieben:", "Postpone:")}</span>
              </span>
              <div className="nc-tasks-bulk-shift-btns">
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={bulkBusy}
                  onClick={() => handleRescheduleTasks(selectedTasks, { kind: "today" }, true)}
                >
                  {tx("Heute", "Today")}
                </button>
                {SHIFT_PRESETS.map((preset) => (
                  <button
                    key={`${preset.kind}-${preset.amount}`}
                    type="button"
                    className="btn btn-sm"
                    disabled={bulkBusy}
                    onClick={() => handleRescheduleTasks(selectedTasks, preset, true)}
                  >
                    {tx(preset.labelDe, preset.labelEn)}
                  </button>
                ))}
                <label className="nc-tasks-bulk-date-wrap">
                  <span className="sr-only">{tx("Zieldatum", "Target date")}</span>
                  <input
                    type="date"
                    className="input nc-task-date-input"
                    value={customDate}
                    disabled={bulkBusy}
                    onChange={(e) => {
                      const v = e.target.value;
                      setCustomDate(v);
                      if (v) {
                        handleRescheduleTasks(selectedTasks, { kind: "date", date: v }, true);
                      }
                    }}
                    title={tx("Bestimmtes Datum setzen", "Set specific due date")}
                  />
                </label>
                {anySelectedHasDue && (
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={bulkBusy}
                    onClick={() => handleRescheduleTasks(selectedTasks, { kind: "clear" }, true)}
                    title={tx("Fälligkeitsdatum bei ausgewählten entfernen", "Clear due date on selected tasks")}
                  >
                    <CalendarX2 size={13} />
                    <span>{tx("Kein Datum", "No date")}</span>
                  </button>
                )}
              </div>
            </div>
          ) : (
            <div className="nc-tasks-bulk-hint">
              {tx(
                "Tippe auf Aufgaben oder nutze „Alle wählen“ bei einer Gruppe (Shift+Klick für Bereich).",
                "Tap tasks or click 'Select all' on any group (Shift+click for range).",
              )}
            </div>
          )}
        </div>
      )}

      {error && (
        <div className="bday-cal-error" role="alert">
          <AlertCircle size={14} />
          <span>{error}</span>
        </div>
      )}

      {loading && !data ? (
        <div className="empty-state">
          <Loader2 size={18} className="spin" />{" "}
          {tx("Lade Aufgaben aus CalDAV…", "Loading tasks from CalDAV…")}
        </div>
      ) : data && !data.configured ? (
        <div className="nc-tasks-unconfigured">
          <strong>{tx("CalDAV-Kalender noch nicht verbunden", "CalDAV calendar not connected yet")}</strong>
          <p>
            {tx(
              "Verbinde Nextcloud oder einen anderen CalDAV-Server unter Datei → Einstellungen & Integrationen, damit hier alle Aufgaben inkl. @-Checkbox-Abgleich erscheinen.",
              "Connect Nextcloud or another CalDAV server under File → Settings & Integrations so all tasks and @-checkbox sync appear here.",
            )}
          </p>
        </div>
      ) : (
        <>
          {/* Current Month Journal @-Checkboxes Status Strip */}
          {allJournalCheckboxes.length > 0 && (
            <div
              className="nc-journal-sync-card"
              data-pending={pendingJournalCheckboxes.length > 0}
            >
              <div className="nc-journal-sync-head">
                <button
                  type="button"
                  className="nc-journal-sync-toggle"
                  onClick={() => setShowAllJournalChecks((v) => !v)}
                >
                  {showAllJournalChecks || pendingJournalCheckboxes.length > 0 ? (
                    <ChevronDown size={14} />
                  ) : (
                    <ChevronRight size={14} />
                  )}
                  {pendingJournalCheckboxes.length > 0 ? (
                    <span>
                      {tx(
                        `${pendingJournalCheckboxes.length} @-Checkbox(en) aus dem Journal noch nicht abgeglichen`,
                        `${pendingJournalCheckboxes.length} journal @-checkbox(es) not synced yet`,
                      )}
                    </span>
                  ) : (
                    <span>
                      {tx(
                        `Alle ${allJournalCheckboxes.length} @-Aufgaben dieses Monats sind im Kalender abgeglichen`,
                        `All ${allJournalCheckboxes.length} @-tasks this month are synced with the calendar`,
                      )}
                    </span>
                  )}
                </button>
                {pendingJournalCheckboxes.length > 0 && (
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={journalNextcloudSyncing}
                    onClick={() => handleSyncAndRefresh().catch(() => {})}
                  >
                    <RefreshCw size={12} className={journalNextcloudSyncing ? "spin" : undefined} />
                    <span>{tx("Jetzt abgleichen", "Sync now")}</span>
                  </button>
                )}
              </div>

              {(showAllJournalChecks || pendingJournalCheckboxes.length > 0) && (
                <div className="nc-journal-sync-list">
                  {(showAllJournalChecks ? allJournalCheckboxes : pendingJournalCheckboxes).map(
                    (cb, idx) => {
                      const outOfSync = isCheckboxOutOfSync(cb);
                      let statusText: string;
                      if (!cb.inNextcloud && !cb.checked) {
                        statusText = tx("Noch nicht im Kalender", "Not in calendar yet");
                      } else if (!cb.inNextcloud && cb.checked) {
                        statusText = tx("Erledigt (lokal)", "Completed (local)");
                      } else if (cb.checked && !cb.nextcloudCompleted) {
                        statusText = tx("In Seshat abgehakt → Kalender offen", "Checked in Seshat → calendar open");
                      } else if (!cb.checked && cb.nextcloudCompleted) {
                        statusText = tx("Im Kalender erledigt → Seshat offen", "Done in calendar → Seshat open");
                      } else if (cb.checked) {
                        statusText = tx("Erledigt (synchron)", "Completed (synced)");
                      } else {
                        statusText = tx("Im Kalender (offen)", "In calendar (open)");
                      }

                      return (
                        <div
                          key={`${cb.journalId}-${cb.objectId}-${idx}`}
                          className="nc-journal-sync-item"
                          data-out-of-sync={outOfSync}
                        >
                          <button
                            type="button"
                            className="nc-task-entity-chip"
                            onClick={() => onSelectEntity(cb.objectId)}
                          >
                            <span>{cb.objectIcon}</span>
                            <span>{cb.objectTitle}</span>
                          </button>
                          <button
                            type="button"
                            className="nc-journal-source-link"
                            onClick={() => onSelectEntity(cb.journalId)}
                            title={tx("Journal-Eintrag öffnen", "Open journal entry")}
                          >
                            {cb.journalTitle}
                          </button>
                          {cb.dueDate && (
                            <span className="nc-task-due" data-state="normal">
                              <Calendar size={11} />
                              {formatDueDate(cb.dueDate, locale)}
                            </span>
                          )}
                          <span className="nc-sync-pill" data-state={outOfSync ? "pending" : "ok"}>
                            {statusText}
                          </span>
                        </div>
                      );
                    },
                  )}
                </div>
              )}
            </div>
          )}

          {/* Task Groups */}
          {openCount === 0 && !showCompleted ? (
            <div className="empty-state">
              {query.trim() || onlyLinked
                ? tx("Keine passenden offenen Aufgaben gefunden.", "No matching open tasks found.")
                : tx("Keine offenen Aufgaben im Kalender.", "No open tasks in calendar.")}
            </div>
          ) : (
            <div className="nc-tasks-groups">
              {renderGroup(tx("Überfällig", "Overdue"), groups.overdue, "overdue")}
              {renderGroup(tx("Heute", "Today"), groups.today, "today")}
              {renderGroup(tx("Demnächst", "Upcoming"), groups.upcoming, "normal")}
              {renderGroup(tx("Ohne Fälligkeitsdatum", "No due date"), groups.noDue, "normal")}
              {showCompleted && renderGroup(tx("Erledigt", "Completed"), groups.completed, "done")}
            </div>
          )}
        </>
      )}

      {/* Floating Undo Toast */}
      {toastVisible && latestUndo && (
        <div className="nc-tasks-undo-toast" role="status" aria-live="polite">
          <div className="nc-tasks-undo-toast-text">
            <span>{latestUndo.label}</span>
            {undoStack.length > 1 && (
              <span className="nc-tasks-undo-more">
                +{undoStack.length - 1}
              </span>
            )}
          </div>
          <div className="nc-tasks-undo-toast-actions">
            <button
              type="button"
              className="btn btn-sm btn-primary nc-tasks-undo-btn"
              disabled={undoing || bulkBusy}
              onClick={() => handleUndo().catch(() => {})}
            >
              {undoing ? <Loader2 size={13} className="spin" /> : <Undo2 size={13} />}
              <span>{tx("Rückgängig", "Undo")}</span>
            </button>
            <button
              type="button"
              className="nc-tasks-undo-dismiss"
              onClick={() => setToastVisible(false)}
              aria-label={tx("Hinweis schließen", "Dismiss notification")}
            >
              <X size={14} />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
