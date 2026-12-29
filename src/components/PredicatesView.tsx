import { useState } from "react";
import { Archive, ArchiveRestore, Pencil, Plus, Trash2 } from "lucide-react";
import { useI18n } from "../i18n";
import type {
  CreatePredicateInput,
  EntityRefBadge,
  PredicateDef,
  UpdatePredicateInput,
} from "../types";
import { temporalModeLabel } from "../utils/format";
import { PredicateDialog } from "./PredicateDialog";

interface PredicatesViewProps {
  predicates: PredicateDef[];
  archivedPredicates: PredicateDef[];
  types: EntityRefBadge[];
  onCreatePredicate: (input: CreatePredicateInput) => Promise<void>;
  onUpdatePredicate: (input: UpdatePredicateInput) => Promise<void>;
  onDeletePredicate: (predicateId: string) => Promise<void>;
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

  const openCreate = () => {
    setEditing(null);
    setOpen(true);
  };

  const openEdit = (p: PredicateDef) => {
    setEditing(p);
    setOpen(true);
  };

  return (
    <div className="main-inner">
      <div className="section-bar" style={{ marginBlockEnd: 0 }}>
        <div>
          <h1 style={{ margin: 0, fontSize: "1.6rem", letterSpacing: "-0.02em" }}>
            {tx("Eigenschaften (Prädikate)", "Properties (Predicates)")}
          </h1>
          <p style={{ margin: "0.2rem 0 0", color: "var(--text-muted)", fontSize: "0.86rem" }}>
            {tx(
              "Jede Eigenschaft ist selbst eine Entity und legt fest, ob Werte als Zeitreihe, Tagessumme, Zustand oder Ereignis dargestellt werden.",
              "Every property is a first-class entity defining whether values are shown as a time series, daily total, status, fixed value, or event.",
            )}
          </p>
        </div>
        <button type="button" className="btn btn-primary" onClick={openCreate}>
          <Plus size={15} />
          {tx("Neue Eigenschaft", "New property")}
        </button>
      </div>

      <div className="predicate-table">
        {predicates.map((p) => {
          const defTypeIds =
            p.defaultForTypeIds && p.defaultForTypeIds.length > 0
              ? p.defaultForTypeIds
              : p.defaultForTypeId
                ? [p.defaultForTypeId]
                : [];
          const defTypes = types.filter((t) => defTypeIds.includes(t.id));
          const tgtTypeIds =
            p.targetTypeIds && p.targetTypeIds.length > 0
              ? p.targetTypeIds
              : p.targetTypeId
                ? [p.targetTypeId]
                : [];
          const targetTypes = types.filter((t) => tgtTypeIds.includes(t.id));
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
                  <span
                    className="pill"
                    title={
                      p.cardinality === "many"
                        ? tx("Mehrfachverknüpfung (1:N)", "Multi-link relation (1:N)")
                        : tx("Einzelverweis (1:1 / N:1)", "Single-link relation (1:1 / N:1)")
                    }
                  >
                    {p.cardinality === "many" ? "1:N" : "1:1"}
                  </span>
                )}
                {p.valueType === "entity_ref" && p.inverseLabel?.trim() && (
                  <span
                    className="pill"
                    title={tx("Inverses Label (Rückrichtung)", "Inverse label (reverse direction)")}
                  >
                    ← {p.inverseLabel.trim()}
                  </span>
                )}
                {p.valueType === "entity_ref" && p.showAsTab && (
                  <span
                    className="pill pill-active"
                    title={tx(
                      "Wird als eigener Tab auf Quell- & Ziel-Objekten angezeigt",
                      "Shown as dedicated tab on source & target objects",
                    )}
                  >
                    📑 Tab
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
