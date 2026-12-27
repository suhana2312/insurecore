# Assessment 10 — Git Change Governance & Release Controls

## 1. Branch Strategy & Protected Branches

- `main`: Protected production branch. Direct pushes and force-pushes are disabled.
  - Requires PR with **at least 1 approving review** (2 reviews when touching `CODEOWNERS` paths).
  - Requires all CI checks green: `python-rating-tests`, `node-api-and-web`, `security-audit`, `docker-build-check`.
  - Requires conversation resolution and signed commits / linear history recommended.
- `develop`: Integration branch for staging verification.
- Feature branches: `feat/<issue>-<short-name>`, `fix/<issue>-<short-name>`, `chore/<issue>-<short-name>`.

## 2. CODEOWNERS Enforcement

Defined in [CODEOWNERS](file:///C:/Users/krish/.gemini/antigravity/scratch/insurecore/.github/CODEOWNERS):
- `/services/rating-analytics/app/rules.py` and `rating_engine.py` → `@insurecore-actuarial`, `@insurecore-tech-lead`
- `/database/migrations/` → `@insurecore-dba`, `@insurecore-tech-lead`
- `/apps/api/src/middleware/auth.ts` → `@insurecore-security`, `@insurecore-tech-lead`
- `/apps/api/src/routes/settlements.ts` → `@insurecore-finance-eng`, `@insurecore-security`

## 3. Rating & Eligibility Rule Change Protocol

1. Never mutate a historical `rule_version` (e.g., `AUTO-2025.1` must stay intact so past policies/claims reproduce identical calculations).
2. Add a new version entry (e.g., `AUTO-2027.1`) in `services/rating-analytics/app/rules.py` and corresponding metadata row in `rating_rule_versions`.
3. Add pytest boundary assertions proving old version output is unchanged and new version matches actuarial spec.
4. Link the tracking issue ID in the PR template (`Closes #<ISSUE>`).

## 4. Database Migration Review Checklist

- Numbered sequentially (`004_...sql`, never edit an already-applied migration).
- Executed inside a transaction with `schema_migrations` tracking.
- Backwards-compatible expand/contract pattern for zero-downtime staging/prod rollouts.
- Includes explicit indexes for new query filters and CHECK/UNIQUE constraints for domain invariants.

## 5. Release Tagging & Approval

- Semantic version tags (`v1.0.0`, `v1.1.0`) trigger `.github/workflows/release.yml`.
- Staging deploys automatically; Production job uses GitHub Environment **required reviewers** manual approval gate.
