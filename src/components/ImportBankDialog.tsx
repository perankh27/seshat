import { useEffect, useRef, useState, type ChangeEvent, type DragEvent } from "react";
import { listen } from "@tauri-apps/api/event";
import {
  AlertCircle,
  CheckCircle2,
  FileSpreadsheet,
  Landmark,
  Loader2,
  Lock,
  Upload,
} from "lucide-react";
import { api, isTauriRuntime } from "../api";
import { useI18n } from "../i18n";
import type { BankImportPreview, BankImportResult } from "../types";
import { ModalDialog } from "./ModalDialog";

interface BankImportProgressEvent {
  phase: "preparing" | "importing" | "committing" | "syncing";
  processed: number;
  total: number;
  created: number;
  skipped: number;
}

interface ImportBankDialogProps {
  open: boolean;
  onClose: () => void;
  onImported: () => Promise<void>;
  onOpenAccount?: (entityId: string) => void;
}

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Datei konnte nicht gelesen werden."));
    reader.onload = () => {
      const res = typeof reader.result === "string" ? reader.result : "";
      const idx = res.indexOf(",");
      resolve(idx >= 0 ? res.slice(idx + 1) : res);
    };
    reader.readAsDataURL(file);
  });
}

function formatAmount(amount: number, currency = "EUR"): string {
  const sign = amount < 0 ? "-" : "+";
  const abs = Math.abs(amount).toLocaleString("de-DE", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return `${sign}${abs} ${currency === "EUR" ? "€" : currency}`;
}

export function ImportBankDialog({
  open,
  onClose,
  onImported,
  onOpenAccount,
}: ImportBankDialogProps) {
  const { tx } = useI18n();
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [filename, setFilename] = useState("");
  const [dataBase64, setDataBase64] = useState("");
  const [accountName, setAccountName] = useState("");
  const [accountIban, setAccountIban] = useState("");
  const [markSensitive, setMarkSensitive] = useState(true);
  const [autoCategorize, setAutoCategorize] = useState(true);
  const [skipExisting, setSkipExisting] = useState(true);
  const [updateBalance, setUpdateBalance] = useState(true);

  const [dragOver, setDragOver] = useState(false);
  const [analyzing, setAnalyzing] = useState(false);
  const [importing, setImporting] = useState(false);
  const [progress, setProgress] = useState<BankImportProgressEvent | null>(null);
  const [preview, setPreview] = useState<BankImportPreview | null>(null);
  const [result, setResult] = useState<BankImportResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open || !isTauriRuntime()) return;
    let unlisten: (() => void) | null = null;
    listen<BankImportProgressEvent>("seshat://bank-import-progress", (event) => {
      setProgress(event.payload);
    })
      .then((fn) => {
        unlisten = fn;
      })
      .catch(() => {});
    return () => {
      unlisten?.();
    };
  }, [open]);

  const analyzeFile = async (file: File) => {
    setAnalyzing(true);
    setError(null);
    setResult(null);
    try {
      const b64 = await readFileAsBase64(file);
      setFilename(file.name);
      setDataBase64(b64);
      const pv = await api.previewBankImport(file.name, b64);
      setPreview(pv);
      setAccountName(pv.accountName ?? "");
      setAccountIban(pv.accountIban ?? "");
    } catch (err) {
      setPreview(null);
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setAnalyzing(false);
    }
  };

  const handleFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      analyzeFile(file).catch(() => {});
    }
    e.target.value = "";
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragOver(false);
    const file = e.dataTransfer.files?.[0];
    if (file) {
      analyzeFile(file).catch(() => {});
    }
  };

  const handleImport = async () => {
    if (!preview || !dataBase64 || importing) return;
    setImporting(true);
    setProgress({
      phase: "preparing",
      processed: 0,
      total: preview.totalCount,
      created: 0,
      skipped: 0,
    });
    setError(null);
    setResult(null);
    try {
      const res = await api.importBankFile({
        filename,
        dataBase64,
        accountNameOverride: accountName.trim() || null,
        accountIbanOverride: accountIban.trim() || null,
        markSensitive,
        autoCategorize,
        skipExisting,
        updateAccountBalance: updateBalance,
      });
      setProgress({
        phase: "syncing",
        processed: preview.totalCount,
        total: preview.totalCount,
        created: res.transactionsCreated,
        skipped: res.transactionsSkipped,
      });
      setResult(res);
      await onImported();
      // Refresh preview so already-imported badges update immediately
      const refreshed = await api.previewBankImport(filename, dataBase64);
      setPreview(refreshed);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setImporting(false);
      setProgress(null);
    }
  };

  const importCount = preview
    ? skipExisting
      ? preview.newCount
      : preview.totalCount
    : 0;

  return (
    <ModalDialog
      open={open}
      onClose={onClose}
      title={tx("Bankdaten importieren (ING / Sparkasse / CAMT)", "Import Bank Data (ING / Sparkasse / CAMT)")}
    >
      <div className="dialog-body">
        <p style={{ margin: 0, fontSize: "0.84rem", color: "var(--text-muted)" }}>
          {tx(
            "Importiert Umsätze aus ING-DiBa CSV, Sparkasse CSV-CAMT (V2/V8), CAMT.052/053 XML oder generischen Bank-CSVs als strukturierte „Überweisung“-Objekte. Doppelte Buchungen werden automatisch erkannt und übersprungen.",
            "Imports transactions from ING-DiBa CSV, Sparkasse CSV-CAMT (V2/V8), CAMT.052/053 XML, or generic bank CSVs as structured bank transfer objects. Duplicate entries are automatically detected and skipped.",
          )}
        </p>

        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDragOver(true);
          }}
          onDragLeave={() => setDragOver(false)}
          onDrop={handleDrop}
          onClick={() => fileInputRef.current?.click()}
          role="button"
          tabIndex={0}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              fileInputRef.current?.click();
            }
          }}
          style={{
            border: `2px dashed ${dragOver ? "var(--accent)" : "var(--border)"}`,
            borderRadius: "var(--radius-md)",
            padding: "1.1rem",
            textAlign: "center",
            cursor: "pointer",
            background: dragOver ? "var(--accent-soft)" : "var(--surface-2)",
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            gap: "0.35rem",
          }}
        >
          <input
            ref={fileInputRef}
            type="file"
            accept=".csv,.xml,.txt,text/csv,application/xml,text/xml"
            onChange={handleFileChange}
            style={{ display: "none" }}
          />
          {analyzing ? (
            <>
              <Loader2 size={22} className="spin" />
              <span style={{ fontSize: "0.85rem", fontWeight: 600 }}>
                {tx("Analysiere Kontoauszug…", "Analyzing bank export…")}
              </span>
            </>
          ) : (
            <>
              <FileSpreadsheet size={22} style={{ color: "var(--accent)" }} />
              <span style={{ fontSize: "0.86rem", fontWeight: 600 }}>
                {filename
                  ? filename
                  : tx(
                      "CSV- oder CAMT-XML-Datei hier ablegen oder klicken zum Auswählen",
                      "Drop CSV or CAMT XML file here or click to choose",
                    )}
              </span>
              <span style={{ fontSize: "0.76rem", color: "var(--text-muted)" }}>
                {tx(
                  "Automatische Erkennung inkl. Windows-1252-Umlauten (ING, Sparkasse, CAMT.052/053)",
                  "Auto-detection incl. Windows-1252 umlauts (ING, Sparkasse, CAMT.052/053)",
                )}
              </span>
            </>
          )}
        </div>

        {error && (
          <div className="sync-banner" data-kind="err">
            <AlertCircle size={16} />
            <span>{error}</span>
          </div>
        )}

        {importing && progress && (
          <div className="update-progress-box" role="status" aria-live="polite">
            <div className="update-progress-label">
              <Loader2 size={14} className="spin" />
              <span>
                {progress.phase === "preparing"
                  ? tx(
                      `Bereite Import vor (${progress.total} Buchungen)…`,
                      `Preparing import (${progress.total} transactions)…`,
                    )
                  : progress.phase === "committing"
                    ? tx(
                        `Speichere Datenbank-Transaktion (${progress.created} neu, ${progress.skipped} übersprungen)…`,
                        `Committing database transaction (${progress.created} new, ${progress.skipped} skipped)…`,
                      )
                    : progress.phase === "syncing"
                      ? tx(
                          `Aktualisiere Workspace (${progress.created} Buchungen importiert)…`,
                          `Refreshing workspace (${progress.created} transactions imported)…`,
                        )
                      : tx(
                          `Importiere Buchungen… ${progress.total > 0 ? Math.round((progress.processed / progress.total) * 100) : 0}% (${progress.processed} / ${progress.total} · ${progress.created} neu${progress.skipped > 0 ? `, ${progress.skipped} übersprungen` : ""})`,
                          `Importing transactions… ${progress.total > 0 ? Math.round((progress.processed / progress.total) * 100) : 0}% (${progress.processed} / ${progress.total} · ${progress.created} new${progress.skipped > 0 ? `, ${progress.skipped} skipped` : ""})`,
                        )}
              </span>
            </div>
            <div className="update-progress-track">
              <div
                className="update-progress-fill"
                style={{
                  width:
                    progress.phase === "importing" && progress.total > 0
                      ? `${Math.min(100, Math.round((progress.processed / progress.total) * 100))}%`
                      : progress.phase === "committing" || progress.phase === "syncing"
                        ? "100%"
                        : "100%",
                }}
                data-indeterminate={
                  progress.phase === "preparing" ||
                  progress.phase === "committing" ||
                  progress.phase === "syncing" ||
                  !isTauriRuntime()
                    ? "true"
                    : "false"
                }
              />
            </div>
          </div>
        )}

        {result && (
          <div
            className="sync-banner"
            data-kind="ok"
            style={{ flexDirection: "column", alignItems: "flex-start", gap: "0.3rem" }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: "0.4rem", fontWeight: 650 }}>
              <CheckCircle2 size={16} />
              <span>{tx("Bankdaten-Import abgeschlossen!", "Bank import completed!")}</span>
            </div>
            <div style={{ fontSize: "0.81rem" }}>
              {tx("Überweisungen", "Transfers")}: <strong>{result.transactionsCreated}</strong>{" "}
              {tx("neu importiert", "newly imported")} ({result.transactionsSkipped}{" "}
              {tx("Duplikate übersprungen", "duplicates skipped")})
              {result.accountEntityTitle && (
                <>
                  {" · "}
                  {tx("Konto", "Account")}: <strong>{result.accountEntityTitle}</strong>
                </>
              )}
              {result.balanceRecorded && (
                <>
                  {" · "}
                  {tx("Kontostand aktualisiert", "Balance updated")}
                </>
              )}
            </div>
            {result.accountEntityId && onOpenAccount && (
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => {
                  onOpenAccount(result.accountEntityId!);
                  onClose();
                }}
              >
                <Landmark size={13} />
                <span>{tx("Konto öffnen", "Open account")}</span>
              </button>
            )}
          </div>
        )}

        {preview && (
          <div style={{ display: "flex", flexDirection: "column", gap: "0.75rem" }}>
            <div className="prop-card" style={{ padding: "0.75rem", display: "flex", flexDirection: "column", gap: "0.45rem" }}>
              <div style={{ display: "flex", flexWrap: "wrap", gap: "0.6rem 1.1rem", fontSize: "0.83rem" }}>
                <span>
                  <Landmark size={13} style={{ verticalAlign: "-2px", marginInlineEnd: "0.3rem" }} />
                  <strong>{preview.detectedBankLabel}</strong>
                </span>
                <span>
                  <strong>{preview.totalCount}</strong> {tx("Buchungen", "transactions")}{" "}
                  (<strong style={{ color: "var(--accent)" }}>{preview.newCount} {tx("neu", "new")}</strong>
                  {preview.duplicateCount > 0 && (
                    <>, {preview.duplicateCount} {tx("bereits vorhanden", "already imported")}</>
                  )})
                </span>
                {preview.dateFrom && preview.dateTo && (
                  <span style={{ color: "var(--text-muted)" }}>
                    {preview.dateFrom} → {preview.dateTo}
                  </span>
                )}
              </div>

              <div style={{ display: "flex", flexWrap: "wrap", gap: "0.5rem 1.2rem", fontSize: "0.82rem" }}>
                <span style={{ color: "#10b981", fontWeight: 600 }}>
                  {tx("Einnahmen:", "Income:")} {formatAmount(preview.incomeSum)}
                </span>
                <span style={{ color: "#ef4444", fontWeight: 600 }}>
                  {tx("Ausgaben:", "Expenses:")} {formatAmount(preview.expenseSum)}
                </span>
                {preview.latestBalance !== null && (
                  <span>
                    {tx("Saldo:", "Balance:")}{" "}
                    <strong>{formatAmount(preview.latestBalance)}</strong>
                  </span>
                )}
              </div>

              {preview.warnings.length > 0 && (
                <div style={{ fontSize: "0.76rem", color: "var(--text-muted)" }}>
                  {tx("Hinweise:", "Notes:")} {preview.warnings.slice(0, 3).join(" · ")}
                </div>
              )}
            </div>

            <div className="form-grid">
              <div className="field">
                <label htmlFor="bank-account-name">{tx("Kontoname", "Account name")}</label>
                <input
                  id="bank-account-name"
                  className="input"
                  value={accountName}
                  onChange={(e) => setAccountName(e.target.value)}
                  placeholder={tx("z. B. ING Girokonto", "e.g. Checking account")}
                />
              </div>
              <div className="field">
                <label htmlFor="bank-account-iban">{tx("Konto-IBAN (optional)", "Account IBAN (optional)")}</label>
                <input
                  id="bank-account-iban"
                  className="input"
                  value={accountIban}
                  onChange={(e) => setAccountIban(e.target.value)}
                  placeholder="DE…"
                />
              </div>
            </div>

            <div style={{ display: "flex", flexDirection: "column", gap: "0.38rem", fontSize: "0.83rem" }}>
              <label style={{ display: "flex", alignItems: "center", gap: "0.45rem", cursor: "pointer", fontWeight: 600 }}>
                <input
                  type="checkbox"
                  checked={markSensitive}
                  onChange={(e) => setMarkSensitive(e.target.checked)}
                />
                <Lock size={13} style={{ color: "#ef4444" }} />
                <span>
                  {tx(
                    "Als „Sensible Daten“ markieren (Standard-/Cloud-KI gesperrt, nur lokales Modell erlaubt)",
                    "Mark as 'Sensible Daten' (blocked from standard/cloud AI, local model only)",
                  )}
                </span>
              </label>
              <label style={{ display: "flex", alignItems: "center", gap: "0.45rem", cursor: "pointer" }}>
                <input
                  type="checkbox"
                  checked={autoCategorize}
                  onChange={(e) => setAutoCategorize(e.target.checked)}
                />
                <span>{tx("Kategorien automatisch vorschlagen (Lebensmittel, Miete, Energie, Abos…)", "Suggest categories automatically")}</span>
              </label>
              <label style={{ display: "flex", alignItems: "center", gap: "0.45rem", cursor: "pointer" }}>
                <input
                  type="checkbox"
                  checked={updateBalance}
                  onChange={(e) => setUpdateBalance(e.target.checked)}
                />
                <span>{tx("Kontostand als Zeitreihe am Konto-Objekt protokollieren", "Record balance time series on account object")}</span>
              </label>
              <label style={{ display: "flex", alignItems: "center", gap: "0.45rem", cursor: "pointer" }}>
                <input
                  type="checkbox"
                  checked={skipExisting}
                  onChange={(e) => setSkipExisting(e.target.checked)}
                />
                <span>{tx("Bereits importierte Buchungen überspringen (idempotent)", "Skip already imported transactions (idempotent)")}</span>
              </label>
            </div>

            {preview.sample.length > 0 && (
              <div style={{ maxBlockSize: "210px", overflow: "auto", border: "1px solid var(--border)", borderRadius: "var(--radius-sm)" }}>
                <table style={{ inlineSize: "100%", borderCollapse: "collapse", fontSize: "0.77rem" }}>
                  <thead>
                    <tr style={{ background: "var(--surface-2)", textAlign: "left" }}>
                      <th style={{ padding: "0.35rem 0.5rem" }}>{tx("Datum", "Date")}</th>
                      <th style={{ padding: "0.35rem 0.5rem" }}>{tx("Gegenpartei", "Counterparty")}</th>
                      <th style={{ padding: "0.35rem 0.5rem" }}>{tx("Kategorie", "Category")}</th>
                      <th style={{ padding: "0.35rem 0.5rem", textAlign: "right" }}>{tx("Betrag", "Amount")}</th>
                      <th style={{ padding: "0.35rem 0.5rem" }}>{tx("Status", "Status")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {preview.sample.map((row) => (
                      <tr
                        key={row.fingerprint}
                        style={{
                          borderTop: "1px solid var(--border)",
                          opacity: row.alreadyImported && skipExisting ? 0.55 : 1,
                        }}
                      >
                        <td style={{ padding: "0.3rem 0.5rem", whiteSpace: "nowrap" }}>{row.bookingDate}</td>
                        <td style={{ padding: "0.3rem 0.5rem", maxInlineSize: "200px", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={row.purpose || row.counterparty}>
                          {row.counterparty}
                        </td>
                        <td style={{ padding: "0.3rem 0.5rem", color: "var(--text-muted)" }}>
                          {row.category ?? "—"}
                        </td>
                        <td
                          style={{
                            padding: "0.3rem 0.5rem",
                            textAlign: "right",
                            whiteSpace: "nowrap",
                            fontWeight: 600,
                            color: row.amount >= 0 ? "#10b981" : "#ef4444",
                          }}
                        >
                          {formatAmount(row.amount, row.currency)}
                        </td>
                        <td style={{ padding: "0.3rem 0.5rem", whiteSpace: "nowrap" }}>
                          {row.alreadyImported
                            ? tx("Vorhanden", "Exists")
                            : tx("Neu", "New")}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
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
          disabled={!preview || importing || importCount === 0}
          onClick={() => handleImport().catch(() => {})}
        >
          {importing ? <Loader2 size={15} className="spin" /> : <Upload size={15} />}
          <span>
            {importing
              ? tx("Importiere…", "Importing…")
              : tx(`${importCount} Buchungen importieren`, `Import ${importCount} transactions`)}
          </span>
        </button>
      </div>
    </ModalDialog>
  );
}
