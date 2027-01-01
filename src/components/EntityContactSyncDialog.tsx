import { useEffect, useState } from "react";
import {
  AlertCircle,
  ArrowDownToLine,
  ArrowLeftRight,
  ArrowUpFromLine,
  CheckCircle2,
  Link2,
  Loader2,
  Search,
  Unlink,
  UserPlus,
  X,
} from "lucide-react";
import { api } from "../api";
import { useI18n } from "../i18n";
import type { CarddavContactSummary, EntityCarddavStatus } from "../types";
import { ModalDialog } from "./ModalDialog";

interface EntityContactSyncDialogProps {
  open: boolean;
  entityId: string;
  entityTitle: string;
  initialStatus?: EntityCarddavStatus | null;
  onClose: () => void;
  onSynced: (status: EntityCarddavStatus) => Promise<void>;
}

export function EntityContactSyncDialog({
  open,
  entityId,
  entityTitle,
  initialStatus = null,
  onClose,
  onSynced,
}: EntityContactSyncDialogProps) {
  const { tx } = useI18n();
  const [status, setStatus] = useState<EntityCarddavStatus | null>(initialStatus);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const [searchQuery, setSearchQuery] = useState("");
  const [contacts, setContacts] = useState<CarddavContactSummary[]>([]);
  const [loadingContacts, setLoadingContacts] = useState(false);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setFeedback(null);
    setSearchQuery("");
    setLoading(true);
    api
      .getEntityCarddavStatus(entityId)
      .then((st) => {
        setStatus(st);
        if (st.configured && !st.linked) {
          setLoadingContacts(true);
          api
            .listCarddavContacts()
            .then(setContacts)
            .catch(() => {})
            .finally(() => setLoadingContacts(false));
        }
      })
      .catch((err) => setError(err instanceof Error ? err.message : String(err)))
      .finally(() => setLoading(false));
  }, [open, entityId]);

  const runSync = async (payload: Parameters<typeof api.syncEntityCarddavContact>[1]) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    setFeedback(null);
    try {
      const res = await api.syncEntityCarddavContact(entityId, payload);
      setStatus(res.status);
      const details: string[] = [res.action];
      if (res.updatedFacts > 0) {
        details.push(tx(`${res.updatedFacts} Eigenschaft(en) in Seshat aktualisiert`, `${res.updatedFacts} propert(ies) updated in Seshat`));
      }
      if (res.pushedToCarddav) {
        details.push(tx("in Nextcloud gespeichert", "saved in Nextcloud"));
      }
      setFeedback(details.join(" · "));
      await onSynced(res.status);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleUnlink = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    setFeedback(null);
    try {
      const nextStatus = await api.unlinkEntityCarddavContact(entityId);
      setStatus(nextStatus);
      setFeedback(
        tx(
          "Verknüpfung gelöst (der Kontakt in Nextcloud bleibt unverändert erhalten).",
          "Link removed (the contact in Nextcloud remains untouched).",
        ),
      );
      await onSynced(nextStatus);
      setLoadingContacts(true);
      api
        .listCarddavContacts()
        .then(setContacts)
        .catch(() => {})
        .finally(() => setLoadingContacts(false));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const qLow = searchQuery.trim().toLowerCase();
  const filteredContacts = contacts.filter((c) => {
    if (!qLow) return true;
    return (
      c.fullName.toLowerCase().includes(qLow) ||
      (c.email ?? "").toLowerCase().includes(qLow) ||
      (c.phone ?? "").toLowerCase().includes(qLow) ||
      (c.organization ?? "").toLowerCase().includes(qLow) ||
      c.categories.some((cat) => cat.toLowerCase().includes(qLow))
    );
  });

  const renderContactRow = (c: CarddavContactSummary) => {
    const meta = [
      c.birthday ? `🎂 ${c.birthday}` : null,
      c.phone ? `📞 ${c.phone}` : null,
      c.email ? `✉️ ${c.email}` : null,
      c.organization ? `🏢 ${c.organization}` : null,
    ].filter(Boolean);

    return (
      <div
        key={c.uid}
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "0.6rem",
          padding: "0.5rem 0.65rem",
          borderTop: "1px solid var(--border)",
        }}
      >
        <div style={{ minInlineSize: 0, flex: 1 }}>
          <div style={{ fontWeight: 600, fontSize: "0.85rem", display: "flex", alignItems: "center", gap: "0.4rem", flexWrap: "wrap" }}>
            <span>{c.fullName}</span>
            {c.categories.map((cat) => (
              <span key={cat} className="mode-badge" style={{ fontSize: "0.7rem" }}>
                {cat}
              </span>
            ))}
            {c.linkedEntityId && c.linkedEntityId !== entityId && (
              <span style={{ fontSize: "0.72rem", color: "var(--text-muted)" }}>
                ({tx("verknüpft mit", "linked to")} {c.linkedEntityTitle})
              </span>
            )}
          </div>
          {meta.length > 0 && (
            <div style={{ fontSize: "0.76rem", color: "var(--text-muted)", marginBlockStart: "0.15rem" }}>
              {meta.join(" · ")}
            </div>
          )}
        </div>
        <button
          type="button"
          className="btn btn-sm btn-primary"
          disabled={busy}
          onClick={() =>
            runSync({
              mode: "both",
              contactUid: c.uid,
              contactHref: c.href,
            }).catch(() => {})
          }
        >
          <Link2 size={13} />
          <span>{tx("Verknüpfen", "Link")}</span>
        </button>
      </div>
    );
  };

  const diffRows =
    status?.linked && status.contact
      ? [
          {
            label: tx("Geburtsdatum", "Birthday"),
            local: status.localFields.birthday,
            remote: status.contact.birthday,
          },
          {
            label: tx("Telefon", "Phone"),
            local: status.localFields.phone,
            remote: status.contact.phone,
          },
          {
            label: tx("E-Mail", "Email"),
            local: status.localFields.email,
            remote: status.contact.email,
          },
          {
            label: tx("Adresse", "Address"),
            local: status.localFields.address,
            remote: status.contact.address,
          },
          {
            label: tx("Organisation", "Organization"),
            local: status.localFields.organization,
            remote: status.contact.organization,
          },
        ]
      : [];

  return (
    <ModalDialog
      open={open}
      onClose={onClose}
      title={tx(`Kontakt-Sync (CardDAV): ${entityTitle}`, `Contact Sync (CardDAV): ${entityTitle}`)}
    >
      <div className="dialog-body">
        {error && (
          <div className="bday-cal-error" role="alert">
            <AlertCircle size={14} />
            <span>{error}</span>
          </div>
        )}

        {feedback && (
          <div className="bday-cal-feedback" role="status">
            <CheckCircle2 size={14} />
            <span>{feedback}</span>
          </div>
        )}

        {loading ? (
          <div className="empty-state">
            <Loader2 size={16} className="spin" /> {tx("Lade CardDAV-Status…", "Loading CardDAV status…")}
          </div>
        ) : !status?.configured ? (
          <div className="empty-state" style={{ textAlign: "left" }}>
            {tx(
              "Nextcloud / CardDAV ist noch nicht eingerichtet. Hinterlege deine Nextcloud-Zugangsdaten unter Einstellungen → Kalender & Aufgaben (CalDAV), dann kannst du Personen direkt mit deinen Pixel-/Desktop-Kontakten synchronisieren.",
              "Nextcloud / CardDAV is not configured yet. Add your Nextcloud credentials under Settings → Calendar & Tasks (CalDAV) to sync people directly with your contacts.",
            )}
          </div>
        ) : status.linked && status.contact ? (
          <div style={{ display: "flex", flexDirection: "column", gap: "0.8rem" }}>
            <div className="prop-card" style={{ padding: "0.75rem" }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "0.5rem", flexWrap: "wrap" }}>
                <div>
                  <div style={{ fontSize: "0.76rem", color: "var(--text-muted)" }}>
                    {tx("Verknüpfter Nextcloud-Kontakt", "Linked Nextcloud contact")} ({status.addressbook})
                  </div>
                  <div style={{ fontWeight: 650, fontSize: "0.95rem" }}>{status.contact.fullName}</div>
                </div>
                {status.contact.categories.length > 0 && (
                  <div style={{ display: "flex", gap: "0.3rem", flexWrap: "wrap" }}>
                    {status.contact.categories.map((cat) => (
                      <span key={cat} className="mode-badge">
                        {cat}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            </div>

            <div style={{ border: "1px solid var(--border)", borderRadius: "var(--radius-sm)", overflow: "hidden" }}>
              <table style={{ inlineSize: "100%", borderCollapse: "collapse", fontSize: "0.8rem" }}>
                <thead>
                  <tr style={{ background: "var(--surface-2)", textAlign: "left" }}>
                    <th style={{ padding: "0.4rem 0.6rem" }}>{tx("Feld", "Field")}</th>
                    <th style={{ padding: "0.4rem 0.6rem" }}>Seshat</th>
                    <th style={{ padding: "0.4rem 0.6rem" }}>Nextcloud / Pixel</th>
                  </tr>
                </thead>
                <tbody>
                  {diffRows.map((row) => {
                    const differs =
                      (row.local ?? "").trim().toLowerCase() !==
                      (row.remote ?? "").trim().toLowerCase();
                    return (
                      <tr
                        key={row.label}
                        style={{
                          borderTop: "1px solid var(--border)",
                          background: differs ? "var(--accent-soft)" : undefined,
                        }}
                      >
                        <td style={{ padding: "0.4rem 0.6rem", fontWeight: 600 }}>{row.label}</td>
                        <td style={{ padding: "0.4rem 0.6rem" }}>{row.local || "—"}</td>
                        <td style={{ padding: "0.4rem 0.6rem" }}>{row.remote || "—"}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <div style={{ display: "flex", flexWrap: "wrap", gap: "0.45rem" }}>
              <button
                type="button"
                className="btn btn-primary"
                disabled={busy}
                onClick={() => runSync({ mode: "both" }).catch(() => {})}
              >
                {busy ? <Loader2 size={14} className="spin" /> : <ArrowLeftRight size={14} />}
                <span>{tx("Bidirektional abgleichen", "Sync both ways")}</span>
              </button>
              <button
                type="button"
                className="btn"
                disabled={busy}
                onClick={() => runSync({ mode: "pull" }).catch(() => {})}
              >
                <ArrowDownToLine size={14} />
                <span>{tx("Aus Nextcloud übernehmen (Pull)", "Pull from Nextcloud")}</span>
              </button>
              <button
                type="button"
                className="btn"
                disabled={busy}
                onClick={() => runSync({ mode: "push" }).catch(() => {})}
              >
                <ArrowUpFromLine size={14} />
                <span>{tx("Nach Nextcloud schreiben (Push)", "Push to Nextcloud")}</span>
              </button>
            </div>
          </div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: "0.75rem" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "0.5rem", flexWrap: "wrap" }}>
              <span style={{ fontSize: "0.83rem", color: "var(--text-muted)" }}>
                {tx(
                  "Wähle einen vorhandenen Nextcloud-Kontakt zum Verknüpfen — oder lege diese Person neu im Adressbuch an.",
                  "Choose an existing Nextcloud contact to link — or create this person in your address book.",
                )}
              </span>
              <button
                type="button"
                className="btn btn-sm"
                disabled={busy}
                onClick={() =>
                  runSync({ mode: "push", createInCarddav: true }).catch(() => {})
                }
              >
                <UserPlus size={13} />
                <span>{tx("Neu in Nextcloud anlegen", "Create in Nextcloud")}</span>
              </button>
            </div>

            {status.suggestedMatches.length > 0 && !qLow && (
              <div style={{ border: "1px solid var(--accent)", borderRadius: "var(--radius-sm)", overflow: "hidden" }}>
                <div style={{ padding: "0.35rem 0.65rem", background: "var(--accent-soft)", fontSize: "0.76rem", fontWeight: 650 }}>
                  {tx("Passende Vorschläge", "Suggested matches")}
                </div>
                {status.suggestedMatches.map(renderContactRow)}
              </div>
            )}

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
                placeholder={tx("Alle Nextcloud-Kontakte durchsuchen (Name, E-Mail, Gruppe)…", "Search all Nextcloud contacts (name, email, group)…")}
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

            <div
              style={{
                maxBlockSize: "240px",
                overflow: "auto",
                border: "1px solid var(--border)",
                borderRadius: "var(--radius-sm)",
              }}
            >
              {loadingContacts ? (
                <div className="empty-state">
                  <Loader2 size={14} className="spin" /> {tx("Lade Kontakte…", "Loading contacts…")}
                </div>
              ) : filteredContacts.length === 0 ? (
                <div className="empty-state">{tx("Keine passenden Kontakte gefunden.", "No matching contacts found.")}</div>
              ) : (
                filteredContacts.slice(0, 60).map(renderContactRow)
              )}
            </div>
          </div>
        )}
      </div>

      <div className="dialog-footer">
        {status?.linked && (
          <button
            type="button"
            className="btn"
            disabled={busy}
            onClick={() => handleUnlink().catch(() => {})}
            style={{ marginInlineEnd: "auto" }}
          >
            <Unlink size={13} />
            <span>{tx("Verknüpfung lösen", "Unlink")}</span>
          </button>
        )}
        <button type="button" className="btn" onClick={onClose} disabled={busy}>
          {tx("Schließen", "Close")}
        </button>
      </div>
    </ModalDialog>
  );
}
