import { Coffee, ExternalLink, Keyboard } from "lucide-react";
import { api } from "../api";
import { SUPPORT_CONFIG } from "../config/support";
import { useI18n } from "../i18n";
import {
  formatShortcutDisplay,
  getShortcutLabel,
  SHORTCUT_ACTIONS,
  type ShortcutMap,
} from "../utils/shortcuts";
import { ModalDialog } from "./ModalDialog";

interface HelpDialogProps {
  open: boolean;
  shortcuts: ShortcutMap;
  onOpenShortcuts: () => void;
  onClose: () => void;
}

export function HelpDialog({ open, shortcuts, onOpenShortcuts, onClose }: HelpDialogProps) {
  const { locale, tx } = useI18n();
  const activeShortcuts = SHORTCUT_ACTIONS.filter((def) => Boolean(shortcuts[def.id]));

  return (
    <ModalDialog
      open={open}
      onClose={onClose}
      title={tx("Hilfe & Tastenkürzel", "Help & Keyboard Shortcuts")}
      className="help-dialog"
    >
      <div className="dialog-body help-dialog-body">
        <section className="help-section">
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "0.5rem" }}>
            <h3 style={{ margin: 0 }}>{tx("Aktive Tastenkürzel", "Active shortcuts")}</h3>
            <button type="button" className="btn btn-sm" onClick={onOpenShortcuts}>
              <Keyboard size={14} />
              {tx("Tastenkürzel anpassen…", "Customize shortcuts…")}
            </button>
          </div>
          <div className="help-shortcut-list">
            {activeShortcuts.map((def) => (
              <div key={def.id} className="help-shortcut-row">
                <span>{getShortcutLabel(def, locale)}</span>
                <kbd>{formatShortcutDisplay(shortcuts[def.id], locale)}</kbd>
              </div>
            ))}
            <div className="help-shortcut-row">
              <span>{tx("Tab schließen", "Close tab")}</span>
              <kbd>{tx("Mittelklick", "Middle click")}</kbd>
            </div>
          </div>
        </section>

        <section className="help-section">
          <h3>{tx("Rich-Text-Editor & Journal", "Rich-Text Editor & Journal")}</h3>
          <ul className="help-list">
            <li>
              {tx(
                "/checkbox, /foto, /datum, /uhrzeit oder /link tippen, um Blöcke, Zeitstempel oder Hyperlinks einzufügen. Das Format für Datum & Uhrzeit ist über das Einstellungs-Symbol neben den Toolbar-Buttons frei konfigurierbar.",
                "Type /checkbox, /foto, /datum, /uhrzeit, or /link to insert blocks, timestamps, or links. Date & time formats can be customized via the gear icon in the toolbar.",
              )}
            </li>
            <li>
              {tx(
                "[[Objekt]] oder @Objekt verknüpft andere Objekte (Backlinks werden automatisch gepflegt). Externe URLs lassen sich optional direkt anklicken oder per Button in der ganzen Notiz umwandeln.",
                "[[Object]] or @Object links other objects (backlinks are maintained automatically). External URLs can be clicked directly or converted in bulk.",
              )}
            </li>
            <li>
              {tx(
                "Über Heute, Morgen und den Datums-Wähler in der Seitenleiste legst du Tages-Journale auch vorausschauend an. Im Tagesprotokoll stehen zusätzlich Woche, Monat und Jahr als reine Notiz-Leseansicht bereit.",
                "Use Today, Tomorrow, and the date picker in the sidebar to plan daily journals ahead. Daily Log also includes Week, Month, and Year note reader views.",
              )}
            </li>
            <li>
              {tx(
                "Blöcke lassen sich über den Griff am linken Rand per Drag & Drop neu anordnen, kopieren, ausschneiden oder umformatieren.",
                "Use the drag handle on the left edge of any block to reorder, copy, cut, or reformat blocks.",
              )}
            </li>
          </ul>
        </section>

        <section className="help-section">
          <h3>{tx("Quick-Capture Beispiele", "Quick-Capture Examples")}</h3>
          <ul className="help-list">
            <li>
              <code>
                {tx("Luna gewicht 11,45 gestern Tierarzt-Waage", "Luna weight 11.45 yesterday Vet scale")}
              </code>{" "}
              — {tx("Messwert mit relativem Datum und Notiz.", "Measurement with relative date and note.")}
            </li>
            <li>
              <code>{tx("Luna futter 180", "Luna food 180")}</code> —{" "}
              {tx("kumulativen Tageswert direkt addieren.", "add directly to today's cumulative total.")}
            </li>
          </ul>
        </section>

        <section className="help-section">
          <h3>{tx("Daten, Sync & AI-Zugriff", "Data, Sync & AI Access")}</h3>
          <p className="help-muted">
            {tx(
              "Alle Daten werden local-first in SQLite gespeichert und optional live per WebSocket & Op-Log mit deinem Self-Hosted Seshat-Server synchronisiert. Über den lokalen MCP-Server (tools/seshat-mcp) können AI-Agenten strukturiert lesen, schreiben und Markdown-Kapitel ergänzen.",
              "All data is stored local-first in SQLite and optionally synced live via WebSocket & op-log with your self-hosted Seshat server. AI agents can read, write, and log facts via the local MCP server (tools/seshat-mcp).",
            )}
          </p>
        </section>

        <section className="help-section help-support-card">
          <div className="help-support-text">
            <h3>{tx("Open Source & Unterstützung", "Open Source & Support")}</h3>
            <p className="help-muted">
              {tx("Seshat ist freie Open-Source-Software unter der Lizenz", "Seshat is free open-source software licensed under")}{" "}
              <strong>{SUPPORT_CONFIG.licenseName}</strong>.
              {SUPPORT_CONFIG.koFiUrl
                ? tx(
                    " Wenn dir Seshat im Alltag hilft, freue ich mich über einen kleinen Kaffee.",
                    " If Seshat helps you every day, consider buying me a coffee.",
                  )
                : ""}
            </p>
          </div>
          {(SUPPORT_CONFIG.koFiUrl || SUPPORT_CONFIG.repoUrl) && (
            <div className="help-support-actions">
              {SUPPORT_CONFIG.koFiUrl && (
                <a
                  href={SUPPORT_CONFIG.koFiUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="btn btn-sm help-support-btn"
                  onClick={(e) => {
                    e.preventDefault();
                    api.openExternalUrl(SUPPORT_CONFIG.koFiUrl).catch(() => {});
                  }}
                >
                  <Coffee size={14} />
                  <span>Buy me a coffee</span>
                  <ExternalLink size={12} />
                </a>
              )}
              {SUPPORT_CONFIG.repoUrl && (
                <a
                  href={SUPPORT_CONFIG.repoUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="btn btn-sm"
                  onClick={(e) => {
                    e.preventDefault();
                    api.openExternalUrl(SUPPORT_CONFIG.repoUrl).catch(() => {});
                  }}
                >
                  <span>{tx("Quellcode (GitHub)", "Source code (GitHub)")}</span>
                  <ExternalLink size={12} />
                </a>
              )}
            </div>
          )}
        </section>
      </div>
      <div className="dialog-footer">
        <button type="button" className="btn" onClick={onOpenShortcuts}>
          <Keyboard size={14} />
          {tx("Tastenkürzel einrichten…", "Configure shortcuts…")}
        </button>
        <button type="button" className="btn btn-primary" onClick={onClose}>
          {tx("Schließen", "Close")}
        </button>
      </div>
    </ModalDialog>
  );
}
