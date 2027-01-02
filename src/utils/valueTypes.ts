import { getLocale, tx, type Locale } from "../i18n";
import type { ValueType } from "../types";

export const ALL_VALUE_TYPES: readonly ValueType[] = [
  "number",
  "text",
  "date",
  "time",
  "datetime",
  "boolean",
  "url",
  "email",
  "phone",
  "rating",
  "entity_ref",
] as const;

export function isNumericValueType(vt: ValueType | string): boolean {
  return vt === "number" || vt === "rating";
}

export function isTimeValueType(vt: ValueType | string): boolean {
  return vt === "time";
}

export function isDateOrDateTimeValueType(vt: ValueType | string): boolean {
  return vt === "date" || vt === "datetime";
}

export function htmlInputTypeForValueType(vt: ValueType | string): string {
  switch (vt) {
    case "date":
      return "date";
    case "time":
      return "time";
    case "datetime":
      return "datetime-local";
    case "url":
      return "url";
    case "email":
      return "email";
    case "phone":
      return "tel";
    default:
      return "text";
  }
}

export function nowTimeHHMM(date: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function nowLocalDateTimeValue(date: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function formatRatingStars(val: number): string {
  const clamped = Math.max(0, Math.min(5, Math.round(val)));
  return `${"★".repeat(clamped)}${"☆".repeat(5 - clamped)}`;
}

export function formatDateTimeValue(raw: string, locale: Locale = getLocale()): string {
  const trimmed = raw.trim();
  if (!trimmed) return "—";
  const normalized = trimmed.includes(" ") && !trimmed.includes("T") ? trimmed.replace(" ", "T") : trimmed;
  const d = new Date(normalized);
  if (Number.isNaN(d.getTime())) return trimmed;
  const intlLocale = locale === "en" ? "en-US" : "de-DE";
  return new Intl.DateTimeFormat(intlLocale, {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(d);
}

export function normalizeUrlHref(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) return trimmed;
  return `https://${trimmed}`;
}

export function normalizePhoneHref(raw: string): string {
  const cleaned = raw.trim().replace(/[^\d+]/g, "");
  return cleaned ? `tel:${cleaned}` : "";
}

export function valueTypeLabel(
  vt: string,
  translate: (de: string, en: string) => string = (de, en) => tx(de, en),
): string {
  switch (vt) {
    case "entity_ref":
      return translate("Relation", "Relation");
    case "number":
      return translate("Zahl", "Number");
    case "date":
      return translate("Datum", "Date");
    case "time":
      return translate("Uhrzeit", "Time");
    case "datetime":
      return translate("Datum & Uhrzeit", "Date & Time");
    case "boolean":
      return translate("Ja/Nein", "Yes/No");
    case "url":
      return translate("Link / URL", "Link / URL");
    case "email":
      return translate("E-Mail", "Email");
    case "phone":
      return translate("Telefon", "Phone");
    case "rating":
      return translate("Bewertung", "Rating");
    case "text":
      return translate("Text", "Text");
    default:
      return vt;
  }
}

export function valueTypePlaceholder(
  vt: ValueType | string,
  translate: (de: string, en: string) => string = (de, en) => tx(de, en),
  unit?: string | null,
): string {
  switch (vt) {
    case "number":
      return unit
        ? translate(`z. B. 100 ${unit}`, `e.g. 100 ${unit}`)
        : translate("Wert eingeben…", "Enter value…");
    case "time":
      return "14:30";
    case "datetime":
      return "2027-01-02T14:30";
    case "url":
      return "https://example.com";
    case "email":
      return "name@example.com";
    case "phone":
      return "+49 941 123456";
    case "rating":
      return "1–5 ★";
    default:
      return translate("Wert eingeben…", "Enter value…");
  }
}
