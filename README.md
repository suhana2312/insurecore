# InsureCore — Digital Insurance Policy, Underwriting & Claims Management Platform

> **Project 12 | Full Implementation of All 15 Mandatory Assessments**  
> All customer, policy, claim, medical, KYC, and payment data in this repository are **synthetic** for educational evaluation only.

## Live Demo Links

| Service | Live URL |
|---|---|
| **Web Application (Login Portal)** | https://insurecore-web-k45f.onrender.com/login |
| **Express Core API (Swagger Docs)** | https://insurecore-api-k45f.onrender.com/docs |
| **Express API Health / Readiness** | https://insurecore-api-k45f.onrender.com/ready |
| **FastAPI Rating & Analytics (Swagger Docs)** | https://insurecore-rating-k45f.onrender.com/docs |
| **FastAPI Health Check** | https://insurecore-rating-k45f.onrender.com/health |
| **GitHub Repository** | https://github.com/suhana2312/insurecore |

*(Note: Free-tier Render services may take ~30–60s to wake on first request after inactivity, and use embedded PostgreSQL 16 via PGlite so sample data resets on container restart.)*

## Architecture Overview

| Layer | Technology | Path | Port |
|---|---|---|---|
| **Frontend** | Next.js 15 App Router, React 19, TypeScript, Tailwind CSS, TanStack Query, Zod | `apps/web` | `3000` |
| **Core API** | Node.js, Express, TypeScript, `pg` (PostgreSQL 16 + PGlite test driver), Swagger UI | `apps/api` | `4000` |
| **Document Worker** | Async retry-safe worker with exponential backoff & DLQ | `apps/api/src/worker.ts` | — |
| **Rating & Analytics** | Python 3, FastAPI, Pydantic v2, `Decimal` (`ROUND_HALF_UP`), pytest | `services/rating-analytics` | `8000` |
| **Database** | PostgreSQL 16 (raw SQL migrations, triggers, partial unique indexes) | `database/migrations/` | `5432` |
| **Cache / Queue** | Redis 7 (optional in local dev; provisioned in Docker Compose) | `docker-compose.yml` | `6379` |

See detailed diagrams and design trade-offs in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) and the full 15-assessment checklist in [docs/ASSESSMENTS.md](docs/ASSESSMENTS.md).

## Synthetic Demo Accounts (All 6 Roles)

Password for all seeded accounts: **`InsureCore!2026`** (overridable via `SEED_DEMO_PASSWORD`)

| Role | Email | Key Capabilities |
|---|---|---|
| Policyholder | `alice@insurecore.test` | Request quotes, view own policies, submit claims, upload evidence, file appeals |
| Policyholder (isolation test) | `bob@insurecore.test` | Separate tenant (cannot view Alice's policies/claims/docs) |
| Insurance Agent | `agent@insurecore.test` | Quote workflow, policy issuance, endorsements, renewals (no medical docs) |
| Underwriter | `underwriter@insurecore.test` | Approve/reject quotes, apply endorsements, review risk analytics |
| Claims Officer | `claims@insurecore.test` | Review claims, run eligibility check, access medical evidence, approve/reject/appeal |
| Finance Officer | `finance@insurecore.test` | Execute idempotent settlements, view payments ledger |
| Administrator | `admin@insurecore.test` | Full visibility, immutable audit trail, DLQ retries, workflow recovery |

## Quick Start (Local Zero-Docker Mode)

```bash
# 1. Install Node workspaces
npm install

# 2. Configure environment (uses real PostgreSQL via PGlite if DATABASE_URL=pglite://./data/insurecore-pg)
cp .env.example .env

# 3. Start FastAPI rating & analytics service (Terminal 1)
cd services/rating-analytics
pip install -r requirements.txt
uvicorn app.main:app --reload --port 8000

# 4. Start Express Core API (Terminal 2 — auto-migrates & seeds in dev)
DATABASE_URL=pglite://./data/insurecore-pg npm run dev:api

# 5. Start Next.js Frontend (Terminal 3)
npm run dev:web
```

- Web UI: `http://localhost:3000`
- Express API Swagger Docs: `http://localhost:4000/docs`
- FastAPI Swagger Docs: `http://localhost:8000/docs`
- Postman Collection: [docs/postman/InsureCore.postman_collection.json](docs/postman/InsureCore.postman_collection.json)

## Quick Start (Docker Compose)

```bash
docker compose up -d --build
docker compose exec api node dist/db/migrate.js
```

For staging/production HTTPS deployment with Caddy, encrypted backups, and restore drills, see [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).

## Running Automated Tests & Benchmarks

```bash
# Python FastAPI Decimal rating & advisory analytics (12 tests)
python3 -m pytest -c services/rating-analytics/pytest.ini services/rating-analytics/tests -v
python3 services/rating-analytics/scripts/benchmark.py

# Express API integration, RBAC, auth security, concurrency, webhook & incident tests
npm run test:api

# Next.js React Testing Library tests (StatusBadge & LoginPage UI/security)
npm run test:web

# Typechecking & production builds
npm run lint
npm run build
```

## Authentication & Security Setup

- **Login UI**: `/login` (email + password show/hide toggle, **Remember Me** 30-day session, **Forgot Password** link, role-based post-login dashboard routing, **no hardcoded passwords** in client code).
- **Self-Registration**: `/register` strictly creates `policyholder` accounts; any attempt to supply a `role` field returns `400 ROLE_ESCALATION_BLOCKED`.
- **Sessions & Cookies**: Short-lived JWT access token (`15m`, held in memory on the frontend) + rotating DB-backed refresh token stored in an **HttpOnly, SameSite=Lax** cookie (`Secure` in staging/production) with **double-submit CSRF header** (`X-CSRF-Token`) validation on cookie-authenticated refresh/logout calls and token-family revocation on reuse.
- **Brute-Force & Rate Limiting**: Dedicated `express-rate-limit` on `/auth/login`, `/auth/register`, `/auth/forgot-password`, and `/auth/reset-password` (`AUTH_RATE_LIMIT_MAX` / `AUTH_RATE_LIMIT_WINDOW_MS`), plus DB-backed account lockout (`MAX_FAILED_LOGIN_ATTEMPTS=5`, `ACCOUNT_LOCKOUT_MINUTES=15`).
- **Forgot / Reset Password (Sandbox Email Mock)**:
  - `/forgot-password` calls `POST /api/v1/auth/forgot-password`, returning a generic anti-enumeration message.
  - Because no real SMTP credentials are configured, reset emails are logged in the `notifications` table and, **in development only** (`NODE_ENV !== production` and `APP_ENV=development`), a sandbox reset link is shown on the UI for end-to-end testing.
  - `/reset-password?token=...` validates strong password rules + confirmation, consumes the single-use SHA-256 hashed token, resets lockout counters, and **revokes all existing refresh tokens** for that user.
- **Role-Based Dashboard Routing & Guards**:
  - `policyholder` → `/`, `insurance_agent` & `underwriter` → `/quotes`, `claims_officer` → `/claims`, `finance_officer` & `administrator` → `/admin`.
  - Restricted routes (`/admin`, `/analytics`) enforce `<RoleGuard>` (403 Access Denied UI) **and** backend HTTP `403` RBAC checks.

## Documentation Index

- [Architecture & ER / State Diagrams](docs/ARCHITECTURE.md)
- [15-Assessment Deliverable Matrix](docs/ASSESSMENTS.md)
- [Git Change Governance & CODEOWNERS](docs/GOVERNANCE.md)
- [Deployment, Backups & Restore Drills](docs/DEPLOYMENT.md)
- [Incident Simulation Playbooks](docs/INCIDENTS.md)
- [OpenAPI 3.1 Contract](docs/openapi/insurecore-api.yaml)
- [Postman Collection](docs/postman/InsureCore.postman_collection.json)

## Known Limitations & Mocked Integrations

- Payment processing, KYC verification, email/SMS notifications, and object storage default to synthetic sandbox adapters (with real HMAC-SHA256 webhook verification, SHA-256 integrity checks, and signed download URLs).
- Production Docker Compose uses Caddy TLS and internal-only PostgreSQL/Redis networking; live cloud DNS/TLS certificates require supplying your own domain and secret manager values.

## Maintainer
- **Suhana Krishna** ([@suhana2312](https://github.com/suhana2312))
