#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

SKIP_BUILD=0
if [ "${1:-}" = "--skip-build" ]; then
  SKIP_BUILD=1
fi

if [ "$SKIP_BUILD" -eq 0 ]; then
  echo "🏗️  Baue Seshat Desktop Release-Binary..."
  pnpm tauri build --no-bundle
fi

BINARY="$ROOT_DIR/target/release/seshat-app"
if [ ! -x "$BINARY" ]; then
  echo "❌ Release-Binary nicht gefunden: $BINARY" >&2
  exit 1
fi

BIN_DIR="$HOME/.local/bin"
APP_DIR="$HOME/.local/share/applications"
ICON_BASE="$HOME/.local/share/icons/hicolor"

install -Dm755 "$BINARY" "$BIN_DIR/seshat"

install -Dm644 "$ROOT_DIR/src-tauri/icons/32x32.png" "$ICON_BASE/32x32/apps/local.seshat.app.png"
install -Dm644 "$ROOT_DIR/src-tauri/icons/64x64.png" "$ICON_BASE/64x64/apps/local.seshat.app.png"
install -Dm644 "$ROOT_DIR/src-tauri/icons/128x128.png" "$ICON_BASE/128x128/apps/local.seshat.app.png"
install -Dm644 "$ROOT_DIR/src-tauri/icons/128x128@2x.png" "$ICON_BASE/256x256/apps/local.seshat.app.png"
install -Dm644 "$ROOT_DIR/src-tauri/icons/icon.png" "$ICON_BASE/512x512/apps/local.seshat.app.png"

mkdir -p "$APP_DIR"
cat > "$APP_DIR/local.seshat.app.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=Seshat
GenericName=Wissens- & Fact-Protokoll
Comment=Local-first Wissens-, Notiz- und bitemporales Fact-Protokoll-System
Exec=$BIN_DIR/seshat
Icon=local.seshat.app
Terminal=false
Categories=Office;Utility;
StartupNotify=true
StartupWMClass=local.seshat.app
EOF

if command -v update-desktop-database >/dev/null 2>&1; then
  update-desktop-database "$APP_DIR" >/dev/null 2>&1 || true
fi
if command -v gtk-update-icon-cache >/dev/null 2>&1; then
  gtk-update-icon-cache -f -t "$ICON_BASE" >/dev/null 2>&1 || true
fi
if command -v kbuildsycoca6 >/dev/null 2>&1; then
  kbuildsycoca6 --noincremental >/dev/null 2>&1 || true
elif command -v kbuildsycoca5 >/dev/null 2>&1; then
  kbuildsycoca5 --noincremental >/dev/null 2>&1 || true
fi

echo "✅ Seshat installiert:"
echo "   Binary:  $BIN_DIR/seshat"
echo "   Starter: $APP_DIR/local.seshat.app.desktop"
