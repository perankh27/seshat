import { useEffect, useMemo, useState, type FormEvent } from "react";
import {
  AlertCircle,
  Calendar,
  Check,
  Loader2,
  PlugZap,
  RefreshCw,
  Sparkles,
  Trash2,
} from "lucide-react";
import { api } from "../api";
import { useI18n } from "../i18n";
import type {
  AiModelOption,
  IntegrationTestResult,
  PublicServerSettings,
  UpdateServerSettingsInput,
} from "../types";
import { ModalDialog } from "./ModalDialog";

interface SettingsDialogProps {
  open: boolean;
  onClose: () => void;
  onSaved?: () => void;
}

type SettingsTab = "ai" | "caldav";

const CUSTOM_MODEL_SENTINEL = "__custom__";

const AI_PROVIDER_PRESETS: Record<
  string,
  {
    labelDe: string;
    labelEn: string;
    defaultModel: string;
    defaultBaseUrl: string;
    needsKey: boolean;
    showBaseUrl: boolean;
    models: AiModelOption[];
  }
> = {
  gemini: {
    labelDe: "Google Gemini API",
    labelEn: "Google Gemini API",
    defaultModel: "gemini-3.5-flash-lite",
    defaultBaseUrl: "",
    needsKey: true,
    showBaseUrl: false,
    models: [
      { id: "gemini-4-helium", label: "Gemini 4 Helium (Empfohlen · schnell & stark)" },
      { id: "gemini-4-neon", label: "Gemini 4 Neon (Flaggschiff · tiefes Reasoning)" },
      { id: "gemini-4-carbon", label: "Gemini 4 Carbon (Frontier)" },
      { id: "gemini-3.8-flash", label: "Gemini 3.8 Flash (schnell & modern)" },
      { id: "gemini-3.5-flash", label: "Gemini 3.5 Flash" },
      { id: "gemini-3.5-flash-lite", label: "Gemini 3.5 Flash-Lite (ultra-günstig / Free Tier)" },
      { id: "gemini-2.5-pro", label: "Gemini 2.5 Pro" },
      { id: "gemini-2.5-flash", label: "Gemini 2.5 Flash" },
    ],
  },
  openai: {
    labelDe: "OpenAI (ChatGPT API)",
    labelEn: "OpenAI (ChatGPT API)",
    defaultModel: "gpt-4o-mini",
    defaultBaseUrl: "https://api.openai.com/v1",
    needsKey: true,
    showBaseUrl: true,
    models: [
      { id: "gpt-4o-mini", label: "GPT-4o mini (schnell & günstig)" },
      { id: "gpt-4o", label: "GPT-4o" },
      { id: "gpt-4.1-mini", label: "GPT-4.1 mini" },
      { id: "gpt-4.1", label: "GPT-4.1" },
      { id: "o3-mini", label: "o3-mini (Reasoning)" },
    ],
  },
  openrouter: {
    labelDe: "OpenRouter (alle Modelle)",
    labelEn: "OpenRouter (all models)",
    defaultModel: "google/gemini-2.5-flash",
    defaultBaseUrl: "https://openrouter.ai/api/v1",
    needsKey: true,
    showBaseUrl: true,
    models: [
      { id: "google/gemini-2.5-flash", label: "Gemini 2.5 Flash (OpenRouter)" },
      { id: "google/gemini-2.5-pro", label: "Gemini 2.5 Pro (OpenRouter)" },
      { id: "anthropic/claude-sonnet-4", label: "Claude Sonnet 4 (OpenRouter)" },
      { id: "openai/gpt-4o-mini", label: "GPT-4o mini (OpenRouter)" },
    ],
  },
  ollama: {
    labelDe: "Ollama (lokal & privat)",
    labelEn: "Ollama (local & private)",
    defaultModel: "llama3.2",
    defaultBaseUrl: "http://localhost:11434/v1",
    needsKey: false,
    showBaseUrl: true,
    models: [
      { id: "llama3.2", label: "Llama 3.2" },
      { id: "qwen2.5", label: "Qwen 2.5" },
      { id: "gemma3", label: "Gemma 3" },
      { id: "mistral", label: "Mistral" },
    ],
  },
  anthropic: {
    labelDe: "Anthropic Claude API",
    labelEn: "Anthropic Claude API",
    defaultModel: "claude-sonnet-4-20250514",
    defaultBaseUrl: "https://api.anthropic.com",
    needsKey: true,
    showBaseUrl: false,
    models: [
      { id: "claude-sonnet-4-20250514", label: "Claude Sonnet 4" },
      { id: "claude-3-7-sonnet-latest", label: "Claude 3.7 Sonnet" },
      { id: "claude-3-5-haiku-latest", label: "Claude 3.5 Haiku (schnell)" },
    ],
  },
  custom: {
    labelDe: "Benutzerdefiniert (OpenAI-kompatibel)",
    labelEn: "Custom (OpenAI-compatible)",
    defaultModel: "gpt-4o-mini",
    defaultBaseUrl: "",
    needsKey: false,
    showBaseUrl: true,
    models: [],
  },
};

export function SettingsDialog({ open, onClose, onSaved }: SettingsDialogProps) {
  const { tx } = useI18n();
  const [tab, setTab] = useState<SettingsTab>("ai");
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState<"ai" | "caldav" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saveNotice, setSaveNotice] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<IntegrationTestResult | null>(null);
  const [loaded, setLoaded] = useState<PublicServerSettings | null>(null);

  // AI fields
  const [aiProvider, setAiProvider] = useState("gemini");
  const [aiModel, setAiModel] = useState("");
  const [aiBaseUrl, setAiBaseUrl] = useState("");
  const [aiApiKey, setAiApiKey] = useState("");
  const [clearAiKey, setClearAiKey] = useState(false);
  const [liveModels, setLiveModels] = useState<AiModelOption[]>([]);
  const [loadingModels, setLoadingModels] = useState(false);
  const [customModelMode, setCustomModelMode] = useState(false);

  // CalDAV fields
  const [calMode, setCalMode] = useState<"nextcloud" | "custom">("nextcloud");
  const [calBaseUrl, setCalBaseUrl] = useState("");
  const [calPublicUrl, setCalPublicUrl] = useState("");
  const [calUsername, setCalUsername] = useState("");
  const [calPassword, setCalPassword] = useState("");
  const [clearCalPassword, setClearCalPassword] = useState(false);
  const [calCalendar, setCalCalendar] = useState("personal");
  const [calCalendarLabel, setCalCalendarLabel] = useState("Persönlich");
  const [calTasksCalendar, setCalTasksCalendar] = useState("aufgaben");
  const [calEventsUrl, setCalEventsUrl] = useState("");
  const [calTasksUrl, setCalTasksUrl] = useState("");
  const [calWebTasksUrl, setCalWebTasksUrl] = useState("");
  const [calWebCalendarUrl, setCalWebCalendarUrl] = useState("");
  const [calSeshatPublicUrl, setCalSeshatPublicUrl] = useState("");
  const [calSyncInterval, setCalSyncInterval] = useState("900");

  const hydrateFromServer = (data: PublicServerSettings) => {
    setLoaded(data);
    setAiProvider(data.ai.provider || "gemini");
    setAiModel(data.ai.model || "");
    setAiBaseUrl(data.ai.baseUrl || "");
    setAiApiKey("");
    setClearAiKey(false);

    setCalMode(data.caldav.mode === "custom" ? "custom" : "nextcloud");
    setCalBaseUrl(data.caldav.baseUrl || "");
    setCalPublicUrl(data.caldav.publicUrl || "");
    setCalUsername(data.caldav.username || "");
    setCalPassword("");
    setClearCalPassword(false);
    setCalCalendar(data.caldav.calendar || "personal");
    setCalCalendarLabel(data.caldav.calendarLabel || "Persönlich");
    setCalTasksCalendar(data.caldav.tasksCalendar || "aufgaben");
    setCalEventsUrl(data.caldav.eventsCalendarUrl || "");
    setCalTasksUrl(data.caldav.tasksCalendarUrl || "");
    setCalWebTasksUrl(data.caldav.webTasksUrl || "");
    setCalWebCalendarUrl(data.caldav.webCalendarUrl || "");
    setCalSeshatPublicUrl(data.caldav.seshatPublicUrl || "");
    setCalSyncInterval(String(data.caldav.syncIntervalSecs || 900));
  };

  useEffect(() => {
    if (!open) return;
    setError(null);
    setSaveNotice(null);
    setTestResult(null);
    setLoading(true);
    api
      .getServerSettings()
      .then(hydrateFromServer)
      .catch((err) => {
        setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => setLoading(false));
  }, [open]);

  const handleProviderChange = (nextProvider: string) => {
    setAiProvider(nextProvider);
    setLiveModels([]);
    setCustomModelMode(nextProvider === "custom");
    const preset = AI_PROVIDER_PRESETS[nextProvider];
    if (preset) {
      setAiModel(preset.defaultModel);
      setAiBaseUrl(preset.defaultBaseUrl);
    }
    setTestResult(null);
  };

  const buildDraftPayload = (): UpdateServerSettingsInput => {
    const intervalNum = Math.max(30, Number.parseInt(calSyncInterval, 10) || 900);
    return {
      ai: {
        provider: aiProvider,
        model: aiModel.trim(),
        baseUrl: aiBaseUrl.trim(),
        apiKey: aiApiKey.trim() || undefined,
        clearApiKey: clearAiKey,
      },
      caldav: {
        mode: calMode,
        baseUrl: calBaseUrl.trim(),
        publicUrl: calPublicUrl.trim(),
        username: calUsername.trim(),
        password: calPassword.trim() || undefined,
        clearPassword: clearCalPassword,
        calendar: calCalendar.trim(),
        calendarLabel: calCalendarLabel.trim(),
        tasksCalendar: calTasksCalendar.trim(),
        eventsCalendarUrl: calEventsUrl.trim(),
        tasksCalendarUrl: calTasksUrl.trim(),
        webTasksUrl: calWebTasksUrl.trim(),
        webCalendarUrl: calWebCalendarUrl.trim(),
        seshatPublicUrl: calSeshatPublicUrl.trim(),
        syncIntervalSecs: intervalNum,
      },
    };
  };

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    if (saving) return;
    setSaving(true);
    setError(null);
    setSaveNotice(null);
    setTestResult(null);
    try {
      const updated = await api.updateServerSettings(buildDraftPayload());
      hydrateFromServer(updated);
      setSaveNotice(tx("Einstellungen auf dem Server gespeichert.", "Settings saved on server."));
      onSaved?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleTest = async (kind: "ai" | "caldav") => {
    setTesting(kind);
    setError(null);
    setTestResult(null);
    try {
      const res = await api.testServerIntegration(kind, buildDraftPayload());
      setTestResult(res);
    } catch (err) {
      setTestResult({
        ok: false,
        message: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setTesting(null);
    }
  };

  const handleFetchModels = async () => {
    if (loadingModels) return;
    setLoadingModels(true);
    setError(null);
    try {
      const models = await api.listAiModels(buildDraftPayload());
      setLiveModels(models);
      if (models.length > 0 && customModelMode && models.some((m) => m.id === aiModel.trim())) {
        setCustomModelMode(false);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoadingModels(false);
    }
  };

  const activePreset = AI_PROVIDER_PRESETS[aiProvider] ?? AI_PROVIDER_PRESETS.gemini;

  const modelOptions = useMemo(() => {
    const merged: AiModelOption[] = [];
    const seen = new Set<string>();
    for (const m of activePreset.models) {
      if (!seen.has(m.id)) {
        seen.add(m.id);
        merged.push(m);
      }
    }
    for (const m of liveModels) {
      if (!seen.has(m.id)) {
        seen.add(m.id);
        merged.push(m);
      }
    }
    return merged;
  }, [activePreset.models, liveModels]);

  const trimmedModel = aiModel.trim();
  const isModelInOptions =
    trimmedModel === "" || modelOptions.some((m) => m.id === trimmedModel);
  const showCustomModelInput =
    customModelMode || modelOptions.length === 0 || !isModelInOptions;

  return (
    <ModalDialog
      open={open}
      onClose={onClose}
      title={tx("Einstellungen & Integrationen", "Settings & Integrations")}
    >
      <form onSubmit={handleSave}>
        <div className="dialog-body">
          <div className="entity-tabs" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={tab === "ai"}
              className="entity-tab"
              data-active={tab === "ai"}
              onClick={() => {
                setTab("ai");
                setTestResult(null);
              }}
            >
              <Sparkles size={15} />
              <span>{tx("KI-Assistent", "AI Assistant")}</span>
              {loaded?.ai.configured && <span className="entity-tab-count">✓</span>}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "caldav"}
              className="entity-tab"
              data-active={tab === "caldav"}
              onClick={() => {
                setTab("caldav");
                setTestResult(null);
              }}
            >
              <Calendar size={15} />
              <span>{tx("Kalender & Aufgaben (CalDAV)", "Calendar & Tasks (CalDAV)")}</span>
              {loaded?.caldav.configured && <span className="entity-tab-count">✓</span>}
            </button>
          </div>

          {error && (
            <div className="bday-cal-error" role="alert">
              <AlertCircle size={14} />
              <span>{error}</span>
            </div>
          )}

          {saveNotice && (
            <div className="bday-cal-feedback" role="status">
              <Check size={14} />
              <span>{saveNotice}</span>
            </div>
          )}

          {testResult && (
            <div
              className={testResult.ok ? "bday-cal-feedback" : "bday-cal-error"}
              role="status"
            >
              {testResult.ok ? <Check size={14} /> : <AlertCircle size={14} />}
              <span>{testResult.message}</span>
            </div>
          )}

          {loading ? (
            <div className="empty-state">
              <Loader2 size={16} className="spin" /> {tx("Lade Einstellungen…", "Loading settings…")}
            </div>
          ) : tab === "ai" ? (
            <div className="form-grid">
              <div className="field field-full">
                <label htmlFor="set-ai-provider">{tx("KI-Anbieter / Schnittstelle", "AI Provider / Interface")}</label>
                <select
                  id="set-ai-provider"
                  className="select"
                  value={aiProvider}
                  onChange={(e) => handleProviderChange(e.target.value)}
                >
                  {Object.entries(AI_PROVIDER_PRESETS).map(([id, preset]) => (
                    <option key={id} value={id}>
                      {tx(preset.labelDe, preset.labelEn)}
                    </option>
                  ))}
                </select>
              </div>

              <div className="field">
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "0.4rem" }}>
                  <label htmlFor="set-ai-model">{tx("Modell", "Model")}</label>
                  <button
                    type="button"
                    className="link-btn"
                    disabled={loadingModels}
                    onClick={handleFetchModels}
                    title={tx(
                      "Verfügbare Modelle live vom Anbieter laden",
                      "Load available models live from provider",
                    )}
                    style={{ display: "inline-flex", alignItems: "center", gap: "0.25rem", fontSize: "0.75rem" }}
                  >
                    <RefreshCw size={12} className={loadingModels ? "spin" : undefined} />
                    <span>
                      {loadingModels
                        ? tx("Lädt…", "Loading…")
                        : liveModels.length > 0
                          ? tx(`Alle geladen (${modelOptions.length})`, `Loaded (${modelOptions.length})`)
                          : tx("Live-Liste laden", "Load live list")}
                    </span>
                  </button>
                </div>
                {showCustomModelInput ? (
                  <div style={{ display: "flex", gap: "0.35rem" }}>
                    <input
                      id="set-ai-model"
                      className="input"
                      style={{ flex: 1, minInlineSize: 0 }}
                      value={aiModel}
                      onChange={(e) => {
                        setAiModel(e.target.value);
                        setTestResult(null);
                      }}
                      placeholder={activePreset.defaultModel}
                    />
                    {modelOptions.length > 0 && (
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => {
                          setCustomModelMode(false);
                          if (!modelOptions.some((m) => m.id === aiModel.trim())) {
                            setAiModel(modelOptions[0].id);
                            setTestResult(null);
                          }
                        }}
                      >
                        {tx("Liste", "List")}
                      </button>
                    )}
                  </div>
                ) : (
                  <select
                    id="set-ai-model"
                    className="select"
                    value={trimmedModel || activePreset.defaultModel}
                    onChange={(e) => {
                      const next = e.target.value;
                      if (next === CUSTOM_MODEL_SENTINEL) {
                        setCustomModelMode(true);
                        return;
                      }
                      setAiModel(next);
                      setTestResult(null);
                    }}
                  >
                    {modelOptions.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.label}
                      </option>
                    ))}
                    <option value={CUSTOM_MODEL_SENTINEL}>
                      {tx("✏️ Eigenes Modell eingeben…", "✏️ Enter custom model…")}
                    </option>
                  </select>
                )}
              </div>

              <div className="field">
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                  <label htmlFor="set-ai-key">
                    {activePreset.needsKey
                      ? tx("API-Key", "API Key")
                      : tx("API-Key (optional)", "API Key (optional)")}
                  </label>
                  {loaded?.ai.hasApiKey && !clearAiKey && (
                    <span className="mode-badge">{tx("Gespeichert ✓", "Saved ✓")}</span>
                  )}
                </div>
                <input
                  id="set-ai-key"
                  className="input"
                  type="password"
                  autoComplete="new-password"
                  value={aiApiKey}
                  onChange={(e) => {
                    setAiApiKey(e.target.value);
                    setClearAiKey(false);
                  }}
                  placeholder={
                    loaded?.ai.hasApiKey && !clearAiKey
                      ? tx("Leer lassen zum Beibehalten…", "Leave empty to keep existing…")
                      : tx("Neuen API-Key eingeben…", "Enter API key…")
                  }
                />
                {loaded?.ai.hasApiKey && (
                  <button
                    type="button"
                    className="new-ent-inline-link"
                    style={{ marginBlockStart: "0.2rem", alignSelf: "flex-start" }}
                    onClick={() => {
                      setClearAiKey((v) => !v);
                      setAiApiKey("");
                    }}
                  >
                    <Trash2 size={11} />
                    <span>
                      {clearAiKey
                        ? tx("Key wird beim Speichern entfernt", "Key will be cleared on save")
                        : tx("Gespeicherten Key entfernen", "Clear saved key")}
                    </span>
                  </button>
                )}
              </div>

              {activePreset.showBaseUrl && (
                <div className="field field-full">
                  <label htmlFor="set-ai-baseurl">{tx("API Base-URL (OpenAI-kompatibel)", "API Base URL (OpenAI-compatible)")}</label>
                  <input
                    id="set-ai-baseurl"
                    className="input"
                    value={aiBaseUrl}
                    onChange={(e) => setAiBaseUrl(e.target.value)}
                    placeholder={activePreset.defaultBaseUrl || "http://192.168.1.10:11434/v1"}
                  />
                </div>
              )}

              <div className="field field-full" style={{ fontSize: "0.78rem", color: "var(--text-muted)" }}>
                {tx(
                  "Alle 10 Seshat-Tools (Suche, Objekte, Notizen, Facts, Journal, Kalender) funktionieren mit jedem gewählten Anbieter. Speichern wirkt sofort ohne Server-Neustart.",
                  "All 10 Seshat tools (search, objects, notes, facts, journal, calendar) work with any provider. Changes take effect immediately without restarting the server.",
                )}
              </div>
            </div>
          ) : (
            <div className="form-grid">
              <div className="field field-full">
                <label htmlFor="set-cal-mode">{tx("CalDAV-Typ", "CalDAV Mode")}</label>
                <select
                  id="set-cal-mode"
                  className="select"
                  value={calMode}
                  onChange={(e) => setCalMode(e.target.value === "custom" ? "custom" : "nextcloud")}
                >
                  <option value="nextcloud">Nextcloud / OwnCloud</option>
                  <option value="custom">
                    {tx(
                      "Allgemeines CalDAV (Radicale, Baïkal, Fastmail, Mailbox.org, Posteo, Synology, iCloud…)",
                      "Generic CalDAV (Radicale, Baïkal, Fastmail, Mailbox.org, Posteo, Synology, iCloud…)",
                    )}
                  </option>
                </select>
              </div>

              {calMode === "nextcloud" ? (
                <>
                  <div className="field field-full">
                    <label htmlFor="set-cal-baseurl">{tx("Nextcloud Server-URL", "Nextcloud Server URL")}</label>
                    <input
                      id="set-cal-baseurl"
                      className="input"
                      value={calBaseUrl}
                      onChange={(e) => setCalBaseUrl(e.target.value)}
                      placeholder="https://cloud.example.com"
                    />
                  </div>
                  <div className="field">
                    <label htmlFor="set-cal-slug">{tx("Termin-Kalender (Slug)", "Events Calendar (Slug)")}</label>
                    <input
                      id="set-cal-slug"
                      className="input"
                      value={calCalendar}
                      onChange={(e) => setCalCalendar(e.target.value)}
                      placeholder="personal"
                    />
                  </div>
                  <div className="field">
                    <label htmlFor="set-cal-tasks-slug">{tx("Aufgaben-Liste (Slug)", "Tasks List (Slug)")}</label>
                    <input
                      id="set-cal-tasks-slug"
                      className="input"
                      value={calTasksCalendar}
                      onChange={(e) => setCalTasksCalendar(e.target.value)}
                      placeholder="aufgaben"
                    />
                  </div>
                </>
              ) : (
                <>
                  <div className="field field-full">
                    <label htmlFor="set-cal-events-url">
                      {tx("CalDAV Termin-Kalender-URL (für Geburtstage / VEVENT)", "CalDAV Events Collection URL (VEVENT)")}
                    </label>
                    <input
                      id="set-cal-events-url"
                      className="input"
                      value={calEventsUrl}
                      onChange={(e) => setCalEventsUrl(e.target.value)}
                      placeholder="https://dav.example.com/user/calendar/"
                    />
                  </div>
                  <div className="field field-full">
                    <label htmlFor="set-cal-tasks-url">
                      {tx("CalDAV Aufgaben-Kalender-URL (für VTODO & @-Checkboxen)", "CalDAV Tasks Collection URL (VTODO & @-checkboxes)")}
                    </label>
                    <input
                      id="set-cal-tasks-url"
                      className="input"
                      value={calTasksUrl}
                      onChange={(e) => setCalTasksUrl(e.target.value)}
                      placeholder="https://dav.example.com/user/tasks/"
                    />
                  </div>
                </>
              )}

              <div className="field">
                <label htmlFor="set-cal-user">{tx("Benutzername", "Username")}</label>
                <input
                  id="set-cal-user"
                  className="input"
                  value={calUsername}
                  onChange={(e) => setCalUsername(e.target.value)}
                  placeholder="username"
                />
              </div>

              <div className="field">
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                  <label htmlFor="set-cal-pass">{tx("App-Passwort", "App Password")}</label>
                  {loaded?.caldav.hasPassword && !clearCalPassword && (
                    <span className="mode-badge">{tx("Gespeichert ✓", "Saved ✓")}</span>
                  )}
                </div>
                <input
                  id="set-cal-pass"
                  className="input"
                  type="password"
                  autoComplete="new-password"
                  value={calPassword}
                  onChange={(e) => {
                    setCalPassword(e.target.value);
                    setClearCalPassword(false);
                  }}
                  placeholder={
                    loaded?.caldav.hasPassword && !clearCalPassword
                      ? tx("Leer lassen zum Beibehalten…", "Leave empty to keep existing…")
                      : tx("App-Passwort eingeben…", "Enter app password…")
                  }
                />
              </div>

              <div className="field">
                <label htmlFor="set-cal-label">{tx("Anzeigename", "Display label")}</label>
                <input
                  id="set-cal-label"
                  className="input"
                  value={calCalendarLabel}
                  onChange={(e) => setCalCalendarLabel(e.target.value)}
                  placeholder={tx("Persönlich", "Personal")}
                />
              </div>

              <div className="field">
                <label htmlFor="set-cal-interval">{tx("Auto-Sync-Intervall (Sek.)", "Auto-sync interval (sec)")}</label>
                <input
                  id="set-cal-interval"
                  className="input"
                  type="number"
                  min={30}
                  value={calSyncInterval}
                  onChange={(e) => setCalSyncInterval(e.target.value)}
                />
              </div>

              <div className="field field-full">
                <label htmlFor="set-cal-seshat-url">{tx("Öffentliche Seshat-URL (optional, für Rücklinks in Aufgaben)", "Public Seshat URL (optional, for backlinks in tasks)")}</label>
                <input
                  id="set-cal-seshat-url"
                  className="input"
                  value={calSeshatPublicUrl}
                  onChange={(e) => setCalSeshatPublicUrl(e.target.value)}
                  placeholder="https://seshat.example.com"
                />
              </div>

              {calMode === "custom" && (
                <>
                  <div className="field">
                    <label htmlFor="set-cal-web-tasks">{tx("Web-Link Aufgaben (optional)", "Web Tasks URL (optional)")}</label>
                    <input
                      id="set-cal-web-tasks"
                      className="input"
                      value={calWebTasksUrl}
                      onChange={(e) => setCalWebTasksUrl(e.target.value)}
                      placeholder="https://…"
                    />
                  </div>
                  <div className="field">
                    <label htmlFor="set-cal-web-cal">{tx("Web-Link Kalender (optional)", "Web Calendar URL (optional)")}</label>
                    <input
                      id="set-cal-web-cal"
                      className="input"
                      value={calWebCalendarUrl}
                      onChange={(e) => setCalWebCalendarUrl(e.target.value)}
                      placeholder="https://…"
                    />
                  </div>
                </>
              )}
            </div>
          )}
        </div>

        <div className="dialog-footer">
          <button
            type="button"
            className="btn"
            disabled={loading || saving || testing !== null}
            onClick={() => handleTest(tab).catch(() => {})}
            style={{ marginInlineEnd: "auto" }}
          >
            {testing === tab ? <Loader2 size={14} className="spin" /> : <PlugZap size={14} />}
            <span>{tx("Verbindung testen", "Test connection")}</span>
          </button>

          <button type="button" className="btn" onClick={onClose}>
            {tx("Schließen", "Close")}
          </button>
          <button type="submit" className="btn btn-primary" disabled={loading || saving}>
            {saving ? tx("Speichere…", "Saving…") : tx("Speichern", "Save")}
          </button>
        </div>
      </form>
    </ModalDialog>
  );
}
