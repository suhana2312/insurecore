-- InsureCore Migration 002: Immutability Triggers & Integrity Enforcement

-- Prevent UPDATE or DELETE on immutable audit_logs
CREATE OR REPLACE FUNCTION prevent_audit_mutation()
RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION 'audit_logs is immutable: % operations are prohibited', TG_OP
    USING ERRCODE = '55000';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_audit_logs_no_update ON audit_logs;
CREATE TRIGGER trg_audit_logs_no_update
  BEFORE UPDATE OR DELETE ON audit_logs
  FOR EACH ROW EXECUTE FUNCTION prevent_audit_mutation();

-- Prevent UPDATE or DELETE on immutable claim_decisions
CREATE OR REPLACE FUNCTION prevent_decision_mutation()
RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION 'claim_decisions is immutable: % operations are prohibited', TG_OP
    USING ERRCODE = '55000';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_claim_decisions_no_update ON claim_decisions;
CREATE TRIGGER trg_claim_decisions_no_update
  BEFORE UPDATE OR DELETE ON claim_decisions
  FOR EACH ROW EXECUTE FUNCTION prevent_decision_mutation();

-- Auto-update updated_at timestamps consistently
CREATE OR REPLACE FUNCTION touch_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_users_touch ON users;
CREATE TRIGGER trg_users_touch BEFORE UPDATE ON users FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

DROP TRIGGER IF EXISTS trg_insured_parties_touch ON insured_parties;
CREATE TRIGGER trg_insured_parties_touch BEFORE UPDATE ON insured_parties FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

DROP TRIGGER IF EXISTS trg_quotes_touch ON quotes;
CREATE TRIGGER trg_quotes_touch BEFORE UPDATE ON quotes FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

DROP TRIGGER IF EXISTS trg_policies_touch ON policies;
CREATE TRIGGER trg_policies_touch BEFORE UPDATE ON policies FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

DROP TRIGGER IF EXISTS trg_claims_touch ON claims;
CREATE TRIGGER trg_claims_touch BEFORE UPDATE ON claims FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

DROP TRIGGER IF EXISTS trg_claim_appeals_touch ON claim_appeals;
CREATE TRIGGER trg_claim_appeals_touch BEFORE UPDATE ON claim_appeals FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

DROP TRIGGER IF EXISTS trg_settlements_touch ON settlements;
CREATE TRIGGER trg_settlements_touch BEFORE UPDATE ON settlements FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

DROP TRIGGER IF EXISTS trg_payments_touch ON payments;
CREATE TRIGGER trg_payments_touch BEFORE UPDATE ON payments FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

DROP TRIGGER IF EXISTS trg_background_jobs_touch ON background_jobs;
CREATE TRIGGER trg_background_jobs_touch BEFORE UPDATE ON background_jobs FOR EACH ROW EXECUTE FUNCTION touch_updated_at();
