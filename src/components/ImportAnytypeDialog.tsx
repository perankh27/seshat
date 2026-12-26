import { useEffect, useMemo, useState, type FormEvent } from "react";
import { listen } from "@tauri-apps/api/event";
import { AlertCircle, CheckCircle2, FileArchive, FolderSearch, Loader2, Upload } from "lucide-react";
import { api, isTauriRuntime } from "../api";
import { useI18n } from "../i18n";
import type { AnytypeImportResult, AnytypePreview } from "../types";
import { formatFileSize } from "../utils/format";
import { ModalDialog } from "./ModalDialog";

interface ImportProgressEvent {
  stage: string;
  message: string;
  current: number;
  total: number;
  percent: number;
}

const LAST_PATH_KEY = "seshat_last_anytype_path";

interface ImportAnytypeDialogProps {
  open: boolean;
  onClose: () => void;
  onImported: () => Promise<void>;
}

export function ImportAnytypeDialog({ open, onClose, onImported }: ImportAnytypeDialogProps) {
  const { intlLocale, tx } = useI18n();
  const [path, setPath] = useState(() => {
    try {
      return localStorage.getItem(LAST_PATH_KEY) ?? "";
    } catch {
      return "";
    }
  });
  const [preview, setPreview] = useState<AnytypePreview | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [includeMedia, setIncludeMedia] = useState(true);
  const [skipExisting, setSkipExisting] = useState(true);
  const [analyzing, setAnalyzing] = useState(false);
  const [importing, setImporting] = useState(false);
  const [progress, setProgress] = useState<ImportProgressEvent | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<AnytypeImportResult | null>(null);

  useEffect(() => {
    if (!open || !isTauriRuntime()) return;
    let unlisten: (() => void) | undefined;
    let active = true;
    listen<ImportProgressEvent>("anytype-import-progress", (ev) => {
      if (active) setProgress(ev.payload);
    })
      .then((fn) => {
        if (active) unlisten = fn;
        else fn();
      })
      .catch(() => {});
    return () => {
      active = false;
      unlisten?.();
    };
  }, [open]);

  const selectRecommended = (pv: AnytypePreview) => {
    const next = new Set<string>();
    for (const t of pv.types) {
      const lower = t.name.toLowerCase();
      if (!t.isSystemType && lower !== "page" && lower !== "bookmark") {
        next.add(t.anytypeId);
      }
    }
    setSelectedIds(next);
  };

  const handleAnalyze = async (e?: FormEvent) => {
    e?.preventDefault();
    const trimmed = path.trim();
    if (!trimmed || analyzing) return;
    setAnalyzing(true);
    setProgress({
      stage: "preview",
      message: tx("Öffne Anytype-Archiv…", "Opening Anytype archive…"),
      current: 0,
      total: 0,
      percent: 2,
    });
    setError(null);
    setResult(null);
    try {
      try {
        localStorage.setItem(LAST_PATH_KEY, trimmed);
      } catch {
        // ignore
      }
      const pv = await api.previewAnytypeExport(trimmed);
      setPreview(pv);
      selectRecommended(pv);
    } catch (err) {
      setPreview(null);
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setAnalyzing(false);
      setProgress(null);
    }
  };

  const toggleType = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const selectionStats = useMemo(() => {
    if (!preview) return { types: 0, objects: 0, newObjects: 0, mediaCount: 0, mediaBytes: 0 };
    let objects = 0;
    let newObjects = 0;
    let mediaCount = 0;
    let mediaBytes = 0;
    for (const t of preview.types) {
      if (selectedIds.has(t.anytypeId)) {
        objects += t.objectCount;
        newObjects += Math.max(0, t.objectCount - t.alreadyImportedCount);
        mediaCount += t.mediaCount;
        mediaBytes += t.mediaBytes;
      }
    }
    return {
      types: selectedIds.size,
      objects,
      newObjects,
      mediaCount,
      mediaBytes,
    };
  }, [preview, selectedIds]);

  const handleImport = async () => {
    if (!preview || selectedIds.size === 0 || importing) return;
    setImporting(true);
    setProgress({
      stage: "scan",
      message: tx("Starte Import…", "Starting import…"),
      current: 0,
      total: selectionStats.objects,
      percent: 2,
    });
    setError(null);
    setResult(null);
    try {
      const res = await api.importAnytypeExport({
        path: preview.sourcePath,
        selectedTypeIds: Array.from(selectedIds),
        includeMedia,
        skipExisting,
      });
      setResult(res);
      setProgress({
        stage: "sync",
        message: "Aktualisiere Workspace & synchronisiere…",
        current: res.entitiesCreated,
        total: res.entitiesCreated,
        percent: 99,
      });
      await onImported();
      // Refresh preview so "alreadyImportedCount" badges update immediately
      const refreshed = await api.previewAnytypeExport(preview.sourcePath);
      setPreview(refreshed);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setImporting(false);
      setProgress(null);
    }
  };

  return (
    <ModalDialog open={open} onClose={onClose} title={tx("Anytype-Export importieren (Any-Block v1 JSON)", "Import Anytype export (Any-Block v1 JSON)")}>
      <div className="dialog-body">
        <form onSubmit={handleAnalyze} style={{ display: "flex", gap: "0.45rem", flexWrap: "wrap" }}>
          <input
            className="input"
            style={{ flex: 1, minInlineSize: "220px" }}
            value={path}
            onChange={(e) => setPath(e.target.value)}
            placeholder={tx("/pfad/zu/anytype-export.zip (oder entpackter Ordner)", "/path/to/anytype-export.zip (or extracted folder)")}
            aria-label={tx("Pfad zur Anytype ZIP-Datei oder Export-Ordner", "Path to Anytype ZIP file or export folder")}
            autoFocus
          />
          <button type="submit" className="btn btn-primary" disabled={analyzing || importing || !path.trim()}>
            <FolderSearch size={15} />
            {analyzing ? tx("Analysiere…", "Analyzing…") : tx("Vorschau laden", "Load preview")}
          </button>
        </form>

        {(analyzing || importing) && (
          <div className="import-progress-card" role="status" aria-live="polite">
            <div className="import-progress-head">
              <span className="import-progress-title">
                <Loader2 size={15} className="spin" />
                <span>{progress?.message ?? (importing ? tx("Importiere…", "Importing…") : tx("Analysiere Export…", "Analyzing export…"))}</span>
              </span>
              <span className="import-progress-pct">
                {Math.min(100, Math.max(0, progress?.percent ?? 0))} %
              </span>
            </div>
            <div
              className="import-progress-track"
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={progress?.percent ?? 0}
            >
              <div
                className="import-progress-fill"
                style={{ width: `${Math.min(100, Math.max(3, progress?.percent ?? 5))}%` }}
              />
            </div>
          </div>
        )}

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
              <span>{tx("Import abgeschlossen!", "Import completed!")}</span>
            </div>
            <div style={{ fontSize: "0.8rem" }}>
              {tx("Typen", "Types")}: {result.typesCreated} {tx("neu", "new")} ({result.typesReused} {tx("wiederverwendet", "reused")}) · {tx("Eigenschaften", "Properties")}:{" "}
              {result.predicatesCreated} {tx("neu", "new")} ({result.predicatesReused} {tx("wiederverwendet", "reused")}) · {tx("Objekte", "Objects")}:{" "}
              <strong>{result.entitiesCreated}</strong> {tx("importiert", "imported")} ({result.entitiesSkipped} {tx("übersprungen", "skipped")}) ·
              Facts: {result.factsCreated} · {tx("Anhänge", "Files")}: {result.attachmentsCreated}
              {result.attachmentsSkipped > 0 ? ` (${result.attachmentsSkipped} ${tx("übersprungen", "skipped")})` : ""}
            </div>
            {result.warnings.length > 0 && (
              <div style={{ fontSize: "0.76rem", color: "var(--text-muted)" }}>
                {tx("Hinweise", "Notes")}: {result.warnings.slice(0, 4).join(" · ")}
              </div>
            )}
          </div>
        )}

        {preview && (
          <>
            <div className="import-summary-bar">
              <span>
                <FileArchive size={14} style={{ verticalAlign: "-2px", marginInlineEnd: "4px" }} />
                {tx("Gesamt im Export", "Total in export")}: <strong>{preview.totalObjects.toLocaleString(intlLocale)}</strong> {tx("Objekte", "objects")} ·{" "}
                <strong>{preview.types.length}</strong> {tx("Typen", "types")} ·{" "}
                <strong>{preview.totalFiles}</strong> {tx("Dateien", "files")} ({formatFileSize(preview.totalMediaBytes)})
                {preview.oversizedFiles > 0 ? ` · ${preview.oversizedFiles} > 10 MB` : ""}
              </span>
            </div>

            <div style={{ display: "flex", flexWrap: "wrap", gap: "0.35rem", alignItems: "center" }}>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => selectRecommended(preview)}
              >
                {tx("Empfohlene (ohne Pages/Bookmarks)", "Recommended (without Pages/Bookmarks)")}
              </button>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() =>
                  setSelectedIds(
                    new Set(preview.types.filter((t) => !t.isSystemType).map((t) => t.anytypeId)),
                  )
                }
              >
                {tx("Alle (ohne System)", "All (non-system)")}
              </button>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => setSelectedIds(new Set())}
              >
                {tx("Keine", "None")}
              </button>
            </div>

            <div className="import-type-list">
              {preview.types.map((t) => {
                const checked = selectedIds.has(t.anytypeId);
                return (
                  <label
                    key={t.anytypeId}
                    className="import-type-row"
                    data-checked={checked}
                    data-system={t.isSystemType}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleType(t.anytypeId)}
                    />
                    <span className="import-type-icon">{t.icon}</span>
                    <div className="import-type-main">
                      <div className="import-type-head">
                        <strong>{t.name}</strong>
                        <span className="mode-badge">{t.objectCount} {tx("Objekte", "objects")}</span>
                        {t.alreadyImportedCount > 0 && (
                          <span className="pill" style={{ color: "var(--success)" }}>
                            {t.alreadyImportedCount} {tx("bereits importiert", "already imported")}
                          </span>
                        )}
                        {t.mediaCount > 0 && (
                          <span className="pill">
                            📎 {t.mediaCount} ({formatFileSize(t.mediaBytes)})
                          </span>
                        )}
                        {t.isSystemType && <span className="pill">System</span>}
                      </div>
                      {t.propertyNames.length > 0 && (
                        <div className="import-type-props">
                          {tx("Eigenschaften", "Properties")}: {t.propertyNames.join(", ")}
                        </div>
                      )}
                    </div>
                  </label>
                );
              })}
            </div>

            <div style={{ display: "flex", flexWrap: "wrap", gap: "1rem", fontSize: "0.82rem" }}>
              <label style={{ display: "inline-flex", alignItems: "center", gap: "0.4rem", cursor: "pointer" }}>
                <input
                  type="checkbox"
                  checked={includeMedia}
                  onChange={(e) => setIncludeMedia(e.target.checked)}
                />
                <span>{tx("Bilder & Dateien mitimportieren (≤ 10 MB pro Datei)", "Include images & files (≤ 10 MB per file)")}</span>
              </label>
              <label style={{ display: "inline-flex", alignItems: "center", gap: "0.4rem", cursor: "pointer" }}>
                <input
                  type="checkbox"
                  checked={skipExisting}
                  onChange={(e) => setSkipExisting(e.target.checked)}
                />
                <span>{tx("Bereits importierte Objekte überspringen", "Skip already imported objects")}</span>
              </label>
            </div>
          </>
        )}
      </div>

      <div className="dialog-footer" style={{ justifyContent: "space-between", flexWrap: "wrap", gap: "0.5rem" }}>
        <span style={{ fontSize: "0.8rem", color: "var(--text-muted)" }}>
          {preview
            ? tx(
                `Auswahl: ${selectionStats.types} Typen · ${selectionStats.newObjects} neu (${selectionStats.objects} gesamt)${includeMedia && selectionStats.mediaCount > 0 ? ` · ~${formatFileSize(selectionStats.mediaBytes)} Medien` : ""}`,
                `Selected: ${selectionStats.types} types · ${selectionStats.newObjects} new (${selectionStats.objects} total)${includeMedia && selectionStats.mediaCount > 0 ? ` · ~${formatFileSize(selectionStats.mediaBytes)} media` : ""}`,
              )
            : tx("Tipp: Exportiere in Anytype als „Any-Block v1 → JSON“.", 'Tip: Export from Anytype as "Any-Block v1 → JSON".')}
        </span>
        <div style={{ display: "flex", gap: "0.45rem" }}>
          <button type="button" className="btn" disabled={importing} onClick={onClose}>
            {tx("Schließen", "Close")}
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={!preview || selectedIds.size === 0 || importing || analyzing}
            onClick={handleImport}
          >
            {importing ? <Loader2 size={15} className="spin" /> : <Upload size={15} />}
            {importing
              ? `${tx("Importiere…", "Importing…")} (${progress?.percent ?? 0} %)`
              : tx("Auswahl importieren", "Import selection")}
          </button>
        </div>
      </div>
    </ModalDialog>
  );
}
