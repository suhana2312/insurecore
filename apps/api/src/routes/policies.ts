import crypto from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { getDb } from '../db/index.js';
import { conflict, forbidden, notFound } from '../errors.js';
import { requireAuth, requireRoles, STAFF_ROLES } from '../middleware/auth.js';
import { asyncHandler } from '../middleware/errorHandler.js';
import { recordAudit } from '../services/auditService.js';
import { rateQuote } from '../services/ratingClient.js';

export const policiesRouter = Router();

function toDateStr(val: unknown): string {
  if (val instanceof Date) return val.toISOString().slice(0, 10);
  return String(val).slice(0, 10);
}

const endorsementSchema = z.object({
  endorsementType: z.enum([
    'COVERAGE_INCREASE',
    'COVERAGE_DECREASE',
    'DEDUCTIBLE_CHANGE',
    'INSURED_INFO_UPDATE',
    'RIDER_ADD',
    'CANCELLATION',
  ]),
  effectiveDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  newCoverageLimit: z.number().positive().optional(),
  newDeductible: z.number().min(0).optional(),
  reason: z.string().min(5).max(500),
  idempotencyKey: z.string().max(120).optional(),
});

const renewalSchema = z.object({
  offeredCoverageLimit: z.number().positive().optional(),
  offeredDeductible: z.number().min(0).optional(),
  newTermDays: z.number().int().min(30).max(730).default(365),
  idempotencyKey: z.string().max(120).optional(),
});

policiesRouter.get(
  '/',
  requireAuth,
  asyncHandler(async (req, res) => {
    const db = await getDb();
    const role = req.user!.role;
    const statusFilter = typeof req.query.status === 'string' ? req.query.status : null;

    const where: string[] = [];
    const params: unknown[] = [];
    if (role === 'policyholder') {
      params.push(req.user!.id);
      where.push(`ip.user_id = $${params.length}`);
    } else if (role === 'insurance_agent') {
      params.push(req.user!.id);
      where.push(`(pol.agent_id = $${params.length} OR ip.agent_id = $${params.length})`);
    }
    if (statusFilter) {
      params.push(statusFilter);
      where.push(`pol.status = $${params.length}`);
    }

    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const result = await db.query(
      `SELECT pol.*, ip.full_name AS insured_name, pr.code AS product_code, pr.name AS product_name,
              pr.required_evidence_types, cp.name AS plan_name
       FROM policies pol
       JOIN insured_parties ip ON ip.id = pol.insured_party_id
       JOIN insurance_products pr ON pr.id = pol.product_id
       JOIN coverage_plans cp ON cp.id = pol.coverage_plan_id
       ${whereSql}
       ORDER BY pol.created_at DESC LIMIT 100`,
      params
    );
    res.json({ data: result.rows });
  })
);

policiesRouter.get(
  '/:id',
  requireAuth,
  asyncHandler(async (req, res) => {
    const db = await getDb();
    const polRes = await db.query(
      `SELECT pol.*, ip.user_id AS owner_user_id, ip.full_name AS insured_name, ip.tax_id_masked,
              pr.code AS product_code, pr.name AS product_name, pr.required_evidence_types
       FROM policies pol
       JOIN insured_parties ip ON ip.id = pol.insured_party_id
       JOIN insurance_products pr ON pr.id = pol.product_id
       WHERE pol.id = $1`,
      [req.params.id]
    );
    const policy = polRes.rows[0];
    if (!policy) throw notFound('Policy not found');

    const role = req.user!.role;
    if (role === 'policyholder' && policy.owner_user_id !== req.user!.id) {
      throw forbidden('Not authorized to view this policy');
    }
    if (role === 'insurance_agent' && policy.agent_id !== req.user!.id) {
      throw forbidden('Not authorized to view this policy');
    }

    const [coverages, endorsements, renewals] = await Promise.all([
      db.query('SELECT * FROM policy_coverages WHERE policy_id = $1', [policy.id]),
      db.query('SELECT * FROM policy_endorsements WHERE policy_id = $1 ORDER BY sequence_no DESC', [policy.id]),
      db.query('SELECT * FROM policy_renewals WHERE source_policy_id = $1 ORDER BY created_at DESC', [policy.id]),
    ]);

    res.json({
      data: {
        ...policy,
        coverages: coverages.rows,
        endorsements: endorsements.rows,
        renewals: renewals.rows,
      },
    });
  })
);

policiesRouter.post(
  '/:id/endorsements',
  requireAuth,
  requireRoles('policyholder', 'insurance_agent', 'underwriter', 'administrator'),
  asyncHandler(async (req, res) => {
    const input = endorsementSchema.parse(req.body);
    const db = await getDb();

    const created = await db.withTransaction(async (tx) => {
      const polRes = await tx.query(
        `SELECT pol.*, ip.user_id AS owner_user_id, pr.code AS product_code, cp.rate_multiplier, ip.risk_tier
         FROM policies pol
         JOIN insured_parties ip ON ip.id = pol.insured_party_id
         JOIN insurance_products pr ON pr.id = pol.product_id
         JOIN coverage_plans cp ON cp.id = pol.coverage_plan_id
         WHERE pol.id = $1 FOR UPDATE OF pol`,
        [req.params.id]
      );
      const policy = polRes.rows[0];
      if (!policy) throw notFound('Policy not found');
      if (req.user!.role === 'policyholder' && policy.owner_user_id !== req.user!.id) {
        throw forbidden('Cannot request endorsement on another user policy');
      }
      if (policy.status !== 'ACTIVE') {
        throw conflict('Only ACTIVE policies can be endorsed');
      }

      const seqRes = await tx.query<{ max_seq: string }>(
        'SELECT COALESCE(MAX(sequence_no), 0)::text AS max_seq FROM policy_endorsements WHERE policy_id = $1',
        [policy.id]
      );
      const nextSeq = Number(seqRes.rows[0].max_seq) + 1;

      const targetLimit = input.newCoverageLimit ?? Number(policy.coverage_limit);
      const targetDeductible = input.newDeductible ?? Number(policy.deductible);

      const rerated = await rateQuote(
        {
          product_code: String(policy.product_code),
          rule_version: String(policy.rule_version),
          coverage_limit: targetLimit.toFixed(2),
          deductible: targetDeductible.toFixed(2),
          plan_multiplier: String(policy.rate_multiplier),
          risk_tier: (String(policy.risk_tier) as 'LOW' | 'STANDARD' | 'ELEVATED' | 'HIGH') || 'STANDARD',
          insured_age: 35,
          prior_claims_count: 0,
          effective_date: toDateStr(policy.effective_date),
          expiry_date: toDateStr(policy.expiry_date),
        },
        req.requestId
      );

      const delta = (Number(rerated.annual_premium) - Number(policy.annual_premium)).toFixed(2);
      const endorsementId = crypto.randomUUID();
      const endorsementNumber = `END-${new Date().getUTCFullYear()}-${crypto.randomInt(10000, 99999)}`;

      const ins = await tx.query(
        `INSERT INTO policy_endorsements (
          id, policy_id, endorsement_number, sequence_no, endorsement_type, effective_date,
          changes_json, premium_delta, reason, status, requested_by, idempotency_key
        ) VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9,'PENDING',$10,$11) RETURNING *`,
        [
          endorsementId,
          policy.id,
          endorsementNumber,
          nextSeq,
          input.endorsementType,
          input.effectiveDate,
          JSON.stringify({
            previousCoverageLimit: Number(policy.coverage_limit),
            newCoverageLimit: targetLimit,
            previousDeductible: Number(policy.deductible),
            newDeductible: targetDeductible,
            newAnnualPremium: Number(rerated.annual_premium),
          }),
          delta,
          input.reason,
          req.user!.id,
          input.idempotencyKey ?? null,
        ]
      );

      await recordAudit(tx, {
        actorUserId: req.user!.id,
        actorRole: req.user!.role,
        requestId: req.requestId,
        action: 'ENDORSEMENT_REQUESTED',
        entityType: 'policy_endorsement',
        entityId: endorsementId,
        afterState: { endorsementNumber, policyId: policy.id, delta },
      });

      return ins.rows[0];
    });

    res.status(201).json({ data: created });
  })
);

policiesRouter.post(
  '/:id/endorsements/:endorsementId/apply',
  requireAuth,
  requireRoles('underwriter', 'administrator'),
  asyncHandler(async (req, res) => {
    const db = await getDb();
    const applied = await db.withTransaction(async (tx) => {
      const endRes = await tx.query(
        'SELECT * FROM policy_endorsements WHERE id = $1 AND policy_id = $2 FOR UPDATE',
        [req.params.endorsementId, req.params.id]
      );
      const end = endRes.rows[0];
      if (!end) throw notFound('Endorsement not found');
      if (end.status === 'APPLIED') throw conflict('Endorsement already applied');

      const changes = end.changes_json as Record<string, number>;
      if (end.endorsement_type === 'CANCELLATION') {
        await tx.query(`UPDATE policies SET status = 'CANCELLED', version = version + 1 WHERE id = $1`, [req.params.id]);
      } else {
        await tx.query(
          `UPDATE policies
           SET coverage_limit = $1, deductible = $2, annual_premium = $3, version = version + 1
           WHERE id = $4`,
          [changes.newCoverageLimit, changes.newDeductible, changes.newAnnualPremium, req.params.id]
        );
        await tx.query(
          `UPDATE policy_coverages SET coverage_limit = $1, deductible = $2 WHERE policy_id = $3`,
          [changes.newCoverageLimit, changes.newDeductible, req.params.id]
        );
      }

      const upd = await tx.query(
        `UPDATE policy_endorsements SET status = 'APPLIED', reviewed_by = $1, reviewed_at = NOW()
         WHERE id = $2 RETURNING *`,
        [req.user!.id, end.id]
      );

      await recordAudit(tx, {
        actorUserId: req.user!.id,
        actorRole: req.user!.role,
        requestId: req.requestId,
        action: 'ENDORSEMENT_APPLIED',
        entityType: 'policy_endorsement',
        entityId: String(end.id),
        afterState: { policyId: req.params.id, endorsementType: end.endorsement_type, changes },
      });

      return upd.rows[0];
    });

    res.json({ data: applied });
  })
);

policiesRouter.post(
  '/:id/renewals',
  requireAuth,
  requireRoles('insurance_agent', 'underwriter', 'administrator'),
  asyncHandler(async (req, res) => {
    const input = renewalSchema.parse(req.body);
    const db = await getDb();

    const renewal = await db.withTransaction(async (tx) => {
      const polRes = await tx.query(
        `SELECT pol.*, pr.code AS product_code, cp.rate_multiplier, ip.risk_tier
         FROM policies pol
         JOIN insurance_products pr ON pr.id = pol.product_id
         JOIN coverage_plans cp ON cp.id = pol.coverage_plan_id
         JOIN insured_parties ip ON ip.id = pol.insured_party_id
         WHERE pol.id = $1 FOR UPDATE OF pol`,
        [req.params.id]
      );
      const policy = polRes.rows[0];
      if (!policy) throw notFound('Policy not found');

      const oldExpiry = new Date(toDateStr(policy.expiry_date) + 'T00:00:00Z');
      const newEff = new Date(oldExpiry.getTime() + 86400000).toISOString().slice(0, 10);
      const newExp = new Date(oldExpiry.getTime() + (input.newTermDays + 1) * 86400000).toISOString().slice(0, 10);
      const covLimit = input.offeredCoverageLimit ?? Number(policy.coverage_limit);
      const ded = input.offeredDeductible ?? Number(policy.deductible);

      const rated = await rateQuote(
        {
          product_code: String(policy.product_code),
          coverage_limit: covLimit.toFixed(2),
          deductible: ded.toFixed(2),
          plan_multiplier: String(policy.rate_multiplier),
          risk_tier: (String(policy.risk_tier) as 'LOW' | 'STANDARD' | 'ELEVATED' | 'HIGH') || 'STANDARD',
          insured_age: 35,
          prior_claims_count: 0,
          effective_date: newEff,
          expiry_date: newExp,
        },
        req.requestId
      );

      const renewalId = crypto.randomUUID();
      const renewalNumber = `RNW-${new Date().getUTCFullYear()}-${crypto.randomInt(10000, 99999)}`;
      const ins = await tx.query(
        `INSERT INTO policy_renewals (
          id, source_policy_id, renewal_number, new_effective_date, new_expiry_date,
          rule_version, offered_premium, offered_coverage_limit, offered_deductible,
          status, created_by, idempotency_key
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'OFFERED',$10,$11) RETURNING *`,
        [
          renewalId,
          policy.id,
          renewalNumber,
          newEff,
          newExp,
          rated.rule_version,
          rated.annual_premium,
          covLimit.toFixed(2),
          ded.toFixed(2),
          req.user!.id,
          input.idempotencyKey ?? null,
        ]
      );

      await recordAudit(tx, {
        actorUserId: req.user!.id,
        actorRole: req.user!.role,
        requestId: req.requestId,
        action: 'RENEWAL_OFFERED',
        entityType: 'policy_renewal',
        entityId: renewalId,
        afterState: { renewalNumber, sourcePolicyId: policy.id, ruleVersion: rated.rule_version, offeredPremium: rated.annual_premium },
      });
      return ins.rows[0];
    });

    res.status(201).json({ data: renewal });
  })
);

policiesRouter.post(
  '/:id/renewals/:renewalId/accept',
  requireAuth,
  requireRoles('policyholder', 'insurance_agent', 'underwriter', 'administrator'),
  asyncHandler(async (req, res) => {
    const db = await getDb();
    const out = await db.withTransaction(async (tx) => {
      const rRes = await tx.query(
        'SELECT * FROM policy_renewals WHERE id = $1 AND source_policy_id = $2 FOR UPDATE',
        [req.params.renewalId, req.params.id]
      );
      const renewal = rRes.rows[0];
      if (!renewal) throw notFound('Renewal offer not found');
      if (renewal.status !== 'OFFERED') throw conflict(`Renewal is already ${renewal.status}`);

      const polRes = await tx.query(
        `SELECT pol.*, ip.user_id AS owner_user_id FROM policies pol
         JOIN insured_parties ip ON ip.id = pol.insured_party_id
         WHERE pol.id = $1 FOR UPDATE OF pol`,
        [req.params.id]
      );
      const source = polRes.rows[0];
      if (!source) throw notFound('Source policy not found');
      if (req.user!.role === 'policyholder' && source.owner_user_id !== req.user!.id) {
        throw forbidden('Cannot accept renewal for another policyholder');
      }

      const newPolicyId = crypto.randomUUID();
      const newPolicyNumber = `POL-${new Date().getUTCFullYear()}-${crypto.randomInt(10000, 99999)}`;
      const newPol = await tx.query(
        `INSERT INTO policies (
          id, policy_number, insured_party_id, product_id, coverage_plan_id, agent_id, underwriter_id,
          status, effective_date, expiry_date, rule_version, coverage_limit, deductible, coinsurance_pct,
          annual_premium, payment_status
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,'ACTIVE',$8,$9,$10,$11,$12,$13,$14,'PAID') RETURNING *`,
        [
          newPolicyId,
          newPolicyNumber,
          source.insured_party_id,
          source.product_id,
          source.coverage_plan_id,
          source.agent_id,
          STAFF_ROLES.includes(req.user!.role) ? req.user!.id : source.underwriter_id,
          renewal.new_effective_date,
          renewal.new_expiry_date,
          renewal.rule_version,
          renewal.offered_coverage_limit,
          renewal.offered_deductible,
          source.coinsurance_pct,
          renewal.offered_premium,
        ]
      );

      await tx.query(`UPDATE policies SET status = 'RENEWED', version = version + 1 WHERE id = $1`, [source.id]);
      await tx.query(
        `UPDATE policy_renewals SET status = 'ACCEPTED', renewed_policy_id = $1, accepted_at = NOW() WHERE id = $2`,
        [newPolicyId, renewal.id]
      );

      await recordAudit(tx, {
        actorUserId: req.user!.id,
        actorRole: req.user!.role,
        requestId: req.requestId,
        action: 'RENEWAL_ACCEPTED',
        entityType: 'policy',
        entityId: newPolicyId,
        afterState: { sourcePolicyId: source.id, newPolicyNumber, ruleVersion: renewal.rule_version },
      });

      return newPol.rows[0];
    });

    res.status(201).json({ data: out });
  })
);
