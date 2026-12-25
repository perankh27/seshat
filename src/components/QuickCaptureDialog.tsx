import { useEffect, useState, type FormEvent } from "react";
import { CornerDownLeft, Zap } from "lucide-react";
import { api } from "../api";
import { useI18n } from "../i18n";
import type { QuickCapturePreview, TimelineEntry } from "../types";
import { formatDateTime, formatFactValue } from "../utils/format";
import { ModalDialog } from "./ModalDialog";

interface QuickCaptureDialogProps {
  open: boolean;
  initialText?: string;
  onClose: () => void;
  onCommitted: (entry: TimelineEntry, summaryChip: string) => void;
}

export function QuickCaptureDialog({
  open,
  initialText = "",
  onClose,
  onCommitted,
}: QuickCaptureDialogProps) {
  const { tx } = useI18n();
  const [raw, setRaw] = useState(initialText);
  const [preview, setPreview] = useState<QuickCapturePreview | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (open) {
      setRaw(initialText);
    }
  }, [open, initialText]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    api
      .previewQuickCapture(raw)
      .then((res) => {
        if (!cancelled) setPreview(res);
      })
      .catch(() => {
        // ignore transient preview errors
      });
    return () => {
      cancelled = true;
    };
  }, [open, raw]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!preview?.ready || saving) return;
    setSaving(true);
    try {
      const entry = await api.commitQuickCapture(raw);
      const chip = `${entry.predicate.icon} ${entry.subject.title} · ${entry.predicate.title}: ${formatFactValue(entry.fact, entry.predicate)}${entry.fact.note ? ` (${entry.fact.note})` : ""}`;
      onCommitted(entry, chip);
      setRaw("");
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <ModalDialog
      open={open}
      onClose={onClose}
      ariaLabel={tx("Quick-Capture Fact erfassen", "Quick-capture fact")}
      className="quick-dialog"
      hideHeader
    >
      <form onSubmit={handleSubmit}>
        <div className="quick-input-bar">
          <Zap size={18} style={{ color: "var(--accent)", flexShrink: 0 }} />
          <input
            type="text"
            value={raw}
            onChange={(e) => setRaw(e.target.value)}
            placeholder={tx(
              "z. B. Luna gewicht 11,45 morgens  oder  Luna futter 180 gestern",
              "e.g. Luna weight 11.45 morning  or  Luna food 180 yesterday",
            )}
            autoFocus
          />
          <button
            type="submit"
            className="btn btn-primary btn-sm"
            disabled={!preview?.ready || saving}
          >
            <CornerDownLeft size={14} />
            {tx("Speichern", "Save")}
          </button>
        </div>

        <div className="quick-preview">
          <div className="quick-hint" data-ready={preview?.ready ? "true" : "false"}>
            {preview?.hint ?? tx("Tippe Objekt + Eigenschaft + Wert…", "Type object + property + value…")}
          </div>

          {preview && (preview.subject || preview.predicate) && (
            <div className="quick-chips">
              {preview.subject && (
                <span className="pill pill-active">
                  {preview.subject.icon} {preview.subject.title}
                </span>
              )}
              {preview.predicate && (
                <span className="pill">
                  {preview.predicate.icon} {preview.predicate.title}
                </span>
              )}
              {preview.valueNumber !== null && (
                <span className="pill">
                  {tx("Wert", "Value")}: {preview.valueNumber} {preview.predicate?.unit ?? ""}
                </span>
              )}
              {preview.valueText && <span className="pill">{tx("Wert", "Value")}: {preview.valueText}</span>}
              {preview.ready && (
                <span className="pill">{tx("Zeit", "Time")}: {formatDateTime(preview.observedAt)}</span>
              )}
              {preview.note && <span className="pill">{tx("Notiz", "Note")}: {preview.note}</span>}
            </div>
          )}

          <div style={{ fontSize: "0.75rem", color: "var(--text-faint)" }}>
            {tx(
              "Tipps: Datum mit gestern, heute oder 2026-12-18 · Alles danach wird automatisch als Kontext-Notiz gespeichert.",
              "Tips: Date with yesterday, today, or 2026-12-18 · Everything after is saved automatically as a context note.",
            )}
          </div>
        </div>
      </form>
    </ModalDialog>
  );
}
