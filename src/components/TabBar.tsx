import { useEffect, useRef } from "react";
import {
  ArrowLeft,
  ArrowLeftRight,
  ArrowRight,
  CalendarClock,
  CalendarDays,
  Clock,
  Columns2,
  History,
  Plus,
  SlidersHorizontal,
  Tags,
  X,
} from "lucide-react";
import { useI18n } from "../i18n";
import type { EntityListItem, EntityRefBadge } from "../types";
import type { ActiveNav } from "./Sidebar";

export interface WorkspaceTab {
  id: string;
  nav: ActiveNav;
}

export function getTabId(nav: ActiveNav): string {
  switch (nav.view) {
    case "journal":
      return "journal";
    case "entity":
      return `entity:${nav.entityId}`;
    case "recent":
      return "recent";
    case "timeline":
      return "timeline";
    case "types":
      return nav.typeId ? `type:${nav.typeId}` : "types";
    case "predicates":
      return "predicates";
  }
}

interface TabBarProps {
  tabs: WorkspaceTab[];
  activeTabId: string;
  entities: EntityListItem[];
  archivedEntities: EntityListItem[];
  types?: EntityRefBadge[];
  archivedTypes?: EntityRefBadge[];
  canGoBack: boolean;
  canGoForward: boolean;
  previousPageLabel?: string | null;
  onGoBack: () => void;
  onGoForward: () => void;
  onQuickSwitchPrevious?: () => void;
  onOpenQuickSwitch?: () => void;
  onOpenHistory: () => void;
  onSelectTab: (tab: WorkspaceTab) => void;
  onCloseTab: (tabId: string) => void;
  onCloseOtherTabs: (keepTabId: string) => void;
  onNewTab: () => void;
  splitActive?: boolean;
  onToggleSplit?: () => void;
  onOpenTabInSplit?: (tab: WorkspaceTab) => void;
}

export function TabBar({
  tabs,
  activeTabId,
  entities,
  archivedEntities,
  types = [],
  archivedTypes = [],
  canGoBack,
  canGoForward,
  previousPageLabel = null,
  onGoBack,
  onGoForward,
  onQuickSwitchPrevious,
  onOpenQuickSwitch,
  onOpenHistory,
  onSelectTab,
  onCloseTab,
  onCloseOtherTabs,
  onNewTab,
  splitActive = false,
  onToggleSplit,
  onOpenTabInSplit,
}: TabBarProps) {
  const { tx } = useI18n();
  const activeElRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    activeElRef.current?.scrollIntoView({
      behavior: "smooth",
      inline: "nearest",
      block: "nearest",
    });
  }, [activeTabId]);

  if (tabs.length === 0) return null;

  const resolveTabVisual = (tab: WorkspaceTab): { icon: React.ReactNode; label: string } => {
    const { nav } = tab;
    if (nav.view === "journal") {
      return {
        icon: <CalendarDays size={13} />,
        label: tx("Fließ-Journal", "Journal stream"),
      };
    }
    if (nav.view === "entity") {
      const entityId = nav.entityId;
      const ent =
        entities.find((e) => e.id === entityId) ??
        archivedEntities.find((e) => e.id === entityId);
      return {
        icon: <span className="workspace-tab-emoji">{ent?.icon ?? "📄"}</span>,
        label: ent?.title ?? tx("Objekt", "Object"),
      };
    }
    if (nav.view === "recent") {
      return {
        icon: <Clock size={13} />,
        label: tx("Zuletzt geändert", "Recently modified"),
      };
    }
    if (nav.view === "timeline") {
      return {
        icon: <CalendarClock size={13} />,
        label: tx("Tagesprotokoll", "Daily log"),
      };
    }
    if (tab.nav.view === "types") {
      if (tab.nav.typeId) {
        const typeId = tab.nav.typeId;
        const foundType =
          types.find((t) => t.id === typeId) ??
          archivedTypes.find((t) => t.id === typeId);
        if (foundType) {
          return {
            icon: <span className="workspace-tab-emoji">{foundType.icon}</span>,
            label: foundType.title,
          };
        }
      }
      return {
        icon: <Tags size={13} />,
        label: tx("Typen", "Types"),
      };
    }
    return {
      icon: <SlidersHorizontal size={13} />,
      label: tx("Eigenschaften", "Properties"),
    };
  };

  return (
    <div className="workspace-tabbar" role="tablist" aria-label={tx("Geöffnete Seiten", "Open pages")}>
      <div className="workspace-nav-controls">
        <button
          type="button"
          className="icon-btn"
          disabled={!canGoBack}
          onClick={onGoBack}
          title={tx("Zurück (Alt+←)", "Back (Alt+←)")}
          aria-label={tx("Zurück", "Back")}
        >
          <ArrowLeft size={15} />
        </button>
        <button
          type="button"
          className="icon-btn"
          disabled={!canGoForward}
          onClick={onGoForward}
          title={tx("Vor (Alt+→)", "Forward (Alt+→)")}
          aria-label={tx("Vor", "Forward")}
        >
          <ArrowRight size={15} />
        </button>
        {onQuickSwitchPrevious && (
          <button
            type="button"
            className="icon-btn"
            disabled={!previousPageLabel}
            onClick={onQuickSwitchPrevious}
            onContextMenu={(e) => {
              if (onOpenQuickSwitch) {
                e.preventDefault();
                onOpenQuickSwitch();
              }
            }}
            title={
              previousPageLabel
                ? tx(
                    `Sofort wechseln zu: ${previousPageLabel} (Alt+Q · Rechtsklick für letzte 5 Seiten)`,
                    `Quick switch to: ${previousPageLabel} (Alt+Q · Right-click for last 5 pages)`,
                  )
                : tx("Schnellwechsel letzte Seiten (Alt+Q)", "Quick switch recent pages (Alt+Q)")
            }
            aria-label={tx("Zur vorherigen Seite wechseln", "Switch to previous page")}
          >
            <ArrowLeftRight size={15} />
          </button>
        )}
        <button
          type="button"
          className="icon-btn"
          onClick={onOpenHistory}
          title={tx("Verlauf (zuletzt besuchte Seiten)", "History (recently visited pages)")}
          aria-label={tx("Verlauf anzeigen", "Show history")}
        >
          <History size={15} />
        </button>
      </div>
      <span className="workspace-tabbar-sep" aria-hidden="true" />
      <div className="workspace-tabbar-scroll">
        {tabs.map((tab, idx) => {
          const active = tab.id === activeTabId;
          const { icon, label } = resolveTabVisual(tab);
          return (
            <div
              key={tab.id}
              ref={active ? activeElRef : null}
              className="workspace-tab"
              data-active={active}
              data-tab-idx={idx}
              role="tab"
              aria-selected={active}
              tabIndex={active ? 0 : -1}
              title={
                onOpenTabInSplit
                  ? tx(`${label} (Alt+Klick für Split-View rechts)`, `${label} (Alt+Click to open in right split pane)`)
                  : label
              }
              onClick={(e) => {
                if (e.altKey && onOpenTabInSplit) {
                  e.preventDefault();
                  onOpenTabInSplit(tab);
                  return;
                }
                onSelectTab(tab);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  onSelectTab(tab);
                  return;
                }
                if (
                  e.key === "ArrowRight" ||
                  e.key === "ArrowLeft" ||
                  e.key === "Home" ||
                  e.key === "End"
                ) {
                  e.preventDefault();
                  const nextIdx =
                    e.key === "ArrowRight"
                      ? (idx + 1) % tabs.length
                      : e.key === "ArrowLeft"
                        ? (idx - 1 + tabs.length) % tabs.length
                        : e.key === "Home"
                          ? 0
                          : tabs.length - 1;
                  const nextTab = tabs[nextIdx];
                  if (nextTab) {
                    onSelectTab(nextTab);
                    const targetEl = e.currentTarget.parentElement?.querySelector<HTMLElement>(
                      `[data-tab-idx="${nextIdx}"]`,
                    );
                    targetEl?.focus();
                  }
                } else if ((e.key === "Delete" || e.key === "Backspace") && tabs.length > 1) {
                  e.preventDefault();
                  onCloseTab(tab.id);
                }
              }}
              onAuxClick={(e) => {
                if (e.button === 1 && tabs.length > 1) {
                  e.preventDefault();
                  onCloseTab(tab.id);
                }
              }}
            >
              {icon}
              <span className="workspace-tab-label">{label}</span>
              {tabs.length > 1 && (
                <button
                  type="button"
                  className="workspace-tab-close"
                  aria-label={tx(`Tab „${label}“ schließen`, `Close tab "${label}"`)}
                  title={tx("Tab schließen", "Close tab")}
                  onClick={(e) => {
                    e.stopPropagation();
                    onCloseTab(tab.id);
                  }}
                >
                  <X size={12} />
                </button>
              )}
            </div>
          );
        })}
      </div>

      <div className="workspace-tabbar-actions">
        {onToggleSplit && (
          <button
            type="button"
            className="icon-btn workspace-split-toggle"
            data-active={splitActive ? "true" : "false"}
            onClick={onToggleSplit}
            title={
              splitActive
                ? tx("Geteilte Ansicht (Split-View) schließen", "Close Split-View")
                : tx("Geteilte Ansicht (Split-View) öffnen", "Open Split-View (two panes side by side)")
            }
            aria-label={tx("Geteilte Ansicht umschalten", "Toggle Split-View")}
            aria-pressed={splitActive}
          >
            <Columns2 size={15} />
          </button>
        )}
        <button
          type="button"
          className="icon-btn"
          onClick={onNewTab}
          title={tx("Weitere Seite im Tab öffnen (Suche)", "Open another page in tab (Search)")}
          aria-label={tx("Weitere Seite öffnen", "Open another page")}
        >
          <Plus size={15} />
        </button>
        {tabs.length >= 3 && (
          <button
            type="button"
            className="workspace-tab-clean"
            onClick={() => onCloseOtherTabs(activeTabId)}
            title={tx("Alle anderen Tabs schließen", "Close all other tabs")}
          >
            {tx("Andere ×", "Others ×")}
          </button>
        )}
      </div>
    </div>
  );
}
