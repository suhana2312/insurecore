import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';
import bcrypt from 'bcryptjs';
import { logger } from '../logger.js';
import { closeDb, DbClient, getDb } from './index.js';
import { runMigrations } from './migrate.js';

export const SEED_IDS = {
  users: {
    admin: '10000000-0000-4000-8000-000000000001',
    underwriter: '10000000-0000-4000-8000-000000000002',
    claimsOfficer: '10000000-0000-4000-8000-000000000003',
    financeOfficer: '10000000-0000-4000-8000-000000000004',
    agent: '10000000-0000-4000-8000-000000000005',
    policyholder1: '10000000-0000-4000-8000-000000000006',
    policyholder2: '10000000-0000-4000-8000-000000000007',
  },
  insured: {
    alice: '20000000-0000-4000-8000-000000000001',
    bob: '20000000-0000-4000-8000-000000000002',
  },
  products: {
    auto: '30000000-0000-4000-8000-000000000001',
    home: '30000000-0000-4000-8000-000000000002',
    health: '30000000-0000-4000-8000-000000000003',
  },
  plans: {
    autoBasic: '40000000-0000-4000-8000-000000000001',
    autoPlus: '40000000-0000-4000-8000-000000000002',
    homeStandard: '40000000-0000-4000-8000-000000000003',
    healthEssential: '40000000-0000-4000-8000-000000000004',
  },
  policies: {
    aliceAuto: '50000000-0000-4000-8000-000000000001',
    aliceHome: '50000000-0000-4000-8000-000000000002',
    bobExpiredAuto: '50000000-0000-4000-8000-000000000003',
    bobHealth: '50000000-0000-4000-8000-000000000004',
  },
  quotes: {
    q1: '60000000-0000-4000-8000-000000000001',
    q2: '60000000-0000-4000-8000-000000000002',
  },
  claims: {
    settled: '70000000-0000-4000-8000-000000000001',
    underReview: '70000000-0000-4000-8000-000000000002',
    rejected: '70000000-0000-4000-8000-000000000003',
    incomplete: '70000000-0000-4000-8000-000000000004',
  },
};

export const DEMO_PASSWORD = process.env.SEED_DEMO_PASSWORD || 'InsureCore!2026';

export function hashFingerprint(policyId: string, incidentDate: string, lossType: string, amount: number): string {
  const raw = `${policyId}|${incidentDate}|${lossType.trim().toUpperCase()}|${amount.toFixed(2)}`;
  return crypto.createHash('sha256').update(raw).digest('hex');
}

export async function seedDatabase(db?: DbClient): Promise<void> {
  const client = db ?? (await getDb());
  await runMigrations(client);

  const existing = await client.query<{ count: string }>('SELECT COUNT(*)::text AS count FROM users');
  if (Number(existing.rows[0]?.count ?? '0') > 0) {
    logger.info('Seed skipped: database already contains users');
    return;
  }

  const passwordHash = await bcrypt.hash(DEMO_PASSWORD, 10);

  await client.withTransaction(async (tx) => {
    // 1. Users (all 6 required roles + second policyholder for record-level isolation tests)
    const users = [
      [SEED_IDS.users.admin, 'admin@insurecore.test', 'Elena Vance (Admin)', 'administrator'],
      [SEED_IDS.users.underwriter, 'underwriter@insurecore.test', 'Marcus Chen (Underwriter)', 'underwriter'],
      [SEED_IDS.users.claimsOfficer, 'claims@insurecore.test', 'Priya Nair (Claims Officer)', 'claims_officer'],
      [SEED_IDS.users.financeOfficer, 'finance@insurecore.test', 'David Okafor (Finance)', 'finance_officer'],
      [SEED_IDS.users.agent, 'agent@insurecore.test', 'Sofia Morales (Agent)', 'insurance_agent'],
      [SEED_IDS.users.policyholder1, 'alice@insurecore.test', 'Alice Bennett', 'policyholder'],
      [SEED_IDS.users.policyholder2, 'bob@insurecore.test', 'Bob Alvarez', 'policyholder'],
    ] as const;

    for (const [id, email, fullName, role] of users) {
      await tx.query(
        `INSERT INTO users (id, email, password_hash, full_name, role) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`,
        [id, email, passwordHash, fullName, role]
      );
    }

    // 2. Insured Parties (synthetic PII)
    await tx.query(
      `INSERT INTO insured_parties (
        id, user_id, agent_id, full_name, date_of_birth, email, phone,
        address_line, city, state, postal_code, tax_id_masked, tax_id_encrypted,
        bank_account_last4, bank_routing_masked, kyc_status, risk_tier
      ) VALUES
      ($1,$2,$3,'Alice Bennett','1990-04-12','alice@insurecore.test','+1-555-0101','142 Maple Ave','Austin','TX','78701','***-**-4821','enc:syn:alice-4821','7742','*****0123','VERIFIED','LOW'),
      ($4,$5,$3,'Bob Alvarez','1984-11-28','bob@insurecore.test','+1-555-0102','88 Harbor Rd','Seattle','WA','98101','***-**-9134','enc:syn:bob-9134','3319','*****0456','VERIFIED','ELEVATED')`,
      [
        SEED_IDS.insured.alice,
        SEED_IDS.users.policyholder1,
        SEED_IDS.users.agent,
        SEED_IDS.insured.bob,
        SEED_IDS.users.policyholder2,
      ]
    );

    // 3. Products
    await tx.query(
      `INSERT INTO insurance_products (
        id, code, name, line_of_business, description, base_annual_rate,
        min_coverage_limit, max_coverage_limit, default_deductible, waiting_period_days,
        required_evidence_types, exclusions
      ) VALUES
      ($1,'AUTO-COMP','Auto Comprehensive Shield','AUTO','Full collision, theft, liability, and glass protection for personal vehicles.',1200.00,25000.00,500000.00,500.00,0,'["INCIDENT_PHOTO","POLICE_REPORT","REPAIR_ESTIMATE"]'::jsonb,'["INTENTIONAL_DAMAGE","RACING","UNLICENSED_DRIVER","WAR","COMMERCIAL_USE_UNDECLARED"]'::jsonb),
      ($2,'HOME-SHIELD','Homeowner Property Shield','HOME','Coverage for dwelling, personal property, fire, storm, and liability events.',980.00,100000.00,2000000.00,1000.00,14,'["INCIDENT_PHOTO","DAMAGE_ASSESSMENT","OWNERSHIP_PROOF"]'::jsonb,'["FLOOD_UNENDORSED","EARTHQUAKE_UNENDORSED","NEGLECT","INTENTIONAL_DAMAGE","WAR"]'::jsonb),
      ($3,'HEALTH-ESS','Health Essentials Plan','HEALTH','Inpatient, outpatient, emergency, and preventive care coverage.',2400.00,50000.00,1000000.00,500.00,30,'["MEDICAL_BILL","DISCHARGE_SUMMARY"]'::jsonb,'["COSMETIC_ELECTIVE","EXPERIMENTAL_PROCEDURE","PRE_EXISTING_WAITING"]'::jsonb)`,
      [SEED_IDS.products.auto, SEED_IDS.products.home, SEED_IDS.products.health]
    );

    // 4. Coverage Plans
    await tx.query(
      `INSERT INTO coverage_plans (
        id, product_id, code, name, coverage_limit, deductible, coinsurance_pct, sub_limits, exclusions, rate_multiplier
      ) VALUES
      ($1,$5,'AUTO-BASIC','Auto Basic 50K',50000.00,1000.00,10.00,'{"GLASS":3000,"TOWING":750}'::jsonb,'["RACING"]'::jsonb,0.9500),
      ($2,$5,'AUTO-PLUS','Auto Plus 100K',100000.00,500.00,0.00,'{"GLASS":3000,"TOWING":750,"RENTAL":1500}'::jsonb,'["RACING"]'::jsonb,1.1500),
      ($3,$6,'HOME-STD','Home Standard 250K',250000.00,1500.00,5.00,'{"JEWELRY":5000,"ELECTRONICS":10000}'::jsonb,'["FLOOD_UNENDORSED"]'::jsonb,1.0000),
      ($4,$7,'HEALTH-ESS-100','Health Essential 100K',100000.00,500.00,10.00,'{"DENTAL":2000,"OPTICAL":1000}'::jsonb,'["COSMETIC_ELECTIVE"]'::jsonb,1.0000)`,
      [
        SEED_IDS.plans.autoBasic,
        SEED_IDS.plans.autoPlus,
        SEED_IDS.plans.homeStandard,
        SEED_IDS.plans.healthEssential,
        SEED_IDS.products.auto,
        SEED_IDS.products.home,
        SEED_IDS.products.health,
      ]
    );

    // 5. Rating Rule Versions metadata
    await tx.query(
      `INSERT INTO rating_rule_versions (id, version_code, product_code, effective_from, effective_to, rule_parameters, status, approved_by)
      VALUES
      ('45000000-0000-4000-8000-000000000001','AUTO-2025.1','AUTO-COMP','2025-01-01','2025-12-31','{"base_rate":1120,"tax_rate":0.08}'::jsonb,'DEPRECATED',$1),
      ('45000000-0000-4000-8000-000000000002','AUTO-2026.1','AUTO-COMP','2026-01-01',NULL,'{"base_rate":1200,"tax_rate":0.0825}'::jsonb,'ACTIVE',$1),
      ('45000000-0000-4000-8000-000000000003','HOME-2026.1','HOME-SHIELD','2026-01-01',NULL,'{"base_rate":980,"tax_rate":0.065}'::jsonb,'ACTIVE',$1),
      ('45000000-0000-4000-8000-000000000004','HEALTH-2026.1','HEALTH-ESS','2026-01-01',NULL,'{"base_rate":2400,"tax_rate":0.0}'::jsonb,'ACTIVE',$1)`,
      [SEED_IDS.users.underwriter]
    );

    // 6. Quotes
    await tx.query(
      `INSERT INTO quotes (
        id, quote_number, insured_party_id, product_id, coverage_plan_id, created_by_user_id, assigned_underwriter_id,
        status, requested_effective_date, requested_expiry_date, coverage_limit, deductible, risk_inputs,
        rule_version, annual_premium, monthly_premium, tax_amount, total_premium, rating_breakdown, valid_until
      ) VALUES
      ($1,'QTE-2026-1001',$3,$5,$7,$9,$10,'CONVERTED','2026-01-01','2027-01-01',100000.00,500.00,'{"risk_tier":"LOW","insured_age":35,"prior_claims_count":0}'::jsonb,'AUTO-2026.1',1456.86,131.42,120.19,1577.05,'{"source":"seed"}'::jsonb,'2026-01-31'),
      ($2,'QTE-2026-1002',$4,$6,$8,$9,$10,'PENDING_UNDERWRITING','2026-12-01','2027-12-01',300000.00,1500.00,'{"risk_tier":"ELEVATED","insured_age":42,"prior_claims_count":1}'::jsonb,'HOME-2026.1',1522.40,135.11,98.96,1621.36,'{"source":"seed"}'::jsonb,'2027-01-30')`,
      [
        SEED_IDS.quotes.q1,
        SEED_IDS.quotes.q2,
        SEED_IDS.insured.alice,
        SEED_IDS.insured.bob,
        SEED_IDS.products.auto,
        SEED_IDS.products.home,
        SEED_IDS.plans.autoPlus,
        SEED_IDS.plans.homeStandard,
        SEED_IDS.users.agent,
        SEED_IDS.users.underwriter,
      ]
    );

    // 7. Policies (active + expired for boundary demonstrations)
    await tx.query(
      `INSERT INTO policies (
        id, policy_number, quote_id, insured_party_id, product_id, coverage_plan_id, agent_id, underwriter_id,
        status, effective_date, expiry_date, rule_version, coverage_limit, deductible, coinsurance_pct,
        annual_premium, total_paid_claims, payment_status
      ) VALUES
      ($1,'POL-2026-0001',$5,$6,$8,$10,$12,$13,'ACTIVE','2026-01-01','2027-12-31','AUTO-2026.1',100000.00,500.00,0.00,1456.86,2300.00,'PAID'),
      ($2,'POL-2026-0002',NULL,$6,$9,$11,$12,$13,'ACTIVE','2026-01-01','2027-12-31','HOME-2026.1',250000.00,1500.00,5.00,980.00,0.00,'PAID'),
      ($3,'POL-2025-0099',NULL,$7,$8,$10,$12,$13,'EXPIRED','2025-01-01','2025-12-31','AUTO-2025.1',50000.00,1000.00,10.00,1120.00,0.00,'PAID'),
      ($4,'POL-2026-0004',NULL,$7,$14,$15,$12,$13,'ACTIVE','2026-06-01','2027-06-01','HEALTH-2026.1',100000.00,500.00,10.00,2400.00,0.00,'PAID')`,
      [
        SEED_IDS.policies.aliceAuto,     // $1
        SEED_IDS.policies.aliceHome,     // $2
        SEED_IDS.policies.bobExpiredAuto,// $3
        SEED_IDS.policies.bobHealth,     // $4
        SEED_IDS.quotes.q1,              // $5
        SEED_IDS.insured.alice,          // $6
        SEED_IDS.insured.bob,            // $7
        SEED_IDS.products.auto,          // $8
        SEED_IDS.products.home,          // $9
        SEED_IDS.plans.autoPlus,         // $10
        SEED_IDS.plans.homeStandard,     // $11
        SEED_IDS.users.agent,            // $12
        SEED_IDS.users.underwriter,      // $13
        SEED_IDS.products.health,        // $14
        SEED_IDS.plans.healthEssential,  // $15
      ]
    );

    // 8. Policy Coverage Snapshots
    await tx.query(
      `INSERT INTO policy_coverages (id, policy_id, coverage_code, coverage_name, coverage_limit, deductible, sub_limits, exclusions, waiting_period_days)
      VALUES
      ('55000000-0000-4000-8000-000000000001',$1,'AUTO-PLUS','Auto Plus 100K',100000.00,500.00,'{"GLASS":3000,"TOWING":750,"RENTAL":1500}'::jsonb,'["INTENTIONAL_DAMAGE","RACING","UNLICENSED_DRIVER","WAR","COMMERCIAL_USE_UNDECLARED"]'::jsonb,0),
      ('55000000-0000-4000-8000-000000000002',$2,'HOME-STD','Home Standard 250K',250000.00,1500.00,'{"JEWELRY":5000,"ELECTRONICS":10000}'::jsonb,'["FLOOD_UNENDORSED","EARTHQUAKE_UNENDORSED","NEGLECT","INTENTIONAL_DAMAGE","WAR"]'::jsonb,14),
      ('55000000-0000-4000-8000-000000000003',$3,'AUTO-BASIC','Auto Basic 50K',50000.00,1000.00,'{"GLASS":2500,"TOWING":500}'::jsonb,'["INTENTIONAL_DAMAGE","RACING","UNLICENSED_DRIVER","WAR"]'::jsonb,0),
      ('55000000-0000-4000-8000-000000000004',$4,'HEALTH-ESS-100','Health Essential 100K',100000.00,500.00,'{"DENTAL":2000,"OPTICAL":1000}'::jsonb,'["COSMETIC_ELECTIVE","EXPERIMENTAL_PROCEDURE","PRE_EXISTING_WAITING"]'::jsonb,30)`,
      [
        SEED_IDS.policies.aliceAuto,
        SEED_IDS.policies.aliceHome,
        SEED_IDS.policies.bobExpiredAuto,
        SEED_IDS.policies.bobHealth,
      ]
    );

    // 9. Claims (settled, under review, rejected, incomplete)
    await tx.query(
      `INSERT INTO claims (
        id, claim_number, policy_id, insured_party_id, submitted_by, assigned_officer_id,
        incident_date, reported_date, loss_type, description, claimed_amount, deductible_applied, approved_amount,
        status, completeness_status, missing_documents, rule_version, advisory_risk_score, advisory_flags, incident_fingerprint
      ) VALUES
      ($1,'CLM-2026-0001',$5,$7,$8,$9,'2026-03-10','2026-03-11','COLLISION','Rear bumper collision at low speed intersection.',2800.00,500.00,2300.00,'SETTLED','COMPLETE','[]'::jsonb,'AUTO-2026.1',12.00,'[]'::jsonb,$10),
      ($2,'CLM-2026-0002',$6,$7,$8,$9,'2026-07-15','2026-07-16','STORM_DAMAGE','Heavy hail damaged roof shingles on north slope.',9500.00,1500.00,NULL,'UNDER_REVIEW','COMPLETE','[]'::jsonb,'HOME-2026.1',24.50,'["HIGH_CLAIM_VALUE_WATCH"]'::jsonb,$11),
      ($3,'CLM-2026-0003',$5,$7,$8,$9,'2026-05-01','2026-05-02','RACING','Track day fender damage.',6200.00,0.00,0.00,'REJECTED','COMPLETE','[]'::jsonb,'AUTO-2026.1',68.00,'["EXCLUDED_LOSS_TYPE"]'::jsonb,$12),
      ($4,'CLM-2026-0004',$13,$14,$15,$9,'2026-08-20','2026-08-22','HOSPITALIZATION','Outpatient emergency procedure.',4200.00,500.00,NULL,'INCOMPLETE','INCOMPLETE','["MEDICAL_BILL","DISCHARGE_SUMMARY"]'::jsonb,'HEALTH-2026.1',18.00,'["MISSING_REQUIRED_EVIDENCE"]'::jsonb,$16)`,
      [
        SEED_IDS.claims.settled,         // $1
        SEED_IDS.claims.underReview,     // $2
        SEED_IDS.claims.rejected,        // $3
        SEED_IDS.claims.incomplete,      // $4
        SEED_IDS.policies.aliceAuto,     // $5
        SEED_IDS.policies.aliceHome,     // $6
        SEED_IDS.insured.alice,          // $7
        SEED_IDS.users.policyholder1,    // $8
        SEED_IDS.users.claimsOfficer,    // $9
        hashFingerprint(SEED_IDS.policies.aliceAuto, '2026-03-10', 'COLLISION', 2800), // $10
        hashFingerprint(SEED_IDS.policies.aliceHome, '2026-07-15', 'STORM_DAMAGE', 9500), // $11
        hashFingerprint(SEED_IDS.policies.aliceAuto, '2026-05-01', 'RACING', 6200), // $12
        SEED_IDS.policies.bobHealth,     // $13
        SEED_IDS.insured.bob,            // $14
        SEED_IDS.users.policyholder2,    // $15
        hashFingerprint(SEED_IDS.policies.bobHealth, '2026-08-20', 'HOSPITALIZATION', 4200), // $16
      ]
    );

    // 10. Claim Decision + Settlement + Payment for the settled claim
    await tx.query(
      `INSERT INTO claim_decisions (id, claim_id, decision_type, outcome_status, decided_by, approved_amount, rule_version, rationale, idempotency_key)
      VALUES
      ('75000000-0000-4000-8000-000000000001',$1,'APPROVAL','APPROVED',$2,2300.00,'AUTO-2026.1','Verified police report, photos, and repair estimate within coverage limit.','seed-decision-001'),
      ('75000000-0000-4000-8000-000000000002',$3,'REJECTION','REJECTED',$2,0.00,'AUTO-2026.1','Loss type RACING is excluded under AUTO-2026.1 policy terms.','seed-decision-002')`,
      [SEED_IDS.claims.settled, SEED_IDS.users.claimsOfficer, SEED_IDS.claims.rejected]
    );

    await tx.query(
      `INSERT INTO settlements (
        id, settlement_number, claim_id, policy_id, initiated_by, approved_by, amount,
        payee_account_masked, status, provider_reference, idempotency_key, settled_at
      ) VALUES (
        '80000000-0000-4000-8000-000000000001','STL-2026-0001',$1,$2,$3,$3,2300.00,
        '****7742','PAID','PAY-SBX-SEED-001','seed-stl-001',NOW()
      )`,
      [SEED_IDS.claims.settled, SEED_IDS.policies.aliceAuto, SEED_IDS.users.financeOfficer]
    );

    await tx.query(
      `INSERT INTO payments (
        id, payment_number, policy_id, settlement_id, direction, amount, status, provider_ref, idempotency_key
      ) VALUES
      ('85000000-0000-4000-8000-000000000001','PAY-2026-0001',$1,NULL,'INBOUND_PREMIUM',1577.05,'SUCCEEDED','PREM-SBX-001','seed-pay-prem-001'),
      ('85000000-0000-4000-8000-000000000002','PAY-2026-0002',$1,'80000000-0000-4000-8000-000000000001','OUTBOUND_PAYOUT',2300.00,'SUCCEEDED','PAY-SBX-SEED-001','seed-pay-out-001')`,
      [SEED_IDS.policies.aliceAuto]
    );

    // 11. Audit log seed entry
    await tx.query(
      `INSERT INTO audit_logs (id, actor_user_id, actor_role, request_id, action, entity_type, entity_id, after_state)
      VALUES ('90000000-0000-4000-8000-000000000001',$1,'administrator','seed-init','SEED_INITIALIZED','system','insurecore','{"synthetic":true}'::jsonb)`,
      [SEED_IDS.users.admin]
    );
  });

  logger.info('Seeded InsureCore synthetic dataset successfully');
}

const isCli = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isCli) {
  seedDatabase()
    .then(() => closeDb())
    .catch((err) => {
      logger.error('Seed failed', { error: err instanceof Error ? err.message : String(err) });
      process.exit(1);
    });
}
