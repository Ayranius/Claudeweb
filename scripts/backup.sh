#!/usr/bin/env bash
# Konsistente Sicherung im laufenden Betrieb (benötigt sqlite3-CLI).
# Beispiel-Cronjob (täglich 2 Uhr, 30 Tage aufbewahren):
#   0 2 * * * /opt/it-inventar/scripts/backup.sh /opt/it-inventar/data/inventar.sqlite /backup/inventar 30
set -euo pipefail
DB="${1:-./data/inventar.sqlite}"
DEST="${2:-./backups}"
KEEP_DAYS="${3:-30}"
mkdir -p "$DEST"
FILE="$DEST/inventar-$(date +%Y-%m-%d_%H%M%S).sqlite"
sqlite3 "$DB" ".backup '$FILE'"
sqlite3 "$FILE" "PRAGMA integrity_check;" | grep -qx ok
gzip "$FILE"
find "$DEST" -name 'inventar-*.sqlite.gz' -mtime +"$KEEP_DAYS" -delete
echo "Backup erstellt: $FILE.gz"
