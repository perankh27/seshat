# Seshat eBay/Etsy Archiver — Browser Extension (Chromium / Vivaldi / Chrome)

Liest das HTML der aktuell geöffneten, eingeloggten eBay- oder Etsy-Bestellseite aus und sendet es direkt an `seshat-server` (`POST /api/v1/web/archive/order`).

`seshat-server` parst Bestelldaten (Titel, Artikelnummer, Bestellnummer, Verkäufer, Kaufdatum, Preise, URL), lädt die Produktbilder herunter, legt das Objekt vom Typ **🛒 Artikel** in Seshat an (oder aktualisiert ein bestehendes Objekt mit identischer Artikelnummer ohne Duplikate) und synchronisiert es per Live-WebSocket sofort auf Desktop, Android und Web-UI/PWA.

## Installation in Chromium / Vivaldi / Chrome

1. Im Browser öffnen: `chrome://extensions` (bzw. `vivaldi://extensions`).
2. Oben rechts **Entwicklermodus** aktivieren.
3. **Entpackte Erweiterung laden** klicken und den Ordner `browser-extension/seshat-archiver` aus diesem Repository wählen.
4. Das Seshat-Symbol in der Adress-/Erweiterungsleiste anpinnen.

## Einrichtung (einmalig)

1. Auf das Seshat-Archiver-Icon klicken und rechts oben auf **⚙** klicken.
2. **Seshat Server-URL** eintragen (z. B. `https://seshat.example.com` oder `http://localhost:8080`). Beim ersten Verbinden fragt der Browser einmalig die Host-Berechtigung für deine Server-URL an.
3. **Sync-Token** (`SESHAT_SYNC_TOKEN`) eintragen — wird nur lokal im Browser (`chrome.storage.local`) gespeichert.
4. **Testen** und **Speichern** klicken.

## Verwendung

1. In eBay oder Etsy normal einloggen und die Bestelldetails öffnen.
2. Auf das Seshat-Icon klicken → **In Seshat archivieren**.
3. Nach wenigen Sekunden erscheinen Titel, Verkäufer, Preis, Foto-Anzahl und ein direkter Link **In Seshat öffnen →**.
