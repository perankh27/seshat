import { useState, type FormEvent } from "react";
import { Check, X } from "lucide-react";
import { useI18n } from "../i18n";
import type {
  EntityListItem,
  EntityRefBadge,
  Fact,
  PredicateDef,
  UpdateFactInput,
} from "../types";
import {
  parseNumericFactInput,
  toLocalDateTimeInputValue,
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

interface FactEditInlineFormProps {
  fact: Fact;
  predicate: PredicateDef;
  subjectId: string;
  allEntities?: EntityListItem[];
  allTypes?: EntityRefBadge[];
  onSave: (input: UpdateFactInput) => Promise<void>;
  onCancel: () => void;
}

export function FactEditInlineForm({
  fact,
  predicate,
  subjectId,
  allEntities = [],
  allTypes = [],
  onSave,
  onCancel,
}: FactEditInlineFormProps) {
  const { tx } = useI18n();
  const isNumeric = predicate.valueType === "number";
  const isRating = predicate.valueType === "rating";
  const isEntityRef = predicate.valueType === "entity_ref";
  const isBoolean = predicate.valueType === "boolean";
  const isTime = predicate.valueType === "time";
  const isDatetime = predicate.valueType === "datetime";
  const isSelect = predicate.valueType === "select" || predicate.valueType === "multi_select";
  const isText = predicate.valueType === "text";

  const [valueInput, setValueInput] = useState<string>(() => {
    if (isNumeric) {
      return fact.valueNumber !== null && fact.valueNumber !== undefined
        ? String(fact.valueNumber).replace(".", ",")
        : "";
    }
    if (isRating) {
      return fact.valueNumber !== null && fact.valueNumber !== undefined
        ? String(Math.round(fact.valueNumber))
        : "";
    }
    if (isEntityRef) return fact.valueEntityId ?? "";
    if (isBoolean) return fact.valueBool ? "true" : "false";
    return fact.valueText ?? "";
  });
  const [noteInput, setNoteInput] = useState<string>(fact.note ?? "");
  const [observedInput, setObservedInput] = useState<string>(() =>
    toLocalDateTimeInputValue(fact.observedAt),
  );
  const [saving, setSaving] = useState(false);

  const effectiveTargetTypeIds =
    predicate.targetTypeIds && predicate.targetTypeIds.length > 0
      ? predicate.targetTypeIds
      : predicate.targetTypeId
        ? [predicate.targetTypeId]
        : [];
  const targetTypes = allTypes.filter((t) => effectiveTargetTypeIds.includes(t.id));
  const targetTypeLabel = targetTypes.map((t) => t.title).join(" / ");
  const selectableEntities = allEntities.filter((e) => {
    if (e.id === subjectId) return false;
    if (effectiveTargetTypeIds.length > 0) {
      return e.types.some((t) => effectiveTargetTypeIds.includes(t.id));
    }
    return true;
  });

  const canSave = isBoolean
    ? true
    : isNumeric
      ? Boolean(valueInput.trim() || noteInput.trim())
      : Boolean(valueInput.trim());

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (saving || !canSave) return;
    setSaving(true);
    try {
      const observedIso = observedInput ? new Date(observedInput).toISOString() : fact.observedAt;
      if (isNumeric) {
        const parsed = parseNumericFactInput(valueInput, noteInput, predicate.unit);
        await onSave({
          factId: fact.id,
          valueNumber: parsed.valueNumber ?? null,
          note: parsed.note ?? null,
          observedAt: observedIso,
        });
      } else if (isRating) {
        const n = Math.max(1, Math.min(5, Math.round(Number(valueInput) || 0)));
        await onSave({
          factId: fact.id,
          valueNumber: n > 0 ? n : null,
          note: noteInput.trim() || null,
          observedAt: observedIso,
        });
      } else if (isBoolean) {
        await onSave({
          factId: fact.id,
          valueBool: valueInput === "true",
          note: noteInput.trim() || null,
          observedAt: observedIso,
        });
      } else if (isEntityRef) {
        await onSave({
          factId: fact.id,
          valueEntityId: valueInput.trim() || null,
          note: noteInput.trim() || null,
          observedAt: observedIso,
        });
      } else {
        await onSave({
          factId: fact.id,
          valueText: valueInput.trim() || null,
          note: noteInput.trim() || null,
          observedAt: observedIso,
        });
      }
      onCancel();
    } finally {
      setSaving(false);
    }
  };

  return (
    <form className="fact-inline-edit-form" onSubmit={handleSubmit}>
      <div className="fact-inline-edit-grid">
        <div className={isText ? "field field-full" : "field"}>
          <label>
            {isNumeric
              ? tx(
                  `Wert${predicate.unit ? ` (${predicate.unit})` : ""} (optional bei Textnotiz)`,
                  `Value${predicate.unit ? ` (${predicate.unit})` : ""} (optional if note set)`,
                )
              : isText
                ? predicate.title
                : tx("Wert", "Value")}
          </label>
          {isBoolean ? (
            <select
              className="select"
              value={valueInput}
              onChange={(e) => setValueInput(e.target.value)}
            >
              <option value="true">{tx("Ja", "Yes")}</option>
              <option value="false">{tx("Nein", "No")}</option>
            </select>
          ) : isEntityRef ? (
            <EntityPicker
              entities={selectableEntities}
              value={valueInput}
              onChange={setValueInput}
              compact
              placeholder={
                targetTypeLabel
                  ? tx(`${targetTypeLabel} wählen…`, `Choose ${targetTypeLabel}…`)
                  : tx("Objekt wählen…", "Choose object…")
              }
              ariaLabel={predicate.title}
            />
          ) : isSelect ? (
            <SelectValueInput
              predicate={predicate}
              value={valueInput}
              onChange={setValueInput}
            />
          ) : isRating ? (
            <RatingStarsInput
              value={valueInput ? Number(valueInput) : null}
              onChange={(n) => setValueInput(String(n))}
              ariaLabel={predicate.title}
            />
          ) : isText ? (
            <textarea
              className="textarea fact-edit-textarea"
              rows={3}
              value={valueInput}
              onChange={(e) => setValueInput(e.target.value)}
              placeholder={tx("Beobachtung / Freitext…", "Observation / free text…")}
              autoFocus
            />
          ) : (
            <div style={{ display: "flex", gap: "0.35rem", alignItems: "center" }}>
              <input
                className="input"
                type={htmlInputTypeForValueType(predicate.valueType)}
                value={valueInput}
                onChange={(e) => setValueInput(e.target.value)}
                placeholder={
                  isNumeric
                    ? tx("z. B. 150 oder leer für reine Notiz", "e.g. 150 or empty for note-only")
                    : valueTypePlaceholder(predicate.valueType, tx, predicate.unit)
                }
                autoFocus
              />
              {(isTime || isDatetime) && (
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => setValueInput(isTime ? nowTimeHHMM() : nowLocalDateTimeValue())}
                  title={tx("Aktuelle Uhrzeit einsetzen", "Insert current time")}
                >
                  {tx("Jetzt", "Now")}
                </button>
              )}
            </div>
          )}
        </div>

        <div className="field">
          <label>{tx("Zeitpunkt", "Timestamp")}</label>
          <input
            className="input"
            type="datetime-local"
            value={observedInput}
            onChange={(e) => setObservedInput(e.target.value)}
          />
        </div>

        <div className={isText ? "field" : "field field-full"}>
          <label>
            {tx("Notiz (optional)", "Note (optional)")}
          </label>
          <input
            className="input"
            type="text"
            value={noteInput}
            onChange={(e) => setNoteInput(e.target.value)}
            placeholder={
              isNumeric
                ? tx("Kontext, Detail oder reine Textnotiz…", "Context, detail, or text-only note…")
                : tx("Zusätzlicher Kontext…", "Additional context…")
            }
          />
        </div>
      </div>

      <div className="fact-inline-edit-actions">
        <button type="button" className="btn btn-sm" onClick={onCancel} disabled={saving}>
          <X size={13} />
          <span>{tx("Abbrechen", "Cancel")}</span>
        </button>
        <button type="submit" className="btn btn-sm btn-primary" disabled={saving || !canSave}>
          <Check size={13} />
          <span>{saving ? tx("Speichert…", "Saving…") : tx("Speichern", "Save")}</span>
        </button>
      </div>
    </form>
  );
}
