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
import { Check, ChevronDown, Plus, Search, X } from "lucide-react";
import { useI18n } from "../i18n";
import type { EntityListItem, EntityRefBadge } from "../types";

const MAX_VISIBLE = 50;

export interface EntityPickerProps {
  id?: string;
  entities: EntityListItem[];
  value: string;
  onChange: (entityId: string) => void;
  placeholder?: string;
  emptyLabel?: string;
  ariaLabel?: string;
  allowClear?: boolean;
  clearLabel?: string;
  autoFocus?: boolean;
  compact?: boolean;
  className?: string;
  disabled?: boolean;
  createTypes?: EntityRefBadge[];
  onCreateNew?: (initialTitle: string, chosenTypeId?: string) => void | Promise<void>;
  createActionLabel?: string;
}

interface FloatingStyle {
  top?: number;
  bottom?: number;
  left: number;
  width: number;
  maxHeight: number;
}

export function EntityPicker({
  id,
  entities,
  value,
  onChange,
  placeholder,
  emptyLabel,
  ariaLabel,
  allowClear = true,
  clearLabel,
  autoFocus = false,
  compact = false,
  className,
  disabled = false,
  createTypes,
  onCreateNew,
  createActionLabel,
}: EntityPickerProps) {
  const { tx, locale } = useI18n();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const [floating, setFloating] = useState<FloatingStyle | null>(null);

  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const selectedEntity = useMemo(
    () => (value ? entities.find((e) => e.id === value) ?? null : null),
    [entities, value],
  );

  // Filter + rank matching entities, capping DOM output to MAX_VISIBLE so
  // WebKitGTK / mobile WebViews never struggle with thousands of items.
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return entities;
    const tokens = q.split(/\s+/).filter(Boolean);
    const prefixMatches: EntityListItem[] = [];
    const otherMatches: EntityListItem[] = [];

    for (const ent of entities) {
      const titleLower = ent.title.toLowerCase();
      const typeText = ent.types.map((t) => t.title.toLowerCase()).join(" ");
      const haystack = `${titleLower} ${typeText} ${ent.icon}`;
      if (!tokens.every((tok) => haystack.includes(tok))) continue;
      if (titleLower.startsWith(q)) {
        prefixMatches.push(ent);
      } else {
        otherMatches.push(ent);
      }
    }
    return [...prefixMatches, ...otherMatches];
  }, [entities, query]);

  const visibleItems = useMemo(() => filtered.slice(0, MAX_VISIBLE), [filtered]);
  const showClearRow = allowClear && Boolean(value) && query.trim().length === 0;
  const trimmedQuery = query.trim();
  const hasExactMatch = useMemo(() => {
    if (!trimmedQuery) return false;
    const norm = trimmedQuery.toLowerCase();
    return entities.some((e) => e.title.trim().toLowerCase() === norm);
  }, [entities, trimmedQuery]);

  const createOptions = useMemo<
    Array<{ key: string; typeId?: string; icon?: string; typeTitle?: string }>
  >(() => {
    if (!onCreateNew || !trimmedQuery || hasExactMatch) return [];
    if (createTypes && createTypes.length > 0) {
      return createTypes.slice(0, 6).map((t) => ({
        key: t.id,
        typeId: t.id,
        icon: t.icon,
        typeTitle: t.title,
      }));
    }
    return [{ key: "__generic__" }];
  }, [onCreateNew, trimmedQuery, hasExactMatch, createTypes]);

  const clearOffset = showClearRow ? 1 : 0;
  const createStartIdx = clearOffset + visibleItems.length;
  const totalSelectable = clearOffset + visibleItems.length + createOptions.length;

  const defaultPlaceholder =
    placeholder ??
    (entities.length === 0 && emptyLabel
      ? emptyLabel
      : tx("— Objekt wählen —", "— Choose object —"));

  const resolvedClearLabel = clearLabel ?? tx("Auswahl aufheben", "Clear selection");

  const computePosition = useCallback(() => {
    const trigger = triggerRef.current;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const margin = 8;

    const dialog = trigger.closest("dialog");
    const dialogRect = dialog ? dialog.getBoundingClientRect() : null;

    // Prefer fitting inside the enclosing <dialog> so WebKitGTK's overflow:clip
    // and ModalDialog's outside-click light-dismiss never interfere.
    let topBound = margin;
    let bottomBound = vh - margin;
    let leftBound = margin;
    let rightBound = vw - margin;

    if (dialogRect) {
      const dTop = Math.max(margin, dialogRect.top + 6);
      const dBottom = Math.min(vh - margin, dialogRect.bottom - 6);
      const spaceAboveInDialog = rect.top - dTop - 4;
      const spaceBelowInDialog = dBottom - rect.bottom - 4;
      if (Math.max(spaceAboveInDialog, spaceBelowInDialog) >= 180) {
        topBound = dTop;
        bottomBound = dBottom;
      }
      if (dialogRect.width >= 260) {
        leftBound = Math.max(margin, dialogRect.left + 6);
        rightBound = Math.min(vw - margin, dialogRect.right - 6);
      }
    }

    const availableWidth = Math.max(200, rightBound - leftBound);
    const width = Math.min(Math.max(rect.width, 260), Math.min(420, availableWidth));
    let left = rect.left;
    if (left + width > rightBound) {
      left = Math.max(leftBound, rightBound - width);
    }
    if (left < leftBound) {
      left = leftBound;
    }

    const spaceBelow = bottomBound - rect.bottom - 4;
    const spaceAbove = rect.top - topBound - 4;
    const openAbove = spaceBelow < 220 && spaceAbove > spaceBelow;
    const maxHeight = Math.max(
      140,
      Math.min(300, Math.floor(openAbove ? spaceAbove : spaceBelow)),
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

  useEffect(() => {
    if (autoFocus) {
      triggerRef.current?.focus();
    }
  }, [autoFocus]);

  useLayoutEffect(() => {
    if (!open) return;
    computePosition();
  }, [open, computePosition]);

  useEffect(() => {
    if (!open) return;
    setActiveIndex(0);
    const raf = requestAnimationFrame(() => {
      searchRef.current?.focus({ preventScroll: true });
    });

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
      // Pressing Escape while the picker is open should close ONLY the picker,
      // never the parent <dialog>.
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

  const closePicker = (refocusTrigger = false) => {
    setOpen(false);
    setQuery("");
    if (refocusTrigger) {
      requestAnimationFrame(() => triggerRef.current?.focus({ preventScroll: true }));
    }
  };

  const selectValue = (nextId: string) => {
    onChange(nextId);
    closePicker(true);
  };

  const triggerCreateOption = (chosenTypeId?: string) => {
    if (!onCreateNew || !trimmedQuery) return;
    const titleToCreate = trimmedQuery;
    closePicker(false);
    void onCreateNew(titleToCreate, chosenTypeId);
  };

  const handleTriggerKeyDown = (e: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (disabled) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      e.stopPropagation();
      setOpen(true);
    } else if ((e.key === "Backspace" || e.key === "Delete") && allowClear && value) {
      e.preventDefault();
      e.stopPropagation();
      onChange("");
    }
  };

  const handlePanelKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      closePicker(true);
      return;
    }
    if (e.key === "ArrowDown") {
      e.preventDefault();
      e.stopPropagation();
      if (totalSelectable > 0) {
        setActiveIndex((prev) => (prev + 1) % totalSelectable);
      }
      return;
    }
    if (e.key === "ArrowUp") {
      e.preventDefault();
      e.stopPropagation();
      if (totalSelectable > 0) {
        setActiveIndex((prev) => (prev - 1 + totalSelectable) % totalSelectable);
      }
      return;
    }
    if (e.key === "Enter") {
      e.preventDefault();
      e.stopPropagation();
      if (totalSelectable === 0) return;
      if (showClearRow && activeIndex === 0) {
        selectValue("");
        return;
      }
      if (activeIndex >= createStartIdx) {
        const opt = createOptions[activeIndex - createStartIdx];
        if (opt) triggerCreateOption(opt.typeId);
        return;
      }
      const ent = visibleItems[activeIndex - clearOffset];
      if (ent) selectValue(ent.id);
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

  const totalCountFormatted = filtered.length.toLocaleString(locale === "en" ? "en-US" : "de-DE");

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
        data-empty={!selectedEntity}
        onClick={() => {
          if (disabled) return;
          if (open) {
            closePicker(false);
          } else {
            setOpen(true);
          }
        }}
        onKeyDown={handleTriggerKeyDown}
      >
        <span className="entity-picker-value">
          {selectedEntity ? (
            <>
              <span className="entity-picker-icon" aria-hidden="true">
                {selectedEntity.icon || "📄"}
              </span>
              <span className="entity-picker-title">{selectedEntity.title}</span>
            </>
          ) : (
            <span className="entity-picker-placeholder">{defaultPlaceholder}</span>
          )}
        </span>

        <span className="entity-picker-controls">
          {allowClear && selectedEntity && !disabled && (
            <span
              role="button"
              tabIndex={-1}
              className="entity-picker-clear"
              title={resolvedClearLabel}
              aria-label={resolvedClearLabel}
              onPointerDown={(e) => {
                e.preventDefault();
                e.stopPropagation();
              }}
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                onChange("");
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
          aria-label={ariaLabel ?? tx("Objekt auswählen", "Choose object")}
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
              placeholder={
                entities.length > 0
                  ? tx(
                      `Suchen (${entities.length.toLocaleString("de-DE")})…`,
                      `Search (${entities.length.toLocaleString("en-US")})…`,
                    )
                  : tx("Suchen…", "Search…")
              }
              aria-label={tx("Objekte filtern", "Filter objects")}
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

          <div ref={listRef} className="entity-picker-list" role="listbox">
            {showClearRow && (
              <button
                type="button"
                role="option"
                aria-selected={false}
                data-idx={0}
                data-active={activeIndex === 0}
                className="entity-picker-item entity-picker-item-clear"
                onMouseEnter={() => setActiveIndex(0)}
                onClick={() => selectValue("")}
              >
                <X size={13} aria-hidden="true" />
                <span className="entity-picker-item-title">{resolvedClearLabel}</span>
              </button>
            )}

            {visibleItems.length === 0 && createOptions.length === 0 ? (
              <div className="entity-picker-empty">
                {entities.length === 0
                  ? emptyLabel ?? tx("Keine Objekte vorhanden", "No objects available")
                  : tx("Kein passendes Objekt gefunden", "No matching object found")}
              </div>
            ) : (
              visibleItems.map((ent, idx) => {
                const optionIdx = clearOffset + idx;
                const isSelected = ent.id === value;
                const primaryType = ent.types[0];
                return (
                  <button
                    key={ent.id}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    data-idx={optionIdx}
                    data-active={activeIndex === optionIdx}
                    data-selected={isSelected}
                    className="entity-picker-item"
                    onMouseEnter={() => setActiveIndex(optionIdx)}
                    onClick={() => selectValue(ent.id)}
                  >
                    <span className="entity-picker-item-icon" aria-hidden="true">
                      {ent.icon || "📄"}
                    </span>
                    <span className="entity-picker-item-title">{ent.title}</span>
                    {primaryType && (
                      <span className="entity-picker-item-type">{primaryType.title}</span>
                    )}
                    {isSelected && (
                      <Check size={13} className="entity-picker-item-check" aria-hidden="true" />
                    )}
                  </button>
                );
              })
            )}

            {createOptions.length > 0 && (
              <div
                className="entity-picker-create-group"
                data-has-items={visibleItems.length > 0 ? "true" : undefined}
              >
                <div className="entity-picker-create-heading">
                  {visibleItems.length === 0
                    ? tx("Kein Treffer — direkt anlegen:", "No match — create directly:")
                    : createActionLabel ?? tx("Neu anlegen:", "Create new:")}
                </div>
                {createOptions.map((opt, idx) => {
                  const optionIdx = createStartIdx + idx;
                  return (
                    <button
                      key={opt.key}
                      type="button"
                      role="option"
                      aria-selected={false}
                      data-idx={optionIdx}
                      data-active={activeIndex === optionIdx}
                      className="entity-picker-item entity-picker-create-item"
                      onMouseEnter={() => setActiveIndex(optionIdx)}
                      onClick={() => triggerCreateOption(opt.typeId)}
                    >
                      <Plus size={13} className="entity-picker-create-plus" aria-hidden="true" />
                      <span className="entity-picker-item-title">
                        „{trimmedQuery}“
                        {opt.typeTitle ? (
                          <span className="entity-picker-create-as">
                            {" "}
                            {tx("als", "as")} {opt.icon ? `${opt.icon} ` : ""}
                            {opt.typeTitle}
                          </span>
                        ) : (
                          <span className="entity-picker-create-as">
                            {" "}
                            {createActionLabel ?? tx("neu anlegen", "create new")}
                          </span>
                        )}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {filtered.length > MAX_VISIBLE && (
            <div className="entity-picker-footer">
              {tx(
                `${MAX_VISIBLE} von ${totalCountFormatted} — tippe zum Filtern…`,
                `Showing ${MAX_VISIBLE} of ${totalCountFormatted} — type to filter…`,
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
