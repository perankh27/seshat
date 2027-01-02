import { useState } from "react";
import { Plus, X } from "lucide-react";
import { useI18n } from "../i18n";
import type { PredicateDef, SelectOption } from "../types";
import {
  getSelectOptionColor,
  parseMultiSelectValue,
  serializeMultiSelectValue,
} from "../utils/valueTypes";

interface SelectValueBadgesProps {
  predicate: Pick<PredicateDef, "valueType" | "options">;
  rawValue: string | null | undefined;
  compact?: boolean;
}

export function SelectValueBadges({
  predicate,
  rawValue,
  compact = false,
}: SelectValueBadgesProps) {
  const labels =
    predicate.valueType === "multi_select"
      ? parseMultiSelectValue(rawValue)
      : rawValue?.trim()
        ? [rawValue.trim()]
        : [];
  if (labels.length === 0) return null;

  return (
    <span className={compact ? "select-badges-wrap is-compact" : "select-badges-wrap"}>
      {labels.map((lbl) => {
        const color = getSelectOptionColor(predicate, lbl);
        return (
          <span
            key={lbl}
            className="select-pill-badge"
            style={{
              backgroundColor: `color-mix(in srgb, ${color} 16%, transparent)`,
              borderColor: `color-mix(in srgb, ${color} 42%, transparent)`,
              color,
            }}
          >
            <span className="select-pill-dot" style={{ backgroundColor: color }} />
            <span>{lbl}</span>
          </span>
        );
      })}
    </span>
  );
}

interface SelectValueInputProps {
  predicate: Pick<PredicateDef, "title" | "valueType" | "options">;
  value: string;
  onChange: (nextRawValue: string) => void;
  compact?: boolean;
  allowCustom?: boolean;
}

export function SelectValueInput({
  predicate,
  value,
  onChange,
  compact = false,
  allowCustom = true,
}: SelectValueInputProps) {
  const { tx } = useI18n();
  const [customDraft, setCustomDraft] = useState("");
  const isMulti = predicate.valueType === "multi_select";
  const options: SelectOption[] = predicate.options ?? [];

  if (!isMulti) {
    const selected = value.trim();
    const hasSelectedInOptions = options.some(
      (o) => o.label.trim().toLowerCase() === selected.toLowerCase(),
    );
    const allOptions =
      selected && !hasSelectedInOptions
        ? [...options, { label: selected, color: getSelectOptionColor(predicate, selected) }]
        : options;

    return (
      <div className={compact ? "select-input-wrap is-compact" : "select-input-wrap"}>
        <div className="select-chip-grid" role="radiogroup" aria-label={predicate.title}>
          {allOptions.map((opt) => {
            const active = opt.label.trim().toLowerCase() === selected.toLowerCase();
            const color = opt.color || getSelectOptionColor(predicate, opt.label);
            return (
              <button
                key={opt.label}
                type="button"
                role="radio"
                aria-checked={active}
                className={active ? "select-opt-btn is-selected" : "select-opt-btn"}
                style={{
                  borderColor: active ? color : `color-mix(in srgb, ${color} 35%, var(--border))`,
                  backgroundColor: active
                    ? `color-mix(in srgb, ${color} 22%, var(--bg-elevated))`
                    : `color-mix(in srgb, ${color} 7%, var(--bg-elevated))`,
                  color: active ? color : "var(--text)",
                }}
                onClick={() => onChange(active ? "" : opt.label)}
              >
                <span className="select-pill-dot" style={{ backgroundColor: color }} />
                <span>{opt.label}</span>
              </button>
            );
          })}
        </div>
        {allowCustom && (
          <div className="select-custom-add">
            <input
              type="text"
              className="input select-custom-input"
              value={customDraft}
              onChange={(e) => setCustomDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && customDraft.trim()) {
                  e.preventDefault();
                  onChange(customDraft.trim());
                  setCustomDraft("");
                }
              }}
              placeholder={
                allOptions.length === 0
                  ? tx("Wert eingeben…", "Enter value…")
                  : tx("Andere Option…", "Other option…")
              }
            />
            {customDraft.trim() && (
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => {
                  onChange(customDraft.trim());
                  setCustomDraft("");
                }}
                title={tx("Übernehmen", "Use value")}
              >
                <Plus size={12} />
              </button>
            )}
          </div>
        )}
      </div>
    );
  }

  // Multi-select
  const selectedList = parseMultiSelectValue(value);
  const selectedLower = new Set(selectedList.map((s) => s.toLowerCase()));
  const extraSelected = selectedList.filter(
    (s) => !options.some((o) => o.label.trim().toLowerCase() === s.toLowerCase()),
  );
  const allOptions: SelectOption[] = [
    ...options,
    ...extraSelected.map((label) => ({ label, color: getSelectOptionColor(predicate, label) })),
  ];

  const toggle = (label: string) => {
    const low = label.trim().toLowerCase();
    const next = selectedLower.has(low)
      ? selectedList.filter((s) => s.toLowerCase() !== low)
      : [...selectedList, label.trim()];
    onChange(serializeMultiSelectValue(next));
  };

  const addCustom = () => {
    const trimmed = customDraft.trim();
    if (!trimmed) return;
    if (!selectedLower.has(trimmed.toLowerCase())) {
      onChange(serializeMultiSelectValue([...selectedList, trimmed]));
    }
    setCustomDraft("");
  };

  return (
    <div className={compact ? "select-input-wrap is-compact" : "select-input-wrap"}>
      <div className="select-chip-grid" role="group" aria-label={predicate.title}>
        {allOptions.map((opt) => {
          const active = selectedLower.has(opt.label.trim().toLowerCase());
          const color = opt.color || getSelectOptionColor(predicate, opt.label);
          return (
            <button
              key={opt.label}
              type="button"
              aria-pressed={active}
              className={active ? "select-opt-btn is-selected" : "select-opt-btn"}
              style={{
                borderColor: active ? color : `color-mix(in srgb, ${color} 35%, var(--border))`,
                backgroundColor: active
                  ? `color-mix(in srgb, ${color} 22%, var(--bg-elevated))`
                  : `color-mix(in srgb, ${color} 7%, var(--bg-elevated))`,
                color: active ? color : "var(--text)",
              }}
              onClick={() => toggle(opt.label)}
            >
              <span className="select-pill-dot" style={{ backgroundColor: color }} />
              <span>{opt.label}</span>
              {active && <X size={11} style={{ opacity: 0.75 }} />}
            </button>
          );
        })}
      </div>
      {allowCustom && (
        <div className="select-custom-add">
          <input
            type="text"
            className="input select-custom-input"
            value={customDraft}
            onChange={(e) => setCustomDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && customDraft.trim()) {
                e.preventDefault();
                addCustom();
              }
            }}
            placeholder={tx("+ Tag hinzufügen…", "+ Add tag…")}
          />
          {customDraft.trim() && (
            <button
              type="button"
              className="btn btn-sm"
              onClick={addCustom}
              title={tx("Tag hinzufügen", "Add tag")}
            >
              <Plus size={12} />
            </button>
          )}
        </div>
      )}
    </div>
  );
}
