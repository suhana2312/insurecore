-- InsureCore Migration 003: Query-Pattern Indexes

CREATE INDEX IF NOT EXISTS idx_refresh_tokens_user_active
  ON refresh_tokens (user_id) WHERE revoked_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_insured_parties_user
  ON insured_parties (user_id);

CREATE INDEX IF NOT EXISTS idx_insured_parties_agent
  ON insured_parties (agent_id);

CREATE INDEX IF NOT EXISTS idx_quotes_insured_status
  ON quotes (insured_party_id, status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_policies_insured_status
  ON policies (insured_party_id, status, expiry_date);

CREATE INDEX IF NOT EXISTS idx_policies_agent
  ON policies (agent_id);

CREATE INDEX IF NOT EXISTS idx_policy_endorsements_policy
  ON policy_endorsements (policy_id, sequence_no DESC);

CREATE INDEX IF NOT EXISTS idx_claims_policy_status
  ON claims (policy_id, status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_claims_insured_status
  ON claims (insured_party_id, status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_claims_assigned_status
  ON claims (assigned_officer_id, status, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_claims_status_created
  ON claims (status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_claim_documents_claim
  ON claim_documents (claim_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_claim_assessments_claim
  ON claim_assessments (claim_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_claim_decisions_claim
  ON claim_decisions (claim_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_claim_appeals_claim_status
  ON claim_appeals (claim_id, status);

CREATE INDEX IF NOT EXISTS idx_settlements_status_created
  ON settlements (status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_payments_policy_direction
  ON payments (policy_id, direction, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_webhook_events_status
  ON webhook_events (processing_status, received_at DESC);

CREATE INDEX IF NOT EXISTS idx_background_jobs_pending
  ON background_jobs (status, next_run_at)
  WHERE status IN ('QUEUED', 'RETRYING');

CREATE INDEX IF NOT EXISTS idx_audit_logs_entity
  ON audit_logs (entity_type, entity_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_audit_logs_actor_time
  ON audit_logs (actor_user_id, created_at DESC);
