import { Router } from 'express';
import { getDb } from '../db/index.js';
import { forbidden, notFound } from '../errors.js';
import { maskInsuredParty, requireAuth, STAFF_ROLES } from '../middleware/auth.js';
import { asyncHandler } from '../middleware/errorHandler.js';

export const productsRouter = Router();

productsRouter.get(
  '/products',
  asyncHandler(async (_req, res) => {
    const db = await getDb();
    const products = await db.query(
      `SELECT id, code, name, line_of_business, description, base_annual_rate,
              min_coverage_limit, max_coverage_limit, default_deductible, waiting_period_days,
              required_evidence_types, exclusions, is_active
       FROM insurance_products
       WHERE is_active = TRUE
       ORDER BY code`
    );
    const plans = await db.query(
      `SELECT id, product_id, code, name, coverage_limit, deductible, coinsurance_pct,
              sub_limits, exclusions, rate_multiplier
       FROM coverage_plans
       WHERE is_active = TRUE
       ORDER BY coverage_limit`
    );

    const plansByProduct = new Map<string, unknown[]>();
    for (const p of plans.rows) {
      const pid = String(p.product_id);
      const list = plansByProduct.get(pid) ?? [];
      list.push(p);
      plansByProduct.set(pid, list);
    }

    res.json({
      data: products.rows.map((prod) => ({
        ...prod,
        plans: plansByProduct.get(String(prod.id)) ?? [],
      })),
    });
  })
);

productsRouter.get(
  '/rating-rules',
  requireAuth,
  asyncHandler(async (_req, res) => {
    const db = await getDb();
    const result = await db.query(
      `SELECT id, version_code, product_code, effective_from, effective_to, rule_parameters, status, created_at
       FROM rating_rule_versions
       ORDER BY product_code, effective_from DESC`
    );
    res.json({ data: result.rows });
  })
);

productsRouter.get(
  '/insured-parties',
  requireAuth,
  asyncHandler(async (req, res) => {
    const db = await getDb();
    const role = req.user!.role;

    let result;
    if (STAFF_ROLES.includes(role)) {
      result = await db.query('SELECT * FROM insured_parties ORDER BY created_at DESC LIMIT 100');
    } else if (role === 'insurance_agent') {
      result = await db.query('SELECT * FROM insured_parties WHERE agent_id = $1 ORDER BY created_at DESC LIMIT 100', [
        req.user!.id,
      ]);
    } else {
      result = await db.query('SELECT * FROM insured_parties WHERE user_id = $1', [req.user!.id]);
    }

    res.json({
      data: result.rows.map((r) => maskInsuredParty(r, role)),
    });
  })
);

productsRouter.get(
  '/insured-parties/:id',
  requireAuth,
  asyncHandler(async (req, res) => {
    const db = await getDb();
    const result = await db.query('SELECT * FROM insured_parties WHERE id = $1', [req.params.id]);
    const party = result.rows[0];
    if (!party) throw notFound('Insured party not found');

    const role = req.user!.role;
    const isOwner = party.user_id === req.user!.id;
    const isAssignedAgent = role === 'insurance_agent' && party.agent_id === req.user!.id;
    if (!STAFF_ROLES.includes(role) && !isOwner && !isAssignedAgent) {
      throw forbidden('Not authorized to access this insured party record');
    }

    res.json({ data: maskInsuredParty(party, role) });
  })
);
