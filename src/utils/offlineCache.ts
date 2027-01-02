// IndexedDB Offline Read Cache & Persistent Write Queue for Web / iOS PWA

const DB_NAME = "seshat_offline_v1";
const DB_VERSION = 1;
const STORE_KV = "kv";
const STORE_OUTBOX = "outbox";
export const OFFLINE_EVENT = "seshat-offline-state-changed";

export type OfflineWriteKind = "updateEntity" | "recordFact" | "updateFact";

export interface OfflineOutboxItem {
  id: string;
  createdAt: string;
  kind: OfflineWriteKind;
  payload: unknown;
  label: string;
  retries: number;
  lastError?: string;
}

let dbPromise: Promise<IDBDatabase> | null = null;

function openOfflineDb(): Promise<IDBDatabase> {
  if (typeof indexedDB === "undefined") {
    return Promise.reject(new Error("IndexedDB unavailable"));
  }
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_KV)) {
        db.createObjectStore(STORE_KV);
      }
      if (!db.objectStoreNames.contains(STORE_OUTBOX)) {
        db.createObjectStore(STORE_OUTBOX, { keyPath: "id" });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("IndexedDB open failed"));
  });
  return dbPromise;
}

export function isOfflineNetworkError(err: unknown): boolean {
  if (typeof navigator !== "undefined" && navigator.onLine === false) return true;
  if (err instanceof TypeError) return true;
  if (err instanceof Error) {
    const msg = err.message.toLowerCase();
    return (
      msg.includes("failed to fetch") ||
      msg.includes("networkerror") ||
      msg.includes("load failed") ||
      msg.includes("network request failed")
    );
  }
  return false;
}

export function notifyOfflineStateChanged(): void {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(OFFLINE_EVENT));
  }
}

export async function offlineCachePut(key: string, value: unknown): Promise<void> {
  try {
    const db = await openOfflineDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_KV, "readwrite");
      tx.objectStore(STORE_KV).put(
        { value, savedAt: Date.now() },
        key,
      );
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // ignore quota / private browsing errors
  }
}

export async function offlineCacheGet<T>(key: string): Promise<T | null> {
  try {
    const db = await openOfflineDb();
    return await new Promise<T | null>((resolve, reject) => {
      const tx = db.transaction(STORE_KV, "readonly");
      const req = tx.objectStore(STORE_KV).get(key);
      req.onsuccess = () => {
        const rec = req.result as { value: T; savedAt: number } | undefined;
        resolve(rec ? rec.value : null);
      };
      req.onerror = () => reject(req.error);
    });
  } catch {
    return null;
  }
}

export async function offlineCacheClearAll(): Promise<void> {
  try {
    const db = await openOfflineDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction([STORE_KV, STORE_OUTBOX], "readwrite");
      tx.objectStore(STORE_KV).clear();
      tx.objectStore(STORE_OUTBOX).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    notifyOfflineStateChanged();
  } catch {
    // ignore
  }
}

export async function enqueueOfflineWrite(
  kind: OfflineWriteKind,
  payload: unknown,
  label: string,
): Promise<OfflineOutboxItem> {
  const item: OfflineOutboxItem = {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`,
    createdAt: new Date().toISOString(),
    kind,
    payload,
    label,
    retries: 0,
  };
  const db = await openOfflineDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_OUTBOX, "readwrite");
    tx.objectStore(STORE_OUTBOX).put(item);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  notifyOfflineStateChanged();
  return item;
}

export async function listOfflineOutbox(): Promise<OfflineOutboxItem[]> {
  try {
    const db = await openOfflineDb();
    const items = await new Promise<OfflineOutboxItem[]>((resolve, reject) => {
      const tx = db.transaction(STORE_OUTBOX, "readonly");
      const req = tx.objectStore(STORE_OUTBOX).getAll();
      req.onsuccess = () => resolve((req.result as OfflineOutboxItem[]) ?? []);
      req.onerror = () => reject(req.error);
    });
    return items.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  } catch {
    return [];
  }
}

export async function removeOfflineOutboxItem(id: string): Promise<void> {
  try {
    const db = await openOfflineDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_OUTBOX, "readwrite");
      tx.objectStore(STORE_OUTBOX).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    notifyOfflineStateChanged();
  } catch {
    // ignore
  }
}

export async function updateOfflineOutboxItem(item: OfflineOutboxItem): Promise<void> {
  try {
    const db = await openOfflineDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_OUTBOX, "readwrite");
      tx.objectStore(STORE_OUTBOX).put(item);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    notifyOfflineStateChanged();
  } catch {
    // ignore
  }
}

export async function countOfflineOutbox(): Promise<number> {
  const items = await listOfflineOutbox();
  return items.length;
}

export async function flushOfflineOutbox(
  executor: (item: OfflineOutboxItem) => Promise<void>,
): Promise<{ flushed: number; remaining: number; lastError: string | null }> {
  const items = await listOfflineOutbox();
  if (items.length === 0) {
    return { flushed: 0, remaining: 0, lastError: null };
  }
  let flushed = 0;
  let lastError: string | null = null;
  for (const item of items) {
    try {
      await executor(item);
      await removeOfflineOutboxItem(item.id);
      flushed += 1;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      lastError = msg;
      await updateOfflineOutboxItem({
        ...item,
        retries: item.retries + 1,
        lastError: msg,
      });
      if (isOfflineNetworkError(err)) {
        break;
      }
    }
  }
  const remaining = await countOfflineOutbox();
  notifyOfflineStateChanged();
  return { flushed, remaining, lastError };
}
