import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Check,
  Clock,
  Copy,
  Eye,
  GitCompare,
  History,
  Loader2,
  RotateCcw,
} from "lucide-react";
import { api } from "../api";
import { getIntlLocale, useI18n } from "../i18n";
import type { Entity, EntityRevision } from "../types";
import { computeLineDiff } from "../utils/textDiff";
import { ModalDialog } from "./ModalDialog";
import { ReadOnlyDocView } from "./ReadOnlyDocView";

interface NoteHistoryDialogProps {
  open: boolean;
  entityId: string;
  entityTitle: string;
  entityIcon?: string;
  onClose: () => void;
  onRestored: (entity: Entity) => void;
  onSelectEntity?: (entityId: string) => void;
}

type ViewMode = "diff-current" | "diff-prev" | "preview";

function formatRevTime(iso: string, locale: "de" | "en"): string {
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return iso;
  const now = new Date();
  const sameDay =
    dt.getFullYear() === now.getFullYear() &&
    dt.getMonth() === now.getMonth() &&
    dt.getDate() === now.getDate();
  const intl = getIntlLocale(locale);
  const timePart = new Intl.DateTimeFormat(intl, {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).format(dt);
  if (sameDay) {
    return `${locale === "en" ? "Today" : "Heute"}, ${timePart}`;
  }
  const datePart = new Intl.DateTimeFormat(intl, {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  }).format(dt);
  return `${datePart}, ${timePart}`;
}

/**
 * Coalesces rapid auto-save bursts (< 60s apart on the same device) unless a significant
 * deletion (> 20 chars) or title change occurred, while always preserving the latest and oldest versions.
 */
function compactRevisions(revs: EntityRevision[]): EntityRevision[] {
  if (revs.length <= 2) return revs;
  const out: EntityRevision[] = [];
  for (let i = 0; i < revs.length; i++) {
    const rev = revs[i];
    if (i === 0 || i === revs.length - 1) {
      out.push(rev);
      continue;
    }
    const prevKept = out[out.length - 1];
    const tKept = Date.parse(prevKept.createdAt);
    const tCur = Date.parse(rev.createdAt);
    const gapMs = Number.isFinite(tKept) && Number.isFinite(tCur) ? Math.abs(tKept - tCur) : Infinity;
    const sameDevice = prevKept.deviceId === rev.deviceId;
    const bigDeletion = rev.deltaChars <= -20 || prevKept.deltaChars <= -20;
    const titleChanged = prevKept.title !== rev.title;
    if (!sameDevice || gapMs >= 60_000 || bigDeletion || titleChanged) {
      out.push(rev);
    }
  }
  return out;
}

export function NoteHistoryDialog({
  open,
  entityId,
  entityTitle,
  entityIcon = "📄",
  onClose,
  onRestored,
  onSelectEntity,
}: NoteHistoryDialogProps) {
  const { locale, tx } = useI18n();
  const [revisions, setRevisions] = useState<EntityRevision[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false);
  const [selectedOpId, setSelectedOpId] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<ViewMode>("diff-prev");
  const [restoreTitle, setRestoreTitle] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [copied, setCopied] = useState(false);

  const loadRevisions = useCallback(async () => {
    if (!entityId) return;
    setLoading(true);
    setError(null);
    try {
      const list = await api.listEntityRevisions(entityId, 200);
      setRevisions(list);
      // Pre-select the immediately previous version when available so the user immediately sees what changed
      setSelectedOpId(list.length > 1 ? list[1].opId : list[0]?.opId ?? null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [entityId]);

  useEffect(() => {
    if (open) {
      setCopied(false);
      setRestoreTitle(false);
      loadRevisions();
    }
  }, [open, loadRevisions]);

  const displayedRevisions = useMemo(
    () => (showAll ? revisions : compactRevisions(revisions)),
    [revisions, showAll],
  );

  // Ensure selectedOpId stays valid when toggling compact/all
  const selectedIndex = useMemo(() => {
    if (displayedRevisions.length === 0) return -1;
    const idx = displayedRevisions.findIndex((r) => r.opId === selectedOpId);
    return idx === -1 ? 0 : idx;
  }, [displayedRevisions, selectedOpId]);

  const selectedRev = selectedIndex >= 0 ? displayedRevisions[selectedIndex] : null;
  const currentRev = revisions[0] ?? null;
  const olderRev =
    selectedIndex >= 0 && selectedIndex + 1 < displayedRevisions.length
      ? displayedRevisions[selectedIndex + 1]
      : null;

  const isSelectedCurrent = Boolean(
    selectedRev && currentRev && selectedRev.opId === currentRev.opId,
  );

  const diffResult = useMemo(() => {
    if (!selectedRev) return null;
    if (viewMode === "diff-current" && currentRev) {
      // Show what restoring `selectedRev` will change compared to current
      return computeLineDiff(currentRev.plainText, selectedRev.plainText);
    }
    if (viewMode === "diff-prev") {
      return computeLineDiff(olderRev?.plainText ?? "", selectedRev.plainText);
    }
    return null;
  }, [selectedRev, currentRev, olderRev, viewMode]);

  const handleCopyText = async () => {
    if (!selectedRev) return;
    try {
      await navigator.clipboard.writeText(selectedRev.plainText);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  const handleRestore = async () => {
    if (!selectedRev || isSelectedCurrent || restoring) return;
    setRestoring(true);
    setError(null);
    try {
      const updated = await api.restoreEntityRevision(
        entityId,
        selectedRev.opId,
        restoreTitle && selectedRev.title !== entityTitle,
      );
      onRestored(updated);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setRestoring(false);
    }
  };

  return (
    <ModalDialog
      open={open}
      onClose={onClose}
      title={`${entityIcon} ${tx("Änderungshistorie", "Revision History")} — ${entityTitle}`}
      className="note-history-dialog"
    >
      <div className="note-history-body">
        {error && (
          <div className="sync-banner" data-kind="err">
            <span>{error}</span>
          </div>
        )}

        {loading && revisions.length === 0 ? (
          <div className="empty-state">
            <Loader2 size={18} className="spin" />{" "}
            {tx("Lade gespeicherte Versionen…", "Loading saved revisions…")}
          </div>
        ) : revisions.length === 0 ? (
          <div className="empty-state">
            {tx(
              "Noch keine gespeicherten Versionen vorhanden.",
              "No saved revisions available yet.",
            )}
          </div>
        ) : (
          <div className="note-history-split">
            {/* Left Pane: Chronological Revision List */}
            <aside className="note-history-sidebar" aria-label={tx("Versionen", "Revisions")}>
              <div className="note-history-sidebar-head">
                <span className="note-history-count">
                  <History size={13} />
                  {tx(
                    `${displayedRevisions.length} von ${revisions.length} Ständen`,
                    `${displayedRevisions.length} of ${revisions.length} versions`,
                  )}
                </span>
                {revisions.length > compactRevisions(revisions).length && (
                  <button
                    type="button"
                    className="pill"
                    data-active={showAll}
                    onClick={() => setShowAll((v) => !v)}
                    title={tx(
                      "Zwischen kompakter Übersicht und allen Auto-Save-Zwischenständen umschalten",
                      "Toggle between compact timeline and every auto-save snapshot",
                    )}
                  >
                    {showAll ? tx("Alle", "All") : tx("Kompakt", "Compact")}
                  </button>
                )}
              </div>

              <div className="note-history-list">
                {displayedRevisions.map((rev, idx) => {
                  const isCurrent = currentRev && rev.opId === currentRev.opId;
                  const isSelected = selectedRev?.opId === rev.opId;
                  const delta = rev.deltaChars;
                  const deltaText =
                    delta > 0 ? `+${delta}` : delta < 0 ? `${delta}` : "±0";
                  const deltaTone = delta > 0 ? "add" : delta < 0 ? "del" : "zero";

                  return (
                    <button
                      key={rev.opId}
                      type="button"
                      className="note-history-item"
                      data-selected={isSelected}
                      onClick={() => setSelectedOpId(rev.opId)}
                    >
                      <div className="note-history-item-top">
                        <span className="note-history-item-time">
                          <Clock size={11} />
                          {formatRevTime(rev.createdAt, locale)}
                        </span>
                        {isCurrent && (
                          <span className="note-history-badge-current">
                            {tx("Aktuell", "Current")}
                          </span>
                        )}
                      </div>
                      <div className="note-history-item-meta">
                        <span className="note-history-delta" data-tone={deltaTone}>
                          {deltaText} {tx("Zeichen", "chars")}
                        </span>
                        <span className="note-history-chars">
                          {rev.charCount} {tx("ges.", "total")}
                        </span>
                        {!rev.isCurrentDevice && idx < 200 && (
                          <span className="note-history-device" title={rev.deviceId}>
                            {tx("anderes Gerät", "other device")}
                          </span>
                        )}
                      </div>
                      {rev.title !== entityTitle && (
                        <div className="note-history-item-title-diff">
                          {tx("Titel:", "Title:")} {rev.title}
                        </div>
                      )}
                    </button>
                  );
                })}
              </div>
            </aside>

            {/* Right Pane: Diff / Rich Preview */}
            <section className="note-history-viewer">
              {selectedRev && (
                <>
                  <div className="note-history-viewer-head">
                    <div className="note-history-mode-tabs" role="tablist">
                      <button
                        type="button"
                        role="tab"
                        aria-selected={viewMode === "diff-prev"}
                        className="pill"
                        data-active={viewMode === "diff-prev"}
                        onClick={() => setViewMode("diff-prev")}
                      >
                        <GitCompare size={12} />
                        <span>{tx("Änderung damals", "Change made here")}</span>
                      </button>
                      {!isSelectedCurrent && (
                        <button
                          type="button"
                          role="tab"
                          aria-selected={viewMode === "diff-current"}
                          className="pill"
                          data-active={viewMode === "diff-current"}
                          onClick={() => setViewMode("diff-current")}
                        >
                          <GitCompare size={12} />
                          <span>{tx("Vergleich zu Aktuell", "Diff vs. current")}</span>
                        </button>
                      )}
                      <button
                        type="button"
                        role="tab"
                        aria-selected={viewMode === "preview"}
                        className="pill"
                        data-active={viewMode === "preview"}
                        onClick={() => setViewMode("preview")}
                      >
                        <Eye size={12} />
                        <span>{tx("Vorschau", "Preview")}</span>
                      </button>
                    </div>

                    {diffResult && (
                      <div className="note-history-diff-stats">
                        <span className="note-history-delta" data-tone="add">
                          +{diffResult.added}
                        </span>
                        <span className="note-history-delta" data-tone="del">
                          -{diffResult.removed}
                        </span>
                      </div>
                    )}
                  </div>

                  <div className="note-history-viewer-content">
                    {viewMode === "preview" ? (
                      <div className="note-history-preview-wrap">
                        <ReadOnlyDocView
                          docJson={selectedRev.docJson}
                          onSelectEntity={(id) => {
                            onClose();
                            onSelectEntity?.(id);
                          }}
                        />
                      </div>
                    ) : diffResult && diffResult.lines.length > 0 ? (
                      <div className="note-history-diff-view">
                        {diffResult.lines.map((line, i) => (
                          <div key={i} className={`diff-line diff-line-${line.type}`}>
                            <span className="diff-gutter" aria-hidden="true">
                              {line.type === "add" ? "+" : line.type === "del" ? "−" : " "}
                            </span>
                            <span className="diff-text">{line.text || "\u00A0"}</span>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <div className="empty-state">
                        {tx("Keine Textunterschiede.", "No text differences.")}
                      </div>
                    )}
                  </div>

                  <div className="note-history-viewer-foot">
                    <div className="note-history-foot-left">
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => handleCopyText().catch(() => {})}
                        title={tx("Vollständigen Text dieser Version in die Zwischenablage kopieren", "Copy full text of this version to clipboard")}
                      >
                        {copied ? <Check size={13} /> : <Copy size={13} />}
                        <span>
                          {copied
                            ? tx("Kopiert", "Copied")
                            : tx("Text kopieren", "Copy text")}
                        </span>
                      </button>

                      {!isSelectedCurrent && selectedRev.title !== entityTitle && (
                        <label className="note-history-title-checkbox">
                          <input
                            type="checkbox"
                            checked={restoreTitle}
                            onChange={(e) => setRestoreTitle(e.target.checked)}
                          />
                          <span>{tx("Titel mit wiederherstellen", "Also restore title")}</span>
                        </label>
                      )}
                    </div>

                    <button
                      type="button"
                      className="btn btn-primary"
                      disabled={isSelectedCurrent || restoring}
                      onClick={() => handleRestore().catch(() => {})}
                      title={
                        isSelectedCurrent
                          ? tx("Dies ist bereits die aktuelle Version", "This is already the current version")
                          : tx(
                              "Diese Version wiederherstellen (der bisherige Stand bleibt in der Historie erhalten und lässt sich auch per Strg+Z zurückholen)",
                              "Restore this version (the current state stays in history and can also be undone with Ctrl+Z)",
                            )
                      }
                    >
                      {restoring ? (
                        <Loader2 size={14} className="spin" />
                      ) : (
                        <RotateCcw size={14} />
                      )}
                      <span>
                        {isSelectedCurrent
                          ? tx("Aktuelle Version", "Current version")
                          : tx("Diese Version wiederherstellen", "Restore this version")}
                      </span>
                    </button>
                  </div>
                </>
              )}
            </section>
          </div>
        )}
      </div>
    </ModalDialog>
  );
}
