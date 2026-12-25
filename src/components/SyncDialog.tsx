import { useEffect, useRef, useState, type FormEvent } from "react";
import { CheckCircle2, Cloud, RefreshCw, Wifi } from "lucide-react";
import { api } from "../api";
import { useI18n } from "../i18n";
import type { SyncRunResult, SyncStatus } from "../types";
import { formatDateTime } from "../utils/format";
import { ModalDialog } from "./ModalDialog";

interface SyncDialogProps {
  open: boolean;
  status: SyncStatus | null;
  syncing: boolean;
  onClose: () => void;
  onStatusUpdated: (status: SyncStatus) => void;
  onTriggerSync: () => Promise<SyncRunResult | undefined>;
}

function normalizeUrlInput(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (!trimmed) return "";
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return `https://${trimmed}`;
}

export function SyncDialog({
  open,
  status,
  syncing,
  onClose,
  onStatusUpdated,
  onTriggerSync,
}: SyncDialogProps) {
  const { tx } = useI18n();
  const [serverUrl, setServerUrl] = useState("");
  const [lanUrl, setLanUrl] = useState("");
  const [token, setToken] = useState("");
  const [autoSync, setAutoSync] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: "ok" | "err" | "info"; text: string } | null>(
    null,
  );
  const wasOpenRef = useRef(false);

  // Only initialize form fields & clear feedback when the dialog transitions from closed -> open
  useEffect(() => {
    if (open && !wasOpenRef.current && status) {
      setServerUrl(status.serverUrl);
      setLanUrl(status.lanUrl);
      setToken("");
      setAutoSync(status.autoSync);
      setFeedback(null);
    }
    wasOpenRef.current = open;
  }, [open, status]);

  const handleSaveAndSync = async (e: FormEvent) => {
    e.preventDefault();
    const normServer = normalizeUrlInput(serverUrl);
    const normLan = lanUrl.trim()
      ? /^https?:\/\//i.test(lanUrl.trim())
        ? lanUrl.trim().replace(/\/+$/, "")
        : `http://${lanUrl.trim().replace(/\/+$/, "")}`
      : "";

    setServerUrl(normServer);
    setLanUrl(normLan);
    setSaving(true);
    setFeedback({ kind: "info", text: tx("Speichere Konfiguration…", "Saving configuration…") });

    try {
      const updated = await api.saveSyncConfig({
        serverUrl: normServer,
        lanUrl: normLan,
        token: token.trim(),
        autoSync,
      });
      onStatusUpdated(updated);
      setToken("");

      const readyToSync = Boolean((updated.serverUrl || updated.lanUrl) && updated.hasToken);
      if (readyToSync) {
        setFeedback({ kind: "info", text: tx("Gespeichert — synchronisiere mit dem Server…", "Saved — syncing with server…") });
        const res = await onTriggerSync();
        if (res) {
          setFeedback({
            kind: "ok",
            text: tx(
              `Verbunden & synchronisiert: ${res.pushed} gesendet, ${res.pulled} empfangen · Seq #${res.latestSeq}`,
              `Connected & synced: ${res.pushed} pushed, ${res.pulled} pulled · Seq #${res.latestSeq}`,
            ),
          });
        } else {
          setFeedback({ kind: "ok", text: tx("Konfiguration gespeichert & synchronisiert.", "Configuration saved & synced.") });
        }
      } else {
        setFeedback({
          kind: "err",
          text: tx(
            "Gespeichert, aber Server-URL oder Sync-Token fehlt noch.",
            "Saved, but server URL or sync token is still missing.",
          ),
        });
      }
    } catch (err) {
      setFeedback({ kind: "err", text: String(err) });
    } finally {
      setSaving(false);
    }
  };

  const handleTest = async () => {
    const normServer = normalizeUrlInput(serverUrl);
    const normLan = lanUrl.trim()
      ? /^https?:\/\//i.test(lanUrl.trim())
        ? lanUrl.trim().replace(/\/+$/, "")
        : `http://${lanUrl.trim().replace(/\/+$/, "")}`
      : "";
    setServerUrl(normServer);
    setLanUrl(normLan);

    if (!normServer && !normLan) {
      setFeedback({ kind: "err", text: tx("Bitte zuerst eine Server-URL eingeben.", "Please enter a server URL first.") });
      return;
    }

    setTesting(true);
    setFeedback({ kind: "info", text: tx(`Prüfe Verbindung zu ${normLan || normServer}…`, `Testing connection to ${normLan || normServer}…`) });
    try {
      const health = await api.testSyncConnection({
        serverUrl: normServer,
        lanUrl: normLan,
        token: token.trim(),
        autoSync,
      });
      setFeedback({
        kind: "ok",
        text: tx(
          `Verbindung OK! Server v${health.version}, Sequenz #${health.latestSeq}.`,
          `Connection OK! Server v${health.version}, seq #${health.latestSeq}.`,
        ),
      });
    } catch (err) {
      setFeedback({ kind: "err", text: String(err) });
    } finally {
      setTesting(false);
    }
  };

  const handleSyncNow = async () => {
    setFeedback({ kind: "info", text: tx("Synchronisiere lokale Änderungen mit dem Server…", "Syncing local changes with server…") });
    try {
      const res = await onTriggerSync();
      if (res) {
        setFeedback({
          kind: "ok",
          text: tx(
            `Synchronisiert: ${res.pushed} gesendet, ${res.pulled} empfangen · Seq #${res.latestSeq}`,
            `Synced: ${res.pushed} pushed, ${res.pulled} pulled · Seq #${res.latestSeq}`,
          ),
        });
      } else {
        setFeedback({ kind: "ok", text: tx("Synchronisierung abgeschlossen.", "Sync completed.") });
      }
    } catch (err) {
      setFeedback({ kind: "err", text: String(err) });
    }
  };

  const configured = Boolean(
    status && (status.serverUrl || status.lanUrl) && status.hasToken,
  );

  const visibleBanner = syncing
    ? { kind: "info" as const, text: tx("Synchronisierung läuft…", "Syncing…") }
    : feedback
      ? feedback
      : status?.lastError
        ? { kind: "err" as const, text: `${tx("Letzter Fehler", "Last error")}: ${status.lastError}` }
        : null;

  return (
    <ModalDialog open={open} onClose={onClose} title={tx("Sync & Eigen-Server (Seshat)", "Sync & Self-Hosted Server")}>
      <form onSubmit={handleSaveAndSync}>
        <div className="dialog-body">
          {status && (
            <div className="stats-strip">
              <div className="stat-box">
                <div className="stat-label">{tx("Ausstehend", "Pending")}</div>
                <div className="stat-val">{status.pendingOps} Ops</div>
              </div>
              <div className="stat-box">
                <div className="stat-label">{tx("Server-Seq", "Server seq")}</div>
                <div className="stat-val">#{status.lastPulledSeq}</div>
              </div>
              <div className="stat-box">
                <div className="stat-label">{tx("Letzter Sync", "Last sync")}</div>
                <div className="stat-val" style={{ fontSize: "0.85rem" }}>
                  {status.lastSyncAt ? formatDateTime(status.lastSyncAt) : tx("Noch nie", "Never")}
                </div>
              </div>
              <div className="stat-box">
                <div className="stat-label">{tx("Geräte-ID", "Device ID")}</div>
                <div className="stat-val" style={{ fontSize: "0.78rem", fontFamily: "var(--font-mono)" }}>
                  {status.deviceId.slice(0, 8)}
                </div>
              </div>
            </div>
          )}

          <div className="form-grid">
            <div className="field field-full">
              <label htmlFor="sync-server-url">
                <Cloud size={13} style={{ display: "inline", verticalAlign: "-2px", marginInlineEnd: "4px" }} />
                {tx("Server-URL (Remote / HTTPS)", "Server URL (Remote / HTTPS)")}
              </label>
              <input
                id="sync-server-url"
                className="input"
                type="text"
                inputMode="url"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                value={serverUrl}
                onChange={(e) => setServerUrl(e.target.value)}
                placeholder="https://seshat.example.com"
              />
            </div>

            <div className="field field-full">
              <label htmlFor="sync-lan-url">
                <Wifi size={13} style={{ display: "inline", verticalAlign: "-2px", marginInlineEnd: "4px" }} />
                {tx("Optionale LAN-URL (600ms WLAN-Fastpath)", "Optional LAN URL (600ms local fastpath)")}
              </label>
              <input
                id="sync-lan-url"
                className="input"
                type="text"
                inputMode="url"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                value={lanUrl}
                onChange={(e) => setLanUrl(e.target.value)}
                placeholder={tx("optional, z. B. http://192.168.1.10:8080", "optional, e.g. http://192.168.1.10:8080")}
              />
            </div>

            <div className="field field-full">
              <label htmlFor="sync-token">
                {tx("Sync-Token", "Sync token")} (<code>SESHAT_SYNC_TOKEN</code>)
              </label>
              <input
                id="sync-token"
                className="input"
                type="password"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                value={token}
                onChange={(e) => setToken(e.target.value)}
                placeholder={
                  status?.hasToken
                    ? tx(
                        "•••••••••••• (gespeichert — leer lassen zum Beibehalten)",
                        "•••••••••••• (saved — leave blank to keep)",
                      )
                    : tx("Token einfügen…", "Paste token…")
                }
              />
            </div>

            <div className="field field-full">
              <label style={{ display: "flex", alignItems: "center", gap: "0.5rem", cursor: "pointer" }}>
                <input
                  type="checkbox"
                  checked={autoSync}
                  onChange={(e) => setAutoSync(e.target.checked)}
                />
                <span>
                  {tx(
                    "Automatisch im Hintergrund & per Live-WebSocket synchronisieren",
                    "Sync automatically in background & via live WebSocket",
                  )}
                </span>
              </label>
            </div>
          </div>

          {status?.activeEndpoint && (
            <div style={{ fontSize: "0.78rem", color: "var(--text-muted)" }}>
              {tx("Aktiver Endpunkt", "Active endpoint")}: <code>{status.activeEndpoint}</code>
            </div>
          )}
        </div>

        {/* Always pinned visibly above buttons on both mobile and desktop */}
        {visibleBanner && (
          <div className="dialog-feedback-bar">
            <div
              className="sync-banner"
              data-kind={visibleBanner.kind}
              style={{ display: "flex", alignItems: "center", gap: "0.5rem" }}
            >
              {(syncing || testing || saving) && visibleBanner.kind === "info" && (
                <RefreshCw size={14} className="spin" style={{ flexShrink: 0 }} />
              )}
              <span>{visibleBanner.text}</span>
            </div>
          </div>
        )}

        <div className="dialog-footer">
          <button
            type="button"
            className="btn"
            disabled={testing || saving || syncing}
            onClick={handleTest}
          >
            <CheckCircle2 size={14} />
            {testing ? tx("Teste…", "Testing…") : tx("Testen", "Test")}
          </button>
          {configured && (
            <button
              type="button"
              className="btn"
              disabled={syncing || saving}
              onClick={handleSyncNow}
            >
              <RefreshCw size={14} className={syncing ? "spin" : undefined} />
              {syncing ? tx("Synce…", "Syncing…") : tx("Jetzt syncen", "Sync now")}
            </button>
          )}
          <button type="submit" className="btn btn-primary" disabled={saving || syncing}>
            {saving ? tx("Synce…", "Syncing…") : tx("Speichern & Syncen", "Save & Sync")}
          </button>
        </div>
      </form>
    </ModalDialog>
  );
}
