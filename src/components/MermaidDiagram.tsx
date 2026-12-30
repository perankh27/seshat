import { useEffect, useId, useState } from "react";
import { AlertCircle, Loader2, Maximize2, X } from "lucide-react";
import { useI18n } from "../i18n";

let mermaidPromise: Promise<typeof import("mermaid")> | null = null;
let renderCounter = 0;

function loadMermaid() {
  if (!mermaidPromise) {
    mermaidPromise = import("mermaid");
  }
  return mermaidPromise;
}

function detectDarkTheme(): boolean {
  if (typeof document === "undefined") return false;
  const theme = document.documentElement.dataset.theme;
  if (theme === "dark") return true;
  if (theme === "light") return false;
  return typeof window !== "undefined" && window.matchMedia?.("(prefers-color-scheme: dark)").matches;
}

interface MermaidDiagramProps {
  code: string;
  caption?: string;
  compact?: boolean;
  onDoubleClick?: () => void;
}

export function MermaidDiagram({
  code,
  caption,
  compact = false,
  onDoubleClick,
}: MermaidDiagramProps) {
  const { tx } = useI18n();
  const baseId = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const [isDark, setIsDark] = useState(detectDarkTheme);
  const [svg, setSvg] = useState<string>("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [zoomed, setZoomed] = useState(false);

  // Follow light/dark theme changes live
  useEffect(() => {
    if (typeof document === "undefined") return;
    const update = () => setIsDark(detectDarkTheme());
    const observer = new MutationObserver(update);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme", "class"],
    });
    const mq = window.matchMedia?.("(prefers-color-scheme: dark)");
    mq?.addEventListener?.("change", update);
    return () => {
      observer.disconnect();
      mq?.removeEventListener?.("change", update);
    };
  }, []);

  useEffect(() => {
    const trimmed = code.trim();
    if (!trimmed) {
      setSvg("");
      setError(null);
      setLoading(false);
      return;
    }

    let cancelled = false;
    setLoading(true);
    const timer = window.setTimeout(async () => {
      const renderId = `seshat-mmd-${baseId}-${++renderCounter}`;
      try {
        const mod = await loadMermaid();
        const mermaid = mod.default;
        mermaid.initialize({
          startOnLoad: false,
          securityLevel: "strict",
          theme: isDark ? "dark" : "default",
          fontFamily: "inherit",
        });
        const result = await mermaid.render(renderId, trimmed);
        if (!cancelled) {
          setSvg(result.svg);
          setError(null);
        }
      } catch (e) {
        // Mermaid sometimes leaves a temporary error container in document.body
        const stray = document.getElementById(`d${renderId}`) || document.getElementById(renderId);
        stray?.remove();
        if (!cancelled) {
          const msg = e instanceof Error ? e.message : String(e);
          setError(msg);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }, 180);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [code, isDark, baseId]);

  useEffect(() => {
    if (!zoomed) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setZoomed(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [zoomed]);

  if (!code.trim()) {
    return (
      <div className="mermaid-empty">
        {tx("Mermaid-Code eingeben, um das Diagramm live zu rendern…", "Enter Mermaid code to render the diagram live…")}
      </div>
    );
  }

  return (
    <>
      <div
        className={compact ? "mermaid-preview mermaid-preview-compact" : "mermaid-preview"}
        onDoubleClick={onDoubleClick}
      >
        {loading && !svg && (
          <div className="mermaid-loading">
            <Loader2 size={15} className="spin" />
            <span>{tx("Diagramm wird gerendert…", "Rendering diagram…")}</span>
          </div>
        )}
        {svg && (
          <div className="mermaid-svg-wrap">
            <div
              className="mermaid-svg-inner"
              dangerouslySetInnerHTML={{ __html: svg }}
            />
            <button
              type="button"
              className="icon-btn mermaid-zoom-btn"
              onClick={(e) => {
                e.stopPropagation();
                setZoomed(true);
              }}
              title={tx("Diagramm groß anzeigen", "Expand diagram")}
              aria-label={tx("Diagramm groß anzeigen", "Expand diagram")}
            >
              <Maximize2 size={14} />
            </button>
          </div>
        )}
        {error && (
          <div className="mermaid-error" role="alert">
            <AlertCircle size={14} style={{ flexShrink: 0, marginTop: 2 }} />
            <pre className="mermaid-error-text">{error}</pre>
          </div>
        )}
        {caption && <div className="mermaid-caption">{caption}</div>}
      </div>

      {zoomed && svg && (
        <div
          className="mermaid-lightbox"
          role="dialog"
          aria-modal="true"
          aria-label={caption || tx("Mermaid-Diagramm", "Mermaid diagram")}
          onClick={() => setZoomed(false)}
        >
          <div className="mermaid-lightbox-card" onClick={(e) => e.stopPropagation()}>
            <div className="mermaid-lightbox-head">
              <strong>{caption || tx("Mermaid-Diagramm", "Mermaid diagram")}</strong>
              <button
                type="button"
                className="icon-btn"
                onClick={() => setZoomed(false)}
                aria-label={tx("Schließen", "Close")}
              >
                <X size={16} />
              </button>
            </div>
            <div
              className="mermaid-lightbox-body"
              dangerouslySetInnerHTML={{ __html: svg }}
            />
          </div>
        </div>
      )}
    </>
  );
}
