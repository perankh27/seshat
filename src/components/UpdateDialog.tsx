import {
  CheckCircle2,
  Download,
  ExternalLink,
  Info,
  Loader2,
  RefreshCw,
  Rocket,
  Sparkles,
} from "lucide-react";
import { api } from "../api";
import { getIntlLocale, useI18n } from "../i18n";
import type { AppUpdateInfo, UpdateProgressEvent } from "../types";
import { ModalDialog } from "./ModalDialog";

const UPDATE_PREFS_KEY = "seshat_update_prefs_v1";

export interface UpdatePrefs {
  autoCheckOnStart: boolean;
  autoInstallOnStart: boolean;
  skippedVersion: string | null;
}

export const DEFAULT_UPDATE_PREFS: UpdatePrefs = {
  autoCheckOnStart: true,
  autoInstallOnStart: false,
  skippedVersion: null,
};

export function loadUpdatePrefs(): UpdatePrefs {
  try {
    const raw = localStorage.getItem(UPDATE_PREFS_KEY);
    if (!raw) return { ...DEFAULT_UPDATE_PREFS };
    const parsed = JSON.parse(raw) as Partial<UpdatePrefs>;
    return {
      autoCheckOnStart:
        typeof parsed.autoCheckOnStart === "boolean"
          ? parsed.autoCheckOnStart
          : DEFAULT_UPDATE_PREFS.autoCheckOnStart,
      autoInstallOnStart:
        typeof parsed.autoInstallOnStart === "boolean"
          ? parsed.autoInstallOnStart
          : DEFAULT_UPDATE_PREFS.autoInstallOnStart,
      skippedVersion:
        typeof parsed.skippedVersion === "string" && parsed.skippedVersion.trim()
          ? parsed.skippedVersion.trim()
          : null,
    };
  } catch {
    return { ...DEFAULT_UPDATE_PREFS };
  }
}

export function saveUpdatePrefs(prefs: UpdatePrefs): void {
  try {
    localStorage.setItem(UPDATE_PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // ignore storage errors
  }
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

interface UpdateDialogProps {
  open: boolean;
  isDesktop: boolean;
  checking: boolean;
  installing: boolean;
  info: AppUpdateInfo | null;
  error: string | null;
  progress: UpdateProgressEvent | null;
  prefs: UpdatePrefs;
  onChangePrefs: (next: UpdatePrefs) => void;
  onCheckNow: () => void;
  onInstallNow: () => void;
  onSkipVersion: (version: string) => void;
  onClose: () => void;
}

export function UpdateDialog({
  open,
  isDesktop,
  checking,
  installing,
  info,
  error,
  progress,
  prefs,
  onChangePrefs,
  onCheckNow,
  onInstallNow,
  onSkipVersion,
  onClose,
}: UpdateDialogProps) {
  const { locale, tx } = useI18n();

  const publishedDate = info?.publishedAt
    ? new Intl.DateTimeFormat(getIntlLocale(locale), {
        day: "2-digit",
        month: "long",
        year: "numeric",
      }).format(new Date(info.publishedAt))
    : null;

  const pct =
    progress && progress.total && progress.total > 0
      ? Math.min(100, Math.round((progress.downloaded / progress.total) * 100))
      : null;

  const progressLabel = (() => {
    if (!progress) return tx("Bereite Update vor…", "Preparing update…");
    switch (progress.phase) {
      case "checking":
        return tx("Prüfe signiertes Update-Manifest…", "Verifying signed update manifest…");
      case "downloading":
        if (progress.total && progress.total > 0) {
          return tx(
            `Lade Update herunter… ${pct ?? 0}% (${formatBytes(progress.downloaded)} / ${formatBytes(progress.total)})`,
            `Downloading update… ${pct ?? 0}% (${formatBytes(progress.downloaded)} / ${formatBytes(progress.total)})`,
          );
        }
        return tx(
          `Lade Update herunter… (${formatBytes(progress.downloaded)})`,
          `Downloading update… (${formatBytes(progress.downloaded)})`,
        );
      case "installing":
        return tx("Installiere Update & prüfe Signatur…", "Installing update & verifying signature…");
      case "restarting":
        return tx("Starte Seshat neu…", "Restarting Seshat…");
    }
  })();

  return (
    <ModalDialog
      open={open}
      onClose={installing ? () => {} : onClose}
      title={tx("Software-Updates (GitHub Releases)", "Software Updates (GitHub Releases)")}
      className="update-dialog"
    >
      <div className="dialog-body update-dialog-body">
        {checking && (
          <div className="update-status-card" data-tone="info">
            <Loader2 size={20} className="spin" />
            <div>
              <strong>
                {tx(
                  "Suche nach der neuesten stabilen Version…",
                  "Checking for the latest stable release…",
                )}
              </strong>
              <p>
                {tx(
                  `Installiert: v${__APP_VERSION__} · Quelle: GitHub Stable Releases`,
                  `Installed: v${__APP_VERSION__} · Source: GitHub Stable Releases`,
                )}
              </p>
            </div>
          </div>
        )}

        {!checking && error && (
          <div className="update-status-card" data-tone="error">
            <Info size={20} />
            <div>
              <strong>{tx("Update-Prüfung fehlgeschlagen", "Update check failed")}</strong>
              <p>{error}</p>
            </div>
          </div>
        )}

        {!checking && !error && info && info.status === "no_published_release" && (
          <div className="update-status-card" data-tone="info">
            <CheckCircle2 size={20} />
            <div>
              <strong>
                {tx(
                  `Aktuell installiert: v${info.currentVersion}`,
                  `Currently installed: v${info.currentVersion}`,
                )}
              </strong>
              <p>
                {tx(
                  "Auf GitHub ist aktuell noch kein veröffentlichtes Stable-Release hinterlegt (Entwürfe & Pre-Releases werden bewusst ignoriert).",
                  "No published stable release is available on GitHub yet (drafts and prereleases are intentionally ignored).",
                )}
              </p>
            </div>
          </div>
        )}

        {!checking && !error && info && info.status === "up_to_date" && (
          <div className="update-status-card" data-tone="ok">
            <CheckCircle2 size={20} />
            <div>
              <strong>
                {tx(
                  `Seshat ist auf dem neuesten Stand (v${info.currentVersion})`,
                  `Seshat is up to date (v${info.currentVersion})`,
                )}
              </strong>
              <p>
                {info.latestVersion
                  ? tx(
                      `Neuestes stabiles Release auf GitHub: v${info.latestVersion}${publishedDate ? ` (${publishedDate})` : ""}`,
                      `Latest stable release on GitHub: v${info.latestVersion}${publishedDate ? ` (${publishedDate})` : ""}`,
                    )
                  : tx("Du nutzt bereits die aktuelle stabile Version.", "You are already on the latest stable version.")}
              </p>
            </div>
          </div>
        )}

        {!checking && !error && info && info.status === "update_available" && (
          <>
            <div className="update-status-card" data-tone="update">
              <Sparkles size={20} />
              <div>
                <strong>
                  {tx(
                    `Neues stabiles Release verfügbar: v${info.latestVersion}`,
                    `New stable release available: v${info.latestVersion}`,
                  )}
                </strong>
                <p>
                  {tx(
                    `Installiert: v${info.currentVersion} → Neu: v${info.latestVersion}${publishedDate ? ` · Veröffentlicht am ${publishedDate}` : ""}`,
                    `Installed: v${info.currentVersion} → New: v${info.latestVersion}${publishedDate ? ` · Published ${publishedDate}` : ""}`,
                  )}
                </p>
              </div>
            </div>

            {info.releaseNotes && (
              <div className="update-notes-box">
                <div className="update-notes-head">
                  {info.releaseName || `Release v${info.latestVersion}`}
                </div>
                <pre className="update-notes-body">{info.releaseNotes}</pre>
              </div>
            )}

            {info.autoInstallNote && !info.canAutoInstall && (
              <div className="update-hint-box">
                <Info size={14} />
                <span>{info.autoInstallNote}</span>
              </div>
            )}
          </>
        )}

        {installing && (
          <div className="update-progress-box" role="status" aria-live="polite">
            <div className="update-progress-label">
              <Loader2 size={14} className="spin" />
              <span>{progressLabel}</span>
            </div>
            <div className="update-progress-track">
              <div
                className="update-progress-fill"
                style={{ width: pct !== null ? `${pct}%` : "100%" }}
                data-indeterminate={pct === null ? "true" : "false"}
              />
            </div>
          </div>
        )}

        <div className="update-prefs-box">
          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={prefs.autoCheckOnStart}
              disabled={installing}
              onChange={(e) =>
                onChangePrefs({
                  ...prefs,
                  autoCheckOnStart: e.target.checked,
                  autoInstallOnStart: e.target.checked ? prefs.autoInstallOnStart : false,
                })
              }
            />
            <span>
              <strong>
                {tx(
                  "Beim Start automatisch nach neuen Stable-Releases suchen",
                  "Automatically check for new stable releases on startup",
                )}
              </strong>
              <small style={{ display: "block", color: "var(--text-muted)" }}>
                {tx(
                  "Prüft nur offizielle Stable-Releases von GitHub (keine Drafts oder Pre-Releases).",
                  "Checks only official stable GitHub releases (ignores drafts and prereleases).",
                )}
              </small>
            </span>
          </label>

          {isDesktop && (
            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={prefs.autoInstallOnStart}
                disabled={installing || !prefs.autoCheckOnStart}
                onChange={(e) =>
                  onChangePrefs({
                    ...prefs,
                    autoInstallOnStart: e.target.checked,
                  })
                }
              />
              <span>
                <strong>
                  {tx(
                    "Updates beim Start automatisch herunterladen & installieren",
                    "Automatically download & install updates on startup",
                  )}
                </strong>
                <small style={{ display: "block", color: "var(--text-muted)" }}>
                  {tx(
                    "Installiert signierte Updates auf Windows, macOS & Linux-AppImage automatisch und startet Seshat neu.",
                    "Automatically installs signed updates on Windows, macOS & Linux AppImage and restarts Seshat.",
                  )}
                </small>
              </span>
            </label>
          )}
        </div>
      </div>

      <div className="dialog-footer update-dialog-footer">
        <button
          type="button"
          className="btn"
          disabled={checking || installing}
          onClick={onCheckNow}
        >
          <RefreshCw size={14} className={checking ? "spin" : undefined} />
          <span>{tx("Erneut prüfen", "Check again")}</span>
        </button>

        {info?.releaseUrl && (
          <button
            type="button"
            className="btn"
            disabled={installing}
            onClick={() => api.openExternalUrl(info.releaseUrl).catch(() => {})}
          >
            <ExternalLink size={14} />
            <span>GitHub</span>
          </button>
        )}

        {info?.updateAvailable && info.latestVersion && !installing && (
          <button
            type="button"
            className="btn"
            onClick={() => {
              onSkipVersion(info.latestVersion!);
              onClose();
            }}
          >
            {tx("Version überspringen", "Skip version")}
          </button>
        )}

        <div style={{ marginInlineStart: "auto", display: "flex", gap: "0.45rem" }}>
          {info?.updateAvailable && info.canAutoInstall && (
            <button
              type="button"
              className="btn btn-primary"
              disabled={installing || checking}
              onClick={onInstallNow}
            >
              <Rocket size={14} />
              <span>
                {installing
                  ? tx("Installiere…", "Installing…")
                  : tx("Jetzt installieren & neu starten", "Install & restart now")}
              </span>
            </button>
          )}

          {info?.updateAvailable && !info.canAutoInstall && info.downloadUrl && (
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => api.openExternalUrl(info.downloadUrl!).catch(() => {})}
            >
              <Download size={14} />
              <span>
                {info.downloadFilename
                  ? tx(`Herunterladen (${info.downloadFilename})`, `Download (${info.downloadFilename})`)
                  : tx("Update herunterladen", "Download update")}
              </span>
            </button>
          )}

          <button type="button" className="btn" disabled={installing} onClick={onClose}>
            {tx("Schließen", "Close")}
          </button>
        </div>
      </div>
    </ModalDialog>
  );
}
