import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  ArrowRight,
  Calendar,
  CalendarClock,
  CheckCircle2,
  CheckSquare,
  ChevronDown,
  ChevronRight,
  Circle,
  ExternalLink,
  ListChecks,
  Loader2,
  RefreshCw,
  Search,
  Square,
  Undo2,
  X,
} from "lucide-react";
import { api } from "../api";
import { getIntlLocale, useI18n } from "../i18n";
import type { Entity, EntityListItem } from "../types";
import { toLocalDayKey } from "../utils/format";
import {
  appendTaskItemsToJournalDoc,
  computeNextRecurrenceDayKey,
  extractOpenJournalTasks,
  hasEquivalentTaskTextInDoc,
  JOURNAL_TASK_DAY_PRESETS,
  loadJournalTasksDaysBack,
  removeTaskItemsFromDoc,
  saveJournalTasksDaysBack,
  setTaskItemRecurrenceInDoc,
  setTaskItemsCheckedInDoc,
  shiftDayKey,
  TASK_RECURRENCE_PRESETS,
  type JournalDocSnapshot,
  type OpenJournalTask,
} from "../utils/journalTasks";

const DAYS_CHANGED_EVENT = "seshat-journal-tasks-days-changed";
const BANNER_EXPANDED_STORAGE_KEY = "seshat_journal_carryover_expanded";

interface UndoEntry {
  id: number;
  label: string;
  snapshots: JournalDocSnapshot[];
}

export interface JournalTasksPanelProps {
  /** "banner" = compact carryover bar inside a daily journal; "page" = full view inside Tasks tab */
  variant: "banner" | "page";
  /** For banner mode: the ISO day key (YYYY-MM-DD) of the currently open daily journal */
  contextDayKey?: string;
  allEntities: EntityListItem[];
  dailyRefreshTick?: number;
  onEnsureJournalDay: (dayKey: string) => Promise<Entity | null>;
  onOpenJournalDay?: (dayKey: string) => void;
  onSelectEntity: (entityId: string) => void;
  /** Called right before mutating documents (e.g. flush active editor save first) */
  onBeforeMutate?: () => Promise<void>;
  /** Called with all entities whose docJson changed, so open editors and sync refresh immediately */
  onJournalDocsMutated?: (updatedEntities: Entity[]) => Promise<void> | void;
  /** Reports open task count for tab badges */
  onCountChange?: (count: number) => void;
  /** When true, keeps banner variant expanded by default (e.g. inside a dedicated tab) */
  forceExpanded?: boolean;
}

/**
 * Lightweight background hook returning the number of open carryover tasks from previous
 * journal days (using the persisted daysBack window) so the Journal "Offen" tab can show a badge
 * without rendering the banner above the editor.
 */
export function useCarryoverTasksCount(
  contextDayKey: string | null | undefined,
  dailyRefreshTick = 0,
): number {
  const [count, setCount] = useState(0);
  const [daysBack, setDaysBack] = useState<number>(loadJournalTasksDaysBack);

  useEffect(() => {
    const onDaysChanged = () => setDaysBack(loadJournalTasksDaysBack());
    window.addEventListener(DAYS_CHANGED_EVENT, onDaysChanged);
    return () => window.removeEventListener(DAYS_CHANGED_EVENT, onDaysChanged);
  }, []);

  useEffect(() => {
    if (!contextDayKey) {
      setCount(0);
      return;
    }
    let cancelled = false;
    const fromKey = shiftDayKey(contextDayKey, -daysBack);
    const toKey = shiftDayKey(contextDayKey, -1);
    api
      .listJournalNotes(fromKey, toKey)
      .then((notes) => {
        if (cancelled) return;
        const extracted = extractOpenJournalTasks(notes, new Map());
        setCount(extracted.length);
      })
      .catch(() => {
        if (!cancelled) setCount(0);
      });
    return () => {
      cancelled = true;
    };
  }, [contextDayKey, daysBack, dailyRefreshTick]);

  return count;
}

function formatShortDayLabel(dayKey: string, todayKey: string, locale: "de" | "en"): string {
  const yesterdayKey = shiftDayKey(todayKey, -1);
  const tomorrowKey = shiftDayKey(todayKey, 1);
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dayKey);
  if (!m) return dayKey;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  const datePart = new Intl.DateTimeFormat(getIntlLocale(locale), {
    weekday: "short",
    day: "2-digit",
    month: "2-digit",
  }).format(d);

  if (dayKey === todayKey) {
    return locale === "en" ? `Today · ${datePart}` : `Heute · ${datePart}`;
  }
  if (dayKey === yesterdayKey) {
    return locale === "en" ? `Yesterday · ${datePart}` : `Gestern · ${datePart}`;
  }
  if (dayKey === tomorrowKey) {
    return locale === "en" ? `Tomorrow · ${datePart}` : `Morgen · ${datePart}`;
  }

  // Relative age for past days
  const todayDate = new Date(
    Number(todayKey.slice(0, 4)),
    Number(todayKey.slice(5, 7)) - 1,
    Number(todayKey.slice(8, 10)),
  );
  const diffDays = Math.round((todayDate.getTime() - d.getTime()) / 86400000);
  if (diffDays > 1 && diffDays <= 365) {
    return locale === "en"
      ? `${diffDays}d ago · ${datePart}`
      : `vor ${diffDays} Tagen · ${datePart}`;
  }
  return datePart;
}

function formatCompactDate(dayKey: string, locale: "de" | "en"): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dayKey);
  if (!m) return dayKey;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return new Intl.DateTimeFormat(getIntlLocale(locale), {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  }).format(d);
}

export function JournalTasksPanel({
  variant,
  contextDayKey,
  allEntities,
  dailyRefreshTick = 0,
  onEnsureJournalDay,
  onOpenJournalDay,
  onSelectEntity,
  onBeforeMutate,
  onJournalDocsMutated,
  onCountChange,
  forceExpanded = false,
}: JournalTasksPanelProps) {
  const { locale, tx } = useI18n();
  const todayKey = toLocalDayKey(new Date());
  const tomorrowKey = shiftDayKey(todayKey, 1);
  const anchorDayKey = variant === "banner" && contextDayKey ? contextDayKey : todayKey;

  const [daysBack, setDaysBack] = useState<number>(loadJournalTasksDaysBack);
  const [customDaysOpen, setCustomDaysOpen] = useState(false);
  const [customDaysDraft, setCustomDaysDraft] = useState<string>(() =>
    String(loadJournalTasksDaysBack()),
  );
  const [expanded, setExpanded] = useState<boolean>(() => {
    if (variant === "page" || forceExpanded) return true;
    try {
      return localStorage.getItem(BANNER_EXPANDED_STORAGE_KEY) === "true";
    } catch {
      return false;
    }
  });
  const isExpanded = forceExpanded || expanded;

  const [tasks, setTasks] = useState<OpenJournalTask[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [busyUid, setBusyUid] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [query, setQuery] = useState("");
  const [onlyOverdue, setOnlyOverdue] = useState(false);

  // Multi-select & single quick-shift
  const [selectionMode, setSelectionMode] = useState(variant === "banner");
  const [selectedUids, setSelectedUids] = useState<Set<string>>(() => new Set());
  const [lastSelectedUid, setLastSelectedUid] = useState<string | null>(null);
  const [quickShiftUid, setQuickShiftUid] = useState<string | null>(null);
  const [bulkCustomDate, setBulkCustomDate] = useState("");
  const [singleCustomDate, setSingleCustomDate] = useState("");

  // Undo stack & toast
  const [undoStack, setUndoStack] = useState<UndoEntry[]>([]);
  const [toastVisible, setToastVisible] = useState(false);
  const [undoing, setUndoing] = useState(false);
  const undoIdRef = useRef(1);
  const toastTimerRef = useRef<number | null>(null);

  const entityLookup = useMemo(() => {
    const map = new Map<string, { title: string; icon: string }>();
    for (const ent of allEntities) {
      map.set(ent.id, { title: ent.title, icon: ent.icon });
    }
    return map;
  }, [allEntities]);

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

  // Keep daysBack synchronized across banner & Tasks tab
  useEffect(() => {
    const onDaysChanged = () => {
      const next = loadJournalTasksDaysBack();
      setDaysBack(next);
      setCustomDaysDraft(String(next));
    };
    window.addEventListener(DAYS_CHANGED_EVENT, onDaysChanged);
    return () => window.removeEventListener(DAYS_CHANGED_EVENT, onDaysChanged);
  }, []);

  const updateDaysBack = useCallback((nextDays: number) => {
    const clamped = Math.max(1, Math.min(365, Math.round(nextDays)));
    setDaysBack(clamped);
    setCustomDaysDraft(String(clamped));
    saveJournalTasksDaysBack(clamped);
    window.dispatchEvent(new Event(DAYS_CHANGED_EVENT));
  }, []);

  const toggleBannerExpanded = useCallback(() => {
    setExpanded((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(BANNER_EXPANDED_STORAGE_KEY, String(next));
      } catch {
        // ignore
      }
      return next;
    });
  }, []);

  const pushUndo = useCallback(
    (label: string, snapshots: JournalDocSnapshot[]) => {
      if (snapshots.length === 0) return;
      const entry: UndoEntry = {
        id: undoIdRef.current++,
        label,
        snapshots,
      };
      setUndoStack((prev) => [entry, ...prev].slice(0, 10));
      scheduleToastAutoHide();
    },
    [scheduleToastAutoHide],
  );

  const loadTasks = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const fromKey = shiftDayKey(anchorDayKey, -daysBack);
      const toKey =
        variant === "banner"
          ? shiftDayKey(anchorDayKey, -1)
          : shiftDayKey(todayKey, 14);
      const notes = await api.listJournalNotes(fromKey, toKey);
      const extracted = extractOpenJournalTasks(notes, entityLookup);
      // Sort newest day first, preserving original document order within each day
      extracted.sort((a, b) => {
        if (a.dayKey !== b.dayKey) return b.dayKey.localeCompare(a.dayKey);
        return 0;
      });
      setTasks(extracted);
      onCountChange?.(extracted.length);
      // Prune stale selections
      const validUids = new Set(extracted.map((t) => t.uid));
      setSelectedUids((prev) => {
        if (prev.size === 0) return prev;
        let changed = false;
        const next = new Set<string>();
        for (const u of prev) {
          if (validUids.has(u)) next.add(u);
          else changed = true;
        }
        return changed ? next : prev;
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [anchorDayKey, daysBack, variant, todayKey, entityLookup, onCountChange]);

  useEffect(() => {
    loadTasks();
  }, [loadTasks, dailyRefreshTick]);

  // Reset selection when switching to a different day in banner mode
  useEffect(() => {
    if (variant === "banner") {
      setSelectedUids(new Set());
      setLastSelectedUid(null);
      setQuickShiftUid(null);
    }
  }, [variant, contextDayKey]);

  const filteredTasks = useMemo(() => {
    const q = query.trim().toLowerCase();
    return tasks
      .filter((t) => {
        if (variant === "page" && onlyOverdue && t.dayKey >= todayKey) return false;
        if (q) {
          const hay = `${t.text} ${t.dayKey} ${t.mentions.map((m) => m.label).join(" ")}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      })
      .sort((a, b) => Number(b.isPriority) - Number(a.isPriority));
  }, [tasks, query, variant, onlyOverdue, todayKey]);

  const dayGroups = useMemo(() => {
    const map = new Map<string, OpenJournalTask[]>();
    for (const t of filteredTasks) {
      let arr = map.get(t.dayKey);
      if (!arr) {
        arr = [];
        map.set(t.dayKey, arr);
      }
      arr.push(t);
    }
    return Array.from(map.entries()).map(([dayKey, items]) => {
      const tone: "overdue" | "today" | "normal" =
        dayKey < todayKey ? "overdue" : dayKey === todayKey ? "today" : "normal";
      return { dayKey, items, tone };
    });
  }, [filteredTasks, todayKey]);

  const overdueTasks = useMemo(
    () => tasks.filter((t) => t.dayKey < todayKey),
    [tasks, todayKey],
  );

  const selectedTasks = useMemo(() => {
    if (selectedUids.size === 0) return [];
    return tasks.filter((t) => selectedUids.has(t.uid));
  }, [tasks, selectedUids]);

  const isSelecting = variant === "banner" || selectionMode || selectedUids.size > 0;

  const clearSelection = useCallback(() => {
    setSelectedUids(new Set());
    if (variant === "page") setSelectionMode(false);
    setLastSelectedUid(null);
    setBulkCustomDate("");
  }, [variant]);

  const toggleSelectTask = useCallback(
    (uid: string, shiftKey = false) => {
      setSelectedUids((prev) => {
        const next = new Set(prev);
        if (shiftKey && lastSelectedUid && filteredTasks.length > 0) {
          const fromIdx = filteredTasks.findIndex((t) => t.uid === lastSelectedUid);
          const toIdx = filteredTasks.findIndex((t) => t.uid === uid);
          if (fromIdx !== -1 && toIdx !== -1) {
            const start = Math.min(fromIdx, toIdx);
            const end = Math.max(fromIdx, toIdx);
            const shouldAdd = !prev.has(uid);
            for (let i = start; i <= end; i++) {
              if (shouldAdd) next.add(filteredTasks[i].uid);
              else next.delete(filteredTasks[i].uid);
            }
            return next;
          }
        }
        if (next.has(uid)) next.delete(uid);
        else next.add(uid);
        return next;
      });
      setLastSelectedUid(uid);
    },
    [lastSelectedUid, filteredTasks],
  );

  const toggleSelectGroup = useCallback((items: OpenJournalTask[]) => {
    if (items.length === 0) return;
    setSelectionMode(true);
    setSelectedUids((prev) => {
      const allIn = items.every((t) => prev.has(t.uid));
      const next = new Set(prev);
      for (const t of items) {
        if (allIn) next.delete(t.uid);
        else next.add(t.uid);
      }
      return next;
    });
  }, []);

  const selectAllVisible = useCallback(() => {
    setSelectionMode(true);
    setSelectedUids(new Set(filteredTasks.map((t) => t.uid)));
  }, [filteredTasks]);

  /**
   * Moves `targetTasks` to `targetDayKey` (Variant A: cuts from each source journal,
   * appends cleanly under ## Aufgaben / taskList in target journal).
   */
  const handleMoveTasks = useCallback(
    async (
      targetTasks: OpenJournalTask[],
      targetDayKey: string,
      clearAfter: boolean,
    ) => {
      if (busy || undoing || targetTasks.length === 0) return;
      const movable = targetTasks.filter((t) => t.dayKey !== targetDayKey);
      if (movable.length === 0) return;

      setBusy(true);
      setError(null);
      try {
        await onBeforeMutate?.();

        const targetEntity = await onEnsureJournalDay(targetDayKey);
        if (!targetEntity) {
          throw new Error(
            tx(
              `Ziel-Journal ${targetDayKey} konnte nicht erstellt werden.`,
              `Could not create target journal ${targetDayKey}.`,
            ),
          );
        }

        // Group movable tasks by source entity
        const bySource = new Map<string, OpenJournalTask[]>();
        for (const t of movable) {
          if (t.entityId === targetEntity.id) continue;
          let arr = bySource.get(t.entityId);
          if (!arr) {
            arr = [];
            bySource.set(t.entityId, arr);
          }
          arr.push(t);
        }
        if (bySource.size === 0) return;

        // Fetch fresh docs for target + all sources so concurrent edits are never clobbered
        const [freshTargetDetail, ...freshSourceDetails] = await Promise.all([
          api.getEntityDetail(targetEntity.id),
          ...Array.from(bySource.keys()).map((id) => api.getEntityDetail(id)),
        ]);

        const snapshots: JournalDocSnapshot[] = [];
        const nodesToAppend: Record<string, unknown>[] = [];
        const sourceUpdates: Array<{ entityId: string; nextDoc: Record<string, unknown> }> = [];

        // Preserve chronological order of source days (oldest first) when appending to target
        const sourceEntries = freshSourceDetails
          .map((d) => ({
            detail: d,
            tasks: bySource.get(d.entity.id) ?? [],
            dayKey: (bySource.get(d.entity.id) ?? [])[0]?.dayKey ?? "",
          }))
          .sort((a, b) => a.dayKey.localeCompare(b.dayKey));

        for (const src of sourceEntries) {
          const prevDoc = src.detail.entity.docJson;
          const { nextDoc, removedNodes } = removeTaskItemsFromDoc(
            prevDoc,
            src.tasks.map((t) => t.path),
          );
          if (removedNodes.length > 0) {
            snapshots.push({
              entityId: src.detail.entity.id,
              previousDocJson: prevDoc,
            });
            sourceUpdates.push({ entityId: src.detail.entity.id, nextDoc });
            nodesToAppend.push(...removedNodes);
          }
        }

        if (nodesToAppend.length === 0) return;

        const targetPrevDoc = freshTargetDetail.entity.docJson;
        const targetNextDoc = appendTaskItemsToJournalDoc(targetPrevDoc, nodesToAppend);
        snapshots.push({
          entityId: freshTargetDetail.entity.id,
          previousDocJson: targetPrevDoc,
        });

        // Write target first so tasks are never lost if a write fails, then clean sources
        const updatedTarget = await api.updateEntity({
          id: freshTargetDetail.entity.id,
          docJson: targetNextDoc,
        });
        const updatedSources = await Promise.all(
          sourceUpdates.map((u) =>
            api.updateEntity({
              id: u.entityId,
              docJson: u.nextDoc,
            }),
          ),
        );

        const targetLabel =
          targetDayKey === todayKey
            ? tx("Heute", "Today")
            : targetDayKey === tomorrowKey
              ? tx("Morgen", "Tomorrow")
              : formatCompactDate(targetDayKey, locale);

        const label =
          nodesToAppend.length === 1
            ? (() => {
                const raw = movable[0].text;
                const short = raw.length > 36 ? `${raw.slice(0, 35)}…` : raw;
                return tx(
                  `„${short}“ auf ${targetLabel} verschoben`,
                  `Moved "${short}" to ${targetLabel}`,
                );
              })()
            : tx(
                `${nodesToAppend.length} Aufgaben auf ${targetLabel} verschoben`,
                `Moved ${nodesToAppend.length} tasks to ${targetLabel}`,
              );

        pushUndo(label, snapshots);
        setQuickShiftUid(null);
        setSingleCustomDate("");
        if (clearAfter) clearSelection();

        await onJournalDocsMutated?.([updatedTarget, ...updatedSources]);
        await loadTasks();
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setBusy(false);
      }
    },
    [
      busy,
      undoing,
      onBeforeMutate,
      onEnsureJournalDay,
      todayKey,
      tomorrowKey,
      locale,
      tx,
      pushUndo,
      clearSelection,
      onJournalDocsMutated,
      loadTasks,
    ],
  );

  /**
   * Marks `targetTasks` as checked directly in their original daily journals.
   */
  const handleCompleteTasks = useCallback(
    async (targetTasks: OpenJournalTask[], clearAfter: boolean) => {
      if (busy || undoing || targetTasks.length === 0) return;
      setBusy(true);
      if (targetTasks.length === 1) setBusyUid(targetTasks[0].uid);
      setError(null);
      try {
        await onBeforeMutate?.();

        const bySource = new Map<string, OpenJournalTask[]>();
        for (const t of targetTasks) {
          let arr = bySource.get(t.entityId);
          if (!arr) {
            arr = [];
            bySource.set(t.entityId, arr);
          }
          arr.push(t);
        }

        const details = await Promise.all(
          Array.from(bySource.keys()).map((id) => api.getEntityDetail(id)),
        );

        const snapshots: JournalDocSnapshot[] = [];
        const updates: Array<{ entityId: string; nextDoc: Record<string, unknown> }> = [];
        let totalChanged = 0;

        for (const detail of details) {
          const items = bySource.get(detail.entity.id) ?? [];
          const prevDoc = detail.entity.docJson;
          const { nextDoc, changedCount } = setTaskItemsCheckedInDoc(
            prevDoc,
            items.map((t) => t.path),
            true,
          );
          if (changedCount > 0) {
            snapshots.push({
              entityId: detail.entity.id,
              previousDocJson: prevDoc,
            });
            updates.push({ entityId: detail.entity.id, nextDoc });
            totalChanged += changedCount;
          }
        }

        if (totalChanged === 0) return;

        const updatedEntities = await Promise.all(
          updates.map((u) => api.updateEntity({ id: u.entityId, docJson: u.nextDoc })),
        );

        // Schedule next occurrence for any recurring tasks (↻ täglich / wöchentlich / monatlich / ...)
        const recurringTargets = targetTasks.filter((t) => t.recurrence !== null);
        const scheduledDays: string[] = [];
        if (recurringTargets.length > 0) {
          const byNextDay = new Map<string, OpenJournalTask[]>();
          for (const task of recurringTargets) {
            if (!task.recurrence) continue;
            const nextDay = computeNextRecurrenceDayKey(task.dayKey, task.recurrence);
            const list = byNextDay.get(nextDay) ?? [];
            list.push(task);
            byNextDay.set(nextDay, list);
          }
          for (const [nextDay, tasksForDay] of byNextDay.entries()) {
            const targetEnt = await onEnsureJournalDay(nextDay);
            if (!targetEnt) continue;
            const fresh = await api.getEntityDetail(targetEnt.id);
            const prevTargetDoc = fresh.entity.docJson;
            const toAppend = tasksForDay
              .filter((t) => !hasEquivalentTaskTextInDoc(prevTargetDoc, t.text))
              .map((t) => t.nodeJson);
            if (toAppend.length === 0) continue;
            const nextTargetDoc = appendTaskItemsToJournalDoc(prevTargetDoc, toAppend);
            snapshots.push({
              entityId: fresh.entity.id,
              previousDocJson: prevTargetDoc,
            });
            const savedTarget = await api.updateEntity({
              id: fresh.entity.id,
              docJson: nextTargetDoc,
            });
            updatedEntities.push(savedTarget);
            scheduledDays.push(nextDay);
          }
        }

        const baseLabel =
          totalChanged === 1
            ? (() => {
                const raw = targetTasks[0].text;
                const short = raw.length > 38 ? `${raw.slice(0, 37)}…` : raw;
                return tx(`„${short}“ abgehakt`, `Completed "${short}"`);
              })()
            : tx(`${totalChanged} Aufgaben abgehakt`, `Completed ${totalChanged} tasks`);
        const label =
          scheduledDays.length > 0
            ? `${baseLabel} · ↻ ${scheduledDays.join(", ")}`
            : baseLabel;

        pushUndo(label, snapshots);
        if (clearAfter) clearSelection();

        await onJournalDocsMutated?.(updatedEntities);
        await loadTasks();
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setBusy(false);
        setBusyUid(null);
      }
    },
    [busy, undoing, onBeforeMutate, onEnsureJournalDay, tx, pushUndo, clearSelection, onJournalDocsMutated, loadTasks],
  );

  const handleSetTaskRecurrence = useCallback(
    async (task: OpenJournalTask, token: string | null) => {
      if (busy || undoing) return;
      setBusy(true);
      setBusyUid(task.uid);
      setError(null);
      try {
        await onBeforeMutate?.();
        const detail = await api.getEntityDetail(task.entityId);
        const prevDoc = detail.entity.docJson;
        const nextDoc = setTaskItemRecurrenceInDoc(prevDoc, task.path, token);
        const updated = await api.updateEntity({ id: task.entityId, docJson: nextDoc });
        pushUndo(
          token
            ? tx(`Wiederholung gesetzt (${token})`, `Recurrence set (${token})`)
            : tx("Wiederholung entfernt", "Recurrence removed"),
          [{ entityId: task.entityId, previousDocJson: prevDoc }],
        );
        await onJournalDocsMutated?.([updated]);
        await loadTasks();
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setBusy(false);
        setBusyUid(null);
      }
    },
    [busy, undoing, onBeforeMutate, tx, pushUndo, onJournalDocsMutated, loadTasks],
  );

  const handleUndo = useCallback(async () => {
    if (undoing || busy || undoStack.length === 0) return;
    const latest = undoStack[0];
    setUndoing(true);
    setError(null);
    try {
      await onBeforeMutate?.();
      const restored = await Promise.all(
        latest.snapshots.map((snap) =>
          api.updateEntity({
            id: snap.entityId,
            docJson: snap.previousDocJson,
          }),
        ),
      );
      setUndoStack((prev) => {
        const next = prev.slice(1);
        if (next.length === 0) setToastVisible(false);
        return next;
      });
      await onJournalDocsMutated?.(restored);
      await loadTasks();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setUndoing(false);
    }
  }, [undoing, busy, undoStack, onBeforeMutate, onJournalDocsMutated, loadTasks]);

  // Keyboard shortcuts in page mode (or when banner is expanded): Ctrl+Z undo, Esc clear
  useEffect(() => {
    if (variant === "banner" && !expanded && !toastVisible) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isTypingTarget =
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.isContentEditable);

      if (e.key === "Escape") {
        if (quickShiftUid) {
          setQuickShiftUid(null);
        } else if (selectedUids.size > 0 || (variant === "page" && selectionMode)) {
          clearSelection();
        }
        return;
      }

      if (
        (e.ctrlKey || e.metaKey) &&
        !e.shiftKey &&
        e.key.toLowerCase() === "z" &&
        !isTypingTarget &&
        undoStack.length > 0
      ) {
        e.preventDefault();
        handleUndo().catch(() => {});
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    variant,
    expanded,
    toastVisible,
    quickShiftUid,
    selectedUids.size,
    selectionMode,
    clearSelection,
    undoStack.length,
    handleUndo,
  ]);

  const latestUndo = undoStack[0] ?? null;
  const isCustomDays = !JOURNAL_TASK_DAY_PRESETS.includes(
    daysBack as (typeof JOURNAL_TASK_DAY_PRESETS)[number],
  );

  const primaryTargetDay = variant === "banner" && contextDayKey ? contextDayKey : todayKey;
  const primaryTargetLabel =
    primaryTargetDay === todayKey
      ? tx("Heute", "Today")
      : primaryTargetDay === tomorrowKey
        ? tx("Morgen", "Tomorrow")
        : formatCompactDate(primaryTargetDay, locale);

  const renderRangeSelector = () => (
    <div className="jt-range-pills" role="group" aria-label={tx("Zeitraum in Tagen", "Lookback window in days")}>
      {JOURNAL_TASK_DAY_PRESETS.map((n) => (
        <button
          key={n}
          type="button"
          className="jt-range-pill"
          data-active={daysBack === n && !customDaysOpen}
          onClick={() => {
            setCustomDaysOpen(false);
            updateDaysBack(n);
          }}
          title={tx(`Offene Aufgaben der letzten ${n} Tage`, `Open tasks from the last ${n} days`)}
        >
          {n}
          {locale === "en" ? "d" : "T"}
        </button>
      ))}
      {customDaysOpen ? (
        <form
          className="jt-custom-days-form"
          onSubmit={(e) => {
            e.preventDefault();
            const parsed = Number.parseInt(customDaysDraft, 10);
            if (Number.isFinite(parsed) && parsed >= 1) {
              updateDaysBack(parsed);
            }
            setCustomDaysOpen(false);
          }}
        >
          <input
            type="number"
            min={1}
            max={365}
            className="input jt-custom-days-input"
            value={customDaysDraft}
            autoFocus
            onChange={(e) => setCustomDaysDraft(e.target.value)}
            onBlur={() => {
              const parsed = Number.parseInt(customDaysDraft, 10);
              if (Number.isFinite(parsed) && parsed >= 1) {
                updateDaysBack(parsed);
              }
              setCustomDaysOpen(false);
            }}
            aria-label={tx("Anzahl Tage eingeben", "Enter number of days")}
          />
          <span className="jt-custom-days-unit">{tx("Tage", "days")}</span>
        </form>
      ) : (
        <button
          type="button"
          className="jt-range-pill"
          data-active={isCustomDays}
          onClick={() => {
            setCustomDaysDraft(String(daysBack));
            setCustomDaysOpen(true);
          }}
          title={tx("Eigene Tagesanzahl (N) wählen", "Choose custom number of days (N)")}
        >
          {isCustomDays ? `${daysBack}${locale === "en" ? "d" : "T"}` : tx("N…", "N…")}
        </button>
      )}
    </div>
  );

  const renderBulkBar = () => {
    if (variant === "banner" && selectedUids.size === 0) return null;
    if (variant === "page" && !isSelecting) return null;

    const targetList = selectedTasks;
    const canMoveToPrimary = targetList.some((t) => t.dayKey !== primaryTargetDay);
    const canMoveToTomorrow = targetList.some((t) => t.dayKey !== tomorrowKey);

    return (
      <div
        className="nc-tasks-bulk-bar jt-bulk-bar"
        role="region"
        aria-label={tx("Sammelaktionen für Journal-Aufgaben", "Bulk actions for journal tasks")}
      >
        <div className="nc-tasks-bulk-top">
          <div className="nc-tasks-bulk-count">
            <CheckSquare size={15} />
            <strong>
              {tx(
                `${selectedUids.size} ausgewählt`,
                `${selectedUids.size} selected`,
              )}
            </strong>
            <button
              type="button"
              className="nc-tasks-bulk-link"
              onClick={selectAllVisible}
              disabled={filteredTasks.length === 0 || selectedUids.size === filteredTasks.length}
            >
              {tx(`Alle (${filteredTasks.length})`, `All (${filteredTasks.length})`)}
            </button>
            {selectedUids.size > 0 && (
              <button
                type="button"
                className="nc-tasks-bulk-link"
                onClick={() => setSelectedUids(new Set())}
              >
                {tx("Keine", "None")}
              </button>
            )}
          </div>

          <div className="nc-tasks-bulk-status-actions">
            {selectedUids.size > 0 && (
              <button
                type="button"
                className="btn btn-sm"
                disabled={busy}
                onClick={() => handleCompleteTasks(targetList, true)}
                title={tx("Ausgewählte Aufgaben im jeweiligen Ursprungstag abhaken", "Check off selected tasks in their original journal days")}
              >
                {busy ? <Loader2 size={13} className="spin" /> : <CheckCircle2 size={13} />}
                <span>{tx("Erledigen", "Complete")}</span>
              </button>
            )}
            <button
              type="button"
              className="btn btn-sm"
              onClick={clearSelection}
              title={tx("Auswahl aufheben (Esc)", "Clear selection (Esc)")}
            >
              <X size={13} />
              <span>{tx("Fertig", "Done")}</span>
            </button>
          </div>
        </div>

        {selectedUids.size > 0 ? (
          <div className="nc-tasks-bulk-shift">
            <span className="nc-tasks-bulk-shift-label">
              <CalendarClock size={14} />
              <span>{tx("Verschieben nach:", "Move to:")}</span>
            </span>
            <div className="nc-tasks-bulk-shift-btns">
              {canMoveToPrimary && (
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  disabled={busy}
                  onClick={() => handleMoveTasks(targetList, primaryTargetDay, true)}
                >
                  <ArrowRight size={13} />
                  <span>{primaryTargetLabel}</span>
                </button>
              )}
              {primaryTargetDay !== todayKey &&
                targetList.some((t) => t.dayKey !== todayKey) && (
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={busy}
                    onClick={() => handleMoveTasks(targetList, todayKey, true)}
                  >
                    {tx("Heute", "Today")}
                  </button>
                )}
              {canMoveToTomorrow && (
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={busy}
                  onClick={() => handleMoveTasks(targetList, tomorrowKey, true)}
                >
                  {tx("Morgen", "Tomorrow")}
                </button>
              )}
              <button
                type="button"
                className="btn btn-sm"
                disabled={busy}
                onClick={() => handleMoveTasks(targetList, shiftDayKey(todayKey, 3), true)}
              >
                {tx("+3 Tage", "+3 days")}
              </button>
              <button
                type="button"
                className="btn btn-sm"
                disabled={busy}
                onClick={() => handleMoveTasks(targetList, shiftDayKey(todayKey, 7), true)}
              >
                {tx("+1 Woche", "+1 week")}
              </button>
              <label className="nc-tasks-bulk-date-wrap">
                <span className="sr-only">{tx("Zieldatum wählen", "Pick target date")}</span>
                <input
                  type="date"
                  className="input nc-task-date-input"
                  value={bulkCustomDate}
                  disabled={busy}
                  onChange={(e) => {
                    const v = e.target.value;
                    setBulkCustomDate(v);
                    if (v) {
                      handleMoveTasks(targetList, v, true);
                    }
                  }}
                  title={tx("Auf bestimmtes Datum verschieben", "Move to specific date")}
                />
              </label>
            </div>
          </div>
        ) : (
          <div className="nc-tasks-bulk-hint">
            {tx(
              "Aufgaben anklicken oder „Alle wählen“ bei einem Tag nutzen (Shift+Klick für Bereich).",
              "Click tasks or use 'Select all' on a day (Shift+click for range).",
            )}
          </div>
        )}
      </div>
    );
  };

  const renderTaskRow = (task: OpenJournalTask) => {
    const isSelected = selectedUids.has(task.uid);
    const isQuickOpen = quickShiftUid === task.uid;
    const isRowBusy = busyUid === task.uid;
    const isOverdue = task.dayKey < todayKey;
    const showQuickTake = task.dayKey !== primaryTargetDay;

    const handleRowClick = (e: React.MouseEvent<HTMLDivElement>) => {
      if ((e.target as HTMLElement).closest("button, input, a")) return;
      if (isSelecting || e.ctrlKey || e.metaKey || e.shiftKey) {
        e.preventDefault();
        toggleSelectTask(task.uid, e.shiftKey);
      }
    };

    return (
      <div
        key={task.uid}
        className="nc-task-row-wrap"
        data-selected={isSelected}
        data-quick-open={isQuickOpen}
      >
        <div
          className="nc-task-row"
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
                toggleSelectTask(task.uid, e.shiftKey);
              }}
              aria-pressed={isSelected}
              aria-label={
                isSelected
                  ? tx(`${task.text} abwählen`, `Deselect ${task.text}`)
                  : tx(`${task.text} auswählen`, `Select ${task.text}`)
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
            disabled={busy || undoing}
            onClick={() => handleCompleteTasks([task], false)}
            title={tx(`Direkt in ${task.dayKey} als erledigt abhaken`, `Check off directly in ${task.dayKey}`)}
            aria-label={tx(`${task.text} erledigen`, `Complete ${task.text}`)}
          >
            {isRowBusy ? (
              <Loader2 size={16} className="spin" />
            ) : (
              <Circle size={17} className="nc-task-check-open" />
            )}
          </button>

          <div className="nc-task-main">
            <span className="nc-task-summary">
              {task.isPriority && (
                <span
                  className="nc-task-journal-tag"
                  style={{
                    marginRight: 6,
                    color: "#dc2626",
                    fontWeight: 700,
                    background: "rgba(220, 38, 38, 0.12)",
                  }}
                  title={tx("Priorisiert (!)", "Prioritized (!)")}
                >
                  !
                </span>
              )}
              {task.text}
            </span>
            {(task.mentions.length > 0 || task.subItemCount > 0 || task.recurrence) && (
              <div className="nc-task-meta">
                {task.recurrence && (
                  <span
                    className="jt-recurrence-badge"
                    title={tx(
                      `Wiederkehrende Aufgabe — beim Abhaken wird automatisch der nächste Termin (${computeNextRecurrenceDayKey(task.dayKey, task.recurrence)}) angelegt`,
                      `Recurring task — checking off automatically creates the next occurrence (${computeNextRecurrenceDayKey(task.dayKey, task.recurrence)})`,
                    )}
                  >
                    ↻ {locale === "de" ? task.recurrence.labelDe : task.recurrence.labelEn}
                  </span>
                )}
                {task.mentions.map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    className="nc-task-entity-chip"
                    onClick={() => onSelectEntity(m.id)}
                    title={tx(`Objekt „${m.label}“ öffnen`, `Open "${m.label}"`)}
                  >
                    <span>{m.icon || "📄"}</span>
                    <span>{m.label}</span>
                  </button>
                ))}
                {task.subItemCount > 0 && (
                  <span className="nc-task-journal-tag">
                    +{task.subItemCount}{" "}
                    {task.subItemCount === 1
                      ? tx("Unterpunkt", "sub-item")
                      : tx("Unterpunkte", "sub-items")}
                  </span>
                )}
              </div>
            )}
          </div>

          <div className="jt-row-actions">
            {showQuickTake && (
              <button
                type="button"
                className="nc-task-shift-trigger jt-take-btn"
                disabled={busy || undoing}
                onClick={() => handleMoveTasks([task], primaryTargetDay, false)}
                title={tx(`Auf ${primaryTargetLabel} verschieben`, `Move to ${primaryTargetLabel}`)}
              >
                <ArrowRight size={13} />
                <span className="nc-task-shift-trigger-label">{primaryTargetLabel}</span>
              </button>
            )}
            <button
              type="button"
              className="nc-task-shift-trigger"
              data-active={isQuickOpen}
              disabled={busy || undoing}
              onClick={() => {
                setQuickShiftUid((cur) => (cur === task.uid ? null : task.uid));
                setSingleCustomDate(tomorrowKey);
              }}
              title={tx("Auf anderes Datum verschieben", "Move to another date")}
              aria-label={tx(`${task.text} verschieben`, `Move ${task.text}`)}
            >
              <CalendarClock size={14} />
              <span className="nc-task-shift-trigger-label">{tx("Datum", "Date")}</span>
            </button>
          </div>
        </div>

        {isQuickOpen && (
          <div
            className="nc-task-quick-shift"
            role="group"
            aria-label={tx("Aufgabe verschieben", "Move task")}
          >
            <span className="nc-task-quick-shift-label">{tx("Verschieben nach:", "Move to:")}</span>
            {task.dayKey !== todayKey && (
              <button
                type="button"
                className="btn btn-sm"
                disabled={busy}
                onClick={() => handleMoveTasks([task], todayKey, false)}
              >
                {tx("Heute", "Today")}
              </button>
            )}
            {task.dayKey !== tomorrowKey && (
              <button
                type="button"
                className="btn btn-sm"
                disabled={busy}
                onClick={() => handleMoveTasks([task], tomorrowKey, false)}
              >
                {tx("Morgen", "Tomorrow")}
              </button>
            )}
            <button
              type="button"
              className="btn btn-sm"
              disabled={busy}
              onClick={() => handleMoveTasks([task], shiftDayKey(todayKey, 3), false)}
            >
              {tx("+3 Tage", "+3 days")}
            </button>
            <button
              type="button"
              className="btn btn-sm"
              disabled={busy}
              onClick={() => handleMoveTasks([task], shiftDayKey(todayKey, 7), false)}
            >
              {tx("+1 Woche", "+1 week")}
            </button>
            <input
              type="date"
              className="input nc-task-date-input"
              value={singleCustomDate}
              disabled={busy}
              onChange={(e) => {
                const v = e.target.value;
                setSingleCustomDate(v);
                if (v && v !== task.dayKey) {
                  handleMoveTasks([task], v, false);
                }
              }}
              aria-label={tx("Zieldatum wählen", "Pick target date")}
            />
            <button
              type="button"
              className="btn btn-sm nc-task-quick-close"
              onClick={() => setQuickShiftUid(null)}
              aria-label={tx("Schließen", "Close")}
            >
              <X size={13} />
            </button>
            <div className="jt-recurrence-row">
              <span className="nc-task-quick-shift-label">↻ {tx("Wiederholung:", "Repeat:")}</span>
              <button
                type="button"
                className={!task.recurrence ? "btn btn-sm btn-primary" : "btn btn-sm"}
                disabled={busy}
                onClick={() => handleSetTaskRecurrence(task, null)}
              >
                {tx("Einmalig", "Once")}
              </button>
              {TASK_RECURRENCE_PRESETS.map((preset) => {
                const isCurrent = task.recurrence?.token === preset.token;
                return (
                  <button
                    key={preset.token}
                    type="button"
                    className={isCurrent ? "btn btn-sm btn-primary" : "btn btn-sm"}
                    disabled={busy}
                    onClick={() => handleSetTaskRecurrence(task, preset.token)}
                  >
                    {locale === "de" ? preset.labelDe : preset.labelEn}
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>
    );
  };

  const renderGroups = () => (
    <div className="nc-tasks-groups">
      {dayGroups.map((group) => {
        const allGroupSelected =
          group.items.length > 0 && group.items.every((t) => selectedUids.has(t.uid));
        return (
          <section key={group.dayKey} className="nc-task-group" data-tone={group.tone}>
            <header className="nc-task-group-head">
              <div className="nc-task-group-head-left">
                <button
                  type="button"
                  className="jt-group-day-btn"
                  onClick={() => {
                    if (onOpenJournalDay) onOpenJournalDay(group.dayKey);
                    else if (group.items[0]) onSelectEntity(group.items[0].entityId);
                  }}
                  title={tx(`Tagesjournal ${group.dayKey} öffnen`, `Open daily journal ${group.dayKey}`)}
                >
                  <span className="nc-task-group-title">
                    {formatShortDayLabel(group.dayKey, todayKey, locale)}
                  </span>
                  <ExternalLink size={11} className="jt-group-day-ext" />
                </button>
                <span className="nc-task-group-count">{group.items.length}</span>
              </div>
              <button
                type="button"
                className="nc-task-group-select-btn"
                data-active={allGroupSelected}
                onClick={() => toggleSelectGroup(group.items)}
                title={
                  allGroupSelected
                    ? tx("Tag abwählen", "Deselect day")
                    : tx("Alle Aufgaben dieses Tages auswählen", "Select all tasks from this day")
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
            <div className="nc-task-list">{group.items.map(renderTaskRow)}</div>
          </section>
        );
      })}
    </div>
  );

  const renderUndoToast = () =>
    toastVisible &&
    latestUndo && (
      <div className="nc-tasks-undo-toast" role="status" aria-live="polite">
        <div className="nc-tasks-undo-toast-text">
          <span>{latestUndo.label}</span>
          {undoStack.length > 1 && (
            <span className="nc-tasks-undo-more">+{undoStack.length - 1}</span>
          )}
        </div>
        <div className="nc-tasks-undo-toast-actions">
          <button
            type="button"
            className="btn btn-sm btn-primary nc-tasks-undo-btn"
            disabled={undoing || busy}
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
    );

  // ==================== VARIANT 1: Compact Carryover Banner inside Daily Journal ====================
  if (variant === "banner") {
    return (
      <>
        <section
          className="jt-carryover-banner"
          data-has-tasks={tasks.length > 0}
          data-expanded={isExpanded && tasks.length > 0}
          aria-label={tx("Offene Aufgaben aus vorherigen Tagen", "Open tasks from previous days")}
        >
          <div className="jt-carryover-head">
            <button
              type="button"
              className="jt-carryover-toggle"
              disabled={forceExpanded || (tasks.length === 0 && !loading)}
              onClick={() => {
                if (!forceExpanded && tasks.length > 0) toggleBannerExpanded();
              }}
            >
              {tasks.length > 0 && !forceExpanded ? (
                isExpanded ? <ChevronDown size={15} /> : <ChevronRight size={15} />
              ) : (
                <ListChecks size={15} className="jt-carryover-empty-icon" />
              )}
              <span className="jt-carryover-title">
                {loading && tasks.length === 0 ? (
                  tx("Prüfe offene Aufgaben…", "Checking open tasks…")
                ) : tasks.length === 0 ? (
                  tx(
                    `Keine offenen Aufgaben in den letzten ${daysBack} Tagen`,
                    `No open tasks in the last ${daysBack} days`,
                  )
                ) : tasks.length === 1 ? (
                  tx(
                    `1 offene Aufgabe aus den letzten ${daysBack} Tagen`,
                    `1 open task from the last ${daysBack} days`,
                  )
                ) : (
                  tx(
                    `${tasks.length} offene Aufgaben aus den letzten ${daysBack} Tagen`,
                    `${tasks.length} open tasks from the last ${daysBack} days`,
                  )
                )}
              </span>
            </button>

            <div className="jt-carryover-controls">
              {renderRangeSelector()}

              {latestUndo && !toastVisible && (
                <button
                  type="button"
                  className="pill nc-tasks-undo-pill"
                  disabled={undoing || busy}
                  onClick={() => handleUndo().catch(() => {})}
                  title={`${tx("Rückgängig", "Undo")}: ${latestUndo.label}`}
                >
                  {undoing ? <Loader2 size={12} className="spin" /> : <Undo2 size={12} />}
                  <span>{tx("Rückgängig", "Undo")}</span>
                </button>
              )}

              {tasks.length > 0 && (
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  disabled={busy || undoing}
                  onClick={() => handleMoveTasks(tasks, primaryTargetDay, true)}
                  title={tx(
                    `Alle ${tasks.length} offenen Aufgaben in dieses Tagesjournal (${primaryTargetLabel}) übernehmen`,
                    `Move all ${tasks.length} open tasks into this daily journal (${primaryTargetLabel})`,
                  )}
                >
                  {busy ? <Loader2 size={13} className="spin" /> : <ArrowRight size={13} />}
                  <span>
                    {tx(`Alle → ${primaryTargetLabel}`, `All → ${primaryTargetLabel}`)}
                  </span>
                </button>
              )}
            </div>
          </div>

          {error && (
            <div className="bday-cal-error" role="alert" style={{ marginBlockStart: "0.45rem" }}>
              <AlertCircle size={14} />
              <span>{error}</span>
            </div>
          )}

          {isExpanded && tasks.length > 0 && (
            <div className="jt-carryover-body">
              {tasks.length >= 6 && (
                <div className="jt-carryover-filter-row">
                  <div className="filter-search nc-tasks-search">
                    <Search size={13} className="filter-search-icon" />
                    <input
                      className="input filter-search-input"
                      value={query}
                      onChange={(e) => setQuery(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Escape" && query) {
                          e.preventDefault();
                          setQuery("");
                        }
                      }}
                      placeholder={tx("Offene Aufgaben filtern…", "Filter open tasks…")}
                      aria-label={tx("Offene Aufgaben filtern", "Filter open tasks")}
                    />
                    {query && (
                      <button
                        type="button"
                        className="search-clear-btn"
                        aria-label={tx("Filter leeren", "Clear filter")}
                        onClick={() => setQuery("")}
                      >
                        <X size={13} />
                      </button>
                    )}
                  </div>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => {
                      if (selectedUids.size === filteredTasks.length) {
                        setSelectedUids(new Set());
                      } else {
                        selectAllVisible();
                      }
                    }}
                  >
                    <CheckSquare size={13} />
                    <span>
                      {selectedUids.size === filteredTasks.length && filteredTasks.length > 0
                        ? tx("Alle abwählen", "Deselect all")
                        : tx(`Alle wählen (${filteredTasks.length})`, `Select all (${filteredTasks.length})`)}
                    </span>
                  </button>
                </div>
              )}

              {renderBulkBar()}

              {filteredTasks.length === 0 ? (
                <div className="empty-state" style={{ padding: "0.85rem" }}>
                  {tx("Keine passenden Aufgaben gefunden.", "No matching tasks found.")}
                </div>
              ) : (
                renderGroups()
              )}
            </div>
          )}
        </section>

        {renderUndoToast()}
      </>
    );
  }

  // ==================== VARIANT 2: Full Journal Tasks Page inside Tasks Tab ====================
  return (
    <div className="nc-tasks-tab">
      <div className="nc-tasks-toolbar">
        <div className="nc-tasks-toolbar-left">
          <div className="filter-search nc-tasks-search">
            <Search size={14} className="filter-search-icon" />
            <input
              className="input filter-search-input"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape" && query) {
                  e.preventDefault();
                  setQuery("");
                }
              }}
              placeholder={tx("Journal-Aufgaben filtern…", "Filter journal tasks…")}
              aria-label={tx("Journal-Aufgaben filtern", "Filter journal tasks")}
            />
            {query && (
              <button
                type="button"
                className="search-clear-btn"
                aria-label={tx("Filter leeren", "Clear filter")}
                onClick={() => setQuery("")}
              >
                <X size={13} />
              </button>
            )}
          </div>

          <div className="jt-range-wrap">
            <span className="jt-range-label">
              <Calendar size={12} />
              <span>{tx("Letzte:", "Last:")}</span>
            </span>
            {renderRangeSelector()}
          </div>

          {overdueTasks.length > 0 && (
            <button
              type="button"
              className="pill"
              data-active={onlyOverdue}
              onClick={() => setOnlyOverdue((v) => !v)}
              title={tx("Nur überfällige Aufgaben aus vergangenen Tagen anzeigen", "Show only overdue tasks from past days")}
            >
              <span>
                {tx(`Überfällig (${overdueTasks.length})`, `Overdue (${overdueTasks.length})`)}
              </span>
            </button>
          )}

          {filteredTasks.length > 0 && (
            <button
              type="button"
              className="pill"
              data-active={isSelecting}
              onClick={() => {
                if (isSelecting) {
                  clearSelection();
                } else {
                  setSelectionMode(true);
                  setQuickShiftUid(null);
                }
              }}
              title={tx(
                "Mehrfachauswahl aktivieren, um mehrere Aufgaben gleichzeitig zu verschieben oder abzuhaken",
                "Toggle multi-select to move or complete multiple tasks at once",
              )}
            >
              <CheckSquare size={12} />
              <span>
                {selectedUids.size > 0
                  ? tx(`Ausgewählt (${selectedUids.size})`, `Selected (${selectedUids.size})`)
                  : tx("Auswählen", "Select")}
              </span>
            </button>
          )}

          {latestUndo && !toastVisible && (
            <button
              type="button"
              className="pill nc-tasks-undo-pill"
              disabled={undoing || busy}
              onClick={() => handleUndo().catch(() => {})}
              title={`${tx("Rückgängig", "Undo")}: ${latestUndo.label} (Ctrl+Z)`}
            >
              {undoing ? <Loader2 size={12} className="spin" /> : <Undo2 size={12} />}
              <span>{tx("Rückgängig", "Undo")}</span>
            </button>
          )}
        </div>

        <div className="nc-tasks-toolbar-right">
          {overdueTasks.length > 0 && (
            <button
              type="button"
              className="btn btn-sm btn-primary"
              disabled={busy || undoing}
              onClick={() => handleMoveTasks(overdueTasks, todayKey, true)}
              title={tx(
                `Alle ${overdueTasks.length} überfälligen Aufgaben auf heute verschieben`,
                `Move all ${overdueTasks.length} overdue tasks to today`,
              )}
            >
              <ArrowRight size={13} />
              <span>
                {tx(
                  `Alle überfälligen → Heute (${overdueTasks.length})`,
                  `All overdue → Today (${overdueTasks.length})`,
                )}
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
        </div>
      </div>

      {renderBulkBar()}

      {error && (
        <div className="bday-cal-error" role="alert">
          <AlertCircle size={14} />
          <span>{error}</span>
        </div>
      )}

      {loading && tasks.length === 0 ? (
        <div className="empty-state">
          <Loader2 size={18} className="spin" />{" "}
          {tx("Lade offene Journal-Aufgaben…", "Loading open journal tasks…")}
        </div>
      ) : filteredTasks.length === 0 ? (
        <div className="empty-state">
          {query.trim() || onlyOverdue
            ? tx(
                "Keine passenden offenen Aufgaben für die aktuellen Filter.",
                "No matching open tasks for the current filters.",
              )
            : tx(
                `Keine offenen Aufgaben in den Tagesjournalen der letzten ${daysBack} Tage — alles erledigt!`,
                `No open tasks in the daily journals of the last ${daysBack} days — all caught up!`,
              )}
        </div>
      ) : (
        renderGroups()
      )}

      {renderUndoToast()}
    </div>
  );
}
