import { Extension, type Editor } from "@tiptap/react";
import type { Node as PMNode, ResolvedPos } from "@tiptap/pm/model";
import { Plugin, PluginKey, type Selection, TextSelection } from "@tiptap/pm/state";
import { CellSelection, TableMap } from "@tiptap/pm/tables";
import type { EditorView } from "@tiptap/pm/view";

const CELL_NODE_NAMES = new Set(["tableCell", "tableHeader"]);
const tableSmartSelectPluginKey = new PluginKey("seshatTableSmartSelect");

interface TableContext {
  cellDepth: number | null;
  tableDepth: number | null;
}

function findTableContext($pos: ResolvedPos): TableContext {
  let cellDepth: number | null = null;
  let tableDepth: number | null = null;

  for (let d = $pos.depth; d >= 1; d -= 1) {
    const name = $pos.node(d).type.name;
    if (cellDepth === null && CELL_NODE_NAMES.has(name)) {
      cellDepth = d;
    }
    if (tableDepth === null && name === "table") {
      tableDepth = d;
      break;
    }
  }

  return { cellDepth, tableDepth };
}

function buildRangeSelection(doc: PMNode, start: number, end: number): Selection | null {
  const safeStart = Math.max(0, Math.min(start, doc.content.size));
  const safeEnd = Math.max(safeStart, Math.min(end, doc.content.size));
  const sel = TextSelection.between(doc.resolve(safeStart), doc.resolve(safeEnd));
  if (sel.from >= safeStart && sel.to <= safeEnd) {
    return sel;
  }
  return null;
}

function buildWholeTableSelection(
  doc: PMNode,
  $posInTable: ResolvedPos,
  tableDepth: number,
): Selection | null {
  const tableNode = $posInTable.node(tableDepth);
  const tableStart = $posInTable.start(tableDepth);
  const tableEnd = $posInTable.end(tableDepth);

  try {
    const map = TableMap.get(tableNode);
    if (map.map.length > 0) {
      const firstCellOffset = map.map[0];
      const lastCellOffset = map.map[map.map.length - 1];
      return CellSelection.create(
        doc,
        tableStart + firstCellOffset,
        tableStart + lastCellOffset,
      );
    }
  } catch {
    // Fallback to text selection across table content if TableMap cannot parse
  }

  return buildRangeSelection(doc, tableStart, tableEnd);
}

function isWholeTableSelected(
  selection: Selection,
  $posInTable: ResolvedPos,
  tableDepth: number,
): boolean {
  const tableNode = $posInTable.node(tableDepth);
  const tableStart = $posInTable.start(tableDepth);
  const tableEnd = $posInTable.end(tableDepth);

  if (selection instanceof CellSelection) {
    try {
      const map = TableMap.get(tableNode);
      const uniqueCellOffsets = new Set(map.map);
      let selectedCount = 0;
      selection.forEachCell(() => {
        selectedCount += 1;
      });
      return selectedCount >= uniqueCellOffsets.size;
    } catch {
      return false;
    }
  }

  const wholeTextSel = buildRangeSelection($posInTable.doc, tableStart, tableEnd);
  if (!wholeTextSel) return false;
  return selection.from <= wholeTextSel.from && selection.to >= wholeTextSel.to;
}

function selectCellAtDepth(view: EditorView, $pos: ResolvedPos, cellDepth: number): boolean {
  const cellStart = $pos.start(cellDepth);
  const cellEnd = $pos.end(cellDepth);
  const cellSel = buildRangeSelection(view.state.doc, cellStart, cellEnd);
  if (!cellSel) return false;

  view.dispatch(view.state.tr.setSelection(cellSel).scrollIntoView());
  view.focus();
  return true;
}

/**
 * Selects the full content of the table cell currently containing the selection.
 * Returns false if the selection is not inside a table cell.
 */
export function selectCurrentTableCell(editor: Editor | null): boolean {
  if (!editor || editor.isDestroyed) return false;
  const { selection } = editor.state;

  // If a CellSelection is active, select the anchor cell's content
  const $anchor =
    selection instanceof CellSelection
      ? editor.state.doc.resolve(selection.$anchorCell.pos + 1)
      : selection.$from;

  const ctx = findTableContext($anchor);
  if (ctx.cellDepth === null) return false;
  return selectCellAtDepth(editor.view, $anchor, ctx.cellDepth);
}

/**
 * Ergonomic table selection for TipTap:
 * - Staged Ctrl/Cmd+A inside tables:
 *   1st press: select entire content of the current table cell
 *   2nd press: select the entire table
 *   3rd press: fall through to default select-all (entire document)
 * - Alt + Left-Click inside a table cell selects that entire cell immediately.
 */
export const TableSmartSelectExtension = Extension.create({
  name: "tableSmartSelect",
  // Run ahead of default StarterKit/ProseMirror keymaps so Mod-a intercepts cleanly inside tables
  priority: 1000,

  addKeyboardShortcuts() {
    return {
      "Mod-a": () => {
        const { state, view } = this.editor;
        const { selection, doc } = state;

        // Case A: Already a CellSelection (e.g. from drag-selecting cells or 2nd Ctrl+A)
        if (selection instanceof CellSelection) {
          const $anchorInside = doc.resolve(selection.$anchorCell.pos + 1);
          const ctx = findTableContext($anchorInside);
          if (ctx.tableDepth === null) return false;

          // Already covers the entire table -> 3rd Ctrl+A selects whole document
          if (isWholeTableSelected(selection, $anchorInside, ctx.tableDepth)) {
            return false;
          }

          // Partial CellSelection -> expand to entire table
          const tableSel = buildWholeTableSelection(doc, $anchorInside, ctx.tableDepth);
          if (!tableSel) return false;
          view.dispatch(state.tr.setSelection(tableSel));
          return true;
        }

        // Case B: Regular selection — only intercept when BOTH ends are inside the same table
        const fromCtx = findTableContext(selection.$from);
        const toCtx = findTableContext(selection.$to);
        if (
          fromCtx.tableDepth === null ||
          toCtx.tableDepth === null ||
          selection.$from.before(fromCtx.tableDepth) !== selection.$to.before(toCtx.tableDepth)
        ) {
          return false;
        }

        const tableDepth = fromCtx.tableDepth;

        // If the entire table is already selected -> 3rd Ctrl+A selects whole document
        if (isWholeTableSelected(selection, selection.$from, tableDepth)) {
          return false;
        }

        // Stage 1: Cursor/selection is within a single cell -> select full cell content first
        if (
          fromCtx.cellDepth !== null &&
          toCtx.cellDepth !== null &&
          selection.$from.before(fromCtx.cellDepth) === selection.$to.before(toCtx.cellDepth)
        ) {
          const cellStart = selection.$from.start(fromCtx.cellDepth);
          const cellEnd = selection.$from.end(fromCtx.cellDepth);
          const cellSel = buildRangeSelection(doc, cellStart, cellEnd);

          if (cellSel) {
            const alreadyFullCell =
              selection.from <= cellSel.from && selection.to >= cellSel.to;
            if (!alreadyFullCell) {
              view.dispatch(state.tr.setSelection(cellSel));
              return true;
            }
          }
        }

        // Stage 2: Cell is already fully selected (or selection spans multiple cells) -> select whole table
        const tableSel = buildWholeTableSelection(doc, selection.$from, tableDepth);
        if (!tableSel) return false;
        view.dispatch(state.tr.setSelection(tableSel));
        return true;
      },
    };
  },

  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: tableSmartSelectPluginKey,
        props: {
          handleDOMEvents: {
            mousedown(view, event) {
              if (
                !event.altKey ||
                event.button !== 0 ||
                event.ctrlKey ||
                event.metaKey ||
                event.shiftKey
              ) {
                return false;
              }
              const target = event.target;
              if (!(target instanceof Element)) return false;
              if (target.closest(".seshat-embed-card, button, input, textarea, select")) {
                return false;
              }
              const cellEl = target.closest("td, th");
              if (!cellEl || !view.dom.contains(cellEl)) return false;

              try {
                const domPos = view.posAtDOM(cellEl, 0);
                let $pos = view.state.doc.resolve(domPos);
                let ctx = findTableContext($pos);
                if (
                  ctx.cellDepth === null &&
                  $pos.nodeAfter &&
                  CELL_NODE_NAMES.has($pos.nodeAfter.type.name)
                ) {
                  $pos = view.state.doc.resolve(domPos + 1);
                  ctx = findTableContext($pos);
                }
                if (ctx.cellDepth === null) return false;

                event.preventDefault();
                return selectCellAtDepth(view, $pos, ctx.cellDepth);
              } catch {
                return false;
              }
            },
          },
        },
      }),
    ];
  },
});
