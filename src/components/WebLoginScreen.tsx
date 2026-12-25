import { useState, type FormEvent } from "react";
import { KeyRound } from "lucide-react";
import { api, setWebToken } from "../api";
import { useI18n } from "../i18n";

interface WebLoginScreenProps {
  initialError?: string | null;
  onAuthenticated: () => void;
}

export function WebLoginScreen({ initialError, onAuthenticated }: WebLoginScreenProps) {
  const { locale, setLocale, tx } = useI18n();
  const [token, setToken] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(initialError ?? null);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const cleaned = token.trim();
    if (!cleaned || loading) return;
    setLoading(true);
    setError(null);
    try {
      await api.verifyWebToken(cleaned);
      setWebToken(cleaned);
      onAuthenticated();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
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
