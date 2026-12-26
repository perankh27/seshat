import { useMemo, useState } from "react";
import {
  AlertTriangle,
  Check,
  Clock,
  Eye,
  GitCompare,
  Layers,
  Loader2,
  Smartphone,
} from "lucide-react";
import { api } from "../api";
import { getIntlLocale, useI18n } from "../i18n";
import type { Entity, EntityConflict } from "../types";
import { computeLineDiff } from "../utils/textDiff";
import { ModalDialog } from "./ModalDialog";
import { ReadOnlyDocView } from "./ReadOnlyDocView";

interface ConflictResolveDialogProps {
  open: boolean;
  conflict: EntityConflict;
  entityTitle: string;
  entityIcon?: string;
  currentDocJson: Record<string, unknown>;
  onClose: () => void;
  onResolved: (entity: Entity) => void;
  onSelectEntity?: (entityId: string) => void;
}

type ConflictTab = "diff" | "merged" | string; // string = branch opId

function formatBranchTime(iso: string, locale: "de" | "en"): string {
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return iso;
  return new Intl.DateTimeFormat(getIntlLocale(locale), {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).format(dt);
}

export function ConflictResolveDialog({
  open,
  conflict,
  entityTitle,
  entityIcon = "📄",
  currentDocJson,
  onClose,
  onResolved,
  onSelectEntity,
}: ConflictResolveDialogProps) {
  const { locale, tx } = useI18n();
  const [activeTab, setActiveTab] = useState<ConflictTab>("diff");
  const [resolvingMode, setResolvingMode] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const branchA = conflict.branches[0] ?? null;
  const branchB = conflict.branches[conflict.branches.length - 1] ?? null;

  const diffAB = useMemo(() => {
    if (!branchA || !branchB) return null;
    return computeLineDiff(branchA.plainText, branchB.plainText);
  }, [branchA, branchB]);

  const branchLabel = (idx: number, isCurrent: boolean) =>
    isCurrent
      ? tx(`Version ${idx + 1} (Dieses Gerät)`, `Version ${idx + 1} (This device)`)
      : tx(`Version ${idx + 1} (Anderes Gerät)`, `Version ${idx + 1} (Other device)`);

  const handleResolve = async (
    mode: "branch" | "keep_both" | "keep_current",
    branchOpId?: string,
  ) => {
    if (resolvingMode) return;
    setResolvingMode(branchOpId ?? mode);
    setError(null);
    try {
      const updated = await api.resolveEntityConflict(conflict.entityId, mode, {
        branchOpId,
        customDocJson: mode === "keep_current" ? currentDocJson : undefined,
      });
      onResolved(updated);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setResolvingMode(null);
    }
  };

  const selectedBranch = conflict.branches.find((b) => b.opId === activeTab) ?? null;

  return (
    <ModalDialog
      open={open}
      onClose={onClose}
      title={`⚡ ${tx("Sync-Konflikt auflösen", "Resolve Sync Conflict")} — ${entityIcon} ${entityTitle}`}
      className="conflict-resolve-dialog"
    >
      <div className="conflict-dialog-body">
        <div className="conflict-dialog-intro">
          <AlertTriangle size={16} className="conflict-icon" />
          <div>
            <strong>
              {tx(
                `Zwei Geräte haben dieselbe Stelle gleichzeitig geändert (${conflict.conflictCount} Konflikt${conflict.conflictCount === 1 ? "" : "e"}).`,
                `Two devices edited the same block concurrently (${conflict.conflictCount} conflict${conflict.conflictCount === 1 ? "" : "s"}).`,
              )}
            </strong>
            <p>
              {tx(
                "Beide Änderungen wurden gesichert und im Text in Klammern (⚡ Konflikt: …) markiert. Wähle unten, wie der Konflikt endgültig aufgelöst werden soll — das Ergebnis wird auf alle Geräte synchronisiert.",
                "Both changes were preserved and marked inline in parentheses (⚡ Konflikt: …). Choose how to resolve the conflict below — the result will sync to all devices.",
              )}
            </p>
          </div>
        </div>

        {error && (
          <div className="sync-banner" data-kind="err">
            <span>{error}</span>
          </div>
        )}

        {/* Branch Metadata Cards */}
        <div className="conflict-branches-grid">
          {conflict.branches.map((branch, idx) => (
            <div key={branch.opId} className="conflict-branch-card">
              <div className="conflict-branch-head">
                <span className="conflict-branch-badge" data-self={branch.isCurrentDevice}>
                  <Smartphone size={12} />
                  {branchLabel(idx, branch.isCurrentDevice)}
                </span>
                <span className="conflict-branch-time">
                  <Clock size={11} />
                  {formatBranchTime(branch.updatedAt || branch.createdAt, locale)}
                </span>
              </div>
              <button
                type="button"
                className="btn btn-sm"
                disabled={Boolean(resolvingMode)}
                onClick={() => handleResolve("branch", branch.opId)}
              >
                {resolvingMode === branch.opId ? (
                  <Loader2 size={13} className="spin" />
                ) : (
                  <Check size={13} />
                )}
                <span>
                  {branch.isCurrentDevice
                    ? tx("Diese Version behalten", "Keep this device's version")
                    : tx("Version vom anderen Gerät übernehmen", "Use other device's version")}
                </span>
              </button>
            </div>
          ))}
        </div>

        {/* Comparison Tabs */}
        <div className="note-history-viewer-head">
          <div className="note-history-mode-tabs" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "diff"}
              className="pill"
              data-active={activeTab === "diff"}
              onClick={() => setActiveTab("diff")}
            >
              <GitCompare size={12} />
              <span>{tx("Unterschiede (Diff)", "Differences (Diff)")}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "merged"}
              className="pill"
              data-active={activeTab === "merged"}
              onClick={() => setActiveTab("merged")}
            >
              <Layers size={12} />
              <span>{tx("Aktuell zusammengeführt", "Current merged")}</span>
            </button>
            {conflict.branches.map((branch, idx) => (
              <button
                key={branch.opId}
                type="button"
                role="tab"
                aria-selected={activeTab === branch.opId}
                className="pill"
                data-active={activeTab === branch.opId}
                onClick={() => setActiveTab(branch.opId)}
              >
                <Eye size={12} />
                <span>{tx(`Version ${idx + 1}`, `Version ${idx + 1}`)}</span>
              </button>
            ))}
          </div>
          {activeTab === "diff" && diffAB && (
            <div className="note-history-diff-stats">
              <span className="note-history-delta" data-tone="del">
                −{diffAB.removed} ({tx("V1", "V1")})
              </span>
              <span className="note-history-delta" data-tone="add">
                +{diffAB.added} ({tx("V2", "V2")})
              </span>
            </div>
          )}
        </div>

        {/* Content Viewer */}
        <div className="note-history-viewer-content conflict-viewer-box">
          {activeTab === "diff" && diffAB ? (
            <div className="note-history-diff-view">
              {diffAB.lines.map((line, i) => (
                <div key={i} className={`diff-line diff-line-${line.type}`}>
                  <span className="diff-gutter" aria-hidden="true">
                    {line.type === "add" ? "+" : line.type === "del" ? "−" : " "}
                  </span>
                  <span className="diff-text">{line.text || "\u00A0"}</span>
                </div>
              ))}
            </div>
          ) : activeTab === "merged" ? (
            <div className="note-history-preview-wrap">
              <ReadOnlyDocView
                docJson={currentDocJson}
                onSelectEntity={(id) => {
                  onClose();
                  onSelectEntity?.(id);
                }}
              />
            </div>
          ) : selectedBranch ? (
            <div className="note-history-preview-wrap">
              <ReadOnlyDocView
                docJson={selectedBranch.docJson}
                onSelectEntity={(id) => {
                  onClose();
                  onSelectEntity?.(id);
                }}
              />
            </div>
          ) : null}
        </div>

        {/* Pragmatic Merge Resolution Actions */}
        <div className="conflict-dialog-foot">
          <button
            type="button"
            className="btn"
            disabled={Boolean(resolvingMode)}
            onClick={() => handleResolve("keep_current")}
            title={tx(
              "Übernimmt genau den Text, der aktuell im Editor steht (ideal nach manueller Korrektur)",
              "Accepts the exact text currently in the editor (ideal after manual cleanup)",
            )}
          >
            {resolvingMode === "keep_current" ? (
              <Loader2 size={13} className="spin" />
            ) : (
              <Check size={13} />
            )}
            <span>{tx("Aktuellen Editor-Text als gelöst übernehmen", "Accept current editor text")}</span>
          </button>

          <button
            type="button"
            className="btn btn-primary"
            disabled={Boolean(resolvingMode)}
            onClick={() => handleResolve("keep_both")}
            title={tx(
              "Behält beide Änderungen im Text und entfernt automatisch die (⚡ Konflikt: …)-Markierungen",
              "Keeps both changes and cleanly removes the (⚡ Konflikt: …) markers",
            )}
          >
            {resolvingMode === "keep_both" ? (
              <Loader2 size={13} className="spin" />
            ) : (
              <Layers size={13} />
            )}
            <span>{tx("Beide behalten (Markierungen bereinigen)", "Keep both (clean markers)")}</span>
          </button>
        </div>
      </div>
    </ModalDialog>
  );
}
