#!/usr/bin/env bash
# Restauração: restore.sh <nome-do-arquivo>   (ex.: db-20261229T040000Z.dump.enc)
# Sem argumento, lista os backups disponíveis.
# ATENÇÃO: --clean apaga os objetos existentes antes de restaurar. Pare api/worker antes.
set -euo pipefail
DEST="remote:${BACKUP_S3_BUCKET}/${BACKUP_PREFIX:-lead-platform}/db"

if [[ $# -lt 1 ]]; then
  rclone lsl "${DEST}" | sort -k2,3
  exit 0
fi

TMP="/tmp/restore.dump"
rclone copyto "${DEST}/$1" "${TMP}.enc"
openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -pass env:BACKUP_ENCRYPTION_PASSPHRASE -in "${TMP}.enc" -out "${TMP}"
pg_restore --clean --if-exists --no-owner --dbname "${DATABASE_ADMIN_URL}" "${TMP}"
rm -f "${TMP}" "${TMP}.enc"
echo "Restauração concluída. Rode novamente o serviço 'migrate' para reaplicar papéis e permissões."
