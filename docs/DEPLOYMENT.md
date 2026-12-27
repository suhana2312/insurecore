# Assessment 14 — Production Deployment, Backups, Security & Restore Drills

## 1. Deployment Topology

`docker-compose.prod.yml` enforces defense in depth:
- **HTTPS termination**: Caddy 2 automatic TLS on ports `80`/`443` with HSTS, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, and `Referrer-Policy`.
- **Network isolation**: `postgres`, `redis`, `rating-analytics`, and `document-worker` live strictly on the `internal: true` Docker bridge with **zero host ports exposed**.
- **Non-root containers**: All 3 Dockerfiles (`Dockerfile.api`, `Dockerfile.web`, `Dockerfile.rating`) drop privileges to a dedicated `insurecore` user.
- **Secret enforcement**: `assertProductionSecrets()` refuses to start API in staging/production if any JWT, signing, or webhook secret is missing, shorter than 32 characters, or contains `CHANGE_ME`/`REPLACE_`.
- **Fail-closed rating**: `ALLOW_LOCAL_RATING_FALLBACK=false` in staging/production.

## 2. Launch Sequence (Cloud VM / Managed Host)

```bash
cp .env.prod.example .env.prod
# Populate real secrets from Vault / Secret Manager (never commit .env.prod)
docker compose -f docker-compose.yml -f docker-compose.prod.yml config
docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d --build
docker compose -f docker-compose.yml -f docker-compose.prod.yml exec api node dist/db/migrate.js
```

## 3. Encrypted Backups

`infra/scripts/backup.sh` runs `pg_dump | gzip -9 | openssl enc -aes-256-cbc -pbkdf2` and writes a companion `.sha256` checksum:

```bash
export DATABASE_URL="postgres://insurecore_prod:***@postgres:5432/insurecore_prod"
export BACKUP_PASSPHRASE_FILE="/run/secrets/backup_passphrase"
bash infra/scripts/backup.sh
```

Schedule daily via cron/systemd timer and ship encrypted archives to off-host immutable object storage (e.g., S3 Object Lock / GCS Bucket Lock) with 30-day retention.

## 4. Restore Verification Drill

Run weekly against an isolated scratch PostgreSQL instance:

```bash
export RESTORE_DB_URL="postgres://restore_tester:***@localhost:5433/insurecore_drill"
export BACKUP_PASSPHRASE_FILE="/run/secrets/backup_passphrase"
bash infra/scripts/restore-drill.sh ./backups/insurecore_<TIMESTAMP>.sql.gz.enc
```

The script verifies the SHA-256 checksum, decrypts and restores, checks row counts on core tables, and confirms the immutable `audit_logs` trigger survived restore.

## 5. Observability & Alerting

- Structured JSON logs with automatic redaction of `password`, `secret`, `token`, `authorization`, `tax_id_encrypted`.
- Correlation header `x-request-id` propagated from client → Express → FastAPI.
- Prometheus scrape configs (`infra/monitoring/prometheus.yml`) and alert rules (`alerts.yml`) for elevated 5xx error rates and FastAPI service faults.
