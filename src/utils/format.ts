import { getIntlLocale, getLocale, tx, type Locale } from "../i18n";
import type { Fact, PredicateDef } from "../types";

const numFmtCache: Record<Locale, Intl.NumberFormat> = {
  de: new Intl.NumberFormat("de-DE", { maximumFractionDigits: 2 }),
  en: new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 }),
};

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

export function formatNumber(val: number, locale: Locale = getLocale()): string {
  return numFmtCache[locale].format(val);
}

export function formatFactValue(
  fact: Fact,
  predicate: PredicateDef,
  locale: Locale = getLocale(),
): string {
  if (fact.valueNumber !== null && fact.valueNumber !== undefined) {
    return predicate.unit
      ? `${formatNumber(fact.valueNumber, locale)} ${predicate.unit}`
      : formatNumber(fact.valueNumber, locale);
  }
  if (fact.valueBool !== null && fact.valueBool !== undefined) {
    return fact.valueBool ? tx("Ja", "Yes", locale) : tx("Nein", "No", locale);
  }
  if (fact.valueText) {
    return fact.valueText;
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
