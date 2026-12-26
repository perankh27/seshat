import { useEffect, useMemo, useRef, useState, type FormEvent, type MouseEvent } from "react";
import {
  Archive,
  ArchiveRestore,
  ArrowLeft,
  CheckSquare,
  Link2,
  List,
  Pencil,
  Plus,
  Search,
  Trash2,
  Unlink2,
  X,
} from "lucide-react";
import { useI18n } from "../i18n";
import type {
  CreatePredicateInput,
  EntityListItem,
  EntityRefBadge,
  PredicateDef,
  UpdatePredicateInput,
} from "../types";
import { formatDateTime } from "../utils/format";
import { EmojiPicker } from "./EmojiPicker";
import { ModalDialog } from "./ModalDialog";
import { PredicateDialog } from "./PredicateDialog";

interface TypesViewProps {
  types: EntityRefBadge[];
  archivedTypes: EntityRefBadge[];
  entities: EntityListItem[];
  predicates: PredicateDef[];
  highlightedTypeId?: string | null;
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
const LIST_PAGE_STEP = 100;

type SortMode = "updated" | "title" | "facts";

export function TypesView({
  types,
  archivedTypes,
  entities,
  predicates,
  highlightedTypeId,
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
  const [titleDraft, setTitleDraft] = useState("");
  const [iconDraft, setIconDraft] = useState("🏷️");
  const [colorDraft, setColorDraft] = useState("#2563eb");
  const [saving, setSaving] = useState(false);
  const [showArchived, setShowArchived] = useState(false);
  const [typeFilterQuery, setTypeFilterQuery] = useState("");
  const [deleteTarget, setDeleteTarget] = useState<EntityRefBadge | null>(null);
  const [deleteTypeWithEntities, setDeleteTypeWithEntities] = useState(false);
  const [deletingTypeBusy, setDeletingTypeBusy] = useState(false);

  // Drill-down: Type Objects List View with multi-select & bulk delete
  const [activeListTypeId, setActiveListTypeId] = useState<string | null>(null);
  const [listQuery, setListQuery] = useState("");
  const [listSort, setListSort] = useState<SortMode>("updated");
  const [listVisibleCount, setListVisibleCount] = useState(LIST_PAGE_STEP);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const lastClickedIdxRef = useRef<number | null>(null);
  const [bulkDeleteConfirm, setBulkDeleteConfirm] = useState<{
    ids: string[];
    titles: string[];
  } | null>(null);
  const [bulkBusy, setBulkBusy] = useState<{ label: string; done: number; total: number } | null>(
    null,
  );

  // Direct Predicate management from any Type card
  const [predDialogOpen, setPredDialogOpen] = useState(false);
  const [editingPred, setEditingPred] = useState<PredicateDef | null>(null);
  const [predDefaultTypeId, setPredDefaultTypeId] = useState<string>("");
  const [assigningTypeId, setAssigningTypeId] = useState<string | null>(null);

  const activeListType = useMemo(
    () =>
      activeListTypeId
        ? types.find((t) => t.id === activeListTypeId) ??
          archivedTypes.find((t) => t.id === activeListTypeId) ??
          null
        : null,
    [activeListTypeId, types, archivedTypes],
  );

  // Reset drill-down if the inspected type was deleted
  useEffect(() => {
    if (activeListTypeId && !activeListType) {
      setActiveListTypeId(null);
      setSelectedIds(new Set());
    }
  }, [activeListTypeId, activeListType]);

  const openTypeObjectList = (typeId: string) => {
    setActiveListTypeId(typeId);
    setListQuery("");
    setListVisibleCount(LIST_PAGE_STEP);
    setSelectedIds(new Set());
    lastClickedIdxRef.current = null;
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

  const listFilteredEntities = useMemo(() => {
    const q = listQuery.trim().toLowerCase();
    const filtered = q
      ? listAllEntities.filter((e) => e.title.toLowerCase().includes(q))
      : listAllEntities.slice();
    filtered.sort((a, b) => {
      if (listSort === "title") return a.title.localeCompare(b.title, "de");
      if (listSort === "facts") {
        if (b.factCount !== a.factCount) return b.factCount - a.factCount;
        return a.title.localeCompare(b.title, "de");
      }
      return b.updatedAt.localeCompare(a.updatedAt);
    });
    return filtered;
  }, [listAllEntities, listQuery, listSort]);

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

  const openEditType = (t: EntityRefBadge) => {
    setEditingType(t);
    setTitleDraft(t.title);
    setIconDraft(t.icon);
    setColorDraft(t.color ?? "#2563eb");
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
      setEditingType(null);
    } finally {
      setSaving(false);
    }
  };

  const handleToggleRowSelect = (idx: number, id: string, e: MouseEvent) => {
    e.stopPropagation();
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (e.shiftKey && lastClickedIdxRef.current !== null) {
        const start = Math.min(lastClickedIdxRef.current, idx);
        const end = Math.max(lastClickedIdxRef.current, idx);
        const shouldSelect = !prev.has(id);
        for (let i = start; i <= end; i += 1) {
          const item = listFilteredEntities[i];
          if (!item) continue;
          if (shouldSelect) next.add(item.id);
          else next.delete(item.id);
        }
      } else {
        if (next.has(id)) next.delete(id);
        else next.add(id);
      }
      return next;
    });
    lastClickedIdxRef.current = idx;
  };

  const filteredSelectedCount = useMemo(
    () => listFilteredEntities.filter((e) => selectedIds.has(e.id)).length,
    [listFilteredEntities, selectedIds],
  );
  const allFilteredSelected =
    listFilteredEntities.length > 0 && filteredSelectedCount === listFilteredEntities.length;

  const handleToggleSelectAllFiltered = () => {
    if (allFilteredSelected) {
      const filteredSet = new Set(listFilteredEntities.map((e) => e.id));
      setSelectedIds((prev) => {
        const next = new Set<string>();
        for (const id of prev) {
          if (!filteredSet.has(id)) next.add(id);
        }
        return next;
      });
    } else {
      setSelectedIds((prev) => {
        const next = new Set(prev);
        for (const e of listFilteredEntities) next.add(e.id);
        return next;
      });
    }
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

  // ==================== Drill-Down: Type Objects List View ====================
  if (activeListType) {
    const displayedRows = listFilteredEntities.slice(0, listVisibleCount);
    const remainingRows = Math.max(0, listFilteredEntities.length - displayedRows.length);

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

        {/* Filter & Sort Controls */}
        <div className="type-list-controls">
          <div className="search-input-wrap" style={{ flex: "1 1 240px", maxInlineSize: "380px" }}>
            <Search size={15} className="search-input-icon" />
            <input
              className="input search-input"
              value={listQuery}
              spellCheck={false}
              onChange={(e) => {
                setListQuery(e.target.value);
                setListVisibleCount(LIST_PAGE_STEP);
              }}
              placeholder={tx(`Objekte in „${activeListType.title}“ filtern…`, `Filter objects in "${activeListType.title}"…`)}
              aria-label={tx("Objekte filtern", "Filter objects")}
            />
            {listQuery && (
              <button
                type="button"
                className="search-clear-btn"
                aria-label={tx("Filter leeren", "Clear filter")}
                onClick={() => setListQuery("")}
              >
                <X size={14} />
              </button>
            )}
          </div>

          <select
            className="select type-list-sort"
            value={listSort}
            onChange={(e) => setListSort(e.target.value as SortMode)}
            aria-label={tx("Sortierung", "Sort order")}
          >
            <option value="updated">{tx("Zuletzt geändert", "Recently modified")}</option>
            <option value="title">{tx("Name (A–Z)", "Name (A–Z)")}</option>
            <option value="facts">{tx("Meiste Facts", "Most facts")}</option>
          </select>

          {listFilteredEntities.length > 0 && (
            <button
              type="button"
              className="btn btn-sm"
              disabled={Boolean(bulkBusy)}
              onClick={handleToggleSelectAllFiltered}
            >
              <CheckSquare size={14} />
              {allFilteredSelected
                ? tx("Auswahl aufheben", "Deselect all")
                : listQuery.trim()
                  ? tx(`Alle Treffer auswählen (${listFilteredEntities.length})`, `Select all matches (${listFilteredEntities.length})`)
                  : tx(`Alle auswählen (${listFilteredEntities.length})`, `Select all (${listFilteredEntities.length})`)}
            </button>
          )}

          {listAllEntities.length > 0 && selectedIds.size === 0 && (
            <button
              type="button"
              className="btn btn-sm btn-danger"
              disabled={Boolean(bulkBusy)}
              onClick={() => requestBulkDelete(listFilteredEntities.map((e) => e.id))}
              title={
                listQuery.trim()
                  ? tx("Alle gefilterten Objekte löschen", "Delete all filtered objects")
                  : tx("Alle Objekte dieses Typs löschen", "Delete all objects of this type")
              }
            >
              <Trash2 size={13} />
              {listQuery.trim()
                ? tx(`Alle Treffer löschen (${listFilteredEntities.length})`, `Delete matches (${listFilteredEntities.length})`)
                : tx(`Alle löschen (${listAllEntities.length})`, `Delete all (${listAllEntities.length})`)}
            </button>
          )}
        </div>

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
                  {selectedIds.size === 1 ? tx("Objekt ausgewählt", "object selected") : tx("Objekte ausgewählt", "objects selected")}
                  <span className="type-bulk-hint"> {tx("(Umschalt+Klick für Bereich)", "(Shift+click for range)")}</span>
                </div>
                <div className="type-bulk-actions">
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={handleBulkRemoveType}
                    title={tx(`Typ „${activeListType.title}“ von den ausgewählten Objekten entfernen`, `Remove type "${activeListType.title}" from selected objects`)}
                  >
                    <Unlink2 size={13} />
                    {tx("Typ lösen", "Remove type")}
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={handleBulkArchive}
                  >
                    <Archive size={13} />
                    {tx("Archivieren", "Archive")}
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm btn-danger-solid"
                    onClick={() => requestBulkDelete(Array.from(selectedIds))}
                  >
                    <Trash2 size={13} />
                    {tx(`Löschen (${selectedIds.size})`, `Delete (${selectedIds.size})`)}
                  </button>
                  <button
                    type="button"
                    className="icon-btn"
                    title={tx("Auswahl aufheben", "Clear selection")}
                    aria-label={tx("Auswahl aufheben", "Clear selection")}
                    onClick={() => setSelectedIds(new Set())}
                  >
                    <X size={14} />
                  </button>
                </div>
              </>
            )}
          </div>
        )}

        {/* Objects Table */}
        {listAllEntities.length === 0 ? (
          <div className="empty-state">
            {tx("Keine Objekte mit dem Typ", "No objects with type")} <strong>{activeListType.icon} {activeListType.title}</strong> {tx("vorhanden.", "yet.")}
          </div>
        ) : listFilteredEntities.length === 0 ? (
          <div className="empty-state">
            {tx(`Keine Objekte passen zu „${listQuery.trim()}“.`, `No objects match "${listQuery.trim()}".`)}
          </div>
        ) : (
          <div className="type-obj-table-wrap">
            <table className="type-obj-table">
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
                    {tx("Objekt", "Object")}
                  </th>
                  <th scope="col" className="type-obj-col-types">
                    {tx("Weitere Typen", "Other types")}
                  </th>
                  <th scope="col" className="type-obj-col-facts">
                    Facts
                  </th>
                  <th scope="col" className="type-obj-col-updated">
                    {tx("Geändert", "Modified")}
                  </th>
                  <th scope="col" className="type-obj-col-actions">
                    <span className="sr-only">{tx("Aktionen", "Actions")}</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {displayedRows.map((ent, idx) => {
                  const checked = selectedIds.has(ent.id);
                  const otherTypes = ent.types.filter((t) => t.id !== activeListType.id);
                  return (
                    <tr
                      key={ent.id}
                      className="type-obj-row"
                      data-selected={checked}
                    >
                      <td
                        className="type-obj-col-check"
                        onClick={(e) => handleToggleRowSelect(idx, ent.id, e)}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => {}}
                          aria-label={tx(`„${ent.title}“ auswählen`, `Select "${ent.title}"`)}
                        />
                      </td>
                      <td className="type-obj-col-title">
                        <button
                          type="button"
                          className="type-obj-link"
                          onClick={() => onSelectEntity(ent.id)}
                        >
                          <span className="type-obj-icon">{ent.icon}</span>
                          <span className="type-obj-title-text">{ent.title}</span>
                        </button>
                      </td>
                      <td className="type-obj-col-types">
                        {otherTypes.length > 0 ? (
                          <div className="type-obj-other-types">
                            {otherTypes.map((ot) => (
                              <span key={ot.id} className="mode-badge">
                                {ot.icon} {ot.title}
                              </span>
                            ))}
                          </div>
                        ) : (
                          <span className="prop-table-meta">—</span>
                        )}
                      </td>
                      <td className="type-obj-col-facts">
                        <span className="prop-table-meta">{ent.factCount}</span>
                      </td>
                      <td className="type-obj-col-updated">
                        <span className="prop-table-meta">{formatDateTime(ent.updatedAt)}</span>
                      </td>
                      <td className="type-obj-col-actions">
                        <button
                          type="button"
                          className="icon-btn btn-danger"
                          disabled={Boolean(bulkBusy)}
                          title={tx(`„${ent.title}“ löschen`, `Delete "${ent.title}"`)}
                          aria-label={tx(`„${ent.title}“ löschen`, `Delete "${ent.title}"`)}
                          onClick={() => requestBulkDelete([ent.id])}
                        >
                          <Trash2 size={14} />
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>

            {remainingRows > 0 && (
              <div className="type-obj-more-bar">
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => setListVisibleCount((n) => n + LIST_PAGE_STEP)}
                >
                  {tx(
                    `+ ${Math.min(LIST_PAGE_STEP, remainingRows)} weitere anzeigen (${remainingRows} übrig)`,
                    `+ Show ${Math.min(LIST_PAGE_STEP, remainingRows)} more (${remainingRows} remaining)`,
                  )}
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => setListVisibleCount(listFilteredEntities.length)}
                >
                  {tx(`Alle ${listFilteredEntities.length} anzeigen`, `Show all ${listFilteredEntities.length}`)}
                </button>
              </div>
            )}
          </div>
        )}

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

        {/* Edit Type Modal */}
        <ModalDialog
          open={Boolean(editingType)}
          onClose={() => setEditingType(null)}
          title={editingType ? tx(`Typ „${editingType.title}“ bearbeiten`, `Edit type "${editingType.title}"`) : ""}
        >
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
        </ModalDialog>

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
              {tx(
                "Verwalte hier deine Typen direkt samt Standard-Eigenschaften, Objektliste und Mehrfach-Löschen.",
                "Manage your types along with default properties, object lists, and bulk actions.",
              )}
            </p>
          </div>
          <button type="button" className="btn btn-primary" onClick={onCreateType}>
            <Plus size={15} />
            {tx("Neuer Typ", "New type")}
          </button>
        </div>

        {types.length > 6 && (
          <div className="search-input-wrap" style={{ maxInlineSize: "380px" }}>
            <Search size={15} className="search-input-icon" />
            <input
              className="input search-input"
              value={typeFilterQuery}
              spellCheck={false}
              onChange={(e) => setTypeFilterQuery(e.target.value)}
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
                          const nextIds = Array.from(new Set([...predTypeIds(pred), t.id]));
                          setAssigningTypeId(null);
                          await onUpdatePredicate({ id: predId, defaultForTypeIds: nextIds });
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
                            {p.unit && <span style={{ color: "var(--text-faint)" }}>({p.unit})</span>}
                          </button>
                          <button
                            type="button"
                            className="pill-editable-remove"
                            onClick={() => {
                              const nextIds = predTypeIds(p).filter((id) => id !== t.id);
                              onUpdatePredicate({ id: p.id, defaultForTypeIds: nextIds });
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

      {/* Create / Edit Predicate directly from Type Card */}
      <PredicateDialog
        open={predDialogOpen}
        editing={editingPred}
        types={types}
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
      <ModalDialog
        open={Boolean(editingType)}
        onClose={() => setEditingType(null)}
        title={editingType ? tx(`Typ „${editingType.title}“ bearbeiten`, `Edit type "${editingType.title}"`) : ""}
      >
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
      </ModalDialog>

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
    </div>
  );
}
