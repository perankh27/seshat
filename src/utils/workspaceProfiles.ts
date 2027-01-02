// Client-side saved Workspace profiles for quick multi-workspace switching in Web/PWA

export interface WorkspaceProfile {
  id: string;
  label: string;
  token: string;
  serverWorkspaceId?: string;
}

const PROFILES_KEY = "seshat_workspace_profiles_v1";

export function loadWorkspaceProfiles(): WorkspaceProfile[] {
  try {
    const raw = localStorage.getItem(PROFILES_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (p): p is WorkspaceProfile =>
        Boolean(p && typeof p.id === "string" && typeof p.label === "string" && typeof p.token === "string"),
    );
  } catch {
    return [];
  }
}

export function saveWorkspaceProfiles(profiles: WorkspaceProfile[]): void {
  try {
    localStorage.setItem(PROFILES_KEY, JSON.stringify(profiles));
  } catch {
    // ignore
  }
}

export function upsertWorkspaceProfile(label: string, token: string, serverWorkspaceId?: string): WorkspaceProfile[] {
  const cleanToken = token.trim();
  const cleanLabel = label.trim() || serverWorkspaceId || "Workspace";
  if (!cleanToken) return loadWorkspaceProfiles();
  const existing = loadWorkspaceProfiles();
  const idx = existing.findIndex((p) => p.token === cleanToken);
  if (idx >= 0) {
    existing[idx] = {
      ...existing[idx],
      label: cleanLabel,
      serverWorkspaceId: serverWorkspaceId ?? existing[idx].serverWorkspaceId,
    };
  } else {
    existing.push({
      id: `ws-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      label: cleanLabel,
      token: cleanToken,
      serverWorkspaceId,
    });
  }
  saveWorkspaceProfiles(existing);
  return existing;
}

export function removeWorkspaceProfile(id: string): WorkspaceProfile[] {
  const next = loadWorkspaceProfiles().filter((p) => p.id !== id);
  saveWorkspaceProfiles(next);
  return next;
}
