import crypto from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { getDb } from '../db/index.js';
import { badRequest, conflict, forbidden, notFound } from '../errors.js';
import { requireAuth, requireRoles, STAFF_ROLES } from '../middleware/auth.js';
import { asyncHandler } from '../middleware/errorHandler.js';
import { recordAudit } from '../services/auditService.js';
import { enqueueNotification } from '../services/integrations.js';
import { rateQuote } from '../services/ratingClient.js';

export const quotesRouter = Router();

const createQuoteSchema = z.object({
  insuredPartyId: z.string().uuid().optional(),
  productId: z.string().uuid(),
  coveragePlanId: z.string().uuid(),
  effectiveDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  expiryDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  coverageLimit: z.number().positive(),
  deductible: z.number().min(0),
  insuredAge: z.number().int().min(18).max(100).default(35),
  priorClaimsCount: z.number().int().min(0).max(20).default(0),
  ruleVersion: z.string().max(40).optional(),
  submitForUnderwriting: z.boolean().default(false),
});

const decisionSchema = z.object({
  decision: z.enum(['APPROVED', 'REJECTED']),
  notes: z.string().min(3).max(1000),
});

quotesRouter.get(
  '/',
  requireAuth,
  asyncHandler(async (req, res) => {
    const db = await getDb();
    const role = req.user!.role;
    const statusFilter = typeof req.query.status === 'string' ? req.query.status : null;
    const page = Math.max(1, Number(req.query.page ?? 1));
    const limit = Math.min(100, Math.max(1, Number(req.query.limit ?? 20)));
    const offset = (page - 1) * limit;

    const where: string[] = [];
    const params: unknown[] = [];

    if (role === 'policyholder') {
      params.push(req.user!.id);
      where.push(`ip.user_id = $${params.length}`);
    } else if (role === 'insurance_agent') {
      params.push(req.user!.id);
      where.push(`(q.created_by_user_id = $${params.length} OR ip.agent_id = $${params.length})`);
    }
    if (statusFilter) {
      params.push(statusFilter);
      where.push(`q.status = $${params.length}`);
    }

    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const data = await db.query(
      `SELECT q.*, ip.full_name AS insured_name, p.code AS product_code, p.name AS product_name,
              cp.name AS plan_name
       FROM quotes q
       JOIN insured_parties ip ON ip.id = q.insured_party_id
       JOIN insurance_products p ON p.id = q.product_id
       JOIN coverage_plans cp ON cp.id = q.coverage_plan_id
       ${whereSql}
       ORDER BY q.created_at DESC
       LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, limit, offset]
    );

    res.json({ data: data.rows, pagination: { page, limit } });
  })
);

quotesRouter.post(
  '/',
  requireAuth,
  requireRoles('policyholder', 'insurance_agent', 'underwriter', 'administrator'),
  asyncHandler(async (req, res) => {
    const input = createQuoteSchema.parse(req.body);
    if (input.expiryDate <= input.effectiveDate) {
      throw badRequest('expiryDate must be after effectiveDate');
    }

    const db = await getDb();
    let partyRes;
    if (input.insuredPartyId) {
      partyRes = await db.query('SELECT * FROM insured_parties WHERE id = $1', [input.insuredPartyId]);
    } else {
      partyRes = await db.query('SELECT * FROM insured_parties WHERE user_id = $1', [req.user!.id]);
    }
    const party = partyRes.rows[0];
    if (!party) throw notFound('Insured party not found');

    if (req.user!.role === 'policyholder' && party.user_id !== req.user!.id) {
      throw forbidden('Policyholders may only request quotes for themselves');
    }

    const prodRes = await db.query('SELECT * FROM insurance_products WHERE id = $1 AND is_active = TRUE', [input.productId]);
    const product = prodRes.rows[0];
    if (!product) throw notFound('Insurance product not found');

    const planRes = await db.query(
      'SELECT * FROM coverage_plans WHERE id = $1 AND product_id = $2 AND is_active = TRUE',
      [input.coveragePlanId, input.productId]
    );
    const plan = planRes.rows[0];
    if (!plan) throw notFound('Coverage plan not found for selected product');

    if (
      input.coverageLimit < Number(product.min_coverage_limit) ||
      input.coverageLimit > Number(product.max_coverage_limit)
    ) {
      throw badRequest(
        `Coverage limit must be between ${product.min_coverage_limit} and ${product.max_coverage_limit}`
      );
    }

    const rated = await rateQuote(
      {
        product_code: String(product.code),
        rule_version: input.ruleVersion,
        coverage_limit: input.coverageLimit.toFixed(2),
        deductible: input.deductible.toFixed(2),
        plan_multiplier: String(plan.rate_multiplier),
        risk_tier: (String(party.risk_tier) as 'LOW' | 'STANDARD' | 'ELEVATED' | 'HIGH') || 'STANDARD',
        insured_age: input.insuredAge,
        prior_claims_count: input.priorClaimsCount,
        effective_date: input.effectiveDate,
        expiry_date: input.expiryDate,
      },
      req.requestId
    );

    const quoteId = crypto.randomUUID();
    const quoteNumber = `QTE-${new Date().getUTCFullYear()}-${crypto.randomInt(10000, 99999)}`;
    const needsUnderwriting =
      input.submitForUnderwriting ||
      party.risk_tier === 'HIGH' ||
      input.coverageLimit >= Number(product.max_coverage_limit) * 0.75;
    const initialStatus = needsUnderwriting ? 'PENDING_UNDERWRITING' : 'APPROVED';
    const validUntil = new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10);

    await db.withTransaction(async (tx) => {
      await tx.query(
        `INSERT INTO quotes (
          id, quote_number, insured_party_id, product_id, coverage_plan_id, created_by_user_id,
          status, requested_effective_date, requested_expiry_date, coverage_limit, deductible,
          risk_inputs, rule_version, annual_premium, monthly_premium, tax_amount, total_premium,
          rating_breakdown, valid_until
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13,$14,$15,$16,$17,$18::jsonb,$19)`,
        [
          quoteId,
          quoteNumber,
          party.id,
          product.id,
          plan.id,
          req.user!.id,
          initialStatus,
          input.effectiveDate,
          input.expiryDate,
          input.coverageLimit.toFixed(2),
          input.deductible.toFixed(2),
          JSON.stringify({
            risk_tier: party.risk_tier,
            insured_age: input.insuredAge,
            prior_claims_count: input.priorClaimsCount,
          }),
          rated.rule_version,
          rated.annual_premium,
          rated.monthly_premium,
          rated.tax_amount,
          rated.total_premium,
          JSON.stringify({ ...rated.breakdown, rating_source: rated.source }),
          validUntil,
        ]
      );

      await recordAudit(tx, {
        actorUserId: req.user!.id,
        actorRole: req.user!.role,
        requestId: req.requestId,
        action: 'QUOTE_CREATED',
        entityType: 'quote',
        entityId: quoteId,
        afterState: { quoteNumber, status: initialStatus, ruleVersion: rated.rule_version, totalPremium: rated.total_premium, ratingSource: rated.source },
      });
    });

    const created = await db.query('SELECT * FROM quotes WHERE id = $1', [quoteId]);
    res.status(201).json({ data: created.rows[0], ratingSource: rated.source });
  })
);

quotesRouter.post(
  '/:id/decision',
  requireAuth,
  requireRoles('underwriter', 'administrator'),
  asyncHandler(async (req, res) => {
    const input = decisionSchema.parse(req.body);
    const db = await getDb();

    const updated = await db.withTransaction(async (tx) => {
      const qRes = await tx.query('SELECT * FROM quotes WHERE id = $1 FOR UPDATE', [req.params.id]);
      const quote = qRes.rows[0];
      if (!quote) throw notFound('Quote not found');
      if (quote.status === 'CONVERTED') {
        throw conflict('Converted quotes cannot be re-decided');
      }
      const nextRes = await tx.query(
        `UPDATE quotes SET status = $1, assigned_underwriter_id = $2, underwriting_notes = $3, version = version + 1
         WHERE id = $4 RETURNING *`,
        [input.decision, req.user!.id, input.notes, quote.id]
      );
      await recordAudit(tx, {
        actorUserId: req.user!.id,
        actorRole: req.user!.role,
        requestId: req.requestId,
        action: `QUOTE_${input.decision}`,
        entityType: 'quote',
        entityId: String(quote.id),
        beforeState: { status: quote.status },
        afterState: { status: input.decision, notes: input.notes },
      });
      return nextRes.rows[0];
    });

    res.json({ data: updated });
  })
);

quotesRouter.post(
  '/:id/convert-to-policy',
  requireAuth,
  requireRoles('policyholder', 'insurance_agent', 'underwriter', 'administrator'),
  asyncHandler(async (req, res) => {
    const db = await getDb();
    const policy = await db.withTransaction(async (tx) => {
      const qRes = await tx.query(
        `SELECT q.*, ip.user_id AS owner_user_id, ip.agent_id, ip.email AS owner_email,
                p.waiting_period_days, p.exclusions AS product_exclusions,
                cp.code AS plan_code, cp.name AS plan_name, cp.coinsurance_pct, cp.sub_limits, cp.exclusions AS plan_exclusions
         FROM quotes q
         JOIN insured_parties ip ON ip.id = q.insured_party_id
         JOIN insurance_products p ON p.id = q.product_id
         JOIN coverage_plans cp ON cp.id = q.coverage_plan_id
         WHERE q.id = $1 FOR UPDATE OF q`,
        [req.params.id]
      );
      const quote = qRes.rows[0];
      if (!quote) throw notFound('Quote not found');

      if (req.user!.role === 'policyholder' && quote.owner_user_id !== req.user!.id) {
        throw forbidden('Cannot convert another customer quote');
      }
      if (quote.status === 'CONVERTED') {
        throw conflict('Quote has already been converted to a policy', 'QUOTE_ALREADY_CONVERTED');
      }
      if (quote.status !== 'APPROVED' && quote.status !== 'RATED') {
        throw conflict(`Quote status '${quote.status}' must be APPROVED before policy issuance`);
      }

      const policyId = crypto.randomUUID();
      const policyNumber = `POL-${new Date().getUTCFullYear()}-${crypto.randomInt(10000, 99999)}`;

      const insPol = await tx.query(
        `INSERT INTO policies (
          id, policy_number, quote_id, insured_party_id, product_id, coverage_plan_id,
          agent_id, underwriter_id, status, effective_date, expiry_date, rule_version,
          coverage_limit, deductible, coinsurance_pct, annual_premium, payment_status
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'ACTIVE',$9,$10,$11,$12,$13,$14,$15,'PAID')
        RETURNING *`,
        [
          policyId,
          policyNumber,
          quote.id,
          quote.insured_party_id,
          quote.product_id,
          quote.coverage_plan_id,
          quote.agent_id ?? (req.user!.role === 'insurance_agent' ? req.user!.id : null),
          quote.assigned_underwriter_id ?? (STAFF_ROLES.includes(req.user!.role) ? req.user!.id : null),
          quote.requested_effective_date,
          quote.requested_expiry_date,
          quote.rule_version,
          quote.coverage_limit,
          quote.deductible,
          quote.coinsurance_pct,
          quote.annual_premium,
        ]
      );

      const mergedExclusions = Array.from(
        new Set([...(Array.isArray(quote.product_exclusions) ? quote.product_exclusions : []), ...(Array.isArray(quote.plan_exclusions) ? quote.plan_exclusions : [])])
      );
      await tx.query(
        `INSERT INTO policy_coverages (
          id, policy_id, coverage_code, coverage_name, coverage_limit, deductible,
          sub_limits, exclusions, waiting_period_days
        ) VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb,$9)`,
        [
          crypto.randomUUID(),
          policyId,
          quote.plan_code,
          quote.plan_name,
          quote.coverage_limit,
          quote.deductible,
          JSON.stringify(quote.sub_limits ?? {}),
          JSON.stringify(mergedExclusions),
          Number(quote.waiting_period_days ?? 0),
        ]
      );

      await tx.query(`UPDATE quotes SET status = 'CONVERTED', version = version + 1 WHERE id = $1`, [quote.id]);

      const payId = crypto.randomUUID();
      await tx.query(
        `INSERT INTO payments (id, payment_number, policy_id, direction, amount, status, provider_ref, idempotency_key)
         VALUES ($1,$2,$3,'INBOUND_PREMIUM',$4,'SUCCEEDED',$5,$6)`,
        [
          payId,
          `PAY-${new Date().getUTCFullYear()}-${crypto.randomInt(10000, 99999)}`,
          policyId,
          quote.total_premium,
          `PREM-SBX-${policyNumber}`,
          `policy-issue-pay-${quote.id}`,
        ]
      );

      await enqueueNotification(tx, {
        userId: String(quote.owner_user_id ?? ''),
        channel: 'EMAIL',
        recipient: String(quote.owner_email),
        templateCode: 'POLICY_ISSUED',
        subject: `Your InsureCore policy ${policyNumber} is now active`,
        bodyPreview: `Policy ${policyNumber} issued under rule version ${quote.rule_version}.`,
        idempotencyKey: `notif-policy-issued-${policyId}`,
      });

      await recordAudit(tx, {
        actorUserId: req.user!.id,
        actorRole: req.user!.role,
        requestId: req.requestId,
        action: 'POLICY_ISSUED',
        entityType: 'policy',
        entityId: policyId,
        afterState: { policyNumber, quoteId: quote.id, ruleVersion: quote.rule_version, coverageLimit: quote.coverage_limit },
      });

      return insPol.rows[0];
    });

    res.status(201).json({ data: policy });
  })
);
