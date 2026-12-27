import { Extension, type Editor } from "@tiptap/react";
import { Fragment, type Attrs, type Node as PMNode, type NodeType } from "@tiptap/pm/model";
import { NodeSelection, Plugin, PluginKey, TextSelection } from "@tiptap/pm/state";

const LIST_TYPES = new Set(["bulletList", "orderedList", "taskList"]);
const TRAILING_PARAGRAPH_AFTER = new Set([
  "seshatImage",
  "horizontalRule",
  "codeBlock",
  "table",
  "seshatToggle",
  "seshatCallout",
  "seshatEmbed",
]);
const trailingParagraphPluginKey = new PluginKey("seshatTrailingParagraph");

export type FlatUnit =
  | {
      kind: "top";
      node: PMNode;
      pos: number;
      end: number;
    }
  | {
      kind: "listItem";
      listType: NodeType;
      listAttrs: Attrs;
      itemNode: PMNode;
      pos: number;
      end: number;
    };

export interface MeasuredUnit {
  idx: number;
  pos: number;
  end: number;
  kind: FlatUnit["kind"];
  rect: DOMRect;
  label: string;
}

function sameAttrs(a: Attrs, b: Attrs): boolean {
  const keysA = Object.keys(a ?? {});
  const keysB = Object.keys(b ?? {});
  if (keysA.length !== keysB.length) return false;
  for (const k of keysA) {
    if (a[k] !== b[k]) return false;
  }
  return true;
}

/**
 * Flattens top-level blocks and top-level list items into a uniform sequence of
 * movable units. Nested sub-lists stay attached to their parent list item.
 */
export function flattenDocUnits(doc: PMNode): FlatUnit[] {
  const units: FlatUnit[] = [];
  doc.forEach((child, offset) => {
    if (LIST_TYPES.has(child.type.name) && child.childCount > 0) {
      child.forEach((item, itemOffset) => {
        const itemPos = offset + 1 + itemOffset;
        units.push({
          kind: "listItem",
          listType: child.type,
          listAttrs: child.attrs,
          itemNode: item,
          pos: itemPos,
          end: itemPos + item.nodeSize,
        });
      });
    } else {
      units.push({
        kind: "top",
        node: child,
        pos: offset,
        end: offset + child.nodeSize,
      });
    }
  });
  return units;
}

/**
 * Reassembles top-level ProseMirror nodes from flattened units, automatically
 * coalescing consecutive list items of the same list type & attributes.
 */
function rebuildTopNodes(units: FlatUnit[]): { nodes: PMNode[]; unitPositions: number[] } {
  const nodes: PMNode[] = [];
  const unitPositions: number[] = [];
  let runningPos = 0;

  let i = 0;
  while (i < units.length) {
    const u = units[i];
    if (u.kind === "top") {
      unitPositions.push(runningPos);
      nodes.push(u.node);
      runningPos += u.node.nodeSize;
      i += 1;
    } else {
      const items: PMNode[] = [];
      let itemPos = runningPos + 1;
      let j = i;
      while (j < units.length) {
        const next = units[j];
        if (
          next.kind !== "listItem" ||
          next.listType !== u.listType ||
          !sameAttrs(next.listAttrs, u.listAttrs)
        ) {
          break;
        }
        unitPositions.push(itemPos);
        items.push(next.itemNode);
        itemPos += next.itemNode.nodeSize;
        j += 1;
      }
      const listNode = u.listType.create(u.listAttrs, items);
      nodes.push(listNode);
      runningPos += listNode.nodeSize;
      i = j;
    }
  }

  return { nodes, unitPositions };
}

function unitNode(unit: FlatUnit): PMNode {
  return unit.kind === "top" ? unit.node : unit.itemNode;
}

function describeUnit(unit: FlatUnit): string {
  const node = unitNode(unit);
  if (node.type.name === "seshatImage") {
    const caption = String(node.attrs.caption || node.attrs.filename || "Foto");
    return `🖼️ ${caption.slice(0, 38)}`;
  }
  if (node.type.name === "horizontalRule") {
    return "— Trennlinie";
  }
  if (node.type.name === "table") {
    return "⊞ Tabelle";
  }
  if (node.type.name === "seshatToggle") {
    const summary = String(node.attrs.summary || "").trim();
    return summary ? `▸ ${summary.slice(0, 38)}` : "▸ Toggle";
  }
  if (node.type.name === "seshatCallout") {
    const emoji = String(node.attrs.emoji || "💡");
    const txt = node.textContent.replace(/\s+/g, " ").trim();
    return txt ? `${emoji} ${txt.slice(0, 36)}` : `${emoji} Callout`;
  }
  if (node.type.name === "seshatEmbed") {
    const icon = String(node.attrs.icon || "📌");
    const title = String(node.attrs.title || "Objekt").trim();
    return `${icon} ${title.slice(0, 36)}`;
  }
  const text = node.textContent.replace(/\s+/g, " ").trim();
  if (text.length > 0) {
    return text.length > 42 ? `${text.slice(0, 41)}…` : text;
  }
  if (node.type.name === "codeBlock") return "Codeblock";
  if (unit.kind === "listItem") {
    return unit.listType.name === "taskList" ? "Checkbox" : "Listenpunkt";
  }
  return "Leerer Absatz";
}

function resolveUnitDom(editor: Editor, pos: number): HTMLElement | null {
  try {
    const direct = editor.view.nodeDOM(pos);
    if (direct instanceof HTMLElement) return direct;
    const clamped = Math.min(editor.state.doc.content.size, pos + 1);
    const domAt = editor.view.domAtPos(clamped);
    let cur: globalThis.Node | null = domAt.node;
    while (cur && cur !== editor.view.dom) {
      if (cur instanceof HTMLElement) {
        const tag = cur.tagName;
        if (
          tag === "P" ||
          tag === "LI" ||
          tag === "H1" ||
          tag === "H2" ||
          tag === "H3" ||
          tag === "H4" ||
          tag === "BLOCKQUOTE" ||
          tag === "PRE" ||
          tag === "HR" ||
          tag === "FIGURE" ||
          cur.hasAttribute("data-node-view-wrapper")
        ) {
          return cur;
        }
      }
      cur = cur.parentNode;
    }
    return domAt.node instanceof HTMLElement ? domAt.node : domAt.node.parentElement;
  } catch {
    return null;
  }
}

export function getMeasuredUnits(editor: Editor): MeasuredUnit[] {
  const units = flattenDocUnits(editor.state.doc);
  const measured: MeasuredUnit[] = [];
  for (let idx = 0; idx < units.length; idx++) {
    const u = units[idx];
    const dom = resolveUnitDom(editor, u.pos);
    if (!dom) continue;
    const rect = dom.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) continue;
    measured.push({
      idx,
      pos: u.pos,
      end: u.end,
      kind: u.kind,
      rect,
      label: describeUnit(u),
    });
  }
  return measured;
}

export function findUnitIndexAtPos(doc: PMNode, pos: number): number {
  const units = flattenDocUnits(doc);
  if (units.length === 0) return -1;
  for (let i = 0; i < units.length; i++) {
    if (pos >= units[i].pos && pos < units[i].end) {
      return i;
    }
  }
  if (pos >= units[units.length - 1].end) {
    return units.length - 1;
  }
  // Fallback for positions between top-level wrappers (e.g. gap cursor at list start)
  let bestIdx = 0;
  let bestDist = Number.POSITIVE_INFINITY;
  for (let i = 0; i < units.length; i++) {
    const dist = Math.min(Math.abs(pos - units[i].pos), Math.abs(pos - units[i].end));
    if (dist < bestDist) {
      bestDist = dist;
      bestIdx = i;
    }
  }
  return bestIdx;
}

/**
 * If the cursor is inside a nested list item (depth > 2) and has a sibling in
 * the direction of movement, swaps it directly within that nested list.
 */
function tryMoveNestedListItem(editor: Editor, direction: "up" | "down"): boolean {
  const { state, view } = editor;
  const { selection } = state;
  const $from = selection.$from;

  for (let d = $from.depth; d >= 3; d--) {
    const node = $from.node(d);
    if (node.type.name !== "listItem" && node.type.name !== "taskItem") continue;
    const parent = $from.node(d - 1);
    if (!LIST_TYPES.has(parent.type.name)) continue;

    const index = $from.index(d - 1);
    const itemPos = $from.before(d);
    const itemEnd = itemPos + node.nodeSize;

    if (direction === "up" && index > 0) {
      const prev = parent.child(index - 1);
      const prevPos = itemPos - prev.nodeSize;
      const tr = state.tr.replaceWith(prevPos, itemEnd, Fragment.from([node, prev]));
      if (
        selection.anchor >= itemPos &&
        selection.anchor <= itemEnd &&
        selection.head >= itemPos &&
        selection.head <= itemEnd
      ) {
        tr.setSelection(
          TextSelection.create(
            tr.doc,
            prevPos + (selection.anchor - itemPos),
            prevPos + (selection.head - itemPos),
          ),
        );
      }
      view.dispatch(tr.scrollIntoView());
      return true;
    }

    if (direction === "down" && index < parent.childCount - 1) {
      const next = parent.child(index + 1);
      const nextEnd = itemEnd + next.nodeSize;
      const tr = state.tr.replaceWith(itemPos, nextEnd, Fragment.from([next, node]));
      const newPos = itemPos + next.nodeSize;
      if (
        selection.anchor >= itemPos &&
        selection.anchor <= itemEnd &&
        selection.head >= itemPos &&
        selection.head <= itemEnd
      ) {
        tr.setSelection(
          TextSelection.create(
            tr.doc,
            newPos + (selection.anchor - itemPos),
            newPos + (selection.head - itemPos),
          ),
        );
      }
      view.dispatch(tr.scrollIntoView());
      return true;
    }

    // At the edge of a nested list — fall through so the outer unit can move.
    break;
  }

  return false;
}

/**
 * Moves unit `fromIdx` to insertion slot `toSlotIdx` (0..units.length).
 */
export function moveFlatUnit(editor: Editor, fromIdx: number, toSlotIdx: number): boolean {
  const { state, view } = editor;
  const units = flattenDocUnits(state.doc);
  if (fromIdx < 0 || fromIdx >= units.length) return false;
  if (toSlotIdx < 0 || toSlotIdx > units.length) return false;

  const insertAt = toSlotIdx > fromIdx ? toSlotIdx - 1 : toSlotIdx;
  if (insertAt === fromIdx) return false;

  const moved = units[fromIdx];
  const oldPos = moved.pos;
  const oldEnd = moved.end;
  const sel = state.selection;

  const nextUnits = units.slice();
  nextUnits.splice(fromIdx, 1);
  nextUnits.splice(insertAt, 0, moved);

  const { nodes, unitPositions } = rebuildTopNodes(nextUnits);
  const newPos = unitPositions[insertAt];
  const tr = state.tr.replaceWith(0, state.doc.content.size, Fragment.from(nodes));

  const movedPmNode = unitNode(moved);
  if (sel instanceof NodeSelection && sel.from === oldPos) {
    tr.setSelection(NodeSelection.create(tr.doc, newPos));
  } else if (sel.anchor >= oldPos && sel.anchor <= oldEnd && sel.head >= oldPos && sel.head <= oldEnd) {
    const maxPos = tr.doc.content.size;
    const newAnchor = Math.max(0, Math.min(maxPos, newPos + (sel.anchor - oldPos)));
    const newHead = Math.max(0, Math.min(maxPos, newPos + (sel.head - oldPos)));
    tr.setSelection(TextSelection.create(tr.doc, newAnchor, newHead));
  } else if (movedPmNode.isAtom && !movedPmNode.isTextblock) {
    tr.setSelection(NodeSelection.create(tr.doc, newPos));
  } else {
    const clamped = Math.min(tr.doc.content.size, newPos + 1);
    tr.setSelection(TextSelection.near(tr.doc.resolve(clamped)));
  }

  view.dispatch(tr.scrollIntoView());
  return true;
}

export function moveCurrentBlock(editor: Editor, direction: "up" | "down"): boolean {
  if (tryMoveNestedListItem(editor, direction)) return true;

  const idx = findUnitIndexAtPos(editor.state.doc, editor.state.selection.from);
  if (idx < 0) return false;
  const toSlot = direction === "up" ? idx - 1 : idx + 2;
  return moveFlatUnit(editor, idx, toSlot);
}

export function duplicateFlatUnit(editor: Editor, unitIdx: number): boolean {
  const { state, view } = editor;
  const units = flattenDocUnits(state.doc);
  if (unitIdx < 0 || unitIdx >= units.length) return false;

  const copy = units[unitIdx];
  const nextUnits = units.slice();
  nextUnits.splice(unitIdx + 1, 0, copy);

  const { nodes, unitPositions } = rebuildTopNodes(nextUnits);
  const newPos = unitPositions[unitIdx + 1];
  const tr = state.tr.replaceWith(0, state.doc.content.size, Fragment.from(nodes));
  const copiedNode = unitNode(copy);

  if (copiedNode.isAtom && !copiedNode.isTextblock) {
    tr.setSelection(NodeSelection.create(tr.doc, newPos));
  } else {
    const clamped = Math.min(tr.doc.content.size, newPos + 1);
    tr.setSelection(TextSelection.near(tr.doc.resolve(clamped)));
  }

  view.dispatch(tr.scrollIntoView());
  return true;
}

export function deleteFlatUnit(editor: Editor, unitIdx: number): boolean {
  const { state, view } = editor;
  const units = flattenDocUnits(state.doc);
  if (unitIdx < 0 || unitIdx >= units.length) return false;

  const nextUnits = units.slice();
  nextUnits.splice(unitIdx, 1);

  if (nextUnits.length === 0) {
    const emptyPara = state.schema.nodes.paragraph.create();
    const tr = state.tr.replaceWith(0, state.doc.content.size, Fragment.from([emptyPara]));
    tr.setSelection(TextSelection.near(tr.doc.resolve(1)));
    view.dispatch(tr.scrollIntoView());
    return true;
  }

  const { nodes, unitPositions } = rebuildTopNodes(nextUnits);
  const focusIdx = Math.min(unitIdx, nextUnits.length - 1);
  const focusPos = unitPositions[focusIdx];
  const tr = state.tr.replaceWith(0, state.doc.content.size, Fragment.from(nodes));
  const targetNode = unitNode(nextUnits[focusIdx]);
  if (targetNode.isAtom && !targetNode.isTextblock) {
    tr.setSelection(NodeSelection.create(tr.doc, focusPos));
  } else {
    const clamped = Math.min(tr.doc.content.size, focusPos + 1);
    tr.setSelection(TextSelection.near(tr.doc.resolve(clamped)));
  }

  view.dispatch(tr.scrollIntoView());
  return true;
}

/**
 * Selects the entire text content of the flat unit at `unitIdx` so the user
 * can immediately apply bold/italic/code/strikethrough/etc. to the whole block.
 */
export function selectFlatUnit(editor: Editor, unitIdx: number): boolean {
  const { state, view } = editor;
  const units = flattenDocUnits(state.doc);
  if (unitIdx < 0 || unitIdx >= units.length) return false;

  const u = units[unitIdx];
  const node = unitNode(u);
  const tr = state.tr;

  if (node.isAtom) {
    try {
      tr.setSelection(NodeSelection.create(state.doc, u.pos));
    } catch {
      return false;
    }
  } else {
    // Find first and last valid inline text positions inside the block / list item
    let from = u.pos + 1;
    let to = Math.max(from, u.end - 1);
    if (u.kind === "listItem") {
      // List item wraps a paragraph (e.g. listItem -> paragraph -> text)
      const firstChild = node.firstChild;
      if (firstChild && !firstChild.isAtom) {
        from = u.pos + 2;
        to = Math.max(from, u.pos + 1 + firstChild.nodeSize - 1);
      }
    }
    const maxPos = state.doc.content.size;
    const safeFrom = Math.max(0, Math.min(from, maxPos));
    const safeTo = Math.max(safeFrom, Math.min(to, maxPos));
    try {
      tr.setSelection(TextSelection.create(state.doc, safeFrom, safeTo));
    } catch {
      tr.setSelection(TextSelection.near(state.doc.resolve(safeFrom)));
    }
  }

  view.dispatch(tr.scrollIntoView());
  editor.commands.focus();
  return true;
}

export type BlockFormat =
  | "paragraph"
  | "h1"
  | "h2"
  | "h3"
  | "bulletList"
  | "orderedList"
  | "taskList"
  | "blockquote"
  | "codeBlock";

export function getActiveBlockFormat(editor: Editor): BlockFormat {
  if (editor.isActive("heading", { level: 1 })) return "h1";
  if (editor.isActive("heading", { level: 2 })) return "h2";
  if (editor.isActive("heading", { level: 3 })) return "h3";
  if (editor.isActive("taskList")) return "taskList";
  if (editor.isActive("bulletList")) return "bulletList";
  if (editor.isActive("orderedList")) return "orderedList";
  if (editor.isActive("blockquote")) return "blockquote";
  if (editor.isActive("codeBlock")) return "codeBlock";
  return "paragraph";
}

export function applyBlockFormat(editor: Editor, format: BlockFormat): void {
  const chain = editor.chain().focus();
  if (format === "paragraph") {
    chain.clearNodes().setParagraph().run();
    return;
  }
  if (format === "h1" || format === "h2" || format === "h3") {
    const level = format === "h1" ? 1 : format === "h2" ? 2 : 3;
    chain.clearNodes().setHeading({ level }).run();
    return;
  }
  if (format === "bulletList") {
    if (!editor.isActive("bulletList")) {
      chain.clearNodes().toggleBulletList().run();
    } else {
      chain.run();
    }
    return;
  }
  if (format === "orderedList") {
    if (!editor.isActive("orderedList")) {
      chain.clearNodes().toggleOrderedList().run();
    } else {
      chain.run();
    }
    return;
  }
  if (format === "taskList") {
    if (!editor.isActive("taskList")) {
      chain.clearNodes().toggleTaskList().run();
    } else {
      chain.run();
    }
    return;
  }
  if (format === "blockquote") {
    if (!editor.isActive("blockquote")) {
      chain.clearNodes().toggleBlockquote().run();
    } else {
      chain.run();
    }
    return;
  }
  if (format === "codeBlock") {
    if (!editor.isActive("codeBlock")) {
      chain.clearNodes().setCodeBlock().run();
    } else {
      chain.run();
    }
  }
}

export function focusFlatUnit(editor: Editor, unitIdx: number): boolean {
  const units = flattenDocUnits(editor.state.doc);
  if (unitIdx < 0 || unitIdx >= units.length) return false;
  const u = units[unitIdx];
  const node = unitNode(u);
  const tr = editor.state.tr;
  if (node.isAtom && !node.isTextblock) {
    tr.setSelection(NodeSelection.create(tr.doc, u.pos));
  } else {
    const pos = Math.min(tr.doc.content.size, u.pos + 1);
    tr.setSelection(TextSelection.near(tr.doc.resolve(pos)));
  }
  editor.view.dispatch(tr);
  editor.commands.focus();
  return true;
}

export async function copyFlatUnitText(editor: Editor, unitIdx: number): Promise<boolean> {
  const units = flattenDocUnits(editor.state.doc);
  if (unitIdx < 0 || unitIdx >= units.length) return false;
  const u = units[unitIdx];
  const node = unitNode(u);
  let text = node.textContent;
  if (!text && node.type.name === "seshatImage") {
    text = String(node.attrs.caption || node.attrs.filename || "");
  }

  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fallback below
    }
  }

  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    ta.style.pointerEvents = "none";
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

/**
 * Ensures initial TipTap JSON always has a trailing paragraph after non-text
 * atom/code blocks (e.g. imported notes ending with an image), without triggering
 * a dirty autosave on load.
 */
export function ensureTrailingParagraphJson(
  doc: Record<string, unknown>,
): Record<string, unknown> {
  if (!doc || Object.keys(doc).length === 0) {
    return { type: "doc", content: [{ type: "paragraph" }] };
  }
  const content = Array.isArray(doc.content) ? doc.content : null;
  if (!content || content.length === 0) {
    return { ...doc, type: "doc", content: [{ type: "paragraph" }] };
  }
  const last = content[content.length - 1] as { type?: string } | undefined;
  if (last?.type && TRAILING_PARAGRAPH_AFTER.has(last.type)) {
    return {
      ...doc,
      content: [...content, { type: "paragraph" }],
    };
  }
  return doc;
}

/**
 * Places the cursor into a writable paragraph at the very end of the document,
 * appending an empty paragraph first if the document ends with an image/hr/codeblock.
 */
export function focusWritableEnd(editor: Editor, alwaysAppendNewLine = false): void {
  const { state, view } = editor;
  const last = state.doc.lastChild;
  const needsParagraph =
    alwaysAppendNewLine || !last || TRAILING_PARAGRAPH_AFTER.has(last.type.name);

  if (needsParagraph) {
    const paragraphType = state.schema.nodes.paragraph;
    if (paragraphType) {
      const insertPos = state.doc.content.size;
      const tr = state.tr.insert(insertPos, paragraphType.create());
      tr.setSelection(TextSelection.near(tr.doc.resolve(insertPos + 1)));
      view.dispatch(tr.scrollIntoView());
      editor.commands.focus();
      return;
    }
  }

  editor.commands.focus("end");
}

export const BlockMoverExtension = Extension.create({
  name: "seshatBlockMover",

  addKeyboardShortcuts() {
    return {
      Enter: () => {
        const { state, view } = this.editor;
        if (
          state.selection instanceof NodeSelection &&
          TRAILING_PARAGRAPH_AFTER.has(state.selection.node.type.name)
        ) {
          const paragraphType = state.schema.nodes.paragraph;
          if (!paragraphType) return false;
          const afterPos = state.selection.to;
          const tr = state.tr.insert(afterPos, paragraphType.create());
          tr.setSelection(TextSelection.near(tr.doc.resolve(afterPos + 1)));
          view.dispatch(tr.scrollIntoView());
          return true;
        }
        return false;
      },
    };
  },

  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: trailingParagraphPluginKey,
        appendTransaction: (transactions, _oldState, newState) => {
          if (!transactions.some((tr) => tr.docChanged)) return null;
          const last = newState.doc.lastChild;
          if (!last || !TRAILING_PARAGRAPH_AFTER.has(last.type.name)) return null;
          const paragraphType = newState.schema.nodes.paragraph;
          if (!paragraphType) return null;
          return newState.tr.insert(newState.doc.content.size, paragraphType.create());
        },
      }),
    ];
  },
});
