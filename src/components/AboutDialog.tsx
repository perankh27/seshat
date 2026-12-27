import { Coffee, ExternalLink } from "lucide-react";
import { api } from "../api";
import { SUPPORT_CONFIG } from "../config/support";
import { useI18n } from "../i18n";
import { ModalDialog } from "./ModalDialog";
import type { SyncStatus } from "../types";

interface AboutDialogProps {
  open: boolean;
  isDesktop: boolean;
  entityCount: number;
  typeCount: number;
  predicateCount: number;
  syncStatus: SyncStatus | null;
  appUpdateVersion?: string | null;
  onCheckAppUpdates?: () => void;
  pwaUpdateVersion?: string | null;
  pwaChecking?: boolean;
  pwaUpdating?: boolean;
  pwaCheckMessage?: string | null;
  onCheckPwaUpdate?: () => void;
  onApplyPwaUpdate?: () => void;
  onClose: () => void;
}

export function AboutDialog({
  open,
  isDesktop,
  entityCount,
  typeCount,
  predicateCount,
  syncStatus,
  appUpdateVersion = null,
  onCheckAppUpdates,
  pwaUpdateVersion = null,
  pwaChecking = false,
  pwaUpdating = false,
  pwaCheckMessage = null,
  onCheckPwaUpdate,
  onApplyPwaUpdate,
  onClose,
}: AboutDialogProps) {
  const { locale, setLocale, tx } = useI18n();
  const syncConfigured = Boolean(
    syncStatus && (syncStatus.serverUrl || syncStatus.lanUrl) && syncStatus.hasToken,
  );

  let syncText = isDesktop
    ? tx("Nur lokal (nicht konfiguriert)", "Local only (not configured)")
    : tx("Verbunden mit Web-API", "Connected to Web API");
  if (isDesktop && syncConfigured && syncStatus) {
    syncText = syncStatus.lastError
      ? `${tx("Fehler", "Error")} (${syncStatus.lastError})`
      : syncStatus.pendingOps > 0
        ? tx(`Verbunden (${syncStatus.pendingOps} ausstehend)`, `Connected (${syncStatus.pendingOps} pending)`)
        : tx("Synchronisiert", "Synced");
  }

  return (
    <ModalDialog open={open} onClose={onClose} title={tx("Über Seshat", "About Seshat")} className="about-dialog">
      <div className="dialog-body about-dialog-body">
        <div className="about-hero">
          <img src="/seshat-icon.png" alt="Seshat" width={56} height={56} className="about-icon" />
          <div className="about-title-block">
            <h2 className="about-name">Seshat</h2>
            <div className="about-version-pill">Version {__APP_VERSION__}</div>
            <p className="about-tagline">
              {tx(
                "Local-first Wissens-, Notiz- und bitemporales Fact-Protokoll-System",
                "Local-first knowledge, notes, and bitemporal fact-tracking workspace",
              )}
            </p>
          </div>
        </div>

        <dl className="about-meta">
          <div className="about-meta-row">
            <dt>{tx("Laufzeit", "Runtime")}</dt>
            <dd>{isDesktop ? "Tauri 2 Desktop (Rust + SQLite)" : "Web-UI / PWA"}</dd>
          </div>
          <div className="about-meta-row">
            <dt>Workspace</dt>
            <dd>
              {entityCount} {tx("Objekte", "objects")} · {typeCount} {tx("Typen", "types")} · {predicateCount} {tx("Eigenschaften", "properties")}
            </dd>
          </div>
          <div className="about-meta-row">
            <dt>{tx("Synchronisation", "Sync")}</dt>
            <dd>{syncText}</dd>
          </div>
          <div className="about-meta-row">
            <dt>{tx("Lizenz", "License")}</dt>
            <dd>{SUPPORT_CONFIG.licenseName}</dd>
          </div>
          <div className="about-meta-row">
            <dt>{tx("Sprache", "Language")}</dt>
            <dd style={{ display: "flex", gap: "0.35rem" }}>
              <button
                type="button"
                className={locale === "de" ? "pill pill-active" : "pill pill-toggle"}
                onClick={() => setLocale("de")}
              >
                Deutsch
              </button>
              <button
                type="button"
                className={locale === "en" ? "pill pill-active" : "pill pill-toggle"}
                onClick={() => setLocale("en")}
              >
                English
              </button>
            </dd>
          </div>
        </dl>

        {(SUPPORT_CONFIG.koFiUrl || SUPPORT_CONFIG.repoUrl) && (
          <div className="help-support-actions">
            {SUPPORT_CONFIG.koFiUrl && (
              <a
                href={SUPPORT_CONFIG.koFiUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="btn btn-sm help-support-btn"
                onClick={(e) => {
                  e.preventDefault();
                  api.openExternalUrl(SUPPORT_CONFIG.koFiUrl).catch(() => {});
                }}
              >
                <Coffee size={14} />
                <span>Buy me a coffee</span>
                <ExternalLink size={12} />
              </a>
            )}
            {SUPPORT_CONFIG.repoUrl && (
              <a
                href={SUPPORT_CONFIG.repoUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="btn btn-sm"
                onClick={(e) => {
                  e.preventDefault();
                  api.openExternalUrl(SUPPORT_CONFIG.repoUrl).catch(() => {});
                }}
              >
                <span>GitHub</span>
                <ExternalLink size={12} />
              </a>
            )}
          </div>
        )}

        {onCheckAppUpdates && (
          <div className="about-pwa-box">
            <div className="about-pwa-actions">
              <button
                type="button"
                className={appUpdateVersion ? "btn btn-primary btn-sm" : "btn btn-sm"}
                onClick={() => {
                  onClose();
                  onCheckAppUpdates();
                }}
              >
                {appUpdateVersion
                  ? tx(`Update verfügbar (v${appUpdateVersion})…`, `Update available (v${appUpdateVersion})…`)
                  : tx("Nach App-Updates suchen (GitHub)…", "Check for app updates (GitHub)…")}
              </button>
            </div>
          </div>
        )}

        {!isDesktop && (onCheckPwaUpdate || onApplyPwaUpdate) && (
          <div className="about-pwa-box">
            {pwaCheckMessage && <div className="about-pwa-msg">{pwaCheckMessage}</div>}
            <div className="about-pwa-actions">
              {onCheckPwaUpdate && (
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={pwaChecking}
                  onClick={onCheckPwaUpdate}
                >
                  {pwaChecking ? tx("Prüfe…", "Checking…") : tx("Nach Updates suchen", "Check for updates")}
                </button>
              )}
              {onApplyPwaUpdate && (
                <button
                  type="button"
                  className={pwaUpdateVersion ? "btn btn-primary btn-sm" : "btn btn-sm"}
                  disabled={pwaUpdating}
                  onClick={onApplyPwaUpdate}
                >
                  {pwaUpdating
                    ? tx("Aktualisiere…", "Updating…")
                    : pwaUpdateVersion
                      ? tx(`Jetzt aktualisieren (v${pwaUpdateVersion})`, `Update now (v${pwaUpdateVersion})`)
                      : tx("App neu laden", "Reload app")}
                </button>
              )}
            </div>
          </div>
        )}
      </div>
      <div className="dialog-footer">
        <button type="button" className="btn btn-primary" onClick={onClose}>
          OK
        </button>
      </div>
    </ModalDialog>
  );
}
