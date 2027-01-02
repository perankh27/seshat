import { useCallback, useEffect, useRef, useState } from "react";
import {
  BookmarkPlus,
  ExternalLink,
  MessageSquare,
  Power,
  RefreshCw,
  Send,
  Settings,
  Terminal,
  X,
} from "lucide-react";
import {
  api,
  type RemoteStatusResponse,
  type UpdateRemoteSettingsPayload,
} from "../api";
import { useI18n } from "../i18n";
import type { EntityRefBadge } from "../types";

interface RemoteConsoleDialogProps {
  open: boolean;
  types: EntityRefBadge[];
  onClose: () => void;
  onDataChanged: () => Promise<void> | void;
  onNavigateEntity: (entityId: string) => void;
}

type ConsoleMode = "chat" | "terminal";

interface AnsiSegment {
  text: string;
  fg?: string;
  bg?: string;
  bold?: boolean;
  dim?: boolean;
  italic?: boolean;
  underline?: boolean;
}

const ANSI_FG: Record<number, string> = {
  30: "#1e293b",
  31: "#ef4444",
  32: "#22c55e",
  33: "#eab308",
  34: "#3b82f6",
  35: "#c084fc",
  36: "#06b6d4",
  37: "#e2e8f0",
  90: "#64748b",
  91: "#f87171",
  92: "#4ade80",
  93: "#facc15",
  94: "#60a5fa",
  95: "#d8b4fe",
  96: "#22d3ee",
  97: "#f8fafc",
};

const ANSI_BG: Record<number, string> = {
  40: "#0f172a",
  41: "#7f1d1d",
  42: "#14532d",
  43: "#713f12",
  44: "#1e3a8a",
  45: "#581c87",
  46: "#164e63",
  47: "#cbd5e1",
};

function parseAnsiSegments(input: string): AnsiSegment[] {
  const re = /\x1b\[([0-9;]*)m/g;
  const segments: AnsiSegment[] = [];
  let lastIndex = 0;
  let style: Omit<AnsiSegment, "text"> = {};

  let match: RegExpExecArray | null;
  while ((match = re.exec(input)) !== null) {
    if (match.index > lastIndex) {
      const chunk = input.slice(lastIndex, match.index);
      if (chunk) segments.push({ text: chunk, ...style });
    }
    const raw = match[1];
    const codes = raw ? raw.split(";").map((n) => parseInt(n || "0", 10)) : [0];
    for (const c of codes) {
      if (c === 0) {
        style = {};
      } else if (c === 1) {
        style = { ...style, bold: true };
      } else if (c === 2) {
        style = { ...style, dim: true };
      } else if (c === 3) {
        style = { ...style, italic: true };
      } else if (c === 4) {
        style = { ...style, underline: true };
      } else if (c === 22) {
        style = { ...style, bold: false, dim: false };
      } else if (c === 23) {
        style = { ...style, italic: false };
      } else if (c === 24) {
        style = { ...style, underline: false };
      } else if (c === 39) {
        style = { ...style, fg: undefined };
      } else if (c === 49) {
        style = { ...style, bg: undefined };
      } else if (ANSI_FG[c]) {
        style = { ...style, fg: ANSI_FG[c] };
      } else if (ANSI_BG[c]) {
        style = { ...style, bg: ANSI_BG[c] };
      }
    }
    lastIndex = re.lastIndex;
  }

  if (lastIndex < input.length) {
    segments.push({ text: input.slice(lastIndex), ...style });
  }
  return segments;
}

/** Strip non-SGR escape sequences (cursor movement, OSC titles) for readable display. */
function cleanTerminalStream(chunk: string): string {
  return chunk
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "")
    .replace(/\x1b\[[0-9;?]*[ -/]*[A-LN-Z@-ln-z~]/g, "")
    .replace(/\r/g, "");
}

export function RemoteConsoleDialog({
  open,
  types,
  onClose,
  onDataChanged,
  onNavigateEntity,
}: RemoteConsoleDialogProps) {
  const { tx } = useI18n();
  const [mode, setMode] = useState<ConsoleMode>("chat");
  const [status, setStatus] = useState<RemoteStatusResponse | null>(null);
  const [loadingStatus, setLoadingStatus] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [infoMsg, setInfoMsg] = useState<string | null>(null);
  const [showSettings, setShowSettings] = useState(false);

  const [session, setSession] = useState("agy");
  const [newSessionInput, setNewSessionInput] = useState("");
  const [paneText, setPaneText] = useState("");
  const [promptInput, setPromptInput] = useState("");
  const [sending, setSending] = useState(false);
  const [waking, setWaking] = useState(false);
  const [autoRefresh, setAutoRefresh] = useState(true);

  // KI-Chat logging state
  const [logEntityId, setLogEntityId] = useState<string | null>(null);
  const [autoLog, setAutoLog] = useState(true);
  const [logging, setLogging] = useState(false);

  // Live WebSocket Terminal state
  const [wsConnected, setWsConnected] = useState(false);
  const [termOutput, setTermOutput] = useState("");
  const wsRef = useRef<WebSocket | null>(null);
  const termPreRef = useRef<HTMLPreElement | null>(null);
  const chatPreRef = useRef<HTMLPreElement | null>(null);
  const termInputRef = useRef<HTMLInputElement | null>(null);

  // Settings draft
  const [draft, setDraft] = useState<UpdateRemoteSettingsPayload>({
    host: "",
    sshPort: 22,
    username: "",
    macAddress: "",
    broadcastIp: "255.255.255.255",
    wolPort: 9,
    sshKeyPath: "",
    defaultSession: "agy",
    defaultCommand: "agy",
  });

  const syncDraftFromStatus = useCallback((s: RemoteStatusResponse) => {
    setDraft({
      host: s.host || "",
      sshPort: s.sshPort || 22,
      username: s.username || "",
      macAddress: s.macAddress || "",
      broadcastIp: s.broadcastIp || "255.255.255.255",
      wolPort: s.wolPort || 9,
      sshKeyPath: s.sshKeyPath || "",
      defaultSession: s.defaultSession || "agy",
      defaultCommand: s.defaultCommand || "agy",
    });
  }, []);

  const refreshStatus = useCallback(async () => {
    setLoadingStatus(true);
    setError(null);
    try {
      const s = await api.getRemoteStatus();
      setStatus(s);
      syncDraftFromStatus(s);
      if (s.defaultSession && !session) {
        setSession(s.defaultSession);
      } else if (s.sessions.length > 0 && !s.sessions.some((x) => x.name === session)) {
        setSession(s.defaultSession || s.sessions[0].name);
      }
      if (!s.configured) {
        setShowSettings(true);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoadingStatus(false);
    }
  }, [session, syncDraftFromStatus]);

  const refreshPane = useCallback(async () => {
    if (!status?.configured || !status.online || !session) return;
    try {
      const res = await api.getRemotePane(session, 200);
      setPaneText(res.text);
    } catch {
      // ignore transient errors during auto-poll
    }
  }, [session, status?.configured, status?.online]);

  useEffect(() => {
    if (!open) return;
    void refreshStatus();
  }, [open, refreshStatus]);

  // Auto-poll pane text in Chat mode when online
  useEffect(() => {
    if (!open || mode !== "chat" || !status?.online || !autoRefresh) return;
    void refreshPane();
    const id = window.setInterval(() => {
      void refreshPane();
    }, 3500);
    return () => window.clearInterval(id);
  }, [open, mode, status?.online, autoRefresh, refreshPane]);

  // Scroll chat pane to bottom on update
  useEffect(() => {
    if (chatPreRef.current) {
      chatPreRef.current.scrollTop = chatPreRef.current.scrollHeight;
    }
  }, [paneText]);

  // Scroll terminal output to bottom on update
  useEffect(() => {
    if (termPreRef.current) {
      termPreRef.current.scrollTop = termPreRef.current.scrollHeight;
    }
  }, [termOutput]);

  // Close WebSocket on close / mode switch
  const disconnectTerminal = useCallback(() => {
    if (wsRef.current) {
      wsRef.current.close();
      wsRef.current = null;
    }
    setWsConnected(false);
  }, []);

  useEffect(() => {
    if (!open || mode !== "terminal") {
      disconnectTerminal();
    }
    return () => disconnectTerminal();
  }, [open, mode, disconnectTerminal]);

  const connectTerminal = useCallback(() => {
    disconnectTerminal();
    setTermOutput(tx("Verbinde mit tmux-Session…\n", "Connecting to tmux session…\n"));
    const url = api.getRemoteTerminalWsUrl(session || "agy");
    const ws = new WebSocket(url);
    wsRef.current = ws;
    ws.onopen = () => {
      setWsConnected(true);
      setError(null);
      termInputRef.current?.focus();
    };
    ws.onmessage = (ev) => {
      const text = typeof ev.data === "string" ? ev.data : "";
      if (!text) return;
      if (text.includes("\x1b[2J") || text.includes("\x1b[H\x1b[2J")) {
        setTermOutput(cleanTerminalStream(text));
        return;
      }
      setTermOutput((prev) => {
        const next = prev + cleanTerminalStream(text);
        return next.length > 60_000 ? next.slice(-50_000) : next;
      });
    };
    ws.onerror = () => {
      setError(tx("WebSocket-Terminalverbindung fehlgeschlagen.", "WebSocket terminal connection failed."));
    };
    ws.onclose = () => {
      setWsConnected(false);
      wsRef.current = null;
    };
  }, [disconnectTerminal, session, tx]);

  const sendRawToTerminal = useCallback((data: string) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(data);
      termInputRef.current?.focus();
    }
  }, []);

  const handleWake = async () => {
    setWaking(true);
    setError(null);
    setInfoMsg(null);
    try {
      const res = await api.wakeRemoteHost();
      setInfoMsg(
        tx(
          `Magic Packet gesendet (${res.macAddress} → ${res.broadcastIp}:${res.wolPort}). Warte auf SSH…`,
          `Magic packet sent (${res.macAddress} → ${res.broadcastIp}:${res.wolPort}). Waiting for SSH…`,
        ),
      );
      // Poll status every 3s for up to 60s
      for (let i = 0; i < 20; i++) {
        await new Promise((r) => setTimeout(r, 3000));
        try {
          const s = await api.getRemoteStatus();
          setStatus(s);
          if (s.online) {
            setInfoMsg(tx("PC ist online und per SSH erreichbar ✓", "PC is online and reachable via SSH ✓"));
            break;
          }
        } catch {
          // keep polling
        }
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setWaking(false);
    }
  };

  const handleSaveSettings = async () => {
    setError(null);
    setInfoMsg(null);
    try {
      const s = await api.updateRemoteSettings(draft);
      setStatus(s);
      if (s.defaultSession) setSession(s.defaultSession);
      setShowSettings(false);
      setInfoMsg(tx("Remote-Einstellungen gespeichert ✓", "Remote settings saved ✓"));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const handleCreateOrSwitchSession = async () => {
    const name = newSessionInput.trim();
    if (!name) return;
    setError(null);
    try {
      const res = await api.ensureRemoteSession(name);
      setSession(res.session);
      setNewSessionInput("");
      await refreshStatus();
      setInfoMsg(tx(`Session „${res.session}“ bereit.`, `Session "${res.session}" ready.`));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const appendToKiChatEntity = useCallback(
    async (heading: string, bodyText: string, isCodeBlock = false) => {
      const trimmed = bodyText.trim();
      if (!trimmed) return;
      setLogging(true);
      try {
        const kiType =
          types.find((t) => t.title.toLowerCase() === "ki-chat") ||
          types.find((t) => t.title.toLowerCase().includes("chat")) ||
          types.find((t) => t.title.toLowerCase() === "page") ||
          types[0];
        if (!kiType) {
          throw new Error(tx("Kein Ziel-Typ (KI-Chat) gefunden.", "No target type (KI-Chat) found."));
        }

        let targetId = logEntityId;
        let existingContent: Array<Record<string, unknown>> = [];
        if (targetId) {
          try {
            const detail = await api.getEntityDetail(targetId);
            const rawContent = (detail.entity.docJson as { content?: unknown } | undefined)?.content;
            existingContent = Array.isArray(rawContent)
              ? [...(rawContent as Array<Record<string, unknown>>)]
              : [];
          } catch {
            targetId = null;
          }
        }

        const newNodes: Array<Record<string, unknown>> = [
          {
            type: "heading",
            attrs: { level: 2 },
            content: [{ type: "text", text: heading }],
          },
          isCodeBlock
            ? {
                type: "codeBlock",
                attrs: { language: "text" },
                content: [{ type: "text", text: trimmed }],
              }
            : {
                type: "paragraph",
                content: [{ type: "text", text: trimmed }],
              },
        ];

        if (!targetId) {
          const todayIso = new Date().toISOString().slice(0, 10);
          const created = await api.createEntity({
            kind: "object",
            typeIds: [kiType.id],
            title: `${todayIso} · Remote agy (${session})`,
            icon: "💻",
            docJson: {
              type: "doc",
              content: [
                {
                  type: "blockquote",
                  content: [
                    {
                      type: "paragraph",
                      content: [
                        {
                          type: "text",
                          text: tx(
                            `Remote-Protokoll · Session: ${session} · Host: ${status?.host || "-"}`,
                            `Remote log · Session: ${session} · Host: ${status?.host || "-"}`,
                          ),
                        },
                      ],
                    },
                  ],
                },
                ...newNodes,
              ],
            },
          });
          setLogEntityId(created.id);
        } else {
          await api.updateEntity({
            id: targetId,
            docJson: {
              type: "doc",
              content: [...existingContent, ...newNodes],
            },
          });
        }
        await onDataChanged();
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setLogging(false);
      }
    },
    [logEntityId, onDataChanged, session, status?.host, tx, types],
  );

  const handleSendChat = async () => {
    const text = promptInput.trim();
    if (!text || sending) return;
    setSending(true);
    setError(null);
    setPromptInput("");
    try {
      const res = await api.sendRemoteCommand({
        session,
        text,
        pressEnter: true,
        waitMs: 850,
        lines: 220,
      });
      setPaneText(res.paneText);
      if (autoLog) {
        await appendToKiChatEntity("🧑 Frage", text, false);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setPromptInput(text);
    } finally {
      setSending(false);
    }
  };

  const handleLogCurrentPane = async () => {
    if (!paneText.trim()) return;
    await appendToKiChatEntity(`🤖 agy (${session})`, paneText, true);
    setInfoMsg(tx("Aktuelle Ausgabe ans KI-Chat-Objekt angehängt ✓", "Current output appended to KI-Chat ✓"));
  };

  if (!open) return null;

  const termSegments = parseAnsiSegments(termOutput);

  return (
    <div className="assistant-backdrop" onPointerDown={onClose}>
      <section
        className="remote-console-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={tx("Remote PC & agy Konsole", "Remote PC & agy Console")}
        onPointerDown={(e) => e.stopPropagation()}
      >
        <header className="remote-header">
          <div className="remote-header-left">
            <Terminal size={18} />
            <strong>{tx("Remote PC (agy)", "Remote PC (agy)")}</strong>
            <span
              className="remote-status-pill"
              data-state={
                !status?.configured
                  ? "unconfigured"
                  : status.online
                    ? "online"
                    : "offline"
              }
            >
              {!status?.configured
                ? tx("Nicht konfiguriert", "Unconfigured")
                : status.online
                  ? tx("Online", "Online")
                  : tx("Offline", "Offline")}
            </span>
          </div>
          <div className="remote-header-actions">
            {status?.hasMac && (
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => void handleWake()}
                disabled={waking}
                title={tx("Magic Packet (Wake-on-LAN) senden", "Send Wake-on-LAN magic packet")}
              >
                <Power size={14} />
                <span>{waking ? tx("Wecke…", "Waking…") : tx("Aufwecken", "Wake")}</span>
              </button>
            )}
            <button
              type="button"
              className="icon-btn"
              onClick={() => void refreshStatus()}
              disabled={loadingStatus}
              title={tx("Status aktualisieren", "Refresh status")}
            >
              <RefreshCw size={15} className={loadingStatus ? "spin" : undefined} />
            </button>
            <button
              type="button"
              className="icon-btn"
              onClick={() => setShowSettings((v) => !v)}
              title={tx("Remote-Einstellungen", "Remote settings")}
            >
              <Settings size={15} />
            </button>
            <button type="button" className="icon-btn" onClick={onClose} aria-label={tx("Schließen", "Close")}>
              <X size={16} />
            </button>
          </div>
        </header>

        {showSettings && (
          <div className="remote-settings-panel">
            <div className="remote-settings-grid">
              <label>
                <span>Host / IP</span>
                <input
                  value={draft.host || ""}
                  onChange={(e) => setDraft({ ...draft, host: e.target.value })}
                  placeholder="192.0.2.42"
                />
              </label>
              <label>
                <span>SSH-Port</span>
                <input
                  type="number"
                  value={draft.sshPort ?? 22}
                  onChange={(e) => setDraft({ ...draft, sshPort: Number(e.target.value) || 22 })}
                />
              </label>
              <label>
                <span>SSH-Benutzer</span>
                <input
                  value={draft.username || ""}
                  onChange={(e) => setDraft({ ...draft, username: e.target.value })}
                  placeholder="user"
                />
              </label>
              <label>
                <span>MAC-Adresse (WoL)</span>
                <input
                  value={draft.macAddress || ""}
                  onChange={(e) => setDraft({ ...draft, macAddress: e.target.value })}
                  placeholder="AA:BB:CC:DD:EE:FF"
                />
              </label>
              <label>
                <span>Broadcast-IP</span>
                <input
                  value={draft.broadcastIp || ""}
                  onChange={(e) => setDraft({ ...draft, broadcastIp: e.target.value })}
                  placeholder="192.0.2.255"
                />
              </label>
              <label>
                <span>WoL-Port</span>
                <input
                  type="number"
                  value={draft.wolPort ?? 9}
                  onChange={(e) => setDraft({ ...draft, wolPort: Number(e.target.value) || 9 })}
                />
              </label>
              <label>
                <span>Standard-Session (tmux)</span>
                <input
                  value={draft.defaultSession || ""}
                  onChange={(e) => setDraft({ ...draft, defaultSession: e.target.value })}
                  placeholder="agy"
                />
              </label>
              <label>
                <span>Startbefehl</span>
                <input
                  value={draft.defaultCommand || ""}
                  onChange={(e) => setDraft({ ...draft, defaultCommand: e.target.value })}
                  placeholder="agy"
                />
              </label>
              <label className="remote-settings-wide">
                <span>SSH-Key-Pfad (optional, sonst /data/ssh/id_ed25519)</span>
                <input
                  value={draft.sshKeyPath || ""}
                  onChange={(e) => setDraft({ ...draft, sshKeyPath: e.target.value })}
                  placeholder="/data/ssh/id_ed25519"
                />
              </label>
            </div>
            <div className="remote-settings-actions">
              <button type="button" className="btn btn-primary btn-sm" onClick={() => void handleSaveSettings()}>
                {tx("Speichern", "Save")}
              </button>
            </div>
          </div>
        )}

        <div className="remote-toolbar">
          <div className="remote-mode-tabs" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={mode === "chat"}
              data-active={mode === "chat"}
              onClick={() => setMode("chat")}
            >
              <MessageSquare size={14} />
              <span>{tx("Chat-Modus", "Chat mode")}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === "terminal"}
              data-active={mode === "terminal"}
              onClick={() => setMode("terminal")}
            >
              <Terminal size={14} />
              <span>{tx("Terminal", "Terminal")}</span>
            </button>
          </div>

          <div className="remote-session-bar">
            <select
              value={session}
              onChange={(e) => setSession(e.target.value)}
              aria-label={tx("tmux-Session", "tmux session")}
            >
              {status?.sessions && status.sessions.length > 0 ? (
                status.sessions.map((s) => (
                  <option key={s.name} value={s.name}>
                    {s.name} {s.attached ? "•" : ""}
                  </option>
                ))
              ) : (
                <option value={session || "agy"}>{session || "agy"}</option>
              )}
            </select>
            <input
              className="remote-new-session"
              value={newSessionInput}
              onChange={(e) => setNewSessionInput(e.target.value)}
              placeholder={tx("Neue Session…", "New session…")}
              onKeyDown={(e) => {
                if (e.key === "Enter") void handleCreateOrSwitchSession();
              }}
            />
          </div>
        </div>

        {(error || infoMsg) && (
          <div className={error ? "remote-banner is-err" : "remote-banner is-ok"}>
            {error || infoMsg}
          </div>
        )}

        {mode === "chat" ? (
          <div className="remote-chat-body">
            <div className="remote-log-bar">
              <label className="remote-check">
                <input
                  type="checkbox"
                  checked={autoLog}
                  onChange={(e) => setAutoLog(e.target.checked)}
                />
                <span>{tx("Fragen im KI-Chat protokollieren", "Log prompts to KI-Chat")}</span>
              </label>
              <label className="remote-check">
                <input
                  type="checkbox"
                  checked={autoRefresh}
                  onChange={(e) => setAutoRefresh(e.target.checked)}
                />
                <span>{tx("Live-Vorschau", "Live preview")}</span>
              </label>
              <div className="remote-log-actions">
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => void handleLogCurrentPane()}
                  disabled={logging || !paneText.trim()}
                >
                  <BookmarkPlus size={14} />
                  <span>{tx("Ausgabe anhängen", "Append output")}</span>
                </button>
                {logEntityId && (
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => {
                      onNavigateEntity(logEntityId);
                      onClose();
                    }}
                  >
                    <ExternalLink size={14} />
                    <span>{tx("KI-Chat öffnen", "Open KI-Chat")}</span>
                  </button>
                )}
              </div>
            </div>

            <pre ref={chatPreRef} className="remote-pane-pre">
              {paneText ||
                (status?.online
                  ? tx("Noch keine Ausgabe geladen — sende eine Nachricht oder klicke auf Aktualisieren.", "No output yet — send a prompt or refresh.")
                  : tx("PC ist offline. Klicke oben auf „Aufwecken“ oder konfiguriere Host/MAC über ⚙.", "PC is offline. Click Wake above or configure host/MAC via ⚙."))}
            </pre>

            <div className="remote-prompt-row">
              <textarea
                rows={2}
                value={promptInput}
                onChange={(e) => setPromptInput(e.target.value)}
                placeholder={tx(
                  "Nachricht / Befehl an agy senden (Enter = senden, Shift+Enter = Umbruch)…",
                  "Send prompt / command to agy (Enter = send, Shift+Enter = newline)…",
                )}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    void handleSendChat();
                  }
                }}
              />
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => void handleSendChat()}
                disabled={sending || !promptInput.trim() || !status?.online}
              >
                <Send size={15} />
                <span>{sending ? "…" : tx("Senden", "Send")}</span>
              </button>
            </div>
          </div>
        ) : (
          <div className="remote-terminal-body">
            <div className="remote-terminal-controls">
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={connectTerminal}
                disabled={!status?.configured}
              >
                {wsConnected ? tx("Neu verbinden", "Reconnect") : tx("Verbinden", "Connect")}
              </button>
              {wsConnected && (
                <button type="button" className="btn btn-sm" onClick={disconnectTerminal}>
                  {tx("Trennen", "Disconnect")}
                </button>
              )}
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => {
                  const clean = termOutput.replace(/\x1b\[[0-9;]*m/g, "");
                  void appendToKiChatEntity(`🤖 Terminal (${session})`, clean.slice(-12_000), true);
                }}
                disabled={logging || !termOutput.trim()}
              >
                <BookmarkPlus size={14} />
                <span>{tx("Log in KI-Chat", "Log to KI-Chat")}</span>
              </button>
            </div>

            <pre
              ref={termPreRef}
              className="remote-terminal-screen"
              onClick={() => termInputRef.current?.focus()}
            >
              {termSegments.length === 0
                ? tx("Klicke auf „Verbinden“, um die Live-tmux-Session zu öffnen.", "Click Connect to attach to the live tmux session.")
                : termSegments.map((seg, i) => (
                    <span
                      key={i}
                      style={{
                        color: seg.fg,
                        backgroundColor: seg.bg,
                        fontWeight: seg.bold ? 700 : undefined,
                        opacity: seg.dim ? 0.65 : undefined,
                        fontStyle: seg.italic ? "italic" : undefined,
                        textDecoration: seg.underline ? "underline" : undefined,
                      }}
                    >
                      {seg.text}
                    </span>
                  ))}
            </pre>

            <div className="remote-keybar">
              {[
                { label: "Esc", seq: "\x1b" },
                { label: "Tab", seq: "\t" },
                { label: "Ctrl+C", seq: "\x03" },
                { label: "Ctrl+D", seq: "\x04" },
                { label: "Ctrl+L", seq: "\x0c" },
                { label: "Detach", seq: "\x02d" },
                { label: "↑", seq: "\x1b[A" },
                { label: "↓", seq: "\x1b[B" },
                { label: "←", seq: "\x1b[D" },
                { label: "→", seq: "\x1b[C" },
              ].map((k) => (
                <button
                  key={k.label}
                  type="button"
                  className="remote-key-btn"
                  disabled={!wsConnected}
                  onClick={() => sendRawToTerminal(k.seq)}
                >
                  {k.label}
                </button>
              ))}
            </div>

            <input
              ref={termInputRef}
              className="remote-terminal-input"
              disabled={!wsConnected}
              placeholder={tx(
                "Eingabe tippen und Enter drücken (Sondertasten oben nutzen)…",
                "Type input and press Enter (use special keys above)…",
              )}
              onKeyDown={(e) => {
                if (e.ctrlKey && e.key.length === 1) {
                  const code = e.key.toLowerCase().charCodeAt(0) - 96;
                  if (code >= 1 && code <= 26) {
                    e.preventDefault();
                    sendRawToTerminal(String.fromCharCode(code));
                  }
                  return;
                }
                if (e.key === "Enter") {
                  e.preventDefault();
                  const val = e.currentTarget.value;
                  sendRawToTerminal(val + "\r");
                  e.currentTarget.value = "";
                } else if (e.key === "Escape") {
                  e.preventDefault();
                  sendRawToTerminal("\x1b");
                } else if (e.key === "Tab") {
                  e.preventDefault();
                  sendRawToTerminal("\t");
                } else if (e.key === "ArrowUp") {
                  e.preventDefault();
                  sendRawToTerminal("\x1b[A");
                } else if (e.key === "ArrowDown") {
                  e.preventDefault();
                  sendRawToTerminal("\x1b[B");
                }
              }}
            />
          </div>
        )}
      </section>
    </div>
  );
}
