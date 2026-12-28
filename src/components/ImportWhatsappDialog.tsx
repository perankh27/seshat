import { useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  FileArchive,
  Loader2,
  Lock,
  MessageSquare,
  Upload,
} from "lucide-react";
import { api } from "../api";
import { useI18n } from "../i18n";
import type {
  EntityListItem,
  EntityRefBadge,
  WhatsappImportPreview,
  WhatsappImportResult,
} from "../types";
import { readFileAsBase64 } from "../utils/format";
import { resolveWorkspaceModel } from "../utils/workspaceModel";
import { EntityPicker } from "./EntityPicker";
import { ModalDialog } from "./ModalDialog";

interface ImportWhatsappDialogProps {
  open: boolean;
  types: EntityRefBadge[];
  entities: EntityListItem[];
  onClose: () => void;
  onImported: () => Promise<void>;
  onSelectEntity?: (entityId: string) => void;
}

const MAX_UPLOAD_BYTES = 50 * 1024 * 1024;

function isoDaysAgo(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() - days);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function ImportWhatsappDialog({
  open,
  types,
  entities,
  onClose,
  onImported,
  onSelectEntity,
}: ImportWhatsappDialogProps) {
  const { tx } = useI18n();
  const fileRef = useRef<HTMLInputElement | null>(null);
  const [filename, setFilename] = useState("");
  const [dataBase64, setDataBase64] = useState("");
  const [preview, setPreview] = useState<WhatsappImportPreview | null>(null);
  const [result, setResult] = useState<WhatsappImportResult | null>(null);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Import options
  const [chatName, setChatName] = useState("");
  const [contactEntityId, setContactEntityId] = useState("");
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");
  const [includeMedia, setIncludeMedia] = useState(true);
  const [markSensitive, setMarkSensitive] = useState(true);

  const model = useMemo(() => resolveWorkspaceModel(types), [types]);

  const contactEntities = useMemo(() => {
    if (model.contactTypeIds.length === 0) return entities;
    const set = new Set(model.contactTypeIds);
    return entities.filter((e) => e.types.some((t) => set.has(t.id)));
  }, [entities, model.contactTypeIds]);

  const resetAll = () => {
    setFilename("");
    setDataBase64("");
    setPreview(null);
    setResult(null);
    setError(null);
    setChatName("");
    setContactEntityId("");
    setFromDate("");
    setToDate("");
    setIncludeMedia(true);
    setMarkSensitive(true);
    if (fileRef.current) fileRef.current.value = "";
  };

  const handleClose = () => {
    if (importing) return;
    resetAll();
    onClose();
  };

  const handleFileSelected = async (file: File | undefined) => {
    if (!file) return;
    setError(null);
    setResult(null);
    if (file.size === 0) {
      setError(tx("Die ausgewählte Datei ist leer.", "Selected file is empty."));
      return;
    }
    if (file.size > MAX_UPLOAD_BYTES) {
      setError(
        tx(
          "Die Export-Datei ist größer als 50 MB. Tipp: Exportiere große Chats ohne Videos (oder nur die .txt-Datei).",
          "Export file exceeds 50 MB. Tip: export large chats without videos (or just the .txt file).",
        ),
      );
      return;
    }

    setLoadingPreview(true);
    try {
      const b64 = await readFileAsBase64(file);
      const pv = await api.previewWhatsappImport(file.name, b64, model.contactTypeIds);
      setFilename(file.name);
      setDataBase64(b64);
      setPreview(pv);
      setChatName(pv.chatName);
      setContactEntityId(pv.matchedContact?.id ?? "");
      setFromDate("");
      setToDate("");
    } catch (err) {
      setPreview(null);
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoadingPreview(false);
    }
  };

  const filteredDays = useMemo(() => {
    if (!preview) return [];
    return preview.days.filter((d) => {
      if (fromDate && d.date < fromDate) return false;
      if (toDate && d.date > toDate) return false;
      return true;
    });
  }, [preview, fromDate, toDate]);

  const filteredMessageCount = useMemo(
    () => filteredDays.reduce((acc, d) => acc + d.messageCount, 0),
    [filteredDays],
  );

  const handleImport = async () => {
    if (!preview || !dataBase64 || importing) return;
    setImporting(true);
    setError(null);
    try {
      const res = await api.importWhatsappFile({
        filename,
        dataBase64,
        chatNameOverride: chatName.trim() || undefined,
        contactEntityId: contactEntityId || undefined,
        communicationTypeId: model.communicationTypeId || undefined,
        fromDate: fromDate.trim() || undefined,
        toDate: toDate.trim() || undefined,
        includeMedia,
        markSensitive,
      });
      setResult(res);
      await onImported();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setImporting(false);
    }
  };

  return (
    <ModalDialog
      open={open}
      onClose={handleClose}
      title={tx("WhatsApp-Chat importieren (.zip / .txt)", "Import WhatsApp Chat (.zip / .txt)")}
    >
      <div className="dialog-body">
        {error && (
          <div className="bday-cal-error" role="alert" style={{ marginBlockEnd: "0.75rem" }}>
            <AlertCircle size={15} />
            <span>{error}</span>
          </div>
        )}

        {result ? (
          <div className="formula-detail-card">
            <div style={{ display: "flex", alignItems: "center", gap: "0.5rem", fontWeight: 650, fontSize: "1rem", marginBlockEnd: "0.5rem" }}>
              <CheckCircle2 size={18} style={{ color: "#10b981" }} />
              <span>{tx("WhatsApp-Import abgeschlossen", "WhatsApp import finished")}</span>
            </div>
            <div style={{ display: "flex", flexWrap: "wrap", gap: "0.45rem", marginBlockEnd: "0.65rem" }}>
              <span className="pill">💬 {result.chatName}</span>
              <span className="pill">{tx(`${result.daysCreated} Tage neu`, `${result.daysCreated} days created`)}</span>
              {result.daysUpdated > 0 && (
                <span className="pill">{tx(`${result.daysUpdated} Tage ergänzt`, `${result.daysUpdated} days updated`)}</span>
              )}
              <span className="pill">{tx(`${result.messagesImported} Nachrichten`, `${result.messagesImported} messages`)}</span>
              {result.messagesSkipped > 0 && (
                <span className="pill">{tx(`${result.messagesSkipped} Duplikate übersprungen`, `${result.messagesSkipped} duplicates skipped`)}</span>
              )}
              {result.attachmentsImported > 0 && (
                <span className="pill">{tx(`${result.attachmentsImported} Medien`, `${result.attachmentsImported} media`)}</span>
              )}
            </div>
            <p className="formula-toggle-hint">
              {tx(
                "Alle importierten Tage sind als Objekte vom Typ „Kommunikation“ gespeichert und erscheinen automatisch im passenden Tagesjournal unter dem Tab „💬 Kommunikation“.",
                'All imported days are saved as "Communication" objects and appear automatically in each matching daily journal under the "💬 Communication" tab.',
              )}
            </p>
            {result.createdEntityIds.length > 0 && onSelectEntity && (
              <button
                type="button"
                className="btn btn-sm"
                style={{ marginBlockStart: "0.6rem" }}
                onClick={() => {
                  const firstId = result.createdEntityIds[result.createdEntityIds.length - 1];
                  handleClose();
                  onSelectEntity(firstId);
                }}
              >
                <MessageSquare size={14} />
                <span>{tx("Neuesten importierten Tag öffnen", "Open latest imported day")}</span>
              </button>
            )}
          </div>
        ) : !preview ? (
          <div style={{ display: "flex", flexDirection: "column", gap: "0.85rem" }}>
            <p style={{ margin: 0, fontSize: "0.84rem", color: "var(--text-muted)", lineHeight: 1.45 }}>
              {tx(
                "Nutze in WhatsApp am Handy: Chat öffnen → ⋮ → Mehr → „Chat exportieren“ (mit oder ohne Medien als .zip oder .txt). Seshat legt pro aktivem Tag ein „Kommunikation“-Objekt an und dedupliziert bei späteren Exporten automatisch.",
                'In WhatsApp on your phone: open chat → ⋮ → More → "Export chat" (with or without media as .zip or .txt). Seshat creates one "Communication" object per active day and automatically deduplicates on re-imports.',
              )}
            </p>

            <input
              ref={fileRef}
              type="file"
              accept=".zip,.txt,text/plain,application/zip"
              style={{ display: "none" }}
              onChange={(e) => void handleFileSelected(e.target.files?.[0])}
            />

            <button
              type="button"
              className="attachment-dropzone"
              style={{ cursor: "pointer", justifyContent: "center", padding: "1.6rem 1rem" }}
              disabled={loadingPreview}
              onClick={() => fileRef.current?.click()}
            >
              {loadingPreview ? (
                <>
                  <Loader2 size={18} className="spin" />
                  <span>{tx("Analysiere WhatsApp-Export…", "Analyzing WhatsApp export…")}</span>
                </>
              ) : (
                <>
                  <FileArchive size={20} />
                  <span>
                    <strong>{tx("WhatsApp-Export (.zip oder .txt) auswählen", "Choose WhatsApp export (.zip or .txt)")}</strong>
                  </span>
                </>
              )}
            </button>
          </div>
        ) : (
          <div className="form-grid">
            <div className="field field-full">
              <div style={{ display: "flex", flexWrap: "wrap", gap: "0.4rem", alignItems: "center" }}>
                <span className="pill">📄 {preview.filename}</span>
                <span className="pill">{tx(`${preview.totalDays} aktive Tage`, `${preview.totalDays} active days`)}</span>
                <span className="pill">{tx(`${preview.totalMessages} Nachrichten`, `${preview.totalMessages} messages`)}</span>
                {preview.mediaFilesInArchive > 0 && (
                  <span className="pill">📎 {preview.mediaFilesInArchive} {tx("Medien im ZIP", "media in ZIP")}</span>
                )}
                {preview.firstDate && preview.lastDate && (
                  <span className="pill">{preview.firstDate} → {preview.lastDate}</span>
                )}
              </div>
            </div>

            <div className="field">
              <label htmlFor="wa-chat-name">{tx("Chat-Name", "Chat name")}</label>
              <input
                id="wa-chat-name"
                className="input"
                value={chatName}
                onChange={(e) => setChatName(e.target.value)}
                placeholder="z. B. Sabine"
              />
            </div>

            <div className="field">
              <label>{tx("Verknüpfter Kontakt (Person / Firma)", "Linked contact (Person / Company)")}</label>
              <EntityPicker
                entities={contactEntities}
                value={contactEntityId}
                onChange={setContactEntityId}
                compact
                placeholder={tx("Optionalen Kontakt wählen…", "Choose optional contact…")}
                emptyLabel={tx("Keine Kontakte gefunden (Typen unter Einstellungen → Struktur & Journal)", "No contacts found (configure under Settings → Structure & Journal)")}
                ariaLabel={tx("Kontakt auswählen", "Select contact")}
              />
            </div>

            <div className="field field-full">
              <label>{tx("Zeitraum eingrenzen (optional)", "Filter date range (optional)")}</label>
              <div style={{ display: "flex", flexWrap: "wrap", gap: "0.35rem", marginBlockEnd: "0.45rem" }}>
                <button
                  type="button"
                  className={!fromDate && !toDate ? "pill pill-active" : "pill pill-toggle"}
                  onClick={() => {
                    setFromDate("");
                    setToDate("");
                  }}
                >
                  {tx("Alle Tage", "All days")}
                </button>
                <button
                  type="button"
                  className="pill pill-toggle"
                  onClick={() => {
                    setFromDate(isoDaysAgo(30));
                    setToDate("");
                  }}
                >
                  {tx("Letzte 30 Tage", "Last 30 days")}
                </button>
                <button
                  type="button"
                  className="pill pill-toggle"
                  onClick={() => {
                    setFromDate(isoDaysAgo(90));
                    setToDate("");
                  }}
                >
                  {tx("Letzte 90 Tage", "Last 90 days")}
                </button>
                <button
                  type="button"
                  className="pill pill-toggle"
                  onClick={() => {
                    setFromDate(`${new Date().getFullYear()}-01-01`);
                    setToDate("");
                  }}
                >
                  {tx("Dieses Jahr", "This year")}
                </button>
              </div>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "0.5rem" }}>
                <input
                  type="date"
                  className="input"
                  value={fromDate}
                  onChange={(e) => setFromDate(e.target.value)}
                  aria-label={tx("Ab Datum", "From date")}
                />
                <input
                  type="date"
                  className="input"
                  value={toDate}
                  onChange={(e) => setToDate(e.target.value)}
                  aria-label={tx("Bis Datum", "To date")}
                />
              </div>
            </div>

            <div className="field field-full" style={{ display: "flex", flexDirection: "column", gap: "0.4rem" }}>
              {preview.mediaFilesInArchive > 0 && (
                <label className="checkbox-row">
                  <input
                    type="checkbox"
                    checked={includeMedia}
                    onChange={(e) => setIncludeMedia(e.target.checked)}
                  />
                  <span>
                    {tx(
                      `Medien aus der ZIP-Datei einbetten (${preview.mediaFilesInArchive} Dateien)`,
                      `Embed media from ZIP archive (${preview.mediaFilesInArchive} files)`,
                    )}
                  </span>
                </label>
              )}
              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={markSensitive}
                  onChange={(e) => setMarkSensitive(e.target.checked)}
                />
                <span style={{ display: "inline-flex", alignItems: "center", gap: "0.35rem" }}>
                  <Lock size={13} />
                  {tx(
                    "Als „Sensible Daten“ markieren (nur lokales KI-Modell darf lesen)",
                    'Mark as "Sensitive Data" (only local AI model may read)',
                  )}
                </span>
              </label>
            </div>

            <div className="field field-full">
              <label>
                {tx(
                  `Vorschau (${filteredDays.length} Tage · ${filteredMessageCount} Nachrichten)`,
                  `Preview (${filteredDays.length} days · ${filteredMessageCount} messages)`,
                )}
              </label>
              <div className="wa-preview-list">
                {filteredDays.slice(0, 25).map((d) => (
                  <div key={d.date} className="wa-preview-row">
                    <span className="wa-preview-date">{d.date}</span>
                    <span className="wa-preview-sample" title={d.sample}>
                      {d.sample}
                    </span>
                    <span className="mode-badge">
                      {d.messageCount}×
                      {d.mediaCount > 0 ? ` · 📎${d.mediaCount}` : ""}
                    </span>
                    {d.alreadyImported && (
                      <span className="mode-badge" title={tx("Bereits vorhanden — nur neue Nachrichten werden ergänzt", "Already exists — only new messages will be appended")}>
                        {tx("ergänzen", "append")}
                      </span>
                    )}
                  </div>
                ))}
                {filteredDays.length > 25 && (
                  <div className="wa-preview-more">
                    {tx(
                      `… und ${filteredDays.length - 25} weitere Tage`,
                      `… and ${filteredDays.length - 25} more days`,
                    )}
                  </div>
                )}
              </div>
            </div>
          </div>
        )}
      </div>

      <div className="dialog-footer">
        {preview && !result && (
          <button
            type="button"
            className="btn"
            style={{ marginInlineEnd: "auto" }}
            disabled={importing}
            onClick={resetAll}
          >
            <Upload size={14} />
            <span>{tx("Andere Datei", "Other file")}</span>
          </button>
        )}
        <button type="button" className="btn" onClick={handleClose} disabled={importing}>
          {result ? tx("Schließen", "Close") : tx("Abbrechen", "Cancel")}
        </button>
        {preview && !result && (
          <button
            type="button"
            className="btn btn-primary"
            disabled={importing || filteredDays.length === 0}
            onClick={() => void handleImport()}
          >
            {importing ? (
              <>
                <Loader2 size={14} className="spin" />
                <span>{tx("Importiere…", "Importing…")}</span>
              </>
            ) : (
              <>
                <MessageSquare size={14} />
                <span>
                  {tx(
                    `${filteredDays.length} Tage importieren`,
                    `Import ${filteredDays.length} days`,
                  )}
                </span>
              </>
            )}
          </button>
        )}
      </div>
    </ModalDialog>
  );
}
