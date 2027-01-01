import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import { useI18n } from "../i18n";

export interface JournalTabItem {
  key: string;
  label: string;
  icon: ReactNode;
  badge?: ReactNode;
  title?: string;
  hasOpen?: boolean;
}

interface JournalInlineTabsProps {
  tabs: JournalTabItem[];
  activeTab: string;
  onSelectTab: (key: string) => void;
  onKeyDown?: (e: React.KeyboardEvent<HTMLDivElement>) => void;
  tabRefs: React.MutableRefObject<Record<string, HTMLButtonElement | null>>;
}

const MOBILE_SWIPE_BREAKPOINT = 720;

export function JournalInlineTabs({
  tabs,
  activeTab,
  onSelectTab,
  onKeyDown,
  tabRefs,
}: JournalInlineTabsProps) {
  const { tx } = useI18n();
  const shellRef = useRef<HTMLDivElement | null>(null);
  const measureRowRef = useRef<HTMLDivElement | null>(null);
  const measureMoreDefaultRef = useRef<HTMLButtonElement | null>(null);
  const measureMoreActiveRef = useRef<HTMLButtonElement | null>(null);
  const menuWrapRef = useRef<HTMLDivElement | null>(null);

  const [isMobileViewport, setIsMobileViewport] = useState(() =>
    typeof window !== "undefined" ? window.innerWidth <= MOBILE_SWIPE_BREAKPOINT : false,
  );
  const [visibleCount, setVisibleCount] = useState<number>(tabs.length);
  const [menuOpen, setMenuOpen] = useState(false);

  // Track mobile viewport so phones keep native horizontal swipe scrolling
  useEffect(() => {
    const mql = window.matchMedia(`(max-width: ${MOBILE_SWIPE_BREAKPOINT}px)`);
    const update = () => setIsMobileViewport(mql.matches);
    update();
    mql.addEventListener("change", update);
    return () => mql.removeEventListener("change", update);
  }, []);

  // Close overflow menu on outside click or Escape
  useEffect(() => {
    if (!menuOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (menuWrapRef.current && !menuWrapRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMenuOpen(false);
    };
    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onEsc);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onEsc);
    };
  }, [menuOpen]);

  const activeTabItem = tabs.find((t) => t.key === activeTab) ?? null;

  // Measure available width vs natural tab widths from hidden mirror rail (zero flicker)
  useLayoutEffect(() => {
    if (isMobileViewport) {
      setVisibleCount(tabs.length);
      return;
    }

    const compute = () => {
      const shell = shellRef.current;
      const measureRow = measureRowRef.current;
      if (!shell || !measureRow) return;

      const style = window.getComputedStyle(shell);
      const padX =
        (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.paddingRight) || 0);
      const shellWidth = Math.floor(shell.clientWidth - padX);
      if (shellWidth <= 0) return;

      const children = Array.from(measureRow.children) as HTMLElement[];
      if (children.length !== tabs.length) {
        setVisibleCount(tabs.length);
        return;
      }

      const gapPx = 2;
      const widths = children.map((el) => Math.ceil(el.getBoundingClientRect().width));
      const totalWidth =
        widths.reduce((acc, w) => acc + w, 0) + Math.max(0, widths.length - 1) * gapPx;

      if (totalWidth <= shellWidth) {
        setVisibleCount(tabs.length);
        return;
      }

      // Compute how many tabs fit alongside the "Mehr ▾" button
      const defaultMoreW = Math.ceil(
        measureMoreDefaultRef.current?.getBoundingClientRect().width ?? 86,
      );
      const activeMoreW = Math.ceil(
        measureMoreActiveRef.current?.getBoundingClientRect().width ?? defaultMoreW,
      );

      // First pass assuming default "+N ▾" button width
      const fitWithReserve = (reserveW: number): number => {
        const budget = Math.max(0, shellWidth - reserveW - gapPx - 2);
        let used = 0;
        let count = 0;
        for (let i = 0; i < widths.length; i++) {
          const next = used + (i > 0 ? gapPx : 0) + widths[i];
          if (next <= budget || count === 0) {
            used = next;
            count += 1;
          } else {
            break;
          }
        }
        return count;
      };

      let count = fitWithReserve(defaultMoreW);
      const activeIdx = tabs.findIndex((t) => t.key === activeTab);
      // If the currently active tab ends up inside the overflow menu, reserve room for its label in the button
      if (activeIdx >= count && activeMoreW > defaultMoreW) {
        count = fitWithReserve(activeMoreW);
      }

      setVisibleCount(Math.max(1, Math.min(count, tabs.length)));
    };

    compute();

    const ro = new ResizeObserver(() => compute());
    if (shellRef.current) ro.observe(shellRef.current);
    return () => ro.disconnect();
  }, [tabs, activeTab, isMobileViewport]);

  const effectiveVisibleCount = isMobileViewport ? tabs.length : Math.min(visibleCount, tabs.length);
  const visibleTabs = tabs.slice(0, effectiveVisibleCount);
  const overflowTabs = tabs.slice(effectiveVisibleCount);
  const activeOverflowTab = overflowTabs.find((t) => t.key === activeTab) ?? null;

  // Close menu if no overflow remains after widening window
  useEffect(() => {
    if (overflowTabs.length === 0 && menuOpen) {
      setMenuOpen(false);
    }
  }, [overflowTabs.length, menuOpen]);

  return (
    <div
      ref={shellRef}
      className={
        isMobileViewport
          ? "entity-tabs journal-inline-tabs journal-inline-tabs-mobile"
          : "journal-inline-tabs-shell"
      }
      role="tablist"
      aria-label={tx("Objekt-Bereiche", "Object sections")}
      onKeyDown={onKeyDown}
    >
      {/* Hidden mirror rail for accurate width measurement without layout flicker */}
      {!isMobileViewport && (
        <div className="journal-tabs-measure-rail" aria-hidden="true">
          <div ref={measureRowRef} className="journal-tabs-measure-row">
            {tabs.map((tab) => (
              <button key={tab.key} type="button" tabIndex={-1} className="entity-tab">
                {tab.icon}
                <span>{tab.label}</span>
                {tab.badge !== undefined && tab.badge !== null && (
                  <span className="entity-tab-count">{tab.badge}</span>
                )}
              </button>
            ))}
          </div>
          <button
            ref={measureMoreDefaultRef}
            type="button"
            tabIndex={-1}
            className="entity-tab journal-more-tabs-btn"
          >
            <span>{tx("Mehr", "More")}</span>
            <span className="entity-tab-count">+{Math.max(1, tabs.length)}</span>
            <ChevronDown size={13} />
          </button>
          {activeTabItem && (
            <button
              ref={measureMoreActiveRef}
              type="button"
              tabIndex={-1}
              className="entity-tab journal-more-tabs-btn"
            >
              {activeTabItem.icon}
              <span>{activeTabItem.label}</span>
              {activeTabItem.badge !== undefined && activeTabItem.badge !== null && (
                <span className="entity-tab-count">{activeTabItem.badge}</span>
              )}
              <ChevronDown size={13} />
            </button>
          )}
        </div>
      )}

      {/* Visible inline tabs */}
      <div className={isMobileViewport ? "journal-inline-tabs-track" : "journal-inline-tabs-visible"}>
        {visibleTabs.map((tab) => (
          <button
            key={tab.key}
            ref={(el) => {
              tabRefs.current[tab.key] = el;
            }}
            type="button"
            role="tab"
            id={`entity-tab-${tab.key}`}
            aria-selected={activeTab === tab.key}
            tabIndex={activeTab === tab.key ? 0 : -1}
            className="entity-tab"
            data-active={activeTab === tab.key}
            data-has-open={tab.hasOpen ? "true" : undefined}
            title={tab.title}
            onClick={() => {
              setMenuOpen(false);
              onSelectTab(tab.key);
            }}
          >
            {tab.icon}
            <span>{tab.label}</span>
            {tab.badge !== undefined && tab.badge !== null && (
              <span className="entity-tab-count">{tab.badge}</span>
            )}
          </button>
        ))}

        {/* Dynamic Overflow "Mehr ▾" Dropdown (only rendered when tabs don't fit) */}
        {!isMobileViewport && overflowTabs.length > 0 && (
          <div className="journal-more-tabs-wrap" ref={menuWrapRef}>
            <button
              type="button"
              className="entity-tab journal-more-tabs-btn"
              data-active={Boolean(activeOverflowTab)}
              data-open={menuOpen}
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              onClick={() => setMenuOpen((v) => !v)}
              title={tx(
                `${overflowTabs.length} weitere Bereiche anzeigen`,
                `Show ${overflowTabs.length} more sections`,
              )}
            >
              {activeOverflowTab ? (
                <>
                  {activeOverflowTab.icon}
                  <span>{activeOverflowTab.label}</span>
                  {activeOverflowTab.badge !== undefined && activeOverflowTab.badge !== null && (
                    <span className="entity-tab-count">{activeOverflowTab.badge}</span>
                  )}
                </>
              ) : (
                <>
                  <span>{tx("Mehr", "More")}</span>
                  <span className="entity-tab-count">+{overflowTabs.length}</span>
                </>
              )}
              <ChevronDown size={13} className="journal-more-tabs-chev" />
            </button>

            {menuOpen && (
              <div
                className="journal-more-tabs-menu"
                role="menu"
                aria-label={tx("Weitere Bereiche", "More sections")}
              >
                {overflowTabs.map((tab) => (
                  <button
                    key={tab.key}
                    ref={(el) => {
                      tabRefs.current[tab.key] = el;
                    }}
                    type="button"
                    role="menuitem"
                    className="journal-more-tabs-item"
                    data-active={activeTab === tab.key}
                    data-has-open={tab.hasOpen ? "true" : undefined}
                    title={tab.title}
                    onClick={() => {
                      setMenuOpen(false);
                      onSelectTab(tab.key);
                    }}
                  >
                    <span className="journal-more-tabs-item-left">
                      {tab.icon}
                      <span>{tab.label}</span>
                    </span>
                    {tab.badge !== undefined && tab.badge !== null && (
                      <span className="entity-tab-count">{tab.badge}</span>
                    )}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
