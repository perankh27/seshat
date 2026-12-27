import { Extension, type Editor } from "@tiptap/react";
import type { Node as PmNode } from "@tiptap/pm/model";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import type { EntityListItem } from "../types";

export interface NoteSearchMatch {
  from: number;
  to: number;
  kind: "inline" | "node";
}

export interface NoteSearchState {
  query: string;
  activeIndex: number;
  caseSensitive: boolean;
  matches: NoteSearchMatch[];
  decorations: DecorationSet;
}

export interface NoteSearchOptions {
  getEntities?: () => EntityListItem[];
}

const NOTE_SEARCH_KEY = new PluginKey<NoteSearchState>("seshatNoteSearch");

function findDocMatches(
  doc: PmNode,
  query: string,
  caseSensitive: boolean,
  getEntities?: () => EntityListItem[],
): NoteSearchMatch[] {
  if (!query) return [];
  const needle = caseSensitive ? query : query.toLowerCase();
  const needleLen = needle.length;
  if (needleLen === 0) return [];

  const entities = getEntities?.() ?? [];
  const titleById =
    entities.length > 0 ? new Map(entities.map((e) => [e.id, e.title])) : null;

  const matches: NoteSearchMatch[] = [];
  doc.descendants((node, pos) => {
    if (node.isText && node.text) {
      const haystack = caseSensitive ? node.text : node.text.toLowerCase();
      let offset = 0;
      while (offset <= haystack.length - needleLen) {
        const idx = haystack.indexOf(needle, offset);
        if (idx === -1) break;
        matches.push({ from: pos + idx, to: pos + idx + needleLen, kind: "inline" });
        offset = idx + needleLen;
      }
      return;
    }

    if (node.type.name === "seshatMention") {
      const id = String(node.attrs.id ?? "");
      const fallbackLabel = String(node.attrs.label ?? "");
      const liveTitle = id ? titleById?.get(id) : undefined;
      const visibleLabel = liveTitle ?? fallbackLabel;
      const candidates = [visibleLabel, `@${visibleLabel}`];
      if (fallbackLabel && fallbackLabel !== visibleLabel) {
        candidates.push(fallbackLabel, `@${fallbackLabel}`);
      }
      const matched = candidates.some((cand) => {
        if (!cand) return false;
        const hay = caseSensitive ? cand : cand.toLowerCase();
        return hay.includes(needle);
      });
      if (matched) {
        matches.push({ from: pos, to: pos + node.nodeSize, kind: "node" });
      }
      return;
    }

    if (node.type.name === "seshatImage") {
      const caption = String(node.attrs.caption ?? "");
      const filename = String(node.attrs.filename ?? "");
      const hay = caseSensitive
        ? `${caption} ${filename}`
        : `${caption} ${filename}`.toLowerCase();
      if (hay.includes(needle)) {
        matches.push({ from: pos, to: pos + node.nodeSize, kind: "node" });
      }
      return;
    }

    if (node.type.name === "seshatToggle") {
      const summary = String(node.attrs.summary ?? "");
      const hay = caseSensitive ? summary : summary.toLowerCase();
      if (hay.includes(needle)) {
        matches.push({ from: pos, to: pos + node.nodeSize, kind: "node" });
      }
      return;
    }

    if (node.type.name === "seshatEmbed") {
      const eid = String(node.attrs.entityId ?? "");
      const liveTitle = eid ? titleById?.get(eid) : undefined;
      const fallbackTitle = String(node.attrs.title ?? "");
      const hay = caseSensitive
        ? `${liveTitle ?? ""} ${fallbackTitle}`
        : `${liveTitle ?? ""} ${fallbackTitle}`.toLowerCase();
      if (hay.includes(needle)) {
        matches.push({ from: pos, to: pos + node.nodeSize, kind: "node" });
      }
    }
  });
  return matches;
}

function buildDecorations(
  doc: PmNode,
  matches: NoteSearchMatch[],
  activeIndex: number,
): DecorationSet {
  if (matches.length === 0) return DecorationSet.empty;
  const clamped = ((activeIndex % matches.length) + matches.length) % matches.length;
  const decos = matches.map((m, idx) => {
    const isActive = idx === clamped;
    const cls = isActive ? "note-find-match note-find-match-active" : "note-find-match";
    if (m.kind === "node") {
      return Decoration.node(
        m.from,
        m.to,
        { class: cls },
        { noteSearchMatch: true, noteSearchActive: isActive },
      );
    }
    return Decoration.inline(m.from, m.to, { class: cls });
  });
  return DecorationSet.create(doc, decos);
}

export const NoteSearchExtension = Extension.create<NoteSearchOptions>({
  name: "seshatNoteSearch",

  addOptions() {
    return {
      getEntities: undefined,
    };
  },

  addProseMirrorPlugins() {
    const getEntities = () => this.options.getEntities?.() ?? [];
    return [
      new Plugin<NoteSearchState>({
        key: NOTE_SEARCH_KEY,
        state: {
          init: () => ({
            query: "",
            activeIndex: 0,
            caseSensitive: false,
            matches: [],
            decorations: DecorationSet.empty,
          }),
          apply(tr, prev, _oldState, newState) {
            const meta = tr.getMeta(NOTE_SEARCH_KEY) as
              | { query?: string; activeIndex?: number; caseSensitive?: boolean }
              | undefined;

            if (!meta && !tr.docChanged) {
              return prev;
            }

            const query = meta?.query !== undefined ? meta.query : prev.query;
            const caseSensitive =
              meta?.caseSensitive !== undefined ? meta.caseSensitive : prev.caseSensitive;
            const rawIdx = meta?.activeIndex !== undefined ? meta.activeIndex : prev.activeIndex;

            if (!query) {
              return {
                query: "",
                activeIndex: 0,
                caseSensitive,
                matches: [],
                decorations: DecorationSet.empty,
              };
            }

            const matches =
              tr.docChanged ||
              query !== prev.query ||
              caseSensitive !== prev.caseSensitive
                ? findDocMatches(newState.doc, query, caseSensitive, getEntities)
                : prev.matches;

            const activeIndex =
              matches.length === 0
                ? 0
                : ((rawIdx % matches.length) + matches.length) % matches.length;

            return {
              query,
              activeIndex,
              caseSensitive,
              matches,
              decorations: buildDecorations(newState.doc, matches, activeIndex),
            };
          },
        },
        props: {
          decorations(state) {
            return NOTE_SEARCH_KEY.getState(state)?.decorations ?? DecorationSet.empty;
          },
        },
      }),
    ];
  },
});

export function updateNoteSearch(
  editor: Editor,
  patch: { query?: string; activeIndex?: number; caseSensitive?: boolean },
): NoteSearchState {
  const tr = editor.state.tr.setMeta(NOTE_SEARCH_KEY, patch);
  editor.view.dispatch(tr);
  return (
    NOTE_SEARCH_KEY.getState(editor.state) ?? {
      query: "",
      activeIndex: 0,
      caseSensitive: false,
      matches: [],
      decorations: DecorationSet.empty,
    }
  );
}

export function getNoteSearchState(editor: Editor): NoteSearchState | null {
  return NOTE_SEARCH_KEY.getState(editor.state) ?? null;
}
