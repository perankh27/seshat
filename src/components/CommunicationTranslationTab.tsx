import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeftRight,
  Check,
  Copy,
  FileText,
  Globe,
  Languages,
  Lock,
  RefreshCw,
  Save,
  Sparkles,
  Trash2,
} from "lucide-react";
import { api } from "../api";
import { useI18n } from "../i18n";
import type {
  Entity,
  EntityRefBadge,
  PredicateDef,
  PropertySummary,
  RecordFactInput,
} from "../types";
import {
  LANGUAGE_OPTIONS,
  findLanguageByCode,
  loadLastForeignLang,
  saveLastForeignLang,
  type DetectedContactLanguage,
} from "../utils/languages";

interface TipTapNode {
  type?: string;
  text?: string;
  attrs?: Record<string, unknown>;
  content?: TipTapNode[];
}

function collectInlineText(node: TipTapNode, parts: string[]): void {
  if (node.type === "text" && typeof node.text === "string") {
    parts.push(node.text);
    return;
  }
  if (node.type === "hardBreak") {
    parts.push("\n");
    return;
  }
  if (node.type === "seshatMention") {
    const label = typeof node.attrs?.label === "string" ? node.attrs.label : "";
    if (label) parts.push(label);
    return;
  }
  if (node.type === "seshatMathInline") {
    const latex = typeof node.attrs?.latex === "string" ? node.attrs.latex : "";
    if (latex) parts.push(latex);
    return;
  }
  if (Array.isArray(node.content)) {
    for (const child of node.content) {
      collectInlineText(child, parts);
    }
  }
}

function collectBlockLines(node: TipTapNode, blocks: string[]): void {
  const t = node.type ?? "";
  if (t === "paragraph" || t === "heading" || t === "codeBlock") {
    const parts: string[] = [];
    collectInlineText(node, parts);
    const line = parts.join("").trimEnd();
    if (line.trim()) blocks.push(line);
    return;
  }
  if (t === "bulletList" || t === "orderedList" || t === "taskList") {
    const items = Array.isArray(node.content) ? node.content : [];
    const lines: string[] = [];
    items.forEach((item, idx) => {
      const inner: string[] = [];
      collectBlockLines(item, inner);
      const text = inner.join(" ").trim();
      if (!text) return;
      if (t === "orderedList") lines.push(`${idx + 1}. ${text}`);
      else lines.push(`- ${text}`);
    });
    if (lines.length > 0) blocks.push(lines.join("\n"));
    return;
  }
  if (t === "listItem" || t === "taskItem" || t === "blockquote" || t === "seshatCallout" || t === "seshatToggle") {
    if (t === "seshatToggle" && typeof node.attrs?.summary === "string" && node.attrs.summary.trim()) {
      blocks.push(node.attrs.summary.trim());
    }
    if (Array.isArray(node.content)) {
      for (const child of node.content) {
        collectBlockLines(child, blocks);
      }
    }
    return;
  }
  if (Array.isArray(node.content)) {
    for (const child of node.content) {
      collectBlockLines(child, blocks);
    }
  }
}

/** Extracts plain text from TipTap JSON while preserving paragraph breaks and lists. */
export function extractDocStructuredText(docJson: Record<string, unknown>): string {
  const blocks: string[] = [];
  collectBlockLines(docJson as TipTapNode, blocks);
  return blocks.join("\n\n").trim();
}

/** Builds a clean TipTap document from plain text split into paragraphs. */
function plainTextToDocJson(text: string): Record<string, unknown> {
  const paragraphs = text
    .replace(/\r\n/g, "\n")
    .split(/\n{2,}/)
    .map((block) => block.trim())
    .filter(Boolean);

  if (paragraphs.length === 0) {
    return { type: "doc", content: [{ type: "paragraph" }] };
  }

  return {
    type: "doc",
    content: paragraphs.map((block) => {
      const lines = block.split("\n");
      const content: Record<string, unknown>[] = [];
      lines.forEach((line, idx) => {
        if (idx > 0) content.push({ type: "hardBreak" });
        if (line.length > 0) content.push({ type: "text", text: line });
      });
      return { type: "paragraph", content };
    }),
  };
}

export function isTranslationPredicate(pred: PredicateDef): boolean {
  const slug = pred.slug.trim().toLowerCase();
  const title = pred.title.trim().toLowerCase();
  return (
    slug === "uebersetzung" ||
    slug === "übersetzung" ||
    slug === "translation" ||
    title === "übersetzung" ||
    title === "uebersetzung" ||
    title === "translation"
  );
}

interface TranslationMeta {
  sourceLang?: string;
  targetLang?: string;
  provider?: string;
  model?: string;
  sensitiveMode?: boolean;
}

function parseTranslationMeta(metaJson?: Record<string, unknown> | null): TranslationMeta {
  if (!metaJson || typeof metaJson !== "object") return {};
  return {
    sourceLang: typeof metaJson.sourceLang === "string" ? metaJson.sourceLang : undefined,
    targetLang: typeof metaJson.targetLang === "string" ? metaJson.targetLang : undefined,
    provider: typeof metaJson.provider === "string" ? metaJson.provider : undefined,
    model: typeof metaJson.model === "string" ? metaJson.model : undefined,
    sensitiveMode: typeof metaJson.sensitiveMode === "boolean" ? metaJson.sensitiveMode : undefined,
  };
}

interface CommunicationTranslationTabProps {
  entity: Entity;
  properties: PropertySummary[];
  allPredicates: PredicateDef[];
  contactBadge: EntityRefBadge | null;
  detectedContactLang: DetectedContactLanguage | null;
  directionValue: "von" | "an" | "";
  onUpdateEntity: (patch: { docJson?: Record<string, unknown> }) => Promise<void>;
  onRecordFact: (input: RecordFactInput) => Promise<void>;
  onRetractFact: (factId: string) => Promise<void>;
  onOpenNotesTab: () => void;
  onSelectEntity: (entityId: string) => void;
  onWorkspaceMutated?: () => void;
}

export function CommunicationTranslationTab({
  entity,
  properties,
  allPredicates,
  contactBadge,
  detectedContactLang,
  directionValue,
  onUpdateEntity,
  onRecordFact,
  onRetractFact,
  onOpenNotesTab,
  onSelectEntity,
  onWorkspaceMutated,
}: CommunicationTranslationTabProps) {
  const { tx, locale } = useI18n();

  const translationProp = useMemo(
    () => properties.find((p) => isTranslationPredicate(p.predicate)) ?? null,
    [properties],
  );
  const existingPredicate = useMemo(
    () =>
      translationProp?.predicate ??
      allPredicates.find((p) => isTranslationPredicate(p)) ??
      null,
    [translationProp, allPredicates],
  );

  const savedFact = translationProp?.latestFact ?? null;
  const savedText = savedFact?.valueText ?? "";
  const savedMeta = useMemo(
    () => parseTranslationMeta(savedFact?.metaJson),
    [savedFact?.metaJson],
  );

  const notePlainText = useMemo(
    () => extractDocStructuredText(entity.docJson),
    [entity.docJson],
  );

  // Determine smart default source & target languages based on saved metadata, contact country/language, and direction
  const defaultPair = useMemo(() => {
    const savedSrc = savedMeta.sourceLang && (savedMeta.sourceLang === "auto" || findLanguageByCode(savedMeta.sourceLang))
      ? savedMeta.sourceLang
      : null;
    const savedTgt = savedMeta.targetLang && findLanguageByCode(savedMeta.targetLang)
      ? savedMeta.targetLang
      : null;

    if (savedTgt) {
      return {
        source: savedSrc ?? (savedTgt === "de" ? detectedContactLang?.lang.code ?? "auto" : "de"),
        target: savedTgt,
      };
    }

    const foreignCode = detectedContactLang?.lang.code ?? loadLastForeignLang();

    if (directionValue === "von") {
      // Incoming foreign message -> translate into German
      return { source: detectedContactLang ? foreignCode : "auto", target: "de" };
    }
    if (directionValue === "an") {
      // Outgoing message written in German -> translate into contact's foreign language
      return { source: "de", target: foreignCode };
    }
    // Direction unset: if a foreign contact was detected, default to translating their language -> German
    return {
      source: detectedContactLang ? foreignCode : "auto",
      target: detectedContactLang ? "de" : foreignCode,
    };
  }, [savedMeta.sourceLang, savedMeta.targetLang, detectedContactLang, directionValue]);

  const [sourceLang, setSourceLang] = useState<string>(defaultPair.source);
  const [targetLang, setTargetLang] = useState<string>(defaultPair.target);
  const [userChangedLangs, setUserChangedLangs] = useState(false);

  // Quick-write draft when Tab 1 (Notizen) is still empty
  const [quickOriginalDraft, setQuickOriginalDraft] = useState("");
  const [translationDraft, setTranslationDraft] = useState(savedText);
  const [metaState, setMetaState] = useState<TranslationMeta>(savedMeta);
  const [translating, setTranslating] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);
  const copyTimerRef = useRef<number | null>(null);
  const saveTimerRef = useRef<number | null>(null);

  // Reset state when switching to a different Communication entity
  useEffect(() => {
    setUserChangedLangs(false);
    setSourceLang(defaultPair.source);
    setTargetLang(defaultPair.target);
    setQuickOriginalDraft("");
    setTranslationDraft(savedText);
    setMetaState(savedMeta);
    setError(null);
    setCopied(false);
    setSavedNotice(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entity.id]);

  // Keep synced when contact detail finishes lazy-loading (unless user manually picked languages)
  useEffect(() => {
    if (!userChangedLangs) {
      setSourceLang(defaultPair.source);
      setTargetLang(defaultPair.target);
    }
  }, [defaultPair.source, defaultPair.target, userChangedLangs]);

  // Keep synced if saved translation updates via sync or reload
  useEffect(() => {
    setTranslationDraft(savedText);
    setMetaState(savedMeta);
  }, [savedFact?.id, savedText, savedMeta]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
      if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
    };
  }, []);

  const effectiveOriginalText = notePlainText || quickOriginalDraft.trim();
  const isDirty = translationDraft.trim() !== savedText.trim();
  const sourceOpt = sourceLang === "auto" ? null : findLanguageByCode(sourceLang);
  const targetOpt = findLanguageByCode(targetLang);

  const langLabel = (code: string) => {
    if (code === "auto") return tx("Automatisch erkennen", "Auto-detect");
    const opt = findLanguageByCode(code);
    if (!opt) return code;
    return `${opt.flag} ${locale === "en" ? opt.nameEn : opt.nameDe}`;
  };

  const apiLangName = (code: string) => {
    const opt = findLanguageByCode(code);
    if (!opt) return code;
    return opt.nameDe;
  };

  const ensureTranslationPredicate = async (): Promise<PredicateDef> => {
    if (existingPredicate) return existingPredicate;
    const created = await api.createPredicate({
      title: "Übersetzung",
      slug: "uebersetzung",
      icon: "🌐",
      valueType: "text",
      temporalMode: "snapshot",
      hideWhenEmpty: true,
    });
    onWorkspaceMutated?.();
    return created;
  };

  const persistTranslation = async (text: string, meta: TranslationMeta) => {
    const pred = await ensureTranslationPredicate();
    await onRecordFact({
      subjectId: entity.id,
      predicateId: pred.id,
      valueText: text,
      metaJson: {
        sourceLang: meta.sourceLang ?? sourceLang,
        targetLang: meta.targetLang ?? targetLang,
        provider: meta.provider,
        model: meta.model,
        sensitiveMode: meta.sensitiveMode ?? false,
      },
    });
    setSavedNotice(true);
    if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
    saveTimerRef.current = window.setTimeout(() => setSavedNotice(false), 2400);
  };

  const handleSwapLanguages = () => {
    setUserChangedLangs(true);
    const nextSource = targetLang;
    const nextTarget =
      sourceLang !== "auto"
        ? sourceLang
        : targetLang === "de"
          ? detectedContactLang?.lang.code ?? loadLastForeignLang()
          : "de";
    setSourceLang(nextSource);
    setTargetLang(nextTarget);
    if (nextTarget !== "de") saveLastForeignLang(nextTarget);
    else if (nextSource !== "de" && nextSource !== "auto") saveLastForeignLang(nextSource);
  };

  const handleTranslate = async () => {
    setError(null);
    const textToTranslate = effectiveOriginalText;
    if (!textToTranslate) {
      setError(
        tx(
          "Bitte zuerst eine Nachricht eingeben (links im Original-Feld oder im Tab „Notizen“).",
          "Please enter a message first (in the Original field or in the Notes tab).",
        ),
      );
      return;
    }

    setTranslating(true);
    try {
      // If Tab 1 (Notizen) was empty and user typed directly in the quick-write box, save it into Tab 1 first
      if (!notePlainText && quickOriginalDraft.trim()) {
        await onUpdateEntity({ docJson: plainTextToDocJson(quickOriginalDraft.trim()) });
        setQuickOriginalDraft("");
      }

      const directionHint =
        directionValue === "von"
          ? contactBadge
            ? `Eingehende Nachricht von ${contactBadge.title}`
            : "Eingehende Nachricht"
          : directionValue === "an"
            ? contactBadge
              ? `Ausgehende Nachricht an ${contactBadge.title}`
              : "Ausgehende Nachricht"
            : contactBadge
              ? `Kommunikation mit ${contactBadge.title}`
              : undefined;

      const resp = await api.translateText({
        text: textToTranslate,
        sourceLang: sourceLang === "auto" ? undefined : apiLangName(sourceLang),
        targetLang: apiLangName(targetLang),
        entityId: entity.id,
        contextHint: directionHint,
      });

      const nextMeta: TranslationMeta = {
        sourceLang,
        targetLang,
        provider: resp.provider,
        model: resp.model,
        sensitiveMode: resp.sensitiveMode,
      };
      setTranslationDraft(resp.translatedText);
      setMetaState(nextMeta);
      if (targetLang !== "de") saveLastForeignLang(targetLang);
      else if (sourceLang !== "de" && sourceLang !== "auto") saveLastForeignLang(sourceLang);

      await persistTranslation(resp.translatedText, nextMeta);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setTranslating(false);
    }
  };

  const handleSaveManual = async () => {
    const trimmed = translationDraft.trim();
    if (!trimmed) return;
    setError(null);
    setSaving(true);
    try {
      const nextMeta: TranslationMeta = {
        ...metaState,
        sourceLang,
        targetLang,
      };
      setMetaState(nextMeta);
      await persistTranslation(trimmed, nextMeta);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleClearSaved = async () => {
    if (!savedFact) {
      setTranslationDraft("");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await onRetractFact(savedFact.id);
      setTranslationDraft("");
      setMetaState({});
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleCopy = async () => {
    const text = translationDraft.trim();
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setError(tx("Kopieren in die Zwischenablage fehlgeschlagen.", "Failed to copy to clipboard."));
    }
  };

  const directionSummary =
    directionValue === "von"
      ? tx(
          "Eingehend (von Kontakt) → Übersetzung ins Deutsche",
          "Incoming (from contact) → Translate into German",
        )
      : directionValue === "an"
        ? tx(
            `Ausgehend (an Kontakt) → Übersetzung ins ${targetOpt ? (locale === "en" ? targetOpt.nameEn : targetOpt.nameDe) : targetLang}`,
            `Outgoing (to contact) → Translate into ${targetOpt ? targetOpt.nameEn : targetLang}`,
          )
        : null;

  return (
    <section className="comm-trans-root" aria-label={tx("Übersetzung", "Translation")}>
      {/* Context & Language Controls Bar */}
      <div className="comm-trans-toolbar">
        <div className="comm-trans-context-row">
          <div className="comm-trans-heading">
            <Languages size={16} />
            <strong>{tx("Zweisprachige Ansicht & Übersetzung", "Bilingual View & Translation")}</strong>
          </div>
          {detectedContactLang && (
            <span
              className="comm-trans-detect-badge"
              title={tx(
                `Automatisch aus dem verknüpften Kontakt erkannt (${detectedContactLang.reason})`,
                `Automatically detected from linked contact (${detectedContactLang.reason})`,
              )}
            >
              <span>{detectedContactLang.lang.flag}</span>
              <span>
                {locale === "en" ? detectedContactLang.lang.nameEn : detectedContactLang.lang.nameDe}{" "}
                {tx("erkannt", "detected")}
              </span>
              {contactBadge && (
                <button
                  type="button"
                  className="comm-trans-contact-link"
                  onClick={() => onSelectEntity(contactBadge.id)}
                >
                  · {contactBadge.title}
                </button>
              )}
              <span className="comm-trans-detect-reason">({detectedContactLang.reason})</span>
            </span>
          )}
          {!detectedContactLang && contactBadge && (
            <span className="comm-trans-hint-chip">
              <Globe size={12} />
              <span>
                {tx(
                  `Tipp: Land oder Sprache bei „${contactBadge.title}“ hinterlegen für automatische Spracherkennung`,
                  `Tip: Add Country or Language to "${contactBadge.title}" for automatic detection`,
                )}
              </span>
            </span>
          )}
        </div>

        <div className="comm-trans-controls-row">
          <div className="comm-trans-lang-pair">
            <label className="comm-trans-select-wrap">
              <span className="comm-trans-select-label">{tx("Original", "Source")}</span>
              <select
                className="comm-trans-select"
                value={sourceLang}
                aria-label={tx("Ausgangssprache", "Source language")}
                onChange={(e) => {
                  const val = e.target.value;
                  setUserChangedLangs(true);
                  setSourceLang(val);
                  if (val !== "de" && val !== "auto") saveLastForeignLang(val);
                }}
              >
                <option value="auto">✨ {tx("Automatisch erkennen", "Auto-detect")}</option>
                {LANGUAGE_OPTIONS.map((l) => (
                  <option key={l.code} value={l.code}>
                    {l.flag} {locale === "en" ? l.nameEn : l.nameDe}
                  </option>
                ))}
              </select>
            </label>

            <button
              type="button"
              className="icon-btn comm-trans-swap-btn"
              onClick={handleSwapLanguages}
              title={tx("Sprachen tauschen", "Swap languages")}
              aria-label={tx("Sprachen tauschen", "Swap languages")}
            >
              <ArrowLeftRight size={15} />
            </button>

            <label className="comm-trans-select-wrap">
              <span className="comm-trans-select-label">{tx("Übersetzung", "Target")}</span>
              <select
                className="comm-trans-select"
                value={targetLang}
                aria-label={tx("Zielsprache", "Target language")}
                onChange={(e) => {
                  const val = e.target.value;
                  setUserChangedLangs(true);
                  setTargetLang(val);
                  if (val !== "de") saveLastForeignLang(val);
                }}
              >
                {LANGUAGE_OPTIONS.map((l) => (
                  <option key={l.code} value={l.code}>
                    {l.flag} {locale === "en" ? l.nameEn : l.nameDe}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <button
            type="button"
            className="btn btn-primary comm-trans-run-btn"
            disabled={translating || !effectiveOriginalText}
            onClick={() => {
              handleTranslate().catch(() => {});
            }}
          >
            {translating ? (
              <>
                <RefreshCw size={14} className="spin" />
                <span>{tx("Übersetze…", "Translating…")}</span>
              </>
            ) : (
              <>
                <Sparkles size={14} />
                <span>
                  {savedText
                    ? tx("Neu übersetzen", "Re-translate")
                    : tx("Jetzt übersetzen", "Translate now")}
                </span>
              </>
            )}
          </button>
        </div>

        {directionSummary && (
          <div className="comm-trans-direction-hint">{directionSummary}</div>
        )}
      </div>

      {error && (
        <div className="comm-trans-error" role="alert">
          {error}
        </div>
      )}

      {/* Side-by-side (desktop) / Stacked (mobile) Bilingual Panels */}
      <div className="comm-trans-grid">
        {/* Left: Original from Tab 1 (Notizen) */}
        <div className="comm-trans-pane">
          <div className="comm-trans-pane-head">
            <span className="comm-trans-pane-title">
              <FileText size={14} />
              <span>
                {tx("Original", "Original")} ({langLabel(sourceLang)})
              </span>
            </span>
            <button
              type="button"
              className="btn btn-sm"
              onClick={onOpenNotesTab}
              title={tx("Originaltext im Notizen-Tab bearbeiten", "Edit original text in Notes tab")}
            >
              {tx("In Notizen öffnen", "Open in Notes")}
            </button>
          </div>

          {notePlainText ? (
            <div className="comm-trans-original-box">{notePlainText}</div>
          ) : (
            <div className="comm-trans-quick-original">
              <textarea
                className="comm-trans-textarea"
                rows={7}
                value={quickOriginalDraft}
                onChange={(e) => setQuickOriginalDraft(e.target.value)}
                placeholder={
                  directionValue === "an"
                    ? tx(
                        "Nachricht auf Deutsch hier eingeben (wird automatisch in „Notizen“ gespeichert und rechts übersetzt)…",
                        "Write your outgoing message here (saved to Notes automatically and translated on the right)…",
                      )
                    : tx(
                        "Fremdsprachige Nachricht hier einfügen (wird automatisch in „Notizen“ gespeichert und rechts übersetzt)…",
                        "Paste the foreign-language message here (saved to Notes automatically and translated on the right)…",
                      )
                }
              />
            </div>
          )}
        </div>

        {/* Right: Editable & Saved Translation */}
        <div className="comm-trans-pane comm-trans-pane-target">
          <div className="comm-trans-pane-head">
            <span className="comm-trans-pane-title">
              <span>{targetOpt?.flag ?? "🌐"}</span>
              <span>
                {tx("Übersetzung", "Translation")} (
                {targetOpt ? (locale === "en" ? targetOpt.nameEn : targetOpt.nameDe) : targetLang})
              </span>
            </span>
            <div className="comm-trans-pane-actions">
              {isDirty && translationDraft.trim() && (
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  disabled={saving}
                  onClick={() => {
                    handleSaveManual().catch(() => {});
                  }}
                >
                  <Save size={13} />
                  <span>{saving ? tx("Speichere…", "Saving…") : tx("Speichern", "Save")}</span>
                </button>
              )}
              <button
                type="button"
                className="btn btn-sm"
                disabled={!translationDraft.trim()}
                onClick={() => {
                  handleCopy().catch(() => {});
                }}
                title={tx("Übersetzung in die Zwischenablage kopieren", "Copy translation to clipboard")}
              >
                {copied ? <Check size={13} /> : <Copy size={13} />}
                <span>{copied ? tx("Kopiert", "Copied") : tx("Kopieren", "Copy")}</span>
              </button>
              {savedFact && (
                <button
                  type="button"
                  className="icon-btn"
                  disabled={saving}
                  onClick={() => {
                    handleClearSaved().catch(() => {});
                  }}
                  title={tx("Gespeicherte Übersetzung entfernen", "Remove saved translation")}
                  aria-label={tx("Gespeicherte Übersetzung entfernen", "Remove saved translation")}
                >
                  <Trash2 size={13} />
                </button>
              )}
            </div>
          </div>

          <textarea
            className="comm-trans-textarea comm-trans-textarea-target"
            rows={8}
            value={translationDraft}
            onChange={(e) => setTranslationDraft(e.target.value)}
            placeholder={tx(
              "Noch keine Übersetzung gespeichert. Klicke oben auf „Jetzt übersetzen“ oder gib eine eigene Übersetzung ein.",
              "No translation saved yet. Click 'Translate now' above or type your own translation.",
            )}
          />

          <div className="comm-trans-meta-footer">
            <span className="comm-trans-meta-info">
              {metaState.sensitiveMode && (
                <span className="comm-trans-local-pill">
                  <Lock size={11} /> {tx("Lokal übersetzt", "Translated locally")}
                </span>
              )}
              {metaState.provider && (
                <span>
                  {metaState.provider}
                  {metaState.model ? ` · ${metaState.model}` : ""}
                </span>
              )}
              {!metaState.provider && savedFact && (
                <span>{tx("Gespeichert & synchronisiert", "Saved & synced")}</span>
              )}
              {sourceOpt && targetOpt && savedFact && (
                <span>
                  · {sourceOpt.flag} → {targetOpt.flag}
                </span>
              )}
            </span>
            {savedNotice && (
              <span className="comm-trans-saved-pill">
                <Check size={12} /> {tx("Gespeichert", "Saved")}
              </span>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
