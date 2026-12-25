import { useEffect, useRef, useState } from "react";
import { Download, Eye, FileText, Image as ImageIcon, Paperclip, Trash2, Upload } from "lucide-react";
import { api, isTauriRuntime } from "../api";
import { useI18n } from "../i18n";
import type { AddAttachmentInput, AttachmentMeta } from "../types";
import {
  downloadBase64File,
  formatDateTime,
  formatFileSize,
  readFileAsBase64,
} from "../utils/format";
import { ModalDialog } from "./ModalDialog";

const MAX_BYTES = 10 * 1024 * 1024;

interface AttachmentsSectionProps {
  entityId: string;
  attachments: AttachmentMeta[];
  onAddAttachment: (input: AddAttachmentInput) => Promise<void>;
  onDeleteAttachment: (attachmentId: string) => Promise<void>;
}

export function AttachmentsSection({
  entityId,
  attachments,
  onAddAttachment,
  onDeleteAttachment,
}: AttachmentsSectionProps) {
  const { tx } = useI18n();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [note, setNote] = useState("");
  const [uploading, setUploading] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [previewUrls, setPreviewUrls] = useState<Record<string, string>>({});
  const [lightbox, setLightbox] = useState<{
    meta: AttachmentMeta;
    src?: string;
    textContent?: string;
  } | null>(null);

  const isDesktop = isTauriRuntime();

  // Lazy-load image thumbnails
  useEffect(() => {
    let cancelled = false;
    const imageAtts = attachments.filter((a) => a.mimeType.startsWith("image/"));
    if (imageAtts.length === 0) return;

    if (!isDesktop) {
      const urls: Record<string, string> = {};
      for (const att of imageAtts) {
        urls[att.id] = api.getWebAttachmentUrl(att.id);
      }
      setPreviewUrls((prev) => ({ ...prev, ...urls }));
      return;
    }

    (async () => {
      for (const att of imageAtts) {
        if (previewUrls[att.id] || cancelled) continue;
        try {
          const data = await api.getAttachmentData(att.id);
          if (!cancelled) {
            setPreviewUrls((prev) => ({
              ...prev,
              [att.id]: `data:${data.meta.mimeType};base64,${data.dataBase64}`,
            }));
          }
        } catch {
          // ignore thumbnail error
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [attachments, isDesktop]);

  const handleFiles = async (files: FileList | null) => {
    if (!files || files.length === 0 || uploading) return;
    setError(null);
    setUploading(true);
    try {
      for (const file of Array.from(files)) {
        if (file.size === 0) {
          throw new Error(tx(`„${file.name}“ ist leer.`, `"${file.name}" is empty.`));
        }
        if (file.size > MAX_BYTES) {
          throw new Error(tx(`„${file.name}“ ist größer als 10 MB.`, `"${file.name}" exceeds 10 MB.`));
        }
        const dataBase64 = await readFileAsBase64(file);
        await onAddAttachment({
          entityId,
          filename: file.name,
          mimeType: file.type || "application/octet-stream",
          dataBase64,
          note: note.trim() || undefined,
        });
      }
      setNote("");
      if (fileInputRef.current) fileInputRef.current.value = "";
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setUploading(false);
    }
  };

  const handleDownload = async (att: AttachmentMeta) => {
    try {
      const data = await api.getAttachmentData(att.id);
      downloadBase64File(att.filename, data.dataBase64, att.mimeType);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handlePreview = async (att: AttachmentMeta) => {
    setError(null);
    if (att.mimeType.startsWith("image/")) {
      let src = previewUrls[att.id];
      if (!src) {
        const data = await api.getAttachmentData(att.id);
        src = `data:${data.meta.mimeType};base64,${data.dataBase64}`;
      }
      setLightbox({ meta: att, src });
    } else if (
      att.mimeType.startsWith("text/") ||
      att.mimeType === "application/json" ||
      att.filename.endsWith(".md")
    ) {
      const data = await api.getAttachmentData(att.id);
      try {
        const bin = atob(data.dataBase64);
        const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
        const textContent = new TextDecoder().decode(bytes);
        setLightbox({ meta: att, textContent });
      } catch {
        downloadBase64File(att.filename, data.dataBase64, att.mimeType);
      }
    } else {
      await handleDownload(att);
    }
  };

  return (
    <section aria-label={tx("Anhänge & Fotos", "Attachments & Photos")}>
      <div className="section-bar">
        <h2 className="section-title">{tx("Anhänge & Fotos", "Attachments & Photos")} ({attachments.length})</h2>
        <div style={{ display: "flex", gap: "0.4rem", alignItems: "center" }}>
          <input
            ref={fileInputRef}
            type="file"
            multiple
            accept="image/*,.pdf,.txt,.md,.csv,.json"
            style={{ display: "none" }}
            onChange={(e) => handleFiles(e.target.files)}
          />
          <button
            type="button"
            className="btn btn-sm"
            disabled={uploading}
            onClick={() => fileInputRef.current?.click()}
          >
            <Upload size={14} />
            {uploading ? tx("Lädt hoch…", "Uploading…") : tx("Datei / Foto hinzufügen", "Add file / photo")}
          </button>
        </div>
      </div>

      {error && (
        <div className="sync-banner" data-kind="err" style={{ marginBlockEnd: "0.65rem" }}>
          <span>{error}</span>
        </div>
      )}

      <div
        className="attachment-dropzone"
        data-drag={dragOver}
        onDragOver={(e) => {
          e.preventDefault();
          setDragOver(true);
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragOver(false);
          handleFiles(e.dataTransfer.files);
        }}
      >
        <input
          className="input"
          style={{ flex: 1, minInlineSize: "180px" }}
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder={tx(
            "Optionale Notiz für nächsten Upload (z. B. Impfpass, Rechnung)…",
            "Optional note for next upload (e.g. receipt, document)…",
          )}
        />
        <span className="attachment-drop-hint">
          <Paperclip size={13} />{" "}
          {tx(
            "Dateien hierher ziehen oder Button nutzen (max. 10 MB, inkl. Sync)",
            "Drop files here or use the button (max 10 MB, synced)",
          )}
        </span>
      </div>

      {attachments.length > 0 && (
        <div className="attachment-grid">
          {attachments.map((att) => {
            const isImage = att.mimeType.startsWith("image/");
            const thumb = previewUrls[att.id];
            return (
              <article key={att.id} className="attachment-card">
                <button
                  type="button"
                  className="attachment-preview-btn"
                  onClick={() => handlePreview(att)}
                  title={tx("Vorschau / Öffnen", "Preview / Open")}
                >
                  {isImage && thumb ? (
                    <img src={thumb} alt={att.filename} className="attachment-thumb" loading="lazy" />
                  ) : (
                    <div className="attachment-file-placeholder">
                      {isImage ? <ImageIcon size={24} /> : <FileText size={24} />}
                      <span>{att.mimeType.split("/")[1]?.toUpperCase() ?? tx("DATEI", "FILE")}</span>
                    </div>
                  )}
                </button>
                <div className="attachment-info">
                  <div className="attachment-name" title={att.filename}>
                    {att.filename}
                  </div>
                  <div className="attachment-meta">
                    {formatFileSize(att.sizeBytes)} · {formatDateTime(att.createdAt)}
                  </div>
                  {att.note && <div className="attachment-note">{att.note}</div>}
                </div>
                <div className="attachment-actions">
                  <button
                    type="button"
                    className="icon-btn"
                    title={tx("Vorschau", "Preview")}
                    aria-label={tx("Vorschau", "Preview")}
                    onClick={() => handlePreview(att)}
                  >
                    <Eye size={14} />
                  </button>
                  <button
                    type="button"
                    className="icon-btn"
                    title={tx("Herunterladen", "Download")}
                    aria-label={tx("Herunterladen", "Download")}
                    onClick={() => handleDownload(att)}
                  >
                    <Download size={14} />
                  </button>
                  <button
                    type="button"
                    className="icon-btn btn-danger"
                    title={tx("Anhang löschen", "Delete attachment")}
                    aria-label={tx("Anhang löschen", "Delete attachment")}
                    onClick={() => onDeleteAttachment(att.id)}
                  >
                    <Trash2 size={14} />
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      )}

      <ModalDialog
        open={Boolean(lightbox)}
        onClose={() => setLightbox(null)}
        title={lightbox ? lightbox.meta.filename : ""}
      >
        {lightbox && (
          <div className="dialog-body">
            {lightbox.src && (
              <img src={lightbox.src} alt={lightbox.meta.filename} className="lightbox-img" />
            )}
            {lightbox.textContent !== undefined && (
              <pre className="lightbox-pre">{lightbox.textContent}</pre>
            )}
            {lightbox.meta.note && (
              <div className="timeline-note">{lightbox.meta.note}</div>
            )}
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <span className="attachment-meta">
                {formatFileSize(lightbox.meta.sizeBytes)} · {lightbox.meta.mimeType}
              </span>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => handleDownload(lightbox.meta)}
              >
                <Download size={14} />
                {tx("Herunterladen", "Download")}
              </button>
            </div>
          </div>
        )}
      </ModalDialog>
    </section>
  );
}
