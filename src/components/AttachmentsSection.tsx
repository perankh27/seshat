import { useEffect, useRef, useState } from "react";
import {
  AudioLines,
  Check,
  Copy,
  Download,
  ExternalLink,
  Eye,
  FileText,
  Image as ImageIcon,
  Mic,
  Paperclip,
  ScanText,
  Sparkles,
  Trash2,
  Upload,
} from "lucide-react";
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
  onRefreshEntity?: () => Promise<void>;
}

export function AttachmentsSection({
  entityId,
  attachments,
  onAddAttachment,
  onDeleteAttachment,
  onRefreshEntity,
}: AttachmentsSectionProps) {
  const { tx } = useI18n();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [note, setNote] = useState("");
  const [uploading, setUploading] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ocrBusyId, setOcrBusyId] = useState<string | null>(null);
  const [ocrOverrides, setOcrOverrides] = useState<Record<string, string>>({});
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [previewUrls, setPreviewUrls] = useState<Record<string, string>>({});
  const [lightbox, setLightbox] = useState<{
    meta: AttachmentMeta;
    src?: string;
    audioSrc?: string;
    pdfSrc?: string;
    pdfObjectUrl?: string;
    textContent?: string;
  } | null>(null);

  const isDesktop = isTauriRuntime();

  const closeLightbox = () => {
    setLightbox((prev) => {
      if (prev?.pdfObjectUrl) {
        URL.revokeObjectURL(prev.pdfObjectUrl);
      }
      return null;
    });
  };

  useEffect(() => {
    return () => {
      if (lightbox?.pdfObjectUrl) {
        URL.revokeObjectURL(lightbox.pdfObjectUrl);
      }
    };
  }, [lightbox?.pdfObjectUrl]);

  const isPdfAttachment = (att: AttachmentMeta): boolean => {
    const mime = att.mimeType.toLowerCase();
    const name = att.filename.toLowerCase();
    return mime === "application/pdf" || name.endsWith(".pdf");
  };

  const isAudioAttachment = (att: AttachmentMeta): boolean => {
    const mime = att.mimeType.toLowerCase();
    const name = att.filename.toLowerCase();
    if (mime.startsWith("audio/") || mime === "application/ogg") return true;
    return [".ogg", ".oga", ".opus", ".mp3", ".m4a", ".wav", ".webm", ".aac", ".flac"].some((ext) =>
      name.endsWith(ext),
    );
  };

  // Lazy-load image thumbnails and audio player sources
  useEffect(() => {
    let cancelled = false;
    const mediaAtts = attachments.filter(
      (a) => a.mimeType.startsWith("image/") || isAudioAttachment(a),
    );
    if (mediaAtts.length === 0) return;

    if (!isDesktop) {
      const urls: Record<string, string> = {};
      for (const att of mediaAtts) {
        urls[att.id] = api.getWebAttachmentUrl(att.id);
      }
      setPreviewUrls((prev) => ({ ...prev, ...urls }));
      return;
    }

    (async () => {
      for (const att of mediaAtts) {
        if (previewUrls[att.id] || cancelled) continue;
        try {
          const data = await api.getAttachmentData(att.id);
          if (!cancelled) {
            const safeMime =
              data.meta.mimeType && data.meta.mimeType !== "application/octet-stream"
                ? data.meta.mimeType
                : isAudioAttachment(att)
                  ? "audio/ogg"
                  : "image/jpeg";
            setPreviewUrls((prev) => ({
              ...prev,
              [att.id]: `data:${safeMime};base64,${data.dataBase64}`,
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

  const getExtractedText = (att: AttachmentMeta): string => {
    if (Object.prototype.hasOwnProperty.call(ocrOverrides, att.id)) {
      return ocrOverrides[att.id];
    }
    return att.extractedText ?? "";
  };

  const supportsOcr = (att: AttachmentMeta): boolean => {
    const mime = att.mimeType.toLowerCase();
    const name = att.filename.toLowerCase();
    return mime.startsWith("image/") || mime === "application/pdf" || name.endsWith(".pdf");
  };

  const handleRunOcr = async (att: AttachmentMeta, forceAi = false) => {
    if (ocrBusyId) return;
    setError(null);
    setOcrBusyId(att.id);
    try {
      const res = await api.ocrAttachment(att.id, forceAi);
      setOcrOverrides((prev) => ({ ...prev, [att.id]: res.text }));
      if (lightbox && lightbox.meta.id === att.id) {
        setLightbox({ ...lightbox, meta: { ...lightbox.meta, extractedText: res.text } });
      }
      await onRefreshEntity?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setOcrBusyId(null);
    }
  };

  const handleTranscribe = async (att: AttachmentMeta, forceCloud = false) => {
    if (ocrBusyId) return;
    setError(null);
    setOcrBusyId(att.id);
    try {
      const res = await api.transcribeAttachment(att.id, forceCloud);
      setOcrOverrides((prev) => ({ ...prev, [att.id]: res.text }));
      if (lightbox && lightbox.meta.id === att.id) {
        setLightbox({ ...lightbox, meta: { ...lightbox.meta, extractedText: res.text } });
      }
      await onRefreshEntity?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setOcrBusyId(null);
    }
  };

  const handleCopyText = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      window.setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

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
    const extracted = getExtractedText(att);
    if (att.mimeType.startsWith("image/")) {
      let src = previewUrls[att.id];
      if (!src) {
        const data = await api.getAttachmentData(att.id);
        src = `data:${data.meta.mimeType};base64,${data.dataBase64}`;
      }
      setLightbox({ meta: att, src });
    } else if (isPdfAttachment(att)) {
      if (!isDesktop) {
        setLightbox({ meta: att, pdfSrc: api.getWebAttachmentUrl(att.id) });
      } else {
        const data = await api.getAttachmentData(att.id);
        const bin = atob(data.dataBase64);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
        const blob = new Blob([bytes], { type: "application/pdf" });
        const objectUrl = URL.createObjectURL(blob);
        setLightbox({ meta: att, pdfSrc: objectUrl, pdfObjectUrl: objectUrl });
      }
    } else if (isAudioAttachment(att)) {
      let audioSrc = previewUrls[att.id];
      if (!audioSrc) {
        const data = await api.getAttachmentData(att.id);
        const safeMime =
          data.meta.mimeType && data.meta.mimeType !== "application/octet-stream"
            ? data.meta.mimeType
            : "audio/ogg";
        audioSrc = `data:${safeMime};base64,${data.dataBase64}`;
      }
      setLightbox({ meta: att, audioSrc });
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
    } else if (extracted) {
      // PDF with extracted text opens right in the lightbox so the user can read/copy/re-OCR it
      setLightbox({ meta: att });
    } else {
      await handleDownload(att);
    }
  };

  const lightboxExtracted = lightbox ? getExtractedText(lightbox.meta) : "";

  return (
    <section aria-label={tx("Anhänge & Fotos", "Attachments & Photos")}>
      <div className="section-bar">
        <h2 className="section-title">{tx("Anhänge & Fotos", "Attachments & Photos")} ({attachments.length})</h2>
        <div style={{ display: "flex", gap: "0.4rem", alignItems: "center" }}>
          <input
            ref={fileInputRef}
            type="file"
            multiple
            accept="image/*,audio/*,.pdf,.txt,.md,.csv,.json,.ogg,.opus,.mp3,.m4a,.wav,.webm,.flac,.aac"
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
            "Dateien hierher ziehen (PDFs werden automatisch volltextindexiert · max. 10 MB)",
            "Drop files here (PDFs are automatically full-text indexed · max 10 MB)",
          )}
        </span>
      </div>

      {attachments.length > 0 && (
        <div className="attachment-grid">
          {attachments.map((att) => {
            const isImage = att.mimeType.startsWith("image/");
            const isAudio = isAudioAttachment(att);
            const thumb = previewUrls[att.id];
            const extracted = getExtractedText(att);
            const canOcr = supportsOcr(att);
            const isOcrBusy = ocrBusyId === att.id;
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
                  ) : isAudio ? (
                    <div className="attachment-file-placeholder">
                      <Mic size={24} />
                      <span>AUDIO</span>
                    </div>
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
                  {isAudio && thumb && (
                    <audio
                      controls
                      preload="metadata"
                      src={thumb}
                      style={{ inlineSize: "100%", height: "32px", marginBlockStart: "0.3rem" }}
                    />
                  )}
                  {extracted && (
                    <button
                      type="button"
                      className="attachment-indexed-badge"
                      onClick={() =>
                        setLightbox({
                          meta: att,
                          src: isImage ? thumb : undefined,
                          audioSrc: isAudio ? thumb : undefined,
                        })
                      }
                      title={
                        isAudio
                          ? tx("Transkript anzeigen", "View transcript")
                          : tx("Indexierten Volltext anzeigen", "View indexed full text")
                      }
                    >
                      {isAudio ? <AudioLines size={11} /> : <ScanText size={11} />}
                      <span>
                        {isAudio ? tx("Transkribiert", "Transcribed") : tx("Text indexiert", "Text indexed")}
                      </span>
                    </button>
                  )}
                  {att.note && <div className="attachment-note">{att.note}</div>}
                </div>
                <div className="attachment-actions">
                  {isAudio && (
                    <button
                      type="button"
                      className="icon-btn"
                      disabled={Boolean(ocrBusyId)}
                      title={
                        extracted
                          ? tx("Erneut transkribieren", "Transcribe again")
                          : tx("Sprachaufnahme transkribieren (Whisper / KI)", "Transcribe audio (Whisper / AI)")
                      }
                      aria-label={tx("Transkribieren", "Transcribe")}
                      onClick={() => handleTranscribe(att, false)}
                    >
                      <AudioLines size={14} className={isOcrBusy ? "spin" : undefined} />
                    </button>
                  )}
                  {canOcr && (
                    <button
                      type="button"
                      className="icon-btn"
                      disabled={Boolean(ocrBusyId)}
                      title={
                        extracted
                          ? tx("Mit KI-OCR verfeinern (Handschrift & Tabellen)", "Refine with AI-OCR (handwriting & tables)")
                          : tx("Text auslesen (Lokal / OCR)", "Extract text (Local / OCR)")
                      }
                      aria-label={tx("Text auslesen (OCR)", "Extract text (OCR)")}
                      onClick={() => handleRunOcr(att, Boolean(extracted))}
                    >
                      {extracted ? (
                        <Sparkles size={14} className={isOcrBusy ? "spin" : undefined} />
                      ) : (
                        <ScanText size={14} className={isOcrBusy ? "spin" : undefined} />
                      )}
                    </button>
                  )}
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
        onClose={closeLightbox}
        className={lightbox?.pdfSrc ? "modal-pdf-preview" : undefined}
        title={lightbox ? lightbox.meta.filename : ""}
      >
        {lightbox && (
          <div className="dialog-body">
            {lightbox.src && (
              <img src={lightbox.src} alt={lightbox.meta.filename} className="lightbox-img" />
            )}
            {lightbox.pdfSrc && (
              <div className="lightbox-pdf-wrap">
                <iframe
                  src={lightbox.pdfSrc}
                  title={lightbox.meta.filename}
                  className="lightbox-pdf"
                />
                <div style={{ display: "flex", justifyContent: "flex-end", marginBlockStart: "0.35rem" }}>
                  <a
                    href={lightbox.pdfSrc}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="btn btn-sm"
                  >
                    <ExternalLink size={13} />
                    {tx("In eigenem Tab / PDF-Viewer öffnen", "Open in new tab / PDF viewer")}
                  </a>
                </div>
              </div>
            )}
            {lightbox.audioSrc && (
              <div style={{ display: "flex", flexDirection: "column", gap: "0.5rem" }}>
                <audio controls src={lightbox.audioSrc} style={{ inlineSize: "100%" }} />
                <div style={{ display: "flex", gap: "0.45rem", flexWrap: "wrap" }}>
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={Boolean(ocrBusyId)}
                    onClick={() => handleTranscribe(lightbox.meta, false)}
                  >
                    <AudioLines size={13} className={ocrBusyId === lightbox.meta.id ? "spin" : undefined} />
                    <span>
                      {ocrBusyId === lightbox.meta.id
                        ? tx("Transkribiere…", "Transcribing…")
                        : lightboxExtracted
                          ? tx("Erneut transkribieren", "Re-transcribe")
                          : tx("Jetzt transkribieren", "Transcribe now")}
                    </span>
                  </button>
                </div>
              </div>
            )}
            {lightbox.textContent !== undefined && (
              <pre className="lightbox-pre">{lightbox.textContent}</pre>
            )}
            {lightboxExtracted && (
              <div className="attachment-ocr-box">
                <div className="attachment-ocr-head">
                  <span>
                    <ScanText size={13} />{" "}
                    {tx("Extrahierter / indexierter Volltext", "Extracted / indexed full text")}
                  </span>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => handleCopyText(lightbox.meta.id, lightboxExtracted)}
                  >
                    {copiedId === lightbox.meta.id ? <Check size={13} /> : <Copy size={13} />}
                    {copiedId === lightbox.meta.id
                      ? tx("Kopiert", "Copied")
                      : tx("Kopieren", "Copy")}
                  </button>
                </div>
                <pre className="lightbox-pre">{lightboxExtracted}</pre>
              </div>
            )}
            {lightbox.meta.note && (
              <div className="timeline-note">{lightbox.meta.note}</div>
            )}
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "0.45rem" }}>
              <span className="attachment-meta">
                {formatFileSize(lightbox.meta.sizeBytes)} · {lightbox.meta.mimeType}
              </span>
              <div style={{ display: "flex", gap: "0.4rem", flexWrap: "wrap" }}>
                {supportsOcr(lightbox.meta) && (
                  <>
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={Boolean(ocrBusyId)}
                      onClick={() => handleRunOcr(lightbox.meta, false)}
                      title={tx("Schnelles Offline-OCR (Tesseract / PDF)", "Fast offline OCR (Tesseract / PDF)")}
                    >
                      <ScanText size={14} className={ocrBusyId === lightbox.meta.id ? "spin" : undefined} />
                      {ocrBusyId === lightbox.meta.id
                        ? tx("Lese Text aus…", "Extracting text…")
                        : tx("Text erkennen", "Recognize text")}
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={Boolean(ocrBusyId)}
                      onClick={() => handleRunOcr(lightbox.meta, true)}
                      title={tx("Mit KI-OCR verfeinern (Handschrift & komplexe Layouts)", "Refine with AI-OCR (handwriting & complex layouts)")}
                    >
                      <Sparkles size={14} className={ocrBusyId === lightbox.meta.id ? "spin" : undefined} />
                      {tx("Mit KI verfeinern", "Refine with AI")}
                    </button>
                  </>
                )}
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
          </div>
        )}
      </ModalDialog>
    </section>
  );
}
