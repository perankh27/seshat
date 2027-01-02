import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import {
  Archive,
  ArchiveRestore,
  ArrowLeft,
  FileText,
  GitFork,
  LayoutGrid,
  Link2,
  List,
  Pencil,
  Plus,
  Search,
  Trash2,
  X,
} from "lucide-react";
import { api } from "../api";
import { useI18n } from "../i18n";
import { loadCachedSavedViews, subscribeSavedViews } from "../utils/savedViews";
import type {
  CreatePredicateInput,
  EntityListItem,
  EntityRefBadge,
  PredicateDef,
  SavedTypeView,
  UpdatePredicateInput,
} from "../types";
import {
  resolveWorkspaceModel,
  saveCachedWorkspaceModel,
  WORKSPACE_MODEL_CHANGED_EVENT,
} from "../utils/workspaceModel";
import { analyzeFormulaDependenciesForType } from "../utils/formulaDeps";
import { EmojiPicker } from "./EmojiPicker";
import { ModalDialog } from "./ModalDialog";
import { PredicateDialog } from "./PredicateDialog";
import { RichEditor } from "./RichEditor";
import { SchemaErdView } from "./SchemaErdView";
import { TypeDatabasePanel } from "./TypeDatabaseView";

interface TypesViewProps {
  types: EntityRefBadge[];
  archivedTypes: EntityRefBadge[];
  entities: EntityListItem[];
  predicates: PredicateDef[];
  highlightedTypeId?: string | null;
  activeSavedViewId?: string | null;
  onClearHighlightedType?: () => void;
  onCreateType: () => void;
  onUpdateType: (id: string, patch: { title: string; icon: string; color?: string }) => Promise<void>;
  onArchiveType: (id: string, archived: boolean) => Promise<void>;
  onDeleteType: (
    id: string,
    opts?: { deleteEntityIds?: string[]; onProgress?: (done: number, total: number) => void },
  ) => Promise<void>;
  onDeleteEntities: (
    entityIds: string[],
    onProgress?: (done: number, total: number) => void,
  ) => Promise<void>;
  onArchiveEntities: (
    entityIds: string[],
    archived: boolean,
    onProgress?: (done: number, total: number) => void,
  ) => Promise<void>;
  onRemoveTypeFromEntities: (
    entityIds: string[],
    typeId: string,
    onProgress?: (done: number, total: number) => void,
  ) => Promise<void>;
  onCreatePredicate: (input: CreatePredicateInput) => Promise<void>;
  onUpdatePredicate: (input: UpdatePredicateInput) => Promise<void>;
  onDeletePredicate: (predicateId: string) => Promise<void>;
  onNewObjectForType: (typeId: string) => void;
  onSelectEntity: (entityId: string) => void;
}

const CARD_PREVIEW_LIMIT = 8;

function getPredTypeIds(p: PredicateDef): string[] {
  if (p.defaultForTypeIds && p.defaultForTypeIds.length > 0) return p.defaultForTypeIds;
  return p.defaultForTypeId ? [p.defaultForTypeId] : [];
}

export function TypesView({
  types,
  archivedTypes,
  entities,
  predicates,
  highlightedTypeId,
  activeSavedViewId = null,
  onClearHighlightedType,
  onCreateType,
  onUpdateType,
  onArchiveType,
  onDeleteType,
  onDeleteEntities,
  onArchiveEntities,
  onRemoveTypeFromEntities,
  onCreatePredicate,
  onUpdatePredicate,
  onDeletePredicate,
  onNewObjectForType,
  onSelectEntity,
}: TypesViewProps) {
  const { tx } = useI18n();
  const [editingType, setEditingType] = useState<EntityRefBadge | null>(null);
  const [savedViews, setSavedViews] = useState<SavedTypeView[]>(loadCachedSavedViews);
  useEffect(() => subscribeSavedViews(setSavedViews), []);
  const activeSavedView = useMemo(
    () => (activeSavedViewId ? savedViews.find((v) => v.id === activeSavedViewId) ?? null : null),
    [savedViews, activeSavedViewId],
  );
  const [titleDraft, setTitleDraft] = useState("");
  const [iconDraft, setIconDraft] = useState("🏷️");
  const [colorDraft, setColorDraft] = useState("#2563eb");
  const [isContactRoleDraft, setIsContactRoleDraft] = useState(false);
  const [isJournalTabRoleDraft, setIsJournalTabRoleDraft] = useState(false);
  const [isJournalRoleDraft, setIsJournalRoleDraft] = useState(false);
  const [isCommRoleDraft, setIsCommRoleDraft] = useState(false);
  const [modelTick, setModelTick] = useState(0);
  const [saving, setSaving] = useState(false);
  const [showArchived, setShowArchived] = useState(false);
  const [typeFilterQuery, setTypeFilterQuery] = useState("");
  const [deleteTarget, setDeleteTarget] = useState<EntityRefBadge | null>(null);
  const [deleteTypeWithEntities, setDeleteTypeWithEntities] = useState(false);
  const [deletingTypeBusy, setDeletingTypeBusy] = useState(false);

  // Drill-down: Type Database View (Table, Kanban, Cards) with multi-select & bulk delete
  const [activeListTypeId, setActiveListTypeId] = useState<string | null>(
    highlightedTypeId ?? null,
  );
  const [dbRefreshKey, setDbRefreshKey] = useState(0);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [bulkDeleteConfirm, setBulkDeleteConfirm] = useState<{
    ids: string[];
    titles: string[];
  } | null>(null);
  const [bulkBusy, setBulkBusy] = useState<{ label: string; done: number; total: number } | null>(
    null,
  );

  // Direct Predicate management from any Type card or ERD
  const [viewMode, setViewMode] = useState<"cards" | "erd">("cards");
  const [predDialogOpen, setPredDialogOpen] = useState(false);
  const [editingPred, setEditingPred] = useState<PredicateDef | null>(null);
  const [predDefaultTypeId, setPredDefaultTypeId] = useState<string>("");
  const [predTargetTypeId, setPredTargetTypeId] = useState<string>("");
  const [predInitialValueType, setPredInitialValueType] = useState<"number" | "entity_ref" | undefined>(undefined);
  const [assigningTypeId, setAssigningTypeId] = useState<string | null>(null);
  const [depNotice, setDepNotice] = useState<{
    typeId: string;
    kind: "info" | "warn";
    message: string;
    choicePreds?: PredicateDef[];
  } | null>(null);

  const assignPredicateToTypeWithDeps = async (pred: PredicateDef, typeId: string) => {
    const nextIds = Array.from(new Set([...getPredTypeIds(pred), typeId]));
    await onUpdatePredicate({ id: pred.id, defaultForTypeIds: nextIds });

    if (!pred.formula?.trim()) {
      setDepNotice((prev) => (prev && prev.typeId === typeId ? null : prev));
      return;
    }

    const analysis = analyzeFormulaDependenciesForType(
      pred.formula,
      typeId,
      predicates,
      pred.id,
    );
    const autoAdded: PredicateDef[] = [];
    for (const srcPred of analysis.autoAddPredicates) {
      const srcNextIds = Array.from(new Set([...getPredTypeIds(srcPred), typeId]));
      await onUpdatePredicate({ id: srcPred.id, defaultForTypeIds: srcNextIds });
      autoAdded.push(srcPred);
    }

    const choiceCandidates: PredicateDef[] = [];
    for (const grp of analysis.choiceGroups) {
      for (const c of grp.candidates) {
        if (!choiceCandidates.some((x) => x.id === c.id)) {
          choiceCandidates.push(c);
        }
      }
    }

    if (autoAdded.length > 0 || choiceCandidates.length > 0) {
      const parts: string[] = [];
      if (autoAdded.length > 0) {
        const names = autoAdded.map((p) => `${p.icon} ${p.title}`).join(", ");
        parts.push(
          tx(
            `„${pred.title}“ (ƒx) benötigt ${names} — automatisch mit hinzugefügt.`,
            `"${pred.title}" (ƒx) requires ${names} — added automatically.`,
          ),
        );
      }
      if (choiceCandidates.length > 0) {
        parts.push(
          tx(
            `„${pred.title}“ (ƒx) nutzt eine dieser Quell-Eigenschaften — wähle eine zum Hinzufügen:`,
            `"${pred.title}" (ƒx) uses one of these source properties — pick one to add:`,
          ),
        );
      }
      setDepNotice({
        typeId,
        kind: choiceCandidates.length > 0 ? "warn" : "info",
        message: parts.join(" "),
        choicePreds: choiceCandidates.length > 0 ? choiceCandidates : undefined,
      });
    }
  };

  const unlinkPredicateFromType = async (pred: PredicateDef, typeId: string) => {
    const nextIds = getPredTypeIds(pred).filter((id) => id !== typeId);
    await onUpdatePredicate({ id: pred.id, defaultForTypeIds: nextIds });

    // Warn gently if another computed predicate still assigned to this type now misses its source
    const simulated = predicates.map((item) =>
      item.id === pred.id ? { ...item, defaultForTypeIds: nextIds, defaultForTypeId: nextIds[0] ?? null } : item,
    );
    const affected = simulated.filter(
      (item) =>
        item.id !== pred.id &&
        Boolean(item.formula?.trim()) &&
        getPredTypeIds(item).includes(typeId) &&
        analyzeFormulaDependenciesForType(item.formula, typeId, simulated, item.id).missingGroups.length > 0,
    );
    if (affected.length > 0) {
      const names = affected.map((p) => `${p.icon} ${p.title}`).join(", ");
      setDepNotice({
        typeId,
        kind: "warn",
        message: tx(
          `Hinweis: ${names} (ƒx) verwendet „${pred.title}“ als Quell-Eigenschaft.`,
          `Note: ${names} (ƒx) uses "${pred.title}" as a source property.`,
        ),
        choicePreds: [pred],
      });
    }
  };

  // Per-Type Document Template Editor (stored in the Type entity's own docJson)
  const [templateType, setTemplateType] = useState<EntityRefBadge | null>(null);
  const [templateDoc, setTemplateDoc] = useState<Record<string, unknown> | null>(null);
  const [templateLoading, setTemplateLoading] = useState(false);
  const [templateError, setTemplateError] = useState<string | null>(null);
  const templateFlushRef = useRef<(() => Promise<void>) | null>(null);

  const openTemplateEditor = async (t: EntityRefBadge) => {
    setTemplateType(t);
    setTemplateDoc(null);
    setTemplateError(null);
    setTemplateLoading(true);
    try {
      const detail = await api.getEntityDetail(t.id);
      setTemplateDoc(detail.entity.docJson ?? { type: "doc", content: [{ type: "paragraph" }] });
    } catch (err) {
      setTemplateError(err instanceof Error ? err.message : String(err));
    } finally {
      setTemplateLoading(false);
    }
  };

  const closeTemplateEditor = async () => {
    try {
      await templateFlushRef.current?.();
    } catch {
      // ignore flush errors on close
    }
    setTemplateType(null);
    setTemplateDoc(null);
    setTemplateError(null);
  };

  const handleSaveTemplateDoc = async (docJson: Record<string, unknown>) => {
    if (!templateType) return;
    await api.updateEntity({ id: templateType.id, docJson });
    setTemplateDoc(docJson);
  };

  const handleClearTemplate = async () => {
    if (!templateType) return;
    const emptyDoc: Record<string, unknown> = { type: "doc", content: [{ type: "paragraph" }] };
    await api.updateEntity({ id: templateType.id, docJson: emptyDoc });
    setTemplateDoc(emptyDoc);
  };

  const activeListType = useMemo(
    () =>
      activeListTypeId
        ? types.find((t) => t.id === activeListTypeId) ??
          archivedTypes.find((t) => t.id === activeListTypeId) ??
          null
        : null,
    [activeListTypeId, types, archivedTypes],
  );

  // Sync drill-down when navigating directly to a specific type (e.g. clicking a type pill on an entity)
  useEffect(() => {
    setActiveListTypeId(highlightedTypeId ?? null);
    setSelectedIds(new Set());
  }, [highlightedTypeId]);

  // Reset drill-down if the inspected type was deleted
  useEffect(() => {
    if (activeListTypeId && !activeListType) {
      setActiveListTypeId(null);
      setSelectedIds(new Set());
    }
  }, [activeListTypeId, activeListType]);

  const openTypeObjectList = (typeId: string) => {
    setActiveListTypeId(typeId);
    setSelectedIds(new Set());
  };

  const visibleTypes = typeFilterQuery.trim()
    ? types.filter((t) =>
        t.title.toLowerCase().includes(typeFilterQuery.trim().toLowerCase()),
      )
    : types;

  const listAllEntities = useMemo(() => {
    if (!activeListType) return [];
    return entities.filter((e) => e.types.some((et) => et.id === activeListType.id));
  }, [entities, activeListType]);

  // Refresh TypeDatabasePanel whenever entities or predicates mutate
  useEffect(() => {
    if (activeListTypeId) {
      setDbRefreshKey((k) => k + 1);
    }
  }, [entities, predicates, activeListTypeId]);

  // Prune selection when entities change
  useEffect(() => {
    if (selectedIds.size === 0) return;
    const valid = new Set(listAllEntities.map((e) => e.id));
    setSelectedIds((prev) => {
      let changed = false;
      const next = new Set<string>();
      for (const id of prev) {
        if (valid.has(id)) next.add(id);
        else changed = true;
      }
      return changed ? next : prev;
    });
  }, [listAllEntities, selectedIds.size]);

  const workspaceModel = useMemo(
    () => resolveWorkspaceModel(types),
    [types, modelTick],
  );

  useEffect(() => {
    const onModelChanged = () => setModelTick((v) => v + 1);
    window.addEventListener(WORKSPACE_MODEL_CHANGED_EVENT, onModelChanged);
    return () => window.removeEventListener(WORKSPACE_MODEL_CHANGED_EVENT, onModelChanged);
  }, []);

  const openEditType = (t: EntityRefBadge) => {
    setEditingType(t);
    setTitleDraft(t.title);
    setIconDraft(t.icon);
    setColorDraft(t.color ?? "#2563eb");
    setIsContactRoleDraft(workspaceModel.contactTypeIds.includes(t.id));
    setIsJournalTabRoleDraft(workspaceModel.journalTabTypeIds.includes(t.id));
    setIsJournalRoleDraft(workspaceModel.journalTypeId === t.id);
    setIsCommRoleDraft(workspaceModel.communicationTypeId === t.id);
  };

  const handleSaveEdit = async (e: FormEvent) => {
    e.preventDefault();
    if (!editingType || !titleDraft.trim() || saving) return;
    setSaving(true);
    try {
      await onUpdateType(editingType.id, {
        title: titleDraft.trim(),
        icon: iconDraft.trim() || "🏷️",
        color: colorDraft,
      });

      const tid = editingType.id;
      const prevContact = workspaceModel.contactTypeIds.includes(tid);
      const prevJournalTab = workspaceModel.journalTabTypeIds.includes(tid);
      const prevJournal = workspaceModel.journalTypeId === tid;
      const prevComm = workspaceModel.communicationTypeId === tid;

      if (
        prevContact !== isContactRoleDraft ||
        prevJournalTab !== isJournalTabRoleDraft ||
        prevJournal !== isJournalRoleDraft ||
        prevComm !== isCommRoleDraft
      ) {
        const nextContactIds = isContactRoleDraft
          ? Array.from(new Set([...workspaceModel.contactTypeIds, tid]))
          : workspaceModel.contactTypeIds.filter((id) => id !== tid);
        const nextJournalTabIds = isJournalTabRoleDraft
          ? Array.from(new Set([...workspaceModel.journalTabTypeIds, tid]))
          : workspaceModel.journalTabTypeIds.filter((id) => id !== tid);
        const nextJournalId = isJournalRoleDraft
          ? tid
          : prevJournal
            ? ""
            : workspaceModel.journalTypeId;
        const nextCommId = isCommRoleDraft
          ? tid
          : prevComm
            ? ""
            : workspaceModel.communicationTypeId;

        const nextModel = {
          journalTypeId: nextJournalId,
          communicationTypeId: nextCommId,
          contactTypeIds: nextContactIds,
          journalTabTypeIds: nextJournalTabIds,
        };
        saveCachedWorkspaceModel(nextModel, true);
        await api.updateServerSettings({ workspaceModel: nextModel }).catch(() => {});
      }

      setEditingType(null);
    } finally {
      setSaving(false);
    }
  };

  const renderTypeRoleBadges = (typeId: string) => {
    const badges: { key: string; label: string; title: string }[] = [];
    if (workspaceModel.contactTypeIds.includes(typeId)) {
      badges.push({
        key: "contact",
        label: tx("📇 Kontakt", "📇 Contact"),
        title: tx(
          "Kontakt-Typ (CardDAV-Sync, Live-Embeds & Kontakt-Relationen)",
          "Contact type (CardDAV sync, live embeds & contact relations)",
        ),
      });
    }
    if (workspaceModel.journalTabTypeIds.includes(typeId)) {
      badges.push({
        key: "jtab",
        label: tx("📅 Journal-Tab", "📅 Journal tab"),
        title: tx(
          "Erscheint automatisch als eigener Tab im Tagesjournal",
          "Automatically appears as a dedicated tab in the daily journal",
        ),
      });
    }
    if (workspaceModel.journalTypeId === typeId) {
      badges.push({
        key: "journal",
        label: tx("📓 Journal-Typ", "📓 Journal type"),
        title: tx("System-Rolle: Tagesjournal", "System role: Daily journal"),
      });
    }
    if (workspaceModel.communicationTypeId === typeId) {
      badges.push({
        key: "comm",
        label: tx("💬 Kommunikation", "💬 Communication"),
        title: tx(
          "System-Rolle: Kommunikation (WhatsApp-Import & Kommunikations-Embeds)",
          "System role: Communication (WhatsApp import & communication embeds)",
        ),
      });
    }
    if (badges.length === 0) return null;
    return (
      <div className="type-role-badges">
        {badges.map((b) => (
          <span key={b.key} className="type-role-badge" title={b.title}>
            {b.label}
          </span>
        ))}
      </div>
    );
  };

  const renderEditTypeModal = () => {
    const editTypePreds = editingType
      ? predicates.filter((p) => getPredTypeIds(p).includes(editingType.id))
      : [];
    const editAssignablePreds = editingType
      ? predicates
          .filter((p) => !getPredTypeIds(p).includes(editingType.id))
          .sort((a, b) => a.title.localeCompare(b.title, "de"))
      : [];

    return (
      <ModalDialog
        open={Boolean(editingType)}
        onClose={() => setEditingType(null)}
        title={
          editingType
            ? tx(`Typ „${editingType.title}“ bearbeiten`, `Edit type "${editingType.title}"`)
            : ""
        }
        className="type-edit-dialog"
      >
        {editingType && (
          <form onSubmit={handleSaveEdit}>
            <div className="dialog-body">
              <div className="form-grid">
                <div className="field field-full">
                  <label htmlFor="edit-type-title">{tx("Name", "Name")}</label>
                  <input
                    id="edit-type-title"
                    className="input"
                    value={titleDraft}
                    onChange={(e) => setTitleDraft(e.target.value)}
                    required
                    autoFocus
                  />
                </div>
                <div className="field field-full">
                  <label htmlFor="edit-type-icon">{tx("Icon", "Icon")}</label>
                  <EmojiPicker id="edit-type-icon" value={iconDraft} onChange={setIconDraft} />
                </div>
                <div className="field">
                  <label htmlFor="edit-type-color">{tx("Akzentfarbe", "Accent color")}</label>
                  <input
                    id="edit-type-color"
                    type="color"
                    value={colorDraft}
                    onChange={(e) => setColorDraft(e.target.value)}
                    style={{
                      inlineSize: "48px",
                      blockSize: "36px",
                      border: "none",
                      background: "transparent",
                      cursor: "pointer",
                    }}
                  />
                </div>

                {/* System-Rollen & Journal-Verhalten */}
                <div className="field field-full">
                  <label>{tx("Rollen & Verhalten", "Roles & behavior")}</label>
                  <div className="type-role-checks">
                    <label className="type-role-check">
                      <input
                        type="checkbox"
                        checked={isContactRoleDraft}
                        onChange={(e) => setIsContactRoleDraft(e.target.checked)}
                      />
                      <span>
                        <strong>{tx("📇 Als Kontakt-Typ verwenden", "📇 Use as Contact type")}</strong>
                        <small>
                          {tx(
                            "Aktiviert Nextcloud-/Pixel-CardDAV-Sync, Kontakt-Matching bei Live-Embeds & WhatsApp sowie „Alle Kontakt-Typen“ in Relationen.",
                            "Enables Nextcloud/phone CardDAV sync, contact matching in live embeds & WhatsApp, and 'All contact types' in relations.",
                          )}
                        </small>
                      </span>
                    </label>

                    <label className="type-role-check">
                      <input
                        type="checkbox"
                        checked={isJournalTabRoleDraft}
                        onChange={(e) => setIsJournalTabRoleDraft(e.target.checked)}
                      />
                      <span>
                        <strong>
                          {tx(
                            "📅 Als eigenen Tab im Tagesjournal einblenden",
                            "📅 Show as dedicated tab in daily journal",
                          )}
                        </strong>
                        <small>
                          {tx(
                            "Objekte dieses Typs mit passendem Datum erscheinen automatisch als Tab im jeweiligen Tagesjournal.",
                            "Objects of this type with a matching date automatically appear as a tab in that day's journal.",
                          )}
                        </small>
                      </span>
                    </label>

                    <label className="type-role-check">
                      <input
                        type="checkbox"
                        checked={isJournalRoleDraft}
                        onChange={(e) => setIsJournalRoleDraft(e.target.checked)}
                      />
                      <span>
                        <strong>{tx("📓 Ist der Tagesjournal-Typ", "📓 Is the Daily Journal type")}</strong>
                        <small>
                          {tx(
                            "Markiert diesen Typ als Haupt-Journal-Typ (Tagesansicht, Immich-Fotoleiste & dynamische Tages-Tabs).",
                            "Marks this type as the primary Journal type (day view, Immich photo strip & dynamic day tabs).",
                          )}
                        </small>
                      </span>
                    </label>

                    <label className="type-role-check">
                      <input
                        type="checkbox"
                        checked={isCommRoleDraft}
                        onChange={(e) => setIsCommRoleDraft(e.target.checked)}
                      />
                      <span>
                        <strong>
                          {tx("💬 Ist der Kommunikations-Typ", "💬 Is the Communication type")}
                        </strong>
                        <small>
                          {tx(
                            "Zieltyp für WhatsApp-Chat-Importe und schnelle Kommunikations-Einträge.",
                            "Target type for WhatsApp chat imports and quick communication entries.",
                          )}
                        </small>
                      </span>
                    </label>
                  </div>
                </div>

                {/* Standard-Eigenschaften dieses Typs */}
                <div className="field field-full">
                  <div className="type-edit-props-head">
                    <label style={{ margin: 0 }}>
                      {tx("Standard-Eigenschaften", "Default properties")} ({editTypePreds.length})
                    </label>
                    <button
                      type="button"
                      className="link-inline-btn"
                      onClick={() => {
                        setEditingPred(null);
                        setPredDefaultTypeId(editingType.id);
                        setPredDialogOpen(true);
                      }}
                    >
                      <Plus size={12} /> {tx("Neue Eigenschaft", "New property")}
                    </button>
                  </div>

                  {editTypePreds.length === 0 ? (
                    <span style={{ fontSize: "0.78rem", color: "var(--text-faint)" }}>
                      {tx(
                        "Diesem Typ sind noch keine Standard-Eigenschaften zugeordnet.",
                        "No default properties assigned to this type yet.",
                      )}
                    </span>
                  ) : (
                    <div className="type-pills">
                      {editTypePreds.map((p) => (
                        <span key={p.id} className="pill-editable">
                          <button
                            type="button"
                            className="pill-editable-main"
                            onClick={() => {
                              setEditingPred(p);
                              setPredDefaultTypeId(editingType.id);
                              setPredDialogOpen(true);
                            }}
                            title={tx(`Eigenschaft „${p.title}“ bearbeiten`, `Edit property "${p.title}"`)}
                          >
                            <span>{p.icon}</span>
                            <span>{p.title}</span>
                            {p.formula?.trim() && (
                              <span
                                className="prop-table-formula-badge"
                                title={tx(`Formel: ${p.formula}`, `Formula: ${p.formula}`)}
                              >
                                ƒx
                              </span>
                            )}
                            {p.unit && <span style={{ color: "var(--text-faint)" }}>({p.unit})</span>}
                          </button>
                          <button
                            type="button"
                            className="pill-editable-remove"
                            onClick={() => {
                              unlinkPredicateFromType(p, editingType.id);
                            }}
                            title={tx(
                              `„${p.title}“ von ${editingType.title} lösen`,
                              `Unlink "${p.title}" from ${editingType.title}`,
                            )}
                            aria-label={tx(`${p.title} entfernen`, `Remove ${p.title}`)}
                          >
                            <X size={11} />
                          </button>
                        </span>
                      ))}
                    </div>
                  )}

                  {depNotice && depNotice.typeId === editingType.id && (
                    <div className="formula-dep-notice" data-kind={depNotice.kind}>
                      <div className="formula-dep-notice-row">
                        <span>{depNotice.message}</span>
                        <button
                          type="button"
                          className="icon-btn"
                          onClick={() => setDepNotice(null)}
                          aria-label={tx("Hinweis schließen", "Dismiss notice")}
                        >
                          <X size={13} />
                        </button>
                      </div>
                      {depNotice.choicePreds && depNotice.choicePreds.length > 0 && (
                        <div className="formula-dep-actions" style={{ marginBlockStart: "0.35rem" }}>
                          {depNotice.choicePreds.map((cand) => (
                            <button
                              key={cand.id}
                              type="button"
                              className="btn btn-sm"
                              onClick={async () => {
                                await assignPredicateToTypeWithDeps(cand, editingType.id);
                                setDepNotice(null);
                              }}
                            >
                              + {cand.icon} {cand.title}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  )}

                  {editAssignablePreds.length > 0 && (
                    <select
                      className="select"
                      value=""
                      style={{ marginBlockStart: "0.35rem" }}
                      aria-label={tx("Bestehende Eigenschaft zuweisen", "Assign existing property")}
                      onChange={async (e) => {
                        const predId = e.target.value;
                        if (!predId) return;
                        const pred = predicates.find((p) => p.id === predId);
                        if (!pred) return;
                        await assignPredicateToTypeWithDeps(pred, editingType.id);
                      }}
                    >
                      <option value="">
                        {tx("+ Bestehende Eigenschaft zuweisen…", "+ Assign existing property…")}
                      </option>
                      {editAssignablePreds.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.icon} {p.title}
                          {p.formula?.trim() ? " (ƒx)" : ""}
                        </option>
                      ))}
                    </select>
                  )}
                </div>
              </div>
            </div>
            <div className="dialog-footer">
              <button type="button" className="btn" onClick={() => setEditingType(null)}>
                {tx("Abbrechen", "Cancel")}
              </button>
              <button type="submit" className="btn btn-primary" disabled={saving || !titleDraft.trim()}>
                {tx("Speichern", "Save")}
              </button>
            </div>
          </form>
        )}
      </ModalDialog>
    );
  };

  const requestBulkDelete = (ids: string[]) => {
    if (ids.length === 0) return;
    const byId = new Map(listAllEntities.map((e) => [e.id, e]));
    const titles = ids.slice(0, 6).map((id) => {
      const ent = byId.get(id);
      return ent ? `${ent.icon} ${ent.title}` : id;
    });
    setBulkDeleteConfirm({ ids, titles });
  };

  const confirmBulkDelete = async () => {
    if (!bulkDeleteConfirm || bulkBusy) return;
    const ids = bulkDeleteConfirm.ids;
    setBulkDeleteConfirm(null);
    setBulkBusy({ label: tx("Lösche Objekte", "Deleting objects"), done: 0, total: ids.length });
    try {
      await onDeleteEntities(ids, (done, total) => {
        setBulkBusy({ label: tx("Lösche Objekte", "Deleting objects"), done, total });
      });
      setSelectedIds(new Set());
    } finally {
      setBulkBusy(null);
    }
  };

  const handleBulkArchive = async () => {
    if (selectedIds.size === 0 || bulkBusy) return;
    const ids = Array.from(selectedIds);
    setBulkBusy({ label: tx("Archiviere Objekte", "Archiving objects"), done: 0, total: ids.length });
    try {
      await onArchiveEntities(ids, true, (done, total) => {
        setBulkBusy({ label: tx("Archiviere Objekte", "Archiving objects"), done, total });
      });
      setSelectedIds(new Set());
    } finally {
      setBulkBusy(null);
    }
  };

  const handleBulkRemoveType = async () => {
    if (!activeListType || selectedIds.size === 0 || bulkBusy) return;
    const ids = Array.from(selectedIds);
    const lbl = tx(`Entferne Typ „${activeListType.title}“`, `Removing type "${activeListType.title}"`);
    setBulkBusy({
      label: lbl,
      done: 0,
      total: ids.length,
    });
    try {
      await onRemoveTypeFromEntities(ids, activeListType.id, (done, total) => {
        setBulkBusy({
          label: lbl,
          done,
          total,
        });
      });
      setSelectedIds(new Set());
    } finally {
      setBulkBusy(null);
    }
  };

  const deleteTargetEntities = useMemo(
    () =>
      deleteTarget
        ? entities.filter((e) => e.types.some((et) => et.id === deleteTarget.id))
        : [],
    [deleteTarget, entities],
  );

  // ==================== Drill-Down: Type Database View (Table, Kanban, Cards) ====================
  if (activeListType) {
    return (
      <div className="main-inner">
        <div className="type-list-header">
          <div className="type-list-header-left">
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => {
                setActiveListTypeId(null);
                setSelectedIds(new Set());
                onClearHighlightedType?.();
              }}
            >
              <ArrowLeft size={14} />
              {tx("Alle Typen", "All types")}
            </button>
            <h1 className="type-list-title">
              <span>{activeListType.icon}</span>
              <span>{activeListType.title}</span>
              <span className="type-list-count">({listAllEntities.length})</span>
            </h1>
            {renderTypeRoleBadges(activeListType.id)}
          </div>

          <div className="type-list-header-actions">
            <button
              type="button"
              className="btn btn-sm btn-primary"
              onClick={() => onNewObjectForType(activeListType.id)}
            >
              <Plus size={14} />
              {tx("Neues Objekt", "New object")}
            </button>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => openTemplateEditor(activeListType)}
              title={tx("Standard-Vorlage für neue Objekte dieses Typs bearbeiten", "Edit default template for new objects of this type")}
            >
              <FileText size={13} />
              {tx("Vorlage", "Template")}
            </button>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => openEditType(activeListType)}
              title={tx("Typ bearbeiten", "Edit type")}
            >
              <Pencil size={13} />
              {tx("Bearbeiten", "Edit")}
            </button>
            <button
              type="button"
              className="btn btn-sm btn-danger"
              onClick={() => {
                setDeleteTypeWithEntities(false);
                setDeleteTarget(activeListType);
              }}
              title={tx("Typ löschen", "Delete type")}
            >
              <Trash2 size={13} />
              {tx("Typ löschen", "Delete type")}
            </button>
          </div>
        </div>

        <TypeDatabasePanel
          activeType={activeListType}
          activeSavedView={activeSavedView}
          refreshKey={dbRefreshKey}
          selectedIds={selectedIds}
          onChangeSelectedIds={setSelectedIds}
          bulkBusy={bulkBusy}
          onSelectEntity={onSelectEntity}
          onNewObjectForType={onNewObjectForType}
          onRequestBulkDelete={requestBulkDelete}
          onBulkArchive={handleBulkArchive}
          onBulkRemoveType={handleBulkRemoveType}
          onMutated={() => setDbRefreshKey((k) => k + 1)}
        />

        {/* Shared Modals */}
        <ModalDialog
          open={Boolean(bulkDeleteConfirm)}
          onClose={() => setBulkDeleteConfirm(null)}
          title={
            bulkDeleteConfirm && bulkDeleteConfirm.ids.length === 1
              ? tx("Objekt endgültig löschen?", "Permanently delete object?")
              : tx(
                  `${bulkDeleteConfirm?.ids.length ?? 0} Objekte endgültig löschen?`,
                  `Permanently delete ${bulkDeleteConfirm?.ids.length ?? 0} objects?`,
                )
          }
        >
          {bulkDeleteConfirm && (
            <>
              <div className="dialog-body">
                <p style={{ margin: 0, fontSize: "0.88rem" }}>
                  {bulkDeleteConfirm.ids.length === 1
                    ? tx(
                        "Möchtest du dieses Objekt inkl. aller zugehörigen Facts und Anhänge unwiderruflich löschen?",
                        "Permanently delete this object along with all associated facts and attachments?",
                      )
                    : tx(
                        `Möchtest du diese ${bulkDeleteConfirm.ids.length} Objekte inkl. aller zugehörigen Facts und Anhänge unwiderruflich löschen?`,
                        `Permanently delete these ${bulkDeleteConfirm.ids.length} objects along with all associated facts and attachments?`,
                      )}
                </p>
                <ul className="type-delete-preview">
                  {bulkDeleteConfirm.titles.map((t, i) => (
                    <li key={i}>{t}</li>
                  ))}
                  {bulkDeleteConfirm.ids.length > bulkDeleteConfirm.titles.length && (
                    <li style={{ color: "var(--text-muted)" }}>
                      {tx(
                        `… und ${bulkDeleteConfirm.ids.length - bulkDeleteConfirm.titles.length} weitere`,
                        `… and ${bulkDeleteConfirm.ids.length - bulkDeleteConfirm.titles.length} more`,
                      )}
                    </li>
                  )}
                </ul>
              </div>
              <div className="dialog-footer">
                <button type="button" className="btn" onClick={() => setBulkDeleteConfirm(null)}>
                  {tx("Abbrechen", "Cancel")}
                </button>
                <button
                  type="button"
                  className="btn btn-danger-solid"
                  onClick={confirmBulkDelete}
                >
                  <Trash2 size={14} />
                  {tx(
                    `Endgültig löschen (${bulkDeleteConfirm.ids.length})`,
                    `Delete permanently (${bulkDeleteConfirm.ids.length})`,
                  )}
                </button>
              </div>
            </>
          )}
        </ModalDialog>

        {/* Create / Edit Predicate directly from Type Edit Modal */}
        <PredicateDialog
          open={predDialogOpen}
          editing={editingPred}
          types={types}
          allPredicates={predicates}
          initialDefaultTypeId={predDefaultTypeId}
          onClose={() => {
            setPredDialogOpen(false);
            setEditingPred(null);
          }}
          onCreate={onCreatePredicate}
          onUpdate={onUpdatePredicate}
          onDelete={onDeletePredicate}
        />

        {/* Edit Type Modal */}
        {renderEditTypeModal()}

        {/* Delete Type Confirmation */}
        <ModalDialog
          open={Boolean(deleteTarget)}
          onClose={() => {
            if (!deletingTypeBusy) setDeleteTarget(null);
          }}
          title={tx("Typ endgültig löschen?", "Permanently delete type?")}
        >
          {deleteTarget && (
            <>
              <div className="dialog-body">
                <p style={{ margin: 0, fontSize: "0.88rem" }}>
                  {tx("Möchtest du den Typ", "Permanently delete the type")}{" "}
                  <strong>
                    {deleteTarget.icon} {deleteTarget.title}
                  </strong>{" "}
                  {tx("endgültig löschen?", "?")}
                </p>
                {deleteTargetEntities.length > 0 ? (
                  <label className="type-delete-opt">
                    <input
                      type="checkbox"
                      checked={deleteTypeWithEntities}
                      onChange={(e) => setDeleteTypeWithEntities(e.target.checked)}
                    />
                    <span>
                      {tx("Auch alle", "Also permanently delete all")}{" "}
                      <strong>
                        {tx(
                          `${deleteTargetEntities.length} zugeordneten Objekte`,
                          `${deleteTargetEntities.length} assigned objects`,
                        )}
                      </strong>{" "}
                      {tx("unwiderruflich mitlöschen", "")}{" "}
                      <span style={{ color: "var(--text-muted)" }}>
                        {tx(
                          "(sonst bleiben die Objekte erhalten und verlieren nur diesen Typ)",
                          "(otherwise objects are kept and only lose this type)",
                        )}
                      </span>
                    </span>
                  </label>
                ) : (
                  <p style={{ margin: 0, fontSize: "0.82rem", color: "var(--text-muted)" }}>
                    {tx(
                      "Diesem Typ sind aktuell keine Objekte zugeordnet.",
                      "No objects are currently assigned to this type.",
                    )}
                  </p>
                )}
              </div>
              <div className="dialog-footer">
                <button
                  type="button"
                  className="btn"
                  disabled={deletingTypeBusy}
                  onClick={() => setDeleteTarget(null)}
                >
                  {tx("Abbrechen", "Cancel")}
                </button>
                <button
                  type="button"
                  className="btn btn-danger-solid"
                  disabled={deletingTypeBusy}
                  onClick={async () => {
                    const id = deleteTarget.id;
                    const idsToDelete = deleteTypeWithEntities
                      ? deleteTargetEntities.map((e) => e.id)
                      : [];
                    setDeletingTypeBusy(true);
                    try {
                      await onDeleteType(id, { deleteEntityIds: idsToDelete });
                      setDeleteTarget(null);
                      setDeleteTypeWithEntities(false);
                    } finally {
                      setDeletingTypeBusy(false);
                    }
                  }}
                >
                  <Trash2 size={14} />
                  {deletingTypeBusy
                    ? tx("Lösche…", "Deleting…")
                    : deleteTypeWithEntities && deleteTargetEntities.length > 0
                      ? tx(
                          `Typ + ${deleteTargetEntities.length} Objekte löschen`,
                          `Delete type + ${deleteTargetEntities.length} objects`,
                        )
                      : tx("Nur Typ löschen", "Delete type only")}
                </button>
              </div>
            </>
          )}
        </ModalDialog>

        <ModalDialog
          open={Boolean(templateType)}
          onClose={() => void closeTemplateEditor()}
          title={
            templateType
              ? tx(
                  `Vorlage für ${templateType.icon} ${templateType.title}`,
                  `Template for ${templateType.icon} ${templateType.title}`,
                )
              : tx("Typ-Vorlage", "Type template")
          }
          className="type-template-dialog"
        >
          {templateType && (
            <>
              <div className="dialog-body type-template-body">
                <p className="type-template-hint">
                  {tx(
                    "Diese Vorlage wird automatisch vorausgefüllt, wenn ein neues Objekt mit diesem Typ erstellt wird (inkl. Tabellen, Toggles, Callouts & Checklisten).",
                    "This template is automatically pre-filled whenever a new object of this type is created (including tables, toggles, callouts & checklists).",
                  )}
                </p>
                {templateError && (
                  <div className="sync-banner" data-kind="err">
                    <span>{templateError}</span>
                  </div>
                )}
                {templateLoading || !templateDoc ? (
                  <div className="empty-state">{tx("Lade Vorlage…", "Loading template…")}</div>
                ) : (
                  <RichEditor
                    entityId={`template-${templateType.id}`}
                    initialDoc={templateDoc}
                    allEntities={entities}
                    onSaveDoc={handleSaveTemplateDoc}
                    flushSaveRef={templateFlushRef}
                    className="type-template-editor"
                  />
                )}
              </div>
              <div className="dialog-footer">
                <button
                  type="button"
                  className="btn btn-danger"
                  onClick={() => void handleClearTemplate()}
                >
                  <Trash2 size={14} />
                  {tx("Vorlage leeren", "Clear template")}
                </button>
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => void closeTemplateEditor()}
                >
                  {tx("Fertig", "Done")}
                </button>
              </div>
            </>
          )}
        </ModalDialog>
      </div>
    );
  }

  // ==================== Overview Grid of All Types ====================
  return (
    <div className="main-inner">
      <div className="section-bar" style={{ marginBlockEnd: 0 }}>
        <div>
          <h1 style={{ margin: 0, fontSize: "1.6rem", letterSpacing: "-0.02em" }}>
            {tx("Typen / Traits", "Types / Traits")} ({types.length})
          </h1>
          <p style={{ margin: "0.2rem 0 0", color: "var(--text-muted)", fontSize: "0.86rem" }}>
            {viewMode === "erd"
              ? tx(
                  "Interaktives Entity-Relationship-Diagramm deines Metamodells — Typen verschieben & Relationen direkt per Pfeil verbinden.",
                  "Interactive Entity-Relationship Diagram of your metamodel — move types & connect relations visually.",
                )
              : tx(
                  "Verwalte hier deine Typen direkt samt Standard-Eigenschaften, Objektliste und Mehrfach-Löschen.",
                  "Manage your types along with default properties, object lists, and bulk actions.",
                )}
          </p>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: "0.45rem", flexWrap: "wrap" }}>
          <div className="segmented-toggle" role="tablist" aria-label={tx("Typen-Ansicht", "Types view")}>
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === "cards"}
              className={viewMode === "cards" ? "seg-btn seg-btn-active" : "seg-btn"}
              onClick={() => setViewMode("cards")}
            >
              <LayoutGrid size={14} />
              <span>{tx("Karten", "Cards")}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === "erd"}
              className={viewMode === "erd" ? "seg-btn seg-btn-active" : "seg-btn"}
              onClick={() => setViewMode("erd")}
            >
              <GitFork size={14} />
              <span>{tx("ERD-Schema", "ERD Schema")}</span>
            </button>
          </div>
          <button type="button" className="btn btn-primary" onClick={onCreateType}>
            <Plus size={15} />
            {tx("Neuer Typ", "New type")}
          </button>
        </div>
      </div>

      {viewMode === "erd" ? (
        <SchemaErdView
          types={types}
          entities={entities}
          predicates={predicates}
          workspaceModel={workspaceModel}
          onCreateType={onCreateType}
          onEditType={openEditType}
          onOpenTypeList={openTypeObjectList}
          onCreateRelation={(sourceTypeId, targetTypeId) => {
            setEditingPred(null);
            setPredDefaultTypeId(sourceTypeId ?? "");
            setPredTargetTypeId(targetTypeId ?? "");
            setPredInitialValueType("entity_ref");
            setPredDialogOpen(true);
          }}
          onEditRelation={(pred) => {
            setEditingPred(pred);
            setPredDefaultTypeId("");
            setPredTargetTypeId("");
            setPredInitialValueType(undefined);
            setPredDialogOpen(true);
          }}
        />
      ) : (
        <>

        {types.length > 6 && (
          <div className="search-input-wrap" style={{ maxInlineSize: "380px" }}>
            <Search size={15} className="search-input-icon" />
            <input
              className="input search-input"
              value={typeFilterQuery}
              spellCheck={false}
              onChange={(e) => setTypeFilterQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape" && typeFilterQuery) {
                  e.preventDefault();
                  setTypeFilterQuery("");
                }
              }}
              placeholder={tx(`Typen durchsuchen (${types.length})…`, `Search types (${types.length})…`)}
              aria-label={tx("Typen durchsuchen", "Search types")}
            />
            {typeFilterQuery && (
              <button
                type="button"
                className="search-clear-btn"
                aria-label={tx("Typ-Filter leeren", "Clear type filter")}
                onClick={() => setTypeFilterQuery("")}
              >
                <X size={14} />
              </button>
            )}
          </div>
        )}

        {types.length === 0 ? (
          <div className="empty-state">
            {tx(
              "Noch keine Typen angelegt — klicke auf „Neuer Typ“, um zu starten.",
              'No types created yet — click "New type" to get started.',
            )}
          </div>
        ) : visibleTypes.length === 0 ? (
          <div className="empty-state">
            {tx(`Kein Typ passt zu „${typeFilterQuery.trim()}“.`, `No type matches "${typeFilterQuery.trim()}".`)}
          </div>
      ) : (
        <div className="types-grid">
          {visibleTypes.map((t) => {
            const predTypeIds = (p: PredicateDef) =>
              p.defaultForTypeIds && p.defaultForTypeIds.length > 0
                ? p.defaultForTypeIds
                : p.defaultForTypeId
                  ? [p.defaultForTypeId]
                  : [];
            const typePredicates = predicates.filter((p) => predTypeIds(p).includes(t.id));
            const assignablePreds = predicates.filter((p) => !predTypeIds(p).includes(t.id));
            const typeEntities = entities.filter((e) => e.types.some((et) => et.id === t.id));
            const previewEntities = typeEntities.slice(0, CARD_PREVIEW_LIMIT);
            const hiddenCount = Math.max(0, typeEntities.length - previewEntities.length);
            const isHighlighted = highlightedTypeId === t.id;
            const isAssigning = assigningTypeId === t.id;

            return (
              <article
                key={t.id}
                className="prop-card type-card"
                data-highlighted={isHighlighted ? "true" : "false"}
              >
                <div className="prop-card-head">
                  <button
                    type="button"
                    className="type-card-title-btn"
                    onClick={() => openTypeObjectList(t.id)}
                    title={tx(
                      `Objektliste für „${t.title}“ öffnen (${typeEntities.length})`,
                      `Open object list for "${t.title}" (${typeEntities.length})`,
                    )}
                  >
                    <span style={{ fontSize: "1.25rem" }}>{t.icon}</span>
                    <span>{t.title}</span>
                  </button>
                  <div style={{ display: "flex", alignItems: "center", gap: "0.25rem" }}>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => onNewObjectForType(t.id)}
                      title={tx(`Neues Objekt vom Typ „${t.title}“ anlegen`, `Create new "${t.title}" object`)}
                    >
                      <Plus size={13} />
                      {tx("Objekt", "Object")}
                    </button>
                    <button
                      type="button"
                      className="icon-btn"
                      title={tx("Dokument-Vorlage für diesen Typ bearbeiten", "Edit document template for this type")}
                      aria-label={tx("Vorlage bearbeiten", "Edit template")}
                      onClick={() => openTemplateEditor(t)}
                    >
                      <FileText size={14} />
                    </button>
                    <button
                      type="button"
                      className="icon-btn"
                      title={tx("Typ bearbeiten", "Edit type")}
                      aria-label={tx("Typ bearbeiten", "Edit type")}
                      onClick={() => openEditType(t)}
                    >
                      <Pencil size={14} />
                    </button>
                    <button
                      type="button"
                      className="icon-btn"
                      title={tx("Typ archivieren", "Archive type")}
                      aria-label={tx("Typ archivieren", "Archive type")}
                      onClick={() => onArchiveType(t.id, true)}
                    >
                      <Archive size={14} />
                    </button>
                    <button
                      type="button"
                      className="icon-btn btn-danger"
                      title={tx("Typ löschen", "Delete type")}
                      aria-label={tx("Typ löschen", "Delete type")}
                      onClick={() => {
                        setDeleteTypeWithEntities(false);
                        setDeleteTarget(t);
                      }}
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                </div>

                {renderTypeRoleBadges(t.id)}

                {/* Standard-Eigenschaften direkt hier verwalten */}
                <div className="type-card-section">
                  <div className="type-card-label">
                    <span>{tx("Eigenschaften", "Properties")} ({typePredicates.length})</span>
                    <div style={{ display: "flex", alignItems: "center", gap: "0.55rem" }}>
                      {assignablePreds.length > 0 && (
                        <button
                          type="button"
                          className="link-inline-btn"
                          onClick={() => setAssigningTypeId(isAssigning ? null : t.id)}
                          title={tx("Bestehende Eigenschaft diesem Typ zuweisen", "Assign existing property to this type")}
                        >
                          <Link2 size={12} /> {tx("Zuweisen", "Assign")}
                        </button>
                      )}
                      <button
                        type="button"
                        className="link-inline-btn"
                        onClick={() => {
                          setEditingPred(null);
                          setPredDefaultTypeId(t.id);
                          setPredDialogOpen(true);
                        }}
                        title={tx(`Neue Eigenschaft direkt für „${t.title}“ anlegen`, `Create new property for "${t.title}"`)}
                      >
                        <Plus size={12} /> {tx("Neue Eigenschaft", "New property")}
                      </button>
                    </div>
                  </div>

                  {isAssigning && (
                    <div className="type-assign-row">
                      <select
                        className="select"
                        defaultValue=""
                        aria-label={tx(
                          `Bestehende Eigenschaft für ${t.title} zuweisen`,
                          `Assign existing property to ${t.title}`,
                        )}
                        onChange={async (e) => {
                          const predId = e.target.value;
                          if (!predId) return;
                          const pred = predicates.find((p) => p.id === predId);
                          if (!pred) return;
                          setAssigningTypeId(null);
                          await assignPredicateToTypeWithDeps(pred, t.id);
                        }}
                      >
                        <option value="">
                          {tx("Bestehende Eigenschaft hinzufügen…", "Add existing property…")}
                        </option>
                        {assignablePreds.map((p) => {
                          const curTypes = types.filter((x) => predTypeIds(p).includes(x.id));
                          return (
                            <option key={p.id} value={p.id}>
                              {p.icon} {p.title}
                              {p.formula?.trim() ? " (ƒx)" : ""}
                              {curTypes.length > 0
                                ? ` (${tx("auch bei", "also on")}: ${curTypes.map((c) => c.title).join(", ")})`
                                : ""}
                            </option>
                          );
                        })}
                      </select>
                      <button
                        type="button"
                        className="icon-btn"
                        onClick={() => setAssigningTypeId(null)}
                        aria-label={tx("Schließen", "Close")}
                      >
                        <X size={14} />
                      </button>
                    </div>
                  )}

                  {depNotice && depNotice.typeId === t.id && !editingType && (
                    <div className="formula-dep-notice" data-kind={depNotice.kind}>
                      <div className="formula-dep-notice-row">
                        <span>{depNotice.message}</span>
                        <button
                          type="button"
                          className="icon-btn"
                          onClick={() => setDepNotice(null)}
                          aria-label={tx("Hinweis schließen", "Dismiss notice")}
                        >
                          <X size={13} />
                        </button>
                      </div>
                      {depNotice.choicePreds && depNotice.choicePreds.length > 0 && (
                        <div className="formula-dep-actions" style={{ marginBlockStart: "0.35rem" }}>
                          {depNotice.choicePreds.map((cand) => (
                            <button
                              key={cand.id}
                              type="button"
                              className="btn btn-sm"
                              onClick={async () => {
                                await assignPredicateToTypeWithDeps(cand, t.id);
                                setDepNotice(null);
                              }}
                            >
                              + {cand.icon} {cand.title}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  )}

                  {typePredicates.length === 0 ? (
                    <span style={{ fontSize: "0.78rem", color: "var(--text-faint)" }}>
                      {tx(
                        "Noch keine Eigenschaften — klicke oben auf „+ Neue Eigenschaft“.",
                        'No properties yet — click "+ New property" above.',
                      )}
                    </span>
                  ) : (
                    <div className="type-pills">
                      {typePredicates.map((p) => (
                        <span key={p.id} className="pill-editable">
                          <button
                            type="button"
                            className="pill-editable-main"
                            onClick={() => {
                              setEditingPred(p);
                              setPredDefaultTypeId(t.id);
                              setPredDialogOpen(true);
                            }}
                            title={tx(`Eigenschaft „${p.title}“ bearbeiten`, `Edit property "${p.title}"`)}
                          >
                            <span>{p.icon}</span>
                            <span>{p.title}</span>
                            {p.formula?.trim() && (
                              <span
                                className="prop-table-formula-badge"
                                title={tx(`Formel: ${p.formula}`, `Formula: ${p.formula}`)}
                              >
                                ƒx
                              </span>
                            )}
                            {p.unit && <span style={{ color: "var(--text-faint)" }}>({p.unit})</span>}
                          </button>
                          <button
                            type="button"
                            className="pill-editable-remove"
                            onClick={() => {
                              unlinkPredicateFromType(p, t.id);
                            }}
                            title={tx(
                              `„${p.title}“ von ${t.title} lösen (Werte & andere Typen bleiben erhalten)`,
                              `Unlink "${p.title}" from ${t.title} (values & other types remain intact)`,
                            )}
                            aria-label={tx(`${p.title} entfernen`, `Remove ${p.title}`)}
                          >
                            <X size={11} />
                          </button>
                        </span>
                      ))}
                    </div>
                  )}
                </div>

                {/* Zugeordnete Objekte (kompakte Vorschau + Button zur Voll-Liste) */}
                <div className="type-card-section">
                  <div className="type-card-label">
                    <span>{tx("Objekte mit diesem Typ", "Objects with this type")} ({typeEntities.length})</span>
                    {typeEntities.length > 0 && (
                      <button
                        type="button"
                        className="link-inline-btn"
                        onClick={() => openTypeObjectList(t.id)}
                        title={tx("Alle Objekte als Liste mit Mehrfachauswahl & Löschen öffnen", "Open all objects as a list with multi-select & bulk actions")}
                      >
                        <List size={12} /> {tx("Liste & Mehrfachauswahl", "List & multi-select")}
                      </button>
                    )}
                  </div>
                  {typeEntities.length === 0 ? (
                    <span style={{ fontSize: "0.78rem", color: "var(--text-faint)" }}>
                      {tx("Noch keine Objekte zugeordnet.", "No objects assigned yet.")}
                    </span>
                  ) : (
                    <div className="type-pills">
                      {previewEntities.map((ent) => (
                        <button
                          key={ent.id}
                          type="button"
                          className="pill pill-toggle"
                          onClick={() => onSelectEntity(ent.id)}
                        >
                          <span>{ent.icon}</span>
                          <span>{ent.title}</span>
                        </button>
                      ))}
                      {hiddenCount > 0 && (
                        <button
                          type="button"
                          className="pill pill-active"
                          onClick={() => openTypeObjectList(t.id)}
                        >
                          {tx(`+${hiddenCount} weitere in Liste…`, `+${hiddenCount} more in list…`)}
                        </button>
                      )}
                    </div>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}

      {archivedTypes.length > 0 && (
        <section>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => setShowArchived((s) => !s)}
          >
            <Archive size={14} />
            {tx(`Archivierte Typen (${archivedTypes.length})`, `Archived types (${archivedTypes.length})`)}
          </button>

          {showArchived && (
            <div className="types-grid" style={{ marginBlockStart: "0.75rem" }}>
              {archivedTypes.map((t) => (
                <article key={t.id} className="prop-card" style={{ opacity: 0.78 }}>
                  <div className="prop-card-head">
                    <div style={{ display: "flex", alignItems: "center", gap: "0.45rem", fontWeight: 650 }}>
                      <span>{t.icon}</span>
                      <span>{t.title}</span>
                    </div>
                    <div style={{ display: "flex", alignItems: "center", gap: "0.25rem" }}>
                      <button
                        type="button"
                        className="icon-btn"
                        title={tx("Wiederherstellen", "Restore")}
                        aria-label={tx("Wiederherstellen", "Restore")}
                        onClick={() => onArchiveType(t.id, false)}
                      >
                        <ArchiveRestore size={14} />
                      </button>
                      <button
                        type="button"
                        className="icon-btn btn-danger"
                        title={tx("Endgültig löschen", "Delete permanently")}
                        aria-label={tx("Endgültig löschen", "Delete permanently")}
                        onClick={() => {
                          setDeleteTypeWithEntities(false);
                          setDeleteTarget(t);
                        }}
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                  </div>
                </article>
              ))}
            </div>
          )}
        </section>
      )}

      {/* Create / Edit Predicate directly from Type Card or ERD */}
        </>
      )}

      <PredicateDialog
        open={predDialogOpen}
        editing={editingPred}
        types={types}
        allPredicates={predicates}
        initialDefaultTypeId={predDefaultTypeId}
        initialTargetTypeId={predTargetTypeId}
        initialValueType={predInitialValueType}
        onClose={() => {
          setPredDialogOpen(false);
          setEditingPred(null);
          setPredTargetTypeId("");
          setPredInitialValueType(undefined);
        }}
        onCreate={onCreatePredicate}
        onUpdate={onUpdatePredicate}
        onDelete={onDeletePredicate}
      />

      {/* Edit Type Modal */}
      {renderEditTypeModal()}

      {/* Delete Type Confirmation */}
      <ModalDialog
        open={Boolean(deleteTarget)}
        onClose={() => {
          if (!deletingTypeBusy) setDeleteTarget(null);
        }}
        title={tx("Typ endgültig löschen?", "Permanently delete type?")}
      >
        {deleteTarget && (
          <>
            <div className="dialog-body">
              <p style={{ margin: 0, fontSize: "0.88rem" }}>
                {tx("Möchtest du den Typ", "Permanently delete the type")}{" "}
                <strong>
                  {deleteTarget.icon} {deleteTarget.title}
                </strong>{" "}
                {tx("endgültig löschen?", "?")}
              </p>
              {deleteTargetEntities.length > 0 ? (
                <label className="type-delete-opt">
                  <input
                    type="checkbox"
                    checked={deleteTypeWithEntities}
                    onChange={(e) => setDeleteTypeWithEntities(e.target.checked)}
                  />
                  <span>
                    {tx("Auch alle", "Also permanently delete all")}{" "}
                    <strong>
                      {tx(
                        `${deleteTargetEntities.length} zugeordneten Objekte`,
                        `${deleteTargetEntities.length} assigned objects`,
                      )}
                    </strong>{" "}
                    {tx("unwiderruflich mitlöschen", "")}{" "}
                    <span style={{ color: "var(--text-muted)" }}>
                      {tx(
                        "(sonst bleiben die Objekte erhalten und verlieren nur diesen Typ)",
                        "(otherwise objects are kept and only lose this type)",
                      )}
                    </span>
                  </span>
                </label>
              ) : (
                <p style={{ margin: 0, fontSize: "0.82rem", color: "var(--text-muted)" }}>
                  {tx(
                    "Diesem Typ sind aktuell keine Objekte zugeordnet.",
                    "No objects are currently assigned to this type.",
                  )}
                </p>
              )}
            </div>
            <div className="dialog-footer">
              <button
                type="button"
                className="btn"
                disabled={deletingTypeBusy}
                onClick={() => setDeleteTarget(null)}
              >
                {tx("Abbrechen", "Cancel")}
              </button>
              <button
                type="button"
                className="btn btn-danger-solid"
                disabled={deletingTypeBusy}
                onClick={async () => {
                  const id = deleteTarget.id;
                  const idsToDelete = deleteTypeWithEntities
                    ? deleteTargetEntities.map((e) => e.id)
                    : [];
                  setDeletingTypeBusy(true);
                  try {
                    await onDeleteType(id, { deleteEntityIds: idsToDelete });
                    setDeleteTarget(null);
                    setDeleteTypeWithEntities(false);
                  } finally {
                    setDeletingTypeBusy(false);
                  }
                }}
              >
                <Trash2 size={14} />
                {deletingTypeBusy
                  ? tx("Lösche…", "Deleting…")
                  : deleteTypeWithEntities && deleteTargetEntities.length > 0
                    ? tx(
                        `Typ + ${deleteTargetEntities.length} Objekte löschen`,
                        `Delete type + ${deleteTargetEntities.length} objects`,
                      )
                    : tx("Nur Typ löschen", "Delete type only")}
              </button>
            </div>
          </>
        )}
      </ModalDialog>

      <ModalDialog
        open={Boolean(templateType)}
        onClose={() => void closeTemplateEditor()}
        title={
          templateType
            ? tx(
                `Vorlage für ${templateType.icon} ${templateType.title}`,
                `Template for ${templateType.icon} ${templateType.title}`,
              )
            : tx("Typ-Vorlage", "Type template")
        }
        className="type-template-dialog"
      >
        {templateType && (
          <>
            <div className="dialog-body type-template-body">
              <p className="type-template-hint">
                {tx(
                  "Diese Vorlage wird automatisch vorausgefüllt, wenn ein neues Objekt mit diesem Typ erstellt wird (inkl. Tabellen, Toggles, Callouts & Checklisten).",
                  "This template is automatically pre-filled whenever a new object of this type is created (including tables, toggles, callouts & checklists).",
                )}
              </p>
              {templateError && (
                <div className="sync-banner" data-kind="err">
                  <span>{templateError}</span>
                </div>
              )}
              {templateLoading || !templateDoc ? (
                <div className="empty-state">{tx("Lade Vorlage…", "Loading template…")}</div>
              ) : (
                <RichEditor
                  entityId={`template-${templateType.id}`}
                  initialDoc={templateDoc}
                  allEntities={entities}
                  onSaveDoc={handleSaveTemplateDoc}
                  flushSaveRef={templateFlushRef}
                  className="type-template-editor"
                />
              )}
            </div>
            <div className="dialog-footer">
              <button
                type="button"
                className="btn btn-danger"
                onClick={() => void handleClearTemplate()}
              >
                <Trash2 size={14} />
                {tx("Vorlage leeren", "Clear template")}
              </button>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => void closeTemplateEditor()}
              >
                {tx("Fertig", "Done")}
              </button>
            </div>
          </>
        )}
      </ModalDialog>
    </div>
  );
}
