import { getLocale, type Locale } from "../i18n";
import type { PredicateDef } from "../types";

export const GERMAN_MONTHS = [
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
] as const;

export const ENGLISH_MONTHS = [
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
] as const;

export function getMonthOptions(locale: Locale = getLocale()): readonly string[] {
  return locale === "en" ? ENGLISH_MONTHS : GERMAN_MONTHS;
}

export const DIRECTION_OPTIONS = ["von", "an"] as const;

export type SmartPickerKind = "year" | "month" | "direction" | null;

export function getSmartPickerKind(
  pred: Pick<PredicateDef, "title" | "slug" | "valueType">,
): SmartPickerKind {
  const titleKey = pred.title.trim().toLowerCase();
  const slugKey = pred.slug.trim().toLowerCase();
  if (
    pred.valueType === "text" &&
    (titleKey === "richtung" ||
      titleKey === "direction" ||
      slugKey === "richtung" ||
      slugKey === "direction")
  ) {
    return "direction";
  }
  if (pred.valueType !== "text" && pred.valueType !== "number") return null;
  if (titleKey === "jahr" || titleKey === "year" || slugKey === "jahr" || slugKey === "year") {
    return "year";
  }
  if (titleKey === "monat" || titleKey === "month" || slugKey === "monat" || slugKey === "month") {
    return "month";
  }
  return null;
}

export function getYearOptions(currentYear = new Date().getFullYear()): number[] {
  const start = currentYear + 1;
  const end = Math.min(currentYear - 15, 2010);
  const years: number[] = [];
  for (let y = start; y >= end; y -= 1) {
    years.push(y);
  }
  return years;
}

export function isBirthdayPredicate(
  pred: Pick<PredicateDef, "title" | "slug">,
): boolean {
  const t = pred.title.trim().toLowerCase();
  const s = pred.slug.trim().toLowerCase();
  return (
    t === "geburtsdatum" ||
    t === "geburtstag" ||
    t === "birthday" ||
    t === "birthdate" ||
    t === "birth date" ||
    s === "geburtsdatum" ||
    s === "geburtstag" ||
    s === "birthday" ||
    s === "birthdate" ||
    s === "birth_date"
  );
}
