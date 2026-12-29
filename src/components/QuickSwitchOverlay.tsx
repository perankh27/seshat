import { useEffect, type ReactNode } from "react";
import {
  ArrowLeftRight,
  CalendarClock,
  CalendarDays,
  Clock,
  SlidersHorizontal,
  Tags,
  X,
} from "lucide-react";
import { useI18n } from "../i18n";
import type { EntityListItem, EntityRefBadge } from "../types";
import type { VisitHistoryEntry } from "./HistoryDialog";
import type { ActiveNav } from "./Sidebar";
import { getTabId, type WorkspaceTab } from "./TabBar";

export interface ResolvedMruItem {
  id: string;
  nav: ActiveNav;
  title: string;
  subtitle: string;
  icon: ReactNode;
  isCurrent: boolean;
}

export function resolveMruItems(opts: {
  recentVisits: VisitHistoryEntry[];
  openTabs: WorkspaceTab[];
  currentNav: ActiveNav;
  entities: EntityListItem[];
  archivedEntities: EntityListItem[];
  types: EntityRefBadge[];
  archivedTypes: EntityRefBadge[];
  tx: (de: string, en: string) => string;
  limit?: number;
}): ResolvedMruItem[] {
  const {
    recentVisits,
    openTabs,
    currentNav,
    entities,
    archivedEntities,
    types,
    archivedTypes,
    tx,
    limit = 5,
  } = opts;
  const currentId = getTabId(currentNav);

  // Merge recentVisits (MRU order) with any open tabs as fallback, keeping current first
  const orderedNavs: { id: string; nav: ActiveNav }[] = [];
  const seen = new Set<string>();
  const push = (nav: ActiveNav) => {
    const id = getTabId(nav);
    if (seen.has(id)) return;
    seen.add(id);
    orderedNavs.push({ id, nav });
  };

  push(currentNav);
  for (const v of recentVisits) {
    push(v.nav);
    if (orderedNavs.length >= limit) break;
  }
  if (orderedNavs.length < limit) {
    for (let i = openTabs.length - 1; i >= 0; i -= 1) {
      push(openTabs[i].nav);
      if (orderedNavs.length >= limit) break;
    }
  }

  const out: ResolvedMruItem[] = [];
  for (const { id, nav } of orderedNavs.slice(0, limit)) {
    const isCurrent = id === currentId;
    if (nav.view === "journal") {
      out.push({
        id,
        nav,
        title: tx("Journal (fortlaufend)", "Journal (stream)"),
        subtitle: tx("Ansicht", "View"),
        icon: <CalendarDays size={16} />,
        isCurrent,
      });
    } else if (nav.view === "entity") {
      const ent =
        entities.find((e) => e.id === nav.entityId) ??
        archivedEntities.find((e) => e.id === nav.entityId);
      if (!ent) continue;
      out.push({
        id,
        nav,
        title: ent.title,
        subtitle:
          ent.types.length > 0
            ? ent.types.map((t) => t.title).join(", ")
            : tx("Objekt", "Object"),
        icon: <span className="mru-item-emoji">{ent.icon}</span>,
        isCurrent,
      });
    } else if (nav.view === "recent") {
      out.push({
        id,
        nav,
        title: tx("Zuletzt geändert", "Recently modified"),
        subtitle: tx("Ansicht", "View"),
        icon: <Clock size={16} />,
        isCurrent,
      });
    } else if (nav.view === "timeline") {
      out.push({
        id,
        nav,
        title: tx("Tagesprotokoll", "Daily log"),
        subtitle: tx("Ansicht", "View"),
        icon: <CalendarClock size={16} />,
        isCurrent,
      });
    } else if (nav.view === "types") {
      if (nav.typeId) {
        const foundType =
          types.find((t) => t.id === nav.typeId) ??
          archivedTypes.find((t) => t.id === nav.typeId);
        if (foundType) {
          out.push({
            id,
            nav,
            title: foundType.title,
            subtitle: tx("Typ-Objektliste", "Type object list"),
            icon: <span className="mru-item-emoji">{foundType.icon}</span>,
            isCurrent,
          });
          continue;
        }
      }
      out.push({
        id,
        nav,
        title: tx("Typen / Traits", "Types / Traits"),
        subtitle: tx("Ansicht", "View"),
        icon: <Tags size={16} />,
        isCurrent,
      });
    } else {
      out.push({
        id,
        nav,
        title: tx("Eigenschaften", "Properties"),
        subtitle: tx("Ansicht", "View"),
        icon: <SlidersHorizontal size={16} />,
        isCurrent,
      });
    }
  }
  return out;
}

interface QuickSwitchOverlayProps {
  open: boolean;
  items: ResolvedMruItem[];
  selectedIndex: number;
  onChangeIndex: (idx: number) => void;
  onSelect: (nav: ActiveNav) => void;
  onClose: () => void;
}

export function QuickSwitchOverlay({
  open,
  items,
  selectedIndex,
  onChangeIndex,
  onSelect,
  onClose,
}: QuickSwitchOverlayProps) {
  const { tx } = useI18n();

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
        return;
      }
      if (items.length === 0) return;
      if (e.key === "ArrowDown") {
        e.preventDefault();
        onChangeIndex((selectedIndex + 1) % items.length);
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        onChangeIndex((selectedIndex - 1 + items.length) % items.length);
      } else if (e.key === "Enter") {
        e.preventDefault();
        const chosen = items[Math.min(selectedIndex, items.length - 1)];
        if (chosen) onSelect(chosen.nav);
      } else if (/^[1-5]$/.test(e.key) && !e.ctrlKey && !e.metaKey) {
        const idx = Number(e.key) - 1;
        if (idx >= 0 && idx < items.length) {
          e.preventDefault();
          onSelect(items[idx].nav);
        }
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [open, items, selectedIndex, onChangeIndex, onSelect, onClose]);

  if (!open) return null;

  return (
    <div
      className="mru-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={tx("Schnellwechsel (letzte Seiten)", "Quick switch (recent pages)")}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="mru-card">
        <div className="mru-header">
          <span className="mru-title">
            <ArrowLeftRight size={15} />
            <span>{tx("Letzte Seiten", "Recent pages")}</span>
          </span>
          <button
            type="button"
            className="icon-btn"
            onClick={onClose}
            aria-label={tx("Schließen", "Close")}
          >
            <X size={15} />
          </button>
        </div>

        <div className="mru-list" role="listbox">
          {items.length === 0 ? (
            <div className="mru-empty">
              {tx("Noch keine weiteren Seiten besucht.", "No other pages visited yet.")}
            </div>
          ) : (
            items.map((item, idx) => {
              const active = idx === Math.min(selectedIndex, items.length - 1);
              return (
                <button
                  key={item.id}
                  type="button"
                  role="option"
                  aria-selected={active}
                  data-selected={active ? "true" : undefined}
                  data-current={item.isCurrent ? "true" : undefined}
                  className="mru-item"
                  onMouseEnter={() => onChangeIndex(idx)}
                  onClick={() => onSelect(item.nav)}
                >
                  <span className="mru-kbd">{idx + 1}</span>
                  <span className="mru-icon">{item.icon}</span>
                  <span className="mru-body">
                    <span className="mru-item-title">{item.title}</span>
                    <span className="mru-item-sub">{item.subtitle}</span>
                  </span>
                  {item.isCurrent ? (
                    <span className="mru-badge">{tx("Aktuell", "Current")}</span>
                  ) : idx === 1 ? (
                    <span className="mru-badge mru-badge-prev">{tx("Vorherige", "Previous")}</span>
                  ) : null}
                </button>
              );
            })
          )}
        </div>

        <div className="mru-footer">
          <span>
            <kbd>Alt+Q</kbd> {tx("durchschalten · loslassen zum Wechseln ·", "cycle · release Alt to switch ·")}{" "}
            <kbd>1–5</kbd> {tx("Direktwahl", "Direct pick")}
          </span>
        </div>
      </div>
    </div>
  );
}
