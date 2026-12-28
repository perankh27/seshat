import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  ArrowDown,
  ArrowDownUp,
  ArrowUp,
  CalendarDays,
  CalendarPlus,
  CheckSquare,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  ExternalLink,
  History,
  Loader2,
  Paperclip,
  Pencil,
  RefreshCw,
  Search,
  X,
} from "lucide-react";
import { api } from "../api";
import { getIntlLocale, useI18n } from "../i18n";
import type {
  AddAttachmentInput,
  AttachmentMeta,
  Entity,
  EntityListItem,
  EntityRefBadge,
  JournalNoteEntry,
  PredicateDef,
} from "../types";
import { toLocalDayKey } from "../utils/format";
import { JournalPhotosStrip } from "./JournalPhotosStrip";
import { NoteHistoryDialog } from "./NoteHistoryDialog";
import { hasMeaningfulNoteContent, ReadOnlyDocView } from "./ReadOnlyDocView";
import { RichEditor } from "./RichEditor";

const STREAM_ORDER_KEY = "seshat_journal_stream_newest_first";

function loadNewestFirstPref(): boolean {
  try {
    return localStorage.getItem(STREAM_ORDER_KEY) === "true";
  } catch {
    return false; // default: chronological (oldest top -> Today bottom, auto-scrolled to Today)
  }
}

function addDays(base: Date, delta: number): Date {
  const d = new Date(base.getFullYear(), base.getMonth(), base.getDate());
  d.setDate(d.getDate() + delta);
  return d;
}

function formatStreamDate(dayKey: string, locale: "de" | "en"): string {
  const m = dayKey.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return dayKey;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return new Intl.DateTimeFormat(getIntlLocale(locale), {
    weekday: "long",
    day: "2-digit",
    month: "long",
    year: "numeric",
  }).format(d);
}

function extractSearchableDocText(
  node: unknown,
  titleById: Map<string, string>,
): string {
  if (!node || typeof node !== "object") return "";
  const rec = node as Record<string, unknown>;
  const parts: string[] = [];
  if (typeof rec.text === "string") parts.push(rec.text);
  const type = typeof rec.type === "string" ? rec.type : "";
  const attrs = (rec.attrs && typeof rec.attrs === "object"
    ? (rec.attrs as Record<string, unknown>)
    : null);
  if (type === "seshatMention" && attrs) {
    const id = typeof attrs.id === "string" ? attrs.id : "";
    const fallback = typeof attrs.label === "string" ? attrs.label : "";
    const live = id ? titleById.get(id) : undefined;
    if (live) parts.push(`@${live}`, live);
    if (fallback && fallback !== live) parts.push(`@${fallback}`, fallback);
  } else if (type === "seshatImage" && attrs) {
    if (typeof attrs.caption === "string" && attrs.caption) parts.push(attrs.caption);
    if (typeof attrs.filename === "string" && attrs.filename) parts.push(attrs.filename);
  } else if (type === "seshatEmbed" && attrs) {
    const id = typeof attrs.entityId === "string" ? attrs.entityId : "";
    const live = id ? titleById.get(id) : undefined;
    const fallback = typeof attrs.title === "string" ? attrs.title : "";
    if (live) parts.push(live);
    if (fallback && fallback !== live) parts.push(fallback);
  }
  if (Array.isArray(rec.content)) {
    for (const child of rec.content) {
      const sub = extractSearchableDocText(child, titleById);
      if (sub) parts.push(sub);
    }
  }
  return parts.join(" ");
}

interface JournalStreamViewProps {
  allEntities: EntityListItem[];
  allTypes?: EntityRefBadge[];
  allPredicates?: PredicateDef[];
  dailyRefreshTick?: number;
  jumpTodayTick?: number;
  findInNoteTick?: number;
  onSelectEntity: (entityId: string) => void;
  onWorkspaceMutated?: () => void;
  onEmbeddedObjectRelocated?: (newDayKey: string) => void;
  onMoveBlocksToJournalDay?: (
    dayKey: string,
    blocks: Record<string, unknown>[],
    sourceEntityId: string,
  ) => Promise<Entity | null>;
  onEnsureJournalDay: (dayKey: string) => Promise<Entity | null>;
  onSaveEntityDoc: (entityId: string, docJson: Record<string, unknown>) => Promise<void>;
  onRevisionRestored?: (entity: Entity) => Promise<void>;
  onAddAttachment: (input: AddAttachmentInput) => Promise<AttachmentMeta>;
  onQuickCreateEntity?: (
    title: string,
    opts?: { inTaskItem?: boolean },
  ) => Promise<Entity | null>;
  onOpenTasksTab?: () => void;
  onSyncJournalNextcloud?: () => Promise<void>;
  journalNextcloudSyncing?: boolean;
  journalNextcloudFeedback?: { ok: boolean; text: string } | null;
  onDismissJournalNextcloudFeedback?: () => void;
}

export function JournalStreamView({
  allEntities,
  allTypes = [],
  allPredicates = [],
  dailyRefreshTick = 0,
  jumpTodayTick = 0,
  findInNoteTick = 0,
  onSelectEntity,
  onWorkspaceMutated,
  onEmbeddedObjectRelocated,
  onMoveBlocksToJournalDay,
  onEnsureJournalDay,
  onSaveEntityDoc,
  onRevisionRestored,
  onAddAttachment,
  onQuickCreateEntity,
  onOpenTasksTab,
  onSyncJournalNextcloud,
  journalNextcloudSyncing = false,
  journalNextcloudFeedback = null,
  onDismissJournalNextcloudFeedback,
}: JournalStreamViewProps) {
  const { locale, tx } = useI18n();
  const [daysBack, setDaysBack] = useState(14);
  const [newestFirst, setNewestFirst] = useState<boolean>(loadNewestFirstPref);
  const [notes, setNotes] = useState<JournalNoteEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [creatingDay, setCreatingDay] = useState<string | null>(null);
  const [activeEntityId, setActiveEntityId] = useState<string | null>(null);
  const [autoFocusActive, setAutoFocusActive] = useState(false);
  const [datePickerOpen, setDatePickerOpen] = useState(false);
  const [dateDraft, setDateDraft] = useState(() => toLocalDayKey(new Date()));
  const [streamFindOpen, setStreamFindOpen] = useState(false);
  const [streamFindQuery, setStreamFindQuery] = useState("");
  const [streamFindIdx, setStreamFindIdx] = useState(0);
  const [streamFindFocusTick, setStreamFindFocusTick] = useState(0);
  const [historyTarget, setHistoryTarget] = useState<{
    entityId: string;
    title: string;
    icon: string;
  } | null>(null);
  const [docOverrides, setDocOverrides] = useState<
    Record<string, { tick: number; docJson: Record<string, unknown> }>
  >({});
  const streamFindInputRef = useRef<HTMLInputElement | null>(null);
  const flushActiveSaveRef = useRef<(() => Promise<void>) | null>(null);
  const insertActiveImageRef = useRef<((meta: AttachmentMeta, caption?: string) => void) | null>(null);
  const lastFindTickRef = useRef(findInNoteTick);

  const todayKey = toLocalDayKey(new Date());
  const yesterdayKey = toLocalDayKey(addDays(new Date(), -1));
  const tomorrowKey = toLocalDayKey(addDays(new Date(), 1));

  const rootRef = useRef<HTMLDivElement>(null);
  const daySectionRefs = useRef<Map<string, HTMLElement>>(new Map());
  const hasLoadedOnceRef = useRef(false);
  const hasInitialScrolledRef = useRef(false);
  const activeEntityIdRef = useRef<string | null>(null);
  activeEntityIdRef.current = activeEntityId;
  const localSavedDocsRef = useRef<
    Map<string, { docJson: Record<string, unknown>; savedAt: number }>
  >(new Map());
  const pendingScrollPreserveRef = useRef<{ scrollHeight: number; scrollTop: number } | null>(null);

  const getScrollContainer = useCallback((): HTMLElement | null => {
    return rootRef.current?.closest<HTMLElement>(".main-pane") ?? null;
  }, []);

  const scrollToDay = useCallback(
    (dayKey: string, smooth = false) => {
      const target = daySectionRefs.current.get(dayKey);
      if (!target) return;
      const scroller = getScrollContainer();
      if (scroller) {
        const scrollerRect = scroller.getBoundingClientRect();
        const targetRect = target.getBoundingClientRect();
        // Leave room for the sticky stream toolbar at top
        const stickyOffset = 64;
        const desiredTop = Math.max(0, scroller.scrollTop + (targetRect.top - scrollerRect.top) - stickyOffset);
        if (smooth) {
          scroller.scrollTo({ top: desiredTop, behavior: "smooth" });
        } else {
          scroller.scrollTop = desiredTop;
        }
      } else {
        target.scrollIntoView({
          behavior: smooth ? "smooth" : "auto",
          block: "start",
        });
      }
    },
    [getScrollContainer],
  );

  const lastDailyRefreshTickRef = useRef(dailyRefreshTick);
  const loadReqIdRef = useRef(0);
  const inFlightDaySavesRef = useRef<Set<string>>(new Set());

  const loadNotes = useCallback(
    async (isOlderLoad = false, forceAcceptActiveDoc = false) => {
      const reqId = ++loadReqIdRef.current;
      const fromKey = toLocalDayKey(addDays(new Date(), -daysBack));
      const toKey = toLocalDayKey(addDays(new Date(), 7));
      if (isOlderLoad) {
        setLoadingOlder(true);
      } else if (!hasLoadedOnceRef.current) {
        setLoading(true);
      }
      try {
        const res = await api.listJournalNotes(fromKey, toKey);
        if (reqId !== loadReqIdRef.current) return;
        hasLoadedOnceRef.current = true;
        if (forceAcceptActiveDoc) {
          for (const key of Array.from(localSavedDocsRef.current.keys())) {
            if (!inFlightDaySavesRef.current.has(key)) {
              localSavedDocsRef.current.delete(key);
            }
          }
        }
        const now = Date.now();
        setNotes((prev) => {
          const prevById = new Map(prev.map((p) => [p.entityId, p]));
          return res.map((incoming) => {
            if (inFlightDaySavesRef.current.has(incoming.entityId)) {
              const existing = prevById.get(incoming.entityId);
              if (existing) return { ...incoming, docJson: existing.docJson };
            }
            if (!forceAcceptActiveDoc) {
              const localSaved = localSavedDocsRef.current.get(incoming.entityId);
              if (localSaved && now - localSaved.savedAt < 6000) {
                return { ...incoming, docJson: localSaved.docJson };
              }
              if (activeEntityIdRef.current === incoming.entityId) {
                const existing = prevById.get(incoming.entityId);
                if (existing) {
                  return { ...incoming, docJson: existing.docJson };
                }
              }
            }
            return incoming;
          });
        });
      } catch {
        // keep previous notes on transient error
      } finally {
        if (reqId === loadReqIdRef.current) {
          setLoading(false);
          setLoadingOlder(false);
        }
      }
    },
    [daysBack],
  );

  useEffect(() => {
    const isExternalRefresh = dailyRefreshTick !== lastDailyRefreshTickRef.current;
    lastDailyRefreshTickRef.current = dailyRefreshTick;
    loadNotes(pendingScrollPreserveRef.current !== null, isExternalRefresh);
  }, [loadNotes, dailyRefreshTick]);

  // Separate daily entries (editable in stream) and monthly reference links (if any)
  const { dailyEntries, monthlyRefs, todayEntry } = useMemo(() => {
    const daily: JournalNoteEntry[] = [];
    const monthly: JournalNoteEntry[] = [];
    for (const n of notes) {
      if (n.scope === "daily") {
        daily.push(n);
      } else if (n.scope === "monthly" && hasMeaningfulNoteContent(n.docJson)) {
        monthly.push(n);
      }
    }
    daily.sort((a, b) => {
      const cmp = a.dayKey.localeCompare(b.dayKey);
      return newestFirst ? -cmp : cmp;
    });
    const todayMatch = daily.find((d) => d.dayKey === todayKey) ?? null;
    return { dailyEntries: daily, monthlyRefs: monthly, todayEntry: todayMatch };
  }, [notes, newestFirst, todayKey]);

  // Build visible stream slots: all existing daily journals in window + guaranteed Today slot
  const streamDays = useMemo(() => {
    const items: Array<{ dayKey: string; entry: JournalNoteEntry | null }> = dailyEntries.map(
      (entry) => ({ dayKey: entry.dayKey, entry }),
    );
    if (!todayEntry) {
      items.push({ dayKey: todayKey, entry: null });
      items.sort((a, b) => {
        const cmp = a.dayKey.localeCompare(b.dayKey);
        return newestFirst ? -cmp : cmp;
      });
    }
    return items;
  }, [dailyEntries, todayEntry, todayKey, newestFirst]);

  // Default active editor to Today as soon as Today's entity is loaded (without stealing mobile keyboard)
  useEffect(() => {
    if (!activeEntityId && todayEntry) {
      setActiveEntityId(todayEntry.entityId);
      setAutoFocusActive(false);
    }
  }, [activeEntityId, todayEntry]);

  // Preserve scroll position when prepending older days above in chronological mode
  useLayoutEffect(() => {
    const snap = pendingScrollPreserveRef.current;
    if (!snap || loadingOlder) return;
    const scroller = getScrollContainer();
    if (scroller && !newestFirst) {
      const delta = scroller.scrollHeight - snap.scrollHeight;
      if (delta > 0) {
        scroller.scrollTop = snap.scrollTop + delta;
      }
    }
    pendingScrollPreserveRef.current = null;
  }, [streamDays, loadingOlder, newestFirst, getScrollContainer]);

  // Auto-scroll to Today on initial load (works reliably on iOS Safari PWA, Android WebView & Desktop)
  useEffect(() => {
    if (loading || hasInitialScrolledRef.current) return;
    hasInitialScrolledRef.current = true;
    const raf = requestAnimationFrame(() => {
      scrollToDay(todayKey, false);
    });
    // Follow-up after TipTap editor mounts & measures height
    const timer = window.setTimeout(() => {
      scrollToDay(todayKey, false);
    }, 120);
    return () => {
      cancelAnimationFrame(raf);
      window.clearTimeout(timer);
    };
  }, [loading, todayKey, scrollToDay]);

  // External jump-to-today trigger (e.g. Ctrl+Shift+D or tapping Journal tab again)
  const lastJumpTickRef = useRef(jumpTodayTick);
  useEffect(() => {
    if (jumpTodayTick > 0 && jumpTodayTick !== lastJumpTickRef.current) {
      lastJumpTickRef.current = jumpTodayTick;
      if (todayEntry) {
        setActiveEntityId(todayEntry.entityId);
      }
      requestAnimationFrame(() => scrollToDay(todayKey, true));
    }
  }, [jumpTodayTick, todayEntry, todayKey, scrollToDay]);

  const handleToggleOrder = () => {
    setNewestFirst((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(STREAM_ORDER_KEY, String(next));
      } catch {
        // ignore
      }
      requestAnimationFrame(() => {
        window.setTimeout(() => scrollToDay(todayKey, false), 60);
      });
      return next;
    });
  };

  const handleLoadOlder = () => {
    const scroller = getScrollContainer();
    if (scroller && !newestFirst) {
      pendingScrollPreserveRef.current = {
        scrollHeight: scroller.scrollHeight,
        scrollTop: scroller.scrollTop,
      };
    }
    setDaysBack((prev) => prev + 14);
  };

  const handleOpenOrCreateDay = async (dayKey: string) => {
    const existing = dailyEntries.find((d) => d.dayKey === dayKey);
    if (existing) {
      setActiveEntityId(existing.entityId);
      setAutoFocusActive(true);
      requestAnimationFrame(() => scrollToDay(dayKey, true));
      return;
    }

    setCreatingDay(dayKey);
    try {
      const created = await onEnsureJournalDay(dayKey);
      if (!created) return;
      const newEntry: JournalNoteEntry = {
        entityId: created.id,
        title: created.title,
        icon: created.icon,
        dayKey,
        scope: "daily",
        docJson: created.docJson,
        updatedAt: created.updatedAt,
        attachmentCount: 0,
      };
      setNotes((prev) => {
        if (prev.some((n) => n.entityId === created.id)) return prev;
        return [...prev, newEntry];
      });
      setActiveEntityId(created.id);
      setAutoFocusActive(true);
      requestAnimationFrame(() => {
        window.setTimeout(() => scrollToDay(dayKey, true), 80);
      });
    } finally {
      setCreatingDay(null);
    }
  };

  const handleSaveDayDoc = useCallback(
    async (entityId: string, docJson: Record<string, unknown>) => {
      // Invalidate any in-flight listJournalNotes read that started before this save
      loadReqIdRef.current += 1;
      inFlightDaySavesRef.current.add(entityId);
      localSavedDocsRef.current.set(entityId, { docJson, savedAt: Date.now() });
      setNotes((prev) =>
        prev.map((n) => (n.entityId === entityId ? { ...n, docJson } : n)),
      );
      try {
        await onSaveEntityDoc(entityId, docJson);
        localSavedDocsRef.current.set(entityId, { docJson, savedAt: Date.now() });
      } finally {
        inFlightDaySavesRef.current.delete(entityId);
      }
    },
    [onSaveEntityDoc],
  );

  const handleMoveDayBlocksToJournalDay = useCallback(
    async (
      dayKey: string,
      blocks: Record<string, unknown>[],
      sourceEntityId: string,
    ): Promise<Entity | null> => {
      if (!onMoveBlocksToJournalDay) return null;
      const updated = await onMoveBlocksToJournalDay(dayKey, blocks, sourceEntityId);
      if (!updated) return null;
      loadReqIdRef.current += 1;
      localSavedDocsRef.current.set(updated.id, {
        docJson: updated.docJson,
        savedAt: Date.now(),
      });
      setNotes((prev) => {
        const idx = prev.findIndex((n) => n.entityId === updated.id);
        if (idx >= 0) {
          const next = prev.slice();
          next[idx] = {
            ...next[idx],
            docJson: updated.docJson,
            updatedAt: updated.updatedAt,
          };
          return next;
        }
        const fromKey = toLocalDayKey(addDays(new Date(), -daysBack));
        const toKey = toLocalDayKey(addDays(new Date(), 7));
        if (dayKey >= fromKey && dayKey <= toKey) {
          return [
            ...prev,
            {
              entityId: updated.id,
              title: updated.title,
              icon: updated.icon,
              dayKey,
              scope: "daily",
              docJson: updated.docJson,
              updatedAt: updated.updatedAt,
              attachmentCount: 0,
            },
          ];
        }
        return prev;
      });
      setDocOverrides((prev) => ({
        ...prev,
        [updated.id]: { tick: Date.now(), docJson: updated.docJson },
      }));
      return updated;
    },
    [onMoveBlocksToJournalDay, daysBack],
  );

  const relativeLabelFor = (dayKey: string): string | null => {
    if (dayKey === todayKey) return tx("Heute", "Today");
    if (dayKey === yesterdayKey) return tx("Gestern", "Yesterday");
    if (dayKey === tomorrowKey) return tx("Morgen", "Tomorrow");
    return null;
  };

  const titleById = useMemo(
    () => new Map(allEntities.map((e) => [e.id, e.title])),
    [allEntities],
  );
  const conflictIds = useMemo(
    () => new Set(allEntities.filter((e) => e.hasConflict).map((e) => e.id)),
    [allEntities],
  );

  const matchingDayKeys = useMemo(() => {
    const q = streamFindQuery.trim().toLowerCase();
    if (!q) return [];
    const matched: string[] = [];
    for (const { dayKey, entry } of streamDays) {
      if (!entry) continue;
      const hay = `${dayKey} ${entry.title} ${extractSearchableDocText(entry.docJson, titleById)}`.toLowerCase();
      if (hay.includes(q)) {
        matched.push(dayKey);
      }
    }
    return matched;
  }, [streamFindQuery, streamDays, titleById]);

  useEffect(() => {
    if (findInNoteTick > 0 && findInNoteTick !== lastFindTickRef.current) {
      lastFindTickRef.current = findInNoteTick;
      setStreamFindOpen(true);
      setStreamFindFocusTick((t) => t + 1);
    }
  }, [findInNoteTick]);

  useEffect(() => {
    if (!streamFindOpen) return;
    const focusInput = () => {
      const el = streamFindInputRef.current;
      if (!el) return false;
      el.focus({ preventScroll: true });
      el.select();
      return document.activeElement === el;
    };
    if (focusInput()) return;
    const raf = requestAnimationFrame(() => {
      focusInput();
    });
    return () => cancelAnimationFrame(raf);
  }, [streamFindOpen, streamFindFocusTick]);

  useEffect(() => {
    if (streamFindOpen && streamFindQuery.trim() && matchingDayKeys.length > 0) {
      scrollToDay(matchingDayKeys[0], true);
    }
  }, [streamFindOpen, streamFindQuery, matchingDayKeys, scrollToDay]);

  const loadOlderButton = (
    <div className="journal-stream-older-row">
      <button
        type="button"
        className="btn btn-sm"
        disabled={loadingOlder}
        onClick={handleLoadOlder}
      >
        {loadingOlder ? (
          <Loader2 size={13} className="spin" />
        ) : newestFirst ? (
          <ArrowDown size={13} />
        ) : (
          <ArrowUp size={13} />
        )}
        <span>
          {loadingOlder
            ? tx("Lade ältere Tage…", "Loading older days…")
            : tx(`Ältere Tage laden (aktuell ${daysBack} Tage)`, `Load older days (last ${daysBack} days)`)}
        </span>
      </button>
    </div>
  );

  return (
    <div ref={rootRef} className="main-inner journal-stream-root">
      {/* Compact Sticky Control Bar + Find Bar */}
      <div className="journal-stream-sticky-head">
      <div className="journal-stream-bar">
        <div className="journal-stream-bar-left">
          <button
            type="button"
            className="btn btn-sm"
            disabled={creatingDay !== null}
            onClick={() => {
              const activeDay =
                notes.find((n) => n.entityId === activeEntityId)?.dayKey ?? todayKey;
              const m = activeDay.match(/^(\d{4})-(\d{2})-(\d{2})$/);
              const base = m
                ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
                : new Date();
              const prevKey = toLocalDayKey(addDays(base, -1));
              handleOpenOrCreateDay(prevKey).catch(() => {});
            }}
            title={tx("Zum Vortag springen (oder anlegen)", "Jump to previous day (or create)")}
          >
            <ChevronLeft size={13} />
            <span className="journal-stream-hide-xs">{tx("Vortag", "Prev")}</span>
          </button>

          <button
            type="button"
            className="btn btn-sm btn-primary"
            onClick={() => {
              if (todayEntry) {
                setActiveEntityId(todayEntry.entityId);
                setAutoFocusActive(false);
              }
              scrollToDay(todayKey, true);
            }}
            title={tx("Direkt zu Heute springen", "Jump straight to Today")}
          >
            {newestFirst ? <ArrowUp size={13} /> : <ArrowDown size={13} />}
            <span>{tx("Heute", "Today")}</span>
          </button>

          <button
            type="button"
            className="btn btn-sm"
            disabled={creatingDay !== null}
            onClick={() => {
              const activeDay =
                notes.find((n) => n.entityId === activeEntityId)?.dayKey ?? todayKey;
              const m = activeDay.match(/^(\d{4})-(\d{2})-(\d{2})$/);
              const base = m
                ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
                : new Date();
              const nextKey = toLocalDayKey(addDays(base, 1));
              handleOpenOrCreateDay(nextKey).catch(() => {});
            }}
            title={tx("Zum nächsten Tag springen (oder anlegen)", "Jump to next day (or create)")}
          >
            <span className="journal-stream-hide-xs">{tx("Nächster Tag", "Next")}</span>
            <ChevronRight size={13} />
          </button>

          <button
            type="button"
            className="btn btn-sm"
            disabled={creatingDay === tomorrowKey}
            onClick={() => handleOpenOrCreateDay(tomorrowKey).catch(() => {})}
            title={tx("Morgen-Journal direkt im Stream öffnen oder anlegen", "Open or create tomorrow's journal inline")}
          >
            <CalendarPlus size={13} />
            <span>{tx("Morgen", "Tomorrow")}</span>
          </button>

          <button
            type="button"
            className="btn btn-sm"
            onClick={() => setDatePickerOpen((v) => !v)}
            title={tx("Beliebiges Datum öffnen oder anlegen", "Open or create any date")}
          >
            <CalendarDays size={13} />
          </button>
        </div>

        <div className="journal-stream-bar-right">
          <button
            type="button"
            className="btn btn-sm"
            onClick={handleToggleOrder}
            title={tx("Reihenfolge wechseln (Chronologisch / Neueste oben)", "Toggle sort order (Chronological / Newest first)")}
          >
            <ArrowDownUp size={13} />
            <span className="journal-stream-hide-xs">
              {newestFirst ? tx("Neueste oben", "Newest first") : tx("Chronologisch", "Chronological")}
            </span>
          </button>

          {onSyncJournalNextcloud && (
            <button
              type="button"
              className="btn btn-sm"
              disabled={journalNextcloudSyncing}
              onClick={() => onSyncJournalNextcloud().catch(() => {})}
              title={tx("Journal @-Checkboxen mit Nextcloud-Kalender abgleichen", "Sync @-checkboxes with Nextcloud calendar")}
            >
              <RefreshCw size={13} className={journalNextcloudSyncing ? "spin" : undefined} />
              <span className="journal-stream-hide-xs">{tx("Kalender", "Calendar")}</span>
            </button>
          )}

          {onOpenTasksTab && (
            <button
              type="button"
              className="btn btn-sm"
              onClick={onOpenTasksTab}
              title={tx("Aufgaben & Tagesprotokoll öffnen", "Open tasks & daily log")}
            >
              <CheckSquare size={13} />
              <span>{tx("Aufgaben", "Tasks")}</span>
            </button>
          )}

          <button
            type="button"
            className="btn btn-sm"
            data-active={streamFindOpen}
            onClick={() => {
              if (streamFindOpen) {
                setStreamFindOpen(false);
                setStreamFindQuery("");
              } else {
                setStreamFindOpen(true);
                setStreamFindFocusTick((t) => t + 1);
              }
            }}
            title={tx("Im Journal suchen (Strg+F)", "Find in journal (Ctrl+F)")}
            aria-label={tx("Im Journal suchen", "Find in journal")}
          >
            <Search size={13} />
          </button>
        </div>
      </div>

      {streamFindOpen && (
        <div className="journal-stream-find-bar" role="search" aria-label={tx("Im Journal suchen", "Find in journal")}>
          <Search size={14} className="note-find-icon" />
          <input
            ref={streamFindInputRef}
            className="note-find-input"
            value={streamFindQuery}
            placeholder={tx("In den geladenen Journal-Tagen suchen…", "Find in loaded journal days…")}
            aria-label={tx("Suchbegriff im Journal", "Search term in journal")}
            onChange={(e) => {
              setStreamFindQuery(e.target.value);
              setStreamFindIdx(0);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && matchingDayKeys.length > 0) {
                e.preventDefault();
                const delta = e.shiftKey ? -1 : 1;
                const next = (streamFindIdx + delta + matchingDayKeys.length) % matchingDayKeys.length;
                setStreamFindIdx(next);
                scrollToDay(matchingDayKeys[next]);
              } else if (e.key === "Escape") {
                e.preventDefault();
                setStreamFindOpen(false);
                setStreamFindQuery("");
              }
            }}
          />
          <span
            className="note-find-count"
            data-empty={Boolean(streamFindQuery.trim() && matchingDayKeys.length === 0)}
          >
            {!streamFindQuery.trim()
              ? ""
              : matchingDayKeys.length === 0
                ? tx("0 Tage", "0 days")
                : `${(streamFindIdx % matchingDayKeys.length) + 1} / ${matchingDayKeys.length}`}
          </span>
          <button
            type="button"
            className="note-find-btn"
            disabled={matchingDayKeys.length === 0}
            onClick={() => {
              const next = (streamFindIdx - 1 + matchingDayKeys.length) % matchingDayKeys.length;
              setStreamFindIdx(next);
              scrollToDay(matchingDayKeys[next]);
            }}
            aria-label={tx("Vorheriger Treffer", "Previous match")}
          >
            <ChevronUp size={15} />
          </button>
          <button
            type="button"
            className="note-find-btn"
            disabled={matchingDayKeys.length === 0}
            onClick={() => {
              const next = (streamFindIdx + 1) % matchingDayKeys.length;
              setStreamFindIdx(next);
              scrollToDay(matchingDayKeys[next]);
            }}
            aria-label={tx("Nächster Treffer", "Next match")}
          >
            <ChevronDown size={15} />
          </button>
          <button
            type="button"
            className="note-find-btn"
            onClick={() => {
              setStreamFindOpen(false);
              setStreamFindQuery("");
            }}
            aria-label={tx("Suche schließen", "Close search")}
          >
            <X size={15} />
          </button>
        </div>
      )}
      </div>

      {datePickerOpen && (
        <form
          className="journal-stream-datepicker"
          onSubmit={(e) => {
            e.preventDefault();
            if (!dateDraft) return;
            setDatePickerOpen(false);
            handleOpenOrCreateDay(dateDraft).catch(() => {});
          }}
        >
          <input
            type="date"
            className="input"
            value={dateDraft}
            onChange={(e) => setDateDraft(e.target.value)}
            aria-label={tx("Datum wählen", "Pick date")}
          />
          <button type="submit" className="btn btn-sm btn-primary">
            {tx("Tag öffnen", "Open day")}
          </button>
          <button
            type="button"
            className="icon-btn"
            onClick={() => setDatePickerOpen(false)}
            aria-label={tx("Schließen", "Close")}
          >
            <X size={14} />
          </button>
        </form>
      )}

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

      {/* Optional compact links to existing Monthly Journals in this window */}
      {monthlyRefs.length > 0 && (
        <div className="journal-stream-monthly-refs">
          {monthlyRefs.map((m) => (
            <button
              key={m.entityId}
              type="button"
              className="journal-stream-monthly-chip"
              onClick={() => onSelectEntity(m.entityId)}
              title={tx("Monats-Journal öffnen", "Open monthly journal")}
            >
              <span>{m.icon}</span>
              <span>{m.title}</span>
              <ExternalLink size={11} />
            </button>
          ))}
        </div>
      )}

      {loading ? (
        <div className="empty-state">
          <Loader2 size={18} className="spin" /> {tx("Lade Tages-Journale…", "Loading daily journals…")}
        </div>
      ) : (
        <div className="journal-stream-list">
          {!newestFirst && loadOlderButton}

          {streamDays.map(({ dayKey, entry }) => {
            const isToday = dayKey === todayKey;
            const rel = relativeLabelFor(dayKey);
            const isActive = Boolean(entry && activeEntityId === entry.entityId);
            const isEmptyDoc = entry ? !hasMeaningfulNoteContent(entry.docJson) : true;

            return (
              <section
                key={dayKey}
                ref={(el) => {
                  if (el) {
                    daySectionRefs.current.set(dayKey, el);
                  } else {
                    daySectionRefs.current.delete(dayKey);
                  }
                }}
                className="journal-stream-day"
                data-today={isToday}
                data-active={isActive}
              >
                <header className="journal-stream-day-head">
                  <div className="journal-stream-day-title">
                    {rel && (
                      <span className="journal-stream-rel-badge" data-today={isToday}>
                        {rel}
                      </span>
                    )}
                    <h2 className="journal-stream-day-heading">
                      {formatStreamDate(dayKey, locale)}
                    </h2>
                  </div>

                  <div className="journal-stream-day-actions">
                    {entry && conflictIds.has(entry.entityId) && (
                      <button
                        type="button"
                        className="nav-item-conflict"
                        onClick={() => onSelectEntity(entry.entityId)}
                        title={tx("Offener Sync-Konflikt — anklicken zum Vergleichen & Auflösen", "Open sync conflict — click to compare & resolve")}
                      >
                        ⚡ {tx("Konflikt", "Conflict")}
                      </button>
                    )}

                    {entry && entry.attachmentCount > 0 && (
                      <button
                        type="button"
                        className="journal-note-att-badge"
                        onClick={() => onSelectEntity(entry.entityId)}
                        title={tx("Bilder & Anhänge öffnen", "Open media & attachments")}
                      >
                        <Paperclip size={11} />
                        {entry.attachmentCount}
                      </button>
                    )}

                    {entry && !isActive && (
                      <button
                        type="button"
                        className="icon-btn"
                        onClick={() => {
                          setActiveEntityId(entry.entityId);
                          setAutoFocusActive(true);
                        }}
                        title={tx("Diesen Tag bearbeiten", "Edit this day")}
                        aria-label={tx("Diesen Tag bearbeiten", "Edit this day")}
                      >
                        <Pencil size={13} />
                      </button>
                    )}

                    {entry && (
                      <button
                        type="button"
                        className="icon-btn"
                        onClick={() => {
                          Promise.resolve(
                            isActive ? flushActiveSaveRef.current?.() : undefined,
                          )
                            .catch(() => {})
                            .finally(() =>
                              setHistoryTarget({
                                entityId: entry.entityId,
                                title: entry.title,
                                icon: entry.icon,
                              }),
                            );
                        }}
                        title={tx("Änderungshistorie & frühere Versionen dieses Tages", "Revision history & previous versions of this day")}
                        aria-label={tx("Änderungshistorie", "Revision history")}
                      >
                        <History size={13} />
                      </button>
                    )}

                    {entry && (
                      <button
                        type="button"
                        className="icon-btn"
                        onClick={() => onSelectEntity(entry.entityId)}
                        title={tx("Vollansicht öffnen (Bilder, Eigenschaften, Backlinks)", "Open full view (media, properties, backlinks)")}
                        aria-label={tx("Vollansicht öffnen", "Open full view")}
                      >
                        <ExternalLink size={13} />
                      </button>
                    )}
                  </div>
                </header>

                <div className="journal-stream-day-body">
                  {entry && isActive ? (
                    <>
                      <JournalPhotosStrip
                        dayKey={dayKey}
                        entityId={entry.entityId}
                        onAddAttachment={onAddAttachment}
                        onInsertInlineImage={(meta, caption) => {
                          insertActiveImageRef.current?.(meta, caption);
                        }}
                      />
                      <RichEditor
                        key={entry.entityId}
                        entityId={entry.entityId}
                        initialDoc={entry.docJson}
                        allEntities={allEntities}
                        allTypes={allTypes}
                        allPredicates={allPredicates}
                        contextDayKey={dayKey}
                        autoFocus={autoFocusActive}
                        className="journal-stream-editor"
                        onSaveDoc={(doc) => handleSaveDayDoc(entry.entityId, doc)}
                        onMoveBlocksToJournalDay={
                          onMoveBlocksToJournalDay ? handleMoveDayBlocksToJournalDay : undefined
                        }
                        onEmbeddedObjectMutated={onWorkspaceMutated}
                        onEmbeddedObjectRelocated={onEmbeddedObjectRelocated}
                        insertImageRef={insertActiveImageRef}
                        flushSaveRef={flushActiveSaveRef}
                        externalDocOverride={docOverrides[entry.entityId] ?? null}
                        onOpenHistory={() => {
                          Promise.resolve(flushActiveSaveRef.current?.())
                            .catch(() => {})
                            .finally(() =>
                              setHistoryTarget({
                                entityId: entry.entityId,
                                title: entry.title,
                                icon: entry.icon,
                              }),
                            );
                        }}
                        onSelectEntity={onSelectEntity}
                        onQuickCreateEntity={onQuickCreateEntity}
                        onUploadInlineImage={(file, dataBase64) =>
                          onAddAttachment({
                            entityId: entry.entityId,
                            filename: file.name,
                            mimeType: file.type || "image/png",
                            dataBase64,
                          })
                        }
                      />
                    </>
                  ) : entry ? (
                    <div
                      className="journal-stream-readonly"
                      role="button"
                      tabIndex={0}
                      onClick={(e) => {
                        if ((e.target as HTMLElement).closest("a, button")) return;
                        setActiveEntityId(entry.entityId);
                        setAutoFocusActive(true);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          setActiveEntityId(entry.entityId);
                          setAutoFocusActive(true);
                        }
                      }}
                    >
                      {isEmptyDoc ? (
                        <div className="journal-stream-empty-hint">
                          {tx("Tippen zum Schreiben…", "Tap to write…")}
                        </div>
                      ) : (
                        <ReadOnlyDocView
                          docJson={entry.docJson}
                          onSelectEntity={onSelectEntity}
                        />
                      )}
                    </div>
                  ) : (
                    <button
                      type="button"
                      className="journal-stream-create-slot"
                      disabled={creatingDay === dayKey}
                      onClick={() => handleOpenOrCreateDay(dayKey).catch(() => {})}
                    >
                      {creatingDay === dayKey ? (
                        <>
                          <Loader2 size={15} className="spin" />
                          <span>{tx("Lege Tages-Journal an…", "Creating daily journal…")}</span>
                        </>
                      ) : (
                        <span>
                          {tx(
                            "Tippe hier, um das heutige Journal zu starten…",
                            "Tap here to start today's journal…",
                          )}
                        </span>
                      )}
                    </button>
                  )}
                </div>
              </section>
            );
          })}

          {newestFirst && loadOlderButton}
        </div>
      )}

      {historyTarget && (
        <NoteHistoryDialog
          open={Boolean(historyTarget)}
          entityId={historyTarget.entityId}
          entityTitle={historyTarget.title}
          entityIcon={historyTarget.icon}
          onClose={() => setHistoryTarget(null)}
          onSelectEntity={onSelectEntity}
          onRestored={(restored) => {
            localSavedDocsRef.current.set(restored.id, {
              docJson: restored.docJson,
              savedAt: Date.now(),
            });
            setNotes((prev) =>
              prev.map((n) =>
                n.entityId === restored.id ? { ...n, docJson: restored.docJson } : n,
              ),
            );
            setDocOverrides((prev) => ({
              ...prev,
              [restored.id]: { tick: Date.now(), docJson: restored.docJson },
            }));
            onRevisionRestored?.(restored).catch(() => {});
          }}
        />
      )}
    </div>
  );
}
