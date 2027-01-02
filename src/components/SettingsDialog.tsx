import { useEffect, useMemo, useState, type FormEvent } from "react";
import {
  AlertCircle,
  AudioLines,
  Bell,
  Calendar,
  Camera,
  Check,
  CloudSun,
  Copy,
  Layers,
  Loader2,
  Lock,
  Mail,
  PlugZap,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  Webhook,
} from "lucide-react";
import { api, isTauriRuntime } from "../api";
import { useI18n } from "../i18n";
import type {
  AiModelOption,
  EntityRefBadge,
  GeocodeResultItem,
  IntegrationTestResult,
  PublicServerSettings,
  UpdateServerSettingsInput,
} from "../types";
import {
  isNotificationSupported,
  loadReminderPrefs,
  requestReminderPermission,
  saveReminderPrefs,
  sendTestNotification,
  type ReminderPrefs,
} from "../utils/reminders";
import { resolveWorkspaceModel, saveCachedWorkspaceModel } from "../utils/workspaceModel";
import { ModalDialog } from "./ModalDialog";

export type SettingsTab =
  | "ai"
  | "sensitive_ai"
  | "caldav"
  | "immich"
  | "transcription"
  | "imap"
  | "weather"
  | "model"
  | "webhooks";

interface SettingsDialogProps {
  open: boolean;
  types?: EntityRefBadge[];
  initialTab?: SettingsTab;
  onClose: () => void;
  onSaved?: () => void;
}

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
    defaultModel: "qwen2.5:7b",
    defaultBaseUrl: "http://localhost:11434/v1",
    needsKey: false,
    showBaseUrl: true,
    models: [
      { id: "qwen2.5:7b", label: "Qwen 2.5 7B (Empfohlen · starkes Deutsch & Tools)" },
      { id: "qwen3:8b", label: "Qwen 3 8B" },
      { id: "qwen3:4b", label: "Qwen 3 4B (sehr schnell auf CPU)" },
      { id: "llama3.2", label: "Llama 3.2" },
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

export function SettingsDialog({
  open,
  types = [],
  initialTab,
  onClose,
  onSaved,
}: SettingsDialogProps) {
  const { tx } = useI18n();
  const [tab, setTab] = useState<SettingsTab>(initialTab ?? "ai");
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState<
    "ai" | "sensitive_ai" | "caldav" | "immich" | "transcription" | "imap" | "weather" | null
  >(null);
  const [error, setError] = useState<string | null>(null);
  const [saveNotice, setSaveNotice] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<IntegrationTestResult | null>(null);
  const [loaded, setLoaded] = useState<PublicServerSettings | null>(null);
  const [reminderPrefs, setReminderPrefs] = useState<ReminderPrefs>(() => loadReminderPrefs());
  const [notifPerm, setNotifPerm] = useState<NotificationPermission | "unsupported">(() =>
    isNotificationSupported() ? Notification.permission : "unsupported",
  );
  const [copiedSnippet, setCopiedSnippet] = useState<string | null>(null);
  const [webhookServerUrl, setWebhookServerUrl] = useState<string>(() =>
    !isTauriRuntime() && typeof window !== "undefined" ? window.location.origin : "https://seshat.example.com",
  );

  useEffect(() => {
    if (!open || !isTauriRuntime()) return;
    api
      .getSyncStatus()
      .then((s) => {
        const u = (s.serverUrl || s.lanUrl || "").trim().replace(/\/+$/, "");
        if (u) setWebhookServerUrl(u);
      })
      .catch(() => {});
  }, [open]);

  const copySnippet = (id: string, text: string) => {
    navigator.clipboard
      ?.writeText(text)
      .then(() => {
        setCopiedSnippet(id);
        window.setTimeout(() => setCopiedSnippet((cur) => (cur === id ? null : cur)), 1800);
      })
      .catch(() => {});
  };
  const [initialSnapshot, setInitialSnapshot] = useState<string>("");
  const [justSaved, setJustSaved] = useState(false);

  // Standard AI fields
  const [aiProvider, setAiProvider] = useState("gemini");
  const [aiModel, setAiModel] = useState("");
  const [aiBaseUrl, setAiBaseUrl] = useState("");
  const [aiApiKey, setAiApiKey] = useState("");
  const [clearAiKey, setClearAiKey] = useState(false);
  const [liveModels, setLiveModels] = useState<AiModelOption[]>([]);
  const [loadingModels, setLoadingModels] = useState(false);
  const [customModelMode, setCustomModelMode] = useState(false);

  // Sensitive-Data AI fields (local/private model)
  const [sensEnabled, setSensEnabled] = useState(false);
  const [sensProvider, setSensProvider] = useState("ollama");
  const [sensModel, setSensModel] = useState("qwen2.5:7b");
  const [sensBaseUrl, setSensBaseUrl] = useState("http://localhost:11434/v1");
  const [sensApiKey, setSensApiKey] = useState("");
  const [clearSensKey, setClearSensKey] = useState(false);
  const [sensLiveModels, setSensLiveModels] = useState<AiModelOption[]>([]);
  const [loadingSensModels, setLoadingSensModels] = useState(false);
  const [sensCustomModelMode, setSensCustomModelMode] = useState(false);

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
  const [calCarddavAddressbook, setCalCarddavAddressbook] = useState("contacts");
  const [calCarddavUrl, setCalCarddavUrl] = useState("");
  const [calCarddavSyncGroup, setCalCarddavSyncGroup] = useState("");

  // Immich Photos fields
  const [immichBaseUrl, setImmichBaseUrl] = useState("");
  const [immichPublicUrl, setImmichPublicUrl] = useState("");
  const [immichApiKey, setImmichApiKey] = useState("");
  const [clearImmichKey, setClearImmichKey] = useState(false);

  // Workspace Metamodel / Journal-Tabs fields
  const [wmJournalTypeId, setWmJournalTypeId] = useState("");
  const [wmCommTypeId, setWmCommTypeId] = useState("");
  const [wmContactTypeIds, setWmContactTypeIds] = useState<string[]>([]);
  const [wmJournalTabTypeIds, setWmJournalTabTypeIds] = useState<string[]>([]);

  // Audio Transcription (Whisper) fields
  const [trWhisperUrl, setTrWhisperUrl] = useState("");
  const [trWhisperModel, setTrWhisperModel] = useState("whisper-1");
  const [trWhisperApiKey, setTrWhisperApiKey] = useState("");
  const [clearTrKey, setClearTrKey] = useState(false);
  const [trLanguage, setTrLanguage] = useState("de");
  const [trAllowCloud, setTrAllowCloud] = useState(true);

  // Selective IMAP E-Mail fields
  const [imapHost, setImapHost] = useState("");
  const [imapPort, setImapPort] = useState("993");
  const [imapUsername, setImapUsername] = useState("");
  const [imapPassword, setImapPassword] = useState("");
  const [clearImapPassword, setClearImapPassword] = useState(false);
  const [imapFolder, setImapFolder] = useState("Seshat");
  const [imapProcessedFolder, setImapProcessedFolder] = useState("");
  const [imapMarkAsRead, setImapMarkAsRead] = useState(true);
  const [imapMaxPerSync, setImapMaxPerSync] = useState("25");

  // Weather state
  const [weatherEnabled, setWeatherEnabled] = useState(false);
  const [weatherLocationName, setWeatherLocationName] = useState("");
  const [weatherLat, setWeatherLat] = useState("");
  const [weatherLon, setWeatherLon] = useState("");
  const [weatherWriteFacts, setWeatherWriteFacts] = useState(false);
  const [weatherEnableRadvor, setWeatherEnableRadvor] = useState(true);
  const [weatherGeoQuery, setWeatherGeoQuery] = useState("");
  const [weatherGeoResults, setWeatherGeoResults] = useState<GeocodeResultItem[]>([]);
  const [weatherGeoBusy, setWeatherGeoBusy] = useState(false);
  const [weatherSyncing, setWeatherSyncing] = useState(false);

  const hydrateFromServer = (data: PublicServerSettings) => {
    setLoaded(data);
    const nextAiProvider = data.ai.provider || "gemini";
    const nextAiModel = data.ai.model || "";
    const nextAiBaseUrl = data.ai.baseUrl || "";
    setAiProvider(nextAiProvider);
    setAiModel(nextAiModel);
    setAiBaseUrl(nextAiBaseUrl);
    setAiApiKey("");
    setClearAiKey(false);

    const sAi = data.sensitiveAi;
    const nextSensEnabled = Boolean(sAi?.configured);
    const nextSensProvider = sAi?.provider && sAi.provider !== "none" ? sAi.provider : "ollama";
    const nextSensModel = sAi?.model || "qwen2.5:7b";
    const nextSensBaseUrl = sAi?.baseUrl || "http://localhost:11434/v1";
    setSensEnabled(nextSensEnabled);
    setSensProvider(nextSensProvider);
    setSensModel(nextSensModel);
    setSensBaseUrl(nextSensBaseUrl);
    setSensApiKey("");
    setClearSensKey(false);

    const nextCalMode: "nextcloud" | "custom" = data.caldav.mode === "custom" ? "custom" : "nextcloud";
    const nextCalBaseUrl = data.caldav.baseUrl || "";
    const nextCalPublicUrl = data.caldav.publicUrl || "";
    const nextCalUsername = data.caldav.username || "";
    const nextCalCalendar = data.caldav.calendar || "personal";
    const nextCalCalendarLabel = data.caldav.calendarLabel || "Persönlich";
    const nextCalTasksCalendar = data.caldav.tasksCalendar || "aufgaben";
    const nextCalEventsUrl = data.caldav.eventsCalendarUrl || "";
    const nextCalTasksUrl = data.caldav.tasksCalendarUrl || "";
    const nextCalWebTasksUrl = data.caldav.webTasksUrl || "";
    const nextCalWebCalendarUrl = data.caldav.webCalendarUrl || "";
    const nextCalSeshatPublicUrl = data.caldav.seshatPublicUrl || "";
    const nextCalSyncInterval = String(data.caldav.syncIntervalSecs || 900);
    const nextCarddavAddressbook = data.caldav.carddavAddressbook || "contacts";
    const nextCarddavUrl = data.caldav.carddavUrl || "";
    const nextCarddavSyncGroup = data.caldav.carddavSyncGroup || "";

    setCalMode(nextCalMode);
    setCalBaseUrl(nextCalBaseUrl);
    setCalPublicUrl(nextCalPublicUrl);
    setCalUsername(nextCalUsername);
    setCalPassword("");
    setClearCalPassword(false);
    setCalCalendar(nextCalCalendar);
    setCalCalendarLabel(nextCalCalendarLabel);
    setCalTasksCalendar(nextCalTasksCalendar);
    setCalEventsUrl(nextCalEventsUrl);
    setCalTasksUrl(nextCalTasksUrl);
    setCalWebTasksUrl(nextCalWebTasksUrl);
    setCalWebCalendarUrl(nextCalWebCalendarUrl);
    setCalSeshatPublicUrl(nextCalSeshatPublicUrl);
    setCalSyncInterval(nextCalSyncInterval);
    setCalCarddavAddressbook(nextCarddavAddressbook);
    setCalCarddavUrl(nextCarddavUrl);
    setCalCarddavSyncGroup(nextCarddavSyncGroup);

    const nextImmichBaseUrl = data.immich?.baseUrl || "";
    const nextImmichPublicUrl = data.immich?.publicUrl || "";
    setImmichBaseUrl(nextImmichBaseUrl);
    setImmichPublicUrl(nextImmichPublicUrl);
    setImmichApiKey("");
    setClearImmichKey(false);

    const nextTrUrl = data.transcription?.whisperUrl || "";
    const nextTrModel = data.transcription?.whisperModel || "whisper-1";
    const nextTrLang = data.transcription?.language || "de";
    const nextTrCloud = data.transcription?.allowCloudFallback ?? true;
    setTrWhisperUrl(nextTrUrl);
    setTrWhisperModel(nextTrModel);
    setTrWhisperApiKey("");
    setClearTrKey(false);
    setTrLanguage(nextTrLang);
    setTrAllowCloud(nextTrCloud);

    const nextImapHost = data.imap?.host || "";
    const nextImapPort = String(data.imap?.port || 993);
    const nextImapUser = data.imap?.username || "";
    const nextImapFolder = data.imap?.folder || "Seshat";
    const nextImapProc = data.imap?.processedFolder || "";
    const nextImapMarkRead = data.imap?.markAsRead ?? true;
    const nextImapMax = String(data.imap?.maxPerSync || 25);
    setImapHost(nextImapHost);
    setImapPort(nextImapPort);
    setImapUsername(nextImapUser);
    setImapPassword("");
    setClearImapPassword(false);
    setImapFolder(nextImapFolder);
    setImapProcessedFolder(nextImapProc);
    setImapMarkAsRead(nextImapMarkRead);
    setImapMaxPerSync(nextImapMax);

    const nextWeatherEnabled = data.weather?.enabled ?? false;
    const nextWeatherLoc = data.weather?.locationName || "";
    const nextWeatherLat =
      data.weather?.latitude !== null && data.weather?.latitude !== undefined
        ? String(data.weather.latitude)
        : "";
    const nextWeatherLon =
      data.weather?.longitude !== null && data.weather?.longitude !== undefined
        ? String(data.weather.longitude)
        : "";
    const nextWeatherWriteFacts = data.weather?.writeJournalFacts ?? false;
    const nextWeatherRadvor = data.weather?.enableRadvor ?? true;
    setWeatherEnabled(nextWeatherEnabled);
    setWeatherLocationName(nextWeatherLoc);
    setWeatherLat(nextWeatherLat);
    setWeatherLon(nextWeatherLon);
    setWeatherWriteFacts(nextWeatherWriteFacts);
    setWeatherEnableRadvor(nextWeatherRadvor);
    setWeatherGeoResults([]);

    const resolvedModel = resolveWorkspaceModel(types, data.workspaceModel ?? null);
    setWmJournalTypeId(resolvedModel.journalTypeId);
    setWmCommTypeId(resolvedModel.communicationTypeId);
    setWmContactTypeIds(resolvedModel.contactTypeIds);
    setWmJournalTabTypeIds(resolvedModel.journalTabTypeIds);
    if (data.workspaceModel) {
      saveCachedWorkspaceModel(
        data.workspaceModel,
        (data.workspaceModel.journalTabTypeIds?.length ?? 0) > 0,
      );
    }

    setInitialSnapshot(
      JSON.stringify({
        aiProvider: nextAiProvider,
        aiModel: nextAiModel.trim(),
        aiBaseUrl: nextAiBaseUrl.trim(),
        aiApiKey: "",
        clearAiKey: false,
        sensEnabled: nextSensEnabled,
        sensProvider: nextSensProvider,
        sensModel: nextSensModel.trim(),
        sensBaseUrl: nextSensBaseUrl.trim(),
        sensApiKey: "",
        clearSensKey: false,
        calMode: nextCalMode,
        calBaseUrl: nextCalBaseUrl.trim(),
        calPublicUrl: nextCalPublicUrl.trim(),
        calUsername: nextCalUsername.trim(),
        calPassword: "",
        clearCalPassword: false,
        calCalendar: nextCalCalendar.trim(),
        calCalendarLabel: nextCalCalendarLabel.trim(),
        calTasksCalendar: nextCalTasksCalendar.trim(),
        calEventsUrl: nextCalEventsUrl.trim(),
        calTasksUrl: nextCalTasksUrl.trim(),
        calWebTasksUrl: nextCalWebTasksUrl.trim(),
        calWebCalendarUrl: nextCalWebCalendarUrl.trim(),
        calSeshatPublicUrl: nextCalSeshatPublicUrl.trim(),
        calSyncInterval: nextCalSyncInterval.trim(),
        calCarddavAddressbook: nextCarddavAddressbook.trim(),
        calCarddavUrl: nextCarddavUrl.trim(),
        calCarddavSyncGroup: nextCarddavSyncGroup.trim(),
        immichBaseUrl: nextImmichBaseUrl.trim(),
        immichPublicUrl: nextImmichPublicUrl.trim(),
        immichApiKey: "",
        clearImmichKey: false,
        wmJournalTypeId: resolvedModel.journalTypeId,
        wmCommTypeId: resolvedModel.communicationTypeId,
        wmContactTypeIds: [...resolvedModel.contactTypeIds].sort(),
        wmJournalTabTypeIds: [...resolvedModel.journalTabTypeIds].sort(),
        trWhisperUrl: nextTrUrl.trim(),
        trWhisperModel: nextTrModel.trim(),
        trWhisperApiKey: "",
        clearTrKey: false,
        trLanguage: nextTrLang.trim(),
        trAllowCloud: nextTrCloud,
        imapHost: nextImapHost.trim(),
        imapPort: nextImapPort.trim(),
        imapUsername: nextImapUser.trim(),
        imapPassword: "",
        clearImapPassword: false,
        imapFolder: nextImapFolder.trim(),
        imapProcessedFolder: nextImapProc.trim(),
        imapMarkAsRead: nextImapMarkRead,
        imapMaxPerSync: nextImapMax.trim(),
        weatherEnabled: nextWeatherEnabled,
        weatherLocationName: nextWeatherLoc.trim(),
        weatherLat: nextWeatherLat.trim(),
        weatherLon: nextWeatherLon.trim(),
        weatherWriteFacts: nextWeatherWriteFacts,
        weatherEnableRadvor: nextWeatherRadvor,
      }),
    );
  };

  useEffect(() => {
    if (!open) return;
    if (initialTab) setTab(initialTab);
    setError(null);
    setSaveNotice(null);
    setTestResult(null);
    setJustSaved(false);
    setLoading(true);
    api
      .getServerSettings()
      .then(hydrateFromServer)
      .catch((err) => {
        // Even if server is offline, allow editing local workspace model tab gracefully
        const resolved = resolveWorkspaceModel(types);
        setWmJournalTypeId(resolved.journalTypeId);
        setWmCommTypeId(resolved.communicationTypeId);
        setWmContactTypeIds(resolved.contactTypeIds);
        setWmJournalTabTypeIds(resolved.journalTabTypeIds);
        setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => setLoading(false));
  }, [open, initialTab]);

  const currentSnapshot = JSON.stringify({
    aiProvider,
    aiModel: aiModel.trim(),
    aiBaseUrl: aiBaseUrl.trim(),
    aiApiKey: aiApiKey.trim(),
    clearAiKey,
    sensEnabled,
    sensProvider,
    sensModel: sensModel.trim(),
    sensBaseUrl: sensBaseUrl.trim(),
    sensApiKey: sensApiKey.trim(),
    clearSensKey,
    calMode,
    calBaseUrl: calBaseUrl.trim(),
    calPublicUrl: calPublicUrl.trim(),
    calUsername: calUsername.trim(),
    calPassword: calPassword.trim(),
    clearCalPassword,
    calCalendar: calCalendar.trim(),
    calCalendarLabel: calCalendarLabel.trim(),
    calTasksCalendar: calTasksCalendar.trim(),
    calEventsUrl: calEventsUrl.trim(),
    calTasksUrl: calTasksUrl.trim(),
    calWebTasksUrl: calWebTasksUrl.trim(),
    calWebCalendarUrl: calWebCalendarUrl.trim(),
    calSeshatPublicUrl: calSeshatPublicUrl.trim(),
    calSyncInterval: calSyncInterval.trim(),
    calCarddavAddressbook: calCarddavAddressbook.trim(),
    calCarddavUrl: calCarddavUrl.trim(),
    calCarddavSyncGroup: calCarddavSyncGroup.trim(),
    immichBaseUrl: immichBaseUrl.trim(),
    immichPublicUrl: immichPublicUrl.trim(),
    immichApiKey: immichApiKey.trim(),
    clearImmichKey,
    wmJournalTypeId,
    wmCommTypeId,
    wmContactTypeIds: [...wmContactTypeIds].sort(),
    wmJournalTabTypeIds: [...wmJournalTabTypeIds].sort(),
    trWhisperUrl: trWhisperUrl.trim(),
    trWhisperModel: trWhisperModel.trim(),
    trWhisperApiKey: trWhisperApiKey.trim(),
    clearTrKey,
    trLanguage: trLanguage.trim(),
    trAllowCloud,
    imapHost: imapHost.trim(),
    imapPort: imapPort.trim(),
    imapUsername: imapUsername.trim(),
    imapPassword: imapPassword.trim(),
    clearImapPassword,
    imapFolder: imapFolder.trim(),
    imapProcessedFolder: imapProcessedFolder.trim(),
    imapMarkAsRead,
    imapMaxPerSync: imapMaxPerSync.trim(),
    weatherEnabled,
    weatherLocationName: weatherLocationName.trim(),
    weatherLat: weatherLat.trim(),
    weatherLon: weatherLon.trim(),
    weatherWriteFacts,
    weatherEnableRadvor,
  });
  const isDirty = Boolean(initialSnapshot) && currentSnapshot !== initialSnapshot;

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

  const handleSensProviderChange = (nextProvider: string) => {
    setSensProvider(nextProvider);
    setSensLiveModels([]);
    setSensCustomModelMode(nextProvider === "custom");
    const preset = AI_PROVIDER_PRESETS[nextProvider];
    if (preset) {
      setSensModel(preset.defaultModel);
      setSensBaseUrl(preset.defaultBaseUrl);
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
      sensitiveAi: sensEnabled
        ? {
            provider: sensProvider,
            model: sensModel.trim(),
            baseUrl: sensBaseUrl.trim(),
            apiKey: sensApiKey.trim() || undefined,
            clearApiKey: clearSensKey,
          }
        : {
            provider: "none",
            model: "",
            baseUrl: "",
            clearApiKey: true,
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
        carddavAddressbook: calCarddavAddressbook.trim(),
        carddavUrl: calCarddavUrl.trim(),
        carddavSyncGroup: calCarddavSyncGroup.trim(),
      },
      immich: {
        baseUrl: immichBaseUrl.trim(),
        publicUrl: immichPublicUrl.trim(),
        apiKey: immichApiKey.trim() || undefined,
        clearApiKey: clearImmichKey,
      },
      workspaceModel: {
        journalTypeId: wmJournalTypeId,
        communicationTypeId: wmCommTypeId,
        contactTypeIds: wmContactTypeIds,
        journalTabTypeIds: wmJournalTabTypeIds,
      },
      transcription: {
        whisperUrl: trWhisperUrl.trim(),
        whisperModel: trWhisperModel.trim(),
        whisperApiKey: trWhisperApiKey.trim() || undefined,
        clearWhisperApiKey: clearTrKey,
        language: trLanguage.trim(),
        allowCloudFallback: trAllowCloud,
      },
      imap: {
        host: imapHost.trim(),
        port: Number.parseInt(imapPort, 10) || 993,
        username: imapUsername.trim(),
        password: imapPassword.trim() || undefined,
        clearPassword: clearImapPassword,
        folder: imapFolder.trim() || "Seshat",
        processedFolder: imapProcessedFolder.trim(),
        markAsRead: imapMarkAsRead,
        maxPerSync: Math.max(1, Number.parseInt(imapMaxPerSync, 10) || 25),
      },
      weather: (() => {
        const parsedLat = Number.parseFloat(weatherLat.replace(",", "."));
        const parsedLon = Number.parseFloat(weatherLon.replace(",", "."));
        const hasCoords = Number.isFinite(parsedLat) && Number.isFinite(parsedLon);
        return {
          enabled: weatherEnabled,
          locationName: weatherLocationName.trim(),
          latitude: hasCoords ? parsedLat : undefined,
          longitude: hasCoords ? parsedLon : undefined,
          clearLocation: !hasCoords && !weatherLocationName.trim(),
          writeJournalFacts: weatherWriteFacts,
          enableRadvor: weatherEnableRadvor,
        };
      })(),
    };
  };

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    if (saving || !isDirty) return;
    setSaving(true);
    setError(null);
    setSaveNotice(null);
    setTestResult(null);
    try {
      saveCachedWorkspaceModel(
        {
          journalTypeId: wmJournalTypeId,
          communicationTypeId: wmCommTypeId,
          contactTypeIds: wmContactTypeIds,
          journalTabTypeIds: wmJournalTabTypeIds,
        },
        true,
      );
      const updated = await api.updateServerSettings(buildDraftPayload());
      hydrateFromServer(updated);
      window.dispatchEvent(new CustomEvent("seshat:immich-settings-changed"));
      window.dispatchEvent(new CustomEvent("seshat:weather-settings-changed"));
      setJustSaved(true);
      setSaveNotice(tx("Einstellungen auf dem Server gespeichert.", "Settings saved on server."));
      onSaved?.();
      window.setTimeout(() => {
        onClose();
      }, 450);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleTest = async (
    kind: "ai" | "sensitive_ai" | "caldav" | "immich" | "transcription" | "imap" | "weather",
  ) => {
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

  const handleFetchModels = async (target: "standard" | "sensitive" = "standard") => {
    if (target === "sensitive") {
      if (loadingSensModels) return;
      setLoadingSensModels(true);
      setError(null);
      try {
        const draft = buildDraftPayload();
        // Allow fetching models even before toggling saved state
        draft.sensitiveAi = {
          provider: sensProvider,
          model: sensModel.trim(),
          baseUrl: sensBaseUrl.trim(),
          apiKey: sensApiKey.trim() || undefined,
          clearApiKey: clearSensKey,
        };
        const models = await api.listAiModels(draft, "sensitive");
        setSensLiveModels(models);
        if (models.length > 0 && sensCustomModelMode && models.some((m) => m.id === sensModel.trim())) {
          setSensCustomModelMode(false);
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setLoadingSensModels(false);
      }
      return;
    }

    if (loadingModels) return;
    setLoadingModels(true);
    setError(null);
    try {
      const models = await api.listAiModels(buildDraftPayload(), "standard");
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
  const activeSensPreset = AI_PROVIDER_PRESETS[sensProvider] ?? AI_PROVIDER_PRESETS.ollama;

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

  const sensModelOptions = useMemo(() => {
    const merged: AiModelOption[] = [];
    const seen = new Set<string>();
    for (const m of activeSensPreset.models) {
      if (!seen.has(m.id)) {
        seen.add(m.id);
        merged.push(m);
      }
    }
    for (const m of sensLiveModels) {
      if (!seen.has(m.id)) {
        seen.add(m.id);
        merged.push(m);
      }
    }
    return merged;
  }, [activeSensPreset.models, sensLiveModels]);

  const trimmedModel = aiModel.trim();
  const isModelInOptions =
    trimmedModel === "" || modelOptions.some((m) => m.id === trimmedModel);
  const showCustomModelInput =
    customModelMode || modelOptions.length === 0 || !isModelInOptions;

  const trimmedSensModel = sensModel.trim();
  const isSensModelInOptions =
    trimmedSensModel === "" || sensModelOptions.some((m) => m.id === trimmedSensModel);
  const showSensCustomModelInput =
    sensCustomModelMode || sensModelOptions.length === 0 || !isSensModelInOptions;

  return (
    <ModalDialog
      open={open}
      onClose={onClose}
      title={tx("Einstellungen & Integrationen", "Settings & Integrations")}
      className="settings-modal-dialog"
    >
      <form onSubmit={handleSave}>
        <div className="dialog-sticky-top">
          <div className="entity-tabs settings-tabs" role="tablist">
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
              aria-selected={tab === "sensitive_ai"}
              className="entity-tab"
              data-active={tab === "sensitive_ai"}
              onClick={() => {
                setTab("sensitive_ai");
                setTestResult(null);
              }}
            >
              <Lock size={14} />
              <span>{tx("Sensible Daten (KI)", "Sensitive Data (AI)")}</span>
              {loaded?.sensitiveAi?.configured && <span className="entity-tab-count">✓</span>}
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
            <button
              type="button"
              role="tab"
              aria-selected={tab === "immich"}
              className="entity-tab"
              data-active={tab === "immich"}
              onClick={() => {
                setTab("immich");
                setTestResult(null);
              }}
            >
              <Camera size={15} />
              <span>{tx("Fotos (Immich)", "Photos (Immich)")}</span>
              {loaded?.immich?.configured && <span className="entity-tab-count">✓</span>}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "transcription"}
              className="entity-tab"
              data-active={tab === "transcription"}
              onClick={() => {
                setTab("transcription");
                setTestResult(null);
              }}
            >
              <AudioLines size={15} />
              <span>{tx("Audio (Whisper)", "Audio (Whisper)")}</span>
              {loaded?.transcription?.configured && <span className="entity-tab-count">✓</span>}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "imap"}
              className="entity-tab"
              data-active={tab === "imap"}
              onClick={() => {
                setTab("imap");
                setTestResult(null);
              }}
            >
              <Mail size={15} />
              <span>{tx("E-Mail (IMAP)", "Email (IMAP)")}</span>
              {loaded?.imap?.configured && <span className="entity-tab-count">✓</span>}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "weather"}
              className="entity-tab"
              data-active={tab === "weather"}
              onClick={() => {
                setTab("weather");
                setTestResult(null);
              }}
            >
              <CloudSun size={15} />
              <span>{tx("Wetter", "Weather")}</span>
              {loaded?.weather?.configured && loaded?.weather?.enabled && (
                <span className="entity-tab-count">✓</span>
              )}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "model"}
              className="entity-tab"
              data-active={tab === "model"}
              onClick={() => {
                setTab("model");
                setTestResult(null);
              }}
            >
              <Layers size={15} />
              <span>{tx("Struktur & Journal", "Structure & Journal")}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "webhooks"}
              className="entity-tab"
              data-active={tab === "webhooks"}
              onClick={() => {
                setTab("webhooks");
                setTestResult(null);
              }}
            >
              <Webhook size={15} />
              <span>{tx("Webhooks & Hinweise", "Webhooks & Alerts")}</span>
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
        </div>

        <div className="dialog-body">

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
                    onClick={() => handleFetchModels("standard")}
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
                  "Datenschutz-Schranke: Dieser Standard-Assistent hat keinen Zugriff auf Objekte mit der Systemeigenschaft „🔒 Sensible Daten“ (z. B. Banküberweisungen). Für sensible Daten kannst du im Tab „Sensible Daten (KI)“ ein lokales Modell (Ollama) einrichten.",
                  "Privacy guard: This standard assistant cannot access objects marked with the '🔒 Sensible Daten' system property (such as bank transfers). Configure a local model (Ollama) in the 'Sensitive Data (AI)' tab for private analysis.",
                )}
              </div>
            </div>
          ) : tab === "sensitive_ai" ? (
            <div className="form-grid">
              <div className="field field-full">
                <label style={{ display: "flex", alignItems: "center", gap: "0.5rem", cursor: "pointer", fontWeight: 600 }}>
                  <input
                    type="checkbox"
                    checked={sensEnabled}
                    onChange={(e) => {
                      setSensEnabled(e.target.checked);
                      setTestResult(null);
                    }}
                  />
                  <Lock size={14} style={{ color: "#ef4444" }} />
                  <span>
                    {tx(
                      "Eigenes KI-Modell für „Sensible Daten“ aktivieren (z. B. lokales Ollama)",
                      "Enable dedicated AI model for 'Sensible Daten' (e.g. local Ollama)",
                    )}
                  </span>
                </label>
                <div style={{ fontSize: "0.78rem", color: "var(--text-muted)", marginBlockStart: "0.3rem" }}>
                  {tx(
                    "Nur dieses Modell darf Objekte mit der Systemeigenschaft „🔒 Sensible Daten“ (Bankkonten, Überweisungen, Verträge etc.) lesen, auswerten und per KI-OCR verarbeiten. Es erfolgt niemals ein automatischer Fallback auf das Standard-/Cloud-Modell.",
                    "Only this model may read, analyze, and OCR objects marked with '🔒 Sensible Daten' (bank accounts, transfers, contracts, etc.). Seshat never falls back to the standard/cloud model.",
                  )}
                </div>
              </div>

              {sensEnabled && (
                <>
                  <div className="field field-full">
                    <label htmlFor="set-sai-provider">{tx("KI-Anbieter für sensible Daten", "Sensitive Data AI Provider")}</label>
                    <select
                      id="set-sai-provider"
                      className="select"
                      value={sensProvider}
                      onChange={(e) => handleSensProviderChange(e.target.value)}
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
                      <label htmlFor="set-sai-model">{tx("Modell", "Model")}</label>
                      <button
                        type="button"
                        className="link-btn"
                        disabled={loadingSensModels}
                        onClick={() => handleFetchModels("sensitive")}
                        title={tx("Installierte Modelle live von Ollama/Anbieter laden", "Load installed models live")}
                        style={{ display: "inline-flex", alignItems: "center", gap: "0.25rem", fontSize: "0.75rem" }}
                      >
                        <RefreshCw size={12} className={loadingSensModels ? "spin" : undefined} />
                        <span>
                          {loadingSensModels
                            ? tx("Lädt…", "Loading…")
                            : sensLiveModels.length > 0
                              ? tx(`Geladen (${sensModelOptions.length})`, `Loaded (${sensModelOptions.length})`)
                              : tx("Live-Liste laden", "Load live list")}
                        </span>
                      </button>
                    </div>
                    {showSensCustomModelInput ? (
                      <div style={{ display: "flex", gap: "0.35rem" }}>
                        <input
                          id="set-sai-model"
                          className="input"
                          style={{ flex: 1, minInlineSize: 0 }}
                          value={sensModel}
                          onChange={(e) => {
                            setSensModel(e.target.value);
                            setTestResult(null);
                          }}
                          placeholder={activeSensPreset.defaultModel}
                        />
                        {sensModelOptions.length > 0 && (
                          <button
                            type="button"
                            className="btn btn-sm"
                            onClick={() => {
                              setSensCustomModelMode(false);
                              if (!sensModelOptions.some((m) => m.id === sensModel.trim())) {
                                setSensModel(sensModelOptions[0].id);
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
                        id="set-sai-model"
                        className="select"
                        value={trimmedSensModel || activeSensPreset.defaultModel}
                        onChange={(e) => {
                          const next = e.target.value;
                          if (next === CUSTOM_MODEL_SENTINEL) {
                            setSensCustomModelMode(true);
                            return;
                          }
                          setSensModel(next);
                          setTestResult(null);
                        }}
                      >
                        {sensModelOptions.map((m) => (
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
                      <label htmlFor="set-sai-key">
                        {activeSensPreset.needsKey
                          ? tx("API-Key", "API Key")
                          : tx("API-Key (für Ollama leer lassen)", "API Key (leave empty for Ollama)")}
                      </label>
                      {loaded?.sensitiveAi?.hasApiKey && !clearSensKey && (
                        <span className="mode-badge">{tx("Gespeichert ✓", "Saved ✓")}</span>
                      )}
                    </div>
                    <input
                      id="set-sai-key"
                      className="input"
                      type="password"
                      autoComplete="new-password"
                      value={sensApiKey}
                      onChange={(e) => {
                        setSensApiKey(e.target.value);
                        setClearSensKey(false);
                      }}
                      placeholder={
                        loaded?.sensitiveAi?.hasApiKey && !clearSensKey
                          ? tx("Leer lassen zum Beibehalten…", "Leave empty to keep existing…")
                          : tx("Optional…", "Optional…")
                      }
                    />
                    {loaded?.sensitiveAi?.hasApiKey && (
                      <button
                        type="button"
                        className="new-ent-inline-link"
                        style={{ marginBlockStart: "0.2rem", alignSelf: "flex-start" }}
                        onClick={() => {
                          setClearSensKey((v) => !v);
                          setSensApiKey("");
                        }}
                      >
                        <Trash2 size={11} />
                        <span>
                          {clearSensKey
                            ? tx("Key wird beim Speichern entfernt", "Key will be cleared on save")
                            : tx("Gespeicherten Key entfernen", "Clear saved key")}
                        </span>
                      </button>
                    )}
                  </div>

                  {activeSensPreset.showBaseUrl && (
                    <div className="field field-full">
                      <label htmlFor="set-sai-baseurl">{tx("Ollama / API Base-URL", "Ollama / API Base URL")}</label>
                      <input
                        id="set-sai-baseurl"
                        className="input"
                        value={sensBaseUrl}
                        onChange={(e) => setSensBaseUrl(e.target.value)}
                        placeholder="http://localhost:11434/v1"
                      />
                    </div>
                  )}
                </>
              )}
            </div>
          ) : tab === "caldav" ? (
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

              <div className="field">
                <label htmlFor="set-cal-carddav-ab">
                  {tx("CardDAV-Adressbuch (Slug)", "CardDAV Address Book (Slug)")}
                </label>
                <input
                  id="set-cal-carddav-ab"
                  className="input"
                  value={calCarddavAddressbook}
                  onChange={(e) => setCalCarddavAddressbook(e.target.value)}
                  placeholder="contacts"
                />
              </div>

              <div className="field">
                <label htmlFor="set-cal-carddav-grp">
                  {tx("Standard-Kontaktgruppe (optional)", "Default Contact Group (optional)")}
                </label>
                <input
                  id="set-cal-carddav-grp"
                  className="input"
                  value={calCarddavSyncGroup}
                  onChange={(e) => setCalCarddavSyncGroup(e.target.value)}
                  placeholder={tx("z. B. Seshat", "e.g. Seshat")}
                />
              </div>

              {calMode === "custom" && (
                <div className="field field-full">
                  <label htmlFor="set-cal-carddav-url">
                    {tx("CardDAV Adressbuch-URL (optional, für Kontakte)", "CardDAV Address Book URL (optional)")}
                  </label>
                  <input
                    id="set-cal-carddav-url"
                    className="input"
                    value={calCarddavUrl}
                    onChange={(e) => setCalCarddavUrl(e.target.value)}
                    placeholder="https://dav.example.com/user/contacts/"
                  />
                </div>
              )}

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
          ) : tab === "immich" ? (
            <div className="form-grid">
              <div className="field field-full">
                <label htmlFor="set-immich-base-url">
                  {tx("Immich Server-URL (API)", "Immich Server URL (API)")}
                </label>
                <input
                  id="set-immich-base-url"
                  className="input"
                  value={immichBaseUrl}
                  onChange={(e) => setImmichBaseUrl(e.target.value)}
                  placeholder="https://photos.example.com  oder  http://immich-server:2283"
                />
                <small style={{ color: "var(--text-muted)" }}>
                  {tx(
                    "Wird vom Seshat-Server angesprochen (Container-Hostname oder LAN-URL funktioniert auch unterwegs über die Seshat-PWA).",
                    "Called by the Seshat server (container hostname or LAN URL works even remotely via the Seshat PWA).",
                  )}
                </small>
              </div>

              <div className="field field-full">
                <label htmlFor="set-immich-public-url">
                  {tx("Öffentliche Immich-URL (optional, für „In Immich öffnen“)", "Public Immich URL (optional, for 'Open in Immich' links)")}
                </label>
                <input
                  id="set-immich-public-url"
                  className="input"
                  value={immichPublicUrl}
                  onChange={(e) => setImmichPublicUrl(e.target.value)}
                  placeholder="https://photos.example.com"
                />
              </div>

              <div className="field field-full">
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                  <label htmlFor="set-immich-key">Immich API-Key</label>
                  {loaded?.immich?.hasApiKey && !clearImmichKey && (
                    <span className="mode-badge">{tx("Gespeichert ✓", "Saved ✓")}</span>
                  )}
                </div>
                <input
                  id="set-immich-key"
                  className="input"
                  type="password"
                  autoComplete="new-password"
                  value={immichApiKey}
                  onChange={(e) => {
                    setImmichApiKey(e.target.value);
                    setClearImmichKey(false);
                  }}
                  placeholder={
                    loaded?.immich?.hasApiKey && !clearImmichKey
                      ? tx("Leer lassen zum Beibehalten…", "Leave empty to keep existing…")
                      : tx("API-Schlüssel aus Immich einfügen…", "Paste API key from Immich…")
                  }
                />
                <small style={{ color: "var(--text-muted)" }}>
                  {tx(
                    "In Immich erstellen unter: Profilbild → Kontoeinstellungen → API-Schlüssel → Neuer API-Schlüssel (Leserechte für Assets & Benutzer genügen).",
                    "Create in Immich under: Profile → Account Settings → API Keys → New API Key (asset & user read permissions are sufficient).",
                  )}
                </small>
                {loaded?.immich?.hasApiKey && !clearImmichKey && (
                  <button
                    type="button"
                    className="btn btn-sm"
                    style={{ alignSelf: "flex-start", marginBlockStart: "0.25rem" }}
                    onClick={() => {
                      setClearImmichKey(true);
                      setImmichApiKey("");
                    }}
                  >
                    <Trash2 size={13} />
                    <span>{tx("Gespeicherten API-Key entfernen", "Remove saved API key")}</span>
                  </button>
                )}
              </div>

              <div className="field field-full" style={{ fontSize: "0.8rem", color: "var(--text-muted)" }}>
                {tx(
                  "Sobald Immich verbunden ist, zeigt Seshat in jedem Tagesjournal automatisch eine kompakte Foto-Leiste mit den Aufnahmen dieses Tages (inkl. Lightbox & 1-Klick-Einfügen ins Journal).",
                  "Once connected, Seshat automatically displays a compact photo strip in every daily journal with that day's photos (including Lightbox & 1-click insert into the journal).",
                )}
              </div>
            </div>
          ) : tab === "transcription" ? (
            <div className="form-grid">
              <div className="field field-full">
                <label htmlFor="set-tr-url">
                  {tx("Lokaler Whisper-Server (URL)", "Local Whisper server (URL)")}
                </label>
                <input
                  id="set-tr-url"
                  className="input"
                  value={trWhisperUrl}
                  onChange={(e) => {
                    setTrWhisperUrl(e.target.value);
                    setTestResult(null);
                  }}
                  placeholder="http://whisper:8000"
                />
                <small style={{ color: "var(--text-muted)" }}>
                  {tx(
                    "Kompatibel mit faster-whisper-server / speaches / whisper.cpp (--server). Läuft 100 % privat und funktioniert auch für sensible Objekte.",
                    "Compatible with faster-whisper-server / speaches / whisper.cpp (--server). Runs 100% privately and also works for sensitive objects.",
                  )}
                </small>
              </div>
              <div className="field">
                <label htmlFor="set-tr-model">{tx("Whisper-Modell", "Whisper model")}</label>
                <input
                  id="set-tr-model"
                  className="input"
                  value={trWhisperModel}
                  onChange={(e) => setTrWhisperModel(e.target.value)}
                  placeholder="whisper-1"
                />
              </div>
              <div className="field">
                <label htmlFor="set-tr-lang">{tx("Sprache", "Language")}</label>
                <select
                  id="set-tr-lang"
                  className="select"
                  value={trLanguage}
                  onChange={(e) => setTrLanguage(e.target.value)}
                >
                  <option value="de">Deutsch (de)</option>
                  <option value="en">English (en)</option>
                  <option value="auto">{tx("Automatisch erkennen", "Auto-detect")}</option>
                </select>
              </div>
              <div className="field field-full">
                <label htmlFor="set-tr-key">
                  {tx("Whisper API-Key (optional)", "Whisper API key (optional)")}
                </label>
                <input
                  id="set-tr-key"
                  type="password"
                  className="input"
                  value={trWhisperApiKey}
                  onChange={(e) => {
                    setTrWhisperApiKey(e.target.value);
                    setClearTrKey(false);
                  }}
                  placeholder={
                    loaded?.transcription?.hasWhisperApiKey
                      ? tx("Gespeichert — leer lassen zum Beibehalten", "Saved — leave empty to keep")
                      : tx("Nur falls dein Whisper-Server ein Token verlangt", "Only if your Whisper server requires a token")
                  }
                />
              </div>
              <div className="field field-full">
                <label style={{ display: "inline-flex", alignItems: "center", gap: "0.45rem", cursor: "pointer" }}>
                  <input
                    type="checkbox"
                    checked={trAllowCloud}
                    onChange={(e) => setTrAllowCloud(e.target.checked)}
                  />
                  <span>
                    {tx(
                      "Gemini Multimodal als Fallback erlauben (strikt nur für nicht-sensible Objekte)",
                      "Allow Gemini Multimodal fallback (strictly for non-sensitive objects only)",
                    )}
                  </span>
                </label>
              </div>
            </div>
          ) : tab === "imap" ? (
            <div className="form-grid">
              <div className="field">
                <label htmlFor="set-imap-host">{tx("IMAP-Server (TLS / IMAPS)", "IMAP server (TLS / IMAPS)")}</label>
                <input
                  id="set-imap-host"
                  className="input"
                  value={imapHost}
                  onChange={(e) => {
                    setImapHost(e.target.value);
                    setTestResult(null);
                  }}
                  placeholder="imap.example.com"
                />
              </div>
              <div className="field">
                <label htmlFor="set-imap-port">{tx("Port", "Port")}</label>
                <input
                  id="set-imap-port"
                  type="number"
                  className="input"
                  value={imapPort}
                  onChange={(e) => setImapPort(e.target.value)}
                  placeholder="993"
                />
              </div>
              <div className="field">
                <label htmlFor="set-imap-user">{tx("Benutzername / E-Mail", "Username / Email")}</label>
                <input
                  id="set-imap-user"
                  className="input"
                  value={imapUsername}
                  onChange={(e) => setImapUsername(e.target.value)}
                  placeholder="name@example.com"
                />
              </div>
              <div className="field">
                <label htmlFor="set-imap-pass">{tx("App-Passwort", "App password")}</label>
                <input
                  id="set-imap-pass"
                  type="password"
                  className="input"
                  value={imapPassword}
                  onChange={(e) => {
                    setImapPassword(e.target.value);
                    setClearImapPassword(false);
                  }}
                  placeholder={
                    loaded?.imap?.hasPassword
                      ? tx("Gespeichert — leer lassen zum Beibehalten", "Saved — leave empty to keep")
                      : tx("IMAP-Passwort / App-Passwort…", "IMAP / App password…")
                  }
                />
              </div>
              <div className="field">
                <label htmlFor="set-imap-folder">{tx("Quell-Ordner (selektiv)", "Source folder (selective)")}</label>
                <input
                  id="set-imap-folder"
                  className="input"
                  value={imapFolder}
                  onChange={(e) => setImapFolder(e.target.value)}
                  placeholder="Seshat"
                />
              </div>
              <div className="field">
                <label htmlFor="set-imap-proc">
                  {tx("Ziel-Ordner nach Import (optional)", "Processed folder after import (optional)")}
                </label>
                <input
                  id="set-imap-proc"
                  className="input"
                  value={imapProcessedFolder}
                  onChange={(e) => setImapProcessedFolder(e.target.value)}
                  placeholder={tx("Leer lassen = im Ordner belassen", "Leave empty = keep in folder")}
                />
              </div>
              <div className="field">
                <label htmlFor="set-imap-max">{tx("Max. Mails pro Abruf", "Max emails per fetch")}</label>
                <input
                  id="set-imap-max"
                  type="number"
                  min={1}
                  max={200}
                  className="input"
                  value={imapMaxPerSync}
                  onChange={(e) => setImapMaxPerSync(e.target.value)}
                />
              </div>
              <div className="field" style={{ justifyContent: "flex-end" }}>
                <label style={{ display: "inline-flex", alignItems: "center", gap: "0.45rem", cursor: "pointer" }}>
                  <input
                    type="checkbox"
                    checked={imapMarkAsRead}
                    onChange={(e) => setImapMarkAsRead(e.target.checked)}
                  />
                  <span>{tx("Importierte Mails als gelesen markieren", "Mark imported emails as read")}</span>
                </label>
              </div>
            </div>
          ) : tab === "weather" ? (
            <div className="form-grid">
              <div className="field field-full" style={{ fontSize: "0.82rem", color: "var(--text-muted)", lineHeight: 1.45 }}>
                {tx(
                  "Funktioniert weltweit ohne API-Key: Open-Meteo wählt automatisch das beste lokale Wettermodell (in Mitteleuropa ICON-D2 + ECMWF, sonst z. B. NOAA HRRR, Met Office, JMA) inkl. Regen-Nowcast (DWD RADVOR 5 Min. in Deutschland / 15-Min.-Nowcast weltweit) und täglichem Prognose-vs.-Ist-Abgleich.",
                  "Works worldwide with no API key: Open-Meteo automatically selects the best local weather model (ICON-D2 + ECMWF in Central Europe, NOAA HRRR / Met Office / JMA elsewhere) including rain nowcast (DWD RADVOR 5-min in Germany / 15-min nowcast worldwide) and daily forecast-vs-actual comparison.",
                )}
              </div>

              <div className="field field-full">
                <label style={{ display: "inline-flex", alignItems: "center", gap: "0.5rem", cursor: "pointer", fontWeight: 600 }}>
                  <input
                    type="checkbox"
                    checked={weatherEnabled}
                    onChange={(e) => setWeatherEnabled(e.target.checked)}
                  />
                  <span>{tx("Wetter-Vorhersage & Ist-Abgleich aktivieren", "Enable weather forecast & actual comparison")}</span>
                </label>
              </div>

              <div className="field field-full">
                <label htmlFor="set-weather-geo">{tx("Ort suchen (Open-Meteo Geocoding)", "Search location (Open-Meteo Geocoding)")}</label>
                <div style={{ display: "flex", gap: "0.4rem" }}>
                  <input
                    id="set-weather-geo"
                    className="input"
                    value={weatherGeoQuery}
                    onChange={(e) => setWeatherGeoQuery(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        const q = weatherGeoQuery.trim();
                        if (q.length < 2) return;
                        setWeatherGeoBusy(true);
                        api
                          .geocodeWeather(q)
                          .then(setWeatherGeoResults)
                          .catch((err) => setError(err instanceof Error ? err.message : String(err)))
                          .finally(() => setWeatherGeoBusy(false));
                      }
                    }}
                    placeholder={tx("z. B. Regensburg, München, Berlin…", "e.g. Munich, Berlin, Zurich…")}
                  />
                  <button
                    type="button"
                    className="btn"
                    disabled={weatherGeoBusy || weatherGeoQuery.trim().length < 2}
                    onClick={() => {
                      const q = weatherGeoQuery.trim();
                      if (q.length < 2) return;
                      setWeatherGeoBusy(true);
                      api
                        .geocodeWeather(q)
                        .then(setWeatherGeoResults)
                        .catch((err) => setError(err instanceof Error ? err.message : String(err)))
                        .finally(() => setWeatherGeoBusy(false));
                    }}
                  >
                    {weatherGeoBusy ? <Loader2 size={14} className="spin" /> : <Search size={14} />}
                    <span>{tx("Suchen", "Search")}</span>
                  </button>
                </div>
                {weatherGeoResults.length > 0 && (
                  <div className="weather-geo-results">
                    {weatherGeoResults.map((item, idx) => (
                      <button
                        key={`${item.name}-${item.latitude}-${item.longitude}-${idx}`}
                        type="button"
                        className="weather-geo-item"
                        onClick={() => {
                          setWeatherLocationName(item.name);
                          setWeatherLat(item.latitude.toFixed(4));
                          setWeatherLon(item.longitude.toFixed(4));
                          setWeatherEnabled(true);
                          setWeatherGeoResults([]);
                          setWeatherGeoQuery("");
                        }}
                      >
                        <strong>{item.name}</strong>
                        <span>
                          {[item.region, item.country].filter(Boolean).join(", ")} ({item.latitude.toFixed(3)}, {item.longitude.toFixed(3)})
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <div className="field field-full">
                <label htmlFor="set-weather-loc">{tx("Anzeigename des Standorts", "Location display name")}</label>
                <input
                  id="set-weather-loc"
                  className="input"
                  value={weatherLocationName}
                  onChange={(e) => setWeatherLocationName(e.target.value)}
                  placeholder={tx("z. B. Wohnort", "e.g. Home")}
                />
              </div>

              <div className="field">
                <label htmlFor="set-weather-lat">{tx("Breitengrad (Latitude)", "Latitude")}</label>
                <input
                  id="set-weather-lat"
                  className="input"
                  value={weatherLat}
                  onChange={(e) => setWeatherLat(e.target.value)}
                  placeholder="48.1351"
                />
              </div>

              <div className="field">
                <label htmlFor="set-weather-lon">{tx("Längengrad (Longitude)", "Longitude")}</label>
                <input
                  id="set-weather-lon"
                  className="input"
                  value={weatherLon}
                  onChange={(e) => setWeatherLon(e.target.value)}
                  placeholder="11.5820"
                />
              </div>

              <div className="field field-full">
                <label style={{ display: "inline-flex", alignItems: "center", gap: "0.5rem", cursor: "pointer" }}>
                  <input
                    type="checkbox"
                    checked={weatherEnableRadvor}
                    onChange={(e) => setWeatherEnableRadvor(e.target.checked)}
                  />
                  <span>
                    {tx(
                      "DWD RADVOR 5-Minuten-Regenradar (Deutschland/DACH; außerhalb automatisch 15-Min.-Nowcast)",
                      "DWD RADVOR 5-minute rain radar (Germany/Central Europe; automatically uses 15-min nowcast elsewhere)",
                    )}
                  </span>
                </label>
              </div>

              <div className="field field-full">
                <label style={{ display: "inline-flex", alignItems: "center", gap: "0.5rem", cursor: "pointer" }}>
                  <input
                    type="checkbox"
                    checked={weatherWriteFacts}
                    onChange={(e) => setWeatherWriteFacts(e.target.checked)}
                  />
                  <span>
                    {tx(
                      "Ist-Wetter automatisch als kompakte Journal-Facts speichern (Wetter, Temp Max/Min, Niederschlag)",
                      "Automatically save actual weather as compact Journal facts (Weather, Temp Max/Min, Precipitation)",
                    )}
                  </span>
                </label>
                <small style={{ color: "var(--text-muted)" }}>
                  {tx(
                    "Schreibt für abgeschlossene Tage (die bereits ein Tagesjournal haben) automatisch die gemessenen DWD-Werte – sofort nutzbar in Zeitreihen-Charts und für den KI-Assistenten.",
                    "Automatically records measured DWD values on completed daily journals — immediately queryable in time-series charts and the AI assistant.",
                  )}
                </small>
              </div>

              {loaded?.weather?.configured && loaded?.weather?.enabled && (
                <div className="field field-full">
                  <button
                    type="button"
                    className="btn btn-sm"
                    style={{ alignSelf: "flex-start" }}
                    disabled={weatherSyncing || saving}
                    onClick={() => {
                      setWeatherSyncing(true);
                      setError(null);
                      setTestResult(null);
                      api
                        .syncWeatherNow()
                        .then((res) => {
                          setTestResult({ ok: true, message: res.message });
                          window.dispatchEvent(new CustomEvent("seshat:weather-settings-changed"));
                        })
                        .catch((err) =>
                          setTestResult({
                            ok: false,
                            message: err instanceof Error ? err.message : String(err),
                          }),
                        )
                        .finally(() => setWeatherSyncing(false));
                    }}
                  >
                    {weatherSyncing ? <Loader2 size={14} className="spin" /> : <RefreshCw size={14} />}
                    <span>{tx("Vorhersage-Snapshots & DWD-Ist jetzt abrufen", "Fetch forecast snapshots & DWD actuals now")}</span>
                  </button>
                </div>
              )}
            </div>
          ) : tab === "model" ? (
            <div className="form-grid">
              <div className="field field-full" style={{ fontSize: "0.82rem", color: "var(--text-muted)", lineHeight: 1.45 }}>
                {tx(
                  "Hier legst du schlank fest, welche deiner Typen besondere Rollen in Seshat übernehmen (z. B. welche Typen als Kontakte gelten und welche automatisch nach Datum als Tab im Tagesjournal erscheinen) — ganz ohne komplizierte Typ-Vererbung.",
                  "Configure which of your types play special roles in Seshat (e.g. which types count as contacts and which appear automatically by date as tabs in your daily journal) — without complex type inheritance.",
                )}
              </div>

              <div className="field">
                <label htmlFor="wm-journal-type">{tx("Journal-Typ", "Journal type")}</label>
                <select
                  id="wm-journal-type"
                  className="select"
                  value={wmJournalTypeId}
                  onChange={(e) => setWmJournalTypeId(e.target.value)}
                >
                  <option value="">{tx("Automatisch (Name „Journal“)", 'Automatic (named "Journal")')}</option>
                  {types.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.icon} {t.title}
                    </option>
                  ))}
                </select>
              </div>

              <div className="field">
                <label htmlFor="wm-comm-type">{tx("Kommunikations-Typ", "Communication type")}</label>
                <select
                  id="wm-comm-type"
                  className="select"
                  value={wmCommTypeId}
                  onChange={(e) => setWmCommTypeId(e.target.value)}
                >
                  <option value="">{tx("Automatisch (Name „Kommunikation“)", 'Automatic (named "Communication")')}</option>
                  {types.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.icon} {t.title}
                    </option>
                  ))}
                </select>
              </div>

              <div className="field field-full">
                <label>
                  {tx(
                    "Kontakt-fähige Typen (für Live-Embeds „an/von …“ & WhatsApp-Import)",
                    'Contact-capable types (for "to/from …" live embeds & WhatsApp import)',
                  )}
                </label>
                <small style={{ color: "var(--text-muted)", marginBlockEnd: "0.35rem" }}>
                  {tx(
                    "Nur Objekte mit mindestens einem dieser Typen (z. B. Person, Firma, Arzt) werden automatisch als Kontakt zugeordnet — keine falschen Treffer mehr auf beliebige Notizen.",
                    "Only objects carrying at least one of these types (e.g. Person, Company, Doctor) are matched as contacts — preventing false matches on unrelated notes.",
                  )}
                </small>
                <div className="type-pills">
                  {types.map((t) => {
                    const active = wmContactTypeIds.includes(t.id);
                    return (
                      <button
                        key={t.id}
                        type="button"
                        className={active ? "pill pill-active" : "pill pill-toggle"}
                        onClick={() =>
                          setWmContactTypeIds((prev) =>
                            prev.includes(t.id)
                              ? prev.filter((id) => id !== t.id)
                              : [...prev, t.id],
                          )
                        }
                      >
                        <span>{t.icon}</span>
                        <span>{t.title}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="field field-full">
                <label>
                  {tx(
                    "Automatische Tagesjournal-Tabs (Objekte nach Datum einblenden)",
                    "Automatic daily journal tabs (show objects by date)",
                  )}
                </label>
                <small style={{ color: "var(--text-muted)", marginBlockEnd: "0.35rem" }}>
                  {tx(
                    "Für jeden ausgewählten Typ erscheint im Tagesjournal ein eigener Tab mit allen Objekten, deren Datums-Eigenschaft auf diesen Tag fällt (z. B. Kommunikation, Überweisungen, Pakete).",
                    "Each selected type appears as its own tab in the daily journal listing all objects whose date property matches that day (e.g. Communication, Transfers, Parcels).",
                  )}
                </small>
                <div className="type-pills">
                  {types
                    .filter((t) => t.id !== wmJournalTypeId)
                    .map((t) => {
                      const active = wmJournalTabTypeIds.includes(t.id);
                      return (
                        <button
                          key={t.id}
                          type="button"
                          className={active ? "pill pill-active" : "pill pill-toggle"}
                          onClick={() =>
                            setWmJournalTabTypeIds((prev) =>
                              prev.includes(t.id)
                                ? prev.filter((id) => id !== t.id)
                                : [...prev, t.id],
                            )
                          }
                        >
                          <span>{t.icon}</span>
                          <span>{t.title}</span>
                        </button>
                      );
                    })}
                </div>
              </div>
            </div>
          ) : tab === "webhooks" ? (
            <div className="form-grid">
              <div className="field field-full">
                <label style={{ display: "flex", alignItems: "center", gap: "0.4rem" }}>
                  <Bell size={15} />
                  <span>{tx("Tägliche Erinnerungen (Aufgaben & Geburtstage)", "Daily reminders (tasks & birthdays)")}</span>
                </label>
                <small style={{ color: "var(--text-muted)", marginBlockEnd: "0.45rem" }}>
                  {tx(
                    "Sendet einmal täglich beim Öffnen von Seshat eine lokale Benachrichtigung über fällige/überfällige Aufgaben und heutige Geburtstage (funktioniert auf Desktop & PWA).",
                    "Sends a local notification once per day when opening Seshat for due/overdue tasks and today's birthdays (works on Desktop & PWA).",
                  )}
                </small>
                <div style={{ display: "flex", flexDirection: "column", gap: "0.45rem" }}>
                  <label style={{ display: "flex", alignItems: "center", gap: "0.45rem", cursor: "pointer" }}>
                    <input
                      type="checkbox"
                      checked={reminderPrefs.enabled}
                      disabled={notifPerm === "unsupported"}
                      onChange={async (e) => {
                        const checked = e.target.checked;
                        if (checked && notifPerm !== "granted") {
                          const perm = await requestReminderPermission();
                          setNotifPerm(perm);
                          if (perm !== "granted") return;
                        }
                        const next = { ...reminderPrefs, enabled: checked };
                        setReminderPrefs(next);
                        saveReminderPrefs(next);
                      }}
                    />
                    <span>{tx("Tägliche Erinnerungen aktivieren", "Enable daily reminders")}</span>
                  </label>
                  <label style={{ display: "flex", alignItems: "center", gap: "0.45rem", cursor: "pointer", paddingInlineStart: "1.4rem", opacity: reminderPrefs.enabled ? 1 : 0.6 }}>
                    <input
                      type="checkbox"
                      checked={reminderPrefs.notifyDueTasks}
                      disabled={!reminderPrefs.enabled}
                      onChange={(e) => {
                        const next = { ...reminderPrefs, notifyDueTasks: e.target.checked };
                        setReminderPrefs(next);
                        saveReminderPrefs(next);
                      }}
                    />
                    <span>{tx("An offene & überfällige Journal-Aufgaben erinnern", "Remind about open & overdue journal tasks")}</span>
                  </label>
                  <label style={{ display: "flex", alignItems: "center", gap: "0.45rem", cursor: "pointer", paddingInlineStart: "1.4rem", opacity: reminderPrefs.enabled ? 1 : 0.6 }}>
                    <input
                      type="checkbox"
                      checked={reminderPrefs.notifyBirthdays}
                      disabled={!reminderPrefs.enabled}
                      onChange={(e) => {
                        const next = { ...reminderPrefs, notifyBirthdays: e.target.checked };
                        setReminderPrefs(next);
                        saveReminderPrefs(next);
                      }}
                    />
                    <span>{tx("An heutige Geburtstage erinnern", "Remind about today's birthdays")}</span>
                  </label>
                  <div style={{ display: "flex", alignItems: "center", gap: "0.5rem", marginBlockStart: "0.2rem", flexWrap: "wrap" }}>
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={notifPerm === "unsupported"}
                      onClick={async () => {
                        const perm = await requestReminderPermission();
                        setNotifPerm(perm);
                        if (perm === "granted") {
                          sendTestNotification();
                        }
                      }}
                    >
                      <Bell size={13} />
                      {tx("Test-Benachrichtigung senden", "Send test notification")}
                    </button>
                    <span style={{ fontSize: "0.78rem", color: "var(--text-muted)" }}>
                      {notifPerm === "granted"
                        ? tx("Berechtigung: Erlaubt ✓", "Permission: Granted ✓")
                        : notifPerm === "denied"
                          ? tx("Berechtigung: Im Browser/System blockiert", "Permission: Blocked in browser/OS")
                          : notifPerm === "unsupported"
                            ? tx("Benachrichtigungen auf dieser Plattform nicht verfügbar", "Notifications unavailable on this platform")
                            : tx("Berechtigung: Noch nicht angefragt", "Permission: Not requested yet")}
                    </span>
                  </div>
                </div>
              </div>

              <div className="field field-full" style={{ borderTop: "1px solid var(--border)", paddingBlockStart: "0.85rem" }}>
                <label style={{ display: "flex", alignItems: "center", gap: "0.4rem" }}>
                  <Webhook size={15} />
                  <span>{tx("Home Assistant & Webhook Fact-Ingest", "Home Assistant & Webhook Fact Ingest")}</span>
                </label>
                <small style={{ color: "var(--text-muted)", marginBlockEnd: "0.45rem" }}>
                  {tx(
                    "Sende Zählerstände, Sensoren oder Messwerte aus Home Assistant, n8n, Node-RED oder Apple Shortcuts direkt per HTTP POST in deinen Seshat-Server — Objekte und Eigenschaften werden automatisch per Name, Slug oder UUID aufgelöst und sofort auf alle Geräte synchronisiert.",
                    "Push meter readings, sensors, or measurements from Home Assistant, n8n, Node-RED, or Apple Shortcuts via HTTP POST to your Seshat server — entities and properties resolve automatically by title, slug, or UUID and sync live to all devices.",
                  )}
                </small>

                {(() => {
                  const base = webhookServerUrl.replace(/\/+$/, "");
                  const haYaml = `rest_command:\n  seshat_log_fact:\n    url: "${base}/api/v1/ingest/fact"\n    method: POST\n    headers:\n      Authorization: "Bearer !secret seshat_sync_token"\n      Content-Type: "application/json"\n    payload: >-\n      {\n        "entity": "{{ entity }}",\n        "predicate": "{{ predicate }}",\n        "value": {{ value }},\n        "note": "{{ note | default('Home Assistant') }}",\n        "source": "home-assistant"\n      }`;
                  const curlCmd = `curl -X POST "${base}/api/v1/ingest/fact" \\\n  -H "Authorization: Bearer YOUR_SESHAT_TOKEN" \\\n  -H "Content-Type: application/json" \\\n  -d '{"entity":"Stromzähler","predicate":"zaehlerstand","value":6152.4,"note":"Auto-Ablesung"}'`;
                  return (
                    <div style={{ display: "flex", flexDirection: "column", gap: "0.65rem" }}>
                      <div>
                        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBlockEnd: "0.25rem" }}>
                          <strong style={{ fontSize: "0.8rem" }}>Home Assistant (configuration.yaml)</strong>
                          <button
                            type="button"
                            className="btn btn-sm"
                            onClick={() => copySnippet("ha", haYaml)}
                          >
                            {copiedSnippet === "ha" ? <Check size={12} /> : <Copy size={12} />}
                            {copiedSnippet === "ha" ? tx("Kopiert", "Copied") : tx("Kopieren", "Copy")}
                          </button>
                        </div>
                        <pre className="webhook-snippet-pre">{haYaml}</pre>
                      </div>

                      <div>
                        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBlockEnd: "0.25rem" }}>
                          <strong style={{ fontSize: "0.8rem" }}>cURL / Webhook ({tx("Einzelwert oder Batch via /api/v1/ingest/facts", "Single value or batch via /api/v1/ingest/facts")})</strong>
                          <button
                            type="button"
                            className="btn btn-sm"
                            onClick={() => copySnippet("curl", curlCmd)}
                          >
                            {copiedSnippet === "curl" ? <Check size={12} /> : <Copy size={12} />}
                            {copiedSnippet === "curl" ? tx("Kopiert", "Copied") : tx("Kopieren", "Copy")}
                          </button>
                        </div>
                        <pre className="webhook-snippet-pre">{curlCmd}</pre>
                      </div>
                    </div>
                  );
                })()}
              </div>
            </div>
          ) : null}
        </div>

        <div className="dialog-footer">
          {tab !== "model" && tab !== "webhooks" ? (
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
          ) : (
            <div style={{ marginInlineEnd: "auto" }} />
          )}

          <button type="button" className="btn" onClick={onClose} disabled={saving}>
            {isDirty ? tx("Abbrechen", "Cancel") : tx("Schließen", "Close")}
          </button>
          <button
            type="submit"
            className="btn btn-primary"
            disabled={loading || saving || (!isDirty && !justSaved)}
          >
            {saving ? (
              <>
                <Loader2 size={14} className="spin" />
                <span>{tx("Speichere…", "Saving…")}</span>
              </>
            ) : justSaved ? (
              <>
                <Check size={14} />
                <span>{tx("Gespeichert", "Saved")}</span>
              </>
            ) : isDirty ? (
              <span>{tx("Speichern", "Save")}</span>
            ) : (
              <span>{tx("Gespeichert", "Saved")}</span>
            )}
          </button>
        </div>
      </form>
    </ModalDialog>
  );
}
