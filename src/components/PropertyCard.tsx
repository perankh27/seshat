import { useState, type FormEvent } from "react";
import { Check, Lock, Pencil, Plus, TrendingUp, X } from "lucide-react";
import { useI18n } from "../i18n";
import type { EntityListItem, EntityRefBadge, PropertySummary, RecordFactInput } from "../types";
import {
  formatDateTime,
  formatFactValue,
  formatNumber,
  formatPredicateNumber,
  parseNumericFactInput,
  temporalModeLabel,
  toLocalDayKey,
} from "../utils/format";
import {
  htmlInputTypeForValueType,
  nowLocalDateTimeValue,
  nowTimeHHMM,
  valueTypePlaceholder,
} from "../utils/valueTypes";
import { EntityPicker } from "./EntityPicker";
import { RatingStarsInput } from "./RatingStarsInput";
import { SelectValueInput } from "./SelectValueInput";
import { Sparkline } from "./Sparkline";

interface PropertyCardProps {
  subjectId: string;
  summary: PropertySummary;
  allEntities?: EntityListItem[];
  allTypes?: EntityRefBadge[];
  onRecordFact: (input: RecordFactInput) => Promise<void>;
  onRetractFact?: (factId: string) => Promise<void>;
  onOpenDetail: (summary: PropertySummary) => void;
  onSelectEntity?: (entityId: string) => void;
}

export function PropertyCard({
  subjectId,
  summary,
  allEntities = [],
  allTypes = [],
  onRecordFact,
  onRetractFact,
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
  const isRating = predicate.valueType === "rating";
  const isText = predicate.valueType === "text";
  const isEntityRef = predicate.valueType === "entity_ref";
  const isMultiEntityRef = isEntityRef && predicate.cardinality === "many";
  const isBoolean = predicate.valueType === "boolean";
  const isTime = predicate.valueType === "time";
  const isDatetime = predicate.valueType === "datetime";
  const isSelect = predicate.valueType === "select" || predicate.valueType === "multi_select";
  const isComputed = Boolean(predicate.formula?.trim());
  const isFixed = predicate.temporalMode === "fixed";

  const linkedEntity =
    isEntityRef && !isMultiEntityRef && latestFact?.valueEntityId
      ? allEntities.find((e) => e.id === latestFact.valueEntityId) ?? null
      : null;

  const linkedEntities: { entity: EntityListItem; factId: string }[] = [];
  const linkedEntityIdSet = new Set<string>();
  if (isMultiEntityRef) {
    for (const f of summary.recentFacts) {
      if (!f.valueEntityId || f.retractedAt || linkedEntityIdSet.has(f.valueEntityId)) continue;
      const found = allEntities.find((e) => e.id === f.valueEntityId);
      if (!found) continue;
      linkedEntityIdSet.add(found.id);
      linkedEntities.push({ entity: found, factId: f.id });
    }
  }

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
    if (isMultiEntityRef && linkedEntityIdSet.has(e.id)) return false;
    if (effectiveTargetTypeIds.length > 0) {
      return e.types.some((t) => effectiveTargetTypeIds.includes(t.id));
    }
    return true;
  });

  const canQuickAdd = isBoolean
    ? true
    : isNumeric
      ? Boolean(draft.trim() || noteDraft.trim())
      : Boolean(draft.trim());

  const startFixedCorrection = () => {
    if (latestFact) {
      if (isNumeric && latestFact.valueNumber !== null) {
        setDraft(String(latestFact.valueNumber).replace(".", ","));
      } else if (isRating && latestFact.valueNumber !== null) {
        setDraft(String(Math.round(latestFact.valueNumber)));
      } else if (isEntityRef && latestFact.valueEntityId) {
        setDraft(latestFact.valueEntityId);
      } else if (isBoolean && latestFact.valueBool !== null) {
        setBoolDraft(latestFact.valueBool ? "true" : "false");
      } else if (latestFact.valueText) {
        setDraft(latestFact.valueText);
      }
      setNoteDraft(latestFact.note ?? "");
    }
    setEditingFixed(true);
  };

  const handleQuickAdd = async (e: FormEvent) => {
    e.preventDefault();
    if (!canQuickAdd || saving) return;

    setSaving(true);
    try {
      if (isNumeric) {
        // Supports "150", "100g Dose Sorte 1", or pure text like "ausnahmsweise etwas Rindfleisch"
        const parsed = parseNumericFactInput(draft, noteDraft, predicate.unit);
        if (parsed.valueNumber === undefined && !parsed.note) return;
        await onRecordFact({
          subjectId,
          predicateId: predicate.id,
          valueNumber: parsed.valueNumber,
          note: parsed.note,
        });
      } else if (isRating) {
        const n = Math.max(1, Math.min(5, Math.round(Number(draft) || 0)));
        if (n <= 0) return;
        await onRecordFact({
          subjectId,
          predicateId: predicate.id,
          valueNumber: n,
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

  if (isMultiEntityRef) {
    subLabel =
      linkedEntities.length === 0
        ? tx("Noch keine Verknüpfungen", "No links yet")
        : tx(`${linkedEntities.length} verknüpft (1:N)`, `${linkedEntities.length} linked (1:N)`);
  } else if (!isComputed && predicate.temporalMode === "cumulative" && todaySum !== null) {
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
            ) : isMultiEntityRef ? (
              <span
                className="mode-badge"
                title={tx("Mehrfachverknüpfung (1:N)", "Multi-link relation (1:N)")}
              >
                1:N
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
          {isMultiEntityRef ? (
            linkedEntities.length > 0 ? (
              <div className="prop-multi-ref-list">
                {linkedEntities.map((item) => (
                  <span key={item.factId} className="prop-multi-ref-chip">
                    {onSelectEntity ? (
                      <button
                        type="button"
                        className="prop-entity-link"
                        onClick={() => onSelectEntity(item.entity.id)}
                        title={tx(`Zu ${item.entity.title} wechseln`, `Go to ${item.entity.title}`)}
                      >
                        <span>{item.entity.icon}</span>
                        <span>{item.entity.title}</span>
                      </button>
                    ) : (
                      <span className="prop-entity-link">
                        <span>{item.entity.icon}</span>
                        <span>{item.entity.title}</span>
                      </span>
                    )}
                    {onRetractFact && (
                      <button
                        type="button"
                        className="prop-multi-ref-remove"
                        onClick={() => {
                          void onRetractFact(item.factId);
                        }}
                        title={tx(
                          `Verknüpfung zu „${item.entity.title}“ lösen`,
                          `Remove link to "${item.entity.title}"`,
                        )}
                        aria-label={tx(
                          `Verknüpfung zu ${item.entity.title} lösen`,
                          `Remove link to ${item.entity.title}`,
                        )}
                      >
                        <X size={11} />
                      </button>
                    )}
                  </span>
                ))}
              </div>
            ) : (
              <div className="prop-big-value">—</div>
            )
          ) : linkedEntity && onSelectEntity ? (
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

        {!isComputed && predicate.temporalMode === "cumulative" && (() => {
          const todayKey = toLocalDayKey(new Date());
          const todayEntries = summary.recentFacts.filter(
            (f) => toLocalDayKey(new Date(f.observedAt)) === todayKey,
          );
          if (todayEntries.length === 0) return null;
          return (
            <div className="prop-today-breakdown">
              {todayEntries.slice(0, 5).map((f) => {
                const time = new Date(f.observedAt).toLocaleTimeString([], {
                  hour: "2-digit",
                  minute: "2-digit",
                });
                const amt =
                  f.valueNumber !== null && f.valueNumber !== undefined
                    ? `${formatPredicateNumber(f.valueNumber, predicate)}${predicate.unit ? ` ${predicate.unit}` : ""}`
                    : "";
                return (
                  <span key={f.id} className="prop-today-chip">
                    <span className="prop-today-time">{time}</span>
                    {amt && <strong>{amt}</strong>}
                    {f.note && <span className="prop-today-note">{f.note}</span>}
                  </span>
                );
              })}
            </div>
          );
        })()}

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
            ) : isText && !isFixed ? (
              <textarea
                rows={2}
                className="quick-add-input quick-add-textarea"
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    void handleQuickAdd(e as unknown as FormEvent);
                  }
                }}
                placeholder={
                  predicate.temporalMode === "snapshot"
                    ? tx("Aktualisieren…", "Update…")
                    : tx("+ Freitext / Beobachtung eingeben… (Enter = Speichern)", "+ Enter observation… (Enter = Save)")
                }
                aria-label={tx(`${predicate.title} erfassen`, `Record ${predicate.title}`)}
              />
            ) : isSelect ? (
              <SelectValueInput
                compact
                predicate={predicate}
                value={draft}
                onChange={setDraft}
              />
            ) : isRating ? (
              <RatingStarsInput
                compact
                value={draft ? Number(draft) : null}
                onChange={(n) => setDraft(String(n))}
                ariaLabel={predicate.title}
              />
            ) : (
              <>
                <input
                  className="quick-add-input"
                  type={htmlInputTypeForValueType(predicate.valueType)}
                  inputMode="text"
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  placeholder={
                    isFixed
                      ? isNumeric
                        ? tx(
                            `${predicate.unit ? `Wert (${predicate.unit})` : "Wert"} festlegen…`,
                            `Set ${predicate.unit ? `value (${predicate.unit})` : "value"}…`,
                          )
                        : valueTypePlaceholder(predicate.valueType, tx, predicate.unit)
                      : isNumeric
                        ? tx(
                            `+ ${predicate.unit ? `Wert (${predicate.unit}) oder Notiz…` : "Wert oder Notiz…"}`,
                            `+ ${predicate.unit ? `Value (${predicate.unit}) or note…` : "Value or note…"}`,
                          )
                        : valueTypePlaceholder(predicate.valueType, tx, predicate.unit)
                  }
                  aria-label={tx(`${predicate.title} erfassen`, `Record ${predicate.title}`)}
                  autoFocus={editingFixed}
                />
                {(isTime || isDatetime) && (
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => setDraft(isTime ? nowTimeHHMM() : nowLocalDateTimeValue())}
                    title={tx("Aktuelle Uhrzeit einsetzen", "Insert current time")}
                  >
                    {tx("Jetzt", "Now")}
                  </button>
                )}
              </>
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
