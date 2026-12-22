#!/usr/bin/env bash
# Backup Omni CRM (Fase 10): database (pg_dump format custom) + file lampiran (STORAGE_DIR).
# Pakai:  npm run backup            → ke ./.data/backups (atau BACKUP_DIR)
# Simpan: BACKUP_KEEP (default 14) backup terakhir. Salin hasilnya ke penyimpanan di luar server.
# Catatan: APP_ENCRYPTION_KEY TIDAK ikut dibackup — simpan terpisah (password manager / secret store).
#          Tanpa kunci itu, kredensial channel & AI dalam backup tidak dapat dibuka.
set -euo pipefail
cd "$(dirname "$0")/../.."
# Muat .env tanpa mengeksekusinya (nilai boleh berisi spasi)
if [ -f .env ]; then
  while IFS= read -r line || [ -n "$line" ]; do
    case "$line" in ''|'#'*) continue ;; esac
    key="${line%%=*}"; val="${line#*=}"
    [[ "$key" =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]] || continue
    [ -z "${!key:-}" ] && export "$key=$val"
  done < .env
fi

BACKUP_DIR="${BACKUP_DIR:-$PWD/.data/backups}"
KEEP="${BACKUP_KEEP:-14}"
STAMP="$(date +%Y%m%d-%H%M%S)"
mkdir -p "$BACKUP_DIR"

DB_FILE="$BACKUP_DIR/omni-db-$STAMP.dump"
pg_dump --format=custom --no-owner --file="$DB_FILE" "$DATABASE_URL"
echo "✓ database → $DB_FILE ($(du -h "$DB_FILE" | cut -f1))"

if [ -n "${STORAGE_DIR:-}" ] && [ -d "$STORAGE_DIR" ]; then
  FILES="$BACKUP_DIR/omni-files-$STAMP.tar.gz"
  tar -czf "$FILES" -C "$(dirname "$STORAGE_DIR")" "$(basename "$STORAGE_DIR")"
  echo "✓ lampiran → $FILES ($(du -h "$FILES" | cut -f1))"
fi

# Rotasi: simpan KEEP backup terbaru per jenis
for prefix in omni-db- omni-files-; do
  ls -1t "$BACKUP_DIR"/"$prefix"* 2>/dev/null | tail -n +"$((KEEP + 1))" | while read -r old; do
    rm -f -- "$old"
    echo "  dihapus (lama): $(basename "$old")"
  done
done

echo "Pulihkan: pg_restore --clean --if-exists --no-owner -d \"\$DATABASE_URL\" $DB_FILE"
