import type { Entity, JournalNoteEntry } from "../types";

export interface JournalTaskMention {
  id: string;
  label: string;
  icon: string | null;
}

export interface TaskRecurrenceRule {
  unit: "days" | "weeks" | "months" | "years";
  interval: number;
  token: string;
  labelDe: string;
  labelEn: string;
}

export const TASK_RECURRENCE_PRESETS: TaskRecurrenceRule[] = [
  { unit: "days", interval: 1, token: "↻ täglich", labelDe: "Täglich", labelEn: "Daily" },
  { unit: "weeks", interval: 1, token: "↻ wöchentlich", labelDe: "Wöchentlich", labelEn: "Weekly" },
  { unit: "days", interval: 14, token: "↻ alle 14 Tage", labelDe: "Alle 14 Tage", labelEn: "Every 14 days" },
  { unit: "months", interval: 1, token: "↻ monatlich", labelDe: "Monatlich", labelEn: "Monthly" },
  { unit: "years", interval: 1, token: "↻ jährlich", labelDe: "Jährlich", labelEn: "Yearly" },
];

const RECURRENCE_REGEX =
  /(?:↻|🔁)\s*(?:(täglich|daily)|(wöchentlich|woechentlich|weekly)|(monatlich|monthly)|(jährlich|jaehrlich|yearly)|(?:alle|every)\s+(\d{1,3})\s*(tage?n?|days?|wochen?|weeks?|monate?n?|months?|jahre?n?|years?))/i;

export function parseTaskRecurrence(text: string): TaskRecurrenceRule | null {
  const m = RECURRENCE_REGEX.exec(text);
  if (!m) return null;
  if (m[1]) return TASK_RECURRENCE_PRESETS[0];
  if (m[2]) return TASK_RECURRENCE_PRESETS[1];
  if (m[3]) return TASK_RECURRENCE_PRESETS[3];
  if (m[4]) return TASK_RECURRENCE_PRESETS[4];
  const n = Math.max(1, Math.min(365, Number.parseInt(m[5] ?? "1", 10) || 1));
  const uRaw = (m[6] ?? "").toLowerCase();
  if (uRaw.startsWith("t") || uRaw.startsWith("d")) {
    return {
      unit: "days",
      interval: n,
      token: n === 1 ? "↻ täglich" : `↻ alle ${n} Tage`,
      labelDe: n === 1 ? "Täglich" : `Alle ${n} Tage`,
      labelEn: n === 1 ? "Daily" : `Every ${n} days`,
    };
  }
  if (uRaw.startsWith("w")) {
    return {
      unit: "weeks",
      interval: n,
      token: n === 1 ? "↻ wöchentlich" : `↻ alle ${n} Wochen`,
      labelDe: n === 1 ? "Wöchentlich" : `Alle ${n} Wochen`,
      labelEn: n === 1 ? "Weekly" : `Every ${n} weeks`,
    };
  }
  if (uRaw.startsWith("m")) {
    return {
      unit: "months",
      interval: n,
      token: n === 1 ? "↻ monatlich" : `↻ alle ${n} Monate`,
      labelDe: n === 1 ? "Monatlich" : `Alle ${n} Monate`,
      labelEn: n === 1 ? "Monthly" : `Every ${n} months`,
    };
  }
  return {
    unit: "years",
    interval: n,
    token: n === 1 ? "↻ jährlich" : `↻ alle ${n} Jahre`,
    labelDe: n === 1 ? "Jährlich" : `Alle ${n} Jahre`,
    labelEn: n === 1 ? "Yearly" : `Every ${n} years`,
  };
}

export function computeNextRecurrenceDayKey(fromDayKey: string, rule: TaskRecurrenceRule): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(fromDayKey);
  if (!m) return fromDayKey;
  const year = Number(m[1]);
  const monthIdx = Number(m[2]) - 1;
  const day = Number(m[3]);
  let target: Date;
  if (rule.unit === "days") {
    target = new Date(year, monthIdx, day + rule.interval);
  } else if (rule.unit === "weeks") {
    target = new Date(year, monthIdx, day + rule.interval * 7);
  } else if (rule.unit === "months") {
    const rawMonth = monthIdx + rule.interval;
    const tYear = year + Math.floor(rawMonth / 12);
    const tMonth = ((rawMonth % 12) + 12) % 12;
    const maxDay = new Date(tYear, tMonth + 1, 0).getDate();
    target = new Date(tYear, tMonth, Math.min(day, maxDay));
  } else {
    const tYear = year + rule.interval;
    const maxDay = new Date(tYear, monthIdx + 1, 0).getDate();
    target = new Date(tYear, monthIdx, Math.min(day, maxDay));
  }
  const y = String(target.getFullYear()).padStart(4, "0");
  const mo = String(target.getMonth() + 1).padStart(2, "0");
  const da = String(target.getDate()).padStart(2, "0");
  return `${y}-${mo}-${da}`;
}

export function stripTaskRecurrenceMarker(text: string): string {
  return text.replace(RECURRENCE_REGEX, "").replace(/\s{2,}/g, " ").trim();
}

export function setTaskItemRecurrenceInDoc(
  docJson: Record<string, unknown>,
  path: number[],
  token: string | null,
): Record<string, unknown> {
  const cloned = deepClone(docJson);
  const target = getNodeAtPath(cloned, path);
  if (!target || target.type !== "taskItem" || !Array.isArray(target.content)) {
    return cloned;
  }
  const para = target.content.find((n) => isRecord(n) && n.type === "paragraph") as
    | Record<string, unknown>
    | undefined;
  if (!para) return cloned;
  const inline = Array.isArray(para.content) ? [...para.content] : [];
  for (let i = inline.length - 1; i >= 0; i -= 1) {
    const node = inline[i];
    if (isRecord(node) && node.type === "text" && typeof node.text === "string") {
      const cleaned = node.text.replace(RECURRENCE_REGEX, "").replace(/\s{2,}/g, " ");
      if (cleaned.trim() === "" && node.text !== cleaned) {
        inline.splice(i, 1);
      } else {
        node.text = cleaned.trimEnd();
      }
    }
  }
  if (token) {
    inline.push({ type: "text", text: ` ${token}` });
  }
  para.content = inline;
  return ensureNonEmptyDoc(cloned);
}

export function hasEquivalentTaskTextInDoc(
  docJson: Record<string, unknown>,
  expectedText: string,
): boolean {
  const norm = expectedText.trim().toLowerCase();
  if (!norm) return false;
  let found = false;
  const walk = (node: Record<string, unknown>) => {
    if (found) return;
    if (node.type === "taskItem") {
      const txt = getHeadingPlainText(node).trim().toLowerCase();
      if (txt === norm) {
        found = true;
        return;
      }
    }
    if (Array.isArray(node.content)) {
      for (const c of node.content) {
        if (isRecord(c)) walk(c);
      }
    }
  };
  walk(docJson);
  return found;
}

export interface OpenJournalTask {
  /** Stable key for UI selection (entityId + structural path) */
  uid: string;
  entityId: string;
  dayKey: string;
  journalTitle: string;
  /** Index path inside docJson.content tree leading to the taskItem node */
  path: number[];
  /** Human-readable plain text of the task (including nested sub-items preview if any) */
  text: string;
  /** Number of nested sub-items attached to this taskItem */
  subItemCount: number;
  /** Linked @mentions inside this taskItem */
  mentions: JournalTaskMention[];
  /** True when the task carries the `!` priority marker (`! Task` or `Task !`) */
  isPriority: boolean;
  /** Parsed recurrence rule (`↻ täglich`, `↻ wöchentlich`, `↻ monatlich`, etc.) */
  recurrence: TaskRecurrenceRule | null;
  /** Deep-cloned TipTap taskItem JSON node (preserves formatting, links, mentions, sub-lists) */
  nodeJson: Record<string, unknown>;
}

export function hasTaskPriorityMarker(text: string): boolean {
  const trimmed = text.trim();
  return trimmed === "!" || trimmed.startsWith("! ") || trimmed.endsWith(" !");
}

export function stripTaskPriorityMarker(text: string): string {
  let s = text.trim();
  while (s.startsWith("! ")) s = s.slice(2).trimStart();
  while (s.endsWith(" !")) s = s.slice(0, -2).trimEnd();
  return s === "!" ? "" : s;
}

const ISO_DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const TASK_HEADING_RE = /^(aufgaben|tasks?|to-?dos?)$/i;
const STORAGE_DAYS_KEY = "seshat_journal_tasks_days_back";

export const JOURNAL_TASK_DAY_PRESETS = [3, 7, 14, 30] as const;

export function loadJournalTasksDaysBack(): number {
  try {
    const raw = localStorage.getItem(STORAGE_DAYS_KEY);
    if (!raw) return 7;
    const n = Number.parseInt(raw, 10);
    if (Number.isFinite(n) && n >= 1 && n <= 365) return n;
  } catch {
    // ignore storage errors
  }
  return 7;
}

export function saveJournalTasksDaysBack(days: number): void {
  const clamped = Math.max(1, Math.min(365, Math.round(days)));
  try {
    localStorage.setItem(STORAGE_DAYS_KEY, String(clamped));
  } catch {
    // ignore storage errors
  }
}

export function shiftDayKey(dayKey: string, deltaDays: number): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dayKey);
  if (!m) return dayKey;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + deltaDays);
  const y = String(d.getFullYear()).padStart(4, "0");
  const mo = String(d.getMonth() + 1).padStart(2, "0");
  const da = String(d.getDate()).padStart(2, "0");
  return `${y}-${mo}-${da}`;
}

function deepClone<T>(val: T): T {
  return JSON.parse(JSON.stringify(val)) as T;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return Boolean(v && typeof v === "object" && !Array.isArray(v));
}

function getChildren(node: Record<string, unknown>): Record<string, unknown>[] {
  return Array.isArray(node.content)
    ? (node.content.filter(isRecord) as Record<string, unknown>[])
    : [];
}

function extractNodeSummary(
  node: Record<string, unknown>,
  titleById: Map<string, { title: string; icon: string }>,
  mentions: JournalTaskMention[],
  seenMentionIds: Set<string>,
  depth = 0,
): { text: string; subItemCount: number } {
  const type = typeof node.type === "string" ? node.type : "";
  const attrs = isRecord(node.attrs) ? node.attrs : null;

  if (type === "text") {
    return { text: typeof node.text === "string" ? node.text : "", subItemCount: 0 };
  }

  if (type === "hardBreak") {
    return { text: " ", subItemCount: 0 };
  }

  if (type === "seshatMention" && attrs) {
    const id = typeof attrs.id === "string" ? attrs.id : "";
    const fallback = typeof attrs.label === "string" ? attrs.label : "";
    const live = id ? titleById.get(id) : undefined;
    const label = (live?.title || fallback).trim();
    const icon = live?.icon ?? (typeof attrs.icon === "string" ? attrs.icon : null);
    if (id && label && !seenMentionIds.has(id)) {
      seenMentionIds.add(id);
      mentions.push({ id, label, icon });
    }
    return { text: label ? `@${label}` : "", subItemCount: 0 };
  }

  if (type === "seshatImage" && attrs) {
    const caption = typeof attrs.caption === "string" ? attrs.caption : "";
    const filename = typeof attrs.filename === "string" ? attrs.filename : "";
    return { text: caption || filename || "[Bild]", subItemCount: 0 };
  }

  if (type === "seshatEmbed" && attrs) {
    const id = typeof attrs.entityId === "string" ? attrs.entityId : "";
    const fallback = typeof attrs.title === "string" ? attrs.title : "";
    const live = id ? titleById.get(id) : undefined;
    const label = (live?.title || fallback).trim();
    if (id && label && !seenMentionIds.has(id)) {
      seenMentionIds.add(id);
      mentions.push({ id, label, icon: live?.icon ?? null });
    }
    return { text: label, subItemCount: 0 };
  }

  const children = getChildren(node);
  if (children.length === 0) return { text: "", subItemCount: 0 };

  // Inside a taskItem, count nested list items separately and keep the primary paragraph text crisp
  if (type === "taskItem" && depth === 0) {
    const primaryParts: string[] = [];
    let subItemCount = 0;
    for (const child of children) {
      const cType = typeof child.type === "string" ? child.type : "";
      if (cType === "taskList" || cType === "bulletList" || cType === "orderedList") {
        subItemCount += getChildren(child).length;
      } else {
        const res = extractNodeSummary(child, titleById, mentions, seenMentionIds, depth + 1);
        if (res.text.trim()) primaryParts.push(res.text.trim());
        subItemCount += res.subItemCount;
      }
    }
    return {
      text: primaryParts.join(" ").replace(/\s+/g, " ").trim(),
      subItemCount,
    };
  }

  const parts: string[] = [];
  let subItemCount = 0;
  for (const child of children) {
    const res = extractNodeSummary(child, titleById, mentions, seenMentionIds, depth + 1);
    if (res.text) parts.push(res.text);
    subItemCount += res.subItemCount;
  }
  const sep = type === "paragraph" || type === "heading" ? "" : " ";
  return {
    text: parts.join(sep).replace(/\s+/g, " ").trim(),
    subItemCount,
  };
}

/**
 * Extracts all open (unchecked), non-empty top-level taskItems from daily journal entries.
 * Nested taskItems stay attached to their parent taskItem so moving a task preserves its sub-items.
 */
export function extractOpenJournalTasks(
  notes: JournalNoteEntry[],
  entityLookup: Map<string, { title: string; icon: string }>,
): OpenJournalTask[] {
  const result: OpenJournalTask[] = [];

  for (const entry of notes) {
    if (entry.scope !== "daily") continue;
    const dayKey = entry.dayKey.trim();
    if (!ISO_DAY_RE.test(dayKey)) continue;
    if (!isRecord(entry.docJson)) continue;

    const walk = (node: Record<string, unknown>, path: number[], insideTaskItem: boolean) => {
      if (!Array.isArray(node.content)) return;
      for (let i = 0; i < node.content.length; i++) {
        const child = node.content[i];
        if (!isRecord(child)) continue;
        const childPath = [...path, i];
        const childType = typeof child.type === "string" ? child.type : "";

        if (childType === "taskItem") {
          // Do not extract nested sub-tasks as independent top-level items when parent is open
          if (insideTaskItem) continue;
          const attrs = isRecord(child.attrs) ? child.attrs : {};
          const checked = attrs.checked === true;
          if (!checked) {
            const mentions: JournalTaskMention[] = [];
            const seenMentionIds = new Set<string>();
            const { text, subItemCount } = extractNodeSummary(
              child,
              entityLookup,
              mentions,
              seenMentionIds,
              0,
            );
            // Skip completely empty checkboxes like "- [ ] "
            if (text.trim().length > 0 || mentions.length > 0) {
              result.push({
                uid: `${entry.entityId}:${childPath.join(".")}`,
                entityId: entry.entityId,
                dayKey,
                journalTitle: entry.title,
                path: childPath,
                text: text || mentions.map((m) => `@${m.label}`).join(" "),
                subItemCount,
                mentions,
                isPriority: hasTaskPriorityMarker(text),
                recurrence: parseTaskRecurrence(text),
                nodeJson: deepClone(child),
              });
            }
          } else {
            // If parent task is already checked, still check if any nested sub-task was left open
            walk(child, childPath, false);
          }
          continue;
        }

        walk(child, childPath, insideTaskItem);
      }
    };

    walk(entry.docJson, [], false);
  }

  return result;
}

function getNodeAtPath(
  root: Record<string, unknown>,
  path: number[],
): Record<string, unknown> | null {
  let cur: Record<string, unknown> = root;
  for (const idx of path) {
    if (!Array.isArray(cur.content) || idx < 0 || idx >= cur.content.length) {
      return null;
    }
    const next = cur.content[idx];
    if (!isRecord(next)) return null;
    cur = next;
  }
  return cur;
}

function comparePathsDesc(a: number[], b: number[]): number {
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i++) {
    if (a[i] !== b[i]) return b[i] - a[i];
  }
  return b.length - a.length;
}

function ensureNonEmptyDoc(doc: Record<string, unknown>): Record<string, unknown> {
  if (!Array.isArray(doc.content) || doc.content.length === 0) {
    return { ...doc, type: "doc", content: [{ type: "paragraph" }] };
  }
  return doc;
}

/**
 * Sets `attrs.checked = checked` on the specified taskItem paths in a cloned docJson.
 */
export function setTaskItemsCheckedInDoc(
  docJson: Record<string, unknown>,
  paths: number[][],
  checked: boolean,
): { nextDoc: Record<string, unknown>; changedCount: number } {
  const cloned = deepClone(docJson);
  let changedCount = 0;

  for (const path of paths) {
    const target = getNodeAtPath(cloned, path);
    if (!target || target.type !== "taskItem") continue;
    const attrs = isRecord(target.attrs) ? { ...target.attrs } : {};
    if (Boolean(attrs.checked) !== checked) {
      attrs.checked = checked;
      target.attrs = attrs;
      changedCount += 1;
    }
  }

  return { nextDoc: ensureNonEmptyDoc(cloned), changedCount };
}

/**
 * Removes the specified taskItems from a cloned docJson (Variant A: real cut & move),
 * cleaning up any taskList containers that become empty.
 */
export function removeTaskItemsFromDoc(
  docJson: Record<string, unknown>,
  paths: number[][],
): { nextDoc: Record<string, unknown>; removedNodes: Record<string, unknown>[] } {
  const cloned = deepClone(docJson);
  // Capture nodes in their original document order before mutating
  const sortedAsc = [...paths].sort((a, b) => -comparePathsDesc(a, b));
  const removedNodes: Record<string, unknown>[] = [];
  for (const path of sortedAsc) {
    const node = getNodeAtPath(cloned, path);
    if (node && node.type === "taskItem") {
      removedNodes.push(deepClone(node));
    }
  }

  // Delete in reverse path order so earlier indices remain valid
  const sortedDesc = [...paths].sort(comparePathsDesc);
  for (const path of sortedDesc) {
    if (path.length === 0) continue;
    const parentPath = path.slice(0, -1);
    const idx = path[path.length - 1];
    const parent = getNodeAtPath(cloned, parentPath);
    if (!parent || !Array.isArray(parent.content)) continue;
    const target = parent.content[idx];
    if (!isRecord(target) || target.type !== "taskItem") continue;
    parent.content.splice(idx, 1);

    // If parent taskList is now empty, remove it from its own parent
    if (parent.type === "taskList" && parent.content.length === 0 && parentPath.length > 0) {
      const grandParentPath = parentPath.slice(0, -1);
      const listIdx = parentPath[parentPath.length - 1];
      const grandParent = getNodeAtPath(cloned, grandParentPath);
      if (grandParent && Array.isArray(grandParent.content)) {
        grandParent.content.splice(listIdx, 1);
      }
    }
  }

  return { nextDoc: ensureNonEmptyDoc(cloned), removedNodes };
}

function getHeadingPlainText(node: Record<string, unknown>): string {
  const parts: string[] = [];
  const walk = (n: Record<string, unknown>) => {
    if (n.type === "text" && typeof n.text === "string") parts.push(n.text);
    if (Array.isArray(n.content)) {
      for (const c of n.content) {
        if (isRecord(c)) walk(c);
      }
    }
  };
  walk(node);
  return parts.join("").trim();
}

function isEmptyParagraph(node: unknown): boolean {
  if (!isRecord(node) || node.type !== "paragraph") return false;
  if (!Array.isArray(node.content) || node.content.length === 0) return true;
  return node.content.every(
    (c) => isRecord(c) && c.type === "text" && typeof c.text === "string" && c.text.trim() === "",
  );
}

/**
 * Appends taskItem nodes into a target daily journal docJson:
 * 1. If a heading named "Aufgaben" / "Tasks" / "To-Do" exists, appends to the last taskList
 *    inside that section (or creates a taskList at the end of that section).
 * 2. Otherwise, if the document ends with a taskList (ignoring trailing empty paragraphs),
 *    appends to that taskList.
 * 3. Otherwise, appends a new taskList at the end of the document.
 */
export function appendTaskItemsToJournalDoc(
  docJson: Record<string, unknown>,
  taskItems: Record<string, unknown>[],
): Record<string, unknown> {
  if (taskItems.length === 0) return docJson;

  const normalizedItems = taskItems.map((item) => {
    const clone = deepClone(item);
    const attrs = isRecord(clone.attrs) ? { ...clone.attrs } : {};
    attrs.checked = false;
    clone.attrs = attrs;
    return clone;
  });

  const cloned = deepClone(docJson);
  const content: unknown[] = Array.isArray(cloned.content) ? cloned.content : [];
  cloned.type = "doc";
  cloned.content = content;

  // Trim pure-empty doc so we don't leave an awkward blank line above the first task list
  const isDocCompletelyEmpty = content.length === 0 || content.every(isEmptyParagraph);
  if (isDocCompletelyEmpty) {
    cloned.content = [
      {
        type: "taskList",
        content: normalizedItems,
      },
    ];
    return cloned;
  }

  // 1. Look for an existing "Aufgaben" / "Tasks" heading
  let tasksHeadingIdx = -1;
  let tasksHeadingLevel = 2;
  for (let i = 0; i < content.length; i++) {
    const node = content[i];
    if (!isRecord(node) || node.type !== "heading") continue;
    const text = getHeadingPlainText(node);
    if (TASK_HEADING_RE.test(text)) {
      tasksHeadingIdx = i;
      const lvl = isRecord(node.attrs) && typeof node.attrs.level === "number" ? node.attrs.level : 2;
      tasksHeadingLevel = lvl;
      break;
    }
  }

  if (tasksHeadingIdx !== -1) {
    let sectionEnd = content.length;
    for (let i = tasksHeadingIdx + 1; i < content.length; i++) {
      const node = content[i];
      if (isRecord(node) && node.type === "heading") {
        const lvl = isRecord(node.attrs) && typeof node.attrs.level === "number" ? node.attrs.level : 2;
        if (lvl <= tasksHeadingLevel) {
          sectionEnd = i;
          break;
        }
      }
    }

    // Find last taskList inside the Aufgaben section
    let lastTaskListIdx = -1;
    for (let i = tasksHeadingIdx + 1; i < sectionEnd; i++) {
      const node = content[i];
      if (isRecord(node) && node.type === "taskList") {
        lastTaskListIdx = i;
      }
    }

    if (lastTaskListIdx !== -1) {
      const listNode = content[lastTaskListIdx] as Record<string, unknown>;
      const listContent = Array.isArray(listNode.content) ? listNode.content : [];
      listNode.content = [...listContent, ...normalizedItems];
      return cloned;
    }

    // Insert new taskList right before trailing empty paragraphs at sectionEnd
    let insertAt = sectionEnd;
    while (insertAt > tasksHeadingIdx + 1 && isEmptyParagraph(content[insertAt - 1])) {
      insertAt -= 1;
    }
    content.splice(insertAt, 0, {
      type: "taskList",
      content: normalizedItems,
    });
    return cloned;
  }

  // 2. Check if the last non-empty top-level block is already a taskList
  let lastNonEmptyIdx = content.length - 1;
  while (lastNonEmptyIdx >= 0 && isEmptyParagraph(content[lastNonEmptyIdx])) {
    lastNonEmptyIdx -= 1;
  }

  if (lastNonEmptyIdx >= 0) {
    const lastNode = content[lastNonEmptyIdx];
    if (isRecord(lastNode) && lastNode.type === "taskList") {
      const listContent = Array.isArray(lastNode.content) ? lastNode.content : [];
      lastNode.content = [...listContent, ...normalizedItems];
      return cloned;
    }
  }

  // 3. Append a fresh taskList after the last non-empty block
  content.splice(lastNonEmptyIdx + 1, 0, {
    type: "taskList",
    content: normalizedItems,
  });
  return cloned;
}

export interface JournalDocSnapshot {
  entityId: string;
  previousDocJson: Record<string, unknown>;
}

export interface JournalTaskMutationResult {
  movedCount: number;
  updatedEntities: Entity[];
  snapshots: JournalDocSnapshot[];
}
