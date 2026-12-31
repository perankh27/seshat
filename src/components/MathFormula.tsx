import { useMemo } from "react";
import katex from "katex";
import "katex/dist/katex.min.css";
import { useI18n } from "../i18n";

interface MathFormulaProps {
  latex: string;
  displayMode?: boolean;
  caption?: string;
  className?: string;
  onClick?: () => void;
  onDoubleClick?: () => void;
}

export function MathFormula({
  latex,
  displayMode = false,
  caption,
  className,
  onClick,
  onDoubleClick,
}: MathFormulaProps) {
  const { tx } = useI18n();

  const rendered = useMemo(() => {
    const trimmed = latex.trim();
    if (!trimmed) {
      return { html: "", error: null as string | null, empty: true };
    }
    try {
      const html = katex.renderToString(trimmed, {
        displayMode,
        throwOnError: true,
        strict: "ignore",
        output: "htmlAndMathml",
      });
      return { html, error: null as string | null, empty: false };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const fallbackHtml = katex.renderToString(trimmed, {
        displayMode,
        throwOnError: false,
        strict: "ignore",
        output: "htmlAndMathml",
      });
      return { html: fallbackHtml, error: msg, empty: false };
    }
  }, [latex, displayMode]);

  if (!displayMode) {
    if (rendered.empty) {
      return (
        <span
          className={`seshat-math-inline-empty ${className ?? ""}`.trim()}
          onClick={onClick}
          onDoubleClick={onDoubleClick}
        >
          $…$
        </span>
      );
    }
    return (
      <span
        className={`seshat-math-inline-rendered ${rendered.error ? "is-error" : ""} ${className ?? ""}`.trim()}
        title={rendered.error ? rendered.error : latex}
        onClick={onClick}
        onDoubleClick={onDoubleClick}
        dangerouslySetInnerHTML={{ __html: rendered.html }}
      />
    );
  }

  return (
    <div
      className={`seshat-math-display ${className ?? ""}`.trim()}
      onClick={onClick}
      onDoubleClick={onDoubleClick}
    >
      {rendered.empty ? (
        <div className="seshat-math-empty">
          {tx("Leere LaTeX-Formel – zum Bearbeiten klicken.", "Empty LaTeX formula – click to edit.")}
        </div>
      ) : (
        <div
          className="seshat-math-katex"
          dangerouslySetInnerHTML={{ __html: rendered.html }}
        />
      )}
      {rendered.error && (
        <div className="seshat-math-error" role="alert">
          {rendered.error}
        </div>
      )}
      {caption && <div className="seshat-math-caption">{caption}</div>}
    </div>
  );
}
