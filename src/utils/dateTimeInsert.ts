import { getLocale, type Locale } from "../i18n";

export interface DateTimeInsertPrefs {
  datePattern: string;
  timePattern: string;
}

const STORAGE_KEY = "seshat_datetime_format_prefs";

export const DEFAULT_DATETIME_PREFS: DateTimeInsertPrefs = {
  datePattern: "dddd, DD.MM.YYYY",
  timePattern: "HH:mm",
};

export const DATE_PRESETS: Array<{ label: string; pattern: string }> = [
  { label: "Wochentag, TT.MM.JJJJ (Standard)", pattern: "dddd, DD.MM.YYYY" },
  { label: "Kurztag, TT.MM.JJJJ", pattern: "ddd, DD.MM.YYYY" },
  { label: "TT.MM.JJJJ", pattern: "DD.MM.YYYY" },
  { label: "ISO (JJJJ-MM-TT)", pattern: "YYYY-MM-DD" },
  { label: "Wochentag, T. Monat JJJJ", pattern: "dddd, D. MMMM YYYY" },
];

export const DATE_PRESETS_EN: Array<{ label: string; pattern: string }> = [
  { label: "Weekday, DD.MM.YYYY (Default)", pattern: "dddd, DD.MM.YYYY" },
  { label: "Short day, DD.MM.YYYY", pattern: "ddd, DD.MM.YYYY" },
  { label: "DD.MM.YYYY", pattern: "DD.MM.YYYY" },
  { label: "ISO (YYYY-MM-DD)", pattern: "YYYY-MM-DD" },
  { label: "Weekday, MMMM D, YYYY", pattern: "dddd, MMMM D, YYYY" },
];

export function getDatePresets(locale: Locale = getLocale()): Array<{ label: string; pattern: string }> {
  return locale === "en" ? DATE_PRESETS_EN : DATE_PRESETS;
}

export const TIME_PRESETS: Array<{ label: string; pattern: string }> = [
  { label: "24h HH:mm (Standard)", pattern: "HH:mm" },
  { label: "24h mit Sekunden HH:mm:ss", pattern: "HH:mm:ss" },
  { label: "24h mit „Uhr“", pattern: "HH:mm [Uhr]" },
];

export const TIME_PRESETS_EN: Array<{ label: string; pattern: string }> = [
  { label: "24h HH:mm (Default)", pattern: "HH:mm" },
  { label: "24h with seconds HH:mm:ss", pattern: "HH:mm:ss" },
];

export function getTimePresets(locale: Locale = getLocale()): Array<{ label: string; pattern: string }> {
  return locale === "en" ? TIME_PRESETS_EN : TIME_PRESETS;
}

const WEEKDAYS_LONG_DE = [
  "Sonntag",
  "Montag",
  "Dienstag",
  "Mittwoch",
  "Donnerstag",
  "Freitag",
  "Samstag",
];

const WEEKDAYS_LONG_EN = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
];

const WEEKDAYS_SHORT_DE = ["So", "Mo", "Di", "Mi", "Do", "Fr", "Sa"];
const WEEKDAYS_SHORT_EN = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

const MONTHS_LONG_DE = [
  "Januar",
  "Februar",
  "März",
  "April",
  "Mai",
  "Juni",
  "Juli",
  "August",
  "September",
  "Oktober",
  "November",
  "Dezember",
];

const MONTHS_LONG_EN = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

const MONTHS_SHORT_DE = [
  "Jan",
  "Feb",
  "Mär",
  "Apr",
  "Mai",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Okt",
  "Nov",
  "Dez",
];

const MONTHS_SHORT_EN = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

export function loadDateTimePrefs(): DateTimeInsertPrefs {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_DATETIME_PREFS };
    const parsed = JSON.parse(raw) as Partial<DateTimeInsertPrefs>;
    return {
      datePattern:
        typeof parsed.datePattern === "string" && parsed.datePattern.trim()
          ? parsed.datePattern
          : DEFAULT_DATETIME_PREFS.datePattern,
      timePattern:
        typeof parsed.timePattern === "string" && parsed.timePattern.trim()
          ? parsed.timePattern
          : DEFAULT_DATETIME_PREFS.timePattern,
    };
  } catch {
    return { ...DEFAULT_DATETIME_PREFS };
  }
}

export function saveDateTimePrefs(prefs: DateTimeInsertPrefs): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // ignore storage errors
  }
}

const pad2 = (n: number) => String(n).padStart(2, "0");

/**
 * Formats a Date with localized (DE/EN) weekday/month names and intuitive tokens:
 * dddd, ddd, DD, D, MMMM, MMM, MM, M, YYYY, YY, HH, H, mm, m, ss.
 * Literal text can be escaped in square brackets, e.g. `HH:mm [Uhr]`.
 */
export function formatDateTimePattern(
  date: Date,
  pattern: string,
  locale: Locale = getLocale(),
): string {
  const isEn = locale === "en";
  const tokens: Record<string, string> = {
    dddd: (isEn ? WEEKDAYS_LONG_EN : WEEKDAYS_LONG_DE)[date.getDay()],
    ddd: (isEn ? WEEKDAYS_SHORT_EN : WEEKDAYS_SHORT_DE)[date.getDay()],
    MMMM: (isEn ? MONTHS_LONG_EN : MONTHS_LONG_DE)[date.getMonth()],
    MMM: (isEn ? MONTHS_SHORT_EN : MONTHS_SHORT_DE)[date.getMonth()],
    YYYY: String(date.getFullYear()),
    YY: String(date.getFullYear()).slice(-2),
    MM: pad2(date.getMonth() + 1),
    M: String(date.getMonth() + 1),
    DD: pad2(date.getDate()),
    D: String(date.getDate()),
    HH: pad2(date.getHours()),
    H: String(date.getHours()),
    mm: pad2(date.getMinutes()),
    m: String(date.getMinutes()),
    ss: pad2(date.getSeconds()),
  };

  return pattern.replace(
    /\[([^\]]+)\]|dddd|ddd|MMMM|MMM|YYYY|YY|MM|M|DD|D|HH|H|mm|m|ss/g,
    (match, literal: string | undefined) => {
      if (literal !== undefined) return literal;
      return tokens[match] ?? match;
    },
  );
}
