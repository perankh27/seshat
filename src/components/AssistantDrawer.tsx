import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from "react";
import {
  AlertCircle,
  BookmarkPlus,
  Check,
  ExternalLink,
  Loader2,
  Lock,
  RotateCcw,
  Send,
  ShieldAlert,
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
  activeEntity?: { id: string; title: string; icon: string; isSensitive?: boolean } | null;
  onClose: () => void;
  onSelectEntity: (entityId: string) => void;
  onWorkspaceMutated: () => Promise<void>;
  onOpenSettings?: () => void;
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

    if (
      trimmed.startsWith("|") &&
      trimmed.endsWith("|") &&
      i + 1 < lines.length &&
      /^\|[\s:|-]+\|$/.test(lines[i + 1].trim())
    ) {
      const start = i;
      const parseRow = (line: string): string[] =>
        line
          .trim()
          .replace(/^\|/, "")
          .replace(/\|$/, "")
          .split("|")
          .map((c) => c.trim());
      const headers = parseRow(lines[i]);
      const aligns = parseRow(lines[i + 1]).map((sep) => {
        if (sep.startsWith(":") && sep.endsWith(":")) return "center" as const;
        if (sep.endsWith(":")) return "right" as const;
        return "left" as const;
      });
      i += 2;
      const bodyRows: string[][] = [];
      while (i < lines.length) {
        const t = lines[i].trim();
        if (t.startsWith("|") && t.endsWith("|")) {
          bodyRows.push(parseRow(t));
          i += 1;
        } else {
          break;
        }
      }
      out.push(
        <div key={`tbl-${start}`} className="assistant-md-table-wrap">
          <table className="assistant-md-table">
            <thead>
              <tr>
                {headers.map((h, ci) => (
                  <th key={ci} style={{ textAlign: aligns[ci] ?? "left" }}>
                    {renderInlineMarkdown(h)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {bodyRows.map((row, ri) => (
                <tr key={ri}>
                  {headers.map((_, ci) => (
                    <td key={ci} style={{ textAlign: aligns[ci] ?? "left" }}>
                      {renderInlineMarkdown(row[ci] ?? "")}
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
        (t.startsWith("|") && t.endsWith("|")) ||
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
  onOpenSettings,
}: AssistantDrawerProps) {
  const { locale, tx } = useI18n();
  // Strictly separate chat histories between Standard and Sensitive mode so no sensitive message
  // can ever accidentally leak into a subsequent Standard/Cloud LLM turn!
  const [standardMessages, setStandardMessages] = useState<UiMessage[]>([]);
  const [sensitiveMessages, setSensitiveMessages] = useState<UiMessage[]>([]);
  const [sensitiveMode, setSensitiveMode] = useState(false);
  const [input, setInput] = useState("");
  const [useContext, setUseContext] = useState(true);
  const [sending, setSending] = useState(false);
  const [savingChat, setSavingChat] = useState(false);
  const [savedChatEntity, setSavedChatEntity] = useState<{ id: string; title: string } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const messages = sensitiveMode ? sensitiveMessages : standardMessages;
  const setMessages = sensitiveMode ? setSensitiveMessages : setStandardMessages;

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

  const standardConfigured = Boolean(status?.configured);
  const sensitiveConfigured = Boolean(status?.sensitiveConfigured);
  const isConfigured = sensitiveMode ? sensitiveConfigured : standardConfigured;
  const activeEntityBlocked = Boolean(activeEntity?.isSensitive && !sensitiveMode);

  const starterPrompts = sensitiveMode
    ? [
        tx("Ausgaben diesen Monat nach Kategorie auswerten", "Analyze this month's spending by category"),
        tx("Vergleiche Einnahmen und Ausgaben pro Monat", "Compare monthly income and expenses"),
        tx("Zeige die größten Ausgaben (Überweisungen)", "Show largest expenses (bank transfers)"),
      ]
    : activeEntity && !activeEntityBlocked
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

    const targetSensitive = sensitiveMode;
    const setTargetMessages = targetSensitive ? setSensitiveMessages : setStandardMessages;
    const userMsg: UiMessage = {
      id: `u-${Date.now()}`,
      role: "user",
      text,
    };
    const nextHistory = [...messages, userMsg];
    setTargetMessages(nextHistory);
    setInput("");
    setError(null);
    setSending(true);

    try {
      const shareContext = Boolean(useContext && activeEntity && !activeEntityBlocked);
      const res = await api.chatWithAssistant({
        messages: nextHistory.slice(-16).map((m) => ({ role: m.role, text: m.text })),
        locale,
        activeEntityId: shareContext && activeEntity ? activeEntity.id : null,
        activeEntityTitle: shareContext && activeEntity ? activeEntity.title : null,
        includeSensitive: targetSensitive,
      });

      setTargetMessages((prev) => [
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

  const handleSaveChatAsObject = async () => {
    if (savingChat || messages.length === 0) return;
    setSavingChat(true);
    setError(null);
    setSavedChatEntity(null);
    try {
      const overview = await api.getWorkspaceOverview();
      let chatType = overview.types.find((t) => {
        const lower = t.title.trim().toLowerCase();
        return lower === "ki-chat" || lower === "ai-chat";
      });
      if (!chatType) {
        const createdType = await api.createEntity({
          kind: "type",
          title: "KI-Chat",
          icon: "🤖",
        });
        chatType = {
          id: createdType.id,
          title: createdType.title,
          icon: createdType.icon,
          color: createdType.color,
        };
      }

      const firstUserMsg = messages.find((m) => m.role === "user");
      const todayIso = new Date().toISOString().slice(0, 10);
      const snippet = (firstUserMsg?.text || tx("Unterhaltung", "Conversation"))
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 68);
      const title = `${todayIso} · ${snippet || "KI-Chat"}`;

      const modelLabel = sensitiveMode
        ? `${status?.sensitiveProvider || "ollama"} · ${status?.sensitiveModel || "lokal"}`
        : status?.model || "Seshat Assistent";

      const blocks: Array<Record<string, unknown>> = [
        {
          type: "blockquote",
          content: [
            {
              type: "paragraph",
              content: [
                {
                  type: "text",
                  text: `${tx("Seshat KI-Chat archiviert", "Seshat AI chat archived")} · ${modelLabel}${
                    sensitiveMode ? ` · ${tx("Sensible Daten (Privat)", "Sensitive Data (Private)")}` : ""
                  }`,
                },
              ],
            },
          ],
        },
      ];

      for (const msg of messages) {
        blocks.push({
          type: "heading",
          attrs: { level: 2 },
          content: [
            {
              type: "text",
              text: msg.role === "user" ? tx("🧑 Frage", "🧑 Question") : tx("🤖 Antwort", "🤖 Answer"),
            },
          ],
        });
        const paras = msg.text.replace(/\r\n/g, "\n").split(/\n{2,}/);
        for (const p of paras) {
          const trimmed = p.trim();
          if (!trimmed) continue;
          blocks.push({
            type: "paragraph",
            content: [{ type: "text", text: trimmed }],
          });
        }
      }

      const created = await api.createEntity({
        kind: "object",
        title,
        icon: chatType.icon || "🤖",
        typeIds: [chatType.id],
        docJson: { type: "doc", content: blocks },
      });

      // Set Datum, Jahr, Monat, and Sensible Daten (if sensitiveMode) when predicates exist
      const preds = overview.predicates;
      const now = new Date();
      const monthNamesDe = [
        "Januar", "Februar", "März", "April", "Mai", "Juni",
        "Juli", "August", "September", "Oktober", "November", "Dezember",
      ];
      const findPred = (names: string[]) =>
        preds.find((p) => names.includes(p.title.trim().toLowerCase()));

      const datePred = findPred(["datum", "date"]);
      if (datePred) {
        await api.recordFact({ subjectId: created.id, predicateId: datePred.id, valueText: todayIso }).catch(() => {});
      }
      const yearPred = findPred(["jahr", "year"]);
      if (yearPred) {
        await api.recordFact({ subjectId: created.id, predicateId: yearPred.id, valueText: String(now.getFullYear()) }).catch(() => {});
      }
      const monthPred = findPred(["monat", "month"]);
      if (monthPred) {
        await api
          .recordFact({
            subjectId: created.id,
            predicateId: monthPred.id,
            valueText: monthNamesDe[now.getMonth()] || String(now.getMonth() + 1),
          })
          .catch(() => {});
      }
      if (sensitiveMode) {
        const sensPred = preds.find((p) => p.id === "pred_sensitive" || p.title.trim().toLowerCase() === "sensible daten");
        if (sensPred) {
          await api.recordFact({ subjectId: created.id, predicateId: sensPred.id, valueBool: true }).catch(() => {});
        }
      }

      await onWorkspaceMutated();
      setSavedChatEntity({ id: created.id, title: created.title });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingChat(false);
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
            {sensitiveMode ? (
              <Lock size={17} style={{ color: "#ef4444" }} />
            ) : (
              <Sparkles size={17} className="assistant-sparkle-icon" />
            )}
            <div>
              <div className="assistant-title-text">
                {sensitiveMode
                  ? tx("Sensible Daten (Privat)", "Sensitive Data (Private)")
                  : tx("Seshat Assistent", "Seshat Assistant")}
              </div>
              <div className="assistant-subtitle">
                {sensitiveMode
                  ? sensitiveConfigured
                    ? `${status?.sensitiveProvider || "ollama"} · ${status?.sensitiveModel || "qwen2.5:7b"}`
                    : tx("Lokales Modell nicht eingerichtet", "Local model not configured")
                  : status?.model || "gemini-3.5-flash-lite"}
              </div>
            </div>
          </div>

          <div className="assistant-header-actions">
            {messages.length > 0 && (
              <>
                <button
                  type="button"
                  className="icon-btn"
                  disabled={savingChat || sending}
                  onClick={() => handleSaveChatAsObject().catch(() => {})}
                  title={tx("Chat als KI-Chat-Objekt archivieren", "Archive chat as AI-Chat object")}
                  aria-label={tx("Chat als Objekt speichern", "Save chat as object")}
                >
                  {savingChat ? <Loader2 size={15} className="spin" /> : <BookmarkPlus size={15} />}
                </button>
                <button
                  type="button"
                  className="icon-btn"
                  onClick={() => {
                    setMessages([]);
                    setError(null);
                    setSavedChatEntity(null);
                  }}
                  title={tx("Neuer Chat", "New chat")}
                  aria-label={tx("Neuer Chat", "New chat")}
                >
                  <RotateCcw size={15} />
                </button>
              </>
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

        <div
          className="assistant-mode-bar"
          style={{
            display: "flex",
            gap: "0.35rem",
            padding: "0.45rem 0.75rem",
            borderBottom: "1px solid var(--border)",
            background: "var(--surface-2)",
          }}
        >
          <button
            type="button"
            className="btn btn-sm"
            disabled={sending}
            onClick={() => {
              setSensitiveMode(false);
              setError(null);
            }}
            style={{
              flex: 1,
              justifyContent: "center",
              background: !sensitiveMode ? "var(--accent-soft)" : "transparent",
              borderColor: !sensitiveMode ? "var(--accent)" : "var(--border)",
              fontWeight: !sensitiveMode ? 650 : 500,
            }}
          >
            <Sparkles size={13} />
            <span>{tx("Standard", "Standard")}</span>
          </button>
          <button
            type="button"
            className="btn btn-sm"
            disabled={sending}
            onClick={() => {
              setSensitiveMode(true);
              setError(null);
            }}
            style={{
              flex: 1,
              justifyContent: "center",
              background: sensitiveMode ? "rgba(239, 68, 68, 0.14)" : "transparent",
              borderColor: sensitiveMode ? "#ef4444" : "var(--border)",
              color: sensitiveMode ? "#ef4444" : undefined,
              fontWeight: sensitiveMode ? 650 : 500,
            }}
          >
            <Lock size={13} />
            <span>{tx("Sensible Daten", "Sensitive Data")}</span>
          </button>
        </div>

        {activeEntity && activeEntityBlocked && (
          <div
            className="assistant-context-bar"
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: "0.5rem",
              fontSize: "0.78rem",
              color: "#ef4444",
            }}
          >
            <span style={{ display: "inline-flex", alignItems: "center", gap: "0.35rem" }}>
              <ShieldAlert size={14} />
              <span>
                {tx(
                  "Aktuelles Objekt ist sensibel (für Standard-KI gesperrt).",
                  "Current object is sensitive (blocked from standard AI).",
                )}
              </span>
            </span>
            {sensitiveConfigured && (
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => setSensitiveMode(true)}
              >
                <Lock size={12} />
                <span>{tx("Lokal öffnen", "Switch to local")}</span>
              </button>
            )}
          </div>
        )}

        {activeEntity && !activeEntityBlocked && isConfigured && (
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
              {sensitiveMode ? (
                <>
                  <Lock size={24} style={{ color: "#ef4444" }} />
                  <strong>{tx("Lokale KI für sensible Daten nicht eingerichtet", "Local AI for sensitive data not configured")}</strong>
                  <p>
                    {tx(
                      "Richte unter Einstellungen → Sensible Daten (KI) dein lokales Modell ein (z. B. Ollama unter http://ollama:11434/v1 mit qwen2.5:7b). Aus Datenschutzgründen greift die Standard-KI niemals auf sensible Daten zu.",
                      "Configure your local model under Settings → Sensitive Data (AI) (e.g. Ollama at http://ollama:11434/v1 with qwen2.5:7b). For privacy, the standard AI never accesses sensitive data.",
                    )}
                  </p>
                  {onOpenSettings && (
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={() => {
                        onClose();
                        onOpenSettings();
                      }}
                    >
                      <Lock size={13} />
                      <span>{tx("Einstellungen öffnen", "Open settings")}</span>
                    </button>
                  )}
                </>
              ) : (
                <>
                  <Sparkles size={24} className="assistant-sparkle-icon" />
                  <strong>{tx("KI-Assistent noch nicht eingerichtet", "AI Assistant not configured yet")}</strong>
                  <p>
                    {tx(
                      "Konfiguriere einen KI-Anbieter unter Einstellungen → KI-Assistent (oder GEMINI_API_KEY in seshat.env), um direkt mit deinem Workspace zu chatten.",
                      "Configure an AI provider under Settings → AI Assistant (or GEMINI_API_KEY in seshat.env) to chat directly with your workspace.",
                    )}
                  </p>
                  <div style={{ display: "flex", gap: "0.45rem", flexWrap: "wrap", justifyContent: "center" }}>
                    {onOpenSettings && (
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        onClick={() => {
                          onClose();
                          onOpenSettings();
                        }}
                      >
                        <Sparkles size={13} />
                        <span>{tx("Einstellungen öffnen", "Open settings")}</span>
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => api.openExternalUrl("https://aistudio.google.com/apikey")}
                    >
                      <ExternalLink size={13} />
                      <span>{tx("Gemini API-Key holen", "Get Gemini API key")}</span>
                    </button>
                  </div>
                </>
              )}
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

          {savedChatEntity && (
            <div
              className="bday-cal-feedback"
              role="status"
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: "0.5rem",
              }}
            >
              <span style={{ display: "inline-flex", alignItems: "center", gap: "0.35rem" }}>
                <Check size={14} />
                <span>{tx("Chat archiviert:", "Chat archived:")} {savedChatEntity.title}</span>
              </span>
              <button
                type="button"
                className="link-btn"
                onClick={() => handleJumpEntity(savedChatEntity.id)}
              >
                {tx("Öffnen →", "Open →")}
              </button>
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
