import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { Check, ChevronDown, Search, X } from "lucide-react";
import { useI18n } from "../i18n";

export interface SearchableOption {
  value: string;
  label: string;
  icon?: string;
  meta?: string;
  group?: string;
  keywords?: string;
}

interface SearchableSelectProps {
  id?: string;
  options: SearchableOption[];
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  searchPlaceholder?: string;
  emptyLabel?: string;
  ariaLabel: string;
  allowClear?: boolean;
  clearLabel?: string;
  className?: string;
  compact?: boolean;
  disabled?: boolean;
  onSelectDone?: () => void;
}

interface FloatingStyle {
  top?: number;
  bottom?: number;
  left: number;
  width: number;
  maxHeight: number;
}

const MAX_VISIBLE = 60;

export function SearchableSelect({
  id,
  options,
  value,
  onChange,
  placeholder,
  searchPlaceholder,
  emptyLabel,
  ariaLabel,
  allowClear = false,
  clearLabel,
  className = "",
  compact = false,
  disabled = false,
  onSelectDone,
}: SearchableSelectProps) {
  const { tx } = useI18n();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const [floating, setFloating] = useState<FloatingStyle | null>(null);

  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const selectedOption = useMemo(
    () => options.find((o) => o.value === value) ?? null,
    [options, value],
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return options;
    const tokens = q.split(/\s+/).filter(Boolean);
    const prefix: SearchableOption[] = [];
    const rest: SearchableOption[] = [];
    for (const opt of options) {
      const labelLower = opt.label.toLowerCase();
      const hay = `${labelLower} ${(opt.group ?? "").toLowerCase()} ${(opt.meta ?? "").toLowerCase()} ${(opt.keywords ?? "").toLowerCase()} ${opt.icon ?? ""}`;
      if (!tokens.every((tok) => hay.includes(tok))) continue;
      if (labelLower.startsWith(q)) prefix.push(opt);
      else rest.push(opt);
    }
    return [...prefix, ...rest];
  }, [options, query]);

  const visibleItems = useMemo(() => filtered.slice(0, MAX_VISIBLE), [filtered]);
  const showClearRow = allowClear && Boolean(value) && query.trim().length === 0;
  const clearOffset = showClearRow ? 1 : 0;
  const totalSelectable = clearOffset + visibleItems.length;

  const computePosition = useCallback(() => {
    const trigger = triggerRef.current;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const margin = 8;

    const dialog = trigger.closest("dialog");
    const dialogRect = dialog ? dialog.getBoundingClientRect() : null;

    let topBound = margin;
    let bottomBound = vh - margin;
    let leftBound = margin;
    let rightBound = vw - margin;

    if (dialogRect) {
      const dTop = Math.max(margin, dialogRect.top + 6);
      const dBottom = Math.min(vh - margin, dialogRect.bottom - 6);
      if (Math.max(rect.top - dTop - 4, dBottom - rect.bottom - 4) >= 170) {
        topBound = dTop;
        bottomBound = dBottom;
      }
      if (dialogRect.width >= 240) {
        leftBound = Math.max(margin, dialogRect.left + 6);
        rightBound = Math.min(vw - margin, dialogRect.right - 6);
      }
    }

    const availableWidth = Math.max(210, rightBound - leftBound);
    const width = Math.min(Math.max(rect.width, 250), Math.min(390, availableWidth));
    let left = rect.left;
    if (left + width > rightBound) left = Math.max(leftBound, rightBound - width);
    if (left < leftBound) left = leftBound;

    const spaceBelow = bottomBound - rect.bottom - 4;
    const spaceAbove = rect.top - topBound - 4;
    const openAbove = spaceBelow < 210 && spaceAbove > spaceBelow;
    const maxHeight = Math.max(
      140,
      Math.min(320, Math.floor(openAbove ? spaceAbove : spaceBelow)),
    );

    setFloating({
      ...(openAbove
        ? { bottom: Math.max(margin, vh - rect.top + 4) }
        : { top: Math.min(vh - margin - 140, rect.bottom + 4) }),
      left,
      width,
      maxHeight,
    });
  }, []);

  useLayoutEffect(() => {
    if (!open) return;
    computePosition();
  }, [open, computePosition]);

  useEffect(() => {
    if (!open) return;
    setActiveIndex(0);
    const raf = requestAnimationFrame(() => searchRef.current?.focus({ preventScroll: true }));

    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (rootRef.current?.contains(target) || panelRef.current?.contains(target)) return;
      setOpen(false);
      setQuery("");
    };
    const onResizeOrScroll = (e: Event) => {
      const target = e.target as Node | null;
      if (target && panelRef.current?.contains(target)) return;
      computePosition();
    };
    const dialog = triggerRef.current?.closest("dialog");
    const onDialogCancel = (e: Event) => {
      e.preventDefault();
      setOpen(false);
      setQuery("");
      triggerRef.current?.focus({ preventScroll: true });
    };

    document.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("resize", onResizeOrScroll);
    window.addEventListener("scroll", onResizeOrScroll, true);
    dialog?.addEventListener("cancel", onDialogCancel);
    return () => {
      cancelAnimationFrame(raf);
      document.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("resize", onResizeOrScroll);
      window.removeEventListener("scroll", onResizeOrScroll, true);
      dialog?.removeEventListener("cancel", onDialogCancel);
    };
  }, [open, computePosition]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  useEffect(() => {
    if (!open) return;
    const el = listRef.current?.querySelector<HTMLElement>(`[data-idx="${activeIndex}"]`);
    el?.scrollIntoView({ block: "nearest" });
  }, [activeIndex, open]);

  const closePicker = (refocus = false) => {
    setOpen(false);
    setQuery("");
    if (refocus) {
      requestAnimationFrame(() => triggerRef.current?.focus({ preventScroll: true }));
    }
  };

  const commit = (val: string) => {
    onChange(val);
    setOpen(false);
    setQuery("");
    if (onSelectDone) onSelectDone();
    else requestAnimationFrame(() => triggerRef.current?.focus({ preventScroll: true }));
  };

  const handlePanelKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      if (query) {
        setQuery("");
        searchRef.current?.focus();
      } else {
        closePicker(true);
      }
      return;
    }
    if (e.key === "ArrowDown") {
      e.preventDefault();
      e.stopPropagation();
      if (totalSelectable > 0) setActiveIndex((i) => (i + 1) % totalSelectable);
      return;
    }
    if (e.key === "ArrowUp") {
      e.preventDefault();
      e.stopPropagation();
      if (totalSelectable > 0) setActiveIndex((i) => (i - 1 + totalSelectable) % totalSelectable);
      return;
    }
    if (e.key === "Enter") {
      e.preventDefault();
      e.stopPropagation();
      if (totalSelectable === 0) return;
      if (showClearRow && activeIndex === 0) {
        commit("");
        return;
      }
      const item = visibleItems[activeIndex - clearOffset];
      if (item) commit(item.value);
    }
  };

  const panelStyle: CSSProperties | undefined = floating
    ? {
        position: "fixed",
        left: `${floating.left}px`,
        width: `${floating.width}px`,
        maxHeight: `${floating.maxHeight}px`,
        ...(floating.top !== undefined ? { top: `${floating.top}px` } : {}),
        ...(floating.bottom !== undefined ? { bottom: `${floating.bottom}px` } : {}),
      }
    : undefined;

  let lastGroup: string | undefined;

  return (
    <div
      ref={rootRef}
      className={`entity-picker${compact ? " entity-picker-compact" : ""}${className ? ` ${className}` : ""}`}
      data-open={open}
    >
      <button
        ref={triggerRef}
        id={id}
        type="button"
        className="entity-picker-trigger"
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={ariaLabel}
        data-empty={!selectedOption}
        onClick={() => {
          if (disabled) return;
          if (open) closePicker(false);
          else setOpen(true);
        }}
        onKeyDown={(e) => {
          if (disabled) return;
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            setOpen(true);
          } else if (
            e.key.length === 1 &&
            !e.ctrlKey &&
            !e.metaKey &&
            !e.altKey &&
            e.key !== " "
          ) {
            e.preventDefault();
            setQuery(e.key);
            setOpen(true);
          }
        }}
      >
        <span className="entity-picker-value">
          {selectedOption ? (
            <>
              {selectedOption.icon && (
                <span className="entity-picker-icon" aria-hidden="true">
                  {selectedOption.icon}
                </span>
              )}
              <span className="entity-picker-title">{selectedOption.label}</span>
            </>
          ) : (
            <span className="entity-picker-placeholder">
              {placeholder ?? tx("— Auswählen —", "— Select —")}
            </span>
          )}
        </span>

        <span className="entity-picker-controls">
          {allowClear && selectedOption && !disabled && (
            <span
              role="button"
              tabIndex={-1}
              className="entity-picker-clear"
              title={clearLabel ?? tx("Auswahl aufheben", "Clear selection")}
              aria-label={clearLabel ?? tx("Auswahl aufheben", "Clear selection")}
              onPointerDown={(e) => {
                e.preventDefault();
                e.stopPropagation();
              }}
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                commit("");
              }}
            >
              <X size={13} />
            </span>
          )}
          <ChevronDown size={14} className="entity-picker-chevron" aria-hidden="true" />
        </span>
      </button>

      {open && floating && (
        <div
          ref={panelRef}
          className="entity-picker-panel"
          style={panelStyle}
          role="dialog"
          aria-label={ariaLabel}
          onKeyDown={handlePanelKeyDown}
          onPointerDown={(e) => e.stopPropagation()}
          onPointerUp={(e) => e.stopPropagation()}
        >
          <div className="entity-picker-search-wrap">
            <Search size={13} className="entity-picker-search-icon" aria-hidden="true" />
            <input
              ref={searchRef}
              type="text"
              className="entity-picker-search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={searchPlaceholder ?? tx("Tippen zum Filtern…", "Type to filter…")}
              aria-label={tx("Liste filtern", "Filter options")}
            />
            {query && (
              <button
                type="button"
                className="entity-picker-search-clear"
                aria-label={tx("Filter leeren", "Clear filter")}
                onClick={() => {
                  setQuery("");
                  searchRef.current?.focus();
                }}
              >
                <X size={12} />
              </button>
            )}
          </div>

          <div ref={listRef} className="entity-picker-list" role="listbox" aria-label={ariaLabel}>
            {showClearRow && (
              <button
                type="button"
                role="option"
                aria-selected={false}
                data-idx={0}
                data-active={activeIndex === 0}
                className="entity-picker-item entity-picker-item-clear"
                onMouseEnter={() => setActiveIndex(0)}
                onClick={() => commit("")}
              >
                <X size={13} aria-hidden="true" />
                <span className="entity-picker-item-title">
                  {clearLabel ?? tx("Alle / Auswahl aufheben", "All / Clear selection")}
                </span>
              </button>
            )}

            {visibleItems.length === 0 ? (
              <div className="entity-picker-empty">
                {emptyLabel ?? tx("Kein passender Eintrag gefunden", "No matching option found")}
              </div>
            ) : (
              visibleItems.map((opt, idx) => {
                const optionIdx = clearOffset + idx;
                const isSelected = opt.value === value;
                const showGroupHeader = Boolean(opt.group && opt.group !== lastGroup);
                if (opt.group) lastGroup = opt.group;
                return (
                  <div key={`${opt.group ?? ""}:${opt.value}`}>
                    {showGroupHeader && (
                      <div className="searchable-select-group-label">{opt.group}</div>
                    )}
                    <button
                      type="button"
                      role="option"
                      aria-selected={isSelected}
                      data-idx={optionIdx}
                      data-active={activeIndex === optionIdx}
                      data-selected={isSelected}
                      className="entity-picker-item"
                      onMouseEnter={() => setActiveIndex(optionIdx)}
                      onClick={() => commit(opt.value)}
                    >
                      {opt.icon && (
                        <span className="entity-picker-item-icon" aria-hidden="true">
                          {opt.icon}
                        </span>
                      )}
                      <span className="entity-picker-item-title">{opt.label}</span>
                      {opt.meta && <span className="entity-picker-item-type">{opt.meta}</span>}
                      {isSelected && (
                        <Check size={13} className="entity-picker-item-check" aria-hidden="true" />
                      )}
                    </button>
                  </div>
                );
              })
            )}
          </div>

          {filtered.length > MAX_VISIBLE && (
            <div className="entity-picker-footer">
              {tx(
                `${MAX_VISIBLE} von ${filtered.length} — tippe zum Filtern…`,
                `Showing ${MAX_VISIBLE} of ${filtered.length} — type to filter…`,
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
