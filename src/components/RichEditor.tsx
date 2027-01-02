import { useEffect, useMemo, useRef, useState } from "react";
import { EditorContent, useEditor, type Editor } from "@tiptap/react";
import { Fragment, Slice, type Node as PMNode } from "@tiptap/pm/model";
import { TextSelection } from "@tiptap/pm/state";
import StarterKit from "@tiptap/starter-kit";
import Placeholder from "@tiptap/extension-placeholder";
import TaskList from "@tiptap/extension-task-list";
import TaskItem from "@tiptap/extension-task-item";
import Table from "@tiptap/extension-table";
import TableRow from "@tiptap/extension-table-row";
import TableHeader from "@tiptap/extension-table-header";
import TableCell from "@tiptap/extension-table-cell";
import {
  ArrowDown,
  ArrowDownToLine,
  ArrowUp,
  ArrowUpToLine,
  AtSign,
  Bold,
  Calendar,
  CalendarClock,
  CalendarDays,
  Check,
  CheckSquare,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  ClipboardCopy,
  ClipboardPaste,
  Clock,
  Code,
  Copy,
  CornerDownLeft,
  ExternalLink,
  FileCode2,
  GitBranch,
  Sigma,
  GripVertical,
  Heading1,
  Heading2,
  Heading3,
  History,
  ImagePlus,
  Italic,
  Lightbulb,
  Link2,
  List,
  ListChecks,
  ListOrdered,
  Loader2,
  Lock,
  Minus,
  Pencil,
  Pilcrow,
  Plus,
  Quote,
  Redo2,
  ScanText,
  Scissors,
  Search,
  Settings2,
  Sparkles,
  Strikethrough,
  Table2,
  TextSelect,
  Trash2,
  Undo2,
  Unlink2,
  Wand2,
  X,
  Zap,
} from "lucide-react";
import { api } from "../api";
import { getIntlLocale, tx as globalTx, useI18n, type Locale } from "../i18n";
import type {
  AttachmentMeta,
  Entity,
  EntityListItem,
  EntityRefBadge,
  OcrAttachmentResult,
  PredicateDef,
} from "../types";
import {
  createEmbeddedObjectFromSpec,
  detectH2H3ExtractCandidate,
  parseInlineObjectSpec,
  parseQuickEmbedLine,
  type H2H3ExtractCandidate,
} from "../utils/inlineObjectExtract";
import {
  DEFAULT_DATETIME_PREFS,
  formatDateTimePattern,
  getDatePresets,
  getTimePresets,
  loadDateTimePrefs,
  saveDateTimePrefs,
  type DateTimeInsertPrefs,
} from "../utils/dateTimeInsert";
import { readFileAsBase64, toLocalDayKey } from "../utils/format";
import {
  formatShortcutDisplay,
  loadShortcutMap,
  SHORTCUTS_CHANGED_EVENT,
  type EditorShortcutActionId,
  type ShortcutMap,
} from "../utils/shortcuts";
import { ModalDialog } from "./ModalDialog";
import { TypeFilterSelect } from "./TypeFilterSelect";
import {
  applyBlockFormat,
  BlockMoverExtension,
  canMoveFlatUnits,
  copyFlatUnitsText,
  copyFlatUnitText,
  deleteFlatUnit,
  deleteFlatUnits,
  describeFlatUnits,
  duplicateFlatUnit,
  duplicateFlatUnits,
  ensureTrailingParagraphJson,
  extractFlatUnitsJson,
  findUnitIndexAtPos,
  flattenDocUnits,
  focusFlatUnit,
  focusWritableEnd,
  formatFlatUnits,
  gatherFlatUnits,
  getActiveBlockFormat,
  getMeasuredUnits,
  insertParagraphAfterUnit,
  matchCopiedBlocksForPaste,
  moveCurrentBlock,
  moveFlatUnit,
  moveFlatUnits,
  pasteBlocksAfterUnit,
  selectFlatUnit,
  toggleMarkOnFlatUnits,
  updateMultiSelectState,
  type BlockFormat,
  type MeasuredUnit,
} from "./editorBlockMove";
import {
  convertPlainUrlsToLinks,
  getActiveLinkInfo,
  looksLikeUrl,
  normalizeSafeHref,
  SeshatLinkMark,
} from "./editorLink";
import {
  markEmbedForAutoFocus,
  primeInlineImageCache,
  SeshatCalloutNode,
  SeshatEmbedNode,
  SeshatFactInputNode,
  SeshatImageNode,
  SeshatMentionNode,
  SeshatMathBlockNode,
  SeshatMathInlineNode,
  SeshatMermaidNode,
  SeshatQueryBlockNode,
  SeshatToggleNode,
  type InlineImagePreviewInfo,
} from "./editorNodes";
import {
  getNoteSearchState,
  NoteSearchExtension,
  updateNoteSearch,
} from "./editorSearch";
import {
  selectCurrentTableCell,
  TableSmartSelectExtension,
} from "./editorTableSelect";

const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const AUTO_JUMP_END_KEY = "seshat_editor_auto_jump_end";
const LINKS_CLICKABLE_KEY = "seshat_editor_links_clickable";
const AUTOLINK_PASTE_KEY = "seshat_editor_autolink_paste";
const AUTO_OCR_IMAGES_KEY = "seshat_editor_auto_ocr_images";
const ISO_DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

function shiftIsoDay(dayKey: string, deltaDays: number): string {
  const m = ISO_DAY_RE.exec(dayKey);
  if (!m) return dayKey;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + deltaDays);
  return toLocalDayKey(d);
}

function nextMondayIsoDay(fromDayKey: string): string {
  const m = ISO_DAY_RE.exec(fromDayKey);
  if (!m) return fromDayKey;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  const dow = d.getDay(); // 0=Sun, 1=Mon, ...
  const daysUntilMonday = dow === 0 ? 1 : 8 - dow;
  d.setDate(d.getDate() + daysUntilMonday);
  return toLocalDayKey(d);
}

function formatDayShort(dayKey: string, locale: Locale): string {
  const m = ISO_DAY_RE.exec(dayKey);
  if (!m) return dayKey;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return new Intl.DateTimeFormat(getIntlLocale(locale), {
    day: "2-digit",
    month: "2-digit",
  }).format(d);
}

function formatDayLong(dayKey: string, locale: Locale): string {
  const m = ISO_DAY_RE.exec(dayKey);
  if (!m) return dayKey;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return new Intl.DateTimeFormat(getIntlLocale(locale), {
    weekday: "long",
    day: "2-digit",
    month: "long",
    year: "numeric",
  }).format(d);
}

function loadBoolPref(key: string, defaultVal: boolean): boolean {
  try {
    const raw = localStorage.getItem(key);
    return raw === null ? defaultVal : raw === "true";
  } catch {
    return defaultVal;
  }
}

function saveBoolPref(key: string, val: boolean): void {
  try {
    localStorage.setItem(key, String(val));
  } catch {
    // ignore storage errors
  }
}

interface RichEditorProps {
  entityId: string;
  initialDoc: Record<string, unknown>;
  allEntities?: EntityListItem[];
  allTypes?: EntityRefBadge[];
  allPredicates?: PredicateDef[];
  attachments?: AttachmentMeta[];
  contextDayKey?: string | null;
  onSaveDoc: (docJson: Record<string, unknown>) => Promise<void>;
  onMoveBlocksToJournalDay?: (
    dayKey: string,
    blocks: Record<string, unknown>[],
    sourceEntityId: string,
  ) => Promise<Entity | null>;
  onSelectEntity?: (entityId: string) => void;
  onEmbeddedObjectMutated?: () => void;
  onEmbeddedObjectRelocated?: (newDayKey: string) => void;
  onAttachmentOcrUpdated?: () => void | Promise<void>;
  onUploadInlineImage?: (file: File, dataBase64: string) => Promise<AttachmentMeta>;
  onQuickCreateEntity?: (
    title: string,
    opts?: { inTaskItem?: boolean },
  ) => Promise<Entity | null>;
  onOpenInlineFact?: () => void;
  onOpenHistory?: () => void;
  insertFactRef?: React.MutableRefObject<((text: string) => void) | null>;
  insertImageRef?: React.MutableRefObject<((meta: AttachmentMeta, caption?: string) => void) | null>;
  flushSaveRef?: React.MutableRefObject<(() => Promise<void>) | null>;
  externalDocOverride?: { tick: number; docJson: Record<string, unknown> } | null;
  findTriggerTick?: number;
  isVisible?: boolean;
  autoFocus?: boolean;
  className?: string;
}

interface TriggerState {
  kind: "slash" | "mention" | "property";
  from: number;
  to: number;
  query: string;
  coords: { top: number; left: number };
  targetEntityId?: string;
}

interface SlashCommandItem {
  id: string;
  label: string;
  description: string;
  keywords: string;
  icon: React.ReactNode;
  run: (editor: Editor) => void;
}

interface HoveredHandleState {
  idx: number;
  top: number;
  totalUnits: number;
  label: string;
}

interface DragOverlayState {
  sourceIdx: number;
  sourceTop: number;
  sourceHeight: number;
  label: string;
  targetSlot: number;
  indicatorY: number;
  pointerY: number;
}

interface BlockMenuState {
  idx: number;
  top: number;
  totalUnits: number;
}

export function RichEditor({
  entityId,
  initialDoc,
  allEntities = [],
  allTypes = [],
  allPredicates = [],
  attachments = [],
  contextDayKey = null,
  onSaveDoc,
  onMoveBlocksToJournalDay,
  onSelectEntity,
  onEmbeddedObjectMutated,
  onEmbeddedObjectRelocated,
  onAttachmentOcrUpdated,
  onUploadInlineImage,
  onQuickCreateEntity,
  onOpenInlineFact,
  onOpenHistory,
  insertFactRef,
  insertImageRef,
  flushSaveRef,
  externalDocOverride = null,
  findTriggerTick = 0,
  isVisible = true,
  autoFocus = false,
  className,
}: RichEditorProps) {
  const [saveState, setSaveState] = useState<"saved" | "saving" | "dirty">("saved");
  const { locale, tx } = useI18n();
  const [trigger, setTrigger] = useState<TriggerState | null>(null);
  const [selectedIdx, setSelectedIdx] = useState(0);
  const [uploadingImage, setUploadingImage] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [lightbox, setLightbox] = useState<InlineImagePreviewInfo | null>(null);
  const [ocrTextOverrides, setOcrTextOverrides] = useState<Record<string, string>>({});
  const [lightboxOcrBusy, setLightboxOcrBusy] = useState(false);
  const [lightboxOcrError, setLightboxOcrError] = useState<string | null>(null);
  const [lightboxCopied, setLightboxCopied] = useState(false);
  const [hoveredHandle, setHoveredHandle] = useState<HoveredHandleState | null>(null);
  const [dragOverlay, setDragOverlay] = useState<DragOverlayState | null>(null);
  const [blockMenu, setBlockMenu] = useState<BlockMenuState | null>(null);
  const [copyFeedback, setCopyFeedback] = useState<string | null>(null);
  const [autoJumpEnd, setAutoJumpEnd] = useState<boolean>(() =>
    loadBoolPref(AUTO_JUMP_END_KEY, true),
  );
  const [linksClickable, setLinksClickable] = useState<boolean>(() =>
    loadBoolPref(LINKS_CLICKABLE_KEY, true),
  );
  const [autoLinkPaste, setAutoLinkPaste] = useState<boolean>(() =>
    loadBoolPref(AUTOLINK_PASTE_KEY, true),
  );
  const [autoOcrImages, setAutoOcrImages] = useState<boolean>(() =>
    loadBoolPref(AUTO_OCR_IMAGES_KEY, true),
  );
  const [dateTimePrefs, setDateTimePrefs] = useState<DateTimeInsertPrefs>(loadDateTimePrefs);
  const [formatModalOpen, setFormatModalOpen] = useState(false);
  const [datePatternDraft, setDatePatternDraft] = useState(dateTimePrefs.datePattern);
  const [timePatternDraft, setTimePatternDraft] = useState(dateTimePrefs.timePattern);
  const [activeLink, setActiveLink] = useState<{
    href: string;
    text: string;
    from: number;
    to: number;
  } | null>(null);
  const [linkDialogOpen, setLinkDialogOpen] = useState(false);
  const [linkUrlDraft, setLinkUrlDraft] = useState("");
  const [linkTextDraft, setLinkTextDraft] = useState("");
  const [linkDialogRange, setLinkDialogRange] = useState<{ from: number; to: number } | null>(null);
  const [linkConvertFeedback, setLinkConvertFeedback] = useState<string | null>(null);
  const [findOpen, setFindOpen] = useState(false);
  const [findFocusTick, setFindFocusTick] = useState(0);
  const [findQuery, setFindQuery] = useState("");
  const [findCaseSensitive, setFindCaseSensitive] = useState(false);
  const [findMatchCount, setFindMatchCount] = useState(0);
  const [findActiveIndex, setFindActiveIndex] = useState(0);
  const [shortcutMap, setShortcutMap] = useState<ShortcutMap>(loadShortcutMap);
  const [extractCandidate, setExtractCandidate] = useState<H2H3ExtractCandidate | null>(null);
  const [extractBusy, setExtractBusy] = useState(false);
  const [extractError, setExtractError] = useState<string | null>(null);
  const [quickEmbedOpen, setQuickEmbedOpen] = useState(false);
  const [quickEmbedText, setQuickEmbedText] = useState("");
  const [quickEmbedTypeId, setQuickEmbedTypeId] = useState("");
  const [quickEmbedBusy, setQuickEmbedBusy] = useState(false);
  const [quickEmbedError, setQuickEmbedError] = useState<string | null>(null);
  const quickEmbedInputRef = useRef<HTMLInputElement | null>(null);
  const [multiSelectMode, setMultiSelectMode] = useState(false);
  const [multiSelectLockedHint, setMultiSelectLockedHint] = useState(false);
  const multiSelectHintTimerRef = useRef<number | null>(null);
  const [selectedUnits, setSelectedUnits] = useState<number[]>([]);
  const [multiSelectMarkers, setMultiSelectMarkers] = useState<
    Array<{ idx: number; top: number; label: string }>
  >([]);
  const lastSelectedUnitRef = useRef<number | null>(null);
  const [movingBlocksBusy, setMovingBlocksBusy] = useState(false);
  const movingBlocksBusyRef = useRef(false);
  const [moveDateDialog, setMoveDateDialog] = useState<{
    unitIndices: number[];
    preview: string;
    fromMultiSelect: boolean;
  } | null>(null);
  const [moveDateDraft, setMoveDateDraft] = useState("");
  const [moveDateError, setMoveDateError] = useState<string | null>(null);

  useEffect(() => {
    const onChanged = () => setShortcutMap(loadShortcutMap());
    window.addEventListener(SHORTCUTS_CHANGED_EVENT, onChanged);
    return () => window.removeEventListener(SHORTCUTS_CHANGED_EVENT, onChanged);
  }, []);

  const cardRef = useRef<HTMLDivElement | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const editorEndRef = useRef<HTMLDivElement | null>(null);
  const findInputRef = useRef<HTMLInputElement | null>(null);
  const findOpenRef = useRef(findOpen);
  findOpenRef.current = findOpen;
  const lastFindTickRef = useRef(findTriggerTick);
  const lastOverrideTickRef = useRef(externalDocOverride?.tick ?? 0);
  const lastSyncedDocStrRef = useRef<string>("");
  const inFlightSavesRef = useRef(0);
  const saveRunnerRef = useRef<Promise<void> | null>(null);
  const suppressNextUpdateSaveRef = useRef(false);
  const copyTimerRef = useRef<number | null>(null);
  const autoJumpEndRef = useRef(autoJumpEnd);
  autoJumpEndRef.current = autoJumpEnd;
  const linksClickableRef = useRef(linksClickable);
  linksClickableRef.current = linksClickable;
  const autoLinkPasteRef = useRef(autoLinkPaste);
  autoLinkPasteRef.current = autoLinkPaste;
  const autoOcrImagesRef = useRef(autoOcrImages);
  autoOcrImagesRef.current = autoOcrImages;
  const attachmentsRef = useRef(attachments);
  attachmentsRef.current = attachments;
  const ocrOverridesRef = useRef(ocrTextOverrides);
  ocrOverridesRef.current = ocrTextOverrides;
  const onAttachmentOcrUpdatedRef = useRef(onAttachmentOcrUpdated);
  onAttachmentOcrUpdatedRef.current = onAttachmentOcrUpdated;
  const dateTimePrefsRef = useRef(dateTimePrefs);
  dateTimePrefsRef.current = dateTimePrefs;
  const handleBtnRef = useRef<HTMLButtonElement | null>(null);
  const blockMenuRef = useRef<HTMLDivElement | null>(null);
  const blockMenuOpenRef = useRef(false);
  blockMenuOpenRef.current = Boolean(blockMenu);
  const dragSessionRef = useRef<{
    pointerId: number;
    startY: number;
    startX: number;
    moved: boolean;
    sourceUnit: MeasuredUnit;
    units: MeasuredUnit[];
    wrapRect: DOMRect;
    targetSlot: number;
  } | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const timerRef = useRef<number | null>(null);
  const dirtyDocRef = useRef<Record<string, unknown> | null>(null);
  const autoFocusRef = useRef(autoFocus);
  autoFocusRef.current = autoFocus;
  const onSaveRef = useRef(onSaveDoc);
  onSaveRef.current = onSaveDoc;
  const onMoveBlocksToJournalDayRef = useRef(onMoveBlocksToJournalDay);
  onMoveBlocksToJournalDayRef.current = onMoveBlocksToJournalDay;
  const onSelectRef = useRef(onSelectEntity);
  onSelectRef.current = onSelectEntity;
  const entitiesRef = useRef(allEntities);
  entitiesRef.current = allEntities;
  const typesRef = useRef(allTypes);
  typesRef.current = allTypes;
  const predicatesRef = useRef(allPredicates);
  predicatesRef.current = allPredicates;
  const contextDayKeyRef = useRef(contextDayKey);
  contextDayKeyRef.current = contextDayKey;
  const onEmbeddedMutatedRef = useRef(onEmbeddedObjectMutated);
  onEmbeddedMutatedRef.current = onEmbeddedObjectMutated;
  const onEmbeddedRelocatedRef = useRef(onEmbeddedObjectRelocated);
  onEmbeddedRelocatedRef.current = onEmbeddedObjectRelocated;
  const runSerializedSaveRef = useRef<() => Promise<void>>(async () => {});
  runSerializedSaveRef.current = async () => {
    while (saveRunnerRef.current) {
      await saveRunnerRef.current;
    }
    if (dirtyDocRef.current === null || timerRef.current !== null) return;
    const runner = (async () => {
      while (dirtyDocRef.current !== null && timerRef.current === null) {
        const payload = dirtyDocRef.current;
        dirtyDocRef.current = null;
        inFlightSavesRef.current += 1;
        setSaveState("saving");
        try {
          await onSaveRef.current(payload);
          lastSyncedDocStrRef.current = JSON.stringify(ensureTrailingParagraphJson(payload));
          if (dirtyDocRef.current === null && timerRef.current === null) {
            setSaveState("saved");
          }
        } catch {
          if (dirtyDocRef.current === null) {
            dirtyDocRef.current = payload;
          }
          setSaveState("dirty");
          break;
        } finally {
          inFlightSavesRef.current = Math.max(0, inFlightSavesRef.current - 1);
        }
      }
    })();
    saveRunnerRef.current = runner;
    try {
      await runner;
    } finally {
      if (saveRunnerRef.current === runner) {
        saveRunnerRef.current = null;
      }
    }
  };

  const flushPendingSaveNowRef = useRef<() => Promise<void>>(async () => {});
  flushPendingSaveNowRef.current = async () => {
    if (timerRef.current) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    await runSerializedSaveRef.current();
  };
  const onUploadImageRef = useRef(onUploadInlineImage);
  onUploadImageRef.current = onUploadInlineImage;
  const onOpenFactRef = useRef(onOpenInlineFact);
  onOpenFactRef.current = onOpenInlineFact;

  const editorRef = useRef<Editor | null>(null);

  const uploadAndInsertFiles = async (files: FileList | File[]) => {
    const ed = editorRef.current;
    const uploader = onUploadImageRef.current;
    if (!ed || !uploader) return;
    const list = Array.from(files).filter((f) => f.type.startsWith("image/"));
    if (list.length === 0) return;

    setUploadError(null);
    setUploadingImage(true);
    try {
      for (const file of list) {
        if (file.size > MAX_IMAGE_BYTES) {
          throw new Error(
            tx(
              `„${file.name}“ ist größer als 10 MB.`,
              `"${file.name}" is larger than 10 MB.`,
            ),
          );
        }
        const b64 = await readFileAsBase64(file);
        const meta = await uploader(file, b64);
        primeInlineImageCache(meta.id, `data:${meta.mimeType};base64,${b64}`);
        ed.chain()
          .focus()
          .insertContent([
            {
              type: "seshatImage",
              attrs: {
                attachmentId: meta.id,
                filename: meta.filename,
                caption: "",
              },
            },
            { type: "paragraph" },
          ])
          .run();

        // Optional silent background OCR so newly pasted/uploaded photos are immediately searchable
        if (autoOcrImagesRef.current && meta.id) {
          void api
            .ocrAttachment(meta.id, false)
            .then((res) => {
              const txt = res.text.trim();
              if (txt) {
                setOcrTextOverrides((prev) => ({ ...prev, [meta.id]: txt }));
                void onAttachmentOcrUpdatedRef.current?.();
              }
            })
            .catch(() => {
              // Silent in background (e.g. photo without text or offline without local tesseract)
            });
        }
      }
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : String(err));
    } finally {
      setUploadingImage(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  };

  const computeCoords = (ed: Editor, pos: number): { top: number; left: number } => {
    try {
      const caret = ed.view.coordsAtPos(pos);
      const cardRect = cardRef.current?.getBoundingClientRect();
      if (!cardRect) return { top: 48, left: 16 };
      const top = Math.max(44, caret.bottom - cardRect.top + 6);
      const maxLeft = Math.max(12, cardRect.width - 310);
      const left = Math.min(Math.max(12, caret.left - cardRect.left), maxLeft);
      return { top, left };
    } catch {
      return { top: 48, left: 16 };
    }
  };

  const detectTrigger = (ed: Editor) => {
    const { from, empty } = ed.state.selection;
    if (!empty) {
      setTrigger(null);
      return;
    }
    const textBefore = ed.state.doc.textBetween(Math.max(0, from - 64), from, "\n", "\0");

    // 1. Slash command: `/` at start of line or after whitespace
    const slashMatch = textBefore.match(/(?:^|\s)\/([a-zA-Z0-9äöüß_-]*)$/);
    if (slashMatch) {
      const tokenLen = slashMatch[1].length + 1;
      setTrigger({
        kind: "slash",
        from: from - tokenLen,
        to: from,
        query: slashMatch[1],
        coords: computeCoords(ed, from),
      });
      setSelectedIdx(0);
      return;
    }

    // 2. Anytype-style `@` mention at start of line or after whitespace / `(`
    const atMatch = textBefore.match(/(?:^|[\s(])@([^\s@\n]*)$/);
    if (atMatch) {
      const tokenLen = atMatch[1].length + 1;
      setTrigger({
        kind: "mention",
        from: from - tokenLen,
        to: from,
        query: atMatch[1],
        coords: computeCoords(ed, from),
      });
      setSelectedIdx(0);
      return;
    }

    // 3. Also keep `[[` trigger working seamlessly
    const wikiMatch = textBefore.match(/\[\[([^\]\n]*)$/);
    if (wikiMatch) {
      const tokenLen = wikiMatch[1].length + 2;
      setTrigger({
        kind: "mention",
        from: from - tokenLen,
        to: from,
        query: wikiMatch[1],
        coords: computeCoords(ed, from),
      });
      setSelectedIdx(0);
      return;
    }

    // 4. Inline property / measurement trigger `#` (e.g. `@Luna #Gewicht` or `#gew`)
    const propMatch = textBefore.match(/(?:^|[\s(])#([a-zA-Z0-9äöüß_-]*)$/);
    if (propMatch) {
      const queryStr = propMatch[1];
      // Look backwards inside the current block (and enclosing taskItem) for the latest @-mention
      let contextTargetId: string | undefined;
      try {
        const $from = ed.state.selection.$from;
        const parent = $from.parent;
        let offset = 0;
        parent.forEach((child) => {
          const childEnd = offset + child.nodeSize;
          if (childEnd <= $from.parentOffset && child.type.name === "seshatMention") {
            const cid = String(child.attrs.id ?? "");
            if (cid) contextTargetId = cid;
          }
          offset = childEnd;
        });
        if (!contextTargetId) {
          for (let d = $from.depth; d >= 1; d -= 1) {
            if ($from.node(d).type.name === "taskItem") {
              $from.node(d).descendants((child, relPos) => {
                const absPos = $from.start(d) + relPos;
                if (absPos < from && child.type.name === "seshatMention") {
                  const cid = String(child.attrs.id ?? "");
                  if (cid) contextTargetId = cid;
                }
                return true;
              });
              break;
            }
          }
        }
      } catch {
        // fallback below
      }

      // Avoid hijacking Markdown `# ` H1 shortcut at line start when no @-mention & no letters yet
      const atLineStartEmpty =
        queryStr.length === 0 && !contextTargetId && /(?:^|\n)#$/.test(textBefore);

      if (!atLineStartEmpty) {
        const tokenLen = queryStr.length + 1;
        setTrigger({
          kind: "property",
          from: from - tokenLen,
          to: from,
          query: queryStr,
          coords: computeCoords(ed, from),
          targetEntityId: contextTargetId ?? entityId,
        });
        setSelectedIdx(0);
        return;
      }
    }

    setTrigger(null);
  };

  const editor = useEditor(
    {
      extensions: [
        StarterKit.configure({
          history: {
            depth: 250,
            newGroupDelay: 400,
          },
        }),
        TaskList,
        TaskItem.configure({ nested: true }),
        Table.configure({ resizable: true, cellMinWidth: 96 }),
        TableRow,
        TableHeader,
        TableCell,
        TableSmartSelectExtension,
        SeshatToggleNode,
        SeshatCalloutNode,
        Placeholder.configure({
          placeholder: () =>
            globalTx(
              "Schreibe los… Tippe „/“ für Checkbox, Foto & Blöcke oder „@“ zum Verlinken",
              'Start writing… Type "/" for checkboxes, photos & blocks or "@" to link',
            ),
        }),
        SeshatMentionNode.configure({
          onSelectEntity: (id) => onSelectRef.current?.(id),
          getEntities: () => entitiesRef.current,
        }),
        SeshatFactInputNode.configure({
          getEntities: () => entitiesRef.current,
          getPredicates: () => predicatesRef.current,
          getContextDayKey: () => contextDayKeyRef.current ?? null,
          onSelectEntity: (id) => onSelectRef.current?.(id),
          onFactRecorded: () => onEmbeddedMutatedRef.current?.(),
        }),
        SeshatEmbedNode.configure({
          onSelectEntity: (id) => onSelectRef.current?.(id),
          getEntities: () => entitiesRef.current,
          onMutated: () => onEmbeddedMutatedRef.current?.(),
          onFlushHostSave: () => flushPendingSaveNowRef.current(),
          onRelocated: (dayKey) => {
            onEmbeddedRelocatedRef.current?.(dayKey);
            triggerCopyFeedback(tx(`📅 Verschoben nach ${dayKey}`, `📅 Moved to ${dayKey}`));
          },
        }),
        SeshatImageNode.configure({
          onPreviewImage: (info) => {
            setLightboxOcrError(null);
            setLightboxCopied(false);
            setLightbox(info);
          },
          getAttachmentMeta: (attachmentId) => {
            const override = ocrOverridesRef.current[attachmentId];
            const found = attachmentsRef.current.find((a) => a.id === attachmentId);
            if (override !== undefined) {
              return found
                ? { ...found, extractedText: override }
                : {
                    id: attachmentId,
                    entityId,
                    factId: null,
                    filename: "",
                    mimeType: "image/png",
                    sizeBytes: 0,
                    sha256: "",
                    note: null,
                    extractedText: override,
                    createdAt: "",
                  };
            }
            return found;
          },
          onOcrImage: async (attachmentId, forceAi = false): Promise<OcrAttachmentResult> => {
            const res = await api.ocrAttachment(attachmentId, forceAi);
            setOcrTextOverrides((prev) => ({ ...prev, [attachmentId]: res.text.trim() }));
            void onAttachmentOcrUpdatedRef.current?.();
            return res;
          },
          onInsertTextAfterImage: (attachmentId, text) => {
            const ed = editorRef.current;
            const cleaned = text.trim();
            if (!ed || ed.isDestroyed || !cleaned) return;
            const blocks = cleaned
              .split(/\n{2,}/)
              .map((para) => para.trim())
              .filter(Boolean)
              .map((para) => {
                const lines = para.split("\n");
                const content: Record<string, unknown>[] = [];
                lines.forEach((line, idx) => {
                  if (idx > 0) content.push({ type: "hardBreak" });
                  if (line) content.push({ type: "text", text: line });
                });
                return { type: "paragraph", content };
              });
            if (blocks.length === 0) return;

            let insertPos: number | null = null;
            ed.state.doc.descendants((node, pos) => {
              if (
                insertPos === null &&
                node.type.name === "seshatImage" &&
                String(node.attrs.attachmentId ?? "") === attachmentId
              ) {
                insertPos = pos + node.nodeSize;
                return false;
              }
              return true;
            });

            if (insertPos !== null) {
              ed.chain().focus().insertContentAt(insertPos, blocks).run();
            } else {
              ed.chain().focus("end").insertContent(blocks).run();
            }
          },
        }),
        SeshatLinkMark.configure({
          getClickToOpen: () => linksClickableRef.current,
          getAutoLinkOnPaste: () => autoLinkPasteRef.current,
          onOpenHref: (href) => {
            api.openExternalUrl(href).catch(() => {});
          },
        }),
        SeshatMermaidNode,
        SeshatMathBlockNode,
        SeshatMathInlineNode,
        SeshatQueryBlockNode.configure({
          onSelectEntity: (id: string) => onSelectEntity?.(id),
        }),
        BlockMoverExtension,
        NoteSearchExtension.configure({
          getEntities: () => entitiesRef.current,
        }),
      ],
      content: ensureTrailingParagraphJson(initialDoc),
      editorProps: {
        handlePaste: (view, event) => {
          const items = event.clipboardData?.files;
          if (items && Array.from(items).some((f) => f.type.startsWith("image/"))) {
            event.preventDefault();
            uploadAndInsertFiles(items);
            return true;
          }

          // Restore exact rich TipTap block structure (paragraphs, <br> hard breaks, lists,
          // checkboxes, headings, callouts, mentions, images) when pasting blocks copied/cut
          // via Seshat's block selection — even across different objects!
          const rawPlain = event.clipboardData?.getData("text/plain") ?? "";
          const richBlocks = rawPlain ? matchCopiedBlocksForPaste(rawPlain) : null;
          if (richBlocks && richBlocks.length > 0) {
            try {
              const pmNodes: PMNode[] = [];
              for (const raw of richBlocks) {
                pmNodes.push(view.state.schema.nodeFromJSON(raw));
              }
              if (pmNodes.length > 0) {
                event.preventDefault();
                const { state } = view;
                const { $from, empty } = state.selection;
                const frag = Fragment.from(pmNodes);
                let tr = state.tr;
                if (
                  empty &&
                  $from.depth === 1 &&
                  $from.parent.type.name === "paragraph" &&
                  $from.parent.content.size === 0
                ) {
                  tr = tr.replaceWith($from.before(1), $from.after(1), frag);
                } else {
                  tr = tr.replaceSelection(new Slice(frag, 0, 0));
                }
                view.dispatch(tr.scrollIntoView());
                return true;
              }
            } catch {
              // Fall through to default HTML / plain-text paste handling
            }
          }

          // Convert pasted Seshat object links (https://.../?entity=<id>, seshat://entity/<id>, or [[Title]])
          // directly into live clickable @-mention chips!
          const plain = rawPlain.trim();
          if (plain && !plain.includes("\n") && !plain.includes("\r")) {
            let targetEntity: EntityListItem | undefined;
            const seshatUriMatch = /^seshat:\/\/entity\/([A-Za-z0-9_-]{4,64})$/i.exec(plain);
            if (seshatUriMatch) {
              targetEntity = entitiesRef.current.find((e) => e.id === seshatUriMatch[1]);
            } else if (/^https?:\/\/\S+$/i.test(plain)) {
              try {
                const parsed = new URL(plain);
                const entityId = parsed.searchParams.get("entity")?.trim();
                if (entityId) {
                  targetEntity = entitiesRef.current.find((e) => e.id === entityId);
                }
              } catch {
                // not a valid URL
              }
            } else {
              const wikiMatch = /^\[\[([^\[\]\n]{1,120})\]\]$/.exec(plain);
              if (wikiMatch) {
                const needle = wikiMatch[1].trim().toLowerCase();
                targetEntity = entitiesRef.current.find(
                  (e) => e.title.trim().toLowerCase() === needle,
                );
              }
            }

            if (targetEntity) {
              const mentionType = view.state.schema.nodes.seshatMention;
              if (mentionType) {
                event.preventDefault();
                const node = mentionType.create({
                  id: targetEntity.id,
                  label: targetEntity.title,
                  icon: targetEntity.icon || "📄",
                });
                const tr = view.state.tr.replaceSelectionWith(node).insertText(" ");
                view.dispatch(tr);
                return true;
              }
            }
          }

          return false;
        },
        handleDrop: (_view, event) => {
          const files = event.dataTransfer?.files;
          if (files && Array.from(files).some((f) => f.type.startsWith("image/"))) {
            event.preventDefault();
            uploadAndInsertFiles(files);
            return true;
          }
          return false;
        },
      },
      onSelectionUpdate: ({ editor: ed }) => {
        detectTrigger(ed);
        setActiveLink(getActiveLinkInfo(ed));
        setExtractCandidate(detectH2H3ExtractCandidate(ed, typesRef.current));
        if (!dragSessionRef.current && !blockMenuOpenRef.current) {
          syncHandleToSelection(ed);
        }
      },
      onUpdate: ({ editor: ed }) => {
        detectTrigger(ed);
        setActiveLink(getActiveLinkInfo(ed));
        setExtractCandidate(detectH2H3ExtractCandidate(ed, typesRef.current));
        setBlockMenu(null);
        if (findOpenRef.current) {
          const searchSt = getNoteSearchState(ed);
          if (searchSt) {
            setFindMatchCount(searchSt.matches.length);
            setFindActiveIndex(searchSt.activeIndex);
          }
        }
        if (!dragSessionRef.current) {
          requestAnimationFrame(() => syncHandleToSelection(ed));
        }

        if (suppressNextUpdateSaveRef.current) {
          suppressNextUpdateSaveRef.current = false;
          dirtyDocRef.current = null;
          setSaveState("saved");
          return;
        }

        const latestJson = ed.getJSON() as Record<string, unknown>;
        dirtyDocRef.current = latestJson;
        setSaveState("dirty");
        if (timerRef.current) window.clearTimeout(timerRef.current);
        timerRef.current = window.setTimeout(() => {
          timerRef.current = null;
          void runSerializedSaveRef.current();
        }, 450);
      },
    },
    [entityId],
  );

  editorRef.current = editor;

  // Re-evaluate TipTap placeholder decoration immediately when switching DE <-> EN
  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    editor.view.dispatch(editor.state.tr.setMeta("seshatLocaleChanged", locale));
  }, [editor, locale]);

  // Allow parent views (e.g. before opening Note History / restoring a version) to flush unsaved edits immediately
  useEffect(() => {
    if (!flushSaveRef) return;
    flushSaveRef.current = () => flushPendingSaveNowRef.current();
    return () => {
      flushSaveRef.current = null;
    };
  }, [flushSaveRef]);

  // Apply restored version into the live editor via an undoable ProseMirror transaction
  // so the user immediately sees the restored content AND can even press Ctrl+Z to undo the restore.
  useEffect(() => {
    if (!externalDocOverride || !editor) return;
    if (externalDocOverride.tick === lastOverrideTickRef.current) return;
    lastOverrideTickRef.current = externalDocOverride.tick;

    if (timerRef.current) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    dirtyDocRef.current = null;

    try {
      const normalized = ensureTrailingParagraphJson(externalDocOverride.docJson);
      const nextNode = editor.schema.nodeFromJSON(normalized);
      suppressNextUpdateSaveRef.current = true;
      const tr = editor.state.tr.replaceWith(0, editor.state.doc.content.size, nextNode.content);
      editor.view.dispatch(tr);
      lastSyncedDocStrRef.current = JSON.stringify(normalized);
      setSaveState("saved");
    } catch {
      suppressNextUpdateSaveRef.current = false;
      editor.commands.setContent(ensureTrailingParagraphJson(externalDocOverride.docJson), false);
      setSaveState("saved");
    }
  }, [externalDocOverride, editor]);

  // Live remote-sync update: if another device synced a newer version of this entity while the editor
  // is open and has no unsaved local edits, seamlessly refresh the editor content so subsequent typing
  // never overwrites remote edits from mobile/desktop.
  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    const normalizedIncoming = ensureTrailingParagraphJson(initialDoc);
    const incomingStr = JSON.stringify(normalizedIncoming);
    if (!lastSyncedDocStrRef.current) {
      lastSyncedDocStrRef.current = incomingStr;
      return;
    }
    if (incomingStr === lastSyncedDocStrRef.current) return;
    lastSyncedDocStrRef.current = incomingStr;

    // Never clobber in-flight local edits waiting for debounce flush or save echo
    if (inFlightSavesRef.current > 0 || dirtyDocRef.current !== null || timerRef.current !== null) return;

    try {
      const nextNode = editor.schema.nodeFromJSON(normalizedIncoming);
      // Deep ProseMirror structural equality ignores JSON key order differences
      // (Rust serde_json sorts keys alphabetically, TipTap getJSON() uses insertion order).
      if (editor.state.doc.eq(nextNode)) return;
      const normalizedCurrentNode = editor.schema.nodeFromJSON(
        ensureTrailingParagraphJson(editor.getJSON() as Record<string, unknown>),
      );
      if (normalizedCurrentNode.eq(nextNode)) return;

      const prevAnchor = editor.state.selection.anchor;
      suppressNextUpdateSaveRef.current = true;
      const tr = editor.state.tr.replaceWith(0, editor.state.doc.content.size, nextNode.content);
      const clampedPos = Math.max(1, Math.min(prevAnchor, Math.max(1, tr.doc.content.size - 1)));
      try {
        tr.setSelection(TextSelection.near(tr.doc.resolve(clampedPos)));
      } catch {
        // fallback to default selection if doc is empty
      }
      editor.view.dispatch(tr);
      setSaveState("saved");
      setCopyFeedback(tx("🔄 Synchronisiert", "🔄 Synced"));
      if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => setCopyFeedback(null), 2200);
    } catch {
      suppressNextUpdateSaveRef.current = false;
    }
  }, [initialDoc, editor]);

  useEffect(() => {
    lastSyncedDocStrRef.current = "";
  }, [entityId]);

  const computeHandleTop = (unitRect: DOMRect, wrapRect: DOMRect): number => {
    const offset = unitRect.height < 28 ? (unitRect.height - 24) / 2 : 1;
    return Math.max(4, unitRect.top - wrapRect.top + offset);
  };

  const syncHandleToSelection = (ed: Editor | null) => {
    if (!ed || !wrapRef.current) return;
    const units = getMeasuredUnits(ed);
    if (units.length === 0) {
      setHoveredHandle(null);
      return;
    }
    const idx = findUnitIndexAtPos(ed.state.doc, ed.state.selection.from);
    const match = units.find((u) => u.idx === idx);
    if (!match) return;
    const wrapRect = wrapRef.current.getBoundingClientRect();
    const top = computeHandleTop(match.rect, wrapRect);
    setHoveredHandle((prev) =>
      prev &&
      prev.idx === match.idx &&
      Math.abs(prev.top - top) < 1 &&
      prev.totalUnits === units.length
        ? prev
        : { idx: match.idx, top, totalUnits: units.length, label: match.label },
    );
  };

  const jumpToEditorStart = () => {
    const ed = editorRef.current;
    if (!ed) return;
    ed.chain().focus("start").run();
    const pane = wrapRef.current?.closest(".main-pane, .split-pane-body");
    if (pane instanceof HTMLElement) {
      pane.scrollTo({ top: 0, behavior: "smooth" });
    } else {
      wrapRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  };

  const jumpToEditorEnd = (focusCursor: boolean) => {
    const ed = editorRef.current;
    if (!ed) return;
    if (focusCursor) {
      focusWritableEnd(ed, false);
    } else if (typeof window !== "undefined" && window.matchMedia?.("(pointer: fine)")?.matches) {
      ed.commands.setTextSelection(ed.state.doc.content.size);
    }
    const endEl = editorEndRef.current;
    if (!endEl) return;
    const pane = endEl.closest(".main-pane, .split-pane-body");
    if (pane instanceof HTMLElement) {
      const endRect = endEl.getBoundingClientRect();
      const paneRect = pane.getBoundingClientRect();
      if (focusCursor || endRect.bottom > paneRect.bottom - 12) {
        pane.scrollTo({
          top: Math.max(0, pane.scrollTop + (endRect.bottom - paneRect.bottom) + 56),
          behavior: focusCursor ? "smooth" : "auto",
        });
      }
    } else if (focusCursor) {
      endEl.scrollIntoView({ behavior: "smooth", block: "end" });
    }
  };

  const toggleAutoJumpEnd = () => {
    setAutoJumpEnd((prev) => {
      const next = !prev;
      saveBoolPref(AUTO_JUMP_END_KEY, next);
      return next;
    });
  };

  const toggleLinksClickable = () => {
    setLinksClickable((prev) => {
      const next = !prev;
      saveBoolPref(LINKS_CLICKABLE_KEY, next);
      return next;
    });
  };

  const toggleAutoLinkPaste = () => {
    setAutoLinkPaste((prev) => {
      const next = !prev;
      saveBoolPref(AUTOLINK_PASTE_KEY, next);
      return next;
    });
  };

  const toggleAutoOcrImages = () => {
    setAutoOcrImages((prev) => {
      const next = !prev;
      saveBoolPref(AUTO_OCR_IMAGES_KEY, next);
      return next;
    });
  };

  const insertFormattedDate = () => {
    const ed = editorRef.current;
    if (!ed) return;
    const text = formatDateTimePattern(new Date(), dateTimePrefsRef.current.datePattern);
    ed.chain().focus().insertContent(text).run();
  };

  const insertFormattedTime = () => {
    const ed = editorRef.current;
    if (!ed) return;
    const text = formatDateTimePattern(new Date(), dateTimePrefsRef.current.timePattern);
    ed.chain().focus().insertContent(text).run();
  };

  const openFormatModal = () => {
    setDatePatternDraft(dateTimePrefs.datePattern);
    setTimePatternDraft(dateTimePrefs.timePattern);
    setFormatModalOpen(true);
  };

  const openLinkDialog = () => {
    const ed = editorRef.current;
    if (!ed) return;
    setLinkConvertFeedback(null);
    const existing = getActiveLinkInfo(ed);
    if (existing) {
      setLinkUrlDraft(existing.href);
      setLinkTextDraft(existing.text);
      setLinkDialogRange({ from: existing.from, to: existing.to });
      setLinkDialogOpen(true);
      return;
    }
    const { from, to, empty } = ed.state.selection;
    const selected = empty ? "" : ed.state.doc.textBetween(from, to, " ", " ").trim();
    if (selected && looksLikeUrl(selected)) {
      setLinkUrlDraft(normalizeSafeHref(selected) ?? selected);
      setLinkTextDraft(selected);
    } else {
      setLinkUrlDraft("");
      setLinkTextDraft(selected);
    }
    setLinkDialogRange(empty ? null : { from, to });
    setLinkDialogOpen(true);
  };

  const applyLinkDialog = (e: React.FormEvent) => {
    e.preventDefault();
    const ed = editorRef.current;
    if (!ed) return;
    const href = normalizeSafeHref(linkUrlDraft);
    if (!href) return;

    const label = linkTextDraft.trim() || href;
    const linkMarkType = ed.state.schema.marks.link;
    if (!linkMarkType) return;

    const range = linkDialogRange;
    const tr = ed.state.tr;
    const mark = linkMarkType.create({ href, target: "_blank", rel: "noopener noreferrer" });
    if (range) {
      tr.replaceWith(range.from, range.to, ed.state.schema.text(label, [mark]));
    } else {
      const pos = ed.state.selection.from;
      tr.insert(pos, ed.state.schema.text(label, [mark]));
    }
    ed.view.dispatch(tr);
    ed.commands.focus();
    setActiveLink(getActiveLinkInfo(ed));
    setLinkDialogOpen(false);
  };

  const removeActiveLink = (range?: { from: number; to: number } | null) => {
    const ed = editorRef.current;
    if (!ed) return;
    const linkMarkType = ed.state.schema.marks.link;
    if (!linkMarkType) return;
    const target = range ?? getActiveLinkInfo(ed);
    if (!target) return;
    const tr = ed.state.tr.removeMark(target.from, target.to, linkMarkType);
    ed.view.dispatch(tr);
    ed.commands.focus();
    setActiveLink(getActiveLinkInfo(ed));
  };

  const handleConvertPlainUrls = () => {
    const ed = editorRef.current;
    if (!ed) return;
    const count = convertPlainUrlsToLinks(ed);
    setActiveLink(getActiveLinkInfo(ed));
    setLinkConvertFeedback(
      count === 0
        ? tx("Keine unformatierten URLs in dieser Notiz gefunden.", "No plain URLs found in this note.")
        : count === 1
          ? tx("1 URL in einen klickbaren Link umgewandelt ✓", "Converted 1 URL into a clickable link ✓")
          : tx(`${count} URLs in klickbare Links umgewandelt ✓`, `Converted ${count} URLs into clickable links ✓`),
    );
  };

  const triggerCopyFeedback = (label = tx("Kopiert ✓", "Copied ✓")) => {
    setCopyFeedback(label);
    if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
    copyTimerRef.current = window.setTimeout(() => setCopyFeedback(null), 1800);
  };

  const scrollActiveMatchIntoView = () => {
    requestAnimationFrame(() => {
      const el = wrapRef.current?.querySelector<HTMLElement>(".note-find-match-active");
      if (el) {
        el.scrollIntoView({ behavior: "smooth", block: "center" });
      }
    });
  };

  const applyFind = (
    query: string,
    activeIndex: number,
    caseSensitive: boolean,
    shouldScroll: boolean,
  ) => {
    const ed = editorRef.current;
    if (!ed) return;
    const state = updateNoteSearch(ed, { query, activeIndex, caseSensitive });
    setFindMatchCount(state.matches.length);
    setFindActiveIndex(state.activeIndex);
    if (shouldScroll && state.matches.length > 0) {
      scrollActiveMatchIntoView();
    }
  };

  const openFindBar = () => {
    const ed = editorRef.current;
    let initial = findQuery;
    if (ed) {
      const { from, to, empty } = ed.state.selection;
      if (!empty && to - from <= 120) {
        const selected = ed.state.doc.textBetween(from, to, " ", " ").trim();
        if (selected && !selected.includes("\n")) {
          initial = selected;
          setFindQuery(selected);
        }
      }
    }
    setFindOpen(true);
    setFindFocusTick((t) => t + 1);
    if (initial) {
      applyFind(initial, 0, findCaseSensitive, true);
    }
  };

  const openFindBarRef = useRef(openFindBar);
  openFindBarRef.current = openFindBar;

  // Reliably focus & select the find input once it is mounted AND the editor tab is visible
  useEffect(() => {
    if (!findOpen || !isVisible) return;
    const focusInput = () => {
      const el = findInputRef.current;
      if (!el) return false;
      el.focus({ preventScroll: true });
      el.select();
      return document.activeElement === el;
    };
    if (focusInput()) return;
    let raf2 = 0;
    const raf1 = requestAnimationFrame(() => {
      if (!focusInput()) {
        raf2 = requestAnimationFrame(() => {
          focusInput();
        });
      }
    });
    return () => {
      cancelAnimationFrame(raf1);
      if (raf2) cancelAnimationFrame(raf2);
    };
  }, [findOpen, findFocusTick, isVisible]);

  const closeFindBar = () => {
    setFindOpen(false);
    const ed = editorRef.current;
    if (ed) {
      updateNoteSearch(ed, { query: "", activeIndex: 0 });
      ed.commands.focus();
    }
    setFindMatchCount(0);
    setFindActiveIndex(0);
  };

  const stepFind = (delta: number) => {
    if (!findQuery || findMatchCount === 0) return;
    const nextIdx = (findActiveIndex + delta + findMatchCount) % findMatchCount;
    applyFind(findQuery, nextIdx, findCaseSensitive, true);
  };

  useEffect(() => {
    setHoveredHandle(null);
    setBlockMenu(null);
    setDragOverlay(null);
    dragSessionRef.current = null;
    setFindOpen(false);
    setFindQuery("");
    setFindMatchCount(0);
    setFindActiveIndex(0);
    setActiveLink(null);
    setExtractCandidate(null);
    setExtractError(null);
    setQuickEmbedOpen(false);
    setQuickEmbedText("");
    setQuickEmbedError(null);
    setMultiSelectMode(false);
    setSelectedUnits([]);
    lastSelectedUnitRef.current = null;
    setMoveDateDialog(null);
    setMoveDateError(null);
  }, [entityId]);

  // Pause direct editing only while multi-block selection mode is active (prevents mobile keyboard popup!)
  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    editor.setEditable(!multiSelectMode, false);
    if (multiSelectMode) {
      setBlockMenu(null);
      setHoveredHandle(null);
      setTrigger(null);
    }
    return () => {
      if (!editor.isDestroyed && multiSelectMode) {
        editor.setEditable(true, false);
      }
    };
  }, [editor, multiSelectMode]);

  // Sync multi-block selection decorations without toggling contentEditable on every click
  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    updateMultiSelectState(editor, multiSelectMode, selectedUnits);
    return () => {
      if (!editor.isDestroyed && !multiSelectMode) {
        updateMultiSelectState(editor, false, []);
      }
    };
  }, [editor, multiSelectMode, selectedUnits]);

  // Measure every block unit for the dedicated multi-select gutter overlay so markers
  // stay aligned in one column with a safe left margin and are NEVER clipped by
  // overflow:hidden/auto (tables, code blocks, toggles, mermaid) or <hr> void elements.
  useEffect(() => {
    if (!editor || editor.isDestroyed || !multiSelectMode) {
      setMultiSelectMarkers([]);
      return;
    }

    let rafId = 0;
    const measure = () => {
      if (!wrapRef.current || !editor || editor.isDestroyed) return;
      const wrapRect = wrapRef.current.getBoundingClientRect();
      const units = getMeasuredUnits(editor);
      const isNarrow = window.innerWidth <= 820;
      const markerH = isNarrow ? 32 : 28;
      const next = units.map((u) => {
        const offset = u.rect.height < markerH ? (u.rect.height - markerH) / 2 : -1;
        const top = Math.max(2, Math.round(u.rect.top - wrapRect.top + offset));
        return { idx: u.idx, top, label: u.label };
      });
      setMultiSelectMarkers((prev) => {
        if (
          prev.length === next.length &&
          prev.every(
            (p, i) =>
              p.idx === next[i].idx &&
              Math.abs(p.top - next[i].top) <= 1 &&
              p.label === next[i].label,
          )
        ) {
          return prev;
        }
        return next;
      });
    };

    const scheduleMeasure = () => {
      if (rafId) cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(measure);
    };

    scheduleMeasure();
    editor.on("update", scheduleMeasure);
    editor.on("transaction", scheduleMeasure);
    window.addEventListener("resize", scheduleMeasure);

    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined" && wrapRef.current) {
      ro = new ResizeObserver(scheduleMeasure);
      ro.observe(wrapRef.current);
      if (editor.view?.dom) ro.observe(editor.view.dom);
    }

    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      editor.off("update", scheduleMeasure);
      editor.off("transaction", scheduleMeasure);
      window.removeEventListener("resize", scheduleMeasure);
      ro?.disconnect();
    };
  }, [editor, multiSelectMode, selectedUnits]);

  // Escape key exits multi-block selection mode cleanly; typing keys pulse the locked-mode banner
  useEffect(() => {
    if (!multiSelectMode) {
      setMultiSelectLockedHint(false);
      return;
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setMultiSelectMode(false);
        setSelectedUnits([]);
        lastSelectedUnitRef.current = null;
        return;
      }
      const target = e.target as HTMLElement | null;
      const isFormInput =
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT");
      if (isFormInput || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key.length === 1 || e.key === "Backspace" || e.key === "Delete" || e.key === "Enter") {
        setMultiSelectLockedHint(true);
        if (multiSelectHintTimerRef.current !== null) {
          window.clearTimeout(multiSelectHintTimerRef.current);
        }
        multiSelectHintTimerRef.current = window.setTimeout(() => {
          setMultiSelectLockedHint(false);
          multiSelectHintTimerRef.current = null;
        }, 2600);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      if (multiSelectHintTimerRef.current !== null) {
        window.clearTimeout(multiSelectHintTimerRef.current);
        multiSelectHintTimerRef.current = null;
      }
    };
  }, [multiSelectMode]);

  const enterMultiSelectMode = (initialIdx?: number) => {
    setBlockMenu(null);
    setHoveredHandle(null);
    setTrigger(null);
    // Dismiss mobile/iOS soft keyboard immediately so selectable blocks are fully visible
    editorRef.current?.commands.blur();
    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
    setMultiSelectMode(true);
    if (typeof initialIdx === "number" && initialIdx >= 0) {
      setSelectedUnits([initialIdx]);
      lastSelectedUnitRef.current = initialIdx;
    } else {
      setSelectedUnits([]);
      lastSelectedUnitRef.current = null;
    }
  };

  const exitMultiSelectMode = () => {
    setMultiSelectMode(false);
    setSelectedUnits([]);
    lastSelectedUnitRef.current = null;
    requestAnimationFrame(() => editorRef.current?.commands.focus());
  };

  const toggleMultiSelectUnit = (idx: number, shiftKey: boolean) => {
    if (idx < 0) return;
    if (shiftKey && lastSelectedUnitRef.current !== null) {
      const lo = Math.min(lastSelectedUnitRef.current, idx);
      const hi = Math.max(lastSelectedUnitRef.current, idx);
      setSelectedUnits((prev) => {
        const next = new Set(prev);
        for (let i = lo; i <= hi; i++) next.add(i);
        return Array.from(next).sort((a, b) => a - b);
      });
      lastSelectedUnitRef.current = idx;
      return;
    }
    setSelectedUnits((prev) => {
      if (prev.includes(idx)) {
        return prev.filter((i) => i !== idx);
      }
      return [...prev, idx].sort((a, b) => a - b);
    });
    lastSelectedUnitRef.current = idx;
  };

  const handleMultiSelectWrapClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!multiSelectMode || !editor) return;
    const target = e.target as HTMLElement | null;
    if (!target) return;
    // Let clicks on bottom spacer or outside ProseMirror pass gracefully
    if (target.closest(".editor-bottom-spacer")) return;

    e.preventDefault();
    e.stopPropagation();

    const unitEl = target.closest<HTMLElement>("[data-select-unit-idx]");
    if (unitEl) {
      const rawIdx = Number.parseInt(unitEl.getAttribute("data-select-unit-idx") ?? "", 10);
      if (!Number.isNaN(rawIdx)) {
        toggleMultiSelectUnit(rawIdx, e.shiftKey);
        return;
      }
    }

    // Fallback via ProseMirror coordinates
    try {
      const coords = editor.view.posAtCoords({ left: e.clientX, top: e.clientY });
      if (coords) {
        const idx = findUnitIndexAtPos(editor.state.doc, coords.pos);
        if (idx >= 0) {
          toggleMultiSelectUnit(idx, e.shiftKey);
        }
      }
    } catch {
      // ignore
    }
  };

  const multiSelectSpanGap = useMemo(() => {
    if (selectedUnits.length < 2) return 0;
    const min = selectedUnits[0];
    const max = selectedUnits[selectedUnits.length - 1];
    return Math.max(0, max - min + 1 - selectedUnits.length);
  }, [selectedUnits]);

  const fillMultiSelectRange = () => {
    if (selectedUnits.length < 2) return;
    const min = selectedUnits[0];
    const max = selectedUnits[selectedUnits.length - 1];
    const filled: number[] = [];
    for (let i = min; i <= max; i++) filled.push(i);
    setSelectedUnits(filled);
  };

  const openQuickEmbedBar = (prefill = "", preferTypeName?: string, cursorPos?: number) => {
    const types = typesRef.current;
    let chosen: EntityRefBadge | undefined;
    if (preferTypeName) {
      const low = preferTypeName.toLowerCase();
      chosen = types.find((t) => t.title.trim().toLowerCase() === low);
    }
    if (!chosen) {
      chosen =
        types.find((t) => t.title.trim().toLowerCase() === "kommunikation") ??
        types.find((t) => t.title.trim().toLowerCase() === "page") ??
        types[0];
    }
    setQuickEmbedTypeId(chosen?.id ?? "");
    setQuickEmbedText(prefill);
    setQuickEmbedError(null);
    setQuickEmbedOpen(true);
    requestAnimationFrame(() => {
      const inp = quickEmbedInputRef.current;
      if (inp) {
        inp.focus();
        const pos = cursorPos !== undefined ? Math.min(cursorPos, inp.value.length) : inp.value.length;
        inp.setSelectionRange(pos, pos);
      }
    });
  };

  const parsedQuickSpec = useMemo(() => {
    if (!quickEmbedOpen || allTypes.length === 0) return null;
    const fallbackType = allTypes.find((t) => t.id === quickEmbedTypeId) ?? allTypes[0] ?? null;
    return parseQuickEmbedLine(quickEmbedText, allTypes, fallbackType, {
      allEntities,
      dayKey: contextDayKey,
    });
  }, [quickEmbedOpen, quickEmbedText, quickEmbedTypeId, allTypes, allEntities, contextDayKey]);

  const parsedExtractSpec = useMemo(() => {
    if (!extractCandidate) return null;
    return parseInlineObjectSpec(extractCandidate.h3Text, extractCandidate.typeBadge, {
      allEntities,
      allTypes,
      dayKey: contextDayKey,
    });
  }, [extractCandidate, allEntities, allTypes, contextDayKey]);

  const handleSubmitQuickEmbed = async (e: React.FormEvent) => {
    e.preventDefault();
    const ed = editorRef.current;
    if (!ed || !parsedQuickSpec || quickEmbedBusy) return;
    setQuickEmbedBusy(true);
    setQuickEmbedError(null);
    try {
      const created = await createEmbeddedObjectFromSpec(parsedQuickSpec, {
        allPredicates: predicatesRef.current,
      });
      markEmbedForAutoFocus(created.id);
      ed.chain()
        .focus()
        .insertContent([
          {
            type: "seshatEmbed",
            attrs: {
              entityId: created.id,
              title: created.title,
              icon: created.icon,
              collapsed: false,
            },
          },
          { type: "paragraph" },
        ])
        .run();
      setQuickEmbedOpen(false);
      setQuickEmbedText("");
      onEmbeddedMutatedRef.current?.();
      triggerCopyFeedback(tx(`✦ „${created.title}“ eingebettet`, `✦ Embedded "${created.title}"`));
    } catch (err) {
      setQuickEmbedError(err instanceof Error ? err.message : String(err));
    } finally {
      setQuickEmbedBusy(false);
    }
  };

  const handleExtractH2H3 = async () => {
    const ed = editorRef.current;
    if (!ed || !extractCandidate || !parsedExtractSpec || extractBusy) return;
    setExtractBusy(true);
    setExtractError(null);
    try {
      const created = await createEmbeddedObjectFromSpec(parsedExtractSpec, {
        allPredicates: predicatesRef.current,
        bodyBlocks: extractCandidate.bodyBlocks,
      });
      const contentToInsert: Record<string, unknown>[] = [
        {
          type: "seshatEmbed",
          attrs: {
            entityId: created.id,
            title: created.title,
            icon: created.icon,
            collapsed: false,
          },
        },
      ];
      if (extractCandidate.rangeTo >= ed.state.doc.content.size) {
        contentToInsert.push({ type: "paragraph" });
      }
      if (extractCandidate.bodyBlocks.length === 0) {
        markEmbedForAutoFocus(created.id);
      }
      ed.chain()
        .focus()
        .insertContentAt(
          { from: extractCandidate.rangeFrom, to: extractCandidate.rangeTo },
          contentToInsert,
        )
        .run();
      setExtractCandidate(null);
      onEmbeddedMutatedRef.current?.();
      triggerCopyFeedback(tx(`✦ „${created.title}“ eingebettet`, `✦ Embedded "${created.title}"`));
    } catch (err) {
      setExtractError(err instanceof Error ? err.message : String(err));
    } finally {
      setExtractBusy(false);
    }
  };

  useEffect(() => {
    if (findTriggerTick > 0 && findTriggerTick !== lastFindTickRef.current) {
      lastFindTickRef.current = findTriggerTick;
      openFindBarRef.current();
    }
  }, [findTriggerTick]);

  const openMoveDateDialog = (unitIndices: number[], fromMultiSelect = false) => {
    const ed = editorRef.current;
    if (!ed || unitIndices.length === 0) return;
    const curToday = toLocalDayKey(new Date());
    const curTomorrow = shiftIsoDay(curToday, 1);
    const defaultTarget =
      contextDayKeyRef.current &&
      ISO_DAY_RE.test(contextDayKeyRef.current) &&
      contextDayKeyRef.current >= curTomorrow
        ? shiftIsoDay(contextDayKeyRef.current, 1)
        : curTomorrow;
    setMoveDateDraft(defaultTarget);
    setMoveDateError(null);
    setBlockMenu(null);
    setMoveDateDialog({
      unitIndices: Array.from(new Set(unitIndices)).sort((a, b) => a - b),
      preview: describeFlatUnits(ed, unitIndices),
      fromMultiSelect,
    });
  };

  const getQuickMoveDayKey = (): string => {
    const curToday = toLocalDayKey(new Date());
    const curTomorrow = shiftIsoDay(curToday, 1);
    if (
      contextDayKeyRef.current &&
      ISO_DAY_RE.test(contextDayKeyRef.current) &&
      contextDayKeyRef.current >= curTomorrow
    ) {
      return shiftIsoDay(contextDayKeyRef.current, 1);
    }
    return curTomorrow;
  };

  const moveUnitsToJournalDay = async (
    unitIndices: number[],
    targetDayKey: string,
    opts?: { fromMultiSelect?: boolean; closeDialog?: boolean },
  ): Promise<boolean> => {
    const ed = editorRef.current;
    const mover = onMoveBlocksToJournalDayRef.current;
    if (!ed || !mover || movingBlocksBusyRef.current) return false;
    const trimmedDay = targetDayKey.trim();
    if (!ISO_DAY_RE.test(trimmedDay)) return false;
    if (contextDayKeyRef.current && trimmedDay === contextDayKeyRef.current) {
      setMoveDateError(
        tx(
          "Das ist bereits der aktuelle Journal-Tag.",
          "That is already the current journal day.",
        ),
      );
      return false;
    }

    const sortedIndices = Array.from(new Set(unitIndices)).sort((a, b) => a - b);
    const blocks = extractFlatUnitsJson(ed, sortedIndices);
    if (blocks.length === 0) return false;

    movingBlocksBusyRef.current = true;
    setMovingBlocksBusy(true);
    setMoveDateError(null);
    setUploadError(null);
    try {
      const updated = await mover(trimmedDay, blocks, entityId);
      if (!updated) {
        const msg = tx(
          "Ziel-Journal konnte nicht aktualisiert werden (evtl. gleiches Objekt).",
          "Could not update target journal (possibly the same object).",
        );
        if (opts?.closeDialog) setMoveDateError(msg);
        else setUploadError(msg);
        return false;
      }

      if (sortedIndices.length === 1) {
        deleteFlatUnit(ed, sortedIndices[0]);
      } else {
        deleteFlatUnits(ed, sortedIndices);
      }

      if (opts?.fromMultiSelect) {
        setSelectedUnits([]);
        lastSelectedUnitRef.current = null;
      }
      setBlockMenu(null);
      if (opts?.closeDialog) {
        setMoveDateDialog(null);
      }
      if (!opts?.fromMultiSelect) {
        ed.commands.focus();
        requestAnimationFrame(() => syncHandleToSelection(ed));
      }

      await flushPendingSaveNowRef.current();

      const curToday = toLocalDayKey(new Date());
      const curTomorrow = shiftIsoDay(curToday, 1);
      const dayLabel =
        trimmedDay === curToday
          ? tx("heute", "today")
          : trimmedDay === curTomorrow
            ? tx("morgen", "tomorrow")
            : formatDayShort(trimmedDay, locale);
      const count = sortedIndices.length;
      triggerCopyFeedback(
        count === 1
          ? tx(`📅 Auf ${dayLabel} verschoben ✓`, `📅 Moved to ${dayLabel} ✓`)
          : tx(
              `📅 ${count} Blöcke auf ${dayLabel} verschoben ✓`,
              `📅 Moved ${count} blocks to ${dayLabel} ✓`,
            ),
      );
      return true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (opts?.closeDialog) {
        setMoveDateError(msg);
      } else {
        setUploadError(
          tx(`Verschieben fehlgeschlagen: ${msg}`, `Move failed: ${msg}`),
        );
      }
      return false;
    } finally {
      movingBlocksBusyRef.current = false;
      setMovingBlocksBusy(false);
    }
  };

  const isVisibleRef = useRef(isVisible);
  isVisibleRef.current = isVisible;
  const multiSelectModeRef = useRef(multiSelectMode);
  multiSelectModeRef.current = multiSelectMode;
  const selectedUnitsRef = useRef(selectedUnits);
  selectedUnitsRef.current = selectedUnits;

  // Listen for all configurable editor & block-menu keyboard shortcuts dispatched from App.tsx
  const editorActionHandlerRef = useRef<(action: EditorShortcutActionId) => void>(() => {});
  editorActionHandlerRef.current = (action: EditorShortcutActionId) => {
    const ed = editorRef.current;
    if (!ed) return;
    const currentIdx = () => findUnitIndexAtPos(ed.state.doc, ed.state.selection.from);

    switch (action) {
      case "insertDate":
        insertFormattedDate();
        break;
      case "insertTime":
        insertFormattedTime();
        break;
      case "insertLink":
        openLinkDialog();
        break;
      case "insertImage":
        if (onUploadImageRef.current) fileInputRef.current?.click();
        break;
      case "insertMention":
        ed.chain().focus().insertContent("@").run();
        break;
      case "insertInlineFact":
        onOpenFactRef.current?.();
        break;
      case "jumpStart":
        jumpToEditorStart();
        break;
      case "jumpEnd":
        jumpToEditorEnd(true);
        break;
      case "toggleAutoJumpEnd":
        toggleAutoJumpEnd();
        break;
      case "blockCopy": {
        const idx = currentIdx();
        if (idx >= 0) {
          copyFlatUnitText(ed, idx).then((ok) => {
            if (ok) triggerCopyFeedback("Kopiert ✓");
          });
        }
        break;
      }
      case "blockCut": {
        const idx = currentIdx();
        if (idx >= 0) {
          copyFlatUnitText(ed, idx).then((ok) => {
            if (ok) {
              deleteFlatUnit(ed, idx);
              ed.commands.focus();
              requestAnimationFrame(() => syncHandleToSelection(ed));
              triggerCopyFeedback("Ausgeschnitten ✓");
            }
          });
        }
        break;
      }
      case "blockMoveUp":
        if (multiSelectModeRef.current && selectedUnitsRef.current.length > 0) {
          setSelectedUnits(moveFlatUnits(ed, selectedUnitsRef.current, "up"));
        } else {
          moveCurrentBlock(ed, "up");
          ed.commands.focus();
          requestAnimationFrame(() => syncHandleToSelection(ed));
        }
        break;
      case "blockMoveDown":
        if (multiSelectModeRef.current && selectedUnitsRef.current.length > 0) {
          setSelectedUnits(moveFlatUnits(ed, selectedUnitsRef.current, "down"));
        } else {
          moveCurrentBlock(ed, "down");
          ed.commands.focus();
          requestAnimationFrame(() => syncHandleToSelection(ed));
        }
        break;
      case "blockMoveToTomorrow": {
        const idx = currentIdx();
        if (idx >= 0 && onMoveBlocksToJournalDayRef.current) {
          void moveUnitsToJournalDay([idx], getQuickMoveDayKey());
        }
        break;
      }
      case "blockMoveToDate": {
        const idx = currentIdx();
        if (idx >= 0 && onMoveBlocksToJournalDayRef.current) {
          openMoveDateDialog([idx], false);
        }
        break;
      }
      case "blockDuplicate": {
        const idx = currentIdx();
        if (idx >= 0) {
          duplicateFlatUnit(ed, idx);
          ed.commands.focus();
          requestAnimationFrame(() => syncHandleToSelection(ed));
        }
        break;
      }
      case "blockDelete": {
        const idx = currentIdx();
        if (idx >= 0) {
          deleteFlatUnit(ed, idx);
          ed.commands.focus();
          requestAnimationFrame(() => syncHandleToSelection(ed));
        }
        break;
      }
      case "blockFormatParagraph":
        applyBlockFormat(ed, "paragraph");
        break;
      case "blockFormatH1":
        applyBlockFormat(ed, "h1");
        break;
      case "blockFormatH2":
        applyBlockFormat(ed, "h2");
        break;
      case "blockFormatH3":
        applyBlockFormat(ed, "h3");
        break;
      case "blockFormatTaskList":
        applyBlockFormat(ed, "taskList");
        break;
      case "blockFormatBulletList":
        applyBlockFormat(ed, "bulletList");
        break;
      case "blockFormatBlockquote":
        applyBlockFormat(ed, "blockquote");
        break;
    }
  };

  useEffect(() => {
    const onEditorAction = (e: Event) => {
      if (!isVisibleRef.current) return;
      const raw = (e as CustomEvent<EditorShortcutActionId | { action: EditorShortcutActionId; pane?: "left" | "right" }>).detail;
      const action = typeof raw === "string" ? raw : raw.action;
      const targetPane = typeof raw === "string" ? undefined : raw.pane;
      const myPaneEl = wrapRef.current?.closest<HTMLElement>("[data-split-pane]");
      if (targetPane && myPaneEl?.dataset.splitPane && myPaneEl.dataset.splitPane !== targetPane) {
        return;
      }
      const activeEl = document.activeElement as HTMLElement | null;
      const focusedEditorWrap = activeEl?.closest(".tiptap-wrap");
      if (focusedEditorWrap && wrapRef.current && focusedEditorWrap !== wrapRef.current) {
        return;
      }
      editorActionHandlerRef.current(action);
    };
    window.addEventListener("seshat:editor-action", onEditorAction);
    return () => window.removeEventListener("seshat:editor-action", onEditorAction);
  }, []);

  useEffect(() => {
    if (!editor || !autoJumpEndRef.current) return;
    const raf = window.requestAnimationFrame(() => {
      jumpToEditorEnd(false);
    });
    const timer = window.setTimeout(() => {
      jumpToEditorEnd(false);
    }, 80);
    return () => {
      window.cancelAnimationFrame(raf);
      window.clearTimeout(timer);
    };
  }, [editor, entityId]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (!blockMenu) return;
    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        blockMenuRef.current &&
        !blockMenuRef.current.contains(target) &&
        !(handleBtnRef.current && handleBtnRef.current.contains(target))
      ) {
        setBlockMenu(null);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setBlockMenu(null);
    };
    window.addEventListener("mousedown", onMouseDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("mousedown", onMouseDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [blockMenu]);

  useEffect(() => {
    if (!dragOverlay) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        dragSessionRef.current = null;
        setDragOverlay(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [dragOverlay]);

  const handleWrapMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!editor || !wrapRef.current || dragSessionRef.current || blockMenu) return;
    const units = getMeasuredUnits(editor);
    if (units.length === 0) return;

    const y = e.clientY;
    let best: MeasuredUnit | null = null;
    let bestDist = Number.POSITIVE_INFINITY;

    for (const u of units) {
      if (y >= u.rect.top - 2 && y <= u.rect.bottom + 2) {
        best = u;
        bestDist = 0;
        break;
      }
      const dist = y < u.rect.top ? u.rect.top - y : y - u.rect.bottom;
      if (dist < bestDist) {
        bestDist = dist;
        best = u;
      }
    }

    if (!best || bestDist > 22) return;
    const wrapRect = wrapRef.current.getBoundingClientRect();
    const top = computeHandleTop(best.rect, wrapRect);
    setHoveredHandle((prev) =>
      prev &&
      prev.idx === best.idx &&
      Math.abs(prev.top - top) < 1 &&
      prev.totalUnits === units.length
        ? prev
        : { idx: best.idx, top, totalUnits: units.length, label: best.label },
    );
  };

  const handleWrapMouseLeave = () => {
    if (dragSessionRef.current || blockMenu) return;
    setHoveredHandle(null);
  };

  const handleGripPointerDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (!editor || !wrapRef.current || !hoveredHandle) return;
    if (e.pointerType === "mouse" && e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();

    const units = getMeasuredUnits(editor);
    const sourceUnit = units.find((u) => u.idx === hoveredHandle.idx);
    if (!sourceUnit) return;

    const wrapRect = wrapRef.current.getBoundingClientRect();
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // ignore if capture unavailable
    }

    dragSessionRef.current = {
      pointerId: e.pointerId,
      startY: e.clientY,
      startX: e.clientX,
      moved: false,
      sourceUnit,
      units,
      wrapRect,
      targetSlot: sourceUnit.idx,
    };
  };

  const handleGripPointerMove = (e: React.PointerEvent<HTMLButtonElement>) => {
    const session = dragSessionRef.current;
    if (!session || session.pointerId !== e.pointerId || !wrapRef.current) return;

    if (!session.moved) {
      if (Math.hypot(e.clientY - session.startY, e.clientX - session.startX) < 5) return;
      session.moved = true;
      setBlockMenu(null);
      setTrigger(null);
    }

    const curWrapRect = wrapRef.current.getBoundingClientRect();
    const deltaTop = curWrapRect.top - session.wrapRect.top;
    const { units, sourceUnit } = session;

    let targetSlot = units.length;
    for (let i = 0; i < units.length; i++) {
      const midY = (units[i].rect.top + units[i].rect.bottom) / 2 + deltaTop;
      if (e.clientY < midY) {
        targetSlot = i;
        break;
      }
    }

    let indicatorY: number;
    if (targetSlot === 0) {
      indicatorY = units[0].rect.top - session.wrapRect.top - 2;
    } else if (targetSlot >= units.length) {
      indicatorY = units[units.length - 1].rect.bottom - session.wrapRect.top + 2;
    } else {
      indicatorY =
        (units[targetSlot - 1].rect.bottom + units[targetSlot].rect.top) / 2 - session.wrapRect.top;
    }

    session.targetSlot = targetSlot;
    setDragOverlay({
      sourceIdx: sourceUnit.idx,
      sourceTop: sourceUnit.rect.top - session.wrapRect.top,
      sourceHeight: sourceUnit.rect.height,
      label: sourceUnit.label,
      targetSlot,
      indicatorY,
      pointerY: Math.max(4, Math.min(curWrapRect.height - 28, e.clientY - curWrapRect.top - 14)),
    });
  };

  const finishGripPointer = (e: React.PointerEvent<HTMLButtonElement>, cancelled: boolean) => {
    const session = dragSessionRef.current;
    if (!session || session.pointerId !== e.pointerId) return;
    dragSessionRef.current = null;
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // ignore
    }
    setDragOverlay(null);

    if (cancelled || !editor) return;

    if (!session.moved) {
      const top = hoveredHandle ? hoveredHandle.top + 28 : 36;
      setBlockMenu((prev) =>
        prev && prev.idx === session.sourceUnit.idx
          ? null
          : { idx: session.sourceUnit.idx, top, totalUnits: session.units.length },
      );
      return;
    }

    const { sourceUnit, targetSlot } = session;
    if (targetSlot !== sourceUnit.idx && targetSlot !== sourceUnit.idx + 1) {
      moveFlatUnit(editor, sourceUnit.idx, targetSlot);
      editor.commands.focus();
      requestAnimationFrame(() => syncHandleToSelection(editor));
    }
  };

  useEffect(() => {
    if (insertFactRef) {
      insertFactRef.current = (text: string) => {
        if (!editor) return;
        editor
          .chain()
          .focus()
          .insertContent({
            type: "paragraph",
            content: [{ type: "text", marks: [{ type: "code" }], text }],
          })
          .run();
      };
    }
  }, [editor, insertFactRef]);

  useEffect(() => {
    if (!insertImageRef) return;
    insertImageRef.current = (meta: AttachmentMeta, caption?: string) => {
      if (!editor || editor.isDestroyed) return;
      editor
        .chain()
        .focus("end")
        .insertContent([
          {
            type: "seshatImage",
            attrs: {
              attachmentId: meta.id,
              filename: meta.filename,
              caption: caption ?? "",
            },
          },
          { type: "paragraph" },
        ])
        .run();

      if (autoOcrImagesRef.current && meta.id && !meta.extractedText?.trim()) {
        void api
          .ocrAttachment(meta.id, false)
          .then((res) => {
            const txt = res.text.trim();
            if (txt) {
              setOcrTextOverrides((prev) => ({ ...prev, [meta.id]: txt }));
              void onAttachmentOcrUpdatedRef.current?.();
            }
          })
          .catch(() => {
            // Silent in background
          });
      }
    };
    return () => {
      insertImageRef.current = null;
    };
  }, [editor, insertImageRef]);

  useEffect(() => {
    if (!editor) return;
    if (autoFocusRef.current) {
      const ed = editor;
      requestAnimationFrame(() => {
        if (!ed.isDestroyed) ed.commands.focus("end");
      });
    }
    return () => {
      if (timerRef.current) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      if (dirtyDocRef.current) {
        const pending = dirtyDocRef.current;
        dirtyDocRef.current = null;
        void onSaveRef.current(pending);
      }
    };
  }, [editor]);

  const slashCommands = useMemo<SlashCommandItem[]>(() => {
    const items: SlashCommandItem[] = [
      {
        id: "checkbox",
        label: tx("Checkbox / Checkliste", "Checkbox / Checklist"),
        description: tx(
          "Aufgabe mit abhakbarer Checkbox einfügen",
          "Insert a task with a checkable checkbox",
        ),
        keywords: "checkbox check todo aufgabe task liste checklist abhaken",
        icon: <CheckSquare size={15} />,
        run: (ed) => ed.chain().focus().toggleTaskList().run(),
      },
      {
        id: "photo",
        label: tx("Foto / Bild einfügen", "Insert photo / image"),
        description: tx(
          "Bild hochladen, synchronisieren und inline anzeigen",
          "Upload, sync, and display an image inline",
        ),
        keywords: "foto bild image photo kamera screenshot anhang picture",
        icon: <ImagePlus size={15} />,
        run: () => fileInputRef.current?.click(),
      },
      {
        id: "mention",
        label: tx("Objekt verknüpfen (@)", "Link object (@)"),
        description: tx(
          "Klickbaren Link zu einer anderen Notiz / Entity setzen",
          "Insert a clickable link to another note / entity",
        ),
        keywords: "link verknuepfung mention objekt object notiz note eintrag referenz @",
        icon: <AtSign size={15} />,
        run: (ed) => {
          ed.chain().focus().insertContent("@").run();
        },
      },
      {
        id: "date",
        label: tx("Aktuelles Datum einfügen", "Insert current date"),
        description: tx(
          `Fügt ${formatDateTimePattern(new Date(), dateTimePrefsRef.current.datePattern, locale)} ein`,
          `Inserts ${formatDateTimePattern(new Date(), dateTimePrefsRef.current.datePattern, locale)}`,
        ),
        keywords: "datum date heute today wochentag kalender tag",
        icon: <Calendar size={15} />,
        run: (ed) => {
          ed.chain()
            .focus()
            .insertContent(formatDateTimePattern(new Date(), dateTimePrefsRef.current.datePattern, locale))
            .run();
        },
      },
      {
        id: "time",
        label: tx("Aktuelle Uhrzeit einfügen", "Insert current time"),
        description: tx(
          `Fügt ${formatDateTimePattern(new Date(), dateTimePrefsRef.current.timePattern, locale)} ein`,
          `Inserts ${formatDateTimePattern(new Date(), dateTimePrefsRef.current.timePattern, locale)}`,
        ),
        keywords: "uhrzeit zeit time stunde jetzt now clock",
        icon: <Clock size={15} />,
        run: (ed) => {
          ed.chain()
            .focus()
            .insertContent(formatDateTimePattern(new Date(), dateTimePrefsRef.current.timePattern, locale))
            .run();
        },
      },
      {
        id: "hyperlink",
        label: tx("Hyperlink / URL einfügen", "Insert hyperlink / URL"),
        description: tx(
          "Web-Link setzen oder URLs in dieser Notiz umwandeln",
          "Insert a web link or auto-link URLs in this note",
        ),
        keywords: "url hyperlink web link http https umwandeln",
        icon: <Link2 size={15} />,
        run: () => openLinkDialog(),
      },
      {
        id: "text",
        label: tx("Normaler Text", "Normal text"),
        description: tx(
          "Überschrift, Liste oder Zitat zurück in normalen Absatz umwandeln",
          "Convert heading, list, or quote back to a normal paragraph",
        ),
        keywords: "text absatz paragraph normal plain standard p",
        icon: <Pilcrow size={15} />,
        run: (ed) => applyBlockFormat(ed, "paragraph"),
      },
      {
        id: "h1",
        label: tx("Überschrift 1", "Heading 1"),
        description: tx("Große Abschnittsüberschrift", "Large section heading"),
        keywords: "h1 ueberschrift titel heading title large gross",
        icon: <Heading1 size={15} />,
        run: (ed) => ed.chain().focus().toggleHeading({ level: 1 }).run(),
      },
      {
        id: "h2",
        label: tx("Überschrift 2", "Heading 2"),
        description: tx("Mittlere Überschrift", "Medium heading"),
        keywords: "h2 ueberschrift heading medium mittel",
        icon: <Heading2 size={15} />,
        run: (ed) => ed.chain().focus().toggleHeading({ level: 2 }).run(),
      },
      {
        id: "h3",
        label: tx("Überschrift 3", "Heading 3"),
        description: tx("Kleine Überschrift", "Small heading"),
        keywords: "h3 ueberschrift heading small klein",
        icon: <Heading3 size={15} />,
        run: (ed) => ed.chain().focus().toggleHeading({ level: 3 }).run(),
      },
      {
        id: "bullet",
        label: tx("Aufzählung", "Bullet list"),
        description: tx("Einfache Punkteliste", "Simple bulleted list"),
        keywords: "liste list bullet punkte aufzaehlung ul",
        icon: <List size={15} />,
        run: (ed) => ed.chain().focus().toggleBulletList().run(),
      },
      {
        id: "ordered",
        label: tx("Nummerierte Liste", "Numbered list"),
        description: tx("Geordnete Liste 1, 2, 3", "Ordered list 1, 2, 3"),
        keywords: "nummeriert numbered ordered zahlen liste list ol",
        icon: <ListOrdered size={15} />,
        run: (ed) => ed.chain().focus().toggleOrderedList().run(),
      },
      {
        id: "table",
        label: tx("Tabelle (3×3)", "Table (3×3)"),
        description: tx("Strukturierte Tabelle mit Kopfzeile einfügen", "Insert a structured table with header row"),
        keywords: "tabelle table grid spalten zeilen matrix raster",
        icon: <Table2 size={15} />,
        run: (ed) => ed.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run(),
      },
      {
        id: "toggle",
        label: tx("Toggle (Aufklappblock)", "Toggle (Collapsible)"),
        description: tx("Einklappbarer Abschnitt für Details & Notizen", "Collapsible section for details & notes"),
        keywords: "toggle details klappen aufklappen einklappen accordion spoiler",
        icon: <ChevronRight size={15} />,
        run: (ed) =>
          ed
            .chain()
            .focus()
            .insertContent({
              type: "seshatToggle",
              attrs: { summary: tx("Details", "Details"), open: true },
              content: [{ type: "paragraph" }],
            })
            .run(),
      },
      {
        id: "callout",
        label: tx("Callout / Hinweisbox", "Callout / Highlight Box"),
        description: tx("Farbig abgesetzter Info-, Tipp- oder Warn-Block", "Highlighted info, tip, or warning box"),
        keywords: "callout hinweis box tipp info warnung alert note highlight",
        icon: <Lightbulb size={15} />,
        run: (ed) =>
          ed
            .chain()
            .focus()
            .insertContent({
              type: "seshatCallout",
              attrs: { tone: "tip", emoji: "💡" },
              content: [{ type: "paragraph" }],
            })
            .run(),
      },
      {
        id: "quote",
        label: tx("Zitat / Hinweis", "Quote / Callout"),
        description: tx("Hervorgehobener Textblock", "Highlighted quote block"),
        keywords: "zitat quote blockquote callout hinweis notiz",
        icon: <Quote size={15} />,
        run: (ed) => ed.chain().focus().toggleBlockquote().run(),
      },
      {
        id: "code",
        label: tx("Codeblock", "Code block"),
        description: tx("Formatierter Code-Abschnitt", "Formatted code snippet"),
        keywords: "code codeblock snippet terminal",
        icon: <FileCode2 size={15} />,
        run: (ed) => ed.chain().focus().toggleCodeBlock().run(),
      },
      {
        id: "queryBlock",
        label: tx("Live-Tabelle (/query)", "Live table (/query)"),
        description: tx(
          "Gefilterte Live-Datenbank-Tabelle eines Typs inkl. Summenzeile einbetten",
          "Embed a filtered live database table for any type with summary footer",
        ),
        keywords: "query abfrage tabelle live datenbank filter summe table database",
        icon: <Table2 size={15} />,
        run: (ed) =>
          ed
            .chain()
            .focus()
            .insertContent({
              type: "seshatQueryBlock",
              attrs: {
                typeId: "",
                title: "",
                filterPredId: "",
                filterOp: "contains",
                filterValue: "",
                sortCol: "updated",
                sortDir: "desc",
                limit: 15,
                showSummary: true,
              },
            })
            .run(),
      },
      {
        id: "mermaid",
        label: tx("Mermaid-Diagramm", "Mermaid diagram"),
        description: tx(
          "Flowchart, Sequenz-, Mindmap-, Timeline- oder Gantt-Diagramm live rendern",
          "Render flowchart, sequence, mindmap, timeline, or Gantt diagram live",
        ),
        keywords: "mermaid diagramm diagram flowchart graph mindmap sequence gantt timeline er chart",
        icon: <GitBranch size={15} />,
        run: (ed) =>
          ed
            .chain()
            .focus()
            .insertContent({
              type: "seshatMermaid",
              attrs: {
                code: `flowchart TD\n    A[Start] --> B{Entscheidung}\n    B -->|Ja| C[Aktion 1]\n    B -->|Nein| D[Aktion 2]`,
                viewMode: "split",
                caption: "",
              },
            })
            .run(),
      },
      {
        id: "latexBlock",
        label: tx("LaTeX-Formelblock ($$)", "LaTeX math block ($$)"),
        description: tx(
          "Mathematische Gleichung / Formelblock mit KaTeX live rendern",
          "Render display math equation block with KaTeX",
        ),
        keywords: "latex math formel gleichung equation katex tex block $$",
        icon: <Sigma size={15} />,
        run: (ed) =>
          ed
            .chain()
            .focus()
            .insertContent({
              type: "seshatMathBlock",
              attrs: {
                latex: `\\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}`,
                viewMode: "split",
                caption: "",
              },
            })
            .run(),
      },
      {
        id: "latexInline",
        label: tx("LaTeX Inline-Formel ($…$)", "LaTeX inline math ($…$)"),
        description: tx(
          "Formel mitten im Fließtext (oder direkt $E = mc^2$ tippen)",
          "Inline math formula (or type $E = mc^2$ directly)",
        ),
        keywords: "latex inline math formel katex tex $",
        icon: <Sigma size={15} />,
        run: (ed) =>
          ed
            .chain()
            .focus()
            .insertContent({
              type: "seshatMathInline",
              attrs: { latex: "" },
            })
            .run(),
      },
      {
        id: "divider",
        label: tx("Trennlinie", "Divider"),
        description: tx("Horizontale Linie zwischen Abschnitten", "Horizontal rule between sections"),
        keywords: "trennlinie linie divider rule hr strich",
        icon: <Minus size={15} />,
        run: (ed) => ed.chain().focus().setHorizontalRule().run(),
      },
    ];

    if (typesRef.current.length > 0) {
      const hasComm = typesRef.current.some(
        (t) => t.title.trim().toLowerCase() === "kommunikation",
      );
      const embedItems: SlashCommandItem[] = [
        {
          id: "embedObject",
          label: tx("Live-Objekt anlegen & einbetten", "Create & embed live object"),
          description: tx(
            "Echtes, durchsuchbares Objekt anlegen & direkt hier inline bearbeiten",
            "Create a real searchable object & edit it live inline",
          ),
          keywords: "objekt object embed einbetten live transclude neu create eintrag",
          icon: <Sparkles size={15} />,
          run: () => openQuickEmbedBar(""),
        },
      ];
      if (hasComm) {
        const nowTime = formatDateTimePattern(new Date(), "HH:mm", locale);
        embedItems.push({
          id: "embedComm",
          label: tx("Kommunikation einbetten (an/von …)", "Embed communication (to/from …)"),
          description: tx(
            `Erstellt ein Kommunikation-Objekt mit Richtung, Kontakt & Uhrzeit (${nowTime})`,
            `Creates a Communication object with direction, contact & time (${nowTime})`,
          ),
          keywords: "kommunikation kom nachricht mail telefonat anruf chat an von kontakt",
          icon: <Sparkles size={15} />,
          run: () => openQuickEmbedBar(`an  ${nowTime}`, "Kommunikation", 3),
        });
      }
      items.splice(3, 0, ...embedItems);
    }

    if (onOpenFactRef.current) {
      items.splice(3, 0, {
        id: "fact",
        label: tx("Fact im Text erfassen", "Record inline fact"),
        description: tx(
          "Messwert / Ereignis protokollieren & einfügen",
          "Log a measurement or event & insert inline",
        ),
        keywords: "fact wert value messwert preis gewicht weight protokoll log",
        icon: <Zap size={15} />,
        run: () => onOpenFactRef.current?.(),
      });
    }

    return items;
  }, [locale, tx, allTypes.length]);

  const filteredSlash = useMemo(() => {
    if (trigger?.kind !== "slash") return [];
    const q = trigger.query.trim().toLowerCase();
    if (!q) return slashCommands;
    return slashCommands.filter(
      (cmd) =>
        cmd.label.toLowerCase().includes(q) ||
        cmd.keywords.includes(q) ||
        cmd.description.toLowerCase().includes(q),
    );
  }, [trigger, slashCommands]);

  const filteredMentions = useMemo(() => {
    if (trigger?.kind !== "mention") return [];
    const q = trigger.query.trim().toLowerCase();
    const candidates = allEntities.filter((e) => e.id !== entityId);
    if (!q) return candidates.slice(0, 10);
    return candidates
      .filter(
        (e) =>
          e.title.toLowerCase().includes(q) ||
          e.types.some((t) => t.title.toLowerCase().includes(q)),
      )
      .slice(0, 10);
  }, [trigger, allEntities, entityId]);

  const exactMentionMatch =
    trigger?.kind === "mention" &&
    trigger.query.trim().length > 0 &&
    allEntities.some((e) => e.title.toLowerCase() === trigger.query.trim().toLowerCase());

  const propertyTriggerTarget = useMemo(() => {
    if (trigger?.kind !== "property") return null;
    const tid = trigger.targetEntityId ?? entityId;
    return allEntities.find((e) => e.id === tid) ?? null;
  }, [trigger, allEntities, entityId]);

  const filteredProperties = useMemo(() => {
    if (trigger?.kind !== "property") return [];
    const q = trigger.query.trim().toLowerCase();
    const targetTypeIds = new Set((propertyTriggerTarget?.types ?? []).map((t) => t.id));
    const predMatchesTarget = (p: PredicateDef) => {
      if (targetTypeIds.size === 0) return false;
      const pTypes =
        p.defaultForTypeIds && p.defaultForTypeIds.length > 0
          ? p.defaultForTypeIds
          : p.defaultForTypeId
            ? [p.defaultForTypeId]
            : [];
      return pTypes.some((id) => targetTypeIds.has(id));
    };

    return allPredicates
      .filter((p) => {
        if (p.formula?.trim()) return false;
        if (p.valueType === "entity_ref") return false;
        const slug = p.slug.toLowerCase();
        if (slug === "sensible-daten" || slug === "carddav-uid" || slug === "kontakt-uid") {
          return false;
        }
        if (!q) return true;
        return (
          p.title.toLowerCase().includes(q) ||
          slug.includes(q) ||
          (p.unit ?? "").toLowerCase().includes(q)
        );
      })
      .sort((a, b) => {
        const aType = predMatchesTarget(a) ? 0 : 1;
        const bType = predMatchesTarget(b) ? 0 : 1;
        if (aType !== bType) return aType - bType;
        if (q) {
          const aPre = a.title.toLowerCase().startsWith(q) ? 0 : 1;
          const bPre = b.title.toLowerCase().startsWith(q) ? 0 : 1;
          if (aPre !== bPre) return aPre - bPre;
        }
        return a.title.localeCompare(b.title, "de");
      })
      .slice(0, 12);
  }, [trigger, allPredicates, propertyTriggerTarget]);

  const insertFactInput = (pred: PredicateDef) => {
    const ed = editorRef.current ?? editor;
    if (!ed || ed.isDestroyed || !trigger) return;
    const target = propertyTriggerTarget;
    const targetId = target?.id ?? trigger.targetEntityId ?? entityId;
    const targetTitle = target?.title ?? "";
    const targetIcon = target?.icon ?? "📄";

    const maxPos = ed.state.doc.content.size;
    const safeFrom = Math.max(0, Math.min(trigger.from, maxPos));
    const safeTo = Math.max(safeFrom, Math.min(trigger.to, maxPos));
    ed.chain()
      .focus()
      .deleteRange({ from: safeFrom, to: safeTo })
      .insertContent([
        {
          type: "seshatFactInput",
          attrs: {
            entityId: targetId,
            entityTitle: targetTitle,
            entityIcon: targetIcon,
            predicateId: pred.id,
            predicateTitle: pred.title,
            predicateIcon: pred.icon,
            unit: pred.unit ?? "",
            valueType: pred.valueType,
            recordedValue: "",
            recordedFactId: "",
            recordedAt: "",
          },
        },
        { type: "text", text: " " },
      ])
      .run();
    setTrigger(null);
  };

  const canQuickCreate =
    trigger?.kind === "mention" &&
    Boolean(onQuickCreateEntity) &&
    !exactMentionMatch;

  const executeSlash = (cmd: SlashCommandItem) => {
    if (!editor || !trigger) return;
    editor.chain().focus().deleteRange({ from: trigger.from, to: trigger.to }).run();
    setTrigger(null);
    cmd.run(editor);
  };

  useEffect(() => {
    if (!trigger) return;
    const selected = popoverRef.current?.querySelector<HTMLElement>('[data-selected="true"]');
    selected?.scrollIntoView({ block: "nearest" });
  }, [trigger, selectedIdx]);

  const insertMention = (
    target: { id: string; title: string; icon: string },
    explicitRange?: { from: number; to: number },
  ) => {
    const ed = editorRef.current ?? editor;
    if (!ed || ed.isDestroyed) return;
    const range = explicitRange ?? (trigger ? { from: trigger.from, to: trigger.to } : null);
    const chain = ed.chain().focus();
    if (range) {
      const maxPos = ed.state.doc.content.size;
      const safeFrom = Math.max(0, Math.min(range.from, maxPos));
      const safeTo = Math.max(safeFrom, Math.min(range.to, maxPos));
      chain.deleteRange({ from: safeFrom, to: safeTo });
    }
    chain
      .insertContent([
        {
          type: "seshatMention",
          attrs: { id: target.id, label: target.title, icon: target.icon },
        },
        { type: "text", text: " " },
      ])
      .run();
    setTrigger(null);
  };

  const handleQuickCreateAndMention = async () => {
    if (!trigger || !onQuickCreateEntity) return;
    const ed = editorRef.current ?? editor;
    const savedRange = { from: trigger.from, to: trigger.to };
    const title = trigger.query.trim();
    const inTaskItem = ed ? ed.isActive("taskItem") : false;
    setTrigger(null);
    const created = await onQuickCreateEntity(title, { inTaskItem });
    requestAnimationFrame(() => {
      if (created) {
        insertMention(
          { id: created.id, title: created.title, icon: created.icon },
          savedRange,
        );
      } else {
        (editorRef.current ?? ed)?.commands.focus();
      }
    });
  };

  if (!editor) return null;

  const todayDayKey = toLocalDayKey(new Date());
  const tomorrowDayKey = shiftIsoDay(todayDayKey, 1);
  const isContextFutureOrTomorrow = Boolean(
    contextDayKey && ISO_DAY_RE.test(contextDayKey) && contextDayKey >= tomorrowDayKey,
  );
  const isContextPastDay = Boolean(
    contextDayKey && ISO_DAY_RE.test(contextDayKey) && contextDayKey < todayDayKey,
  );
  const quickMoveDayKey = isContextFutureOrTomorrow
    ? shiftIsoDay(contextDayKey!, 1)
    : tomorrowDayKey;
  const quickMoveLabel = isContextFutureOrTomorrow
    ? tx("Auf nächsten Tag verschieben", "Move to next day")
    : tx("Auf morgen verschieben", "Move to tomorrow");
  const quickMoveShortLabel = isContextFutureOrTomorrow
    ? tx("Nächster Tag", "Next day")
    : tx("Morgen", "Tomorrow");

  const totalPopoverItems =
    trigger?.kind === "slash"
      ? filteredSlash.length
      : trigger?.kind === "mention"
        ? filteredMentions.length + (canQuickCreate ? 1 : 0)
        : trigger?.kind === "property"
          ? filteredProperties.length
          : 0;

  return (
    <div
      ref={cardRef}
      className={className ? `editor-card ${className}` : "editor-card"}
      data-multiselect={multiSelectMode ? "true" : "false"}
      style={{ position: "relative" }}
    >
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        multiple
        style={{ display: "none" }}
        onChange={(e) => {
          if (e.target.files) uploadAndInsertFiles(e.target.files);
        }}
      />

      <div className="editor-sticky-head">
      {!multiSelectMode && (
      <div className="editor-toolbar">
        <button
          type="button"
          className="toolbar-btn"
          disabled={!editor.can().undo()}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => editor.chain().focus().undo().run()}
          title={tx("Rückgängig (Strg+Z)", "Undo (Ctrl+Z)")}
          aria-label={tx("Rückgängig", "Undo")}
        >
          <Undo2 size={15} />
        </button>
        <button
          type="button"
          className="toolbar-btn"
          disabled={!editor.can().redo()}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => editor.chain().focus().redo().run()}
          title={tx("Wiederholen (Strg+Umschalt+Z / Strg+Y)", "Redo (Ctrl+Shift+Z / Ctrl+Y)")}
          aria-label={tx("Wiederholen", "Redo")}
        >
          <Redo2 size={15} />
        </button>
        <span className="toolbar-sep" />
        <select
          className="toolbar-select"
          aria-label={tx("Block-Format", "Block format")}
          title={tx("Absatz- / Block-Format wählen (z. B. zurück zu normalem Text)", "Choose paragraph / block format")}
          value={getActiveBlockFormat(editor)}
          onChange={(e) => applyBlockFormat(editor, e.target.value as BlockFormat)}
        >
          <option value="paragraph">{tx("Text", "Text")}</option>
          <option value="h1">{tx("Überschrift 1", "Heading 1")}</option>
          <option value="h2">{tx("Überschrift 2", "Heading 2")}</option>
          <option value="h3">{tx("Überschrift 3", "Heading 3")}</option>
          <option value="bulletList">{tx("Aufzählung", "Bullet list")}</option>
          <option value="orderedList">{tx("Nummeriert", "Numbered")}</option>
          <option value="taskList">{tx("Checkbox", "Checkbox")}</option>
          <option value="blockquote">{tx("Zitat", "Quote")}</option>
          <option value="codeBlock">{tx("Codeblock", "Code block")}</option>
        </select>
        <span className="toolbar-sep" />
        <button
          type="button"
          className="toolbar-btn"
          data-active={editor.isActive("bold")}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => editor.chain().focus().toggleBold().run()}
          title={tx("Fett", "Bold")}
        >
          <Bold size={15} />
        </button>
        <button
          type="button"
          className="toolbar-btn"
          data-active={editor.isActive("italic")}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => editor.chain().focus().toggleItalic().run()}
          title={tx("Kursiv", "Italic")}
        >
          <Italic size={15} />
        </button>
        <button
          type="button"
          className="toolbar-btn"
          data-active={editor.isActive("strike")}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            if (editor.isActive("strike") && editor.state.selection.empty) {
              editor.chain().focus().extendMarkRange("strike").unsetStrike().run();
            } else {
              editor.chain().focus().toggleStrike().run();
            }
          }}
          title={tx("Durchgestrichen (Strg+Umschalt+S)", "Strikethrough (Ctrl+Shift+S)")}
          aria-label={tx("Durchgestrichen", "Strikethrough")}
        >
          <Strikethrough size={15} />
        </button>
        <button
          type="button"
          className="toolbar-btn"
          data-active={editor.isActive("code")}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => editor.chain().focus().toggleCode().run()}
          title={tx("Inline-Code", "Inline code")}
        >
          <Code size={15} />
        </button>
        <span className="toolbar-sep" />
        <button
          type="button"
          className="toolbar-btn"
          data-active={editor.isActive("bulletList")}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => editor.chain().focus().toggleBulletList().run()}
          title={tx("Aufzählung", "Bullet list")}
        >
          <List size={15} />
        </button>
        <button
          type="button"
          className="toolbar-btn"
          data-active={editor.isActive("orderedList")}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => editor.chain().focus().toggleOrderedList().run()}
          title={tx("Nummerierte Liste", "Numbered list")}
        >
          <ListOrdered size={15} />
        </button>
        <button
          type="button"
          className="toolbar-btn"
          data-active={editor.isActive("taskList")}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => editor.chain().focus().toggleTaskList().run()}
          title="Checkbox (/checkbox)"
        >
          <CheckSquare size={15} />
        </button>
        <button
          type="button"
          className="toolbar-btn"
          data-active={editor.isActive("blockquote")}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => editor.chain().focus().toggleBlockquote().run()}
          title={tx("Zitat", "Quote")}
        >
          <Quote size={15} />
        </button>
        <button
          type="button"
          className="toolbar-btn"
          data-active={editor.isActive("table")}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() =>
            editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()
          }
          title={tx("Tabelle einfügen (/tabelle)", "Insert table (/table)")}
          aria-label={tx("Tabelle einfügen", "Insert table")}
        >
          <Table2 size={15} />
        </button>
        <button
          type="button"
          className="toolbar-btn"
          data-active={editor.isActive("seshatToggle")}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() =>
            editor
              .chain()
              .focus()
              .insertContent({
                type: "seshatToggle",
                attrs: { summary: tx("Details", "Details"), open: true },
                content: [{ type: "paragraph" }],
              })
              .run()
          }
          title={tx("Aufklappbaren Toggle einfügen (/toggle)", "Insert collapsible toggle (/toggle)")}
          aria-label={tx("Toggle einfügen", "Insert toggle")}
        >
          <ChevronRight size={15} />
        </button>
        <button
          type="button"
          className="toolbar-btn"
          data-active={editor.isActive("seshatCallout")}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() =>
            editor
              .chain()
              .focus()
              .insertContent({
                type: "seshatCallout",
                attrs: { tone: "tip", emoji: "💡" },
                content: [{ type: "paragraph" }],
              })
              .run()
          }
          title={tx("Callout / Hinweisbox einfügen (/callout)", "Insert callout box (/callout)")}
          aria-label={tx("Callout einfügen", "Insert callout")}
        >
          <Lightbulb size={15} />
        </button>
        <button
          type="button"
          className="toolbar-btn"
          data-active={editor.isActive("seshatMermaid")}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() =>
            editor
              .chain()
              .focus()
              .insertContent({
                type: "seshatMermaid",
                attrs: {
                  code: `flowchart TD\n    A[Start] --> B{Entscheidung}\n    B -->|Ja| C[Aktion 1]\n    B -->|Nein| D[Aktion 2]`,
                  viewMode: "split",
                  caption: "",
                },
              })
              .run()
          }
          title={tx("Mermaid-Diagramm einfügen (/mermaid)", "Insert Mermaid diagram (/mermaid)")}
          aria-label={tx("Mermaid-Diagramm einfügen", "Insert Mermaid diagram")}
        >
          <GitBranch size={15} />
        </button>
        <button
          type="button"
          className="toolbar-btn"
          data-active={editor.isActive("seshatMathBlock") || editor.isActive("seshatMathInline")}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            const { from, to } = editor.state.selection;
            const selectedText = from < to ? editor.state.doc.textBetween(from, to, " ").trim() : "";
            if (selectedText && !selectedText.includes("\n")) {
              editor
                .chain()
                .focus()
                .insertContent({
                  type: "seshatMathInline",
                  attrs: { latex: selectedText.replace(/^\$+|\$+$/g, "").trim() },
                })
                .run();
            } else {
              editor
                .chain()
                .focus()
                .insertContent({
                  type: "seshatMathBlock",
                  attrs: {
                    latex: selectedText || `\\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}`,
                    viewMode: "split",
                    caption: "",
                  },
                })
                .run();
            }
          }}
          title={tx(
            "LaTeX-Formel einfügen (Markierung → Inline $…$, sonst Block $$ · /latex)",
            "Insert LaTeX math (selection → inline $…$, otherwise block $$ · /latex)",
          )}
          aria-label={tx("LaTeX-Formel einfügen", "Insert LaTeX formula")}
        >
          <Sigma size={15} />
        </button>
        <button
          type="button"
          className="toolbar-btn"
          data-active={trigger?.kind === "slash"}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            const { from } = editor.state.selection;
            const prevChar =
              from > 1 ? editor.state.doc.textBetween(from - 1, from, "\n", "\0") : "";
            const needsSpace = prevChar !== "" && !/\s/.test(prevChar);
            editor.chain().focus().insertContent(needsSpace ? " /" : "/").run();
          }}
          title={tx("Block einfügen (/ Menü öffnen)", "Insert block (open / menu)")}
          aria-label={tx("Block einfügen", "Insert block")}
        >
          <Plus size={14} />
          <span>{tx("Block", "Block")}</span>
        </button>
        <span className="toolbar-sep" />
        <button
          type="button"
          className="toolbar-btn"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            if (multiSelectMode && selectedUnits.length > 0) {
              setSelectedUnits(moveFlatUnits(editor, selectedUnits, "up"));
            } else {
              moveCurrentBlock(editor, "up");
              editor.commands.focus();
              requestAnimationFrame(() => syncHandleToSelection(editor));
            }
          }}
          title={tx("Zeile / Auswahl nach oben (Alt+↑)", "Move line / selection up (Alt+↑)")}
          aria-label={tx("Zeile oder Auswahl nach oben verschieben", "Move line or selection up")}
        >
          <ArrowUp size={15} />
        </button>
        <button
          type="button"
          className="toolbar-btn"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            if (multiSelectMode && selectedUnits.length > 0) {
              setSelectedUnits(moveFlatUnits(editor, selectedUnits, "down"));
            } else {
              moveCurrentBlock(editor, "down");
              editor.commands.focus();
              requestAnimationFrame(() => syncHandleToSelection(editor));
            }
          }}
          title={tx("Zeile / Auswahl nach unten (Alt+↓)", "Move line / selection down (Alt+↓)")}
          aria-label={tx("Zeile oder Auswahl nach unten verschieben", "Move line or selection down")}
        >
          <ArrowDown size={15} />
        </button>
        <span className="toolbar-sep" />
        {onUploadInlineImage && (
          <button
            type="button"
            className="toolbar-btn"
            disabled={uploadingImage}
            onClick={() => fileInputRef.current?.click()}
            title={tx("Foto im Text einfügen (/foto)", "Insert inline photo (/foto)")}
          >
            <ImagePlus size={14} />
            <span>{uploadingImage ? tx("Lädt…", "Loading…") : tx("Foto", "Photo")}</span>
          </button>
        )}
        <button
          type="button"
          className="toolbar-btn"
          data-active={trigger?.kind === "mention"}
          onClick={() => {
            editor.chain().focus().insertContent("@").run();
          }}
          title={tx("Objekt mit @ verlinken", "Link object with @")}
        >
          <AtSign size={14} />
          <span>{tx("Objekt", "Object")}</span>
        </button>
        <button
          type="button"
          className="toolbar-btn"
          data-active={Boolean(activeLink)}
          onClick={openLinkDialog}
          title={tx("Hyperlink einfügen, bearbeiten oder URLs in Links umwandeln", "Insert/edit hyperlink or auto-link URLs")}
        >
          <Link2 size={14} />
          <span>URL</span>
        </button>
        {onOpenInlineFact && (
          <button
            type="button"
            className="toolbar-btn"
            onClick={onOpenInlineFact}
            title={tx("Fact erfassen & im Dokument vermerken (/fact)", "Record fact & insert inline (/fact)")}
          >
            <Zap size={14} />
            <span>Fact</span>
          </button>
        )}
        <span className="toolbar-sep" />
        <button
          type="button"
          className="toolbar-btn"
          onClick={insertFormattedDate}
          title={tx(
            `Aktuelles Datum einfügen (${formatDateTimePattern(new Date(), dateTimePrefs.datePattern)})`,
            `Insert current date (${formatDateTimePattern(new Date(), dateTimePrefs.datePattern)})`,
          )}
        >
          <Calendar size={14} />
          <span>{tx("Datum", "Date")}</span>
        </button>
        <button
          type="button"
          className="toolbar-btn"
          onClick={insertFormattedTime}
          title={tx(
            `Aktuelle Uhrzeit einfügen (${formatDateTimePattern(new Date(), dateTimePrefs.timePattern)})`,
            `Insert current time (${formatDateTimePattern(new Date(), dateTimePrefs.timePattern)})`,
          )}
        >
          <Clock size={14} />
          <span>{tx("Uhrzeit", "Time")}</span>
        </button>
        <button
          type="button"
          className="toolbar-btn"
          onClick={openFormatModal}
          title={tx("Format für Datum & Uhrzeit anpassen", "Customize date & time format")}
          aria-label={tx("Format für Datum und Uhrzeit konfigurieren", "Configure date and time format")}
        >
          <Settings2 size={13} />
        </button>
        <span className="toolbar-sep" />
        <button
          type="button"
          className="toolbar-btn"
          data-active={multiSelectMode}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            if (multiSelectMode) {
              exitMultiSelectMode();
            } else {
              const curIdx = findUnitIndexAtPos(editor.state.doc, editor.state.selection.from);
              enterMultiSelectMode(curIdx >= 0 ? curIdx : undefined);
            }
          }}
          title={tx(
            "Mehrere Blöcke auswählen (ideal für Handy & Batch-Formatierung/Verschieben)",
            "Select multiple blocks (ideal for mobile & batch formatting/moving)",
          )}
          aria-pressed={multiSelectMode}
        >
          <ListChecks size={14} />
          <span>{tx("Blöcke", "Blocks")}</span>
        </button>
        <button
          type="button"
          className="toolbar-btn"
          data-active={findOpen}
          onClick={() => (findOpen ? closeFindBar() : openFindBar())}
          title={
            shortcutMap.findInNote
              ? tx(
                  `Im aktuellen Objekt suchen (${formatShortcutDisplay(shortcutMap.findInNote, locale)})`,
                  `Find in current object (${formatShortcutDisplay(shortcutMap.findInNote, locale)})`,
                )
              : tx("Im aktuellen Objekt suchen", "Find in current object")
          }
          aria-label={tx("Im aktuellen Objekt suchen", "Find in current object")}
        >
          <Search size={14} />
          <span>{tx("Suchen", "Find")}</span>
        </button>
        {onOpenHistory && (
          <button
            type="button"
            className="toolbar-btn"
            onMouseDown={(e) => e.preventDefault()}
            onClick={onOpenHistory}
            title={tx("Änderungshistorie & frühere Versionen dieser Notiz anzeigen", "View revision history & restore previous versions")}
            aria-label={tx("Änderungshistorie", "Version history")}
          >
            <History size={14} />
            <span>{tx("Historie", "History")}</span>
          </button>
        )}
        <button
          type="button"
          className="toolbar-btn"
          onMouseDown={(e) => e.preventDefault()}
          onClick={jumpToEditorStart}
          title={
            shortcutMap.jumpStart
              ? tx(
                  `Direkt an den Anfang der Notiz springen (${formatShortcutDisplay(shortcutMap.jumpStart, locale)})`,
                  `Jump to start of note (${formatShortcutDisplay(shortcutMap.jumpStart, locale)})`,
                )
              : tx("Direkt an den Anfang der Notiz springen & Cursor setzen", "Jump to start of note")
          }
          aria-label={tx("An den Anfang der Notiz springen", "Jump to start of note")}
        >
          <ArrowUpToLine size={14} />
          <span>{tx("Anfang", "Start")}</span>
        </button>
        <button
          type="button"
          className="toolbar-btn"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => jumpToEditorEnd(true)}
          title={
            shortcutMap.jumpEnd
              ? tx(
                  `Direkt ans Ende der Notiz springen (${formatShortcutDisplay(shortcutMap.jumpEnd, locale)})`,
                  `Jump to end of note (${formatShortcutDisplay(shortcutMap.jumpEnd, locale)})`,
                )
              : tx("Direkt ans Ende der Notiz springen & Cursor setzen", "Jump to end of note")
          }
          aria-label={tx("Ans Ende der Notiz springen", "Jump to end of note")}
        >
          <ArrowDownToLine size={14} />
          <span>{tx("Ende", "End")}</span>
        </button>
        <button
          type="button"
          className="toolbar-btn"
          data-active={autoJumpEnd}
          onClick={toggleAutoJumpEnd}
          title={
            autoJumpEnd
              ? tx("Auto-Sprung ans Ende beim Öffnen: EIN (klicken zum Deaktivieren)", "Auto-jump to end on open: ON (click to disable)")
              : tx("Auto-Sprung ans Ende beim Öffnen: AUS (klicken zum Aktivieren)", "Auto-jump to end on open: OFF (click to enable)")
          }
          aria-pressed={autoJumpEnd}
        >
          <span>Auto ↓</span>
        </button>
        <span className="save-indicator">
          {copyFeedback
            ? copyFeedback
            : saveState === "saving"
              ? tx("Speichert…", "Saving…")
              : saveState === "dirty"
                ? tx("Ungespeichert", "Unsaved")
                : tx("Gespeichert", "Saved")}
        </span>
      </div>
      )}

      {findOpen && (
        <div className="note-find-bar" role="search" aria-label={tx("In dieser Notiz suchen", "Find in this note")}>
          <Search size={14} className="note-find-icon" />
          <input
            ref={findInputRef}
            className="note-find-input"
            value={findQuery}
            placeholder={tx("In diesem Objekt suchen…", "Find in this object…")}
            aria-label={tx("Suchbegriff in diesem Objekt", "Search term in this object")}
            onChange={(e) => {
              const next = e.target.value;
              setFindQuery(next);
              applyFind(next, 0, findCaseSensitive, true);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                stepFind(e.shiftKey ? -1 : 1);
              } else if (e.key === "Escape") {
                e.preventDefault();
                closeFindBar();
              }
            }}
          />
          <span
            className="note-find-count"
            data-empty={Boolean(findQuery && findMatchCount === 0)}
          >
            {!findQuery
              ? ""
              : findMatchCount === 0
                ? tx("0 Treffer", "0 matches")
                : `${findActiveIndex + 1} / ${findMatchCount}`}
          </span>
          <button
            type="button"
            className="note-find-btn"
            data-active={findCaseSensitive}
            title={tx("Groß-/Kleinschreibung beachten", "Match case")}
            aria-label={tx("Groß-/Kleinschreibung beachten", "Match case")}
            aria-pressed={findCaseSensitive}
            onClick={() => {
              const next = !findCaseSensitive;
              setFindCaseSensitive(next);
              applyFind(findQuery, 0, next, true);
              findInputRef.current?.focus();
            }}
          >
            Aa
          </button>
          <button
            type="button"
            className="note-find-btn"
            disabled={findMatchCount === 0}
            title={tx("Vorheriger Treffer (Umschalt+Enter)", "Previous match (Shift+Enter)")}
            aria-label={tx("Vorheriger Treffer", "Previous match")}
            onClick={() => stepFind(-1)}
          >
            <ChevronUp size={15} />
          </button>
          <button
            type="button"
            className="note-find-btn"
            disabled={findMatchCount === 0}
            title={tx("Nächster Treffer (Enter)", "Next match (Enter)")}
            aria-label={tx("Nächster Treffer", "Next match")}
            onClick={() => stepFind(1)}
          >
            <ChevronDown size={15} />
          </button>
          <button
            type="button"
            className="note-find-btn"
            title={tx("Suche schließen (Esc)", "Close search (Esc)")}
            aria-label={tx("Suche schließen", "Close search")}
            onClick={closeFindBar}
          >
            <X size={15} />
          </button>
        </div>
      )}

      {editor.isActive("table") && (
        <div className="editor-table-bar" role="toolbar" aria-label={tx("Tabellen-Werkzeuge", "Table tools")}>
          <span className="editor-table-bar-label">
            <Table2 size={13} />
            {tx("Tabelle", "Table")}
          </span>
          <div className="editor-table-bar-group">
            <button
              type="button"
              className="btn btn-sm"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => editor.chain().focus().addRowBefore().run()}
              title={tx("Zeile oberhalb einfügen", "Insert row above")}
            >
              {tx("↑ +Zeile", "↑ +Row")}
            </button>
            <button
              type="button"
              className="btn btn-sm"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => editor.chain().focus().addRowAfter().run()}
              title={tx("Zeile unterhalb einfügen", "Insert row below")}
            >
              {tx("↓ +Zeile", "↓ +Row")}
            </button>
            <button
              type="button"
              className="btn btn-sm"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => editor.chain().focus().deleteRow().run()}
              title={tx("Aktuelle Zeile entfernen", "Delete current row")}
            >
              {tx("− Zeile", "− Row")}
            </button>
          </div>
          <span className="toolbar-sep" />
          <div className="editor-table-bar-group">
            <button
              type="button"
              className="btn btn-sm"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => editor.chain().focus().addColumnBefore().run()}
              title={tx("Spalte links einfügen", "Insert column left")}
            >
              {tx("← +Spalte", "← +Col")}
            </button>
            <button
              type="button"
              className="btn btn-sm"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => editor.chain().focus().addColumnAfter().run()}
              title={tx("Spalte rechts einfügen", "Insert column right")}
            >
              {tx("→ +Spalte", "→ +Col")}
            </button>
            <button
              type="button"
              className="btn btn-sm"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => editor.chain().focus().deleteColumn().run()}
              title={tx("Aktuelle Spalte entfernen", "Delete current column")}
            >
              {tx("− Spalte", "− Col")}
            </button>
          </div>
          <span className="toolbar-sep" />
          <div className="editor-table-bar-group">
            <button
              type="button"
              className="btn btn-sm"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => selectCurrentTableCell(editor)}
              title={tx(
                "Gesamten Inhalt der aktuellen Zelle markieren (Strg+A oder Alt+Klick)",
                "Select entire content of the current cell (Ctrl+A or Alt+Click)",
              )}
            >
              <TextSelect size={13} />
              {tx("Zelle markieren", "Select cell")}
            </button>
            <button
              type="button"
              className="btn btn-sm"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => editor.chain().focus().toggleHeaderRow().run()}
              title={tx("Erste Zeile als Kopfzeile umschalten", "Toggle header row")}
            >
              {tx("Kopfzeile", "Header")}
            </button>
            <button
              type="button"
              className="btn btn-sm"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => editor.chain().focus().mergeOrSplit().run()}
              title={tx("Markierte Zellen verbinden oder verbundene Zelle teilen", "Merge selected cells or split merged cell")}
            >
              {tx("Verbinden/Teilen", "Merge/Split")}
            </button>
          </div>
          <button
            type="button"
            className="btn btn-sm btn-danger"
            style={{ marginInlineStart: "auto" }}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => editor.chain().focus().deleteTable().run()}
          >
            {tx("Tabelle löschen", "Delete table")}
          </button>
        </div>
      )}

      {quickEmbedOpen && (
        <form
          className="editor-quick-embed-bar"
          onSubmit={handleSubmitQuickEmbed}
          role="region"
          aria-label={tx("Live-Objekt anlegen und einbetten", "Create and embed live object")}
        >
          <div className="editor-quick-embed-row">
            <Sparkles size={14} className="editor-extract-icon" />
            <TypeFilterSelect
              className="editor-quick-embed-type"
              types={allTypes}
              value={quickEmbedTypeId}
              onChange={(typeId) => setQuickEmbedTypeId(typeId)}
              onSelectDone={() => quickEmbedInputRef.current?.focus()}
              ariaLabel={tx("Objekttyp wählen", "Choose object type")}
            />
            <input
              ref={quickEmbedInputRef}
              className="input editor-quick-embed-input"
              value={quickEmbedText}
              onChange={(e) => setQuickEmbedText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  e.preventDefault();
                  setQuickEmbedOpen(false);
                  editor.commands.focus();
                }
              }}
              placeholder={tx(
                "z. B. an Jutta 23:04 · oder Projekt: Photovoltaik Status=Aktiv",
                "e.g. an Jutta 23:04 · or Project: Solar Status=Active",
              )}
              aria-label={tx("Objekt-Kopfzeile eingeben", "Enter object header")}
            />
            <button
              type="submit"
              className="btn btn-sm btn-primary"
              disabled={!parsedQuickSpec || quickEmbedBusy}
            >
              {quickEmbedBusy ? tx("Erstelle…", "Creating…") : tx("Einbetten", "Embed")}
            </button>
            <button
              type="button"
              className="icon-btn"
              onClick={() => {
                setQuickEmbedOpen(false);
                editor.commands.focus();
              }}
              aria-label={tx("Abbrechen", "Cancel")}
            >
              <X size={14} />
            </button>
          </div>
          {parsedQuickSpec && (
            <div className="editor-extract-preview">
              <span className="editor-extract-chip">
                {parsedQuickSpec.typeBadge.icon} <strong>{parsedQuickSpec.title}</strong>
              </span>
              {parsedQuickSpec.direction && (
                <span className="editor-extract-chip">
                  {tx("Richtung", "Direction")}: {parsedQuickSpec.direction}
                </span>
              )}
              {parsedQuickSpec.contactEntity && (
                <span className="editor-extract-chip editor-extract-chip-ref">
                  {tx("Kontakt", "Contact")}: {parsedQuickSpec.contactEntity.icon}{" "}
                  {parsedQuickSpec.contactEntity.title}
                </span>
              )}
              {parsedQuickSpec.time && (
                <span className="editor-extract-chip">🕒 {parsedQuickSpec.time}</span>
              )}
              {parsedQuickSpec.extraPairs.map((pair, idx) => (
                <span key={`${pair.key}-${idx}`} className="editor-extract-chip">
                  {pair.key}={pair.value}
                </span>
              ))}
            </div>
          )}
          {quickEmbedError && <div className="editor-extract-error">{quickEmbedError}</div>}
        </form>
      )}

      {!quickEmbedOpen && extractCandidate && parsedExtractSpec && (
        <div
          className="editor-extract-bar"
          role="region"
          aria-label={tx("Als Live-Objekt einbetten", "Embed as live object")}
        >
          <div className="editor-extract-info">
            <Sparkles size={14} className="editor-extract-icon" />
            <span className="editor-extract-label">
              {tx("Abschnitt als Live-Objekt:", "Convert section to live object:")}
            </span>
            <span className="editor-extract-chip">
              {parsedExtractSpec.typeBadge.icon} <strong>{parsedExtractSpec.title}</strong>
            </span>
            {parsedExtractSpec.direction && (
              <span className="editor-extract-chip">
                {tx("Richtung", "Dir")}: {parsedExtractSpec.direction}
              </span>
            )}
            {parsedExtractSpec.contactEntity && (
              <span className="editor-extract-chip editor-extract-chip-ref">
                {parsedExtractSpec.contactEntity.icon} {parsedExtractSpec.contactEntity.title}
              </span>
            )}
            {parsedExtractSpec.time && (
              <span className="editor-extract-chip">🕒 {parsedExtractSpec.time}</span>
            )}
            {extractCandidate.bodyBlocks.length > 0 && (
              <span className="editor-extract-chip">
                {tx(
                  `+${extractCandidate.bodyBlocks.length} Textblock${extractCandidate.bodyBlocks.length === 1 ? "" : "e"}`,
                  `+${extractCandidate.bodyBlocks.length} block${extractCandidate.bodyBlocks.length === 1 ? "" : "s"}`,
                )}
              </span>
            )}
          </div>
          <div className="editor-extract-actions">
            {extractError && <span className="editor-extract-error">{extractError}</span>}
            <button
              type="button"
              className="btn btn-sm btn-primary"
              disabled={extractBusy}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => handleExtractH2H3().catch(() => {})}
            >
              <Sparkles size={13} />
              <span>
                {extractBusy
                  ? tx("Wandle um…", "Converting…")
                  : tx("Als Live-Objekt einbetten", "Embed as live object")}
              </span>
            </button>
          </div>
        </div>
      )}

      {multiSelectMode && (
        <div
          className="editor-multiselect-bar"
          data-locked-pulse={multiSelectLockedHint ? "true" : "false"}
          role="toolbar"
          aria-label={tx("Mehrfachauswahl von Blöcken — Bearbeitung pausiert", "Multi-block selection — editing paused")}
        >
          <div className="editor-multiselect-mode-strip">
            <span className="editor-multiselect-mode-badge">
              <Lock size={12} />
              <span>{tx("Blockauswahl aktiv", "Block selection active")}</span>
            </span>
            <span className="editor-multiselect-mode-note">
              {multiSelectLockedHint
                ? tx(
                    "Tippen ist im Auswahlmodus gesperrt — drücke Esc oder „Weiter bearbeiten“.",
                    "Typing is paused in selection mode — press Esc or 'Resume editing'.",
                  )
                : tx(
                    "Textbearbeitung pausiert · Blöcke antippen zum Markieren (Shift+Klick für Bereich)",
                    "Editing paused · Tap blocks to select (Shift+click for range)",
                  )}
            </span>
          </div>

          <div className="editor-multiselect-top">
            <span className="editor-multiselect-count">
              <ListChecks size={14} />
              {selectedUnits.length === 0
                ? tx("Noch kein Block markiert", "No blocks selected yet")
                : selectedUnits.length === 1
                  ? tx("1 Block ausgewählt", "1 block selected")
                  : tx(`${selectedUnits.length} Blöcke ausgewählt`, `${selectedUnits.length} blocks selected`)}
            </span>

            <div className="editor-multiselect-helpers">
              {multiSelectSpanGap > 0 && (
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  onClick={fillMultiSelectRange}
                  title={tx(
                    "Alle Blöcke zwischen dem ersten und letzten markierten Block mitauswählen",
                    "Select all blocks between first and last selected block",
                  )}
                >
                  {tx(`Bereich füllen (+${multiSelectSpanGap})`, `Fill range (+${multiSelectSpanGap})`)}
                </button>
              )}
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => {
                  const total = flattenDocUnits(editor.state.doc).length;
                  setSelectedUnits(Array.from({ length: total }, (_, i) => i));
                }}
              >
                {tx("Alle", "All")}
              </button>
              {selectedUnits.length > 0 && (
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => {
                    setSelectedUnits([]);
                    lastSelectedUnitRef.current = null;
                  }}
                >
                  {tx("Keine", "None")}
                </button>
              )}
              <button
                type="button"
                className="btn btn-sm btn-primary"
                onClick={exitMultiSelectMode}
                title={tx("Blockauswahl beenden und wieder normal tippen (Esc)", "Exit block selection and resume editing (Esc)")}
              >
                <Pencil size={13} />
                <span>{tx("Weiter bearbeiten (Esc)", "Resume editing (Esc)")}</span>
              </button>
            </div>
          </div>

          {selectedUnits.length > 0 && (
            <div className="editor-multiselect-actions">
              <div className="editor-multiselect-group">
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => toggleMarkOnFlatUnits(editor, selectedUnits, "bold")}
                  title={tx("Alle markierten Blöcke fett / normal umschalten", "Toggle bold on all selected blocks")}
                >
                  <Bold size={13} />
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => toggleMarkOnFlatUnits(editor, selectedUnits, "italic")}
                  title={tx("Alle markierten Blöcke kursiv umschalten", "Toggle italic on all selected blocks")}
                >
                  <Italic size={13} />
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => toggleMarkOnFlatUnits(editor, selectedUnits, "strike")}
                  title={tx("Alle markierten Blöcke durchstreichen", "Toggle strikethrough on all selected blocks")}
                >
                  <Strikethrough size={13} />
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => toggleMarkOnFlatUnits(editor, selectedUnits, "code")}
                  title={tx("Inline-Code umschalten", "Toggle inline code")}
                >
                  <Code size={13} />
                </button>
              </div>

              <span className="toolbar-sep" />

              <div className="editor-multiselect-group">
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => setSelectedUnits(formatFlatUnits(editor, selectedUnits, "paragraph"))}
                  title={tx("In normalen Text umwandeln", "Convert to normal text")}
                >
                  <Pilcrow size={13} />
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => setSelectedUnits(formatFlatUnits(editor, selectedUnits, "h2"))}
                  title={tx("In Überschrift 2 umwandeln", "Convert to Heading 2")}
                >
                  <Heading2 size={13} />
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => setSelectedUnits(formatFlatUnits(editor, selectedUnits, "h3"))}
                  title={tx("In Überschrift 3 umwandeln", "Convert to Heading 3")}
                >
                  <Heading3 size={13} />
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => setSelectedUnits(formatFlatUnits(editor, selectedUnits, "taskList"))}
                  title={tx("In Checkboxen umwandeln", "Convert to checkboxes")}
                >
                  <CheckSquare size={13} />
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => setSelectedUnits(formatFlatUnits(editor, selectedUnits, "bulletList"))}
                  title={tx("In Aufzählung umwandeln", "Convert to bullet list")}
                >
                  <List size={13} />
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => setSelectedUnits(formatFlatUnits(editor, selectedUnits, "blockquote"))}
                  title={tx("In Zitat umwandeln", "Convert to quote")}
                >
                  <Quote size={13} />
                </button>
              </div>

              <span className="toolbar-sep" />

              <div className="editor-multiselect-group">
                {(() => {
                  const totalUnits = flattenDocUnits(editor.state.doc).length;
                  const canMoveUp = canMoveFlatUnits(totalUnits, selectedUnits, "up");
                  const canMoveDown = canMoveFlatUnits(totalUnits, selectedUnits, "down");
                  return (
                    <>
                      <button
                        type="button"
                        className="btn btn-sm"
                        disabled={!canMoveUp}
                        onClick={() => setSelectedUnits(moveFlatUnits(editor, selectedUnits, "up"))}
                        title={tx("Alle markierten Blöcke 1 Schritt nach oben", "Move all selected blocks 1 step up")}
                      >
                        <ArrowUp size={13} />
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm"
                        disabled={!canMoveDown}
                        onClick={() => setSelectedUnits(moveFlatUnits(editor, selectedUnits, "down"))}
                        title={tx("Alle markierten Blöcke 1 Schritt nach unten", "Move all selected blocks 1 step down")}
                      >
                        <ArrowDown size={13} />
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm"
                        disabled={!canMoveUp}
                        onClick={() => setSelectedUnits(gatherFlatUnits(editor, selectedUnits, "up"))}
                        title={
                          multiSelectSpanGap > 0
                            ? tx(
                                "Alle markierten Blöcke zusammen nach oben sammeln",
                                "Gather all selected blocks together at top-most selected block",
                              )
                            : tx("Auswahl ganz an den Anfang verschieben", "Move selection to top of note")
                        }
                      >
                        <ArrowUpToLine size={13} />
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm"
                        disabled={!canMoveDown}
                        onClick={() => setSelectedUnits(gatherFlatUnits(editor, selectedUnits, "down"))}
                        title={
                          multiSelectSpanGap > 0
                            ? tx(
                                "Alle markierten Blöcke zusammen nach unten sammeln",
                                "Gather all selected blocks together at bottom-most selected block",
                              )
                            : tx("Auswahl ganz ans Ende verschieben", "Move selection to end of note")
                        }
                      >
                        <ArrowDownToLine size={13} />
                      </button>
                    </>
                  );
                })()}
              </div>

              <span className="toolbar-sep" />

              {onMoveBlocksToJournalDay && (
                <>
                  <div className="editor-multiselect-group">
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={movingBlocksBusy}
                      onClick={() => {
                        void moveUnitsToJournalDay(selectedUnits, quickMoveDayKey, {
                          fromMultiSelect: true,
                        });
                      }}
                      title={tx(
                        `Ausgewählte Blöcke auf ${formatDayShort(quickMoveDayKey, locale)} verschieben`,
                        `Move selected blocks to ${formatDayShort(quickMoveDayKey, locale)}`,
                      )}
                    >
                      <CalendarClock size={13} />
                      <span>{quickMoveShortLabel}</span>
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={movingBlocksBusy}
                      onClick={() => openMoveDateDialog(selectedUnits, true)}
                      title={tx(
                        "Ausgewählte Blöcke auf ein beliebiges Journal-Datum verschieben…",
                        "Move selected blocks to a chosen journal date…",
                      )}
                    >
                      <CalendarDays size={13} />
                      <span>{tx("Datum…", "Date…")}</span>
                    </button>
                  </div>

                  <span className="toolbar-sep" />
                </>
              )}

              <div className="editor-multiselect-group">
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={async () => {
                    const ok = await copyFlatUnitsText(editor, selectedUnits);
                    if (ok) triggerCopyFeedback(tx(`${selectedUnits.length} Blöcke kopiert ✓`, `${selectedUnits.length} blocks copied ✓`));
                  }}
                  title={tx("Ausgewählte Blöcke kopieren", "Copy selected blocks")}
                >
                  <ClipboardCopy size={13} />
                  <span>{tx("Kopieren", "Copy")}</span>
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={async () => {
                    const count = selectedUnits.length;
                    const ok = await copyFlatUnitsText(editor, selectedUnits);
                    if (ok) {
                      deleteFlatUnits(editor, selectedUnits);
                      setSelectedUnits([]);
                      lastSelectedUnitRef.current = null;
                      triggerCopyFeedback(tx(`${count} Blöcke ausgeschnitten ✓`, `${count} blocks cut ✓`));
                    }
                  }}
                  title={tx("Ausgewählte Blöcke ausschneiden", "Cut selected blocks")}
                >
                  <Scissors size={13} />
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={async () => {
                    const targetIdx =
                      selectedUnits.length > 0
                        ? Math.max(...selectedUnits)
                        : Math.max(0, flattenDocUnits(editor.state.doc).length - 1);
                    const ok = await pasteBlocksAfterUnit(editor, targetIdx);
                    if (ok) {
                      triggerCopyFeedback(tx("Eingefügt ✓", "Pasted ✓"));
                    } else {
                      triggerCopyFeedback(tx("Zwischenablage leer", "Clipboard empty"));
                    }
                  }}
                  title={tx("Kopierten Block darunter einfügen", "Paste copied block below")}
                >
                  <ClipboardPaste size={13} />
                  <span>{tx("Einfügen", "Paste")}</span>
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => {
                    const newIdx = duplicateFlatUnits(editor, selectedUnits);
                    setSelectedUnits(newIdx);
                  }}
                  title={tx("Ausgewählte Blöcke duplizieren", "Duplicate selected blocks")}
                >
                  <Copy size={13} />
                </button>
                <button
                  type="button"
                  className="btn btn-sm btn-danger"
                  onClick={() => {
                    deleteFlatUnits(editor, selectedUnits);
                    setSelectedUnits([]);
                    lastSelectedUnitRef.current = null;
                  }}
                  title={tx("Ausgewählte Blöcke löschen", "Delete selected blocks")}
                >
                  <Trash2 size={13} />
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {!multiSelectMode && activeLink && (
        <div className="note-link-bar" role="region" aria-label={tx("Aktiver Hyperlink", "Active hyperlink")}>
          <Link2 size={14} className="note-link-bar-icon" />
          <a
            href={activeLink.href}
            className="note-link-bar-url"
            title={activeLink.href}
            onClick={(e) => {
              e.preventDefault();
              api.openExternalUrl(activeLink.href).catch(() => {});
            }}
          >
            {activeLink.href}
          </a>
          <div className="note-link-bar-actions">
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => {
                api.openExternalUrl(activeLink.href).catch(() => {});
              }}
              title={tx("Link im Browser öffnen", "Open link in browser")}
            >
              <ExternalLink size={13} />
              <span>{tx("Öffnen", "Open")}</span>
            </button>
            <button
              type="button"
              className="btn btn-sm"
              onClick={openLinkDialog}
              title={tx("Link-Adresse bearbeiten", "Edit link URL")}
            >
              {tx("Bearbeiten", "Edit")}
            </button>
            <button
              type="button"
              className="icon-btn btn-danger"
              onClick={() => removeActiveLink(activeLink)}
              title={tx("Link entfernen (Text behalten)", "Remove link (keep text)")}
              aria-label={tx("Link entfernen", "Remove link")}
            >
              <Unlink2 size={14} />
            </button>
            <button
              type="button"
              className={linksClickable ? "pill pill-active" : "pill pill-toggle"}
              onClick={toggleLinksClickable}
              title={
                linksClickable
                  ? tx("Links öffnen beim Anklicken direkt (klicken zum Umschalten auf Strg+Klick)", "Click opens link directly (click to switch to Ctrl+Click)")
                  : tx("Links öffnen nur mit Strg+Klick oder über diese Leiste (klicken für Direkt-Klick)", "Click edits link; use Ctrl+Click to open (click to enable direct click)")
              }
            >
              {linksClickable ? tx("Klick: Öffnet", "Click: Open") : tx("Klick: Bearbeiten", "Click: Edit")}
            </button>
          </div>
        </div>
      )}
      </div>

      {uploadError && (
        <div className="sync-banner" data-kind="err" style={{ margin: "0.5rem 0.75rem 0" }}>
          <span>{uploadError}</span>
        </div>
      )}

      <div
        ref={wrapRef}
        className="tiptap-wrap"
        data-dragging={dragOverlay ? "true" : "false"}
        data-links-clickable={linksClickable ? "true" : "false"}
        data-multiselect={multiSelectMode ? "true" : "false"}
        onMouseMove={handleWrapMouseMove}
        onMouseLeave={handleWrapMouseLeave}
        onClickCapture={handleMultiSelectWrapClick}
        onKeyDownCapture={(e) => {
          if (!trigger) return;
          if (e.altKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
            setTrigger(null);
            return;
          }
          if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            setTrigger(null);
            return;
          }
          if (totalPopoverItems === 0) return;
          if (e.key === "ArrowDown") {
            e.preventDefault();
            e.stopPropagation();
            setSelectedIdx((i) => (i + 1) % totalPopoverItems);
          } else if (e.key === "ArrowUp") {
            e.preventDefault();
            e.stopPropagation();
            setSelectedIdx((i) => (i - 1 + totalPopoverItems) % totalPopoverItems);
          } else if (e.key === "Enter" || e.key === "Tab") {
            e.preventDefault();
            e.stopPropagation();
            if (trigger.kind === "slash") {
              const cmd = filteredSlash[selectedIdx] ?? filteredSlash[0];
              if (cmd) executeSlash(cmd);
            } else if (trigger.kind === "mention") {
              if (selectedIdx < filteredMentions.length) {
                insertMention(filteredMentions[selectedIdx]);
              } else if (canQuickCreate) {
                handleQuickCreateAndMention();
              }
            } else if (trigger.kind === "property") {
              const pred = filteredProperties[selectedIdx] ?? filteredProperties[0];
              if (pred) insertFactInput(pred);
            }
          }
        }}
      >
        {/* Multi-Select Left Gutter Markers (dedicated overlay, unclipped & aligned on all block types) */}
        {multiSelectMode && multiSelectMarkers.length > 0 && (
          <div className="editor-multiselect-gutter">
            {multiSelectMarkers.map((m) => {
              const isSel = selectedUnits.includes(m.idx);
              return (
                <button
                  key={m.idx}
                  type="button"
                  className="editor-multiselect-marker"
                  data-select-unit-idx={m.idx}
                  data-selected={isSel ? "true" : "false"}
                  style={{ top: m.top }}
                  aria-pressed={isSel}
                  aria-label={tx(`Block „${m.label}“ auswählen`, `Select block "${m.label}"`)}
                  title={m.label}
                >
                  <span className="editor-multiselect-box">{isSel ? "✓" : ""}</span>
                </button>
              );
            })}
          </div>
        )}

        {/* Anytype-Style Left Gutter: + Insert Block & Drag Handle */}
        {!multiSelectMode && hoveredHandle && (
          <div className="editor-gutter-controls" style={{ top: hoveredHandle.top }}>
            <button
              type="button"
              className="editor-block-add"
              title={tx("Neuen Block darunter einfügen (/)", "Insert new block below (/)")}
              aria-label={tx("Neuen Block darunter einfügen", "Insert new block below")}
              onMouseDown={(e) => e.preventDefault()}
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                setBlockMenu(null);
                insertParagraphAfterUnit(editor, hoveredHandle.idx, "/");
              }}
            >
              <Plus size={14} />
            </button>
            <button
              ref={handleBtnRef}
              type="button"
              className="editor-block-handle"
              data-dragging={dragOverlay ? "true" : "false"}
              data-menu-open={blockMenu?.idx === hoveredHandle.idx ? "true" : "false"}
              title={tx(
                "Ziehen zum Verschieben · Klick für Aktionen (Alt+↑ / Alt+↓)",
                "Drag to move · Click for actions (Alt+↑ / Alt+↓)",
              )}
              aria-label={tx("Block verschieben oder bearbeiten", "Move or edit block")}
              onPointerDown={handleGripPointerDown}
              onPointerMove={handleGripPointerMove}
              onPointerUp={(e) => finishGripPointer(e, false)}
              onPointerCancel={(e) => finishGripPointer(e, true)}
            >
              <GripVertical size={15} />
            </button>
          </div>
        )}

        {/* Drag Source Highlight, Drop Line & Ghost Badge */}
        {dragOverlay && (
          <>
            <div
              className="editor-drag-source"
              style={{
                top: dragOverlay.sourceTop,
                height: Math.max(22, dragOverlay.sourceHeight),
              }}
            />
            {dragOverlay.targetSlot !== dragOverlay.sourceIdx &&
              dragOverlay.targetSlot !== dragOverlay.sourceIdx + 1 && (
                <div className="editor-drop-indicator" style={{ top: dragOverlay.indicatorY }} />
              )}
            <div className="editor-drag-ghost" style={{ top: dragOverlay.pointerY }}>
              <GripVertical size={13} />
              <span>{dragOverlay.label}</span>
            </div>
          </>
        )}

        {/* Block Action Popover (on handle click) */}
        {blockMenu && (
          <div
            ref={blockMenuRef}
            className="editor-block-menu"
            role="menu"
            style={{ top: blockMenu.top }}
          >
            <div className="editor-block-menu-label">{tx("Format ändern", "Change format")}</div>
            <div className="editor-block-format-row">
              {(
                [
                  { fmt: "paragraph", title: tx("Normaler Text", "Normal text"), icon: <Pilcrow size={13} /> },
                  { fmt: "h1", title: tx("Überschrift 1", "Heading 1"), icon: <Heading1 size={13} /> },
                  { fmt: "h2", title: tx("Überschrift 2", "Heading 2"), icon: <Heading2 size={13} /> },
                  { fmt: "h3", title: tx("Überschrift 3", "Heading 3"), icon: <Heading3 size={13} /> },
                  { fmt: "taskList", title: "Checkbox", icon: <CheckSquare size={13} /> },
                  { fmt: "bulletList", title: tx("Liste", "List"), icon: <List size={13} /> },
                  { fmt: "blockquote", title: tx("Zitat", "Quote"), icon: <Quote size={13} /> },
                ] as const
              ).map(({ fmt, title, icon }) => (
                <button
                  key={fmt}
                  type="button"
                  className="editor-block-fmt-btn"
                  title={title}
                  aria-label={title}
                  onClick={() => {
                    focusFlatUnit(editor, blockMenu.idx);
                    applyBlockFormat(editor, fmt);
                    setBlockMenu(null);
                    requestAnimationFrame(() => syncHandleToSelection(editor));
                  }}
                >
                  {icon}
                </button>
              ))}
            </div>
            <div className="editor-block-menu-sep" />
            <button
              type="button"
              role="menuitem"
              className="editor-block-menu-item"
              title={tx(
                "Gesamten Text dieses Blocks markieren (z. B. um ihn direkt fett/kursiv zu formatieren)",
                "Select all text in this block (e.g. to apply bold/italic immediately)",
              )}
              onClick={() => {
                const idx = blockMenu.idx;
                setBlockMenu(null);
                selectFlatUnit(editor, idx);
              }}
            >
              <TextSelect size={14} />
              <span>{tx("Block markieren", "Select block")}</span>
            </button>
            <button
              type="button"
              role="menuitem"
              className="editor-block-menu-item"
              title={tx(
                "Mehrfachauswahl starten, um mehrere Blöcke zusammen zu formatieren, verschieben oder zu löschen",
                "Start multi-block selection to format, move, or delete multiple blocks together",
              )}
              onClick={() => {
                const idx = blockMenu.idx;
                enterMultiSelectMode(idx);
              }}
            >
              <ListChecks size={14} />
              <span>{tx("Mehrere Blöcke auswählen", "Select multiple blocks")}</span>
            </button>
            <button
              type="button"
              role="menuitem"
              className="editor-block-menu-item"
              title={tx("Block kopieren (Umschalt+Klick: ausschneiden)", "Copy block (Shift+click: cut)")}
              onClick={async (e) => {
                const idx = blockMenu.idx;
                const shouldCut = e.shiftKey;
                const ok = await copyFlatUnitText(editor, idx);
                setBlockMenu(null);
                if (ok) {
                  if (shouldCut) {
                    deleteFlatUnit(editor, idx);
                    editor.commands.focus();
                    requestAnimationFrame(() => syncHandleToSelection(editor));
                    triggerCopyFeedback(tx("Ausgeschnitten ✓", "Cut ✓"));
                  } else {
                    triggerCopyFeedback(tx("Kopiert ✓", "Copied ✓"));
                  }
                }
              }}
            >
              <ClipboardCopy size={14} />
              <span>{tx("Block kopieren", "Copy block")}</span>
              {shortcutMap.blockCopy && (
                <span className="kbd">{formatShortcutDisplay(shortcutMap.blockCopy, locale)}</span>
              )}
            </button>
            <button
              type="button"
              role="menuitem"
              className="editor-block-menu-item"
              title={tx("Block in Zwischenablage kopieren und aus der Notiz entfernen", "Copy block to clipboard and remove from note")}
              onClick={async () => {
                const idx = blockMenu.idx;
                const ok = await copyFlatUnitText(editor, idx);
                setBlockMenu(null);
                if (ok) {
                  deleteFlatUnit(editor, idx);
                  editor.commands.focus();
                  requestAnimationFrame(() => syncHandleToSelection(editor));
                  triggerCopyFeedback(tx("Ausgeschnitten ✓", "Cut ✓"));
                }
              }}
            >
              <Scissors size={14} />
              <span>{tx("Block ausschneiden", "Cut block")}</span>
              {shortcutMap.blockCut && (
                <span className="kbd">{formatShortcutDisplay(shortcutMap.blockCut, locale)}</span>
              )}
            </button>
            <button
              type="button"
              role="menuitem"
              className="editor-block-menu-item"
              title={tx("Kopierten Block (oder Zwischenablage) direkt darunter einfügen", "Paste copied block (or clipboard) directly below")}
              onClick={async () => {
                const idx = blockMenu.idx;
                setBlockMenu(null);
                const ok = await pasteBlocksAfterUnit(editor, idx);
                if (ok) {
                  requestAnimationFrame(() => syncHandleToSelection(editor));
                  triggerCopyFeedback(tx("Eingefügt ✓", "Pasted ✓"));
                } else {
                  triggerCopyFeedback(tx("Zwischenablage leer", "Clipboard empty"));
                }
              }}
            >
              <ClipboardPaste size={14} />
              <span>{tx("Block einfügen", "Paste block")}</span>
            </button>
            <button
              type="button"
              role="menuitem"
              className="editor-block-menu-item"
              title={tx("Neuen leeren Block darunter anlegen & /-Menü öffnen", "Insert new block below & open / menu")}
              onClick={() => {
                const idx = blockMenu.idx;
                setBlockMenu(null);
                insertParagraphAfterUnit(editor, idx, "/");
              }}
            >
              <Plus size={14} />
              <span>{tx("Neuer Block darunter", "Insert block below")}</span>
              <span className="kbd">/</span>
            </button>
            <button
              type="button"
              role="menuitem"
              className="editor-block-menu-item"
              disabled={blockMenu.idx <= 0}
              onClick={() => {
                moveFlatUnit(editor, blockMenu.idx, blockMenu.idx - 1);
                setBlockMenu(null);
                editor.commands.focus();
                requestAnimationFrame(() => syncHandleToSelection(editor));
              }}
            >
              <ArrowUp size={14} />
              <span>{tx("Nach oben", "Move up")}</span>
              {shortcutMap.blockMoveUp && (
                <span className="kbd">{formatShortcutDisplay(shortcutMap.blockMoveUp, locale)}</span>
              )}
            </button>
            <button
              type="button"
              role="menuitem"
              className="editor-block-menu-item"
              disabled={blockMenu.idx >= blockMenu.totalUnits - 1}
              onClick={() => {
                moveFlatUnit(editor, blockMenu.idx, blockMenu.idx + 2);
                setBlockMenu(null);
                editor.commands.focus();
                requestAnimationFrame(() => syncHandleToSelection(editor));
              }}
            >
              <ArrowDown size={14} />
              <span>{tx("Nach unten", "Move down")}</span>
              {shortcutMap.blockMoveDown && (
                <span className="kbd">{formatShortcutDisplay(shortcutMap.blockMoveDown, locale)}</span>
              )}
            </button>
            {onMoveBlocksToJournalDay && (
              <>
                <div className="editor-block-menu-sep" />
                {isContextPastDay && (
                  <button
                    type="button"
                    role="menuitem"
                    className="editor-block-menu-item"
                    disabled={movingBlocksBusy}
                    onClick={() => {
                      const idx = blockMenu.idx;
                      void moveUnitsToJournalDay([idx], todayDayKey);
                    }}
                    title={tx(
                      `Block ins heutige Journal (${formatDayShort(todayDayKey, locale)}) verschieben`,
                      `Move block to today's journal (${formatDayShort(todayDayKey, locale)})`,
                    )}
                  >
                    <Calendar size={14} />
                    <span>{tx("Auf heute verschieben", "Move to today")}</span>
                    <span className="editor-block-menu-hint">
                      {formatDayShort(todayDayKey, locale)}
                    </span>
                  </button>
                )}
                <button
                  type="button"
                  role="menuitem"
                  className="editor-block-menu-item"
                  disabled={movingBlocksBusy}
                  onClick={() => {
                    const idx = blockMenu.idx;
                    void moveUnitsToJournalDay([idx], quickMoveDayKey);
                  }}
                  title={tx(
                    `Block ins Tages-Journal ${formatDayShort(quickMoveDayKey, locale)} verschieben`,
                    `Move block to daily journal ${formatDayShort(quickMoveDayKey, locale)}`,
                  )}
                >
                  <CalendarClock size={14} />
                  <span>{quickMoveLabel}</span>
                  {shortcutMap.blockMoveToTomorrow ? (
                    <span className="kbd">
                      {formatShortcutDisplay(shortcutMap.blockMoveToTomorrow, locale)}
                    </span>
                  ) : (
                    <span className="editor-block-menu-hint">
                      {formatDayShort(quickMoveDayKey, locale)}
                    </span>
                  )}
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="editor-block-menu-item"
                  disabled={movingBlocksBusy}
                  onClick={() => openMoveDateDialog([blockMenu.idx], false)}
                  title={tx(
                    "Block in das Tages-Journal eines beliebigen Datums verschieben",
                    "Move block to any daily journal date",
                  )}
                >
                  <CalendarDays size={14} />
                  <span>{tx("Verschieben zu…", "Move to date…")}</span>
                  {shortcutMap.blockMoveToDate && (
                    <span className="kbd">
                      {formatShortcutDisplay(shortcutMap.blockMoveToDate, locale)}
                    </span>
                  )}
                </button>
              </>
            )}
            <div className="editor-block-menu-sep" />
            <button
              type="button"
              role="menuitem"
              className="editor-block-menu-item"
              onClick={() => {
                duplicateFlatUnit(editor, blockMenu.idx);
                setBlockMenu(null);
                editor.commands.focus();
                requestAnimationFrame(() => syncHandleToSelection(editor));
              }}
            >
              <Copy size={14} />
              <span>{tx("Duplizieren", "Duplicate")}</span>
              {shortcutMap.blockDuplicate && (
                <span className="kbd">{formatShortcutDisplay(shortcutMap.blockDuplicate, locale)}</span>
              )}
            </button>
            <button
              type="button"
              role="menuitem"
              className="editor-block-menu-item editor-block-menu-danger"
              onClick={() => {
                deleteFlatUnit(editor, blockMenu.idx);
                setBlockMenu(null);
                editor.commands.focus();
                requestAnimationFrame(() => syncHandleToSelection(editor));
              }}
            >
              <Trash2 size={14} />
              <span>{tx("Löschen", "Delete")}</span>
              {shortcutMap.blockDelete && (
                <span className="kbd">{formatShortcutDisplay(shortcutMap.blockDelete, locale)}</span>
              )}
            </button>
          </div>
        )}

        <EditorContent editor={editor} />
        <div
          ref={editorEndRef}
          className="editor-bottom-spacer"
          title={tx("Klicken zum Weiterschreiben am Ende", "Click to continue writing at the end")}
          onClick={() => focusWritableEnd(editor, false)}
        />
      </div>

      {/* Anytype-Style Floating Slash / @-Mention Popover */}
      {trigger && (
        <div
          ref={popoverRef}
          className="editor-popover"
          role="listbox"
          aria-label={
            trigger.kind === "slash"
              ? tx("Befehle", "Commands")
              : trigger.kind === "property"
                ? tx("Eigenschaft erfassen", "Insert property input")
                : tx("Objekt verlinken", "Link object")
          }
          style={{ top: trigger.coords.top, left: trigger.coords.left }}
        >
          <div className="editor-popover-head">
            {trigger.kind === "slash"
              ? `${tx("Block einfügen", "Insert block")}${trigger.query ? ` · /${trigger.query}` : ""}`
              : trigger.kind === "property"
                ? propertyTriggerTarget
                  ? `${tx("Eigenschaft für", "Property for")} ${propertyTriggerTarget.icon} ${propertyTriggerTarget.title}${trigger.query ? ` · #${trigger.query}` : ""}`
                  : `${tx("Eigenschaft erfassen", "Property input")}${trigger.query ? ` · #${trigger.query}` : ""}`
                : `${tx("Objekt verlinken", "Link object")}${trigger.query ? ` · @${trigger.query}` : ""}`}
          </div>

          {trigger.kind === "property" ? (
            filteredProperties.length === 0 ? (
              <div className="editor-popover-empty">
                {tx(
                  `Keine passende Eigenschaft für „#${trigger.query}“`,
                  `No matching property for "#${trigger.query}"`,
                )}
              </div>
            ) : (
              filteredProperties.map((pred, idx) => {
                const targetTypeIds = new Set(
                  (propertyTriggerTarget?.types ?? []).map((t) => t.id),
                );
                const pTypes =
                  pred.defaultForTypeIds && pred.defaultForTypeIds.length > 0
                    ? pred.defaultForTypeIds
                    : pred.defaultForTypeId
                      ? [pred.defaultForTypeId]
                      : [];
                const isForTarget = pTypes.some((id) => targetTypeIds.has(id));
                return (
                  <button
                    key={pred.id}
                    type="button"
                    className="editor-popover-item"
                    data-selected={idx === selectedIdx}
                    onMouseEnter={() => setSelectedIdx(idx)}
                    onMouseDown={(e) => {
                      e.preventDefault();
                    }}
                    onClick={() => insertFactInput(pred)}
                  >
                    <span className="editor-popover-emoji">{pred.icon}</span>
                    <span className="editor-popover-text">
                      <strong>
                        {pred.title}
                        {pred.unit ? ` (${pred.unit})` : ""}
                      </strong>
                      <small>
                        {isForTarget && propertyTriggerTarget
                          ? tx(
                              `Eigenschaft von ${propertyTriggerTarget.title} · Direkt-Eingabefeld`,
                              `Property of ${propertyTriggerTarget.title} · Inline input`,
                            )
                          : tx("Direkt-Eingabefeld einfügen", "Insert inline measurement input")}
                      </small>
                    </span>
                  </button>
                );
              })
            )
          ) : trigger.kind === "slash" ? (
            filteredSlash.length === 0 ? (
              <div className="editor-popover-empty">
                {tx(
                  `Kein passender Befehl für „/${trigger.query}“`,
                  `No matching command for "/${trigger.query}"`,
                )}
              </div>
            ) : (
              filteredSlash.map((cmd, idx) => (
                <button
                  key={cmd.id}
                  type="button"
                  className="editor-popover-item"
                  data-selected={idx === selectedIdx}
                  onMouseEnter={() => setSelectedIdx(idx)}
                  onMouseDown={(e) => {
                    e.preventDefault();
                  }}
                  onClick={() => {
                    executeSlash(cmd);
                  }}
                >
                  <span className="editor-popover-icon">{cmd.icon}</span>
                  <span className="editor-popover-text">
                    <strong>{cmd.label}</strong>
                    <small>{cmd.description}</small>
                  </span>
                </button>
              ))
            )
          ) : (
            <>
              {filteredMentions.map((ent, idx) => (
                <button
                  key={ent.id}
                  type="button"
                  className="editor-popover-item"
                  data-selected={idx === selectedIdx}
                  onMouseEnter={() => setSelectedIdx(idx)}
                  onMouseDown={(e) => {
                    e.preventDefault();
                  }}
                  onClick={() => {
                    insertMention(ent);
                  }}
                >
                  <span className="editor-popover-emoji">{ent.icon}</span>
                  <span className="editor-popover-text">
                    <strong>{ent.title}</strong>
                    {ent.types.length > 0 && (
                      <small>{ent.types.map((t) => `${t.icon} ${t.title}`).join(" · ")}</small>
                    )}
                  </span>
                </button>
              ))}
              {canQuickCreate && (
                <button
                  type="button"
                  className="editor-popover-item"
                  data-selected={selectedIdx === filteredMentions.length}
                  onMouseEnter={() => setSelectedIdx(filteredMentions.length)}
                  onMouseDown={(e) => {
                    e.preventDefault();
                  }}
                  onClick={() => {
                    handleQuickCreateAndMention();
                  }}
                >
                  <span className="editor-popover-icon">
                    <Plus size={15} />
                  </span>
                  <span className="editor-popover-text">
                    <strong>
                      {trigger.query.trim()
                        ? tx(
                            `„${trigger.query.trim()}“ neu anlegen & verlinken…`,
                            `Create & link "${trigger.query.trim()}"…`,
                          )
                        : tx(
                            "Neues Objekt anlegen & verlinken…",
                            "Create & link new object…",
                          )}
                    </strong>
                    <small>
                      {tx(
                        "Typ, Icon & Eigenschaften wählen",
                        "Choose type, icon & properties",
                      )}
                    </small>
                  </span>
                </button>
              )}
              {filteredMentions.length === 0 && !canQuickCreate && (
                <div className="editor-popover-empty">
                  {tx("Keine weiteren Objekte gefunden", "No more objects found")}
                </div>
              )}
            </>
          )}
        </div>
      )}

      {/* Inline Image Lightbox */}
      <ModalDialog
        open={Boolean(lightbox)}
        onClose={() => {
          setLightbox(null);
          setLightboxOcrError(null);
        }}
        title={lightbox ? lightbox.caption || lightbox.filename : ""}
      >
        {lightbox && (() => {
          const lbText = (
            ocrTextOverrides[lightbox.attachmentId] ??
            attachments.find((a) => a.id === lightbox.attachmentId)?.extractedText ??
            ""
          ).trim();
          const runLightboxOcr = async (forceAi: boolean) => {
            if (!lightbox.attachmentId || lightboxOcrBusy) return;
            setLightboxOcrError(null);
            setLightboxOcrBusy(true);
            try {
              const res = await api.ocrAttachment(lightbox.attachmentId, forceAi);
              setOcrTextOverrides((prev) => ({ ...prev, [lightbox.attachmentId]: res.text.trim() }));
              void onAttachmentOcrUpdatedRef.current?.();
            } catch (err) {
              setLightboxOcrError(err instanceof Error ? err.message : String(err));
            } finally {
              setLightboxOcrBusy(false);
            }
          };
          const insertFromLightbox = () => {
            if (!lbText || !editor || editor.isDestroyed) return;
            const blocks = lbText
              .split(/\n{2,}/)
              .map((para) => para.trim())
              .filter(Boolean)
              .map((para) => {
                const lines = para.split("\n");
                const content: Record<string, unknown>[] = [];
                lines.forEach((line, idx) => {
                  if (idx > 0) content.push({ type: "hardBreak" });
                  if (line) content.push({ type: "text", text: line });
                });
                return { type: "paragraph", content };
              });
            if (blocks.length === 0) return;
            let insertPos: number | null = null;
            editor.state.doc.descendants((node, pos) => {
              if (
                insertPos === null &&
                node.type.name === "seshatImage" &&
                String(node.attrs.attachmentId ?? "") === lightbox.attachmentId
              ) {
                insertPos = pos + node.nodeSize;
                return false;
              }
              return true;
            });
            setLightbox(null);
            if (insertPos !== null) {
              editor.chain().focus().insertContentAt(insertPos, blocks).run();
            } else {
              editor.chain().focus("end").insertContent(blocks).run();
            }
          };

          return (
            <div className="dialog-body">
              <img src={lightbox.src} alt={lightbox.caption || lightbox.filename} className="lightbox-img" />
              {lightbox.caption && <div className="timeline-note">{lightbox.caption}</div>}

              {lightboxOcrError && (
                <div className="sync-banner" data-kind="err">
                  <span>{lightboxOcrError}</span>
                </div>
              )}

              {lbText && (
                <div className="attachment-ocr-box">
                  <div className="attachment-ocr-head">
                    <span>
                      <ScanText size={13} /> {tx("Erkannter Text", "Recognized text")}
                    </span>
                    <div style={{ display: "flex", gap: "0.35rem", flexWrap: "wrap" }}>
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={async () => {
                          try {
                            await navigator.clipboard.writeText(lbText);
                            setLightboxCopied(true);
                            window.setTimeout(() => setLightboxCopied(false), 1800);
                          } catch {
                            // ignore
                          }
                        }}
                      >
                        {lightboxCopied ? <Check size={13} /> : <Copy size={13} />}
                        {lightboxCopied ? tx("Kopiert", "Copied") : tx("Kopieren", "Copy")}
                      </button>
                      <button type="button" className="btn btn-sm" onClick={insertFromLightbox}>
                        <CornerDownLeft size={13} />
                        {tx("Unter Bild einfügen", "Insert below image")}
                      </button>
                    </div>
                  </div>
                  <pre className="lightbox-pre">{lbText}</pre>
                </div>
              )}

              {lightbox.attachmentId && (
                <div style={{ display: "flex", justifyContent: "flex-end", gap: "0.4rem", flexWrap: "wrap" }}>
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={lightboxOcrBusy}
                    onClick={() => void runLightboxOcr(false)}
                  >
                    {lightboxOcrBusy ? <Loader2 size={14} className="spin" /> : <ScanText size={14} />}
                    {lightboxOcrBusy
                      ? tx("Erkenne Text…", "Recognizing text…")
                      : tx("Text erkennen (Lokal)", "Recognize text (Local)")}
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={lightboxOcrBusy}
                    onClick={() => void runLightboxOcr(true)}
                  >
                    <Sparkles size={14} className={lightboxOcrBusy ? "spin" : undefined} />
                    {tx("Mit KI-OCR verfeinern", "Refine with AI-OCR")}
                  </button>
                </div>
              )}
            </div>
          );
        })()}
      </ModalDialog>

      {/* Date & Time Insert Format Configuration Dialog */}
      <ModalDialog
        open={formatModalOpen}
        onClose={() => setFormatModalOpen(false)}
        title={tx("Datum- & Uhrzeit-Format", "Date & Time Format")}
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const next: DateTimeInsertPrefs = {
              datePattern: datePatternDraft.trim() || DEFAULT_DATETIME_PREFS.datePattern,
              timePattern: timePatternDraft.trim() || DEFAULT_DATETIME_PREFS.timePattern,
            };
            setDateTimePrefs(next);
            saveDateTimePrefs(next);
            setFormatModalOpen(false);
          }}
        >
          <div className="dialog-body">
            <div className="field">
              <label htmlFor="dt-date-pattern">{tx("Datumsformat", "Date format")}</label>
              <input
                id="dt-date-pattern"
                className="input"
                value={datePatternDraft}
                onChange={(e) => setDatePatternDraft(e.target.value)}
                placeholder={DEFAULT_DATETIME_PREFS.datePattern}
              />
              <div className="format-preview-line">
                {tx("Vorschau", "Preview")}:{" "}
                <strong>
                  {formatDateTimePattern(
                    new Date(),
                    datePatternDraft.trim() || DEFAULT_DATETIME_PREFS.datePattern,
                    locale,
                  )}
                </strong>
              </div>
              <div className="type-pills">
                {getDatePresets(locale).map((p) => (
                  <button
                    key={p.pattern}
                    type="button"
                    className={
                      datePatternDraft === p.pattern ? "pill pill-active" : "pill pill-toggle"
                    }
                    onClick={() => setDatePatternDraft(p.pattern)}
                  >
                    {p.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="field">
              <label htmlFor="dt-time-pattern">{tx("Uhrzeitformat", "Time format")}</label>
              <input
                id="dt-time-pattern"
                className="input"
                value={timePatternDraft}
                onChange={(e) => setTimePatternDraft(e.target.value)}
                placeholder={DEFAULT_DATETIME_PREFS.timePattern}
              />
              <div className="format-preview-line">
                {tx("Vorschau", "Preview")}:{" "}
                <strong>
                  {formatDateTimePattern(
                    new Date(),
                    timePatternDraft.trim() || DEFAULT_DATETIME_PREFS.timePattern,
                    locale,
                  )}
                </strong>
              </div>
              <div className="type-pills">
                {getTimePresets(locale).map((p) => (
                  <button
                    key={p.pattern}
                    type="button"
                    className={
                      timePatternDraft === p.pattern ? "pill pill-active" : "pill pill-toggle"
                    }
                    onClick={() => setTimePatternDraft(p.pattern)}
                  >
                    {p.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="format-tokens-hint">
              {tx("Platzhalter", "Tokens")}: <code>dddd</code>, <code>ddd</code>,{" "}
              <code>DD</code>, <code>MM</code>, <code>MMMM</code>, <code>YYYY</code>,{" "}
              <code>HH</code>, <code>mm</code>, <code>ss</code>.{" "}
              {tx("Fester Text in [eckigen Klammern].", "Literal text in [square brackets].")}
            </div>
          </div>
          <div className="dialog-footer">
            <button
              type="button"
              className="btn"
              onClick={() => {
                setDatePatternDraft(DEFAULT_DATETIME_PREFS.datePattern);
                setTimePatternDraft(DEFAULT_DATETIME_PREFS.timePattern);
              }}
            >
              {tx("Standard", "Default")}
            </button>
            <button type="button" className="btn" onClick={() => setFormatModalOpen(false)}>
              {tx("Abbrechen", "Cancel")}
            </button>
            <button type="submit" className="btn btn-primary">
              {tx("Speichern", "Save")}
            </button>
          </div>
        </form>
      </ModalDialog>

      {/* Hyperlink Editor, Converter & Options Dialog */}
      <ModalDialog
        open={linkDialogOpen}
        onClose={() => setLinkDialogOpen(false)}
        title={tx("Hyperlink & URL-Optionen", "Hyperlink & URL Options")}
      >
        <form onSubmit={applyLinkDialog}>
          <div className="dialog-body">
            <div className="field">
              <label htmlFor="editor-link-url">{tx("URL / Zieladresse", "URL / Target address")}</label>
              <input
                id="editor-link-url"
                className="input"
                value={linkUrlDraft}
                onChange={(e) => setLinkUrlDraft(e.target.value)}
                placeholder="https://example.com or mailto:name@example.com"
                autoFocus
              />
            </div>

            <div className="field">
              <label htmlFor="editor-link-text">{tx("Anzeigetext (optional)", "Display text (optional)")}</label>
              <input
                id="editor-link-text"
                className="input"
                value={linkTextDraft}
                onChange={(e) => setLinkTextDraft(e.target.value)}
                placeholder={tx("Leer lassen, um die URL anzuzeigen", "Leave empty to show the URL")}
              />
            </div>

            <div style={{ display: "flex", gap: "0.45rem", flexWrap: "wrap" }}>
              <button
                type="submit"
                className="btn btn-primary btn-sm"
                disabled={!normalizeSafeHref(linkUrlDraft)}
              >
                <Link2 size={14} />
                {activeLink ? tx("Link aktualisieren", "Update link") : tx("Link einfügen", "Insert link")}
              </button>
              {activeLink && (
                <>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => {
                      api.openExternalUrl(activeLink.href).catch(() => {});
                    }}
                  >
                    <ExternalLink size={14} />
                    {tx("Öffnen", "Open")}
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm btn-danger"
                    onClick={() => {
                      removeActiveLink(linkDialogRange);
                      setLinkDialogOpen(false);
                    }}
                  >
                    <Unlink2 size={14} />
                    {tx("Link entfernen", "Remove link")}
                  </button>
                </>
              )}
            </div>

            <hr className="menubar-sep" style={{ margin: "0.25rem 0" }} />

            <div className="field" style={{ gap: "0.5rem" }}>
              <label>{tx("URLs in dieser Notiz umwandeln", "Convert URLs in this note")}</label>
              <div style={{ display: "flex", alignItems: "center", gap: "0.5rem", flexWrap: "wrap" }}>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={handleConvertPlainUrls}
                >
                  <Wand2 size={14} />
                  {tx("Alle URLs in Links umwandeln", "Convert all plain URLs to links")}
                </button>
                {linkConvertFeedback && (
                  <span style={{ fontSize: "0.8rem", color: "var(--accent)" }}>
                    {linkConvertFeedback}
                  </span>
                )}
              </div>
            </div>

            <div className="link-options-group">
              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={linksClickable}
                  onChange={toggleLinksClickable}
                />
                <span>
                  <strong>{tx("Hyperlinks per Klick direkt öffnen", "Open hyperlinks directly on click")}</strong>
                  <small style={{ display: "block", color: "var(--text-muted)" }}>
                    {tx(
                      "Wenn deaktiviert, kannst du Links normal im Text bearbeiten; Strg+Klick oder die Link-Leiste öffnet sie weiterhin.",
                      "When disabled, clicking edits the link text; Ctrl+Click or the link bar still opens it.",
                    )}
                  </small>
                </span>
              </label>

              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={autoLinkPaste}
                  onChange={toggleAutoLinkPaste}
                />
                <span>
                  <strong>{tx("Eingefügte URLs automatisch in Links umwandeln", "Auto-link pasted URLs")}</strong>
                  <small style={{ display: "block", color: "var(--text-muted)" }}>
                    {tx(
                      "Beim Einfügen (Strg+V) einer Web-Adresse wird diese direkt als klickbarer Link gesetzt.",
                      "Automatically turns pasted web addresses into clickable links.",
                    )}
                  </small>
                </span>
              </label>

              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={autoOcrImages}
                  onChange={toggleAutoOcrImages}
                />
                <span>
                  <strong>{tx("Text in neuen Bildern automatisch erkennen (OCR)", "Auto-recognize text in new images (OCR)")}</strong>
                  <small style={{ display: "block", color: "var(--text-muted)" }}>
                    {tx(
                      "Liest neu eingefügte Fotos & Screenshots still im Hintergrund lokal per Tesseract aus, damit sie sofort in der Volltextsuche gefunden werden.",
                      "Silently runs local Tesseract OCR on newly inserted photos & screenshots in the background so they are immediately searchable.",
                    )}
                  </small>
                </span>
              </label>
            </div>
          </div>

          <div className="dialog-footer">
            <button type="button" className="btn" onClick={() => setLinkDialogOpen(false)}>
              {tx("Schließen", "Close")}
            </button>
          </div>
        </form>
      </ModalDialog>

      {/* Move Block(s) to Another Journal Day Dialog */}
      <ModalDialog
        open={Boolean(moveDateDialog)}
        onClose={() => {
          if (!movingBlocksBusy) {
            setMoveDateDialog(null);
            setMoveDateError(null);
          }
        }}
        title={
          moveDateDialog && moveDateDialog.unitIndices.length > 1
            ? tx(
                `${moveDateDialog.unitIndices.length} Blöcke in Journal verschieben`,
                `Move ${moveDateDialog.unitIndices.length} blocks to journal`,
              )
            : tx("Block in Journal-Tag verschieben", "Move block to journal day")
        }
      >
        {moveDateDialog && (() => {
          const basePresets: Array<{ label: string; dayKey: string }> = [
            { label: tx("Heute", "Today"), dayKey: todayDayKey },
            { label: tx("Morgen", "Tomorrow"), dayKey: tomorrowDayKey },
            ...(contextDayKey && ISO_DAY_RE.test(contextDayKey)
              ? [
                  {
                    label: tx("Nächster Tag", "Next day"),
                    dayKey: shiftIsoDay(contextDayKey, 1),
                  },
                ]
              : []),
            { label: tx("Übermorgen", "In 2 days"), dayKey: shiftIsoDay(todayDayKey, 2) },
            { label: tx("Nächster Montag", "Next Monday"), dayKey: nextMondayIsoDay(todayDayKey) },
            { label: tx("+1 Woche", "+1 week"), dayKey: shiftIsoDay(todayDayKey, 7) },
          ];
          const seenDays = new Set<string>(contextDayKey ? [contextDayKey] : []);
          const quickPresets = basePresets.filter((p) => {
            if (seenDays.has(p.dayKey)) return false;
            seenDays.add(p.dayKey);
            return true;
          });
          const isSameAsCurrent = Boolean(contextDayKey && moveDateDraft === contextDayKey);
          const isValidDate = ISO_DAY_RE.test(moveDateDraft);

          return (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (!isValidDate || isSameAsCurrent || movingBlocksBusy) return;
                void moveUnitsToJournalDay(moveDateDialog.unitIndices, moveDateDraft, {
                  fromMultiSelect: moveDateDialog.fromMultiSelect,
                  closeDialog: true,
                });
              }}
            >
              <div className="dialog-body">
                {moveDateDialog.preview && (
                  <div className="move-date-preview" title={moveDateDialog.preview}>
                    {moveDateDialog.preview}
                  </div>
                )}

                <div className="field">
                  <label>{tx("Schnellauswahl (sofort verschieben)", "Quick move (instant)")}</label>
                  <div className="move-date-presets">
                    {quickPresets.map((preset) => (
                      <button
                        key={preset.dayKey}
                        type="button"
                        className="btn btn-sm"
                        disabled={movingBlocksBusy}
                        onClick={() => {
                          void moveUnitsToJournalDay(moveDateDialog.unitIndices, preset.dayKey, {
                            fromMultiSelect: moveDateDialog.fromMultiSelect,
                            closeDialog: true,
                          });
                        }}
                      >
                        <span>{preset.label}</span>
                        <span className="move-date-preset-sub">
                          {formatDayShort(preset.dayKey, locale)}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>

                <div className="field">
                  <label htmlFor="move-block-target-date">
                    {tx("Oder Zieldatum wählen", "Or pick a target date")}
                  </label>
                  <input
                    id="move-block-target-date"
                    type="date"
                    className="input"
                    value={moveDateDraft}
                    disabled={movingBlocksBusy}
                    data-autofocus
                    onChange={(e) => {
                      setMoveDateDraft(e.target.value);
                      setMoveDateError(null);
                    }}
                  />
                  {isValidDate && (
                    <div className="format-preview-line">
                      {tx("Ziel-Journal", "Target journal")}:{" "}
                      <strong>{formatDayLong(moveDateDraft, locale)}</strong>
                      {isSameAsCurrent && (
                        <span className="move-date-same-warn">
                          {" · "}
                          {tx("aktueller Tag", "current day")}
                        </span>
                      )}
                    </div>
                  )}
                </div>

                {moveDateError && (
                  <div className="sync-banner" data-kind="err">
                    <span>{moveDateError}</span>
                  </div>
                )}
              </div>

              <div className="dialog-footer">
                <button
                  type="button"
                  className="btn"
                  disabled={movingBlocksBusy}
                  onClick={() => {
                    setMoveDateDialog(null);
                    setMoveDateError(null);
                  }}
                >
                  {tx("Abbrechen", "Cancel")}
                </button>
                <button
                  type="submit"
                  className="btn btn-primary"
                  disabled={!isValidDate || isSameAsCurrent || movingBlocksBusy}
                >
                  {movingBlocksBusy ? (
                    <Loader2 size={14} className="spin" />
                  ) : (
                    <CalendarClock size={14} />
                  )}
                  <span>
                    {movingBlocksBusy
                      ? tx("Verschiebe…", "Moving…")
                      : tx("Verschieben", "Move")}
                  </span>
                </button>
              </div>
            </form>
          );
        })()}
      </ModalDialog>
    </div>
  );
}
