import { useMemo, useState } from "react";
import { Archive, Clock, Search, Star, X } from "lucide-react";
import { getIntlLocale, useI18n, type Locale } from "../i18n";
import type { EntityListItem, EntityRefBadge } from "../types";
import { formatDayHeading, toLocalDayKey } from "../utils/format";

interface RecentModifiedViewProps {
  entities: EntityListItem[];
  archivedEntities: EntityListItem[];
  types: EntityRefBadge[];
  favoriteIds: Set<string>;
  onSelectEntity: (entityId: string) => void;
  onToggleFavorite: (entityId: string) => void;
}

function formatUpdatedTime(iso: string, locale: Locale): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return new Intl.DateTimeFormat(getIntlLocale(locale), {
    hour: "2-digit",
    minute: "2-digit",
  }).format(d);
}

export function RecentModifiedView({
  entities,
  archivedEntities,
  types,
  favoriteIds,
  onSelectEntity,
  onToggleFavorite,
}: RecentModifiedViewProps) {
  const { locale, tx } = useI18n();
  const [query, setQuery] = useState("");
  const [selectedTypeId, setSelectedTypeId] = useState<string>("");
  const [showAllTypes, setShowAllTypes] = useState(false);
  const [includeArchived, setIncludeArchived] = useState(false);

  const pool = useMemo(() => {
    const combined = includeArchived
      ? [
          ...entities.map((e) => ({ item: e, archived: false })),
          ...archivedEntities.map((e) => ({ item: e, archived: true })),
        ]
      : entities.map((e) => ({ item: e, archived: false }));

    return combined.sort((a, b) => {
      const ta = Date.parse(a.item.updatedAt);
      const tb = Date.parse(b.item.updatedAt);
      if (Number.isNaN(ta) && Number.isNaN(tb)) return 0;
      if (Number.isNaN(ta)) return 1;
      if (Number.isNaN(tb)) return -1;
      return tb - ta;
    });
  }, [entities, archivedEntities, includeArchived]);

  const typeCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const { item } of pool) {
      for (const t of item.types) {
        counts.set(t.id, (counts.get(t.id) ?? 0) + 1);
      }
    }
    return counts;
  }, [pool]);

  const filterTypes = useMemo(
    () =>
      types
        .filter((t) => (typeCounts.get(t.id) ?? 0) > 0)
        .sort((a, b) => (typeCounts.get(b.id) ?? 0) - (typeCounts.get(a.id) ?? 0)),
    [types, typeCounts],
  );

  const visibleFilterTypes = useMemo(() => {
    if (showAllTypes || filterTypes.length <= 8) return filterTypes;
    const top = filterTypes.slice(0, 8);
    const active = filterTypes.find((t) => t.id === selectedTypeId);
    if (active && !top.some((t) => t.id === active.id)) {
      return [active, ...top.slice(0, 7)];
    }
    return top;
  }, [filterTypes, showAllTypes, selectedTypeId]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return pool.filter(({ item }) => {
      if (selectedTypeId && !item.types.some((t) => t.id === selectedTypeId)) return false;
      if (q) {
        const titleHit = item.title.toLowerCase().includes(q);
        const typeHit = item.types.some((t) => t.title.toLowerCase().includes(q));
        if (!titleHit && !typeHit) return false;
      }
      return true;
    });
  }, [pool, query, selectedTypeId]);

  const grouped = useMemo(() => {
    const groups: { dayKey: string; heading: string; entries: typeof filtered }[] = [];
    const byKey = new Map<string, { dayKey: string; heading: string; entries: typeof filtered }>();

    for (const entry of filtered) {
      const d = new Date(entry.item.updatedAt);
      const dayKey = Number.isNaN(d.getTime()) ? "unknown" : toLocalDayKey(d);
      let group = byKey.get(dayKey);
      if (!group) {
        group = {
          dayKey,
          heading:
            dayKey === "unknown"
              ? tx("Unbekanntes Datum", "Unknown date")
              : formatDayHeading(entry.item.updatedAt, locale),
          entries: [],
        };
        byKey.set(dayKey, group);
        groups.push(group);
      }
      group.entries.push(entry);
    }
    return groups;
  }, [filtered, locale, tx]);

  return (
    <div className="main-inner">
      <div className="recent-header">
        <div>
          <h1 className="recent-title">
            <Clock size={22} />
            <span>{tx("Zuletzt geändert", "Recently modified")}</span>
          </h1>
          <p className="recent-subtitle">
            {tx(
              `${filtered.length} ${filtered.length === 1 ? "Objekt" : "Objekte"} sortiert nach letzter Bearbeitung`,
              `${filtered.length} ${filtered.length === 1 ? "object" : "objects"} sorted by last edit`,
            )}
          </p>
        </div>

        {archivedEntities.length > 0 && (
          <label className="recent-archive-toggle">
            <input
              type="checkbox"
              checked={includeArchived}
              onChange={(e) => setIncludeArchived(e.target.checked)}
            />
            <Archive size={13} />
            <span>{tx(`Archivierte (${archivedEntities.length})`, `Archived (${archivedEntities.length})`)}</span>
          </label>
        )}
      </div>

      <div className="recent-filters">
        <div className="recent-search-wrap">
          <Search size={15} className="recent-search-icon" />
          <input
            className="input recent-search-input"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape" && query) {
                e.preventDefault();
                setQuery("");
              }
            }}
            placeholder={tx("Zuletzt geänderte Objekte filtern…", "Filter recently modified objects…")}
            aria-label={tx("Zuletzt geänderte Objekte filtern", "Filter recently modified objects")}
          />
          {query && (
            <button
              type="button"
              className="recent-search-clear"
              onClick={() => setQuery("")}
              aria-label={tx("Filter leeren", "Clear filter")}
            >
              <X size={14} />
            </button>
          )}
        </div>

        {filterTypes.length > 0 && (
          <div className="recent-type-chips">
            <button
              type="button"
              className="pill pill-toggle"
              data-active={!selectedTypeId}
              onClick={() => setSelectedTypeId("")}
            >
              {tx(`Alle (${pool.length})`, `All (${pool.length})`)}
            </button>
            {visibleFilterTypes.map((t) => (
              <button
                key={t.id}
                type="button"
                className="pill pill-toggle"
                data-active={selectedTypeId === t.id}
                onClick={() => setSelectedTypeId((prev) => (prev === t.id ? "" : t.id))}
              >
                <span>{t.icon}</span>
                <span>{t.title}</span>
                <span className="pill-count">{typeCounts.get(t.id) ?? 0}</span>
              </button>
            ))}
            {filterTypes.length > 8 && (
              <button
                type="button"
                className="pill pill-toggle"
                onClick={() => setShowAllTypes((v) => !v)}
              >
                {showAllTypes
                  ? tx("Weniger", "Less")
                  : tx(
                      `+${filterTypes.length - visibleFilterTypes.length} weitere…`,
                      `+${filterTypes.length - visibleFilterTypes.length} more…`,
                    )}
              </button>
            )}
          </div>
        )}
      </div>

      {grouped.length === 0 ? (
        <div className="empty-state">
          <p>{tx("Keine Objekte für den aktuellen Filter gefunden.", "No objects match the current filter.")}</p>
        </div>
      ) : (
        <div className="recent-groups">
          {grouped.map((group) => (
            <section key={group.dayKey} className="recent-day-group">
              <div className="recent-day-heading">
                <span>{group.heading}</span>
                <span className="recent-day-count">{group.entries.length}</span>
              </div>
              <div className="recent-list">
                {group.entries.map(({ item, archived }) => {
                  const isFav = favoriteIds.has(item.id);
                  return (
                    <div key={item.id} className="recent-row" data-archived={archived}>
                      <button
                        type="button"
                        className="recent-row-main"
                        onClick={() => onSelectEntity(item.id)}
                      >
                        <span className="recent-row-icon">{item.icon}</span>
                        <span className="recent-row-body">
                          <span className="recent-row-title">
                            {item.title}
                            {archived && <span className="recent-archived-badge">{tx("Archiviert", "Archived")}</span>}
                          </span>
                          {item.types.length > 0 && (
                            <span className="recent-row-types">
                              {item.types.map((t) => (
                                <span key={t.id} className="recent-type-tag">
                                  {t.icon} {t.title}
                                </span>
                              ))}
                            </span>
                          )}
                        </span>
                        <span className="recent-row-meta">
                          {item.factCount > 0 && (
                            <span className="recent-fact-badge" title={tx("Protokollierte Facts", "Recorded facts")}>
                              {item.factCount} {tx("Facts", "facts")}
                            </span>
                          )}
                          <span className="recent-time" title={item.updatedAt}>
                            {formatUpdatedTime(item.updatedAt, locale)}
                          </span>
                        </span>
                      </button>
                      <button
                        type="button"
                        className="icon-btn favorite-btn recent-fav-btn"
                        data-active={isFav}
                        title={isFav ? tx("Aus Favoriten entfernen", "Remove from favorites") : tx("Zu Favoriten hinzufügen", "Add to favorites")}
                        aria-label={isFav ? tx("Aus Favoriten entfernen", "Remove from favorites") : tx("Zu Favoriten hinzufügen", "Add to favorites")}
                        onClick={() => onToggleFavorite(item.id)}
                      >
                        <Star size={14} fill={isFav ? "currentColor" : "none"} />
                      </button>
                    </div>
                  );
                })}
              </div>
            </section>
          ))}
        </div>
      )}
    </div>
  );
}
