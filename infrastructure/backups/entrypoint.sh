#!/usr/bin/env bash
set -euo pipefail

if [[ -z "${BACKUP_S3_BUCKET:-}" ]]; then
  echo '{"level":"warn","msg":"BACKUP_S3_BUCKET não definido: backups externos DESATIVADOS. Configure um bucket fora da VPS."}'
  exec sleep infinity
fi

echo "${BACKUP_CRON:-0 4 * * *} /usr/local/bin/backup.sh >> /proc/1/fd/1 2>&1" > /etc/crontabs/root
echo "{\"level\":\"info\",\"msg\":\"Backup agendado\",\"cron\":\"${BACKUP_CRON:-0 4 * * *}\"}"
exec crond -f -l 8
