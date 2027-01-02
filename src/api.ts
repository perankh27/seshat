import { invoke } from "@tauri-apps/api/core";
import { getLocale, tx } from "./i18n";
import {
  enqueueOfflineWrite,
  flushOfflineOutbox,
  isOfflineNetworkError,
  offlineCacheGet,
  offlineCachePut,
} from "./utils/offlineCache";
import type {
  AddAttachmentInput,
  AiModelOption,
  AnytypeImportInput,
  AnytypeImportResult,
  AnytypePreview,
  AppUpdateInfo,
  AssistantChatRequest,
  AssistantChatResponse,
  AssistantStatus,
  AttachmentData,
  AttachmentMeta,
  BankImportInput,
  BankImportPreview,
  BankImportResult,
  BulkSyncContactsRequest,
  BulkSyncContactsResult,
  CarddavContactSummary,
  ClipPageRequest,
  ClipPageResponse,
  TranslateTextRequest,
  TranslateTextResponse,
  CreateEntityInput,
  CreatePredicateInput,
  BatchToggleNextcloudTasksResult,
  DayRelatedEntity,
  EmailImportPreview,
  EmailImportResult,
  Entity,
  EntityCarddavStatus,
  EntityDetail,
  EntityRefBadge,
  EntityRevision,
  Fact,
  HealthResponse,
  ImapSyncResult,
  ImmichAssetDataResponse,
  ImmichDayPhotosResponse,
  ImportEmailRequest,
  ImportWhatsappRequest,
  IntegrationTestResult,
  JournalNoteEntry,
  JournalTaskSyncResult,
  NextcloudBirthdayStatus,
  NextcloudTasksOverview,
  ObsidianImportInput,
  ObsidianImportResult,
  ObsidianPreview,
  OcrAttachmentResult,
  PredicateDef,
  PublicServerSettings,
  GeocodeResultItem,
  WeatherAccuracyResponse,
  WeatherDayResponse,
  WeatherSyncSummary,
  QuickCapturePreview,
  RecordFactInput,
  RescheduleNextcloudTasksResult,
  RescheduleTaskEntry,
  SearchHit,
  SyncConfig,
  SyncEntityContactRequest,
  SyncEntityContactResult,
  SyncRunResult,
  SyncStatus,
  TimelineEntry,
  TimelineFilter,
  ToggleNextcloudTaskResult,
  TrashedEntityItem,
  TypeDatabaseView,
  UpdateEntityInput,
  UpdateFactInput,
  UpdatePredicateInput,
  UpdateServerSettingsInput,
  WhatsappImportPreview,
  WhatsappImportResult,
  WorkspaceOverview,
  ZipExportResult,
  ZipRestorePreview,
  ZipRestoreResult,
} from "./types";

const WEB_TOKEN_KEY = "seshat_web_token";

export function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export interface TmuxSessionInfo {
  name: string;
  windows: number;
  attached: boolean;
  createdTs: number;
}

export interface RemoteStatusResponse {
  configured: boolean;
  online: boolean;
  host: string;
  sshPort: number;
  username: string;
  macAddress: string;
  broadcastIp: string;
  wolPort: number;
  hasMac: boolean;
  sshKeyPath: string;
  hasSshKey: boolean;
  defaultSession: string;
  defaultCommand: string;
  sessions: TmuxSessionInfo[];
  error: string | null;
}

export interface UpdateRemoteSettingsPayload {
  host?: string;
  sshPort?: number;
  username?: string;
  macAddress?: string;
  broadcastIp?: string;
  wolPort?: number;
  sshKeyPath?: string;
  defaultSession?: string;
  defaultCommand?: string;
}

export interface RemoteWakeResponse {
  sent: boolean;
  macAddress: string;
  broadcastIp: string;
  wolPort: number;
}

export interface RemotePaneResponse {
  session: string;
  text: string;
  lines: number;
}

export interface RemoteSendResponse {
  session: string;
  sent: boolean;
  paneText: string;
}

export function getWebToken(): string {
  try {
    return localStorage.getItem(WEB_TOKEN_KEY) ?? "";
  } catch {
    return "";
  }
}

export function setWebToken(token: string): void {
  try {
    localStorage.setItem(WEB_TOKEN_KEY, token.trim());
  } catch {
    // ignore storage errors
  }
}

export function clearWebToken(): void {
  try {
    localStorage.removeItem(WEB_TOKEN_KEY);
  } catch {
    // ignore
  }
}

export class WebAuthError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "WebAuthError";
    this.status = status;
  }
}

async function webFetchRaw(path: string, init: RequestInit = {}, tokenOverride?: string): Promise<Response> {
  const token = (tokenOverride ?? getWebToken()).trim();
  const headers = new Headers(init.headers);
  if (token) {
    headers.set("Authorization", `Bearer ${token}`);
  }
  if (init.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }

  const resp = await fetch(path, { ...init, headers });
  if (resp.status === 401 || resp.status === 503) {
    let msg =
      resp.status === 401
        ? tx("Ungültiger oder fehlender Sync-Token.", "Invalid or missing sync token.")
        : tx("Server-Token ist nicht konfiguriert (503).", "Server sync token is not configured (503).");
    try {
      const body = (await resp.json()) as { error?: string };
      if (body.error) msg = body.error;
    } catch {
      // ignore parse error
    }
    throw new WebAuthError(resp.status, msg);
  }
  if (!resp.ok) {
    let msg = `HTTP ${resp.status}`;
    try {
      const body = (await resp.json()) as { error?: string };
      if (body.error) msg = body.error;
    } catch {
      // ignore
    }
    throw new Error(msg);
  }
  return resp;
}

async function webFetch<T>(path: string, init: RequestInit = {}, tokenOverride?: string): Promise<T> {
  const resp = await webFetchRaw(path, init, tokenOverride);
  if (resp.status === 204) {
    return undefined as T;
  }
  return (await resp.json()) as T;
}

async function webFetchText(path: string, init: RequestInit = {}): Promise<string> {
  const resp = await webFetchRaw(path, init);
  return await resp.text();
}

export function connectWebLiveSocket(onUpdate: () => void): () => void {
  if (isTauriRuntime()) return () => {};
  let closed = false;
  let hasConnectedOnce = false;
  let ws: WebSocket | null = null;
  let retryTimer: number | null = null;
  let backoffMs = 2000;

  const connect = () => {
    if (closed) return;
    const token = getWebToken().trim();
    if (!token) return;
    const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
    const url = `${proto}//${window.location.host}/api/v1/sync/ws?token=${encodeURIComponent(token)}`;
    ws = new WebSocket(url);
    ws.onopen = () => {
      backoffMs = 2000;
      if (hasConnectedOnce) {
        // Catch up any changes missed while disconnected (e.g. overnight sleep)
        onUpdate();
      }
      hasConnectedOnce = true;
    };
    ws.onmessage = () => {
      onUpdate();
    };
    ws.onclose = () => {
      if (closed) return;
      retryTimer = window.setTimeout(connect, backoffMs);
      backoffMs = Math.min(backoffMs * 2, 30_000);
    };
    ws.onerror = () => {
      ws?.close();
    };
  };

  connect();

  return () => {
    closed = true;
    if (retryTimer) window.clearTimeout(retryTimer);
    ws?.close();
  };
}

function offlineNamespace(): string {
  const tok = getWebToken().trim();
  let h = 2166136261;
  for (let i = 0; i < tok.length; i += 1) {
    h ^= tok.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return `ws_${(h >>> 0).toString(36)}`;
}

async function webFetchCached<T>(cacheKey: string, path: string): Promise<T> {
  const nsKey = `${offlineNamespace()}:${cacheKey}`;
  try {
    const fresh = await webFetch<T>(path);
    void offlineCachePut(nsKey, fresh);
    return fresh;
  } catch (err) {
    if (isOfflineNetworkError(err)) {
      const cached = await offlineCacheGet<T>(nsKey);
      if (cached !== null) return cached;
    }
    throw err;
  }
}

export interface CurrentWorkspaceInfo {
  id: string;
  label: string;
  multiWorkspace: boolean;
}

export const api = {
  async verifyWebToken(token: string): Promise<WorkspaceOverview> {
    return webFetch<WorkspaceOverview>("/api/v1/web/overview", {}, token);
  },

  async getCurrentWorkspaceInfo(tokenOverride?: string): Promise<CurrentWorkspaceInfo | null> {
    if (isTauriRuntime()) return null;
    try {
      return await webFetch<CurrentWorkspaceInfo>("/api/v1/workspaces/current", {}, tokenOverride);
    } catch {
      return null;
    }
  },

  async flushOfflineQueue(): Promise<{ flushed: number; remaining: number; lastError: string | null }> {
    if (isTauriRuntime()) return { flushed: 0, remaining: 0, lastError: null };
    return flushOfflineOutbox(async (item) => {
      if (item.kind === "updateEntity") {
        const input = item.payload as UpdateEntityInput;
        await webFetch<Entity>(`/api/v1/web/entities/${encodeURIComponent(input.id)}`, {
          method: "PUT",
          body: JSON.stringify(input),
        });
      } else if (item.kind === "recordFact") {
        const input = item.payload as RecordFactInput;
        await webFetch<Fact>("/api/v1/web/facts", {
          method: "POST",
          body: JSON.stringify(input),
        });
      } else if (item.kind === "updateFact") {
        const input = item.payload as UpdateFactInput;
        await webFetch<Fact>(`/api/v1/web/facts/${encodeURIComponent(input.factId)}`, {
          method: "PUT",
          body: JSON.stringify(input),
        });
      }
    });
  },

  getWorkspaceOverview(): Promise<WorkspaceOverview> {
    if (isTauriRuntime()) return invoke<WorkspaceOverview>("get_workspace_overview");
    return webFetchCached<WorkspaceOverview>("overview", "/api/v1/web/overview");
  },

  getTypeDatabaseView(typeId: string): Promise<TypeDatabaseView> {
    if (isTauriRuntime()) {
      return invoke<TypeDatabaseView>("get_type_database_view", { typeId });
    }
    return webFetchCached<TypeDatabaseView>(
      `typeDb:${typeId}`,
      `/api/v1/web/types/${encodeURIComponent(typeId)}/database`,
    );
  },

  getEntityDetail(entityId: string): Promise<EntityDetail> {
    if (isTauriRuntime()) return invoke<EntityDetail>("get_entity_detail", { entityId });
    return webFetchCached<EntityDetail>(
      `entity:${entityId}`,
      `/api/v1/web/entities/${encodeURIComponent(entityId)}`,
    );
  },

  createEntity(input: CreateEntityInput): Promise<Entity> {
    if (isTauriRuntime()) return invoke<Entity>("create_entity", { input });
    return webFetch<Entity>("/api/v1/web/entities", {
      method: "POST",
      body: JSON.stringify(input),
    });
  },

  async updateEntity(input: UpdateEntityInput): Promise<Entity> {
    if (isTauriRuntime()) return invoke<Entity>("update_entity", { input });
    try {
      const updated = await webFetch<Entity>(
        `/api/v1/web/entities/${encodeURIComponent(input.id)}`,
        {
          method: "PUT",
          body: JSON.stringify(input),
        },
      );
      return updated;
    } catch (err) {
      if (isOfflineNetworkError(err)) {
        const nsKey = `${offlineNamespace()}:entity:${input.id}`;
        const cached = await offlineCacheGet<EntityDetail>(nsKey);
        const now = new Date().toISOString();
        const optimistic: Entity = {
          id: input.id,
          kind: cached?.entity.kind ?? "object",
          title: input.title ?? cached?.entity.title ?? "",
          icon: input.icon ?? cached?.entity.icon ?? "📄",
          color: input.color !== undefined ? input.color : (cached?.entity.color ?? null),
          docJson: input.docJson ?? cached?.entity.docJson ?? { type: "doc", content: [] },
          createdAt: cached?.entity.createdAt ?? now,
          updatedAt: now,
          archived: cached?.entity.archived ?? false,
        };
        if (cached) {
          void offlineCachePut(nsKey, { ...cached, entity: optimistic });
        }
        await enqueueOfflineWrite("updateEntity", input, optimistic.title || input.id);
        return optimistic;
      }
      throw err;
    }
  },

  listEntityRevisions(entityId: string, limit = 150): Promise<EntityRevision[]> {
    if (isTauriRuntime()) {
      return invoke<EntityRevision[]>("list_entity_revisions", { entityId, limit });
    }
    return webFetch<EntityRevision[]>(
      `/api/v1/web/entities/${encodeURIComponent(entityId)}/revisions?limit=${limit}`,
    );
  },

  restoreEntityRevision(
    entityId: string,
    opId: string,
    restoreTitle = false,
  ): Promise<Entity> {
    if (isTauriRuntime()) {
      return invoke<Entity>("restore_entity_revision", { entityId, opId, restoreTitle });
    }
    return webFetch<Entity>(
      `/api/v1/web/entities/${encodeURIComponent(entityId)}/revisions/restore`,
      {
        method: "POST",
        body: JSON.stringify({ opId, restoreTitle }),
      },
    );
  },

  resolveEntityConflict(
    entityId: string,
    mode: "branch" | "keep_both" | "keep_current",
    opts?: { branchOpId?: string; customDocJson?: Record<string, unknown> },
  ): Promise<Entity> {
    if (isTauriRuntime()) {
      return invoke<Entity>("resolve_entity_conflict", {
        entityId,
        mode,
        branchOpId: opts?.branchOpId ?? null,
        customDocJson: opts?.customDocJson ?? null,
      });
    }
    return webFetch<Entity>(
      `/api/v1/web/entities/${encodeURIComponent(entityId)}/conflict/resolve`,
      {
        method: "POST",
        body: JSON.stringify({
          mode,
          branchOpId: opts?.branchOpId ?? null,
          customDocJson: opts?.customDocJson ?? null,
        }),
      },
    );
  },

  setEntityArchived(entityId: string, archived: boolean): Promise<Entity> {
    if (isTauriRuntime()) return invoke<Entity>("set_entity_archived", { entityId, archived });
    return webFetch<Entity>(`/api/v1/web/entities/${encodeURIComponent(entityId)}/archive`, {
      method: "POST",
      body: JSON.stringify({ archived }),
    });
  },

  deleteEntity(entityId: string): Promise<void> {
    if (isTauriRuntime()) return invoke<void>("delete_entity", { entityId });
    return webFetch<void>(`/api/v1/web/entities/${encodeURIComponent(entityId)}`, {
      method: "DELETE",
    });
  },

  listTrashedEntities(): Promise<TrashedEntityItem[]> {
    if (isTauriRuntime()) return invoke<TrashedEntityItem[]>("list_trashed_entities");
    return webFetch<TrashedEntityItem[]>("/api/v1/web/trash");
  },

  restoreEntity(entityId: string): Promise<Entity> {
    if (isTauriRuntime()) return invoke<Entity>("restore_entity", { entityId });
    return webFetch<Entity>(`/api/v1/web/trash/${encodeURIComponent(entityId)}/restore`, {
      method: "POST",
    });
  },

  purgeEntity(entityId: string): Promise<void> {
    if (isTauriRuntime()) return invoke<void>("purge_entity", { entityId });
    return webFetch<void>(`/api/v1/web/trash/${encodeURIComponent(entityId)}`, {
      method: "DELETE",
    });
  },

  async emptyTrash(): Promise<number> {
    if (isTauriRuntime()) return invoke<number>("empty_trash");
    const res = await webFetch<{ purged: number }>("/api/v1/web/trash", { method: "DELETE" });
    return res.purged ?? 0;
  },

  async previewWorkspaceZip(input: { file?: File; path?: string }): Promise<ZipRestorePreview> {
    if (isTauriRuntime()) {
      if (input.file) {
        const buf = await input.file.arrayBuffer();
        const bytes = new Uint8Array(buf);
        let binary = "";
        const chunk = 0x8000;
        for (let i = 0; i < bytes.length; i += chunk) {
          binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
        }
        return invoke<ZipRestorePreview>("preview_workspace_zip", {
          path: null,
          dataBase64: btoa(binary),
        });
      }
      return invoke<ZipRestorePreview>("preview_workspace_zip", {
        path: input.path ?? null,
        dataBase64: null,
      });
    }
    if (!input.file) {
      throw new Error(tx("Bitte eine ZIP- oder JSON-Datei auswählen.", "Please select a ZIP or JSON file."));
    }
    const token = getWebToken();
    const res = await fetch("/api/v1/web/import/zip/preview", {
      method: "POST",
      headers: {
        "Content-Type": "application/octet-stream",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: input.file,
    });
    if (!res.ok) {
      const txt = await res.text().catch(() => res.statusText);
      throw new Error(txt || `HTTP ${res.status}`);
    }
    return (await res.json()) as ZipRestorePreview;
  },

  async importWorkspaceZip(input: {
    file?: File;
    path?: string;
    overwriteExisting?: boolean;
  }): Promise<ZipRestoreResult> {
    if (isTauriRuntime()) {
      if (input.file) {
        const buf = await input.file.arrayBuffer();
        const bytes = new Uint8Array(buf);
        let binary = "";
        const chunk = 0x8000;
        for (let i = 0; i < bytes.length; i += chunk) {
          binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
        }
        return invoke<ZipRestoreResult>("import_workspace_zip", {
          path: null,
          dataBase64: btoa(binary),
          overwriteExisting: Boolean(input.overwriteExisting),
        });
      }
      return invoke<ZipRestoreResult>("import_workspace_zip", {
        path: input.path ?? null,
        dataBase64: null,
        overwriteExisting: Boolean(input.overwriteExisting),
      });
    }
    if (!input.file) {
      throw new Error(tx("Bitte eine ZIP- oder JSON-Datei auswählen.", "Please select a ZIP or JSON file."));
    }
    const token = getWebToken();
    const qs = input.overwriteExisting ? "?overwrite=true" : "?overwrite=false";
    const res = await fetch(`/api/v1/web/import/zip${qs}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/octet-stream",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: input.file,
    });
    if (!res.ok) {
      const txt = await res.text().catch(() => res.statusText);
      throw new Error(txt || `HTTP ${res.status}`);
    }
    return (await res.json()) as ZipRestoreResult;
  },

  toggleEntityType(entityId: string, typeId: string): Promise<EntityRefBadge[]> {
    if (isTauriRuntime()) return invoke<EntityRefBadge[]>("toggle_entity_type", { entityId, typeId });
    return webFetch<EntityRefBadge[]>(
      `/api/v1/web/entities/${encodeURIComponent(entityId)}/types/${encodeURIComponent(typeId)}`,
      { method: "POST" },
    );
  },

  createPredicate(input: CreatePredicateInput): Promise<PredicateDef> {
    if (isTauriRuntime()) return invoke<PredicateDef>("create_predicate", { input });
    return webFetch<PredicateDef>("/api/v1/web/predicates", {
      method: "POST",
      body: JSON.stringify(input),
    });
  },

  updatePredicate(input: UpdatePredicateInput): Promise<PredicateDef> {
    if (isTauriRuntime()) return invoke<PredicateDef>("update_predicate", { input });
    return webFetch<PredicateDef>(`/api/v1/web/predicates/${encodeURIComponent(input.id)}`, {
      method: "PUT",
      body: JSON.stringify(input),
    });
  },

  async recordFact(input: RecordFactInput): Promise<Fact> {
    if (isTauriRuntime()) return invoke<Fact>("record_fact", { input });
    try {
      return await webFetch<Fact>("/api/v1/web/facts", {
        method: "POST",
        body: JSON.stringify(input),
      });
    } catch (err) {
      if (isOfflineNetworkError(err)) {
        const now = new Date().toISOString();
        await enqueueOfflineWrite("recordFact", input, `Fact (${input.predicateId.slice(0, 8)})`);
        return {
          id: `offline-${Date.now()}`,
          subjectId: input.subjectId,
          predicateId: input.predicateId,
          valueNumber: input.valueNumber ?? null,
          valueText: input.valueText ?? null,
          valueBool: input.valueBool ?? null,
          valueEntityId: input.valueEntityId ?? null,
          observedAt: input.observedAt ?? now,
          recordedAt: now,
          note: input.note ?? null,
          metaJson: input.metaJson ?? { offlineQueued: true },
          retractedAt: null,
          supersedesFactId: input.supersedesFactId ?? null,
        };
      }
      throw err;
    }
  },

  async updateFact(input: UpdateFactInput): Promise<Fact> {
    if (isTauriRuntime()) return invoke<Fact>("update_fact", { input });
    try {
      return await webFetch<Fact>(`/api/v1/web/facts/${encodeURIComponent(input.factId)}`, {
        method: "PUT",
        body: JSON.stringify(input),
      });
    } catch (err) {
      if (isOfflineNetworkError(err)) {
        const now = new Date().toISOString();
        await enqueueOfflineWrite("updateFact", input, `Fact-Update (${input.factId.slice(0, 8)})`);
        return {
          id: input.factId,
          subjectId: "",
          predicateId: "",
          valueNumber: input.valueNumber ?? null,
          valueText: input.valueText ?? null,
          valueBool: input.valueBool ?? null,
          valueEntityId: input.valueEntityId ?? null,
          observedAt: input.observedAt ?? now,
          recordedAt: now,
          note: input.note ?? null,
          metaJson: { offlineQueued: true },
          retractedAt: null,
          supersedesFactId: null,
        };
      }
      throw err;
    }
  },

  updateFactNote(factId: string, note: string | null): Promise<Fact> {
    if (isTauriRuntime()) return invoke<Fact>("update_fact_note", { factId, note });
    return webFetch<Fact>(`/api/v1/web/facts/${encodeURIComponent(factId)}/note`, {
      method: "PUT",
      body: JSON.stringify({ note }),
    });
  },

  retractFact(factId: string): Promise<void> {
    if (isTauriRuntime()) return invoke<void>("retract_fact", { factId });
    return webFetch<void>(`/api/v1/web/facts/${encodeURIComponent(factId)}`, {
      method: "DELETE",
    });
  },

  listTimeline(limit = 100): Promise<TimelineEntry[]> {
    if (isTauriRuntime()) return invoke<TimelineEntry[]>("list_timeline", { limit });
    return webFetch<TimelineEntry[]>(`/api/v1/web/timeline?limit=${limit}`);
  },

  listTimelineFiltered(filter: TimelineFilter): Promise<TimelineEntry[]> {
    if (isTauriRuntime()) return invoke<TimelineEntry[]>("list_timeline_filtered", { filter });
    const params = new URLSearchParams();
    if (filter.entityId) params.set("entity_id", filter.entityId);
    if (filter.predicateId) params.set("predicate_id", filter.predicateId);
    if (filter.from) params.set("from", filter.from);
    if (filter.to) params.set("to", filter.to);
    if (filter.query) params.set("q", filter.query);
    if (filter.limit) params.set("limit", String(filter.limit));
    return webFetch<TimelineEntry[]>(`/api/v1/web/timeline?${params.toString()}`);
  },

  listJournalNotes(from: string, to: string): Promise<JournalNoteEntry[]> {
    if (isTauriRuntime()) {
      return invoke<JournalNoteEntry[]>("list_journal_notes", { from, to });
    }
    const params = new URLSearchParams();
    if (from) params.set("from", from);
    if (to) params.set("to", to);
    return webFetch<JournalNoteEntry[]>(`/api/v1/web/journal/notes?${params.toString()}`);
  },

  searchWorkspace(query: string, limit = 40, typeId?: string): Promise<SearchHit[]> {
    const cleanTypeId = typeId?.trim() || undefined;
    if (isTauriRuntime()) {
      return invoke<SearchHit[]>("search_workspace", {
        query,
        limit,
        typeId: cleanTypeId ?? null,
      });
    }
    const qs = new URLSearchParams({ q: query, limit: String(limit) });
    if (cleanTypeId) qs.set("typeId", cleanTypeId);
    return webFetch<SearchHit[]>(`/api/v1/web/search?${qs.toString()}`);
  },

  addAttachment(input: AddAttachmentInput): Promise<AttachmentMeta> {
    if (isTauriRuntime()) return invoke<AttachmentMeta>("add_attachment", { input });
    return webFetch<AttachmentMeta>(
      `/api/v1/web/entities/${encodeURIComponent(input.entityId)}/attachments`,
      {
        method: "POST",
        body: JSON.stringify(input),
      },
    );
  },

  getAttachmentData(attachmentId: string): Promise<AttachmentData> {
    if (isTauriRuntime()) return invoke<AttachmentData>("get_attachment_data", { attachmentId });
    return webFetch<AttachmentData>(
      `/api/v1/web/attachments/${encodeURIComponent(attachmentId)}/data`,
    );
  },

  getWebAttachmentUrl(attachmentId: string): string {
    const token = encodeURIComponent(getWebToken().trim());
    return `/api/v1/web/attachments/${encodeURIComponent(attachmentId)}?token=${token}`;
  },

  deleteAttachment(attachmentId: string): Promise<void> {
    if (isTauriRuntime()) return invoke<void>("delete_attachment", { attachmentId });
    return webFetch<void>(`/api/v1/web/attachments/${encodeURIComponent(attachmentId)}`, {
      method: "DELETE",
    });
  },

  ocrAttachment(attachmentId: string, forceAi = false): Promise<OcrAttachmentResult> {
    if (isTauriRuntime()) {
      return invoke<OcrAttachmentResult>("ocr_attachment", { attachmentId, forceAi });
    }
    return webFetch<OcrAttachmentResult>(
      `/api/v1/web/attachments/${encodeURIComponent(attachmentId)}/ocr`,
      {
        method: "POST",
        body: JSON.stringify({ forceAi }),
      },
    );
  },

  transcribeAttachment(attachmentId: string, forceCloud = false): Promise<OcrAttachmentResult> {
    if (isTauriRuntime()) {
      return invoke<OcrAttachmentResult>("transcribe_attachment", { attachmentId, forceCloud });
    }
    return webFetch<OcrAttachmentResult>(
      `/api/v1/web/attachments/${encodeURIComponent(attachmentId)}/transcribe`,
      {
        method: "POST",
        body: JSON.stringify({ forceCloud }),
      },
    );
  },

  exportWorkspaceJson(): Promise<string> {
    if (isTauriRuntime()) return invoke<string>("export_workspace_json");
    return webFetchText("/api/v1/web/export/json");
  },

  async exportWorkspaceZip(targetPath?: string): Promise<ZipExportResult> {
    if (isTauriRuntime()) {
      return invoke<ZipExportResult>("export_workspace_zip", {
        targetPath: targetPath?.trim() ? targetPath.trim() : null,
      });
    }
    const token = getWebToken();
    const res = await fetch("/api/v1/web/export/zip", {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    if (res.status === 401 || res.status === 503) {
      const txt = await res.text().catch(() => "");
      throw new WebAuthError(
        res.status,
        txt ||
          tx(
            "Ungültiges Sync-Token oder Server nicht freigegeben.",
            "Invalid sync token or server access denied.",
          ),
      );
    }
    if (!res.ok) {
      const txt = await res.text().catch(() => res.statusText);
      throw new Error(txt || `HTTP ${res.status}`);
    }
    const blob = await res.blob();
    const disp = res.headers.get("content-disposition") ?? "";
    const match = /filename="([^"]+)"/.exec(disp);
    const filename = match?.[1] ?? `seshat-vollbackup-${new Date().toISOString().slice(0, 10)}.zip`;

    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 5000);

    return {
      path: filename,
      sizeBytes: blob.size,
      entityCount: Number(res.headers.get("x-seshat-entities") ?? "0") || 0,
      archivedEntityCount: 0,
      factCount: Number(res.headers.get("x-seshat-facts") ?? "0") || 0,
      attachmentCount: Number(res.headers.get("x-seshat-attachments") ?? "0") || 0,
      attachmentBytes: 0,
    };
  },

  exportEntityMarkdown(entityId: string): Promise<string> {
    if (isTauriRuntime()) return invoke<string>("export_entity_markdown", { entityId });
    return webFetchText(`/api/v1/web/export/markdown/${encodeURIComponent(entityId)}`);
  },

  exportFactsCsv(entityId?: string, predicateId?: string): Promise<string> {
    if (isTauriRuntime()) {
      return invoke<string>("export_facts_csv", {
        entityId: entityId ?? null,
        predicateId: predicateId ?? null,
      });
    }
    const params = new URLSearchParams();
    if (entityId) params.set("entity_id", entityId);
    if (predicateId) params.set("predicate_id", predicateId);
    const qs = params.toString();
    return webFetchText(`/api/v1/web/export/csv${qs ? `?${qs}` : ""}`);
  },

  previewQuickCapture(raw: string): Promise<QuickCapturePreview> {
    if (isTauriRuntime()) return invoke<QuickCapturePreview>("preview_quick_capture", { raw });
    return webFetch<QuickCapturePreview>(
      `/api/v1/web/quick-capture/preview?raw=${encodeURIComponent(raw)}`,
    );
  },

  commitQuickCapture(raw: string): Promise<TimelineEntry> {
    if (isTauriRuntime()) return invoke<TimelineEntry>("commit_quick_capture", { raw });
    return webFetch<TimelineEntry>("/api/v1/web/quick-capture/commit", {
      method: "POST",
      body: JSON.stringify({ raw }),
    });
  },

  getSyncStatus(): Promise<SyncStatus> {
    if (!isTauriRuntime()) {
      return Promise.resolve({
        deviceId: "web-client",
        serverUrl: window.location.origin,
        lanUrl: "",
        hasToken: Boolean(getWebToken()),
        autoSync: true,
        pendingOps: 0,
        lastPulledSeq: 0,
        lastSyncAt: null,
        lastError: null,
        activeEndpoint: window.location.origin,
      });
    }
    return invoke<SyncStatus>("get_sync_status");
  },

  saveSyncConfig(config: SyncConfig): Promise<SyncStatus> {
    if (!isTauriRuntime()) {
      return Promise.reject(new Error("Im Web-Modus direkt mit dem Server verbunden."));
    }
    return invoke<SyncStatus>("save_sync_config", { config });
  },

  testSyncConnection(config?: SyncConfig): Promise<HealthResponse> {
    if (!isTauriRuntime()) {
      return webFetch<HealthResponse>("/health");
    }
    return invoke<HealthResponse>("test_sync_connection", { config: config ?? null });
  },

  triggerSync(): Promise<SyncRunResult> {
    if (!isTauriRuntime()) {
      return Promise.reject(new Error("Im Web-Modus immer live synchronisiert."));
    }
    return invoke<SyncRunResult>("trigger_sync");
  },

  seedDemoData(locale: string = getLocale()): Promise<void> {
    if (!isTauriRuntime()) {
      return Promise.resolve();
    }
    return invoke<void>("seed_demo_data", { locale });
  },

  previewAnytypeExport(path: string): Promise<AnytypePreview> {
    if (!isTauriRuntime()) {
      return Promise.reject(
        new Error(
          tx(
            "Der Anytype-Import aus lokalen ZIP-/Ordner-Exporten steht in der Desktop-App zur Verfügung.",
            "Importing local Anytype ZIP/folder exports is available in the Desktop app.",
          ),
        ),
      );
    }
    return invoke<AnytypePreview>("preview_anytype_export", { path });
  },

  importAnytypeExport(input: AnytypeImportInput): Promise<AnytypeImportResult> {
    if (!isTauriRuntime()) {
      return Promise.reject(
        new Error(
          tx(
            "Der Anytype-Import steht in der Desktop-App zur Verfügung.",
            "Anytype import is available in the Desktop app.",
          ),
        ),
      );
    }
    return invoke<AnytypeImportResult>("import_anytype_export", { input });
  },

  previewObsidianVault(path: string): Promise<ObsidianPreview> {
    if (!isTauriRuntime()) {
      return Promise.reject(
        new Error(
          tx(
            "Der Obsidian-/Markdown-Import steht in der Desktop-App zur Verfügung.",
            "Obsidian / Markdown import is available in the Desktop app.",
          ),
        ),
      );
    }
    return invoke<ObsidianPreview>("preview_obsidian_vault", { path });
  },

  importObsidianVault(input: ObsidianImportInput): Promise<ObsidianImportResult> {
    if (!isTauriRuntime()) {
      return Promise.reject(
        new Error(
          tx(
            "Der Obsidian-/Markdown-Import steht in der Desktop-App zur Verfügung.",
            "Obsidian / Markdown import is available in the Desktop app.",
          ),
        ),
      );
    }
    return invoke<ObsidianImportResult>("import_obsidian_vault", { input });
  },

  previewBankImport(filename: string, dataBase64: string): Promise<BankImportPreview> {
    if (!isTauriRuntime()) {
      return webFetch<BankImportPreview>("/api/v1/web/import/bank/preview", {
        method: "POST",
        body: JSON.stringify({ filename, dataBase64 }),
      });
    }
    return invoke<BankImportPreview>("preview_bank_import", { filename, dataBase64 });
  },

  importBankFile(input: BankImportInput): Promise<BankImportResult> {
    if (!isTauriRuntime()) {
      return webFetch<BankImportResult>("/api/v1/web/import/bank", {
        method: "POST",
        body: JSON.stringify(input),
      });
    }
    return invoke<BankImportResult>("import_bank_file", { input });
  },

  previewWhatsappImport(
    filename: string,
    dataBase64: string,
    contactTypeIds: string[] = [],
  ): Promise<WhatsappImportPreview> {
    if (!isTauriRuntime()) {
      return webFetch<WhatsappImportPreview>("/api/v1/web/import/whatsapp/preview", {
        method: "POST",
        body: JSON.stringify({ filename, dataBase64, contactTypeIds }),
      });
    }
    return invoke<WhatsappImportPreview>("preview_whatsapp_import", {
      filename,
      dataBase64,
      contactTypeIds,
    });
  },

  importWhatsappFile(input: ImportWhatsappRequest): Promise<WhatsappImportResult> {
    if (!isTauriRuntime()) {
      return webFetch<WhatsappImportResult>("/api/v1/web/import/whatsapp", {
        method: "POST",
        body: JSON.stringify(input),
      });
    }
    return invoke<WhatsappImportResult>("import_whatsapp_file", { input });
  },

  previewEmailImport(filename: string, dataBase64: string): Promise<EmailImportPreview> {
    if (!isTauriRuntime()) {
      return webFetch<EmailImportPreview>("/api/v1/web/import/email/preview", {
        method: "POST",
        body: JSON.stringify({ filename, dataBase64 }),
      });
    }
    return invoke<EmailImportPreview>("preview_email_import", { filename, dataBase64 });
  },

  importEmailFile(input: ImportEmailRequest): Promise<EmailImportResult> {
    if (!isTauriRuntime()) {
      return webFetch<EmailImportResult>("/api/v1/web/import/email", {
        method: "POST",
        body: JSON.stringify(input),
      });
    }
    return invoke<EmailImportResult>("import_email_file", { input });
  },

  syncImapNow(): Promise<ImapSyncResult> {
    if (!isTauriRuntime()) {
      return webFetch<ImapSyncResult>("/api/v1/web/imap/sync", { method: "POST" });
    }
    return invoke<ImapSyncResult>("sync_imap_now");
  },

  listDayRelatedEntities(dayKey: string, typeIds: string[]): Promise<DayRelatedEntity[]> {
    if (typeIds.length === 0) return Promise.resolve([]);
    if (!isTauriRuntime()) {
      const qs = new URLSearchParams({ typeIds: typeIds.join(",") });
      return webFetch<DayRelatedEntity[]>(
        `/api/v1/web/day/${encodeURIComponent(dayKey)}/entities?${qs.toString()}`,
      );
    }
    return invoke<DayRelatedEntity[]>("list_day_related_entities", { dayKey, typeIds });
  },

  async openExternalUrl(url: string): Promise<void> {
    const trimmed = url.trim();
    if (!/^(?:https?:\/\/|mailto:)/i.test(trimmed)) return;
    if (isTauriRuntime()) {
      try {
        await invoke<void>("open_external_url", { url: trimmed });
        return;
      } catch {
        // Fallback to window.open if command unavailable
      }
    }
    window.open(trimmed, "_blank", "noopener,noreferrer");
  },

  getNextcloudBirthdayStatus(entityId: string): Promise<NextcloudBirthdayStatus> {
    if (!isTauriRuntime()) {
      return webFetch<NextcloudBirthdayStatus>(
        `/api/v1/web/entities/${encodeURIComponent(entityId)}/nextcloud-birthday`,
      );
    }
    return invoke<NextcloudBirthdayStatus>("get_nextcloud_birthday_status", { entityId });
  },

  syncNextcloudBirthday(
    entityId: string,
    payload?: { date?: string; title?: string; typeNames?: string[] },
  ): Promise<NextcloudBirthdayStatus> {
    if (!isTauriRuntime()) {
      return webFetch<NextcloudBirthdayStatus>(
        `/api/v1/web/entities/${encodeURIComponent(entityId)}/nextcloud-birthday`,
        {
          method: "POST",
          body: JSON.stringify(payload ?? {}),
        },
      );
    }
    return invoke<NextcloudBirthdayStatus>("sync_nextcloud_birthday", {
      entityId,
      date: payload?.date ?? null,
      title: payload?.title ?? null,
      typeNames: payload?.typeNames ?? null,
    });
  },

  deleteNextcloudBirthday(entityId: string): Promise<NextcloudBirthdayStatus> {
    if (!isTauriRuntime()) {
      return webFetch<NextcloudBirthdayStatus>(
        `/api/v1/web/entities/${encodeURIComponent(entityId)}/nextcloud-birthday`,
        { method: "DELETE" },
      );
    }
    return invoke<NextcloudBirthdayStatus>("delete_nextcloud_birthday", { entityId });
  },

  syncJournalNextcloudTasks(): Promise<JournalTaskSyncResult> {
    if (!isTauriRuntime()) {
      return webFetch<JournalTaskSyncResult>("/api/v1/web/journal/sync-nextcloud", {
        method: "POST",
      });
    }
    return invoke<JournalTaskSyncResult>("sync_journal_nextcloud_tasks");
  },

  getNextcloudTasks(): Promise<NextcloudTasksOverview> {
    if (!isTauriRuntime()) {
      return webFetch<NextcloudTasksOverview>("/api/v1/web/nextcloud/tasks");
    }
    return invoke<NextcloudTasksOverview>("get_nextcloud_tasks");
  },

  toggleNextcloudTask(payload: {
    href: string;
    completed: boolean;
    linkedEntityId?: string | null;
  }): Promise<ToggleNextcloudTaskResult> {
    if (!isTauriRuntime()) {
      return webFetch<ToggleNextcloudTaskResult>("/api/v1/web/nextcloud/tasks/toggle", {
        method: "POST",
        body: JSON.stringify({
          href: payload.href,
          completed: payload.completed,
          linkedEntityId: payload.linkedEntityId ?? null,
        }),
      });
    }
    return invoke<ToggleNextcloudTaskResult>("toggle_nextcloud_task", {
      href: payload.href,
      completed: payload.completed,
      linkedEntityId: payload.linkedEntityId ?? null,
    });
  },

  batchToggleNextcloudTasks(
    items: Array<{ href: string; completed: boolean; linkedEntityId?: string | null }>,
  ): Promise<BatchToggleNextcloudTasksResult> {
    const normalized = items.map((item) => ({
      href: item.href,
      completed: item.completed,
      linkedEntityId: item.linkedEntityId ?? null,
    }));
    if (!isTauriRuntime()) {
      return webFetch<BatchToggleNextcloudTasksResult>("/api/v1/web/nextcloud/tasks/batch-toggle", {
        method: "POST",
        body: JSON.stringify({ items: normalized }),
      });
    }
    return invoke<BatchToggleNextcloudTasksResult>("batch_toggle_nextcloud_tasks", {
      items: normalized,
    });
  },

  rescheduleNextcloudTasks(items: RescheduleTaskEntry[]): Promise<RescheduleNextcloudTasksResult> {
    if (!isTauriRuntime()) {
      return webFetch<RescheduleNextcloudTasksResult>("/api/v1/web/nextcloud/tasks/reschedule", {
        method: "POST",
        body: JSON.stringify({ items }),
      });
    }
    return invoke<RescheduleNextcloudTasksResult>("reschedule_nextcloud_tasks", { items });
  },

  getAssistantStatus(): Promise<AssistantStatus> {
    if (!isTauriRuntime()) {
      return webFetch<AssistantStatus>("/api/v1/web/assistant/status");
    }
    return invoke<AssistantStatus>("get_assistant_status");
  },

  chatWithAssistant(req: AssistantChatRequest): Promise<AssistantChatResponse> {
    if (!isTauriRuntime()) {
      return webFetch<AssistantChatResponse>("/api/v1/web/assistant/chat", {
        method: "POST",
        body: JSON.stringify(req),
      });
    }
    return invoke<AssistantChatResponse>("chat_with_assistant", { req });
  },

  getRemoteStatus(): Promise<RemoteStatusResponse> {
    if (isTauriRuntime()) {
      return Promise.reject(
        new Error(
          tx(
            "Remote-SSH & Wake-on-LAN werden über den Seshat-Server (Web-UI/PWA) ausgeführt.",
            "Remote SSH & Wake-on-LAN run via the Seshat server (Web UI / PWA).",
          ),
        ),
      );
    }
    return webFetch<RemoteStatusResponse>("/api/v1/web/remote/status");
  },

  updateRemoteSettings(payload: UpdateRemoteSettingsPayload): Promise<RemoteStatusResponse> {
    if (isTauriRuntime()) {
      return Promise.reject(
        new Error(
          tx(
            "Remote-Einstellungen werden über den Seshat-Server (Web-UI/PWA) gespeichert.",
            "Remote settings are saved via the Seshat server (Web UI / PWA).",
          ),
        ),
      );
    }
    return webFetch<RemoteStatusResponse>("/api/v1/web/remote/settings", {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },

  wakeRemoteHost(): Promise<RemoteWakeResponse> {
    if (isTauriRuntime()) {
      return Promise.reject(
        new Error(
          tx(
            "Wake-on-LAN wird über den Seshat-Server (Web-UI/PWA) gesendet.",
            "Wake-on-LAN is sent via the Seshat server (Web UI / PWA).",
          ),
        ),
      );
    }
    return webFetch<RemoteWakeResponse>("/api/v1/web/remote/wake", { method: "POST" });
  },

  ensureRemoteSession(session: string, command?: string): Promise<{ session: string }> {
    return webFetch<{ session: string }>("/api/v1/web/remote/sessions/ensure", {
      method: "POST",
      body: JSON.stringify({ session, command }),
    });
  },

  getRemotePane(session: string, lines = 180): Promise<RemotePaneResponse> {
    const qs = new URLSearchParams({ session, lines: String(lines) });
    return webFetch<RemotePaneResponse>(`/api/v1/web/remote/pane?${qs.toString()}`);
  },

  sendRemoteCommand(payload: {
    session: string;
    text: string;
    pressEnter?: boolean;
    waitMs?: number;
    lines?: number;
  }): Promise<RemoteSendResponse> {
    return webFetch<RemoteSendResponse>("/api/v1/web/remote/send", {
      method: "POST",
      body: JSON.stringify({
        session: payload.session,
        text: payload.text,
        pressEnter: payload.pressEnter ?? true,
        waitMs: payload.waitMs ?? 700,
        lines: payload.lines ?? 180,
      }),
    });
  },

  getRemoteTerminalWsUrl(session: string): string {
    const token = getWebToken().trim();
    const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
    const qs = new URLSearchParams({ session });
    if (token) qs.set("token", token);
    return `${proto}//${window.location.host}/api/v1/web/remote/terminal/ws?${qs.toString()}`;
  },

  getServerSettings(): Promise<PublicServerSettings> {
    if (!isTauriRuntime()) {
      return webFetch<PublicServerSettings>("/api/v1/web/settings");
    }
    return invoke<PublicServerSettings>("get_server_settings");
  },

  updateServerSettings(payload: UpdateServerSettingsInput): Promise<PublicServerSettings> {
    if (!isTauriRuntime()) {
      return webFetch<PublicServerSettings>("/api/v1/web/settings", {
        method: "PUT",
        body: JSON.stringify(payload),
      });
    }
    return invoke<PublicServerSettings>("update_server_settings", { payload });
  },

  testServerIntegration(
    kind: "ai" | "sensitive_ai" | "caldav" | "immich" | "transcription" | "imap" | "weather",
    draft?: UpdateServerSettingsInput,
  ): Promise<IntegrationTestResult> {
    if (!isTauriRuntime()) {
      const path =
        kind === "ai"
          ? "/api/v1/web/settings/test-ai"
          : kind === "sensitive_ai"
            ? "/api/v1/web/settings/test-sensitive-ai"
            : kind === "immich"
              ? "/api/v1/web/settings/test-immich"
              : kind === "transcription"
                ? "/api/v1/web/settings/test-transcription"
                : kind === "imap"
                  ? "/api/v1/web/settings/test-imap"
                  : kind === "weather"
                    ? "/api/v1/web/settings/test-weather"
                    : "/api/v1/web/settings/test-caldav";
      return webFetch<IntegrationTestResult>(path, {
        method: "POST",
        body: draft ? JSON.stringify(draft) : undefined,
      });
    }
    return invoke<IntegrationTestResult>("test_server_integration", {
      kind,
      draft: draft ?? null,
    });
  },

  getImmichDayPhotos(
    date: string,
    range?: { from?: string; to?: string },
  ): Promise<ImmichDayPhotosResponse> {
    if (isTauriRuntime()) {
      return invoke<ImmichDayPhotosResponse>("get_immich_day_photos", {
        date,
        from: range?.from ?? null,
        to: range?.to ?? null,
      });
    }
    const qs = new URLSearchParams({ date });
    if (range?.from) qs.set("from", range.from);
    if (range?.to) qs.set("to", range.to);
    return webFetch<ImmichDayPhotosResponse>(`/api/v1/web/immich/day?${qs.toString()}`);
  },

  getImmichAssetData(
    assetId: string,
    size: "thumbnail" | "preview" = "thumbnail",
  ): Promise<ImmichAssetDataResponse> {
    if (isTauriRuntime()) {
      return invoke<ImmichAssetDataResponse>("get_immich_asset_data", { assetId, size });
    }
    return webFetch<ImmichAssetDataResponse>(
      `/api/v1/web/immich/assets/${encodeURIComponent(assetId)}/data?size=${size}`,
    );
  },

  getWebImmichAssetUrl(assetId: string, size: "thumbnail" | "preview" = "thumbnail"): string {
    const token = encodeURIComponent(getWebToken().trim());
    return `/api/v1/web/immich/assets/${encodeURIComponent(assetId)}/${size}?token=${token}`;
  },

  getWeatherDay(date: string): Promise<WeatherDayResponse> {
    if (isTauriRuntime()) {
      return invoke<WeatherDayResponse>("get_weather_day", { date });
    }
    return webFetch<WeatherDayResponse>(
      `/api/v1/web/weather/day?date=${encodeURIComponent(date)}`,
    );
  },

  getWeatherAccuracy(days = 30): Promise<WeatherAccuracyResponse> {
    if (isTauriRuntime()) {
      return invoke<WeatherAccuracyResponse>("get_weather_accuracy", { days });
    }
    return webFetch<WeatherAccuracyResponse>(`/api/v1/web/weather/accuracy?days=${days}`);
  },

  geocodeWeather(query: string): Promise<GeocodeResultItem[]> {
    if (isTauriRuntime()) {
      return invoke<GeocodeResultItem[]>("geocode_weather_location", { query });
    }
    return webFetch<GeocodeResultItem[]>(
      `/api/v1/web/weather/geocode?q=${encodeURIComponent(query)}`,
    );
  },

  syncWeatherNow(): Promise<WeatherSyncSummary> {
    if (isTauriRuntime()) {
      return invoke<WeatherSyncSummary>("sync_weather_now");
    }
    return webFetch<WeatherSyncSummary>("/api/v1/web/weather/sync", { method: "POST" });
  },

  writeWeatherDayFacts(date: string): Promise<{ ok: boolean }> {
    if (isTauriRuntime()) {
      return invoke<{ ok: boolean }>("write_weather_day_facts", { date });
    }
    return webFetch<{ ok: boolean }>(
      `/api/v1/web/weather/write-day-facts?date=${encodeURIComponent(date)}`,
      { method: "POST" },
    );
  },

  listAiModels(
    draft?: UpdateServerSettingsInput,
    target: "standard" | "sensitive" = "standard",
  ): Promise<AiModelOption[]> {
    if (!isTauriRuntime()) {
      const path =
        target === "sensitive"
          ? "/api/v1/web/settings/sensitive-ai-models"
          : "/api/v1/web/settings/ai-models";
      return webFetch<AiModelOption[]>(path, {
        method: "POST",
        body: draft ? JSON.stringify(draft) : undefined,
      });
    }
    return invoke<AiModelOption[]>("list_ai_models", {
      draft: draft ?? null,
      target,
    });
  },

  async checkAppUpdate(): Promise<AppUpdateInfo> {
    if (isTauriRuntime()) {
      return invoke<AppUpdateInfo>("check_app_update");
    }
    const currentVersion = __APP_VERSION__;
    const res = await fetch("https://api.github.com/repos/perankh27/seshat/releases/latest", {
      headers: { Accept: "application/vnd.github+json" },
    });
    if (res.status === 404) {
      return {
        currentVersion,
        latestVersion: null,
        updateAvailable: false,
        status: "no_published_release",
        releaseName: null,
        releaseNotes: null,
        publishedAt: null,
        releaseUrl: "https://github.com/perankh27/seshat/releases",
        downloadUrl: null,
        downloadFilename: null,
        canAutoInstall: false,
        autoInstallNote: null,
        platform: "web",
      };
    }
    if (!res.ok) {
      throw new Error(`GitHub API HTTP ${res.status}`);
    }
    const rel = (await res.json()) as {
      tag_name?: string;
      name?: string;
      body?: string;
      html_url?: string;
      published_at?: string;
      draft?: boolean;
      prerelease?: boolean;
    };
    if (rel.draft || rel.prerelease || !rel.tag_name) {
      return {
        currentVersion,
        latestVersion: null,
        updateAvailable: false,
        status: "no_published_release",
        releaseName: null,
        releaseNotes: null,
        publishedAt: null,
        releaseUrl: "https://github.com/perankh27/seshat/releases",
        downloadUrl: null,
        downloadFilename: null,
        canAutoInstall: false,
        autoInstallNote: null,
        platform: "web",
      };
    }
    const latestClean = rel.tag_name.trim().replace(/^[vV]/, "");
    const updateAvailable = isNewerStableSemver(currentVersion, latestClean);
    return {
      currentVersion,
      latestVersion: latestClean,
      updateAvailable,
      status: updateAvailable ? "update_available" : "up_to_date",
      releaseName: rel.name?.trim() || null,
      releaseNotes: rel.body?.trim() || null,
      publishedAt: rel.published_at || null,
      releaseUrl: rel.html_url || "https://github.com/perankh27/seshat/releases",
      downloadUrl: null,
      downloadFilename: null,
      canAutoInstall: false,
      autoInstallNote: null,
      platform: "web",
    };
  },

  installAppUpdate(): Promise<void> {
    if (!isTauriRuntime()) {
      return Promise.reject(
        new Error(
          tx(
            "Automatische Installation ist nur in der Desktop-App verfügbar.",
            "Automatic installation is only available in the desktop app.",
          ),
        ),
      );
    }
    return invoke<void>("install_app_update");
  },

  listCarddavContacts(query?: string): Promise<CarddavContactSummary[]> {
    if (!isTauriRuntime()) {
      const qs = query?.trim() ? `?q=${encodeURIComponent(query.trim())}` : "";
      return webFetch<CarddavContactSummary[]>(`/api/v1/web/carddav/contacts${qs}`);
    }
    return invoke<CarddavContactSummary[]>("list_carddav_contacts", {
      query: query?.trim() || null,
    });
  },

  getEntityCarddavStatus(entityId: string): Promise<EntityCarddavStatus> {
    if (!isTauriRuntime()) {
      return webFetch<EntityCarddavStatus>(
        `/api/v1/web/entities/${encodeURIComponent(entityId)}/carddav-contact`,
      );
    }
    return invoke<EntityCarddavStatus>("get_entity_carddav_status", { entityId });
  },

  syncEntityCarddavContact(
    entityId: string,
    payload: SyncEntityContactRequest,
  ): Promise<SyncEntityContactResult> {
    if (!isTauriRuntime()) {
      return webFetch<SyncEntityContactResult>(
        `/api/v1/web/entities/${encodeURIComponent(entityId)}/carddav-contact/sync`,
        {
          method: "POST",
          body: JSON.stringify(payload),
        },
      );
    }
    return invoke<SyncEntityContactResult>("sync_entity_carddav_contact", {
      entityId,
      payload,
    });
  },

  unlinkEntityCarddavContact(entityId: string): Promise<EntityCarddavStatus> {
    if (!isTauriRuntime()) {
      return webFetch<EntityCarddavStatus>(
        `/api/v1/web/entities/${encodeURIComponent(entityId)}/carddav-contact`,
        { method: "DELETE" },
      );
    }
    return invoke<EntityCarddavStatus>("unlink_entity_carddav_contact", { entityId });
  },

  bulkSyncCarddavContacts(
    payload: BulkSyncContactsRequest,
  ): Promise<BulkSyncContactsResult> {
    if (!isTauriRuntime()) {
      return webFetch<BulkSyncContactsResult>("/api/v1/web/carddav/sync", {
        method: "POST",
        body: JSON.stringify(payload),
      });
    }
    return invoke<BulkSyncContactsResult>("bulk_sync_carddav_contacts", { payload });
  },

  clipPage(payload: ClipPageRequest): Promise<ClipPageResponse> {
    if (!isTauriRuntime()) {
      return webFetch<ClipPageResponse>("/api/v1/web/clip-page", {
        method: "POST",
        body: JSON.stringify(payload),
      });
    }
    return invoke<ClipPageResponse>("clip_web_page", { payload });
  },

  translateText(payload: TranslateTextRequest): Promise<TranslateTextResponse> {
    if (!isTauriRuntime()) {
      return webFetch<TranslateTextResponse>("/api/v1/web/translate", {
        method: "POST",
        body: JSON.stringify(payload),
      });
    }
    return invoke<TranslateTextResponse>("translate_text", { payload });
  },
};

function isNewerStableSemver(current: string, latest: string): boolean {
  const cleanLat = latest.trim().replace(/^[vV]/, "").split("+")[0];
  if (cleanLat.includes("-")) return false;
  const latParts = cleanLat.split(".").map((n) => Number.parseInt(n, 10));
  if (latParts.some((n) => Number.isNaN(n))) return false;
  const [lMaj = 0, lMin = 0, lPat = 0] = latParts;

  const cleanCurFull = current.trim().replace(/^[vV]/, "").split("+")[0];
  const [curCore, curPre] = cleanCurFull.split("-");
  const curParts = curCore.split(".").map((n) => Number.parseInt(n, 10));
  if (curParts.some((n) => Number.isNaN(n))) return false;
  const [cMaj = 0, cMin = 0, cPat = 0] = curParts;

  if (lMaj !== cMaj) return lMaj > cMaj;
  if (lMin !== cMin) return lMin > cMin;
  if (lPat !== cPat) return lPat > cPat;
  return Boolean(curPre);
}
