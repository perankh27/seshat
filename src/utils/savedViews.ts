import { api } from "../api";
import type { SavedTypeView } from "../types";

const SAVED_VIEWS_STORAGE_KEY = "seshat_saved_views_v1";
const SAVED_VIEWS_EVENT = "seshat:saved-views-changed";

export function loadCachedSavedViews(): SavedTypeView[] {
  try {
    const raw = localStorage.getItem(SAVED_VIEWS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as SavedTypeView[]) : [];
  } catch {
    return [];
  }
}

export function saveCachedSavedViews(views: SavedTypeView[], emit = true): void {
  try {
    localStorage.setItem(SAVED_VIEWS_STORAGE_KEY, JSON.stringify(views));
  } catch {
    // ignore storage quota errors
  }
  if (emit && typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(SAVED_VIEWS_EVENT, { detail: views }));
  }
}

export async function persistSavedViews(views: SavedTypeView[]): Promise<void> {
  saveCachedSavedViews(views, true);
  try {
    await api.updateServerSettings({ savedViews: views });
  } catch {
    // offline: cached locally
  }
}

export async function syncSavedViewsFromServer(): Promise<SavedTypeView[]> {
  try {
    const settings = await api.getServerSettings();
    if (Array.isArray(settings.savedViews)) {
      saveCachedSavedViews(settings.savedViews, true);
      return settings.savedViews;
    }
  } catch {
    // offline fallback
  }
  return loadCachedSavedViews();
}

export function subscribeSavedViews(cb: (views: SavedTypeView[]) => void): () => void {
  const handler = (ev: Event) => {
    const custom = ev as CustomEvent<SavedTypeView[]>;
    if (Array.isArray(custom.detail)) {
      cb(custom.detail);
    } else {
      cb(loadCachedSavedViews());
    }
  };
  window.addEventListener(SAVED_VIEWS_EVENT, handler);
  return () => window.removeEventListener(SAVED_VIEWS_EVENT, handler);
}
