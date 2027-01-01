import type { EntityDetail } from "../types";

export interface LanguageOption {
  code: string;
  nameDe: string;
  nameEn: string;
  flag: string;
}

export const LANGUAGE_OPTIONS: readonly LanguageOption[] = [
  { code: "de", nameDe: "Deutsch", nameEn: "German", flag: "🇩🇪" },
  { code: "cs", nameDe: "Tschechisch", nameEn: "Czech", flag: "🇨🇿" },
  { code: "en", nameDe: "Englisch", nameEn: "English", flag: "🇬🇧" },
  { code: "fr", nameDe: "Französisch", nameEn: "French", flag: "🇫🇷" },
  { code: "es", nameDe: "Spanisch", nameEn: "Spanish", flag: "🇪🇸" },
  { code: "it", nameDe: "Italienisch", nameEn: "Italian", flag: "🇮🇹" },
  { code: "pl", nameDe: "Polnisch", nameEn: "Polish", flag: "🇵🇱" },
  { code: "nl", nameDe: "Niederländisch", nameEn: "Dutch", flag: "🇳🇱" },
  { code: "sk", nameDe: "Slowakisch", nameEn: "Slovak", flag: "🇸🇰" },
  { code: "hu", nameDe: "Ungarisch", nameEn: "Hungarian", flag: "🇭🇺" },
  { code: "hr", nameDe: "Kroatisch", nameEn: "Croatian", flag: "🇭🇷" },
  { code: "sl", nameDe: "Slowenisch", nameEn: "Slovenian", flag: "🇸🇮" },
  { code: "pt", nameDe: "Portugiesisch", nameEn: "Portuguese", flag: "🇵🇹" },
  { code: "tr", nameDe: "Türkisch", nameEn: "Turkish", flag: "🇹🇷" },
  { code: "uk", nameDe: "Ukrainisch", nameEn: "Ukrainian", flag: "🇺🇦" },
  { code: "ru", nameDe: "Russisch", nameEn: "Russian", flag: "🇷🇺" },
  { code: "ro", nameDe: "Rumänisch", nameEn: "Romanian", flag: "🇷🇴" },
  { code: "el", nameDe: "Griechisch", nameEn: "Greek", flag: "🇬🇷" },
  { code: "sv", nameDe: "Schwedisch", nameEn: "Swedish", flag: "🇸🇪" },
  { code: "da", nameDe: "Dänisch", nameEn: "Danish", flag: "🇩🇰" },
  { code: "no", nameDe: "Norwegisch", nameEn: "Norwegian", flag: "🇳🇴" },
  { code: "ja", nameDe: "Japanisch", nameEn: "Japanese", flag: "🇯🇵" },
  { code: "zh", nameDe: "Chinesisch", nameEn: "Chinese", flag: "🇨🇳" },
];

export function findLanguageByCode(code?: string | null): LanguageOption | undefined {
  if (!code) return undefined;
  const norm = code.trim().toLowerCase();
  return LANGUAGE_OPTIONS.find((l) => l.code === norm);
}

const LANGUAGE_NAME_MATCHERS: Array<{ code: string; re: RegExp }> = [
  { code: "de", re: /\b(deutsch|german|deutschland|germany|österreich|austria|schweiz|switzerland)\b/i },
  { code: "cs", re: /\b(tschechisch|tschechien|tschechische\s+republik|czech|czechia|czech\s+republic|česko|česká|čeština|cz|prag|praha|brno|brünn|plzeň|pilsen|ostrava)\b/i },
  { code: "sk", re: /\b(slowakisch|slowakei|slovak|slovakia|slovensko|bratislava|sk)\b/i },
  { code: "pl", re: /\b(polnisch|polen|polish|poland|polska|warschau|warszawa|krakau|kraków)\b/i },
  { code: "fr", re: /\b(französisch|frankreich|french|france|français|paris|lyon|marseille)\b/i },
  { code: "es", re: /\b(spanisch|spanien|spanish|spain|españa|español|madrid|barcelona)\b/i },
  { code: "it", re: /\b(italienisch|italien|italian|italy|italia|italiano|rom|roma|milano|mailand)\b/i },
  { code: "nl", re: /\b(niederländisch|holländisch|niederlande|holland|dutch|netherlands|nederland|amsterdam|rotterdam)\b/i },
  { code: "hu", re: /\b(ungarisch|ungarn|hungarian|hungary|magyar|budapest)\b/i },
  { code: "hr", re: /\b(kroatisch|kroatien|croatian|croatia|hrvatska|zagreb)\b/i },
  { code: "sl", re: /\b(slowenisch|slowenien|slovenian|slovenia|slovenija|ljubljana)\b/i },
  { code: "pt", re: /\b(portugiesisch|portugal|portuguese|brasilien|brazil|lissabon|lisboa)\b/i },
  { code: "tr", re: /\b(türkisch|türkei|turkish|turkey|türkiye|istanbul|ankara)\b/i },
  { code: "uk", re: /\b(ukrainisch|ukraine|ukrainian|kyiv|kiew)\b/i },
  { code: "ru", re: /\b(russisch|russland|russian|russia)\b/i },
  { code: "ro", re: /\b(rumänisch|rumänien|romanian|romania|românia|bukarest|bucurești)\b/i },
  { code: "el", re: /\b(griechisch|griechenland|greek|greece|hellas|athen)\b/i },
  { code: "sv", re: /\b(schwedisch|schweden|swedish|sweden|sverige|stockholm)\b/i },
  { code: "da", re: /\b(dänisch|dänemark|danish|denmark|danmark|kopenhagen|københavn)\b/i },
  { code: "no", re: /\b(norwegisch|norwegen|norwegian|norway|norge|oslo)\b/i },
  { code: "ja", re: /\b(japanisch|japan|japanese|tokyo|tokio)\b/i },
  { code: "zh", re: /\b(chinesisch|china|chinese|mandarin|beijing|peking|shanghai)\b/i },
  { code: "en", re: /\b(englisch|english|england|großbritannien|vereinigtes\s+königreich|united\s+kingdom|great\s+britain|uk|usa|united\s+states|vereinigte\s+staaten|amerika|kanada|canada|australien|australia|irland|ireland|london)\b/i },
];

const COUNTRY_ISO2_TO_LANG: Record<string, string> = {
  de: "de",
  at: "de",
  ch: "de",
  cz: "cs",
  sk: "sk",
  pl: "pl",
  fr: "fr",
  es: "es",
  it: "it",
  nl: "nl",
  hu: "hu",
  hr: "hr",
  si: "sl",
  pt: "pt",
  br: "pt",
  tr: "tr",
  ua: "uk",
  ru: "ru",
  ro: "ro",
  gr: "el",
  se: "sv",
  dk: "da",
  no: "no",
  jp: "ja",
  cn: "zh",
  gb: "en",
  uk: "en",
  us: "en",
  ie: "en",
  au: "en",
  ca: "en",
  nz: "en",
};

const PHONE_PREFIX_TO_LANG: Array<{ prefix: string; code: string; label: string }> = [
  { prefix: "+420", code: "cs", label: "+420" },
  { prefix: "+421", code: "sk", label: "+421" },
  { prefix: "+385", code: "hr", label: "+385" },
  { prefix: "+386", code: "sl", label: "+386" },
  { prefix: "+380", code: "uk", label: "+380" },
  { prefix: "+351", code: "pt", label: "+351" },
  { prefix: "+353", code: "en", label: "+353" },
  { prefix: "+48", code: "pl", label: "+48" },
  { prefix: "+33", code: "fr", label: "+33" },
  { prefix: "+34", code: "es", label: "+34" },
  { prefix: "+39", code: "it", label: "+39" },
  { prefix: "+31", code: "nl", label: "+31" },
  { prefix: "+36", code: "hu", label: "+36" },
  { prefix: "+90", code: "tr", label: "+90" },
  { prefix: "+40", code: "ro", label: "+40" },
  { prefix: "+30", code: "el", label: "+30" },
  { prefix: "+46", code: "sv", label: "+46" },
  { prefix: "+45", code: "da", label: "+45" },
  { prefix: "+47", code: "no", label: "+47" },
  { prefix: "+81", code: "ja", label: "+81" },
  { prefix: "+86", code: "zh", label: "+86" },
  { prefix: "+44", code: "en", label: "+44" },
  { prefix: "+1", code: "en", label: "+1" },
];

const EMAIL_TLD_TO_LANG: Record<string, string> = {
  cz: "cs",
  sk: "sk",
  pl: "pl",
  fr: "fr",
  es: "es",
  it: "it",
  nl: "nl",
  hu: "hu",
  hr: "hr",
  si: "sl",
  pt: "pt",
  tr: "tr",
  ua: "uk",
  ru: "ru",
  ro: "ro",
  gr: "el",
  se: "sv",
  dk: "da",
  no: "no",
  jp: "ja",
  cn: "zh",
  uk: "en",
  ie: "en",
};

function matchTextToLangCode(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const iso = COUNTRY_ISO2_TO_LANG[trimmed.toLowerCase()];
  if (iso) return iso;
  for (const m of LANGUAGE_NAME_MATCHERS) {
    if (m.re.test(trimmed)) return m.code;
  }
  return null;
}

export interface DetectedContactLanguage {
  lang: LanguageOption;
  reason: string;
}

/**
 * Inspects a Contact's properties (Sprache, Land, Adresse, Telefon, E-Mail) to detect
 * a non-German foreign language automatically (e.g. Tschechien / +420 / .cz -> Tschechisch).
 * Returns `null` for German-speaking contacts or when no clear hint is found.
 */
export function detectContactForeignLanguage(
  contactDetail: EntityDetail | null | undefined,
  nativeCode = "de",
): DetectedContactLanguage | null {
  if (!contactDetail) return null;

  const props = contactDetail.properties ?? [];
  const getText = (p: EntityDetail["properties"][number]) =>
    (p.latestFact?.valueText ?? "").trim();

  // 1. Explicit Sprache / Language property
  for (const p of props) {
    const key = `${p.predicate.slug} ${p.predicate.title}`.toLowerCase();
    if (!/(sprache|language|lang)/.test(key)) continue;
    const val = getText(p);
    if (!val) continue;
    const code = matchTextToLangCode(val);
    if (code && code !== nativeCode) {
      const lang = findLanguageByCode(code);
      if (lang) return { lang, reason: `${p.predicate.title}: ${val}` };
    }
    if (code === nativeCode) return null;
  }

  // 2. Explicit Land / Country property
  for (const p of props) {
    const key = `${p.predicate.slug} ${p.predicate.title}`.toLowerCase();
    if (!/(^|\b)(land|country|staat|nation)(\b|$)/.test(key)) continue;
    const val = getText(p);
    if (!val) continue;
    const code = matchTextToLangCode(val);
    if (code && code !== nativeCode) {
      const lang = findLanguageByCode(code);
      if (lang) return { lang, reason: `${p.predicate.title}: ${val}` };
    }
    if (code === nativeCode) return null;
  }

  // 3. Address / City property (e.g. "Praha, Tschechien" or "CZ-11000")
  for (const p of props) {
    const key = `${p.predicate.slug} ${p.predicate.title}`.toLowerCase();
    if (!/(adresse|address|ort|stadt|city|plz)/.test(key)) continue;
    const val = getText(p);
    if (!val) continue;
    const czZip = /\b(CZ|SK|PL|FR|ES|IT|NL|HU|HR)[-\s]?\d{3,5}\b/i.exec(val);
    if (czZip) {
      const code = COUNTRY_ISO2_TO_LANG[czZip[1].toLowerCase()];
      if (code && code !== nativeCode) {
        const lang = findLanguageByCode(code);
        if (lang) return { lang, reason: `${p.predicate.title} (${czZip[1].toUpperCase()})` };
      }
    }
    const code = matchTextToLangCode(val);
    if (code && code !== nativeCode) {
      const lang = findLanguageByCode(code);
      if (lang) return { lang, reason: `${p.predicate.title}` };
    }
  }

  // 4. Phone country prefix (e.g. +420 -> Czech)
  for (const p of props) {
    const key = `${p.predicate.slug} ${p.predicate.title}`.toLowerCase();
    if (!/(telefon|phone|mobil|handy|tel|whatsapp)/.test(key)) continue;
    const raw = getText(p).replace(/[\s()-]+/g, "");
    if (!raw) continue;
    const normalized = raw.startsWith("00") ? `+${raw.slice(2)}` : raw;
    if (normalized.startsWith("+49") || normalized.startsWith("+43") || normalized.startsWith("+41")) {
      continue;
    }
    for (const entry of PHONE_PREFIX_TO_LANG) {
      if (normalized.startsWith(entry.prefix) && entry.code !== nativeCode) {
        const lang = findLanguageByCode(entry.code);
        if (lang) return { lang, reason: `${p.predicate.title} (${entry.label})` };
      }
    }
  }

  // 5. Email / Website TLD (e.g. .cz -> Czech)
  for (const p of props) {
    const key = `${p.predicate.slug} ${p.predicate.title}`.toLowerCase();
    if (!/(mail|email|e-mail|web|url|domain)/.test(key)) continue;
    const val = getText(p).toLowerCase();
    if (!val) continue;
    const m = val.match(/\.([a-z]{2})(?:[/?#>\s,;]|$)/);
    if (m) {
      const tld = m[1];
      const code = EMAIL_TLD_TO_LANG[tld];
      if (code && code !== nativeCode) {
        const lang = findLanguageByCode(code);
        if (lang) return { lang, reason: `${p.predicate.title} (.${tld})` };
      }
    }
  }

  return null;
}

const LAST_FOREIGN_LANG_KEY = "seshat:last-translation-foreign-lang";

export function loadLastForeignLang(): string {
  try {
    const saved = window.localStorage.getItem(LAST_FOREIGN_LANG_KEY);
    if (saved && findLanguageByCode(saved) && saved !== "de") return saved;
  } catch {
    // ignore
  }
  return "cs";
}

export function saveLastForeignLang(code: string): void {
  if (!code || code === "de") return;
  try {
    window.localStorage.setItem(LAST_FOREIGN_LANG_KEY, code);
  } catch {
    // ignore
  }
}
