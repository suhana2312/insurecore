import { beforeAll, afterAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { config } from '../src/config.js';
import { createDbClient, setDbForTests, type DbClient } from '../src/db/index.js';
import { runMigrations } from '../src/db/migrate.js';
import { DEMO_PASSWORD, SEED_IDS, seedDatabase } from '../src/db/seed.js';
import { signWebhookPayload } from '../src/services/integrations.js';
import { processNextJobs } from '../src/worker.js';

let db: DbClient;
let app: ReturnType<typeof createApp>;

async function loginAs(email: string) {
  const res = await request(app).post('/api/v1/auth/login').send({ email, password: DEMO_PASSWORD });
  expect(res.status).toBe(200);
  return {
    accessToken: res.body.accessToken as string,
    refreshToken: res.body.refreshToken as string,
    user: res.body.user,
  };
}

describe('InsureCore Full Integration, Security, Concurrency & Incident Tests', () => {
  beforeAll(async () => {
    config.nodeEnv = 'test';
    config.allowLocalRatingFallback = true;
    db = await createDbClient('pglite://memory');
    setDbForTests(db);
    await runMigrations(db);
    await seedDatabase(db);
    app = createApp();
  });

  afterAll(async () => {
    await db.close();
    setDbForTests(null);
  });

  it('exposes healthy operational endpoints with request IDs', async () => {
    const h = await request(app).get('/health');
    expect(h.status).toBe(200);
    expect(h.headers['x-request-id']).toBeTruthy();

    const r = await request(app).get('/ready');
    expect(r.status).toBe(200);
    expect(r.body.database).toBe('pglite');

    const m = await request(app).get('/metrics');
    expect(m.status).toBe(200);
    expect(m.text).toContain('insurecore_api_requests_total');
  });

  it('Assessment 04: enforces refresh token rotation and revokes family on reuse', async () => {
    const session = await loginAs('alice@insurecore.test');
    const rotated = await request(app).post('/api/v1/auth/refresh').send({ refreshToken: session.refreshToken });
    expect(rotated.status).toBe(200);
    expect(rotated.body.refreshToken).not.toBe(session.refreshToken);

    // Replay old token -> family revoked
    const reuse = await request(app).post('/api/v1/auth/refresh').send({ refreshToken: session.refreshToken });
    expect(reuse.status).toBe(401);
    expect(reuse.body.error.code).toBe('TOKEN_REVOKED');

    // Newly issued token from same family should also now be revoked
    const afterRevoke = await request(app).post('/api/v1/auth/refresh').send({ refreshToken: rotated.body.refreshToken });
    expect(afterRevoke.status).toBe(401);
  });

  it('Assessment 03: PostgreSQL triggers enforce immutable audit_logs and claim_decisions', async () => {
    await expect(
      db.query(`UPDATE audit_logs SET action = 'TAMPERED'`)
    ).rejects.toThrow(/immutable/i);

    await expect(
      db.query(`DELETE FROM claim_decisions`)
    ).rejects.toThrow(/immutable/i);
  });

  it('Assessment 04: enforces RBAC, record-level isolation, and masks sensitive fields', async () => {
    const alice = await loginAs('alice@insurecore.test');
    const bob = await loginAs('bob@insurecore.test');

    // Bob cannot view Alice's policy or claim
    const bobPolicy = await request(app)
      .get(`/api/v1/policies/${SEED_IDS.policies.aliceAuto}`)
      .set('Authorization', `Bearer ${bob.accessToken}`);
    expect(bobPolicy.status).toBe(403);

    const bobClaim = await request(app)
      .get(`/api/v1/claims/${SEED_IDS.claims.settled}`)
      .set('Authorization', `Bearer ${bob.accessToken}`);
    expect(bobClaim.status).toBe(403);

    // Policyholder cannot approve claim or trigger settlement
    const aliceApprove = await request(app)
      .post(`/api/v1/claims/${SEED_IDS.claims.underReview}/decision`)
      .set('Authorization', `Bearer ${alice.accessToken}`)
      .send({ decisionType: 'APPROVAL', rationale: 'Attempt self approve' });
    expect(aliceApprove.status).toBe(403);

    // Encrypted tax ID is never leaked
    const parties = await request(app)
      .get('/api/v1/insured-parties')
      .set('Authorization', `Bearer ${alice.accessToken}`);
    expect(parties.status).toBe(200);
    expect(parties.body.data[0].tax_id_encrypted).toBeUndefined();
    expect(parties.body.data[0].bank_routing_masked).toBe('****REDACTED');
  });

  it('Assessment 02: quote -> underwriter approval -> policy issuance -> endorsement -> renewal', async () => {
    const agent = await loginAs('agent@insurecore.test');
    const uw = await loginAs('underwriter@insurecore.test');

    const quoteRes = await request(app)
      .post('/api/v1/quotes')
      .set('Authorization', `Bearer ${agent.accessToken}`)
      .send({
        insuredPartyId: SEED_IDS.insured.alice,
        productId: SEED_IDS.products.auto,
        coveragePlanId: SEED_IDS.plans.autoPlus,
        effectiveDate: '2026-12-28',
        expiryDate: '2027-12-28',
        coverageLimit: 120000,
        deductible: 500,
        insuredAge: 36,
        priorClaimsCount: 0,
        submitForUnderwriting: true,
      });
    expect(quoteRes.status).toBe(201);
    const quoteId = quoteRes.body.data.id as string;
    expect(quoteRes.body.data.status).toBe('PENDING_UNDERWRITING');

    const approveQuote = await request(app)
      .post(`/api/v1/quotes/${quoteId}/decision`)
      .set('Authorization', `Bearer ${uw.accessToken}`)
      .send({ decision: 'APPROVED', notes: 'Approved clean risk profile.' });
    expect(approveQuote.status).toBe(200);

    const issueRes = await request(app)
      .post(`/api/v1/quotes/${quoteId}/convert-to-policy`)
      .set('Authorization', `Bearer ${agent.accessToken}`);
    expect(issueRes.status).toBe(201);
    const policyId = issueRes.body.data.id as string;

    // Duplicate conversion rejected
    const dupIssue = await request(app)
      .post(`/api/v1/quotes/${quoteId}/convert-to-policy`)
      .set('Authorization', `Bearer ${agent.accessToken}`);
    expect(dupIssue.status).toBe(409);

    // Endorsement request + apply
    const endRes = await request(app)
      .post(`/api/v1/policies/${policyId}/endorsements`)
      .set('Authorization', `Bearer ${agent.accessToken}`)
      .send({
        endorsementType: 'COVERAGE_INCREASE',
        effectiveDate: '2027-02-01',
        newCoverageLimit: 150000,
        reason: 'Purchased newer vehicle trim package.',
      });
    expect(endRes.status).toBe(201);

    const applyEnd = await request(app)
      .post(`/api/v1/policies/${policyId}/endorsements/${endRes.body.data.id}/apply`)
      .set('Authorization', `Bearer ${uw.accessToken}`);
    expect(applyEnd.status).toBe(200);
    expect(applyEnd.body.data.status).toBe('APPLIED');

    // Renewal offer + accept
    const renOffer = await request(app)
      .post(`/api/v1/policies/${policyId}/renewals`)
      .set('Authorization', `Bearer ${agent.accessToken}`)
      .send({ newTermDays: 365 });
    expect(renOffer.status).toBe(201);

    const renAccept = await request(app)
      .post(`/api/v1/policies/${policyId}/renewals/${renOffer.body.data.id}/accept`)
      .set('Authorization', `Bearer ${agent.accessToken}`);
    expect(renAccept.status).toBe(201);
    expect(renAccept.body.data.status).toBe('ACTIVE');
  });

  it('Assessment 12: rejects claims on expired policies and duplicate active claim fingerprints', async () => {
    const bob = await loginAs('bob@insurecore.test');
    const alice = await loginAs('alice@insurecore.test');

    // Expired policy claim rejected
    const expired = await request(app)
      .post('/api/v1/claims')
      .set('Authorization', `Bearer ${bob.accessToken}`)
      .send({
        policyId: SEED_IDS.policies.bobExpiredAuto,
        incidentDate: '2026-02-01',
        lossType: 'COLLISION',
        description: 'Collision after policy expiry date.',
        claimedAmount: 3000,
      });
    expect(expired.status).toBe(409);
    expect(expired.body.error.code).toBe('POLICY_INACTIVE_ON_INCIDENT_DATE');

    // Duplicate active claim fingerprint rejected
    const dup = await request(app)
      .post('/api/v1/claims')
      .set('Authorization', `Bearer ${alice.accessToken}`)
      .send({
        policyId: SEED_IDS.policies.aliceHome,
        incidentDate: '2026-07-15',
        lossType: 'STORM_DAMAGE',
        description: 'Duplicate storm claim submission test.',
        claimedAmount: 9500,
      });
    expect(dup.status).toBe(409);
    expect(dup.body.error.code).toBe('DUPLICATE_CLAIM');
  });

  it('Assessment 12 & 15: blocks incomplete evidence approval, protects restricted documents, and runs worker scan', async () => {
    const claimsOfficer = await loginAs('claims@insurecore.test');
    const agent = await loginAs('agent@insurecore.test');
    const bob = await loginAs('bob@insurecore.test');

    // Missing evidence blocks approval
    const blocked = await request(app)
      .post(`/api/v1/claims/${SEED_IDS.claims.incomplete}/decision`)
      .set('Authorization', `Bearer ${claimsOfficer.accessToken}`)
      .send({ decisionType: 'APPROVAL', approvedAmount: 1000, rationale: 'Should fail due to missing docs.' });
    expect(blocked.status).toBe(409);
    expect(blocked.body.error.code).toBe('INCOMPLETE_EVIDENCE');

    // Upload RESTRICTED_MEDICAL evidence
    const up = await request(app)
      .post(`/api/v1/claims/${SEED_IDS.claims.incomplete}/documents`)
      .set('Authorization', `Bearer ${bob.accessToken}`)
      .field('documentType', 'MEDICAL_BILL')
      .field('classification', 'RESTRICTED_MEDICAL')
      .attach('file', Buffer.from('Synthetic medical invoice #001'), {
        filename: 'medical-bill.txt',
        contentType: 'text/plain',
      });
    expect(up.status).toBe(201);
    const docId = up.body.data.id as string;

    // Agent denied access to RESTRICTED_MEDICAL document
    const agentDenied = await request(app)
      .get(`/api/v1/claims/${SEED_IDS.claims.incomplete}/documents/${docId}/signed-url`)
      .set('Authorization', `Bearer ${agent.accessToken}`);
    expect(agentDenied.status).toBe(403);

    // Claims officer allowed & signed download works
    const signedRes = await request(app)
      .get(`/api/v1/claims/${SEED_IDS.claims.incomplete}/documents/${docId}/signed-url`)
      .set('Authorization', `Bearer ${claimsOfficer.accessToken}`);
    expect(signedRes.status).toBe(200);
    const dl = await request(app).get(signedRes.body.url);
    expect(dl.status).toBe(200);

    // Tampered token rejected
    const tampered = await request(app).get(`${signedRes.body.url}tamper`);
    expect(tampered.status).toBe(403);

    // Run document scan worker
    const processed = await processNextJobs(db, 10);
    expect(processed).toBeGreaterThan(0);
    const docCheck = await db.query<{ scan_status: string }>('SELECT scan_status FROM claim_documents WHERE id = $1', [docId]);
    expect(docCheck.rows[0].scan_status).toBe('CLEAN');
  });

  it('Capstone Invariant: concurrent approvals & settlements succeed AT MOST ONCE', async () => {
    const claimsOfficer = await loginAs('claims@insurecore.test');
    const finance = await loginAs('finance@insurecore.test');

    // Run deterministic eligibility assessment first
    const assess = await request(app)
      .post(`/api/v1/claims/${SEED_IDS.claims.underReview}/assess`)
      .set('Authorization', `Bearer ${claimsOfficer.accessToken}`)
      .send({ findingsSummary: 'Verified hail storm roof claim.' });
    expect(assess.status).toBe(201);

    // Fire 2 concurrent approvals with DIFFERENT idempotency keys
    const [appA, appB] = await Promise.all([
      request(app)
        .post(`/api/v1/claims/${SEED_IDS.claims.underReview}/decision`)
        .set('Authorization', `Bearer ${claimsOfficer.accessToken}`)
        .send({ decisionType: 'APPROVAL', approvedAmount: 7500, rationale: 'Concurrent test A', idempotencyKey: 'race-app-a' }),
      request(app)
        .post(`/api/v1/claims/${SEED_IDS.claims.underReview}/decision`)
        .set('Authorization', `Bearer ${claimsOfficer.accessToken}`)
        .send({ decisionType: 'APPROVAL', approvedAmount: 7500, rationale: 'Concurrent test B', idempotencyKey: 'race-app-b' }),
    ]);
    const approvalStatuses = [appA.status, appB.status].sort();
    expect(approvalStatuses).toEqual([201, 409]);

    // Fire 2 concurrent settlements with DIFFERENT idempotency keys
    const [stlA, stlB] = await Promise.all([
      request(app)
        .post('/api/v1/settlements')
        .set('Authorization', `Bearer ${finance.accessToken}`)
        .send({ claimId: SEED_IDS.claims.underReview, idempotencyKey: 'race-stl-a' }),
      request(app)
        .post('/api/v1/settlements')
        .set('Authorization', `Bearer ${finance.accessToken}`)
        .send({ claimId: SEED_IDS.claims.underReview, idempotencyKey: 'race-stl-b' }),
    ]);
    const settlementStatuses = [stlA.status, stlB.status].sort();
    expect(settlementStatuses).toEqual([201, 409]);

    // Idempotent replay with winning key returns 200 without creating second payout
    const winningKey = stlA.status === 201 ? 'race-stl-a' : 'race-stl-b';
    const replay = await request(app)
      .post('/api/v1/settlements')
      .set('Authorization', `Bearer ${finance.accessToken}`)
      .send({ claimId: SEED_IDS.claims.underReview, idempotencyKey: winningKey });
    expect(replay.status).toBe(200);
    expect(replay.body.idempotentReplay).toBe(true);

    const countRes = await db.query<{ count: string }>(
      'SELECT COUNT(*)::text AS count FROM settlements WHERE claim_id = $1',
      [SEED_IDS.claims.underReview]
    );
    expect(Number(countRes.rows[0].count)).toBe(1);
  });

  it('Assessment 08: verifies webhook HMAC signatures, replay guard, and idempotency', async () => {
    const payloadObj = {
      eventId: 'evt-pay-001',
      eventType: 'payment.succeeded',
      providerRef: 'PREM-SBX-001',
      amount: 1577.05,
      currency: 'USD',
    };
    const raw = JSON.stringify(payloadObj);
    const nowTs = String(Math.floor(Date.now() / 1000));
    const validSig = signWebhookPayload(raw, nowTs, config.paymentWebhookSecret);

    // Invalid signature rejected
    const bad = await request(app)
      .post('/api/v1/webhooks/payments')
      .set('Content-Type', 'application/json')
      .set('x-insurecore-timestamp', nowTs)
      .set('x-insurecore-signature', 'sha256=deadbeef')
      .send(raw);
    expect(bad.status).toBe(401);

    // Stale timestamp rejected
    const staleTs = String(Math.floor(Date.now() / 1000) - 9999);
    const stale = await request(app)
      .post('/api/v1/webhooks/payments')
      .set('Content-Type', 'application/json')
      .set('x-insurecore-timestamp', staleTs)
      .set('x-insurecore-signature', `sha256=${signWebhookPayload(raw, staleTs, config.paymentWebhookSecret)}`)
      .send(raw);
    expect(stale.status).toBe(401);

    // Valid webhook processed
    const ok = await request(app)
      .post('/api/v1/webhooks/payments')
      .set('Content-Type', 'application/json')
      .set('x-insurecore-timestamp', nowTs)
      .set('x-insurecore-signature', `sha256=${validSig}`)
      .send(raw);
    expect(ok.status).toBe(202);
    expect(ok.body.duplicate).toBe(false);

    // Duplicate eventId deduplicated safely
    const dup = await request(app)
      .post('/api/v1/webhooks/payments')
      .set('Content-Type', 'application/json')
      .set('x-insurecore-timestamp', nowTs)
      .set('x-insurecore-signature', `sha256=${validSig}`)
      .send(raw);
    expect(dup.status).toBe(200);
    expect(dup.body.duplicate).toBe(true);
  });

  it('Assessment 15: recovers a FAILED claim workflow cleanly with audit trace', async () => {
    const admin = await loginAs('admin@insurecore.test');
    const failedId = '70000000-0000-4000-8000-000000000099';
    await db.query(
      `INSERT INTO claims (
        id, claim_number, policy_id, insured_party_id, submitted_by,
        incident_date, reported_date, loss_type, description, claimed_amount,
        status, completeness_status, rule_version, incident_fingerprint, failure_reason
      ) VALUES ($1,'CLM-FAIL-001',$2,$3,$4,'2026-09-01','2026-09-02','THEFT','Simulated failed workflow claim.',2000.00,'FAILED','COMPLETE','AUTO-2026.1','fp-fail-001','Timeout reaching downstream rating engine')`,
      [failedId, SEED_IDS.policies.aliceAuto, SEED_IDS.insured.alice, SEED_IDS.users.policyholder1]
    );

    const rec = await request(app)
      .post(`/api/v1/claims/${failedId}/recover`)
      .set('Authorization', `Bearer ${admin.accessToken}`);
    expect(rec.status).toBe(200);
    expect(rec.body.data.status).toBe('UNDER_REVIEW');
    expect(rec.body.data.failure_reason).toBeNull();
  });
});
