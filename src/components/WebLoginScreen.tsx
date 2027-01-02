import { useState, type FormEvent } from "react";
import { KeyRound, Layers, Trash2 } from "lucide-react";
import { api, setWebToken } from "../api";
import { useI18n } from "../i18n";
import {
  loadWorkspaceProfiles,
  removeWorkspaceProfile,
  upsertWorkspaceProfile,
  type WorkspaceProfile,
} from "../utils/workspaceProfiles";

interface WebLoginScreenProps {
  initialError?: string | null;
  onAuthenticated: () => void;
}

export function WebLoginScreen({ initialError, onAuthenticated }: WebLoginScreenProps) {
  const { locale, setLocale, tx } = useI18n();
  const [token, setToken] = useState("");
  const [workspaceName, setWorkspaceName] = useState("");
  const [profiles, setProfiles] = useState<WorkspaceProfile[]>(() => loadWorkspaceProfiles());
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(initialError ?? null);

  const loginWithToken = async (rawToken: string, customLabel?: string) => {
    const cleaned = rawToken.trim();
    if (!cleaned || loading) return;
    setLoading(true);
    setError(null);
    try {
      await api.verifyWebToken(cleaned);
      const wsInfo = await api.getCurrentWorkspaceInfo(cleaned);
      const label = customLabel?.trim() || wsInfo?.label || "Standard";
      setProfiles(upsertWorkspaceProfile(label, cleaned, wsInfo?.id));
      setWebToken(cleaned);
      onAuthenticated();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    await loginWithToken(token, workspaceName);
  };

  return (
    <div className="login-shell">
      <form className="login-card" onSubmit={handleSubmit}>
        <div className="login-brand" style={{ justifyContent: "space-between", width: "100%" }}>
          <div style={{ display: "flex", alignItems: "center", gap: "0.75rem" }}>
            <img src="/seshat-icon.png" alt="Seshat" width={52} height={52} className="login-icon" />
            <div>
              <h1 style={{ margin: 0, fontSize: "1.35rem", letterSpacing: "-0.02em" }}>Seshat Web</h1>
              <p style={{ margin: "0.15rem 0 0", fontSize: "0.84rem", color: "var(--text-muted)" }}>
                {tx(
                  "Objekte, Notizen & bitemporale Facts — live synchronisiert",
                  "Objects, notes & bitemporal facts — live synced",
                )}
              </p>
            </div>
          </div>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => setLocale(locale === "de" ? "en" : "de")}
            title={locale === "de" ? "Switch to English" : "Auf Deutsch wechseln"}
          >
            {locale === "de" ? "EN" : "DE"}
          </button>
        </div>

        {profiles.length > 0 && (
          <div className="field">
            <label>
              <Layers size={13} style={{ display: "inline", verticalAlign: "-2px", marginInlineEnd: "4px" }} />
              {tx("Gespeicherte Workspaces", "Saved workspaces")}
            </label>
            <div className="ws-profile-list">
              {profiles.map((p) => (
                <div key={p.id} className="ws-profile-chip">
                  <button
                    type="button"
                    className="ws-profile-btn"
                    disabled={loading}
                    onClick={() => loginWithToken(p.token, p.label)}
                  >
                    <span>{p.label}</span>
                  </button>
                  <button
                    type="button"
                    className="icon-btn"
                    aria-label={tx("Workspace entfernen", "Remove workspace")}
                    title={tx("Aus Liste entfernen", "Remove from list")}
                    onClick={() => setProfiles(removeWorkspaceProfile(p.id))}
                  >
                    <Trash2 size={12} />
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}

        <div className="field">
          <label htmlFor="web-token-input">
            <KeyRound size={13} style={{ display: "inline", verticalAlign: "-2px", marginInlineEnd: "4px" }} />
            {tx("Sync-Token", "Sync token")} (<code>SESHAT_SYNC_TOKEN</code>)
          </label>
          <input
            id="web-token-input"
            className="input"
            type="password"
            value={token}
            onChange={(e) => setToken(e.target.value)}
            placeholder={tx("SESHAT_SYNC_TOKEN eingeben…", "Enter SESHAT_SYNC_TOKEN…")}
            autoFocus
            required
          />
        </div>

        <div className="field">
          <label htmlFor="web-ws-label">
            {tx("Workspace-Name (optional, für Multi-Workspace)", "Workspace name (optional, for multi-workspace)")}
          </label>
          <input
            id="web-ws-label"
            className="input"
            type="text"
            value={workspaceName}
            onChange={(e) => setWorkspaceName(e.target.value)}
            placeholder={tx("z. B. Privat, Arbeit, Familie…", "e.g. Personal, Work, Family…")}
          />
        </div>

        {error && (
          <div className="sync-banner" data-kind="err">
            {error}
          </div>
        )}

        <button type="submit" className="btn btn-primary" disabled={loading || !token.trim()}>
          {loading ? tx("Prüfe Token…", "Checking token…") : tx("Anmelden", "Sign in")}
        </button>
      </form>
    </div>
  );
}
