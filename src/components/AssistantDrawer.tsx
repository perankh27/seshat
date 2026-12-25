import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from "react";
import {
  AlertCircle,
  ExternalLink,
  Loader2,
  RotateCcw,
  Send,
  Sparkles,
  X,
  Zap,
} from "lucide-react";
import { api } from "../api";
import { useI18n } from "../i18n";
import type {
  AssistantActionLog,
  AssistantChatMessage,
  AssistantStatus,
} from "../types";

interface UiMessage extends AssistantChatMessage {
  id: string;
  actions?: AssistantActionLog[];
  model?: string;
}

interface AssistantDrawerProps {
  open: boolean;
  status: AssistantStatus | null;
  activeEntity?: { id: string; title: string; icon: string } | null;
  onClose: () => void;
  onSelectEntity: (entityId: string) => void;
  onWorkspaceMutated: () => Promise<void>;
}

function renderInlineMarkdown(text: string): ReactNode[] {
  const tokens = text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
  return tokens.map((tok, i) => {
    if (tok.startsWith("**") && tok.endsWith("**") && tok.length > 4) {
      return <strong key={i}>{tok.slice(2, -2)}</strong>;
    }
    if (tok.startsWith("`") && tok.endsWith("`") && tok.length > 2) {
      return <code key={i}>{tok.slice(1, -1)}</code>;
    }
    return <span key={i}>{tok}</span>;
  });
}

function renderSimpleMarkdown(md: string): ReactNode[] {
  const lines = md.replace(/\r\n/g, "\n").split("\n");
  const out: ReactNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const trimmed = lines[i].trim();
    if (!trimmed) {
      i += 1;
      continue;
    }

    if (trimmed.startsWith("### ") || trimmed.startsWith("## ") || trimmed.startsWith("# ")) {
      const text = trimmed.replace(/^#{1,3}\s+/, "");
      out.push(
        <div key={`h-${i}`} className="assistant-md-heading">
          {renderInlineMarkdown(text)}
        </div>,
      );
      i += 1;
      continue;
    }

    if (trimmed.startsWith("- ") || trimmed.startsWith("* ")) {
      const items: ReactNode[] = [];
      const start = i;
      while (i < lines.length) {
        const t = lines[i].trim();
        if (t.startsWith("- ") || t.startsWith("* ")) {
          items.push(<li key={i}>{renderInlineMarkdown(t.slice(2).trim())}</li>);
          i += 1;
        } else {
          break;
        }
      }
      out.push(
        <ul key={`ul-${start}`} className="assistant-md-list">
          {items}
        </ul>,
      );
      continue;
    }

    if (/^\d+\.\s+/.test(trimmed)) {
      const items: ReactNode[] = [];
      const start = i;
      while (i < lines.length) {
        const t = lines[i].trim();
        const m = t.match(/^\d+\.\s+(.*)$/);
        if (m) {
          items.push(<li key={i}>{renderInlineMarkdown(m[1].trim())}</li>);
          i += 1;
        } else {
          break;
        }
      }
      out.push(
        <ol key={`ol-${start}`} className="assistant-md-list">
          {items}
        </ol>,
      );
      continue;
    }

    const paraLines: string[] = [];
    const start = i;
    while (i < lines.length) {
      const t = lines[i].trim();
      if (
        !t ||
        t.startsWith("# ") ||
        t.startsWith("## ") ||
        t.startsWith("### ") ||
        t.startsWith("- ") ||
        t.startsWith("* ") ||
        /^\d+\.\s+/.test(t)
      ) {
        break;
      }
      paraLines.push(t);
      i += 1;
    }
    out.push(
      <p key={`p-${start}`} className="assistant-md-p">
        {renderInlineMarkdown(paraLines.join(" "))}
      </p>,
    );
  }

  return out;
}

export function AssistantDrawer({
  open,
  status,
  activeEntity = null,
  onClose,
  onSelectEntity,
  onWorkspaceMutated,
}: AssistantDrawerProps) {
  const { locale, tx } = useI18n();
  const [messages, setMessages] = useState<UiMessage[]>([]);
  const [input, setInput] = useState("");
  const [useContext, setUseContext] = useState(true);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    if (window.matchMedia("(pointer: fine)").matches) {
      requestAnimationFrame(() => inputRef.current?.focus());
    }
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  useEffect(() => {
    if (!open) return;
    requestAnimationFrame(() => {
      if (scrollRef.current) {
        scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
      }
    });
  }, [open, messages, sending]);

  if (!open) return null;

  const isConfigured = Boolean(status?.configured);

  const starterPrompts = activeEntity
    ? [
        tx("Fasse dieses Objekt kurz zusammen", "Summarize this object"),
        tx("Welche Eigenschaften & Facts hat es?", "Show its properties & facts"),
        tx("Was steht heute im Journal an?", "What's in today's journal?"),
      ]
    : [
        tx("Was steht heute im Journal an?", "What's in today's journal?"),
        tx("Zeige meine letzten Messwerte", "Show my latest measurements"),
        tx("Welche Typen gibt es im Workspace?", "Which types exist in my workspace?"),
      ];

  const handleSend = async (overrideText?: string) => {
    const text = (overrideText ?? input).trim();
    if (!text || sending || !isConfigured) return;

    const userMsg: UiMessage = {
      id: `u-${Date.now()}`,
      role: "user",
      text,
    };
    const nextHistory = [...messages, userMsg];
    setMessages(nextHistory);
    setInput("");
    setError(null);
    setSending(true);

    try {
      const res = await api.chatWithAssistant({
        messages: nextHistory.slice(-16).map((m) => ({ role: m.role, text: m.text })),
        locale,
        activeEntityId: useContext && activeEntity ? activeEntity.id : null,
        activeEntityTitle: useContext && activeEntity ? activeEntity.title : null,
      });

      setMessages((prev) => [
        ...prev,
        {
          id: `a-${Date.now()}`,
          role: "assistant",
          text: res.reply,
          actions: res.actions,
          model: res.model,
        },
      ]);

      if (res.mutated) {
        await onWorkspaceMutated();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSending(false);
    }
  };

  const handleKeyDown = (e: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      handleSend().catch(() => {});
    }
  };

  const handleJumpEntity = (entityId: string) => {
    onSelectEntity(entityId);
    if (window.innerWidth <= 860) {
      onClose();
    }
  };

  return (
    <div className="assistant-backdrop" onPointerDown={onClose}>
      <aside
        className="assistant-drawer"
        role="dialog"
        aria-label={tx("Seshat Assistent", "Seshat Assistant")}
        onPointerDown={(e) => e.stopPropagation()}
      >
        <header className="assistant-header">
          <div className="assistant-header-title">
            <Sparkles size={17} className="assistant-sparkle-icon" />
            <div>
              <div className="assistant-title-text">{tx("Seshat Assistent", "Seshat Assistant")}</div>
              <div className="assistant-subtitle">
                {status?.model || "gemini-3.5-flash-lite"}
              </div>
            </div>
          </div>

          <div className="assistant-header-actions">
            {messages.length > 0 && (
              <button
                type="button"
                className="icon-btn"
                onClick={() => {
                  setMessages([]);
                  setError(null);
                }}
                title={tx("Neuer Chat", "New chat")}
                aria-label={tx("Neuer Chat", "New chat")}
              >
                <RotateCcw size={15} />
              </button>
            )}
            <button
              type="button"
              className="icon-btn"
              onClick={onClose}
              title={tx("Schließen (Esc)", "Close (Esc)")}
              aria-label={tx("Assistent schließen", "Close assistant")}
            >
              <X size={17} />
            </button>
          </div>
        </header>

        {activeEntity && isConfigured && (
          <div className="assistant-context-bar">
            <button
              type="button"
              className="assistant-context-pill"
              data-active={useContext}
              onClick={() => setUseContext((v) => !v)}
              title={
                useContext
                  ? tx("Aktuelles Objekt wird als Kontext mitgegeben — klicken zum Deaktivieren", "Current object is shared as context — click to disable")
                  : tx("Aktuelles Objekt als Kontext aktivieren", "Include current object as context")
              }
            >
              <span>{tx("Kontext:", "Context:")}</span>
              <strong>
                {activeEntity.icon} {activeEntity.title}
              </strong>
            </button>
          </div>
        )}

        <div ref={scrollRef} className="assistant-messages">
          {!isConfigured ? (
            <div className="assistant-unconfigured">
              <Sparkles size={24} className="assistant-sparkle-icon" />
              <strong>{tx("Gemini API noch nicht eingerichtet", "Gemini API not configured yet")}</strong>
              <p>
                {tx(
                  "Trage deinen GEMINI_API_KEY in der Server-Konfiguration (seshat.env) ein und starte seshat-server neu. Danach kannst du auf Desktop, Android und iPhone direkt mit deinem Workspace chatten.",
                  "Add GEMINI_API_KEY to your server configuration (seshat.env) and restart seshat-server. You can then chat with your workspace on Desktop, Android, and iPhone.",
                )}
              </p>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => api.openExternalUrl("https://aistudio.google.com/apikey")}
              >
                <ExternalLink size={13} />
                <span>{tx("Gemini API-Key holen", "Get Gemini API key")}</span>
              </button>
            </div>
          ) : messages.length === 0 ? (
            <div className="assistant-empty">
              <div className="assistant-empty-intro">
                <Sparkles size={22} className="assistant-sparkle-icon" />
                <p>
                  {tx(
                    "Frag nach deinen Notizen & Zeitreihen oder lass direkt Facts, Checkboxes und neue Objekte anlegen.",
                    "Ask about your notes & time series, or record facts, checkboxes, and new objects directly.",
                  )}
                </p>
              </div>
              <div className="assistant-starters">
                {starterPrompts.map((prompt) => (
                  <button
                    key={prompt}
                    type="button"
                    className="assistant-starter-chip"
                    onClick={() => handleSend(prompt).catch(() => {})}
                  >
                    {prompt}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            messages.map((msg) => (
              <div key={msg.id} className="assistant-msg" data-role={msg.role}>
                <div className="assistant-bubble">
                  {msg.role === "assistant" ? (
                    <div className="assistant-md">{renderSimpleMarkdown(msg.text)}</div>
                  ) : (
                    <div className="assistant-user-text">{msg.text}</div>
                  )}
                </div>

                {msg.actions && msg.actions.length > 0 && (
                  <div className="assistant-actions-list">
                    {msg.actions.map((act, idx) =>
                      act.entityId ? (
                        <button
                          key={`${msg.id}-act-${idx}`}
                          type="button"
                          className="assistant-action-chip"
                          data-mutated={act.mutated}
                          onClick={() => handleJumpEntity(act.entityId!)}
                          title={tx("Objekt öffnen", "Open object")}
                        >
                          <Zap size={11} />
                          <span>{act.summary}</span>
                        </button>
                      ) : (
                        <span
                          key={`${msg.id}-act-${idx}`}
                          className="assistant-action-chip"
                          data-mutated={act.mutated}
                        >
                          <Zap size={11} />
                          <span>{act.summary}</span>
                        </span>
                      ),
                    )}
                  </div>
                )}
              </div>
            ))
          )}

          {sending && (
            <div className="assistant-msg" data-role="assistant">
              <div className="assistant-bubble assistant-thinking">
                <Loader2 size={15} className="spin" />
                <span>{tx("Denkt nach & nutzt Seshat-Tools…", "Thinking & using Seshat tools…")}</span>
              </div>
            </div>
          )}

          {error && (
            <div className="bday-cal-error" role="alert">
              <AlertCircle size={14} />
              <span>{error}</span>
            </div>
          )}
        </div>

        {isConfigured && (
          <form
            className="assistant-composer"
            onSubmit={(e) => {
              e.preventDefault();
              handleSend().catch(() => {});
            }}
          >
            <textarea
              ref={inputRef}
              className="assistant-input"
              rows={2}
              value={input}
              disabled={sending}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder={tx(
                "Frag Seshat oder diktiere eine Aktion… (Enter zum Senden)",
                "Ask Seshat or dictate an action… (Enter to send)",
              )}
              aria-label={tx("Nachricht an Seshat Assistent", "Message to Seshat Assistant")}
            />
            <button
              type="submit"
              className="btn btn-primary assistant-send-btn"
              disabled={sending || !input.trim()}
              aria-label={tx("Senden", "Send")}
            >
              {sending ? <Loader2 size={16} className="spin" /> : <Send size={16} />}
            </button>
          </form>
        )}
      </aside>
    </div>
  );
}
