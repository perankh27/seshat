import { useEffect, useRef, useState } from "react";
import { EditorContent, useEditor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import Placeholder from "@tiptap/extension-placeholder";
import TaskList from "@tiptap/extension-task-list";
import TaskItem from "@tiptap/extension-task-item";
import Table from "@tiptap/extension-table";
import TableRow from "@tiptap/extension-table-row";
import TableHeader from "@tiptap/extension-table-header";
import TableCell from "@tiptap/extension-table-cell";
import {
  Bold,
  CheckSquare,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  Italic,
  List,
  Loader2,
  X,
} from "lucide-react";
import { api } from "../api";
import { tx as globalTx, useI18n } from "../i18n";
import type { EntityDetail, EntityListItem } from "../types";
import { SeshatLinkMark } from "./editorLink";

interface EmbedObjectCardProps {
  entityId: string;
  fallbackTitle: string;
  fallbackIcon: string;
  collapsed: boolean;
  autoFocus?: boolean;
  allEntities: EntityListItem[];
  onToggleCollapsed: () => void;
  onDeleteEmbed: () => void;
  onSelectEntity?: (entityId: string) => void;
  onMutated?: () => void;
  onFlushHostSave?: () => Promise<void>;
  onRelocated?: (newDayKey: string) => void;
}

const ISO_DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

function isPrimaryDatePredicate(prop: EntityDetail["properties"][number]): boolean {
  const title = prop.predicate.title.trim().toLowerCase();
  const slug = prop.predicate.slug.trim().toLowerCase();
  return title === "datum" || title === "date" || slug === "datum" || slug === "date";
}

function formatPropChipValue(
  prop: EntityDetail["properties"][number],
  allEntities: EntityListItem[],
): { text: string; refEntityId?: string } | null {
  const f = prop.latestFact;
  if (!f) return null;
  if (f.valueEntityId) {
    const target = allEntities.find((e) => e.id === f.valueEntityId);
    return {
      text: target ? `${target.icon} ${target.title}` : f.valueEntityId.slice(0, 8),
      refEntityId: f.valueEntityId,
    };
  }
  if (f.valueNumber !== null && f.valueNumber !== undefined) {
    return { text: prop.predicate.unit ? `${f.valueNumber} ${prop.predicate.unit}` : String(f.valueNumber) };
  }
  if (f.valueBool !== null && f.valueBool !== undefined) {
    return { text: f.valueBool ? "Ja" : "Nein" };
  }
  if (f.valueText && f.valueText.trim()) {
    return { text: f.valueText.trim() };
  }
  return null;
}

function InlineEmbedEditor({
  entityId,
  initialDoc,
  autoFocus,
  onSaveStateChange,
  onMutated,
}: {
  entityId: string;
  initialDoc: Record<string, unknown>;
  autoFocus?: boolean;
  onSaveStateChange: (st: "saved" | "dirty" | "saving") => void;
  onMutated?: () => void;
}) {
  const { tx } = useI18n();
  const timerRef = useRef<number | null>(null);
  const dirtyDocRef = useRef<Record<string, unknown> | null>(null);
  const onMutatedRef = useRef(onMutated);
  onMutatedRef.current = onMutated;
  const onSaveStateRef = useRef(onSaveStateChange);
  onSaveStateRef.current = onSaveStateChange;

  const editor = useEditor(
    {
      extensions: [
        StarterKit.configure({
          history: { depth: 100, newGroupDelay: 400 },
        }),
        TaskList,
        TaskItem.configure({ nested: true }),
        Table.configure({ resizable: false }),
        TableRow,
        TableHeader,
        TableCell,
        Placeholder.configure({
          placeholder: () =>
            globalTx("Notiz / Nachricht direkt hier eingeben…", "Type note / message inline…"),
        }),
        SeshatLinkMark.configure({
          getClickToOpen: () => true,
          getAutoLinkOnPaste: () => true,
          onOpenHref: (href) => {
            api.openExternalUrl(href).catch(() => {});
          },
        }),
      ],
      content:
        initialDoc && Array.isArray(initialDoc.content) && initialDoc.content.length > 0
          ? initialDoc
          : { type: "doc", content: [{ type: "paragraph" }] },
      onUpdate: ({ editor: ed }) => {
        const nextJson = ed.getJSON() as Record<string, unknown>;
        dirtyDocRef.current = nextJson;
        onSaveStateRef.current("dirty");
        if (timerRef.current) window.clearTimeout(timerRef.current);
        timerRef.current = window.setTimeout(async () => {
          timerRef.current = null;
          const payload = dirtyDocRef.current;
          if (!payload) return;
          dirtyDocRef.current = null;
          onSaveStateRef.current("saving");
          try {
            await api.updateEntity({ id: entityId, docJson: payload });
            onSaveStateRef.current("saved");
            onMutatedRef.current?.();
          } catch {
            dirtyDocRef.current = payload;
            onSaveStateRef.current("dirty");
          }
        }, 450);
      },
    },
    [entityId],
  );

  useEffect(() => {
    if (!editor || !autoFocus) return;
    const focusNow = () => {
      if (editor.isDestroyed) return;
      editor.commands.focus("end");
      try {
        editor.view.dom.scrollIntoView({ behavior: "smooth", block: "nearest" });
      } catch {
        // ignore scroll errors
      }
    };
    const raf = requestAnimationFrame(focusNow);
    const timer = window.setTimeout(focusNow, 80);
    return () => {
      cancelAnimationFrame(raf);
      window.clearTimeout(timer);
    };
  }, [editor, autoFocus]);

  useEffect(() => {
    return () => {
      if (timerRef.current) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      if (dirtyDocRef.current) {
        const pending = dirtyDocRef.current;
        dirtyDocRef.current = null;
        api
          .updateEntity({ id: entityId, docJson: pending })
          .then(() => onMutatedRef.current?.())
          .catch(() => {});
      }
    };
  }, [entityId]);

  if (!editor) return null;

  return (
    <div
      className="embed-card-editor"
      onMouseDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <div className="embed-card-mini-toolbar">
        <button
          type="button"
          className="embed-mini-btn"
          data-active={editor.isActive("bold")}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => editor.chain().focus().toggleBold().run()}
          title={tx("Fett (Strg+B)", "Bold (Ctrl+B)")}
        >
          <Bold size={12} />
        </button>
        <button
          type="button"
          className="embed-mini-btn"
          data-active={editor.isActive("italic")}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => editor.chain().focus().toggleItalic().run()}
          title={tx("Kursiv (Strg+I)", "Italic (Ctrl+I)")}
        >
          <Italic size={12} />
        </button>
        <button
          type="button"
          className="embed-mini-btn"
          data-active={editor.isActive("bulletList")}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => editor.chain().focus().toggleBulletList().run()}
          title={tx("Liste", "Bullet list")}
        >
          <List size={12} />
        </button>
        <button
          type="button"
          className="embed-mini-btn"
          data-active={editor.isActive("taskList")}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => editor.chain().focus().toggleTaskList().run()}
          title="Checkbox"
        >
          <CheckSquare size={12} />
        </button>
      </div>
      <EditorContent editor={editor} />
    </div>
  );
}

export function EmbedObjectCard({
  entityId,
  fallbackTitle,
  fallbackIcon,
  collapsed,
  autoFocus = false,
  allEntities,
  onToggleCollapsed,
  onDeleteEmbed,
  onSelectEntity,
  onMutated,
  onFlushHostSave,
  onRelocated,
}: EmbedObjectCardProps) {
  const { tx } = useI18n();
  const [detail, setDetail] = useState<EntityDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [notFound, setNotFound] = useState(false);
  const [saveState, setSaveState] = useState<"saved" | "dirty" | "saving">("saved");
  const [editingDatePredId, setEditingDatePredId] = useState<string | null>(null);
  const [dateDraft, setDateDraft] = useState("");
  const [savingDate, setSavingDate] = useState(false);

  const entitySummaryUpdatedAt = allEntities.find((e) => e.id === entityId)?.updatedAt ?? "";

  useEffect(() => {
    if (!entityId) return;
    let cancelled = false;
    setLoading((prev) => (detail?.entity.id === entityId ? prev : true));
    setNotFound(false);
    api
      .getEntityDetail(entityId)
      .then((d) => {
        if (!cancelled) setDetail(d);
      })
      .catch(() => {
        if (!cancelled) setNotFound(true);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [entityId, entitySummaryUpdatedAt]);

  const title = detail?.entity.title ?? fallbackTitle;
  const icon = detail?.entity.icon ?? fallbackIcon;
  const primaryType = detail?.types[0] ?? null;

  // Compact property chips (skip Jahr/Monat clutter inside daily journals)
  const visibleProps = (detail?.properties ?? [])
    .filter((p) => {
      const slug = p.predicate.title.trim().toLowerCase();
      return slug !== "jahr" && slug !== "monat" && slug !== "year" && slug !== "month";
    })
    .map((p) => ({
      id: p.predicate.id,
      title: p.predicate.title,
      icon: p.predicate.icon,
      isDateProp: isPrimaryDatePredicate(p),
      val: formatPropChipValue(p, allEntities),
    }))
    .filter(
      (
        x,
      ): x is {
        id: string;
        title: string;
        icon: string;
        isDateProp: boolean;
        val: { text: string; refEntityId?: string };
      } => Boolean(x.val),
    )
    .slice(0, 6);

  const commitInlineDate = async (predId: string, currentVal: string, nextVal: string) => {
    const trimmed = nextVal.trim();
    setEditingDatePredId(null);
    if (!trimmed || !ISO_DAY_RE.test(trimmed) || trimmed === currentVal.trim()) return;
    setSavingDate(true);
    try {
      await onFlushHostSave?.();
      await api.recordFact({
        subjectId: entityId,
        predicateId: predId,
        valueText: trimmed,
      });
      const updated = await api.getEntityDetail(entityId);
      setDetail(updated);
      if (onRelocated) {
        onRelocated(trimmed);
      } else {
        onMutated?.();
      }
    } catch {
      // keep previous value on error
    } finally {
      setSavingDate(false);
    }
  };

  return (
    <div
      className="editor-embed-card"
      data-collapsed={collapsed ? "true" : "false"}
      onMouseDown={(e) => e.stopPropagation()}
    >
      <div className="editor-embed-head">
        <button
          type="button"
          className="editor-embed-collapse-btn"
          onClick={onToggleCollapsed}
          title={collapsed ? tx("Einblenden", "Expand") : tx("Einklappen", "Collapse")}
          aria-expanded={!collapsed}
        >
          {collapsed ? <ChevronRight size={15} /> : <ChevronDown size={15} />}
        </button>

        <button
          type="button"
          className="editor-embed-title-btn"
          onClick={() => entityId && onSelectEntity?.(entityId)}
          title={tx(`Objekt „${title}“ vollständig öffnen`, `Open full object "${title}"`)}
        >
          <span className="editor-embed-icon">{icon}</span>
          <span className="editor-embed-title">{title}</span>
        </button>

        {primaryType && (
          <span className="editor-embed-type-pill">
            {primaryType.icon} {primaryType.title}
          </span>
        )}

        <div className="editor-embed-actions">
          {saveState !== "saved" && (
            <span className="editor-embed-save-state">
              {saveState === "saving" ? tx("Speichert…", "Saving…") : "•"}
            </span>
          )}
          <button
            type="button"
            className="icon-btn"
            onClick={() => entityId && onSelectEntity?.(entityId)}
            title={tx("Vollständiges Objekt öffnen", "Open full object")}
            aria-label={tx("Objekt öffnen", "Open object")}
          >
            <ExternalLink size={13} />
          </button>
          <button
            type="button"
            className="icon-btn"
            onClick={onDeleteEmbed}
            title={tx(
              "Einbettung aus dieser Notiz entfernen (Objekt selbst bleibt erhalten)",
              "Remove embed from this note (object itself is kept)",
            )}
            aria-label={tx("Einbettung entfernen", "Remove embed")}
          >
            <X size={13} />
          </button>
        </div>
      </div>

      {visibleProps.length > 0 && (
        <div className="editor-embed-props">
          {visibleProps.map((p) =>
            p.val.refEntityId ? (
              <button
                key={p.id}
                type="button"
                className="editor-embed-prop-chip editor-embed-prop-link"
                onClick={() => onSelectEntity?.(p.val.refEntityId!)}
                title={`${p.title}: ${p.val.text}`}
              >
                <span className="editor-embed-prop-key">{p.title}:</span>
                <span>{p.val.text}</span>
              </button>
            ) : p.isDateProp ? (
              editingDatePredId === p.id ? (
                <span
                  key={p.id}
                  className="editor-embed-prop-chip editor-embed-prop-date-editing"
                  onKeyDown={(e) => e.stopPropagation()}
                >
                  <span className="editor-embed-prop-key">{p.title}:</span>
                  <input
                    type="date"
                    className="editor-embed-date-input"
                    value={dateDraft}
                    autoFocus
                    disabled={savingDate}
                    onChange={(e) => {
                      const next = e.target.value;
                      setDateDraft(next);
                      if (ISO_DAY_RE.test(next) && next !== p.val.text.slice(0, 10)) {
                        void commitInlineDate(p.id, p.val.text.slice(0, 10), next);
                      }
                    }}
                    onBlur={() => setEditingDatePredId(null)}
                    onKeyDown={(e) => {
                      if (e.key === "Escape") {
                        e.preventDefault();
                        setEditingDatePredId(null);
                      } else if (e.key === "Enter") {
                        e.preventDefault();
                        void commitInlineDate(p.id, p.val.text.slice(0, 10), dateDraft);
                      }
                    }}
                  />
                </span>
              ) : (
                <button
                  key={p.id}
                  type="button"
                  className="editor-embed-prop-chip editor-embed-prop-date"
                  disabled={savingDate}
                  onClick={() => {
                    setDateDraft(p.val.text.slice(0, 10));
                    setEditingDatePredId(p.id);
                  }}
                  title={tx(
                    `${p.title}: ${p.val.text} · Klicken zum Verschieben auf einen anderen Tag`,
                    `${p.title}: ${p.val.text} · Click to move to another day`,
                  )}
                >
                  <span className="editor-embed-prop-key">{p.title}:</span>
                  <span>{p.val.text}</span>
                </button>
              )
            ) : (
              <span key={p.id} className="editor-embed-prop-chip" title={`${p.title}: ${p.val.text}`}>
                <span className="editor-embed-prop-key">{p.title}:</span>
                <span>{p.val.text}</span>
              </span>
            ),
          )}
        </div>
      )}

      {!collapsed && (
        <div className="editor-embed-body">
          {loading ? (
            <div className="editor-embed-loading">
              <Loader2 size={14} className="spin" />
              <span>{tx("Lade eingebettetes Objekt…", "Loading embedded object…")}</span>
            </div>
          ) : notFound || !detail ? (
            <div className="editor-embed-missing">
              {tx(
                "Eingebettetes Objekt wurde nicht gefunden (evtl. gelöscht).",
                "Embedded object not found (possibly deleted).",
              )}
            </div>
          ) : (
            <InlineEmbedEditor
              entityId={detail.entity.id}
              initialDoc={detail.entity.docJson}
              autoFocus={autoFocus}
              onSaveStateChange={setSaveState}
              onMutated={onMutated}
            />
          )}
        </div>
      )}
    </div>
  );
}
