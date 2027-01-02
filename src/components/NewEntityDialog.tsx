import { useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { Calendar, ChevronDown, FileText, Plus, RotateCcw, Search, X } from "lucide-react";
import { api } from "../api";
import { useI18n } from "../i18n";
import type {
  CreateEntityInput,
  EntityKind,
  EntityListItem,
  EntityRefBadge,
  PredicateDef,
} from "../types";
import { parseLocalizedNumber } from "../utils/format";
import {
  DIRECTION_OPTIONS,
  getMonthOptions,
  getSmartPickerKind,
  getYearOptions,
  isBirthdayPredicate,
} from "../utils/predicatePickers";
import {
  htmlInputTypeForValueType,
  nowLocalDateTimeValue,
  nowTimeHHMM,
  valueTypePlaceholder,
} from "../utils/valueTypes";
import { EmojiPicker } from "./EmojiPicker";
import { EntityPicker } from "./EntityPicker";
import { ModalDialog } from "./ModalDialog";
import { RatingStarsInput } from "./RatingStarsInput";
import { SelectValueInput } from "./SelectValueInput";
import { extractDocPlainText, hasMeaningfulNoteContent } from "./ReadOnlyDocView";
import { SearchableSelect } from "./SearchableSelect";

export interface InitialFactDraft {
  predicateId: string;
  valueNumber?: number;
  valueText?: string;
  valueBool?: boolean;
  valueEntityId?: string;
}

interface NewEntityDialogProps {
  open: boolean;
  kind: EntityKind;
  types: EntityRefBadge[];
  predicates?: PredicateDef[];
  entities?: EntityListItem[];
  initialTypeIds?: string[];
  initialTitle?: string;
  initialDate?: string;
  initialPropValues?: Record<string, string>;
  prioritizedTypeIds?: string[];
  compactCommunication?: boolean;
  submitLabel?: string;
  onClose: () => void;
  onCreate: (input: CreateEntityInput, initialFacts?: InitialFactDraft[]) => Promise<void>;
  onInlineEntityCreated?: () => void;
}

const QUICK_TYPE_LIMIT = 5;

function isContactLikePredicate(p: PredicateDef): boolean {
  if (p.valueType !== "entity_ref") return false;
  const t = p.title.trim().toLowerCase();
  const s = p.slug.trim().toLowerCase();
  return /(kontakt|contact|person|absender|empf[äa]nger|partner|teilnehmer)/.test(`${t} ${s}`);
}

function predTypeIds(p: PredicateDef): string[] {
  if (p.defaultForTypeIds && p.defaultForTypeIds.length > 0) return p.defaultForTypeIds;
  return p.defaultForTypeId ? [p.defaultForTypeId] : [];
}

function toLocalIsoDate(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function NewEntityDialog({
  open,
  kind,
  types,
  predicates = [],
  entities = [],
  initialTypeIds = [],
  initialTitle = "",
  initialDate,
  initialPropValues,
  prioritizedTypeIds = [],
  compactCommunication = false,
  submitLabel,
  onClose,
  onCreate,
  onInlineEntityCreated,
}: NewEntityDialogProps) {
  const { locale, tx } = useI18n();
  const monthNames = useMemo(() => getMonthOptions(locale), [locale]);
  const defaultIcon = kind === "type" ? "🏷️" : "📄";
  const [title, setTitle] = useState(initialTitle);
  const [icon, setIcon] = useState(defaultIcon);
  const [iconManuallyEdited, setIconManuallyEdited] = useState(false);
  const [iconPickerOpen, setIconPickerOpen] = useState(false);
  const [selectedTypes, setSelectedTypes] = useState<string[]>(initialTypeIds);
  const [allTypesOpen, setAllTypesOpen] = useState(false);
  const [inlineCreatedEntities, setInlineCreatedEntities] = useState<EntityListItem[]>([]);
  const [typeQuery, setTypeQuery] = useState("");
  const [typeHighlightIdx, setTypeHighlightIdx] = useState(0);
  const [extraPredIds, setExtraPredIds] = useState<string[]>([]);
  const [propDrafts, setPropDrafts] = useState<Record<string, string>>(() => {
    const init: Record<string, string> = {};
    if (initialPropValues) {
      for (const [pid, val] of Object.entries(initialPropValues)) {
        if (pid && val) init[pid] = val;
      }
    }
    return init;
  });
  const [saving, setSaving] = useState(false);
  const [showAllFields, setShowAllFields] = useState(false);
  const [templateCache, setTemplateCache] = useState<Record<string, Record<string, unknown> | null>>({});
  const [applyTypeTemplate, setApplyTypeTemplate] = useState(true);

  const typeSearchRef = useRef<HTMLInputElement>(null);
  const autoPrefilledPredIdsRef = useRef<Set<string>>(new Set());
  const manualEditedPredIdsRef = useRef<Set<string>>(new Set());
  const wasOpenRef = useRef(false);

  const now = useMemo(() => {
    if (initialDate && /^\d{4}-\d{2}-\d{2}$/.test(initialDate.trim())) {
      const [y, m, d] = initialDate.trim().split("-").map(Number);
      const parsed = new Date(y, m - 1, d, 12, 0, 0);
      if (!Number.isNaN(parsed.getTime())) return parsed;
    }
    return new Date();
  }, [open, initialDate]);
  const currentYear = now.getFullYear();
  const currentMonthIdx = now.getMonth();
  const yearOptions = useMemo(() => getYearOptions(currentYear), [currentYear]);

  useEffect(() => {
    if (!open) {
      wasOpenRef.current = false;
      return;
    }
    if (wasOpenRef.current) return;
    wasOpenRef.current = true;
    autoPrefilledPredIdsRef.current.clear();
    manualEditedPredIdsRef.current.clear();
    setTitle(initialTitle);
    setSelectedTypes(initialTypeIds);
    setTypeQuery("");
    setTypeHighlightIdx(0);
    setAllTypesOpen(false);
    setIconPickerOpen(false);
    const initTypeSet = new Set(initialTypeIds);
    const seedProps: Record<string, string> = {};
    const seedExtra: string[] = [];
    if (initialPropValues) {
      for (const [pid, val] of Object.entries(initialPropValues)) {
        if (pid && val) {
          seedProps[pid] = val;
          const pred = predicates.find((p) => p.id === pid);
          const isDefaultForSelected = pred
            ? predTypeIds(pred).some((tid) => initTypeSet.has(tid))
            : false;
          if (!isDefaultForSelected) {
            seedExtra.push(pid);
          }
          manualEditedPredIdsRef.current.add(pid);
        }
      }
    }
    setExtraPredIds(seedExtra);
    setPropDrafts(seedProps);
    setIconManuallyEdited(false);
    setShowAllFields(false);
    setApplyTypeTemplate(true);
    setTemplateCache({});
    setInlineCreatedEntities([]);
    if (kind === "object" && initialTypeIds.length > 0) {
      const matched = types.find((t) => t.id === initialTypeIds[0]);
      setIcon(matched?.icon || "📄");
    } else {
      setIcon(kind === "type" ? "🏷️" : "📄");
    }
  }, [open, kind, initialTypeIds, initialTitle, initialPropValues, types, predicates]);

  useEffect(() => {
    if (allTypesOpen) {
      requestAnimationFrame(() => typeSearchRef.current?.focus());
    }
  }, [allTypesOpen]);

  const primaryTypeId = kind === "object" && selectedTypes.length > 0 ? selectedTypes[0] : null;
  const primaryTypeBadge = useMemo(
    () => (primaryTypeId ? types.find((t) => t.id === primaryTypeId) ?? null : null),
    [primaryTypeId, types],
  );

  useEffect(() => {
    if (!open || !primaryTypeId) return;
    if (Object.prototype.hasOwnProperty.call(templateCache, primaryTypeId)) return;
    let cancelled = false;
    api
      .getEntityDetail(primaryTypeId)
      .then((detail) => {
        if (cancelled) return;
        const doc = detail.entity.docJson;
        const usable = doc && hasMeaningfulNoteContent(doc) ? doc : null;
        setTemplateCache((prev) => ({ ...prev, [primaryTypeId]: usable }));
      })
      .catch(() => {
        if (cancelled) return;
        setTemplateCache((prev) => ({ ...prev, [primaryTypeId]: null }));
      });
    return () => {
      cancelled = true;
    };
  }, [open, primaryTypeId, templateCache]);

  const activeTemplateDoc = primaryTypeId ? templateCache[primaryTypeId] ?? null : null;
  const activeTemplatePreview = useMemo(() => {
    if (!activeTemplateDoc) return "";
    const txt = extractDocPlainText(activeTemplateDoc);
    return txt.length > 90 ? `${txt.slice(0, 89)}…` : txt;
  }, [activeTemplateDoc]);

  const typeUsageCount = useMemo(() => {
    const counts = new Map<string, number>();
    for (const ent of entities) {
      for (const t of ent.types) {
        counts.set(t.id, (counts.get(t.id) ?? 0) + 1);
      }
    }
    return counts;
  }, [entities]);

  const rankedTypes = useMemo(() => {
    return [...types].sort((a, b) => {
      const diff = (typeUsageCount.get(b.id) ?? 0) - (typeUsageCount.get(a.id) ?? 0);
      if (diff !== 0) return diff;
      return a.title.localeCompare(b.title, "de");
    });
  }, [types, typeUsageCount]);

  // Single compact row: selected types first, then prioritized types (e.g. Task from checkbox), then most used.
  const quickRowTypes = useMemo(() => {
    const selectedSet = new Set(selectedTypes);
    const chosen = selectedTypes
      .map((id) => types.find((t) => t.id === id))
      .filter((t): t is EntityRefBadge => Boolean(t));
    const prio = prioritizedTypeIds
      .filter((id) => !selectedSet.has(id))
      .map((id) => types.find((t) => t.id === id))
      .filter((t): t is EntityRefBadge => Boolean(t));
    const takenIds = new Set([...selectedTypes, ...prio.map((t) => t.id)]);
    const remainingSlots = Math.max(0, QUICK_TYPE_LIMIT - chosen.length - prio.length);
    const topUnselected = rankedTypes
      .filter((t) => !takenIds.has(t.id))
      .slice(0, remainingSlots);
    return [...chosen, ...prio, ...topUnselected];
  }, [types, rankedTypes, selectedTypes, prioritizedTypeIds]);

  const hasMoreTypes = types.length > quickRowTypes.length;

  const filteredAllTypes = useMemo(() => {
    const q = typeQuery.trim().toLowerCase();
    const selectedSet = new Set(selectedTypes);
    return rankedTypes
      .filter((t) => !q || t.title.toLowerCase().includes(q))
      .sort((a, b) => {
        if (q) {
          const aPrefix = a.title.toLowerCase().startsWith(q) ? 0 : 1;
          const bPrefix = b.title.toLowerCase().startsWith(q) ? 0 : 1;
          if (aPrefix !== bPrefix) return aPrefix - bPrefix;
        } else {
          const aSel = selectedSet.has(a.id) ? 0 : 1;
          const bSel = selectedSet.has(b.id) ? 0 : 1;
          if (aSel !== bSel) return aSel - bSel;
        }
        const diff = (typeUsageCount.get(b.id) ?? 0) - (typeUsageCount.get(a.id) ?? 0);
        if (diff !== 0) return diff;
        return a.title.localeCompare(b.title, "de");
      });
  }, [rankedTypes, typeQuery, selectedTypes, typeUsageCount]);

  useEffect(() => {
    setTypeHighlightIdx(0);
  }, [typeQuery]);

  const activePredicates = useMemo(() => {
    if (kind !== "object") return [];
    const selectedSet = new Set(selectedTypes);
    const seen = new Set<string>();
    const out: PredicateDef[] = [];
    for (const p of predicates) {
      if (p.formula?.trim()) continue;
      if (
        p.hideWhenEmpty &&
        !extraPredIds.includes(p.id) &&
        !(initialPropValues && initialPropValues[p.id])
      ) {
        continue;
      }
      if (predTypeIds(p).some((tid) => selectedSet.has(tid))) {
        seen.add(p.id);
        out.push(p);
      }
    }
    for (const pid of extraPredIds) {
      if (seen.has(pid)) continue;
      const found = predicates.find((p) => p.id === pid && !p.formula?.trim());
      if (found) {
        seen.add(found.id);
        out.push(found);
      }
    }
    return out;
  }, [kind, predicates, selectedTypes, extraPredIds, initialPropValues]);

  const addablePredicates = useMemo(() => {
    if (kind !== "object") return [];
    const activeIds = new Set(activePredicates.map((p) => p.id));
    return predicates
      .filter((p) => !activeIds.has(p.id) && !p.formula?.trim())
      .sort((a, b) => a.title.localeCompare(b.title, "de"));
  }, [kind, predicates, activePredicates]);

  // Auto-prefill Datum (non-birthday), Jahr and Monat with today's date/year/month
  // whenever they appear for the selected type(s) or are added manually.
  // Respects manual edits/clears via autoPrefilledPredIdsRef so cleared values stay cleared.
  useEffect(() => {
    if (!open || kind !== "object" || activePredicates.length === 0) return;
    const todayIso = toLocalIsoDate(now);
    const additions: Record<string, string> = {};
    for (const p of activePredicates) {
      if (autoPrefilledPredIdsRef.current.has(p.id)) continue;
      const picker = getSmartPickerKind(p);
      if (picker === "year") {
        additions[p.id] = String(currentYear);
        autoPrefilledPredIdsRef.current.add(p.id);
      } else if (picker === "month") {
        additions[p.id] =
          p.valueType === "number" ? String(currentMonthIdx + 1) : monthNames[currentMonthIdx];
        autoPrefilledPredIdsRef.current.add(p.id);
      } else if (p.valueType === "date" && !isBirthdayPredicate(p)) {
        additions[p.id] = todayIso;
        autoPrefilledPredIdsRef.current.add(p.id);
      } else if (p.valueType === "time") {
        additions[p.id] = nowTimeHHMM(now);
        autoPrefilledPredIdsRef.current.add(p.id);
      } else if (p.valueType === "datetime") {
        additions[p.id] = nowLocalDateTimeValue(now);
        autoPrefilledPredIdsRef.current.add(p.id);
      }
    }
    if (Object.keys(additions).length === 0) return;
    setPropDrafts((prev) => {
      let changed = false;
      const next = { ...prev };
      for (const [pid, val] of Object.entries(additions)) {
        if ((next[pid] ?? "").trim() === "") {
          next[pid] = val;
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [open, kind, activePredicates, currentYear, currentMonthIdx, monthNames, now]);

  const hasFillableDatePredicates = useMemo(() => {
    return activePredicates.some((p) => {
      if ((propDrafts[p.id] ?? "").trim() !== "") return false;
      const picker = getSmartPickerKind(p);
      return (
        picker === "year" ||
        picker === "month" ||
        (p.valueType === "date" && !isBirthdayPredicate(p)) ||
        p.valueType === "time" ||
        p.valueType === "datetime"
      );
    });
  }, [activePredicates, propDrafts]);

  const fillTodayDatePredicates = () => {
    const todayIso = toLocalIsoDate(new Date());
    setPropDrafts((prev) => {
      const next = { ...prev };
      for (const p of activePredicates) {
        if ((next[p.id] ?? "").trim() !== "") continue;
        const picker = getSmartPickerKind(p);
        if (picker === "year") {
          next[p.id] = String(currentYear);
        } else if (picker === "month") {
          next[p.id] =
            p.valueType === "number" ? String(currentMonthIdx + 1) : monthNames[currentMonthIdx];
        } else if (p.valueType === "date" && !isBirthdayPredicate(p)) {
          next[p.id] = todayIso;
        } else if (p.valueType === "time") {
          next[p.id] = nowTimeHHMM();
        } else if (p.valueType === "datetime") {
          next[p.id] = nowLocalDateTimeValue();
        }
      }
      return next;
    });
  };

  const toggleType = (id: string) => {
    setSelectedTypes((prev) => {
      const removing = prev.includes(id);
      const next = removing ? prev.filter((x) => x !== id) : [...prev, id];

      if (kind === "object" && !iconManuallyEdited) {
        if (!removing) {
          const added = types.find((t) => t.id === id);
          if (added?.icon) setIcon(added.icon);
        } else if (next.length > 0) {
          const fallback = types.find((t) => t.id === next[0]);
          setIcon(fallback?.icon || "📄");
        } else {
          setIcon("📄");
        }
      }

      return next;
    });
  };

  const resetIconToType = () => {
    setIconManuallyEdited(false);
    if (kind === "object" && selectedTypes.length > 0) {
      const fallback = types.find((t) => t.id === selectedTypes[0]);
      setIcon(fallback?.icon || "📄");
    } else {
      setIcon(defaultIcon);
    }
    setIconPickerOpen(false);
  };

  const setDraftValue = (predId: string, val: string) => {
    manualEditedPredIdsRef.current.add(predId);
    const editedPred = activePredicates.find((p) => p.id === predId);
    const isoMatch =
      editedPred && editedPred.valueType === "date" && !isBirthdayPredicate(editedPred)
        ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(val.trim())
        : null;

    setPropDrafts((prev) => {
      const next: Record<string, string> = { ...prev, [predId]: val };
      if (isoMatch) {
        const y = Number(isoMatch[1]);
        const mIdx = Number(isoMatch[2]) - 1;
        if (Number.isFinite(y) && mIdx >= 0 && mIdx <= 11) {
          for (const other of activePredicates) {
            if (other.id === predId || manualEditedPredIdsRef.current.has(other.id)) continue;
            const otherPicker = getSmartPickerKind(other);
            if (otherPicker === "year") {
              next[other.id] = String(y);
            } else if (otherPicker === "month") {
              next[other.id] =
                other.valueType === "number" ? String(mIdx + 1) : monthNames[mIdx];
            }
          }
        }
      }
      return next;
    });
  };

  const handlePanelEscape = (closePanel: () => void) => (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      closePanel();
    }
  };

  const isCompactComm = Boolean(compactCommunication && kind === "object" && !showAllFields);

  const compactPredicates = useMemo(() => {
    if (!isCompactComm) return activePredicates;
    const dirPred = activePredicates.find((p) => getSmartPickerKind(p) === "direction");
    const contactPred =
      activePredicates.find(isContactLikePredicate) ??
      activePredicates.find((p) => p.valueType === "entity_ref");
    const picked: PredicateDef[] = [];
    if (dirPred) picked.push(dirPred);
    if (contactPred && !picked.some((x) => x.id === contactPred.id)) picked.push(contactPred);
    for (const pid of extraPredIds) {
      const extra = activePredicates.find((p) => p.id === pid);
      if (extra && !picked.some((x) => x.id === extra.id)) picked.push(extra);
    }
    return picked;
  }, [isCompactComm, activePredicates, extraPredIds]);

  const displayedPredicates = isCompactComm ? compactPredicates : activePredicates;
  const hiddenCompactFieldCount = isCompactComm
    ? Math.max(0, activePredicates.length - compactPredicates.length)
    : 0;

  const fallbackCompactTitle = useMemo(() => {
    if (!isCompactComm) return "";
    const contactPred =
      compactPredicates.find(isContactLikePredicate) ??
      compactPredicates.find((p) => p.valueType === "entity_ref");
    const dirPred = compactPredicates.find((p) => getSmartPickerKind(p) === "direction");
    const contactId = contactPred ? (propDrafts[contactPred.id] ?? "").trim() : "";
    const contactEnt = contactId ? entities.find((e) => e.id === contactId) : undefined;
    const dirVal = dirPred ? (propDrafts[dirPred.id] ?? "").trim() : "";
    if (contactEnt) {
      return dirVal ? `${dirVal} ${contactEnt.title}` : contactEnt.title;
    }
    return "";
  }, [isCompactComm, compactPredicates, propDrafts, entities]);

  const effectiveTitle = title.trim() || fallbackCompactTitle;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!effectiveTitle || saving) return;
    setSaving(true);
    try {
      const initialFacts: InitialFactDraft[] = [];
      if (kind === "object") {
        for (const p of activePredicates) {
          const raw = (propDrafts[p.id] ?? "").trim();
          if (!raw) continue;
          if (p.valueType === "number") {
            const num = parseLocalizedNumber(raw);
            if (num !== null) {
              initialFacts.push({ predicateId: p.id, valueNumber: num });
            }
          } else if (p.valueType === "rating") {
            const num = Math.max(1, Math.min(5, Math.round(Number(raw) || 0)));
            if (num > 0) {
              initialFacts.push({ predicateId: p.id, valueNumber: num });
            }
          } else if (p.valueType === "boolean") {
            if (raw === "true" || raw === "false") {
              initialFacts.push({ predicateId: p.id, valueBool: raw === "true" });
            }
          } else if (p.valueType === "entity_ref") {
            initialFacts.push({ predicateId: p.id, valueEntityId: raw });
          } else {
            initialFacts.push({ predicateId: p.id, valueText: raw });
          }
        }
      }

      await onCreate(
        {
          kind,
          title: effectiveTitle,
          icon: icon.trim() || defaultIcon,
          typeIds: kind === "object" ? selectedTypes : undefined,
          docJson:
            kind === "object" && applyTypeTemplate && activeTemplateDoc
              ? activeTemplateDoc
              : undefined,
        },
        initialFacts.length > 0 ? initialFacts : undefined,
      );
      setTitle("");
      setSelectedTypes([]);
      setTypeQuery("");
      setAllTypesOpen(false);
      setIconPickerOpen(false);
      setExtraPredIds([]);
      setPropDrafts({});
      setIconManuallyEdited(false);
      onClose();
    } finally {
      setSaving(false);
    }
  };

  const iconInheritedFromType =
    kind === "object" && !iconManuallyEdited && selectedTypes.length > 0;
  const filledPropCount = activePredicates.filter(
    (p) => (propDrafts[p.id] ?? "").trim() !== "",
  ).length;

  const compactDateLabel = useMemo(() => {
    if (!initialDate || !/^\d{4}-\d{2}-\d{2}$/.test(initialDate.trim())) return "";
    const [y, m, d] = initialDate.trim().split("-");
    return locale === "en" ? `${y}-${m}-${d}` : `${d}.${m}.${y}`;
  }, [initialDate, locale]);

  return (
    <ModalDialog
      open={open}
      onClose={onClose}
      title={
        isCompactComm
          ? `${primaryTypeBadge?.icon ?? "💬"} ${tx("Neue Kommunikation", "New communication")}`
          : kind === "type"
            ? tx("Neuen Typ / Trait erstellen", "Create new type / trait")
            : tx("Neues Objekt erstellen", "Create new object")
      }
      className="new-entity-dialog"
    >
      <form onSubmit={handleSubmit}>
        <div className="dialog-body new-ent-body">
          {/* Hero Row: Icon Picker Trigger + Name */}
          <div className="new-ent-section">
            <div className="new-ent-section-head">
              <label htmlFor="new-ent-title" className="new-ent-label">
                {isCompactComm ? tx("Thema / Betreff", "Subject / Topic") : "Name & Icon"}
              </label>
              {isCompactComm && compactDateLabel ? (
                <span className="new-ent-compact-date-pill">
                  <Calendar size={11} />
                  <span>{compactDateLabel}</span>
                </span>
              ) : (
                iconInheritedFromType && (
                  <span className="new-ent-hint">{tx("Icon automatisch vom Typ", "Icon inherited from type")}</span>
                )
              )}
            </div>
            <div className="new-ent-hero-row">
              {!isCompactComm && (
                <button
                  type="button"
                  className="new-ent-icon-trigger"
                  data-open={iconPickerOpen}
                  onClick={() => {
                    setIconPickerOpen((prev) => !prev);
                    setAllTypesOpen(false);
                  }}
                  aria-expanded={iconPickerOpen}
                  aria-label={tx("Icon auswählen", "Choose icon")}
                  title={
                    iconInheritedFromType
                      ? tx("Icon ändern (aktuell automatisch vom Typ)", "Change icon (currently inherited from type)")
                      : tx("Icon ändern", "Change icon")
                  }
                >
                  <span className="new-ent-icon-glyph">{icon || defaultIcon}</span>
                  <ChevronDown size={11} className="new-ent-icon-caret" />
                </button>
              )}
              <input
                id="new-ent-title"
                className="input new-ent-title-input"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder={
                  isCompactComm
                    ? fallbackCompactTitle
                      ? tx(`Optional (Standard: „${fallbackCompactTitle}“)`, `Optional (default: "${fallbackCompactTitle}")`)
                      : tx("z. B. Rückruf, Termin, E-Mail…", "e.g. Callback, Appointment, Email…")
                    : kind === "type"
                      ? tx("z. B. Artikel, Verkäufer, Fahrzeug…", "e.g. Product, Vendor, Vehicle…")
                      : tx("Name eingeben, z. B. Januar 2027, Projekt…", "Enter name, e.g. January 2027, Project…")
                }
                required={!isCompactComm || !fallbackCompactTitle}
                autoFocus
                data-autofocus
              />
            </div>

            {!isCompactComm && iconPickerOpen && (
              <div
                className="new-ent-popover-card"
                onKeyDown={handlePanelEscape(() => setIconPickerOpen(false))}
              >
                <div className="new-ent-popover-head">
                  <span className="new-ent-popover-title">{tx("Icon wählen", "Choose icon")}</span>
                  <div className="new-ent-popover-actions">
                    {kind === "object" && selectedTypes.length > 0 && iconManuallyEdited && (
                      <button
                        type="button"
                        className="new-ent-inline-link"
                        onClick={resetIconToType}
                      >
                        <RotateCcw size={12} />
                        <span>{tx("Vom Typ", "From type")}</span>
                      </button>
                    )}
                    <button
                      type="button"
                      className="icon-btn"
                      aria-label={tx("Icon-Auswahl schließen", "Close icon picker")}
                      onClick={() => setIconPickerOpen(false)}
                    >
                      <X size={14} />
                    </button>
                  </div>
                </div>
                <EmojiPicker
                  id="new-ent-icon"
                  value={icon}
                  autoFocusFilter
                  onChange={(val) => {
                    setIcon(val);
                    setIconManuallyEdited(true);
                  }}
                  onPick={() => setIconPickerOpen(false)}
                />
              </div>
            )}
          </div>

          {/* Inline Type Filter + Quick Most-Used Types */}
          {kind === "object" && types.length > 0 && !isCompactComm && (
            <div className="new-ent-section">
              <div className="new-ent-section-head">
                <span className="new-ent-label">
                  {tx("Typ", "Type")}
                  {selectedTypes.length > 0 && (
                    <span className="new-ent-count-badge">
                      {tx(`${selectedTypes.length} gewählt`, `${selectedTypes.length} selected`)}
                    </span>
                  )}
                </span>
                {selectedTypes.length > 1 && (
                  <button
                    type="button"
                    className="new-ent-inline-link"
                    onClick={() => {
                      setSelectedTypes([]);
                      if (!iconManuallyEdited) setIcon("📄");
                    }}
                  >
                    {tx("Auswahl leeren", "Clear selection")}
                  </button>
                )}
              </div>

              <div className="new-ent-type-filter-row">
                <div className="new-ent-type-search-wrap" style={{ flex: 1 }}>
                  <Search size={14} className="new-ent-search-icon" />
                  <input
                    ref={typeSearchRef}
                    type="text"
                    className="input new-ent-type-search-input"
                    value={typeQuery}
                    onChange={(e) => setTypeQuery(e.target.value)}
                    onKeyDown={(e) => {
                      const trimmed = typeQuery.trim();
                      if (e.key === "Escape" && trimmed) {
                        e.preventDefault();
                        e.stopPropagation();
                        setTypeQuery("");
                        return;
                      }
                      if (!trimmed || filteredAllTypes.length === 0) return;
                      if (e.key === "ArrowDown" || e.key === "ArrowRight") {
                        e.preventDefault();
                        setTypeHighlightIdx((i) => (i + 1) % filteredAllTypes.length);
                      } else if (e.key === "ArrowUp" || e.key === "ArrowLeft") {
                        e.preventDefault();
                        setTypeHighlightIdx(
                          (i) => (i - 1 + filteredAllTypes.length) % filteredAllTypes.length,
                        );
                      } else if (e.key === "Enter") {
                        e.preventDefault();
                        const target =
                          filteredAllTypes[Math.min(typeHighlightIdx, filteredAllTypes.length - 1)];
                        if (target) {
                          toggleType(target.id);
                          setTypeQuery("");
                          setTypeHighlightIdx(0);
                        }
                      }
                    }}
                    placeholder={tx(
                      "Typ filtern (z. B. „fi“ → Firma, Enter zum Wählen)…",
                      'Filter type (e.g. "co" → Company, Enter to pick)…',
                    )}
                    aria-label={tx("Typ filtern", "Filter type")}
                  />
                  {typeQuery && (
                    <button
                      type="button"
                      className="new-ent-type-clear-btn"
                      aria-label={tx("Typ-Filter leeren", "Clear type filter")}
                      onClick={() => {
                        setTypeQuery("");
                        typeSearchRef.current?.focus();
                      }}
                    >
                      <X size={13} />
                    </button>
                  )}
                </div>

                {(hasMoreTypes || allTypesOpen) && !typeQuery.trim() && (
                  <button
                    type="button"
                    className="new-ent-type-more-btn"
                    data-open={allTypesOpen}
                    aria-expanded={allTypesOpen}
                    onClick={() => {
                      setAllTypesOpen((prev) => !prev);
                      setIconPickerOpen(false);
                    }}
                  >
                    {allTypesOpen ? (
                      <>
                        <X size={13} />
                        <span>{tx("Weniger", "Less")}</span>
                      </>
                    ) : (
                      <>
                        <ChevronDown size={13} />
                        <span>{tx(`Alle (${types.length})`, `All (${types.length})`)}</span>
                      </>
                    )}
                  </button>
                )}
              </div>

              {typeQuery.trim() ? (
                <div className="new-ent-all-types-grid new-ent-type-filtered-grid" role="listbox" aria-label={tx("Gefilterte Typen", "Filtered types")}>
                  {filteredAllTypes.length === 0 ? (
                    <span className="new-ent-empty-hint">
                      {tx(`Kein Typ für „${typeQuery.trim()}“ gefunden.`, `No type matching "${typeQuery.trim()}".`)}
                    </span>
                  ) : (
                    filteredAllTypes.map((t, idx) => {
                      const active = selectedTypes.includes(t.id);
                      const highlighted = idx === Math.min(typeHighlightIdx, filteredAllTypes.length - 1);
                      const count = typeUsageCount.get(t.id) ?? 0;
                      return (
                        <button
                          key={t.id}
                          type="button"
                          role="option"
                          aria-selected={active}
                          data-highlighted={highlighted ? "true" : undefined}
                          className={active ? "pill pill-active" : "pill pill-toggle"}
                          title={count > 0 ? `${t.title} (${count} ${tx("Objekte", "objects")})` : t.title}
                          onMouseEnter={() => setTypeHighlightIdx(idx)}
                          onClick={() => {
                            toggleType(t.id);
                            setTypeQuery("");
                            setTypeHighlightIdx(0);
                          }}
                        >
                          <span>{t.icon}</span>
                          <span>{t.title}</span>
                        </button>
                      );
                    })
                  )}
                </div>
              ) : allTypesOpen ? (
                <div
                  className="new-ent-popover-card"
                  onKeyDown={handlePanelEscape(() => setAllTypesOpen(false))}
                >
                  <div className="new-ent-all-types-grid">
                    {filteredAllTypes.map((t) => {
                      const active = selectedTypes.includes(t.id);
                      const count = typeUsageCount.get(t.id) ?? 0;
                      return (
                        <button
                          key={t.id}
                          type="button"
                          className={active ? "pill pill-active" : "pill pill-toggle"}
                          title={count > 0 ? `${t.title} (${count} ${tx("Objekte", "objects")})` : t.title}
                          onClick={() => toggleType(t.id)}
                        >
                          <span>{t.icon}</span>
                          <span>{t.title}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              ) : (
                <div className="new-ent-type-row">
                  <div className="new-ent-type-strip" role="group" aria-label={tx("Häufigste Typen", "Most used types")}>
                    {quickRowTypes.map((t) => {
                      const active = selectedTypes.includes(t.id);
                      const count = typeUsageCount.get(t.id) ?? 0;
                      return (
                        <button
                          key={t.id}
                          type="button"
                          className={active ? "pill pill-active" : "pill pill-toggle"}
                          title={count > 0 ? `${t.title} (${count} ${tx("Objekte", "objects")})` : t.title}
                          onClick={() => toggleType(t.id)}
                        >
                          <span>{t.icon}</span>
                          <span>{t.title}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Properties Grid with Smart Year/Month/Direction Pickers */}
          {kind === "object" && (displayedPredicates.length > 0 || (!isCompactComm && addablePredicates.length > 0)) && (
            <div className="new-ent-section new-ent-props-section">
              {!isCompactComm && (
                <div className="new-ent-section-head">
                  <span className="new-ent-label">
                    {tx("Eigenschaften", "Properties")}
                    <span className="new-ent-hint-inline">
                      {filledPropCount > 0
                        ? tx(`· ${filledPropCount} ausgefüllt`, `· ${filledPropCount} filled`)
                        : tx("· optional", "· optional")}
                    </span>
                  </span>
                  {hasFillableDatePredicates && (
                    <button
                      type="button"
                      className="new-ent-inline-link"
                      onClick={fillTodayDatePredicates}
                      title={tx("Aktuelles Jahr / Monat / Datum übernehmen", "Fill current year / month / date")}
                    >
                      <Calendar size={12} />
                      <span>{tx("Heute einsetzen", "Fill today")}</span>
                    </button>
                  )}
                </div>
              )}

              {displayedPredicates.length > 0 && (
                <div className="new-ent-props-grid">
                  {displayedPredicates.map((p) => {
                    const val = propDrafts[p.id] ?? "";
                    const isExtra = extraPredIds.includes(p.id);
                    const smartPicker = getSmartPickerKind(p);
                    const effectiveTargetTypeIds =
                      p.targetTypeIds && p.targetTypeIds.length > 0
                        ? p.targetTypeIds
                        : p.targetTypeId
                          ? [p.targetTypeId]
                          : [];
                    const targetTypes = types.filter((t) => effectiveTargetTypeIds.includes(t.id));
                    const targetType =
                      targetTypes.length > 0
                        ? { title: targetTypes.map((t) => t.title).join(" / ") }
                        : null;
                    const mergedEntities =
                      inlineCreatedEntities.length > 0
                        ? [
                            ...inlineCreatedEntities.filter(
                              (ic) => !entities.some((e) => e.id === ic.id),
                            ),
                            ...entities,
                          ]
                        : entities;
                    const selectableEntities =
                      p.valueType === "entity_ref"
                        ? mergedEntities.filter((ent) =>
                            ent.id === val ||
                            (effectiveTargetTypeIds.length > 0
                              ? ent.types.some((t) => effectiveTargetTypeIds.includes(t.id))
                              : true),
                          )
                        : [];

                    return (
                      <div key={p.id} className="new-ent-prop-field">
                        <div className="new-ent-prop-field-head">
                          <label
                            htmlFor={`new-ent-prop-${p.id}`}
                            className="new-ent-prop-label"
                            title={p.title}
                          >
                            <span>{p.icon}</span>
                            <span className="new-ent-prop-name">{p.title}</span>
                            {p.unit && <span className="new-ent-prop-unit">({p.unit})</span>}
                          </label>
                          {isExtra && (
                            <button
                              type="button"
                              className="new-ent-prop-remove"
                              title={tx("Eigenschaft entfernen", "Remove property")}
                              aria-label={tx(`${p.title} entfernen`, `Remove ${p.title}`)}
                              onClick={() => {
                                setExtraPredIds((prev) => prev.filter((id) => id !== p.id));
                                setPropDrafts((prev) => {
                                  const copy = { ...prev };
                                  delete copy[p.id];
                                  return copy;
                                });
                              }}
                            >
                              <X size={12} />
                            </button>
                          )}
                        </div>

                        {smartPicker === "year" ? (
                          <select
                            id={`new-ent-prop-${p.id}`}
                            className="select new-ent-prop-input"
                            value={val}
                            onChange={(e) => setDraftValue(p.id, e.target.value)}
                          >
                            <option value="">{tx("— Jahr —", "— Year —")}</option>
                            {yearOptions.map((y) => (
                              <option key={y} value={String(y)}>
                                {y === currentYear ? `${y} (${tx("aktuell", "current")})` : String(y)}
                              </option>
                            ))}
                          </select>
                        ) : smartPicker === "month" ? (
                          <select
                            id={`new-ent-prop-${p.id}`}
                            className="select new-ent-prop-input"
                            value={val}
                            onChange={(e) => setDraftValue(p.id, e.target.value)}
                          >
                            <option value="">{tx("— Monat —", "— Month —")}</option>
                            {monthNames.map((name, idx) => {
                              const optVal = p.valueType === "number" ? String(idx + 1) : name;
                              return (
                                <option key={name} value={optVal}>
                                  {idx === currentMonthIdx ? `${name} (${tx("aktuell", "current")})` : name}
                                </option>
                              );
                            })}
                          </select>
                        ) : smartPicker === "direction" ? (
                          <div
                            className="new-ent-direction-pills"
                            role="group"
                            aria-label={tx("Richtung auswählen", "Select direction")}
                          >
                            {DIRECTION_OPTIONS.map((opt) => {
                              const active = val === opt;
                              return (
                                <button
                                  key={opt}
                                  type="button"
                                  className={active ? "pill pill-active new-ent-dir-btn" : "pill pill-toggle new-ent-dir-btn"}
                                  aria-pressed={active}
                                  onClick={() => setDraftValue(p.id, active ? "" : opt)}
                                >
                                  <span>{opt === "von" ? "←" : "→"}</span>
                                  <span>{opt}</span>
                                </button>
                              );
                            })}
                          </div>
                        ) : p.valueType === "boolean" ? (
                          <select
                            id={`new-ent-prop-${p.id}`}
                            className="select new-ent-prop-input"
                            value={val}
                            onChange={(e) => setDraftValue(p.id, e.target.value)}
                          >
                            <option value="">—</option>
                            <option value="true">{tx("Ja", "Yes")}</option>
                            <option value="false">{tx("Nein", "No")}</option>
                          </select>
                        ) : p.valueType === "entity_ref" ? (
                          <EntityPicker
                            id={`new-ent-prop-${p.id}`}
                            className="new-ent-prop-input"
                            entities={selectableEntities}
                            value={val}
                            onChange={(next) => setDraftValue(p.id, next)}
                            createTypes={targetTypes}
                            createActionLabel={tx("direkt anlegen", "create directly")}
                            onCreateNew={async (newTitle, chosenTypeId) => {
                              const pickedType =
                                (chosenTypeId
                                  ? types.find((t) => t.id === chosenTypeId)
                                  : targetTypes[0]) ?? null;
                              try {
                                const created = await api.createEntity({
                                  kind: "object",
                                  title: newTitle,
                                  icon: pickedType?.icon || "📄",
                                  typeIds: pickedType ? [pickedType.id] : [],
                                });
                                const asListItem: EntityListItem = {
                                  id: created.id,
                                  kind: created.kind,
                                  title: created.title,
                                  icon: created.icon,
                                  color: created.color,
                                  updatedAt: created.updatedAt,
                                  types: pickedType ? [pickedType] : [],
                                  factCount: 0,
                                  hasConflict: false,
                                };
                                setInlineCreatedEntities((prev) => [asListItem, ...prev]);
                                setDraftValue(p.id, created.id);
                                onInlineEntityCreated?.();
                              } catch (err) {
                                console.error("Inline entity create failed:", err);
                              }
                            }}
                            placeholder={
                              targetType
                                ? tx(`— ${targetType.title} wählen —`, `— Choose ${targetType.title} —`)
                                : tx("— Objekt wählen —", "— Choose object —")
                            }
                            emptyLabel={
                              targetType
                                ? tx(`Noch kein ${targetType.title} angelegt`, `No ${targetType.title} created yet`)
                                : undefined
                            }
                            ariaLabel={tx(`${p.title} auswählen`, `Select ${p.title}`)}
                          />
                        ) : p.valueType === "select" || p.valueType === "multi_select" ? (
                          <SelectValueInput
                            compact
                            predicate={p}
                            value={val}
                            onChange={(next) => setDraftValue(p.id, next)}
                          />
                        ) : p.valueType === "rating" ? (
                          <RatingStarsInput
                            compact
                            value={val ? Number(val) : null}
                            onChange={(n) => setDraftValue(p.id, String(n))}
                            ariaLabel={p.title}
                          />
                        ) : (
                          <div style={{ display: "flex", gap: "0.3rem", alignItems: "center", width: "100%" }}>
                            <input
                              id={`new-ent-prop-${p.id}`}
                              className="input new-ent-prop-input"
                              type={htmlInputTypeForValueType(p.valueType)}
                              inputMode={
                                p.valueType === "number"
                                  ? "decimal"
                                  : p.valueType === "phone"
                                    ? "tel"
                                    : p.valueType === "email"
                                      ? "email"
                                      : p.valueType === "url"
                                        ? "url"
                                        : "text"
                              }
                              value={val}
                              onChange={(e) => setDraftValue(p.id, e.target.value)}
                              placeholder={
                                p.valueType === "number" && p.unit
                                  ? tx(`z. B. 12,5 ${p.unit}`, `e.g. 12.5 ${p.unit}`)
                                  : p.valueType === "url" ||
                                      p.valueType === "email" ||
                                      p.valueType === "phone" ||
                                      p.valueType === "time"
                                    ? valueTypePlaceholder(p.valueType, tx, p.unit)
                                    : "Optional…"
                              }
                            />
                            {(p.valueType === "time" || p.valueType === "datetime") && (
                              <button
                                type="button"
                                className="btn btn-sm"
                                onClick={() =>
                                  setDraftValue(
                                    p.id,
                                    p.valueType === "time" ? nowTimeHHMM() : nowLocalDateTimeValue(),
                                  )
                                }
                                title={tx("Aktuelle Uhrzeit einsetzen", "Insert current time")}
                              >
                                {tx("Jetzt", "Now")}
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}

              {!isCompactComm && addablePredicates.length > 0 && (
                <div className="new-ent-prop-add">
                  <Plus size={13} className="new-ent-prop-add-icon" />
                  <SearchableSelect
                    className="new-ent-prop-add-select"
                    compact
                    value=""
                    ariaLabel={tx("Weitere Eigenschaft hinzufügen", "Add another property")}
                    placeholder={tx("Weitere Eigenschaft hinzufügen…", "Add another property…")}
                    searchPlaceholder={tx("Eigenschaft suchen…", "Search property…")}
                    options={addablePredicates.map((p) => ({
                      value: p.id,
                      label: p.unit ? `${p.title} (${p.unit})` : p.title,
                      icon: p.icon,
                      keywords: p.slug,
                    }))}
                    onChange={(pid) => {
                      if (pid) setExtraPredIds((prev) => [...prev, pid]);
                    }}
                  />
                </div>
              )}

              {isCompactComm && (
                <button
                  type="button"
                  className="new-ent-compact-expand"
                  onClick={() => setShowAllFields(true)}
                >
                  <ChevronDown size={13} />
                  <span>
                    {hiddenCompactFieldCount > 0
                      ? tx(
                          `Weitere Eigenschaften & Datum (${hiddenCompactFieldCount})`,
                          `More properties & date (${hiddenCompactFieldCount})`,
                        )
                      : tx("Alle Felder & Typ anzeigen", "Show all fields & type")}
                  </span>
                </button>
              )}
            </div>
          )}

          {kind === "object" && !isCompactComm && activeTemplateDoc && primaryTypeBadge && (
            <label className="new-ent-template-banner">
              <input
                type="checkbox"
                checked={applyTypeTemplate}
                onChange={(e) => setApplyTypeTemplate(e.target.checked)}
              />
              <FileText size={15} className="new-ent-template-icon" />
              <div className="new-ent-template-text">
                <strong>
                  {tx(
                    `Typ-Vorlage von „${primaryTypeBadge.title}“ übernehmen`,
                    `Apply "${primaryTypeBadge.title}" template`,
                  )}
                </strong>
                {activeTemplatePreview && (
                  <span className="new-ent-template-preview">{activeTemplatePreview}</span>
                )}
              </div>
            </label>
          )}
        </div>

        <div className="dialog-footer">
          <button type="button" className="btn" onClick={onClose}>
            {tx("Abbrechen", "Cancel")}
          </button>
          <button type="submit" className="btn btn-primary" disabled={saving || !effectiveTitle}>
            {saving
              ? tx("Lege an…", "Creating…")
              : submitLabel ??
                (isCompactComm
                  ? tx("Anlegen & schreiben", "Create & write")
                  : tx("Anlegen", "Create"))}
          </button>
        </div>
      </form>
    </ModalDialog>
  );
}
