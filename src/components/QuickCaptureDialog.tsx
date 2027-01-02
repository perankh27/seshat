import { useEffect, useState, type FormEvent } from "react";
import { CornerDownLeft, Zap } from "lucide-react";
import { api } from "../api";
import { useI18n, type Locale } from "../i18n";
import type { QuickCapturePreview, TimelineEntry } from "../types";
import { formatDateTime, formatFactValue } from "../utils/format";
import { ModalDialog } from "./ModalDialog";

const DATE_KEYWORDS = new Set(["heute", "today", "morgen", "tomorrow", "gestern", "yesterday", "vorgestern"]);

function formatQuickCaptureHint(
  preview: QuickCapturePreview | null,
  locale: Locale,
  tx: (de: string, en: string) => string,
): string {
  if (!preview) {
    return tx("Tippe Objekt + Eigenschaft + Wert…", "Type object + property + value…");
  }
  const trimmed = preview.raw.trim();
  if (!trimmed) {
    return tx(
      "Beispiel: Luna gewicht 11,4  oder  Luna futter 180 gestern",
      "Example: Luna weight 11.4  or  Luna food 180 yesterday",
    );
  }
  if (preview.ready && preview.subject && preview.predicate) {
    if (preview.valueNumber !== null) {
      const unit = preview.predicate.unit ? ` ${preview.predicate.unit}` : "";
      return tx(
        `Speichert: ${preview.subject.title} · ${preview.predicate.title} = ${preview.valueNumber}${unit}`,
        `Will save: ${preview.subject.title} · ${preview.predicate.title} = ${preview.valueNumber}${unit}`,
      );
    }
    if (preview.valueText) {
      return tx(
        `Speichert: ${preview.subject.title} · ${preview.predicate.title} = ${preview.valueText}`,
        `Will save: ${preview.subject.title} · ${preview.predicate.title} = ${preview.valueText}`,
      );
    }
    return tx("Bereit zum Speichern", "Ready to save");
  }
  if (locale === "de") {
    return preview.hint;
  }
  if (!preview.subject) {
    return "Object not recognized — start with an object name (e.g. Luna)";
  }
  const tokens = trimmed.split(/\s+/);
  const subjectWordCount = preview.subject.title.trim().split(/\s+/).length;
  const rest = tokens.slice(Math.min(subjectWordCount, tokens.length));
  if (!preview.predicate) {
    if (rest.length === 0) {
      return "Specify a property (e.g. weight, food, walk, vet)";
    }
    return `Property '${rest[0]}' not found`;
  }
  const valueTokens = rest
    .slice(1)
    .filter((tok) => !DATE_KEYWORDS.has(tok.toLowerCase()) && !/^\d{4}-\d{2}-\d{2}$/.test(tok));
  if (preview.predicate.valueType === "number") {
    const unit = preview.predicate.unit ? ` ${preview.predicate.unit}` : "";
    if (valueTokens.length === 0) {
      return `Enter a numeric value (e.g. 11.4${unit})`;
    }
    return `'${valueTokens[0]}' is not a valid number for ${preview.predicate.title}`;
  }
  if (preview.predicate.valueType === "rating") {
    return "Enter rating (1–5)";
  }
  if (preview.predicate.valueType === "time") {
    return "Enter time (e.g. 14:30)";
  }
  if (preview.predicate.valueType === "datetime") {
    return "Enter date & time (e.g. 2027-01-02 14:30)";
  }
  if (preview.predicate.valueType === "url") {
    return "Enter URL (e.g. https://example.com)";
  }
  if (preview.predicate.valueType === "email") {
    return "Enter email (e.g. name@example.com)";
  }
  if (preview.predicate.valueType === "phone") {
    return "Enter phone number (e.g. +49 941 12345)";
  }
  if (preview.predicate.valueType === "boolean") {
    return "Enter yes / no";
  }
  return "Enter text or description";
}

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
  const { locale, tx } = useI18n();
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
            {formatQuickCaptureHint(preview, locale, tx)}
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
