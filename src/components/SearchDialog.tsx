import { useEffect, useMemo, useRef, useState } from "react";
import { Clock, FileText, Paperclip, Plus, Search, Star, X, Zap } from "lucide-react";
import { api } from "../api";
import { useI18n } from "../i18n";
import type { EntityListItem, EntityRefBadge, SearchHit } from "../types";
import { formatDateTime } from "../utils/format";
import { ModalDialog } from "./ModalDialog";
import { TypeFilterSelect } from "./TypeFilterSelect";

interface SearchDialogProps {
  open: boolean;
  types?: EntityRefBadge[];
  entities?: EntityListItem[];
  favoriteIds?: string[];
  recentEntityIds?: string[];
  onClose: () => void;
  onSelectEntity: (entityId: string) => void;
  onCreateObject?: (title: string, typeId?: string) => void;
}

type SearchTab = "entities" | "facts" | "attachments";

const QUICK_SEARCH_TYPES = 5;

export function SearchDialog({
  open,
  types = [],
  entities = [],
  favoriteIds = [],
  recentEntityIds = [],
  onClose,
  onSelectEntity,
  onCreateObject,
}: SearchDialogProps) {
  const { tx } = useI18n();
  const [query, setQuery] = useState("");
  const [selectedTypeId, setSelectedTypeId] = useState<string>("");
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [activeTab, setActiveTab] = useState<SearchTab>("entities");
  const [loading, setLoading] = useState(false);
  const [selectedIdx, setSelectedIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const typeCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const ent of entities) {
      for (const t of ent.types) {
        counts.set(t.id, (counts.get(t.id) ?? 0) + 1);
      }
    }
    return counts;
  }, [entities]);

  const entityTypesById = useMemo(() => {
    const map = new Map<string, EntityRefBadge[]>();
    for (const ent of entities) {
      map.set(ent.id, ent.types);
    }
    return map;
  }, [entities]);

  const entityById = useMemo(() => {
    const map = new Map<string, EntityListItem>();
    for (const ent of entities) map.set(ent.id, ent);
    return map;
  }, [entities]);

  const quickFavorites = useMemo(() => {
    return favoriteIds
      .map((id) => entityById.get(id))
      .filter((e): e is EntityListItem => Boolean(e))
      .filter((e) => !selectedTypeId || e.types.some((t) => t.id === selectedTypeId))
      .slice(0, 8);
  }, [favoriteIds, entityById, selectedTypeId]);

  const quickRecents = useMemo(() => {
    const favSet = new Set(quickFavorites.map((e) => e.id));
    const fromHistory = recentEntityIds
      .map((id) => entityById.get(id))
      .filter((e): e is EntityListItem => Boolean(e))
      .filter((e) => !favSet.has(e.id))
      .filter((e) => !selectedTypeId || e.types.some((t) => t.id === selectedTypeId));
    if (fromHistory.length >= 6) return fromHistory.slice(0, 8);
    const seen = new Set([...favSet, ...fromHistory.map((e) => e.id)]);
    const fallback = [...entities]
      .filter((e) => !seen.has(e.id))
      .filter((e) => !selectedTypeId || e.types.some((t) => t.id === selectedTypeId))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    const maxItems = selectedTypeId ? 12 : 8;
    return [...fromHistory, ...fallback].slice(0, maxItems);
  }, [recentEntityIds, entityById, entities, quickFavorites, selectedTypeId]);

  const rankedTypes = useMemo(() => {
    return [...types]
      .filter((t) => (typeCounts.get(t.id) ?? 0) > 0 || t.id === selectedTypeId)
      .sort((a, b) => {
        const diff = (typeCounts.get(b.id) ?? 0) - (typeCounts.get(a.id) ?? 0);
        if (diff !== 0) return diff;
        return a.title.localeCompare(b.title, "de");
      });
  }, [types, typeCounts, selectedTypeId]);

  const selectedType = useMemo(
    () => types.find((t) => t.id === selectedTypeId) ?? null,
    [types, selectedTypeId],
  );

  const quickTypes = useMemo(() => {
    const top = rankedTypes.slice(0, QUICK_SEARCH_TYPES);
    if (selectedType && !top.some((t) => t.id === selectedType.id)) {
      return [selectedType, ...top.slice(0, QUICK_SEARCH_TYPES - 1)];
    }
    return top;
  }, [rankedTypes, selectedType]);

  const sortedAllTypes = useMemo(
    () => [...types].sort((a, b) => a.title.localeCompare(b.title, "de")),
    [types],
  );

  // Inline `#type` shortcut inside the search input (e.g. `#verk` -> filter to Verkäufer)
  const hashTypeToken = useMemo(() => {
    const m = /^#([^\s]*)$/.exec(query.trim());
    return m ? m[1].toLowerCase() : null;
  }, [query]);

  const hashTypeMatches = useMemo(() => {
    if (hashTypeToken === null) return [];
    return sortedAllTypes
      .filter((t) => !hashTypeToken || t.title.toLowerCase().includes(hashTypeToken))
      .sort((a, b) => {
        if (hashTypeToken) {
          const ap = a.title.toLowerCase().startsWith(hashTypeToken) ? 0 : 1;
          const bp = b.title.toLowerCase().startsWith(hashTypeToken) ? 0 : 1;
          if (ap !== bp) return ap - bp;
        }
        return (typeCounts.get(b.id) ?? 0) - (typeCounts.get(a.id) ?? 0);
      })
      .slice(0, 8);
  }, [hashTypeToken, sortedAllTypes, typeCounts]);

  const applyHashType = (typeId: string) => {
    setSelectedTypeId(typeId);
    setQuery("");
    setSelectedIdx(0);
    inputRef.current?.focus();
  };

  const entityHits = useMemo(() => hits.filter((h) => h.kind === "entity"), [hits]);
  const factHits = useMemo(() => hits.filter((h) => h.kind === "fact"), [hits]);
  const attachmentHits = useMemo(() => hits.filter((h) => h.kind === "attachment"), [hits]);

  const hasExactEntityMatch = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return false;
    return entityHits.some((h) => h.entityTitle.trim().toLowerCase() === q);
  }, [entityHits, query]);

  const activeHits =
    activeTab === "entities"
      ? entityHits
      : activeTab === "facts"
        ? factHits
        : attachmentHits;

  useEffect(() => {
    if (!open) return;
    const focusSearch = () => {
      const inp = inputRef.current;
      if (!inp) return;
      inp.focus({ preventScroll: true });
      if (inp.value) inp.select();
    };
    focusSearch();
    const raf = requestAnimationFrame(focusSearch);
    const timer = window.setTimeout(focusSearch, 40);
    return () => {
      cancelAnimationFrame(raf);
      window.clearTimeout(timer);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    setSelectedIdx(0);
    const trimmed = query.trim();
    if (!trimmed || hashTypeToken !== null) {
      setHits([]);
      setActiveTab("entities");
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      setLoading(true);
      try {
        const res = await api.searchWorkspace(trimmed, 80, selectedTypeId || undefined);
        if (!cancelled) {
          setHits(res);
          const hasEntities = res.some((h) => h.kind === "entity");
          const hasFacts = res.some((h) => h.kind === "fact");
          const hasAttachments = res.some((h) => h.kind === "attachment");
          if (hasEntities) {
            setActiveTab("entities");
          } else if (hasFacts) {
            setActiveTab("facts");
          } else if (hasAttachments) {
            setActiveTab("attachments");
          } else {
            setActiveTab("entities");
          }
          setSelectedIdx(0);
        }
      } catch {
        if (!cancelled) setHits([]);
      } finally {
        if (!cancelled) setLoading(false);
      }
    }, 140);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [open, query, selectedTypeId, hashTypeToken]);

  useEffect(() => {
    setSelectedIdx(0);
  }, [activeTab]);

  const pickHit = (hit: SearchHit) => {
    onSelectEntity(hit.entityId);
    onClose();
  };

  const triggerCreateFromSearch = () => {
    const trimmed = query.trim();
    if (!trimmed || !onCreateObject) return;
    const typeId = selectedTypeId || undefined;
    onClose();
    onCreateObject(trimmed, typeId);
  };

  const switchTab = (tab: SearchTab) => {
    setActiveTab(tab);
    setSelectedIdx(0);
    inputRef.current?.focus();
  };

  const selectType = (typeId: string) => {
    setSelectedTypeId((prev) => (prev === typeId ? "" : typeId));
    setSelectedIdx(0);
    inputRef.current?.focus();
  };

  return (
    <ModalDialog open={open} onClose={onClose} title={tx("Workspace durchsuchen", "Search workspace")}>
      <div className="dialog-body">
        <div className="search-input-wrap">
          <Search size={16} className="search-input-icon" />
          <input
            ref={inputRef}
            className="input search-input"
            value={query}
            spellCheck={false}
            data-autofocus=""
            onChange={(e) => setQuery(e.target.value)}
            placeholder={
              selectedType
                ? tx(`In „${selectedType.title}“ suchen…`, `Search in "${selectedType.title}"…`)
                : tx("Objekt, Notiz, Fact suchen oder #Typ tippen…", "Search objects, notes, facts, or type #type…")
            }
            autoFocus
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                if (query) {
                  e.preventDefault();
                  e.stopPropagation();
                  setQuery("");
                  return;
                }
                if (selectedTypeId) {
                  e.preventDefault();
                  e.stopPropagation();
                  setSelectedTypeId("");
                  return;
                }
                return;
              }
              if (hashTypeToken !== null && hashTypeMatches.length > 0 && (e.key === "Enter" || e.key === "Tab")) {
                e.preventDefault();
                applyHashType(hashTypeMatches[0].id);
                return;
              }
              if (e.altKey && e.key === "1") {
                e.preventDefault();
                switchTab("entities");
              } else if (e.altKey && e.key === "2") {
                e.preventDefault();
                switchTab("facts");
              } else if (e.altKey && e.key === "3") {
                e.preventDefault();
                switchTab("attachments");
              } else if (e.key === "ArrowDown") {
                e.preventDefault();
                setSelectedIdx((i) => Math.min(i + 1, Math.max(0, activeHits.length - 1)));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setSelectedIdx((i) => Math.max(0, i - 1));
              } else if (e.key === "Enter" && activeHits[selectedIdx]) {
                e.preventDefault();
                pickHit(activeHits[selectedIdx]);
              } else if (
                e.key === "Enter" &&
                !loading &&
                hits.length === 0 &&
                query.trim() &&
                onCreateObject
              ) {
                e.preventDefault();
                triggerCreateFromSearch();
              }
            }}
          />
          {query && (
            <button
              type="button"
              className="search-clear-btn"
              aria-label={tx("Suchfeld leeren", "Clear search")}
              onClick={() => {
                setQuery("");
                inputRef.current?.focus();
              }}
            >
              <X size={14} />
            </button>
          )}
        </div>

        {hashTypeToken !== null && (
          <div className="search-hash-type-bar" role="listbox" aria-label={tx("Typ-Schnellauswahl", "Quick type selection")}>
            <span className="search-hash-type-hint">
              {tx("Typ wählen (↵ / Tab):", "Choose type (↵ / Tab):")}
            </span>
            {hashTypeMatches.length === 0 ? (
              <span className="search-hash-type-empty">
                {tx("Kein passender Typ", "No matching type")}
              </span>
            ) : (
              hashTypeMatches.map((t, idx) => (
                <button
                  key={t.id}
                  type="button"
                  role="option"
                  aria-selected={idx === 0}
                  className={idx === 0 ? "pill pill-active" : "pill pill-toggle"}
                  onClick={() => applyHashType(t.id)}
                >
                  <span>{t.icon}</span>
                  <span>{t.title}</span>
                  <span className="pill-type-count">{typeCounts.get(t.id) ?? 0}</span>
                </button>
              ))
            )}
          </div>
        )}

        {rankedTypes.length > 0 && (
          <div className="search-type-bar" role="group" aria-label={tx("Nach Typ filtern", "Filter by type")}>
            <div className="search-type-strip">
              <button
                type="button"
                className={selectedTypeId === "" ? "pill pill-active" : "pill pill-toggle"}
                onClick={() => {
                  setSelectedTypeId("");
                  inputRef.current?.focus();
                }}
              >
                {tx("Alle", "All")}
              </button>
              {quickTypes.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  className={selectedTypeId === t.id ? "pill pill-active" : "pill pill-toggle"}
                  onClick={() => selectType(t.id)}
                  title={tx(
                    `Suche auf Typ „${t.title}“ beschränken (${typeCounts.get(t.id) ?? 0})`,
                    `Restrict search to type "${t.title}" (${typeCounts.get(t.id) ?? 0})`,
                  )}
                >
                  <span>{t.icon}</span>
                  <span>{t.title}</span>
                </button>
              ))}
            </div>

            {sortedAllTypes.length > QUICK_SEARCH_TYPES && (
              <TypeFilterSelect
                types={sortedAllTypes}
                value={selectedTypeId}
                onChange={(nextId) => {
                  setSelectedTypeId(nextId);
                  setSelectedIdx(0);
                }}
                onSelectDone={() => inputRef.current?.focus()}
                allowAll
                allLabel={tx(`Alle Typen (${sortedAllTypes.length})…`, `All types (${sortedAllTypes.length})…`)}
                counts={typeCounts}
                compact
                className="search-type-select"
                ariaLabel={tx("Alle Typen als Suchfilter", "All types search filter")}
              />
            )}
          </div>
        )}

        {query.trim() && !loading && hits.length > 0 && (
          <div className="search-tabs" role="tablist" aria-label={tx("Suchergebnis-Kategorien", "Search result categories")}>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "entities"}
              className="search-tab"
              data-active={activeTab === "entities"}
              onClick={() => switchTab("entities")}
            >
              <FileText size={13} />
              <span>{tx("Objekte", "Objects")}</span>
              <span className="entity-tab-count">{entityHits.length}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "facts"}
              className="search-tab"
              data-active={activeTab === "facts"}
              onClick={() => switchTab("facts")}
            >
              <Zap size={13} />
              <span>Facts</span>
              <span className="entity-tab-count">{factHits.length}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "attachments"}
              className="search-tab"
              data-active={activeTab === "attachments"}
              onClick={() => switchTab("attachments")}
            >
              <Paperclip size={13} />
              <span>{tx("Anhänge", "Files")}</span>
              <span className="entity-tab-count">{attachmentHits.length}</span>
            </button>
          </div>
        )}

        {!query.trim() || hashTypeToken !== null ? (
          quickFavorites.length > 0 || quickRecents.length > 0 ? (
            <div className="search-quick-wrap">
              {quickFavorites.length > 0 && (
                <div className="search-quick-section">
                  <div className="search-quick-heading">
                    <Star size={12} />
                    <span>{tx("Favoriten", "Favorites")}</span>
                  </div>
                  <div className="search-quick-grid">
                    {quickFavorites.map((ent) => (
                      <button
                        key={ent.id}
                        type="button"
                        className="search-quick-item"
                        onClick={() => {
                          onSelectEntity(ent.id);
                          onClose();
                        }}
                      >
                        <span>{ent.icon}</span>
                        <span className="search-quick-title">{ent.title}</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {quickRecents.length > 0 && (
                <div className="search-quick-section">
                  <div className="search-quick-heading">
                    <Clock size={12} />
                    <span>
                      {selectedType
                        ? `${selectedType.icon} ${selectedType.title} (${typeCounts.get(selectedType.id) ?? quickRecents.length})`
                        : tx("Zuletzt geöffnet / geändert", "Recent")}
                    </span>
                  </div>
                  <div className="search-quick-grid">
                    {quickRecents.map((ent) => (
                      <button
                        key={ent.id}
                        type="button"
                        className="search-quick-item"
                        onClick={() => {
                          onSelectEntity(ent.id);
                          onClose();
                        }}
                      >
                        <span>{ent.icon}</span>
                        <span className="search-quick-title">{ent.title}</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div className="empty-state">
              {selectedType ? (
                <>
                  {tx("Filter aktiv:", "Filter active:")} <strong>{selectedType.icon} {selectedType.title}</strong> —{" "}
                  {tx(
                    "tippe ein Suchwort ein, um nur Objekte, Facts und Anhänge dieses Typs zu durchsuchen.",
                    "type a search term to search only objects, facts, and files of this type.",
                  )}
                </>
              ) : (
                <>
                  {tx("Tippe ein oder mehrere Suchwörter ein (z. B.", "Type one or more search terms (e.g.")}{" "}
                  <code>Luna</code>, <code>{tx("Projekt", "Project")}</code>{" "}
                  {tx(
                    "oder einen Dateinamen) und schränke oben bei Bedarf auf einen Typ ein.",
                    "or a filename) and optionally filter by type above.",
                  )}
                </>
              )}
            </div>
          )
        ) : loading ? (
          <div className="empty-state">{tx("Suche…", "Searching…")}</div>
        ) : hits.length === 0 ? (
          <div className="empty-state search-empty-state">
            <div>
              {tx(`Keine Treffer für „${query.trim()}“`, `No results for "${query.trim()}"`)}
              {selectedType
                ? tx(` im Typ „${selectedType.title}“`, ` in type "${selectedType.title}"`)
                : ""}
              .
              {selectedType && (
                <>
                  {" "}
                  <button
                    type="button"
                    className="new-ent-inline-link"
                    onClick={() => {
                      setSelectedTypeId("");
                      inputRef.current?.focus();
                    }}
                  >
                    {tx("Typ-Filter entfernen", "Clear type filter")}
                  </button>
                </>
              )}
            </div>
            {onCreateObject && (
              <div className="search-empty-actions">
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={triggerCreateFromSearch}
                >
                  <Plus size={14} />
                  <span>
                    {selectedType
                      ? tx(
                          `„${query.trim()}“ als ${selectedType.icon} ${selectedType.title} anlegen`,
                          `Create "${query.trim()}" as ${selectedType.icon} ${selectedType.title}`,
                        )
                      : tx(
                          `„${query.trim()}“ als neues Objekt anlegen`,
                          `Create "${query.trim()}" as new object`,
                        )}
                  </span>
                </button>
              </div>
            )}
          </div>
        ) : activeHits.length === 0 ? (
          <div className="empty-state">
            {tx("Keine Treffer im Tab", "No results in tab")}{" "}
            <strong>
              {activeTab === "entities"
                ? tx("Objekte", "Objects")
                : activeTab === "facts"
                  ? "Facts"
                  : tx("Anhänge", "Files")}
            </strong>
            .
          </div>
        ) : (
          <div className="search-results" role="tabpanel">
            {activeHits.map((hit, idx) => {
              const hitTypes = entityTypesById.get(hit.entityId) ?? [];
              return (
                <button
                  key={`${hit.kind}-${hit.entityId}-${hit.factId ?? idx}`}
                  type="button"
                  className="search-hit"
                  data-selected={idx === selectedIdx}
                  onMouseEnter={() => setSelectedIdx(idx)}
                  onClick={() => pickHit(hit)}
                >
                  <span className="search-hit-icon">{hit.entityIcon}</span>
                  <div className="search-hit-body">
                    <div className="search-hit-title">
                      <span>{hit.entityTitle}</span>
                      {hit.predicateTitle && (
                        <span className="mode-badge">
                          {hit.predicateIcon ?? ""} {hit.predicateTitle}
                        </span>
                      )}
                      {!selectedTypeId &&
                        hit.kind === "entity" &&
                        hitTypes.slice(0, 2).map((t) => (
                          <span key={t.id} className="search-hit-type-badge">
                            {t.icon} {t.title}
                          </span>
                        ))}
                    </div>
                    <div className="search-hit-snippet">{hit.snippet}</div>
                  </div>
                  <span className="timeline-meta">{formatDateTime(hit.timestamp)}</span>
                </button>
              );
            })}
          </div>
        )}

        <div className="search-dialog-footer">
          <span>
            <kbd>↑</kbd>/<kbd>↓</kbd> {tx("Auswählen", "Select")} · <kbd>↵</kbd>{" "}
            {hits.length === 0 && !loading && query.trim() && onCreateObject
              ? tx("Anlegen", "Create")
              : tx("Öffnen", "Open")}{" "}
            · <kbd>Alt+1–3</kbd> Tab · <kbd>Esc</kbd> {tx("Schließen", "Close")}
          </span>
          {onCreateObject && query.trim() && !loading && hits.length > 0 && !hasExactEntityMatch && (
            <button
              type="button"
              className="btn btn-sm search-footer-create-btn"
              onClick={triggerCreateFromSearch}
            >
              <Plus size={13} />
              <span>
                {selectedType
                  ? tx(
                      `„${query.trim()}“ als ${selectedType.icon} ${selectedType.title} anlegen`,
                      `Create "${query.trim()}" as ${selectedType.icon} ${selectedType.title}`,
                    )
                  : tx(`„${query.trim()}“ anlegen`, `Create "${query.trim()}"`)}
              </span>
            </button>
          )}
        </div>
      </div>
    </ModalDialog>
  );
}
