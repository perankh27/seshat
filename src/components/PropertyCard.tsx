import { useState, type FormEvent } from "react";
import { Check, Lock, Pencil, Plus, TrendingUp, X } from "lucide-react";
import { useI18n } from "../i18n";
import type { EntityListItem, EntityRefBadge, PropertySummary, RecordFactInput } from "../types";
import {
  formatDateTime,
  formatFactValue,
  formatNumber,
  parseLocalizedNumber,
  temporalModeLabel,
} from "../utils/format";
import { EntityPicker } from "./EntityPicker";
import { Sparkline } from "./Sparkline";

interface PropertyCardProps {
  subjectId: string;
  summary: PropertySummary;
  allEntities?: EntityListItem[];
  allTypes?: EntityRefBadge[];
  onRecordFact: (input: RecordFactInput) => Promise<void>;
  onOpenDetail: (summary: PropertySummary) => void;
  onSelectEntity?: (entityId: string) => void;
}

export function PropertyCard({
  subjectId,
  summary,
  allEntities = [],
  allTypes = [],
  onRecordFact,
  onOpenDetail,
  onSelectEntity,
}: PropertyCardProps) {
  const { tx } = useI18n();
  const { predicate, latestFact, delta, todaySum, totalCount, sparkline } = summary;
  const [draft, setDraft] = useState("");
  const [noteDraft, setNoteDraft] = useState("");
  const [boolDraft, setBoolDraft] = useState("true");
  const [editingFixed, setEditingFixed] = useState(false);
  const [saving, setSaving] = useState(false);

  const isNumeric = predicate.valueType === "number";
  const isEntityRef = predicate.valueType === "entity_ref";
  const isBoolean = predicate.valueType === "boolean";
  const isComputed = Boolean(predicate.formula?.trim());
  const isFixed = predicate.temporalMode === "fixed";

  const linkedEntity =
    isEntityRef && latestFact?.valueEntityId
      ? allEntities.find((e) => e.id === latestFact.valueEntityId) ?? null
      : null;

  const effectiveTargetTypeIds =
    predicate.targetTypeIds && predicate.targetTypeIds.length > 0
      ? predicate.targetTypeIds
      : predicate.targetTypeId
        ? [predicate.targetTypeId]
        : [];
  const targetTypes = allTypes.filter((t) => effectiveTargetTypeIds.includes(t.id));
  const targetTypeLabel = targetTypes.map((t) => t.title).join(" / ");
  const targetType = targetTypes.length > 0 ? { title: targetTypeLabel } : null;

  const selectableEntities = allEntities.filter((e) => {
    if (e.id === subjectId) return false;
    if (effectiveTargetTypeIds.length > 0) {
      return e.types.some((t) => effectiveTargetTypeIds.includes(t.id));
    }
    return true;
  });

  const canQuickAdd = isBoolean ? true : Boolean(draft.trim());

  const startFixedCorrection = () => {
    if (latestFact) {
      if (isNumeric && latestFact.valueNumber !== null) {
        setDraft(String(latestFact.valueNumber).replace(".", ","));
      } else if (isEntityRef && latestFact.valueEntityId) {
        setDraft(latestFact.valueEntityId);
      } else if (isBoolean && latestFact.valueBool !== null) {
        setBoolDraft(latestFact.valueBool ? "true" : "false");
      } else if (latestFact.valueText) {
        setDraft(latestFact.valueText);
      }
    }
    setEditingFixed(true);
  };

  const handleQuickAdd = async (e: FormEvent) => {
    e.preventDefault();
    if (!canQuickAdd || saving) return;

    setSaving(true);
    try {
      if (isNumeric) {
        // Allow optional inline note after number: "4,68 morgens"
        const [first, ...rest] = draft.trim().split(/\s+/);
        const num = parseLocalizedNumber(first);
        if (num === null) return;
        const note = rest.join(" ").trim() || undefined;
        await onRecordFact({
          subjectId,
          predicateId: predicate.id,
          valueNumber: num,
          note,
        });
      } else if (isEntityRef) {
        await onRecordFact({
          subjectId,
          predicateId: predicate.id,
          valueEntityId: draft.trim(),
          note: noteDraft.trim() || undefined,
        });
      } else if (isBoolean) {
        await onRecordFact({
          subjectId,
          predicateId: predicate.id,
          valueBool: boolDraft === "true",
        });
      } else {
        await onRecordFact({
          subjectId,
          predicateId: predicate.id,
          valueText: draft.trim(),
        });
      }
      setDraft("");
      setNoteDraft("");
      setEditingFixed(false);
    } finally {
      setSaving(false);
    }
  };

  let primaryDisplay = "—";
  let subLabel = isComputed
    ? tx(`Automatisch · ${predicate.formula}`, `Auto-computed · ${predicate.formula}`)
    : isFixed
      ? tx("Noch nicht gesetzt", "Not set yet")
      : tx(`${totalCount} Einträge`, `${totalCount} entries`);

  if (!isComputed && predicate.temporalMode === "cumulative" && todaySum !== null) {
    primaryDisplay = predicate.unit
      ? `${formatNumber(todaySum)} ${predicate.unit}`
      : formatNumber(todaySum);
    subLabel = tx(
      `Heute summiert · ${totalCount} Einträge gesamt`,
      `Today's total · ${totalCount} entries overall`,
    );
  } else if (latestFact) {
    primaryDisplay = linkedEntity
      ? `${linkedEntity.icon} ${linkedEntity.title}`
      : formatFactValue(latestFact, predicate);
    subLabel = isComputed
      ? tx(`Automatisch berechnet · ${predicate.formula}`, `Auto-computed · ${predicate.formula}`)
      : isFixed
        ? latestFact.note || `${tx("Festgelegt", "Set")} ${formatDateTime(latestFact.observedAt)}`
        : `${tx("Zuletzt", "Last")} ${formatDateTime(latestFact.observedAt)}`;
  }

  const deltaSign =
    delta !== null ? (delta > 0 ? "pos" : delta < 0 ? "neg" : "zero") : undefined;

  const showForm = !isComputed && (!isFixed || !latestFact || editingFixed);

  return (
    <div className="prop-card-wrap">
      <article className="prop-card">
        <div className="prop-card-head">
          <button
            type="button"
            className="prop-name-btn"
            onClick={() => onOpenDetail(summary)}
            title={isFixed ? tx("Details öffnen", "Open details") : tx("Verlauf & Details öffnen", "Open history & details")}
          >
            <span>{predicate.icon}</span>
            <span>{predicate.title}</span>
          </button>
          <div style={{ display: "flex", alignItems: "center", gap: "0.25rem" }}>
            {isComputed ? (
              <span
                className="mode-badge mode-badge-formula"
                title={tx(`Formel: ${predicate.formula}`, `Formula: ${predicate.formula}`)}
              >
                ƒx
              </span>
            ) : (
              <span className="mode-badge" style={{ display: "inline-flex", alignItems: "center", gap: "0.22rem" }}>
                {isFixed && <Lock size={10} />}
                {temporalModeLabel(predicate.temporalMode)}
              </span>
            )}
            {!isComputed && isFixed && latestFact && !editingFixed && (
              <button
                type="button"
                className="icon-btn"
                onClick={startFixedCorrection}
                title={tx("Fixwert korrigieren", "Edit fixed value")}
                aria-label={tx(`${predicate.title} korrigieren`, `Edit ${predicate.title}`)}
              >
                <Pencil size={13} />
              </button>
            )}
          </div>
        </div>

        <div className="prop-value-row">
          {linkedEntity && onSelectEntity ? (
            <button
              type="button"
              className="prop-entity-link"
              onClick={() => onSelectEntity(linkedEntity.id)}
              title={tx(`Zu ${linkedEntity.title} wechseln`, `Go to ${linkedEntity.title}`)}
            >
              <span>{linkedEntity.icon}</span>
              <span>{linkedEntity.title}</span>
            </button>
          ) : (
            <div className="prop-big-value">{primaryDisplay}</div>
          )}
          {predicate.temporalMode === "timeseries" && delta !== null && (
            <span className="delta-badge" data-sign={deltaSign}>
              {delta > 0 ? "+" : ""}
              {formatNumber(delta)} {predicate.unit ?? ""}
            </span>
          )}
          {predicate.temporalMode === "cumulative" && summary.avgValue !== null && (
            <span className="delta-badge">
              Ø {formatNumber(summary.avgValue)} {predicate.unit ?? ""}/{tx("Tag", "day")}
            </span>
          )}
        </div>

        <div className="prop-subtext">{subLabel}</div>

        {(predicate.temporalMode === "timeseries" || predicate.temporalMode === "cumulative") && (
          <button
            type="button"
            className="sparkline-btn"
            onClick={() => onOpenDetail(summary)}
            title={tx("Interaktiven Verlauf öffnen", "Open interactive chart")}
          >
            <Sparkline
              points={sparkline}
              mode={predicate.temporalMode}
              color={predicate.color}
            />
          </button>
        )}

        {showForm && (
          <form className="quick-add-form" onSubmit={handleQuickAdd}>
            {isEntityRef ? (
              <div className="prop-card-ref-inputs">
                <EntityPicker
                  entities={selectableEntities}
                  value={draft}
                  onChange={setDraft}
                  compact
                  placeholder={
                    targetType
                      ? tx(`${targetType.title} wählen…`, `Choose ${targetType.title}…`)
                      : tx("Objekt wählen…", "Choose object…")
                  }
                  emptyLabel={
                    targetType
                      ? tx(`Noch kein ${targetType.title} angelegt`, `No ${targetType.title} created yet`)
                      : undefined
                  }
                  ariaLabel={tx(`${predicate.title} auswählen`, `Select ${predicate.title}`)}
                />
                {!isFixed && (
                  <input
                    type="text"
                    className="quick-add-input"
                    value={noteDraft}
                    onChange={(e) => setNoteDraft(e.target.value)}
                    placeholder={tx("Grund / Notiz (optional)…", "Reason / note (optional)…")}
                    aria-label={tx(`${predicate.title} Notiz`, `${predicate.title} note`)}
                  />
                )}
              </div>
            ) : isBoolean ? (
              <select
                className="quick-add-input"
                value={boolDraft}
                onChange={(e) => setBoolDraft(e.target.value)}
                aria-label={tx(`${predicate.title} auswählen`, `Select ${predicate.title}`)}
              >
                <option value="true">{tx("Ja", "Yes")}</option>
                <option value="false">{tx("Nein", "No")}</option>
              </select>
            ) : (
              <input
                className="quick-add-input"
                type={predicate.valueType === "date" ? "date" : "text"}
                inputMode={isNumeric ? "decimal" : "text"}
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                placeholder={
                  isFixed
                    ? isNumeric
                      ? tx(
                          `${predicate.unit ? `Wert (${predicate.unit})` : "Wert"} festlegen…`,
                          `Set ${predicate.unit ? `value (${predicate.unit})` : "value"}…`,
                        )
                      : tx("Wert festlegen…", "Set value…")
                    : isNumeric
                      ? tx(
                          `+ ${predicate.unit ? `Wert (${predicate.unit})` : "Wert"} …`,
                          `+ ${predicate.unit ? `Value (${predicate.unit})` : "Value"} …`,
                        )
                      : predicate.temporalMode === "snapshot"
                        ? tx("Aktualisieren…", "Update…")
                        : tx("+ Neuer Eintrag…", "+ New entry…")
                }
                aria-label={tx(`${predicate.title} erfassen`, `Record ${predicate.title}`)}
                autoFocus={editingFixed}
              />
            )}
            <button
              type="submit"
              className="btn btn-sm"
              disabled={saving || !canQuickAdd}
              title={isFixed ? tx("Fixwert speichern", "Save fixed value") : tx("Sofort erfassen", "Record now")}
            >
              {isFixed ? <Check size={14} /> : <Plus size={14} />}
            </button>
            {editingFixed ? (
              <button
                type="button"
                className="icon-btn"
                onClick={() => {
                  setEditingFixed(false);
                  setDraft("");
                }}
                title={tx("Abbrechen", "Cancel")}
                aria-label={tx("Korrektur abbrechen", "Cancel edit")}
              >
                <X size={15} />
              </button>
            ) : (
              !isFixed && (
                <button
                  type="button"
                  className="icon-btn"
                  onClick={() => onOpenDetail(summary)}
                  title={tx("Verlauf & Nachtrag öffnen", "Open history & backdate")}
                  aria-label={tx(`${predicate.title} Verlauf öffnen`, `Open ${predicate.title} history`)}
                >
                  <TrendingUp size={15} />
                </button>
              )
            )}
          </form>
        )}
      </article>
    </div>
  );
}
