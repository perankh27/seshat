import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeftRight, Maximize2, X } from "lucide-react";
import { listen } from "@tauri-apps/api/event";
import {
  api,
  clearWebToken,
  connectWebLiveSocket,
  getWebToken,
  isTauriRuntime,
  WebAuthError,
} from "./api";
import { useI18n } from "./i18n";
import { AboutDialog } from "./components/AboutDialog";
import { AssistantDrawer } from "./components/AssistantDrawer";
import { RemoteConsoleDialog } from "./components/RemoteConsoleDialog";
import { CarddavSyncDialog } from "./components/CarddavSyncDialog";
import { DailyTimeline } from "./components/DailyTimeline";
import { EmailImportDialog } from "./components/EmailImportDialog";
import { EntityView } from "./components/EntityView";
import { appendBlocksToDocJson } from "./components/editorBlockMove";
import { ExportDialog } from "./components/ExportDialog";
import { HelpDialog } from "./components/HelpDialog";
import { HistoryDialog, type VisitHistoryEntry } from "./components/HistoryDialog";
import { ImportAnytypeDialog } from "./components/ImportAnytypeDialog";
import { ImportBankDialog } from "./components/ImportBankDialog";
import { ImportObsidianDialog } from "./components/ImportObsidianDialog";
import { ImportWhatsappDialog } from "./components/ImportWhatsappDialog";
import { JournalStreamView } from "./components/JournalStreamView";
import { MenuBar } from "./components/MenuBar";
import { MobileNav } from "./components/MobileNav";
import { NewEntityDialog, type InitialFactDraft } from "./components/NewEntityDialog";
import { OfflineStatusBar } from "./components/OfflineStatusBar";
import { PredicatesView } from "./components/PredicatesView";
import { QuickCaptureDialog } from "./components/QuickCaptureDialog";
import { QuickSwitchOverlay, resolveMruItems } from "./components/QuickSwitchOverlay";
import { RecentModifiedView } from "./components/RecentModifiedView";
import { SearchableSelect, type SearchableOption } from "./components/SearchableSelect";
import { SearchDialog } from "./components/SearchDialog";
import { SettingsDialog, type SettingsTab } from "./components/SettingsDialog";
import { ShortcutsDialog } from "./components/ShortcutsDialog";
import { Sidebar, type ActiveNav } from "./components/Sidebar";
import { SyncDialog } from "./components/SyncDialog";
import { getTabId, TabBar, type WorkspaceTab } from "./components/TabBar";
import { TrashDialog } from "./components/TrashDialog";
import { TypesView } from "./components/TypesView";
import {
  loadUpdatePrefs,
  saveUpdatePrefs,
  UpdateDialog,
  type UpdatePrefs,
} from "./components/UpdateDialog";
import { WebLoginScreen } from "./components/WebLoginScreen";
import { toLocalDayKey } from "./utils/format";
import { saveCachedWorkspaceModel } from "./utils/workspaceModel";
import { saveCachedSavedViews } from "./utils/savedViews";
import { checkAndFireDailyReminders } from "./utils/reminders";
import {
  EDITOR_SHORTCUT_ACTION_IDS,
  loadShortcutMap,
  matchesShortcut,
  saveShortcutMap,
  type ShortcutMap,
} from "./utils/shortcuts";
import {
  applyPwaUpdate,
  checkForPwaUpdate,
  cleanupRefreshQueryParam,
} from "./utils/pwaUpdate";
import type {
  AddAttachmentInput,
  AppUpdateInfo,
  SyncRunResult,
  AssistantStatus,
  CreateEntityInput,
  CreatePredicateInput,
  Entity,
  EntityDetail,
  EntityKind,
  PredicateDef,
  RecordFactInput,
  SyncStatus,
  UpdateProgressEvent,
  TimelineEntry,
  TimelineFilter,
  UpdateFactInput,
  UpdatePredicateInput,
  WorkspaceOverview,
} from "./types";

const OPEN_TABS_KEY = "seshat_open_tabs";
const NAV_HISTORY_KEY = "seshat_nav_history";
const FAVORITES_KEY = "seshat_favorites";
const SPLIT_NAV_KEY = "seshat_split_nav";
const SPLIT_RATIO_KEY = "seshat_split_ratio";
const MAX_OPEN_TABS = 20;

function loadSavedSplitNav(): ActiveNav | null {
  try {
    const raw = localStorage.getItem(SPLIT_NAV_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return isValidNav(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function loadSavedSplitRatio(): number {
  try {
    const raw = Number(localStorage.getItem(SPLIT_RATIO_KEY));
    if (Number.isFinite(raw) && raw >= 0.25 && raw <= 0.75) return raw;
  } catch {
    // ignore
  }
  return 0.5;
}
const MAX_RECENT_VISITS = 50;
const MAX_NAV_STACK = 100;

function isValidNav(nav: unknown): nav is ActiveNav {
  if (!nav || typeof nav !== "object") return false;
  const v = (nav as { view?: unknown }).view;
  if (v === "entity") return typeof (nav as { entityId?: unknown }).entityId === "string";
  return v === "journal" || v === "recent" || v === "timeline" || v === "types" || v === "predicates";
}

function loadSavedHistory(): VisitHistoryEntry[] {
  try {
    const raw = localStorage.getItem(NAV_HISTORY_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: VisitHistoryEntry[] = [];
    const seen = new Set<string>();
    for (const item of parsed) {
      if (!item || typeof item !== "object" || !isValidNav(item.nav)) continue;
      const id = getTabId(item.nav);
      if (seen.has(id)) continue;
      seen.add(id);
      out.push({
        id,
        nav: item.nav,
        visitedAt: typeof item.visitedAt === "number" ? item.visitedAt : Date.now(),
      });
    }
    return out.slice(0, MAX_RECENT_VISITS);
  } catch {
    return [];
  }
}

function loadSavedFavorites(): string[] {
  try {
    const raw = localStorage.getItem(FAVORITES_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return Array.from(new Set(parsed.filter((x): x is string => typeof x === "string")));
  } catch {
    return [];
  }
}

function loadSavedTabs(): WorkspaceTab[] {
  try {
    const raw = localStorage.getItem(OPEN_TABS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const valid: WorkspaceTab[] = [];
    const seen = new Set<string>();
    for (const item of parsed) {
      if (!item || typeof item !== "object" || !item.nav) continue;
      const nav = item.nav as ActiveNav;
      if (
        nav.view !== "journal" &&
        nav.view !== "entity" &&
        nav.view !== "recent" &&
        nav.view !== "timeline" &&
        nav.view !== "types" &&
        nav.view !== "predicates"
      ) {
        continue;
      }
      if (nav.view === "entity" && typeof nav.entityId !== "string") continue;
      const id = getTabId(nav);
      if (seen.has(id)) continue;
      seen.add(id);
      valid.push({ id, nav });
    }
    return valid.slice(0, MAX_OPEN_TABS);
  } catch {
    return [];
  }
}

function getIsoWeekNumber(date: Date): number {
  const d = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
  const dayNum = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  return Math.ceil(((d.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
}

async function autoFillJournalProperties(
  entityId: string,
  dayKey: string,
  journalTypeId: string | null,
  predicates: PredicateDef[],
  entities: { id: string; title: string }[],
  existingFilledPredIds: Set<string>,
): Promise<number> {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dayKey.trim());
  if (!m) return 0;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const noonLocal = new Date(year, month - 1, day, 12, 0, 0);
  const monthName = new Intl.DateTimeFormat("de-DE", { month: "long" }).format(noonLocal);
  const weekdayName = new Intl.DateTimeFormat("de-DE", { weekday: "long" }).format(noonLocal);
  const isoWeek = getIsoWeekNumber(noonLocal);
  const isToday = dayKey === toLocalDayKey(new Date());
  const observedAt = isToday ? undefined : noonLocal.toISOString();

  let filledCount = 0;
  for (const pred of predicates) {
    if (existingFilledPredIds.has(pred.id)) continue;
    const isJournalDefault = Boolean(
      journalTypeId &&
        (pred.defaultForTypeIds.includes(journalTypeId) || pred.defaultForTypeId === journalTypeId),
    );
    const titleKey = pred.title.trim().toLowerCase();
    const slugKey = pred.slug.trim().toLowerCase();

    let payload: Partial<RecordFactInput> | null = null;

    if (titleKey === "jahr" || titleKey === "year" || slugKey === "jahr" || slugKey === "year") {
      if (pred.valueType === "number") payload = { valueNumber: year };
      else if (pred.valueType === "text") payload = { valueText: String(year) };
      else if (pred.valueType === "date") payload = { valueText: `${year}-01-01` };
      else if (pred.valueType === "entity_ref") {
        const yearEntity = entities.find((e) => e.title.trim() === String(year));
        if (yearEntity) payload = { valueEntityId: yearEntity.id };
      }
    } else if (
      isJournalDefault &&
      (titleKey === "monat" || titleKey === "month" || slugKey === "monat" || slugKey === "month")
    ) {
      if (pred.valueType === "number") payload = { valueNumber: month };
      else if (pred.valueType === "text") payload = { valueText: monthName };
    } else if (
      isJournalDefault &&
      (titleKey === "datum" || titleKey === "date" || slugKey === "datum" || slugKey === "date")
    ) {
      if (pred.valueType === "date" || pred.valueType === "text") payload = { valueText: dayKey };
    } else if (
      isJournalDefault &&
      (titleKey === "wochentag" ||
        titleKey === "weekday" ||
        slugKey === "wochentag" ||
        slugKey === "weekday")
    ) {
      if (pred.valueType === "text") payload = { valueText: weekdayName };
    } else if (
      isJournalDefault &&
      (titleKey === "kalenderwoche" ||
        titleKey === "kw" ||
        slugKey === "kalenderwoche" ||
        slugKey === "kw")
    ) {
      if (pred.valueType === "number") payload = { valueNumber: isoWeek };
      else if (pred.valueType === "text") payload = { valueText: `KW ${isoWeek}` };
    }

    if (payload) {
      try {
        await api.recordFact({
          subjectId: entityId,
          predicateId: pred.id,
          observedAt,
          ...payload,
        });
        filledCount += 1;
      } catch {
        // Ignore individual auto-fill errors
      }
    }
  }
  return filledCount;
}

export function App() {
  const { tx } = useI18n();
  const isDesktop = isTauriRuntime();
  const [webAuthed, setWebAuthed] = useState<boolean>(() => isDesktop || Boolean(getWebToken()));
  const [webAuthError, setWebAuthError] = useState<string | null>(null);

  const [overview, setOverview] = useState<WorkspaceOverview | null>(null);
  const [openTabs, setOpenTabs] = useState<WorkspaceTab[]>(loadSavedTabs);
  const [nav, setNav] = useState<ActiveNav>(() => {
    try {
      const entityParam = new URLSearchParams(window.location.search).get("entity")?.trim();
      if (entityParam) {
        return { view: "entity", entityId: entityParam };
      }
    } catch {
      // ignore URL errors
    }
    if (typeof window !== "undefined" && window.innerWidth <= 820) {
      return { view: "journal" };
    }
    const saved = loadSavedTabs();
    return saved[0]?.nav ?? { view: "journal" };
  });
  const [navStack, setNavStack] = useState<{ entries: ActiveNav[]; index: number }>(() => {
    const initial: ActiveNav =
      typeof window !== "undefined" && window.innerWidth <= 820
        ? { view: "journal" }
        : loadSavedTabs()[0]?.nav ?? { view: "journal" };
    return { entries: [initial], index: 0 };
  });
  const autoOpenTodayOnStartupRef = useRef<boolean>(
    (() => {
      try {
        if (new URLSearchParams(window.location.search).get("entity")?.trim()) {
          return false;
        }
      } catch {
        // ignore
      }
      if (typeof window !== "undefined" && window.innerWidth <= 820) {
        return true;
      }
      return loadSavedTabs().length === 0;
    })(),
  );
  const [recentVisits, setRecentVisits] = useState<VisitHistoryEntry[]>(loadSavedHistory);
  const [favoriteIds, setFavoriteIds] = useState<string[]>(loadSavedFavorites);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [entityDetail, setEntityDetail] = useState<EntityDetail | null>(null);
  const [splitNav, setSplitNav] = useState<ActiveNav | null>(loadSavedSplitNav);
  const [splitRatio, setSplitRatio] = useState<number>(loadSavedSplitRatio);
  const [splitEntityDetail, setSplitEntityDetail] = useState<EntityDetail | null>(null);
  const splitContainerRef = useRef<HTMLDivElement | null>(null);
  const splitNavRef = useRef<ActiveNav | null>(splitNav);
  splitNavRef.current = splitNav;
  const splitReqIdRef = useRef(0);
  const [timeline, setTimeline] = useState<TimelineEntry[]>([]);
  const [timelineFilter, setTimelineFilter] = useState<TimelineFilter>({ limit: 150 });
  const [quickOpen, setQuickOpen] = useState(false);
  const [quickPrefill, setQuickPrefill] = useState("");
  const [shareStatus, setShareStatus] = useState<{
    message: string;
    isError?: boolean;
    entityId?: string;
  } | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [trashOpen, setTrashOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [importObsidianOpen, setImportObsidianOpen] = useState(false);
  const [importBankOpen, setImportBankOpen] = useState(false);
  const [importWhatsappOpen, setImportWhatsappOpen] = useState(false);
  const [importEmailOpen, setImportEmailOpen] = useState(false);
  const [carddavSyncOpen, setCarddavSyncOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [shortcuts, setShortcuts] = useState<ShortcutMap>(loadShortcutMap);
  const [aboutOpen, setAboutOpen] = useState(false);
  const [updateOpen, setUpdateOpen] = useState(false);
  const [updateInfo, setUpdateInfo] = useState<AppUpdateInfo | null>(null);
  const [updateChecking, setUpdateChecking] = useState(false);
  const [updateError, setUpdateError] = useState<string | null>(null);
  const [updateInstalling, setUpdateInstalling] = useState(false);
  const [updateProgress, setUpdateProgress] = useState<UpdateProgressEvent | null>(null);
  const [updatePrefs, setUpdatePrefs] = useState<UpdatePrefs>(loadUpdatePrefs);
  const [updateBannerDismissed, setUpdateBannerDismissed] = useState(false);
  const startupUpdateCheckedRef = useRef(false);

  const handleChangeUpdatePrefs = useCallback((next: UpdatePrefs) => {
    setUpdatePrefs(next);
    saveUpdatePrefs(next);
  }, []);

  const handleInstallAppUpdate = useCallback(async () => {
    if (updateInstalling) return;
    setUpdateInstalling(true);
    setUpdateError(null);
    setUpdateProgress({ phase: "checking", downloaded: 0, total: null });
    setUpdateOpen(true);
    try {
      await api.installAppUpdate();
    } catch (err) {
      setUpdateError(err instanceof Error ? err.message : String(err));
      setUpdateInstalling(false);
      setUpdateProgress(null);
    }
  }, [updateInstalling]);

  const runAppUpdateCheck = useCallback(
    async (opts?: { silent?: boolean; allowAutoInstall?: boolean }) => {
      const silent = opts?.silent ?? false;
      setUpdateChecking(true);
      if (!silent) {
        setUpdateError(null);
      }
      try {
        const info = await api.checkAppUpdate();
        setUpdateInfo(info);
        if (!silent) {
          setUpdateError(null);
        }
        const prefsNow = loadUpdatePrefs();
        const isSkipped =
          Boolean(info.latestVersion) && prefsNow.skippedVersion === info.latestVersion;
        if (info.updateAvailable && !isSkipped) {
          setUpdateBannerDismissed(false);
          if (
            opts?.allowAutoInstall &&
            isDesktop &&
            prefsNow.autoInstallOnStart &&
            info.canAutoInstall
          ) {
            setUpdateInstalling(true);
            setUpdateProgress({ phase: "checking", downloaded: 0, total: null });
            setUpdateOpen(true);
            try {
              await api.installAppUpdate();
            } catch (installErr) {
              setUpdateError(
                installErr instanceof Error ? installErr.message : String(installErr),
              );
              setUpdateInstalling(false);
              setUpdateProgress(null);
            }
          }
        }
      } catch (err) {
        if (!silent) {
          setUpdateError(err instanceof Error ? err.message : String(err));
        }
      } finally {
        setUpdateChecking(false);
      }
    },
    [isDesktop],
  );

  const handleManualCheckUpdates = useCallback(() => {
    setUpdateOpen(true);
    runAppUpdateCheck({ silent: false, allowAutoInstall: false }).catch(() => {});
  }, [runAppUpdateCheck]);

  useEffect(() => {
    if (!isDesktop) return;
    let unlisten: (() => void) | null = null;
    listen<UpdateProgressEvent>("seshat://update-progress", (event) => {
      setUpdateProgress(event.payload);
    })
      .then((fn) => {
        unlisten = fn;
      })
      .catch(() => {});
    return () => {
      unlisten?.();
    };
  }, [isDesktop]);

  useEffect(() => {
    if (startupUpdateCheckedRef.current) return;
    if (!webAuthed) return;
    startupUpdateCheckedRef.current = true;
    const prefsNow = loadUpdatePrefs();
    if (!prefsNow.autoCheckOnStart) return;
    const timer = window.setTimeout(() => {
      runAppUpdateCheck({ silent: true, allowAutoInstall: true }).catch(() => {});
    }, 2500);
    return () => window.clearTimeout(timer);
  }, [webAuthed, runAppUpdateCheck]);

  const activeAppUpdateVersion =
    updateInfo?.updateAvailable &&
    updateInfo.latestVersion &&
    updateInfo.latestVersion !== updatePrefs.skippedVersion
      ? updateInfo.latestVersion
      : null;

  const handleUpdateShortcuts = useCallback((next: ShortcutMap) => {
    setShortcuts(next);
    saveShortcutMap(next);
  }, []);
  const [findInNoteTick, setFindInNoteTick] = useState(0);
  const [splitFindInNoteTick, setSplitFindInNoteTick] = useState(0);
  const activeSplitPaneRef = useRef<"left" | "right">("left");
  const [activeSplitPane, setActiveSplitPane] = useState<"left" | "right">("left");
  const setFocusedSplitPane = useCallback((pane: "left" | "right") => {
    activeSplitPaneRef.current = pane;
    setActiveSplitPane((prev) => (prev === pane ? prev : pane));
  }, []);
  const [pwaUpdateVersion, setPwaUpdateVersion] = useState<string | null>(null);
  const [pwaBannerDismissed, setPwaBannerDismissed] = useState(false);
  const [pwaChecking, setPwaChecking] = useState(false);
  const [pwaUpdating, setPwaUpdating] = useState(false);
  const [pwaCheckMessage, setPwaCheckMessage] = useState<string | null>(null);
  const [pwaUpdateError, setPwaUpdateError] = useState<string | null>(null);
  const inlineCommitCallbackRef = useRef<((chip: string) => void) | null>(null);
  const [newDialogKind, setNewDialogKind] = useState<EntityKind | null>(null);
  const [newDialogTypeIds, setNewDialogTypeIds] = useState<string[]>([]);
  const [newDialogInitialTitle, setNewDialogInitialTitle] = useState("");
  const [newDialogPrioritizedTypeIds, setNewDialogPrioritizedTypeIds] = useState<string[]>([]);
  const [newDialogSubmitLabel, setNewDialogSubmitLabel] = useState<string | undefined>(undefined);
  const [newDialogInitialDate, setNewDialogInitialDate] = useState<string | undefined>(undefined);
  const [newDialogInitialPropValues, setNewDialogInitialPropValues] = useState<
    Record<string, string> | undefined
  >(undefined);
  const [newDialogStayOnCurrent, setNewDialogStayOnCurrent] = useState(false);
  const [newDialogCompactComm, setNewDialogCompactComm] = useState(false);
  const pendingQuickCreateResolveRef = useRef<((entity: Entity | null) => void) | null>(null);
  const [syncOpen, setSyncOpen] = useState(false);
  const [syncStatus, setSyncStatus] = useState<SyncStatus | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [assistantStatus, setAssistantStatus] = useState<AssistantStatus | null>(null);
  const anyAssistantConfigured = Boolean(
    assistantStatus?.configured || assistantStatus?.sensitiveConfigured,
  );
  const [assistantOpen, setAssistantOpen] = useState(false);
  const [remoteOpen, setRemoteOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsInitialTab, setSettingsInitialTab] = useState<SettingsTab | undefined>(undefined);
  const [quickSwitchOpen, setQuickSwitchOpen] = useState(false);
  const [quickSwitchIdx, setQuickSwitchIdx] = useState(1);
  const quickSwitchOpenRef = useRef(false);
  quickSwitchOpenRef.current = quickSwitchOpen;
  const quickSwitchIdxRef = useRef(1);
  quickSwitchIdxRef.current = quickSwitchIdx;
  const quickSwitchHoldAltRef = useRef(false);
  const [journalNextcloudSyncing, setJournalNextcloudSyncing] = useState(false);
  const [journalNextcloudFeedback, setJournalNextcloudFeedback] = useState<{
    ok: boolean;
    text: string;
  } | null>(null);
  const [dailyRefreshTick, setDailyRefreshTick] = useState(0);
  const [journalJumpTodayTick, setJournalJumpTodayTick] = useState(0);
  const [timelineInitialMode, setTimelineInitialMode] = useState<"facts" | "tasks" | undefined>(undefined);
  const [timelineInitialModeTick, setTimelineInitialModeTick] = useState(0);
  const autoSyncTimerRef = useRef<number | null>(null);
  const navRef = useRef<ActiveNav>(nav);
  navRef.current = nav;
  const timelineFilterRef = useRef<TimelineFilter>(timelineFilter);
  timelineFilterRef.current = timelineFilter;
  const workspaceReqIdRef = useRef(0);
  const viewReqIdRef = useRef(0);
  const handleTriggerSyncRef = useRef<() => Promise<unknown>>(async () => undefined);

  const handlePossibleAuthError = useCallback((err: unknown) => {
    if (err instanceof WebAuthError) {
      clearWebToken();
      setWebAuthError(err.message);
      setWebAuthed(false);
      return true;
    }
    return false;
  }, []);

  const loadSyncStatus = useCallback(async () => {
    try {
      const st = await api.getSyncStatus();
      setSyncStatus(st);
    } catch {
      // ignore
    }
    try {
      const ast = await api.getAssistantStatus();
      setAssistantStatus(ast);
    } catch {
      // ignore
    }
  }, []);

  const openInTab = useCallback(
    (nextNav: ActiveNav, opts?: { recordInStack?: boolean }) => {
      const recordInStack = opts?.recordInStack ?? true;
      const id = getTabId(nextNav);
      setOpenTabs((prev) => {
        const idx = prev.findIndex((t) => t.id === id);
        if (idx >= 0) {
          const updated = prev.slice();
          updated[idx] = { id, nav: nextNav };
          return updated;
        }
        const next = [...prev, { id, nav: nextNav }];
        if (next.length > MAX_OPEN_TABS) {
          next.shift();
        }
        return next;
      });
      navRef.current = nextNav;
      setNav(nextNav);
      setRecentVisits((prev) => {
        const filtered = prev.filter((item) => item.id !== id);
        return [{ id, nav: nextNav, visitedAt: Date.now() }, ...filtered].slice(
          0,
          MAX_RECENT_VISITS,
        );
      });
      if (recordInStack) {
        setNavStack((prev) => {
          const cur = prev.entries[prev.index];
          if (cur && getTabId(cur) === id) {
            const copy = prev.entries.slice();
            copy[prev.index] = nextNav;
            return { entries: copy, index: prev.index };
          }
          const truncated = prev.entries.slice(0, prev.index + 1);
          const nextEntries = [...truncated, nextNav].slice(-MAX_NAV_STACK);
          return { entries: nextEntries, index: nextEntries.length - 1 };
        });
      }
    },
    [],
  );

  const canGoBack = navStack.index > 0;
  const canGoForward = navStack.index < navStack.entries.length - 1;

  const handleGoBack = useCallback(() => {
    if (navStack.index <= 0) return;
    const nextIdx = navStack.index - 1;
    const target = navStack.entries[nextIdx];
    if (!target) return;
    setNavStack((prev) => ({ ...prev, index: nextIdx }));
    openInTab(target, { recordInStack: false });
  }, [navStack, openInTab]);

  const handleGoForward = useCallback(() => {
    if (navStack.index >= navStack.entries.length - 1) return;
    const nextIdx = navStack.index + 1;
    const target = navStack.entries[nextIdx];
    if (!target) return;
    setNavStack((prev) => ({ ...prev, index: nextIdx }));
    openInTab(target, { recordInStack: false });
  }, [navStack, openInTab]);

  const mruItems = useMemo(
    () =>
      resolveMruItems({
        recentVisits,
        openTabs,
        currentNav: nav,
        entities: overview?.entities ?? [],
        archivedEntities: overview?.archivedEntities ?? [],
        types: overview?.types ?? [],
        archivedTypes: overview?.archivedTypes ?? [],
        tx,
        limit: 5,
      }),
    [recentVisits, openTabs, nav, overview, tx],
  );
  const mruItemsRef = useRef(mruItems);
  mruItemsRef.current = mruItems;
  const previousMruItem = mruItems.length > 1 ? mruItems[1] : null;

  const handleQuickSwitchPrevious = useCallback(() => {
    const items = mruItemsRef.current;
    if (items.length > 1) {
      openInTab(items[1].nav);
    }
  }, [openInTab]);

  const handleOpenQuickSwitch = useCallback(() => {
    const items = mruItemsRef.current;
    quickSwitchHoldAltRef.current = false;
    setQuickSwitchIdx(items.length > 1 ? 1 : 0);
    setQuickSwitchOpen(true);
  }, []);

  // Alt+Q MRU quick-switcher (works like OS Alt+Tab: quick tap = ping-pong last 2 pages,
  // hold Alt + tap Q = cycle through last 5 pages and release Alt to jump).
  useEffect(() => {
    if (!webAuthed || shortcutsOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.altKey && !e.ctrlKey && !e.metaKey && e.key.toLowerCase() === "q") {
        const items = mruItemsRef.current;
        if (items.length <= 1) return;
        e.preventDefault();
        e.stopPropagation();
        if (!quickSwitchOpenRef.current) {
          quickSwitchHoldAltRef.current = true;
          const nextIdx = e.shiftKey ? items.length - 1 : 1;
          quickSwitchIdxRef.current = nextIdx;
          setQuickSwitchIdx(nextIdx);
          setQuickSwitchOpen(true);
        } else {
          const step = e.shiftKey ? -1 : 1;
          const nextIdx = (quickSwitchIdxRef.current + step + items.length) % items.length;
          quickSwitchIdxRef.current = nextIdx;
          setQuickSwitchIdx(nextIdx);
        }
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === "Alt" && quickSwitchOpenRef.current && quickSwitchHoldAltRef.current) {
        quickSwitchHoldAltRef.current = false;
        const items = mruItemsRef.current;
        const chosen = items[Math.min(quickSwitchIdxRef.current, Math.max(0, items.length - 1))];
        setQuickSwitchOpen(false);
        if (chosen && !chosen.isCurrent) {
          openInTab(chosen.nav);
        }
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keyup", onKeyUp, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keyup", onKeyUp, true);
    };
  }, [webAuthed, shortcutsOpen, openInTab]);

  const toggleFavorite = useCallback((entityId: string) => {
    setFavoriteIds((prev) =>
      prev.includes(entityId) ? prev.filter((id) => id !== entityId) : [entityId, ...prev],
    );
  }, []);

  const closeTab = useCallback(
    (tabId: string) => {
      setOpenTabs((prev) => {
        const idx = prev.findIndex((t) => t.id === tabId);
        if (idx < 0) return prev;
        const remaining = prev.filter((t) => t.id !== tabId);
        if (getTabId(nav) === tabId) {
          const fallback =
            remaining[Math.max(0, idx - 1)]?.nav ??
            remaining[0]?.nav ?? { view: "timeline" as const };
          setNav(fallback);
          if (remaining.length === 0) {
            return [{ id: getTabId(fallback), nav: fallback }];
          }
        }
        return remaining;
      });
    },
    [nav],
  );

  const closeOtherTabs = useCallback(
    (keepTabId: string) => {
      setOpenTabs((prev) => {
        const kept = prev.find((t) => t.id === keepTabId);
        return kept ? [kept] : [{ id: getTabId(nav), nav }];
      });
    },
    [nav],
  );

  // Persist open tabs, recent visits, and favorites
  useEffect(() => {
    const curId = getTabId(nav);
    setOpenTabs((prev) => {
      if (prev.some((t) => t.id === curId)) return prev;
      return [...prev, { id: curId, nav }].slice(-MAX_OPEN_TABS);
    });
  }, [nav]);

  useEffect(() => {
    try {
      localStorage.setItem(OPEN_TABS_KEY, JSON.stringify(openTabs));
    } catch {
      // ignore storage errors
    }
  }, [openTabs]);

  useEffect(() => {
    try {
      localStorage.setItem(NAV_HISTORY_KEY, JSON.stringify(recentVisits));
    } catch {
      // ignore storage errors
    }
  }, [recentVisits]);

  useEffect(() => {
    try {
      localStorage.setItem(FAVORITES_KEY, JSON.stringify(favoriteIds));
    } catch {
      // ignore storage errors
    }
  }, [favoriteIds]);

  useEffect(() => {
    try {
      if (splitNav) {
        localStorage.setItem(SPLIT_NAV_KEY, JSON.stringify(splitNav));
      } else {
        localStorage.removeItem(SPLIT_NAV_KEY);
      }
    } catch {
      // ignore storage errors
    }
  }, [splitNav]);

  useEffect(() => {
    try {
      localStorage.setItem(SPLIT_RATIO_KEY, String(splitRatio));
    } catch {
      // ignore storage errors
    }
  }, [splitRatio]);

  const loadWorkspace = useCallback(
    async (selectFirstIfUnset = false) => {
      const reqId = ++workspaceReqIdRef.current;
      try {
        const ov = await api.getWorkspaceOverview();
        if (reqId !== workspaceReqIdRef.current) return;
        setOverview(ov);
        const validEntityIds = new Set([
          ...ov.entities.map((e) => e.id),
          ...ov.archivedEntities.map((e) => e.id),
        ]);
        const validTypeIds = new Set([
          ...ov.types.map((t) => t.id),
          ...(ov.archivedTypes ?? []).map((t) => t.id),
        ]);
        const isNavTargetValid = (target: ActiveNav) => {
          if (target.view === "entity") return validEntityIds.has(target.entityId);
          if (target.view === "types" && target.typeId) return validTypeIds.has(target.typeId);
          return true;
        };
        setOpenTabs((prev) => prev.filter((t) => isNavTargetValid(t.nav)));
        setRecentVisits((prev) => prev.filter((v) => isNavTargetValid(v.nav)));
        setFavoriteIds((prev) => prev.filter((id) => validEntityIds.has(id)));
        setSplitNav((prev) => (prev && !isNavTargetValid(prev) ? null : prev));
        if (ov.entities.length > 0) {
          setNav((current) => {
            const existsInActiveOrArchived =
              current.view === "entity" && validEntityIds.has(current.entityId);
            const shouldAutoSelect =
              (selectFirstIfUnset && current.view === "timeline" && loadSavedTabs().length === 0) ||
              (current.view === "entity" && !existsInActiveOrArchived);
            if (!shouldAutoSelect) return current;
            const initial = ov.entities.find((e) => e.title === "Luna") ?? ov.entities[0];
            const next: ActiveNav = { view: "entity", entityId: initial.id };
            navRef.current = next;
            setNavStack({ entries: [next], index: 0 });
            return next;
          });
        }
      } catch (err) {
        handlePossibleAuthError(err);
      }
    },
    [handlePossibleAuthError],
  );

  const refreshActiveView = useCallback(
    async (currentNav: ActiveNav, currentFilter: TimelineFilter) => {
      const reqId = ++viewReqIdRef.current;
      try {
        if (currentNav.view === "entity") {
          const detail = await api.getEntityDetail(currentNav.entityId);
          if (
            reqId !== viewReqIdRef.current ||
            navRef.current.view !== "entity" ||
            navRef.current.entityId !== currentNav.entityId
          ) {
            return;
          }
          setEntityDetail(detail);
        } else if (currentNav.view === "timeline") {
          const entries = await api.listTimelineFiltered(currentFilter);
          if (reqId !== viewReqIdRef.current || navRef.current.view !== "timeline") {
            return;
          }
          setTimeline(entries);
        }
      } catch (err) {
        handlePossibleAuthError(err);
      }
    },
    [handlePossibleAuthError],
  );

  const refreshSplitView = useCallback(
    async (currentSplit: ActiveNav | null) => {
      const reqId = ++splitReqIdRef.current;
      if (!currentSplit) {
        setSplitEntityDetail(null);
        return;
      }
      try {
        if (currentSplit.view === "entity") {
          const detail = await api.getEntityDetail(currentSplit.entityId);
          if (
            reqId !== splitReqIdRef.current ||
            splitNavRef.current?.view !== "entity" ||
            splitNavRef.current.entityId !== currentSplit.entityId
          ) {
            return;
          }
          setSplitEntityDetail(detail);
        } else {
          setSplitEntityDetail(null);
          if (currentSplit.view === "timeline") {
            const entries = await api.listTimelineFiltered(timelineFilterRef.current);
            setTimeline(entries);
          }
        }
      } catch (err) {
        handlePossibleAuthError(err);
      }
    },
    [handlePossibleAuthError],
  );

  useEffect(() => {
    if (!webAuthed) return;
    loadWorkspace(true);
    loadSyncStatus();
  }, [webAuthed, loadWorkspace, loadSyncStatus]);

  useEffect(() => {
    if (!webAuthed) return;
    refreshActiveView(nav, timelineFilter);
  }, [webAuthed, nav, timelineFilter, refreshActiveView]);

  useEffect(() => {
    if (!webAuthed) return;
    refreshSplitView(splitNav);
  }, [webAuthed, splitNav, refreshSplitView]);

  const reloadAll = useCallback(async () => {
    if (!webAuthed) return;
    await Promise.all([
      loadWorkspace(false),
      refreshActiveView(navRef.current, timelineFilterRef.current),
      refreshSplitView(splitNavRef.current),
      loadSyncStatus(),
    ]);
    setDailyRefreshTick((n) => n + 1);
  }, [webAuthed, loadWorkspace, refreshActiveView, refreshSplitView, loadSyncStatus]);

  const toggleSplitView = useCallback(() => {
    setSplitNav((prev) => {
      if (prev) return null;
      const curId = getTabId(navRef.current);
      const otherTab = openTabs.find((t) => t.id !== curId);
      if (otherTab) return otherTab.nav;
      if (navRef.current.view === "journal") {
        const recentEnt = recentVisits.find((v) => v.nav.view === "entity");
        return recentEnt ? recentEnt.nav : { view: "timeline" };
      }
      return { view: "journal" };
    });
  }, [openTabs, recentVisits]);

  const swapSplitPanes = useCallback(() => {
    const right = splitNavRef.current;
    if (!right) return;
    const left = navRef.current;
    setSplitNav(left);
    openInTab(right);
  }, [openInTab]);

  const handleSplitDividerPointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      const container = splitContainerRef.current;
      if (!container) return;
      e.preventDefault();
      const target = e.currentTarget;
      try {
        target.setPointerCapture(e.pointerId);
      } catch {
        // ignore
      }
      const onMove = (ev: PointerEvent) => {
        const rect = container.getBoundingClientRect();
        if (rect.width <= 0) return;
        const next = Math.min(0.72, Math.max(0.28, (ev.clientX - rect.left) / rect.width));
        setSplitRatio(next);
      };
      const onUp = () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onUp);
      };
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onUp);
    },
    [],
  );

  const handleTriggerSync = useCallback(async () => {
    if (!isDesktop || syncing) return undefined;
    setSyncing(true);
    try {
      const wasEmpty = (overview?.entities.length ?? 0) === 0;
      const result = await api.triggerSync();
      if (wasEmpty || (result && result.pulled > 0)) {
        await Promise.all([
          loadWorkspace(wasEmpty),
          refreshActiveView(navRef.current, timelineFilterRef.current),
          refreshSplitView(splitNavRef.current),
          loadSyncStatus(),
        ]);
      } else {
        await loadSyncStatus();
      }
      return result;
    } catch (err) {
      await loadSyncStatus();
      throw err;
    } finally {
      setSyncing(false);
    }
  }, [
    isDesktop,
    syncing,
    overview,
    loadWorkspace,
    refreshActiveView,
    refreshSplitView,
    loadSyncStatus,
  ]);

  const handleSyncJournalNextcloud = useCallback(async () => {
    if (journalNextcloudSyncing) return;
    setJournalNextcloudSyncing(true);
    setJournalNextcloudFeedback(null);
    try {
      // On Desktop/Android push local checkbox edits to the server before syncing with Nextcloud.
      if (isDesktop) {
        try {
          await api.triggerSync();
        } catch {
          // Proceed even if pre-sync fails (e.g. nothing to push or transient error)
        }
      }
      const res = await api.syncJournalNextcloudTasks();
      if (res.completed_in_seshat > 0) {
        if (isDesktop) {
          try {
            await api.triggerSync();
          } catch {
            // ignore
          }
        }
        await Promise.all([
          loadWorkspace(false),
          refreshActiveView(navRef.current, timelineFilterRef.current),
        ]);
      }

      const parts: string[] = [];
      if (res.created_in_nextcloud > 0) parts.push(tx(`+${res.created_in_nextcloud} neu in Nextcloud`, `+${res.created_in_nextcloud} new in Nextcloud`));
      if (res.linked_existing > 0) parts.push(tx(`${res.linked_existing} verknüpft`, `${res.linked_existing} linked`));
      if (res.completed_in_nextcloud > 0) parts.push(tx(`${res.completed_in_nextcloud} in Nextcloud erledigt`, `${res.completed_in_nextcloud} completed in Nextcloud`));
      if (res.completed_in_seshat > 0) parts.push(tx(`${res.completed_in_seshat} in Seshat abgehakt`, `${res.completed_in_seshat} checked off in Seshat`));

      const summary =
        parts.length > 0
          ? tx(`Kalender abgeglichen: ${parts.join(" · ")}`, `Calendar synced: ${parts.join(" · ")}`)
          : tx(
              `Kalender ist aktuell (${res.scanned_checkboxes} @-Aufgaben geprüft)`,
              `Calendar is up to date (${res.scanned_checkboxes} @-tasks checked)`,
            );
      setJournalNextcloudFeedback({ ok: true, text: summary });
    } catch (err) {
      setJournalNextcloudFeedback({
        ok: false,
        text: tx(
          `Kalender-Abgleich fehlgeschlagen: ${err instanceof Error ? err.message : String(err)}`,
          `Calendar sync failed: ${err instanceof Error ? err.message : String(err)}`,
        ),
      });
    } finally {
      setJournalNextcloudSyncing(false);
    }
  }, [isDesktop, journalNextcloudSyncing, loadWorkspace, refreshActiveView]);
  handleTriggerSyncRef.current = handleTriggerSync;

  const scheduleAutoSync = useCallback(() => {
    if (!isDesktop) return;
    if (
      !syncStatus?.autoSync ||
      !syncStatus.hasToken ||
      (!syncStatus.serverUrl && !syncStatus.lanUrl)
    ) {
      return;
    }
    if (autoSyncTimerRef.current) window.clearTimeout(autoSyncTimerRef.current);
    autoSyncTimerRef.current = window.setTimeout(() => {
      handleTriggerSyncRef.current().catch(() => {
        // Error is captured in SyncStatus.lastError
      });
    }, 1200);
  }, [isDesktop, syncStatus]);

  // Hydrate cached workspace metamodel (Journal tabs, Contact types, etc.) from server settings on startup
  useEffect(() => {
    if (!webAuthed) return;
    api
      .getServerSettings()
      .then((s) => {
        if (s.workspaceModel) {
          saveCachedWorkspaceModel(
            s.workspaceModel,
            (s.workspaceModel.journalTabTypeIds?.length ?? 0) > 0,
          );
        }
        if (Array.isArray(s.savedViews)) {
          saveCachedSavedViews(s.savedViews, true);
        }
      })
      .catch(() => {
        // Offline or server not configured yet -> keep local cache / smart defaults
      });
  }, [webAuthed]);

  // Trigger optional once-per-day desktop/PWA reminders for due tasks & birthdays
  const remindersCheckedRef = useRef(false);
  useEffect(() => {
    if (!overview || remindersCheckedRef.current) return;
    remindersCheckedRef.current = true;
    const timer = window.setTimeout(() => {
      checkAndFireDailyReminders(overview.entities, overview.predicates).catch(() => {});
    }, 2500);
    return () => window.clearTimeout(timer);
  }, [overview]);

  // Listen for live sync updates pushed from other devices via WebSocket
  useEffect(() => {
    if (!webAuthed) return;
    if (isDesktop) {
      let unlisten: (() => void) | null = null;
      listen<SyncRunResult>("seshat:synced", (event) => {
        if (!event.payload || event.payload.pulled > 0) {
          reloadAll();
        } else {
          loadSyncStatus();
        }
      })
        .then((fn) => {
          unlisten = fn;
        })
        .catch(() => {});
      return () => {
        unlisten?.();
      };
    } else {
      return connectWebLiveSocket(() => {
        reloadAll();
      });
    }
  }, [isDesktop, webAuthed, reloadAll, loadSyncStatus]);

  // Trigger a silent catch-up sync whenever the app returns from sleep/background, gains focus,
  // or regains network connectivity (throttled to avoid spamming on rapid Alt-Tab).
  const syncStatusRef = useRef(syncStatus);
  syncStatusRef.current = syncStatus;
  const lastFocusSyncMsRef = useRef(0);

  useEffect(() => {
    if (!webAuthed) return;
    const triggerResumeSync = () => {
      const now = Date.now();
      if (now - lastFocusSyncMsRef.current < 5000) return;
      lastFocusSyncMsRef.current = now;

      if (isDesktop) {
        const st = syncStatusRef.current;
        if (st && st.autoSync && st.hasToken && (st.serverUrl || st.lanUrl)) {
          api.triggerSync().catch(() => {
            loadSyncStatus();
          });
        }
      } else {
        reloadAll();
      }
    };

    const onVisibility = () => {
      if (document.visibilityState === "visible") {
        triggerResumeSync();
      }
    };
    window.addEventListener("focus", triggerResumeSync);
    window.addEventListener("online", triggerResumeSync);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("focus", triggerResumeSync);
      window.removeEventListener("online", triggerResumeSync);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [isDesktop, webAuthed, reloadAll, loadSyncStatus]);

  const ensureJournalDay = useCallback(
    async (dayKey: string): Promise<Entity | null> => {
      const ov = overview ?? (await api.getWorkspaceOverview());
      let journalType = ov.types.find((t) =>
        ["journal", "tagebuch", "daily journal"].includes(t.title.trim().toLowerCase()),
      );

      const existing =
        ov.entities.find((e) => e.title.trim() === dayKey) ??
        ov.archivedEntities.find((e) => e.title.trim() === dayKey);
      if (existing) {
        const detail = await api.getEntityDetail(existing.id);
        return detail.entity;
      }

      if (!journalType) {
        const createdType = await api.createEntity({
          kind: "type",
          title: "Journal",
          icon: "📅",
          color: "#2563eb",
        });
        journalType = {
          id: createdType.id,
          title: createdType.title,
          icon: createdType.icon,
          color: createdType.color,
        };
      }

      const created = await api.createEntity({
        kind: "object",
        title: dayKey,
        icon: "📅",
        typeIds: [journalType.id],
        docJson: { type: "doc", content: [{ type: "paragraph" }] },
      });

      await autoFillJournalProperties(
        created.id,
        dayKey,
        journalType.id,
        ov.predicates,
        ov.entities,
        new Set(),
      );

      await Promise.all([loadWorkspace(false), loadSyncStatus()]);
      scheduleAutoSync();
      return created;
    },
    [overview, loadWorkspace, loadSyncStatus, scheduleAutoSync],
  );

  const handleMoveBlocksToJournalDay = useCallback(
    async (
      dayKey: string,
      blocks: Record<string, unknown>[],
      sourceEntityId: string,
    ): Promise<Entity | null> => {
      if (blocks.length === 0) return null;
      const target = await ensureJournalDay(dayKey);
      if (!target || target.id === sourceEntityId) return null;

      // Always fetch fresh target detail before appending so we never overwrite newer edits
      const freshDetail = await api.getEntityDetail(target.id);
      const nextDocJson = appendBlocksToDocJson(freshDetail.entity.docJson, blocks);
      const updated = await api.updateEntity({
        id: target.id,
        docJson: nextDocJson,
      });

      const refreshTasks: Promise<unknown>[] = [loadWorkspace(false), loadSyncStatus()];
      if (nav.view === "entity" && nav.entityId === updated.id) {
        refreshTasks.push(
          api.getEntityDetail(updated.id).then((d) => setEntityDetail(d)),
        );
      }
      if (splitNav?.view === "entity" && splitNav.entityId === updated.id) {
        refreshTasks.push(
          api.getEntityDetail(updated.id).then((d) => setSplitEntityDetail(d)),
        );
      }
      await Promise.all(refreshTasks);
      scheduleAutoSync();
      return updated;
    },
    [ensureJournalDay, loadWorkspace, loadSyncStatus, scheduleAutoSync, nav, splitNav],
  );

  const handleJournalDocsMutated = useCallback(
    async (updatedEntities: Entity[]) => {
      if (updatedEntities.length === 0) return;
      const updatedIds = new Set(updatedEntities.map((u) => u.id));
      const refreshTasks: Promise<unknown>[] = [loadWorkspace(false), loadSyncStatus()];
      if (nav.view === "entity" && updatedIds.has(nav.entityId)) {
        refreshTasks.push(
          api.getEntityDetail(nav.entityId).then((d) => setEntityDetail(d)),
        );
      }
      if (splitNav?.view === "entity" && updatedIds.has(splitNav.entityId)) {
        refreshTasks.push(
          api.getEntityDetail(splitNav.entityId).then((d) => setSplitEntityDetail(d)),
        );
      }
      await Promise.all(refreshTasks);
      setDailyRefreshTick((t) => t + 1);
      scheduleAutoSync();
    },
    [loadWorkspace, loadSyncStatus, scheduleAutoSync, nav, splitNav],
  );

  const openJournalForDay = useCallback(
    async (dayKey: string) => {
      const ov = overview ?? (await api.getWorkspaceOverview());
      // Ensure a "Journal" type exists (reuses Journal / Tagebuch / Daily Journal if present)
      let journalType = ov.types.find((t) =>
        ["journal", "tagebuch", "daily journal"].includes(t.title.trim().toLowerCase()),
      );

      const existing =
        ov.entities.find((e) => e.title.trim() === dayKey) ??
        ov.archivedEntities.find((e) => e.title.trim() === dayKey);
      if (existing) {
        openInTab({ view: "entity", entityId: existing.id });
        try {
          const detail = await api.getEntityDetail(existing.id);
          const filledPredIds = new Set(
            detail.properties.filter((p) => p.latestFact !== null).map((p) => p.predicate.id),
          );
          const autoFilled = await autoFillJournalProperties(
            existing.id,
            dayKey,
            journalType?.id ?? null,
            ov.predicates,
            ov.entities,
            filledPredIds,
          );
          if (autoFilled > 0) {
            const refreshed = await api.getEntityDetail(existing.id);
            setEntityDetail(refreshed);
            await Promise.all([loadWorkspace(false), loadSyncStatus()]);
            scheduleAutoSync();
          }
        } catch {
          // ignore
        }
        return;
      }

      const created = await ensureJournalDay(dayKey);
      if (created) {
        openInTab({ view: "entity", entityId: created.id });
      }
    },
    [overview, openInTab, loadWorkspace, loadSyncStatus, scheduleAutoSync, ensureJournalDay],
  );

  const handleOpenTodayJournal = useCallback(() => {
    autoOpenTodayOnStartupRef.current = false;
    openJournalForDay(toLocalDayKey(new Date())).catch(() => {});
  }, [openJournalForDay]);

  // On fresh startup / mobile startup, land directly on today's daily journal object
  // (with notes, links, properties, media tabs) instead of the continuous journal stream.
  useEffect(() => {
    if (!autoOpenTodayOnStartupRef.current || !overview) return;
    if (overview.entities.length === 0 && overview.archivedEntities.length === 0) return;
    autoOpenTodayOnStartupRef.current = false;
    if (navRef.current.view !== "journal") return;
    openJournalForDay(toLocalDayKey(new Date())).catch(() => {});
  }, [overview, openJournalForDay]);

  const handleOpenTasks = useCallback(() => {
    setTimelineInitialMode("tasks");
    setTimelineInitialModeTick((t) => t + 1);
    openInTab({ view: "timeline" });
  }, [openInTab]);

  const handleOpenTomorrowJournal = useCallback(() => {
    const d = new Date();
    d.setDate(d.getDate() + 1);
    openJournalForDay(toLocalDayKey(d)).catch(() => {});
  }, [openJournalForDay]);

  // Handle incoming web share payloads (Android PWA share_target & native ACTION_SEND)
  const shareHandledRef = useRef(false);
  useEffect(() => {
    if (!webAuthed) return;

    type SharePayload = { url?: string; title?: string; text?: string };
    const extractUrl = (rawUrl?: string, rawText?: string): string | null => {
      const u = (rawUrl ?? "").trim();
      if (/^https?:\/\/\S+/i.test(u)) return u;
      const m = (rawText ?? "").match(/https?:\/\/[^\s"'<>]+/i);
      return m ? m[0].replace(/[).,;!?]+$/, "") : null;
    };

    const processShare = async (payload: SharePayload) => {
      const sharedUrl = extractUrl(payload.url, payload.text);
      const sharedTitle = (payload.title ?? "").trim() || undefined;
      const sharedText = (payload.text ?? "").trim();

      if (!sharedUrl) {
        const prefill = [sharedTitle, sharedText].filter(Boolean).join("\n");
        if (prefill) {
          setQuickPrefill(prefill);
          setQuickOpen(true);
        }
        return;
      }

      setShareStatus({
        message: tx(`Clippe URL: ${sharedUrl} …`, `Clipping URL: ${sharedUrl} …`),
      });
      try {
        const res = await api.clipPage({
          url: sharedUrl,
          title: sharedTitle,
          downloadImages: true,
        });
        if (isDesktop) {
          await api.triggerSync().catch(() => {});
        }
        await loadWorkspace(false);
        openInTab({ view: "entity", entityId: res.entityId });
        setShareStatus({
          message: tx(
            `Geclippt: ${res.title}`,
            `Clipped: ${res.title}`,
          ),
          entityId: res.entityId,
        });
        window.setTimeout(() => {
          setShareStatus((cur) => (cur?.entityId === res.entityId ? null : cur));
        }, 6000);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setShareStatus({
          message: tx(
            `Webclip fehlgeschlagen (${msg}) — in Schnell-Erfassung geöffnet.`,
            `Web clip failed (${msg}) — opened in Quick Capture.`,
          ),
          isError: true,
        });
        const prefill = [sharedTitle, sharedUrl, sharedText]
          .filter((v, i, arr) => v && arr.indexOf(v) === i)
          .join("\n");
        setQuickPrefill(prefill);
        setQuickOpen(true);
      }
    };

    // 1) PWA share_target query parameters
    if (!shareHandledRef.current) {
      shareHandledRef.current = true;
      try {
        const params = new URLSearchParams(window.location.search);
        const sUrl = params.get("share_url") ?? undefined;
        const sTitle = params.get("share_title") ?? undefined;
        const sText = params.get("share_text") ?? undefined;
        if (sUrl || sTitle || sText) {
          params.delete("share_url");
          params.delete("share_title");
          params.delete("share_text");
          const qs = params.toString();
          const cleanUrl = `${window.location.pathname}${qs ? `?${qs}` : ""}${window.location.hash}`;
          window.history.replaceState({}, "", cleanUrl);
          void processShare({ url: sUrl, title: sTitle, text: sText });
        }
      } catch {
        // ignore URL errors
      }

      // 2) Pending native Android share before React mounted
      const w = window as unknown as { __SESHAT_PENDING_SHARE__?: SharePayload | null };
      if (w.__SESHAT_PENDING_SHARE__) {
        const pending = w.__SESHAT_PENDING_SHARE__;
        w.__SESHAT_PENDING_SHARE__ = null;
        void processShare(pending);
      }
    }

    // 3) Live native Android share event (warm start / singleTask)
    const onShareEvent = (e: Event) => {
      const detail = (e as CustomEvent<SharePayload>).detail;
      if (detail) {
        void processShare(detail);
      }
    };
    window.addEventListener("seshat:share", onShareEvent);
    return () => window.removeEventListener("seshat:share", onShareEvent);
  }, [webAuthed, isDesktop, loadWorkspace, openInTab, tx]);

  // Configurable global & editor keyboard shortcuts
  useEffect(() => {
    if (!webAuthed || shortcutsOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      const target = e.target as HTMLElement | null;
      const inPlainInput =
        target?.tagName === "INPUT" ||
        target?.tagName === "TEXTAREA" ||
        target?.tagName === "SELECT";
      const inModal = Boolean(target?.closest("dialog"));

      if (matchesShortcut(e, shortcuts.openShortcuts)) {
        e.preventDefault();
        setShortcutsOpen((prev) => !prev);
      } else if (matchesShortcut(e, shortcuts.quickCapture)) {
        e.preventDefault();
        inlineCommitCallbackRef.current = null;
        setQuickPrefill("");
        setQuickOpen((prev) => !prev);
      } else if (matchesShortcut(e, shortcuts.findInNote)) {
        if (!inModal) {
          const paneEl =
            target?.closest<HTMLElement>("[data-split-pane]") ??
            (document.activeElement as HTMLElement | null)?.closest<HTMLElement>("[data-split-pane]");
          const focusedPane =
            paneEl?.dataset.splitPane === "right"
              ? "right"
              : paneEl?.dataset.splitPane === "left"
                ? "left"
                : activeSplitPaneRef.current;
          const rightCanFind = Boolean(
            splitNav && (splitNav.view === "entity" || splitNav.view === "journal"),
          );
          const leftCanFind = nav.view === "entity" || nav.view === "journal";

          if (splitNav && focusedPane === "right" && rightCanFind) {
            e.preventDefault();
            e.stopPropagation();
            setSplitFindInNoteTick((t) => t + 1);
          } else if (leftCanFind) {
            e.preventDefault();
            e.stopPropagation();
            setFindInNoteTick((t) => t + 1);
          } else if (rightCanFind) {
            e.preventDefault();
            e.stopPropagation();
            setSplitFindInNoteTick((t) => t + 1);
          }
        }
      } else if (matchesShortcut(e, shortcuts.search)) {
        e.preventDefault();
        e.stopPropagation();
        setSearchOpen((prev) => !prev);
      } else if (matchesShortcut(e, shortcuts.todayJournal)) {
        e.preventDefault();
        handleOpenTodayJournal();
      } else if (matchesShortcut(e, shortcuts.tomorrowJournal)) {
        e.preventDefault();
        handleOpenTomorrowJournal();
      } else if (matchesShortcut(e, shortcuts.newObject)) {
        e.preventDefault();
        setNewDialogTypeIds([]);
        setNewDialogKind("object");
      } else if (matchesShortcut(e, shortcuts.newType)) {
        e.preventDefault();
        setNewDialogTypeIds([]);
        setNewDialogKind("type");
      } else if (matchesShortcut(e, shortcuts.openRecent)) {
        e.preventDefault();
        openInTab({ view: "recent" });
      } else if (matchesShortcut(e, shortcuts.openTimeline)) {
        e.preventDefault();
        openInTab({ view: "timeline" });
      } else if (matchesShortcut(e, shortcuts.openTypes)) {
        e.preventDefault();
        openInTab({ view: "types" });
      } else if (matchesShortcut(e, shortcuts.openPredicates)) {
        e.preventDefault();
        openInTab({ view: "predicates" });
      } else if (matchesShortcut(e, shortcuts.openHistory)) {
        e.preventDefault();
        setHistoryOpen((prev) => !prev);
      } else if (
        anyAssistantConfigured &&
        (e.ctrlKey || e.metaKey) &&
        e.shiftKey &&
        !e.altKey &&
        e.key.toLowerCase() === "a"
      ) {
        e.preventDefault();
        setAssistantOpen((prev) => !prev);
      } else if (matchesShortcut(e, shortcuts.openImport)) {
        if (isDesktop) {
          e.preventDefault();
          setImportOpen((prev) => !prev);
        }
      } else if (matchesShortcut(e, shortcuts.openExport)) {
        e.preventDefault();
        setExportOpen((prev) => !prev);
      } else if (matchesShortcut(e, shortcuts.triggerSync)) {
        if (isDesktop) {
          e.preventDefault();
          handleTriggerSync().catch(() => {});
        }
      } else if (matchesShortcut(e, shortcuts.openSync)) {
        if (isDesktop) {
          e.preventDefault();
          setSyncOpen((prev) => !prev);
        }
      } else if (matchesShortcut(e, shortcuts.openHelp)) {
        e.preventDefault();
        setHelpOpen((prev) => !prev);
      } else if (matchesShortcut(e, shortcuts.openAbout)) {
        e.preventDefault();
        setAboutOpen((prev) => !prev);
      } else if (matchesShortcut(e, shortcuts.goBack)) {
        if (!inPlainInput) {
          e.preventDefault();
          handleGoBack();
        }
      } else if (matchesShortcut(e, shortcuts.goForward)) {
        if (!inPlainInput) {
          e.preventDefault();
          handleGoForward();
        }
      } else if (
        !inPlainInput &&
        !inModal &&
        (nav.view === "entity" ||
          nav.view === "journal" ||
          splitNav?.view === "entity" ||
          splitNav?.view === "journal")
      ) {
        const paneEl =
          target?.closest<HTMLElement>("[data-split-pane]") ??
          (document.activeElement as HTMLElement | null)?.closest<HTMLElement>("[data-split-pane]");
        const targetPane: "left" | "right" =
          splitNav &&
          (paneEl?.dataset.splitPane === "right" ||
            (!paneEl && activeSplitPaneRef.current === "right"))
            ? "right"
            : "left";
        for (const actionId of EDITOR_SHORTCUT_ACTION_IDS) {
          if (matchesShortcut(e, shortcuts[actionId])) {
            e.preventDefault();
            window.dispatchEvent(
              new CustomEvent("seshat:editor-action", {
                detail: { action: actionId, pane: targetPane },
              }),
            );
            break;
          }
        }
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [
    webAuthed,
    shortcutsOpen,
    shortcuts,
    nav.view,
    splitNav,
    isDesktop,
    openInTab,
    handleOpenTodayJournal,
    handleOpenTomorrowJournal,
    handleTriggerSync,
    handleGoBack,
    handleGoForward,
    anyAssistantConfigured,
  ]);

  // PWA update check for Web / iPhone Standalone Home-Screen app
  const runPwaUpdateCheck = useCallback(
    async (interactive = false) => {
      if (isDesktop) return;
      if (interactive) {
        setPwaChecking(true);
        setPwaCheckMessage(null);
      }
      const res = await checkForPwaUpdate();
      if (interactive) {
        setPwaChecking(false);
      }
      if (!res) {
        if (interactive) {
          setPwaCheckMessage(tx("Server gerade nicht erreichbar.", "Server is currently unreachable."));
        }
        return;
      }
      if (res.hasUpdate) {
        setPwaUpdateVersion(res.remoteVersion);
        setPwaBannerDismissed(false);
        if (interactive) {
          setPwaCheckMessage(tx(`Neue Version v${res.remoteVersion} verfügbar.`, `New version v${res.remoteVersion} available.`));
        }
      } else if (interactive) {
        setPwaCheckMessage(
          tx(
            `Du nutzt bereits die aktuelle Version (v${__APP_VERSION__}).`,
            `You are already running the latest version (v${__APP_VERSION__}).`,
          ),
        );
      }
    },
    [isDesktop, tx],
  );

  const handleApplyPwaUpdate = useCallback(() => {
    if (isDesktop || pwaUpdating) return;
    setPwaUpdating(true);
    setPwaUpdateError(null);
    setPwaCheckMessage(null);
    applyPwaUpdate({
      onFallbackFailed: () => {
        setPwaUpdating(false);
        const msg = tx(
          "Automatisches Neuladen fehlgeschlagen — bitte Verbindung prüfen oder die App kurz schließen und neu öffnen.",
          "Automatic reload failed — please check your connection or close and reopen the app.",
        );
        setPwaUpdateError(msg);
        setPwaCheckMessage(msg);
      },
    });
  }, [isDesktop, pwaUpdating, tx]);

  useEffect(() => {
    if (isDesktop) return;
    cleanupRefreshQueryParam();
    runPwaUpdateCheck(false).catch(() => {});

    const onVisibility = () => {
      if (document.visibilityState === "visible") {
        runPwaUpdateCheck(false).catch(() => {});
      }
    };
    const onPageShow = (e: PageTransitionEvent) => {
      if (e.persisted) {
        runPwaUpdateCheck(false).catch(() => {});
      }
    };
    const onOnline = () => {
      runPwaUpdateCheck(false).catch(() => {});
    };

    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pageshow", onPageShow);
    window.addEventListener("online", onOnline);
    const intervalId = window.setInterval(() => {
      if (document.visibilityState === "visible") {
        runPwaUpdateCheck(false).catch(() => {});
      }
    }, 5 * 60 * 1000);

    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pageshow", onPageShow);
      window.removeEventListener("online", onOnline);
      window.clearInterval(intervalId);
    };
  }, [isDesktop, runPwaUpdateCheck]);

  if (!webAuthed) {
    return (
      <>
        {!isDesktop && pwaUpdateVersion && !pwaBannerDismissed && (
          <div className="pwa-update-banner" role="status" aria-live="polite">
            <div className="pwa-update-banner-main">
              <span>{tx(`Neue Seshat-Version v${pwaUpdateVersion} verfügbar`, `New Seshat version v${pwaUpdateVersion} available`)}</span>
              <div className="pwa-update-actions">
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  disabled={pwaUpdating}
                  onClick={handleApplyPwaUpdate}
                >
                  {pwaUpdating ? tx("Aktualisiere…", "Updating…") : tx("Jetzt aktualisieren", "Update now")}
                </button>
                <button
                  type="button"
                  className="pwa-update-close"
                  aria-label={tx("Hinweis schließen", "Dismiss notice")}
                  onClick={() => setPwaBannerDismissed(true)}
                >
                  ×
                </button>
              </div>
            </div>
            {pwaUpdateError && <div className="pwa-update-error">{pwaUpdateError}</div>}
          </div>
        )}
        <WebLoginScreen
          initialError={webAuthError}
          onAuthenticated={() => {
            setWebAuthError(null);
            setWebAuthed(true);
          }}
        />
      </>
    );
  }

  const handleRecordFact = async (input: RecordFactInput) => {
    await api.recordFact(input);
    await reloadAll();
    scheduleAutoSync();
  };

  const handleUpdateFact = async (input: UpdateFactInput) => {
    await api.updateFact(input);
    await reloadAll();
    scheduleAutoSync();
  };

  const handleRetractFact = async (factId: string) => {
    await api.retractFact(factId);
    await reloadAll();
    scheduleAutoSync();
  };

  const handleUpdateEntity = async (patch: {
    title?: string;
    icon?: string;
    docJson?: Record<string, unknown>;
  }) => {
    if (nav.view !== "entity") return;
    const entityId = nav.entityId;
    const reqId = ++viewReqIdRef.current;
    const splitSyncReqId =
      splitNavRef.current?.view === "entity" && splitNavRef.current.entityId === entityId
        ? ++splitReqIdRef.current
        : null;
    await api.updateEntity({ id: entityId, ...patch });
    // Refresh detail so outgoing links/backlinks update right after doc save
    const [detail] = await Promise.all([
      api.getEntityDetail(entityId),
      patch.title || patch.icon ? loadWorkspace(false) : Promise.resolve(),
      loadSyncStatus(),
    ]);
    if (
      reqId === viewReqIdRef.current &&
      navRef.current.view === "entity" &&
      navRef.current.entityId === entityId
    ) {
      setEntityDetail(detail);
    }
    if (
      splitSyncReqId !== null &&
      splitSyncReqId === splitReqIdRef.current &&
      splitNavRef.current?.view === "entity" &&
      splitNavRef.current.entityId === entityId
    ) {
      setSplitEntityDetail(detail);
    }
    scheduleAutoSync();
  };

  const handleUpdateSplitEntity = async (patch: {
    title?: string;
    icon?: string;
    docJson?: Record<string, unknown>;
  }) => {
    if (!splitNav || splitNav.view !== "entity") return;
    const entityId = splitNav.entityId;
    const splitReqId = ++splitReqIdRef.current;
    const mainSyncReqId =
      navRef.current.view === "entity" && navRef.current.entityId === entityId
        ? ++viewReqIdRef.current
        : null;
    await api.updateEntity({ id: entityId, ...patch });
    const [detail] = await Promise.all([
      api.getEntityDetail(entityId),
      patch.title || patch.icon ? loadWorkspace(false) : Promise.resolve(),
      loadSyncStatus(),
    ]);
    if (
      splitReqId === splitReqIdRef.current &&
      splitNavRef.current?.view === "entity" &&
      splitNavRef.current.entityId === entityId
    ) {
      setSplitEntityDetail(detail);
    }
    if (
      mainSyncReqId !== null &&
      mainSyncReqId === viewReqIdRef.current &&
      navRef.current.view === "entity" &&
      navRef.current.entityId === entityId
    ) {
      setEntityDetail(detail);
    }
    scheduleAutoSync();
  };

  const handleToggleSplitType = async (typeId: string) => {
    if (!splitNav || splitNav.view !== "entity") return;
    await api.toggleEntityType(splitNav.entityId, typeId);
    await reloadAll();
    scheduleAutoSync();
  };

  const handleArchiveEntity = async (entityId: string, archived: boolean) => {
    await api.setEntityArchived(entityId, archived);
    await reloadAll();
    scheduleAutoSync();
  };

  const handleDeleteEntity = async (entityId: string) => {
    await api.deleteEntity(entityId);
    setEntityDetail(null);
    if (splitNav?.view === "entity" && splitNav.entityId === entityId) {
      setSplitNav(null);
      setSplitEntityDetail(null);
    }
    setFavoriteIds((prev) => prev.filter((id) => id !== entityId));
    setRecentVisits((prev) =>
      prev.filter((v) => !(v.nav.view === "entity" && v.nav.entityId === entityId)),
    );
    setNavStack((prev) => {
      const kept = prev.entries.filter(
        (entry) => !(entry.view === "entity" && entry.entityId === entityId),
      );
      if (kept.length === 0) return { entries: [{ view: "timeline" }], index: 0 };
      return { entries: kept, index: Math.min(prev.index, kept.length - 1) };
    });
    closeTab(`entity:${entityId}`);
    await Promise.all([loadWorkspace(false), loadSyncStatus()]);
    scheduleAutoSync();
  };

  const handleToggleType = async (typeId: string) => {
    if (nav.view !== "entity") return;
    await api.toggleEntityType(nav.entityId, typeId);
    await reloadAll();
    scheduleAutoSync();
  };

  const handleCreateEntity = async (
    input: CreateEntityInput,
    initialFacts?: InitialFactDraft[],
  ) => {
    const created = await api.createEntity(input);
    if (created.kind === "object" && initialFacts && initialFacts.length > 0) {
      for (const f of initialFacts) {
        await api.recordFact({
          subjectId: created.id,
          predicateId: f.predicateId,
          valueNumber: f.valueNumber,
          valueText: f.valueText,
          valueBool: f.valueBool,
          valueEntityId: f.valueEntityId,
        });
      }
    }
    await Promise.all([loadWorkspace(false), loadSyncStatus()]);
    const stayHere = newDialogStayOnCurrent;
    if (stayHere) {
      setDailyRefreshTick((t) => t + 1);
      if (created.kind === "object") {
        window.dispatchEvent(
          new CustomEvent("seshat:day-entity-created", { detail: { entityId: created.id } }),
        );
      }
    }
    if (pendingQuickCreateResolveRef.current) {
      await Promise.all([
        refreshActiveView(navRef.current, timelineFilterRef.current),
        refreshSplitView(splitNavRef.current),
      ]);
      const resolve = pendingQuickCreateResolveRef.current;
      pendingQuickCreateResolveRef.current = null;
      resolve(created);
    } else if (created.kind === "object" && !stayHere) {
      openInTab({ view: "entity", entityId: created.id });
    }
    scheduleAutoSync();
  };

  const handleCreatePredicate = async (input: CreatePredicateInput) => {
    await api.createPredicate(input);
    await Promise.all([loadWorkspace(false), loadSyncStatus()]);
    scheduleAutoSync();
  };

  const handleUpdatePredicate = async (input: UpdatePredicateInput) => {
    await api.updatePredicate(input);
    await reloadAll();
    scheduleAutoSync();
  };

  const handleDeletePredicate = async (predicateId: string) => {
    await api.deleteEntity(predicateId);
    await reloadAll();
    scheduleAutoSync();
  };

  const handleAddAttachment = async (input: AddAttachmentInput) => {
    const meta = await api.addAttachment(input);
    await reloadAll();
    scheduleAutoSync();
    return meta;
  };

  const handleQuickCreateEntity = (
    title: string,
    opts?: {
      inTaskItem?: boolean;
      typeIds?: string[];
      initialDate?: string;
      initialPropValues?: Record<string, string>;
    },
  ): Promise<Entity | null> => {
    // Cancel any previous pending quick-create dialog cleanly
    if (pendingQuickCreateResolveRef.current) {
      pendingQuickCreateResolveRef.current(null);
      pendingQuickCreateResolveRef.current = null;
    }

    const explicitTypes = (opts?.typeIds ?? []).filter(Boolean);
    const prioritized: string[] = [...explicitTypes];
    if (explicitTypes.length === 0 && opts?.inTaskItem && overview) {
      const taskType = overview.types.find((t) => {
        const low = t.title.trim().toLowerCase();
        return low === "task" || low === "aufgabe" || low === "todo";
      });
      if (taskType) prioritized.push(taskType.id);
    }

    return new Promise<Entity | null>((resolve) => {
      pendingQuickCreateResolveRef.current = resolve;
      setNewDialogTypeIds(explicitTypes.length === 1 ? explicitTypes : []);
      setNewDialogInitialTitle(title);
      setNewDialogInitialDate(opts?.initialDate);
      setNewDialogInitialPropValues(opts?.initialPropValues);
      setNewDialogPrioritizedTypeIds(prioritized);
      setNewDialogSubmitLabel(tx("Anlegen & verlinken", "Create & link"));
      setNewDialogKind("object");
    });
  };

  const handleDeleteAttachment = async (attachmentId: string) => {
    await api.deleteAttachment(attachmentId);
    await reloadAll();
    scheduleAutoSync();
  };

  const handleUpdateType = async (
    id: string,
    patch: { title: string; icon: string; color?: string },
  ) => {
    await api.updateEntity({ id, ...patch });
    await reloadAll();
    scheduleAutoSync();
  };

  const handleArchiveType = async (id: string, archived: boolean) => {
    await api.setEntityArchived(id, archived);
    await reloadAll();
    scheduleAutoSync();
  };

  const handleDeleteEntities = async (
    entityIds: string[],
    onProgress?: (done: number, total: number) => void,
  ) => {
    if (entityIds.length === 0) return;
    const total = entityIds.length;
    const idSet = new Set(entityIds);
    for (let i = 0; i < entityIds.length; i += 1) {
      await api.deleteEntity(entityIds[i]);
      onProgress?.(i + 1, total);
    }
    setEntityDetail((prev) => (prev && idSet.has(prev.entity.id) ? null : prev));
    setFavoriteIds((prev) => prev.filter((id) => !idSet.has(id)));
    setRecentVisits((prev) =>
      prev.filter((v) => !(v.nav.view === "entity" && idSet.has(v.nav.entityId))),
    );
    setOpenTabs((prev) => {
      const remaining = prev.filter(
        (t) => !(t.nav.view === "entity" && idSet.has(t.nav.entityId)),
      );
      return remaining.length > 0 ? remaining : [{ id: "types", nav: { view: "types" } }];
    });
    setNavStack((prev) => {
      const kept = prev.entries.filter(
        (e) => !(e.view === "entity" && idSet.has(e.entityId)),
      );
      if (kept.length === 0) return { entries: [{ view: "types" }], index: 0 };
      return { entries: kept, index: Math.min(prev.index, kept.length - 1) };
    });
    await Promise.all([loadWorkspace(false), loadSyncStatus()]);
    scheduleAutoSync();
  };

  const handleArchiveEntities = async (
    entityIds: string[],
    archived: boolean,
    onProgress?: (done: number, total: number) => void,
  ) => {
    if (entityIds.length === 0) return;
    const total = entityIds.length;
    for (let i = 0; i < entityIds.length; i += 1) {
      await api.setEntityArchived(entityIds[i], archived);
      onProgress?.(i + 1, total);
    }
    await Promise.all([loadWorkspace(false), loadSyncStatus()]);
    scheduleAutoSync();
  };

  const handleRemoveTypeFromEntities = async (
    entityIds: string[],
    typeId: string,
    onProgress?: (done: number, total: number) => void,
  ) => {
    if (entityIds.length === 0) return;
    const total = entityIds.length;
    for (let i = 0; i < entityIds.length; i += 1) {
      await api.toggleEntityType(entityIds[i], typeId);
      onProgress?.(i + 1, total);
    }
    await Promise.all([loadWorkspace(false), loadSyncStatus()]);
    scheduleAutoSync();
  };

  const handleDeleteType = async (
    id: string,
    opts?: { deleteEntityIds?: string[]; onProgress?: (done: number, total: number) => void },
  ) => {
    const idsToDelete = opts?.deleteEntityIds ?? [];
    if (idsToDelete.length > 0) {
      await handleDeleteEntities(idsToDelete, opts?.onProgress);
    }
    await api.deleteEntity(id);
    await reloadAll();
    scheduleAutoSync();
  };

  const handleSeedDemo = async () => {
    await api.seedDemoData();
    await loadWorkspace(true);
    await loadSyncStatus();
  };

  return (
    <div className="app-shell">
      {shareStatus && (
        <div className="pwa-update-banner" role="status" aria-live="polite">
          <div className="pwa-update-banner-main">
            <span>{shareStatus.message}</span>
            <div className="pwa-update-actions">
              {shareStatus.entityId && (
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={() => {
                    openInTab({ view: "entity", entityId: shareStatus.entityId! });
                    setShareStatus(null);
                  }}
                >
                  {tx("Öffnen", "Open")}
                </button>
              )}
              <button
                type="button"
                className="pwa-update-close"
                aria-label={tx("Hinweis schließen", "Dismiss notice")}
                onClick={() => setShareStatus(null)}
              >
                ×
              </button>
            </div>
          </div>
        </div>
      )}

      {!isDesktop && pwaUpdateVersion && !pwaBannerDismissed && (
        <div className="pwa-update-banner" role="status" aria-live="polite">
          <div className="pwa-update-banner-main">
            <span>
              {tx(
                `Neue Seshat-Version v${pwaUpdateVersion} verfügbar`,
                `New Seshat version v${pwaUpdateVersion} available`,
              )}
            </span>
            <div className="pwa-update-actions">
              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={pwaUpdating}
                onClick={handleApplyPwaUpdate}
              >
                {pwaUpdating
                  ? tx("Aktualisiere…", "Updating…")
                  : tx("Jetzt aktualisieren", "Update now")}
              </button>
              <button
                type="button"
                className="pwa-update-close"
                aria-label={tx("Hinweis schließen", "Dismiss notice")}
                onClick={() => setPwaBannerDismissed(true)}
              >
                ×
              </button>
            </div>
          </div>
          {pwaUpdateError && <div className="pwa-update-error">{pwaUpdateError}</div>}
        </div>
      )}

      {activeAppUpdateVersion && !updateBannerDismissed && !pwaUpdateVersion && (
        <div className="pwa-update-banner" role="status" aria-live="polite">
          <div className="pwa-update-banner-main">
            <span>
              {tx(
                `Neues Seshat Stable-Release v${activeAppUpdateVersion} verfügbar`,
                `New Seshat stable release v${activeAppUpdateVersion} available`,
              )}
            </span>
            <div className="pwa-update-actions">
              {updateInfo?.canAutoInstall ? (
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  disabled={updateInstalling}
                  onClick={() => handleInstallAppUpdate().catch(() => {})}
                >
                  {updateInstalling
                    ? tx("Installiere…", "Installing…")
                    : tx("Jetzt aktualisieren", "Update now")}
                </button>
              ) : (
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={() => setUpdateOpen(true)}
                >
                  {tx("Details & Download", "Details & download")}
                </button>
              )}
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => setUpdateOpen(true)}
              >
                {tx("Details", "Details")}
              </button>
              <button
                type="button"
                className="pwa-update-close"
                aria-label={tx("Hinweis schließen", "Dismiss notice")}
                onClick={() => setUpdateBannerDismissed(true)}
              >
                ×
              </button>
            </div>
          </div>
        </div>
      )}

      <MenuBar
        isDesktop={isDesktop}
        shortcuts={shortcuts}
        canFindInNote={nav.view === "entity" || nav.view === "journal"}
        canGoBack={canGoBack}
        canGoForward={canGoForward}
        onNewObject={() => {
          setNewDialogTypeIds([]);
          setNewDialogKind("object");
        }}
        onNewType={() => {
          setNewDialogTypeIds([]);
          setNewDialogKind("type");
        }}
        onOpenQuickCapture={() => {
          inlineCommitCallbackRef.current = null;
          setQuickPrefill("");
          setQuickOpen(true);
        }}
        onOpenTodayJournal={handleOpenTodayJournal}
        onOpenTomorrowJournal={handleOpenTomorrowJournal}
        onOpenTasks={handleOpenTasks}
        onOpenSettings={() => setSettingsOpen(true)}
        onSyncJournalNextcloud={() => {
          handleSyncJournalNextcloud().catch(() => {});
        }}
        onOpenFindInNote={() => {
          if (nav.view === "entity" || nav.view === "journal") {
            setFindInNoteTick((t) => t + 1);
          }
        }}
        onOpenSearch={() => setSearchOpen(true)}
        onOpenHistory={() => setHistoryOpen(true)}
        onGoBack={handleGoBack}
        onGoForward={handleGoForward}
        onSelectNav={openInTab}
        splitActive={Boolean(splitNav)}
        onToggleSplit={toggleSplitView}
        onOpenExport={() => setExportOpen(true)}
        onOpenTrash={() => setTrashOpen(true)}
        trashedCount={overview?.trashedCount ?? 0}
        onOpenImport={isDesktop ? () => setImportOpen(true) : undefined}
        onOpenImportObsidian={isDesktop ? () => setImportObsidianOpen(true) : undefined}
        onOpenImportBank={() => setImportBankOpen(true)}
        onOpenImportWhatsapp={() => setImportWhatsappOpen(true)}
        onOpenImportEmail={() => setImportEmailOpen(true)}
        onOpenCarddavSync={() => setCarddavSyncOpen(true)}
        onTriggerSync={
          isDesktop
            ? () => {
                handleTriggerSync().catch(() => {});
              }
            : undefined
        }
        onOpenSync={isDesktop ? () => setSyncOpen(true) : undefined}
        onWebLogout={
          !isDesktop
            ? () => {
                clearWebToken();
                setOverview(null);
                setEntityDetail(null);
                setWebAuthed(false);
              }
            : undefined
        }
        onOpenHelp={() => setHelpOpen(true)}
        onOpenShortcuts={() => setShortcutsOpen(true)}
        onCheckUpdates={handleManualCheckUpdates}
        hasAppUpdate={Boolean(activeAppUpdateVersion)}
        onOpenAbout={() => setAboutOpen(true)}
      />

      <MobileNav
        entities={overview?.entities ?? []}
        archivedEntities={overview?.archivedEntities ?? []}
        types={overview?.types ?? []}
        favoriteIds={favoriteIds}
        nav={nav}
        syncStatus={syncStatus}
        syncing={syncing}
        onSelectNav={openInTab}
        onToggleFavorite={toggleFavorite}
        onOpenTodayJournal={handleOpenTodayJournal}
        onOpenJournalDay={(dayKey) => {
          openJournalForDay(dayKey).catch(() => {});
        }}
        previousPageLabel={previousMruItem?.title ?? null}
        onQuickSwitchPrevious={handleQuickSwitchPrevious}
        onOpenQuickSwitch={handleOpenQuickSwitch}
        onOpenTasks={handleOpenTasks}
        onOpenQuickCapture={() => {
          inlineCommitCallbackRef.current = null;
          setQuickPrefill("");
          setQuickOpen(true);
        }}
        onOpenSearch={() => setSearchOpen(true)}
        onOpenAssistant={anyAssistantConfigured ? () => setAssistantOpen(true) : undefined}
        onOpenRemote={!isDesktop ? () => setRemoteOpen(true) : undefined}
        onOpenExport={() => setExportOpen(true)}
        onOpenTrash={() => setTrashOpen(true)}
        trashedCount={overview?.trashedCount ?? 0}
        onOpenImport={isDesktop ? () => setImportOpen(true) : undefined}
        onOpenHelp={() => setHelpOpen(true)}
        onOpenAbout={() => setAboutOpen(true)}
        onCheckUpdates={handleManualCheckUpdates}
        appUpdateVersion={activeAppUpdateVersion}
        pwaUpdateVersion={!isDesktop ? pwaUpdateVersion : null}
        pwaUpdating={!isDesktop && pwaUpdating}
        pwaUpdateError={!isDesktop ? pwaUpdateError : null}
        onApplyPwaUpdate={!isDesktop ? handleApplyPwaUpdate : undefined}
        onNewObject={() => {
          setNewDialogTypeIds([]);
          setNewDialogKind("object");
        }}
        onNewType={() => {
          setNewDialogTypeIds([]);
          setNewDialogKind("type");
        }}
        onOpenSync={() => setSyncOpen(true)}
        onOpenSettings={() => setSettingsOpen(true)}
        onTriggerSync={() => {
          handleTriggerSync().catch(() => {});
        }}
        onWebLogout={
          !isDesktop
            ? () => {
                clearWebToken();
                setOverview(null);
                setEntityDetail(null);
                setWebAuthed(false);
              }
            : undefined
        }
      />

      <Sidebar
        entities={overview?.entities ?? []}
        archivedEntities={overview?.archivedEntities ?? []}
        types={overview?.types ?? []}
        favoriteIds={favoriteIds}
        nav={nav}
        syncStatus={syncStatus}
        syncing={syncing}
        onSelectNav={openInTab}
        onToggleFavorite={toggleFavorite}
        onOpenTodayJournal={handleOpenTodayJournal}
        onOpenJournalDay={(dayKey) => {
          openJournalForDay(dayKey).catch(() => {});
        }}
        onOpenTasks={handleOpenTasks}
        onOpenQuickCapture={() => {
          inlineCommitCallbackRef.current = null;
          setQuickPrefill("");
          setQuickOpen(true);
        }}
        onOpenSearch={() => setSearchOpen(true)}
        searchShortcut={shortcuts.search}
        onOpenAssistant={anyAssistantConfigured ? () => setAssistantOpen(true) : undefined}
        onOpenRemote={!isDesktop ? () => setRemoteOpen(true) : undefined}
        onOpenExport={() => setExportOpen(true)}
        onOpenTrash={() => setTrashOpen(true)}
        trashedCount={overview?.trashedCount ?? 0}
        onOpenImport={isDesktop ? () => setImportOpen(true) : undefined}
        onNewObject={(initialTypeId) => {
          setNewDialogTypeIds(initialTypeId ? [initialTypeId] : []);
          setNewDialogKind("object");
        }}
        onNewType={() => {
          setNewDialogTypeIds([]);
          setNewDialogKind("type");
        }}
        onOpenSync={() => setSyncOpen(true)}
        onOpenSettings={() => setSettingsOpen(true)}
        onTriggerSync={() => {
          handleTriggerSync().catch(() => {});
        }}
        onWebLogout={
          !isDesktop
            ? () => {
                clearWebToken();
                setOverview(null);
                setEntityDetail(null);
                setWebAuthed(false);
              }
            : undefined
        }
      />

      <div className="main-column">
        <TabBar
          tabs={openTabs}
          activeTabId={getTabId(nav)}
          entities={overview?.entities ?? []}
          archivedEntities={overview?.archivedEntities ?? []}
          types={overview?.types ?? []}
          archivedTypes={overview?.archivedTypes ?? []}
          canGoBack={canGoBack}
          canGoForward={canGoForward}
          previousPageLabel={previousMruItem?.title ?? null}
          onGoBack={handleGoBack}
          onGoForward={handleGoForward}
          onQuickSwitchPrevious={handleQuickSwitchPrevious}
          onOpenQuickSwitch={handleOpenQuickSwitch}
          onOpenHistory={() => setHistoryOpen(true)}
          onSelectTab={(tab) => openInTab(tab.nav)}
          onCloseTab={closeTab}
          onCloseOtherTabs={closeOtherTabs}
          onNewTab={() => setSearchOpen(true)}
          splitActive={Boolean(splitNav)}
          onToggleSplit={toggleSplitView}
          onOpenTabInSplit={(tab) => setSplitNav(tab.nav)}
        />

        <div
          ref={splitContainerRef}
          className={splitNav ? "workspace-split-shell workspace-split-active" : "workspace-split-shell"}
          style={
            splitNav
              ? ({
                  "--split-left": `${(splitRatio * 100).toFixed(2)}%`,
                } as React.CSSProperties)
              : undefined
          }
        >
        <main
          className="main-pane"
          data-split-pane="left"
          data-split-active={splitNav && activeSplitPane === "left" ? "true" : undefined}
          onFocusCapture={() => setFocusedSplitPane("left")}
          onPointerDownCapture={() => setFocusedSplitPane("left")}
        >
        {isDesktop && overview && overview.entities.length === 0 && overview.archivedEntities.length === 0 && (
          <div className="main-inner">
            <div className="login-card" style={{ marginInline: "auto", marginBlockStart: "1rem" }}>
              <div className="login-brand">
                <img src="/seshat-icon.png" alt="Seshat" width={48} height={48} className="login-icon" />
                <div>
                  <h1 style={{ margin: 0, fontSize: "1.25rem" }}>{tx("Willkommen bei Seshat", "Welcome to Seshat")}</h1>
                  <p style={{ margin: "0.2rem 0 0", color: "var(--text-muted)", fontSize: "0.84rem" }}>
                    {tx(
                      "Verbinde dieses Gerät mit deinem Seshat-Server, um deine bestehenden Daten zu laden — oder starte lokal.",
                      "Connect this device to your Seshat server to load your existing data — or start locally.",
                    )}
                  </p>
                </div>
              </div>
              <button type="button" className="btn btn-primary" onClick={() => setSyncOpen(true)}>
                {tx("Mit Seshat-Server verbinden", "Connect to Seshat server")}
              </button>
              <button type="button" className="btn" onClick={handleSeedDemo}>
                {tx("Demo-Beispieldaten lokal anlegen", "Create local demo workspace")}
              </button>
            </div>
          </div>
        )}

        {nav.view === "journal" &&
          !(isDesktop && overview && overview.entities.length === 0 && overview.archivedEntities.length === 0) && (
            <JournalStreamView
              allEntities={overview?.entities ?? []}
              allTypes={overview?.types ?? []}
              allPredicates={overview?.predicates ?? []}
              dailyRefreshTick={dailyRefreshTick}
              jumpTodayTick={journalJumpTodayTick}
              findInNoteTick={findInNoteTick}
              onSelectEntity={(id) => openInTab({ view: "entity", entityId: id })}
              onWorkspaceMutated={() => {
                loadWorkspace(false).catch(() => {});
                loadSyncStatus().catch(() => {});
                scheduleAutoSync();
              }}
              onEmbeddedObjectRelocated={() => {
                reloadAll().catch(() => {});
                scheduleAutoSync();
              }}
              onMoveBlocksToJournalDay={handleMoveBlocksToJournalDay}
              onEnsureJournalDay={ensureJournalDay}
              onSaveEntityDoc={async (entityId, docJson) => {
                await api.updateEntity({ id: entityId, docJson });
                await loadSyncStatus();
                scheduleAutoSync();
              }}
              onRevisionRestored={async () => {
                await loadSyncStatus();
                scheduleAutoSync();
              }}
              onAddAttachment={handleAddAttachment}
              onQuickCreateEntity={handleQuickCreateEntity}
              onOpenTasksTab={handleOpenTasks}
              onSyncJournalNextcloud={handleSyncJournalNextcloud}
              journalNextcloudSyncing={journalNextcloudSyncing}
              journalNextcloudFeedback={journalNextcloudFeedback}
              onDismissJournalNextcloudFeedback={() => setJournalNextcloudFeedback(null)}
            />
          )}

        {nav.view === "entity" && entityDetail && overview && (
          <EntityView
            detail={entityDetail}
            allEntities={overview.entities}
            allTypes={overview.types}
            allPredicates={overview.predicates}
            isFavorite={favoriteIds.includes(entityDetail.entity.id)}
            onToggleFavorite={() => toggleFavorite(entityDetail.entity.id)}
            onUpdateEntity={handleUpdateEntity}
            onRevisionRestored={async (restored) => {
              const [detail] = await Promise.all([
                api.getEntityDetail(restored.id),
                loadWorkspace(false),
                loadSyncStatus(),
              ]);
              setEntityDetail(detail);
              scheduleAutoSync();
            }}
            onArchiveEntity={handleArchiveEntity}
            onDeleteEntity={handleDeleteEntity}
            onToggleType={handleToggleType}
            onRecordFact={handleRecordFact}
            onUpdateFact={handleUpdateFact}
            onRetractFact={handleRetractFact}
            onUpdatePredicate={handleUpdatePredicate}
            onAddAttachment={handleAddAttachment}
            onDeleteAttachment={handleDeleteAttachment}
            onQuickCreateEntity={handleQuickCreateEntity}
            onOpenJournalDay={(dayKey) => {
              openJournalForDay(dayKey).catch(() => {});
            }}
            onOpenJournalStream={() => {
              openInTab({ view: "journal" });
              setJournalJumpTodayTick((t) => t + 1);
            }}
            onSyncJournalNextcloud={handleSyncJournalNextcloud}
            journalNextcloudSyncing={journalNextcloudSyncing}
            journalNextcloudFeedback={journalNextcloudFeedback}
            onDismissJournalNextcloudFeedback={() => setJournalNextcloudFeedback(null)}
            dailyRefreshTick={dailyRefreshTick}
            findInNoteTick={findInNoteTick}
            onSelectEntity={(id) => openInTab({ view: "entity", entityId: id })}
            onOpenType={(typeId) => openInTab({ view: "types", typeId })}
            onOpenTypeInSplit={(typeId) => setSplitNav({ view: "types", typeId })}
            onNewObjectForType={(typeId, opts) => {
              setNewDialogTypeIds([typeId]);
              setNewDialogInitialTitle(opts?.initialTitle ?? "");
              setNewDialogInitialDate(opts?.initialDate);
              setNewDialogInitialPropValues(opts?.initialPropValues);
              setNewDialogStayOnCurrent(Boolean(opts?.stayOnCurrent));
              setNewDialogCompactComm(Boolean(opts?.compactCommunication));
              setNewDialogKind("object");
            }}
            onWorkspaceMutated={() => {
              loadWorkspace(false).catch(() => {});
              loadSyncStatus().catch(() => {});
              scheduleAutoSync();
            }}
            onEmbeddedObjectRelocated={() => {
              reloadAll().catch(() => {});
              scheduleAutoSync();
            }}
            onMoveBlocksToJournalDay={handleMoveBlocksToJournalDay}
            onEnsureJournalDay={ensureJournalDay}
            onJournalDocsMutated={handleJournalDocsMutated}
            onOpenQuickCaptureForEntity={(prefill, onCommit) => {
              inlineCommitCallbackRef.current = onCommit ?? null;
              setQuickPrefill(prefill);
              setQuickOpen(true);
            }}
          />
        )}

        {nav.view === "recent" && overview && (
          <RecentModifiedView
            entities={overview.entities}
            archivedEntities={overview.archivedEntities ?? []}
            types={overview.types}
            favoriteIds={new Set(favoriteIds)}
            onSelectEntity={(id) => openInTab({ view: "entity", entityId: id })}
            onToggleFavorite={toggleFavorite}
          />
        )}

        {nav.view === "timeline" &&
          !(isDesktop && overview && overview.entities.length === 0 && overview.archivedEntities.length === 0) && (
            <DailyTimeline
              entries={timeline}
              entities={overview?.entities ?? []}
              predicates={overview?.predicates ?? []}
              filter={timelineFilter}
              dailyRefreshTick={dailyRefreshTick}
              initialMode={timelineInitialMode}
              initialModeTick={timelineInitialModeTick}
              onChangeFilter={setTimelineFilter}
              onSelectEntity={(id) => openInTab({ view: "entity", entityId: id })}
              onOpenJournalDay={(dayKey) => {
                openJournalForDay(dayKey).catch(() => {});
              }}
              onEnsureJournalDay={ensureJournalDay}
              onJournalDocsMutated={handleJournalDocsMutated}
              onSyncJournalNextcloud={handleSyncJournalNextcloud}
              journalNextcloudSyncing={journalNextcloudSyncing}
              journalNextcloudFeedback={journalNextcloudFeedback}
              onDismissJournalNextcloudFeedback={() => setJournalNextcloudFeedback(null)}
              onUpdateFact={handleUpdateFact}
              onRetractFact={handleRetractFact}
              onOpenQuickCapture={() => {
                inlineCommitCallbackRef.current = null;
                setQuickPrefill("");
                setQuickOpen(true);
              }}
            />
          )}

        {nav.view === "types" && overview && (
          <TypesView
            types={overview.types}
            archivedTypes={overview.archivedTypes ?? []}
            entities={overview.entities}
            predicates={overview.predicates}
            highlightedTypeId={nav.typeId ?? null}
            activeSavedViewId={nav.savedViewId ?? null}
            onClearHighlightedType={() => openInTab({ view: "types" })}
            onCreateType={() => {
              setNewDialogTypeIds([]);
              setNewDialogKind("type");
            }}
            onUpdateType={handleUpdateType}
            onArchiveType={handleArchiveType}
            onDeleteType={handleDeleteType}
            onDeleteEntities={handleDeleteEntities}
            onArchiveEntities={handleArchiveEntities}
            onRemoveTypeFromEntities={handleRemoveTypeFromEntities}
            onCreatePredicate={handleCreatePredicate}
            onUpdatePredicate={handleUpdatePredicate}
            onDeletePredicate={handleDeletePredicate}
            onNewObjectForType={(typeId) => {
              setNewDialogTypeIds([typeId]);
              setNewDialogInitialDate(undefined);
              setNewDialogStayOnCurrent(false);
              setNewDialogKind("object");
            }}
            onSelectEntity={(id) => openInTab({ view: "entity", entityId: id })}
          />
        )}

        {nav.view === "predicates" && overview && (
          <PredicatesView
            predicates={overview.predicates}
            archivedPredicates={overview.archivedPredicates ?? []}
            types={overview.types}
            onCreatePredicate={handleCreatePredicate}
            onUpdatePredicate={handleUpdatePredicate}
            onDeletePredicate={handleDeletePredicate}
          />
        )}
        </main>

        {splitNav && (
          <>
            <div
              className="split-divider"
              role="separator"
              aria-orientation="vertical"
              aria-label={tx("Trennlinie zwischen linker und rechter Ansicht", "Resize split panes")}
              title={tx("Ziehen zum Anpassen · Doppelklick für 50/50", "Drag to resize · Double-click for 50/50")}
              onPointerDown={handleSplitDividerPointerDown}
              onDoubleClick={() => setSplitRatio(0.5)}
            />
            <aside
              className="split-pane"
              data-split-pane="right"
              data-split-active={activeSplitPane === "right" ? "true" : undefined}
              aria-label={tx("Zweite Ansicht (Split-View)", "Secondary Split-View pane")}
              onFocusCapture={() => setFocusedSplitPane("right")}
              onPointerDownCapture={() => setFocusedSplitPane("right")}
            >
              <div className="split-pane-head">
                <SearchableSelect
                  className="split-pane-select"
                  compact
                  value={getTabId(splitNav)}
                  ariaLabel={tx("Ansicht rechts wählen", "Choose right pane view")}
                  searchPlaceholder={tx("Ansicht, Typ oder Objekt suchen…", "Search view, type, or object…")}
                  options={(() => {
                    const opts: SearchableOption[] = [
                      { value: "journal", icon: "📓", label: tx("Fließ-Journal (fortlaufend)", "Journal stream (continuous)"), group: tx("Ansichten", "Views") },
                      { value: "timeline", icon: "📅", label: tx("Tagesprotokoll & Aufgaben", "Daily log & Tasks"), group: tx("Ansichten", "Views") },
                      { value: "recent", icon: "🕒", label: tx("Zuletzt geändert", "Recently modified"), group: tx("Ansichten", "Views") },
                      { value: "types", icon: "🏷️", label: tx("Typen / Datenbanken", "Types / Databases"), group: tx("Ansichten", "Views") },
                      { value: "predicates", icon: "⚙️", label: tx("Eigenschaften", "Properties"), group: tx("Ansichten", "Views") },
                    ];
                    if (overview) {
                      for (const t of overview.types) {
                        opts.push({
                          value: `type:${t.id}`,
                          icon: t.icon,
                          label: t.title,
                          group: tx("Typ-Listen", "Type lists"),
                        });
                      }
                      for (const ent of overview.entities) {
                        opts.push({
                          value: `entity:${ent.id}`,
                          icon: ent.icon,
                          label: ent.title,
                          meta: ent.types[0]?.title,
                          keywords: ent.types.map((t) => t.title).join(" "),
                          group: tx("Objekte", "Objects"),
                        });
                      }
                    }
                    return opts;
                  })()}
                  onChange={(val) => {
                    if (val === "journal") setSplitNav({ view: "journal" });
                    else if (val === "timeline") setSplitNav({ view: "timeline" });
                    else if (val === "recent") setSplitNav({ view: "recent" });
                    else if (val === "types") setSplitNav({ view: "types" });
                    else if (val === "predicates") setSplitNav({ view: "predicates" });
                    else if (val.startsWith("type:")) {
                      setSplitNav({ view: "types", typeId: val.slice("type:".length) });
                    } else if (val.startsWith("entity:")) {
                      setSplitNav({ view: "entity", entityId: val.slice("entity:".length) });
                    }
                  }}
                />
                <div className="split-pane-actions">
                  <button
                    type="button"
                    className="icon-btn"
                    onClick={swapSplitPanes}
                    title={tx("Linke & rechte Ansicht tauschen", "Swap left and right panes")}
                    aria-label={tx("Ansichten tauschen", "Swap panes")}
                  >
                    <ArrowLeftRight size={14} />
                  </button>
                  <button
                    type="button"
                    className="icon-btn"
                    onClick={() => {
                      const right = splitNav;
                      setSplitNav(null);
                      openInTab(right);
                    }}
                    title={tx("Als Hauptansicht öffnen", "Promote to main view")}
                    aria-label={tx("Als Hauptansicht öffnen", "Promote to main view")}
                  >
                    <Maximize2 size={14} />
                  </button>
                  <button
                    type="button"
                    className="icon-btn"
                    onClick={() => setSplitNav(null)}
                    title={tx("Split-View schließen", "Close Split-View")}
                    aria-label={tx("Split-View schließen", "Close Split-View")}
                  >
                    <X size={14} />
                  </button>
                </div>
              </div>
              <div className="split-pane-body">
                {splitNav.view === "journal" && (
                  <JournalStreamView
                    allEntities={overview?.entities ?? []}
                    allTypes={overview?.types ?? []}
                    allPredicates={overview?.predicates ?? []}
                    dailyRefreshTick={dailyRefreshTick}
                    jumpTodayTick={0}
                    findInNoteTick={splitFindInNoteTick}
                    onSelectEntity={(id) => setSplitNav({ view: "entity", entityId: id })}
                    onWorkspaceMutated={() => {
                      loadWorkspace(false).catch(() => {});
                      loadSyncStatus().catch(() => {});
                      scheduleAutoSync();
                    }}
                    onEmbeddedObjectRelocated={() => {
                      reloadAll().catch(() => {});
                      scheduleAutoSync();
                    }}
                    onMoveBlocksToJournalDay={handleMoveBlocksToJournalDay}
                    onEnsureJournalDay={ensureJournalDay}
                    onSaveEntityDoc={async (entityId, docJson) => {
                      await api.updateEntity({ id: entityId, docJson });
                      await loadSyncStatus();
                      scheduleAutoSync();
                    }}
                    onRevisionRestored={async () => {
                      await loadSyncStatus();
                      scheduleAutoSync();
                    }}
                    onAddAttachment={handleAddAttachment}
                    onQuickCreateEntity={handleQuickCreateEntity}
                    onOpenTasksTab={() => setSplitNav({ view: "timeline" })}
                    onSyncJournalNextcloud={handleSyncJournalNextcloud}
                    journalNextcloudSyncing={journalNextcloudSyncing}
                    journalNextcloudFeedback={journalNextcloudFeedback}
                    onDismissJournalNextcloudFeedback={() => setJournalNextcloudFeedback(null)}
                  />
                )}

                {splitNav.view === "entity" && splitEntityDetail && overview && (
                  <EntityView
                    detail={splitEntityDetail}
                    allEntities={overview.entities}
                    allTypes={overview.types}
                    allPredicates={overview.predicates}
                    isFavorite={favoriteIds.includes(splitEntityDetail.entity.id)}
                    onToggleFavorite={() => toggleFavorite(splitEntityDetail.entity.id)}
                    onUpdateEntity={handleUpdateSplitEntity}
                    onRevisionRestored={async (restored) => {
                      const [detail] = await Promise.all([
                        api.getEntityDetail(restored.id),
                        loadWorkspace(false),
                        loadSyncStatus(),
                      ]);
                      setSplitEntityDetail(detail);
                      if (nav.view === "entity" && nav.entityId === restored.id) {
                        setEntityDetail(detail);
                      }
                      scheduleAutoSync();
                    }}
                    onArchiveEntity={handleArchiveEntity}
                    onDeleteEntity={handleDeleteEntity}
                    onToggleType={handleToggleSplitType}
                    onRecordFact={handleRecordFact}
                    onUpdateFact={handleUpdateFact}
                    onRetractFact={handleRetractFact}
                    onUpdatePredicate={handleUpdatePredicate}
                    onAddAttachment={handleAddAttachment}
                    onDeleteAttachment={handleDeleteAttachment}
                    onQuickCreateEntity={handleQuickCreateEntity}
                    onOpenJournalDay={(dayKey) => {
                      ensureJournalDay(dayKey)
                        .then((ent) => {
                          if (ent) setSplitNav({ view: "entity", entityId: ent.id });
                        })
                        .catch(() => {});
                    }}
                    onOpenJournalStream={() => setSplitNav({ view: "journal" })}
                    onSyncJournalNextcloud={handleSyncJournalNextcloud}
                    journalNextcloudSyncing={journalNextcloudSyncing}
                    journalNextcloudFeedback={journalNextcloudFeedback}
                    onDismissJournalNextcloudFeedback={() => setJournalNextcloudFeedback(null)}
                    dailyRefreshTick={dailyRefreshTick}
                    findInNoteTick={splitFindInNoteTick}
                    onSelectEntity={(id) => setSplitNav({ view: "entity", entityId: id })}
                    onOpenType={(typeId) => setSplitNav({ view: "types", typeId })}
                    onOpenTypeInSplit={(typeId) => openInTab({ view: "types", typeId })}
                    onNewObjectForType={(typeId, opts) => {
                      setNewDialogTypeIds([typeId]);
                      setNewDialogInitialTitle(opts?.initialTitle ?? "");
                      setNewDialogInitialDate(opts?.initialDate);
                      setNewDialogInitialPropValues(opts?.initialPropValues);
                      setNewDialogStayOnCurrent(Boolean(opts?.stayOnCurrent));
                      setNewDialogKind("object");
                    }}
                    onWorkspaceMutated={() => {
                      loadWorkspace(false).catch(() => {});
                      loadSyncStatus().catch(() => {});
                      scheduleAutoSync();
                    }}
                    onEmbeddedObjectRelocated={() => {
                      reloadAll().catch(() => {});
                      scheduleAutoSync();
                    }}
                    onMoveBlocksToJournalDay={handleMoveBlocksToJournalDay}
                    onEnsureJournalDay={ensureJournalDay}
                    onJournalDocsMutated={handleJournalDocsMutated}
                    onOpenQuickCaptureForEntity={(prefill, onCommit) => {
                      inlineCommitCallbackRef.current = onCommit ?? null;
                      setQuickPrefill(prefill);
                      setQuickOpen(true);
                    }}
                  />
                )}

                {splitNav.view === "recent" && overview && (
                  <RecentModifiedView
                    entities={overview.entities}
                    archivedEntities={overview.archivedEntities ?? []}
                    types={overview.types}
                    favoriteIds={new Set(favoriteIds)}
                    onSelectEntity={(id) => setSplitNav({ view: "entity", entityId: id })}
                    onToggleFavorite={toggleFavorite}
                  />
                )}

                {splitNav.view === "timeline" && (
                  <DailyTimeline
                    entries={timeline}
                    entities={overview?.entities ?? []}
                    predicates={overview?.predicates ?? []}
                    filter={timelineFilter}
                    dailyRefreshTick={dailyRefreshTick}
                    onChangeFilter={setTimelineFilter}
                    onSelectEntity={(id) => setSplitNav({ view: "entity", entityId: id })}
                    onOpenJournalDay={(dayKey) => {
                      ensureJournalDay(dayKey)
                        .then((ent) => {
                          if (ent) setSplitNav({ view: "entity", entityId: ent.id });
                        })
                        .catch(() => {});
                    }}
                    onEnsureJournalDay={ensureJournalDay}
                    onJournalDocsMutated={handleJournalDocsMutated}
                    onSyncJournalNextcloud={handleSyncJournalNextcloud}
                    journalNextcloudSyncing={journalNextcloudSyncing}
                    journalNextcloudFeedback={journalNextcloudFeedback}
                    onDismissJournalNextcloudFeedback={() => setJournalNextcloudFeedback(null)}
                    onUpdateFact={handleUpdateFact}
                    onRetractFact={handleRetractFact}
                    onOpenQuickCapture={() => {
                      inlineCommitCallbackRef.current = null;
                      setQuickPrefill("");
                      setQuickOpen(true);
                    }}
                  />
                )}

                {splitNav.view === "types" && overview && (
                  <TypesView
                    types={overview.types}
                    archivedTypes={overview.archivedTypes ?? []}
                    entities={overview.entities}
                    predicates={overview.predicates}
                    highlightedTypeId={splitNav.typeId ?? null}
                    activeSavedViewId={splitNav.savedViewId ?? null}
                    onClearHighlightedType={() => setSplitNav({ view: "types" })}
                    onCreateType={() => {
                      setNewDialogTypeIds([]);
                      setNewDialogKind("type");
                    }}
                    onUpdateType={handleUpdateType}
                    onArchiveType={handleArchiveType}
                    onDeleteType={handleDeleteType}
                    onDeleteEntities={handleDeleteEntities}
                    onArchiveEntities={handleArchiveEntities}
                    onRemoveTypeFromEntities={handleRemoveTypeFromEntities}
                    onCreatePredicate={handleCreatePredicate}
                    onUpdatePredicate={handleUpdatePredicate}
                    onDeletePredicate={handleDeletePredicate}
                    onNewObjectForType={(typeId) => {
                      setNewDialogTypeIds([typeId]);
                      setNewDialogInitialTitle("");
                      setNewDialogInitialDate(undefined);
                      setNewDialogInitialPropValues(undefined);
                      setNewDialogStayOnCurrent(false);
                      setNewDialogKind("object");
                    }}
                    onSelectEntity={(id) => setSplitNav({ view: "entity", entityId: id })}
                  />
                )}

                {splitNav.view === "predicates" && overview && (
                  <PredicatesView
                    predicates={overview.predicates}
                    archivedPredicates={overview.archivedPredicates ?? []}
                    types={overview.types}
                    onCreatePredicate={handleCreatePredicate}
                    onUpdatePredicate={handleUpdatePredicate}
                    onDeletePredicate={handleDeletePredicate}
                  />
                )}
              </div>
            </aside>
          </>
        )}
        </div>
      </div>

      <QuickCaptureDialog
        open={quickOpen}
        initialText={quickPrefill}
        onClose={() => {
          setQuickOpen(false);
          inlineCommitCallbackRef.current = null;
        }}
        onCommitted={async (_entry, chip) => {
          inlineCommitCallbackRef.current?.(chip);
          inlineCommitCallbackRef.current = null;
          await reloadAll();
          scheduleAutoSync();
        }}
      />

      <SearchDialog
        open={searchOpen}
        types={overview?.types ?? []}
        entities={overview?.entities ?? []}
        favoriteIds={favoriteIds}
        recentEntityIds={recentVisits
          .map((v) => (v.nav.view === "entity" ? v.nav.entityId : null))
          .filter((id): id is string => Boolean(id))}
        onClose={() => setSearchOpen(false)}
        onSelectEntity={(id) => openInTab({ view: "entity", entityId: id })}
        onCreateObject={(title, typeId) => {
          setNewDialogInitialTitle(title);
          setNewDialogTypeIds(typeId ? [typeId] : []);
          setNewDialogPrioritizedTypeIds([]);
          setNewDialogKind("object");
        }}
      />

      <QuickSwitchOverlay
        open={quickSwitchOpen}
        items={mruItems}
        selectedIndex={quickSwitchIdx}
        onChangeIndex={setQuickSwitchIdx}
        onSelect={(targetNav) => {
          quickSwitchHoldAltRef.current = false;
          setQuickSwitchOpen(false);
          openInTab(targetNav);
        }}
        onClose={() => {
          quickSwitchHoldAltRef.current = false;
          setQuickSwitchOpen(false);
        }}
      />

      <HistoryDialog
        open={historyOpen}
        entries={recentVisits}
        entities={overview?.entities ?? []}
        archivedEntities={overview?.archivedEntities ?? []}
        types={overview?.types ?? []}
        archivedTypes={overview?.archivedTypes ?? []}
        favoriteIds={new Set(favoriteIds)}
        onClose={() => setHistoryOpen(false)}
        onSelectNav={(targetNav) => openInTab(targetNav)}
        onClearHistory={() => setRecentVisits([])}
      />

      {overview && (
        <ExportDialog
          open={exportOpen}
          entities={overview.entities}
          predicates={overview.predicates}
          activeEntityId={nav.view === "entity" ? nav.entityId : undefined}
          onClose={() => setExportOpen(false)}
          onRestored={async () => {
            await reloadAll();
            scheduleAutoSync();
          }}
        />
      )}

      <TrashDialog
        open={trashOpen}
        onClose={() => setTrashOpen(false)}
        onRestored={async (entityId) => {
          await reloadAll();
          scheduleAutoSync();
          openInTab({ view: "entity", entityId });
        }}
        onChanged={async () => {
          await reloadAll();
          scheduleAutoSync();
        }}
      />

      {!isDesktop && (
        <OfflineStatusBar
          onSynced={async () => {
            await reloadAll();
          }}
          onWorkspaceSwitched={async () => {
            setEntityDetail(null);
            setOverview(null);
            await reloadAll();
          }}
        />
      )}

      {newDialogKind && overview && (
        <NewEntityDialog
          open={true}
          kind={newDialogKind}
          types={overview.types}
          predicates={overview.predicates}
          entities={overview.entities}
          initialTypeIds={newDialogTypeIds}
          initialTitle={newDialogInitialTitle}
          initialDate={newDialogInitialDate}
          initialPropValues={newDialogInitialPropValues}
          prioritizedTypeIds={newDialogPrioritizedTypeIds}
          compactCommunication={newDialogCompactComm}
          submitLabel={newDialogSubmitLabel}
          onInlineEntityCreated={() => {
            loadWorkspace(false).catch(() => {});
            loadSyncStatus().catch(() => {});
            scheduleAutoSync();
          }}
          onClose={() => {
            setNewDialogKind(null);
            setNewDialogTypeIds([]);
            setNewDialogInitialTitle("");
            setNewDialogInitialDate(undefined);
            setNewDialogInitialPropValues(undefined);
            setNewDialogStayOnCurrent(false);
            setNewDialogCompactComm(false);
            setNewDialogPrioritizedTypeIds([]);
            setNewDialogSubmitLabel(undefined);
            if (pendingQuickCreateResolveRef.current) {
              const resolve = pendingQuickCreateResolveRef.current;
              pendingQuickCreateResolveRef.current = null;
              resolve(null);
            }
          }}
          onCreate={handleCreateEntity}
        />
      )}

      {isDesktop && (
        <ImportAnytypeDialog
          open={importOpen}
          onClose={() => setImportOpen(false)}
          onImported={async () => {
            await reloadAll();
            scheduleAutoSync();
          }}
        />
      )}

      {isDesktop && (
        <ImportObsidianDialog
          open={importObsidianOpen}
          onClose={() => setImportObsidianOpen(false)}
          onImported={async () => {
            await reloadAll();
            scheduleAutoSync();
          }}
        />
      )}

      <ImportBankDialog
        open={importBankOpen}
        onClose={() => setImportBankOpen(false)}
        onImported={async () => {
          await reloadAll();
          scheduleAutoSync();
        }}
        onOpenAccount={(entityId) => openInTab({ view: "entity", entityId })}
      />

      <ImportWhatsappDialog
        open={importWhatsappOpen}
        types={overview?.types ?? []}
        entities={overview?.entities ?? []}
        onClose={() => setImportWhatsappOpen(false)}
        onImported={async () => {
          await reloadAll();
          scheduleAutoSync();
        }}
        onSelectEntity={(entityId) => openInTab({ view: "entity", entityId })}
      />

      <EmailImportDialog
        open={importEmailOpen}
        onClose={() => setImportEmailOpen(false)}
        onImported={async (ids) => {
          await reloadAll();
          scheduleAutoSync();
          if (ids.length === 1) {
            openInTab({ view: "entity", entityId: ids[0] });
          }
        }}
        onOpenImapSettings={() => {
          setSettingsInitialTab("imap");
          setSettingsOpen(true);
        }}
      />

      <CarddavSyncDialog
        open={carddavSyncOpen}
        onClose={() => setCarddavSyncOpen(false)}
        onSynced={async () => {
          if (isDesktop) {
            try {
              await api.triggerSync();
            } catch {
              // ignore
            }
          }
          await reloadAll();
        }}
      />

      {isDesktop && (
        <SyncDialog
          open={syncOpen}
          status={syncStatus}
          syncing={syncing}
          onClose={() => setSyncOpen(false)}
          onStatusUpdated={setSyncStatus}
          onTriggerSync={handleTriggerSync}
        />
      )}

      <HelpDialog
        open={helpOpen}
        shortcuts={shortcuts}
        onOpenShortcuts={() => {
          setHelpOpen(false);
          setShortcutsOpen(true);
        }}
        onClose={() => setHelpOpen(false)}
      />

      <ShortcutsDialog
        open={shortcutsOpen}
        shortcuts={shortcuts}
        onChangeShortcuts={handleUpdateShortcuts}
        onClose={() => setShortcutsOpen(false)}
      />

      <AboutDialog
        open={aboutOpen}
        isDesktop={isDesktop}
        entityCount={overview?.entities.length ?? 0}
        typeCount={overview?.types.length ?? 0}
        predicateCount={overview?.predicates.length ?? 0}
        syncStatus={syncStatus}
        appUpdateVersion={activeAppUpdateVersion}
        onCheckAppUpdates={handleManualCheckUpdates}
        pwaUpdateVersion={!isDesktop ? pwaUpdateVersion : null}
        pwaChecking={pwaChecking}
        pwaUpdating={!isDesktop && pwaUpdating}
        pwaCheckMessage={pwaCheckMessage}
        onCheckPwaUpdate={
          !isDesktop
            ? () => {
                runPwaUpdateCheck(true).catch(() => {});
              }
            : undefined
        }
        onApplyPwaUpdate={!isDesktop ? handleApplyPwaUpdate : undefined}
        onClose={() => setAboutOpen(false)}
      />

      <UpdateDialog
        open={updateOpen}
        isDesktop={isDesktop}
        checking={updateChecking}
        installing={updateInstalling}
        info={updateInfo}
        error={updateError}
        progress={updateProgress}
        prefs={updatePrefs}
        onChangePrefs={handleChangeUpdatePrefs}
        onCheckNow={() => {
          runAppUpdateCheck({ silent: false, allowAutoInstall: false }).catch(() => {});
        }}
        onInstallNow={() => {
          handleInstallAppUpdate().catch(() => {});
        }}
        onSkipVersion={(ver) => {
          handleChangeUpdatePrefs({ ...updatePrefs, skippedVersion: ver });
          setUpdateBannerDismissed(true);
        }}
        onClose={() => setUpdateOpen(false)}
      />

      <SettingsDialog
        open={settingsOpen}
        types={overview?.types ?? []}
        initialTab={settingsInitialTab}
        onClose={() => {
          setSettingsOpen(false);
          setSettingsInitialTab(undefined);
        }}
        onSaved={() => {
          loadSyncStatus();
        }}
      />

      <AssistantDrawer
        open={assistantOpen}
        status={assistantStatus}
        activeEntity={
          nav.view === "entity" && entityDetail
            ? {
                id: entityDetail.entity.id,
                title: entityDetail.entity.title,
                icon: entityDetail.entity.icon,
                isSensitive: entityDetail.properties.some(
                  (p) =>
                    (p.predicate.slug === "sensible-daten" ||
                      p.predicate.slug === "sensitive-data") &&
                    p.latestFact?.valueBool === true,
                ),
              }
            : null
        }
        onClose={() => setAssistantOpen(false)}
        onOpenSettings={() => setSettingsOpen(true)}
        onSelectEntity={(id) => openInTab({ view: "entity", entityId: id })}
        onWorkspaceMutated={async () => {
          if (isDesktop) {
            try {
              await api.triggerSync();
            } catch {
              // ignore
            }
          }
          await Promise.all([
            loadWorkspace(false),
            refreshActiveView(navRef.current, timelineFilterRef.current),
          ]);
        }}
      />
      <RemoteConsoleDialog
        open={remoteOpen}
        types={overview?.types ?? []}
        onClose={() => setRemoteOpen(false)}
        onNavigateEntity={(id) => openInTab({ view: "entity", entityId: id })}
        onDataChanged={async () => {
          await Promise.all([
            loadWorkspace(false),
            refreshActiveView(navRef.current, timelineFilterRef.current),
          ]);
        }}
      />
    </div>
  );
}
