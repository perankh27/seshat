import { Extension, type Editor } from "@tiptap/react";
import { DOMSerializer, Fragment, type Attrs, type Node as PMNode, type NodeType } from "@tiptap/pm/model";
import { NodeSelection, Plugin, PluginKey, TextSelection } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";

const LIST_TYPES = new Set(["bulletList", "orderedList", "taskList"]);
const TRAILING_PARAGRAPH_AFTER = new Set([
  "seshatImage",
  "horizontalRule",
  "codeBlock",
  "table",
  "seshatToggle",
  "seshatCallout",
  "seshatEmbed",
  "seshatMermaid",
  "seshatMathBlock",
]);
const trailingParagraphPluginKey = new PluginKey("seshatTrailingParagraph");
const multiSelectPluginKey = new PluginKey<MultiSelectPluginState>("seshatMultiSelect");

interface MultiSelectPluginState {
  active: boolean;
  selected: Set<number>;
}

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
  if (node.type.name === "seshatMermaid") {
    const caption = String(node.attrs.caption || "").trim();
    return caption ? `📊 ${caption.slice(0, 36)}` : "📊 Mermaid-Diagramm";
  }
  if (node.type.name === "seshatMathBlock") {
    const caption = String(node.attrs.caption || "").trim();
    return caption ? `∑ ${caption.slice(0, 36)}` : "∑ LaTeX-Formel";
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
          tag === "H5" ||
          tag === "H6" ||
          tag === "BLOCKQUOTE" ||
          tag === "PRE" ||
          tag === "HR" ||
          tag === "FIGURE" ||
          tag === "TABLE" ||
          cur.classList.contains("tableWrapper") ||
          cur.classList.contains("react-renderer") ||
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

/**
 * Returns the inclusive flat-unit index range covered by the current editor selection.
 * If the selection ends cleanly at offset 0 of a subsequent block, that trailing block
 * is not pulled in unintentionally.
 */
export function getSelectedUnitRange(
  editor: Editor,
): { startIdx: number; endIdx: number } | null {
  const { doc, selection } = editor.state;
  const startIdx = findUnitIndexAtPos(doc, selection.from);
  if (startIdx < 0) return null;
  if (selection.empty) return { startIdx, endIdx: startIdx };

  const effectiveTo =
    selection.to > selection.from && selection.$to.parentOffset === 0
      ? Math.max(selection.from, selection.to - 1)
      : selection.to;
  const rawEnd = findUnitIndexAtPos(doc, effectiveTo);
  const endIdx = rawEnd >= startIdx ? rawEnd : startIdx;
  return { startIdx, endIdx };
}

/**
 * Moves a contiguous range of flat units [startIdx..=endIdx] up or down by one step,
 * preserving the exact text selection (anchor & head, including backward selections)
 * across the moved blocks so repeated Alt+↑ / Alt+↓ presses work smoothly.
 */
export function moveFlatUnitRange(
  editor: Editor,
  startIdx: number,
  endIdx: number,
  direction: "up" | "down",
): boolean {
  const { state, view } = editor;
  const units = flattenDocUnits(state.doc);
  if (startIdx < 0 || endIdx >= units.length || startIdx > endIdx) return false;
  if (direction === "up" && startIdx === 0) return false;
  if (direction === "down" && endIdx === units.length - 1) return false;

  const sel = state.selection;
  const rawAnchorIdx = findUnitIndexAtPos(state.doc, sel.anchor);
  const rawHeadIdx = findUnitIndexAtPos(state.doc, sel.head);
  const anchorIdx =
    rawAnchorIdx >= startIdx && rawAnchorIdx <= endIdx ? rawAnchorIdx : startIdx;
  const headIdx =
    rawHeadIdx >= startIdx && rawHeadIdx <= endIdx ? rawHeadIdx : endIdx;
  const anchorOffset = Math.max(0, sel.anchor - units[anchorIdx].pos);
  const headOffset = Math.max(0, sel.head - units[headIdx].pos);

  const sliceLen = endIdx - startIdx + 1;
  const movedSlice = units.slice(startIdx, endIdx + 1);
  const nextUnits = units.slice();
  nextUnits.splice(startIdx, sliceLen);
  const insertAt = direction === "up" ? startIdx - 1 : startIdx + 1;
  nextUnits.splice(insertAt, 0, ...movedSlice);

  const { nodes, unitPositions } = rebuildTopNodes(nextUnits);
  const tr = state.tr.replaceWith(0, state.doc.content.size, Fragment.from(nodes));

  const shift = insertAt - startIdx;
  const newAnchorUnitIdx = anchorIdx + shift;
  const newHeadUnitIdx = headIdx + shift;
  const maxPos = tr.doc.content.size;
  const newAnchorPos = Math.max(
    0,
    Math.min(maxPos, (unitPositions[newAnchorUnitIdx] ?? 0) + anchorOffset),
  );
  const newHeadPos = Math.max(
    0,
    Math.min(maxPos, (unitPositions[newHeadUnitIdx] ?? 0) + headOffset),
  );

  try {
    tr.setSelection(TextSelection.create(tr.doc, newAnchorPos, newHeadPos));
  } catch {
    tr.setSelection(TextSelection.near(tr.doc.resolve(Math.min(maxPos, newAnchorPos))));
  }

  view.dispatch(tr.scrollIntoView());
  return true;
}

export function moveCurrentBlock(editor: Editor, direction: "up" | "down"): boolean {
  const range = getSelectedUnitRange(editor);
  if (range && range.endIdx > range.startIdx) {
    return moveFlatUnitRange(editor, range.startIdx, range.endIdx, direction);
  }

  if (tryMoveNestedListItem(editor, direction)) return true;

  const idx = range ? range.startIdx : findUnitIndexAtPos(editor.state.doc, editor.state.selection.from);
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

interface CopiedBlocksPayload {
  jsonNodes: Record<string, unknown>[];
  plainText: string;
}

let copiedBlocksBuffer: CopiedBlocksPayload | null = null;

export function hasCopiedBlocks(): boolean {
  return Boolean(copiedBlocksBuffer && copiedBlocksBuffer.jsonNodes.length > 0);
}

/**
 * Returns the buffered rich TipTap block JSON nodes when a native paste event's
 * plain text matches the last Seshat block Copy/Cut (even across different objects).
 */
export function matchCopiedBlocksForPaste(
  rawPlainText: string,
): Record<string, unknown>[] | null {
  if (!copiedBlocksBuffer || copiedBlocksBuffer.jsonNodes.length === 0) return null;
  const normalizedIncoming = rawPlainText.replace(/\r\n?/g, "\n");
  const normalizedBuffered = copiedBlocksBuffer.plainText.replace(/\r\n?/g, "\n");
  if (
    normalizedIncoming === normalizedBuffered ||
    (normalizedBuffered.trim().length > 0 &&
      normalizedIncoming.trim() === normalizedBuffered.trim())
  ) {
    return copiedBlocksBuffer.jsonNodes;
  }
  return null;
}

function serializeNodePlainText(node: PMNode): string {
  if (node.type.name === "seshatImage") {
    return String(node.attrs.caption || node.attrs.filename || "");
  }
  if (node.type.name === "seshatEmbed") {
    return String(node.attrs.title || "");
  }
  if (node.type.name === "seshatMermaid") {
    return String(node.attrs.code || "");
  }
  if (node.type.name === "seshatMathBlock") {
    return String(node.attrs.latex || "");
  }
  return node.textBetween(0, node.content.size, "\n", (leaf) => {
    if (leaf.type.name === "hardBreak") return "\n";
    if (leaf.type.name === "seshatMention") {
      const lbl = String(leaf.attrs.label || "").trim();
      return lbl ? `@${lbl}` : "";
    }
    if (leaf.type.name === "seshatMathInline") {
      return String(leaf.attrs.latex || "");
    }
    return "";
  });
}

function serializeJsonNodesToHtml(
  editor: Editor,
  jsonNodes: Record<string, unknown>[],
): string | null {
  if (typeof document === "undefined" || jsonNodes.length === 0) return null;
  try {
    const schema = editor.state.schema;
    const pmNodes: PMNode[] = [];
    for (const raw of jsonNodes) {
      pmNodes.push(schema.nodeFromJSON(raw));
    }
    const serializer = DOMSerializer.fromSchema(schema);
    const domFrag = serializer.serializeFragment(Fragment.from(pmNodes));
    const wrapper = document.createElement("div");
    wrapper.appendChild(domFrag);
    return wrapper.innerHTML;
  } catch {
    return null;
  }
}

export async function copyFlatUnitText(editor: Editor, unitIdx: number): Promise<boolean> {
  return copyFlatUnitsText(editor, [unitIdx]);
}

export async function copyFlatUnitsText(editor: Editor, unitIndices: number[]): Promise<boolean> {
  const units = flattenDocUnits(editor.state.doc);
  const sorted = Array.from(
    new Set(unitIndices.filter((i) => i >= 0 && i < units.length)),
  ).sort((a, b) => a - b);
  if (sorted.length === 0) return false;

  const lines: string[] = [];
  for (const idx of sorted) {
    const u = units[idx];
    const node = unitNode(u);
    lines.push(serializeNodePlainText(node));
  }
  const text = lines.join("\n");
  const jsonNodes = extractFlatUnitsJson(editor, sorted);

  // Save rich TipTap block JSON so both Ctrl+V/Paste and "Block einfügen" restore
  // exact paragraphs, line breaks (<br>), headings, checkboxes, callouts, mentions, etc.
  copiedBlocksBuffer = {
    jsonNodes,
    plainText: text,
  };

  // Prefer writing both text/html and text/plain so even pasting into another tab,
  // window, or external rich-text app preserves every line break and block structure.
  const html = serializeJsonNodesToHtml(editor, jsonNodes);
  if (
    html &&
    typeof navigator !== "undefined" &&
    typeof ClipboardItem !== "undefined" &&
    navigator.clipboard?.write
  ) {
    try {
      const item = new ClipboardItem({
        "text/plain": new Blob([text], { type: "text/plain" }),
        "text/html": new Blob([html], { type: "text/html" }),
      });
      await navigator.clipboard.write([item]);
      return true;
    } catch {
      // Fallback to writeText below
    }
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
    return ok || true;
  } catch {
    return true;
  }
}

/**
 * Pastes previously copied/cut Seshat block(s) (preserving rich structure such as
 * checkboxes, callouts, toggles, tables, and Mermaid blocks) directly below `unitIdx`.
 * Falls back to reading plain text from the system clipboard if newer text was copied externally.
 */
export async function pasteBlocksAfterUnit(editor: Editor, unitIdx: number): Promise<boolean> {
  const { state, view } = editor;
  const units = flattenDocUnits(state.doc);
  const safeInsertIdx =
    units.length === 0 ? 0 : Math.max(0, Math.min(unitIdx + 1, units.length));

  let clipboardText: string | null = null;
  if (typeof navigator !== "undefined" && navigator.clipboard?.readText) {
    try {
      clipboardText = await navigator.clipboard.readText();
    } catch {
      clipboardText = null;
    }
  }

  const insertedUnits: FlatUnit[] = [];
  const useRichBuffer =
    Boolean(copiedBlocksBuffer && copiedBlocksBuffer.jsonNodes.length > 0) &&
    (clipboardText === null || clipboardText === copiedBlocksBuffer!.plainText);

  if (useRichBuffer && copiedBlocksBuffer) {
    for (const raw of copiedBlocksBuffer.jsonNodes) {
      try {
        const pmNode = state.schema.nodeFromJSON(raw);
        if (LIST_TYPES.has(pmNode.type.name) && pmNode.childCount > 0) {
          pmNode.forEach((item) => {
            insertedUnits.push({
              kind: "listItem",
              listType: pmNode.type,
              listAttrs: pmNode.attrs,
              itemNode: item,
              pos: 0,
              end: 0,
            });
          });
        } else {
          insertedUnits.push({
            kind: "top",
            node: pmNode,
            pos: 0,
            end: 0,
          });
        }
      } catch {
        // skip incompatible node
      }
    }
  } else if (clipboardText && clipboardText.trim().length > 0 && state.schema.nodes.paragraph) {
    const lines = clipboardText.replace(/\r\n/g, "\n").split("\n");
    for (const line of lines) {
      const pNode = line
        ? state.schema.nodes.paragraph.create(null, state.schema.text(line))
        : state.schema.nodes.paragraph.create();
      insertedUnits.push({
        kind: "top",
        node: pNode,
        pos: 0,
        end: 0,
      });
    }
  }

  if (insertedUnits.length === 0) return false;

  const nextUnits = units.slice();
  nextUnits.splice(safeInsertIdx, 0, ...insertedUnits);
  const { nodes, unitPositions } = rebuildTopNodes(nextUnits);
  const tr = state.tr.replaceWith(0, state.doc.content.size, Fragment.from(nodes));
  const focusPos = unitPositions[safeInsertIdx];
  if (focusPos !== undefined) {
    const targetNode = unitNode(insertedUnits[0]);
    if (targetNode.isAtom && !targetNode.isTextblock) {
      try {
        tr.setSelection(NodeSelection.create(tr.doc, focusPos));
      } catch {
        tr.setSelection(TextSelection.near(tr.doc.resolve(Math.min(tr.doc.content.size, focusPos + 1))));
      }
    } else {
      tr.setSelection(TextSelection.near(tr.doc.resolve(Math.min(tr.doc.content.size, focusPos + 1))));
    }
  }
  view.dispatch(tr.scrollIntoView());
  editor.commands.focus();
  return true;
}

/**
 * Inserts a fresh paragraph directly below `unitIdx` (optionally seeded with `initialText`,
 * e.g. "/" to immediately open the "Block einfügen" slash command menu) and focuses the cursor inside it.
 */
export function insertParagraphAfterUnit(
  editor: Editor,
  unitIdx: number,
  initialText = "",
): boolean {
  const { state, view } = editor;
  const paraType = state.schema.nodes.paragraph;
  if (!paraType) return false;

  const units = flattenDocUnits(state.doc);
  const insertIdx =
    units.length === 0 ? 0 : Math.max(0, Math.min(unitIdx + 1, units.length));
  const newPara = initialText
    ? paraType.create(null, state.schema.text(initialText))
    : paraType.create();

  const nextUnits = units.slice();
  nextUnits.splice(insertIdx, 0, {
    kind: "top",
    node: newPara,
    pos: 0,
    end: 0,
  });

  const { nodes, unitPositions } = rebuildTopNodes(nextUnits);
  const tr = state.tr.replaceWith(0, state.doc.content.size, Fragment.from(nodes));
  const newPos = unitPositions[insertIdx] ?? 0;
  const cursorPos = Math.min(tr.doc.content.size, newPos + 1 + initialText.length);
  tr.setSelection(TextSelection.near(tr.doc.resolve(cursorPos)));
  view.dispatch(tr.scrollIntoView());
  editor.commands.focus();
  return true;
}

export function updateMultiSelectState(
  editor: Editor | null,
  active: boolean,
  selectedIndices: number[],
): void {
  if (!editor || editor.isDestroyed) return;
  const tr = editor.state.tr.setMeta(multiSelectPluginKey, {
    active,
    selected: new Set(selectedIndices),
  });
  editor.view.dispatch(tr);
}

/**
 * Toggles an inline text mark (bold, italic, strike, code) across all selected flat units
 * in a single atomic ProseMirror transaction.
 */
export function toggleMarkOnFlatUnits(
  editor: Editor,
  unitIndices: number[],
  markName: "bold" | "italic" | "strike" | "code",
): boolean {
  const { state, view } = editor;
  const markType = state.schema.marks[markName];
  if (!markType) return false;

  const units = flattenDocUnits(state.doc);
  const sorted = Array.from(
    new Set(unitIndices.filter((i) => i >= 0 && i < units.length)),
  ).sort((a, b) => a - b);
  if (sorted.length === 0) return false;

  const textRanges: { from: number; to: number; hasMark: boolean }[] = [];
  for (const idx of sorted) {
    const u = units[idx];
    state.doc.nodesBetween(u.pos, u.end, (node, pos) => {
      if (node.isText && node.text && node.text.length > 0) {
        const hasMark = Boolean(markType.isInSet(node.marks));
        textRanges.push({ from: pos, to: pos + node.nodeSize, hasMark });
      }
      return true;
    });
  }
  if (textRanges.length === 0) return false;

  const allHaveMark = textRanges.every((r) => r.hasMark);
  const tr = state.tr;
  for (const r of textRanges) {
    if (allHaveMark) {
      tr.removeMark(r.from, r.to, markType);
    } else {
      tr.addMark(r.from, r.to, markType.create());
    }
  }
  if (!tr.docChanged) return false;
  view.dispatch(tr);
  return true;
}

function extractInlineContentFromUnit(unit: FlatUnit): Fragment {
  const node = unitNode(unit);
  if (node.isTextblock) return node.content;
  if (unit.kind === "listItem" || node.type.name === "blockquote") {
    const first = node.firstChild;
    if (first && first.isTextblock) return first.content;
  }
  return Fragment.empty;
}

function isConvertibleTextUnit(unit: FlatUnit): boolean {
  const node = unitNode(unit);
  if (node.isTextblock) return true;
  if (unit.kind === "listItem") return Boolean(node.firstChild?.isTextblock);
  if (node.type.name === "blockquote") return Boolean(node.firstChild?.isTextblock);
  return false;
}

/**
 * Converts all selected text/list/quote units to `format` in one atomic transaction,
 * leaving non-text atom blocks (images, embeds, tables, hr) untouched.
 */
export function formatFlatUnits(
  editor: Editor,
  unitIndices: number[],
  format: BlockFormat,
): number[] {
  const { state, view } = editor;
  const schema = state.schema;
  const units = flattenDocUnits(state.doc);
  const selectedSet = new Set(unitIndices.filter((i) => i >= 0 && i < units.length));
  if (selectedSet.size === 0) return [];

  const nextUnits: FlatUnit[] = units.map((u, idx) => {
    if (!selectedSet.has(idx) || !isConvertibleTextUnit(u)) return u;
    const inline = extractInlineContentFromUnit(u);

    if (format === "paragraph" && schema.nodes.paragraph) {
      return { kind: "top", node: schema.nodes.paragraph.create(null, inline), pos: 0, end: 0 };
    }
    if ((format === "h1" || format === "h2" || format === "h3") && schema.nodes.heading) {
      const level = format === "h1" ? 1 : format === "h2" ? 2 : 3;
      return { kind: "top", node: schema.nodes.heading.create({ level }, inline), pos: 0, end: 0 };
    }
    if (format === "codeBlock" && schema.nodes.codeBlock) {
      const plain = unitNode(u).textContent;
      const content = plain ? schema.text(plain) : null;
      return { kind: "top", node: schema.nodes.codeBlock.create(null, content), pos: 0, end: 0 };
    }
    if (format === "blockquote" && schema.nodes.blockquote && schema.nodes.paragraph) {
      const para = schema.nodes.paragraph.create(null, inline);
      return { kind: "top", node: schema.nodes.blockquote.create(null, para), pos: 0, end: 0 };
    }
    if (format === "bulletList" && schema.nodes.bulletList && schema.nodes.listItem && schema.nodes.paragraph) {
      const para = schema.nodes.paragraph.create(null, inline);
      return {
        kind: "listItem",
        listType: schema.nodes.bulletList,
        listAttrs: {},
        itemNode: schema.nodes.listItem.create(null, para),
        pos: 0,
        end: 0,
      };
    }
    if (format === "orderedList" && schema.nodes.orderedList && schema.nodes.listItem && schema.nodes.paragraph) {
      const para = schema.nodes.paragraph.create(null, inline);
      return {
        kind: "listItem",
        listType: schema.nodes.orderedList,
        listAttrs: { start: 1 },
        itemNode: schema.nodes.listItem.create(null, para),
        pos: 0,
        end: 0,
      };
    }
    if (format === "taskList" && schema.nodes.taskList && schema.nodes.taskItem && schema.nodes.paragraph) {
      const para = schema.nodes.paragraph.create(null, inline);
      const checked =
        u.kind === "listItem" && u.itemNode.type.name === "taskItem"
          ? Boolean(u.itemNode.attrs.checked)
          : false;
      return {
        kind: "listItem",
        listType: schema.nodes.taskList,
        listAttrs: {},
        itemNode: schema.nodes.taskItem.create({ checked }, para),
        pos: 0,
        end: 0,
      };
    }
    return u;
  });

  const { nodes } = rebuildTopNodes(nextUnits);
  const tr = state.tr.replaceWith(0, state.doc.content.size, Fragment.from(nodes));
  view.dispatch(tr);
  return Array.from(selectedSet).sort((a, b) => a - b);
}

/**
 * Returns true if at least one selected flat unit can still move in `direction`
 * (even if another selected unit is already at the top/bottom edge).
 */
export function canMoveFlatUnits(
  totalUnits: number,
  unitIndices: number[],
  direction: "up" | "down",
): boolean {
  const sorted = Array.from(
    new Set(unitIndices.filter((i) => i >= 0 && i < totalUnits)),
  ).sort((a, b) => a - b);
  if (sorted.length === 0 || totalUnits <= 1) return false;
  if (direction === "up") {
    return sorted.some((idx, i) => idx > i);
  }
  const base = totalUnits - sorted.length;
  return sorted.some((idx, i) => idx < base + i);
}

/**
 * Moves a set of selected flat units together one step up or down and returns their new indices.
 */
export function moveFlatUnits(
  editor: Editor,
  unitIndices: number[],
  direction: "up" | "down",
): number[] {
  const { state, view } = editor;
  const units = flattenDocUnits(state.doc);
  const sorted = Array.from(
    new Set(unitIndices.filter((i) => i >= 0 && i < units.length)),
  ).sort((a, b) => a - b);
  if (sorted.length === 0) return [];

  const next = units.slice();
  const selFlags = units.map((_, i) => sorted.includes(i));
  let movedAny = false;

  if (direction === "up") {
    for (let i = 1; i < next.length; i++) {
      if (selFlags[i] && !selFlags[i - 1]) {
        [next[i - 1], next[i]] = [next[i], next[i - 1]];
        [selFlags[i - 1], selFlags[i]] = [selFlags[i], selFlags[i - 1]];
        movedAny = true;
      }
    }
  } else {
    for (let i = next.length - 2; i >= 0; i--) {
      if (selFlags[i] && !selFlags[i + 1]) {
        [next[i + 1], next[i]] = [next[i], next[i + 1]];
        [selFlags[i + 1], selFlags[i]] = [selFlags[i], selFlags[i + 1]];
        movedAny = true;
      }
    }
  }

  if (!movedAny) return sorted;

  const { nodes } = rebuildTopNodes(next);
  const tr = state.tr.replaceWith(0, state.doc.content.size, Fragment.from(nodes));
  view.dispatch(tr);

  const newIndices: number[] = [];
  for (let i = 0; i < selFlags.length; i++) {
    if (selFlags[i]) newIndices.push(i);
  }
  return newIndices;
}

/**
 * Gathers all selected flat units into one contiguous block:
 * - If there are unselected gaps between selected units:
 *   - "down" pulls all selected units together at the position of the bottom-most selected unit.
 *   - "up" pulls all selected units together at the position of the top-most selected unit.
 * - If they are already contiguous:
 *   - "down" moves the contiguous block to the very end of the document.
 *   - "up" moves the contiguous block to the very beginning of the document.
 */
export function gatherFlatUnits(
  editor: Editor,
  unitIndices: number[],
  direction: "up" | "down",
): number[] {
  const { state, view } = editor;
  const units = flattenDocUnits(state.doc);
  const sorted = Array.from(
    new Set(unitIndices.filter((i) => i >= 0 && i < units.length)),
  ).sort((a, b) => a - b);
  if (sorted.length === 0) return [];

  const selectedSet = new Set(sorted);
  const minIdx = sorted[0];
  const maxIdx = sorted[sorted.length - 1];
  const hasGaps = maxIdx - minIdx + 1 > sorted.length;

  const selectedUnits = sorted.map((i) => units[i]);
  const unselectedUnits = units.filter((_, i) => !selectedSet.has(i));

  let insertAt: number;
  if (hasGaps) {
    if (direction === "up") {
      // Number of unselected units strictly before minIdx
      insertAt = minIdx;
    } else {
      // Keep all unselected units up to maxIdx before the gathered block
      const unselectedBeforeOrAtMax = units
        .slice(0, maxIdx + 1)
        .filter((_, i) => !selectedSet.has(i)).length;
      insertAt = unselectedBeforeOrAtMax;
    }
  } else {
    insertAt = direction === "up" ? 0 : unselectedUnits.length;
  }

  const nextUnits = unselectedUnits.slice();
  nextUnits.splice(insertAt, 0, ...selectedUnits);

  const newIndices = selectedUnits.map((_, offset) => insertAt + offset);
  const unchanged =
    newIndices.length === sorted.length && newIndices.every((v, i) => v === sorted[i]);
  if (unchanged) return sorted;

  const { nodes } = rebuildTopNodes(nextUnits);
  const tr = state.tr.replaceWith(0, state.doc.content.size, Fragment.from(nodes));
  view.dispatch(tr);
  return newIndices;
}

/**
 * Duplicates all selected flat units immediately after the last selected unit
 * and returns the indices of the newly created copies.
 */
export function duplicateFlatUnits(editor: Editor, unitIndices: number[]): number[] {
  const { state, view } = editor;
  const units = flattenDocUnits(state.doc);
  const sorted = Array.from(
    new Set(unitIndices.filter((i) => i >= 0 && i < units.length)),
  ).sort((a, b) => a - b);
  if (sorted.length === 0) return [];

  const copies = sorted.map((i) => units[i]);
  const insertPos = sorted[sorted.length - 1] + 1;
  const nextUnits = units.slice();
  nextUnits.splice(insertPos, 0, ...copies);

  const { nodes } = rebuildTopNodes(nextUnits);
  const tr = state.tr.replaceWith(0, state.doc.content.size, Fragment.from(nodes));
  view.dispatch(tr.scrollIntoView());

  return copies.map((_, offset) => insertPos + offset);
}

/**
 * Serializes the selected flat units (top-level blocks and/or individual list/task items)
 * into clean, coalesced TipTap/ProseMirror top-level JSON nodes ready to be appended
 * to another document (e.g. another daily journal).
 */
export function extractFlatUnitsJson(
  editor: Editor,
  unitIndices: number[],
): Record<string, unknown>[] {
  const units = flattenDocUnits(editor.state.doc);
  const sorted = Array.from(
    new Set(unitIndices.filter((i) => i >= 0 && i < units.length)),
  ).sort((a, b) => a - b);
  if (sorted.length === 0) return [];

  const selected = sorted.map((i) => units[i]);
  const { nodes } = rebuildTopNodes(selected);
  return nodes.map((n) => n.toJSON() as Record<string, unknown>);
}

/**
 * Returns a short human-readable description of a single unit or a count summary
 * for multiple selected units.
 */
export function describeFlatUnits(editor: Editor, unitIndices: number[]): string {
  const units = flattenDocUnits(editor.state.doc);
  const sorted = Array.from(
    new Set(unitIndices.filter((i) => i >= 0 && i < units.length)),
  ).sort((a, b) => a - b);
  if (sorted.length === 0) return "";
  if (sorted.length === 1) {
    return describeUnit(units[sorted[0]]);
  }
  return `${sorted.length}× ${describeUnit(units[sorted[0]])}`;
}

function isEmptyParagraphJson(node: unknown): boolean {
  if (!node || typeof node !== "object") return false;
  const rec = node as Record<string, unknown>;
  if (rec.type !== "paragraph") return false;
  if (rec.content === undefined || rec.content === null) return true;
  return Array.isArray(rec.content) && rec.content.length === 0;
}

function sameJsonAttrs(a: unknown, b: unknown): boolean {
  const objA = a && typeof a === "object" ? (a as Record<string, unknown>) : {};
  const objB = b && typeof b === "object" ? (b as Record<string, unknown>) : {};
  const keysA = Object.keys(objA).filter((k) => objA[k] !== undefined);
  const keysB = Object.keys(objB).filter((k) => objB[k] !== undefined);
  if (keysA.length !== keysB.length) return false;
  for (const k of keysA) {
    if (objA[k] !== objB[k]) return false;
  }
  return true;
}

/**
 * Appends TipTap/ProseMirror top-level JSON nodes to a target document,
 * trimming trailing empty paragraphs first and coalescing adjacent identical
 * list types (e.g. appending a moved checkbox into an existing trailing taskList).
 */
export function appendBlocksToDocJson(
  targetDoc: Record<string, unknown> | null | undefined,
  blocksToAppend: Record<string, unknown>[],
): Record<string, unknown> {
  const existing =
    targetDoc && Array.isArray(targetDoc.content)
      ? (targetDoc.content.map((n) =>
          n && typeof n === "object" ? { ...(n as Record<string, unknown>) } : n,
        ) as Record<string, unknown>[])
      : [];

  // Trim trailing empty paragraphs so newly moved blocks don't leave awkward blank gaps
  // (especially in freshly created journals whose initial content is [{ type: "paragraph" }]).
  while (existing.length > 0 && isEmptyParagraphJson(existing[existing.length - 1])) {
    existing.pop();
  }

  for (const rawBlock of blocksToAppend) {
    if (!rawBlock || typeof rawBlock !== "object") continue;
    const block = { ...rawBlock };
    const blockType = typeof block.type === "string" ? block.type : "";
    const last = existing.length > 0 ? existing[existing.length - 1] : null;
    const lastType = last && typeof last.type === "string" ? last.type : "";

    if (
      last &&
      LIST_TYPES.has(blockType) &&
      blockType === lastType &&
      sameJsonAttrs(last.attrs, block.attrs) &&
      Array.isArray(last.content) &&
      Array.isArray(block.content)
    ) {
      existing[existing.length - 1] = {
        ...last,
        content: [...last.content, ...block.content],
      };
    } else {
      existing.push(block);
    }
  }

  if (existing.length === 0) {
    return { type: "doc", content: [{ type: "paragraph" }] };
  }

  return ensureTrailingParagraphJson({
    ...(targetDoc && typeof targetDoc === "object" ? targetDoc : {}),
    type: "doc",
    content: existing,
  });
}

/**
 * Deletes all selected flat units in a single atomic transaction.
 */
export function deleteFlatUnits(editor: Editor, unitIndices: number[]): boolean {
  const { state, view } = editor;
  const units = flattenDocUnits(state.doc);
  const selectedSet = new Set(unitIndices.filter((i) => i >= 0 && i < units.length));
  if (selectedSet.size === 0) return false;

  const remaining = units.filter((_, i) => !selectedSet.has(i));
  if (remaining.length === 0) {
    const emptyPara = state.schema.nodes.paragraph.create();
    const tr = state.tr.replaceWith(0, state.doc.content.size, Fragment.from([emptyPara]));
    tr.setSelection(TextSelection.near(tr.doc.resolve(1)));
    view.dispatch(tr.scrollIntoView());
    return true;
  }

  const { nodes } = rebuildTopNodes(remaining);
  const tr = state.tr.replaceWith(0, state.doc.content.size, Fragment.from(nodes));
  view.dispatch(tr.scrollIntoView());
  return true;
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
      new Plugin<MultiSelectPluginState>({
        key: multiSelectPluginKey,
        state: {
          init: () => ({ active: false, selected: new Set<number>() }),
          apply: (tr, prev) => {
            const meta = tr.getMeta(multiSelectPluginKey) as MultiSelectPluginState | undefined;
            if (meta) return meta;
            return prev;
          },
        },
        props: {
          decorations: (state) => {
            const st = multiSelectPluginKey.getState(state);
            if (!st || !st.active) return DecorationSet.empty;
            const units = flattenDocUnits(state.doc);
            const decos: Decoration[] = [];
            for (let idx = 0; idx < units.length; idx++) {
              const u = units[idx];
              const isSelected = st.selected.has(idx);
              decos.push(
                Decoration.node(u.pos, u.end, {
                  class: isSelected
                    ? "editor-unit-selectable editor-unit-selected"
                    : "editor-unit-selectable",
                  "data-select-unit-idx": String(idx),
                  "data-unit-selected": isSelected ? "true" : "false",
                }),
              );
            }
            return DecorationSet.create(state.doc, decos);
          },
        },
      }),
    ];
  },
});
