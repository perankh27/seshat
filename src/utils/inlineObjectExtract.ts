import type { Editor } from "@tiptap/react";
import { api } from "../api";
import type {
  Entity,
  EntityListItem,
  EntityRefBadge,
  PredicateDef,
  ValueType,
} from "../types";
import { resolveWorkspaceModel } from "./workspaceModel";

export interface ParsedInlineObjectSpec {
  typeBadge: EntityRefBadge;
  title: string;
  rawHeading: string;
  direction?: "an" | "von";
  time?: string;
  contactEntity: EntityListItem | null;
  extraPairs: { key: string; value: string }[];
  dayKey: string | null;
}

export interface H2H3ExtractCandidate {
  typeBadge: EntityRefBadge;
  h3Text: string;
  rangeFrom: number;
  rangeTo: number;
  bodyBlocks: Record<string, unknown>[];
}

const ISO_DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME_RE = /\b([01]?\d|2[0-3]):([0-5]\d)\b/;
const KV_RE = /\b([A-Za-zÄÖÜäöüß_][A-Za-zÄÖÜäöüß0-9_-]{1,24})=([^\s,;]+|"[^"]+")/g;

export function extractDayKeyFromTitle(title?: string | null): string | null {
  if (!title) return null;
  const trimmed = title.trim();
  return ISO_DAY_RE.test(trimmed) ? trimmed : null;
}

function isCommunicationType(typeBadge: EntityRefBadge, commTypeId?: string): boolean {
  if (commTypeId && typeBadge.id === commTypeId) return true;
  const low = typeBadge.title.trim().toLowerCase();
  return low === "kommunikation" || low === "communication" || low === "nachricht";
}

function isContactEntity(entity: EntityListItem, contactTypeIds: string[]): boolean {
  if (contactTypeIds.length > 0) {
    return entity.types.some((t) => contactTypeIds.includes(t.id));
  }
  return entity.types.some((t) => {
    const tl = t.title.trim().toLowerCase();
    return (
      tl === "person" ||
      tl === "kontakt" ||
      tl === "contact" ||
      tl === "firma" ||
      tl === "unternehmen" ||
      tl === "company" ||
      tl === "arzt" ||
      tl === "tierarzt" ||
      tl === "verkäufer" ||
      tl === "verkaeufer"
    );
  });
}

function findBestContactMatch(
  rawName: string,
  allEntities: EntityListItem[],
  contactTypeIds: string[],
): EntityListItem | null {
  const clean = rawName.trim().replace(/^@+/, "").trim();
  if (!clean) return null;
  const low = clean.toLowerCase();

  // Strictly match ONLY entities carrying one of the configured contact-capable types
  // (e.g. Person, Firma, Arzt) — never fall back to arbitrary unrelated objects!
  const candidates = allEntities.filter(
    (e) => !ISO_DAY_RE.test(e.title.trim()) && isContactEntity(e, contactTypeIds),
  );
  if (candidates.length === 0) return null;

  const exact = candidates.find((e) => e.title.trim().toLowerCase() === low);
  if (exact) return exact;

  const prefixMatches = candidates.filter((e) => e.title.trim().toLowerCase().startsWith(low));
  if (prefixMatches.length > 0) {
    return prefixMatches[0];
  }

  const wordMatches = candidates.filter((e) =>
    e.title
      .trim()
      .toLowerCase()
      .split(/[\s,·/-]+/)
      .some((w) => w === low),
  );
  if (wordMatches.length > 0) {
    return wordMatches[0];
  }

  return null;
}

export function parseInlineObjectSpec(
  rawHeader: string,
  typeBadge: EntityRefBadge,
  opts: { allEntities: EntityListItem[]; allTypes?: EntityRefBadge[]; dayKey?: string | null },
): ParsedInlineObjectSpec {
  const model = resolveWorkspaceModel(opts.allTypes ?? []);
  const dayKey = opts.dayKey && ISO_DAY_RE.test(opts.dayKey) ? opts.dayKey : null;
  let working = rawHeader.trim();

  // 1. Extract optional key=value pairs (e.g. Kanal=WhatsApp Status=Offen)
  const extraPairs: { key: string; value: string }[] = [];
  working = working
    .replace(KV_RE, (_m, k: string, v: string) => {
      extraPairs.push({
        key: k.trim(),
        value: v.replace(/^"|"$/g, "").trim(),
      });
      return " ";
    })
    .replace(/\s+/g, " ")
    .trim();

  // 2. Extract time HH:MM
  let time: string | undefined;
  const timeMatch = TIME_RE.exec(working);
  if (timeMatch) {
    time = `${timeMatch[1].padStart(2, "0")}:${timeMatch[2]}`;
    working = `${working.slice(0, timeMatch.index)} ${working.slice(timeMatch.index + timeMatch[0].length)}`
      .replace(/\s+/g, " ")
      .replace(/^[\s·,-]+|[\s·,-]+$/g, "")
      .trim();
  }

  let direction: "an" | "von" | undefined;
  let contactEntity: EntityListItem | null = null;
  let title = working || rawHeader.trim();

  if (isCommunicationType(typeBadge, model.communicationTypeId)) {
    const dirMatch = /^(an|von)\s+(.+)$/i.exec(working);
    if (dirMatch) {
      direction = dirMatch[1].toLowerCase() as "an" | "von";
      const contactPart = dirMatch[2].trim();
      contactEntity = findBestContactMatch(contactPart, opts.allEntities, model.contactTypeIds);
      const contactLabel = contactEntity ? contactEntity.title : contactPart.replace(/^@+/, "");
      const prefix = dayKey
        ? time
          ? `${dayKey} ${time}`
          : dayKey
        : time ?? "";
      title = prefix ? `${prefix} · ${direction} ${contactLabel}` : `${direction} ${contactLabel}`;
    } else {
      // Check for @Mention even without an/von
      const atMatch = /@([^\s,;]+)/.exec(working);
      if (atMatch) {
        contactEntity = findBestContactMatch(atMatch[1], opts.allEntities, model.contactTypeIds);
      } else if (working) {
        contactEntity = findBestContactMatch(working, opts.allEntities, model.contactTypeIds);
      }
      const prefix = dayKey
        ? time
          ? `${dayKey} ${time}`
          : dayKey
        : time ?? "";
      title = prefix ? `${prefix} · ${working || typeBadge.title}` : working || typeBadge.title;
    }
  } else {
    // Generalized for any type: match @Contact mentions strictly against contact-capable types
    const atMatch = /@([^\s,;]+)/.exec(working);
    if (atMatch) {
      contactEntity = findBestContactMatch(atMatch[1], opts.allEntities, model.contactTypeIds);
    }
    if (!title) {
      title = dayKey ? `${dayKey} · ${typeBadge.title}` : typeBadge.title;
    }
  }

  return {
    typeBadge,
    title,
    rawHeading: rawHeader.trim(),
    direction,
    time,
    contactEntity,
    extraPairs,
    dayKey,
  };
}

/**
 * Parses a quick-bar line like "Kommunikation: an Jutta 23:04" or "Projekt: Photovoltaik Status=Aktiv".
 */
export function parseQuickEmbedLine(
  rawLine: string,
  allTypes: EntityRefBadge[],
  fallbackType: EntityRefBadge | null,
  opts: { allEntities: EntityListItem[]; dayKey?: string | null },
): ParsedInlineObjectSpec | null {
  const trimmed = rawLine.trim();
  if (!trimmed) return null;

  let chosenType = fallbackType;
  let rest = trimmed;

  const colonIdx = trimmed.indexOf(":");
  if (colonIdx > 0 && colonIdx <= 32) {
    const maybeType = trimmed.slice(0, colonIdx).trim().toLowerCase();
    const matched =
      allTypes.find((t) => t.title.trim().toLowerCase() === maybeType) ??
      allTypes.find((t) => t.title.trim().toLowerCase().startsWith(maybeType));
    if (matched) {
      chosenType = matched;
      rest = trimmed.slice(colonIdx + 1).trim();
    }
  }

  if (!chosenType) {
    chosenType =
      allTypes.find((t) => t.title.trim().toLowerCase() === "page") ?? allTypes[0] ?? null;
  }
  if (!chosenType) return null;

  return parseInlineObjectSpec(rest || chosenType.title, chosenType, opts);
}

/**
 * Inspects the TipTap document around the current cursor position to detect
 * the user's H2 (Type name) -> H3 (Object header) -> body paragraphs pattern.
 */
export function detectH2H3ExtractCandidate(
  editor: Editor | null,
  allTypes: EntityRefBadge[],
): H2H3ExtractCandidate | null {
  if (!editor || editor.isDestroyed || allTypes.length === 0) return null;
  const doc = editor.state.doc;
  const cursorPos = editor.state.selection.from;

  const children: { node: typeof doc.firstChild; pos: number; end: number; idx: number }[] = [];
  let idx = 0;
  doc.forEach((child, offset) => {
    children.push({ node: child, pos: offset, end: offset + child.nodeSize, idx });
    idx += 1;
  });
  if (children.length < 2) return null;

  // Find which top-level child contains the cursor
  let curIdx = children.findIndex((c) => cursorPos >= c.pos && cursorPos <= c.end);
  if (curIdx === -1) return null;

  // Walk backward from curIdx to find the enclosing H3 (stopping at H1/H2/hr/seshatEmbed)
  let h3Idx = -1;
  for (let i = curIdx; i >= 0; i--) {
    const n = children[i].node;
    if (!n) continue;
    if (n.type.name === "heading") {
      const lvl = Number(n.attrs.level ?? 2);
      if (lvl === 3) {
        h3Idx = i;
      }
      break;
    }
    if (n.type.name === "horizontalRule" || n.type.name === "seshatEmbed") {
      break;
    }
  }
  if (h3Idx <= 0) return null;

  const h3Node = children[h3Idx].node;
  const h3Text = h3Node?.textContent.trim() ?? "";
  if (!h3Text) return null;

  // Walk backward before h3Idx to find the nearest H2 (or H1) matching a workspace Type
  let matchedType: EntityRefBadge | null = null;
  for (let i = h3Idx - 1; i >= 0; i--) {
    const n = children[i].node;
    if (!n) continue;
    if (n.type.name === "heading") {
      const lvl = Number(n.attrs.level ?? 2);
      if (lvl <= 2) {
        const headingText = n.textContent.trim().toLowerCase();
        matchedType =
          allTypes.find((t) => t.title.trim().toLowerCase() === headingText) ?? null;
        break;
      }
    }
  }
  if (!matchedType) return null;

  // Collect all body blocks after h3Idx until the next heading, horizontalRule, or seshatEmbed
  let endIdx = h3Idx;
  const bodyBlocks: Record<string, unknown>[] = [];
  for (let i = h3Idx + 1; i < children.length; i++) {
    const n = children[i].node;
    if (!n) break;
    if (
      n.type.name === "heading" ||
      n.type.name === "horizontalRule" ||
      n.type.name === "seshatEmbed"
    ) {
      break;
    }
    endIdx = i;
    bodyBlocks.push(n.toJSON() as Record<string, unknown>);
  }

  // Trim trailing empty paragraphs from the extracted body (keep them outside the embed)
  while (bodyBlocks.length > 0) {
    const last = bodyBlocks[bodyBlocks.length - 1];
    if (
      last.type === "paragraph" &&
      (!Array.isArray(last.content) || last.content.length === 0)
    ) {
      bodyBlocks.pop();
      endIdx -= 1;
    } else {
      break;
    }
  }

  return {
    typeBadge: matchedType,
    h3Text,
    rangeFrom: children[h3Idx].pos,
    rangeTo: children[endIdx].end,
    bodyBlocks,
  };
}

function monthNameDe(monthIndex1Based: number): string {
  const names = [
    "Januar",
    "Februar",
    "März",
    "April",
    "Mai",
    "Juni",
    "Juli",
    "August",
    "September",
    "Oktober",
    "November",
    "Dezember",
  ];
  return names[monthIndex1Based - 1] ?? String(monthIndex1Based);
}

async function ensurePredicate(
  allPredicates: PredicateDef[],
  aliases: string[],
  def: {
    title: string;
    icon: string;
    valueType: ValueType;
    typeId: string;
  },
): Promise<PredicateDef> {
  const found = allPredicates.find((p) => {
    const t = p.title.trim().toLowerCase();
    const s = p.slug.trim().toLowerCase();
    return aliases.includes(t) || aliases.includes(s);
  });
  if (found) return found;

  const created = await api.createPredicate({
    title: def.title,
    icon: def.icon,
    valueType: def.valueType,
    temporalMode: "fixed",
    defaultForTypeId: def.typeId,
    defaultForTypeIds: [def.typeId],
  });
  allPredicates.push(created);
  return created;
}

export async function createEmbeddedObjectFromSpec(
  spec: ParsedInlineObjectSpec,
  opts: {
    allPredicates: PredicateDef[];
    bodyBlocks?: Record<string, unknown>[];
  },
): Promise<Entity> {
  const predsCopy = [...opts.allPredicates];
  const docJson: Record<string, unknown> = {
    type: "doc",
    content:
      opts.bodyBlocks && opts.bodyBlocks.length > 0
        ? opts.bodyBlocks
        : [{ type: "paragraph" }],
  };

  const created = await api.createEntity({
    kind: "object",
    title: spec.title,
    icon: spec.typeBadge.icon || "📄",
    typeIds: [spec.typeBadge.id],
    docJson,
  });

  // Compute observed_at from dayKey + time if present
  let observedAt: string | undefined;
  if (spec.dayKey) {
    const timePart = spec.time ? `${spec.time}:00` : "12:00:00";
    const dt = new Date(`${spec.dayKey}T${timePart}`);
    if (!Number.isNaN(dt.getTime())) {
      observedAt = dt.toISOString();
    }
  }

  // 1. Communication-specific structured fields (Richtung, Kontakt, Uhrzeit)
  if (spec.direction) {
    const predDir = await ensurePredicate(predsCopy, ["richtung", "direction"], {
      title: "Richtung",
      icon: "⇄",
      valueType: "text",
      typeId: spec.typeBadge.id,
    });
    await api.recordFact({
      subjectId: created.id,
      predicateId: predDir.id,
      valueText: spec.direction,
      observedAt,
    });
  }

  if (spec.contactEntity) {
    const predContact = await ensurePredicate(
      predsCopy,
      ["kontakt", "contact", "person", "gesprächspartner"],
      {
        title: "Kontakt",
        icon: "👤",
        valueType: "entity_ref",
        typeId: spec.typeBadge.id,
      },
    );
    await api.recordFact({
      subjectId: created.id,
      predicateId: predContact.id,
      valueEntityId: spec.contactEntity.id,
      observedAt,
    });
  }

  if (spec.time) {
    const predTime = await ensurePredicate(predsCopy, ["uhrzeit", "zeit", "time"], {
      title: "Uhrzeit",
      icon: "🕒",
      valueType: "text",
      typeId: spec.typeBadge.id,
    });
    await api.recordFact({
      subjectId: created.id,
      predicateId: predTime.id,
      valueText: spec.time,
      observedAt,
    });
  }

  // 2. Date / Year / Month from hosting daily journal
  if (spec.dayKey) {
    const m = ISO_DAY_RE.exec(spec.dayKey);
    if (m) {
      const yearStr = m[1];
      const monthNum = Number(m[2]);

      const predDate = await ensurePredicate(predsCopy, ["datum", "date"], {
        title: "Datum",
        icon: "📅",
        valueType: "date",
        typeId: spec.typeBadge.id,
      });
      await api.recordFact({
        subjectId: created.id,
        predicateId: predDate.id,
        valueText: spec.dayKey,
        observedAt,
      });

      const predYear = predsCopy.find((p) => {
        const t = p.title.trim().toLowerCase();
        return (t === "jahr" || t === "year") &&
          ((p.defaultForTypeIds ?? []).includes(spec.typeBadge.id) ||
            p.defaultForTypeId === spec.typeBadge.id);
      });
      if (predYear) {
        await api.recordFact({
          subjectId: created.id,
          predicateId: predYear.id,
          valueNumber: predYear.valueType === "number" ? Number(yearStr) : undefined,
          valueText: predYear.valueType === "number" ? undefined : yearStr,
          observedAt,
        });
      }

      const predMonth = predsCopy.find((p) => {
        const t = p.title.trim().toLowerCase();
        return (t === "monat" || t === "month") &&
          ((p.defaultForTypeIds ?? []).includes(spec.typeBadge.id) ||
            p.defaultForTypeId === spec.typeBadge.id);
      });
      if (predMonth) {
        await api.recordFact({
          subjectId: created.id,
          predicateId: predMonth.id,
          valueNumber: predMonth.valueType === "number" ? monthNum : undefined,
          valueText: predMonth.valueType === "number" ? undefined : monthNameDe(monthNum),
          observedAt,
        });
      }
    }
  }

  // 3. Any explicit Key=Value pairs from the header
  for (const pair of spec.extraPairs) {
    const lowKey = pair.key.toLowerCase();
    const existing = predsCopy.find(
      (p) => p.title.trim().toLowerCase() === lowKey || p.slug.trim().toLowerCase() === lowKey,
    );
    const pred =
      existing ??
      (await ensurePredicate(predsCopy, [lowKey], {
        title: pair.key,
        icon: "🏷️",
        valueType: "text",
        typeId: spec.typeBadge.id,
      }));
    if (pred.valueType === "number") {
      const n = Number(pair.value.replace(",", "."));
      if (Number.isFinite(n)) {
        await api.recordFact({
          subjectId: created.id,
          predicateId: pred.id,
          valueNumber: n,
          observedAt,
        });
      }
    } else if (pred.valueType === "boolean") {
      const b = pair.value.toLowerCase() === "true" || pair.value.toLowerCase() === "ja";
      await api.recordFact({
        subjectId: created.id,
        predicateId: pred.id,
        valueBool: b,
        observedAt,
      });
    } else {
      await api.recordFact({
        subjectId: created.id,
        predicateId: pred.id,
        valueText: pair.value,
        observedAt,
      });
    }
  }

  return created;
}
