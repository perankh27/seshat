import { useEffect, useState } from "react";

export type ThemePreference = "system" | "light" | "dark";

const STORAGE_KEY = "seshat_theme_v1";
const THEME_EVENT = "seshat-theme-changed";

const LIGHT_THEME_COLOR = "#f7f7f5";
const DARK_THEME_COLOR = "#131417";

let listenerInstalled = false;

export function getThemePreference(): ThemePreference {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw === "light" || raw === "dark" || raw === "system") return raw;
  } catch {
    // ignore storage errors
  }
  return "system";
}

export function resolveEffectiveTheme(pref: ThemePreference = getThemePreference()): "light" | "dark" {
  if (pref === "light" || pref === "dark") return pref;
  if (typeof window !== "undefined" && window.matchMedia?.("(prefers-color-scheme: dark)").matches) {
    return "dark";
  }
  return "light";
}

function syncMetaThemeColor(effective: "light" | "dark") {
  if (typeof document === "undefined") return;
  const color = effective === "dark" ? DARK_THEME_COLOR : LIGHT_THEME_COLOR;
  const metas = document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]');
  if (metas.length === 0) {
    const meta = document.createElement("meta");
    meta.name = "theme-color";
    meta.content = color;
    document.head.appendChild(meta);
    return;
  }
  metas.forEach((m) => {
    m.content = color;
  });
}

export function applyThemePreference(pref: ThemePreference): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  if (pref === "system") {
    delete root.dataset.theme;
  } else {
    root.dataset.theme = pref;
  }
  syncMetaThemeColor(resolveEffectiveTheme(pref));
}

export function setThemePreference(pref: ThemePreference): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, pref);
  } catch {
    // ignore
  }
  applyThemePreference(pref);
  window.dispatchEvent(new CustomEvent<ThemePreference>(THEME_EVENT, { detail: pref }));
}

export function cycleThemePreference(): ThemePreference {
  const cur = getThemePreference();
  const next: ThemePreference = cur === "system" ? "light" : cur === "light" ? "dark" : "system";
  setThemePreference(next);
  return next;
}

export function initTheme(): void {
  applyThemePreference(getThemePreference());
  if (!listenerInstalled && typeof window !== "undefined" && window.matchMedia) {
    listenerInstalled = true;
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = () => {
      if (getThemePreference() === "system") {
        syncMetaThemeColor(mq.matches ? "dark" : "light");
      }
    };
    mq.addEventListener?.("change", onChange);
  }
}

export function useThemePreference(): [ThemePreference, (pref: ThemePreference) => void] {
  const [pref, setPref] = useState<ThemePreference>(() => getThemePreference());

  useEffect(() => {
    const onTheme = (e: Event) => {
      const detail = (e as CustomEvent<ThemePreference>).detail;
      if (detail === "system" || detail === "light" || detail === "dark") {
        setPref(detail);
      } else {
        setPref(getThemePreference());
      }
    };
    window.addEventListener(THEME_EVENT, onTheme);
    return () => window.removeEventListener(THEME_EVENT, onTheme);
  }, []);

  return [pref, setThemePreference];
}
