#!/bin/bash
set -euo pipefail

DATA_DIR="${SESHAT_DATA_DIR:-$HOME/seshat/data}"
BACKUP_DIR="${SESHAT_BACKUP_DIR:-$HOME/seshat/backups}"
KEEP="${SESHAT_BACKUP_KEEP:-30}"
STAMP="$(date +%Y%m%d-%H%M%S)"
TMP_DIR="$(mktemp -d)"

cleanup() {
  rm -rf "$TMP_DIR"
}
trap cleanup EXIT

mkdir -p "$BACKUP_DIR"

# Konsistentes SQLite-Online-Backup (WAL-sicher, ohne Container-Stop)
python3 - "$DATA_DIR" "$TMP_DIR" <<'PY'
import os, sqlite3, sys

data_dir, out_dir = sys.argv[1], sys.argv[2]
backed_up = 0

for name in ("seshat-sync.db", "seshat-view.db"):
    src_path = os.path.join(data_dir, name)
    if not os.path.isfile(src_path):
        continue
    dst_path = os.path.join(out_dir, name)
    src = sqlite3.connect(f"file:{src_path}?mode=ro", uri=True, timeout=30.0)
    dst = sqlite3.connect(dst_path)
    try:
        src.backup(dst)
        backed_up += 1
    finally:
        dst.close()
        src.close()

if backed_up == 0:
    print(f"Keine SQLite-Datenbanken unter {data_dir} gefunden.", file=sys.stderr)
    sys.exit(1)
PY

ARCHIVE="$BACKUP_DIR/seshat-backup-$STAMP.tar.gz"
tar -C "$TMP_DIR" -czf "$ARCHIVE" .
chmod 600 "$ARCHIVE"
sha256sum "$ARCHIVE" > "$ARCHIVE.sha256"

# Retention: nur die neuesten $KEEP Backups behalten
mapfile -t OLD_ARCHIVES < <(ls -1t "$BACKUP_DIR"/seshat-backup-*.tar.gz 2>/dev/null | tail -n +$((KEEP + 1)))
for old in "${OLD_ARCHIVES[@]}"; do
  rm -f "$old" "$old.sha256"
done

echo "✅ Seshat-Backup erstellt: $ARCHIVE (behalte letzte $KEEP Backups)"
