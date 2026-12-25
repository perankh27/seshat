import { Mark, mergeAttributes, type Editor } from "@tiptap/react";
import { Plugin, PluginKey } from "@tiptap/pm/state";

export interface SeshatLinkOptions {
  /** Whether a plain click directly opens the URL (Ctrl/Cmd+Click always opens). */
  getClickToOpen: () => boolean;
  /** Whether pasting a standalone URL automatically creates a clickable link. */
  getAutoLinkOnPaste: () => boolean;
  /** Callback to open a validated external URL. */
  onOpenHref: (href: string) => void;
}

const URL_EXACT_RE = /^(?:https?:\/\/|mailto:|www\.)[^\s<>"]+$/i;
const URL_IN_TEXT_RE = /\b((?:https?:\/\/|www\.)[^\s<>"{}|\\^`[\]]+)/gi;

/** Strips common trailing sentence punctuation that is rarely part of a pasted URL. */
function trimTrailingPunctuation(raw: string): string {
  let url = raw;
  while (url.length > 0) {
    const last = url[url.length - 1];
    if (last === "." || last === "," || last === ";" || last === ":" || last === "!" || last === "?") {
      url = url.slice(0, -1);
      continue;
    }
    if (last === ")" || last === "]") {
      const open = last === ")" ? "(" : "[";
      const opens = (url.match(new RegExp(`\\${open}`, "g")) ?? []).length;
      const closes = (url.match(new RegExp(`\\${last}`, "g")) ?? []).length;
      if (closes > opens) {
        url = url.slice(0, -1);
        continue;
      }
    }
    break;
  }
  return url;
}

export function normalizeSafeHref(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/^www\./i.test(trimmed)) {
    return `https://${trimmed}`;
  }
  if (/^(?:https?:\/\/|mailto:)/i.test(trimmed)) {
    return trimmed;
  }
  // Allow bare domain like "example.de/path" when explicitly entered by user
  if (/^[a-z0-9.-]+\.[a-z]{2,}(?:[/:?#].*)?$/i.test(trimmed) && !/\s/.test(trimmed)) {
    return `https://${trimmed}`;
  }
  return null;
}

export function looksLikeUrl(raw: string): boolean {
  return URL_EXACT_RE.test(raw.trim());
}

const linkPluginKey = new PluginKey("seshatLinkInteractions");

export const SeshatLinkMark = Mark.create<SeshatLinkOptions>({
  name: "link",
  priority: 1000,
  inclusive: false,

  addOptions() {
    return {
      getClickToOpen: () => true,
      getAutoLinkOnPaste: () => true,
      onOpenHref: (href: string) => {
        window.open(href, "_blank", "noopener,noreferrer");
      },
    };
  },

  addAttributes() {
    return {
      href: {
        default: null,
        parseHTML: (el) => el.getAttribute("href"),
      },
      target: {
        default: "_blank",
        parseHTML: (el) => el.getAttribute("target") || "_blank",
      },
      rel: {
        default: "noopener noreferrer",
      },
    };
  },

  parseHTML() {
    return [
      {
        tag: "a[href]",
        getAttrs: (el) => {
          if (!(el instanceof HTMLElement)) return false;
          const href = el.getAttribute("href");
          if (!href || !/^(?:https?:\/\/|mailto:)/i.test(href.trim())) return false;
          return { href: href.trim() };
        },
      },
    ];
  },

  renderHTML({ HTMLAttributes }) {
    return [
      "a",
      mergeAttributes(
        {
          class: "seshat-hyperlink",
          target: "_blank",
          rel: "noopener noreferrer",
        },
        HTMLAttributes,
      ),
      0,
    ];
  },

  addProseMirrorPlugins() {
    const opts = this.options;
    const markType = this.type;

    return [
      new Plugin({
        key: linkPluginKey,
        props: {
          handleDOMEvents: {
            click: (_view, event) => {
              const target = event.target as HTMLElement | null;
              const anchor = target?.closest?.("a.seshat-hyperlink") as HTMLAnchorElement | null;
              if (!anchor) return false;
              const href = anchor.getAttribute("href");
              if (!href) return false;
              // Always prevent native in-webview navigation inside contenteditable
              event.preventDefault();
              const forceOpen = event.ctrlKey || event.metaKey || event.button === 1;
              if (forceOpen || opts.getClickToOpen()) {
                opts.onOpenHref(href);
                return true;
              }
              return false;
            },
          },
          handlePaste: (view, event) => {
            if (!opts.getAutoLinkOnPaste()) return false;
            const text = event.clipboardData?.getData("text/plain")?.trim();
            if (!text || !URL_EXACT_RE.test(text)) return false;
            const href = normalizeSafeHref(trimTrailingPunctuation(text));
            if (!href) return false;

            const { state, dispatch } = view;
            const { from, to, empty } = state.selection;
            const linkMark = markType.create({ href, target: "_blank", rel: "noopener noreferrer" });

            if (!empty) {
              // Turn the selected text into a link pointing to the pasted URL
              const tr = state.tr.addMark(from, to, linkMark);
              dispatch(tr);
              return true;
            }

            const tr = state.tr.insert(
              from,
              state.schema.text(text, [linkMark]),
            );
            dispatch(tr);
            return true;
          },
        },
      }),
    ];
  },
});

/**
 * Scans the current TipTap document and converts plain-text URLs (http://, https://, www.)
 * into clickable `link` marks (skipping code blocks, inline code, and already linked text).
 * Returns the number of newly converted URLs.
 */
export function convertPlainUrlsToLinks(editor: Editor): number {
  const { state } = editor;
  const linkMarkType = state.schema.marks.link;
  const codeMarkType = state.schema.marks.code;
  if (!linkMarkType) return 0;

  const tr = state.tr;
  let converted = 0;

  state.doc.descendants((node, pos, parent) => {
    if (parent && parent.type.name === "codeBlock") return false;
    if (!node.isText || !node.text) return true;
    if (node.marks.some((m) => m.type === linkMarkType || m.type === codeMarkType)) {
      return false;
    }

    URL_IN_TEXT_RE.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = URL_IN_TEXT_RE.exec(node.text)) !== null) {
      const cleaned = trimTrailingPunctuation(match[1]);
      const href = normalizeSafeHref(cleaned);
      if (!href) continue;
      const start = pos + match.index;
      const end = start + cleaned.length;
      tr.addMark(
        start,
        end,
        linkMarkType.create({ href, target: "_blank", rel: "noopener noreferrer" }),
      );
      converted += 1;
    }
    return true;
  });

  if (converted > 0) {
    editor.view.dispatch(tr);
  }
  return converted;
}

/**
 * Returns the range & href of the `link` mark at the current cursor position, if any.
 */
export function getActiveLinkInfo(editor: Editor): {
  href: string;
  text: string;
  from: number;
  to: number;
} | null {
  const { state } = editor;
  const linkMarkType = state.schema.marks.link;
  if (!linkMarkType) return null;

  const { $from } = state.selection;
  const directMark =
    $from.marks().find((m) => m.type === linkMarkType) ??
    ($from.nodeAfter?.marks.find((m) => m.type === linkMarkType)) ??
    ($from.nodeBefore?.marks.find((m) => m.type === linkMarkType));
  if (!directMark || typeof directMark.attrs.href !== "string") return null;

  const href = directMark.attrs.href;
  const parent = $from.parent;
  const parentStart = $from.start();
  let runFrom = $from.pos;
  let runTo = $from.pos;

  // Walk sibling text nodes inside the same parent to capture full contiguous link span
  let offset = 0;
  const segments: Array<{ from: number; to: number; hasSameLink: boolean }> = [];
  parent.forEach((child) => {
    const segFrom = parentStart + offset;
    const segTo = segFrom + child.nodeSize;
    const hasSameLink = child.marks.some(
      (m) => m.type === linkMarkType && m.attrs.href === href,
    );
    segments.push({ from: segFrom, to: segTo, hasSameLink });
    offset += child.nodeSize;
  });

  const hitIdx = segments.findIndex(
    (s) => s.hasSameLink && $from.pos >= s.from && $from.pos <= s.to,
  );
  if (hitIdx >= 0) {
    let startIdx = hitIdx;
    while (startIdx > 0 && segments[startIdx - 1].hasSameLink) startIdx--;
    let endIdx = hitIdx;
    while (endIdx < segments.length - 1 && segments[endIdx + 1].hasSameLink) endIdx++;
    runFrom = segments[startIdx].from;
    runTo = segments[endIdx].to;
  }

  const text = state.doc.textBetween(runFrom, runTo, "", "");
  return { href, text, from: runFrom, to: runTo };
}
