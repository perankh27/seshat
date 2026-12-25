const DEFAULT_SERVER_URL = "http://localhost:8080";
const STORAGE_KEYS = {
  serverUrl: "seshatServerUrl",
  syncToken: "seshatSyncToken",
  recent: "seshatRecentArchives",
};

const hostLabel = document.getElementById("hostLabel");
const siteWarn = document.getElementById("siteWarn");
const tokenWarn = document.getElementById("tokenWarn");
const archiveBtn = document.getElementById("archiveBtn");
const statusEl = document.getElementById("status");
const resultCard = document.getElementById("resultCard");
const resultBadge = document.getElementById("resultBadge");
const resultTitle = document.getElementById("resultTitle");
const resultMeta = document.getElementById("resultMeta");
const openEntityLink = document.getElementById("openEntityLink");
const recentSection = document.getElementById("recentSection");
const recentList = document.getElementById("recentList");
const seshatHomeLink = document.getElementById("seshatHomeLink");
const settingsPanel = document.getElementById("settings");
const settingsToggle = document.getElementById("settingsToggle");
const baseUrlInput = document.getElementById("baseUrlInput");
const tokenInput = document.getElementById("tokenInput");
const testConnBtn = document.getElementById("testConnBtn");
const saveSettingsBtn = document.getElementById("saveSettingsBtn");

let activeTab = null;

async function getConfig() {
  const stored = await chrome.storage.local.get([
    STORAGE_KEYS.serverUrl,
    STORAGE_KEYS.syncToken,
    STORAGE_KEYS.recent,
  ]);
  return {
    serverUrl: (stored[STORAGE_KEYS.serverUrl] || DEFAULT_SERVER_URL).replace(/\/+$/, ""),
    syncToken: (stored[STORAGE_KEYS.syncToken] || "").trim(),
    recent: Array.isArray(stored[STORAGE_KEYS.recent]) ? stored[STORAGE_KEYS.recent] : [],
  };
}

function setStatus(text, cls = "") {
  statusEl.textContent = text;
  statusEl.className = cls ? `status ${cls}` : "status";
}

function entityUrl(serverUrl, entityId) {
  return `${serverUrl}/?entity=${encodeURIComponent(entityId)}`;
}

function renderRecent(recent, serverUrl) {
  recentList.textContent = "";
  if (!recent || recent.length === 0) {
    recentSection.hidden = true;
    return;
  }
  recentSection.hidden = false;
  for (const item of recent.slice(0, 5)) {
    const li = document.createElement("li");
    li.className = "recent-item";
    const a = document.createElement("a");
    a.href = entityUrl(serverUrl, item.entityId);
    a.target = "_blank";
    a.rel = "noopener";

    const titleSpan = document.createElement("span");
    titleSpan.className = "recent-item-title";
    titleSpan.textContent = item.title || "(ohne Titel)";

    const priceSpan = document.createElement("span");
    priceSpan.className = "recent-item-price";
    priceSpan.textContent = item.total && item.total !== "0.00 EUR" ? item.total : item.source || "";

    a.appendChild(titleSpan);
    a.appendChild(priceSpan);
    li.appendChild(a);
    recentList.appendChild(li);
  }
}

async function ensureHostPermission(serverUrl) {
  let originPattern = "";
  try {
    const u = new URL(serverUrl);
    originPattern = `${u.protocol}//${u.host}/*`;
  } catch {
    throw new Error("Ungültige Seshat Server-URL.");
  }

  const hasPerm = await chrome.permissions.contains({ origins: [originPattern] });
  if (hasPerm) return;

  const granted = await chrome.permissions.request({ origins: [originPattern] });
  if (!granted) {
    throw new Error(`Zugriff auf ${originPattern} wurde nicht erlaubt.`);
  }
}

async function init() {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    activeTab = tab || null;

    let host = "";
    try {
      host = tab && tab.url ? new URL(tab.url).hostname : "";
    } catch {
      host = "";
    }
    hostLabel.textContent = host || "(unbekannt)";

    const looksLikeShop = /(?:^|\.)ebay\.|(?:^|\.)etsy\./i.test(host);
    siteWarn.classList.toggle("show", host !== "" && !looksLikeShop);

    const cfg = await getConfig();
    baseUrlInput.value = cfg.serverUrl;
    tokenInput.value = cfg.syncToken;
    seshatHomeLink.href = cfg.serverUrl;

    const missingToken = !cfg.syncToken;
    tokenWarn.classList.toggle("show", missingToken);
    if (missingToken) {
      settingsPanel.hidden = false;
    }

    renderRecent(cfg.recent, cfg.serverUrl);
  } catch (err) {
    setStatus(`Initialisierungsfehler: ${err.message}`, "err");
  }
}

archiveBtn.addEventListener("click", async () => {
  if (!activeTab || !activeTab.id) {
    setStatus("Kein aktiver Tab gefunden.", "err");
    return;
  }

  const cfg = await getConfig();
  if (!cfg.syncToken) {
    settingsPanel.hidden = false;
    tokenWarn.classList.add("show");
    setStatus("Bitte zuerst das Seshat Sync-Token speichern.", "err");
    return;
  }

  archiveBtn.disabled = true;
  resultCard.hidden = true;
  setStatus("Lese Bestellseite …", "busy");

  try {
    await ensureHostPermission(cfg.serverUrl);

    const results = await chrome.scripting.executeScript({
      target: { tabId: activeTab.id },
      func: () => document.documentElement.outerHTML,
    });
    const html = results?.[0]?.result;
    if (!html) {
      throw new Error("Seiteninhalt konnte nicht gelesen werden.");
    }

    setStatus("Archiviere in Seshat (inkl. Fotos) …", "busy");

    const response = await fetch(`${cfg.serverUrl}/api/v1/web/archive/order`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${cfg.syncToken}`,
      },
      body: JSON.stringify({
        htmlContent: html,
        pageUrl: activeTab.url || "",
      }),
    });

    const text = await response.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = null;
    }

    if (!response.ok) {
      const msg = data?.error || `HTTP ${response.status}`;
      throw new Error(msg);
    }

    const label = data.updated ? "Aktualisiert" : "Neu archiviert";
    const platform = data.source === "etsy" ? "Etsy" : "eBay";
    resultBadge.textContent = `${label} · ${platform}`;
    resultTitle.textContent = data.title || "(ohne Titel)";

    const metaParts = [];
    if (data.seller) metaParts.push(data.seller);
    if (data.total && data.total !== "0.00 EUR") metaParts.push(data.total);
    if (data.purchaseDate) metaParts.push(data.purchaseDate);
    if (data.attachmentsCreated > 0) {
      metaParts.push(`${data.attachmentsCreated} Foto${data.attachmentsCreated === 1 ? "" : "s"}`);
    }
    resultMeta.textContent = metaParts.join(" · ");
    openEntityLink.href = entityUrl(cfg.serverUrl, data.entityId);
    resultCard.hidden = false;

    const nextRecent = [
      {
        entityId: data.entityId,
        title: data.title,
        total: data.total,
        source: platform,
        archivedAt: Date.now(),
      },
      ...cfg.recent.filter((r) => r.entityId !== data.entityId),
    ].slice(0, 8);
    await chrome.storage.local.set({ [STORAGE_KEYS.recent]: nextRecent });
    renderRecent(nextRecent, cfg.serverUrl);

    const warnNote =
      Array.isArray(data.warnings) && data.warnings.length > 0
        ? ` (${data.warnings.length} Hinweis${data.warnings.length === 1 ? "" : "e"})`
        : "";
    setStatus(`Erfolgreich in Seshat gespeichert${warnNote}.`, "ok");
  } catch (err) {
    setStatus(`Fehler: ${err.message}`, "err");
  } finally {
    archiveBtn.disabled = false;
  }
});

settingsToggle.addEventListener("click", () => {
  settingsPanel.hidden = !settingsPanel.hidden;
});

saveSettingsBtn.addEventListener("click", async () => {
  const serverUrl = baseUrlInput.value.trim().replace(/\/+$/, "");
  const syncToken = tokenInput.value.trim();
  if (!serverUrl) {
    setStatus("Bitte eine Server-URL angeben.", "err");
    return;
  }
  try {
    await ensureHostPermission(serverUrl);
    await chrome.storage.local.set({
      [STORAGE_KEYS.serverUrl]: serverUrl,
      [STORAGE_KEYS.syncToken]: syncToken,
    });
    seshatHomeLink.href = serverUrl;
    tokenWarn.classList.toggle("show", !syncToken);
    const cfg = await getConfig();
    renderRecent(cfg.recent, serverUrl);
    setStatus("Einstellungen gespeichert.", "ok");
  } catch (err) {
    setStatus(`Fehler: ${err.message}`, "err");
  }
});

testConnBtn.addEventListener("click", async () => {
  const serverUrl = baseUrlInput.value.trim().replace(/\/+$/, "");
  const syncToken = tokenInput.value.trim();
  if (!serverUrl) {
    setStatus("Bitte eine Server-URL angeben.", "err");
    return;
  }
  testConnBtn.disabled = true;
  setStatus("Prüfe Verbindung …", "busy");
  try {
    await ensureHostPermission(serverUrl);
    const healthResp = await fetch(`${serverUrl}/health`, { cache: "no-store" });
    if (!healthResp.ok) {
      throw new Error(`Health-Check HTTP ${healthResp.status}`);
    }
    const health = await healthResp.json();
    if (!syncToken) {
      setStatus(`Server erreichbar (v${health.version || "?"}), aber noch kein Token.`, "err");
      return;
    }
    const authResp = await fetch(`${serverUrl}/api/v1/web/overview`, {
      headers: { Authorization: `Bearer ${syncToken}` },
      cache: "no-store",
    });
    if (!authResp.ok) {
      throw new Error(`Token abgelehnt (HTTP ${authResp.status})`);
    }
    setStatus(`Verbunden mit Seshat v${health.version || "?"} ✓`, "ok");
  } catch (err) {
    setStatus(`Verbindung fehlgeschlagen: ${err.message}`, "err");
  } finally {
    testConnBtn.disabled = false;
  }
});

init();
