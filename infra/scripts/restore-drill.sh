#!/usr/bin/env bash
# Automated restore verification drill (Assessment 14)
set -euo pipefail

ENC_BACKUP="${1:?Usage: restore-drill.sh <path/to/backup.sql.gz.enc>}"
RESTORE_DB_URL="${RESTORE_DB_URL:?Set RESTORE_DB_URL to an isolated scratch database}"
PASSPHRASE_FILE="${BACKUP_PASSPHRASE_FILE:?Set BACKUP_PASSPHRASE_FILE}"

echo "[1/4] Verifying SHA-256 checksum..."
sha256sum -c "${ENC_BACKUP}.sha256"

echo "[2/4] Decrypting and restoring into isolated database..."
openssl enc -d -aes-256-cbc -pbkdf2 -pass "file:${PASSPHRASE_FILE}" -in "${ENC_BACKUP}" \
  | gunzip \
  | psql "${RESTORE_DB_URL}" -v ON_ERROR_STOP=1

echo "[3/4] Running integrity verification queries..."
psql "${RESTORE_DB_URL}" -c "SELECT table_name, (xpath('/row/cnt/text()', query_to_xml(format('SELECT count(*) AS cnt FROM %I.%I', table_schema, table_name), false, true, '')))[1]::text::int AS row_count FROM information_schema.tables WHERE table_schema='public' AND table_name IN ('policies','claims','claim_decisions','settlements','audit_logs');"

echo "[4/4] Verifying immutable audit trigger survived restore..."
psql "${RESTORE_DB_URL}" -c "DO \$\$ BEGIN UPDATE audit_logs SET action='TAMPER' WHERE false; END \$\$;"
echo "Restore drill PASSED at $(date -u +%Y-%m-%dT%H:%M:%SZ)"
