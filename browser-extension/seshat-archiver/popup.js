const DEFAULT_SERVER_URL = "http://localhost:8080";
const STORAGE_KEYS = {
  serverUrl: "seshatServerUrl",
  syncToken: "seshatSyncToken",
  recent: "seshatRecentArchives",
  clipType: "seshatLastClipType",
  omitCode: "seshatClipOmitCode",
};

const hostLabel = document.getElementById("hostLabel");
const siteWarn = document.getElementById("siteWarn");
const tokenWarn = document.getElementById("tokenWarn");
const modeClipBtn = document.getElementById("modeClipBtn");
const modeOrderBtn = document.getElementById("modeOrderBtn");
const modeHistoryBtn = document.getElementById("modeHistoryBtn");
const clipPane = document.getElementById("clipPane");
const orderPane = document.getElementById("orderPane");
const historyPane = document.getElementById("historyPane");
const historyPermCard = document.getElementById("historyPermCard");
const grantHistoryPermBtn = document.getElementById("grantHistoryPermBtn");
const historyControls = document.getElementById("historyControls");
const historyRangeSelect = document.getElementById("historyRangeSelect");
const historyQueryInput = document.getElementById("historyQueryInput");
const historyStripTrackingCheck = document.getElementById("historyStripTrackingCheck");
const historyLoadBtn = document.getElementById("historyLoadBtn");
const historySelectBar = document.getElementById("historySelectBar");
const historyCountLabel = document.getElementById("historyCountLabel");
const historySelectAllBtn = document.getElementById("historySelectAllBtn");
const historySelectNoneBtn = document.getElementById("historySelectNoneBtn");
const historyList = document.getElementById("historyList");
const historyImportModeSelect = document.getElementById("historyImportModeSelect");
const historyImportBtn = document.getElementById("historyImportBtn");
const clipTitleInput = document.getElementById("clipTitleInput");
const clipTypeSelect = document.getElementById("clipTypeSelect");
const clipScopeSelect = document.getElementById("clipScopeSelect");
const clipSelectionOpt = document.getElementById("clipSelectionOpt");
const clipImagesCheck = document.getElementById("clipImagesCheck");
const clipOmitCodeRow = document.getElementById("clipOmitCodeRow");
const clipOmitCodeCheck = document.getElementById("clipOmitCodeCheck");
const clipExcerpt = document.getElementById("clipExcerpt");
const aiChatBadge = document.getElementById("aiChatBadge");
const clipBtn = document.getElementById("clipBtn");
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
let extractedPreview = null;
let extractedOmitCode = false;
let historyItems = [];
const historySelected = new Set();

function setMode(mode) {
  const isClip = mode === "clip";
  const isOrder = mode === "order";
  const isHistory = mode === "history";
  modeClipBtn.dataset.active = isClip ? "true" : "false";
  modeClipBtn.setAttribute("aria-selected", String(isClip));
  modeOrderBtn.dataset.active = isOrder ? "true" : "false";
  modeOrderBtn.setAttribute("aria-selected", String(isOrder));
  modeHistoryBtn.dataset.active = isHistory ? "true" : "false";
  modeHistoryBtn.setAttribute("aria-selected", String(isHistory));
  clipPane.hidden = !isClip;
  orderPane.hidden = !isOrder;
  historyPane.hidden = !isHistory;
  resultCard.hidden = true;
  setStatus("");
  if (isHistory) {
    refreshHistoryTabState();
  }
}

modeClipBtn.addEventListener("click", () => setMode("clip"));
modeOrderBtn.addEventListener("click", () => setMode("order"));
modeHistoryBtn.addEventListener("click", () => setMode("history"));

async function getConfig() {
  const stored = await chrome.storage.local.get([
    STORAGE_KEYS.serverUrl,
    STORAGE_KEYS.syncToken,
    STORAGE_KEYS.recent,
    STORAGE_KEYS.clipType,
    STORAGE_KEYS.omitCode,
  ]);
  return {
    serverUrl: (stored[STORAGE_KEYS.serverUrl] || DEFAULT_SERVER_URL).replace(/\/+$/, ""),
    syncToken: (stored[STORAGE_KEYS.syncToken] || "").trim(),
    recent: Array.isArray(stored[STORAGE_KEYS.recent]) ? stored[STORAGE_KEYS.recent] : [],
    clipType: stored[STORAGE_KEYS.clipType] || "Webclip",
    omitCode: Boolean(stored[STORAGE_KEYS.omitCode]),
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

    const metaSpan = document.createElement("span");
    metaSpan.className = "recent-item-price";
    metaSpan.textContent = item.total && item.total !== "0.00 EUR" ? item.total : item.source || "";

    a.appendChild(titleSpan);
    a.appendChild(metaSpan);
    li.appendChild(a);
    recentList.appendChild(li);
  }
}

async function fetchWithTimeout(url, options = {}, timeoutMs = 45000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } catch (err) {
    if (err && err.name === "AbortError") {
      throw new Error(`Zeitüberschreitung (${Math.round(timeoutMs / 1000)} s) — Server antwortet nicht rechtzeitig.`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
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

/**
 * Executed inside the active tab to extract clean readable article content
 * (lightweight Readability heuristic without external dependencies).
 */
function extractReadablePageInTab(options = {}) {
  const omitCode = Boolean(options && options.omitCode);
  const getMeta = (names) => {
    for (const n of names) {
      const el =
        document.querySelector(`meta[property="${n}"]`) ||
        document.querySelector(`meta[name="${n}"]`);
      const val = el?.getAttribute("content")?.trim();
      if (val) return val;
    }
    return "";
  };

  const title =
    document.querySelector("#productTitle")?.textContent?.trim() ||
    getMeta(["og:title", "twitter:title"]) ||
    document.querySelector("article h1, main h1, h1")?.textContent?.trim() ||
    document.title ||
    "";
  const author = getMeta(["author", "article:author", "twitter:creator"]);
  const siteName = getMeta(["og:site_name", "application-name"]) || location.hostname.replace(/^www\./, "");
  const excerpt = getMeta(["description", "og:description", "twitter:description"]);

  // Detect AI chat UIs (Google Gemini, ChatGPT, Claude, Perplexity) and extract clean Q&A turns
  const host = location.hostname.toLowerCase();
  const escapeHtml = (s) =>
    String(s || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;");

  const KEEP_CHAT_ATTRS = new Set(["href", "src", "alt", "colspan", "rowspan", "start"]);

  const sanitizeChatNode = (node) => {
    const c = node.cloneNode(true);
    const junk = [
      "button", "svg", "script", "style", "noscript", "mat-icon", "mat-ripple",
      "[role='button']", "[aria-label*='Copy']", "[aria-label*='Kopieren']",
      ".feedback-buttons", ".response-footer", ".action-buttons", ".code-block-decoration",
    ];
    for (const j of junk) {
      c.querySelectorAll(j).forEach((el) => el.remove());
    }
    if (omitCode) {
      const codeEls = Array.from(c.querySelectorAll("code-block, .code-block, pre"));
      for (const el of codeEls) {
        if (!el.parentNode) continue;
        // Skip nested <pre> inside an already-matched outer <code-block>
        if (el.parentElement?.closest("code-block, .code-block, pre")) continue;
        const placeholder = document.createElement("p");
        const em = document.createElement("em");
        em.textContent = "[Codeblock ausgelassen]";
        placeholder.appendChild(em);
        el.replaceWith(placeholder);
      }
    }
    // Strip Angular/framework bloat attributes (_ngcontent-*, jslog, class, style, data-*, ...)
    // so long 80+ message chats stay compact and never hit HTML size caps.
    c.querySelectorAll("*").forEach((el) => {
      for (const attr of Array.from(el.attributes)) {
        if (!KEEP_CHAT_ATTRS.has(attr.name.toLowerCase())) {
          el.removeAttribute(attr.name);
        }
      }
    });
    return c;
  };

  const detectAndExtractAiChat = () => {
    let provider = "";
    const turns = [];

    if (host.includes("gemini.google.com")) {
      provider = "Gemini";
      const nodes = document.querySelectorAll(
        "user-query, model-response, [data-test-id='user-query'], [data-test-id='model-response']"
      );
      if (nodes.length > 0) {
        for (const el of nodes) {
          const tag = el.tagName.toLowerCase();
          const isUser =
            tag === "user-query" ||
            (el.getAttribute("data-test-id") || "").includes("user");
          const bodyEl =
            el.querySelector(".query-text, .markdown, message-content, .model-response-text") || el;
          const clean = sanitizeChatNode(bodyEl);
          const text = (clean.innerText || clean.textContent || "").trim();
          if (text) {
            turns.push({ role: isUser ? "user" : "assistant", html: clean.innerHTML, text });
          }
        }
      }
    } else if (host.includes("chatgpt.com") || host.includes("chat.openai.com")) {
      provider = "ChatGPT";
      const nodes = document.querySelectorAll("[data-message-author-role]");
      for (const el of nodes) {
        const roleAttr = el.getAttribute("data-message-author-role");
        if (roleAttr !== "user" && roleAttr !== "assistant") continue;
        const bodyEl = el.querySelector(".markdown, .whitespace-pre-wrap") || el;
        const clean = sanitizeChatNode(bodyEl);
        const text = (clean.innerText || clean.textContent || "").trim();
        if (text) {
          turns.push({ role: roleAttr, html: clean.innerHTML, text });
        }
      }
    } else if (host.includes("claude.ai")) {
      provider = "Claude";
      const nodes = document.querySelectorAll(
        "[data-testid='user-message'], .font-claude-message, [data-is-streaming]"
      );
      const seen = new Set();
      for (const el of nodes) {
        if (seen.has(el)) continue;
        seen.add(el);
        const isUser = el.getAttribute("data-testid") === "user-message";
        const clean = sanitizeChatNode(el);
        const text = (clean.innerText || clean.textContent || "").trim();
        if (text) {
          turns.push({ role: isUser ? "user" : "assistant", html: clean.innerHTML, text });
        }
      }
    } else if (host.includes("perplexity.ai")) {
      provider = "Perplexity";
      const nodes = document.querySelectorAll("h1, .prose");
      for (const el of nodes) {
        const isUser = el.tagName.toLowerCase() === "h1";
        const clean = sanitizeChatNode(el);
        const text = (clean.innerText || clean.textContent || "").trim();
        if (text) {
          turns.push({ role: isUser ? "user" : "assistant", html: clean.innerHTML, text });
        }
      }
    }

    if (!provider || turns.length === 0) return null;

    const firstUser = turns.find((t) => t.role === "user");
    const rawDocTitle = (document.title || "")
      .replace(/\s*[-–|·]\s*(Google Gemini|Gemini|ChatGPT|Claude|Perplexity).*$/i, "")
      .trim();
    const chatTitle =
      rawDocTitle && !/^(gemini|google gemini|chatgpt|claude|perplexity|new chat|neuer chat)$/i.test(rawDocTitle)
        ? rawDocTitle
        : firstUser
          ? firstUser.text.split("\n")[0].slice(0, 90)
          : `${provider}-Chat`;

    const MAX_AI_HTML_CHARS = 1_800_000;
    const MAX_AI_TEXT_CHARS = 400_000;
    const turnHtmlChunks = [];
    const turnTextChunks = [];

    for (const turn of turns) {
      const heading = turn.role === "user" ? "🧑 Frage" : `🤖 ${provider}`;
      let bodyHtml;
      if (turn.role === "user") {
        const paras = turn.text
          .split(/\n{2,}/)
          .map((p) => `<p>${escapeHtml(p).replace(/\n/g, "<br>")}</p>`)
          .join("");
        bodyHtml = paras || `<p>${escapeHtml(turn.text)}</p>`;
      } else {
        bodyHtml = turn.html || `<p>${escapeHtml(turn.text)}</p>`;
      }
      turnHtmlChunks.push(`<h2>${heading}</h2>\n${bodyHtml}`);
      turnTextChunks.push(`## ${heading}\n${turn.text}`);
    }

    // Tail-preserving cap: if a gigantic chat ever exceeds the HTML/text limit,
    // drop OLDEST turns from the top so the newest questions & answers are NEVER truncated
    // (the server uses tail-anchored append and preserves older archived turns).
    let htmlStart = 0;
    let htmlTotal = 0;
    for (let i = turnHtmlChunks.length - 1; i >= 0; i--) {
      const next = htmlTotal + turnHtmlChunks[i].length + 1;
      if (next > MAX_AI_HTML_CHARS && i < turnHtmlChunks.length - 1) {
        htmlStart = i + 1;
        break;
      }
      htmlTotal = next;
    }

    const headerText = `${provider}-Chat (${turns.length} Nachrichten)\nLink: ${location.href}`;
    let textStart = 0;
    let textTotal = headerText.length + 2;
    for (let i = turnTextChunks.length - 1; i >= 0; i--) {
      const next = textTotal + turnTextChunks[i].length + 2;
      if (next > MAX_AI_TEXT_CHARS && i < turnTextChunks.length - 1) {
        textStart = i + 1;
        break;
      }
      textTotal = next;
    }

    return {
      provider,
      turnCount: turns.length,
      title: `${provider}: ${chatTitle}`.slice(0, 180),
      html: turnHtmlChunks.slice(htmlStart).join("\n"),
      text: [headerText, ...turnTextChunks.slice(textStart)].join("\n\n"),
    };
  };

  const aiChat = detectAndExtractAiChat();
  if (aiChat) {
    const sel = window.getSelection();
    let selectionHtml = "";
    let selectionText = "";
    if (sel && sel.rangeCount > 0 && !sel.isCollapsed) {
      selectionText = sel.toString().trim();
      if (selectionText.length > 0) {
        const frag = sel.getRangeAt(0).cloneContents();
        const div = document.createElement("div");
        div.appendChild(frag);
        selectionHtml = div.innerHTML;
      }
    }
    return {
      url: location.href,
      title: aiChat.title,
      author: aiChat.provider,
      siteName: aiChat.provider,
      excerpt: `${aiChat.provider}-Unterhaltung (${aiChat.turnCount} Nachrichten)`,
      articleHtml: aiChat.html,
      articleText: aiChat.text,
      selectionHtml: selectionHtml.slice(0, 600_000),
      selectionText: selectionText.slice(0, 150_000),
      imageUrls: [],
      isAiChat: true,
      aiProvider: aiChat.provider,
      turnCount: aiChat.turnCount,
    };
  }

  // Check if user highlighted specific text
  const sel = window.getSelection();
  let selectionHtml = "";
  let selectionText = "";
  if (sel && sel.rangeCount > 0 && !sel.isCollapsed) {
    selectionText = sel.toString().trim();
    if (selectionText.length > 0) {
      const frag = sel.getRangeAt(0).cloneContents();
      const div = document.createElement("div");
      div.appendChild(frag);
      selectionHtml = div.innerHTML;
    }
  }

  // Pick best main content container (incl. Amazon product detail container #ppd)
  const candidates = [
    document.querySelector("#ppd"),
    document.querySelector("article"),
    document.querySelector('[role="main"]'),
    document.querySelector("main"),
    document.querySelector(".post-content, .article-content, .entry-content, #content, #main-content"),
  ].filter(Boolean);

  let root = candidates.find((el) => (el.textContent || "").trim().length > 220) || null;
  if (!root) {
    // Score paragraphs' parent blocks to find main article body
    const scores = new Map();
    for (const p of document.querySelectorAll("p")) {
      const len = (p.textContent || "").trim().length;
      if (len < 40) continue;
      const parent = p.parentElement;
      if (!parent) continue;
      scores.set(parent, (scores.get(parent) || 0) + len);
    }
    let bestEl = null;
    let bestScore = 0;
    for (const [el, sc] of scores.entries()) {
      if (sc > bestScore) {
        bestScore = sc;
        bestEl = el;
      }
    }
    root = bestEl || document.body;
  }

  const clone = root.cloneNode(true);
  const noisySelectors = [
    "script", "style", "noscript", "svg", "iframe", "form", "nav", "footer", "aside", "template",
    "[role='navigation']", "[role='banner']", "[role='complementary']", "[role='dialog']", "[hidden]",
    ".sidebar", ".comments", ".comment-section", ".related-posts", ".share-buttons",
    ".newsletter", ".cookie-banner", ".advertisement", ".ad", "[aria-hidden='true']",
  ];
  for (const selStr of noisySelectors) {
    clone.querySelectorAll(selStr).forEach((el) => el.remove());
  }

  // Resolve relative links to absolute URLs
  clone.querySelectorAll("a[href]").forEach((a) => {
    try {
      const abs = new URL(a.getAttribute("href"), location.href).href;
      a.setAttribute("href", abs);
    } catch {
      // ignore invalid URLs
    }
  });

  // Collect clean content image URLs (skip tiny icons / tracking pixels)
  const imageUrls = [];
  const seenImg = new Set();
  const ogImage = getMeta(["og:image"]);
  if (ogImage && /^https?:\/\//i.test(ogImage)) {
    seenImg.add(ogImage);
    imageUrls.push(ogImage);
  }
  root.querySelectorAll("img").forEach((img) => {
    const w = img.naturalWidth || img.width || 0;
    const h = img.naturalHeight || img.height || 0;
    if ((w > 0 && w < 120) || (h > 0 && h < 80)) return;
    const raw = img.currentSrc || img.getAttribute("src") || img.getAttribute("data-src") || "";
    if (!raw || raw.startsWith("data:")) return;
    try {
      const abs = new URL(raw, location.href).href;
      if (/^https?:\/\//i.test(abs) && !seenImg.has(abs)) {
        seenImg.add(abs);
        imageUrls.push(abs);
      }
    } catch {
      // ignore
    }
  });

  const MAX_HTML_CHARS = 600_000;
  const MAX_TEXT_CHARS = 150_000;
  let articleHtml = clone.innerHTML || "";
  if (articleHtml.length > MAX_HTML_CHARS) {
    const cut = articleHtml.lastIndexOf(">", MAX_HTML_CHARS);
    articleHtml = articleHtml.slice(0, cut > 0 ? cut + 1 : MAX_HTML_CHARS);
  }
  const articleText = (clone.innerText || clone.textContent || "").trim().slice(0, MAX_TEXT_CHARS);

  return {
    url: location.href,
    title: title.slice(0, 200),
    author: author.slice(0, 120),
    siteName: siteName.slice(0, 100),
    excerpt: excerpt.slice(0, 320),
    articleHtml,
    articleText,
    selectionHtml: selectionHtml.slice(0, MAX_HTML_CHARS),
    selectionText: selectionText.slice(0, MAX_TEXT_CHARS),
    imageUrls: imageUrls.slice(0, 8),
  };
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
    setMode(looksLikeShop ? "order" : "clip");

    const cfg = await getConfig();
    baseUrlInput.value = cfg.serverUrl;
    tokenInput.value = cfg.syncToken;
    seshatHomeLink.href = cfg.serverUrl;
    if (cfg.clipType) {
      clipTypeSelect.value = cfg.clipType;
    }
    clipOmitCodeCheck.checked = cfg.omitCode;

    const missingToken = !cfg.syncToken;
    tokenWarn.classList.toggle("show", missingToken);
    if (missingToken) {
      settingsPanel.hidden = false;
    }

    renderRecent(cfg.recent, cfg.serverUrl);

    // Pre-extract page metadata & selection for instant Web Clipper preview
    if (activeTab?.id && activeTab.url && /^https?:\/\//i.test(activeTab.url)) {
      try {
        extractedOmitCode = clipOmitCodeCheck.checked;
        const res = await chrome.scripting.executeScript({
          target: { tabId: activeTab.id },
          func: extractReadablePageInTab,
          args: [{ omitCode: extractedOmitCode }],
        });
        extractedPreview = res?.[0]?.result || null;
        if (extractedPreview) {
          clipTitleInput.value = extractedPreview.title || activeTab.title || "";
          if (extractedPreview.isAiChat) {
            clipTypeSelect.value = "KI-Chat";
            clipImagesCheck.checked = false;
            clipOmitCodeRow.hidden = false;
            aiChatBadge.textContent = `🤖 ${extractedPreview.aiProvider}-Chat erkannt (${extractedPreview.turnCount} Nachrichten) — 1-Klick-Archivierung`;
            aiChatBadge.hidden = false;
            clipBtn.textContent = `🤖 ${extractedPreview.aiProvider}-Chat in Seshat archivieren`;
          } else {
            clipOmitCodeRow.hidden = true;
            aiChatBadge.hidden = true;
            clipBtn.textContent = "🌐 In Seshat clippen";
          }
          if (extractedPreview.excerpt) {
            clipExcerpt.textContent = extractedPreview.excerpt;
            clipExcerpt.hidden = false;
          }
          if (extractedPreview.selectionText && extractedPreview.selectionText.length > 0) {
            clipSelectionOpt.disabled = false;
            clipSelectionOpt.textContent = `Nur Markierung (${extractedPreview.selectionText.length} Zeichen)`;
            clipScopeSelect.value = "selection";
          }
        }
      } catch {
        clipTitleInput.value = activeTab.title || "";
      }
    } else if (activeTab?.title) {
      clipTitleInput.value = activeTab.title;
    }
  } catch (err) {
    setStatus(`Initialisierungsfehler: ${err.message}`, "err");
  }
}

clipOmitCodeCheck.addEventListener("change", () => {
  chrome.storage.local.set({ [STORAGE_KEYS.omitCode]: clipOmitCodeCheck.checked });
});

clipBtn.addEventListener("click", async () => {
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

  clipBtn.disabled = true;
  resultCard.hidden = true;
  setStatus("Extrahiere Seiteninhalt …", "busy");

  try {
    await ensureHostPermission(cfg.serverUrl);

    const wantOmitCode = Boolean(clipOmitCodeCheck.checked && !clipOmitCodeRow.hidden);
    let dataObj = extractedPreview;
    if (!dataObj || extractedOmitCode !== wantOmitCode) {
      const res = await chrome.scripting.executeScript({
        target: { tabId: activeTab.id },
        func: extractReadablePageInTab,
        args: [{ omitCode: wantOmitCode }],
      });
      dataObj = res?.[0]?.result;
      extractedPreview = dataObj || null;
      extractedOmitCode = wantOmitCode;
    }
    if (!dataObj) {
      throw new Error("Seiteninhalt konnte nicht gelesen werden.");
    }

    const useSelection = clipScopeSelect.value === "selection" && dataObj.selectionText;
    const chosenType = clipTypeSelect.value || (dataObj.isAiChat ? "KI-Chat" : "Webclip");
    if (!dataObj.isAiChat) {
      await chrome.storage.local.set({ [STORAGE_KEYS.clipType]: chosenType });
    }

    setStatus("Speichere Webclip in Seshat …", "busy");

    const response = await fetchWithTimeout(`${cfg.serverUrl}/api/v1/web/clip-page`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${cfg.syncToken}`,
      },
      body: JSON.stringify({
        url: dataObj.url || activeTab.url || "",
        title: clipTitleInput.value.trim() || dataObj.title || activeTab.title || "",
        author: dataObj.author || undefined,
        siteName: dataObj.siteName || undefined,
        excerpt: useSelection ? undefined : dataObj.excerpt || undefined,
        contentHtml: useSelection ? dataObj.selectionHtml : dataObj.articleHtml,
        contentText: useSelection ? dataObj.selectionText : dataObj.articleText,
        typeName: chosenType,
        imageUrls: clipImagesCheck.checked && !useSelection ? dataObj.imageUrls || [] : [],
        downloadImages: Boolean(clipImagesCheck.checked && !useSelection),
      }),
    }, 45000);

    const text = await response.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = null;
    }
    if (!response.ok) {
      throw new Error(data?.error || `HTTP ${response.status}`);
    }

    if (data.unchanged) {
      resultBadge.textContent = `Aktuell · ${data.typeName}`;
    } else if (data.appendedTurns > 0) {
      resultBadge.textContent = `Ergänzt (+${data.appendedTurns}) · ${data.typeName}`;
    } else {
      resultBadge.textContent = `${data.updated ? "Aktualisiert" : "Geclippt"} · ${data.typeName}`;
    }
    resultTitle.textContent = data.title || "(ohne Titel)";
    const metaParts = [data.typeName];
    if (data.appendedTurns > 0) {
      metaParts.push(
        `+${data.appendedTurns} neue Nachricht${data.appendedTurns === 1 ? "" : "en"}`,
      );
    }
    if (data.attachmentsCreated > 0) {
      metaParts.push(`${data.attachmentsCreated} Bild${data.attachmentsCreated === 1 ? "" : "er"}`);
    }
    if (data.blockCount > 0) {
      metaParts.push(`${data.blockCount} Blöcke`);
    }
    resultMeta.textContent = metaParts.join(" · ");
    openEntityLink.href = entityUrl(cfg.serverUrl, data.entityId);
    resultCard.hidden = false;

    const nextRecent = [
      {
        entityId: data.entityId,
        title: data.title,
        total: "",
        source: data.typeName,
        archivedAt: Date.now(),
      },
      ...cfg.recent.filter((r) => r.entityId !== data.entityId),
    ].slice(0, 8);
    await chrome.storage.local.set({ [STORAGE_KEYS.recent]: nextRecent });
    renderRecent(nextRecent, cfg.serverUrl);

    if (data.unchanged) {
      setStatus("Chat ist bereits aktuell (keine neuen Nachrichten) ✓", "ok");
    } else if (data.appendedTurns > 0) {
      setStatus(
        `Chat ergänzt (+${data.appendedTurns} neue Nachricht${data.appendedTurns === 1 ? "" : "en"}) ✓`,
        "ok",
      );
    } else {
      setStatus("Erfolgreich in Seshat geclippt ✓", "ok");
    }
  } catch (err) {
    setStatus(`Fehler: ${err.message}`, "err");
  } finally {
    clipBtn.disabled = false;
  }
});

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

    const response = await fetchWithTimeout(`${cfg.serverUrl}/api/v1/web/archive/order`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${cfg.syncToken}`,
      },
      body: JSON.stringify({
        htmlContent: html,
        pageUrl: activeTab.url || "",
      }),
    }, 45000);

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
    const healthResp = await fetchWithTimeout(`${serverUrl}/health`, { cache: "no-store" }, 15000);
    if (!healthResp.ok) {
      throw new Error(`Health-Check HTTP ${healthResp.status}`);
    }
    const health = await healthResp.json();
    if (!syncToken) {
      setStatus(`Server erreichbar (v${health.version || "?"}), aber noch kein Token.`, "err");
      return;
    }
    const authResp = await fetchWithTimeout(`${serverUrl}/api/v1/web/overview`, {
      headers: { Authorization: `Bearer ${syncToken}` },
      cache: "no-store",
    }, 15000);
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

async function hasHistoryPermission() {
  return chrome.permissions.contains({ permissions: ["history"] });
}

async function refreshHistoryTabState() {
  const granted = await hasHistoryPermission();
  historyPermCard.hidden = granted;
  historyControls.hidden = !granted;
  if (granted && historyItems.length === 0) {
    await loadBrowserHistory();
  }
}

function getHistoryStartTimeMs(range) {
  const now = Date.now();
  switch (range) {
    case "today": {
      const d = new Date();
      d.setHours(0, 0, 0, 0);
      return d.getTime();
    }
    case "24h":
      return now - 24 * 60 * 60 * 1000;
    case "30d":
      return now - 30 * 24 * 60 * 60 * 1000;
    case "90d":
      return now - 90 * 24 * 60 * 60 * 1000;
    case "7d":
    default:
      return now - 7 * 24 * 60 * 60 * 1000;
  }
}

function updateHistoryImportButton() {
  const n = historySelected.size;
  historyImportBtn.disabled = n === 0;
  historyImportBtn.textContent = `🕒 Ausgewählte importieren (${n})`;
}

function renderHistoryList() {
  historyList.textContent = "";
  if (historyItems.length === 0) {
    historyList.hidden = true;
    historySelectBar.hidden = true;
    updateHistoryImportButton();
    return;
  }
  const dupCount = historyItems.filter((it) => it.duplicate).length;
  historyCountLabel.textContent =
    dupCount > 0
      ? `${historyItems.length} Einträge (${dupCount} bereits in Seshat)`
      : `${historyItems.length} Einträge`;
  historySelectBar.hidden = false;
  historyList.hidden = false;

  for (const item of historyItems) {
    const li = document.createElement("li");
    const label = document.createElement("label");
    label.className = item.duplicate ? "history-item is-dup" : "history-item";

    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.checked = historySelected.has(item.normalizedUrl);
    cb.addEventListener("change", () => {
      if (cb.checked) {
        historySelected.add(item.normalizedUrl);
      } else {
        historySelected.delete(item.normalizedUrl);
      }
      updateHistoryImportButton();
    });

    const body = document.createElement("div");
    body.className = "history-item-body";

    const title = document.createElement("div");
    title.className = "history-item-title";
    title.textContent = item.title || item.host || item.normalizedUrl;
    title.title = item.normalizedUrl;

    const meta = document.createElement("div");
    meta.className = "history-item-meta";
    const metaText = document.createElement("span");
    metaText.textContent = `${item.dayKey} ${item.timeLabel} · ${item.host || ""}`;
    meta.appendChild(metaText);
    if (item.duplicate) {
      const badge = document.createElement("span");
      badge.className = "history-dup-badge";
      badge.textContent = "Duplikat";
      meta.appendChild(badge);
    }

    body.appendChild(title);
    body.appendChild(meta);
    label.appendChild(cb);
    label.appendChild(body);
    li.appendChild(label);
    historyList.appendChild(li);
  }
  updateHistoryImportButton();
}

async function loadBrowserHistory() {
  const cfg = await getConfig();
  if (!cfg.syncToken) {
    tokenWarn.classList.add("show");
    setStatus("Bitte zuerst das Seshat Sync-Token hinterlegen.", "err");
    return;
  }
  historyLoadBtn.disabled = true;
  setStatus("Lade Browser-Verlauf …", "busy");
  try {
    const startTime = getHistoryStartTimeMs(historyRangeSelect.value);
    const text = historyQueryInput.value.trim();
    const rawItems = await chrome.history.search({
      text,
      startTime,
      maxResults: 150,
    });

    let seshatHost = "";
    try {
      seshatHost = new URL(cfg.serverUrl).host.toLowerCase();
    } catch {
      seshatHost = "";
    }

    const filtered = rawItems
      .filter((it) => {
        if (!it.url || !(it.url.startsWith("https://") || it.url.startsWith("http://"))) {
          return false;
        }
        try {
          const u = new URL(it.url);
          if (seshatHost && u.host.toLowerCase() === seshatHost) return false;
        } catch {
          return false;
        }
        return true;
      })
      .map((it) => ({
        url: it.url,
        title: it.title || "",
        lastVisitTimeMs: typeof it.lastVisitTime === "number" ? it.lastVisitTime : null,
        visitCount: typeof it.visitCount === "number" ? it.visitCount : 1,
      }));

    if (filtered.length === 0) {
      historyItems = [];
      historySelected.clear();
      renderHistoryList();
      setStatus("Keine passenden Verlaufs-Einträge gefunden.", "ok");
      return;
    }

    await ensureHostPermission(cfg.serverUrl);
    const resp = await fetchWithTimeout(
      `${cfg.serverUrl}/api/v1/web/import/history/preview`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${cfg.syncToken}`,
        },
        body: JSON.stringify({
          items: filtered,
          stripTracking: historyStripTrackingCheck.checked,
        }),
      },
      20000
    );
    if (!resp.ok) {
      const msg = await resp.text();
      throw new Error(`HTTP ${resp.status}: ${msg || "Vorschau fehlgeschlagen"}`);
    }
    const preview = await resp.json();
    const visitByUrl = new Map(filtered.map((f) => [f.url, f.lastVisitTimeMs]));
    historyItems = (Array.isArray(preview.items) ? preview.items : []).map((it) => ({
      ...it,
      lastVisitTimeMs: visitByUrl.get(it.url) ?? null,
    }));
    historySelected.clear();
    renderHistoryList();
    setStatus(`${historyItems.length} Einträge geladen — wähle die gewünschten aus.`, "ok");
  } catch (err) {
    setStatus(`Fehler: ${err.message}`, "err");
  } finally {
    historyLoadBtn.disabled = false;
  }
}

async function importSelectedHistory() {
  const cfg = await getConfig();
  if (!cfg.syncToken) {
    tokenWarn.classList.add("show");
    return;
  }
  const chosen = historyItems.filter((it) => historySelected.has(it.normalizedUrl));
  if (chosen.length === 0) return;

  const mode = historyImportModeSelect.value;
  historyImportBtn.disabled = true;
  historyLoadBtn.disabled = true;
  resultCard.hidden = true;

  try {
    await ensureHostPermission(cfg.serverUrl);
    if (mode === "fullclip") {
      let okCount = 0;
      let errCount = 0;
      let lastEntity = null;
      for (let i = 0; i < chosen.length; i++) {
        const it = chosen[i];
        setStatus(`Clippe ${i + 1}/${chosen.length}: ${it.host} …`, "busy");
        try {
          const r = await fetchWithTimeout(
            `${cfg.serverUrl}/api/v1/web/clip-page`,
            {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                Authorization: `Bearer ${cfg.syncToken}`,
              },
              body: JSON.stringify({
                url: it.normalizedUrl,
                title: it.title || undefined,
                typeName: "Webclip",
                downloadImages: false,
              }),
            },
            30000
          );
          if (!r.ok) {
            errCount += 1;
          } else {
            const data = await r.json();
            okCount += 1;
            lastEntity = data;
          }
        } catch {
          errCount += 1;
        }
      }
      setStatus(
        errCount > 0
          ? `${okCount} Webclips gespeichert, ${errCount} fehlgeschlagen.`
          : `${okCount} Webclips gespeichert ✓`,
        errCount > 0 ? "err" : "ok"
      );
      if (lastEntity && lastEntity.entityId) {
        resultCard.hidden = false;
        resultBadge.textContent = "Importiert";
        resultTitle.textContent = lastEntity.title || `${okCount} Webclips`;
        resultMeta.textContent = `${okCount} URLs als Webclip importiert`;
        openEntityLink.href = entityUrl(cfg.serverUrl, lastEntity.entityId);
      }
    } else {
      setStatus(`Importiere ${chosen.length} Einträge …`, "busy");
      const resp = await fetchWithTimeout(
        `${cfg.serverUrl}/api/v1/web/import/history`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${cfg.syncToken}`,
          },
          body: JSON.stringify({
            items: chosen.map((it) => ({
              url: it.url,
              title: it.title,
              lastVisitTimeMs: it.lastVisitTimeMs ?? null,
              visitCount: it.visitCount,
            })),
            mode,
            stripTracking: historyStripTrackingCheck.checked,
          }),
        },
        30000
      );
      if (!resp.ok) {
        const msg = await resp.text();
        throw new Error(`HTTP ${resp.status}: ${msg || "Import fehlgeschlagen"}`);
      }
      const res = await resp.json();
      setStatus(
        `${res.importedCount} importiert, ${res.skippedCount} übersprungen (Duplikate) ✓`,
        "ok"
      );
      if (res.primaryEntityId) {
        resultCard.hidden = false;
        resultBadge.textContent = mode === "journal" ? "Journal aktualisiert" : "Importiert";
        resultTitle.textContent = res.primaryEntityTitle || "Browser-Verlauf";
        resultMeta.textContent = `${res.importedCount} neu · ${res.skippedCount} übersprungen`;
        openEntityLink.href = entityUrl(cfg.serverUrl, res.primaryEntityId);
      }
    }
    historySelected.clear();
    await loadBrowserHistory();
  } catch (err) {
    setStatus(`Fehler: ${err.message}`, "err");
  } finally {
    historyLoadBtn.disabled = false;
    updateHistoryImportButton();
  }
}

grantHistoryPermBtn.addEventListener("click", async () => {
  const granted = await chrome.permissions.request({ permissions: ["history"] });
  if (granted) {
    await refreshHistoryTabState();
  } else {
    setStatus("Verlauf-Zugriff wurde nicht erlaubt.", "err");
  }
});

historyLoadBtn.addEventListener("click", loadBrowserHistory);
historyRangeSelect.addEventListener("change", loadBrowserHistory);
historyQueryInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") loadBrowserHistory();
});
historySelectAllBtn.addEventListener("click", () => {
  for (const it of historyItems) {
    if (!it.duplicate) {
      historySelected.add(it.normalizedUrl);
    }
  }
  renderHistoryList();
});
historySelectNoneBtn.addEventListener("click", () => {
  historySelected.clear();
  renderHistoryList();
});
historyImportBtn.addEventListener("click", importSelectedHistory);

init();
