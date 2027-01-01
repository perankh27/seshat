import { useMemo } from "react";
import type { EntityRefBadge } from "../types";
import { useI18n } from "../i18n";
import { SearchableSelect, type SearchableOption } from "./SearchableSelect";

interface TypeFilterSelectProps {
  types: EntityRefBadge[];
  value: string;
  onChange: (typeId: string) => void;
  ariaLabel: string;
  className?: string;
  onSelectDone?: () => void;
  allowAll?: boolean;
  allLabel?: string;
  counts?: Map<string, number>;
  compact?: boolean;
}

export function TypeFilterSelect({
  types,
  value,
  onChange,
  ariaLabel,
  className = "",
  onSelectDone,
  allowAll = false,
  allLabel,
  counts,
  compact = false,
}: TypeFilterSelectProps) {
  const { tx } = useI18n();

  const options = useMemo<SearchableOption[]>(() => {
    const sorted = [...types].sort((a, b) => a.title.localeCompare(b.title, "de"));
    return sorted.map((t) => {
      const c = counts?.get(t.id);
      return {
        value: t.id,
        label: t.title,
        icon: t.icon || "🏷️",
        meta: c !== undefined ? String(c) : undefined,
      };
    });
  }, [types, counts]);

  const resolvedPlaceholder = allowAll
    ? allLabel ?? tx(`Alle Typen (${types.length})…`, `All types (${types.length})…`)
    : tx("Typ wählen…", "Select type…");

  return (
    <SearchableSelect
      options={options}
      value={value}
      onChange={onChange}
      placeholder={resolvedPlaceholder}
      searchPlaceholder={tx("Typ filtern…", "Filter type…")}
      emptyLabel={tx("Kein passender Typ gefunden", "No matching type found")}
      ariaLabel={ariaLabel}
      allowClear={allowAll}
      clearLabel={tx("Alle Typen anzeigen", "Show all types")}
      className={`type-filter-select ${className}`.trim()}
      compact={compact}
      onSelectDone={onSelectDone}
    />
  );
}
