import { useMemo, useRef, useState } from "react";
import { CalendarClock, CalendarDays, Clock, Search, SlidersHorizontal, Star, Tags, Trash2, X } from "lucide-react";
import { getIntlLocale, useI18n, type Locale } from "../i18n";
import type { EntityListItem, EntityRefBadge } from "../types";
import { ModalDialog } from "./ModalDialog";
import type { ActiveNav } from "./Sidebar";

export interface VisitHistoryEntry {
  id: string;
  nav: ActiveNav;
  visitedAt: number;
}

interface HistoryDialogProps {
  open: boolean;
  entries: VisitHistoryEntry[];
  entities: EntityListItem[];
  archivedEntities: EntityListItem[];
  types?: EntityRefBadge[];
  archivedTypes?: EntityRefBadge[];
  favoriteIds: Set<string>;
  onClose: () => void;
  onSelectNav: (nav: ActiveNav) => void;
  onClearHistory: () => void;
}

function formatRelativeVisit(ts: number, locale: Locale): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 45) return locale === "en" ? "Just now" : "Gerade eben";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return locale === "en" ? `${diffMin} min ago` : `vor ${diffMin} Min.`;
  const d = new Date(ts);
  const now = new Date();
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  const intl = getIntlLocale(locale);
  const timeStr = new Intl.DateTimeFormat(intl, {
    hour: "2-digit",
    minute: "2-digit",
  }).format(d);
  if (sameDay) return locale === "en" ? `Today, ${timeStr}` : `Heute, ${timeStr}`;
  const dateStr = new Intl.DateTimeFormat(intl, {
    day: "2-digit",
    month: "2-digit",
  }).format(d);
  return `${dateStr}, ${timeStr}`;
}

export function HistoryDialog({
  open,
  entries,
  entities,
  archivedEntities,
  types = [],
  archivedTypes = [],
  favoriteIds,
  onClose,
  onSelectNav,
  onClearHistory,
}: HistoryDialogProps) {
  const { locale, tx } = useI18n();
  const [query, setQuery] = useState("");
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const resolved = useMemo(() => {
    const q = query.trim().toLowerCase();
    return entries
      .map((entry) => {
        const { nav } = entry;
        if (nav.view === "journal") {
          return {
            entry,
            title: tx("Journal", "Journal"),
            icon: <CalendarDays size={15} />,
            subtitle: tx("Fortlaufendes Tages-Journal", "Continuous daily journal"),
            isFavorite: false,
          };
        }
        if (nav.view === "entity") {
          const id = nav.entityId;
          const ent =
            entities.find((e) => e.id === id) ?? archivedEntities.find((e) => e.id === id);
          if (!ent) return null;
          return {
            entry,
            title: ent.title,
            icon: <span className="history-row-emoji">{ent.icon}</span>,
            subtitle: ent.types.map((t) => `${t.icon} ${t.title}`).join(" · "),
            isFavorite: favoriteIds.has(ent.id),
          };
        }
        if (nav.view === "recent") {
          return {
            entry,
            title: tx("Zuletzt geändert", "Recently modified"),
            icon: <Clock size={15} />,
            subtitle: tx("Ansicht", "View"),
            isFavorite: false,
          };
        }
        if (nav.view === "timeline") {
          return {
            entry,
            title: tx("Tagesprotokoll", "Daily log"),
            icon: <CalendarClock size={15} />,
            subtitle: tx("Ansicht", "View"),
            isFavorite: false,
          };
        }
        if (nav.view === "types") {
          if (nav.typeId) {
            const foundType =
              types.find((t) => t.id === nav.typeId) ??
              archivedTypes.find((t) => t.id === nav.typeId);
            if (foundType) {
              return {
                entry,
                title: foundType.title,
                icon: <span className="history-emoji">{foundType.icon}</span>,
                subtitle: tx("Typ-Objektliste", "Type object list"),
                isFavorite: false,
              };
            }
          }
          return {
            entry,
            title: tx("Typen / Traits", "Types / Traits"),
            icon: <Tags size={15} />,
            subtitle: tx("Ansicht", "View"),
            isFavorite: false,
          };
        }
        return {
          entry,
          title: tx("Eigenschaften", "Properties"),
          icon: <SlidersHorizontal size={15} />,
          subtitle: tx("Ansicht", "View"),
          isFavorite: false,
        };
      })
      .filter((item): item is NonNullable<typeof item> => {
        if (!item) return false;
        if (!q) return true;
        return (
          item.title.toLowerCase().includes(q) || item.subtitle.toLowerCase().includes(q)
        );
      });
  }, [entries, entities, archivedEntities, types, archivedTypes, favoriteIds, query, tx]);

  return (
    <ModalDialog open={open} onClose={onClose} title={tx("Verlauf — Zuletzt besucht", "History — Recently Visited")}>
      <div className="dialog-body">
        {entries.length > 5 && (
          <div className="recent-search-wrap">
            <Search size={15} className="recent-search-icon" />
            <input
              ref={searchInputRef}
              className="input recent-search-input"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={tx("Verlauf durchsuchen…", "Search history…")}
              aria-label={tx("Verlauf durchsuchen", "Search history")}
              autoFocus
            />
            {query && (
              <button
                type="button"
                className="recent-search-clear"
                onClick={() => {
                  setQuery("");
                  searchInputRef.current?.focus();
                }}
                title={tx("Suchkriterium löschen", "Clear search")}
                aria-label={tx("Suchkriterium löschen", "Clear search")}
              >
                <X size={14} />
              </button>
            )}
          </div>
        )}

        {resolved.length === 0 ? (
          <div className="empty-state">
            <Clock size={18} style={{ marginInline: "auto", marginBlockEnd: "0.35rem" }} />
            <div>
              {entries.length === 0
                ? tx("Noch keine besuchten Seiten im Verlauf.", "No visited pages in history yet.")
                : tx("Keine Treffer.", "No matches.")}
            </div>
          </div>
        ) : (
          <div className="history-list">
            {resolved.map(({ entry, title, icon, subtitle, isFavorite }) => (
              <button
                key={`${entry.id}-${entry.visitedAt}`}
                type="button"
                className="history-row"
                onClick={() => {
                  onSelectNav(entry.nav);
                  onClose();
                }}
              >
                <span className="history-row-icon">{icon}</span>
                <span className="history-row-main">
                  <strong className="history-row-title">
                    {title}
                    {isFavorite && (
                      <Star
                        size={12}
                        fill="currentColor"
                        style={{ color: "var(--warning)", flexShrink: 0 }}
                      />
                    )}
                  </strong>
                  {subtitle && <small className="history-row-sub">{subtitle}</small>}
                </span>
                <span className="timeline-meta">{formatRelativeVisit(entry.visitedAt, locale)}</span>
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="dialog-footer">
        {entries.length > 0 && (
          <button
            type="button"
            className="btn btn-danger"
            style={{ marginInlineEnd: "auto" }}
            onClick={() => {
              onClearHistory();
              setQuery("");
            }}
          >
            <Trash2 size={14} />
            {tx("Verlauf leeren", "Clear history")}
          </button>
        )}
        <button type="button" className="btn" onClick={onClose}>
          {tx("Schließen", "Close")}
        </button>
      </div>
    </ModalDialog>
  );
}
