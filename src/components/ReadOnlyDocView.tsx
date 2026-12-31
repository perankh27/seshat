import { useEffect, useState, type ReactNode } from "react";
import { api } from "../api";
import { useI18n } from "../i18n";
import type { EntityDetail } from "../types";
import { MathFormula } from "./MathFormula";
import { MermaidDiagram } from "./MermaidDiagram";

interface TipTapMark {
  type?: string;
  attrs?: Record<string, unknown>;
}

interface TipTapNode {
  type?: string;
  text?: string;
  attrs?: Record<string, unknown>;
  marks?: TipTapMark[];
  content?: TipTapNode[];
}

const TEMPLATE_HEADINGS = new Set([
  "tagesnotizen",
  "aufgaben",
  "highlights & reflexion",
]);

function collectNodeText(node: TipTapNode, parts: string[]): void {
  if (node.type === "text" && typeof node.text === "string") {
    parts.push(node.text);
    return;
  }
  if (node.type === "seshatMention") {
    const label = typeof node.attrs?.label === "string" ? node.attrs.label : "";
    if (label) parts.push(label);
    return;
  }
  if (node.type === "seshatFactInput") {
    const pTitle = typeof node.attrs?.predicateTitle === "string" ? node.attrs.predicateTitle : "";
    const val = typeof node.attrs?.recordedValue === "string" ? node.attrs.recordedValue : "";
    const unit = typeof node.attrs?.unit === "string" ? node.attrs.unit : "";
    const note = typeof node.attrs?.recordedNote === "string" ? node.attrs.recordedNote : "";
    if (pTitle) {
      const combined = [val ? `${val}${unit ? ` ${unit}` : ""}` : "", note].filter(Boolean).join(" · ");
      parts.push(combined ? `${pTitle}: ${combined}` : pTitle);
    }
    return;
  }
  if (node.type === "seshatMermaid") {
    const caption = typeof node.attrs?.caption === "string" ? node.attrs.caption : "";
    const code = typeof node.attrs?.code === "string" ? node.attrs.code : "";
    if (caption) parts.push(caption);
    if (code) parts.push(code);
    return;
  }
  if (node.type === "seshatMathBlock") {
    const caption = typeof node.attrs?.caption === "string" ? node.attrs.caption : "";
    const latex = typeof node.attrs?.latex === "string" ? node.attrs.latex : "";
    if (caption) parts.push(caption);
    if (latex) parts.push(latex);
    return;
  }
  if (node.type === "seshatMathInline") {
    const latex = typeof node.attrs?.latex === "string" ? node.attrs.latex : "";
    if (latex) parts.push(latex);
    return;
  }
  if (node.type === "seshatToggle") {
    const summary = typeof node.attrs?.summary === "string" ? node.attrs.summary : "";
    if (summary) parts.push(summary);
  }
  if (node.type === "seshatEmbed") {
    const title = typeof node.attrs?.title === "string" ? node.attrs.title : "";
    if (title) parts.push(title);
    return;
  }
  if (Array.isArray(node.content)) {
    for (const child of node.content) {
      collectNodeText(child, parts);
    }
  }
}

export function extractDocPlainText(docJson: Record<string, unknown>): string {
  const parts: string[] = [];
  collectNodeText(docJson as TipTapNode, parts);
  return parts.join(" ").replace(/\s+/g, " ").trim();
}

/**
 * Returns false if the document is completely empty or contains only the untouched
 * default daily journal template headings ("Tagesnotizen", "Aufgaben", "Highlights & Reflexion").
 */
export function hasMeaningfulNoteContent(docJson: Record<string, unknown>): boolean {
  const doc = docJson as TipTapNode;
  const children = Array.isArray(doc.content) ? doc.content : [];
  for (const child of children) {
    if (child.type === "seshatImage") continue;
    if (
      child.type === "table" ||
      child.type === "seshatToggle" ||
      child.type === "seshatCallout" ||
      child.type === "seshatEmbed" ||
      child.type === "seshatMermaid" ||
      child.type === "seshatMathBlock"
    ) {
      return true;
    }
    const parts: string[] = [];
    collectNodeText(child, parts);
    const txt = parts.join(" ").trim();
    if (!txt) continue;
    if (child.type === "heading" && TEMPLATE_HEADINGS.has(txt.toLowerCase())) {
      continue;
    }
    return true;
  }
  return false;
}

const GERMAN_DAY_IN_HEADING_RE = /\b(\d{1,2})\.(\d{1,2})\.(\d{2,4})\b/;

function parseHeadingIsoDay(text: string): string | null {
  const m = GERMAN_DAY_IN_HEADING_RE.exec(text);
  if (!m) return null;
  const day = Number(m[1]);
  const month = Number(m[2]);
  let year = Number(m[3]);
  if (year < 100) year += 2000;
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/**
 * For monthly journals (e.g. "Journal Dezember 2026") that use dated headings like
 * "## Dienstag, 01.12.26", slices out ONLY the day sections falling inside [fromDay, toDay].
 * Returns `null` if dated headings exist but none fall in the range.
 */
export function sliceMonthlyDocForRange(
  docJson: Record<string, unknown>,
  fromDay: string,
  toDay: string,
): Record<string, unknown> | null {
  const doc = docJson as TipTapNode;
  const children = Array.isArray(doc.content) ? doc.content : [];
  let sawAnyDatedHeading = false;
  let currentInRange = false;
  const kept: TipTapNode[] = [];

  for (const node of children) {
    if (node.type === "heading") {
      const parts: string[] = [];
      collectNodeText(node, parts);
      const iso = parseHeadingIsoDay(parts.join(" "));
      if (iso) {
        sawAnyDatedHeading = true;
        currentInRange = iso >= fromDay && iso <= toDay;
        if (currentInRange) {
          kept.push(node);
        }
        continue;
      }
    }
    if (currentInRange) {
      kept.push(node);
    }
  }

  if (!sawAnyDatedHeading) {
    return docJson;
  }
  if (kept.length === 0) {
    return null;
  }
  return { type: "doc", content: kept };
}

interface ReadOnlyDocViewProps {
  docJson: Record<string, unknown>;
  onSelectEntity: (entityId: string) => void;
  embedDepth?: number;
}

function ReadOnlyEmbedCard({
  entityId,
  fallbackTitle,
  fallbackIcon,
  onSelectEntity,
  embedDepth,
}: {
  entityId: string;
  fallbackTitle: string;
  fallbackIcon: string;
  onSelectEntity: (entityId: string) => void;
  embedDepth: number;
}) {
  const { tx } = useI18n();
  const [detail, setDetail] = useState<EntityDetail | null>(null);

  useEffect(() => {
    if (!entityId) return;
    let cancelled = false;
    api
      .getEntityDetail(entityId)
      .then((d) => {
        if (!cancelled) setDetail(d);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [entityId]);

  const title = detail?.entity.title ?? fallbackTitle;
  const icon = detail?.entity.icon ?? fallbackIcon;

  return (
    <div className="journal-ro-embed-card">
      <div className="journal-ro-embed-head">
        <button
          type="button"
          className="journal-ro-embed-title"
          onClick={() => entityId && onSelectEntity(entityId)}
          title={tx(`„${title}“ öffnen`, `Open "${title}"`)}
        >
          <span>{icon}</span>
          <span>{title}</span>
        </button>
        {detail && detail.types.length > 0 && (
          <span className="journal-ro-embed-type">
            {detail.types[0].icon} {detail.types[0].title}
          </span>
        )}
      </div>
      {detail && embedDepth < 1 && hasMeaningfulNoteContent(detail.entity.docJson) && (
        <div className="journal-ro-embed-body">
          <ReadOnlyDocView
            docJson={detail.entity.docJson}
            onSelectEntity={onSelectEntity}
            embedDepth={embedDepth + 1}
          />
        </div>
      )}
    </div>
  );
}

export function ReadOnlyDocView({
  docJson,
  onSelectEntity,
  embedDepth = 0,
}: ReadOnlyDocViewProps) {
  const { tx } = useI18n();
  const renderMarks = (text: string, marks: TipTapMark[] | undefined, key: string): ReactNode => {
    let el: ReactNode = text;
    if (!marks || marks.length === 0) return el;
    for (let i = 0; i < marks.length; i++) {
      const m = marks[i];
      const mk = `${key}-m${i}`;
      if (m.type === "bold") {
        el = <strong key={mk}>{el}</strong>;
      } else if (m.type === "italic") {
        el = <em key={mk}>{el}</em>;
      } else if (m.type === "strike") {
        el = <s key={mk}>{el}</s>;
      } else if (m.type === "code") {
        el = <code key={mk}>{el}</code>;
      } else if (m.type === "link" && typeof m.attrs?.href === "string" && m.attrs.href) {
        const href = m.attrs.href;
        el = (
          <a
            key={mk}
            href={href}
            className="seshat-hyperlink"
            onClick={(e) => {
              e.preventDefault();
              api.openExternalUrl(href).catch(() => {});
            }}
          >
            {el}
          </a>
        );
      }
    }
    return el;
  };

  const renderNode = (node: TipTapNode, key: string): ReactNode => {
    const children = Array.isArray(node.content)
      ? node.content.map((c, idx) => renderNode(c, `${key}-${idx}`))
      : null;

    switch (node.type) {
      case "doc":
        return <>{children}</>;
      case "text":
        return renderMarks(node.text ?? "", node.marks, key);
      case "hardBreak":
        return <br key={key} />;
      case "paragraph":
        if (!children || children.length === 0) return null;
        return <p key={key}>{children}</p>;
      case "heading": {
        const lvl = Number(node.attrs?.level ?? 2);
        if (lvl === 1) return <h3 key={key} className="journal-ro-h1">{children}</h3>;
        if (lvl === 2) return <h4 key={key} className="journal-ro-h2">{children}</h4>;
        return <h5 key={key} className="journal-ro-h3">{children}</h5>;
      }
      case "bulletList":
        return <ul key={key}>{children}</ul>;
      case "orderedList":
        return <ol key={key}>{children}</ol>;
      case "listItem":
        return <li key={key}>{children}</li>;
      case "taskList":
        return (
          <ul key={key} className="journal-ro-tasklist">
            {children}
          </ul>
        );
      case "taskItem": {
        const checked = Boolean(node.attrs?.checked);
        return (
          <li key={key} className="journal-ro-taskitem" data-checked={checked ? "true" : "false"}>
            <span className="journal-ro-checkbox" aria-hidden="true">
              {checked ? "✓" : ""}
            </span>
            <div className="journal-ro-taskcontent">{children}</div>
          </li>
        );
      }
      case "blockquote":
        return <blockquote key={key}>{children}</blockquote>;
      case "codeBlock": {
        const lang = typeof node.attrs?.language === "string" ? node.attrs.language.toLowerCase() : "";
        if (lang === "mermaid") {
          const codeParts: string[] = [];
          collectNodeText(node, codeParts);
          return <MermaidDiagram key={key} code={codeParts.join("")} compact />;
        }
        if (lang === "latex" || lang === "math" || lang === "tex") {
          const codeParts: string[] = [];
          collectNodeText(node, codeParts);
          return <MathFormula key={key} latex={codeParts.join("")} displayMode />;
        }
        return (
          <pre key={key}>
            <code>{children}</code>
          </pre>
        );
      }
      case "seshatMermaid": {
        const code = typeof node.attrs?.code === "string" ? node.attrs.code : "";
        const caption = typeof node.attrs?.caption === "string" ? node.attrs.caption : "";
        return <MermaidDiagram key={key} code={code} caption={caption || undefined} compact />;
      }
      case "seshatMathBlock": {
        const latex = typeof node.attrs?.latex === "string" ? node.attrs.latex : "";
        const caption = typeof node.attrs?.caption === "string" ? node.attrs.caption : "";
        return <MathFormula key={key} latex={latex} displayMode caption={caption || undefined} />;
      }
      case "seshatMathInline": {
        const latex = typeof node.attrs?.latex === "string" ? node.attrs.latex : "";
        return <MathFormula key={key} latex={latex} displayMode={false} />;
      }
      case "table":
        return (
          <div key={key} className="journal-ro-table-wrap">
            <table className="journal-ro-table">
              <tbody>{children}</tbody>
            </table>
          </div>
        );
      case "tableRow":
        return <tr key={key}>{children}</tr>;
      case "tableHeader":
        return <th key={key}>{children}</th>;
      case "tableCell":
        return <td key={key}>{children}</td>;
      case "seshatToggle": {
        const summary =
          typeof node.attrs?.summary === "string" && node.attrs.summary.trim()
            ? node.attrs.summary.trim()
            : tx("Details", "Details");
        const isOpen = node.attrs?.open !== false;
        return (
          <details key={key} className="journal-ro-toggle" open={isOpen}>
            <summary>{summary}</summary>
            <div className="journal-ro-toggle-body">{children}</div>
          </details>
        );
      }
      case "seshatCallout": {
        const tone = typeof node.attrs?.tone === "string" ? node.attrs.tone : "info";
        const emoji = typeof node.attrs?.emoji === "string" && node.attrs.emoji ? node.attrs.emoji : "💡";
        return (
          <aside key={key} className="journal-ro-callout" data-tone={tone}>
            <span className="journal-ro-callout-emoji">{emoji}</span>
            <div className="journal-ro-callout-body">{children}</div>
          </aside>
        );
      }
      case "horizontalRule":
        return <hr key={key} />;
      case "seshatFactInput": {
        const pTitle =
          typeof node.attrs?.predicateTitle === "string" ? node.attrs.predicateTitle : "";
        const pIcon =
          typeof node.attrs?.predicateIcon === "string" ? node.attrs.predicateIcon : "⚡";
        const val =
          typeof node.attrs?.recordedValue === "string" ? node.attrs.recordedValue : "";
        const note =
          typeof node.attrs?.recordedNote === "string" ? node.attrs.recordedNote : "";
        const unit = typeof node.attrs?.unit === "string" ? node.attrs.unit : "";
        const hasVal = Boolean(val || note);
        return (
          <span
            key={key}
            className={
              hasVal
                ? "editor-fact-chip editor-fact-chip-done"
                : "editor-fact-chip editor-fact-chip-pending"
            }
          >
            <span>{pIcon}</span>
            <span className="editor-fact-chip-label">{pTitle}</span>
            {val && (
              <strong className="editor-fact-chip-val">
                : {val}
                {unit ? ` ${unit}` : ""}
              </strong>
            )}
            {note && (
              <span className="editor-fact-chip-note-val">
                {val ? ` · ${note}` : `: ${note}`}
              </span>
            )}
          </span>
        );
      }
      case "seshatMention": {
        const id = typeof node.attrs?.id === "string" ? node.attrs.id : "";
        const label = typeof node.attrs?.label === "string" ? node.attrs.label : tx("Objekt", "Object");
        const icon = typeof node.attrs?.icon === "string" ? node.attrs.icon : "📄";
        return (
          <button
            key={key}
            type="button"
            className="seshat-mention-chip"
            onClick={() => id && onSelectEntity(id)}
          >
            <span>{icon}</span>
            <span>{label}</span>
          </button>
        );
      }
      case "seshatImage":
        // Intentionally omit inline image blobs in the pure notes reading view
        return null;
      case "seshatEmbed": {
        const entityId = typeof node.attrs?.entityId === "string" ? node.attrs.entityId : "";
        const title =
          typeof node.attrs?.title === "string" && node.attrs.title
            ? node.attrs.title
            : tx("Eingebettetes Objekt", "Embedded object");
        const icon =
          typeof node.attrs?.icon === "string" && node.attrs.icon ? node.attrs.icon : "📄";
        return (
          <ReadOnlyEmbedCard
            key={key}
            entityId={entityId}
            fallbackTitle={title}
            fallbackIcon={icon}
            onSelectEntity={onSelectEntity}
            embedDepth={embedDepth}
          />
        );
      }
      default:
        return children ? <div key={key}>{children}</div> : null;
    }
  };

  return <div className="journal-ro-doc">{renderNode(docJson as TipTapNode, "root")}</div>;
}
