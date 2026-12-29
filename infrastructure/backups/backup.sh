#!/usr/bin/env bash
# Backup criptografado (AES-256 + PBKDF2) do PostgreSQL e sincronização do MinIO
# para um bucket S3 externo. Retenção configurável por BACKUP_RETENTION_DAYS.
set -euo pipefail

TS="$(date -u +%Y%m%dT%H%M%SZ)"
DEST="remote:${BACKUP_S3_BUCKET}/${BACKUP_PREFIX:-lead-platform}"
TMP="/tmp/db-${TS}.dump.enc"

log() { echo "{\"level\":\"$1\",\"msg\":\"$2\",\"ts\":\"$(date -u +%FT%TZ)\"}"; }

log info "Iniciando backup ${TS}"
pg_dump --format=custom --no-owner "${DATABASE_ADMIN_URL}" \
  | openssl enc -aes-256-cbc -pbkdf2 -iter 200000 -salt -pass env:BACKUP_ENCRYPTION_PASSPHRASE -out "${TMP}"

SIZE=$(stat -c %s "${TMP}")
if [[ "${SIZE}" -lt 1024 ]]; then
  log error "Dump suspeito (${SIZE} bytes) — abortando"
  exit 1
fi

rclone copyto "${TMP}" "${DEST}/db/db-${TS}.dump.enc" --s3-no-check-bucket
rm -f "${TMP}"
log info "Banco enviado (${SIZE} bytes)"

# Arquivos (mídias). As mídias não são criptografadas aqui: use um bucket com criptografia SSE.
rclone sync "minio:${S3_BUCKET}" "${DEST}/files" --s3-no-check-bucket --fast-list || log warn "Falha ao sincronizar arquivos"

rclone delete --min-age "${BACKUP_RETENTION_DAYS:-30}d" "${DEST}/db" || log warn "Falha ao aplicar retenção"
log info "Backup ${TS} concluído"
