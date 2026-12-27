# Assessment 15 — Incident Simulation Playbooks & Regression Matrix

All 5 required incident scenarios are reproducible, handled safely by code + PostgreSQL constraints, and covered by automated regression tests.

## Incident 1: Duplicate Settlement Attempt
- **Symptom**: Concurrent finance clicks or webhook retries attempt to pay the same approved claim twice.
- **Investigation**: Query `settlements`, `payments`, and `audit_logs` by `claim_id` and `request_id`.
- **Controls / Prevention**:
  1. `SELECT ... FOR UPDATE OF c, pol` row lock inside a single DB transaction.
  2. Partial unique index `uq_settlement_single_active_per_claim` on `settlements (claim_id) WHERE status IN ('INITIATED','PROCESSING','PAID')`.
  3. Idempotent replay on matching `idempotency_key` returns HTTP `200` (`idempotentReplay: true`) without inserting a second payout; conflicting keys return HTTP `409 DUPLICATE_SETTLEMENT`.
- **Regression Test**: `apps/api/tests/insurecore.integration.test.ts` → *"Capstone Invariant: concurrent approvals & settlements succeed AT MOST ONCE"*.

## Incident 2: Incorrect Premium Calculation / Rounding Drift
- **Symptom**: Quote or endorsement premium differs from expected actuarial formula or drifts across rule updates.
- **Investigation**: Check `quotes.rule_version`, `quotes.rating_breakdown`, and `rating_source` (`fastapi_rating_service` vs fallback).
- **Controls / Prevention**:
  1. Strict Python `Decimal` + `ROUND_HALF_UP` arithmetic (never JS/Python binary floats in the rating engine).
  2. Explicit versioned rules (`AUTO-2025.1`, `AUTO-2026.1`, `HOME-2026.1`, `HEALTH-2026.1`) — historical versions are immutable.
  3. `CODEOWNERS` mandatory review on `rules.py` and `rating_engine.py`.
- **Regression Test**: `services/rating-analytics/tests/test_rating_engine.py` → `test_quote_rating_uses_decimal_and_explicit_rule_version` & `test_rule_version_2025_differs_from_2026_deterministically`.

## Incident 3: Missing Required Evidence on Approval
- **Symptom**: Staff tries to approve a claim before required documents (`MEDICAL_BILL`, `POLICE_REPORT`, etc.) are uploaded.
- **Investigation**: Check `claims.completeness_status` and `claims.missing_documents` JSONB.
- **Controls / Prevention**:
  1. Upload handler recalculates completeness automatically against `insurance_products.required_evidence_types`.
  2. `POST /api/v1/claims/:id/decision` rejects `APPROVAL` with HTTP `409 INCOMPLETE_EVIDENCE` when `completeness_status === 'INCOMPLETE'`.
- **Regression Test**: `apps/api/tests/insurecore.integration.test.ts` → *"blocks incomplete evidence approval..."*.

## Incident 4: Unauthorized Document Access (`RESTRICTED_MEDICAL` / Cross-Tenant)
- **Symptom**: Insurance agent, finance officer, or another policyholder requests a restricted medical record or tampers with a signed URL token.
- **Investigation**: Inspect `audit_logs` for `action = 'UNAUTHORIZED_DOCUMENT_ACCESS_DENIED'`.
- **Controls / Prevention**:
  1. Server-side `assertClaimAccess` verifies policy ownership/assignment.
  2. `canAccessDocumentClassification` restricts `RESTRICTED_MEDICAL` to `claims_officer`, `administrator`, and owning `policyholder`.
  3. Downloads require short-lived HMAC-SHA256 signed tokens verified with `crypto.timingSafeEqual`.
- **Regression Test**: `apps/api/tests/insurecore.integration.test.ts` → *"protects restricted documents..."* (asserts 403 for agent & tampered token).

## Incident 5: Failed Claim Workflow & Recovery
- **Symptom**: Downstream dependency outage leaves a claim in `FAILED` state or a background scan job in `DEAD_LETTER`.
- **Investigation**: Query `claims WHERE status = 'FAILED'` (`failure_reason`) and `background_jobs WHERE status = 'DEAD_LETTER'` (`last_error`).
- **Controls / Prevention**:
  1. Worker applies exponential backoff up to `max_attempts`, then parks job in `DEAD_LETTER`.
  2. Controlled admin/claims recovery via `POST /api/v1/claims/:id/recover` (state-machine checked, clears `failure_reason`, writes immutable audit entry).
  3. Job retry via `POST /api/v1/integrations/jobs/:id/retry`.
- **Regression Test**: `apps/api/tests/insurecore.integration.test.ts` → *"Assessment 15: recovers a FAILED claim workflow cleanly with audit trace"*.
