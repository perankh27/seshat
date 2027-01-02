import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { isTauriRuntime } from "./api";
import { I18nProvider } from "./i18n";
import { initTheme } from "./utils/theme";
import "./styles/app.css";

initTheme();

// Register lightweight offline app-shell service worker in Web / iOS PWA builds
if (!isTauriRuntime() && import.meta.env.PROD && "serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js").catch(() => {
      // ignore registration errors on unsupported environments
    });
  });
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <I18nProvider>
      <App />
    </I18nProvider>
  </StrictMode>,
);
