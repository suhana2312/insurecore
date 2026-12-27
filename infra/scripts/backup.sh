#!/usr/bin/env bash
# Encrypted PostgreSQL backup script for InsureCore (Assessment 14)
set -euo pipefail

BACKUP_DIR="${BACKUP_DIR:-./backups}"
TIMESTAMP="$(date -u +%Y%m%dT%H%M%SZ)"
OUT_FILE="${BACKUP_DIR}/insurecore_${TIMESTAMP}.sql.gz.enc"
PASSPHRASE_FILE="${BACKUP_PASSPHRASE_FILE:?Set BACKUP_PASSPHRASE_FILE}"
DATABASE_URL="${DATABASE_URL:?Set DATABASE_URL}"

mkdir -p "${BACKUP_DIR}"
pg_dump "${DATABASE_URL}" --no-owner --no-acl \
  | gzip -9 \
  | openssl enc -aes-256-cbc -pbkdf2 -salt -pass "file:${PASSPHRASE_FILE}" -out "${OUT_FILE}"

sha256sum "${OUT_FILE}" > "${OUT_FILE}.sha256"
echo "Encrypted backup created: ${OUT_FILE}"
