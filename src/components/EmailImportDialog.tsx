import { useRef, useState } from "react";
import {
  AlertCircle,
  Check,
  FileUp,
  Loader2,
  Mail,
  MailCheck,
  Paperclip,
  RefreshCw,
  Settings,
  User,
} from "lucide-react";
import { api } from "../api";
import { useI18n } from "../i18n";
import type { EmailImportPreview, ImapSyncResult } from "../types";
import { formatFileSize, readFileAsBase64 } from "../utils/format";
import { ModalDialog } from "./ModalDialog";

interface EmailImportDialogProps {
  open: boolean;
  communicationTypeId?: string;
  onClose: () => void;
  onImported: (entityIds: string[]) => Promise<void>;
  onOpenImapSettings?: () => void;
}

interface QueuedEml {
  filename: string;
  dataBase64: string;
  preview: EmailImportPreview;
  selected: boolean;
}

export function EmailImportDialog({
  open,
  communicationTypeId,
  onClose,
  onImported,
  onOpenImapSettings,
}: EmailImportDialogProps) {
  const { tx } = useI18n();
  const fileRef = useRef<HTMLInputElement | null>(null);
  const [items, setItems] = useState<QueuedEml[]>([]);
  const [dragOver, setDragOver] = useState(false);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [importing, setImporting] = useState(false);
  const [syncingImap, setSyncingImap] = useState(false);
  const [includeAttachments, setIncludeAttachments] = useState(true);
  const [markSensitive, setMarkSensitive] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [imapResult, setImapResult] = useState<ImapSyncResult | null>(null);

  const handleFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setError(null);
    setNotice(null);
    setLoadingPreview(true);
    try {
      const next: QueuedEml[] = [];
      for (const file of Array.from(files)) {
        const b64 = await readFileAsBase64(file);
        const pv = await api.previewEmailImport(file.name, b64);
        next.push({
          filename: file.name,
          dataBase64: b64,
          preview: pv,
          selected: !pv.alreadyImported,
        });
      }
      setItems((prev) => [...prev, ...next]);
      if (fileRef.current) fileRef.current.value = "";
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoadingPreview(false);
    }
  };

  const handleImportSelected = async () => {
    const selected = items.filter((i) => i.selected);
    if (selected.length === 0 || importing) return;
    setImporting(true);
    setError(null);
    setNotice(null);
    const createdIds: string[] = [];
    let skipped = 0;
    let totalAtts = 0;
    try {
      for (const item of selected) {
        const res = await api.importEmailFile({
          filename: item.filename,
          dataBase64: item.dataBase64,
          communicationTypeId: communicationTypeId || undefined,
          contactEntityId: item.preview.matchedContact?.id ?? undefined,
          includeAttachments,
          markSensitive,
        });
        if (res.skippedDuplicate) {
          skipped += 1;
        } else {
          createdIds.push(res.entityId);
          totalAtts += res.attachmentsImported;
        }
      }
      await onImported(createdIds);
      setNotice(
        tx(
          `${createdIds.length} E-Mail(s) als Kommunikation importiert (${totalAtts} Anhänge, ${skipped} Duplikate übersprungen).`,
          `Imported ${createdIds.length} email(s) as Communication (${totalAtts} attachments, ${skipped} duplicates skipped).`,
        ),
      );
      setItems([]);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setImporting(false);
    }
  };

  const handleSyncImap = async () => {
    if (syncingImap) return;
    setSyncingImap(true);
    setError(null);
    setNotice(null);
    setImapResult(null);
    try {
      const res = await api.syncImapNow();
      setImapResult(res);
      if (res.imported > 0) {
        await onImported(res.createdEntityIds);
      }
      setNotice(
        tx(
          `Ordner „${res.folder}“ geprüft: ${res.imported} neu importiert, ${res.skippedDuplicates} bereits vorhanden.`,
          `Folder "${res.folder}" checked: ${res.imported} newly imported, ${res.skippedDuplicates} already present.`,
        ),
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSyncingImap(false);
    }
  };

  const selectedCount = items.filter((i) => i.selected).length;

  return (
    <ModalDialog
      open={open}
      onClose={onClose}
      title={tx("E-Mails importieren (.eml & IMAP-Ordner)", "Import Emails (.eml & IMAP Folder)")}
    >
      <div className="dialog-body">
        <div
          style={{
            display: "flex",
            flexWrap: "wrap",
            alignItems: "center",
            justifyContent: "space-between",
            gap: "0.5rem",
            padding: "0.7rem 0.85rem",
            borderRadius: "10px",
            border: "1px solid var(--border)",
            background: "var(--surface-2)",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: "0.5rem", minInlineSize: 0 }}>
            <MailCheck size={17} style={{ color: "var(--accent)", flexShrink: 0 }} />
            <div style={{ fontSize: "0.82rem" }}>
              <div style={{ fontWeight: 600 }}>
                {tx("Selektiver IMAP-Ordner (z. B. „Seshat“)", 'Selective IMAP folder (e.g. "Seshat")')}
              </div>
              <div style={{ color: "var(--text-muted)", fontSize: "0.76rem" }}>
                {tx(
                  "Verschiebe wichtige Mails in deinem Mailprogramm in den Ordner „Seshat“ und rufe sie hier ab.",
                  'Move important emails into a "Seshat" folder in your mail client and fetch them here.',
                )}
              </div>
            </div>
          </div>
          <div style={{ display: "flex", gap: "0.4rem", alignItems: "center" }}>
            <button
              type="button"
              className="btn btn-sm btn-primary"
              disabled={syncingImap}
              onClick={() => handleSyncImap().catch(() => {})}
            >
              {syncingImap ? <Loader2 size={13} className="spin" /> : <RefreshCw size={13} />}
              <span>{syncingImap ? tx("Ruft ab…", "Fetching…") : tx("IMAP abrufen", "Fetch IMAP")}</span>
            </button>
            {onOpenImapSettings && (
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => {
                  onClose();
                  onOpenImapSettings();
                }}
                title={tx("IMAP-Einstellungen öffnen", "Open IMAP settings")}
              >
                <Settings size={13} />
              </button>
            )}
          </div>
        </div>

        {error && (
          <div className="bday-cal-error" role="alert">
            <AlertCircle size={14} />
            <span>{error}</span>
          </div>
        )}

        {notice && (
          <div className="bday-cal-feedback" role="status">
            <Check size={14} />
            <span>{notice}</span>
          </div>
        )}

        {imapResult && imapResult.errors.length > 0 && (
          <div className="bday-cal-error" style={{ fontSize: "0.78rem" }}>
            <AlertCircle size={14} />
            <span>{imapResult.errors.join(" · ")}</span>
          </div>
        )}

        <div
          className="attachment-dropzone"
          data-drag={dragOver}
          style={{ justifyContent: "space-between", flexWrap: "wrap" }}
          onDragOver={(e) => {
            e.preventDefault();
            setDragOver(true);
          }}
          onDragLeave={() => setDragOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragOver(false);
            handleFiles(e.dataTransfer.files).catch(() => {});
          }}
        >
          <input
            ref={fileRef}
            type="file"
            multiple
            accept=".eml,message/rfc822"
            style={{ display: "none" }}
            onChange={(e) => handleFiles(e.target.files).catch(() => {})}
          />
          <span style={{ display: "inline-flex", alignItems: "center", gap: "0.45rem", fontSize: "0.84rem" }}>
            <Mail size={15} />
            <span>
              {tx(
                ".eml-Dateien hierher ziehen (z. B. aus Thunderbird, Apple Mail oder Webmail)",
                "Drop .eml files here (e.g. from Thunderbird, Apple Mail, or Webmail)",
              )}
            </span>
          </span>
          <button
            type="button"
            className="btn btn-sm"
            disabled={loadingPreview}
            onClick={() => fileRef.current?.click()}
          >
            {loadingPreview ? <Loader2 size={13} className="spin" /> : <FileUp size={13} />}
            <span>{tx(".eml wählen…", "Choose .eml…")}</span>
          </button>
        </div>

        <div style={{ display: "flex", gap: "1rem", flexWrap: "wrap", fontSize: "0.82rem" }}>
          <label style={{ display: "inline-flex", alignItems: "center", gap: "0.4rem", cursor: "pointer" }}>
            <input
              type="checkbox"
              checked={includeAttachments}
              onChange={(e) => setIncludeAttachments(e.target.checked)}
            />
            <span>{tx("Anhänge (PDFs, Bilder) mit importieren", "Import attachments (PDFs, images)")}</span>
          </label>
          <label style={{ display: "inline-flex", alignItems: "center", gap: "0.4rem", cursor: "pointer" }}>
            <input
              type="checkbox"
              checked={markSensitive}
              onChange={(e) => setMarkSensitive(e.target.checked)}
            />
            <span>{tx("Als „Sensible Daten“ markieren", 'Mark as "Sensitive Data"')}</span>
          </label>
        </div>

        {items.length > 0 && (
          <div style={{ display: "flex", flexDirection: "column", gap: "0.45rem", maxBlockSize: "280px", overflowY: "auto" }}>
            {items.map((item, idx) => (
              <label
                key={`${item.filename}-${idx}`}
                style={{
                  display: "flex",
                  gap: "0.6rem",
                  alignItems: "flex-start",
                  padding: "0.55rem 0.7rem",
                  borderRadius: "8px",
                  border: "1px solid var(--border)",
                  background: "var(--surface-1)",
                  cursor: "pointer",
                  opacity: item.preview.alreadyImported ? 0.65 : 1,
                }}
              >
                <input
                  type="checkbox"
                  checked={item.selected}
                  onChange={(e) =>
                    setItems((prev) =>
                      prev.map((it, i) => (i === idx ? { ...it, selected: e.target.checked } : it)),
                    )
                  }
                  style={{ marginBlockStart: "0.2rem" }}
                />
                <div style={{ flex: 1, minInlineSize: 0 }}>
                  <div style={{ fontWeight: 600, fontSize: "0.85rem" }}>
                    {item.preview.subject}
                    {item.preview.alreadyImported && (
                      <span
                        className="pill"
                        style={{ marginInlineStart: "0.45rem", fontSize: "0.7rem", padding: "0.08rem 0.4rem" }}
                      >
                        {tx("Bereits importiert", "Already imported")}
                      </span>
                    )}
                  </div>
                  <div style={{ fontSize: "0.76rem", color: "var(--text-muted)", marginBlockStart: "0.15rem" }}>
                    {item.preview.fromName || item.preview.fromEmail || "–"} · {item.preview.date}{" "}
                    {item.preview.time}
                    {item.preview.matchedContact && (
                      <span style={{ marginInlineStart: "0.5rem", color: "var(--accent)", fontWeight: 500 }}>
                        <User size={11} style={{ verticalAlign: "-1px" }} />{" "}
                        {item.preview.matchedContact.icon} {item.preview.matchedContact.title}
                      </span>
                    )}
                  </div>
                  {item.preview.attachments.length > 0 && (
                    <div style={{ fontSize: "0.73rem", color: "var(--text-muted)", marginBlockStart: "0.2rem" }}>
                      <Paperclip size={11} style={{ verticalAlign: "-1px" }} />{" "}
                      {item.preview.attachments
                        .map((a) => `${a.filename} (${formatFileSize(a.sizeBytes)})`)
                        .join(", ")}
                    </div>
                  )}
                </div>
              </label>
            ))}
          </div>
        )}
      </div>

      <div className="dialog-footer">
        <button type="button" className="btn" onClick={onClose}>
          {tx("Schließen", "Close")}
        </button>
        <button
          type="button"
          className="btn btn-primary"
          disabled={selectedCount === 0 || importing}
          onClick={() => handleImportSelected().catch(() => {})}
        >
          {importing ? <Loader2 size={14} className="spin" /> : <Mail size={14} />}
          <span>
            {importing
              ? tx("Importiere…", "Importing…")
              : tx(`${selectedCount} E-Mail(s) importieren`, `Import ${selectedCount} email(s)`)}
          </span>
        </button>
      </div>
    </ModalDialog>
  );
}
