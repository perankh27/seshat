export interface PwaVersionInfo {
  version: string;
  entryScript: string | null;
}

export interface PwaUpdateCheckResult {
  hasUpdate: boolean;
  remoteVersion: string;
  currentVersion: string;
}

export interface ApplyPwaUpdateOptions {
  onFallbackFailed?: () => void;
}

export function getCurrentEntryScript(): string | null {
  if (typeof document === "undefined") return null;
  const scripts = Array.from(document.querySelectorAll<HTMLScriptElement>('script[type="module"][src]'));
  for (const s of scripts) {
    const src = s.getAttribute("src");
    if (src && src.startsWith("/assets/")) return src;
  }
  return null;
}

export function buildPwaRefreshUrl(href?: string): string {
  const ts = String(Date.now());
  try {
    const base = href ?? (typeof window !== "undefined" ? window.location.href : "https://localhost/");
    const url = new URL(base);
    url.searchParams.set("_refresh", ts);
    return `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return `/?_refresh=${ts}`;
  }
}

export function cleanupRefreshQueryParam(): void {
  if (typeof window === "undefined") return;
  try {
    const url = new URL(window.location.href);
    if (url.searchParams.has("_refresh")) {
      url.searchParams.delete("_refresh");
      const clean = `${url.pathname}${url.search}${url.hash}`;
      window.history.replaceState(window.history.state, "", clean || "/");
    }
  } catch {
    // Ignore history errors
  }
}

export async function checkForPwaUpdate(): Promise<PwaUpdateCheckResult | null> {
  const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
  const timeoutId =
    controller && typeof window !== "undefined"
      ? window.setTimeout(() => controller.abort(), 8000)
      : null;

  try {
    const resp = await fetch(`/api/v1/web/version?t=${Date.now()}`, {
      method: "GET",
      cache: "no-store",
      signal: controller?.signal,
      headers: {
        "Cache-Control": "no-cache",
      },
    });
    if (!resp.ok) return null;
    const data = (await resp.json()) as Partial<PwaVersionInfo>;
    const remoteVersion = typeof data.version === "string" ? data.version.trim() : "";
    const remoteEntry = typeof data.entryScript === "string" ? data.entryScript.trim() : null;
    if (!remoteVersion) return null;

    const currentScript = getCurrentEntryScript();
    // In production Vite builds, the entry script filename contains a content hash
    // (which includes __APP_VERSION__). If both script paths are known and identical,
    // the client is already running the exact deployed bundle — never trigger a phantom loop.
    const hasUpdate =
      currentScript && remoteEntry
        ? remoteEntry !== currentScript
        : remoteVersion !== __APP_VERSION__;

    return {
      hasUpdate,
      remoteVersion,
      currentVersion: __APP_VERSION__,
    };
  } catch {
    return null;
  } finally {
    if (timeoutId !== null && typeof window !== "undefined") {
      window.clearTimeout(timeoutId);
    }
  }
}

/**
 * Triggers a cache-busted reload synchronously inside the user click handler.
 *
 * IMPORTANT for iOS Standalone PWAs:
 * - Never `await navigator.serviceWorker.getRegistrations()` or `await window.caches.keys()`
 *   before navigating: on iOS WebKit after background resume, those IPC promises can hang
 *   indefinitely and also break synchronous user activation.
 * - Use a relative same-origin URL (`/?_refresh=...`) so iOS keeps the navigation inside
 *   the standalone WebClip scope, and add tiered fallbacks if `location.replace()` is ignored.
 */
export function applyPwaUpdate(options?: ApplyPwaUpdateOptions): void {
  if (typeof window === "undefined") return;

  const target = buildPwaRefreshUrl(window.location.href);

  // Best-effort non-blocking cleanup (Seshat does not register a Service Worker)
  try {
    if ("serviceWorker" in navigator && navigator.serviceWorker.controller) {
      navigator.serviceWorker
        .getRegistrations()
        .then((regs) => Promise.all(regs.map((r) => r.unregister().catch(() => false))))
        .catch(() => {});
    }
  } catch {
    // Ignore SW errors
  }

  try {
    if ("caches" in window && window.caches) {
      window.caches
        .keys()
        .then((keys) => Promise.all(keys.map((k) => window.caches.delete(k).catch(() => false))))
        .catch(() => {});
    }
  } catch {
    // Ignore Cache API errors
  }

  let unloaded = false;
  const markUnloaded = () => {
    unloaded = true;
  };
  window.addEventListener("pagehide", markUnloaded, { once: true });
  window.addEventListener("beforeunload", markUnloaded, { once: true });

  // 1. Primary: synchronous relative replace inside user gesture
  try {
    window.location.replace(target);
  } catch {
    try {
      window.location.assign(target);
    } catch {
      try {
        window.location.reload();
      } catch {
        // Handled by fallback timer
      }
    }
  }

  // 2. Fallback if iOS standalone WebKit ignored location.replace()
  window.setTimeout(() => {
    if (unloaded) return;
    try {
      window.location.assign(target);
    } catch {
      // Proceed to reload fallback
    }
  }, 700);

  // 3. Final navigation fallback: explicit reload
  window.setTimeout(() => {
    if (unloaded) return;
    try {
      window.location.reload();
    } catch {
      // Proceed to error callback
    }
  }, 1600);

  // 4. If still alive after 3.2s (e.g. offline or WebKit container locked), recover UI
  window.setTimeout(() => {
    if (unloaded) return;
    window.removeEventListener("pagehide", markUnloaded);
    window.removeEventListener("beforeunload", markUnloaded);
    options?.onFallbackFailed?.();
  }, 3200);
}
