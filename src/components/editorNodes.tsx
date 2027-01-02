import { useEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from "react";
import {
  InputRule,
  mergeAttributes,
  Node,
  NodeViewContent,
  NodeViewWrapper,
  ReactNodeViewRenderer,
  type NodeViewProps,
} from "@tiptap/react";
import {
  Check,
  ChevronDown,
  ChevronRight,
  Code2,
  Columns2,
  Copy,
  CornerDownLeft,
  Eye,
  EyeOff,
  GitBranch,
  Image as ImageIcon,
  Loader2,
  Maximize2,
  Pencil,
  ScanText,
  Sigma,
  Sparkles,
  Trash2,
  X,
  Zap,
} from "lucide-react";
import { api, isTauriRuntime } from "../api";
import { useI18n } from "../i18n";
import type { AttachmentMeta, EntityListItem, OcrAttachmentResult, PredicateDef } from "../types";
import { formatNumber, parseNumericFactInput, toLocalDayKey } from "../utils/format";
import { formatRatingStars, htmlInputTypeForValueType } from "../utils/valueTypes";
import { EmbedObjectCard } from "./EmbedObjectCard";
import { MathFormula } from "./MathFormula";
import { MermaidDiagram } from "./MermaidDiagram";
import { QueryBlockNodeView } from "./QueryBlockNodeView";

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
      id: {
        default: "",
        parseHTML: (el) => el.getAttribute("data-id") || el.getAttribute("id") || "",
        renderHTML: (attrs) => (attrs.id ? { "data-id": attrs.id } : {}),
      },
      label: {
        default: "",
        parseHTML: (el) => el.getAttribute("data-label") || el.getAttribute("label") || "",
        renderHTML: (attrs) => (attrs.label ? { "data-label": attrs.label } : {}),
      },
      icon: {
        default: "📄",
        parseHTML: (el) => el.getAttribute("data-icon") || el.getAttribute("icon") || "📄",
        renderHTML: (attrs) => (attrs.icon ? { "data-icon": attrs.icon } : {}),
      },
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

export interface InlineImagePreviewInfo {
  attachmentId: string;
  src: string;
  filename: string;
  caption: string;
}

export interface SeshatImageOptions {
  onPreviewImage?: (info: InlineImagePreviewInfo) => void;
  getAttachmentMeta?: (attachmentId: string) => AttachmentMeta | undefined;
  onOcrImage?: (attachmentId: string, forceAi?: boolean) => Promise<OcrAttachmentResult>;
  onInsertTextAfterImage?: (attachmentId: string, text: string) => void;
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

  // OCR state for this inline image
  const [localOcrText, setLocalOcrText] = useState<string | null>(null);
  const [ocrMethod, setOcrMethod] = useState<string | null>(null);
  const [ocrOpen, setOcrOpen] = useState(false);
  const [ocrBusy, setOcrBusy] = useState(false);
  const [ocrError, setOcrError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number } | null>(null);
  const ctxMenuRef = useRef<HTMLDivElement | null>(null);

  const metaExtracted = opts.getAttachmentMeta?.(attachmentId)?.extractedText?.trim() ?? "";
  const extractedText = (localOcrText ?? metaExtracted).trim();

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
        if (data.meta.extractedText?.trim()) {
          setLocalOcrText((prev) => prev ?? data.meta.extractedText!.trim());
        }
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [attachmentId, isDesktop]);

  useEffect(() => {
    if (!ctxMenu) return;
    const onPointerDown = (e: MouseEvent) => {
      if (ctxMenuRef.current && !ctxMenuRef.current.contains(e.target as globalThis.Node)) {
        setCtxMenu(null);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setCtxMenu(null);
    };
    const onScroll = () => setCtxMenu(null);
    document.addEventListener("mousedown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      document.removeEventListener("mousedown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [ctxMenu]);

  const runOcr = async (forceAi = false, insertAfter = false) => {
    if (!attachmentId || ocrBusy) return;
    setCtxMenu(null);
    setOcrError(null);
    setOcrBusy(true);
    try {
      const res = opts.onOcrImage
        ? await opts.onOcrImage(attachmentId, forceAi)
        : await api.ocrAttachment(attachmentId, forceAi);
      const text = res.text.trim();
      setLocalOcrText(text);
      setOcrMethod(res.method);
      if (insertAfter && text) {
        opts.onInsertTextAfterImage?.(attachmentId, text);
      } else {
        setOcrOpen(true);
      }
    } catch (err) {
      setOcrError(err instanceof Error ? err.message : String(err));
      setOcrOpen(true);
    } finally {
      setOcrBusy(false);
    }
  };

  const handleCopyOcr = async () => {
    if (!extractedText) return;
    setCtxMenu(null);
    try {
      await navigator.clipboard.writeText(extractedText);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  const handleInsertBelow = () => {
    setCtxMenu(null);
    if (extractedText) {
      opts.onInsertTextAfterImage?.(attachmentId, extractedText);
    } else {
      void runOcr(false, true);
    }
  };

  const handleContextMenu = (e: ReactMouseEvent) => {
    if (!attachmentId) return;
    e.preventDefault();
    e.stopPropagation();
    const menuW = 260;
    const menuH = 260;
    const x = Math.max(8, Math.min(e.clientX, window.innerWidth - menuW));
    const y = Math.max(8, Math.min(e.clientY, window.innerHeight - menuH));
    setCtxMenu({ x, y });
  };

  const methodBadge =
    ocrMethod === "tesseract-local"
      ? tx("Lokal (Tesseract)", "Local (Tesseract)")
      : ocrMethod?.startsWith("ai-ocr:")
        ? tx("KI-OCR", "AI-OCR")
        : null;

  return (
    <NodeViewWrapper className={blockClass} contentEditable={false}>
      <div className="editor-image-frame" onContextMenu={handleContextMenu}>
        {src && !failed ? (
          <img
            src={src}
            alt={caption || filename}
            className="editor-image-el"
            onClick={() =>
              opts.onPreviewImage?.({ attachmentId, src, filename, caption })
            }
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

        {/* Compact indexed-text indicator in top-left corner */}
        {extractedText && !ocrOpen && (
          <button
            type="button"
            className="editor-image-ocr-badge"
            title={tx(
              "Erkannten Text anzeigen (Rechtsklick für weitere OCR-Optionen)",
              "Show recognized text (right-click for more OCR options)",
            )}
            onClick={(e) => {
              e.stopPropagation();
              setOcrOpen(true);
            }}
          >
            <ScanText size={12} />
            <span>{tx("Text", "Text")}</span>
          </button>
        )}

        <div className="editor-image-overlay">
          {attachmentId && !failed && (
            <button
              type="button"
              className="editor-image-action"
              data-has-text={Boolean(extractedText) || undefined}
              disabled={ocrBusy}
              title={
                ocrBusy
                  ? tx("Erkenne Text…", "Recognizing text…")
                  : extractedText
                    ? tx("Erkannten Text ein-/ausblenden (Rechtsklick für KI-OCR)", "Toggle recognized text (right-click for AI-OCR)")
                    : tx("Text aus Bild erkennen (OCR · Rechtsklick für mehr)", "Recognize text in image (OCR · right-click for more)")
              }
              aria-label={tx("Text erkennen (OCR)", "Recognize text (OCR)")}
              onClick={(e) => {
                e.stopPropagation();
                if (extractedText) {
                  setOcrOpen((v) => !v);
                } else {
                  void runOcr(false, false);
                }
              }}
            >
              {ocrBusy ? <Loader2 size={14} className="spin" /> : <ScanText size={14} />}
            </button>
          )}
          {src && !failed && (
            <button
              type="button"
              className="editor-image-action"
              title={tx("Groß anzeigen", "View full size")}
              aria-label={tx("Groß anzeigen", "View full size")}
              onClick={() =>
                opts.onPreviewImage?.({ attachmentId, src, filename, caption })
              }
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

      {/* Collapsible Recognized Text Panel directly below image */}
      {(ocrOpen || ocrError) && (
        <div
          className="editor-image-ocr-panel"
          onMouseDown={(e) => e.stopPropagation()}
          onKeyDown={(e) => e.stopPropagation()}
        >
          <div className="editor-image-ocr-head">
            <span className="editor-image-ocr-title">
              <ScanText size={13} />
              <span>{tx("Erkannter Text", "Recognized text")}</span>
              {methodBadge && <span className="mode-badge">{methodBadge}</span>}
            </span>
            <div className="editor-image-ocr-actions">
              {extractedText && (
                <>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => void handleCopyOcr()}
                    title={tx("Text in Zwischenablage kopieren", "Copy text to clipboard")}
                  >
                    {copied ? <Check size={12} /> : <Copy size={12} />}
                    <span>{copied ? tx("Kopiert", "Copied") : tx("Kopieren", "Copy")}</span>
                  </button>
                  {opts.onInsertTextAfterImage && (
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={handleInsertBelow}
                      title={tx("Als bearbeitbaren Text unter dem Bild einfügen", "Insert as editable text below image")}
                    >
                      <CornerDownLeft size={12} />
                      <span>{tx("Unter Bild einfügen", "Insert below")}</span>
                    </button>
                  )}
                </>
              )}
              <button
                type="button"
                className="btn btn-sm"
                disabled={ocrBusy}
                onClick={() => void runOcr(true, false)}
                title={tx(
                  "Mit KI-OCR verfeinern (ideal für Handschrift, Tabellen & schwierige Fotos)",
                  "Refine with AI-OCR (ideal for handwriting, tables & difficult photos)",
                )}
              >
                {ocrBusy ? <Loader2 size={12} className="spin" /> : <Sparkles size={12} />}
                <span>{tx("KI-OCR", "AI-OCR")}</span>
              </button>
              <button
                type="button"
                className="icon-btn"
                onClick={() => {
                  setOcrOpen(false);
                  setOcrError(null);
                }}
                title={tx("Ausblenden", "Hide")}
                aria-label={tx("Ausblenden", "Hide")}
              >
                <X size={13} />
              </button>
            </div>
          </div>

          {ocrError && (
            <div className="sync-banner" data-kind="err" style={{ marginBlockStart: "0.45rem" }}>
              <span>{ocrError}</span>
            </div>
          )}

          {ocrBusy && !extractedText && (
            <div className="editor-image-ocr-busy">
              <Loader2 size={14} className="spin" />
              <span>{tx("Erkenne Text aus Bild…", "Recognizing text from image…")}</span>
            </div>
          )}

          {extractedText && <pre className="editor-image-ocr-text">{extractedText}</pre>}
        </div>
      )}

      {/* Right-click context menu on the image */}
      {ctxMenu && (
        <div
          ref={ctxMenuRef}
          className="editor-image-ctx-menu"
          style={{ left: `${ctxMenu.x}px`, top: `${ctxMenu.y}px` }}
          role="menu"
          onMouseDown={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            className="editor-image-ctx-item"
            role="menuitem"
            disabled={ocrBusy}
            onClick={() => void runOcr(false, false)}
          >
            <ScanText size={14} />
            <span>
              {extractedText
                ? tx("Text erneut erkennen (Lokal)", "Re-recognize text (Local)")
                : tx("Text erkennen (OCR)", "Recognize text (OCR)")}
            </span>
          </button>
          <button
            type="button"
            className="editor-image-ctx-item"
            role="menuitem"
            disabled={ocrBusy}
            onClick={() => void runOcr(true, false)}
          >
            <Sparkles size={14} />
            <span>{tx("Mit KI-OCR verfeinern", "Refine with AI-OCR")}</span>
          </button>
          {opts.onInsertTextAfterImage && (
            <button
              type="button"
              className="editor-image-ctx-item"
              role="menuitem"
              disabled={ocrBusy}
              onClick={handleInsertBelow}
            >
              <CornerDownLeft size={14} />
              <span>
                {extractedText
                  ? tx("Erkannten Text unter Bild einfügen", "Insert recognized text below image")
                  : tx("Text erkennen & unter Bild einfügen", "Recognize text & insert below")}
              </span>
            </button>
          )}
          {extractedText && (
            <>
              <div className="editor-image-ctx-sep" />
              <button
                type="button"
                className="editor-image-ctx-item"
                role="menuitem"
                onClick={() => void handleCopyOcr()}
              >
                <Copy size={14} />
                <span>{tx("Erkannten Text kopieren", "Copy recognized text")}</span>
              </button>
              <button
                type="button"
                className="editor-image-ctx-item"
                role="menuitem"
                onClick={() => {
                  setCtxMenu(null);
                  setOcrOpen((v) => !v);
                }}
              >
                {ocrOpen ? <EyeOff size={14} /> : <Eye size={14} />}
                <span>
                  {ocrOpen
                    ? tx("Erkannten Text ausblenden", "Hide recognized text")
                    : tx("Erkannten Text anzeigen", "Show recognized text")}
                </span>
              </button>
            </>
          )}
          {src && !failed && (
            <>
              <div className="editor-image-ctx-sep" />
              <button
                type="button"
                className="editor-image-ctx-item"
                role="menuitem"
                onClick={() => {
                  setCtxMenu(null);
                  opts.onPreviewImage?.({ attachmentId, src, filename, caption });
                }}
              >
                <Maximize2 size={14} />
                <span>{tx("Groß anzeigen", "View full size")}</span>
              </button>
            </>
          )}
        </div>
      )}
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
      getAttachmentMeta: undefined,
      onOcrImage: undefined,
      onInsertTextAfterImage: undefined,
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
  onFlushHostSave?: () => Promise<void>;
  onRelocated?: (newDayKey: string) => void;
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
        onFlushHostSave={() => opts.onFlushHostSave?.() ?? Promise.resolve()}
        onRelocated={(dayKey) => opts.onRelocated?.(dayKey)}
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
      onFlushHostSave: undefined,
      onRelocated: undefined,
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

// ==================== Inline Planned Measurement / Fact Input Node (@Obj #Prop) ====================

export interface SeshatFactInputOptions {
  getEntities?: () => EntityListItem[];
  getPredicates?: () => PredicateDef[];
  getContextDayKey?: () => string | null;
  onSelectEntity?: (entityId: string) => void;
  onFactRecorded?: () => void;
}

function buildObservedAtForDay(dayKey: string | null | undefined): string {
  const now = new Date();
  if (dayKey && /^\d{4}-\d{2}-\d{2}$/.test(dayKey.trim())) {
    const trimmed = dayKey.trim();
    if (trimmed === toLocalDayKey(now)) {
      return now.toISOString();
    }
    const [y, m, d] = trimmed.split("-").map(Number);
    const noon = new Date(y, m - 1, d, 12, 0, 0);
    if (!Number.isNaN(noon.getTime())) {
      return noon.toISOString();
    }
  }
  return now.toISOString();
}

function FactInputNodeView({
  node,
  extension,
  editor,
  getPos,
  updateAttributes,
}: NodeViewProps) {
  const { tx } = useI18n();
  const opts = extension.options as SeshatFactInputOptions;
  const entityId = String(node.attrs.entityId ?? "");
  const predicateId = String(node.attrs.predicateId ?? "");
  const liveEntity = opts.getEntities?.().find((e) => e.id === entityId);
  const livePred = opts.getPredicates?.().find((p) => p.id === predicateId);

  const entityTitle = liveEntity?.title ?? String(node.attrs.entityTitle ?? "");
  const entityIcon = liveEntity?.icon ?? String(node.attrs.entityIcon ?? "📄");
  const predicateTitle = livePred?.title ?? String(node.attrs.predicateTitle ?? tx("Wert", "Value"));
  const predicateIcon = livePred?.icon ?? String(node.attrs.predicateIcon ?? "⚡");
  const unit = livePred?.unit ?? String(node.attrs.unit ?? "");
  const valueType = livePred?.valueType ?? String(node.attrs.valueType ?? "number");
  const recordedValue = String(node.attrs.recordedValue ?? "");
  const recordedNote = String(node.attrs.recordedNote ?? "");
  const recordedFactId = String(node.attrs.recordedFactId ?? "");

  const hasRecorded = Boolean(recordedValue || recordedNote);
  const [editing, setEditing] = useState(!hasRecorded);
  const [draft, setDraft] = useState(recordedValue);
  const [noteDraft, setNoteDraft] = useState(recordedNote);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement | null>(null);

  const isText = valueType === "text";
  const isNumber = valueType === "number";

  useEffect(() => {
    if (!recordedValue && !recordedNote) {
      setEditing(true);
    } else {
      setDraft(recordedValue);
      setNoteDraft(recordedNote);
    }
  }, [recordedValue, recordedNote]);

  useEffect(() => {
    if (editing && isText && inputRef.current instanceof HTMLTextAreaElement) {
      const ta = inputRef.current;
      ta.style.height = "auto";
      ta.style.height = `${Math.max(46, ta.scrollHeight)}px`;
    }
  }, [editing, isText, draft]);

  const canCommit = isNumber
    ? Boolean(draft.trim() || noteDraft.trim())
    : Boolean(draft.trim());

  const handleCommit = async () => {
    if (!canCommit || saving || !entityId || !predicateId) return;
    setErr(null);

    let valueNumber: number | undefined;
    let valueText: string | undefined;
    let valueBool: boolean | undefined;
    let note: string | undefined;
    let displayValue = "";
    let displayNote = "";

    if (valueType === "number") {
      const parsed = parseNumericFactInput(draft, noteDraft, unit);
      if (parsed.valueNumber === undefined && !parsed.note) {
        setErr(tx("Bitte Zahl oder Notiz eingeben", "Please enter a number or note"));
        return;
      }
      valueNumber = parsed.valueNumber;
      note = parsed.note;
      displayValue = valueNumber !== undefined ? formatNumber(valueNumber) : "";
      displayNote = note ?? "";
    } else if (valueType === "rating") {
      const n = Math.max(1, Math.min(5, Math.round(Number(draft) || 0)));
      if (n <= 0) {
        setErr(tx("Bitte 1–5 eingeben", "Please enter 1–5"));
        return;
      }
      valueNumber = n;
      displayValue = `${formatRatingStars(n)} (${n}/5)`;
      note = noteDraft.trim() || undefined;
      displayNote = note ?? "";
    } else if (valueType === "boolean") {
      const trimmed = draft.trim();
      if (trimmed !== "true" && trimmed !== "false") return;
      valueBool = trimmed === "true";
      displayValue = valueBool ? tx("Ja", "Yes") : tx("Nein", "No");
    } else {
      const trimmed = draft.trim();
      if (!trimmed) return;
      valueText = trimmed;
      displayValue = trimmed;
      note = noteDraft.trim() || undefined;
      displayNote = note ?? "";
    }

    setSaving(true);
    try {
      const dayKey = opts.getContextDayKey?.() ?? null;
      const observedAt = buildObservedAtForDay(dayKey);

      let savedFact;
      if (recordedFactId) {
        try {
          savedFact = await api.updateFact({
            factId: recordedFactId,
            valueNumber: valueNumber ?? null,
            valueText: valueText ?? null,
            valueBool: valueBool ?? null,
            note: note ?? null,
          });
        } catch {
          savedFact = await api.recordFact({
            subjectId: entityId,
            predicateId,
            valueNumber,
            valueText,
            valueBool,
            note,
            observedAt,
            supersedesFactId: recordedFactId,
          });
        }
      } else {
        savedFact = await api.recordFact({
          subjectId: entityId,
          predicateId,
          valueNumber,
          valueText,
          valueBool,
          note,
          observedAt,
        });
      }

      updateAttributes({
        recordedValue: displayValue,
        recordedNote: displayNote,
        recordedFactId: savedFact.id,
        recordedAt: savedFact.observedAt || observedAt,
      });
      setEditing(false);

      // Auto-check enclosing taskItem checkbox if still unchecked
      if (typeof getPos === "function") {
        const pos = getPos();
        if (typeof pos === "number") {
          try {
            const $pos = editor.state.doc.resolve(pos);
            for (let d = $pos.depth; d >= 1; d -= 1) {
              const ancestor = $pos.node(d);
              if (ancestor.type.name === "taskItem") {
                if (!ancestor.attrs.checked) {
                  const taskPos = $pos.before(d);
                  const tr = editor.state.tr.setNodeMarkup(taskPos, undefined, {
                    ...ancestor.attrs,
                    checked: true,
                  });
                  editor.view.dispatch(tr);
                }
                break;
              }
            }
          } catch {
            // ignore if node moved concurrently
          }
        }
      }

      opts.onFactRecorded?.();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };

  const openInlineEdit = () => {
    setDraft(
      valueType === "boolean"
        ? recordedValue === tx("Ja", "Yes") || recordedValue === "true"
          ? "true"
          : "false"
        : recordedValue,
    );
    setNoteDraft(recordedNote);
    setErr(null);
    setEditing(true);
    requestAnimationFrame(() => inputRef.current?.focus());
  };

  if (hasRecorded && !editing) {
    const summaryText = [
      recordedValue ? `${recordedValue}${unit && isNumber ? ` ${unit}` : ""}` : "",
      recordedNote,
    ]
      .filter(Boolean)
      .join(" · ");
    const isLongDisplay = isText || summaryText.length > 36;

    return (
      <NodeViewWrapper
        as="span"
        className="editor-fact-chip-wrap"
        data-multiline={isLongDisplay ? "true" : undefined}
        contentEditable={false}
      >
        <span
          className="editor-fact-chip editor-fact-chip-done"
          data-multiline={isLongDisplay ? "true" : undefined}
          title={tx(
            `${predicateTitle} für ${entityIcon} ${entityTitle}: ${summaryText} · Klick auf Stift zum Ändern`,
            `${predicateTitle} for ${entityIcon} ${entityTitle}: ${summaryText} · Click pencil to edit`,
          )}
          onDoubleClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            openInlineEdit();
          }}
        >
          <Check size={12} className="editor-fact-chip-check" />
          <span>{predicateIcon}</span>
          <span className="editor-fact-chip-label">{predicateTitle}:</span>
          {recordedValue && (
            <strong className="editor-fact-chip-val">
              {recordedValue}
              {unit && isNumber ? ` ${unit}` : ""}
            </strong>
          )}
          {recordedNote && (
            <span className="editor-fact-chip-note-val">
              {recordedValue ? `· ${recordedNote}` : recordedNote}
            </span>
          )}
          <button
            type="button"
            className="editor-fact-chip-edit"
            onMouseDown={(e) => {
              e.preventDefault();
              e.stopPropagation();
            }}
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              openInlineEdit();
            }}
            title={tx("Eintrag bearbeiten", "Edit recorded entry")}
            aria-label={tx("Eintrag bearbeiten", "Edit recorded entry")}
          >
            <Pencil size={11} />
          </button>
        </span>
      </NodeViewWrapper>
    );
  }

  return (
    <NodeViewWrapper
      as="span"
      className="editor-fact-chip-wrap"
      data-multiline={isText ? "true" : undefined}
      contentEditable={false}
    >
      <span
        className="editor-fact-chip editor-fact-chip-pending"
        data-multiline={isText ? "true" : undefined}
        title={
          err ??
          (isText
            ? tx(
                `„${predicateTitle}“ für ${entityIcon} ${entityTitle} eingeben (Enter zum Speichern, Umschalt+Enter für Zeilenumbruch)`,
                `Enter "${predicateTitle}" for ${entityIcon} ${entityTitle} (Enter to save, Shift+Enter for newline)`,
              )
            : tx(
                `„${predicateTitle}“ für ${entityIcon} ${entityTitle} erfassen — Zahl und/oder Notiz (Enter zum Speichern)`,
                `Record "${predicateTitle}" for ${entityIcon} ${entityTitle} — number and/or note (Enter to save)`,
              ))
        }
        onMouseDown={(e) => e.stopPropagation()}
        onClick={(e) => e.stopPropagation()}
      >
        <Zap size={12} className="editor-fact-chip-zap" />
        <span>{predicateIcon}</span>
        <span className="editor-fact-chip-label">{predicateTitle}:</span>
        {valueType === "boolean" ? (
          <select
            ref={(el) => {
              inputRef.current = el;
            }}
            className="editor-fact-chip-input"
            value={draft}
            disabled={saving}
            onMouseDown={(e) => e.stopPropagation()}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === "Enter") {
                e.preventDefault();
                void handleCommit();
              } else if (e.key === "Escape" && hasRecorded) {
                e.preventDefault();
                setEditing(false);
              }
            }}
            onChange={(e) => setDraft(e.target.value)}
            aria-label={`${predicateTitle} (${entityTitle})`}
          >
            <option value="">—</option>
            <option value="true">{tx("Ja", "Yes")}</option>
            <option value="false">{tx("Nein", "No")}</option>
          </select>
        ) : isText ? (
          <textarea
            ref={(el) => {
              inputRef.current = el;
            }}
            rows={2}
            className="editor-fact-chip-textarea"
            value={draft}
            disabled={saving}
            placeholder={tx(
              "Freitext eingeben… (Enter = Speichern, Umschalt+Enter = Zeilenumbruch)",
              "Enter free text… (Enter = Save, Shift+Enter = newline)",
            )}
            aria-label={`${predicateTitle} (${entityTitle})`}
            onMouseDown={(e) => e.stopPropagation()}
            onClick={(e) => e.stopPropagation()}
            onChange={(e) => {
              setDraft(e.target.value);
              if (err) setErr(null);
            }}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                void handleCommit();
              } else if (e.key === "Escape") {
                e.preventDefault();
                if (hasRecorded) {
                  setEditing(false);
                } else {
                  (e.currentTarget as HTMLTextAreaElement).blur();
                }
              }
            }}
          />
        ) : (
          <>
            <input
              ref={(el) => {
                inputRef.current = el;
              }}
              type={htmlInputTypeForValueType(valueType)}
              inputMode={isNumber || valueType === "rating" ? "decimal" : "text"}
              className="editor-fact-chip-input"
              data-wide={
                valueType === "date" || valueType === "time" || valueType === "datetime"
                  ? "true"
                  : undefined
              }
              value={draft}
              disabled={saving}
              placeholder={
                valueType === "rating"
                  ? "1–5"
                  : isNumber
                    ? tx("Wert…", "Value…")
                    : tx("Eingeben…", "Enter…")
              }
              aria-label={`${predicateTitle} (${entityTitle})`}
              onMouseDown={(e) => e.stopPropagation()}
              onClick={(e) => e.stopPropagation()}
              onChange={(e) => {
                setDraft(e.target.value);
                if (err) setErr(null);
              }}
              onKeyDown={(e) => {
                e.stopPropagation();
                if (e.key === "Enter") {
                  e.preventDefault();
                  void handleCommit();
                } else if (e.key === "Escape") {
                  e.preventDefault();
                  if (hasRecorded) {
                    setEditing(false);
                  } else {
                    (e.currentTarget as HTMLInputElement).blur();
                  }
                }
              }}
            />
            {unit && isNumber && (
              <span className="editor-fact-chip-unit">{unit}</span>
            )}
            {isNumber && (
              <input
                type="text"
                className="editor-fact-chip-note-input"
                value={noteDraft}
                disabled={saving}
                placeholder={tx("Notiz (optional)…", "Note (optional)…")}
                aria-label={tx(`Notiz zu ${predicateTitle}`, `Note for ${predicateTitle}`)}
                onMouseDown={(e) => e.stopPropagation()}
                onClick={(e) => e.stopPropagation()}
                onChange={(e) => {
                  setNoteDraft(e.target.value);
                  if (err) setErr(null);
                }}
                onKeyDown={(e) => {
                  e.stopPropagation();
                  if (e.key === "Enter") {
                    e.preventDefault();
                    void handleCommit();
                  } else if (e.key === "Escape") {
                    e.preventDefault();
                    if (hasRecorded) {
                      setEditing(false);
                    } else {
                      (e.currentTarget as HTMLInputElement).blur();
                    }
                  }
                }}
              />
            )}
          </>
        )}
        <button
          type="button"
          className="editor-fact-chip-save"
          disabled={saving || !canCommit}
          onMouseDown={(e) => {
            e.preventDefault();
            e.stopPropagation();
          }}
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            void handleCommit();
          }}
          title={tx("Protokollieren (Enter)", "Record fact (Enter)")}
          aria-label={tx("Protokollieren", "Record fact")}
        >
          {saving ? <Loader2 size={11} className="spin" /> : <Check size={12} />}
        </button>
        {hasRecorded && (
          <button
            type="button"
            className="editor-fact-chip-cancel"
            onMouseDown={(e) => {
              e.preventDefault();
              e.stopPropagation();
            }}
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              setEditing(false);
            }}
            aria-label={tx("Abbrechen", "Cancel")}
          >
            <X size={11} />
          </button>
        )}
        {err && <span className="editor-fact-chip-err">{err}</span>}
      </span>
    </NodeViewWrapper>
  );
}

export const SeshatFactInputNode = Node.create<SeshatFactInputOptions>({
  name: "seshatFactInput",
  group: "inline",
  inline: true,
  atom: true,
  selectable: true,

  addOptions() {
    return {
      getEntities: undefined,
      getPredicates: undefined,
      getContextDayKey: undefined,
      onSelectEntity: undefined,
      onFactRecorded: undefined,
    };
  },

  addAttributes() {
    return {
      entityId: { default: "" },
      entityTitle: { default: "" },
      entityIcon: { default: "📄" },
      predicateId: { default: "" },
      predicateTitle: { default: "" },
      predicateIcon: { default: "⚡" },
      unit: { default: "" },
      valueType: { default: "number" },
      recordedValue: { default: "" },
      recordedNote: { default: "" },
      recordedFactId: { default: "" },
      recordedAt: { default: "" },
    };
  },

  parseHTML() {
    return [{ tag: 'span[data-type="seshat-fact-input"]' }];
  },

  renderHTML({ HTMLAttributes }) {
    const valPart = HTMLAttributes.recordedValue
      ? `${HTMLAttributes.recordedValue}${HTMLAttributes.unit && HTMLAttributes.valueType === "number" ? ` ${HTMLAttributes.unit}` : ""}`
      : "";
    const notePart = HTMLAttributes.recordedNote ? String(HTMLAttributes.recordedNote) : "";
    const combined = [valPart, notePart].filter(Boolean).join(" · ");
    return [
      "span",
      mergeAttributes(HTMLAttributes, { "data-type": "seshat-fact-input" }),
      `${HTMLAttributes.predicateIcon ?? "⚡"} ${HTMLAttributes.predicateTitle ?? ""}${combined ? `: ${combined}` : ""}`,
    ];
  },

  addNodeView() {
    return ReactNodeViewRenderer(FactInputNodeView);
  },
});

// ==================== Interactive Mermaid Diagram Block ====================

const DEFAULT_MERMAID_CODE = `flowchart TD
    A[Start] --> B{Entscheidung}
    B -->|Ja| C[Aktion 1]
    B -->|Nein| D[Aktion 2]`;

const MERMAID_TEMPLATES: { id: string; labelDe: string; labelEn: string; code: string }[] = [
  {
    id: "flowchart",
    labelDe: "Flowchart",
    labelEn: "Flowchart",
    code: DEFAULT_MERMAID_CODE,
  },
  {
    id: "sequence",
    labelDe: "Sequenzdiagramm",
    labelEn: "Sequence diagram",
    code: `sequenceDiagram
    participant A as Nutzer
    participant B as Seshat
    A->>B: Anfrage senden
    B-->>A: Antwort anzeigen`,
  },
  {
    id: "mindmap",
    labelDe: "Mindmap",
    labelEn: "Mindmap",
    code: `mindmap
  root((Thema))
    Idee 1
      Detail A
      Detail B
    Idee 2
      Detail C`,
  },
  {
    id: "timeline",
    labelDe: "Timeline",
    labelEn: "Timeline",
    code: `timeline
    title Ablauf
    Phase 1 : Planung
    Phase 2 : Umsetzung
    Phase 3 : Review`,
  },
  {
    id: "state",
    labelDe: "Zustandsdiagramm",
    labelEn: "State diagram",
    code: `stateDiagram-v2
    [*] --> Entwurf
    Entwurf --> Aktiv : Freigeben
    Aktiv --> Erledigt : Abschließen
    Erledigt --> [*]`,
  },
  {
    id: "gantt",
    labelDe: "Gantt-Plan",
    labelEn: "Gantt chart",
    code: `gantt
    title Projektplan
    dateFormat YYYY-MM-DD
    section Phase 1
    Aufgabe A :a1, 2026-01-01, 5d
    Aufgabe B :after a1, 4d`,
  },
  {
    id: "er",
    labelDe: "ER-Diagramm",
    labelEn: "ER diagram",
    code: `erDiagram
    KUNDE ||--o{ AUFTRAG : erteilt
    AUFTRAG ||--|{ POSITION : enthaelt`,
  },
  {
    id: "pie",
    labelDe: "Kreisdiagramm",
    labelEn: "Pie chart",
    code: `pie title Verteilung
    "Kategorie A" : 45
    "Kategorie B" : 35
    "Kategorie C" : 20`,
  },
];

function MermaidNodeView({ node, updateAttributes, deleteNode, selected }: NodeViewProps) {
  const { tx } = useI18n();
  const code = String(node.attrs.code ?? "");
  const caption = String(node.attrs.caption ?? "");
  const rawMode = String(node.attrs.viewMode ?? "preview");
  const mode: "preview" | "split" | "code" =
    rawMode === "code" || rawMode === "split" ? rawMode : "preview";

  const [copied, setCopied] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    if ((mode === "code" || mode === "split") && textareaRef.current) {
      const ta = textareaRef.current;
      ta.style.height = "auto";
      ta.style.height = `${Math.max(120, Math.min(480, ta.scrollHeight))}px`;
    }
  }, [code, mode]);

  const handleCopyCode = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      // ignore clipboard errors
    }
  };

  return (
    <NodeViewWrapper
      className={selected ? "editor-mermaid-block is-selected" : "editor-mermaid-block"}
      contentEditable={false}
    >
      <div className="editor-mermaid-head" onMouseDown={(e) => e.stopPropagation()}>
        <span className="editor-mermaid-badge">
          <GitBranch size={13} />
          <span>Mermaid</span>
        </span>
        <input
          type="text"
          className="editor-mermaid-caption-input"
          value={caption}
          placeholder={tx("Titel / Beschriftung (optional)…", "Title / caption (optional)…")}
          aria-label={tx("Diagramm-Titel", "Diagram title")}
          onMouseDown={(e) => e.stopPropagation()}
          onKeyDown={(e) => e.stopPropagation()}
          onChange={(e) => updateAttributes({ caption: e.target.value })}
        />

        <div className="editor-mermaid-controls">
          <div className="prop-view-toggle" role="group" aria-label={tx("Ansicht", "View mode")}>
            <button
              type="button"
              className="prop-view-btn"
              data-active={mode === "preview"}
              onClick={() => updateAttributes({ viewMode: "preview" })}
              title={tx("Nur Diagramm anzeigen", "Preview only")}
            >
              <Eye size={13} />
            </button>
            <button
              type="button"
              className="prop-view-btn"
              data-active={mode === "split"}
              onClick={() => updateAttributes({ viewMode: "split" })}
              title={tx("Code & Live-Vorschau nebeneinander", "Split code & live preview")}
            >
              <Columns2 size={13} />
            </button>
            <button
              type="button"
              className="prop-view-btn"
              data-active={mode === "code"}
              onClick={() => updateAttributes({ viewMode: "code" })}
              title={tx("Nur Mermaid-Code bearbeiten", "Code only")}
            >
              <Code2 size={13} />
            </button>
          </div>

          {(mode === "code" || mode === "split") && (
            <select
              className="select editor-mermaid-tpl-select"
              value=""
              aria-label={tx("Mermaid-Vorlage einfügen", "Insert Mermaid template")}
              onMouseDown={(e) => e.stopPropagation()}
              onChange={(e) => {
                const tpl = MERMAID_TEMPLATES.find((t) => t.id === e.target.value);
                if (tpl) updateAttributes({ code: tpl.code });
              }}
            >
              <option value="">{tx("Vorlage…", "Template…")}</option>
              {MERMAID_TEMPLATES.map((t) => (
                <option key={t.id} value={t.id}>
                  {tx(t.labelDe, t.labelEn)}
                </option>
              ))}
            </select>
          )}

          <button
            type="button"
            className="icon-btn"
            onClick={() => {
              void handleCopyCode();
            }}
            title={tx("Mermaid-Code kopieren", "Copy Mermaid code")}
            aria-label={tx("Mermaid-Code kopieren", "Copy Mermaid code")}
          >
            {copied ? <Check size={13} /> : <Copy size={13} />}
          </button>
          <button
            type="button"
            className="icon-btn btn-danger"
            onClick={() => deleteNode()}
            title={tx("Mermaid-Block entfernen", "Delete Mermaid block")}
            aria-label={tx("Mermaid-Block entfernen", "Delete Mermaid block")}
          >
            <Trash2 size={13} />
          </button>
        </div>
      </div>

      <div className="editor-mermaid-body" data-mode={mode}>
        {(mode === "code" || mode === "split") && (
          <div className="editor-mermaid-code-pane">
            <textarea
              ref={textareaRef}
              className="editor-mermaid-textarea"
              value={code}
              spellCheck={false}
              placeholder={DEFAULT_MERMAID_CODE}
              aria-label={tx("Mermaid-Diagrammcode", "Mermaid diagram code")}
              onMouseDown={(e) => e.stopPropagation()}
              onClick={(e) => e.stopPropagation()}
              onChange={(e) => updateAttributes({ code: e.target.value })}
              onKeyDown={(e) => {
                e.stopPropagation();
                if (e.key === "Tab") {
                  e.preventDefault();
                  const el = e.currentTarget;
                  const start = el.selectionStart;
                  const end = el.selectionEnd;
                  const next = `${code.slice(0, start)}  ${code.slice(end)}`;
                  updateAttributes({ code: next });
                  requestAnimationFrame(() => {
                    el.selectionStart = el.selectionEnd = start + 2;
                  });
                }
              }}
            />
          </div>
        )}
        {(mode === "preview" || mode === "split") && (
          <div className="editor-mermaid-preview-pane">
            <MermaidDiagram
              code={code}
              caption={mode === "preview" ? caption : undefined}
              onDoubleClick={() => updateAttributes({ viewMode: "split" })}
            />
          </div>
        )}
      </div>
    </NodeViewWrapper>
  );
}

export const SeshatMermaidNode = Node.create({
  name: "seshatMermaid",
  group: "block",
  atom: true,
  selectable: true,
  draggable: true,

  addAttributes() {
    return {
      code: { default: DEFAULT_MERMAID_CODE },
      viewMode: { default: "split" },
      caption: { default: "" },
    };
  },

  parseHTML() {
    return [{ tag: 'div[data-type="seshat-mermaid"]' }];
  },

  renderHTML({ HTMLAttributes }) {
    return [
      "div",
      mergeAttributes(HTMLAttributes, { "data-type": "seshat-mermaid" }),
      HTMLAttributes.code ?? "",
    ];
  },

  addInputRules() {
    return [
      new InputRule({
        find: /^```mermaid\s$/,
        handler: ({ state, range }) => {
          const { tr } = state;
          const node = this.type.create({
            code: DEFAULT_MERMAID_CODE,
            viewMode: "split",
            caption: "",
          });
          tr.replaceWith(range.from - 1, range.to, node);
        },
      }),
    ];
  },

  addNodeView() {
    return ReactNodeViewRenderer(MermaidNodeView);
  },
});

// ==================== LaTeX Math Block & Inline Nodes (KaTeX) ====================

const DEFAULT_MATH_BLOCK_LATEX = `\\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}`;

function MathBlockNodeView({ node, updateAttributes, deleteNode, selected }: NodeViewProps) {
  const { tx } = useI18n();
  const latex = typeof node.attrs.latex === "string" ? node.attrs.latex : "";
  const viewMode = (node.attrs.viewMode as "split" | "preview" | "code") || "split";
  const caption = typeof node.attrs.caption === "string" ? node.attrs.caption : "";
  const [copied, setCopied] = useState(false);

  const handleCopy = () => {
    navigator.clipboard?.writeText(latex).catch(() => {});
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1500);
  };

  return (
    <NodeViewWrapper
      className="seshat-math-block"
      data-selected={selected}
      data-mode={viewMode}
      contentEditable={false}
    >
      <div className="seshat-mermaid-head">
        <span className="seshat-mermaid-badge">
          <Sigma size={13} />
          <span>LaTeX</span>
        </span>
        <div className="seshat-mermaid-controls">
          <div className="seshat-mermaid-mode-group" role="group" aria-label={tx("Ansicht", "View mode")}>
            <button
              type="button"
              className="seshat-mermaid-mode-btn"
              data-active={viewMode === "preview"}
              title={tx("Nur Formel anzeigen", "Formula only")}
              onClick={() => updateAttributes({ viewMode: "preview" })}
            >
              <Eye size={13} />
              <span>{tx("Vorschau", "Preview")}</span>
            </button>
            <button
              type="button"
              className="seshat-mermaid-mode-btn"
              data-active={viewMode === "split"}
              title={tx("LaTeX-Code & Vorschau nebeneinander", "Code & preview side by side")}
              onClick={() => updateAttributes({ viewMode: "split" })}
            >
              <Columns2 size={13} />
              <span>{tx("Split", "Split")}</span>
            </button>
            <button
              type="button"
              className="seshat-mermaid-mode-btn"
              data-active={viewMode === "code"}
              title={tx("Nur LaTeX-Code", "LaTeX code only")}
              onClick={() => updateAttributes({ viewMode: "code" })}
            >
              <Code2 size={13} />
              <span>{tx("Code", "Code")}</span>
            </button>
          </div>
          <button
            type="button"
            className="icon-btn"
            title={tx("LaTeX kopieren", "Copy LaTeX")}
            onClick={handleCopy}
          >
            {copied ? <Check size={13} /> : <Copy size={13} />}
          </button>
          <button
            type="button"
            className="icon-btn btn-danger"
            title={tx("Formelblock entfernen", "Remove math block")}
            onClick={() => deleteNode()}
          >
            <Trash2 size={13} />
          </button>
        </div>
      </div>

      <div className="seshat-mermaid-body">
        {viewMode !== "preview" && (
          <div className="seshat-mermaid-editor-col">
            <textarea
              className="seshat-mermaid-textarea seshat-math-textarea"
              value={latex}
              rows={Math.max(2, Math.min(12, latex.split("\n").length + 1))}
              spellCheck={false}
              placeholder={tx(
                "z. B. \\sum_{i=1}^{n} i = \\frac{n(n+1)}{2}",
                "e.g. \\sum_{i=1}^{n} i = \\frac{n(n+1)}{2}",
              )}
              onChange={(e) => updateAttributes({ latex: e.target.value })}
              onKeyDown={(e) => {
                e.stopPropagation();
                if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
                  e.preventDefault();
                  updateAttributes({ viewMode: "preview" });
                }
              }}
            />
            <input
              type="text"
              className="input seshat-mermaid-caption-input"
              value={caption}
              placeholder={tx("Optional: Beschriftung…", "Optional: caption…")}
              onChange={(e) => updateAttributes({ caption: e.target.value })}
              onKeyDown={(e) => e.stopPropagation()}
            />
          </div>
        )}
        {viewMode !== "code" && (
          <div className="seshat-mermaid-preview-col seshat-math-preview-col">
            <MathFormula
              latex={latex}
              displayMode
              caption={caption || undefined}
              onDoubleClick={() => updateAttributes({ viewMode: "split" })}
            />
          </div>
        )}
      </div>
    </NodeViewWrapper>
  );
}

export const SeshatMathBlockNode = Node.create({
  name: "seshatMathBlock",
  group: "block",
  atom: true,
  selectable: true,
  draggable: true,

  addAttributes() {
    return {
      latex: { default: DEFAULT_MATH_BLOCK_LATEX },
      viewMode: { default: "split" },
      caption: { default: "" },
    };
  },

  parseHTML() {
    return [{ tag: 'div[data-type="seshat-math-block"]' }];
  },

  renderHTML({ HTMLAttributes }) {
    return [
      "div",
      mergeAttributes(HTMLAttributes, { "data-type": "seshat-math-block" }),
      HTMLAttributes.latex ?? "",
    ];
  },

  addInputRules() {
    return [
      new InputRule({
        find: /^\$\$\s$/,
        handler: ({ state, range }) => {
          const { tr } = state;
          const node = this.type.create({
            latex: "",
            viewMode: "split",
            caption: "",
          });
          tr.replaceWith(range.from - 1, range.to, node);
        },
      }),
    ];
  },

  addNodeView() {
    return ReactNodeViewRenderer(MathBlockNodeView);
  },
});

function MathInlineNodeView({ node, updateAttributes, deleteNode, selected, editor, getPos }: NodeViewProps) {
  const { tx } = useI18n();
  const latex = typeof node.attrs.latex === "string" ? node.attrs.latex : "";
  const [editing, setEditing] = useState(!latex.trim());
  const [draft, setDraft] = useState(latex);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setDraft(latex);
  }, [latex]);

  useEffect(() => {
    if (editing) {
      window.requestAnimationFrame(() => {
        inputRef.current?.focus();
        inputRef.current?.select();
      });
    }
  }, [editing]);

  const commit = (moveCursorAfter = false) => {
    const trimmed = draft.trim();
    if (!trimmed) {
      deleteNode();
      return;
    }
    updateAttributes({ latex: trimmed });
    setEditing(false);
    if (moveCursorAfter && typeof getPos === "function") {
      const pos = getPos();
      if (typeof pos === "number") {
        window.requestAnimationFrame(() => {
          editor.chain().focus().setTextSelection(pos + node.nodeSize).run();
        });
      }
    }
  };

  return (
    <NodeViewWrapper
      as="span"
      className="seshat-math-inline"
      data-selected={selected}
      data-editing={editing}
      contentEditable={false}
    >
      {editing ? (
        <span className="seshat-math-inline-editor">
          <span className="seshat-math-inline-delim">$</span>
          <input
            ref={inputRef}
            type="text"
            className="seshat-math-inline-input"
            value={draft}
            size={Math.max(8, Math.min(48, draft.length + 2))}
            spellCheck={false}
            placeholder={tx("z. B. E = mc^2", "e.g. E = mc^2")}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={() => commit(false)}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === "Enter") {
                e.preventDefault();
                commit(true);
              } else if (e.key === "Escape") {
                e.preventDefault();
                if (!latex.trim()) {
                  deleteNode();
                } else {
                  setDraft(latex);
                  setEditing(false);
                }
              }
            }}
          />
          <span className="seshat-math-inline-delim">$</span>
          {draft.trim() && (
            <span className="seshat-math-inline-live-preview">
              <MathFormula latex={draft} displayMode={false} />
            </span>
          )}
          <button
            type="button"
            className="seshat-math-inline-action"
            title={tx("Übernehmen (Enter)", "Apply (Enter)")}
            onMouseDown={(e) => {
              e.preventDefault();
              commit(true);
            }}
          >
            <Check size={12} />
          </button>
          <button
            type="button"
            className="seshat-math-inline-action is-danger"
            title={tx("Formel entfernen", "Delete formula")}
            onMouseDown={(e) => {
              e.preventDefault();
              deleteNode();
            }}
          >
            <X size={12} />
          </button>
        </span>
      ) : (
        <MathFormula
          latex={latex}
          displayMode={false}
          onClick={() => setEditing(true)}
        />
      )}
    </NodeViewWrapper>
  );
}

export const SeshatMathInlineNode = Node.create({
  name: "seshatMathInline",
  group: "inline",
  inline: true,
  atom: true,
  selectable: true,

  addAttributes() {
    return {
      latex: { default: "" },
    };
  },

  parseHTML() {
    return [{ tag: 'span[data-type="seshat-math-inline"]' }];
  },

  renderHTML({ HTMLAttributes }) {
    return [
      "span",
      mergeAttributes(HTMLAttributes, { "data-type": "seshat-math-inline" }),
      HTMLAttributes.latex ?? "",
    ];
  },

  addInputRules() {
    return [
      new InputRule({
        // Matches $formula$ when preceded by start-of-line or non-$ non-\ char.
        // Guards against currencies like "$10$" or "$ 5 $".
        find: /(?:^|[^$\\])\$([^$\n]+?)\$$/,
        handler: ({ state, range, match }) => {
          const full = match[0];
          const inner = match[1];
          if (!inner || inner.startsWith(" ") || inner.endsWith(" ")) return null;
          if (/^\d+(?:[.,]\d+)?$/.test(inner.trim())) return null;
          const prefixLen = full.startsWith("$") ? 0 : 1;
          const replaceFrom = range.from + prefixLen;
          const { tr } = state;
          tr.replaceWith(replaceFrom, range.to, this.type.create({ latex: inner }));
        },
      }),
    ];
  },

  addNodeView() {
    return ReactNodeViewRenderer(MathInlineNodeView);
  },
});

export interface SeshatQueryBlockOptions {
  onSelectEntity?: (entityId: string) => void;
}

export const SeshatQueryBlockNode = Node.create<SeshatQueryBlockOptions>({
  name: "seshatQueryBlock",
  group: "block",
  atom: true,
  draggable: true,
  selectable: true,

  addOptions() {
    return {
      onSelectEntity: undefined,
    };
  },

  addAttributes() {
    return {
      typeId: { default: "" },
      title: { default: "" },
      filterPredId: { default: "" },
      filterOp: { default: "contains" },
      filterValue: { default: "" },
      sortCol: { default: "updated" },
      sortDir: { default: "desc" },
      limit: { default: 15 },
      showSummary: { default: true },
    };
  },

  parseHTML() {
    return [{ tag: 'div[data-type="seshat-query-block"]' }];
  },

  renderHTML({ HTMLAttributes }) {
    return [
      "div",
      mergeAttributes(HTMLAttributes, { "data-type": "seshat-query-block" }),
      HTMLAttributes.title || "Query",
    ];
  },

  addNodeView() {
    return ReactNodeViewRenderer(QueryBlockNodeView);
  },
});
