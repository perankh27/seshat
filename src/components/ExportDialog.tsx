import { useState } from "react";
import {
  Archive,
  Check,
  Copy,
  Download,
  FileCode2,
  FileSpreadsheet,
  FileText,
  Loader2,
} from "lucide-react";
import { api, isTauriRuntime } from "../api";
import { useI18n } from "../i18n";
import type { EntityListItem, PredicateDef } from "../types";
import { downloadTextFile, formatFileSize, toLocalDayKey } from "../utils/format";
import { EntityPicker } from "./EntityPicker";
import { ModalDialog } from "./ModalDialog";

interface ExportDialogProps {
  open: boolean;
  entities: EntityListItem[];
  predicates: PredicateDef[];
  activeEntityId?: string;
  onClose: () => void;
}

export function ExportDialog({
  open,
  entities,
  predicates,
  activeEntityId,
  onClose,
}: ExportDialogProps) {
  const { intlLocale, tx } = useI18n();
  const isDesktop = isTauriRuntime();
  const [selectedEntityId, setSelectedEntityId] = useState<string>(
    activeEntityId ?? entities[0]?.id ?? "",
  );
  const [csvEntityId, setCsvEntityId] = useState<string>("");
  const [csvPredicateId, setCsvPredicateId] = useState<string>("");
  const [zipTargetPath, setZipTargetPath] = useState<string>("");
  const [busy, setBusy] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const today = toLocalDayKey(new Date());

  const runExport = async (
    key: string,
    fn: () => Promise<{ content: string; filename: string; mime: string }>,
    copyOnly = false,
  ) => {
    setBusy(key);
    setFeedback(null);
    try {
      const { content, filename, mime } = await fn();
      if (copyOnly) {
        await navigator.clipboard.writeText(content);
        setFeedback(
          tx(
            `In die Zwischenablage kopiert (${content.length.toLocaleString(intlLocale)} Zeichen).`,
            `Copied to clipboard (${content.length.toLocaleString(intlLocale)} chars).`,
          ),
        );
      } else {
        downloadTextFile(filename, content, mime);
        setFeedback(`${tx("Exportiert", "Exported")}: ${filename}`);
      }
    } catch (err) {
      setFeedback(`${tx("Fehler", "Error")}: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusy(null);
    }
  };

  const runZipExport = async () => {
    setBusy("zip");
    setFeedback(null);
    try {
      const res = await api.exportWorkspaceZip(isDesktop ? zipTargetPath : undefined);
      const parts = [
        `${formatFileSize(res.sizeBytes)}`,
        res.entityCount > 0 ? `${res.entityCount.toLocaleString(intlLocale)} ${tx("Objekte", "objects")}` : null,
        res.factCount > 0 ? `${res.factCount.toLocaleString(intlLocale)} ${tx("Facts", "facts")}` : null,
        `${res.attachmentCount.toLocaleString(intlLocale)} ${tx("Dateien/Bilder", "files/images")}`,
      ].filter(Boolean);
      setFeedback(`${tx("ZIP-Vollbackup gespeichert", "Full ZIP backup saved")}: ${res.path} (${parts.join(" · ")})`);
    } catch (err) {
      setFeedback(`${tx("Fehler", "Error")}: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusy(null);
    }
  };

  const targetMdEntity =
    entities.find((e) => e.id === selectedEntityId) ??
    entities.find((e) => e.id === activeEntityId) ??
    entities[0];

  return (
    <ModalDialog open={open} onClose={onClose} title={tx("Daten exportieren (ZIP / JSON / Markdown / CSV)", "Export data (ZIP / JSON / Markdown / CSV)")}>
      <div className="dialog-body">
        {feedback && (
          <div className="sync-banner" data-kind={feedback.startsWith("Fehler") || feedback.startsWith("Error") ? "err" : "ok"}>
            <Check size={15} />
            <span style={{ wordBreak: "break-word" }}>{feedback}</span>
          </div>
        )}

        {/* 1. Full ZIP Backup */}
        <section className="export-card" style={{ borderColor: "color-mix(in srgb, var(--accent) 45%, var(--border))" }}>
          <div className="export-card-head">
            <Archive size={18} style={{ color: "var(--accent)" }} />
            <div>
              <strong>{tx("Vollständiges Backup inkl. aller Bilder & Dateien (ZIP)", "Full backup incl. all images & files (ZIP)")}</strong>
              <p className="export-desc">
                {tx(
                  "Enthält workspace.json (alle Objekte, Typen, Eigenschaften & Facts) sowie sämtliche originalen Bilder und Dateianhänge im Ordner attachments/.",
                  "Includes workspace.json (all objects, types, properties & facts) plus all original images and file attachments in attachments/.",
                )}
              </p>
            </div>
          </div>
          {isDesktop && (
            <div className="field">
              <label htmlFor="exp-zip-path">{tx("Zielpfad (optional — leer = Downloads-Ordner)", "Target path (optional — blank = Downloads folder)")}</label>
              <input
                id="exp-zip-path"
                className="input"
                value={zipTargetPath}
                onChange={(e) => setZipTargetPath(e.target.value)}
                placeholder={`~/Downloads/seshat-backup-${today}.zip`}
              />
            </div>
          )}
          <div className="export-actions">
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={busy !== null}
              onClick={runZipExport}
            >
              {busy === "zip" ? (
                <Loader2 size={14} className="spin" />
              ) : (
                <Download size={14} />
              )}
              {busy === "zip" ? tx("Erstelle ZIP-Vollbackup…", "Creating ZIP backup…") : tx("ZIP-Vollbackup erstellen", "Create ZIP backup")}
            </button>
          </div>
        </section>

        {/* 2. Workspace JSON */}
        <section className="export-card">
          <div className="export-card-head">
            <FileCode2 size={18} />
            <div>
              <strong>{tx("Workspace-Daten (JSON, ohne Dateianhänge)", "Workspace data (JSON, without file attachments)")}</strong>
              <p className="export-desc">
                {tx(
                  "Alle Objekte, Notizen, Typen, Eigenschaften, Facts und Anhang-Metadaten als einzelne JSON-Datei (ohne Binärdaten der Bilder).",
                  "All objects, notes, types, properties, facts, and attachment metadata as a single JSON file.",
                )}
              </p>
            </div>
          </div>
          <div className="export-actions">
            <button
              type="button"
              className="btn btn-sm"
              disabled={busy !== null}
              onClick={() =>
                runExport("json", async () => ({
                  content: await api.exportWorkspaceJson(),
                  filename: `seshat-workspace-${today}.json`,
                  mime: "application/json;charset=utf-8",
                }))
              }
            >
              <Download size={14} />
              {tx("JSON herunterladen", "Download JSON")}
            </button>
          </div>
        </section>

        {/* 3. Entity Markdown */}
        <section className="export-card">
          <div className="export-card-head">
            <FileText size={18} />
            <div>
              <strong>{tx("Objekt-Bericht (Markdown)", "Object report (Markdown)")}</strong>
              <p className="export-desc">
                {tx(
                  "Eigenschaften, formatierte Notizen, Verknüpfungen, Anhänge und Fact-Tabelle als lesbare .md-Datei.",
                  "Properties, formatted notes, links, attachments, and fact table as a readable .md file.",
                )}
              </p>
            </div>
          </div>
          <div className="field">
            <label htmlFor="exp-md-entity">{tx("Objekt", "Object")}</label>
            <EntityPicker
              id="exp-md-entity"
              entities={entities}
              value={targetMdEntity?.id ?? ""}
              onChange={setSelectedEntityId}
              allowClear={false}
              ariaLabel={tx("Objekt für Markdown-Export", "Object for Markdown export")}
            />
          </div>
          <div className="export-actions">
            <button
              type="button"
              className="btn btn-sm"
              disabled={busy !== null || !targetMdEntity}
              onClick={() =>
                targetMdEntity &&
                runExport("md", async () => ({
                  content: await api.exportEntityMarkdown(targetMdEntity.id),
                  filename: `${targetMdEntity.title.toLowerCase().replace(/[^a-z0-9äöüß-]+/gi, "-")}-${today}.md`,
                  mime: "text/markdown;charset=utf-8",
                }))
              }
            >
              <Download size={14} />
              {tx("Markdown laden", "Download Markdown")}
            </button>
            <button
              type="button"
              className="btn btn-sm"
              disabled={busy !== null || !targetMdEntity}
              onClick={() =>
                targetMdEntity &&
                runExport(
                  "md-copy",
                  async () => ({
                    content: await api.exportEntityMarkdown(targetMdEntity.id),
                    filename: "export.md",
                    mime: "text/markdown;charset=utf-8",
                  }),
                  true,
                )
              }
            >
              <Copy size={14} />
              {tx("Kopieren", "Copy")}
            </button>
          </div>
        </section>

        {/* 4. Facts CSV */}
        <section className="export-card">
          <div className="export-card-head">
            <FileSpreadsheet size={18} />
            <div>
              <strong>{tx("Messwerte & Facts (CSV)", "Measurements & Facts (CSV)")}</strong>
              <p className="export-desc">
                {tx(
                  "Ideal für Tabellenkalkulation, Auswertung oder Berichte.",
                  "Ideal for spreadsheets, analysis, or reports.",
                )}
              </p>
            </div>
          </div>
          <div className="form-grid">
            <div className="field">
              <label htmlFor="exp-csv-entity">{tx("Objekt (optional)", "Object (optional)")}</label>
              <EntityPicker
                id="exp-csv-entity"
                entities={entities}
                value={csvEntityId}
                onChange={setCsvEntityId}
                placeholder={tx("Alle Objekte", "All objects")}
                clearLabel={tx("Alle Objekte", "All objects")}
                ariaLabel={tx("Objekt für CSV-Export", "Object for CSV export")}
              />
            </div>
            <div className="field">
              <label htmlFor="exp-csv-pred">{tx("Eigenschaft (optional)", "Property (optional)")}</label>
              <select
                id="exp-csv-pred"
                className="select"
                value={csvPredicateId}
                onChange={(e) => setCsvPredicateId(e.target.value)}
              >
                <option value="">{tx("Alle Eigenschaften", "All properties")}</option>
                {predicates.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.icon} {p.title}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div className="export-actions">
            <button
              type="button"
              className="btn btn-sm"
              disabled={busy !== null}
              onClick={() =>
                runExport("csv", async () => ({
                  content: await api.exportFactsCsv(
                    csvEntityId || undefined,
                    csvPredicateId || undefined,
                  ),
                  filename: `seshat-facts-${today}.csv`,
                  mime: "text/csv;charset=utf-8",
                }))
              }
            >
              <Download size={14} />
              {tx("CSV herunterladen", "Download CSV")}
            </button>
          </div>
        </section>
      </div>
    </ModalDialog>
  );
}
