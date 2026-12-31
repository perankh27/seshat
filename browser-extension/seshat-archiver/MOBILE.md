# Seshat Mobile Web Clipper (iPhone & Android)

`seshat-server` akzeptiert über `POST /api/v1/web/clip-page` sowohl vollständiges HTML/Text (z. B. aus Browser-Extensions oder Safari-JavaScript) als auch **nur eine URL** (`{ "url": "https://…" }`). Wenn `contentHtml` und `contentText` leer sind, ruft der Server die Seite selbst mit SSRF-Schutz, Timeout und Größenlimit ab und extrahiert Titel, Autor, Beschreibung, Hauptinhalt (`<article>`/`<main>`/`<body>`) und `og:image`.

---

## Android (Pixel & andere)

### Option A: Native Tauri-App (empfohlen)
Die Android-App registriert `ACTION_SEND` (`text/plain`).
1. In Chrome/Firefox/jeder anderen App auf **Teilen → Seshat** tippen.
2. Seshat sendet die URL an deinen konfigurierten Sync-Server (`POST /api/v1/web/clip-page`), synchronisiert das neue Objekt sofort und öffnet es direkt.
3. Falls keine URL enthalten ist oder der Server offline ist, öffnet sich automatisch die Schnell-Erfassung mit dem geteilten Text als Vorausfüllung.

### Option B: Installierte PWA
`public/manifest.webmanifest` definiert ein `share_target` (`GET /?share_url=…&share_title=…&share_text=…`). Sobald die Web-UI in Chrome über **„Zum Startbildschirm hinzufügen“** installiert wurde, erscheint **Seshat** ebenfalls im Android-Teilen-Menü.

---

## iPhone / iPad (iOS-Kurzbefehl im Share-Sheet)

iOS unterstützt kein PWA-`share_target`. Am saubersten (ohne App-Store/Xcode-Signing) funktioniert ein **Apple-Kurzbefehl**:

### Variante 1: Schneller URL-Clip (aus jeder App)
1. **Kurzbefehle-App → `+`** (Name z. B. **„An Seshat clippen“**).
2. In den Info-Einstellungen (**ⓘ**) aktivieren: **„Im Teilen-Blatt anzeigen“** und als Eingabetyp **URLs** + **Safari-Webseiten** wählen.
3. Aktion **„Text“** hinzufügen (optional nur für Klarheit) oder direkt **„URL-Inhalte abrufen“**:
   - **URL:** `https://DEINE-SESHAT-URL/api/v1/web/clip-page`
   - **Methode:** `POST`
   - **Header:**
     - `Authorization`: `Bearer DEIN_SESHAT_SYNC_TOKEN`
     - `Content-Type`: `application/json`
   - **Anforderungstext:** JSON
     - `url`: `[Kurzbefehl-Eingabe]`
     - `downloadImages`: `true` (Boolean)
4. Aktion **„Mitteilung anzeigen“**: z. B. `In Seshat gespeichert`.

### Variante 2: Safari-DOM-Clip (inkl. eingeloggter Seiten & KI-Chats)
Wenn du in Safari eine eingeloggte Seite oder einen KI-Chat (Gemini, ChatGPT, Claude, Perplexity) direkt mit dem gerenderten Inhalt clippen willst, füge **vor** „URL-Inhalte abrufen“ die Aktion **„JavaScript auf Webseite ausführen“** hinzu:

```javascript
(() => {
  const meta = (sel) => document.querySelector(sel)?.getAttribute("content")?.trim() || "";
  const selection = window.getSelection()?.toString()?.trim() || "";
  const main = document.querySelector("article, main, [role='main']") || document.body;
  const clone = main ? main.cloneNode(true) : null;
  if (clone) {
    clone.querySelectorAll("script, style, nav, footer, aside, noscript").forEach((el) => el.remove());
  }
  completion({
    url: location.href,
    title: meta('meta[property="og:title"]') || document.title || "",
    author: meta('meta[name="author"]') || "",
    siteName: meta('meta[property="og:site_name"]') || location.hostname.replace(/^www\./, ""),
    excerpt: meta('meta[property="og:description"]') || meta('meta[name="description"]') || "",
    contentHtml: selection ? "" : (clone?.innerHTML || "").slice(0, 1500000),
    contentText: selection || "",
    downloadImages: true
  });
})();
```

Danach als **Anforderungstext** in **„URL-Inhalte abrufen“** direkt das **JavaScript-Ergebnis** senden (Methode `POST`, `Authorization: Bearer DEIN_SESHAT_SYNC_TOKEN`, `Content-Type: application/json`).
