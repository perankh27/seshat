import { useEffect, useMemo, useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  Loader2,
  Lock,
  RefreshCw,
  Search,
  Users,
  X,
} from "lucide-react";
import { api } from "../api";
import { useI18n } from "../i18n";
import type { BulkSyncContactsResult, CarddavContactSummary } from "../types";
import { ModalDialog } from "./ModalDialog";

interface CarddavSyncDialogProps {
  open: boolean;
  onClose: () => void;
  onSynced: () => Promise<void>;
}

type SyncScope = "linked_only" | "category" | "with_birthday" | "selected";

export function CarddavSyncDialog({ open, onClose, onSynced }: CarddavSyncDialogProps) {
  const { tx } = useI18n();
  const [contacts, setContacts] = useState<CarddavContactSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<BulkSyncContactsResult | null>(null);

  const [scope, setScope] = useState<SyncScope>("with_birthday");
  const [selectedCategory, setSelectedCategory] = useState("");
  const [selectedUids, setSelectedUids] = useState<Set<string>>(new Set());
  const [searchQuery, setSearchQuery] = useState("");
  const [markSensitive, setMarkSensitive] = useState(false);

  const loadContacts = async () => {
    setLoading(true);
    setError(null);
    try {
      const list = await api.listCarddavContacts();
      setContacts(list);
      const cats = Array.from(new Set(list.flatMap((c) => c.categories))).sort();
      if (!selectedCategory && cats.length > 0) {
        const preferred = cats.find((c) => c.toLowerCase() === "seshat") ?? cats[0];
        setSelectedCategory(preferred);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!open) return;
    setResult(null);
    setSearchQuery("");
    loadContacts().catch(() => {});
  }, [open]);

  const categories = useMemo(() => {
    const s = new Set<string>();
    for (const c of contacts) {
      for (const cat of c.categories) s.add(cat);
    }
    return Array.from(s).sort();
  }, [contacts]);

  const linkedCount = useMemo(() => contacts.filter((c) => Boolean(c.linkedEntityId)).length, [contacts]);
  const birthdayCount = useMemo(() => contacts.filter((c) => Boolean(c.birthday)).length, [contacts]);

  const filteredContacts = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return contacts;
    return contacts.filter(
      (c) =>
        c.fullName.toLowerCase().includes(q) ||
        (c.email ?? "").toLowerCase().includes(q) ||
        (c.phone ?? "").toLowerCase().includes(q) ||
        c.categories.some((cat) => cat.toLowerCase().includes(q)),
    );
  }, [contacts, searchQuery]);

  const toggleUid = (uid: string) => {
    setSelectedUids((prev) => {
      const next = new Set(prev);
      if (next.has(uid)) next.delete(uid);
      else next.add(uid);
      return next;
    });
  };

  const handleSync = async () => {
    if (syncing) return;
    setSyncing(true);
    setError(null);
    setResult(null);
    try {
      const payload =
        scope === "selected"
          ? {
              scope: "all" as const,
              contactUids: Array.from(selectedUids),
              markSensitive,
            }
          : {
              scope,
              category: scope === "category" ? selectedCategory || null : null,
              markSensitive,
            };
      const res = await api.bulkSyncCarddavContacts(payload);
      setResult(res);
      await onSynced();
      await loadContacts();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSyncing(false);
    }
  };

  const canRun =
    !loading &&
    !syncing &&
    contacts.length > 0 &&
    (scope !== "selected" || selectedUids.size > 0) &&
    (scope !== "category" || Boolean(selectedCategory));

  return (
    <ModalDialog
      open={open}
      onClose={onClose}
      title={tx("Kontakte abgleichen (Nextcloud CardDAV)", "Sync Contacts (Nextcloud CardDAV)")}
    >
      <div className="dialog-body">
        <p style={{ margin: 0, fontSize: "0.83rem", color: "var(--text-muted)" }}>
          {tx(
            "Synchronisiert ausgewählte Nextcloud-/Pixel-Kontakte (Geburtsdatum, Telefon, E-Mail, Adresse, Organisation) als strukturierte „Person“-Objekte nach Seshat. Bestehende Personen werden automatisch abgeglichen — neue Änderungen werden bitemporal protokolliert.",
            "Syncs selected Nextcloud/phone contacts (birthday, phone, email, address, organization) as structured Person objects into Seshat. Existing people are updated bitemporally.",
          )}
        </p>

        {error && (
          <div className="bday-cal-error" role="alert">
            <AlertCircle size={14} />
            <span>{error}</span>
          </div>
        )}

        {result && (
          <div className="bday-cal-feedback" role="status">
            <CheckCircle2 size={14} />
            <span>
              {tx(
                `Abgleich abgeschlossen: ${result.createdPersons} neue Person(en), ${result.updatedPersons} aktualisiert (${result.updatedFacts} neue Facts), ${result.unchanged} unverändert.`,
                `Sync complete: ${result.createdPersons} new person(s), ${result.updatedPersons} updated (${result.updatedFacts} new facts), ${result.unchanged} unchanged.`,
              )}
            </span>
          </div>
        )}

        {loading ? (
          <div className="empty-state">
            <Loader2 size={16} className="spin" /> {tx("Lade Nextcloud-Adressbuch…", "Loading Nextcloud address book…")}
          </div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: "0.75rem" }}>
            <div className="prop-card" style={{ padding: "0.65rem 0.75rem", fontSize: "0.82rem", display: "flex", gap: "1rem", flexWrap: "wrap" }}>
              <span>
                <Users size={13} style={{ verticalAlign: "-2px", marginInlineEnd: "0.3rem" }} />
                <strong>{contacts.length}</strong> {tx("Kontakte im Adressbuch", "contacts in address book")}
              </span>
              <span>
                <strong>{birthdayCount}</strong> {tx("mit Geburtstag", "with birthday")}
              </span>
              <span>
                <strong>{linkedCount}</strong> {tx("bereits mit Seshat verknüpft", "already linked in Seshat")}
              </span>
            </div>

            <div className="form-grid">
              <div className="field field-full">
                <label htmlFor="carddav-scope">{tx("Was soll synchronisiert werden?", "What should be synced?")}</label>
                <select
                  id="carddav-scope"
                  className="select"
                  value={scope}
                  onChange={(e) => setScope(e.target.value as SyncScope)}
                >
                  <option value="with_birthday">
                    {tx(
                      `Alle Kontakte mit Geburtsdatum (${birthdayCount}) + bereits verknüpfte`,
                      `All contacts with birthday (${birthdayCount}) + already linked`,
                    )}
                  </option>
                  <option value="linked_only">
                    {tx(
                      `Nur bereits verknüpfte Personen aktualisieren (${linkedCount})`,
                      `Only update already linked people (${linkedCount})`,
                    )}
                  </option>
                  <option value="category">
                    {tx(
                      "Kontakte einer Nextcloud-Gruppe / Kategorie (z. B. Seshat)",
                      "Contacts from a Nextcloud group / category (e.g. Seshat)",
                    )}
                  </option>
                  <option value="selected">
                    {tx(
                      `Einzelauswahl aus der Liste (${selectedUids.size} gewählt)`,
                      `Manual selection from list (${selectedUids.size} selected)`,
                    )}
                  </option>
                </select>
              </div>

              {scope === "category" && (
                <div className="field field-full">
                  <label htmlFor="carddav-cat">{tx("Nextcloud-Kategorie / Gruppe", "Nextcloud category / group")}</label>
                  {categories.length > 0 ? (
                    <select
                      id="carddav-cat"
                      className="select"
                      value={selectedCategory}
                      onChange={(e) => setSelectedCategory(e.target.value)}
                    >
                      {categories.map((cat) => (
                        <option key={cat} value={cat}>
                          {cat}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <input
                      id="carddav-cat"
                      className="input"
                      value={selectedCategory}
                      onChange={(e) => setSelectedCategory(e.target.value)}
                      placeholder={tx("z. B. Seshat oder Familie", "e.g. Seshat or Family")}
                    />
                  )}
                </div>
              )}
            </div>

            {scope === "selected" && (
              <div style={{ display: "flex", flexDirection: "column", gap: "0.45rem" }}>
                <div className="filter-search">
                  <Search size={14} className="filter-search-icon" />
                  <input
                    className="input filter-search-input"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Escape" && searchQuery) {
                        e.preventDefault();
                        e.stopPropagation();
                        setSearchQuery("");
                      }
                    }}
                    placeholder={tx("Kontakte filtern…", "Filter contacts…")}
                  />
                  {searchQuery && (
                    <button
                      type="button"
                      className="search-clear-btn"
                      aria-label={tx("Suche leeren", "Clear search")}
                      onClick={() => setSearchQuery("")}
                    >
                      <X size={13} />
                    </button>
                  )}
                </div>
                <div style={{ maxBlockSize: "220px", overflow: "auto", border: "1px solid var(--border)", borderRadius: "var(--radius-sm)" }}>
                  {filteredContacts.map((c) => {
                    const checked = selectedUids.has(c.uid);
                    return (
                      <label
                        key={c.uid}
                        style={{
                          display: "flex",
                          alignItems: "center",
                          gap: "0.55rem",
                          padding: "0.4rem 0.65rem",
                          borderTop: "1px solid var(--border)",
                          cursor: "pointer",
                          fontSize: "0.82rem",
                        }}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleUid(c.uid)}
                        />
                        <span style={{ fontWeight: 600 }}>{c.fullName}</span>
                        {c.birthday && (
                          <span style={{ fontSize: "0.75rem", color: "var(--text-muted)" }}>
                            🎂 {c.birthday}
                          </span>
                        )}
                        {c.linkedEntityId && (
                          <span className="mode-badge" style={{ marginInlineStart: "auto", fontSize: "0.7rem" }}>
                            {tx("Verknüpft", "Linked")}
                          </span>
                        )}
                      </label>
                    );
                  })}
                </div>
              </div>
            )}

            <label style={{ display: "flex", alignItems: "center", gap: "0.45rem", fontSize: "0.82rem", cursor: "pointer" }}>
              <input
                type="checkbox"
                checked={markSensitive}
                onChange={(e) => setMarkSensitive(e.target.checked)}
              />
              <Lock size={13} style={{ color: "#ef4444" }} />
              <span>
                {tx(
                  "Neu angelegte Personen als „Sensible Daten“ markieren (Standard-/Cloud-KI gesperrt)",
                  "Mark newly created people as 'Sensible Daten' (blocked from standard/cloud AI)",
                )}
              </span>
            </label>
          </div>
        )}
      </div>

      <div className="dialog-footer">
        <button type="button" className="btn" onClick={onClose} disabled={syncing}>
          {tx("Schließen", "Close")}
        </button>
        <button
          type="button"
          className="btn btn-primary"
          disabled={!canRun}
          onClick={() => handleSync().catch(() => {})}
        >
          {syncing ? <Loader2 size={14} className="spin" /> : <RefreshCw size={14} />}
          <span>{syncing ? tx("Synchronisiere…", "Syncing…") : tx("Jetzt abgleichen", "Sync now")}</span>
        </button>
      </div>
    </ModalDialog>
  );
}
