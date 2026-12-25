import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";

export type Locale = "de" | "en";

const STORAGE_KEY = "seshat.locale";

function detectInitialLocale(): Locale {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved === "de" || saved === "en") return saved;
  } catch {
    // ignore storage access issues
  }
  if (typeof navigator !== "undefined") {
    const lang = (navigator.language || "").toLowerCase();
    if (lang.startsWith("de")) return "de";
    if (lang) return "en";
  }
  return "de";
}

let currentLocale: Locale = detectInitialLocale();
const listeners = new Set<(loc: Locale) => void>();

export function getLocale(): Locale {
  return currentLocale;
}

export function getIntlLocale(locale: Locale = currentLocale): string {
  return locale === "en" ? "en-US" : "de-DE";
}

export function setLocaleGlobal(next: Locale): void {
  if (next === currentLocale) return;
  currentLocale = next;
  try {
    localStorage.setItem(STORAGE_KEY, next);
  } catch {
    // ignore storage access issues
  }
  if (typeof document !== "undefined") {
    document.documentElement.lang = next;
  }
  for (const fn of listeners) {
    fn(next);
  }
}

export function tx(de: string, en: string, locale: Locale = currentLocale): string {
  return locale === "en" ? en : de;
}

interface I18nContextValue {
  locale: Locale;
  intlLocale: string;
  setLocale: (next: Locale) => void;
  tx: (de: string, en: string) => string;
}

const I18nContext = createContext<I18nContextValue>({
  locale: currentLocale,
  intlLocale: getIntlLocale(currentLocale),
  setLocale: setLocaleGlobal,
  tx: (de, en) => tx(de, en, currentLocale),
});

export function I18nProvider({ children }: { children: ReactNode }) {
  const [locale, setLocaleState] = useState<Locale>(() => currentLocale);

  useEffect(() => {
    document.documentElement.lang = locale;
    const onChange = (next: Locale) => setLocaleState(next);
    listeners.add(onChange);
    return () => {
      listeners.delete(onChange);
    };
  }, [locale]);

  const setLocale = useCallback((next: Locale) => {
    setLocaleGlobal(next);
  }, []);

  const translate = useCallback(
    (de: string, en: string) => (locale === "en" ? en : de),
    [locale],
  );

  return (
    <I18nContext.Provider
      value={{
        locale,
        intlLocale: getIntlLocale(locale),
        setLocale,
        tx: translate,
      }}
    >
      {children}
    </I18nContext.Provider>
  );
}

export function useI18n(): I18nContextValue {
  return useContext(I18nContext);
}
