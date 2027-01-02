import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import {
  Archive,
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Bookmark,
  CheckSquare,
  Columns3,
  Filter,
  Kanban,
  LayoutGrid,
  Loader2,
  Pin,
  Plus,
  Search,
  Table2,
  Trash2,
  Unlink2,
  X,
} from "lucide-react";
import { api } from "../api";
import { getLocale, useI18n } from "../i18n";
import { formatPredicateNumber } from "../utils/format";
import {
  formatDateTimeValue,
  formatRatingStars,
  parseMultiSelectValue,
} from "../utils/valueTypes";
import {
  loadCachedSavedViews,
  persistSavedViews,
  subscribeSavedViews,
} from "../utils/savedViews";
import type {
  EntityRefBadge,
  PredicateDef,
  SavedTypeView,
  TypeDatabaseRow,
  TypeDatabaseView as TypeDatabaseViewData,
  TypeTablePropertyValue,
} from "../types";
import { formatDateTime } from "../utils/format";
import { SearchableSelect } from "./SearchableSelect";
import { SelectValueBadges } from "./SelectValueInput";

type SummaryAgg = "sum" | "avg" | "min" | "max" | "count";
const AGG_CYCLE: readonly SummaryAgg[] = ["sum", "avg", "min", "max", "count"] as const;

interface TypeDatabasePanelProps {
  activeType: EntityRefBadge;
  activeSavedView?: SavedTypeView | null;
  refreshKey: number;
  selectedIds: Set<string>;
  onChangeSelectedIds: (next: Set<string>) => void;
  bulkBusy: { label: string; done: number; total: number } | null;
  onSelectEntity: (entityId: string) => void;
  onNewObjectForType: (typeId: string) => void;
  onRequestBulkDelete: (ids: string[]) => void;
  onBulkArchive: () => void;
  onBulkRemoveType: () => void;
  onMutated?: () => void;
}

type DbViewMode = "table" | "kanban" | "cards";
const PAGE_STEP = 100;
const EMPTY_GROUP_KEY = "__empty__";
const TYPE_VIEW_PREFS_STORAGE_KEY = "seshat:type-view-prefs:v1";

interface TypeViewPrefs {
  viewMode?: DbViewMode;
  kanbanPredId?: string;
  visiblePredIds?: string[];
  extraColumnsByPred?: Record<string, string[]>;
  columnOrderByPred?: Record<string, string[]>;
}

function isDefaultPredicateForType(pred: PredicateDef, typeId: string): boolean {
  return (
    pred.defaultForTypeId === typeId ||
    (Array.isArray(pred.defaultForTypeIds) && pred.defaultForTypeIds.includes(typeId))
  );
}

function loadAllTypeViewPrefs(): Record<string, TypeViewPrefs> {
  try {
    const raw = window.localStorage.getItem(TYPE_VIEW_PREFS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? (parsed as Record<string, TypeViewPrefs>) : {};
  } catch {
    return {};
  }
}

function readTypeViewPrefs(typeId: string): TypeViewPrefs {
  return loadAllTypeViewPrefs()[typeId] ?? {};
}

function writeTypeViewPrefs(typeId: string, updater: (prev: TypeViewPrefs) => TypeViewPrefs): void {
  try {
    const all = loadAllTypeViewPrefs();
    all[typeId] = updater(all[typeId] ?? {});
    window.localStorage.setItem(TYPE_VIEW_PREFS_STORAGE_KEY, JSON.stringify(all));
  } catch {
    // ignore storage quota / private-mode errors
  }
}

function getWorkflowStatusRank(label: string): number | null {
  const norm = label.trim().toLowerCase();
  if (!norm) return null;
  if (["idee", "ideen", "idea", "ideas", "backlog", "entwurf", "draft", "sammeln"].includes(norm)) {
    return 10;
  }
  if (["offen", "open", "todo", "to-do", "to do", "geplant", "planned", "neu", "new", "bereit", "ready"].includes(norm)) {
    return 20;
  }
  if (["in arbeit", "in progress", "in-progress", "aktiv", "active", "doing", "läuft", "laeuft", "begonnen"].includes(norm)) {
    return 30;
  }
  if (["wartet", "warten", "waiting", "blockiert", "blocked", "pausiert", "on hold", "rückfrage", "rueckfrage"].includes(norm)) {
    return 40;
  }
  if (["review", "prüfen", "pruefen", "testen", "testing", "kontrolle"].includes(norm)) {
    return 50;
  }
  if (["erledigt", "done", "fertig", "abgeschlossen", "closed", "completed", "gelöst", "geloest"].includes(norm)) {
    return 60;
  }
  if (["abgebrochen", "cancelled", "canceled", "verworfen", "archiviert", "archived"].includes(norm)) {
    return 70;
  }
  return null;
}

function formatPropValue(
  pred: PredicateDef,
  val: TypeTablePropertyValue | undefined,
  tx: (de: string, en: string) => string,
): string {
  if (!val) return "";
  if (val.valueEntityTitle) {
    return `${val.valueEntityIcon ?? "📄"} ${val.valueEntityTitle}`;
  }
  if (val.valueNumber !== null && val.valueNumber !== undefined) {
    if (pred.valueType === "rating") {
      return `${formatRatingStars(val.valueNumber)} (${Math.round(val.valueNumber)}/5)`;
    }
    const formatted = formatPredicateNumber(val.valueNumber, pred, getLocale());
    return pred.unit ? `${formatted} ${pred.unit}` : formatted;
  }
  if (val.valueBool !== null && val.valueBool !== undefined) {
    return val.valueBool ? tx("Ja", "Yes") : tx("Nein", "No");
  }
  if (val.valueText && pred.valueType === "datetime") {
    return formatDateTimeValue(val.valueText, getLocale());
  }
  if (val.valueText && pred.valueType === "multi_select") {
    return parseMultiSelectValue(val.valueText).join(", ");
  }
  return val.valueText ?? "";
}

function getGroupKey(
  pred: PredicateDef,
  val: TypeTablePropertyValue | undefined,
  tx: (de: string, en: string) => string,
): { key: string; label: string; rawText?: string; rawBool?: boolean; rawEntityId?: string } {
  if (!val) return { key: EMPTY_GROUP_KEY, label: tx("Ohne Wert", "No value") };
  if (pred.valueType === "boolean" && val.valueBool !== null && val.valueBool !== undefined) {
    return {
      key: val.valueBool ? "true" : "false",
      label: val.valueBool ? tx("Ja", "Yes") : tx("Nein", "No"),
      rawBool: val.valueBool,
    };
  }
  if (pred.valueType === "entity_ref" && val.valueEntityId) {
    return {
      key: `ent:${val.valueEntityId}`,
      label: `${val.valueEntityIcon ?? "📄"} ${val.valueEntityTitle ?? val.valueEntityId}`,
      rawEntityId: val.valueEntityId,
    };
  }
  const text = (val.valueText ?? formatPropValue(pred, val, tx)).trim();
  if (!text) return { key: EMPTY_GROUP_KEY, label: tx("Ohne Wert", "No value") };
  return { key: `txt:${text.toLowerCase()}`, label: text, rawText: text };
}

function pickDefaultKanbanPredicate(preds: PredicateDef[]): string {
  const manual = preds.filter((p) => !p.formula?.trim());
  const prioritySlugs = ["status", "kategorie", "category", "phase", "prioritaet", "priority", "zustand"];
  for (const s of prioritySlugs) {
    const found = manual.find(
      (p) => p.slug.toLowerCase() === s || p.title.toLowerCase() === s,
    );
    if (found) return found.id;
  }
  const selectPred = manual.find((p) => p.valueType === "select");
  if (selectPred) return selectPred.id;
  const groupable = manual.find(
    (p) =>
      p.valueType === "select" ||
      p.valueType === "multi_select" ||
      p.valueType === "text" ||
      p.valueType === "boolean" ||
      p.valueType === "entity_ref",
  );
  return groupable?.id ?? manual[0]?.id ?? "";
}

export function TypeDatabasePanel({
  activeType,
  activeSavedView = null,
  refreshKey,
  selectedIds,
  onChangeSelectedIds,
  bulkBusy,
  onSelectEntity,
  onNewObjectForType,
  onRequestBulkDelete,
  onBulkArchive,
  onBulkRemoveType,
  onMutated,
}: TypeDatabasePanelProps) {
  const { tx } = useI18n();
  const [dbView, setDbView] = useState<TypeDatabaseViewData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const initialPrefs = readTypeViewPrefs(activeType.id);
  const [viewMode, setViewModeState] = useState<DbViewMode>(initialPrefs.viewMode ?? "table");
  const [query, setQuery] = useState("");
  const [sortCol, setSortCol] = useState<string>("updated");
  const [sortDir, setSortDir] = useState<"asc" | "desc">("desc");
  const [visibleCount, setVisibleCount] = useState(PAGE_STEP);

  // Column visibility
  const [visiblePredIds, setVisiblePredIds] = useState<string[]>([]);
  const [colsOpen, setColsOpen] = useState(false);
  const colsWrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!colsOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (colsWrapRef.current && !colsWrapRef.current.contains(e.target as Node)) {
        setColsOpen(false);
      }
    };
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === "Escape") setColsOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onEsc);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onEsc);
    };
  }, [colsOpen]);

  // Property filter
  const [filterPredId, setFilterPredId] = useState<string>("");
  const [filterVal, setFilterVal] = useState<string>("");

  // Table summary footer aggregators per predicateId
  const [summaryAggByPred, setSummaryAggByPred] = useState<Record<string, SummaryAgg>>({});

  // Saved Views (synced across devices)
  const [allSavedViews, setAllSavedViews] = useState<SavedTypeView[]>(loadCachedSavedViews);
  const [activeSavedViewId, setActiveSavedViewId] = useState<string | null>(activeSavedView?.id ?? null);
  const [saveViewOpen, setSaveViewOpen] = useState(false);
  const [saveViewName, setSaveViewName] = useState("");
  const [saveViewPin, setSaveViewPin] = useState(true);

  useEffect(() => subscribeSavedViews(setAllSavedViews), []);

  const typeSavedViews = useMemo(
    () => allSavedViews.filter((v) => v.typeId === activeType.id),
    [allSavedViews, activeType.id],
  );

  const applySavedView = useCallback((v: SavedTypeView) => {
    setActiveSavedViewId(v.id);
    setViewModeState(v.viewMode || "table");
    setQuery(v.query || "");
    setFilterPredId(v.filterPred || "");
    setFilterVal(v.filterVal || "");
    setSortCol(v.sortCol || "updated");
    setSortDir(v.sortDir === "asc" ? "asc" : "desc");
    if (v.kanbanPredId) setKanbanPredIdState(v.kanbanPredId);
    if (Array.isArray(v.visiblePredIds) && v.visiblePredIds.length > 0) {
      setVisiblePredIds(v.visiblePredIds);
    }
    setVisibleCount(PAGE_STEP);
  }, []);

  useEffect(() => {
    if (activeSavedView && activeSavedView.typeId === activeType.id) {
      applySavedView(activeSavedView);
    }
  }, [activeSavedView, activeType.id, applySavedView]);

  const handleSaveCurrentView = async () => {
    const trimmed = saveViewName.trim();
    if (!trimmed) return;
    const newView: SavedTypeView = {
      id: `sv-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      name: trimmed,
      icon: activeType.icon || "🔖",
      typeId: activeType.id,
      viewMode,
      query,
      filterPred: filterPredId,
      filterVal,
      sortCol,
      sortDir,
      kanbanPredId: kanbanPredId || null,
      visiblePredIds: visiblePredIds.length > 0 ? visiblePredIds : null,
      pinnedInSidebar: saveViewPin,
    };
    const next = [...allSavedViews, newView];
    setAllSavedViews(next);
    setActiveSavedViewId(newView.id);
    setSaveViewName("");
    setSaveViewOpen(false);
    await persistSavedViews(next);
  };

  const handleTogglePinSavedView = async (id: string) => {
    const next = allSavedViews.map((v) =>
      v.id === id ? { ...v, pinnedInSidebar: !v.pinnedInSidebar } : v,
    );
    setAllSavedViews(next);
    await persistSavedViews(next);
  };

  const handleDeleteSavedView = async (id: string) => {
    const next = allSavedViews.filter((v) => v.id !== id);
    setAllSavedViews(next);
    if (activeSavedViewId === id) setActiveSavedViewId(null);
    await persistSavedViews(next);
  };

  // Kanban state (persisted per type)
  const [kanbanPredId, setKanbanPredIdState] = useState<string>(initialPrefs.kanbanPredId ?? "");
  const [dragEntityId, setDragEntityId] = useState<string | null>(null);
  const [dragOverCol, setDragOverCol] = useState<string | null>(null);
  const [movingCardId, setMovingCardId] = useState<string | null>(null);
  const [newColName, setNewColName] = useState("");
  const [extraColumnsByPred, setExtraColumnsByPred] = useState<Record<string, string[]>>(
    initialPrefs.extraColumnsByPred ?? {},
  );
  const [columnOrderByPred, setColumnOrderByPred] = useState<Record<string, string[]>>(
    initialPrefs.columnOrderByPred ?? {},
  );

  const setViewMode = useCallback(
    (next: DbViewMode) => {
      setViewModeState(next);
      writeTypeViewPrefs(activeType.id, (prev) => ({ ...prev, viewMode: next }));
    },
    [activeType.id],
  );

  const setKanbanPredId = useCallback(
    (next: string | ((prev: string) => string)) => {
      setKanbanPredIdState((prev) => {
        const resolved = typeof next === "function" ? next(prev) : next;
        writeTypeViewPrefs(activeType.id, (stored) => ({ ...stored, kanbanPredId: resolved }));
        return resolved;
      });
    },
    [activeType.id],
  );

  const extraColumns = useMemo(
    () => (kanbanPredId ? extraColumnsByPred[kanbanPredId] ?? [] : []),
    [extraColumnsByPred, kanbanPredId],
  );

  const columnOrder = useMemo(
    () => (kanbanPredId ? columnOrderByPred[kanbanPredId] ?? [] : []),
    [columnOrderByPred, kanbanPredId],
  );

  const lastClickedIdxRef = useRef<number | null>(null);

  const loadDatabase = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await api.getTypeDatabaseView(activeType.id);
      setDbView(data);
      const storedPrefs = readTypeViewPrefs(activeType.id);
      const validIds = new Set(data.predicates.map((p) => p.id));
      setVisiblePredIds(() => {
        if (Array.isArray(storedPrefs.visiblePredIds)) {
          return storedPrefs.visiblePredIds.filter((id) => validIds.has(id));
        }
        const ownDefaults = data.predicates.filter(
          (p) => isDefaultPredicateForType(p, activeType.id) && !p.hideWhenEmpty,
        );
        if (ownDefaults.length > 0) {
          return ownDefaults.map((p) => p.id);
        }
        return data.predicates.slice(0, 5).map((p) => p.id);
      });
      setKanbanPredIdState((prev) => {
        const candidate = storedPrefs.kanbanPredId || prev;
        if (candidate && data.predicates.some((p) => p.id === candidate)) return candidate;
        return pickDefaultKanbanPredicate(data.predicates);
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [activeType.id]);

  useEffect(() => {
    const prefs = readTypeViewPrefs(activeType.id);
    setViewModeState(prefs.viewMode ?? "table");
    setVisiblePredIds(prefs.visiblePredIds ?? []);
    setKanbanPredIdState(prefs.kanbanPredId ?? "");
    setExtraColumnsByPred(prefs.extraColumnsByPred ?? {});
    setColumnOrderByPred(prefs.columnOrderByPred ?? {});
    setFilterPredId("");
    setFilterVal("");
    setQuery("");
    setSortCol("updated");
    setSortDir("desc");
    setVisibleCount(PAGE_STEP);
    setNewColName("");
    lastClickedIdxRef.current = null;
    loadDatabase();
  }, [activeType.id, loadDatabase]);

  useEffect(() => {
    if (refreshKey > 0) {
      loadDatabase();
    }
  }, [refreshKey, loadDatabase]);

  const predicates = dbView?.predicates ?? [];
  const allRows = dbView?.rows ?? [];

  const visiblePredicates = useMemo(
    () => predicates.filter((p) => visiblePredIds.includes(p.id)),
    [predicates, visiblePredIds],
  );

  const filterPred = useMemo(
    () => predicates.find((p) => p.id === filterPredId) ?? null,
    [predicates, filterPredId],
  );

  // Distinct options for property filter dropdown
  const filterDistinctValues = useMemo(() => {
    if (!filterPred) return [];
    const seen = new Map<string, string>();
    for (const row of allRows) {
      const val = row.values[filterPred.id];
      const text = formatPropValue(filterPred, val, tx);
      if (text) seen.set(text.toLowerCase(), text);
    }
    return Array.from(seen.values()).sort((a, b) => a.localeCompare(b, "de"));
  }, [filterPred, allRows, tx]);

  const filteredAndSortedRows = useMemo(() => {
    const q = query.trim().toLowerCase();
    const fv = filterVal.trim().toLowerCase();

    const filtered = allRows.filter((row) => {
      if (q) {
        let matched = row.title.toLowerCase().includes(q);
        if (!matched) {
          for (const p of predicates) {
            const formatted = formatPropValue(p, row.values[p.id], tx).toLowerCase();
            if (formatted.includes(q)) {
              matched = true;
              break;
            }
          }
        }
        if (!matched) return false;
      }
      if (filterPred && fv) {
        if (fv === EMPTY_GROUP_KEY) {
          if (row.values[filterPred.id]) return false;
        } else {
          const text = formatPropValue(filterPred, row.values[filterPred.id], tx).toLowerCase();
          if (!text.includes(fv)) return false;
        }
      }
      return true;
    });

    const predById = new Map(predicates.map((p) => [p.id, p]));
    const dir = sortDir === "asc" ? 1 : -1;

    filtered.sort((a, b) => {
      if (sortCol === "title") return a.title.localeCompare(b.title, "de") * dir;
      if (sortCol === "facts") return (a.factCount - b.factCount) * dir;
      if (sortCol === "updated") return a.updatedAt.localeCompare(b.updatedAt) * dir;

      const pred = predById.get(sortCol);
      if (!pred) return 0;
      const va = a.values[pred.id];
      const vb = b.values[pred.id];
      if (!va && !vb) return 0;
      if (!va) return 1; // always keep empty values at the bottom
      if (!vb) return -1;

      if (pred.valueType === "number" || pred.valueType === "rating") {
        const na = va.valueNumber ?? Number.NEGATIVE_INFINITY;
        const nb = vb.valueNumber ?? Number.NEGATIVE_INFINITY;
        return (na - nb) * dir;
      }
      if (pred.valueType === "boolean") {
        return (Number(Boolean(va.valueBool)) - Number(Boolean(vb.valueBool))) * dir;
      }
      const sa = formatPropValue(pred, va, tx);
      const sb = formatPropValue(pred, vb, tx);
      return sa.localeCompare(sb, "de") * dir;
    });

    return filtered;
  }, [allRows, predicates, query, filterPred, filterVal, sortCol, sortDir, tx]);

  const toggleSort = (col: string) => {
    if (sortCol === col) {
      setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    } else {
      setSortCol(col);
      setSortDir(col === "updated" || col === "facts" ? "desc" : "asc");
    }
  };

  const handleToggleRowSelect = (idx: number, id: string, e: MouseEvent) => {
    e.stopPropagation();
    const next = new Set(selectedIds);
    if (e.shiftKey && lastClickedIdxRef.current !== null) {
      const start = Math.min(lastClickedIdxRef.current, idx);
      const end = Math.max(lastClickedIdxRef.current, idx);
      const shouldSelect = !selectedIds.has(id);
      for (let i = start; i <= end; i += 1) {
        const item = filteredAndSortedRows[i];
        if (!item) continue;
        if (shouldSelect) next.add(item.entityId);
        else next.delete(item.entityId);
      }
    } else {
      if (next.has(id)) next.delete(id);
      else next.add(id);
    }
    onChangeSelectedIds(next);
    lastClickedIdxRef.current = idx;
  };

  const filteredSelectedCount = useMemo(
    () => filteredAndSortedRows.filter((r) => selectedIds.has(r.entityId)).length,
    [filteredAndSortedRows, selectedIds],
  );
  const allFilteredSelected =
    filteredAndSortedRows.length > 0 && filteredSelectedCount === filteredAndSortedRows.length;

  const handleToggleSelectAllFiltered = () => {
    const next = new Set(selectedIds);
    if (allFilteredSelected) {
      for (const r of filteredAndSortedRows) next.delete(r.entityId);
    } else {
      for (const r of filteredAndSortedRows) next.add(r.entityId);
    }
    onChangeSelectedIds(next);
  };

  // Kanban grouping
  const kanbanPred = useMemo(
    () => predicates.find((p) => p.id === kanbanPredId) ?? null,
    [predicates, kanbanPredId],
  );

  const kanbanColumns = useMemo(() => {
    if (!kanbanPred) return [];
    const map = new Map<
      string,
      {
        key: string;
        label: string;
        rawText?: string;
        rawBool?: boolean;
        rawEntityId?: string;
        rows: TypeDatabaseRow[];
      }
    >();

    if (kanbanPred.valueType === "boolean") {
      map.set("true", { key: "true", label: tx("Ja", "Yes"), rawBool: true, rows: [] });
      map.set("false", { key: "false", label: tx("Nein", "No"), rawBool: false, rows: [] });
    }

    const optionOrderIndex = new Map<string, number>();
    if (
      (kanbanPred.valueType === "select" || kanbanPred.valueType === "multi_select") &&
      Array.isArray(kanbanPred.options)
    ) {
      kanbanPred.options.forEach((opt, idx) => {
        const lbl = opt.label.trim();
        if (!lbl) return;
        const k = `txt:${lbl.toLowerCase()}`;
        optionOrderIndex.set(k, idx);
        if (!map.has(k)) {
          map.set(k, { key: k, label: lbl, rawText: lbl, rows: [] });
        }
      });
    }

    for (const colName of extraColumns) {
      const k = `txt:${colName.toLowerCase()}`;
      if (!map.has(k)) {
        map.set(k, { key: k, label: colName, rawText: colName, rows: [] });
      }
    }

    for (const row of filteredAndSortedRows) {
      const g = getGroupKey(kanbanPred, row.values[kanbanPred.id], tx);
      if (!map.has(g.key)) {
        map.set(g.key, { ...g, rows: [] });
      }
      map.get(g.key)!.rows.push(row);
    }

    const orderIndex = new Map(columnOrder.map((k, idx) => [k, idx]));
    const cols = Array.from(map.values());
    cols.sort((a, b) => {
      if (a.key === EMPTY_GROUP_KEY) return 1;
      if (b.key === EMPTY_GROUP_KEY) return -1;
      const oa = orderIndex.get(a.key);
      const ob = orderIndex.get(b.key);
      if (oa !== undefined && ob !== undefined) return oa - ob;
      if (oa !== undefined) return -1;
      if (ob !== undefined) return 1;
      const sa = optionOrderIndex.get(a.key);
      const sb = optionOrderIndex.get(b.key);
      if (sa !== undefined && sb !== undefined) return sa - sb;
      if (sa !== undefined) return -1;
      if (sb !== undefined) return 1;
      const ra = getWorkflowStatusRank(a.label);
      const rb = getWorkflowStatusRank(b.label);
      if (ra !== null && rb !== null && ra !== rb) return ra - rb;
      if (ra !== null && rb === null) return -1;
      if (ra === null && rb !== null) return 1;
      return a.label.localeCompare(b.label, "de");
    });
    return cols;
  }, [kanbanPred, filteredAndSortedRows, extraColumns, columnOrder, tx]);

  const handleMoveKanbanColumn = useCallback(
    (colKey: string, delta: -1 | 1) => {
      if (!kanbanPredId || colKey === EMPTY_GROUP_KEY) return;
      const movableKeys = kanbanColumns
        .filter((c) => c.key !== EMPTY_GROUP_KEY)
        .map((c) => c.key);
      const idx = movableKeys.indexOf(colKey);
      const targetIdx = idx + delta;
      if (idx < 0 || targetIdx < 0 || targetIdx >= movableKeys.length) return;
      const nextOrder = [...movableKeys];
      const [moved] = nextOrder.splice(idx, 1);
      nextOrder.splice(targetIdx, 0, moved);
      setColumnOrderByPred((prev) => {
        const updated = { ...prev, [kanbanPredId]: nextOrder };
        writeTypeViewPrefs(activeType.id, (stored) => ({
          ...stored,
          columnOrderByPred: updated,
        }));
        return updated;
      });
    },
    [activeType.id, kanbanColumns, kanbanPredId],
  );

  const handleAddKanbanColumn = useCallback(
    (rawName: string) => {
      const name = rawName.trim();
      if (!name || !kanbanPredId) return;
      const key = `txt:${name.toLowerCase()}`;
      setExtraColumnsByPred((prev) => {
        const list = prev[kanbanPredId] ?? [];
        if (list.some((c) => c.toLowerCase() === name.toLowerCase())) return prev;
        const updated = { ...prev, [kanbanPredId]: [...list, name] };
        writeTypeViewPrefs(activeType.id, (stored) => ({
          ...stored,
          extraColumnsByPred: updated,
        }));
        return updated;
      });
      setColumnOrderByPred((prev) => {
        const current =
          prev[kanbanPredId] ??
          kanbanColumns.filter((c) => c.key !== EMPTY_GROUP_KEY).map((c) => c.key);
        if (current.includes(key)) return prev;
        const updated = { ...prev, [kanbanPredId]: [...current, key] };
        writeTypeViewPrefs(activeType.id, (stored) => ({
          ...stored,
          columnOrderByPred: updated,
        }));
        return updated;
      });
    },
    [activeType.id, kanbanColumns, kanbanPredId],
  );

  const handleRemoveExtraKanbanColumn = useCallback(
    (colLabel: string, colKey: string) => {
      if (!kanbanPredId) return;
      setExtraColumnsByPred((prev) => {
        const list = prev[kanbanPredId] ?? [];
        const nextList = list.filter((c) => c.toLowerCase() !== colLabel.toLowerCase());
        const updated = { ...prev, [kanbanPredId]: nextList };
        writeTypeViewPrefs(activeType.id, (stored) => ({
          ...stored,
          extraColumnsByPred: updated,
        }));
        return updated;
      });
      setColumnOrderByPred((prev) => {
        const list = prev[kanbanPredId];
        if (!list) return prev;
        const updated = { ...prev, [kanbanPredId]: list.filter((k) => k !== colKey) };
        writeTypeViewPrefs(activeType.id, (stored) => ({
          ...stored,
          columnOrderByPred: updated,
        }));
        return updated;
      });
    },
    [activeType.id, kanbanPredId],
  );

  const handleMoveCardToColumn = async (
    entityId: string,
    col: { key: string; rawText?: string; rawBool?: boolean; rawEntityId?: string },
  ) => {
    if (!kanbanPred || col.key === EMPTY_GROUP_KEY || movingCardId) return;
    setMovingCardId(entityId);
    setError(null);
    try {
      await api.recordFact({
        subjectId: entityId,
        predicateId: kanbanPred.id,
        valueText: col.rawText,
        valueBool: col.rawBool,
        valueEntityId: col.rawEntityId,
      });
      await loadDatabase();
      onMutated?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setMovingCardId(null);
    }
  };

  const displayedRows = filteredAndSortedRows.slice(0, visibleCount);
  const remainingRows = Math.max(0, filteredAndSortedRows.length - displayedRows.length);

  return (
    <div className="type-db-panel">
      {/* Top Toolbar: View Switcher, Search, Property Filter, Columns */}
      <div className="type-list-controls">
        <div className="type-db-view-switcher" role="tablist" aria-label={tx("Ansicht", "View mode")}>
          <button
            type="button"
            role="tab"
            aria-selected={viewMode === "table"}
            className="pill"
            data-active={viewMode === "table"}
            onClick={() => setViewMode("table")}
          >
            <Table2 size={13} />
            <span>{tx("Tabelle", "Table")}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={viewMode === "kanban"}
            className="pill"
            data-active={viewMode === "kanban"}
            onClick={() => setViewMode("kanban")}
          >
            <Kanban size={13} />
            <span>Kanban</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={viewMode === "cards"}
            className="pill"
            data-active={viewMode === "cards"}
            onClick={() => setViewMode("cards")}
          >
            <LayoutGrid size={13} />
            <span>{tx("Karten", "Cards")}</span>
          </button>
        </div>

        <div className="search-input-wrap" style={{ flex: "1 1 200px", maxInlineSize: "340px" }}>
          <Search size={15} className="search-input-icon" />
          <input
            className="input search-input"
            value={query}
            spellCheck={false}
            onChange={(e) => {
              setQuery(e.target.value);
              setVisibleCount(PAGE_STEP);
            }}
            placeholder={tx(
              `In „${activeType.title}“ suchen (Titel & Werte)…`,
              `Search in "${activeType.title}" (title & values)…`,
            )}
            aria-label={tx("Objekte filtern", "Filter objects")}
          />
          {query && (
            <button
              type="button"
              className="search-clear-btn"
              aria-label={tx("Filter leeren", "Clear filter")}
              onClick={() => setQuery("")}
            >
              <X size={14} />
            </button>
          )}
        </div>

        {/* Property Filter */}
        {predicates.length > 0 && (
          <div className="type-db-prop-filter">
            <Filter size={13} className="type-db-filter-icon" />
            <SearchableSelect
              className="type-db-select"
              compact
              allowClear
              options={predicates.map((p) => ({
                value: p.id,
                label: p.title,
                icon: p.icon,
                keywords: p.slug,
              }))}
              value={filterPredId}
              onChange={(next) => {
                setFilterPredId(next);
                setFilterVal("");
                setVisibleCount(PAGE_STEP);
              }}
              placeholder={tx("Eigenschaft filtern…", "Filter property…")}
              searchPlaceholder={tx("Eigenschaft suchen…", "Search property…")}
              clearLabel={tx("Alle Eigenschaften", "All properties")}
              ariaLabel={tx("Nach Eigenschaft filtern", "Filter by property")}
            />
            {filterPred && (
              <>
                {filterDistinctValues.length > 0 && filterDistinctValues.length <= 40 ? (
                  <SearchableSelect
                    className="type-db-select"
                    compact
                    allowClear
                    options={[
                      { value: EMPTY_GROUP_KEY, label: tx("Ohne Wert", "Empty") },
                      ...filterDistinctValues.map((v) => ({ value: v, label: v })),
                    ]}
                    value={filterVal}
                    onChange={(next) => {
                      setFilterVal(next);
                      setVisibleCount(PAGE_STEP);
                    }}
                    placeholder={tx("Alle Werte", "All values")}
                    searchPlaceholder={tx("Wert suchen…", "Search value…")}
                    clearLabel={tx("Alle Werte", "All values")}
                    ariaLabel={tx("Filterwert", "Filter value")}
                  />
                ) : (
                  <input
                    className="input type-db-filter-input"
                    value={filterVal}
                    onChange={(e) => {
                      setFilterVal(e.target.value);
                      setVisibleCount(PAGE_STEP);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Escape" && filterVal) {
                        e.preventDefault();
                        setFilterVal("");
                      }
                    }}
                    placeholder={tx("Wert enthält…", "Value contains…")}
                  />
                )}
                <button
                  type="button"
                  className="icon-btn"
                  onClick={() => {
                    setFilterPredId("");
                    setFilterVal("");
                  }}
                  title={tx("Eigenschaftsfilter entfernen", "Clear property filter")}
                >
                  <X size={13} />
                </button>
              </>
            )}
          </div>
        )}

        <button
          type="button"
          className="btn btn-sm"
          data-active={saveViewOpen}
          onClick={() => {
            setSaveViewOpen((v) => !v);
            if (!saveViewOpen && !saveViewName) {
              setSaveViewName(
                filterVal
                  ? `${activeType.title}: ${filterVal}`
                  : query
                    ? `${activeType.title}: ${query}`
                    : `${activeType.title} (${viewMode === "kanban" ? "Kanban" : tx("Ansicht", "View")})`,
              );
            }
          }}
          title={tx("Aktuelle Filter-, Sortier- & Spaltenansicht speichern", "Save current filter, sort & column view")}
        >
          <Bookmark size={13} />
          <span>{tx("Ansicht speichern", "Save view")}</span>
        </button>

        {/* Columns Picker (Table / Cards) or Group-by Picker (Kanban) */}
        {viewMode === "kanban" && predicates.length > 0 ? (
          <div className="type-db-kanban-group">
            <span className="type-db-kanban-label">{tx("Spalten nach:", "Group by:")}</span>
            <SearchableSelect
              className="type-db-select"
              compact
              options={predicates
                .filter((p) => p.valueType !== "number" && !p.formula?.trim())
                .map((p) => ({
                  value: p.id,
                  label: p.title,
                  icon: p.icon,
                  keywords: p.slug,
                }))}
              value={kanbanPredId}
              onChange={(next) => setKanbanPredId(next)}
              searchPlaceholder={tx("Spalten-Eigenschaft…", "Group property…")}
              ariaLabel={tx("Kanban-Spalten-Eigenschaft", "Kanban group property")}
            />
          </div>
        ) : (
          predicates.length > 0 && (
            <div className="type-db-cols-wrap" ref={colsWrapRef}>
              <button
                type="button"
                className="btn btn-sm"
                data-active={colsOpen}
                onClick={() => setColsOpen((v) => !v)}
              >
                <Columns3 size={13} />
                <span>
                  {tx(`Spalten (${visiblePredicates.length})`, `Columns (${visiblePredicates.length})`)}
                </span>
              </button>
              {colsOpen && (
                <div className="type-db-cols-popover">
                  <div className="type-db-cols-head">
                    <strong>{tx("Sichtbare Eigenschaften", "Visible properties")}</strong>
                    <button type="button" className="icon-btn" onClick={() => setColsOpen(false)}>
                      <X size={13} />
                    </button>
                  </div>
                  <div className="type-db-cols-list">
                    {predicates.map((p) => {
                      const active = visiblePredIds.includes(p.id);
                      return (
                        <label key={p.id} className="type-db-col-check">
                          <input
                            type="checkbox"
                            checked={active}
                            onChange={() => {
                              setVisiblePredIds((prev) => {
                                const next = prev.includes(p.id)
                                  ? prev.filter((id) => id !== p.id)
                                  : [...prev, p.id];
                                writeTypeViewPrefs(activeType.id, (stored) => ({
                                  ...stored,
                                  visiblePredIds: next,
                                }));
                                return next;
                              });
                            }}
                          />
                          <span>
                            {p.icon} {p.title}
                          </span>
                        </label>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )
        )}

        {viewMode !== "kanban" && filteredAndSortedRows.length > 0 && (
          <button
            type="button"
            className="btn btn-sm"
            disabled={Boolean(bulkBusy)}
            onClick={handleToggleSelectAllFiltered}
          >
            <CheckSquare size={14} />
            {allFilteredSelected
              ? tx("Auswahl aufheben", "Deselect all")
              : tx(`Alle (${filteredAndSortedRows.length})`, `All (${filteredAndSortedRows.length})`)}
          </button>
        )}

        {allRows.length > 0 && selectedIds.size === 0 && (
          <button
            type="button"
            className="btn btn-sm btn-danger"
            disabled={Boolean(bulkBusy)}
            onClick={() => onRequestBulkDelete(filteredAndSortedRows.map((r) => r.entityId))}
            title={tx("Alle sichtbaren Objekte löschen", "Delete all visible objects")}
          >
            <Trash2 size={13} />
            <span>
              {query.trim() || filterVal
                ? tx(`Treffer löschen (${filteredAndSortedRows.length})`, `Delete matches (${filteredAndSortedRows.length})`)
                : tx(`Alle löschen (${allRows.length})`, `Delete all (${allRows.length})`)}
            </span>
          </button>
        )}
      </div>

      {/* Save View inline form */}
      {saveViewOpen && (
        <form
          className="saved-view-form"
          onSubmit={(e) => {
            e.preventDefault();
            handleSaveCurrentView().catch(() => {});
          }}
        >
          <Bookmark size={14} style={{ color: "var(--accent)", flexShrink: 0 }} />
          <input
            type="text"
            className="input saved-view-name-input"
            value={saveViewName}
            onChange={(e) => setSaveViewName(e.target.value)}
            placeholder={tx("Name der Ansicht (z. B. Offene Pakete)…", "View name (e.g. Open parcels)…")}
            autoFocus
          />
          <label className="saved-view-pin-check">
            <input
              type="checkbox"
              checked={saveViewPin}
              onChange={(e) => setSaveViewPin(e.target.checked)}
            />
            <span>{tx("In Sidebar anpinnen", "Pin in sidebar")}</span>
          </label>
          <button type="submit" className="btn btn-sm btn-primary" disabled={!saveViewName.trim()}>
            {tx("Speichern", "Save")}
          </button>
          <button type="button" className="icon-btn" onClick={() => setSaveViewOpen(false)}>
            <X size={13} />
          </button>
        </form>
      )}

      {/* Saved Views Strip for this Type */}
      {typeSavedViews.length > 0 && (
        <div className="saved-views-strip" role="region" aria-label={tx("Gespeicherte Ansichten", "Saved views")}>
          {typeSavedViews.map((sv) => {
            const active = activeSavedViewId === sv.id;
            return (
              <span
                key={sv.id}
                className={active ? "saved-view-chip is-active" : "saved-view-chip"}
              >
                <button
                  type="button"
                  className="saved-view-chip-main"
                  onClick={() => applySavedView(sv)}
                  title={tx(`Ansicht „${sv.name}“ laden`, `Load view "${sv.name}"`)}
                >
                  <Bookmark size={11} />
                  <span>{sv.name}</span>
                </button>
                <button
                  type="button"
                  className="saved-view-chip-act"
                  data-pinned={sv.pinnedInSidebar}
                  onClick={() => {
                    handleTogglePinSavedView(sv.id).catch(() => {});
                  }}
                  title={
                    sv.pinnedInSidebar
                      ? tx("Aus Sidebar lösen", "Unpin from sidebar")
                      : tx("In Sidebar anpinnen", "Pin in sidebar")
                  }
                >
                  <Pin size={11} />
                </button>
                <button
                  type="button"
                  className="saved-view-chip-act"
                  onClick={() => {
                    handleDeleteSavedView(sv.id).catch(() => {});
                  }}
                  title={tx("Ansicht löschen", "Delete view")}
                >
                  <X size={11} />
                </button>
              </span>
            );
          })}
        </div>
      )}

      {/* Bulk Action Bar */}
      {(selectedIds.size > 0 || bulkBusy) && (
        <div className="type-bulk-bar" role="region" aria-label={tx("Mehrfachauswahl-Aktionen", "Bulk actions")}>
          {bulkBusy ? (
            <div className="type-bulk-status">
              {bulkBusy.label}… ({bulkBusy.done} / {bulkBusy.total})
            </div>
          ) : (
            <>
              <div className="type-bulk-status">
                <strong>{selectedIds.size}</strong>{" "}
                {selectedIds.size === 1
                  ? tx("Objekt ausgewählt", "object selected")
                  : tx("Objekte ausgewählt", "objects selected")}
                <span className="type-bulk-hint"> {tx("(Umschalt+Klick für Bereich)", "(Shift+click for range)")}</span>
              </div>
              <div className="type-bulk-actions">
                <button type="button" className="btn btn-sm" onClick={onBulkRemoveType}>
                  <Unlink2 size={13} />
                  {tx("Typ lösen", "Remove type")}
                </button>
                <button type="button" className="btn btn-sm" onClick={onBulkArchive}>
                  <Archive size={13} />
                  {tx("Archivieren", "Archive")}
                </button>
                <button
                  type="button"
                  className="btn btn-sm btn-danger-solid"
                  onClick={() => onRequestBulkDelete(Array.from(selectedIds))}
                >
                  <Trash2 size={13} />
                  {tx(`Löschen (${selectedIds.size})`, `Delete (${selectedIds.size})`)}
                </button>
                <button
                  type="button"
                  className="icon-btn"
                  title={tx("Auswahl aufheben", "Clear selection")}
                  onClick={() => onChangeSelectedIds(new Set())}
                >
                  <X size={14} />
                </button>
              </div>
            </>
          )}
        </div>
      )}

      {error && (
        <div className="sync-banner" data-kind="err">
          <span>{error}</span>
        </div>
      )}

      {loading && !dbView ? (
        <div className="empty-state">
          <Loader2 size={18} className="spin" /> {tx("Lade Datenbank-Ansicht…", "Loading database view…")}
        </div>
      ) : allRows.length === 0 ? (
        <div className="empty-state">
          {tx("Keine Objekte mit dem Typ", "No objects with type")}{" "}
          <strong>
            {activeType.icon} {activeType.title}
          </strong>{" "}
          {tx("vorhanden.", "yet.")}
        </div>
      ) : filteredAndSortedRows.length === 0 ? (
        <div className="empty-state">
          {tx("Keine Objekte passen zum aktuellen Filter.", "No objects match the current filter.")}
        </div>
      ) : viewMode === "kanban" ? (
        !kanbanPred ? (
          <div className="empty-state">
            {tx(
              "Dieser Typ hat noch keine Text-, Ja/Nein- oder Verweis-Eigenschaft für Kanban-Spalten (z. B. Status oder Kategorie).",
              "This type doesn't have a text, boolean, or relation property for Kanban columns yet (e.g., Status or Category).",
            )}
          </div>
        ) : (
          <div className="type-kanban-board">
            {(() => {
              const movableCount = kanbanColumns.filter((c) => c.key !== EMPTY_GROUP_KEY).length;
              return kanbanColumns.map((col, colIdx) => {
                const isMovable = col.key !== EMPTY_GROUP_KEY && movableCount > 1;
                const canMoveLeft = isMovable && colIdx > 0;
                const canMoveRight = isMovable && colIdx < movableCount - 1;
                const isRemovableExtra =
                  col.rows.length === 0 &&
                  col.key !== EMPTY_GROUP_KEY &&
                  extraColumns.some((c) => c.toLowerCase() === col.label.toLowerCase());
                return (
              <section
                key={col.key}
                className="type-kanban-col"
                data-drag-over={dragOverCol === col.key}
                onDragOver={(e) => {
                  if (col.key === EMPTY_GROUP_KEY) return;
                  e.preventDefault();
                  setDragOverCol(col.key);
                }}
                onDragLeave={() => {
                  if (dragOverCol === col.key) setDragOverCol(null);
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  setDragOverCol(null);
                  const eid = e.dataTransfer.getData("text/plain") || dragEntityId;
                  setDragEntityId(null);
                  if (eid && col.key !== EMPTY_GROUP_KEY) {
                    handleMoveCardToColumn(eid, col).catch(() => {});
                  }
                }}
              >
                <header className="type-kanban-col-head">
                  <span className="type-kanban-col-title">{col.label}</span>
                  <div className="type-kanban-col-actions">
                    {isMovable && (
                      <>
                        <button
                          type="button"
                          className="type-kanban-col-btn"
                          disabled={!canMoveLeft}
                          title={tx("Spalte nach links verschieben", "Move column left")}
                          aria-label={tx("Spalte nach links verschieben", "Move column left")}
                          onClick={() => handleMoveKanbanColumn(col.key, -1)}
                        >
                          <ArrowLeft size={12} />
                        </button>
                        <button
                          type="button"
                          className="type-kanban-col-btn"
                          disabled={!canMoveRight}
                          title={tx("Spalte nach rechts verschieben", "Move column right")}
                          aria-label={tx("Spalte nach rechts verschieben", "Move column right")}
                          onClick={() => handleMoveKanbanColumn(col.key, 1)}
                        >
                          <ArrowRight size={12} />
                        </button>
                      </>
                    )}
                    {isRemovableExtra && (
                      <button
                        type="button"
                        className="type-kanban-col-btn"
                        title={tx("Leere Spalte entfernen", "Remove empty column")}
                        aria-label={tx("Leere Spalte entfernen", "Remove empty column")}
                        onClick={() => handleRemoveExtraKanbanColumn(col.label, col.key)}
                      >
                        <X size={12} />
                      </button>
                    )}
                    <span className="type-kanban-col-count">{col.rows.length}</span>
                  </div>
                </header>
                <div className="type-kanban-cards">
                  {col.rows.map((row) => (
                    <article
                      key={row.entityId}
                      className="type-kanban-card"
                      draggable={kanbanPred.valueType !== "number"}
                      data-moving={movingCardId === row.entityId}
                      onDragStart={(e) => {
                        setDragEntityId(row.entityId);
                        e.dataTransfer.setData("text/plain", row.entityId);
                      }}
                      onDragEnd={() => {
                        setDragEntityId(null);
                        setDragOverCol(null);
                      }}
                    >
                      <button
                        type="button"
                        className="type-kanban-card-title"
                        onClick={() => onSelectEntity(row.entityId)}
                      >
                        <span>{row.icon}</span>
                        <span>{row.title}</span>
                        {row.hasConflict && <span className="nav-item-conflict">⚡</span>}
                      </button>

                      <div className="type-kanban-card-props">
                        {visiblePredicates
                          .filter((p) => p.id !== kanbanPred.id)
                          .slice(0, 3)
                          .map((p) => {
                            const txt = formatPropValue(p, row.values[p.id], tx);
                            if (!txt) return null;
                            return (
                              <span key={p.id} className="type-kanban-prop-chip" title={p.title}>
                                {p.icon} {txt}
                              </span>
                            );
                          })}
                      </div>

                      {kanbanColumns.filter((c) => c.key !== EMPTY_GROUP_KEY).length > 1 && (
                        <select
                          className="select type-kanban-move-select"
                          value={col.key}
                          disabled={movingCardId === row.entityId}
                          aria-label={tx("In Spalte verschieben", "Move to column")}
                          onChange={(e) => {
                            const target = kanbanColumns.find((c) => c.key === e.target.value);
                            if (target && target.key !== EMPTY_GROUP_KEY) {
                              handleMoveCardToColumn(row.entityId, target).catch(() => {});
                            }
                          }}
                        >
                          {col.key === EMPTY_GROUP_KEY && (
                            <option value={EMPTY_GROUP_KEY}>{tx("Spalte zuweisen…", "Assign column…")}</option>
                          )}
                          {kanbanColumns
                            .filter((c) => c.key !== EMPTY_GROUP_KEY)
                            .map((c) => (
                              <option key={c.key} value={c.key}>
                                → {c.label}
                              </option>
                            ))}
                        </select>
                      )}
                    </article>
                  ))}
                </div>
              </section>
                );
              });
            })()}

            {kanbanPred.valueType === "text" && (
              <form
                className="type-kanban-add-col"
                onSubmit={(e) => {
                  e.preventDefault();
                  const name = newColName.trim();
                  if (!name) return;
                  handleAddKanbanColumn(name);
                  setNewColName("");
                }}
              >
                <input
                  className="input"
                  value={newColName}
                  onChange={(e) => setNewColName(e.target.value)}
                  placeholder={tx("+ Neue Spalte (z. B. In Arbeit)…", "+ New column (e.g. In Progress)…")}
                />
                <button type="submit" className="btn btn-sm" disabled={!newColName.trim()}>
                  <Plus size={13} />
                  {tx("Spalte", "Column")}
                </button>
              </form>
            )}
          </div>
        )
      ) : viewMode === "cards" ? (
        <div className="type-cards-gallery">
          {displayedRows.map((row, idx) => {
            const checked = selectedIds.has(row.entityId);
            return (
              <article
                key={row.entityId}
                className="type-gallery-card"
                data-selected={checked}
              >
                <div className="type-gallery-card-head">
                  <input
                    type="checkbox"
                    checked={checked}
                    onClick={(e) => handleToggleRowSelect(idx, row.entityId, e)}
                    onChange={() => {}}
                    aria-label={tx(`„${row.title}“ auswählen`, `Select "${row.title}"`)}
                  />
                  <button
                    type="button"
                    className="type-obj-link"
                    onClick={() => onSelectEntity(row.entityId)}
                  >
                    <span className="type-obj-icon">{row.icon}</span>
                    <span className="type-obj-title-text">{row.title}</span>
                    {row.hasConflict && <span className="nav-item-conflict">⚡</span>}
                  </button>
                </div>
                <div className="type-gallery-card-props">
                  {visiblePredicates.map((p) => {
                    const txt = formatPropValue(p, row.values[p.id], tx);
                    if (!txt) return null;
                    return (
                      <div key={p.id} className="type-gallery-prop-row">
                        <span className="type-gallery-prop-key">
                          {p.icon} {p.title}
                        </span>
                        <span className="type-gallery-prop-val">{txt}</span>
                      </div>
                    );
                  })}
                </div>
                <div className="type-gallery-card-foot">
                  <span className="prop-table-meta">{formatDateTime(row.updatedAt)}</span>
                  <span className="prop-table-meta">{row.factCount} Facts</span>
                </div>
              </article>
            );
          })}
        </div>
      ) : (
        <div className="type-obj-table-wrap">
          <table className="type-obj-table type-db-table">
            <thead>
              <tr>
                <th scope="col" className="type-obj-col-check">
                  <input
                    type="checkbox"
                    checked={allFilteredSelected}
                    onChange={handleToggleSelectAllFiltered}
                    aria-label={tx("Alle sichtbaren Objekte auswählen", "Select all visible objects")}
                  />
                </th>
                <th scope="col" className="type-obj-col-title">
                  <button type="button" className="type-db-sort-th" onClick={() => toggleSort("title")}>
                    <span>{tx("Objekt", "Object")}</span>
                    {sortCol === "title" && (sortDir === "asc" ? <ArrowUp size={12} /> : <ArrowDown size={12} />)}
                  </button>
                </th>
                {visiblePredicates.map((p) => (
                  <th key={p.id} scope="col" className="type-db-col-prop">
                    <button
                      type="button"
                      className="type-db-sort-th"
                      onClick={() => toggleSort(p.id)}
                      title={
                        p.formula?.trim()
                          ? tx(`Dynamisch berechnet: ${p.formula}`, `Dynamically computed: ${p.formula}`)
                          : undefined
                      }
                    >
                      <span>
                        {p.icon} {p.title}
                      </span>
                      {p.formula?.trim() && <span className="prop-table-formula-badge">ƒx</span>}
                      {sortCol === p.id && (sortDir === "asc" ? <ArrowUp size={12} /> : <ArrowDown size={12} />)}
                    </button>
                  </th>
                ))}
                <th scope="col" className="type-obj-col-updated">
                  <button type="button" className="type-db-sort-th" onClick={() => toggleSort("updated")}>
                    <span>{tx("Geändert", "Modified")}</span>
                    {sortCol === "updated" && (sortDir === "asc" ? <ArrowUp size={12} /> : <ArrowDown size={12} />)}
                  </button>
                </th>
                <th scope="col" className="type-obj-col-actions">
                  <span className="sr-only">{tx("Aktionen", "Actions")}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {displayedRows.map((row, idx) => {
                const checked = selectedIds.has(row.entityId);
                return (
                  <tr key={row.entityId} className="type-obj-row" data-selected={checked}>
                    <td
                      className="type-obj-col-check"
                      onClick={(e) => handleToggleRowSelect(idx, row.entityId, e)}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => {}}
                        aria-label={tx(`„${row.title}“ auswählen`, `Select "${row.title}"`)}
                      />
                    </td>
                    <td className="type-obj-col-title">
                      <button
                        type="button"
                        className="type-obj-link"
                        onClick={() => onSelectEntity(row.entityId)}
                      >
                        <span className="type-obj-icon">{row.icon}</span>
                        <span className="type-obj-title-text">{row.title}</span>
                        {row.hasConflict && <span className="nav-item-conflict">⚡</span>}
                      </button>
                    </td>
                    {visiblePredicates.map((p) => {
                      const val = row.values[p.id];
                      const formatted = formatPropValue(p, val, tx);
                      const isSelectCol = p.valueType === "select" || p.valueType === "multi_select";
                      return (
                        <td key={p.id} className="type-db-col-prop">
                          {val?.valueEntityId ? (
                            <button
                              type="button"
                              className="nc-task-entity-chip"
                              onClick={() => onSelectEntity(val.valueEntityId!)}
                            >
                              <span>{val.valueEntityIcon ?? "📄"}</span>
                              <span>{val.valueEntityTitle ?? val.valueEntityId}</span>
                            </button>
                          ) : isSelectCol && val?.valueText ? (
                            <SelectValueBadges predicate={p} rawValue={val.valueText} compact />
                          ) : formatted ? (
                            <span
                              className={
                                p.valueType === "number" || p.valueType === "rating"
                                  ? "type-db-num-cell"
                                  : p.valueType === "boolean"
                                    ? "mode-badge"
                                    : "type-db-text-cell"
                              }
                            >
                              {formatted}
                            </span>
                          ) : (
                            <span className="prop-table-meta">—</span>
                          )}
                        </td>
                      );
                    })}
                    <td className="type-obj-col-updated">
                      <span className="prop-table-meta">{formatDateTime(row.updatedAt)}</span>
                    </td>
                    <td className="type-obj-col-actions">
                      <button
                        type="button"
                        className="icon-btn btn-danger"
                        disabled={Boolean(bulkBusy)}
                        title={tx(`„${row.title}“ löschen`, `Delete "${row.title}"`)}
                        onClick={() => onRequestBulkDelete([row.entityId])}
                      >
                        <Trash2 size={14} />
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
            {filteredAndSortedRows.length > 0 && (
              <tfoot className="type-db-summary-foot">
                <tr>
                  <td />
                  <td className="type-db-summary-count">
                    {filteredAndSortedRows.length}{" "}
                    {filteredAndSortedRows.length === 1 ? tx("Objekt", "object") : tx("Objekte", "objects")}
                  </td>
                  {visiblePredicates.map((p) => {
                    const isNum = p.valueType === "number" || p.valueType === "rating";
                    const nums: number[] = [];
                    let filledCount = 0;
                    for (const row of filteredAndSortedRows) {
                      const v = row.values[p.id];
                      if (!v) continue;
                      if (
                        v.valueNumber !== null &&
                        v.valueNumber !== undefined &&
                        Number.isFinite(v.valueNumber)
                      ) {
                        nums.push(v.valueNumber);
                        filledCount += 1;
                      } else if (v.valueText?.trim() || v.valueEntityId || v.valueBool !== null) {
                        filledCount += 1;
                      }
                    }
                    if (!isNum || nums.length === 0) {
                      return (
                        <td key={p.id} className="type-db-summary-cell">
                          {filledCount > 0 ? (
                            <span className="type-db-summary-muted"># {filledCount}</span>
                          ) : (
                            ""
                          )}
                        </td>
                      );
                    }
                    const agg: SummaryAgg =
                      summaryAggByPred[p.id] ?? (p.valueType === "rating" ? "avg" : "sum");
                    const sum = nums.reduce((a, b) => a + b, 0);
                    const val =
                      agg === "sum"
                        ? sum
                        : agg === "avg"
                          ? sum / nums.length
                          : agg === "min"
                            ? Math.min(...nums)
                            : agg === "max"
                              ? Math.max(...nums)
                              : nums.length;
                    const prefix =
                      agg === "sum"
                        ? "Σ"
                        : agg === "avg"
                          ? "Ø"
                          : agg === "min"
                            ? "Min"
                            : agg === "max"
                              ? "Max"
                              : "#";
                    const display =
                      agg === "count"
                        ? `${nums.length}`
                        : p.valueType === "rating"
                          ? `${formatPredicateNumber(val, p, getLocale())} ★`
                          : `${formatPredicateNumber(val, p, getLocale())}${p.unit ? ` ${p.unit}` : ""}`;
                    return (
                      <td key={p.id} className="type-db-summary-cell">
                        <button
                          type="button"
                          className="type-db-summary-btn"
                          onClick={() => {
                            const nextIdx = (AGG_CYCLE.indexOf(agg) + 1) % AGG_CYCLE.length;
                            setSummaryAggByPred((prev) => ({ ...prev, [p.id]: AGG_CYCLE[nextIdx] }));
                          }}
                          title={tx(
                            `Klicken zum Wechseln: Summe (Σ) · Schnitt (Ø) · Min · Max · Anzahl (#) (${nums.length} Werte)`,
                            `Click to cycle: Sum (Σ) · Avg (Ø) · Min · Max · Count (#) (${nums.length} values)`,
                          )}
                        >
                          <span className="type-db-summary-prefix">{prefix}</span>
                          <span>{display}</span>
                        </button>
                      </td>
                    );
                  })}
                  <td colSpan={2} />
                </tr>
              </tfoot>
            )}
          </table>

          {remainingRows > 0 && (
            <div className="type-obj-more-bar">
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => setVisibleCount((n) => n + PAGE_STEP)}
              >
                {tx(
                  `+ ${Math.min(PAGE_STEP, remainingRows)} weitere anzeigen (${remainingRows} übrig)`,
                  `+ Show ${Math.min(PAGE_STEP, remainingRows)} more (${remainingRows} remaining)`,
                )}
              </button>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => setVisibleCount(filteredAndSortedRows.length)}
              >
                {tx(`Alle ${filteredAndSortedRows.length} anzeigen`, `Show all ${filteredAndSortedRows.length}`)}
              </button>
            </div>
          )}
        </div>
      )}

      {viewMode === "cards" && remainingRows > 0 && (
        <div className="type-obj-more-bar">
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => setVisibleCount((n) => n + PAGE_STEP)}
          >
            {tx(`+ ${Math.min(PAGE_STEP, remainingRows)} weitere`, `+ ${Math.min(PAGE_STEP, remainingRows)} more`)}
          </button>
        </div>
      )}

      {allRows.length === 0 && (
        <div style={{ display: "flex", justifyContent: "center", marginBlockStart: "0.75rem" }}>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => onNewObjectForType(activeType.id)}
          >
            <Plus size={14} />
            {tx("Erstes Objekt anlegen", "Create first object")}
          </button>
        </div>
      )}
    </div>
  );
}
