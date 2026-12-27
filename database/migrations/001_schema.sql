-- InsureCore Migration 001: Core Relational Schema (PostgreSQL 16+)
-- Enforces strict domain integrity, decimal money precision, unique constraints, and explicit state enums via CHECK.

CREATE TABLE IF NOT EXISTS schema_migrations (
  version VARCHAR(64) PRIMARY KEY,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 1. Users & Authentication
CREATE TABLE IF NOT EXISTS users (
  id UUID PRIMARY KEY,
  email VARCHAR(255) NOT NULL UNIQUE,
  password_hash VARCHAR(255) NOT NULL,
  full_name VARCHAR(160) NOT NULL,
  role VARCHAR(40) NOT NULL CHECK (role IN (
    'policyholder',
    'insurance_agent',
    'underwriter',
    'claims_officer',
    'finance_officer',
    'administrator'
  )),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  mfa_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS refresh_tokens (
  id UUID PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash VARCHAR(128) NOT NULL UNIQUE,
  family_id UUID NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ NULL,
  replaced_by_token_id UUID NULL REFERENCES refresh_tokens(id),
  created_ip VARCHAR(64) NULL,
  user_agent VARCHAR(255) NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. Insured Parties (contains synthetic sensitive PII fields masked per RBAC)
CREATE TABLE IF NOT EXISTS insured_parties (
  id UUID PRIMARY KEY,
  user_id UUID NULL REFERENCES users(id) ON DELETE SET NULL,
  agent_id UUID NULL REFERENCES users(id) ON DELETE SET NULL,
  full_name VARCHAR(160) NOT NULL,
  date_of_birth DATE NOT NULL,
  email VARCHAR(255) NOT NULL,
  phone VARCHAR(40) NOT NULL,
  address_line VARCHAR(255) NOT NULL,
  city VARCHAR(100) NOT NULL,
  state VARCHAR(80) NOT NULL,
  postal_code VARCHAR(20) NOT NULL,
  tax_id_masked VARCHAR(32) NOT NULL,         -- synthetic last-4 reference only
  tax_id_encrypted VARCHAR(255) NOT NULL,     -- synthetic encrypted/protected blob
  bank_account_last4 VARCHAR(8) NULL,
  bank_routing_masked VARCHAR(32) NULL,
  kyc_status VARCHAR(32) NOT NULL DEFAULT 'PENDING' CHECK (kyc_status IN (
    'PENDING', 'VERIFIED', 'FAILED', 'MANUAL_REVIEW'
  )),
  risk_tier VARCHAR(20) NOT NULL DEFAULT 'STANDARD' CHECK (risk_tier IN (
    'LOW', 'STANDARD', 'ELEVATED', 'HIGH'
  )),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 3. Products, Rating Rule Versions & Coverage Templates
CREATE TABLE IF NOT EXISTS insurance_products (
  id UUID PRIMARY KEY,
  code VARCHAR(40) NOT NULL UNIQUE,
  name VARCHAR(160) NOT NULL,
  line_of_business VARCHAR(40) NOT NULL CHECK (line_of_business IN (
    'AUTO', 'HOME', 'HEALTH', 'TRAVEL', 'LIFE'
  )),
  description TEXT NOT NULL,
  base_annual_rate NUMERIC(14, 2) NOT NULL CHECK (base_annual_rate > 0),
  min_coverage_limit NUMERIC(14, 2) NOT NULL CHECK (min_coverage_limit > 0),
  max_coverage_limit NUMERIC(14, 2) NOT NULL CHECK (max_coverage_limit >= min_coverage_limit),
  default_deductible NUMERIC(14, 2) NOT NULL CHECK (default_deductible >= 0),
  waiting_period_days INTEGER NOT NULL DEFAULT 0 CHECK (waiting_period_days >= 0),
  required_evidence_types JSONB NOT NULL DEFAULT '[]'::jsonb,
  exclusions JSONB NOT NULL DEFAULT '[]'::jsonb,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS coverage_plans (
  id UUID PRIMARY KEY,
  product_id UUID NOT NULL REFERENCES insurance_products(id) ON DELETE RESTRICT,
  code VARCHAR(60) NOT NULL UNIQUE,
  name VARCHAR(140) NOT NULL,
  coverage_limit NUMERIC(14, 2) NOT NULL CHECK (coverage_limit > 0),
  deductible NUMERIC(14, 2) NOT NULL CHECK (deductible >= 0),
  coinsurance_pct NUMERIC(5, 2) NOT NULL DEFAULT 0.00 CHECK (coinsurance_pct >= 0 AND coinsurance_pct <= 100),
  sub_limits JSONB NOT NULL DEFAULT '{}'::jsonb,
  exclusions JSONB NOT NULL DEFAULT '[]'::jsonb,
  rate_multiplier NUMERIC(6, 4) NOT NULL DEFAULT 1.0000 CHECK (rate_multiplier > 0),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS rating_rule_versions (
  id UUID PRIMARY KEY,
  version_code VARCHAR(40) NOT NULL UNIQUE,
  product_code VARCHAR(40) NOT NULL,
  effective_from DATE NOT NULL,
  effective_to DATE NULL,
  rule_parameters JSONB NOT NULL,
  status VARCHAR(24) NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('DRAFT', 'ACTIVE', 'DEPRECATED')),
  approved_by UUID NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 4. Quotes
CREATE TABLE IF NOT EXISTS quotes (
  id UUID PRIMARY KEY,
  quote_number VARCHAR(40) NOT NULL UNIQUE,
  insured_party_id UUID NOT NULL REFERENCES insured_parties(id) ON DELETE RESTRICT,
  product_id UUID NOT NULL REFERENCES insurance_products(id) ON DELETE RESTRICT,
  coverage_plan_id UUID NOT NULL REFERENCES coverage_plans(id) ON DELETE RESTRICT,
  created_by_user_id UUID NOT NULL REFERENCES users(id),
  assigned_underwriter_id UUID NULL REFERENCES users(id),
  status VARCHAR(32) NOT NULL DEFAULT 'DRAFT' CHECK (status IN (
    'DRAFT', 'RATED', 'PENDING_UNDERWRITING', 'APPROVED', 'REJECTED', 'EXPIRED', 'CONVERTED'
  )),
  requested_effective_date DATE NOT NULL,
  requested_expiry_date DATE NOT NULL,
  coverage_limit NUMERIC(14, 2) NOT NULL CHECK (coverage_limit > 0),
  deductible NUMERIC(14, 2) NOT NULL CHECK (deductible >= 0),
  risk_inputs JSONB NOT NULL DEFAULT '{}'::jsonb,
  rule_version VARCHAR(40) NOT NULL,
  annual_premium NUMERIC(14, 2) NOT NULL CHECK (annual_premium >= 0),
  monthly_premium NUMERIC(14, 2) NOT NULL CHECK (monthly_premium >= 0),
  tax_amount NUMERIC(14, 2) NOT NULL DEFAULT 0.00 CHECK (tax_amount >= 0),
  total_premium NUMERIC(14, 2) NOT NULL CHECK (total_premium >= 0),
  rating_breakdown JSONB NOT NULL DEFAULT '{}'::jsonb,
  underwriting_notes TEXT NULL,
  valid_until DATE NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (requested_expiry_date > requested_effective_date)
);

-- 5. Policies & Coverage Snapshots
CREATE TABLE IF NOT EXISTS policies (
  id UUID PRIMARY KEY,
  policy_number VARCHAR(40) NOT NULL UNIQUE,
  quote_id UUID NULL UNIQUE REFERENCES quotes(id) ON DELETE SET NULL,
  insured_party_id UUID NOT NULL REFERENCES insured_parties(id) ON DELETE RESTRICT,
  product_id UUID NOT NULL REFERENCES insurance_products(id) ON DELETE RESTRICT,
  coverage_plan_id UUID NOT NULL REFERENCES coverage_plans(id) ON DELETE RESTRICT,
  agent_id UUID NULL REFERENCES users(id),
  underwriter_id UUID NULL REFERENCES users(id),
  status VARCHAR(32) NOT NULL DEFAULT 'ACTIVE' CHECK (status IN (
    'PENDING_PAYMENT', 'ACTIVE', 'LAPSED', 'CANCELLED', 'EXPIRED', 'RENEWED'
  )),
  effective_date DATE NOT NULL,
  expiry_date DATE NOT NULL,
  rule_version VARCHAR(40) NOT NULL,
  coverage_limit NUMERIC(14, 2) NOT NULL CHECK (coverage_limit > 0),
  deductible NUMERIC(14, 2) NOT NULL CHECK (deductible >= 0),
  coinsurance_pct NUMERIC(5, 2) NOT NULL DEFAULT 0.00 CHECK (coinsurance_pct >= 0 AND coinsurance_pct <= 100),
  annual_premium NUMERIC(14, 2) NOT NULL CHECK (annual_premium >= 0),
  total_paid_claims NUMERIC(14, 2) NOT NULL DEFAULT 0.00 CHECK (total_paid_claims >= 0),
  payment_status VARCHAR(24) NOT NULL DEFAULT 'PAID' CHECK (payment_status IN ('UNPAID', 'PARTIAL', 'PAID', 'REFUNDED')),
  version INTEGER NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (expiry_date > effective_date),
  CHECK (total_paid_claims <= coverage_limit)
);

CREATE TABLE IF NOT EXISTS policy_coverages (
  id UUID PRIMARY KEY,
  policy_id UUID NOT NULL REFERENCES policies(id) ON DELETE CASCADE,
  coverage_code VARCHAR(60) NOT NULL,
  coverage_name VARCHAR(160) NOT NULL,
  coverage_limit NUMERIC(14, 2) NOT NULL CHECK (coverage_limit >= 0),
  deductible NUMERIC(14, 2) NOT NULL CHECK (deductible >= 0),
  sub_limits JSONB NOT NULL DEFAULT '{}'::jsonb,
  exclusions JSONB NOT NULL DEFAULT '[]'::jsonb,
  waiting_period_days INTEGER NOT NULL DEFAULT 0 CHECK (waiting_period_days >= 0),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (policy_id, coverage_code)
);

-- 6. Endorsements & Renewals
CREATE TABLE IF NOT EXISTS policy_endorsements (
  id UUID PRIMARY KEY,
  policy_id UUID NOT NULL REFERENCES policies(id) ON DELETE RESTRICT,
  endorsement_number VARCHAR(40) NOT NULL UNIQUE,
  sequence_no INTEGER NOT NULL CHECK (sequence_no > 0),
  endorsement_type VARCHAR(40) NOT NULL CHECK (endorsement_type IN (
    'COVERAGE_INCREASE', 'COVERAGE_DECREASE', 'DEDUCTIBLE_CHANGE', 'INSURED_INFO_UPDATE', 'RIDER_ADD', 'CANCELLATION'
  )),
  effective_date DATE NOT NULL,
  changes_json JSONB NOT NULL,
  premium_delta NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
  reason TEXT NOT NULL,
  status VARCHAR(24) NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED', 'APPLIED')),
  requested_by UUID NOT NULL REFERENCES users(id),
  reviewed_by UUID NULL REFERENCES users(id),
  reviewed_at TIMESTAMPTZ NULL,
  idempotency_key VARCHAR(120) UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (policy_id, sequence_no)
);

CREATE TABLE IF NOT EXISTS policy_renewals (
  id UUID PRIMARY KEY,
  source_policy_id UUID NOT NULL REFERENCES policies(id) ON DELETE RESTRICT,
  renewed_policy_id UUID NULL UNIQUE REFERENCES policies(id) ON DELETE SET NULL,
  renewal_number VARCHAR(40) NOT NULL UNIQUE,
  new_effective_date DATE NOT NULL,
  new_expiry_date DATE NOT NULL,
  rule_version VARCHAR(40) NOT NULL,
  offered_premium NUMERIC(14, 2) NOT NULL CHECK (offered_premium >= 0),
  offered_coverage_limit NUMERIC(14, 2) NOT NULL CHECK (offered_coverage_limit > 0),
  offered_deductible NUMERIC(14, 2) NOT NULL CHECK (offered_deductible >= 0),
  status VARCHAR(24) NOT NULL DEFAULT 'OFFERED' CHECK (status IN ('OFFERED', 'ACCEPTED', 'DECLINED', 'EXPIRED')),
  created_by UUID NOT NULL REFERENCES users(id),
  accepted_at TIMESTAMPTZ NULL,
  idempotency_key VARCHAR(120) UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (new_expiry_date > new_effective_date)
);

-- 7. Claims, Documents, Assessments, Decisions & Appeals
CREATE TABLE IF NOT EXISTS claims (
  id UUID PRIMARY KEY,
  claim_number VARCHAR(40) NOT NULL UNIQUE,
  policy_id UUID NOT NULL REFERENCES policies(id) ON DELETE RESTRICT,
  insured_party_id UUID NOT NULL REFERENCES insured_parties(id) ON DELETE RESTRICT,
  submitted_by UUID NOT NULL REFERENCES users(id),
  assigned_officer_id UUID NULL REFERENCES users(id),
  incident_date DATE NOT NULL,
  reported_date DATE NOT NULL,
  loss_type VARCHAR(60) NOT NULL,
  description TEXT NOT NULL,
  claimed_amount NUMERIC(14, 2) NOT NULL CHECK (claimed_amount > 0),
  deductible_applied NUMERIC(14, 2) NOT NULL DEFAULT 0.00 CHECK (deductible_applied >= 0),
  approved_amount NUMERIC(14, 2) NULL CHECK (approved_amount IS NULL OR approved_amount >= 0),
  status VARCHAR(32) NOT NULL DEFAULT 'SUBMITTED' CHECK (status IN (
    'DRAFT',
    'SUBMITTED',
    'INCOMPLETE',
    'UNDER_REVIEW',
    'APPROVED',
    'REJECTED',
    'APPEALED',
    'SETTLEMENT_PENDING',
    'SETTLED',
    'CLOSED',
    'FAILED'
  )),
  completeness_status VARCHAR(24) NOT NULL DEFAULT 'PENDING' CHECK (completeness_status IN (
    'PENDING', 'INCOMPLETE', 'COMPLETE'
  )),
  missing_documents JSONB NOT NULL DEFAULT '[]'::jsonb,
  rule_version VARCHAR(40) NOT NULL,
  advisory_risk_score NUMERIC(5, 2) NULL,
  advisory_flags JSONB NOT NULL DEFAULT '[]'::jsonb,
  incident_fingerprint VARCHAR(128) NOT NULL,  -- hash of policy_id + incident_date + loss_type + rounded amount
  idempotency_key VARCHAR(120) UNIQUE,
  version INTEGER NOT NULL DEFAULT 1,
  failure_reason TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (reported_date >= incident_date)
);

-- Prevent duplicate active claims for the exact same policy/date/loss/amount fingerprint
CREATE UNIQUE INDEX IF NOT EXISTS uq_claims_active_fingerprint
  ON claims (incident_fingerprint)
  WHERE status NOT IN ('REJECTED', 'CLOSED', 'FAILED');

CREATE TABLE IF NOT EXISTS claim_documents (
  id UUID PRIMARY KEY,
  claim_id UUID NOT NULL REFERENCES claims(id) ON DELETE CASCADE,
  policy_id UUID NOT NULL REFERENCES policies(id) ON DELETE RESTRICT,
  uploaded_by UUID NOT NULL REFERENCES users(id),
  document_type VARCHAR(60) NOT NULL,
  file_name VARCHAR(255) NOT NULL,
  content_type VARCHAR(120) NOT NULL,
  file_size_bytes BIGINT NOT NULL CHECK (file_size_bytes > 0 AND file_size_bytes <= 20971520),
  sha256_checksum VARCHAR(64) NOT NULL,
  storage_key VARCHAR(255) NOT NULL UNIQUE,
  classification VARCHAR(32) NOT NULL DEFAULT 'CONFIDENTIAL' CHECK (classification IN (
    'STANDARD', 'CONFIDENTIAL', 'RESTRICTED_MEDICAL', 'RESTRICTED_FINANCIAL'
  )),
  scan_status VARCHAR(24) NOT NULL DEFAULT 'PENDING' CHECK (scan_status IN (
    'PENDING', 'CLEAN', 'QUARANTINED'
  )),
  verification_status VARCHAR(24) NOT NULL DEFAULT 'UPLOADED' CHECK (verification_status IN (
    'UPLOADED', 'VERIFIED', 'REJECTED'
  )),
  notes TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS claim_assessments (
  id UUID PRIMARY KEY,
  claim_id UUID NOT NULL REFERENCES claims(id) ON DELETE RESTRICT,
  assessor_id UUID NOT NULL REFERENCES users(id),
  rule_version VARCHAR(40) NOT NULL,
  is_policy_active_on_incident BOOLEAN NOT NULL,
  is_within_coverage BOOLEAN NOT NULL,
  exclusion_triggered BOOLEAN NOT NULL DEFAULT FALSE,
  waiting_period_satisfied BOOLEAN NOT NULL DEFAULT TRUE,
  recommended_payout NUMERIC(14, 2) NOT NULL CHECK (recommended_payout >= 0),
  deductible_amount NUMERIC(14, 2) NOT NULL CHECK (deductible_amount >= 0),
  eligibility_details JSONB NOT NULL DEFAULT '{}'::jsonb,
  advisory_analytics JSONB NULL,
  findings_summary TEXT NOT NULL,
  sensitive_notes TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS claim_decisions (
  id UUID PRIMARY KEY,
  claim_id UUID NOT NULL REFERENCES claims(id) ON DELETE RESTRICT,
  decision_type VARCHAR(32) NOT NULL CHECK (decision_type IN (
    'APPROVAL', 'REJECTION', 'APPEAL_OVERTURN', 'APPEAL_UPHOLD', 'REQUEST_EVIDENCE'
  )),
  outcome_status VARCHAR(32) NOT NULL,
  decided_by UUID NOT NULL REFERENCES users(id),
  approved_amount NUMERIC(14, 2) NULL CHECK (approved_amount IS NULL OR approved_amount >= 0),
  rule_version VARCHAR(40) NOT NULL,
  rationale TEXT NOT NULL,
  idempotency_key VARCHAR(120) UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Capstone invariant: a claim MUST NOT be finally approved twice!
CREATE UNIQUE INDEX IF NOT EXISTS uq_claim_single_approval
  ON claim_decisions (claim_id)
  WHERE decision_type IN ('APPROVAL', 'APPEAL_OVERTURN');

CREATE TABLE IF NOT EXISTS claim_appeals (
  id UUID PRIMARY KEY,
  claim_id UUID NOT NULL REFERENCES claims(id) ON DELETE RESTRICT,
  appeal_number VARCHAR(40) NOT NULL UNIQUE,
  submitted_by UUID NOT NULL REFERENCES users(id),
  assigned_reviewer_id UUID NULL REFERENCES users(id),
  grounds TEXT NOT NULL,
  additional_evidence_summary TEXT NULL,
  status VARCHAR(24) NOT NULL DEFAULT 'OPEN' CHECK (status IN (
    'OPEN', 'UNDER_REVIEW', 'OVERTURNED', 'UPHELD', 'WITHDRAWN'
  )),
  resolution_notes TEXT NULL,
  resolved_at TIMESTAMPTZ NULL,
  idempotency_key VARCHAR(120) UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 8. Settlements & Payments Ledger
CREATE TABLE IF NOT EXISTS settlements (
  id UUID PRIMARY KEY,
  settlement_number VARCHAR(40) NOT NULL UNIQUE,
  claim_id UUID NOT NULL REFERENCES claims(id) ON DELETE RESTRICT,
  policy_id UUID NOT NULL REFERENCES policies(id) ON DELETE RESTRICT,
  initiated_by UUID NOT NULL REFERENCES users(id),
  approved_by UUID NULL REFERENCES users(id),
  amount NUMERIC(14, 2) NOT NULL CHECK (amount > 0),
  currency CHAR(3) NOT NULL DEFAULT 'USD',
  payee_account_masked VARCHAR(32) NOT NULL,
  status VARCHAR(24) NOT NULL DEFAULT 'INITIATED' CHECK (status IN (
    'INITIATED', 'PROCESSING', 'PAID', 'FAILED', 'CANCELLED'
  )),
  provider_reference VARCHAR(120) NULL UNIQUE,
  idempotency_key VARCHAR(120) NOT NULL UNIQUE,
  failure_reason TEXT NULL,
  retry_count INTEGER NOT NULL DEFAULT 0,
  settled_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Capstone invariant: a claim MUST NOT have more than one active/paid settlement!
CREATE UNIQUE INDEX IF NOT EXISTS uq_settlement_single_active_per_claim
  ON settlements (claim_id)
  WHERE status IN ('INITIATED', 'PROCESSING', 'PAID');

CREATE TABLE IF NOT EXISTS payments (
  id UUID PRIMARY KEY,
  payment_number VARCHAR(40) NOT NULL UNIQUE,
  policy_id UUID NULL REFERENCES policies(id) ON DELETE RESTRICT,
  settlement_id UUID NULL REFERENCES settlements(id) ON DELETE RESTRICT,
  direction VARCHAR(16) NOT NULL CHECK (direction IN ('INBOUND_PREMIUM', 'OUTBOUND_PAYOUT', 'REFUND')),
  amount NUMERIC(14, 2) NOT NULL CHECK (amount > 0),
  currency CHAR(3) NOT NULL DEFAULT 'USD',
  status VARCHAR(24) NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'SUCCEEDED', 'FAILED', 'REVERSED')),
  provider VARCHAR(40) NOT NULL DEFAULT 'PAYMENT_SANDBOX',
  provider_ref VARCHAR(120) NOT NULL UNIQUE,
  idempotency_key VARCHAR(120) NOT NULL UNIQUE,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 9. Integrations, Webhooks, Notifications, KYC & Async Jobs
CREATE TABLE IF NOT EXISTS webhook_events (
  id UUID PRIMARY KEY,
  provider VARCHAR(40) NOT NULL,
  event_id VARCHAR(120) NOT NULL,
  event_type VARCHAR(80) NOT NULL,
  signature_valid BOOLEAN NOT NULL,
  payload_hash VARCHAR(64) NOT NULL,
  payload JSONB NOT NULL,
  processing_status VARCHAR(24) NOT NULL DEFAULT 'RECEIVED' CHECK (processing_status IN (
    'RECEIVED', 'PROCESSED', 'DUPLICATE', 'REJECTED', 'FAILED'
  )),
  error_message TEXT NULL,
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  processed_at TIMESTAMPTZ NULL,
  UNIQUE (provider, event_id)
);

CREATE TABLE IF NOT EXISTS identity_verifications (
  id UUID PRIMARY KEY,
  insured_party_id UUID NOT NULL REFERENCES insured_parties(id) ON DELETE CASCADE,
  provider VARCHAR(40) NOT NULL DEFAULT 'KYC_MOCK',
  external_ref VARCHAR(120) NOT NULL UNIQUE,
  status VARCHAR(24) NOT NULL CHECK (status IN ('PENDING', 'VERIFIED', 'FAILED', 'MANUAL_REVIEW')),
  confidence_score NUMERIC(5, 2) NULL,
  reasons JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS notifications (
  id UUID PRIMARY KEY,
  user_id UUID NULL REFERENCES users(id) ON DELETE SET NULL,
  channel VARCHAR(16) NOT NULL CHECK (channel IN ('EMAIL', 'SMS')),
  recipient_masked VARCHAR(160) NOT NULL,
  template_code VARCHAR(80) NOT NULL,
  subject VARCHAR(200) NOT NULL,
  body_preview TEXT NOT NULL,
  status VARCHAR(24) NOT NULL DEFAULT 'SENT' CHECK (status IN ('QUEUED', 'SENT', 'FAILED', 'DEAD_LETTER')),
  attempts INTEGER NOT NULL DEFAULT 1,
  last_error TEXT NULL,
  idempotency_key VARCHAR(120) UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS background_jobs (
  id UUID PRIMARY KEY,
  job_type VARCHAR(60) NOT NULL,
  idempotency_key VARCHAR(120) NOT NULL UNIQUE,
  payload JSONB NOT NULL,
  status VARCHAR(24) NOT NULL DEFAULT 'QUEUED' CHECK (status IN (
    'QUEUED', 'RUNNING', 'SUCCEEDED', 'RETRYING', 'DEAD_LETTER'
  )),
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 3,
  last_error TEXT NULL,
  next_run_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 10. Immutable Append-Only Audit History
CREATE TABLE IF NOT EXISTS audit_logs (
  id UUID PRIMARY KEY,
  actor_user_id UUID NULL REFERENCES users(id) ON DELETE SET NULL,
  actor_role VARCHAR(40) NOT NULL DEFAULT 'system',
  request_id VARCHAR(120) NULL,
  action VARCHAR(80) NOT NULL,
  entity_type VARCHAR(60) NOT NULL,
  entity_id VARCHAR(120) NOT NULL,
  before_state JSONB NULL,
  after_state JSONB NULL,
  ip_address VARCHAR(64) NULL,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
