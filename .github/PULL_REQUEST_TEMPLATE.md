## Summary & Linked Issue
- Closes #<ISSUE_NUMBER>
- Description:

## Change Classification
- [ ] Rating / eligibility rule change (requires new `rule_version` & actuarial approval)
- [ ] Database migration (forward-only, indexed, trigger-safe)
- [ ] Claims / settlement workflow (idempotency & concurrency verified)
- [ ] Security / RBAC / document permission change
- [ ] Documentation / API contract update (`openapi.yaml` + Postman)

## Mandatory Verification Checklist
- [ ] No secrets, real PII, or real payment/medical data committed
- [ ] Python Decimal rating tests pass (`pytest`)
- [ ] Express API integration, RBAC & concurrency tests pass (`npm run test:api`)
- [ ] Frontend build & tests pass (`npm run test:web && npm run build:web`)
- [ ] Migration rollback / forward-fix notes documented (if schema changed)
- [ ] OpenAPI & Postman updated (if endpoint contract changed)
