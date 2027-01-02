import { useCallback, useEffect, useMemo, useState } from "react";
import { Loader2, RotateCcw, Search, Trash2, X } from "lucide-react";
import { api } from "../api";
import { useI18n } from "../i18n";
import type { TrashedEntityItem } from "../types";
import { formatDateTime } from "../utils/format";
import { ModalDialog } from "./ModalDialog";

interface TrashDialogProps {
  open: boolean;
  onClose: () => void;
  onRestored: (entityId: string) => Promise<void>;
  onChanged: () => Promise<void>;
}

export function TrashDialog({ open, onClose, onRestored, onChanged }: TrashDialogProps) {
  const { tx } = useI18n();
  const [items, setItems] = useState<TrashedEntityItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [emptying, setEmptying] = useState(false);
  const [query, setQuery] = useState("");
  const [error, setError] = useState<string | null>(null);

  const loadTrash = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const list = await api.listTrashedEntities();
      setItems(list);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (open) {
      setQuery("");
      void loadTrash();
    }
  }, [open, loadTrash]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return items;
    return items.filter(
      (i) =>
        i.title.toLowerCase().includes(q) ||
        i.types.some((t) => t.title.toLowerCase().includes(q)),
    );
  }, [items, query]);

  const handleRestore = async (item: TrashedEntityItem) => {
    setBusyId(item.id);
    setError(null);
    try {
      await api.restoreEntity(item.id);
      setItems((prev) => prev.filter((x) => x.id !== item.id));
      await onRestored(item.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  const handlePurge = async (item: TrashedEntityItem) => {
    const ok = window.confirm(
      tx(
        `„${item.title}“ endgültig und unwiderruflich löschen (inkl. aller Facts und Anhänge)?`,
        `Permanently and irreversibly delete "${item.title}" (including all facts and attachments)?`,
      ),
    );
    if (!ok) return;
    setBusyId(item.id);
    setError(null);
    try {
      await api.purgeEntity(item.id);
      setItems((prev) => prev.filter((x) => x.id !== item.id));
      await onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  const handleEmptyTrash = async () => {
    if (items.length === 0) return;
    const ok = window.confirm(
      tx(
        `Alle ${items.length} Elemente im Papierkorb endgültig und unwiderruflich löschen?`,
        `Permanently delete all ${items.length} items in the trash?`,
      ),
    );
    if (!ok) return;
    setEmptying(true);
    setError(null);
    try {
      await api.emptyTrash();
      setItems([]);
      await onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setEmptying(false);
    }
  };

  const kindLabel = (kind: TrashedEntityItem["kind"]) => {
    if (kind === "type") return tx("Typ", "Type");
    if (kind === "predicate") return tx("Eigenschaft", "Property");
    return tx("Objekt", "Object");
  };

  return (
    <ModalDialog
      open={open}
      onClose={onClose}
      title={tx(`Papierkorb (${items.length})`, `Trash (${items.length})`)}
    >
      <div className="dialog-body" style={{ display: "flex", flexDirection: "column", gap: "0.75rem" }}>
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: "0.5rem",
            flexWrap: "wrap",
          }}
        >
          <span style={{ fontSize: "0.82rem", color: "var(--text-muted)" }}>
            {tx(
              "Gelöschte Elemente werden 30 Tage aufbewahrt und danach automatisch endgültig entfernt.",
              "Deleted items are kept for 30 days and automatically purged afterwards.",
            )}
          </span>
          {items.length > 0 && (
            <button
              type="button"
              className="btn btn-sm btn-danger"
              disabled={emptying || loading}
              onClick={handleEmptyTrash}
            >
              {emptying ? <Loader2 size={13} className="spin" /> : <Trash2 size={13} />}
              {tx("Papierkorb leeren", "Empty trash")}
            </button>
          )}
        </div>

        {error && (
          <div className="sync-banner" data-kind="err">
            <span>{error}</span>
          </div>
        )}

        {items.length > 3 && (
          <div className="sidebar-filter-wrap">
            <Search size={13} className="sidebar-filter-icon" />
            <input
              className="sidebar-filter-input"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={tx("Im Papierkorb suchen…", "Search trash…")}
            />
            {query && (
              <button
                type="button"
                className="sidebar-filter-clear"
                onClick={() => setQuery("")}
                aria-label={tx("Suche leeren", "Clear search")}
              >
                <X size={12} />
              </button>
            )}
          </div>
        )}

        {loading ? (
          <div style={{ display: "flex", alignItems: "center", gap: "0.5rem", padding: "1.5rem 0", justifyContent: "center", color: "var(--text-muted)" }}>
            <Loader2 size={16} className="spin" />
            <span>{tx("Lade Papierkorb…", "Loading trash…")}</span>
          </div>
        ) : filtered.length === 0 ? (
          <div
            style={{
              textAlign: "center",
              padding: "2rem 1rem",
              color: "var(--text-faint)",
              border: "1px dashed var(--border)",
              borderRadius: "var(--radius-sm)",
            }}
          >
            <Trash2 size={24} style={{ margin: "0 auto 0.5rem", opacity: 0.5 }} />
            <div>
              {items.length === 0
                ? tx("Der Papierkorb ist leer.", "Trash is empty.")
                : tx("Keine passenden Einträge gefunden.", "No matching items found.")}
            </div>
          </div>
        ) : (
          <div className="trash-list">
            {filtered.map((item) => {
              const busy = busyId === item.id;
              return (
                <div key={item.id} className="trash-item">
                  <div className="trash-item-main">
                    <span className="trash-item-icon">{item.icon}</span>
                    <div className="trash-item-info">
                      <div className="trash-item-title">
                        <span>{item.title}</span>
                        <span className="trash-kind-badge">{kindLabel(item.kind)}</span>
                        {item.types.map((t) => (
                          <span key={t.id} className="trash-kind-badge">
                            {t.icon} {t.title}
                          </span>
                        ))}
                      </div>
                      <div className="trash-item-meta">
                        {tx("Gelöscht:", "Deleted:")} {formatDateTime(item.deletedAt)} ·{" "}
                        <strong>
                          {item.daysRemaining === 1
                            ? tx("noch 1 Tag", "1 day left")
                            : tx(`noch ${item.daysRemaining} Tage`, `${item.daysRemaining} days left`)}
                        </strong>
                        {item.factCount > 0 && ` · ${item.factCount} Facts`}
                        {item.attachmentCount > 0 &&
                          ` · ${item.attachmentCount} ${tx("Anhänge", "attachments")}`}
                      </div>
                    </div>
                  </div>
                  <div className="trash-item-actions">
                    <button
                      type="button"
                      className="btn btn-sm btn-primary"
                      disabled={busy || emptying}
                      onClick={() => handleRestore(item)}
                      title={tx("Wiederherstellen", "Restore")}
                    >
                      {busy ? <Loader2 size={13} className="spin" /> : <RotateCcw size={13} />}
                      {tx("Wiederherstellen", "Restore")}
                    </button>
                    <button
                      type="button"
                      className="icon-btn btn-danger"
                      disabled={busy || emptying}
                      onClick={() => handlePurge(item)}
                      title={tx("Endgültig löschen", "Delete permanently")}
                      aria-label={tx("Endgültig löschen", "Delete permanently")}
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </ModalDialog>
  );
}
