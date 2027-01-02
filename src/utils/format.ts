import { getIntlLocale, getLocale, tx, type Locale } from "../i18n";
import type { Fact, PredicateDef } from "../types";
import { formatDateTimeValue, formatRatingStars, parseMultiSelectValue } from "./valueTypes";

const numFmtCache: Record<Locale, Intl.NumberFormat> = {
  de: new Intl.NumberFormat("de-DE", { maximumFractionDigits: 2 }),
  en: new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 }),
};

const numNoGroupFmtCache: Record<Locale, Intl.NumberFormat> = {
  de: new Intl.NumberFormat("de-DE", { maximumFractionDigits: 2, useGrouping: false }),
  en: new Intl.NumberFormat("en-US", { maximumFractionDigits: 2, useGrouping: false }),
};

const NO_GROUPING_KEY_RE =
  /(^|[-_\s])(jahr|year|baujahr|geburtsjahr|plz|postleitzahl|zip|postal|nummer|nr|number|id|iban|bic|telefon|phone|isbn|ean|code)($|[-_\s])/i;

/**
 * Returns true for properties whose numeric values must never use thousands separators
 * (e.g. calendar years like 2026, postal codes like 80331, IDs, invoice/serial numbers).
 */
export function shouldOmitNumberGrouping(
  predicate?: Pick<PredicateDef, "slug" | "title" | "formula" | "unit"> | null,
): boolean {
  if (!predicate) return false;
  if (predicate.formula && /^\s*year\s*\(/i.test(predicate.formula)) {
    return true;
  }
  return (
    NO_GROUPING_KEY_RE.test(predicate.slug ?? "") ||
    NO_GROUPING_KEY_RE.test(predicate.title ?? "")
  );
}

const dateShortFmtCache: Record<Locale, Intl.DateTimeFormat> = {
  de: new Intl.DateTimeFormat("de-DE", { day: "2-digit", month: "2-digit" }),
  en: new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" }),
};

const dateFullFmtCache: Record<Locale, Intl.DateTimeFormat> = {
  de: new Intl.DateTimeFormat("de-DE", {
    weekday: "short",
    day: "2-digit",
    month: "short",
    year: "numeric",
  }),
  en: new Intl.DateTimeFormat("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
    year: "numeric",
  }),
};

const timeFmtCache: Record<Locale, Intl.DateTimeFormat> = {
  de: new Intl.DateTimeFormat("de-DE", { hour: "2-digit", minute: "2-digit" }),
  en: new Intl.DateTimeFormat("en-US", { hour: "2-digit", minute: "2-digit" }),
};

export function formatNumber(
  val: number,
  locale: Locale = getLocale(),
  opts?: { noGrouping?: boolean },
): string {
  // In German typography (DIN 5008), 4-digit numbers (e.g. 2026, 1500) normally omit
  // thousands separators; grouping starts at 5 digits (10.000).
  const omitGrouping =
    Boolean(opts?.noGrouping) || (locale === "de" && Math.abs(val) < 10_000);
  return omitGrouping ? numNoGroupFmtCache[locale].format(val) : numFmtCache[locale].format(val);
}

export function formatPredicateNumber(
  val: number,
  predicate?: Pick<PredicateDef, "slug" | "title" | "formula" | "unit"> | null,
  locale: Locale = getLocale(),
): string {
  return formatNumber(val, locale, { noGrouping: shouldOmitNumberGrouping(predicate) });
}

export function formatFactValue(
  fact: Fact,
  predicate: PredicateDef,
  locale: Locale = getLocale(),
): string {
  if (fact.valueNumber !== null && fact.valueNumber !== undefined) {
    if (predicate.valueType === "rating") {
      return `${formatRatingStars(fact.valueNumber)} (${Math.round(fact.valueNumber)}/5)`;
    }
    const formatted = formatPredicateNumber(fact.valueNumber, predicate, locale);
    return predicate.unit ? `${formatted} ${predicate.unit}` : formatted;
  }
  if (fact.valueBool !== null && fact.valueBool !== undefined) {
    return fact.valueBool ? tx("Ja", "Yes", locale) : tx("Nein", "No", locale);
  }
  if (fact.valueText) {
    if (predicate.valueType === "datetime") {
      return formatDateTimeValue(fact.valueText, locale);
    }
    if (predicate.valueType === "multi_select") {
      return parseMultiSelectValue(fact.valueText).join(", ") || "—";
    }
    return fact.valueText;
  }
  if (fact.note) {
    return fact.note;
  }
  return "—";
}

export function formatShortDate(iso: string, locale: Locale = getLocale()): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return dateShortFmtCache[locale].format(d);
}

export function formatDateTime(iso: string, locale: Locale = getLocale()): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return `${dateShortFmtCache[locale].format(d)} · ${timeFmtCache[locale].format(d)}`;
}

export function formatDayHeading(iso: string, locale: Locale = getLocale()): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const today = toLocalDayKey(new Date());
  const yesterday = toLocalDayKey(new Date(Date.now() - 86_400_000));
  const key = toLocalDayKey(d);
  if (key === today) return tx("Heute", "Today", locale);
  if (key === yesterday) return tx("Gestern", "Yesterday", locale);
  return dateFullFmtCache[locale].format(d);
}

export function formatLocaleDate(
  date: Date,
  options: Intl.DateTimeFormatOptions,
  locale: Locale = getLocale(),
): string {
  return new Intl.DateTimeFormat(getIntlLocale(locale), options).format(date);
}

export function toLocalDayKey(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function toLocalDateTimeInputValue(iso?: string): string {
  const d = iso ? new Date(iso) : new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function temporalModeLabel(
  mode: PredicateDef["temporalMode"],
  locale: Locale = getLocale(),
): string {
  switch (mode) {
    case "timeseries":
      return tx("Zeitreihe", "Time series", locale);
    case "cumulative":
      return tx("Tagessumme", "Daily total", locale);
    case "fixed":
      return tx("Fixwert", "Fixed value", locale);
    case "snapshot":
      return tx("Zustand", "Status", locale);
    case "event":
      return tx("Ereignis", "Event", locale);
  }
}

export function parseLocalizedNumber(raw: string): number | null {
  const normalized = raw.trim().replace(",", ".");
  if (!normalized) return null;
  const n = Number(normalized);
  return Number.isFinite(n) ? n : null;
}

/**
 * Parses flexible numeric property input, supporting:
 * - pure number: "150", "4,35"
 * - number + attached unit: "150g", "4,35kg"
 * - number + optional unit + free-text note: "100g Dose Sorte 1", "100 Dose Sorte 2 (abends)"
 * - pure free-text note without a number: "ausnahmsweise etwas Rindfleisch"
 */
export function parseNumericFactInput(
  rawValue: string,
  extraNote?: string,
  unit?: string | null,
): { valueNumber?: number; note?: string } {
  const trimmed = rawValue.trim();
  const explicitNote = extraNote?.trim() ?? "";

  if (!trimmed) {
    return explicitNote ? { note: explicitNote } : {};
  }

  // Match an optional leading signed decimal number (e.g. "150", "4,35", "-2.5")
  const m = trimmed.match(/^([+-]?\d+(?:[.,]\d+)?)(?:\s*(.*))?$/);
  if (m) {
    const num = parseLocalizedNumber(m[1]);
    let rest = (m[2] ?? "").trim();

    // Strip a leading unit token if it matches the predicate's unit (e.g. "g", "kg", "min")
    const unitTrimmed = unit?.trim();
    if (rest && unitTrimmed) {
      const escapedUnit = unitTrimmed.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const unitPrefixRe = new RegExp(`^${escapedUnit}(?:\\b|\\s+|$)`, "i");
      if (unitPrefixRe.test(rest)) {
        rest = rest.replace(unitPrefixRe, "").trim();
      }
    }

    if (num !== null) {
      const combinedNote = [rest, explicitNote].filter(Boolean).join(" · ").trim() || undefined;
      return { valueNumber: num, note: combinedNote };
    }
  }

  // No leading number -> treat entire text as note (e.g. "ausnahmsweise etwas Rindfleisch")
  const combinedNote = [trimmed, explicitNote].filter(Boolean).join(" · ").trim() || undefined;
  return { note: combinedNote };
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function downloadTextFile(filename: string, content: string, mimeType: string): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function downloadBase64File(filename: string, base64: string, mimeType: string): void {
  const bin = atob(base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  const blob = new Blob([bytes], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () =>
      reject(new Error(tx("Datei konnte nicht gelesen werden.", "Could not read file.")));
    reader.onload = () => {
      const res = typeof reader.result === "string" ? reader.result : "";
      const comma = res.indexOf(",");
      resolve(comma >= 0 ? res.slice(comma + 1) : res);
    };
    reader.readAsDataURL(file);
  });
}
