import { useCallback, useEffect, useState } from "react";
import { CloudOff, Layers, Loader2, RefreshCw, Wifi } from "lucide-react";
import { api, getWebToken, isTauriRuntime, setWebToken } from "../api";
import { useI18n } from "../i18n";
import { countOfflineOutbox, OFFLINE_EVENT } from "../utils/offlineCache";
import { loadWorkspaceProfiles, type WorkspaceProfile } from "../utils/workspaceProfiles";

interface OfflineStatusBarProps {
  onSynced?: () => Promise<void>;
  onWorkspaceSwitched?: () => Promise<void>;
}

export function OfflineStatusBar({ onSynced, onWorkspaceSwitched }: OfflineStatusBarProps) {
  const { tx } = useI18n();
  const isDesktop = isTauriRuntime();
  const [online, setOnline] = useState<boolean>(() =>
    typeof navigator === "undefined" ? true : navigator.onLine !== false,
  );
  const [pendingCount, setPendingCount] = useState(0);
  const [flushing, setFlushing] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [profiles, setProfiles] = useState<WorkspaceProfile[]>(() => loadWorkspaceProfiles());
  const [activeWsLabel, setActiveWsLabel] = useState<string | null>(null);
  const [multiWorkspace, setMultiWorkspace] = useState(false);

  const refreshCount = useCallback(async () => {
    if (isDesktop) return;
    const n = await countOfflineOutbox();
    setPendingCount(n);
  }, [isDesktop]);

  const handleFlush = useCallback(async () => {
    if (isDesktop || flushing) return;
    setFlushing(true);
    setNotice(null);
    try {
      const res = await api.flushOfflineQueue();
      setPendingCount(res.remaining);
      if (res.flushed > 0) {
        setNotice(
          tx(
            `${res.flushed} Offline-Änderung(en) synchronisiert ✓`,
            `Synced ${res.flushed} offline change(s) ✓`,
          ),
        );
        await onSynced?.();
        window.setTimeout(() => setNotice(null), 4000);
      } else if (res.lastError) {
        setNotice(res.lastError);
      }
    } finally {
      setFlushing(false);
    }
  }, [isDesktop, flushing, tx, onSynced]);

  useEffect(() => {
    if (isDesktop) return;
    void refreshCount();
    api.getCurrentWorkspaceInfo().then((info) => {
      if (info) {
        setActiveWsLabel(info.label);
        setMultiWorkspace(info.multiWorkspace);
      }
    });
    const onOnline = () => {
      setOnline(true);
      void handleFlush();
    };
    const onOffline = () => setOnline(false);
    const onQueueChange = () => {
      void refreshCount();
    };
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    window.addEventListener(OFFLINE_EVENT, onQueueChange);
    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
      window.removeEventListener(OFFLINE_EVENT, onQueueChange);
    };
  }, [isDesktop, refreshCount, handleFlush]);

  if (isDesktop) return null;

  const currentToken = getWebToken().trim();
  const showWorkspaceBar = multiWorkspace && profiles.length > 1;
  const showBar = !online || pendingCount > 0 || Boolean(notice) || showWorkspaceBar;
  if (!showBar) return null;

  return (
    <div
      className="offline-status-bar"
      data-offline={!online ? "true" : "false"}
      role="status"
      aria-live="polite"
    >
      <div className="offline-status-left">
        {!online ? (
          <>
            <CloudOff size={14} />
            <span>
              {tx(
                "Offline-Modus (lokaler Cache aktiv)",
                "Offline mode (local cache active)",
              )}
            </span>
          </>
        ) : pendingCount > 0 ? (
          <>
            <Wifi size={14} />
            <span>
              {tx(
                `${pendingCount} ausstehende Offline-Änderung(en)`,
                `${pendingCount} pending offline change(s)`,
              )}
            </span>
          </>
        ) : notice ? (
          <span>{notice}</span>
        ) : (
          <>
            <Layers size={14} />
            <span>
              {tx("Workspace:", "Workspace:")} <strong>{activeWsLabel ?? "Standard"}</strong>
            </span>
          </>
        )}

        {!online && pendingCount > 0 && (
          <span className="offline-pending-pill">
            {pendingCount} {tx("vorgemerkt", "queued")}
          </span>
        )}
      </div>

      <div className="offline-status-right">
        {online && pendingCount > 0 && (
          <button
            type="button"
            className="btn btn-sm btn-primary"
            disabled={flushing}
            onClick={() => handleFlush().catch(() => {})}
          >
            {flushing ? <Loader2 size={12} className="spin" /> : <RefreshCw size={12} />}
            {tx("Jetzt synchronisieren", "Sync now")}
          </button>
        )}

        {showWorkspaceBar && (
          <select
            className="select offline-ws-select"
            aria-label={tx("Workspace wechseln", "Switch workspace")}
            value={profiles.find((p) => p.token === currentToken)?.id ?? ""}
            onChange={async (e) => {
              const chosen = profiles.find((p) => p.id === e.target.value);
              if (!chosen) return;
              setWebToken(chosen.token);
              setProfiles(loadWorkspaceProfiles());
              await onWorkspaceSwitched?.();
            }}
          >
            {profiles.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </select>
        )}
      </div>
    </div>
  );
}
