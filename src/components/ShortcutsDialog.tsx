import { useEffect, useMemo, useState } from "react";
import { Keyboard, RotateCcw, Search, X } from "lucide-react";
import { useI18n } from "../i18n";
import {
  eventToBinding,
  formatShortcutDisplay,
  getDefaultShortcutMap,
  getShortcutCategoryLabel,
  getShortcutDescription,
  getShortcutLabel,
  SHORTCUT_ACTIONS,
  type ShortcutActionId,
  type ShortcutCategory,
  type ShortcutMap,
} from "../utils/shortcuts";
import { ModalDialog } from "./ModalDialog";

interface ShortcutsDialogProps {
  open: boolean;
  shortcuts: ShortcutMap;
  onChangeShortcuts: (next: ShortcutMap) => void;
  onClose: () => void;
}

const CATEGORIES: ShortcutCategory[] = ["general", "journal", "views", "editor", "block"];

export function ShortcutsDialog({
  open,
  shortcuts,
  onChangeShortcuts,
  onClose,
}: ShortcutsDialogProps) {
  const { locale, tx } = useI18n();
  const [query, setQuery] = useState("");
  const [recordingId, setRecordingId] = useState<ShortcutActionId | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const defaults = useMemo(() => getDefaultShortcutMap(), []);

  useEffect(() => {
    if (!open) {
      setRecordingId(null);
      setNotice(null);
    }
  }, [open]);

  useEffect(() => {
    if (!open || !recordingId) return;
    const onKeyDown = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();

      if (e.key === "Escape" && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) {
        setRecordingId(null);
        setNotice(null);
        return;
      }

      const binding = eventToBinding(e);
      if (!binding) {
        if (!["Control", "Shift", "Alt", "Meta", "AltGraph", "OS"].includes(e.key)) {
          setNotice(
            tx(
              "Bitte kombiniere mit Strg oder Alt (oder nutze F1–F12, Pos1, Ende, Bild↑/↓), damit normales Tippen ungestört bleibt.",
              "Please combine with Ctrl or Alt (or use F1–F12, Home, End, PgUp/PgDn) so normal typing stays unaffected.",
            ),
          );
        }
        return;
      }

      const next: ShortcutMap = { ...shortcuts };
      const conflicts: string[] = [];
      for (const def of SHORTCUT_ACTIONS) {
        if (def.id !== recordingId && next[def.id] === binding) {
          next[def.id] = "";
          conflicts.push(getShortcutLabel(def, locale));
        }
      }
      next[recordingId] = binding;
      onChangeShortcuts(next);
      setRecordingId(null);
      const disp = formatShortcutDisplay(binding, locale);
      if (conflicts.length > 0) {
        setNotice(
          tx(
            `${disp} zugewiesen (vorherige Belegung bei „${conflicts.join(", ")}“ entfernt).`,
            `Assigned ${disp} (removed previous binding from "${conflicts.join(", ")}").`,
          ),
        );
      } else {
        setNotice(tx(`${disp} gespeichert.`, `Saved ${disp}.`));
      }
    };

    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [open, recordingId, shortcuts, onChangeShortcuts, locale, tx]);

  const filteredByCategory = useMemo(() => {
    const q = query.trim().toLowerCase();
    return CATEGORIES.map((cat) => ({
      category: cat,
      label: getShortcutCategoryLabel(cat, locale),
      items: SHORTCUT_ACTIONS.filter((def) => {
        if (def.category !== cat) return false;
        if (!q) return true;
        const disp = formatShortcutDisplay(shortcuts[def.id], locale).toLowerCase();
        return (
          getShortcutLabel(def, locale).toLowerCase().includes(q) ||
          getShortcutDescription(def, locale).toLowerCase().includes(q) ||
          disp.includes(q)
        );
      }),
    })).filter((group) => group.items.length > 0);
  }, [query, shortcuts, locale]);

  const hasCustomizations = SHORTCUT_ACTIONS.some((def) => shortcuts[def.id] !== defaults[def.id]);

  return (
    <ModalDialog
      open={open}
      onClose={() => {
        setRecordingId(null);
        onClose();
      }}
      title={tx("Tastenkürzel einrichten", "Configure Keyboard Shortcuts")}
      className="shortcuts-dialog"
    >
      <div className="dialog-body">
        <p style={{ margin: 0, fontSize: "0.84rem", color: "var(--text-muted)" }}>
          {tx(
            "Klicke bei einer Aktion auf Belegen und drücke die gewünschte Tastenkombination (z. B. Strg+Umschalt+J, Alt+D oder F2). Änderungen gelten sofort.",
            "Click Assign on any action and press your desired key combination (e.g. Ctrl+Shift+J, Alt+D, or F2). Changes apply immediately.",
          )}
        </p>

        <div className="search-input-wrap">
          <Search size={15} className="search-input-icon" />
          <input
            className="input search-input"
            value={query}
            spellCheck={false}
            data-autofocus=""
            onChange={(e) => setQuery(e.target.value)}
            placeholder={tx("Aktion oder Tastenkürzel filtern…", "Filter actions or shortcuts…")}
            aria-label={tx("Aktionen filtern", "Filter actions")}
          />
          {query && (
            <button
              type="button"
              className="search-clear-btn"
              aria-label={tx("Filter leeren", "Clear filter")}
              onClick={() => setQuery("")}
            >
              <X size={14} />
            </button>
          )}
        </div>

        {notice && (
          <div className="sync-banner" data-kind="info">
            <Keyboard size={14} />
            <span>{notice}</span>
          </div>
        )}

        <div className="shortcuts-list">
          {filteredByCategory.length === 0 ? (
            <div className="empty-state">{tx("Keine passende Aktion gefunden.", "No matching action found.")}</div>
          ) : (
            filteredByCategory.map((group) => (
              <section key={group.category} className="shortcuts-group">
                <h3 className="shortcuts-group-title">{group.label}</h3>
                {group.items.map((def) => {
                  const binding = shortcuts[def.id];
                  const isRecording = recordingId === def.id;
                  const isModified = binding !== defaults[def.id];
                  const label = getShortcutLabel(def, locale);
                  const desc = getShortcutDescription(def, locale);
                  return (
                    <div
                      key={def.id}
                      className="shortcut-setup-row"
                      data-recording={isRecording ? "true" : "false"}
                    >
                      <div className="shortcut-setup-info">
                        <div className="shortcut-setup-label">{label}</div>
                        <div className="shortcut-setup-desc">{desc}</div>
                      </div>

                      <div className="shortcut-setup-controls">
                        {isRecording ? (
                          <span className="shortcut-recording-pill">
                            {tx("Taste drücken… (Esc = Abbruch)", "Press keys… (Esc to cancel)")}
                          </span>
                        ) : binding ? (
                          <kbd className="shortcut-kbd-pill">{formatShortcutDisplay(binding, locale)}</kbd>
                        ) : (
                          <span className="shortcut-empty-label">{tx("Nicht belegt", "Unbound")}</span>
                        )}

                        <button
                          type="button"
                          className={isRecording ? "btn btn-primary btn-sm" : "btn btn-sm"}
                          onClick={() => {
                            setNotice(null);
                            setRecordingId((cur) => (cur === def.id ? null : def.id));
                          }}
                        >
                          {isRecording ? tx("Abbrechen", "Cancel") : tx("Belegen", "Assign")}
                        </button>

                        {binding && !isRecording && (
                          <button
                            type="button"
                            className="icon-btn"
                            title={tx("Tastenkürzel entfernen", "Clear shortcut")}
                            aria-label={tx(`Tastenkürzel für ${label} entfernen`, `Clear shortcut for ${label}`)}
                            onClick={() => {
                              onChangeShortcuts({ ...shortcuts, [def.id]: "" });
                              setNotice(tx(`Tastenkürzel für „${label}“ entfernt.`, `Cleared shortcut for "${label}".`));
                            }}
                          >
                            <X size={14} />
                          </button>
                        )}

                        {isModified && !isRecording && (
                          <button
                            type="button"
                            className="icon-btn"
                            title={tx(
                              `Auf Standard zurücksetzen (${defaults[def.id] ? formatShortcutDisplay(defaults[def.id], locale) : "leer"})`,
                              `Reset to default (${defaults[def.id] ? formatShortcutDisplay(defaults[def.id], locale) : "empty"})`,
                            )}
                            aria-label={tx(`Standard für ${label} wiederherstellen`, `Reset default for ${label}`)}
                            onClick={() => {
                              const target = defaults[def.id];
                              const next: ShortcutMap = { ...shortcuts };
                              if (target) {
                                for (const other of SHORTCUT_ACTIONS) {
                                  if (other.id !== def.id && next[other.id] === target) {
                                    next[other.id] = "";
                                  }
                                }
                              }
                              next[def.id] = target;
                              onChangeShortcuts(next);
                              setNotice(tx(`Standard für „${label}“ wiederhergestellt.`, `Restored default for "${label}".`));
                            }}
                          >
                            <RotateCcw size={13} />
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </section>
            ))
          )}
        </div>
      </div>

      <div className="dialog-footer">
        {hasCustomizations && (
          <button
            type="button"
            className="btn"
            style={{ marginInlineEnd: "auto" }}
            onClick={() => {
              onChangeShortcuts(getDefaultShortcutMap());
              setRecordingId(null);
              setNotice(tx("Alle Tastenkürzel wurden auf den Standard zurückgesetzt.", "All shortcuts reset to defaults."));
            }}
          >
            <RotateCcw size={14} />
            {tx("Alle zurücksetzen", "Reset all")}
          </button>
        )}
        <button
          type="button"
          className="btn btn-primary"
          onClick={() => {
            setRecordingId(null);
            onClose();
          }}
        >
          {tx("Fertig", "Done")}
        </button>
      </div>
    </ModalDialog>
  );
}
