import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Archive,
  ArchiveRestore,
  ArrowLeft,
  ArrowRight,
  CalendarCheck,
  CalendarClock,
  CalendarDays,
  CalendarPlus,
  Camera,
  Check,
  CloudSun,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Columns2,
  Download,
  ExternalLink,
  FileText,
  History,
  Image as ImageIcon,
  Languages,
  LayoutGrid,
  Link2,
  List,
  ListChecks,
  MessageSquarePlus,
  MoreHorizontal,
  Network,
  Pencil,
  Plus,
  Printer,
  RefreshCw,
  ScrollText,
  Search,
  Settings,
  SlidersHorizontal,
  Smartphone,
  Star,
  Tags,
  Trash2,
  UserCheck,
  UserRoundPlus,
  X,
} from "lucide-react";
import { api, isTauriRuntime } from "../api";
import { getIntlLocale, useI18n, type Locale } from "../i18n";
import type {
  AddAttachmentInput,
  AttachmentMeta,
  DayRelatedEntity,
  Entity,
  EntityCarddavStatus,
  EntityDetail,
  EntityListItem,
  EntityRefBadge,
  NextcloudBirthdayStatus,
  PredicateDef,
  PropertySummary,
  RecordFactInput,
  TimelineEntry,
  UpdateFactInput,
  UpdatePredicateInput,
} from "../types";
import { downloadTextFile, formatDateTime, formatFactValue, toLocalDayKey } from "../utils/format";
import { detectContactForeignLanguage, findLanguageByCode } from "../utils/languages";
import { isBirthdayPredicate } from "../utils/predicatePickers";
import {
  resolveWorkspaceModel,
  saveCachedWorkspaceModel,
  WORKSPACE_MODEL_CHANGED_EVENT,
} from "../utils/workspaceModel";
import { AttachmentsSection } from "./AttachmentsSection";
import { CommunicationTranslationTab, isTranslationPredicate } from "./CommunicationTranslationTab";
import { EmbedObjectCard } from "./EmbedObjectCard";
import { EntityPicker } from "./EntityPicker";
import { FactEditInlineForm } from "./FactEditInlineForm";
import { ModalDialog } from "./ModalDialog";
import { PropertyCard } from "./PropertyCard";
import { PropertyHistoryTab } from "./PropertyHistoryTab";
import { PropertyTable, type BirthdayCalendarControl } from "./PropertyTable";
import { RichEditor } from "./RichEditor";
import { ConflictResolveDialog } from "./ConflictResolveDialog";
import { EntityContactSyncDialog } from "./EntityContactSyncDialog";
import { JournalCommunicationTab } from "./JournalCommunicationTab";
import { JournalInlineTabs, type JournalTabItem } from "./JournalInlineTabs";
import { JournalPhotosStrip, useImmichDayPhotoMeta } from "./JournalPhotosStrip";
import { JournalTasksPanel, useCarryoverTasksCount } from "./JournalTasksPanel";
import {
  describeWmo,
  JournalWeatherBanner,
  JournalWeatherPanel,
  useJournalWeatherMeta,
} from "./JournalWeatherCard";
import { NoteHistoryDialog } from "./NoteHistoryDialog";
import { ObjectGraphView } from "./ObjectGraphView";
import { TimeSeriesDialog } from "./TimeSeriesDialog";

interface EntityViewProps {
  detail: EntityDetail;
  allEntities: EntityListItem[];
  allTypes: EntityRefBadge[];
  allPredicates: PredicateDef[];
  isFavorite?: boolean;
  onToggleFavorite?: () => void;
  onUpdateEntity: (patch: { title?: string; icon?: string; docJson?: Record<string, unknown> }) => Promise<void>;
  onRevisionRestored?: (entity: Entity) => Promise<void>;
  onArchiveEntity: (entityId: string, archived: boolean) => Promise<void>;
  onDeleteEntity: (entityId: string) => Promise<void>;
  onToggleType: (typeId: string) => Promise<void>;
  onRecordFact: (input: RecordFactInput) => Promise<void>;
  onUpdateFact?: (input: UpdateFactInput) => Promise<void>;
  onRetractFact: (factId: string) => Promise<void>;
  onUpdatePredicate?: (input: UpdatePredicateInput) => Promise<void>;
  onAddAttachment: (input: AddAttachmentInput) => Promise<AttachmentMeta>;
  onDeleteAttachment: (attachmentId: string) => Promise<void>;
  onQuickCreateEntity: (
    title: string,
    opts?: {
      inTaskItem?: boolean;
      typeIds?: string[];
      initialDate?: string;
      initialPropValues?: Record<string, string>;
    },
  ) => Promise<Entity | null>;
  onOpenJournalDay?: (dayKey: string) => void;
  onOpenJournalStream?: () => void;
  onSyncJournalNextcloud?: () => Promise<void>;
  journalNextcloudSyncing?: boolean;
  journalNextcloudFeedback?: { ok: boolean; text: string } | null;
  onDismissJournalNextcloudFeedback?: () => void;
  dailyRefreshTick?: number;
  findInNoteTick?: number;
  onOpenQuickCaptureForEntity: (prefill: string, onCommitted?: (text: string) => void) => void;
  onSelectEntity: (entityId: string) => void;
  onOpenType?: (typeId: string) => void;
  onOpenTypeInSplit?: (typeId: string) => void;
  onNewObjectForType?: (
    typeId: string,
    opts?: {
      initialDate?: string;
      initialTitle?: string;
      initialPropValues?: Record<string, string>;
      stayOnCurrent?: boolean;
      compactCommunication?: boolean;
    },
  ) => void;
  onWorkspaceMutated?: () => void;
  onEmbeddedObjectRelocated?: (newDayKey: string) => void;
  onMoveBlocksToJournalDay?: (
    dayKey: string,
    blocks: Record<string, unknown>[],
    sourceEntityId: string,
  ) => Promise<Entity | null>;
  onEnsureJournalDay?: (dayKey: string) => Promise<Entity | null>;
  onJournalDocsMutated?: (updatedEntities: Entity[]) => Promise<void>;
}

const ISO_DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const PROP_VIEW_STORAGE_KEY = "seshat_properties_view_mode";

function loadPropViewMode(): "table" | "cards" {
  try {
    return localStorage.getItem(PROP_VIEW_STORAGE_KEY) === "cards" ? "cards" : "table";
  } catch {
    return "table";
  }
}

function hasPropertyValue(summary: PropertySummary): boolean {
  return (
    summary.latestFact !== null ||
    (summary.predicate.temporalMode === "cumulative" && summary.todaySum !== null)
  );
}

function shiftIsoDay(dayKey: string, deltaDays: number): string {
  const m = ISO_DAY_RE.exec(dayKey);
  if (!m) return dayKey;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + deltaDays);
  return toLocalDayKey(d);
}

function formatIsoDayLong(dayKey: string, locale: Locale): string {
  const m = ISO_DAY_RE.exec(dayKey);
  if (!m) return dayKey;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return new Intl.DateTimeFormat(getIntlLocale(locale), {
    weekday: "long",
    day: "2-digit",
    month: "long",
    year: "numeric",
  }).format(d);
}

function formatIsoDayShort(dayKey: string, locale: Locale): string {
  const m = ISO_DAY_RE.exec(dayKey);
  if (!m) return dayKey;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return new Intl.DateTimeFormat(getIntlLocale(locale), {
    weekday: "short",
    day: "2-digit",
    month: "short",
    year: "numeric",
  }).format(d);
}

function formatIsoDayCompactMobile(dayKey: string, locale: Locale): string {
  const m = ISO_DAY_RE.exec(dayKey);
  if (!m) return dayKey;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return new Intl.DateTimeFormat(getIntlLocale(locale), {
    weekday: "short",
    day: "2-digit",
    month: "2-digit",
  }).format(d);
}

function formatFullTimestamp(iso: string, locale: Locale): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return new Intl.DateTimeFormat(getIntlLocale(locale), {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(d);
}

export function EntityView({
  detail,
  allEntities,
  allTypes,
  allPredicates,
  isFavorite = false,
  onToggleFavorite,
  onUpdateEntity,
  onRevisionRestored,
  onArchiveEntity,
  onDeleteEntity,
  onToggleType,
  onRecordFact,
  onUpdateFact,
  onRetractFact,
  onUpdatePredicate,
  onAddAttachment,
  onDeleteAttachment,
  onQuickCreateEntity,
  onOpenJournalDay,
  onOpenJournalStream,
  onSyncJournalNextcloud,
  journalNextcloudSyncing = false,
  journalNextcloudFeedback = null,
  onDismissJournalNextcloudFeedback,
  dailyRefreshTick = 0,
  findInNoteTick = 0,
  onOpenQuickCaptureForEntity,
  onSelectEntity,
  onOpenType,
  onOpenTypeInSplit,
  onNewObjectForType,
  onWorkspaceMutated,
  onEmbeddedObjectRelocated,
  onMoveBlocksToJournalDay,
  onEnsureJournalDay,
  onJournalDocsMutated,
}: EntityViewProps) {
  const { locale, tx } = useI18n();
  const { entity, types, properties, recentEvents, backlinks, outgoingLinks, attachments, conflict } = detail;
  const [titleDraft, setTitleDraft] = useState(entity.title);
  const [iconDraft, setIconDraft] = useState(entity.icon);
  const [activeTab, setActiveTab] = useState<string>("notes");
  const [activePredId, setActivePredId] = useState<string | null>(null);
  const [editingRecentFactId, setEditingRecentFactId] = useState<string | null>(null);
  const [propViewMode, setPropViewMode] = useState<"table" | "cards">(loadPropViewMode);
  const [linksViewMode, setLinksViewMode] = useState<"list" | "graph">("list");
  const [hideEmptyProps, setHideEmptyProps] = useState(false);
  const [propFilter, setPropFilter] = useState("");
  const [addPropOpen, setAddPropOpen] = useState(false);
  const [typesModalOpen, setTypesModalOpen] = useState(false);
  const [typeSearch, setTypeSearch] = useState("");
  const [typeHighlightIdx, setTypeHighlightIdx] = useState(0);
  const typeSearchInputRef = useRef<HTMLInputElement | null>(null);
  const [typeMenu, setTypeMenu] = useState<{
    type: EntityRefBadge;
    x: number;
    y: number;
  } | null>(null);
  const [typeMenuFilter, setTypeMenuFilter] = useState("");
  const typeMenuRef = useRef<HTMLDivElement | null>(null);
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [dayFacts, setDayFacts] = useState<TimelineEntry[]>([]);
  const [dayRelated, setDayRelated] = useState<DayRelatedEntity[]>([]);
  const [expandedDayEntityIds, setExpandedDayEntityIds] = useState<Record<string, boolean>>({});
  const [autoFocusDayEntityId, setAutoFocusDayEntityId] = useState<string | null>(null);
  const [expandedRelGroups, setExpandedRelGroups] = useState<Record<string, boolean>>({});
  const [relLinkDrafts, setRelLinkDrafts] = useState<Record<string, string>>({});
  const [relBusyKey, setRelBusyKey] = useState<string | null>(null);
  const [dayTabConfigOpen, setDayTabConfigOpen] = useState(false);
  const [journalMenuOpen, setJournalMenuOpen] = useState(false);
  const [carryoverCountOverride, setCarryoverCountOverride] = useState<number | null>(null);
  const journalMenuRef = useRef<HTMLDivElement | null>(null);
  const journalDateInputRef = useRef<HTMLInputElement | null>(null);
  const mainInnerRef = useRef<HTMLDivElement | null>(null);
  const stickyHeaderRef = useRef<HTMLElement | null>(null);
  const [modelTick, setModelTick] = useState(0);
  const [bdayStatus, setBdayStatus] = useState<NextcloudBirthdayStatus | null>(null);
  const [bdayBusy, setBdayBusy] = useState(false);
  const [bdayError, setBdayError] = useState<string | null>(null);
  const [carddavStatus, setCarddavStatus] = useState<EntityCarddavStatus | null>(null);
  const [contactSyncOpen, setContactSyncOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [conflictOpen, setConflictOpen] = useState(false);
  const [resolvingQuick, setResolvingQuick] = useState(false);
  const [docOverride, setDocOverride] = useState<{
    tick: number;
    docJson: Record<string, unknown>;
  } | null>(null);
  const [commContactDetail, setCommContactDetail] = useState<EntityDetail | null>(null);
  const insertFactRef = useRef<((text: string) => void) | null>(null);
  const insertImageRef = useRef<((meta: AttachmentMeta, caption?: string) => void) | null>(null);
  const flushSaveRef = useRef<(() => Promise<void>) | null>(null);
  const tabRefs = useRef<Record<string, HTMLButtonElement | null>>({});

  useEffect(() => {
    const onModelChanged = () => setModelTick((v) => v + 1);
    window.addEventListener(WORKSPACE_MODEL_CHANGED_EVENT, onModelChanged);
    return () => window.removeEventListener(WORKSPACE_MODEL_CHANGED_EVENT, onModelChanged);
  }, []);

  useEffect(() => {
    const onCreated = (ev: Event) => {
      const id = (ev as CustomEvent<{ entityId?: string }>).detail?.entityId;
      if (!id) return;
      setExpandedDayEntityIds((prev) => ({ ...prev, [id]: true }));
      setAutoFocusDayEntityId(id);
    };
    window.addEventListener("seshat:day-entity-created", onCreated);
    return () => window.removeEventListener("seshat:day-entity-created", onCreated);
  }, []);

  useEffect(() => {
    if (!autoFocusDayEntityId) return;
    const t = window.setTimeout(() => setAutoFocusDayEntityId(null), 3000);
    return () => window.clearTimeout(t);
  }, [autoFocusDayEntityId]);

  const workspaceModel = useMemo(
    () => resolveWorkspaceModel(allTypes),
    [allTypes, modelTick],
  );

  const typeCounts = useMemo(() => {
    const counts = new Map<string, number>();
    if (types.length === 0) return counts;
    const assignedIds = new Set(types.map((t) => t.id));
    for (const item of allEntities) {
      for (const et of item.types) {
        if (assignedIds.has(et.id)) {
          counts.set(et.id, (counts.get(et.id) ?? 0) + 1);
        }
      }
    }
    return counts;
  }, [allEntities, types]);

  const typeMenuEntities = useMemo(() => {
    if (!typeMenu) return [];
    const tid = typeMenu.type.id;
    const list = allEntities.filter((e) => e.types.some((et) => et.id === tid));
    const looksLikeIsoDates =
      list.length > 1 && list.slice(0, 6).every((e) => ISO_DAY_RE.test(e.title.trim()));
    return list.slice().sort((a, b) =>
      looksLikeIsoDates
        ? b.title.localeCompare(a.title)
        : a.title.localeCompare(b.title, locale === "en" ? "en" : "de", { sensitivity: "base" }),
    );
  }, [allEntities, typeMenu, locale]);

  const filteredTypeMenuEntities = useMemo(() => {
    const q = typeMenuFilter.trim().toLowerCase();
    if (!q) return typeMenuEntities;
    return typeMenuEntities.filter((e) => e.title.toLowerCase().includes(q));
  }, [typeMenuEntities, typeMenuFilter]);

  useEffect(() => {
    setTypeMenu(null);
    setTypeMenuFilter("");
  }, [entity.id]);

  useEffect(() => {
    if (!typeMenu) return;
    const onPointerDown = (e: MouseEvent) => {
      if (typeMenuRef.current && !typeMenuRef.current.contains(e.target as Node)) {
        setTypeMenu(null);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setTypeMenu(null);
      }
    };
    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [typeMenu]);

  const journalTabTypes = useMemo(
    () =>
      workspaceModel.journalTabTypeIds
        .map((id) => allTypes.find((t) => t.id === id))
        .filter((t): t is EntityRefBadge => Boolean(t)),
    [workspaceModel.journalTabTypeIds, allTypes],
  );

  const journalTabTypeIdsKey = useMemo(
    () => journalTabTypes.map((t) => t.id).join(","),
    [journalTabTypes],
  );

  const journalDayKey = ISO_DAY_RE.test(entity.title.trim()) ? entity.title.trim() : null;
  const isJournalEntity = types.some(
    (t) =>
      (workspaceModel.journalTypeId && t.id === workspaceModel.journalTypeId) ||
      t.title.trim().toLowerCase() === "journal",
  );
  const todayKey = toLocalDayKey(new Date());
  const tomorrowKey = shiftIsoDay(todayKey, 1);

  const handleSetPropViewMode = (mode: "table" | "cards") => {
    setPropViewMode(mode);
    try {
      localStorage.setItem(PROP_VIEW_STORAGE_KEY, mode);
    } catch {
      // ignore storage errors
    }
  };

  useEffect(() => {
    setPropFilter("");
    setBdayError(null);
  }, [entity.id]);

  const birthdaySummary = useMemo(
    () =>
      properties.find(
        (p) => isBirthdayPredicate(p.predicate) && Boolean(p.latestFact?.valueText?.trim()),
      ) ?? null,
    [properties],
  );
  const birthdayDate = birthdaySummary?.latestFact?.valueText?.trim() ?? null;

  const isContactLike = useMemo(() => {
    const contactIdSet = new Set(workspaceModel.contactTypeIds);
    const hasContactType = types.some((t) => {
      if (contactIdSet.has(t.id)) return true;
      const n = t.title.trim().toLowerCase();
      return (
        n === "person" ||
        n === "personen" ||
        n === "kontakt" ||
        n === "kontakte" ||
        n === "kontakt / ort" ||
        n === "mensch" ||
        n === "firma" ||
        n === "firmen" ||
        n === "unternehmen" ||
        n === "company" ||
        n === "organisation" ||
        n === "organization" ||
        n === "verein" ||
        n === "behörde" ||
        n === "praxis" ||
        n === "versicherung" ||
        n === "bank"
      );
    });
    const hasCarddavUid = properties.some(
      (p) =>
        (p.predicate.slug === "carddav-uid" || p.predicate.slug === "kontakt-uid") &&
        Boolean(p.latestFact?.valueText?.trim()),
    );
    return hasContactType || hasCarddavUid;
  }, [types, properties, workspaceModel.contactTypeIds]);

  useEffect(() => {
    if (!isContactLike) {
      setCarddavStatus(null);
      return;
    }
    let cancelled = false;
    let retryTimer: number | null = null;
    const delays = [1500, 3000, 6000];

    const loadStatus = (attempt: number) => {
      api
        .getEntityCarddavStatus(entity.id)
        .then((res) => {
          if (!cancelled) setCarddavStatus(res);
        })
        .catch(() => {
          if (cancelled) return;
          // Newly created contacts in Desktop/Android may not be synced to the server yet.
          if (attempt < delays.length) {
            retryTimer = window.setTimeout(() => loadStatus(attempt + 1), delays[attempt]);
          } else {
            setCarddavStatus(null);
          }
        });
    };

    loadStatus(0);
    return () => {
      cancelled = true;
      if (retryTimer !== null) window.clearTimeout(retryTimer);
    };
  }, [entity.id, entity.updatedAt, isContactLike]);

  useEffect(() => {
    if (!birthdayDate) {
      setBdayStatus(null);
      return;
    }
    let cancelled = false;
    api
      .getNextcloudBirthdayStatus(entity.id)
      .then((res) => {
        if (!cancelled) setBdayStatus(res);
      })
      .catch(() => {
        if (!cancelled) setBdayStatus(null);
      });
    return () => {
      cancelled = true;
    };
  }, [entity.id, birthdayDate]);

  const handleSyncBirthday = async () => {
    if (!birthdayDate || bdayBusy) return;
    setBdayBusy(true);
    setBdayError(null);
    try {
      const res = await api.syncNextcloudBirthday(entity.id, {
        date: birthdayDate,
        title: titleDraft.trim() || entity.title,
        typeNames: types.map((t) => t.title),
      });
      setBdayStatus(res);
    } catch (err) {
      setBdayError(err instanceof Error ? err.message : String(err));
    } finally {
      setBdayBusy(false);
    }
  };

  const handleRemoveBirthday = async () => {
    if (bdayBusy) return;
    setBdayBusy(true);
    setBdayError(null);
    try {
      const res = await api.deleteNextcloudBirthday(entity.id);
      setBdayStatus(res);
    } catch (err) {
      setBdayError(err instanceof Error ? err.message : String(err));
    } finally {
      setBdayBusy(false);
    }
  };

  const bdayOutOfSync = Boolean(
    bdayStatus?.synced && bdayStatus.date && birthdayDate && bdayStatus.date !== birthdayDate,
  );

  const birthdayCalendarControl: BirthdayCalendarControl | undefined = birthdayDate
    ? {
        status: bdayStatus,
        busy: bdayBusy,
        outOfSync: bdayOutOfSync,
        onSync: () => {
          handleSyncBirthday().catch(() => {});
        },
        onRemove: () => {
          handleRemoveBirthday().catch(() => {});
        },
      }
    : undefined;

  const { visibleProperties, filledPropCount, emptyPropCount, shownPropTotal } = useMemo(() => {
    const filled: PropertySummary[] = [];
    const empty: PropertySummary[] = [];
    const hiddenEmpty: PropertySummary[] = [];
    for (const p of properties) {
      if (hasPropertyValue(p)) filled.push(p);
      else if (p.predicate.hideWhenEmpty) hiddenEmpty.push(p);
      else empty.push(p);
    }
    const ordered = hideEmptyProps ? filled : [...filled, ...empty];
    const q = propFilter.trim().toLowerCase();
    const searchPool = q ? [...ordered, ...hiddenEmpty] : ordered;
    const filtered = q
      ? searchPool.filter((p) => {
          if (p.predicate.title.toLowerCase().includes(q)) return true;
          if (p.latestFact) {
            const val = formatFactValue(p.latestFact, p.predicate).toLowerCase();
            if (val.includes(q)) return true;
            if (p.latestFact.note?.toLowerCase().includes(q)) return true;
            if (p.latestFact.valueEntityId) {
              const linked = allEntities.find((e) => e.id === p.latestFact?.valueEntityId);
              if (linked?.title.toLowerCase().includes(q)) return true;
            }
          }
          return false;
        })
      : ordered;
    return {
      visibleProperties: filtered,
      filledPropCount: filled.length,
      emptyPropCount: empty.length,
      shownPropTotal: filled.length + empty.length,
    };
  }, [properties, hideEmptyProps, propFilter, allEntities]);

  const totalLinksCount = outgoingLinks.length + backlinks.length;

  // Dynamic relation tabs for ALL objects (both outgoing 1:1 / 1:N and incoming reverse relations)
  // Strictly respects each predicate's `showAsTab` flag so non-tab entity_ref fields don't clutter tabs.
  const objectRelationTabs = useMemo(() => {
    const out: {
      key: string;
      direction: "out" | "in";
      predicate: PredicateDef;
      label: string;
      icon: string;
      cardinalityLabel: string;
      items: { entity: EntityRefBadge; factId: string | null }[];
      selectableEntities: EntityListItem[];
      createTypeIds: string[];
      createTypeLabel: string | null;
    }[] = [];

    const entityById = new Map<string, EntityListItem>();
    for (const e of allEntities) entityById.set(e.id, e);
    const typeById = new Map<string, EntityRefBadge>();
    for (const t of allTypes) typeById.set(t.id, t);
    const myTypeIds = new Set(types.map((t) => t.id));

    // 1. Outgoing entity_ref relations on this object (only when `showAsTab` is enabled)
    for (const prop of properties) {
      const pred = prop.predicate;
      if (pred.valueType !== "entity_ref" || !pred.showAsTab) continue;
      const isMany = pred.cardinality === "many";
      const items: { entity: EntityRefBadge; factId: string | null }[] = [];
      const seenTargetIds = new Set<string>();

      if (isMany) {
        for (const f of prop.recentFacts) {
          if (!f.valueEntityId || f.retractedAt || seenTargetIds.has(f.valueEntityId)) continue;
          const target = entityById.get(f.valueEntityId);
          if (!target) continue;
          seenTargetIds.add(target.id);
          items.push({
            entity: { id: target.id, title: target.title, icon: target.icon, color: target.color },
            factId: f.id,
          });
        }
      } else if (prop.latestFact?.valueEntityId) {
        const target = entityById.get(prop.latestFact.valueEntityId);
        if (target) {
          seenTargetIds.add(target.id);
          items.push({
            entity: { id: target.id, title: target.title, icon: target.icon, color: target.color },
            factId: prop.latestFact.id,
          });
        }
      }

      const targetTypeIds =
        pred.targetTypeIds && pred.targetTypeIds.length > 0
          ? pred.targetTypeIds
          : pred.targetTypeId
            ? [pred.targetTypeId]
            : [];
      const primaryTargetType =
        targetTypeIds.length === 1 ? typeById.get(targetTypeIds[0]) : undefined;
      const selectableEntities = allEntities.filter((cand) => {
        if (cand.id === entity.id) return false;
        if (isMany && seenTargetIds.has(cand.id)) return false;
        if (targetTypeIds.length > 0) {
          return cand.types.some((t) => targetTypeIds.includes(t.id));
        }
        return true;
      });

      out.push({
        key: `relout:${pred.id}`,
        direction: "out",
        predicate: pred,
        label: pred.title,
        icon: pred.icon,
        cardinalityLabel: isMany ? "1:N" : "1:1",
        items,
        selectableEntities,
        createTypeIds: targetTypeIds,
        createTypeLabel: primaryTargetType ? primaryTargetType.title : null,
      });
    }

    // 2. Incoming structured fact relations pointing TO this object (only when `showAsTab` is enabled)
    const incomingByPred = new Map<
      string,
      { predicate: PredicateDef; items: { entity: EntityRefBadge; factId: string | null }[] }
    >();
    for (const bl of backlinks) {
      if (bl.sourceKind !== "fact" || !bl.predicate || !bl.predicate.showAsTab) continue;
      const pid = bl.predicate.id;
      let bucket = incomingByPred.get(pid);
      if (!bucket) {
        bucket = { predicate: bl.predicate, items: [] };
        incomingByPred.set(pid, bucket);
      }
      if (!bucket.items.some((x) => x.entity.id === bl.sourceEntity.id)) {
        bucket.items.push({ entity: bl.sourceEntity, factId: bl.factId });
      }
    }

    // Also include empty incoming relation tabs for predicates marked `showAsTab` whose targetTypeIds match this entity
    for (const pred of allPredicates) {
      if (pred.valueType !== "entity_ref" || !pred.showAsTab) continue;
      if (incomingByPred.has(pred.id)) continue;
      const targetTypeIds =
        pred.targetTypeIds && pred.targetTypeIds.length > 0
          ? pred.targetTypeIds
          : pred.targetTypeId
            ? [pred.targetTypeId]
            : [];
      if (targetTypeIds.length > 0 && targetTypeIds.some((tid) => myTypeIds.has(tid))) {
        incomingByPred.set(pred.id, { predicate: pred, items: [] });
      }
    }

    for (const { predicate: pred, items } of incomingByPred.values()) {
      const sourceTypeIds =
        pred.defaultForTypeIds && pred.defaultForTypeIds.length > 0
          ? pred.defaultForTypeIds
          : pred.defaultForTypeId
            ? [pred.defaultForTypeId]
            : [];
      const primarySourceType = sourceTypeIds.length > 0 ? typeById.get(sourceTypeIds[0]) : undefined;
      const singleSourceType =
        sourceTypeIds.length === 1 ? typeById.get(sourceTypeIds[0]) : undefined;
      const label =
        pred.inverseLabel?.trim() ||
        (primarySourceType ? primarySourceType.title : pred.title);
      const icon = primarySourceType?.icon || pred.icon;
      const linkedSourceIds = new Set(items.map((x) => x.entity.id));
      const selectableEntities = allEntities.filter((cand) => {
        if (cand.id === entity.id || linkedSourceIds.has(cand.id)) return false;
        if (sourceTypeIds.length > 0) {
          return cand.types.some((t) => sourceTypeIds.includes(t.id));
        }
        return true;
      });

      out.push({
        key: `relin:${pred.id}`,
        direction: "in",
        predicate: pred,
        label,
        icon,
        cardinalityLabel: "1:N",
        items,
        selectableEntities,
        createTypeIds: sourceTypeIds,
        createTypeLabel: singleSourceType ? singleSourceType.title : null,
      });
    }

    return out;
  }, [properties, backlinks, allPredicates, allEntities, allTypes, types, entity.id]);

  // Dynamic property history tabs for non-relation properties with `showAsTab` enabled (e.g. Beobachtung, Futtermenge)
  const objectPropertyTabs = useMemo(
    () =>
      properties
        .filter(
          (p) =>
            p.predicate.valueType !== "entity_ref" &&
            !p.predicate.formula?.trim() &&
            p.predicate.showAsTab,
        )
        .map((summary) => ({
          key: `prop:${summary.predicate.id}`,
          summary,
        })),
    [properties],
  );

  // If the currently open relation or property tab gets hidden (e.g. showAsTab disabled), return safely to notes
  useEffect(() => {
    if (
      (activeTab.startsWith("relout:") || activeTab.startsWith("relin:")) &&
      !objectRelationTabs.some((t) => t.key === activeTab)
    ) {
      setActiveTab("notes");
    } else if (
      activeTab.startsWith("prop:") &&
      !objectPropertyTabs.some((t) => t.key === activeTab)
    ) {
      setActiveTab("notes");
    }
  }, [activeTab, objectRelationTabs, objectPropertyTabs]);

  const immichMeta = useImmichDayPhotoMeta(journalDayKey);
  const weatherMeta = useJournalWeatherMeta(journalDayKey);
  const weatherEnabled = Boolean(weatherMeta.data?.configured && weatherMeta.data?.enabled);
  const carryoverCountRaw = useCarryoverTasksCount(
    journalDayKey && onEnsureJournalDay ? journalDayKey : null,
    dailyRefreshTick,
  );
  const carryoverCount = carryoverCountOverride ?? carryoverCountRaw;

  useEffect(() => {
    setCarryoverCountOverride(null);
  }, [journalDayKey, dailyRefreshTick]);

  useEffect(() => {
    if (!journalMenuOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (journalMenuRef.current && !journalMenuRef.current.contains(e.target as Node)) {
        setJournalMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setJournalMenuOpen(false);
    };
    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [journalMenuOpen]);

  const isCommunication = useMemo(
    () =>
      Boolean(
        (workspaceModel.communicationTypeId &&
          types.some((t) => t.id === workspaceModel.communicationTypeId)) ||
          types.some((t) => /^(kommunikation|communication)$/i.test(t.title.trim())),
      ),
    [workspaceModel.communicationTypeId, types],
  );

  const savedTranslationProp = useMemo(
    () => properties.find((p) => isTranslationPredicate(p.predicate)) ?? null,
    [properties],
  );

  const showTranslationTab =
    isCommunication || Boolean(savedTranslationProp?.latestFact?.valueText?.trim());

  useEffect(() => {
    if (activeTab === "translation" && !showTranslationTab) {
      setActiveTab("notes");
    }
  }, [activeTab, showTranslationTab]);

  const commContactRef = useMemo<{ id: string; badge: EntityRefBadge } | null>(() => {
    if (!showTranslationTab) return null;
    const contactProp =
      properties.find((p) => {
        if (p.predicate.valueType !== "entity_ref" || !p.latestFact?.valueEntityId) return false;
        const s = p.predicate.slug.trim().toLowerCase();
        const t = p.predicate.title.trim().toLowerCase();
        return s === "kontakt" || s === "contact" || t === "kontakt" || t === "contact";
      }) ??
      properties.find((p) => p.predicate.valueType === "entity_ref" && Boolean(p.latestFact?.valueEntityId));
    const cid = contactProp?.latestFact?.valueEntityId;
    if (!cid) return null;
    const found = allEntities.find((e) => e.id === cid);
    return {
      id: cid,
      badge: found
        ? { id: found.id, title: found.title, icon: found.icon, color: found.color }
        : { id: cid, title: "Kontakt", icon: "👤", color: null },
    };
  }, [showTranslationTab, properties, allEntities]);

  const commDirectionValue = useMemo<"von" | "an" | "">(() => {
    if (!showTranslationTab) return "";
    const dirProp = properties.find((p) => {
      const s = p.predicate.slug.trim().toLowerCase();
      const t = p.predicate.title.trim().toLowerCase();
      return s === "richtung" || s === "direction" || t === "richtung" || t === "direction";
    });
    const raw = (dirProp?.latestFact?.valueText ?? "").trim().toLowerCase();
    if (raw === "von" || raw === "from" || raw === "eingehend" || raw === "incoming") return "von";
    if (raw === "an" || raw === "to" || raw === "ausgehend" || raw === "outgoing") return "an";
    return "";
  }, [showTranslationTab, properties]);

  useEffect(() => {
    const cid = commContactRef?.id ?? null;
    if (!cid || !showTranslationTab) {
      setCommContactDetail(null);
      return;
    }
    let cancelled = false;
    api
      .getEntityDetail(cid)
      .then((d) => {
        if (!cancelled) setCommContactDetail(d);
      })
      .catch(() => {
        if (!cancelled) setCommContactDetail(null);
      });
    return () => {
      cancelled = true;
    };
  }, [commContactRef?.id, showTranslationTab]);

  const detectedContactLang = useMemo(
    () => detectContactForeignLanguage(commContactDetail),
    [commContactDetail],
  );

  const translationTabBadge = useMemo(() => {
    const savedText = savedTranslationProp?.latestFact?.valueText?.trim();
    const meta = savedTranslationProp?.latestFact?.metaJson;
    const savedTargetCode =
      meta && typeof meta === "object" && typeof (meta as Record<string, unknown>).targetLang === "string"
        ? ((meta as Record<string, unknown>).targetLang as string)
        : null;
    if (savedText) {
      const opt = findLanguageByCode(savedTargetCode);
      return opt ? opt.flag : "✓";
    }
    if (detectedContactLang) {
      return detectedContactLang.lang.flag;
    }
    return null;
  }, [savedTranslationProp, detectedContactLang]);

  const tabOrder: string[] = journalDayKey
    ? [
        "notes",
        ...(showTranslationTab ? ["translation"] : []),
        ...journalTabTypes.map((t) => `daytype:${t.id}`),
        ...(immichMeta.configured ? ["photos"] : []),
        ...(weatherEnabled ? ["weather"] : []),
        ...(onEnsureJournalDay ? ["carryover"] : []),
        ...objectRelationTabs.map((r) => r.key),
        ...objectPropertyTabs.map((p) => p.key),
        "media",
        "properties",
        "links",
        "daylog",
      ]
    : [
        "notes",
        ...(showTranslationTab ? ["translation"] : []),
        ...objectRelationTabs.map((r) => r.key),
        ...objectPropertyTabs.map((p) => p.key),
        "media",
        "properties",
        "links",
      ];
  const handleTabKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const curIdx = Math.max(0, tabOrder.indexOf(activeTab));
    let nextTab: string | null = null;
    if (e.key === "ArrowRight") nextTab = tabOrder[(curIdx + 1) % tabOrder.length];
    else if (e.key === "ArrowLeft")
      nextTab = tabOrder[(curIdx - 1 + tabOrder.length) % tabOrder.length];
    else if (e.key === "Home") nextTab = tabOrder[0];
    else if (e.key === "End") nextTab = tabOrder[tabOrder.length - 1];
    if (!nextTab) return;
    e.preventDefault();
    setActiveTab(nextTab);
    tabRefs.current[nextTab]?.focus();
  };

  useEffect(() => {
    setActiveTab("notes");
    setHistoryOpen(false);
    setConflictOpen(false);
    setDocOverride(null);
    setExpandedDayEntityIds({});
    setExpandedRelGroups({});
    setDayTabConfigOpen(false);
    setJournalMenuOpen(false);
  }, [entity.id]);

  useEffect(() => {
    if (findInNoteTick > 0) {
      setActiveTab("notes");
    }
  }, [findInNoteTick]);

  useEffect(() => {
    setTitleDraft(entity.title);
    setIconDraft(entity.icon);
  }, [entity.id, entity.title, entity.icon]);

  useEffect(() => {
    if (!journalDayKey) {
      setDayFacts([]);
      return;
    }
    const m = ISO_DAY_RE.exec(journalDayKey);
    if (!m) return;
    const fromIso = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 0, 0, 0, 0).toISOString();
    const toIso = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 23, 59, 59, 999).toISOString();
    let cancelled = false;
    api
      .listTimelineFiltered({ from: fromIso, to: toIso, limit: 100 })
      .then((entries) => {
        if (!cancelled) setDayFacts(entries);
      })
      .catch(() => {
        if (!cancelled) setDayFacts([]);
      });
    return () => {
      cancelled = true;
    };
  }, [journalDayKey, dailyRefreshTick]);

  // Load date-matched related objects for configured Journal day tabs (e.g. Kommunikation, Überweisungen)
  useEffect(() => {
    if (!journalDayKey || !journalTabTypeIdsKey) {
      setDayRelated([]);
      return;
    }
    const ids = journalTabTypeIdsKey.split(",").filter(Boolean);
    let cancelled = false;
    api
      .listDayRelatedEntities(journalDayKey, ids)
      .then((items) => {
        if (!cancelled) setDayRelated(items);
      })
      .catch(() => {
        if (!cancelled) setDayRelated([]);
      });
    return () => {
      cancelled = true;
    };
  }, [journalDayKey, journalTabTypeIdsKey, dailyRefreshTick]);

  const toggleJournalTabType = (typeId: string) => {
    const nextIds = workspaceModel.journalTabTypeIds.includes(typeId)
      ? workspaceModel.journalTabTypeIds.filter((id) => id !== typeId)
      : [...workspaceModel.journalTabTypeIds, typeId];
    const nextModel = {
      journalTypeId: workspaceModel.journalTypeId,
      communicationTypeId: workspaceModel.communicationTypeId,
      contactTypeIds: workspaceModel.contactTypeIds,
      journalTabTypeIds: nextIds,
    };
    saveCachedWorkspaceModel(nextModel, true);
    api.updateServerSettings({ workspaceModel: nextModel }).catch(() => {
      // Cached locally even if offline
    });
    if (activeTab === `daytype:${typeId}` && !nextIds.includes(typeId)) {
      setActiveTab("notes");
    }
  };

  const activeSummary: PropertySummary | null = activePredId
    ? properties.find((p) => p.predicate.id === activePredId) ??
      (() => {
        const pred = allPredicates.find((p) => p.id === activePredId);
        if (!pred) return null;
        return {
          predicate: pred,
          latestFact: null,
          previousFact: null,
          delta: null,
          deltaPct: null,
          todaySum: pred.temporalMode === "cumulative" ? 0 : null,
          minValue: null,
          maxValue: null,
          avgValue: null,
          totalCount: 0,
          sparkline: [],
          dailyBuckets: [],
          recentFacts: [],
        };
      })()
    : null;

  const assignedTypeIds = new Set(types.map((t) => t.id));
  const shownPredIds = new Set(
    properties
      .filter((p) => hasPropertyValue(p) || !p.predicate.hideWhenEmpty)
      .map((p) => p.predicate.id),
  );
  const availablePredicates = allPredicates.filter((p) => !shownPredIds.has(p.id));
  const filteredModalTypes = allTypes
    .filter((t) => {
      const q = typeSearch.trim().toLowerCase();
      return !q || t.title.toLowerCase().includes(q);
    })
    .sort((a, b) => {
      const q = typeSearch.trim().toLowerCase();
      if (q) {
        const aPrefix = a.title.toLowerCase().startsWith(q) ? 0 : 1;
        const bPrefix = b.title.toLowerCase().startsWith(q) ? 0 : 1;
        if (aPrefix !== bPrefix) return aPrefix - bPrefix;
      } else {
        const aActive = assignedTypeIds.has(a.id) ? 0 : 1;
        const bActive = assignedTypeIds.has(b.id) ? 0 : 1;
        if (aActive !== bActive) return aActive - bActive;
      }
      return a.title.localeCompare(b.title, "de");
    });

  useEffect(() => {
    setTypeHighlightIdx(0);
  }, [typeSearch, typesModalOpen]);

  useEffect(() => {
    if (!typesModalOpen) return;
    const raf = window.requestAnimationFrame(() => typeSearchInputRef.current?.focus());
    return () => window.cancelAnimationFrame(raf);
  }, [typesModalOpen]);

  const [linkCopied, setLinkCopied] = useState(false);
  const linkCopiedTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (linkCopiedTimerRef.current !== null) {
        window.clearTimeout(linkCopiedTimerRef.current);
      }
    };
  }, []);

  const handleCopyObjectLink = async () => {
    let baseUrl = "";
    if (!isTauriRuntime() && typeof window !== "undefined" && window.location.origin.startsWith("http")) {
      baseUrl = window.location.origin;
    } else {
      try {
        const status = await api.getSyncStatus();
        if (status.serverUrl && status.serverUrl.trim().startsWith("http")) {
          baseUrl = status.serverUrl.trim().replace(/\/+$/, "");
        }
      } catch {
        // offline fallback below
      }
    }

    const plainUrl = baseUrl
      ? `${baseUrl}/?entity=${encodeURIComponent(entity.id)}`
      : `seshat://entity/${entity.id}`;
    const esc = (s: string) =>
      s
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");
    const iconStr = entity.icon || "📄";
    const mentionHtml = `<span data-type="seshat-mention" data-id="${esc(entity.id)}" data-label="${esc(entity.title)}" data-icon="${esc(iconStr)}">${esc(iconStr)} ${esc(entity.title)}</span>`;

    let copied = false;
    try {
      if (typeof ClipboardItem !== "undefined" && navigator.clipboard?.write) {
        await navigator.clipboard.write([
          new ClipboardItem({
            "text/html": new Blob([mentionHtml], { type: "text/html" }),
            "text/plain": new Blob([plainUrl], { type: "text/plain" }),
          }),
        ]);
        copied = true;
      }
    } catch {
      // fall back to writeText below
    }
    if (!copied) {
      try {
        if (navigator.clipboard?.writeText) {
          await navigator.clipboard.writeText(plainUrl);
          copied = true;
        }
      } catch {
        // legacy textarea fallback
      }
    }
    if (!copied) {
      const ta = document.createElement("textarea");
      ta.value = plainUrl;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      try {
        document.execCommand("copy");
        copied = true;
      } finally {
        document.body.removeChild(ta);
      }
    }
    if (copied) {
      setLinkCopied(true);
      if (linkCopiedTimerRef.current !== null) {
        window.clearTimeout(linkCopiedTimerRef.current);
      }
      linkCopiedTimerRef.current = window.setTimeout(() => setLinkCopied(false), 1800);
    }
  };

  const handleOpenHomeScreenShortcut = async () => {
    let baseUrl = "";
    if (!isTauriRuntime() && typeof window !== "undefined" && window.location.origin.startsWith("http")) {
      baseUrl = window.location.origin;
    } else {
      try {
        const status = await api.getSyncStatus();
        if (status.serverUrl && status.serverUrl.trim().startsWith("http")) {
          baseUrl = status.serverUrl.trim().replace(/\/+$/, "");
        }
      } catch {
        // ignore
      }
    }
    if (!baseUrl) {
      window.alert(
        tx(
          "Für eigene Home-Bildschirm-Fenster wird ein verbundener Seshat-Sync-Server (Web/PWA) benötigt.",
          "Pinning separate Home Screen windows requires a connected Seshat sync server (Web/PWA).",
        ),
      );
      return;
    }
    const qs = new URLSearchParams({
      entity: entity.id,
      title: entity.title,
      icon: entity.icon || "📄",
      lang: locale,
    });
    const shortcutUrl = `${baseUrl}/shortcut?${qs.toString()}`;
    if (isTauriRuntime()) {
      await api.openExternalUrl(shortcutUrl);
    } else {
      window.open(shortcutUrl, "_blank", "noopener");
    }
  };

  const handleExportMarkdown = async () => {
    const md = await api.exportEntityMarkdown(entity.id);
    const today = toLocalDayKey(new Date());
    const slug = entity.title.toLowerCase().replace(/[^a-z0-9äöüß-]+/gi, "-");
    downloadTextFile(`${slug}-${today}.md`, md, "text/markdown;charset=utf-8");
  };

  const isCompactJournal = Boolean(journalDayKey && onOpenJournalDay);
  const primaryJournalType = isCompactJournal ? types[0] ?? null : null;

  const journalTabConfigControl = journalDayKey ? (
    <div className="journal-day-tab-config-wrap">
      <button
        type="button"
        className="icon-btn journal-tab-cfg-btn"
        title={tx("Tagesjournal-Tabs konfigurieren (Relationen nach Datum)", "Configure daily journal tabs (relations by date)")}
        aria-label={tx("Tagesjournal-Tabs konfigurieren", "Configure daily journal tabs")}
        onClick={() => setDayTabConfigOpen((v) => !v)}
      >
        <Settings size={14} />
      </button>
      {dayTabConfigOpen && (
        <div className="journal-day-tab-popover" role="dialog" aria-label={tx("Tages-Tabs wählen", "Choose day tabs")}>
          <div className="journal-day-tab-popover-head">
            <strong>{tx("Tagesjournal-Tabs (nach Datum)", "Daily journal tabs (by date)")}</strong>
            <button
              type="button"
              className="icon-btn"
              onClick={() => setDayTabConfigOpen(false)}
              aria-label={tx("Schließen", "Close")}
            >
              <X size={13} />
            </button>
          </div>
          <p className="journal-day-tab-popover-hint">
            {tx(
              "Objekte der ausgewählten Typen mit passendem Datum erscheinen automatisch als eigener Tab.",
              "Objects of selected types matching this date appear automatically as their own tab.",
            )}
          </p>
          <div className="journal-day-tab-popover-list">
            {allTypes
              .filter((t) => t.id !== workspaceModel.journalTypeId)
              .map((t) => {
                const active = workspaceModel.journalTabTypeIds.includes(t.id);
                return (
                  <label key={t.id} className="type-db-col-check">
                    <input
                      type="checkbox"
                      checked={active}
                      onChange={() => toggleJournalTabType(t.id)}
                    />
                    <span>
                      {t.icon} {t.title}
                    </span>
                  </label>
                );
              })}
          </div>
        </div>
      )}
    </div>
  ) : null;

  const tabItems: JournalTabItem[] = [
    {
      key: "notes",
      label: tx("Notizen", "Notes"),
      icon: <FileText size={15} />,
    },
    ...(showTranslationTab
      ? [
          {
            key: "translation",
            label: tx("Übersetzung", "Translation"),
            icon: <Languages size={15} />,
            badge: translationTabBadge ?? undefined,
            title: detectedContactLang
              ? tx(
                  `Zweisprachige Ansicht & Übersetzung (${detectedContactLang.lang.nameDe} erkannt)`,
                  `Bilingual view & translation (${detectedContactLang.lang.nameEn} detected)`,
                )
              : tx(
                  "Zweisprachige Ansicht & Übersetzung dieser Kommunikation",
                  "Bilingual view & translation for this communication",
                ),
          },
        ]
      : []),
    ...(journalDayKey
      ? journalTabTypes.map((jt) => {
          const count = dayRelated.filter((item) => item.typeIds.includes(jt.id)).length;
          return {
            key: `daytype:${jt.id}`,
            label: jt.title,
            icon: <span>{jt.icon}</span>,
            badge: count,
          };
        })
      : []),
    ...(journalDayKey && immichMeta.configured
      ? [
          {
            key: "photos",
            label: tx("Fotos", "Photos"),
            icon: <Camera size={15} />,
            badge: immichMeta.count,
            title: tx("Immich-Fotos von diesem Tag anzeigen", "View Immich photos from this day"),
          },
        ]
      : []),
    ...(journalDayKey && weatherEnabled
      ? [
          {
            key: "weather",
            label: tx("Wetter", "Weather"),
            icon: <CloudSun size={15} />,
            badge: (() => {
              const s =
                weatherMeta.data?.dayKind === "past"
                  ? weatherMeta.data?.actual
                  : weatherMeta.data?.liveForecast;
              if (!s) return undefined;
              const ic = describeWmo(s.weatherCode, locale).icon;
              return `${ic}${s.tempMax !== null ? ` ${Math.round(s.tempMax)}°` : ""}`;
            })(),
            title: tx(
              "Wettervorhersage, DWD-Regenradar & Prognose-Abgleich anzeigen",
              "View weather forecast, DWD rain radar & forecast comparison",
            ),
          },
        ]
      : []),
    ...(journalDayKey && onEnsureJournalDay
      ? [
          {
            key: "carryover",
            label: tx("Offen", "Open"),
            icon: <ListChecks size={15} />,
            badge: carryoverCount,
            hasOpen: carryoverCount > 0,
            title: tx(
              "Offene Aufgaben aus vorherigen Tagen einblenden & übernehmen",
              "Show & carry over open tasks from previous days",
            ),
          },
        ]
      : []),
    ...objectRelationTabs.map((relTab) => ({
      key: relTab.key,
      label: relTab.label,
      icon: <span>{relTab.icon}</span>,
      badge: relTab.items.length,
      title:
        relTab.direction === "out"
          ? `${relTab.predicate.title} (${relTab.cardinalityLabel})`
          : `${relTab.label} ← ${relTab.predicate.title} (${relTab.cardinalityLabel})`,
    })),
    ...objectPropertyTabs.map(({ key: propKey, summary: propSum }) => ({
      key: propKey,
      label: propSum.predicate.title,
      icon: <span>{propSum.predicate.icon}</span>,
      badge: propSum.totalCount,
      title: tx(
        `${propSum.predicate.title}-Verlauf & Schnelleingabe`,
        `${propSum.predicate.title} history & quick entry`,
      ),
    })),
    {
      key: "media",
      label: tx("Bilder & Anhänge", "Media & Files"),
      icon: <ImageIcon size={15} />,
      badge: attachments.length,
    },
    {
      key: "properties",
      label: tx("Eigenschaften", "Properties"),
      icon: <SlidersHorizontal size={15} />,
      badge: shownPropTotal,
    },
    {
      key: "links",
      label: tx("Verknüpfungen", "Links"),
      icon: <Link2 size={15} />,
      badge: totalLinksCount,
    },
    ...(journalDayKey
      ? [
          {
            key: "daylog",
            label: tx("Protokolliert", "Logged"),
            icon: <CalendarClock size={15} />,
            badge: dayFacts.length,
          },
        ]
      : []),
  ];

  const entityTabsBar = (
    <JournalInlineTabs
      tabs={tabItems}
      activeTab={activeTab}
      onSelectTab={setActiveTab}
      onKeyDown={handleTabKeyDown}
      tabRefs={tabRefs}
    />
  );

  const handleLogCommunicationForContact = () => {
    if (!workspaceModel.communicationTypeId || !onNewObjectForType) return;
    const commTypeId = workspaceModel.communicationTypeId;
    const contactPred =
      allPredicates.find((p) => {
        if (p.valueType !== "entity_ref") return false;
        const s = p.slug.trim().toLowerCase();
        const t = p.title.trim().toLowerCase();
        return s === "kontakt" || s === "contact" || t === "kontakt" || t === "contact";
      }) ??
      allPredicates.find((p) => {
        if (p.valueType !== "entity_ref") return false;
        const defs =
          p.defaultForTypeIds && p.defaultForTypeIds.length > 0
            ? p.defaultForTypeIds
            : p.defaultForTypeId
              ? [p.defaultForTypeId]
              : [];
        return defs.includes(commTypeId);
      });
    onNewObjectForType(commTypeId, {
      initialDate: todayKey,
      initialPropValues: contactPred ? { [contactPred.id]: entity.id } : undefined,
      stayOnCurrent: false,
      compactCommunication: true,
    });
  };

  const primaryObjectType = types[0] ?? null;

  // Keep `.editor-sticky-head` anchored directly below the sticky object/journal header
  // at any viewport width (1-row desktop bar or 2-row narrow/mobile wrap).
  useEffect(() => {
    const headerEl = stickyHeaderRef.current;
    const containerEl = mainInnerRef.current;
    if (!headerEl || !containerEl) return;
    const syncHeight = () => {
      const h = Math.ceil(headerEl.getBoundingClientRect().height);
      if (h > 0) {
        containerEl.style.setProperty("--sticky-header-h", `${h}px`);
      }
    };
    syncHeight();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(syncHeight);
    ro.observe(headerEl);
    return () => ro.disconnect();
  }, [isCompactJournal, entity.id, Boolean(journalNextcloudFeedback)]);

  return (
    <div
      ref={mainInnerRef}
      className="main-inner"
      data-journal={isCompactJournal ? "true" : undefined}
      data-sticky-header="true"
    >
      {entity.archived && (
        <div className="sync-banner" data-kind="info" style={{ justifyContent: "space-between" }}>
          <span>
            {tx(
              "Dieses Objekt ist archiviert und erscheint nicht in der Hauptliste.",
              "This object is archived and hidden from the main list.",
            )}
          </span>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => onArchiveEntity(entity.id, false)}
          >
            <ArchiveRestore size={14} />
            {tx("Wiederherstellen", "Restore")}
          </button>
        </div>
      )}

      {/* Header: Ultra-compact 1-row sticky bar for Daily Journals (Date nav + inline Tabs + Actions); full header for regular objects */}
      {isCompactJournal && journalDayKey && onOpenJournalDay ? (
        <header ref={stickyHeaderRef} className="entity-header entity-header-journal-sticky">
          <div className="journal-sticky-row">
            <div className="journal-sticky-left">
              {primaryJournalType && (
                <button
                  type="button"
                  className="pill pill-type-link journal-sticky-type-pill"
                  onClick={(e) => {
                    setTypeMenu(null);
                    if ((e.ctrlKey || e.metaKey) && onOpenTypeInSplit) {
                      onOpenTypeInSplit(primaryJournalType.id);
                    } else if (onOpenType) {
                      onOpenType(primaryJournalType.id);
                    }
                  }}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    setTypeMenuFilter("");
                    setTypeMenu({
                      type: primaryJournalType,
                      x: Math.max(12, Math.min(e.clientX, window.innerWidth - 310)),
                      y: Math.max(12, Math.min(e.clientY, window.innerHeight - 380)),
                    });
                  }}
                  title={tx(
                    `Alle ${typeCounts.get(primaryJournalType.id) ?? 0} Objekte vom Typ „${primaryJournalType.title}“ anzeigen · Rechtsklick für Schnellliste`,
                    `Show all ${typeCounts.get(primaryJournalType.id) ?? 0} objects of type "${primaryJournalType.title}" · Right-click for quick list`,
                  )}
                >
                  <span>{primaryJournalType.icon}</span>
                  <span className="journal-sticky-type-label">{primaryJournalType.title}</span>
                  {(typeCounts.get(primaryJournalType.id) ?? 0) > 0 && (
                    <span className="pill-type-count">{typeCounts.get(primaryJournalType.id)}</span>
                  )}
                </button>
              )}

              <div className="journal-sticky-nav-group">
              <button
                type="button"
                className="icon-btn journal-nav-arrow-btn"
                onClick={() => onOpenJournalDay(shiftIsoDay(journalDayKey, -1))}
                title={tx("Vortag öffnen", "Previous day")}
                aria-label={tx("Vortag", "Previous day")}
              >
                <ChevronLeft size={16} />
              </button>

              <div
                className="journal-date-trigger"
                title={tx(
                  `${formatIsoDayLong(journalDayKey, locale)} — Klicken für Datumsauswahl`,
                  `${formatIsoDayLong(journalDayKey, locale)} — click to pick date`,
                )}
                onClick={() => {
                  try {
                    journalDateInputRef.current?.showPicker?.();
                  } catch {
                    journalDateInputRef.current?.focus();
                  }
                }}
              >
                <CalendarDays size={15} className="journal-date-trigger-icon" />
                <span className="journal-date-desktop">{formatIsoDayShort(journalDayKey, locale)}</span>
                <span className="journal-date-mobile">{formatIsoDayCompactMobile(journalDayKey, locale)}</span>
                {journalDayKey === todayKey && (
                  <span
                    className="journal-today-dot"
                    title={tx("Heute", "Today")}
                    aria-label={tx("Heute", "Today")}
                  />
                )}
                <input
                  ref={journalDateInputRef}
                  type="date"
                  className="journal-date-native-overlay"
                  value={journalDayKey}
                  aria-label={tx("Zu beliebigem Tag wechseln", "Jump to any day")}
                  onChange={(e) => {
                    if (e.target.value) onOpenJournalDay(e.target.value);
                  }}
                />
              </div>

              <button
                type="button"
                className="icon-btn journal-nav-arrow-btn"
                onClick={() => onOpenJournalDay(shiftIsoDay(journalDayKey, 1))}
                title={tx("Nächster Tag öffnen", "Next day")}
                aria-label={tx("Nächster Tag", "Next day")}
              >
                <ChevronRight size={16} />
              </button>

              {journalDayKey !== todayKey && (
                <button
                  type="button"
                  className="btn btn-sm btn-primary journal-today-jump-btn"
                  onClick={() => onOpenJournalDay(todayKey)}
                  title={tx("Zurück zu Heute springen", "Jump back to today")}
                >
                  {tx("Heute", "Today")}
                </button>
              )}
            </div>
            </div>

            {entityTabsBar}

            <div className="journal-sticky-right">
              {journalTabConfigControl}
              <button
                type="button"
                className="icon-btn"
                title={
                  linkCopied
                    ? tx("Objekt-Link kopiert — in jeder Notiz als @-Verweis einfügbar", "Object link copied — paste into any note as an @mention")
                    : tx("Objekt-Link kopieren (als @-Verweis einfügbar)", "Copy object link (pastes as @mention)")
                }
                aria-label={tx("Objekt-Link kopieren", "Copy object link")}
                onClick={() => {
                  handleCopyObjectLink().catch(() => {});
                }}
              >
                {linkCopied ? <Check size={15} style={{ color: "var(--success, #16a34a)" }} /> : <Link2 size={15} />}
              </button>

              {onToggleFavorite && (
                <button
                  type="button"
                  className="icon-btn favorite-btn journal-sticky-fav-btn"
                  data-active={isFavorite}
                  title={
                    isFavorite
                      ? tx("Aus Favoriten entfernen", "Remove from favorites")
                      : tx("Zu Favoriten hinzufügen", "Add to favorites")
                  }
                  aria-label={
                    isFavorite
                      ? tx("Aus Favoriten entfernen", "Remove from favorites")
                      : tx("Zu Favoriten hinzufügen", "Add to favorites")
                  }
                  aria-pressed={isFavorite}
                  onClick={onToggleFavorite}
                >
                  <Star size={15} fill={isFavorite ? "currentColor" : "none"} />
                </button>
              )}

              <div className="journal-more-wrap" ref={journalMenuRef}>
                <button
                  type="button"
                  className="icon-btn journal-more-btn"
                  data-open={journalMenuOpen}
                  aria-haspopup="menu"
                  aria-expanded={journalMenuOpen}
                  title={tx("Journal-Aktionen & Menü", "Journal actions & menu")}
                  aria-label={tx("Journal-Aktionen & Menü", "Journal actions & menu")}
                  onClick={() => setJournalMenuOpen((v) => !v)}
                >
                  {journalNextcloudSyncing ? (
                    <RefreshCw size={15} className="spin" />
                  ) : (
                    <MoreHorizontal size={16} />
                  )}
                </button>

                {journalMenuOpen && (
                  <div className="journal-more-menu" role="menu">
                    {primaryJournalType && onOpenType && (
                      <button
                        type="button"
                        role="menuitem"
                        className="journal-more-item"
                        onClick={() => {
                          setJournalMenuOpen(false);
                          onOpenType(primaryJournalType.id);
                        }}
                      >
                        <CalendarDays size={14} />
                        <span>
                          {tx(
                            `Alle ${primaryJournalType.title}-Tage (${typeCounts.get(primaryJournalType.id) ?? 0})`,
                            `All ${primaryJournalType.title} days (${typeCounts.get(primaryJournalType.id) ?? 0})`,
                          )}
                        </span>
                      </button>
                    )}

                    {journalDayKey !== tomorrowKey && (
                      <button
                        type="button"
                        role="menuitem"
                        className="journal-more-item"
                        onClick={() => {
                          setJournalMenuOpen(false);
                          onOpenJournalDay(tomorrowKey);
                        }}
                      >
                        <ArrowRight size={14} />
                        <span>{tx("Morgen öffnen / vorplanen", "Open / plan tomorrow")}</span>
                      </button>
                    )}

                    {onOpenJournalStream && (
                      <button
                        type="button"
                        role="menuitem"
                        className="journal-more-item"
                        onClick={() => {
                          setJournalMenuOpen(false);
                          onOpenJournalStream();
                        }}
                      >
                        <ScrollText size={14} />
                        <span>{tx("Fließ-Journal öffnen", "Open journal stream")}</span>
                      </button>
                    )}

                    {onSyncJournalNextcloud && (
                      <button
                        type="button"
                        role="menuitem"
                        className="journal-more-item"
                        disabled={journalNextcloudSyncing}
                        onClick={() => {
                          setJournalMenuOpen(false);
                          onSyncJournalNextcloud().catch(() => {});
                        }}
                      >
                        <RefreshCw size={14} className={journalNextcloudSyncing ? "spin" : undefined} />
                        <span>
                          {journalNextcloudSyncing
                            ? tx("Gleiche mit Kalender ab…", "Syncing with calendar…")
                            : tx("Mit Kalender abgleichen", "Sync with calendar")}
                        </span>
                      </button>
                    )}

                    <div className="journal-more-sep" role="separator" />

                    <button
                      type="button"
                      role="menuitem"
                      className="journal-more-item"
                      onClick={() => {
                        setJournalMenuOpen(false);
                        setTypeSearch("");
                        setTypesModalOpen(true);
                      }}
                    >
                      <Tags size={14} />
                      <span>{tx("Typ ändern", "Edit types")}</span>
                    </button>

                    {onToggleFavorite && (
                      <button
                        type="button"
                        role="menuitem"
                        className="journal-more-item"
                        onClick={() => {
                          setJournalMenuOpen(false);
                          onToggleFavorite();
                        }}
                      >
                        <Star size={14} fill={isFavorite ? "currentColor" : "none"} />
                        <span>
                          {isFavorite
                            ? tx("Aus Favoriten entfernen", "Remove from favorites")
                            : tx("Zu Favoriten hinzufügen", "Add to favorites")}
                        </span>
                      </button>
                    )}

                    <button
                      type="button"
                      role="menuitem"
                      className="journal-more-item"
                      onClick={() => {
                        setJournalMenuOpen(false);
                        handleCopyObjectLink().catch(() => {});
                      }}
                    >
                      <Link2 size={14} />
                      <span>{tx("Objekt-Link kopieren (@-Verweis)", "Copy object link (@mention)")}</span>
                    </button>

                    <button
                      type="button"
                      role="menuitem"
                      className="journal-more-item"
                      onClick={() => {
                        setJournalMenuOpen(false);
                        setActiveTab("links");
                        setLinksViewMode("graph");
                      }}
                    >
                      <Network size={14} />
                      <span>{tx("Wissensgraph anzeigen", "Show knowledge graph")}</span>
                    </button>

                    <button
                      type="button"
                      role="menuitem"
                      className="journal-more-item"
                      onClick={() => {
                        setJournalMenuOpen(false);
                        handleOpenHomeScreenShortcut().catch(() => {});
                      }}
                    >
                      <Smartphone size={14} />
                      <span>{tx("Auf Home-Bildschirm (eigenes Fenster)", "Add to Home Screen (own window)")}</span>
                    </button>

                    <button
                      type="button"
                      role="menuitem"
                      className="journal-more-item"
                      onClick={() => {
                        setJournalMenuOpen(false);
                        handleExportMarkdown().catch(() => {});
                      }}
                    >
                      <Download size={14} />
                      <span>{tx("Als Markdown exportieren", "Export as Markdown")}</span>
                    </button>

                    <button
                      type="button"
                      role="menuitem"
                      className="journal-more-item"
                      onClick={() => {
                        setJournalMenuOpen(false);
                        window.setTimeout(() => window.print(), 80);
                      }}
                    >
                      <Printer size={14} />
                      <span>{tx("Drucken / als PDF speichern", "Print / Save as PDF")}</span>
                    </button>

                    <button
                      type="button"
                      role="menuitem"
                      className="journal-more-item"
                      onClick={() => {
                        setJournalMenuOpen(false);
                        onArchiveEntity(entity.id, !entity.archived);
                      }}
                    >
                      {entity.archived ? <ArchiveRestore size={14} /> : <Archive size={14} />}
                      <span>
                        {entity.archived
                          ? tx("Objekt wiederherstellen", "Restore object")
                          : tx("Objekt archivieren", "Archive object")}
                      </span>
                    </button>

                    <button
                      type="button"
                      role="menuitem"
                      className="journal-more-item journal-more-item-danger"
                      onClick={() => {
                        setJournalMenuOpen(false);
                        setDeleteConfirmOpen(true);
                      }}
                    >
                      <Trash2 size={14} />
                      <span>{tx("In Papierkorb verschieben", "Move to trash")}</span>
                    </button>

                    <div className="journal-more-sep" role="separator" />
                    <div className="journal-more-meta">
                      <div>
                        <span>{tx("Erstellt:", "Created:")}</span>{" "}
                        <time dateTime={entity.createdAt}>{formatFullTimestamp(entity.createdAt, locale)}</time>
                      </div>
                      <div>
                        <span>{tx("Geändert:", "Updated:")}</span>{" "}
                        <time dateTime={entity.updatedAt}>{formatFullTimestamp(entity.updatedAt, locale)}</time>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>

          {journalNextcloudFeedback && (
            <div
              className={
                journalNextcloudFeedback.ok ? "bday-cal-feedback" : "bday-cal-error"
              }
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
        </header>
      ) : (
        <header
          ref={stickyHeaderRef}
          className="entity-header entity-header-journal-sticky entity-header-object-sticky"
        >
          <div className="journal-sticky-row">
            <div className="journal-sticky-left object-sticky-left">
              <input
                className="object-sticky-icon-input"
                value={iconDraft}
                aria-label={tx("Objekt-Icon", "Object icon")}
                maxLength={4}
                onChange={(e) => setIconDraft(e.target.value)}
                onBlur={() => {
                  if (iconDraft.trim() && iconDraft !== entity.icon) {
                    onUpdateEntity({ icon: iconDraft.trim() });
                  }
                }}
              />

              <div className="object-title-sizer-wrap" title={entity.title}>
                <span className="object-title-sizer" aria-hidden="true">
                  {titleDraft || " "}
                </span>
                <input
                  className="object-sticky-title-input"
                  value={titleDraft}
                  aria-label={tx("Objekt-Name", "Object name")}
                  onChange={(e) => setTitleDraft(e.target.value)}
                  onBlur={() => {
                    if (titleDraft.trim() && titleDraft.trim() !== entity.title) {
                      onUpdateEntity({ title: titleDraft.trim() });
                    }
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") e.currentTarget.blur();
                  }}
                />
              </div>

              {primaryObjectType && (
                <button
                  type="button"
                  className="pill pill-type-link journal-sticky-type-pill object-sticky-type-pill"
                  onClick={(e) => {
                    setTypeMenu(null);
                    if ((e.ctrlKey || e.metaKey) && onOpenTypeInSplit) {
                      onOpenTypeInSplit(primaryObjectType.id);
                    } else if (onOpenType) {
                      onOpenType(primaryObjectType.id);
                    } else {
                      const rect = e.currentTarget.getBoundingClientRect();
                      setTypeMenuFilter("");
                      setTypeMenu({
                        type: primaryObjectType,
                        x: Math.max(12, Math.min(rect.left, window.innerWidth - 310)),
                        y: Math.max(12, Math.min(rect.bottom + 6, window.innerHeight - 380)),
                      });
                    }
                  }}
                  onAuxClick={(e) => {
                    if (e.button === 1 && onOpenTypeInSplit) {
                      e.preventDefault();
                      setTypeMenu(null);
                      onOpenTypeInSplit(primaryObjectType.id);
                    }
                  }}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    setTypeMenuFilter("");
                    setTypeMenu({
                      type: primaryObjectType,
                      x: Math.max(12, Math.min(e.clientX, window.innerWidth - 310)),
                      y: Math.max(12, Math.min(e.clientY, window.innerHeight - 380)),
                    });
                  }}
                  title={tx(
                    `Alle ${typeCounts.get(primaryObjectType.id) ?? 0} Objekte vom Typ „${primaryObjectType.title}“ anzeigen · Rechtsklick für Schnellliste · Strg+Klick für Split-Ansicht`,
                    `Show all ${typeCounts.get(primaryObjectType.id) ?? 0} objects of type "${primaryObjectType.title}" · Right-click for quick list · Ctrl+Click for split view`,
                  )}
                >
                  <span>{primaryObjectType.icon}</span>
                  <span className="journal-sticky-type-label">{primaryObjectType.title}</span>
                  {(typeCounts.get(primaryObjectType.id) ?? 0) > 0 && (
                    <span className="pill-type-count">{typeCounts.get(primaryObjectType.id)}</span>
                  )}
                  {types.length > 1 && (
                    <span className="pill-type-count">+{types.length - 1}</span>
                  )}
                </button>
              )}
            </div>

            {entityTabsBar}

            <div className="journal-sticky-right">
              {isContactLike && workspaceModel.communicationTypeId && onNewObjectForType && (
                <button
                  type="button"
                  className="icon-btn object-sticky-quick-btn"
                  onClick={handleLogCommunicationForContact}
                  title={tx(
                    `Neue Kommunikation für „${entity.title}“ erfassen`,
                    `Log new communication for "${entity.title}"`,
                  )}
                  aria-label={tx("Kommunikation protokollieren", "Log communication")}
                >
                  <MessageSquarePlus size={15} />
                </button>
              )}

              {isContactLike && carddavStatus?.configured && (
                <button
                  type="button"
                  className="icon-btn object-sticky-quick-btn"
                  data-synced={Boolean(carddavStatus.linked && !carddavStatus.hasDiff)}
                  data-stale={Boolean(carddavStatus.linked && carddavStatus.hasDiff)}
                  onClick={() => setContactSyncOpen(true)}
                  title={
                    carddavStatus.linked
                      ? carddavStatus.hasDiff
                        ? tx(
                            "Abweichungen mit Nextcloud-Kontakt — klicken zum Abgleichen",
                            "Differences with Nextcloud contact — click to sync",
                          )
                        : tx(
                            `Synchronisiert mit Nextcloud-Kontakt „${carddavStatus.contact?.fullName ?? ""}“`,
                            `Synced with Nextcloud contact "${carddavStatus.contact?.fullName ?? ""}"`,
                          )
                      : tx(
                          "Mit Nextcloud-/Pixel-Kontakt über CardDAV verknüpfen",
                          "Link with Nextcloud/phone contact via CardDAV",
                        )
                  }
                  aria-label={tx("Kontakt-Sync", "Contact sync")}
                >
                  {carddavStatus.linked ? <UserCheck size={15} /> : <UserRoundPlus size={15} />}
                </button>
              )}

              {birthdayCalendarControl && (
                <button
                  type="button"
                  className="icon-btn object-sticky-quick-btn"
                  data-synced={Boolean(bdayStatus?.synced && !bdayOutOfSync)}
                  data-stale={bdayOutOfSync}
                  disabled={bdayBusy}
                  onClick={() => {
                    handleSyncBirthday().catch(() => {});
                  }}
                  title={
                    bdayStatus?.synced
                      ? bdayOutOfSync
                        ? tx(
                            `Geburtstag geändert (${birthdayDate}) — in Nextcloud aktualisieren`,
                            `Birthday changed (${birthdayDate}) — update in Nextcloud`,
                          )
                        : tx(
                            `Geburtstag im Nextcloud-Kalender („${bdayStatus.calendarLabel}“) — klicken zum Aktualisieren`,
                            `Birthday in Nextcloud calendar ("${bdayStatus.calendarLabel}") — click to refresh`,
                          )
                      : tx(
                          `Geburtstag (${birthdayDate}) in Nextcloud-Kalender eintragen`,
                          `Add birthday (${birthdayDate}) to Nextcloud calendar`,
                        )
                  }
                  aria-label={tx("Geburtstag in Kalender", "Birthday in calendar")}
                >
                  {bdayBusy ? (
                    <RefreshCw size={15} className="spin" />
                  ) : bdayStatus?.synced && !bdayOutOfSync ? (
                    <CalendarCheck size={15} />
                  ) : (
                    <CalendarPlus size={15} />
                  )}
                </button>
              )}

              <button
                type="button"
                className="icon-btn"
                title={
                  linkCopied
                    ? tx("Objekt-Link kopiert — in jeder Notiz als @-Verweis einfügbar", "Object link copied — paste into any note as an @mention")
                    : tx("Objekt-Link kopieren (als @-Verweis einfügbar)", "Copy object link (pastes as @mention)")
                }
                aria-label={tx("Objekt-Link kopieren", "Copy object link")}
                onClick={() => {
                  handleCopyObjectLink().catch(() => {});
                }}
              >
                {linkCopied ? <Check size={15} style={{ color: "var(--success, #16a34a)" }} /> : <Link2 size={15} />}
              </button>

              {onToggleFavorite && (
                <button
                  type="button"
                  className="icon-btn favorite-btn journal-sticky-fav-btn"
                  data-active={isFavorite}
                  title={
                    isFavorite
                      ? tx("Aus Favoriten entfernen", "Remove from favorites")
                      : tx("Zu Favoriten hinzufügen", "Add to favorites")
                  }
                  aria-label={
                    isFavorite
                      ? tx("Aus Favoriten entfernen", "Remove from favorites")
                      : tx("Zu Favoriten hinzufügen", "Add to favorites")
                  }
                  aria-pressed={isFavorite}
                  onClick={onToggleFavorite}
                >
                  <Star size={15} fill={isFavorite ? "currentColor" : "none"} />
                </button>
              )}

              <div className="journal-more-wrap" ref={journalMenuRef}>
                <button
                  type="button"
                  className="icon-btn journal-more-btn"
                  data-open={journalMenuOpen}
                  aria-haspopup="menu"
                  aria-expanded={journalMenuOpen}
                  title={tx("Objekt-Aktionen & Menü", "Object actions & menu")}
                  aria-label={tx("Objekt-Aktionen & Menü", "Object actions & menu")}
                  onClick={() => setJournalMenuOpen((v) => !v)}
                >
                  {journalNextcloudSyncing || bdayBusy ? (
                    <RefreshCw size={15} className="spin" />
                  ) : (
                    <MoreHorizontal size={16} />
                  )}
                </button>

                {journalMenuOpen && (
                  <div className="journal-more-menu" role="menu">
                    {types.length > 0 && (
                      <div className="object-more-types-row">
                        {types.map((t) => {
                          const count = typeCounts.get(t.id) ?? 0;
                          return (
                            <button
                              key={t.id}
                              type="button"
                              className="pill pill-type-link"
                              onClick={(e) => {
                                setJournalMenuOpen(false);
                                setTypeMenu(null);
                                if ((e.ctrlKey || e.metaKey) && onOpenTypeInSplit) {
                                  onOpenTypeInSplit(t.id);
                                } else if (onOpenType) {
                                  onOpenType(t.id);
                                }
                              }}
                              title={tx(
                                `Alle ${count} Objekte vom Typ „${t.title}“ anzeigen`,
                                `Show all ${count} objects of type "${t.title}"`,
                              )}
                            >
                              <span>{t.icon}</span>
                              <span>{t.title}</span>
                              {count > 0 && <span className="pill-type-count">{count}</span>}
                            </button>
                          );
                        })}
                      </div>
                    )}

                    <button
                      type="button"
                      role="menuitem"
                      className="journal-more-item"
                      onClick={() => {
                        setJournalMenuOpen(false);
                        setTypeSearch("");
                        setTypesModalOpen(true);
                      }}
                    >
                      <Tags size={14} />
                      <span>{tx("Typ ändern", "Edit types")}</span>
                    </button>

                    {isContactLike && workspaceModel.communicationTypeId && onNewObjectForType && (
                      <button
                        type="button"
                        role="menuitem"
                        className="journal-more-item"
                        onClick={() => {
                          setJournalMenuOpen(false);
                          handleLogCommunicationForContact();
                        }}
                      >
                        <MessageSquarePlus size={14} />
                        <span>{tx("Kommunikation protokollieren", "Log communication")}</span>
                      </button>
                    )}

                    {isContactLike && carddavStatus?.configured && (
                      <button
                        type="button"
                        role="menuitem"
                        className="journal-more-item"
                        onClick={() => {
                          setJournalMenuOpen(false);
                          setContactSyncOpen(true);
                        }}
                      >
                        {carddavStatus.linked ? <UserCheck size={14} /> : <UserRoundPlus size={14} />}
                        <span>
                          {carddavStatus.linked
                            ? carddavStatus.hasDiff
                              ? tx("Kontakt abgleichen", "Sync contact")
                              : tx("Kontakt synchron", "Contact synced")
                            : tx("Kontakt verknüpfen", "Link contact")}
                        </span>
                      </button>
                    )}

                    {birthdayCalendarControl && (
                      <>
                        <button
                          type="button"
                          role="menuitem"
                          className="journal-more-item"
                          disabled={bdayBusy}
                          onClick={() => {
                            setJournalMenuOpen(false);
                            handleSyncBirthday().catch(() => {});
                          }}
                        >
                          {bdayStatus?.synced && !bdayOutOfSync ? (
                            <CalendarCheck size={14} />
                          ) : (
                            <CalendarPlus size={14} />
                          )}
                          <span>
                            {bdayStatus?.synced
                              ? bdayOutOfSync
                                ? tx("Geburtstag im Kalender aktualisieren", "Update birthday in calendar")
                                : tx("Geburtstag im Kalender aktualisieren", "Refresh birthday in calendar")
                              : tx("Geburtstag → Kalender", "Birthday → Calendar")}
                          </span>
                        </button>
                        {bdayStatus?.synced && (
                          <button
                            type="button"
                            role="menuitem"
                            className="journal-more-item"
                            disabled={bdayBusy}
                            onClick={() => {
                              setJournalMenuOpen(false);
                              handleRemoveBirthday().catch(() => {});
                            }}
                          >
                            <X size={14} />
                            <span>
                              {tx("Geburtstag aus Kalender entfernen", "Remove birthday from calendar")}
                            </span>
                          </button>
                        )}
                      </>
                    )}

                    {isJournalEntity && onSyncJournalNextcloud && (
                      <button
                        type="button"
                        role="menuitem"
                        className="journal-more-item"
                        disabled={journalNextcloudSyncing}
                        onClick={() => {
                          setJournalMenuOpen(false);
                          onSyncJournalNextcloud().catch(() => {});
                        }}
                      >
                        <RefreshCw size={14} className={journalNextcloudSyncing ? "spin" : undefined} />
                        <span>
                          {journalNextcloudSyncing
                            ? tx("Gleiche mit Kalender ab…", "Syncing with calendar…")
                            : tx("Mit Kalender abgleichen", "Sync with calendar")}
                        </span>
                      </button>
                    )}

                    <div className="journal-more-sep" role="separator" />

                    {onToggleFavorite && (
                      <button
                        type="button"
                        role="menuitem"
                        className="journal-more-item"
                        onClick={() => {
                          setJournalMenuOpen(false);
                          onToggleFavorite();
                        }}
                      >
                        <Star size={14} fill={isFavorite ? "currentColor" : "none"} />
                        <span>
                          {isFavorite
                            ? tx("Aus Favoriten entfernen", "Remove from favorites")
                            : tx("Zu Favoriten hinzufügen", "Add to favorites")}
                        </span>
                      </button>
                    )}

                    <button
                      type="button"
                      role="menuitem"
                      className="journal-more-item"
                      onClick={() => {
                        setJournalMenuOpen(false);
                        handleCopyObjectLink().catch(() => {});
                      }}
                    >
                      <Link2 size={14} />
                      <span>{tx("Objekt-Link kopieren (@-Verweis)", "Copy object link (@mention)")}</span>
                    </button>

                    <button
                      type="button"
                      role="menuitem"
                      className="journal-more-item"
                      onClick={() => {
                        setJournalMenuOpen(false);
                        setActiveTab("links");
                        setLinksViewMode("graph");
                      }}
                    >
                      <Network size={14} />
                      <span>{tx("Wissensgraph anzeigen", "Show knowledge graph")}</span>
                    </button>

                    <button
                      type="button"
                      role="menuitem"
                      className="journal-more-item"
                      onClick={() => {
                        setJournalMenuOpen(false);
                        handleOpenHomeScreenShortcut().catch(() => {});
                      }}
                    >
                      <Smartphone size={14} />
                      <span>{tx("Auf Home-Bildschirm (eigenes Fenster)", "Add to Home Screen (own window)")}</span>
                    </button>

                    <button
                      type="button"
                      role="menuitem"
                      className="journal-more-item"
                      onClick={() => {
                        setJournalMenuOpen(false);
                        handleExportMarkdown().catch(() => {});
                      }}
                    >
                      <Download size={14} />
                      <span>{tx("Als Markdown exportieren", "Export as Markdown")}</span>
                    </button>

                    <button
                      type="button"
                      role="menuitem"
                      className="journal-more-item"
                      onClick={() => {
                        setJournalMenuOpen(false);
                        window.setTimeout(() => window.print(), 80);
                      }}
                    >
                      <Printer size={14} />
                      <span>{tx("Drucken / als PDF speichern", "Print / Save as PDF")}</span>
                    </button>

                    <button
                      type="button"
                      role="menuitem"
                      className="journal-more-item"
                      onClick={() => {
                        setJournalMenuOpen(false);
                        onArchiveEntity(entity.id, !entity.archived);
                      }}
                    >
                      {entity.archived ? <ArchiveRestore size={14} /> : <Archive size={14} />}
                      <span>
                        {entity.archived
                          ? tx("Objekt wiederherstellen", "Restore object")
                          : tx("Objekt archivieren", "Archive object")}
                      </span>
                    </button>

                    <button
                      type="button"
                      role="menuitem"
                      className="journal-more-item journal-more-item-danger"
                      onClick={() => {
                        setJournalMenuOpen(false);
                        setDeleteConfirmOpen(true);
                      }}
                    >
                      <Trash2 size={14} />
                      <span>{tx("In Papierkorb verschieben", "Move to trash")}</span>
                    </button>

                    <div className="journal-more-sep" role="separator" />
                    <div className="journal-more-meta">
                      <div>
                        <span>{tx("Erstellt:", "Created:")}</span>{" "}
                        <time dateTime={entity.createdAt}>{formatFullTimestamp(entity.createdAt, locale)}</time>
                      </div>
                      <div>
                        <span>{tx("Geändert:", "Updated:")}</span>{" "}
                        <time dateTime={entity.updatedAt}>{formatFullTimestamp(entity.updatedAt, locale)}</time>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>

          {isJournalEntity && journalNextcloudFeedback && (
            <div
              className={
                journalNextcloudFeedback.ok ? "bday-cal-feedback" : "bday-cal-error"
              }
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

          {bdayError && (
            <div className="bday-cal-error" role="alert">
              <span>{tx("Kalender-Sync fehlgeschlagen", "Calendar sync failed")}: {bdayError}</span>
              <button
                type="button"
                className="icon-btn"
                onClick={() => setBdayError(null)}
                aria-label={tx("Fehlermeldung schließen", "Close error")}
              >
                <X size={13} />
              </button>
            </div>
          )}
        </header>
      )}

      {/* Dedicated Communication Bilingual Translation Tab */}
      {showTranslationTab && (
        <div
          id="entity-panel-translation"
          role="tabpanel"
          aria-labelledby="entity-tab-translation"
          className="entity-tab-panel"
          hidden={activeTab !== "translation"}
        >
          {activeTab === "translation" && (
            <CommunicationTranslationTab
              entity={entity}
              properties={properties}
              allPredicates={allPredicates}
              contactBadge={commContactRef?.badge ?? null}
              detectedContactLang={detectedContactLang}
              directionValue={commDirectionValue}
              onUpdateEntity={async (patch) => {
                if (patch.docJson) {
                  setDocOverride({ tick: Date.now(), docJson: patch.docJson });
                }
                await onUpdateEntity(patch);
              }}
              onRecordFact={onRecordFact}
              onRetractFact={onRetractFact}
              onOpenNotesTab={() => setActiveTab("notes")}
              onSelectEntity={onSelectEntity}
              onWorkspaceMutated={onWorkspaceMutated}
            />
          )}
        </div>
      )}

      {/* Dedicated On-Demand Immich Photos Tab (lazy-loads thumbnails only when opened) */}
      {journalDayKey && immichMeta.configured && (
        <div
          id="entity-panel-photos"
          role="tabpanel"
          aria-labelledby="entity-tab-photos"
          className="entity-tab-panel"
          hidden={activeTab !== "photos"}
        >
          {activeTab === "photos" && (
            <JournalPhotosStrip
              layout="grid"
              dayKey={journalDayKey}
              entityId={entity.id}
              onAddAttachment={onAddAttachment}
              onInsertInlineImage={(meta, caption) => {
                insertImageRef.current?.(meta, caption);
              }}
            />
          )}
        </div>
      )}

      {/* Dedicated Daily Weather, DWD RADVOR Radar & Forecast-vs-Actual Tab */}
      {journalDayKey && weatherEnabled && (
        <div
          id="entity-panel-weather"
          role="tabpanel"
          aria-labelledby="entity-tab-weather"
          className="entity-tab-panel"
          hidden={activeTab !== "weather"}
        >
          {activeTab === "weather" && (
            <JournalWeatherPanel
              dayKey={journalDayKey}
              data={weatherMeta.data}
              loading={weatherMeta.loading}
              onRefresh={weatherMeta.refresh}
              onJournalFactsWritten={() => {
                api.triggerSync().catch(() => {});
              }}
            />
          )}
        </div>
      )}

      {/* Dedicated On-Demand Open Journal Tasks (Carryover) Tab */}
      {journalDayKey && onEnsureJournalDay && (
        <div
          id="entity-panel-carryover"
          role="tabpanel"
          aria-labelledby="entity-tab-carryover"
          className="entity-tab-panel"
          hidden={activeTab !== "carryover"}
        >
          {activeTab === "carryover" && (
            <JournalTasksPanel
              variant="banner"
              forceExpanded
              contextDayKey={journalDayKey}
              allEntities={allEntities}
              dailyRefreshTick={dailyRefreshTick}
              onEnsureJournalDay={onEnsureJournalDay}
              onOpenJournalDay={onOpenJournalDay}
              onSelectEntity={onSelectEntity}
              onCountChange={setCarryoverCountOverride}
              onBeforeMutate={async () => {
                await flushSaveRef.current?.();
              }}
              onJournalDocsMutated={async (updatedEntities) => {
                const updatedCurrent = updatedEntities.find((u) => u.id === entity.id);
                if (updatedCurrent) {
                  setDocOverride({ tick: Date.now(), docJson: updatedCurrent.docJson });
                }
                await onJournalDocsMutated?.(updatedEntities);
              }}
            />
          )}
        </div>
      )}

      {/* Dynamic Journal Day-Relation Type Tabs (e.g. Kommunikation, Überweisungen) */}
      {journalDayKey &&
        journalTabTypes.map((jt) => {
          const tabKey = `daytype:${jt.id}`;
          const items = dayRelated.filter((item) => item.typeIds.includes(jt.id));
          const isCommTab =
            jt.id === workspaceModel.communicationTypeId ||
            /^(kommunikation|communication)$/i.test(jt.title.trim());

          if (isCommTab) {
            return (
              <div
                key={jt.id}
                id={`entity-panel-${tabKey}`}
                role="tabpanel"
                aria-labelledby={`entity-tab-${tabKey}`}
                className="entity-tab-panel"
                hidden={activeTab !== tabKey}
              >
                <JournalCommunicationTab
                  journalDayKey={journalDayKey}
                  formattedDay={formatIsoDayLong(journalDayKey, locale)}
                  typeBadge={jt}
                  items={items}
                  allEntities={allEntities}
                  expandedDayEntityIds={expandedDayEntityIds}
                  autoFocusDayEntityId={autoFocusDayEntityId}
                  onToggleExpand={(eid) =>
                    setExpandedDayEntityIds((prev) => ({
                      ...prev,
                      [eid]: !prev[eid],
                    }))
                  }
                  onCollapseEntity={(eid) =>
                    setExpandedDayEntityIds((prev) => ({
                      ...prev,
                      [eid]: false,
                    }))
                  }
                  onSelectEntity={onSelectEntity}
                  onWorkspaceMutated={onWorkspaceMutated}
                  onNewCommunication={
                    onNewObjectForType
                      ? (opts) => {
                          const initialPropValues: Record<string, string> = {};
                          if (opts?.contactId) {
                            const contactPred =
                              allPredicates.find((p) => {
                                if (p.valueType !== "entity_ref") return false;
                                const s = p.slug.trim().toLowerCase();
                                const t = p.title.trim().toLowerCase();
                                return (
                                  s === "kontakt" ||
                                  s === "contact" ||
                                  t === "kontakt" ||
                                  t === "contact"
                                );
                              }) ??
                              allPredicates.find((p) => {
                                if (p.valueType !== "entity_ref") return false;
                                const defs =
                                  p.defaultForTypeIds && p.defaultForTypeIds.length > 0
                                    ? p.defaultForTypeIds
                                    : p.defaultForTypeId
                                      ? [p.defaultForTypeId]
                                      : [];
                                return defs.includes(jt.id);
                              });
                            if (contactPred) initialPropValues[contactPred.id] = opts.contactId;
                          }
                          if (opts?.direction) {
                            const dirPred = allPredicates.find((p) => {
                              const s = p.slug.trim().toLowerCase();
                              const t = p.title.trim().toLowerCase();
                              return (
                                s === "richtung" ||
                                s === "direction" ||
                                t === "richtung" ||
                                t === "direction"
                              );
                            });
                            if (dirPred) initialPropValues[dirPred.id] = opts.direction;
                          }
                          onNewObjectForType(jt.id, {
                            initialDate: journalDayKey,
                            initialPropValues:
                              Object.keys(initialPropValues).length > 0
                                ? initialPropValues
                                : undefined,
                            stayOnCurrent: true,
                            compactCommunication: true,
                          });
                        }
                      : undefined
                  }
                />
              </div>
            );
          }

          return (
            <div
              key={jt.id}
              id={`entity-panel-${tabKey}`}
              role="tabpanel"
              aria-labelledby={`entity-tab-${tabKey}`}
              className="entity-tab-panel"
              hidden={activeTab !== tabKey}
            >
              <section aria-label={`${jt.title} (${journalDayKey})`}>
                <div className="section-bar">
                  <h2 className="section-title">
                    {jt.icon} {jt.title} · {formatIsoDayLong(journalDayKey, locale)} ({items.length})
                  </h2>
                  {onNewObjectForType && (
                    <button
                      type="button"
                      className="btn btn-sm btn-primary"
                      onClick={() => {
                        const isCommTab =
                          jt.id === workspaceModel.communicationTypeId ||
                          /^(kommunikation|communication)$/i.test(jt.title.trim());
                        onNewObjectForType(jt.id, {
                          initialDate: journalDayKey,
                          stayOnCurrent: true,
                          compactCommunication: isCommTab,
                        });
                      }}
                      title={tx(
                        `Neues Objekt vom Typ „${jt.title}“ für den ${journalDayKey} anlegen`,
                        `Create new "${jt.title}" object for ${journalDayKey}`,
                      )}
                    >
                      <Plus size={14} />
                      <span>{tx(`Neue ${jt.title}`, `New ${jt.title}`)}</span>
                    </button>
                  )}
                </div>
                {items.length === 0 ? (
                  <div className="empty-state search-empty-state">
                    <div>
                      {tx(
                        `Keine Objekte vom Typ „${jt.title}“ mit Datum ${journalDayKey} vorhanden.`,
                        `No "${jt.title}" objects matching date ${journalDayKey} yet.`,
                      )}
                    </div>
                    {onNewObjectForType && (
                      <button
                        type="button"
                        className="btn btn-sm btn-primary"
                        onClick={() => {
                          const isCommTab =
                            jt.id === workspaceModel.communicationTypeId ||
                            /^(kommunikation|communication)$/i.test(jt.title.trim());
                          onNewObjectForType(jt.id, {
                            initialDate: journalDayKey,
                            stayOnCurrent: true,
                            compactCommunication: isCommTab,
                          });
                        }}
                      >
                        <Plus size={14} />
                        <span>
                          {tx(
                            `${jt.icon} ${jt.title} für diesen Tag anlegen`,
                            `Create ${jt.icon} ${jt.title} for this day`,
                          )}
                        </span>
                      </button>
                    )}
                  </div>
                ) : (
                  <div className="day-rel-list">
                    {items.map((item) => {
                      const expanded = Boolean(expandedDayEntityIds[item.entityId]);
                      return (
                        <article key={item.entityId} className="day-rel-card">
                          <div className="day-rel-card-head">
                            <button
                              type="button"
                              className="icon-btn"
                              onClick={() =>
                                setExpandedDayEntityIds((prev) => ({
                                  ...prev,
                                  [item.entityId]: !prev[item.entityId],
                                }))
                              }
                              title={expanded ? tx("Einklappen", "Collapse") : tx("Live-Inhalt aufklappen", "Expand live content")}
                              aria-label={expanded ? tx("Einklappen", "Collapse") : tx("Aufklappen", "Expand")}
                            >
                              {expanded ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
                            </button>
                            <button
                              type="button"
                              className="day-rel-title-btn"
                              onClick={() => onSelectEntity(item.entityId)}
                            >
                              <span>{item.icon}</span>
                              <span>{item.title}</span>
                            </button>
                            <button
                              type="button"
                              className="icon-btn"
                              onClick={() => onSelectEntity(item.entityId)}
                              title={tx("Objekt öffnen", "Open object")}
                              aria-label={tx("Objekt öffnen", "Open object")}
                            >
                              <ExternalLink size={13} />
                            </button>
                          </div>

                          {item.properties.length > 0 && (
                            <div className="day-rel-chips">
                              {item.properties.map((chip) =>
                                chip.entityRefId ? (
                                  <button
                                    key={chip.predicateId}
                                    type="button"
                                    className="pill pill-toggle"
                                    title={`${chip.title}: ${chip.displayValue}`}
                                    onClick={() => onSelectEntity(chip.entityRefId!)}
                                  >
                                    <span>{chip.icon}</span>
                                    <span>{chip.displayValue}</span>
                                  </button>
                                ) : (
                                  <span
                                    key={chip.predicateId}
                                    className="pill"
                                    title={`${chip.title}: ${chip.displayValue}`}
                                  >
                                    <span>{chip.icon}</span>
                                    <span>{chip.displayValue}</span>
                                  </span>
                                ),
                              )}
                            </div>
                          )}

                          {expanded ? (
                            <div className="day-rel-live-embed">
                              <EmbedObjectCard
                                entityId={item.entityId}
                                fallbackTitle={item.title}
                                fallbackIcon={item.icon}
                                collapsed={false}
                                autoFocus={autoFocusDayEntityId === item.entityId}
                                allEntities={allEntities}
                                onToggleCollapsed={() =>
                                  setExpandedDayEntityIds((prev) => ({
                                    ...prev,
                                    [item.entityId]: false,
                                  }))
                                }
                                onDeleteEmbed={() =>
                                  setExpandedDayEntityIds((prev) => ({
                                    ...prev,
                                    [item.entityId]: false,
                                  }))
                                }
                                onSelectEntity={onSelectEntity}
                                onMutated={onWorkspaceMutated}
                              />
                            </div>
                          ) : (
                            item.snippet && <p className="day-rel-snippet">{item.snippet}</p>
                          )}
                        </article>
                      );
                    })}
                  </div>
                )}
              </section>
            </div>
          );
        })}

      {/* Dynamic Relation Tabs for ALL Objects (1:1 / 1:N outgoing & reverse relations) */}
      {objectRelationTabs.map((relTab) => {
        const draftTargetId = relLinkDrafts[relTab.key] ?? "";
        const busy = relBusyKey === relTab.key;
        const isOutSingle = relTab.direction === "out" && relTab.predicate.cardinality !== "many";
        const relCreateTypes = relTab.createTypeIds
          .map((id) => allTypes.find((t) => t.id === id))
          .filter((t): t is EntityRefBadge => Boolean(t));

        const handleCreateAndLink = async (initialTitle: string, chosenTypeId?: string) => {
          if (busy) return;
          const created = await onQuickCreateEntity(initialTitle, {
            typeIds: chosenTypeId ? [chosenTypeId] : relTab.createTypeIds,
            initialDate: relTab.direction === "in" ? todayKey : undefined,
            initialPropValues:
              relTab.direction === "in"
                ? { [relTab.predicate.id]: entity.id }
                : undefined,
          });
          if (!created) return;
          if (relTab.direction === "out") {
            setRelBusyKey(relTab.key);
            try {
              const prevFactId =
                isOutSingle && relTab.items[0]?.factId ? relTab.items[0].factId : undefined;
              await onRecordFact({
                subjectId: entity.id,
                predicateId: relTab.predicate.id,
                valueEntityId: created.id,
                supersedesFactId: prevFactId,
              });
              setRelLinkDrafts((prev) => ({ ...prev, [relTab.key]: "" }));
            } finally {
              setRelBusyKey(null);
            }
          }
        };

        return (
          <div
            key={relTab.key}
            id={`entity-panel-${relTab.key}`}
            role="tabpanel"
            aria-labelledby={`entity-tab-${relTab.key}`}
            className="entity-tab-panel"
            hidden={activeTab !== relTab.key}
          >
            <section aria-label={relTab.label}>
              <div className="section-bar">
                <h2 className="section-title">
                  {relTab.icon} {relTab.label} ({relTab.items.length})
                  <span className="type-role-badge" style={{ marginInlineStart: "0.45rem" }}>
                    {relTab.cardinalityLabel}
                  </span>
                </h2>
              </div>

              <div className="rel-tab-link-bar">
                <div style={{ flex: 1, minInlineSize: "200px" }}>
                  <EntityPicker
                    entities={relTab.selectableEntities}
                    value={draftTargetId}
                    onChange={(nextId) =>
                      setRelLinkDrafts((prev) => ({ ...prev, [relTab.key]: nextId }))
                    }
                    createTypes={relCreateTypes}
                    createActionLabel={tx("anlegen & verknüpfen", "create & link")}
                    onCreateNew={(title, chosenTypeId) =>
                      handleCreateAndLink(title, chosenTypeId)
                    }
                    placeholder={
                      isOutSingle && relTab.items.length > 0
                        ? tx(`— ${relTab.label} ändern… —`, `— Change ${relTab.label}… —`)
                        : tx(`— Objekt für „${relTab.label}“ wählen… —`, `— Pick object for "${relTab.label}"… —`)
                    }
                    ariaLabel={tx(`Objekt für ${relTab.label} wählen`, `Pick object for ${relTab.label}`)}
                  />
                </div>
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  disabled={!draftTargetId || busy}
                  onClick={async () => {
                    if (!draftTargetId || busy) return;
                    setRelBusyKey(relTab.key);
                    try {
                      if (relTab.direction === "out") {
                        const prevFactId =
                          isOutSingle && relTab.items[0]?.factId ? relTab.items[0].factId : undefined;
                        await onRecordFact({
                          subjectId: entity.id,
                          predicateId: relTab.predicate.id,
                          valueEntityId: draftTargetId,
                          supersedesFactId: prevFactId,
                        });
                      } else {
                        await onRecordFact({
                          subjectId: draftTargetId,
                          predicateId: relTab.predicate.id,
                          valueEntityId: entity.id,
                        });
                      }
                      setRelLinkDrafts((prev) => ({ ...prev, [relTab.key]: "" }));
                    } finally {
                      setRelBusyKey(null);
                    }
                  }}
                >
                  <Plus size={14} />
                  <span>
                    {isOutSingle && relTab.items.length > 0
                      ? tx("Aktualisieren", "Update")
                      : tx("Verknüpfen", "Link")}
                  </span>
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={busy}
                  onClick={() => {
                    void handleCreateAndLink("");
                  }}
                  title={
                    relTab.createTypeLabel
                      ? tx(
                          `Neues Objekt vom Typ „${relTab.createTypeLabel}“ anlegen und direkt über „${relTab.label}“ verknüpfen`,
                          `Create new "${relTab.createTypeLabel}" and link via "${relTab.label}"`,
                        )
                      : tx(
                          `Neues Objekt anlegen und direkt über „${relTab.label}“ verknüpfen`,
                          `Create new object and link via "${relTab.label}"`,
                        )
                  }
                >
                  <Plus size={14} />
                  <span>
                    {relTab.createTypeLabel
                      ? tx(`Neu: ${relTab.createTypeLabel}`, `New: ${relTab.createTypeLabel}`)
                      : tx("Neu anlegen", "Create new")}
                  </span>
                </button>
              </div>

              {relTab.items.length === 0 ? (
                <div className="empty-state">
                  {tx(
                    `Noch kein Objekt über „${relTab.label}“ verknüpft — oben auswählen und verknüpfen.`,
                    `No object linked via "${relTab.label}" yet — pick one above to link.`,
                  )}
                </div>
              ) : (
                <div className="day-rel-list">
                  {relTab.items.map((item) => {
                    const expandKey = `${relTab.key}:${item.entity.id}`;
                    const expanded = Boolean(expandedDayEntityIds[expandKey]);
                    return (
                      <article key={item.entity.id} className="day-rel-card">
                        <div className="day-rel-card-head">
                          <button
                            type="button"
                            className="icon-btn"
                            onClick={() =>
                              setExpandedDayEntityIds((prev) => ({
                                ...prev,
                                [expandKey]: !prev[expandKey],
                              }))
                            }
                            title={
                              expanded
                                ? tx("Einklappen", "Collapse")
                                : tx("Live-Inhalt aufklappen", "Expand live content")
                            }
                            aria-label={expanded ? tx("Einklappen", "Collapse") : tx("Aufklappen", "Expand")}
                          >
                            {expanded ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
                          </button>
                          <button
                            type="button"
                            className="day-rel-title-btn"
                            onClick={() => onSelectEntity(item.entity.id)}
                          >
                            <span>{item.entity.icon}</span>
                            <span>{item.entity.title}</span>
                          </button>
                          <button
                            type="button"
                            className="icon-btn"
                            onClick={() => onSelectEntity(item.entity.id)}
                            title={tx("Objekt öffnen", "Open object")}
                            aria-label={tx("Objekt öffnen", "Open object")}
                          >
                            <ExternalLink size={13} />
                          </button>
                          {item.factId && (
                            <button
                              type="button"
                              className="icon-btn btn-danger"
                              title={tx("Verknüpfung lösen", "Remove link")}
                              aria-label={tx("Verknüpfung lösen", "Remove link")}
                              onClick={() => {
                                if (item.factId) void onRetractFact(item.factId);
                              }}
                            >
                              <X size={13} />
                            </button>
                          )}
                        </div>

                        {expanded && (
                          <div className="day-rel-live-embed">
                            <EmbedObjectCard
                              entityId={item.entity.id}
                              fallbackTitle={item.entity.title}
                              fallbackIcon={item.entity.icon}
                              collapsed={false}
                              allEntities={allEntities}
                              onToggleCollapsed={() =>
                                setExpandedDayEntityIds((prev) => ({
                                  ...prev,
                                  [expandKey]: false,
                                }))
                              }
                              onDeleteEmbed={() =>
                                setExpandedDayEntityIds((prev) => ({
                                  ...prev,
                                  [expandKey]: false,
                                }))
                              }
                              onSelectEntity={onSelectEntity}
                              onMutated={onWorkspaceMutated}
                              onRelocated={onEmbeddedObjectRelocated}
                            />
                          </div>
                        )}
                      </article>
                    );
                  })}
                </div>
              )}
            </section>
          </div>
        );
      })}

      {/* Dynamic Property History Tabs (e.g. Beobachtung, Futtermenge, Gewicht) */}
      {objectPropertyTabs.map(({ key: propKey, summary: propSum }) => (
        <div
          key={propKey}
          id={`entity-panel-${propKey}`}
          role="tabpanel"
          aria-labelledby={`entity-tab-${propKey}`}
          className="entity-tab-panel"
          hidden={activeTab !== propKey}
        >
          {activeTab === propKey && (
            <PropertyHistoryTab
              subjectId={entity.id}
              subjectTitle={entity.title}
              summary={propSum}
              allEntities={allEntities}
              allTypes={allTypes}
              onRecordFact={onRecordFact}
              onUpdateFact={onUpdateFact}
              onRetractFact={onRetractFact}
              onOpenChartDialog={(s) => setActivePredId(s.predicate.id)}
            />
          )}
        </div>
      ))}

      {/* Tab 1: Notizen */}
      <div
        id="entity-panel-notes"
        role="tabpanel"
        aria-labelledby="entity-tab-notes"
        className="entity-tab-panel"
        hidden={activeTab !== "notes"}
      >
        {journalDayKey && weatherEnabled && (
          <JournalWeatherBanner
            data={weatherMeta.data}
            onOpenWeatherTab={() => setActiveTab("weather")}
          />
        )}
        {/* Rich-Text Document Body */}
        <section aria-label={tx("Dokument & Notizen", "Document & Notes")}>
          {conflict && (
            <div className="entity-conflict-banner" role="alert">
              <div className="entity-conflict-banner-text">
                <AlertTriangle size={16} className="conflict-icon" />
                <div>
                  <strong>
                    {tx(
                      `Sync-Konflikt erkannt (${conflict.conflictCount} Stelle${conflict.conflictCount === 1 ? "" : "n"} in Klammern markiert)`,
                      `Sync conflict detected (${conflict.conflictCount} spot${conflict.conflictCount === 1 ? "" : "s"} marked in parentheses)`,
                    )}
                  </strong>
                  <span>
                    {tx(
                      "Beide Geräte haben dieselbe Stelle geändert. Nichts ging verloren — du kannst im Text korrigieren oder direkt hier auflösen.",
                      "Two devices edited the same spot. Nothing was lost — edit directly or resolve with one click.",
                    )}
                  </span>
                </div>
              </div>
              <div className="entity-conflict-banner-actions">
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  onClick={() => {
                    Promise.resolve(flushSaveRef.current?.())
                      .catch(() => {})
                      .finally(() => setConflictOpen(true));
                  }}
                >
                  {tx("Vergleichen & auflösen…", "Compare & resolve…")}
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={resolvingQuick}
                  onClick={async () => {
                    setResolvingQuick(true);
                    try {
                      await flushSaveRef.current?.();
                      const resolved = await api.resolveEntityConflict(entity.id, "keep_both");
                      setDocOverride({ tick: Date.now(), docJson: resolved.docJson });
                      await onRevisionRestored?.(resolved);
                    } finally {
                      setResolvingQuick(false);
                    }
                  }}
                >
                  {tx("Beide behalten", "Keep both")}
                </button>
              </div>
            </div>
          )}

          <RichEditor
            entityId={entity.id}
            initialDoc={entity.docJson}
            allEntities={allEntities}
            allTypes={allTypes}
            allPredicates={allPredicates}
            attachments={attachments}
            contextDayKey={journalDayKey}
            onSaveDoc={(docJson) => onUpdateEntity({ docJson })}
            onMoveBlocksToJournalDay={onMoveBlocksToJournalDay}
            onSelectEntity={onSelectEntity}
            onEmbeddedObjectMutated={onWorkspaceMutated}
            onEmbeddedObjectRelocated={onEmbeddedObjectRelocated}
            onAttachmentOcrUpdated={onWorkspaceMutated}
            onQuickCreateEntity={onQuickCreateEntity}
            onUploadInlineImage={(file, dataBase64) =>
              onAddAttachment({
                entityId: entity.id,
                filename: file.name,
                mimeType: file.type || "image/png",
                dataBase64,
              })
            }
            insertFactRef={insertFactRef}
            insertImageRef={insertImageRef}
            flushSaveRef={flushSaveRef}
            externalDocOverride={docOverride}
            findTriggerTick={findInNoteTick}
            isVisible={activeTab === "notes"}
            onOpenHistory={() => {
              Promise.resolve(flushSaveRef.current?.())
                .catch(() => {})
                .finally(() => setHistoryOpen(true));
            }}
            onOpenInlineFact={() =>
              onOpenQuickCaptureForEntity(`${entity.title} `, (chipText) => {
                insertFactRef.current?.(chipText);
              })
            }
          />
        </section>
      </div>

      {/* Tab 4: Verknüpfungen & Backlinks */}
      <div
        id="entity-panel-links"
        role="tabpanel"
        aria-labelledby="entity-tab-links"
        className="entity-tab-panel"
        hidden={activeTab !== "links"}
      >
        <section aria-label={tx("Verknüpfungen & Backlinks", "Links & Backlinks")}>
          <div className="section-bar">
            <h2 className="section-title">
              {tx("Verknüpfungen & Backlinks", "Links & Backlinks")} ({totalLinksCount})
            </h2>
            {totalLinksCount > 0 && (
              <div className="segmented-control" role="group" aria-label={tx("Ansicht", "View")}>
                <button
                  type="button"
                  className={linksViewMode === "list" ? "seg-btn active" : "seg-btn"}
                  onClick={() => setLinksViewMode("list")}
                >
                  <List size={13} />
                  <span>{tx("Liste", "List")}</span>
                </button>
                <button
                  type="button"
                  className={linksViewMode === "graph" ? "seg-btn active" : "seg-btn"}
                  onClick={() => setLinksViewMode("graph")}
                >
                  <Network size={13} />
                  <span>{tx("Graph", "Graph")}</span>
                </button>
              </div>
            )}
          </div>

          {totalLinksCount === 0 ? (
            <div className="empty-state">
              {tx(
                "Noch keine Verknüpfungen oder Backlinks — tippe in einer Notiz „@“ zum Verlinken von Objekten.",
                'No links or backlinks yet — type "@" in any note to link objects.',
              )}
            </div>
          ) : linksViewMode === "graph" ? (
            <ObjectGraphView
              detail={detail}
              allEntities={allEntities}
              onSelectEntity={onSelectEntity}
            />
          ) : (
            <div className="links-panel">
              {outgoingLinks.length > 0 && (
                <div className="links-group">
                  <div className="links-group-label">
                    <ArrowRight size={13} /> {tx("Verweist auf", "Links to")} ({outgoingLinks.length})
                  </div>
                  <div className="type-pills">
                    {outgoingLinks.map((target) => (
                      <button
                        key={target.id}
                        type="button"
                        className="pill pill-toggle"
                        onClick={() => onSelectEntity(target.id)}
                      >
                        <span>{target.icon}</span>
                        <span>{target.title}</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {backlinks.length > 0 && (() => {
                // Group incoming structured relations by predicate (e.g. "Besitzer", "Kontakt")
                // and keep text mentions cleanly separated underneath.
                const relGroupsMap = new Map<
                  string,
                  { predicate: PredicateDef; items: typeof backlinks }
                >();
                const docMentions: typeof backlinks = [];

                for (const bl of backlinks) {
                  if (bl.sourceKind === "fact" && bl.predicate) {
                    const existing = relGroupsMap.get(bl.predicate.id);
                    if (existing) {
                      existing.items.push(bl);
                    } else {
                      relGroupsMap.set(bl.predicate.id, { predicate: bl.predicate, items: [bl] });
                    }
                  } else {
                    docMentions.push(bl);
                  }
                }
                const relGroups = Array.from(relGroupsMap.values()).sort((a, b) =>
                  a.predicate.title.localeCompare(b.predicate.title, "de"),
                );
                const entityMap = new Map(allEntities.map((e) => [e.id, e]));

                return (
                  <>
                    {relGroups.map((grp) => {
                      const isExpanded = Boolean(expandedRelGroups[grp.predicate.id]);
                      const visibleItems = isExpanded ? grp.items : grp.items.slice(0, 6);
                      return (
                        <div key={grp.predicate.id} className="links-group">
                          <div className="links-group-label">
                            <ArrowLeft size={13} />
                            <span>
                              {grp.predicate.inverseLabel?.trim() ? (
                                <>
                                  {grp.predicate.icon}{" "}
                                  <strong>{grp.predicate.inverseLabel.trim()}</strong>{" "}
                                  <span style={{ opacity: 0.7 }}>
                                    (← {grp.predicate.title})
                                  </span>{" "}
                                  ({grp.items.length})
                                </>
                              ) : (
                                <>
                                  {grp.predicate.icon} {tx("Relation", "Relation")}:{" "}
                                  <strong>{grp.predicate.title}</strong> ({grp.items.length})
                                </>
                              )}
                            </span>
                          </div>
                          <div className="backlinks-list">
                            {visibleItems.map((bl, idx) => {
                              const fullEnt = entityMap.get(bl.sourceEntity.id);
                              const primaryType = fullEnt?.types[0] ?? null;
                              return (
                                <button
                                  key={`${bl.sourceEntity.id}-${bl.factId ?? idx}`}
                                  type="button"
                                  className="backlink-row"
                                  onClick={() => onSelectEntity(bl.sourceEntity.id)}
                                >
                                  <div className="backlink-head">
                                    <span className="backlink-source">
                                      {bl.sourceEntity.icon} {bl.sourceEntity.title}
                                    </span>
                                    {primaryType && (
                                      <span className="mode-badge">
                                        {primaryType.icon} {primaryType.title}
                                      </span>
                                    )}
                                    <span className="timeline-meta" style={{ marginInlineStart: "auto" }}>
                                      {formatDateTime(bl.timestamp)}
                                    </span>
                                  </div>
                                  {bl.snippet && bl.snippet !== grp.predicate.title && (
                                    <div className="backlink-snippet">{bl.snippet}</div>
                                  )}
                                </button>
                              );
                            })}
                          </div>
                          {grp.items.length > 6 && (
                            <button
                              type="button"
                              className="btn btn-sm"
                              style={{ alignSelf: "flex-start", marginBlockStart: "0.35rem" }}
                              onClick={() =>
                                setExpandedRelGroups((prev) => ({
                                  ...prev,
                                  [grp.predicate.id]: !prev[grp.predicate.id],
                                }))
                              }
                            >
                              {isExpanded
                                ? tx("Weniger anzeigen", "Show less")
                                : tx(
                                    `Alle ${grp.items.length} Einträge anzeigen`,
                                    `Show all ${grp.items.length} entries`,
                                  )}
                            </button>
                          )}
                        </div>
                      );
                    })}

                    {docMentions.length > 0 && (
                      <div className="links-group">
                        <div className="links-group-label">
                          <ArrowLeft size={13} />{" "}
                          {tx("Erwähnt in Notizen", "Mentioned in notes")} ({docMentions.length})
                        </div>
                        <div className="backlinks-list">
                          {docMentions.map((bl, idx) => (
                            <button
                              key={`${bl.sourceEntity.id}-doc-${idx}`}
                              type="button"
                              className="backlink-row"
                              onClick={() => onSelectEntity(bl.sourceEntity.id)}
                            >
                              <div className="backlink-head">
                                <span className="backlink-source">
                                  {bl.sourceEntity.icon} {bl.sourceEntity.title}
                                </span>
                                <span className="mode-badge">
                                  {tx("[[Erwähnung]]", "[[Mention]]")}
                                </span>
                                <span className="timeline-meta" style={{ marginInlineStart: "auto" }}>
                                  {formatDateTime(bl.timestamp)}
                                </span>
                              </div>
                              <div className="backlink-snippet">{bl.snippet}</div>
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                  </>
                );
              })()}
            </div>
          )}
        </section>
      </div>

      {/* Tab 2: Bilder & Anhänge */}
      <div
        id="entity-panel-media"
        role="tabpanel"
        aria-labelledby="entity-tab-media"
        className="entity-tab-panel"
        hidden={activeTab !== "media"}
      >
        <AttachmentsSection
          entityId={entity.id}
          attachments={attachments}
          onAddAttachment={async (input) => {
            await onAddAttachment(input);
          }}
          onDeleteAttachment={onDeleteAttachment}
        />
      </div>

      {/* Tab 4 (Journal pages): An diesem Tag erfasste Facts */}
      {journalDayKey && (
        <div
          id="entity-panel-daylog"
          role="tabpanel"
          aria-labelledby="entity-tab-daylog"
          className="entity-tab-panel"
          hidden={activeTab !== "daylog"}
        >
          <section aria-label="An diesem Tag erfasste Facts">
            <div className="section-bar">
              <h2 className="section-title">
                {tx("An diesem Tag protokolliert", "Logged on this day")} ({dayFacts.length})
              </h2>
            </div>
            {dayFacts.length === 0 ? (
              <div className="empty-state">
                {tx(
                  `Für ${formatIsoDayLong(journalDayKey, locale)} wurden noch keine Facts erfasst.`,
                  `No facts recorded for ${formatIsoDayLong(journalDayKey, locale)} yet.`,
                )}
              </div>
            ) : (
              <div className="timeline-list">
                {dayFacts.map((entry) => (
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
                        <span style={{ color: "var(--text-muted)" }}>{entry.predicate.title}:</span>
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
                          <span className="timeline-value">
                            {formatFactValue(entry.fact, entry.predicate)}
                          </span>
                        )}
                      </div>
                      {entry.fact.note && <div className="timeline-note">{entry.fact.note}</div>}
                    </div>
                    <div className="timeline-meta">{formatDateTime(entry.fact.observedAt)}</div>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      )}

      {/* Tab 3: Strukturierte Eigenschaften, Zeitreihen & Fact-Protokoll */}
      <div
        id="entity-panel-properties"
        role="tabpanel"
        aria-labelledby="entity-tab-properties"
        className="entity-tab-panel"
        hidden={activeTab !== "properties"}
      >
        {/* Structured Temporal Properties */}
        <section aria-label={tx("Eigenschaften & Messwerte", "Properties & Measurements")}>
          <div className="section-bar prop-section-bar">
            <h2 className="section-title">{tx("Eigenschaften & Zeitreihen", "Properties & Time Series")}</h2>
            <div className="prop-toolbar">
              {properties.length >= 8 && (
                <input
                  type="search"
                  className="input prop-filter-input"
                  value={propFilter}
                  onChange={(e) => setPropFilter(e.target.value)}
                  placeholder={tx("Eigenschaft filtern…", "Filter properties…")}
                  aria-label={tx("Eigenschaften filtern", "Filter properties")}
                />
              )}
              {emptyPropCount > 0 && filledPropCount > 0 && (
                <button
                  type="button"
                  className={hideEmptyProps ? "pill pill-active" : "pill pill-toggle"}
                  onClick={() => setHideEmptyProps((v) => !v)}
                  title={
                    hideEmptyProps
                      ? tx("Leere Eigenschaften wieder einblenden", "Show empty properties")
                      : tx("Nicht gesetzte Eigenschaften ausblenden", "Hide unset properties")
                  }
                >
                  {hideEmptyProps
                    ? tx(`Leere zeigen (${emptyPropCount})`, `Show empty (${emptyPropCount})`)
                    : tx(`Nur gesetzte (${filledPropCount})`, `Set only (${filledPropCount})`)}
                </button>
              )}
              {properties.length > 0 && (
                <div className="prop-view-toggle" role="group" aria-label={tx("Ansicht wechseln", "Switch layout")}>
                  <button
                    type="button"
                    className="prop-view-btn"
                    data-active={propViewMode === "table"}
                    onClick={() => handleSetPropViewMode("table")}
                    title={tx("Tabellenansicht", "Table view")}
                    aria-label={tx("Tabellenansicht", "Table view")}
                  >
                    <List size={14} />
                  </button>
                  <button
                    type="button"
                    className="prop-view-btn"
                    data-active={propViewMode === "cards"}
                    onClick={() => handleSetPropViewMode("cards")}
                    title={tx("Kartenansicht", "Card view")}
                    aria-label={tx("Kartenansicht", "Card view")}
                  >
                    <LayoutGrid size={14} />
                  </button>
                </div>
              )}
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => setAddPropOpen(true)}
              >
                <Plus size={14} />
                {tx("Eigenschaft erfassen", "Record property")}
              </button>
            </div>
          </div>

          {shownPropTotal === 0 && !propFilter.trim() ? (
            <div className="empty-state">
              {tx(
                "Noch keine Eigenschaften erfasst — klicke oben auf „Eigenschaft erfassen“ oder weise einen Typ zu.",
                'No properties recorded yet — click "Record property" above or assign a type.',
              )}
            </div>
          ) : visibleProperties.length === 0 ? (
            <div className="empty-state">
              {tx(
                `Keine Eigenschaften passen zum Filter „${propFilter}“.`,
                `No properties match "${propFilter}".`,
              )}
            </div>
          ) : propViewMode === "table" ? (
            <PropertyTable
              subjectId={entity.id}
              properties={visibleProperties}
              allEntities={allEntities}
              allTypes={allTypes}
              birthdayCalendar={birthdayCalendarControl}
              onRecordFact={onRecordFact}
              onRetractFact={onRetractFact}
              onOpenDetail={(s) => setActivePredId(s.predicate.id)}
              onSelectEntity={onSelectEntity}
            />
          ) : (
            <div className="property-grid">
              {visibleProperties.map((summary) => (
                <PropertyCard
                  key={summary.predicate.id}
                  subjectId={entity.id}
                  summary={summary}
                  allEntities={allEntities}
                  allTypes={allTypes}
                  onRecordFact={onRecordFact}
                  onRetractFact={onRetractFact}
                  onOpenDetail={(s) => setActivePredId(s.predicate.id)}
                  onSelectEntity={onSelectEntity}
                />
              ))}
            </div>
          )}
        </section>

        {/* Object Fact Timeline */}
        <section aria-label={tx("Protokoll dieses Objekts", "Fact log for this object")}>
          <div className="section-bar">
            <h2 className="section-title">{tx("Letzte Facts", "Recent facts")} ({recentEvents.length})</h2>
          </div>
          {recentEvents.length === 0 ? (
            <div className="empty-state">
              {tx(
                `Noch keine protokollierten Facts für ${entity.title}.`,
                `No facts recorded for ${entity.title} yet.`,
              )}
            </div>
          ) : (
            <div className="timeline-list">
              {recentEvents.map((entry) => {
                const isEditing = editingRecentFactId === entry.fact.id;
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
                        subjectId={entity.id}
                        allEntities={allEntities}
                        allTypes={allTypes}
                        onSave={onUpdateFact}
                        onCancel={() => setEditingRecentFactId(null)}
                      />
                    </div>
                  );
                }
                return (
                  <div key={entry.fact.id} className="timeline-row">
                    <span>{entry.predicate.icon}</span>
                    <div className="timeline-main">
                      <div className="timeline-headline">
                        <span style={{ color: "var(--text-muted)" }}>{entry.predicate.title}:</span>
                        {!entry.valueEntity && (
                          <span className="timeline-value" style={{ whiteSpace: "pre-wrap" }}>
                            {formatFactValue(entry.fact, entry.predicate)}
                          </span>
                        )}
                        {entry.valueEntity && (
                          <button
                            type="button"
                            className="timeline-subject-btn"
                            onClick={() => onSelectEntity(entry.valueEntity!.id)}
                          >
                            <span>{entry.valueEntity.icon}</span>
                            <span>{entry.valueEntity.title}</span>
                          </button>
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
                        onClick={() => setEditingRecentFactId(entry.fact.id)}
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
            </div>
          )}
        </section>
      </div>

      {/* Subtle Object Metadata Footer (Created / Updated / Revision History) */}
      <footer className="entity-meta-footer" aria-label={tx("Objekt-Zeitstempel", "Object timestamps")}>
        <span>
          {tx("Erstellt:", "Created:")}{" "}
          <time dateTime={entity.createdAt}>{formatFullTimestamp(entity.createdAt, locale)}</time>
        </span>
        <span className="entity-meta-dot" aria-hidden="true">·</span>
        <span>
          {tx("Zuletzt geändert:", "Last modified:")}{" "}
          <time dateTime={entity.updatedAt}>{formatFullTimestamp(entity.updatedAt, locale)}</time>
        </span>
        <span className="entity-meta-dot" aria-hidden="true">·</span>
        <button
          type="button"
          className="entity-meta-history-btn"
          onClick={() => setHistoryOpen(true)}
          title={tx("Änderungshistorie & frühere Versionen anzeigen", "View revision history & previous versions")}
        >
          <History size={12} />
          <span>{tx("Historie", "History")}</span>
        </button>
      </footer>

      {/* Interactive Time-Series / Fact History Modal */}
      <TimeSeriesDialog
        open={Boolean(activeSummary)}
        subjectId={entity.id}
        subjectTitle={entity.title}
        summary={activeSummary}
        allSummaries={properties}
        allEntities={allEntities}
        allTypes={allTypes}
        onClose={() => setActivePredId(null)}
        onRecordFact={onRecordFact}
        onUpdateFact={onUpdateFact}
        onRetractFact={onRetractFact}
        onToggleShowAsTab={
          onUpdatePredicate
            ? async (predicateId, next) => {
                await onUpdatePredicate({ id: predicateId, showAsTab: next });
              }
            : undefined
        }
      />

      {/* Edit Object Types / Traits Modal */}
      <ModalDialog
        open={typesModalOpen}
        onClose={() => setTypesModalOpen(false)}
        title={tx(`Typen für „${entity.title}“ ändern`, `Edit types for "${entity.title}"`)}
      >
        <div className="dialog-body">
          <p style={{ margin: 0, color: "var(--text-muted)", fontSize: "0.84rem" }}>
            {tx(
              "Wähle aus, welche Typen / Traits diesem Objekt zugewiesen sind (Mehrfachauswahl möglich):",
              "Choose which types / traits are assigned to this object (multi-select):",
            )}
          </p>
          {allTypes.length > 4 && (
            <div className="sidebar-filter-wrap">
              <Search size={14} className="sidebar-filter-icon" />
              <input
                ref={typeSearchInputRef}
                className="input type-assign-search-input"
                value={typeSearch}
                onChange={(e) => setTypeSearch(e.target.value)}
                onKeyDown={(e) => {
                  const trimmed = typeSearch.trim();
                  if (e.key === "Escape" && trimmed) {
                    e.preventDefault();
                    e.stopPropagation();
                    setTypeSearch("");
                    return;
                  }
                  if (filteredModalTypes.length === 0) return;
                  if (e.key === "ArrowDown" || e.key === "ArrowRight") {
                    e.preventDefault();
                    setTypeHighlightIdx((i) => (i + 1) % filteredModalTypes.length);
                  } else if (e.key === "ArrowUp" || e.key === "ArrowLeft") {
                    e.preventDefault();
                    setTypeHighlightIdx(
                      (i) => (i - 1 + filteredModalTypes.length) % filteredModalTypes.length,
                    );
                  } else if (e.key === "Enter" && trimmed) {
                    e.preventDefault();
                    const target =
                      filteredModalTypes[Math.min(typeHighlightIdx, filteredModalTypes.length - 1)];
                    if (target) {
                      void onToggleType(target.id);
                      setTypeSearch("");
                      setTypeHighlightIdx(0);
                    }
                  }
                }}
                placeholder={tx(
                  "Typ filtern (z. B. „fi“ → Firma, Enter zum Umschalten)…",
                  'Filter types (e.g. "co" → Company, Enter to toggle)…',
                )}
                aria-label={tx("Typen filtern", "Filter types")}
                autoFocus
              />
              {typeSearch && (
                <button
                  type="button"
                  className="sidebar-filter-clear"
                  onClick={() => {
                    setTypeSearch("");
                    typeSearchInputRef.current?.focus();
                  }}
                  aria-label={tx("Typ-Filter leeren", "Clear type filter")}
                >
                  <X size={13} />
                </button>
              )}
            </div>
          )}
          {filteredModalTypes.length === 0 ? (
            <div className="empty-state">{tx("Kein passender Typ gefunden.", "No matching type found.")}</div>
          ) : (
            <div className="type-assign-grid">
              {filteredModalTypes.map((t, idx) => {
                const active = assignedTypeIds.has(t.id);
                const highlighted =
                  Boolean(typeSearch.trim()) &&
                  idx === Math.min(typeHighlightIdx, filteredModalTypes.length - 1);
                return (
                  <button
                    key={t.id}
                    type="button"
                    className="type-assign-option"
                    data-active={active}
                    data-highlighted={highlighted}
                    aria-pressed={active}
                    onMouseEnter={() => {
                      if (typeSearch.trim()) setTypeHighlightIdx(idx);
                    }}
                    onClick={() => onToggleType(t.id)}
                  >
                    <span className="type-assign-check" aria-hidden="true">
                      {active && <Check size={12} />}
                    </span>
                    <span className="type-assign-icon">{t.icon}</span>
                    <span className="type-assign-title">{t.title}</span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
        <div className="dialog-footer">
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => setTypesModalOpen(false)}
          >
            {tx("Fertig", "Done")}
          </button>
        </div>
      </ModalDialog>

      {/* Pick a Predicate to log on this Entity */}
      <ModalDialog
        open={addPropOpen}
        onClose={() => setAddPropOpen(false)}
        title={tx(`Eigenschaft für ${entity.title} wählen`, `Choose property for ${entity.title}`)}
      >
        <div className="dialog-body">
          <p style={{ margin: 0, color: "var(--text-muted)", fontSize: "0.84rem" }}>
            {tx(
              "Wähle eine Eigenschaft aus, um direkt einen neuen Fact (auch rückdatiert) zu erfassen:",
              "Pick a property to record a new fact (including backdated entries):",
            )}
          </p>
          <div className="predicate-table">
            {(availablePredicates.length > 0 ? availablePredicates : allPredicates)
              .filter((pred) => !pred.formula?.trim())
              .map((pred) => (
              <button
                key={pred.id}
                type="button"
                className="btn"
                style={{ justifyContent: "flex-start", padding: "0.65rem 0.8rem" }}
                onClick={() => {
                  setAddPropOpen(false);
                  setActivePredId(pred.id);
                }}
              >
                <span>{pred.icon}</span>
                <span>{pred.title}</span>
                {pred.unit && <span className="mode-badge">{pred.unit}</span>}
              </button>
            ))}
          </div>
        </div>
      </ModalDialog>

      {/* Confirm Move to Trash Modal */}
      <ModalDialog
        open={deleteConfirmOpen}
        onClose={() => setDeleteConfirmOpen(false)}
        title={tx("In den Papierkorb verschieben?", "Move to trash?")}
      >
        <div className="dialog-body">
          <p style={{ margin: 0, fontSize: "0.88rem" }}>
            {tx("Möchtest du", "Do you want to move")}{" "}
            <strong>{entity.icon} {entity.title}</strong>{" "}
            {tx(
              "in den Papierkorb verschieben? Das Objekt (samt Facts & Anhängen) bleibt 30 Tage lang wiederherstellbar und wird danach automatisch endgültig gelöscht.",
              "to the trash? The object (including facts & attachments) remains recoverable for 30 days and is automatically purged afterwards.",
            )}
          </p>
          <p style={{ margin: 0, color: "var(--text-muted)", fontSize: "0.82rem" }}>
            {tx(
              "Tipp: Wenn du das Objekt dauerhaft aber ausgeblendet behalten möchtest, wähle stattdessen „Archivieren“.",
              'Tip: If you want to keep the history, choose "Archive" instead.',
            )}
          </p>
        </div>
        <div className="dialog-footer">
          <button type="button" className="btn" onClick={() => setDeleteConfirmOpen(false)}>
            {tx("Abbrechen", "Cancel")}
          </button>
          {!entity.archived && (
            <button
              type="button"
              className="btn"
              onClick={async () => {
                setDeleteConfirmOpen(false);
                await onArchiveEntity(entity.id, true);
              }}
            >
              <Archive size={14} />
              {tx("Stattdessen archivieren", "Archive instead")}
            </button>
          )}
          <button
            type="button"
            className="btn btn-danger-solid"
            disabled={deleting}
            onClick={async () => {
              setDeleting(true);
              try {
                await onDeleteEntity(entity.id);
                setDeleteConfirmOpen(false);
              } finally {
                setDeleting(false);
              }
            }}
          >
            <Trash2 size={14} />
            {tx("Endgültig löschen", "Delete permanently")}
          </button>
        </div>
      </ModalDialog>

      <EntityContactSyncDialog
        open={contactSyncOpen}
        entityId={entity.id}
        entityTitle={titleDraft.trim() || entity.title}
        initialStatus={carddavStatus}
        onClose={() => setContactSyncOpen(false)}
        onSynced={async (nextStatus) => {
          setCarddavStatus(nextStatus);
          await onWorkspaceMutated?.();
        }}
      />

      <NoteHistoryDialog
        open={historyOpen}
        entityId={entity.id}
        entityTitle={entity.title}
        entityIcon={entity.icon}
        onClose={() => setHistoryOpen(false)}
        onSelectEntity={onSelectEntity}
        onRestored={(restored) => {
          setDocOverride({ tick: Date.now(), docJson: restored.docJson });
          if (restored.title !== titleDraft) {
            setTitleDraft(restored.title);
          }
          onRevisionRestored?.(restored).catch(() => {});
        }}
      />

      {typeMenu && (
        <div
          ref={typeMenuRef}
          className="type-context-menu"
          role="menu"
          aria-label={tx(
            `Objekte vom Typ ${typeMenu.type.title}`,
            `Objects of type ${typeMenu.type.title}`,
          )}
          style={{ left: typeMenu.x, top: typeMenu.y }}
        >
          <div className="type-context-menu-header">
            <span className="type-context-menu-title">
              <span>{typeMenu.type.icon}</span>
              <span>{typeMenu.type.title}</span>
              <span className="type-context-menu-count">{typeMenuEntities.length}</span>
            </span>
            <button
              type="button"
              className="icon-btn"
              onClick={() => setTypeMenu(null)}
              aria-label={tx("Schließen", "Close")}
            >
              <X size={13} />
            </button>
          </div>

          <div className="type-context-menu-actions">
            {onOpenType && (
              <button
                type="button"
                className="type-context-menu-action"
                role="menuitem"
                onClick={() => {
                  const id = typeMenu.type.id;
                  setTypeMenu(null);
                  onOpenType(id);
                }}
              >
                <List size={14} />
                <span>{tx("Alle Objekte als Liste / Tabelle öffnen", "Open all objects as list / table")}</span>
              </button>
            )}
            {onOpenTypeInSplit && (
              <button
                type="button"
                className="type-context-menu-action"
                role="menuitem"
                onClick={() => {
                  const id = typeMenu.type.id;
                  setTypeMenu(null);
                  onOpenTypeInSplit(id);
                }}
              >
                <Columns2 size={14} />
                <span>{tx("In geteilter Ansicht (Split) öffnen", "Open in split view")}</span>
              </button>
            )}
            {onNewObjectForType && (
              <button
                type="button"
                className="type-context-menu-action"
                role="menuitem"
                onClick={() => {
                  const id = typeMenu.type.id;
                  setTypeMenu(null);
                  onNewObjectForType(id);
                }}
              >
                <Plus size={14} />
                <span>
                  {tx(`Neues Objekt (${typeMenu.type.title})`, `New object (${typeMenu.type.title})`)}
                </span>
              </button>
            )}
          </div>

          <div className="type-context-menu-divider" />

          {typeMenuEntities.length > 6 && (
            <div className="type-context-menu-search">
              <input
                className="input"
                type="search"
                autoFocus
                placeholder={tx(
                  `${typeMenuEntities.length} Einträge filtern…`,
                  `Filter ${typeMenuEntities.length} items…`,
                )}
                value={typeMenuFilter}
                onChange={(e) => setTypeMenuFilter(e.target.value)}
              />
            </div>
          )}

          <div className="type-context-menu-list" role="group">
            {filteredTypeMenuEntities.length === 0 ? (
              <div className="type-context-menu-empty">
                {tx("Keine passenden Objekte gefunden.", "No matching objects found.")}
              </div>
            ) : (
              filteredTypeMenuEntities.map((item) => {
                const isCurrent = item.id === entity.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    className="type-context-menu-item"
                    data-current={isCurrent ? "true" : undefined}
                    role="menuitem"
                    onClick={() => {
                      setTypeMenu(null);
                      if (!isCurrent) onSelectEntity(item.id);
                    }}
                  >
                    <span className="type-context-menu-item-icon">{item.icon}</span>
                    <span className="type-context-menu-item-title">{item.title}</span>
                    {isCurrent && (
                      <span className="type-context-menu-current-badge">
                        {tx("Aktuell", "Current")}
                      </span>
                    )}
                  </button>
                );
              })
            )}
          </div>
        </div>
      )}

      {conflict && (
        <ConflictResolveDialog
          open={conflictOpen}
          conflict={conflict}
          entityTitle={entity.title}
          entityIcon={entity.icon}
          currentDocJson={entity.docJson}
          onClose={() => setConflictOpen(false)}
          onSelectEntity={onSelectEntity}
          onResolved={(resolved) => {
            setDocOverride({ tick: Date.now(), docJson: resolved.docJson });
            if (resolved.title !== titleDraft) {
              setTitleDraft(resolved.title);
            }
            onRevisionRestored?.(resolved).catch(() => {});
          }}
        />
      )}
    </div>
  );
}
