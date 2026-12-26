import { useState, type FormEvent } from "react";
import { AlertCircle, CheckCircle2, FolderSearch, Loader2, Upload } from "lucide-react";
import { api } from "../api";
import { useI18n } from "../i18n";
import type { ObsidianImportResult, ObsidianPreview } from "../types";
import { formatFileSize } from "../utils/format";
import { ModalDialog } from "./ModalDialog";

const LAST_OBSIDIAN_PATH_KEY = "seshat_last_obsidian_path";

interface ImportObsidianDialogProps {
  open: boolean;
  onClose: () => void;
  onImported: () => Promise<void>;
}

export function ImportObsidianDialog({ open, onClose, onImported }: ImportObsidianDialogProps) {
  const { tx } = useI18n();
  const [path, setPath] = useState(() => {
    try {
      return localStorage.getItem(LAST_OBSIDIAN_PATH_KEY) ?? "";
    } catch {
      return "";
    }
  });
  const [defaultTypeName, setDefaultTypeName] = useState("Page");
  const [useFoldersAsTypes, setUseFoldersAsTypes] = useState(true);
  const [useTagsAsTypes, setUseTagsAsTypes] = useState(true);
  const [importFrontmatterFacts, setImportFrontmatterFacts] = useState(true);
  const [includeMedia, setIncludeMedia] = useState(true);
  const [skipExisting, setSkipExisting] = useState(true);

  const [preview, setPreview] = useState<ObsidianPreview | null>(null);
  const [analyzing, setAnalyzing] = useState(false);
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<ObsidianImportResult | null>(null);

  const handleAnalyze = async (e?: FormEvent) => {
    e?.preventDefault();
    const trimmed = path.trim();
    if (!trimmed || analyzing) return;
    setAnalyzing(true);
    setError(null);
    setResult(null);
    try {
      try {
        localStorage.setItem(LAST_OBSIDIAN_PATH_KEY, trimmed);
      } catch {
        // ignore
      }
      const pv = await api.previewObsidianVault(trimmed);
      setPreview(pv);
    } catch (err) {
      setPreview(null);
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setAnalyzing(false);
    }
  };

  const handleImport = async () => {
    if (!preview || importing) return;
    setImporting(true);
    setError(null);
    setResult(null);
    try {
      const res = await api.importObsidianVault({
        path: preview.sourcePath,
        defaultTypeName: defaultTypeName.trim() || "Page",
        useFoldersAsTypes,
        useTagsAsTypes,
        importFrontmatterFacts,
        includeMedia,
        skipExisting,
      });
      setResult(res);
      await onImported();
      const refreshed = await api.previewObsidianVault(preview.sourcePath);
      setPreview(refreshed);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setImporting(false);
    }
  };

  const newNotesCount = preview
    ? Math.max(0, preview.markdownCount - preview.alreadyImportedCount)
    : 0;

  return (
    <ModalDialog
      open={open}
      onClose={onClose}
      title={tx("Obsidian-Vault / Markdown-Ordner importieren", "Import Obsidian Vault / Markdown folder")}
    >
      <div className="dialog-body">
        <p style={{ margin: 0, fontSize: "0.84rem", color: "var(--text-muted)" }}>
          {tx(
            "Importiert Markdown-Notizen inkl. YAML-Frontmatter (Eigenschaften & Facts), [[Wiki-Links]] als klickbare @-Verknüpfungen, Callouts, Tabellen und eingebetteten Bildern.",
            "Imports Markdown notes including YAML frontmatter (properties & facts), [[wiki-links]] as clickable @-mentions, callouts, tables, and embedded images.",
          )}
        </p>

        <form onSubmit={handleAnalyze} style={{ display: "flex", gap: "0.45rem", flexWrap: "wrap" }}>
          <input
            className="input"
            style={{ flex: 1, minInlineSize: "220px" }}
            value={path}
            onChange={(e) => setPath(e.target.value)}
            placeholder={tx("/pfad/zu/obsidian-vault (Ordner mit .md-Dateien)", "/path/to/obsidian-vault (folder with .md files)")}
            aria-label={tx("Pfad zum Obsidian-Vault oder Markdown-Ordner", "Path to Obsidian vault or Markdown folder")}
            autoFocus
          />
          <button type="submit" className="btn btn-primary" disabled={analyzing || importing || !path.trim()}>
            {analyzing ? <Loader2 size={15} className="spin" /> : <FolderSearch size={15} />}
            {analyzing ? tx("Analysiere…", "Analyzing…") : tx("Vorschau laden", "Load preview")}
          </button>
        </form>

        {error && (
          <div className="sync-banner" data-kind="err">
            <AlertCircle size={16} />
            <span>{error}</span>
          </div>
        )}

        {result && (
          <div className="sync-banner" data-kind="ok" style={{ flexDirection: "column", alignItems: "flex-start", gap: "0.25rem" }}>
            <div style={{ display: "flex", alignItems: "center", gap: "0.4rem", fontWeight: 650 }}>
              <CheckCircle2 size={16} />
              <span>{tx("Obsidian-Import abgeschlossen!", "Obsidian import completed!")}</span>
            </div>
            <div style={{ fontSize: "0.8rem" }}>
              {tx("Objekte", "Objects")}: <strong>{result.entitiesCreated}</strong> {tx("importiert", "imported")} ({result.entitiesSkipped} {tx("übersprungen", "skipped")}) ·{" "}
              {tx("Typen", "Types")}: {result.typesCreated} {tx("neu", "new")} ·{" "}
              {tx("Eigenschaften", "Properties")}: {result.predicatesCreated} {tx("neu", "new")} ·{" "}
              Facts: {result.factsCreated} ·{" "}
              {tx("Wiki-Links", "Wiki-links")}: {result.linksResolved} ·{" "}
              {tx("Bilder/Anhänge", "Media")}: {result.attachmentsCreated}
            </div>
            {result.warnings.length > 0 && (
              <div style={{ fontSize: "0.76rem", color: "var(--text-muted)" }}>
                {tx("Hinweise", "Notes")}: {result.warnings.slice(0, 4).join(" · ")}
              </div>
            )}
          </div>
        )}

        {preview && (
          <div style={{ display: "flex", flexDirection: "column", gap: "0.7rem" }}>
            <div className="prop-card" style={{ padding: "0.75rem" }}>
              <div style={{ display: "flex", flexWrap: "wrap", gap: "0.9rem", fontSize: "0.84rem" }}>
                <span>
                  <strong>{preview.markdownCount}</strong> {tx("Markdown-Dateien", "Markdown files")}
                  {preview.alreadyImportedCount > 0 && (
                    <span style={{ color: "var(--text-muted)" }}>
                      {" "}({preview.alreadyImportedCount} {tx("bereits importiert", "already imported")})
                    </span>
                  )}
                </span>
                <span>
                  <strong>{preview.wikiLinkCount}</strong> {tx("Wiki-Links", "Wiki-links")}
                </span>
                <span>
                  <strong>{preview.mediaCount}</strong> {tx("Medien", "Media files")} ({formatFileSize(preview.mediaBytes)})
                </span>
              </div>

              {preview.detectedTypes.length > 0 && (
                <div style={{ marginBlockStart: "0.55rem", fontSize: "0.8rem", color: "var(--text-muted)" }}>
                  <strong>{tx("Erkannte Ordner / Tags / Typen:", "Detected folders / tags / types:")}</strong>{" "}
                  {preview.detectedTypes
                    .slice(0, 12)
                    .map((t) => `${t.name} (${t.count})`)
                    .join(" · ")}
                  {preview.detectedTypes.length > 12 && ` · +${preview.detectedTypes.length - 12}`}
                </div>
              )}

              {preview.detectedProperties.length > 0 && (
                <div style={{ marginBlockStart: "0.35rem", fontSize: "0.8rem", color: "var(--text-muted)" }}>
                  <strong>{tx("YAML-Eigenschaften:", "YAML properties:")}</strong>{" "}
                  {preview.detectedProperties.slice(0, 12).join(", ")}
                  {preview.detectedProperties.length > 12 && ` (+${preview.detectedProperties.length - 12})`}
                </div>
              )}
            </div>

            <div style={{ display: "flex", flexDirection: "column", gap: "0.4rem", fontSize: "0.84rem" }}>
              <label style={{ display: "flex", alignItems: "center", gap: "0.5rem" }}>
                <span style={{ color: "var(--text-muted)" }}>{tx("Standard-Typ (Fallback):", "Fallback type:")}</span>
                <input
                  className="input"
                  style={{ maxInlineSize: "180px", padding: "0.25rem 0.5rem" }}
                  value={defaultTypeName}
                  onChange={(e) => setDefaultTypeName(e.target.value)}
                />
              </label>
              <label style={{ display: "flex", alignItems: "center", gap: "0.45rem", cursor: "pointer" }}>
                <input
                  type="checkbox"
                  checked={useFoldersAsTypes}
                  onChange={(e) => setUseFoldersAsTypes(e.target.checked)}
                />
                <span>{tx("Top-Level-Ordner als Typen übernehmen", "Map top-level folders to types")}</span>
              </label>
              <label style={{ display: "flex", alignItems: "center", gap: "0.45rem", cursor: "pointer" }}>
                <input
                  type="checkbox"
                  checked={useTagsAsTypes}
                  onChange={(e) => setUseTagsAsTypes(e.target.checked)}
                />
                <span>{tx("YAML-Tags als Typen übernehmen", "Map YAML tags to types")}</span>
              </label>
              <label style={{ display: "flex", alignItems: "center", gap: "0.45rem", cursor: "pointer" }}>
                <input
                  type="checkbox"
                  checked={importFrontmatterFacts}
                  onChange={(e) => setImportFrontmatterFacts(e.target.checked)}
                />
                <span>{tx("YAML-Frontmatter-Felder als Eigenschaften / Facts importieren", "Import YAML frontmatter fields as properties / facts")}</span>
              </label>
              <label style={{ display: "flex", alignItems: "center", gap: "0.45rem", cursor: "pointer" }}>
                <input
                  type="checkbox"
                  checked={includeMedia}
                  onChange={(e) => setIncludeMedia(e.target.checked)}
                />
                <span>{tx("Eingebettete Bilder & Anhänge (![[...]]) mit importieren", "Import embedded images & attachments (![[...]])")}</span>
              </label>
              <label style={{ display: "flex", alignItems: "center", gap: "0.45rem", cursor: "pointer" }}>
                <input
                  type="checkbox"
                  checked={skipExisting}
                  onChange={(e) => setSkipExisting(e.target.checked)}
                />
                <span>{tx("Bereits importierte Dateien überspringen (idempotent)", "Skip already imported files (idempotent)")}</span>
              </label>
            </div>
          </div>
        )}
      </div>

      <div className="dialog-footer">
        <button type="button" className="btn" onClick={onClose} disabled={importing}>
          {tx("Schließen", "Close")}
        </button>
        <button
          type="button"
          className="btn btn-primary"
          disabled={!preview || preview.markdownCount === 0 || importing}
          onClick={handleImport}
        >
          {importing ? <Loader2 size={15} className="spin" /> : <Upload size={15} />}
          {importing
            ? tx("Importiere Vault…", "Importing vault…")
            : skipExisting && preview && newNotesCount < preview.markdownCount
              ? tx(`${newNotesCount} neue Notizen importieren`, `Import ${newNotesCount} new notes`)
              : tx(
                  `${preview?.markdownCount ?? 0} Notizen importieren`,
                  `Import ${preview?.markdownCount ?? 0} notes`,
                )}
        </button>
      </div>
    </ModalDialog>
  );
}
