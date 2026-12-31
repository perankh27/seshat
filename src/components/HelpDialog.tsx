import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { BookOpen, Coffee, Download, ExternalLink, Keyboard, Search, Smartphone, X } from "lucide-react";
import userGuideDe from "../../docs/USER_GUIDE.de.md?raw";
import userGuideEn from "../../docs/USER_GUIDE.md?raw";
import { api } from "../api";
import { SUPPORT_CONFIG } from "../config/support";
import { useI18n, type Locale } from "../i18n";
import { downloadTextFile } from "../utils/format";
import {
  formatShortcutDisplay,
  getShortcutLabel,
  SHORTCUT_ACTIONS,
  type ShortcutMap,
} from "../utils/shortcuts";
import { MermaidDiagram } from "./MermaidDiagram";
import { ModalDialog } from "./ModalDialog";

interface HelpDialogProps {
  open: boolean;
  shortcuts: ShortcutMap;
  onOpenShortcuts: () => void;
  onClose: () => void;
}

type HelpTab = "guide" | "shortcuts";

interface GuideSection {
  id: string;
  title: string;
  markdown: string;
}

function slugifyHeading(text: string, idx: number): string {
  const base = text
    .toLowerCase()
    .replace(/[^a-z0-9äöüß]+/gi, "-")
    .replace(/^-+|-+$/g, "");
  return `guide-sec-${idx}-${base || "section"}`;
}

function splitMarkdownSections(md: string): { intro: string; sections: GuideSection[] } {
  const lines = md.replace(/\r\n/g, "\n").split("\n");
  const introLines: string[] = [];
  const sections: GuideSection[] = [];
  let currentTitle: string | null = null;
  let currentLines: string[] = [];
  let inCodeFence = false;

  for (const line of lines) {
    if (line.trim().startsWith("```")) {
      inCodeFence = !inCodeFence;
    }
    if (!inCodeFence && line.startsWith("## ")) {
      if (currentTitle !== null) {
        sections.push({
          id: slugifyHeading(currentTitle, sections.length),
          title: currentTitle,
          markdown: currentLines.join("\n").trim(),
        });
      }
      currentTitle = line.slice(3).trim();
      currentLines = [];
    } else if (currentTitle === null) {
      introLines.push(line);
    } else {
      currentLines.push(line);
    }
  }
  if (currentTitle !== null) {
    sections.push({
      id: slugifyHeading(currentTitle, sections.length),
      title: currentTitle,
      markdown: currentLines.join("\n").trim(),
    });
  }
  return { intro: introLines.join("\n").trim(), sections };
}

function renderHighlightedText(text: string, query: string, keyPrefix: string): ReactNode {
  const q = query.trim();
  if (!q) return text;
  const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const parts = text.split(new RegExp(`(${escaped})`, "gi"));
  if (parts.length === 1) return text;
  return parts.map((part, idx) =>
    part.toLowerCase() === q.toLowerCase() ? (
      <mark key={`${keyPrefix}-h-${idx}`} className="help-md-highlight">
        {part}
      </mark>
    ) : (
      <Fragment key={`${keyPrefix}-t-${idx}`}>{part}</Fragment>
    ),
  );
}

function renderInlineMarkdown(text: string, query: string, keyPrefix: string): ReactNode {
  const nodes: ReactNode[] = [];
  const tokenRe = /(`[^`]+`|\*\*[^*]+\*\*|\*[^*]+\*)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let idx = 0;

  while ((match = tokenRe.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(
        <Fragment key={`${keyPrefix}-p-${idx++}`}>
          {renderHighlightedText(text.slice(lastIndex, match.index), query, `${keyPrefix}-${idx}`)}
        </Fragment>,
      );
    }
    const tok = match[0];
    if (tok.startsWith("`") && tok.endsWith("`")) {
      nodes.push(
        <code key={`${keyPrefix}-c-${idx++}`} className="help-md-code">
          {renderHighlightedText(tok.slice(1, -1), query, `${keyPrefix}-ci-${idx}`)}
        </code>,
      );
    } else if (tok.startsWith("**") && tok.endsWith("**")) {
      nodes.push(
        <strong key={`${keyPrefix}-b-${idx++}`}>
          {renderInlineMarkdown(tok.slice(2, -2), query, `${keyPrefix}-bi-${idx}`)}
        </strong>,
      );
    } else if (tok.startsWith("*") && tok.endsWith("*")) {
      nodes.push(
        <em key={`${keyPrefix}-e-${idx++}`}>
          {renderInlineMarkdown(tok.slice(1, -1), query, `${keyPrefix}-ei-${idx}`)}
        </em>,
      );
    }
    lastIndex = match.index + tok.length;
  }

  if (lastIndex < text.length) {
    nodes.push(
      <Fragment key={`${keyPrefix}-tail-${idx}`}>
        {renderHighlightedText(text.slice(lastIndex), query, `${keyPrefix}-tail`)}
      </Fragment>,
    );
  }
  return nodes;
}

function renderMarkdownBlocks(md: string, query: string, prefix: string): ReactNode[] {
  const lines = md.replace(/\r\n/g, "\n").split("\n");
  const out: ReactNode[] = [];
  let i = 0;
  let blockIdx = 0;

  const isTableSep = (s: string) => /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(s);
  const splitTableRow = (s: string) =>
    s
      .trim()
      .replace(/^\|/, "")
      .replace(/\|$/, "")
      .split("|")
      .map((c) => c.trim());

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    // Fenced code block (including Mermaid live preview!)
    if (trimmed.startsWith("```")) {
      const lang = trimmed.slice(3).trim().toLowerCase();
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !lines[i].trim().startsWith("```")) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1; // skip closing fence
      const code = codeLines.join("\n");
      if (lang === "mermaid") {
        out.push(<MermaidDiagram key={`${prefix}-mmd-${blockIdx++}`} code={code} compact />);
      } else {
        out.push(
          <pre key={`${prefix}-pre-${blockIdx++}`} className="help-md-pre">
            <code>{code}</code>
          </pre>,
        );
      }
      continue;
    }

    // Horizontal rule
    if (/^-{3,}$/.test(trimmed)) {
      out.push(<hr key={`${prefix}-hr-${blockIdx++}`} className="help-md-hr" />);
      i += 1;
      continue;
    }

    // Headings
    if (trimmed.startsWith("# ")) {
      out.push(
        <h1 key={`${prefix}-h1-${blockIdx++}`} className="help-md-h1">
          {renderInlineMarkdown(trimmed.slice(2).trim(), query, `${prefix}-h1-${blockIdx}`)}
        </h1>,
      );
      i += 1;
      continue;
    }
    if (trimmed.startsWith("### ")) {
      out.push(
        <h3 key={`${prefix}-h3-${blockIdx++}`} className="help-md-h3">
          {renderInlineMarkdown(trimmed.slice(4).trim(), query, `${prefix}-h3-${blockIdx}`)}
        </h3>,
      );
      i += 1;
      continue;
    }
    if (trimmed.startsWith("#### ")) {
      out.push(
        <h4 key={`${prefix}-h4-${blockIdx++}`} className="help-md-h4">
          {renderInlineMarkdown(trimmed.slice(5).trim(), query, `${prefix}-h4-${blockIdx}`)}
        </h4>,
      );
      i += 1;
      continue;
    }

    // Markdown table
    if (trimmed.includes("|") && i + 1 < lines.length && isTableSep(lines[i + 1])) {
      const headers = splitTableRow(trimmed);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i].trim().includes("|") && lines[i].trim() !== "") {
        rows.push(splitTableRow(lines[i]));
        i += 1;
      }
      const k = `${prefix}-tbl-${blockIdx++}`;
      out.push(
        <div key={k} className="help-md-table-wrap">
          <table className="help-md-table">
            <thead>
              <tr>
                {headers.map((h, hIdx) => (
                  <th key={`${k}-th-${hIdx}`}>
                    {renderInlineMarkdown(h, query, `${k}-th-${hIdx}`)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, rIdx) => (
                <tr key={`${k}-tr-${rIdx}`}>
                  {headers.map((_, cIdx) => (
                    <td key={`${k}-td-${rIdx}-${cIdx}`}>
                      {renderInlineMarkdown(row[cIdx] ?? "", query, `${k}-td-${rIdx}-${cIdx}`)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }

    // Unordered list (supports indented sub-items)
    if (/^\s*[-*]\s+/.test(line)) {
      const items: { indent: number; text: string }[] = [];
      while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) {
        const m = lines[i].match(/^(\s*)[-*]\s+(.*)$/);
        if (m) {
          items.push({ indent: m[1].length, text: m[2].trim() });
        }
        i += 1;
      }
      const k = `${prefix}-ul-${blockIdx++}`;
      out.push(
        <ul key={k} className="help-md-list">
          {items.map((it, liIdx) => (
            <li
              key={`${k}-li-${liIdx}`}
              style={it.indent >= 2 ? { marginInlineStart: "1.1rem", listStyleType: "circle" } : undefined}
            >
              {renderInlineMarkdown(it.text, query, `${k}-li-${liIdx}`)}
            </li>
          ))}
        </ul>,
      );
      continue;
    }

    // Ordered list
    if (/^\s*\d+\.\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        const m = lines[i].match(/^\s*\d+\.\s+(.*)$/);
        if (m) items.push(m[1].trim());
        i += 1;
      }
      const k = `${prefix}-ol-${blockIdx++}`;
      out.push(
        <ol key={k} className="help-md-list">
          {items.map((text, liIdx) => (
            <li key={`${k}-li-${liIdx}`}>
              {renderInlineMarkdown(text, query, `${k}-li-${liIdx}`)}
            </li>
          ))}
        </ol>,
      );
      continue;
    }

    // Paragraph (collect consecutive plain text lines)
    const paraLines: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() !== "" &&
      !lines[i].trim().startsWith("#") &&
      !lines[i].trim().startsWith("```") &&
      !/^-{3,}$/.test(lines[i].trim()) &&
      !/^\s*[-*]\s+/.test(lines[i]) &&
      !/^\s*\d+\.\s+/.test(lines[i])
    ) {
      paraLines.push(lines[i].trim());
      i += 1;
    }
    const k = `${prefix}-p-${blockIdx++}`;
    out.push(
      <p key={k} className="help-md-p">
        {renderInlineMarkdown(paraLines.join(" "), query, k)}
      </p>,
    );
  }

  return out;
}

export function HelpDialog({ open, shortcuts, onOpenShortcuts, onClose }: HelpDialogProps) {
  const { locale, tx } = useI18n();
  const [tab, setTab] = useState<HelpTab>("guide");
  const [guideLocale, setGuideLocale] = useState<Locale>(locale);
  const [searchQuery, setSearchQuery] = useState("");
  const [activeSectionId, setActiveSectionId] = useState<string | null>(null);
  const [isMobile, setIsMobile] = useState(() =>
    typeof window !== "undefined" ? window.matchMedia("(max-width: 820px)").matches : false,
  );
  const contentRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const mq = window.matchMedia("(max-width: 820px)");
    const onChange = (e: MediaQueryListEvent) => setIsMobile(e.matches);
    setIsMobile(mq.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  useEffect(() => {
    if (open) {
      setGuideLocale(locale);
    }
  }, [open, locale]);

  const activeShortcuts = SHORTCUT_ACTIONS.filter((def) => Boolean(shortcuts[def.id]));
  const rawMarkdown = guideLocale === "de" ? userGuideDe : userGuideEn;

  const parsedGuide = useMemo(() => splitMarkdownSections(rawMarkdown), [rawMarkdown]);

  const visibleSections = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return parsedGuide.sections;
    return parsedGuide.sections.filter(
      (s) => s.title.toLowerCase().includes(q) || s.markdown.toLowerCase().includes(q),
    );
  }, [parsedGuide.sections, searchQuery]);

  const jumpToSection = (sectionId: string) => {
    setActiveSectionId(sectionId);
    const el = contentRef.current?.querySelector<HTMLElement>(`#${CSS.escape(sectionId)}`);
    el?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  const handleDownloadGuide = () => {
    const filename = guideLocale === "de" ? "Seshat-Benutzerhandbuch.md" : "Seshat-User-Guide.md";
    downloadTextFile(filename, rawMarkdown, "text/markdown;charset=utf-8");
  };

  return (
    <ModalDialog
      open={open}
      onClose={onClose}
      title={tx("Benutzerhandbuch & Hilfe", "User Guide & Help")}
      className="help-dialog help-dialog-wide"
    >
      <div className="help-dialog-top-tabs" role="tablist" aria-label={tx("Hilfe-Bereiche", "Help sections")}>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "guide"}
          className="entity-tab"
          data-active={tab === "guide"}
          onClick={() => setTab("guide")}
        >
          <BookOpen size={15} />
          <span>{tx("Benutzerhandbuch", "User Guide")}</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "shortcuts"}
          className="entity-tab"
          data-active={tab === "shortcuts"}
          onClick={() => setTab("shortcuts")}
        >
          {isMobile ? <Smartphone size={15} /> : <Keyboard size={15} />}
          <span>
            {isMobile
              ? tx("Touch & Info", "Touch & Info")
              : tx("Tastenkürzel & Info", "Shortcuts & Info")}
          </span>
        </button>
      </div>

      {tab === "guide" ? (
        <div className="dialog-body help-guide-shell">
          <div className="help-guide-toolbar">
            <div className="pred-search-wrap" style={{ flex: 1, minInlineSize: "180px" }}>
              <Search size={14} className="pred-search-icon" />
              <input
                type="search"
                className="input pred-search-input"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={tx("Im Handbuch suchen (z. B. Mermaid, IMAP, Futtermenge, Tab)…", "Search guide (e.g. Mermaid, IMAP, formulas, tabs)…")}
                aria-label={tx("Handbuch durchsuchen", "Search user guide")}
              />
              {searchQuery && (
                <button
                  type="button"
                  className="pred-search-clear"
                  onClick={() => setSearchQuery("")}
                  aria-label={tx("Suche leeren", "Clear search")}
                >
                  <X size={13} />
                </button>
              )}
            </div>

            <div className="prop-view-toggle" role="group" aria-label={tx("Sprache des Handbuchs", "Guide language")}>
              <button
                type="button"
                className="prop-view-btn"
                data-active={guideLocale === "de"}
                onClick={() => setGuideLocale("de")}
                title="Deutsch"
              >
                DE
              </button>
              <button
                type="button"
                className="prop-view-btn"
                data-active={guideLocale === "en"}
                onClick={() => setGuideLocale("en")}
                title="English"
              >
                EN
              </button>
            </div>

            <button
              type="button"
              className="btn btn-sm"
              onClick={handleDownloadGuide}
              title={tx("Handbuch als Markdown-Datei speichern", "Download handbook as Markdown file")}
            >
              <Download size={13} />
              <span>Markdown</span>
            </button>
          </div>

          <div className="help-guide-layout">
            <nav className="help-guide-toc" aria-label={tx("Inhaltsverzeichnis", "Table of contents")}>
              <div className="help-guide-toc-title">{tx("Kapitel", "Chapters")}</div>
              {visibleSections.map((sec) => (
                <button
                  key={sec.id}
                  type="button"
                  className="help-guide-toc-item"
                  data-active={activeSectionId === sec.id}
                  onClick={() => jumpToSection(sec.id)}
                >
                  {sec.title}
                </button>
              ))}
            </nav>

            <div ref={contentRef} className="help-guide-content">
              {!searchQuery.trim() && parsedGuide.intro && (
                <div className="help-guide-intro">
                  {renderMarkdownBlocks(parsedGuide.intro, searchQuery, "intro")}
                </div>
              )}

              {visibleSections.length === 0 ? (
                <div className="empty-state">
                  {tx(
                    `Keine Treffer im Handbuch für „${searchQuery.trim()}“.`,
                    `No matches in the guide for "${searchQuery.trim()}".`,
                  )}
                </div>
              ) : (
                visibleSections.map((sec) => (
                  <section key={sec.id} id={sec.id} className="help-guide-section">
                    <h2 className="help-md-h2">
                      {renderInlineMarkdown(sec.title, searchQuery, `${sec.id}-h2`)}
                    </h2>
                    {renderMarkdownBlocks(sec.markdown, searchQuery, sec.id)}
                  </section>
                ))
              )}
            </div>
          </div>
        </div>
      ) : (
        <div className="dialog-body help-dialog-body">
          {isMobile ? (
            <section className="help-section">
              <h3>{tx("Bedienung auf dem Handy (Touch)", "Mobile Touch Controls")}</h3>
              <div className="help-shortcut-list">
                <div className="help-shortcut-row">
                  <span>{tx("Heutiges Tagesjournal öffnen", "Open today's journal")}</span>
                  <kbd>{tx("Journal", "Journal")}</kbd>
                </div>
                <div className="help-shortcut-row">
                  <span>{tx("Globale Suche", "Global search")}</span>
                  <kbd>{tx("Suchen", "Search")}</kbd>
                </div>
                <div className="help-shortcut-row">
                  <span>{tx("Fact / Notiz erfassen", "Quick capture")}</span>
                  <kbd>{tx("Erfassen", "Capture")}</kbd>
                </div>
                <div className="help-shortcut-row">
                  <span>{tx("Vorige Seite / Letzte 5 Seiten", "Previous page / Last 5 pages")}</span>
                  <kbd>{tx("Zuletzt · lang drücken", "Switch · long press")}</kbd>
                </div>
                <div className="help-shortcut-row">
                  <span>{tx("Hilfe, Über, Updates & Objekte", "Help, About, Updates & Objects")}</span>
                  <kbd>{tx("Mehr", "More")}</kbd>
                </div>
                <div className="help-shortcut-row">
                  <span>{tx("Webseite aus Browser speichern (Android)", "Clip web page (Android)")}</span>
                  <kbd>{tx("Teilen → Seshat", "Share → Seshat")}</kbd>
                </div>
              </div>
              <p className="help-muted" style={{ marginBlockStart: "0.6rem" }}>
                {tx(
                  "Tastenkürzel (z. B. F1, Strg+K) sind in der Desktop-Version verfügbar.",
                  "Keyboard shortcuts (e.g. F1, Ctrl+K) are available in the desktop version.",
                )}
              </p>
            </section>
          ) : (
            <section className="help-section">
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "0.5rem" }}>
                <h3 style={{ margin: 0 }}>{tx("Aktive Tastenkürzel", "Active shortcuts")}</h3>
                <button type="button" className="btn btn-sm" onClick={onOpenShortcuts}>
                  <Keyboard size={14} />
                  {tx("Tastenkürzel anpassen…", "Customize shortcuts…")}
                </button>
              </div>
              <div className="help-shortcut-list">
                {activeShortcuts.map((def) => (
                  <div key={def.id} className="help-shortcut-row">
                    <span>{getShortcutLabel(def, locale)}</span>
                    <kbd>{formatShortcutDisplay(shortcuts[def.id], locale)}</kbd>
                  </div>
                ))}
                <div className="help-shortcut-row">
                  <span>{tx("Tab schließen", "Close tab")}</span>
                  <kbd>{tx("Mittelklick", "Middle click")}</kbd>
                </div>
              </div>
            </section>
          )}

          <section className="help-section">
            <h3>{tx("Quick-Capture Beispiele", "Quick-Capture Examples")}</h3>
            <ul className="help-list">
              <li>
                <code>
                  {tx("Luna gewicht 11,45 gestern Tierarzt-Waage", "Luna weight 11.45 yesterday Vet scale")}
                </code>{" "}
                — {tx("Messwert mit relativem Datum und Notiz.", "Measurement with relative date and note.")}
              </li>
              <li>
                <code>{tx("Luna futter 180 Dose Sorte 1", "Luna food 180 Brand 1 can")}</code> —{" "}
                {tx("kumulativen Tageswert direkt mit Sorte/Notiz addieren.", "add directly to today's cumulative total with note.")}
              </li>
            </ul>
          </section>

          <section className="help-section help-support-card">
            <div className="help-support-text">
              <h3>{tx("Open Source & Unterstützung", "Open Source & Support")}</h3>
              <p className="help-muted">
                {tx("Seshat ist freie Open-Source-Software unter der Lizenz", "Seshat is free open-source software licensed under")}{" "}
                <strong>{SUPPORT_CONFIG.licenseName}</strong>.
                {SUPPORT_CONFIG.koFiUrl
                  ? tx(
                      " Wenn dir Seshat im Alltag hilft, freue ich mich über einen kleinen Kaffee.",
                      " If Seshat helps you every day, consider buying me a coffee.",
                    )
                  : ""}
              </p>
            </div>
            {(SUPPORT_CONFIG.koFiUrl || SUPPORT_CONFIG.repoUrl) && (
              <div className="help-support-actions">
                {SUPPORT_CONFIG.koFiUrl && (
                  <a
                    href={SUPPORT_CONFIG.koFiUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="btn btn-sm help-support-btn"
                    onClick={(e) => {
                      e.preventDefault();
                      api.openExternalUrl(SUPPORT_CONFIG.koFiUrl).catch(() => {});
                    }}
                  >
                    <Coffee size={14} />
                    <span>Buy me a coffee</span>
                    <ExternalLink size={12} />
                  </a>
                )}
                {SUPPORT_CONFIG.repoUrl && (
                  <a
                    href={SUPPORT_CONFIG.repoUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="btn btn-sm"
                    onClick={(e) => {
                      e.preventDefault();
                      api.openExternalUrl(SUPPORT_CONFIG.repoUrl).catch(() => {});
                    }}
                  >
                    <span>{tx("Quellcode (GitHub)", "Source code (GitHub)")}</span>
                    <ExternalLink size={12} />
                  </a>
                )}
              </div>
            )}
          </section>
        </div>
      )}

      <div className="dialog-footer">
        {!isMobile && (
          <button type="button" className="btn" onClick={onOpenShortcuts}>
            <Keyboard size={14} />
            {tx("Tastenkürzel einrichten…", "Configure shortcuts…")}
          </button>
        )}
        <button type="button" className="btn btn-primary" onClick={onClose}>
          {tx("Schließen", "Close")}
        </button>
      </div>
    </ModalDialog>
  );
}
