# InsureCore Architecture & Design Decisions

## 1. System Architecture

```mermaid
flowchart LR
  User["Browser (6 RBAC Roles)"] --> Caddy["Caddy HTTPS Proxy"]
  Caddy --> Web["Next.js App Router\n(apps/web :3000)"]
  Caddy --> API["Express Business API\n(apps/api :4000)"]
  API --> PG[("PostgreSQL 16\nSystem of Record")]
  API --> Redis[("Redis 7\nCache / Queue")]
  API --> Rating["FastAPI Rating & Analytics\n(services/rating-analytics :8000)"]
  API --> Store["Object Storage\n(Signed Local / S3)"]
  Worker["Document Worker\n(apps/api/src/worker.ts)"] --> PG
  Worker --> Store
```

## 2. Service Boundaries & Data Ownership

| Service | Owns | Does NOT Own |
|---|---|---|
| **Next.js (`apps/web`)** | UI rendering, client state (TanStack Query), client-side Zod form UX | Authorization, rating math, state transitions, persistence |
| **Express API (`apps/api`)** | Auth/RBAC, policies, quotes, endorsements, renewals, claims workflow, decisions, settlements, payments ledger, webhooks, audit logs | Actuarial formulas, anomaly statistics |
| **FastAPI (`services/rating-analytics`)** | Versioned `Decimal` rating rules, proration, deterministic claim eligibility, advisory-only claims analytics | Database records, final claim approvals |
| **Document Worker (`worker.ts`)** | Async SHA-256 verification, scan status updates, intake notifications, retries & DLQ | Synchronous API mutations |
| **PostgreSQL 16** | Authoritative system of record, constraints, row-locking, partial unique indexes, immutable triggers | Ephemeral session cache |

## 3. Core Database ER Diagram

```mermaid
erDiagram
  USERS ||--o{ REFRESH_TOKENS : has
  USERS ||--o{ INSURED_PARTIES : owns
  INSURED_PARTIES ||--o{ QUOTES : requests
  INSURED_PARTIES ||--o{ POLICIES : holds
  INSURANCE_PRODUCTS ||--o{ COVERAGE_PLANS : defines
  QUOTES ||--o| POLICIES : converts_to
  POLICIES ||--o{ POLICY_COVERAGES : snapshots
  POLICIES ||--o{ POLICY_ENDORSEMENTS : modified_by
  POLICIES ||--o{ POLICY_RENEWALS : renewed_by
  POLICIES ||--o{ CLAIMS : covers
  CLAIMS ||--o{ CLAIM_DOCUMENTS : attaches
  CLAIMS ||--o{ CLAIM_ASSESSMENTS : evaluated_by
  CLAIMS ||--o{ CLAIM_DECISIONS : decided_by
  CLAIMS ||--o{ CLAIM_APPEALS : challenged_by
  CLAIMS ||--o| SETTLEMENTS : paid_once_by
  SETTLEMENTS ||--o{ PAYMENTS : records
  AUDIT_LOGS }o--|| USERS : actor
```

## 4. Claims State Machine

```mermaid
stateDiagram-v2
  [*] --> SUBMITTED
  [*] --> INCOMPLETE
  INCOMPLETE --> SUBMITTED : required evidence uploaded
  INCOMPLETE --> UNDER_REVIEW : staff override review
  SUBMITTED --> UNDER_REVIEW : assigned / assessed
  UNDER_REVIEW --> APPROVED : single final approval
  UNDER_REVIEW --> REJECTED : exclusion / ineligible
  REJECTED --> APPEALED : policyholder appeal
  APPEALED --> APPROVED : appeal overturned
  APPEALED --> REJECTED : appeal upheld
  APPROVED --> SETTLEMENT_PENDING
  APPROVED --> SETTLED : idempotent payout
  SETTLEMENT_PENDING --> SETTLED
  FAILED --> UNDER_REVIEW : controlled recovery
  SETTLED --> CLOSED
  REJECTED --> CLOSED
```

## 5. Key Engineering Trade-offs

1. **Raw Parameterized SQL (`pg`) vs ORM (Prisma/TypeORM)**
   - Chosen: Raw SQL migrations + `pg` (with in-process `@electric-sql/pglite` real PostgreSQL WASM for zero-Docker local runs & tests).
   - Why: Financial and insurance invariants (`SELECT ... FOR UPDATE`, partial unique indexes `uq_claim_single_approval` and `uq_settlement_single_active_per_claim`, PL/pgSQL immutability triggers on `audit_logs` and `claim_decisions`) are explicit, auditable, and zero-magic.
2. **Database-Backed Job Queue (`background_jobs`) + Optional Redis**
   - Chosen: PostgreSQL `background_jobs` table for guaranteed transactional enqueue + exponential backoff + DLQ recovery, with Redis provisioned in Docker Compose for multi-instance caching/BullMQ scaling.
   - Why: Enqueuing a document scan job in the same DB transaction as the upload guarantees zero lost jobs if Redis restarts.
3. **Explicit Rating Service Boundary (FastAPI `Decimal`)**
   - Chosen: Separate Python 3 FastAPI microservice using `Decimal` + `ROUND_HALF_UP`.
   - Why: Avoids IEEE-754 floating-point rounding drift and allows actuarial rules to be versioned, reviewed independently via `CODEOWNERS`, and benchmarked cleanly.
   - Safety note: `ALLOW_LOCAL_RATING_FALLBACK` is `false` in staging/production so outages fail safely rather than silently substituting formulas.
4. **Mocks & Sandbox Boundaries**
   - Payment payouts, KYC identity verification, email/SMS notifications, and S3 object storage use local sandbox adapters with real cryptographic verification (HMAC-SHA256 webhooks, SHA-256 checksums, signed URLs). All customer/policy/claim records are synthetic.
