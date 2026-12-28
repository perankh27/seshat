import type { EntityRefBadge, WorkspaceModelSettings } from "../types";

const STORAGE_KEY = "seshat_workspace_model_v1";

export const WORKSPACE_MODEL_CHANGED_EVENT = "seshat:workspace-model-changed";

const DEFAULT_JOURNAL_NAMES = ["journal", "tagebuch", "daily journal"];
const DEFAULT_COMM_NAMES = ["kommunikation", "communication", "nachricht"];
const DEFAULT_CONTACT_NAMES = [
  "person",
  "firma",
  "unternehmen",
  "company",
  "kontakt",
  "contact",
  "arzt",
  "tierarzt",
  "verkäufer",
  "verkaeufer",
];

export interface ResolvedWorkspaceModel {
  journalTypeId: string;
  communicationTypeId: string;
  contactTypeIds: string[];
  journalTabTypeIds: string[];
  /** Whether the user explicitly saved custom journalTabTypeIds (so an empty list stays empty). */
  hasExplicitJournalTabs: boolean;
}

interface CachedWorkspaceModel extends WorkspaceModelSettings {
  hasExplicitJournalTabs?: boolean;
}

export function loadCachedWorkspaceModel(): CachedWorkspaceModel | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CachedWorkspaceModel>;
    return {
      journalTypeId: typeof parsed.journalTypeId === "string" ? parsed.journalTypeId : "",
      communicationTypeId:
        typeof parsed.communicationTypeId === "string" ? parsed.communicationTypeId : "",
      contactTypeIds: Array.isArray(parsed.contactTypeIds)
        ? parsed.contactTypeIds.filter((s): s is string => typeof s === "string")
        : [],
      journalTabTypeIds: Array.isArray(parsed.journalTabTypeIds)
        ? parsed.journalTabTypeIds.filter((s): s is string => typeof s === "string")
        : [],
      hasExplicitJournalTabs: Boolean(parsed.hasExplicitJournalTabs),
    };
  } catch {
    return null;
  }
}

export function saveCachedWorkspaceModel(
  model: WorkspaceModelSettings,
  hasExplicitJournalTabs = true,
): void {
  try {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ ...model, hasExplicitJournalTabs }),
    );
    window.dispatchEvent(new CustomEvent(WORKSPACE_MODEL_CHANGED_EVENT));
  } catch {
    // ignore storage errors
  }
}

/**
 * Resolves effective semantic roles (Journal, Communication, Contact-capable types, Journal day tabs)
 * from stored config + smart defaults matching the user's current workspace types.
 */
export function resolveWorkspaceModel(
  types: EntityRefBadge[],
  stored?: WorkspaceModelSettings | null,
): ResolvedWorkspaceModel {
  const cached = stored ?? loadCachedWorkspaceModel();
  const validIds = new Set(types.map((t) => t.id));

  const pickByNames = (names: string[]): string =>
    types.find((t) => names.includes(t.title.trim().toLowerCase()))?.id ?? "";

  const journalTypeId =
    cached?.journalTypeId && validIds.has(cached.journalTypeId)
      ? cached.journalTypeId
      : pickByNames(DEFAULT_JOURNAL_NAMES);

  const communicationTypeId =
    cached?.communicationTypeId && validIds.has(cached.communicationTypeId)
      ? cached.communicationTypeId
      : pickByNames(DEFAULT_COMM_NAMES);

  const storedContacts = (cached?.contactTypeIds ?? []).filter((id) => validIds.has(id));
  const contactTypeIds =
    storedContacts.length > 0
      ? storedContacts
      : types
          .filter((t) => DEFAULT_CONTACT_NAMES.includes(t.title.trim().toLowerCase()))
          .map((t) => t.id);

  const storedTabs = (cached?.journalTabTypeIds ?? []).filter((id) => validIds.has(id));
  const hasExplicit = Boolean(
    (cached as CachedWorkspaceModel | null)?.hasExplicitJournalTabs ||
      (cached?.journalTabTypeIds && cached.journalTabTypeIds.length > 0),
  );
  const journalTabTypeIds = hasExplicit
    ? storedTabs
    : communicationTypeId
      ? [communicationTypeId]
      : [];

  return {
    journalTypeId,
    communicationTypeId,
    contactTypeIds,
    journalTabTypeIds,
    hasExplicitJournalTabs: hasExplicit,
  };
}
