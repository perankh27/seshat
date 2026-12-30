import { useEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronDown, Search, X } from "lucide-react";
import type { EntityRefBadge } from "../types";
import { useI18n } from "../i18n";

interface TypeFilterSelectProps {
  types: EntityRefBadge[];
  value: string;
  onChange: (typeId: string) => void;
  ariaLabel: string;
  className?: string;
  onSelectDone?: () => void;
}

export function TypeFilterSelect({
  types,
  value,
  onChange,
  ariaLabel,
  className = "",
  onSelectDone,
}: TypeFilterSelectProps) {
  const { tx } = useI18n();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [highlightIdx, setHighlightIdx] = useState(0);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  const selected = useMemo(
    () => types.find((t) => t.id === value) ?? types[0] ?? null,
    [types, value],
  );

  const filteredTypes = useMemo(() => {
    const q = query.trim().toLowerCase();
    return [...types]
      .filter((t) => !q || t.title.toLowerCase().includes(q))
      .sort((a, b) => {
        if (q) {
          const aPrefix = a.title.toLowerCase().startsWith(q) ? 0 : 1;
          const bPrefix = b.title.toLowerCase().startsWith(q) ? 0 : 1;
          if (aPrefix !== bPrefix) return aPrefix - bPrefix;
        }
        return a.title.localeCompare(b.title, "de");
      });
  }, [types, query]);

  useEffect(() => {
    setHighlightIdx(0);
  }, [query, open]);

  useEffect(() => {
    if (!open) return;
    const raf = window.requestAnimationFrame(() => inputRef.current?.focus());
    const handlePointerDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
        setQuery("");
      }
    };
    window.addEventListener("mousedown", handlePointerDown);
    return () => {
      window.cancelAnimationFrame(raf);
      window.removeEventListener("mousedown", handlePointerDown);
    };
  }, [open]);

  useEffect(() => {
    if (!open || !listRef.current) return;
    const el = listRef.current.querySelector<HTMLElement>(`[data-idx="${highlightIdx}"]`);
    el?.scrollIntoView({ block: "nearest" });
  }, [highlightIdx, open]);

  const commitSelection = (typeId: string) => {
    onChange(typeId);
    setOpen(false);
    setQuery("");
    onSelectDone?.();
  };

  return (
    <div ref={rootRef} className={`type-filter-select ${className}`.trim()}>
      <button
        type="button"
        className="select type-filter-select-trigger"
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => {
          setOpen((prev) => {
            const next = !prev;
            if (!next) setQuery("");
            return next;
          });
        }}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            setOpen(true);
            return;
          }
          if (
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
        <span className="type-filter-select-label">
          {selected ? `${selected.icon} ${selected.title}` : tx("Typ wählen…", "Select type…")}
        </span>
        <ChevronDown size={13} className="type-filter-select-chevron" />
      </button>

      {open && (
        <div className="type-filter-select-popover">
          <div className="sidebar-filter-wrap">
            <Search size={13} className="sidebar-filter-icon" />
            <input
              ref={inputRef}
              type="text"
              className="sidebar-filter-input"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  e.preventDefault();
                  e.stopPropagation();
                  if (query) {
                    setQuery("");
                  } else {
                    setOpen(false);
                  }
                  return;
                }
                if (filteredTypes.length === 0) return;
                if (e.key === "ArrowDown") {
                  e.preventDefault();
                  setHighlightIdx((i) => (i + 1) % filteredTypes.length);
                } else if (e.key === "ArrowUp") {
                  e.preventDefault();
                  setHighlightIdx((i) => (i - 1 + filteredTypes.length) % filteredTypes.length);
                } else if (e.key === "Enter") {
                  e.preventDefault();
                  const target = filteredTypes[Math.min(highlightIdx, filteredTypes.length - 1)];
                  if (target) commitSelection(target.id);
                }
              }}
              placeholder={tx("Typ filtern (Anfangsbuchstaben)…", "Filter type (initial letters)…")}
              aria-label={tx("Typ filtern", "Filter type")}
            />
            {query && (
              <button
                type="button"
                className="sidebar-filter-clear"
                onClick={() => {
                  setQuery("");
                  inputRef.current?.focus();
                }}
                aria-label={tx("Typ-Filter leeren", "Clear type filter")}
              >
                <X size={12} />
              </button>
            )}
          </div>

          <div ref={listRef} className="sidebar-type-picker-list" role="listbox" aria-label={ariaLabel}>
            {filteredTypes.length === 0 ? (
              <div className="sidebar-type-picker-empty">
                {tx("Kein passender Typ.", "No matching type.")}
              </div>
            ) : (
              filteredTypes.map((t, idx) => {
                const active = t.id === value;
                const highlighted = idx === highlightIdx;
                return (
                  <button
                    key={t.id}
                    type="button"
                    role="option"
                    aria-selected={active}
                    data-idx={idx}
                    data-active={active}
                    data-highlighted={highlighted}
                    className="sidebar-type-picker-item type-filter-select-option"
                    onMouseEnter={() => setHighlightIdx(idx)}
                    onClick={() => commitSelection(t.id)}
                  >
                    <span>{t.icon}</span>
                    <span className="nav-item-label">{t.title}</span>
                    {active && <Check size={13} />}
                  </button>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
}
