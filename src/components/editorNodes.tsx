import { useEffect, useState } from "react";
import {
  mergeAttributes,
  Node,
  NodeViewContent,
  NodeViewWrapper,
  ReactNodeViewRenderer,
  type NodeViewProps,
} from "@tiptap/react";
import { ChevronDown, ChevronRight, Image as ImageIcon, Maximize2, Trash2 } from "lucide-react";
import { api, isTauriRuntime } from "../api";
import { useI18n } from "../i18n";
import type { EntityListItem } from "../types";
import { EmbedObjectCard } from "./EmbedObjectCard";

// In-memory cache for Tauri base64 data URLs so inline images don't flicker on re-render
const imageSrcCache = new Map<string, string>();

export function primeInlineImageCache(attachmentId: string, dataUrl: string): void {
  imageSrcCache.set(attachmentId, dataUrl);
}

// ==================== Clickable @-Mention Node ====================

export interface SeshatMentionOptions {
  onSelectEntity?: (entityId: string) => void;
  getEntities?: () => EntityListItem[];
}

function hasDecorationSpec(
  decorations: NodeViewProps["decorations"],
  key: "noteSearchMatch" | "noteSearchActive",
): boolean {
  if (!Array.isArray(decorations)) return false;
  return decorations.some((d) => Boolean((d as { spec?: Record<string, unknown> })?.spec?.[key]));
}

function MentionNodeView({ node, extension, decorations }: NodeViewProps) {
  const { tx } = useI18n();
  const opts = extension.options as SeshatMentionOptions;
  const id = String(node.attrs.id ?? "");
  const fallbackLabel = String(node.attrs.label ?? tx("Objekt", "Object"));
  const fallbackIcon = String(node.attrs.icon ?? "📄");

  const live = opts.getEntities?.().find((e) => e.id === id);
  const label = live?.title ?? fallbackLabel;
  const icon = live?.icon ?? fallbackIcon;
  const isSearchMatch = hasDecorationSpec(decorations, "noteSearchMatch");
  const isSearchActive = hasDecorationSpec(decorations, "noteSearchActive");
  const chipClass = isSearchActive
    ? "editor-mention-chip note-find-match note-find-match-active"
    : isSearchMatch
      ? "editor-mention-chip note-find-match"
      : "editor-mention-chip";

  return (
    <NodeViewWrapper as="span" className="editor-mention-wrap" contentEditable={false}>
      <button
        type="button"
        className={chipClass}
        onMouseDown={(e) => {
          e.preventDefault();
          e.stopPropagation();
        }}
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          if (id) opts.onSelectEntity?.(id);
        }}
        title={tx(`Zu „${label}“ springen`, `Jump to "${label}"`)}
      >
        <span className="editor-mention-icon">{icon}</span>
        <span>{label}</span>
      </button>
    </NodeViewWrapper>
  );
}

export const SeshatMentionNode = Node.create<SeshatMentionOptions>({
  name: "seshatMention",
  group: "inline",
  inline: true,
  atom: true,
  selectable: true,

  addOptions() {
    return {
      onSelectEntity: undefined,
      getEntities: undefined,
    };
  },

  addAttributes() {
    return {
      id: { default: "" },
      label: { default: "" },
      icon: { default: "📄" },
    };
  },

  parseHTML() {
    return [{ tag: 'span[data-type="seshat-mention"]' }];
  },

  renderHTML({ HTMLAttributes }) {
    return [
      "span",
      mergeAttributes(HTMLAttributes, { "data-type": "seshat-mention" }),
      `${HTMLAttributes.icon ?? "📄"} ${HTMLAttributes.label ?? ""}`,
    ];
  },

  renderText({ node }) {
    return `@${node.attrs.label ?? ""}`;
  },

  addNodeView() {
    return ReactNodeViewRenderer(MentionNodeView);
  },
});

// ==================== Inline Photo / Image Block Node ====================

export interface SeshatImageOptions {
  onPreviewImage?: (src: string, filename: string, caption: string) => void;
}

function ImageNodeView({ node, updateAttributes, deleteNode, extension, decorations }: NodeViewProps) {
  const { tx } = useI18n();
  const opts = extension.options as SeshatImageOptions;
  const attachmentId = String(node.attrs.attachmentId ?? "");
  const filename = String(node.attrs.filename ?? tx("Foto", "Photo"));
  const caption = String(node.attrs.caption ?? "");
  const isSearchMatch = hasDecorationSpec(decorations, "noteSearchMatch");
  const isSearchActive = hasDecorationSpec(decorations, "noteSearchActive");
  const blockClass = isSearchActive
    ? "editor-image-block note-find-match note-find-match-active"
    : isSearchMatch
      ? "editor-image-block note-find-match"
      : "editor-image-block";

  const isDesktop = isTauriRuntime();
  const [src, setSrc] = useState<string | null>(() => {
    if (!attachmentId) return null;
    if (!isDesktop) return api.getWebAttachmentUrl(attachmentId);
    return imageSrcCache.get(attachmentId) ?? null;
  });
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!attachmentId) return;
    if (!isDesktop) {
      setSrc(api.getWebAttachmentUrl(attachmentId));
      return;
    }
    const cached = imageSrcCache.get(attachmentId);
    if (cached) {
      setSrc(cached);
      return;
    }
    let cancelled = false;
    api
      .getAttachmentData(attachmentId)
      .then((data) => {
        if (cancelled) return;
        const url = `data:${data.meta.mimeType};base64,${data.dataBase64}`;
        imageSrcCache.set(attachmentId, url);
        setSrc(url);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [attachmentId, isDesktop]);

  return (
    <NodeViewWrapper className={blockClass} contentEditable={false}>
      <div className="editor-image-frame">
        {src && !failed ? (
          <img
            src={src}
            alt={caption || filename}
            className="editor-image-el"
            onClick={() => opts.onPreviewImage?.(src, filename, caption)}
          />
        ) : (
          <div className="editor-image-loading">
            <ImageIcon size={22} />
            <span>
              {failed
                ? tx(`Bild „${filename}“ nicht gefunden`, `Image "${filename}" not found`)
                : tx(`Lade ${filename}…`, `Loading ${filename}…`)}
            </span>
          </div>
        )}
        <div className="editor-image-overlay">
          {src && !failed && (
            <button
              type="button"
              className="editor-image-action"
              title={tx("Groß anzeigen", "View full size")}
              aria-label={tx("Groß anzeigen", "View full size")}
              onClick={() => opts.onPreviewImage?.(src, filename, caption)}
            >
              <Maximize2 size={14} />
            </button>
          )}
          <button
            type="button"
            className="editor-image-action editor-image-action-danger"
            title={tx("Bildblock aus Dokument entfernen", "Remove image block from document")}
            aria-label={tx("Bildblock entfernen", "Remove image block")}
            onClick={() => deleteNode()}
          >
            <Trash2 size={14} />
          </button>
        </div>
      </div>
      <input
        className="editor-image-caption"
        value={caption}
        placeholder={tx(
          `${filename} — Bildunterschrift hinzufügen…`,
          `${filename} — Add a caption…`,
        )}
        onChange={(e) => updateAttributes({ caption: e.target.value })}
        onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={(e) => e.stopPropagation()}
      />
    </NodeViewWrapper>
  );
}

export const SeshatImageNode = Node.create<SeshatImageOptions>({
  name: "seshatImage",
  group: "block",
  atom: true,
  draggable: true,
  selectable: true,

  addOptions() {
    return {
      onPreviewImage: undefined,
    };
  },

  addAttributes() {
    return {
      attachmentId: { default: "" },
      filename: { default: "" },
      caption: { default: "" },
    };
  },

  parseHTML() {
    return [{ tag: 'figure[data-type="seshat-image"]' }];
  },

  renderHTML({ HTMLAttributes }) {
    return ["figure", mergeAttributes(HTMLAttributes, { "data-type": "seshat-image" })];
  },

  addNodeView() {
    return ReactNodeViewRenderer(ImageNodeView);
  },
});

// ==================== Collapsible Toggle Block Node ====================

function ToggleNodeView({ node, updateAttributes, deleteNode }: NodeViewProps) {
  const { tx } = useI18n();
  const summary = String(node.attrs.summary ?? "");
  const isOpen = node.attrs.open !== false;

  return (
    <NodeViewWrapper className="editor-toggle-block" data-open={isOpen ? "true" : "false"}>
      <div className="editor-toggle-head" contentEditable={false}>
        <button
          type="button"
          className="editor-toggle-btn"
          onClick={() => updateAttributes({ open: !isOpen })}
          title={isOpen ? tx("Einklappen", "Collapse") : tx("Ausklappen", "Expand")}
          aria-expanded={isOpen}
        >
          {isOpen ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
        </button>
        <input
          className="editor-toggle-summary"
          value={summary}
          placeholder={tx("Toggle-Überschrift…", "Toggle heading…")}
          onChange={(e) => updateAttributes({ summary: e.target.value })}
          onMouseDown={(e) => e.stopPropagation()}
          onKeyDown={(e) => e.stopPropagation()}
        />
        <button
          type="button"
          className="editor-block-inline-del"
          title={tx("Toggle-Block entfernen", "Remove toggle block")}
          aria-label={tx("Toggle-Block entfernen", "Remove toggle block")}
          onClick={() => deleteNode()}
        >
          <Trash2 size={13} />
        </button>
      </div>
      <div className="editor-toggle-body" style={{ display: isOpen ? undefined : "none" }}>
        <NodeViewContent className="editor-toggle-content" />
      </div>
    </NodeViewWrapper>
  );
}

export const SeshatToggleNode = Node.create({
  name: "seshatToggle",
  group: "block",
  content: "block+",
  defining: true,

  addAttributes() {
    return {
      summary: { default: "" },
      open: { default: true },
    };
  },

  parseHTML() {
    return [
      {
        tag: 'details[data-type="seshat-toggle"]',
        getAttrs: (el) => {
          const dom = el as HTMLElement;
          return {
            summary: dom.getAttribute("data-summary") ?? "",
            open: dom.hasAttribute("open"),
          };
        },
      },
    ];
  },

  renderHTML({ HTMLAttributes }) {
    return [
      "details",
      mergeAttributes(
        {
          "data-type": "seshat-toggle",
          "data-summary": HTMLAttributes.summary ?? "",
          ...(HTMLAttributes.open !== false ? { open: "open" } : {}),
        },
      ),
      0,
    ];
  },

  addNodeView() {
    return ReactNodeViewRenderer(ToggleNodeView);
  },
});

// ==================== Callout / Highlight Box Node ====================

export type CalloutTone = "info" | "tip" | "warning" | "note";

const CALLOUT_TONES: { tone: CalloutTone; emoji: string; labelDe: string; labelEn: string }[] = [
  { tone: "info", emoji: "ℹ️", labelDe: "Info", labelEn: "Info" },
  { tone: "tip", emoji: "💡", labelDe: "Tipp", labelEn: "Tip" },
  { tone: "warning", emoji: "⚠️", labelDe: "Warnung", labelEn: "Warning" },
  { tone: "note", emoji: "📌", labelDe: "Hinweis", labelEn: "Note" },
];

function CalloutNodeView({ node, updateAttributes, deleteNode }: NodeViewProps) {
  const { tx } = useI18n();
  const rawTone = String(node.attrs.tone ?? "info") as CalloutTone;
  const activeTone = CALLOUT_TONES.find((t) => t.tone === rawTone) ?? CALLOUT_TONES[0];
  const emoji = String(node.attrs.emoji || activeTone.emoji);

  const cycleTone = () => {
    const idx = CALLOUT_TONES.findIndex((t) => t.tone === activeTone.tone);
    const next = CALLOUT_TONES[(idx + 1) % CALLOUT_TONES.length];
    updateAttributes({ tone: next.tone, emoji: next.emoji });
  };

  return (
    <NodeViewWrapper className="editor-callout-block" data-tone={activeTone.tone}>
      <div className="editor-callout-gutter" contentEditable={false}>
        <button
          type="button"
          className="editor-callout-tone-btn"
          onClick={cycleTone}
          title={tx(
            `${activeTone.labelDe} — klicken zum Wechseln (Info / Tipp / Warnung / Hinweis)`,
            `${activeTone.labelEn} — click to cycle (Info / Tip / Warning / Note)`,
          )}
        >
          <span>{emoji}</span>
        </button>
      </div>
      <NodeViewContent className="editor-callout-content" />
      <button
        type="button"
        className="editor-block-inline-del editor-callout-del"
        contentEditable={false}
        title={tx("Callout entfernen", "Remove callout")}
        aria-label={tx("Callout entfernen", "Remove callout")}
        onClick={() => deleteNode()}
      >
        <Trash2 size={13} />
      </button>
    </NodeViewWrapper>
  );
}

export const SeshatCalloutNode = Node.create({
  name: "seshatCallout",
  group: "block",
  content: "block+",
  defining: true,

  addAttributes() {
    return {
      tone: { default: "info" },
      emoji: { default: "💡" },
    };
  },

  parseHTML() {
    return [
      {
        tag: 'aside[data-type="seshat-callout"]',
        getAttrs: (el) => {
          const dom = el as HTMLElement;
          return {
            tone: dom.getAttribute("data-tone") ?? "info",
            emoji: dom.getAttribute("data-emoji") ?? "💡",
          };
        },
      },
    ];
  },

  renderHTML({ HTMLAttributes }) {
    return [
      "aside",
      mergeAttributes({
        "data-type": "seshat-callout",
        "data-tone": HTMLAttributes.tone ?? "info",
        "data-emoji": HTMLAttributes.emoji ?? "💡",
      }),
      0,
    ];
  },

  addNodeView() {
    return ReactNodeViewRenderer(CalloutNodeView);
  },
});

// ==================== Live Embedded Object Card (Single Source of Truth) ====================

export interface SeshatEmbedOptions {
  onSelectEntity?: (entityId: string) => void;
  getEntities?: () => EntityListItem[];
  onMutated?: () => void;
}

// One-shot autofocus registry so newly created inline embeds immediately focus their message editor
const pendingAutoFocusEmbedIds = new Set<string>();

export function markEmbedForAutoFocus(entityId: string): void {
  pendingAutoFocusEmbedIds.add(entityId);
}

function EmbedNodeView({ node, updateAttributes, deleteNode, extension }: NodeViewProps) {
  const opts = extension.options as SeshatEmbedOptions;
  const entityId = String(node.attrs.entityId ?? "");
  const title = String(node.attrs.title ?? "Objekt");
  const icon = String(node.attrs.icon ?? "📄");
  const collapsed = Boolean(node.attrs.collapsed);

  const [shouldAutoFocus] = useState<boolean>(() => {
    if (entityId && pendingAutoFocusEmbedIds.has(entityId)) {
      pendingAutoFocusEmbedIds.delete(entityId);
      return true;
    }
    return false;
  });

  return (
    <NodeViewWrapper className="editor-embed-wrap" contentEditable={false}>
      <EmbedObjectCard
        entityId={entityId}
        fallbackTitle={title}
        fallbackIcon={icon}
        collapsed={collapsed}
        autoFocus={shouldAutoFocus}
        allEntities={opts.getEntities?.() ?? []}
        onToggleCollapsed={() => updateAttributes({ collapsed: !collapsed })}
        onDeleteEmbed={() => deleteNode()}
        onSelectEntity={(id) => opts.onSelectEntity?.(id)}
        onMutated={() => opts.onMutated?.()}
      />
    </NodeViewWrapper>
  );
}

export const SeshatEmbedNode = Node.create<SeshatEmbedOptions>({
  name: "seshatEmbed",
  group: "block",
  atom: true,
  draggable: true,
  selectable: true,

  addOptions() {
    return {
      onSelectEntity: undefined,
      getEntities: undefined,
      onMutated: undefined,
    };
  },

  addAttributes() {
    return {
      entityId: { default: "" },
      title: { default: "" },
      icon: { default: "📄" },
      collapsed: { default: false },
    };
  },

  parseHTML() {
    return [
      {
        tag: 'div[data-type="seshat-embed"]',
        getAttrs: (el) => {
          const dom = el as HTMLElement;
          return {
            entityId: dom.getAttribute("data-entity-id") ?? "",
            title: dom.getAttribute("data-title") ?? "",
            icon: dom.getAttribute("data-icon") ?? "📄",
            collapsed: dom.getAttribute("data-collapsed") === "true",
          };
        },
      },
    ];
  },

  renderHTML({ HTMLAttributes }) {
    return [
      "div",
      mergeAttributes({
        "data-type": "seshat-embed",
        "data-entity-id": HTMLAttributes.entityId ?? "",
        "data-title": HTMLAttributes.title ?? "",
        "data-icon": HTMLAttributes.icon ?? "📄",
        "data-collapsed": HTMLAttributes.collapsed ? "true" : "false",
      }),
    ];
  },

  addNodeView() {
    return ReactNodeViewRenderer(EmbedNodeView);
  },
});
