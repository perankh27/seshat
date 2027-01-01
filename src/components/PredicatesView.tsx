import { useMemo, useState } from "react";
import {
  Archive,
  ArchiveRestore,
  ArrowDown,
  ArrowUp,
  LayoutGrid,
  List,
  Pencil,
  Plus,
  Search,
  Trash2,
  X,
} from "lucide-react";
import { useI18n } from "../i18n";
import type {
  CreatePredicateInput,
  EntityRefBadge,
  PredicateDef,
  UpdatePredicateInput,
} from "../types";
import { temporalModeLabel } from "../utils/format";
import { PredicateDialog } from "./PredicateDialog";
import { TypeFilterSelect } from "./TypeFilterSelect";

interface PredicatesViewProps {
  predicates: PredicateDef[];
  archivedPredicates: PredicateDef[];
  types: EntityRefBadge[];
  onCreatePredicate: (input: CreatePredicateInput) => Promise<void>;
  onUpdatePredicate: (input: UpdatePredicateInput) => Promise<void>;
  onDeletePredicate: (predicateId: string) => Promise<void>;
}

type CategoryFilter = "all" | "relations" | "formulas" | "timeseries" | "unassigned";
type SortCol = "title" | "valueType" | "mode";

const VIEW_MODE_KEY = "seshat_predicates_view_mode";

function loadViewMode(): "table" | "cards" {
  try {
    return localStorage.getItem(VIEW_MODE_KEY) === "cards" ? "cards" : "table";
  } catch {
    return "table";
  }
}

function getDefaultTypeIds(p: PredicateDef): string[] {
  if (p.defaultForTypeIds && p.defaultForTypeIds.length > 0) return p.defaultForTypeIds;
  return p.defaultForTypeId ? [p.defaultForTypeId] : [];
}

function getTargetTypeIds(p: PredicateDef): string[] {
  if (p.targetTypeIds && p.targetTypeIds.length > 0) return p.targetTypeIds;
  return p.targetTypeId ? [p.targetTypeId] : [];
}

function valueTypeLabel(vt: string, tx: (de: string, en: string) => string): string {
  switch (vt) {
    case "entity_ref":
      return tx("Relation", "Relation");
    case "number":
      return tx("Zahl", "Number");
    case "date":
      return tx("Datum", "Date");
    case "boolean":
      return tx("Ja/Nein", "Yes/No");
    case "text":
      return tx("Text", "Text");
    default:
      return vt;
  }
}

export function PredicatesView({
  predicates,
  archivedPredicates,
  types,
  onCreatePredicate,
  onUpdatePredicate,
  onDeletePredicate,
}: PredicatesViewProps) {
  const { tx } = useI18n();
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<PredicateDef | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const [viewMode, setViewMode] = useState<"table" | "cards">(loadViewMode);
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<CategoryFilter>("all");
  const [typeFilterId, setTypeFilterId] = useState("");
  const [sortCol, setSortCol] = useState<SortCol>("title");
  const [sortAsc, setSortAsc] = useState(true);
  const [togglingTabId, setTogglingTabId] = useState<string | null>(null);

  const typeMap = useMemo(() => {
    const m = new Map<string, EntityRefBadge>();
    for (const t of types) m.set(t.id, t);
    return m;
  }, [types]);

  const sortedTypes = useMemo(
    () => [...types].sort((a, b) => a.title.localeCompare(b.title, "de")),
    [types],
  );

  const counts = useMemo(() => {
    let relations = 0;
    let formulas = 0;
    let timeseries = 0;
    let unassigned = 0;
    for (const p of predicates) {
      if (p.valueType === "entity_ref") relations += 1;
      if (p.formula?.trim()) formulas += 1;
      if (p.temporalMode === "timeseries" || p.temporalMode === "cumulative") timeseries += 1;
      if (getDefaultTypeIds(p).length === 0) unassigned += 1;
    }
    return { all: predicates.length, relations, formulas, timeseries, unassigned };
  }, [predicates]);

  const filteredPredicates = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = predicates.filter((p) => {
      const defIds = getDefaultTypeIds(p);
      const tgtIds = getTargetTypeIds(p);

      if (category === "relations" && p.valueType !== "entity_ref") return false;
      if (category === "formulas" && !p.formula?.trim()) return false;
      if (
        category === "timeseries" &&
        p.temporalMode !== "timeseries" &&
        p.temporalMode !== "cumulative"
      ) {
        return false;
      }
      if (category === "unassigned" && defIds.length > 0) return false;

      if (typeFilterId && !defIds.includes(typeFilterId) && !tgtIds.includes(typeFilterId)) {
        return false;
      }

      if (!q) return true;
      if (p.title.toLowerCase().includes(q)) return true;
      if (p.slug.toLowerCase().includes(q)) return true;
      if (p.valueType.toLowerCase().includes(q)) return true;
      if (valueTypeLabel(p.valueType, tx).toLowerCase().includes(q)) return true;
      if (p.formula?.toLowerCase().includes(q)) return true;
      if (p.inverseLabel?.toLowerCase().includes(q)) return true;
      if (p.unit?.toLowerCase().includes(q)) return true;
      for (const id of [...defIds, ...tgtIds]) {
        if (typeMap.get(id)?.title.toLowerCase().includes(q)) return true;
      }
      return false;
    });

    const dir = sortAsc ? 1 : -1;
    return [...list].sort((a, b) => {
      if (sortCol === "valueType") {
        const cmp = a.valueType.localeCompare(b.valueType);
        if (cmp !== 0) return cmp * dir;
      } else if (sortCol === "mode") {
        const ma = a.formula?.trim() ? "formula" : a.temporalMode;
        const mb = b.formula?.trim() ? "formula" : b.temporalMode;
        const cmp = ma.localeCompare(mb);
        if (cmp !== 0) return cmp * dir;
      }
      return a.title.localeCompare(b.title, "de") * dir;
    });
  }, [predicates, query, category, typeFilterId, sortCol, sortAsc, typeMap, tx]);

  const handleSetViewMode = (next: "table" | "cards") => {
    setViewMode(next);
    try {
      localStorage.setItem(VIEW_MODE_KEY, next);
    } catch {
      // ignore
    }
  };

  const handleSort = (col: SortCol) => {
    if (sortCol === col) {
      setSortAsc((v) => !v);
    } else {
      setSortCol(col);
      setSortAsc(true);
    }
  };

  const handleToggleShowAsTab = async (p: PredicateDef) => {
    if (togglingTabId) return;
    setTogglingTabId(p.id);
    try {
      await onUpdatePredicate({ id: p.id, showAsTab: !p.showAsTab });
    } finally {
      setTogglingTabId(null);
    }
  };

  const openCreate = () => {
    setEditing(null);
    setOpen(true);
  };

  const openEdit = (p: PredicateDef) => {
    setEditing(p);
    setOpen(true);
  };

  const hasActiveFilter = Boolean(query.trim() || category !== "all" || typeFilterId);

  return (
    <div className="main-inner">
      <div className="section-bar" style={{ marginBlockEnd: 0 }}>
        <div>
          <h1 style={{ margin: 0, fontSize: "1.55rem", letterSpacing: "-0.02em" }}>
            {tx("Eigenschaften (Prädikate)", "Properties (Predicates)")}
          </h1>
          <p style={{ margin: "0.2rem 0 0", color: "var(--text-muted)", fontSize: "0.85rem" }}>
            {tx(
              "Jede Eigenschaft legt Datentyp, Zeitverhalten, Formel oder Objekt-Relation fest.",
              "Each property defines data type, temporal mode, formula, or object relation.",
            )}
          </p>
        </div>
        <button type="button" className="btn btn-primary" onClick={openCreate}>
          <Plus size={15} />
          {tx("Neue Eigenschaft", "New property")}
        </button>
      </div>

      {/* Search, Quick Category Filters, Type Dropdown & Table/Card Switch */}
      <div className="pred-filter-bar">
        <div className="pred-filter-top">
          <div className="pred-search-wrap">
            <Search size={14} className="pred-search-icon" />
            <input
              type="search"
              className="input pred-search-input"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape" && query) {
                  e.preventDefault();
                  setQuery("");
                }
              }}
              placeholder={tx(
                "Eigenschaft, .slug, Typ oder Formel suchen…",
                "Search property, .slug, type, or formula…",
              )}
              aria-label={tx("Eigenschaften durchsuchen", "Search properties")}
            />
            {query && (
              <button
                type="button"
                className="pred-search-clear"
                onClick={() => setQuery("")}
                aria-label={tx("Suche leeren", "Clear search")}
              >
                <X size={13} />
              </button>
            )}
          </div>

          <TypeFilterSelect
            types={sortedTypes}
            value={typeFilterId}
            onChange={(nextId) => setTypeFilterId(nextId)}
            allowAll
            allLabel={tx("Alle Typen", "All types")}
            compact
            className="pred-type-select"
            ariaLabel={tx("Nach Typ filtern", "Filter by type")}
          />

          <div className="prop-view-toggle" role="group" aria-label={tx("Ansicht wechseln", "Switch layout")}>
            <button
              type="button"
              className="prop-view-btn"
              data-active={viewMode === "table"}
              onClick={() => handleSetViewMode("table")}
              title={tx("Kompakte Tabellenansicht", "Compact table view")}
              aria-label={tx("Tabellenansicht", "Table view")}
            >
              <List size={14} />
            </button>
            <button
              type="button"
              className="prop-view-btn"
              data-active={viewMode === "cards"}
              onClick={() => handleSetViewMode("cards")}
              title={tx("Kartenansicht", "Card view")}
              aria-label={tx("Kartenansicht", "Card view")}
            >
              <LayoutGrid size={14} />
            </button>
          </div>
        </div>

        <div className="pred-filter-pills">
          {(
            [
              ["all", tx("Alle", "All"), counts.all],
              ["relations", tx("Relationen", "Relations"), counts.relations],
              ["formulas", tx("Formeln (ƒx)", "Formulas (ƒx)"), counts.formulas],
              ["timeseries", tx("Zeitreihen", "Time series"), counts.timeseries],
              ["unassigned", tx("Ohne Typ", "Unassigned"), counts.unassigned],
            ] as Array<[CategoryFilter, string, number]>
          ).map(([id, label, count]) => (
            <button
              key={id}
              type="button"
              className={category === id ? "pill pill-active" : "pill pill-toggle"}
              onClick={() => setCategory(id)}
            >
              <span>{label}</span>
              <span className="pill-type-count">{count}</span>
            </button>
          ))}

          <span className="pred-filter-count">
            {hasActiveFilter
              ? tx(
                  `${filteredPredicates.length} von ${predicates.length} angezeigt`,
                  `Showing ${filteredPredicates.length} of ${predicates.length}`,
                )
              : tx(`${predicates.length} aktiv`, `${predicates.length} active`)}
          </span>

          {hasActiveFilter && (
            <button
              type="button"
              className="link-btn"
              style={{ fontSize: "0.78rem" }}
              onClick={() => {
                setQuery("");
                setCategory("all");
                setTypeFilterId("");
              }}
            >
              {tx("Filter zurücksetzen", "Reset filters")}
            </button>
          )}
        </div>
      </div>

      {filteredPredicates.length === 0 ? (
        <div className="empty-state">
          {tx(
            "Keine Eigenschaften passen zum aktuellen Filter.",
            "No properties match the current filter.",
          )}
        </div>
      ) : viewMode === "table" ? (
        <div className="pred-list-table-wrap">
          <table className="pred-list-table">
            <thead>
              <tr>
                <th>
                  <button type="button" className="pred-sort-btn" onClick={() => handleSort("title")}>
                    <span>{tx("Eigenschaft", "Property")}</span>
                    {sortCol === "title" && (sortAsc ? <ArrowUp size={12} /> : <ArrowDown size={12} />)}
                  </button>
                </th>
                <th>
                  <button type="button" className="pred-sort-btn" onClick={() => handleSort("valueType")}>
                    <span>{tx("Datentyp", "Data type")}</span>
                    {sortCol === "valueType" && (sortAsc ? <ArrowUp size={12} /> : <ArrowDown size={12} />)}
                  </button>
                </th>
                <th>
                  <button type="button" className="pred-sort-btn" onClick={() => handleSort("mode")}>
                    <span>{tx("Modus", "Mode")}</span>
                    {sortCol === "mode" && (sortAsc ? <ArrowUp size={12} /> : <ArrowDown size={12} />)}
                  </button>
                </th>
                <th>{tx("Standard für Typen", "Default for types")}</th>
                <th>{tx("Details / Relation", "Details / Relation")}</th>
                <th className="pred-col-actions">{tx("Aktionen", "Actions")}</th>
              </tr>
            </thead>
            <tbody>
              {filteredPredicates.map((p) => {
                const defTypes = getDefaultTypeIds(p)
                  .map((id) => typeMap.get(id))
                  .filter((t): t is EntityRefBadge => Boolean(t));
                const targetTypes = getTargetTypeIds(p)
                  .map((id) => typeMap.get(id))
                  .filter((t): t is EntityRefBadge => Boolean(t));
                const isRel = p.valueType === "entity_ref";

                return (
                  <tr
                    key={p.id}
                    className="pred-list-row"
                    onClick={() => openEdit(p)}
                    title={tx("Klicken zum Bearbeiten", "Click to edit")}
                  >
                    <td className="pred-cell-name">
                      <span className="pred-cell-icon">{p.icon}</span>
                      <div className="pred-cell-title-wrap">
                        <span className="pred-cell-title">{p.title}</span>
                        <span className="pred-cell-slug">.{p.slug}</span>
                      </div>
                    </td>
                    <td className="pred-cell-vtype">
                      <span className="pill pred-pill-compact">
                        {valueTypeLabel(p.valueType, tx)}
                        {isRel ? (p.cardinality === "many" ? " 1:N" : " 1:1") : ""}
                      </span>
                    </td>
                    <td className="pred-cell-mode">
                      {p.formula?.trim() ? (
                        <span
                          className="mode-badge mode-badge-formula"
                          title={tx(`Formel: ${p.formula}`, `Formula: ${p.formula}`)}
                        >
                          ƒx
                        </span>
                      ) : (
                        <span className="mode-badge">{temporalModeLabel(p.temporalMode)}</span>
                      )}
                    </td>
                    <td className="pred-cell-types">
                      {defTypes.length === 0 ? (
                        <span className="pred-cell-empty">—</span>
                      ) : (
                        <div className="pred-cell-chips">
                          {defTypes.map((dt) => (
                            <span key={dt.id} className="pill pred-pill-compact">
                              {dt.icon} {dt.title}
                            </span>
                          ))}
                        </div>
                      )}
                    </td>
                    <td className="pred-cell-details">
                      <div className="pred-cell-chips">
                        {p.formula?.trim() && (
                          <span className="pill pred-pill-compact pill-formula" title={p.formula}>
                            ƒx {p.formula}
                          </span>
                        )}
                        {p.unit && (
                          <span className="pill pred-pill-compact">{p.unit}</span>
                        )}
                        {isRel &&
                          targetTypes.map((tt) => (
                            <span key={tt.id} className="pill pred-pill-compact">
                              → {tt.icon} {tt.title}
                            </span>
                          ))}
                        {isRel && p.inverseLabel?.trim() && (
                          <span className="pill pred-pill-compact" title={tx("Rück-Bezeichnung", "Inverse label")}>
                            ← {p.inverseLabel.trim()}
                          </span>
                        )}
                        {!p.formula?.trim() && (
                          <button
                            type="button"
                            className={p.showAsTab ? "pill pred-pill-compact pill-active" : "pill pred-pill-compact pill-toggle"}
                            disabled={togglingTabId === p.id}
                            onClick={(e) => {
                              e.stopPropagation();
                              handleToggleShowAsTab(p).catch(() => {});
                            }}
                            title={
                              p.showAsTab
                                ? tx("Als Tab am Objekt aktiv — klicken zum Deaktivieren", "Shown as object tab — click to disable")
                                : tx("Klicken, um diese Eigenschaft / Relation als eigenen Tab am Objekt anzuzeigen", "Click to show this property or relation as a dedicated object tab")
                            }
                          >
                            📑 {p.showAsTab ? tx("Tab aktiv", "Tab on") : tx("Als Tab", "Show tab")}
                          </button>
                        )}
                        {p.hideWhenEmpty && (
                          <span
                            className="pill pred-pill-compact"
                            title={tx(
                              "Auf Objekten und beim Neuanlegen ausgeblendet, solange kein Wert gesetzt ist",
                              "Hidden on objects and creation dialog while empty",
                            )}
                          >
                            🙈 {tx("Leer verborgen", "Hidden if empty")}
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="pred-col-actions" onClick={(e) => e.stopPropagation()}>
                      <div className="pred-row-actions">
                        <button
                          type="button"
                          className="icon-btn"
                          title={tx("Eigenschaft bearbeiten", "Edit property")}
                          aria-label={tx("Eigenschaft bearbeiten", "Edit property")}
                          onClick={() => openEdit(p)}
                        >
                          <Pencil size={14} />
                        </button>
                        <button
                          type="button"
                          className="icon-btn"
                          title={tx("Eigenschaft archivieren", "Archive property")}
                          aria-label={tx("Eigenschaft archivieren", "Archive property")}
                          onClick={() => onUpdatePredicate({ id: p.id, archived: true })}
                        >
                          <Archive size={14} />
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="predicate-table">
          {filteredPredicates.map((p) => {
            const defTypes = getDefaultTypeIds(p)
              .map((id) => typeMap.get(id))
              .filter((t): t is EntityRefBadge => Boolean(t));
            const targetTypes = getTargetTypeIds(p)
              .map((id) => typeMap.get(id))
              .filter((t): t is EntityRefBadge => Boolean(t));
            return (
              <article key={p.id} className="prop-card">
                <div className="prop-card-head">
                  <div style={{ display: "flex", alignItems: "center", gap: "0.45rem", fontWeight: 650 }}>
                    <span>{p.icon}</span>
                    <span>{p.title}</span>
                  </div>
                  <div style={{ display: "flex", alignItems: "center", gap: "0.3rem" }}>
                    {p.formula?.trim() ? (
                      <span
                        className="mode-badge mode-badge-formula"
                        title={tx(`Dynamisch berechnet: ${p.formula}`, `Dynamically computed: ${p.formula}`)}
                      >
                        ƒx
                      </span>
                    ) : (
                      <span className="mode-badge">{temporalModeLabel(p.temporalMode)}</span>
                    )}
                    <button
                      type="button"
                      className="icon-btn"
                      title={tx("Eigenschaft bearbeiten", "Edit property")}
                      aria-label={tx("Eigenschaft bearbeiten", "Edit property")}
                      onClick={() => openEdit(p)}
                    >
                      <Pencil size={14} />
                    </button>
                    <button
                      type="button"
                      className="icon-btn"
                      title={tx("Eigenschaft archivieren", "Archive property")}
                      aria-label={tx("Eigenschaft archivieren", "Archive property")}
                      onClick={() => onUpdatePredicate({ id: p.id, archived: true })}
                    >
                      <Archive size={14} />
                    </button>
                  </div>
                </div>
                <div style={{ fontSize: "0.8rem", color: "var(--text-muted)", display: "flex", flexWrap: "wrap", gap: "0.4rem" }}>
                  <span className="pill">.{p.slug}</span>
                  {p.formula?.trim() && (
                    <span className="pill pill-formula" title={tx("Formel", "Formula")}>
                      ƒx {p.formula}
                    </span>
                  )}
                  <span className="pill">{tx("Typ", "Type")}: {p.valueType}</span>
                  {p.valueType === "entity_ref" && (
                    <span className="pill">{p.cardinality === "many" ? "1:N" : "1:1"}</span>
                  )}
                  {p.valueType === "entity_ref" && p.inverseLabel?.trim() && (
                    <span className="pill">← {p.inverseLabel.trim()}</span>
                  )}
                  {!p.formula?.trim() && (
                    <button
                      type="button"
                      className={p.showAsTab ? "pill pill-active" : "pill pill-toggle"}
                      disabled={togglingTabId === p.id}
                      onClick={() => handleToggleShowAsTab(p).catch(() => {})}
                    >
                      📑 {p.showAsTab ? tx("Tab aktiv", "Tab on") : tx("Als Tab", "Show tab")}
                    </button>
                  )}
                  {p.hideWhenEmpty && (
                    <span
                      className="pill"
                      title={tx(
                        "Auf Objekten und beim Neuanlegen ausgeblendet, solange kein Wert gesetzt ist",
                        "Hidden on objects and creation dialog while empty",
                      )}
                    >
                      🙈 {tx("Leer verborgen", "Hidden if empty")}
                    </span>
                  )}
                  {p.unit && <span className="pill">{tx("Einheit", "Unit")}: {p.unit}</span>}
                  {defTypes.map((dt) => (
                    <span key={dt.id} className="pill">
                      {tx("Standard", "Default")}: {dt.icon} {dt.title}
                    </span>
                  ))}
                  {targetTypes.map((tt) => (
                    <span key={tt.id} className="pill">
                      {tx("Ziel", "Target")}: {tt.icon} {tt.title}
                    </span>
                  ))}
                </div>
              </article>
            );
          })}
        </div>
      )}

      {archivedPredicates.length > 0 && (
        <section>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => setShowArchived((s) => !s)}
          >
            <Archive size={14} />
            {tx(`Archivierte Eigenschaften (${archivedPredicates.length})`, `Archived properties (${archivedPredicates.length})`)}
          </button>

          {showArchived && (
            <div className="predicate-table" style={{ marginBlockStart: "0.75rem" }}>
              {archivedPredicates.map((p) => (
                <article key={p.id} className="prop-card" style={{ opacity: 0.78 }}>
                  <div className="prop-card-head">
                    <div style={{ display: "flex", alignItems: "center", gap: "0.45rem", fontWeight: 650 }}>
                      <span>{p.icon}</span>
                      <span>{p.title}</span>
                    </div>
                    <div style={{ display: "flex", alignItems: "center", gap: "0.3rem" }}>
                      <button
                        type="button"
                        className="icon-btn"
                        title={tx("Wiederherstellen", "Restore")}
                        aria-label={tx("Wiederherstellen", "Restore")}
                        onClick={() => onUpdatePredicate({ id: p.id, archived: false })}
                      >
                        <ArchiveRestore size={14} />
                      </button>
                      <button
                        type="button"
                        className="icon-btn btn-danger"
                        title={tx("Endgültig löschen", "Delete permanently")}
                        aria-label={tx("Endgültig löschen", "Delete permanently")}
                        onClick={() => onDeletePredicate(p.id)}
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                  </div>
                  <div style={{ fontSize: "0.8rem", color: "var(--text-muted)", display: "flex", gap: "0.4rem" }}>
                    <span className="pill">.{p.slug}</span>
                    <span className="pill">{tx("Typ", "Type")}: {p.valueType}</span>
                  </div>
                </article>
              ))}
            </div>
          )}
        </section>
      )}

      <PredicateDialog
        open={open}
        editing={editing}
        types={types}
        allPredicates={predicates}
        onClose={() => {
          setOpen(false);
          setEditing(null);
        }}
        onCreate={onCreatePredicate}
        onUpdate={onUpdatePredicate}
        onDelete={onDeletePredicate}
      />
    </div>
  );
}
