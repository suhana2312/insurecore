import { Router } from 'express';
import { getDb } from '../db/index.js';
import { requireAuth, requireRoles } from '../middleware/auth.js';
import { asyncHandler } from '../middleware/errorHandler.js';
import { fetchAnalyticsSummary } from '../services/ratingClient.js';

export const adminRouter = Router();

adminRouter.get(
  '/dashboard',
  requireAuth,
  requireRoles('administrator', 'underwriter', 'claims_officer', 'finance_officer'),
  asyncHandler(async (_req, res) => {
    const db = await getDb();
    const [policies, quotes, claims, settlements, jobs, webhooks] = await Promise.all([
      db.query(`SELECT status, COUNT(*)::int AS count, COALESCE(SUM(annual_premium),0)::numeric(14,2)::text AS total_premium FROM policies GROUP BY status`),
      db.query(`SELECT status, COUNT(*)::int AS count FROM quotes GROUP BY status`),
      db.query(`SELECT status, COUNT(*)::int AS count, COALESCE(SUM(claimed_amount),0)::numeric(14,2)::text AS total_claimed, COALESCE(SUM(COALESCE(approved_amount,0)),0)::numeric(14,2)::text AS total_approved FROM claims GROUP BY status`),
      db.query(`SELECT status, COUNT(*)::int AS count, COALESCE(SUM(amount),0)::numeric(14,2)::text AS total_amount FROM settlements GROUP BY status`),
      db.query(`SELECT status, COUNT(*)::int AS count FROM background_jobs GROUP BY status`),
      db.query(`SELECT processing_status AS status, COUNT(*)::int AS count FROM webhook_events GROUP BY processing_status`),
    ]);

    res.json({
      data: {
        policiesByStatus: policies.rows,
        quotesByStatus: quotes.rows,
        claimsByStatus: claims.rows,
        settlementsByStatus: settlements.rows,
        jobsByStatus: jobs.rows,
        webhooksByStatus: webhooks.rows,
      },
    });
  })
);

adminRouter.get(
  '/analytics',
  requireAuth,
  requireRoles('administrator', 'underwriter', 'claims_officer', 'finance_officer'),
  asyncHandler(async (req, res) => {
    const db = await getDb();
    const [claimsRes, premRes] = await Promise.all([
      db.query(
        `SELECT c.claim_number AS claim_id, pr.code AS product_code, c.loss_type, c.status,
                c.claimed_amount::text, c.approved_amount::text, c.incident_date::text,
                c.created_at AS submitted_at, c.updated_at AS resolved_at,
                c.insured_party_id::text, pol.effective_date::text AS policy_effective_date
         FROM claims c
         JOIN policies pol ON pol.id = c.policy_id
         JOIN insurance_products pr ON pr.id = pol.product_id`
      ),
      db.query<{ total: string }>(`SELECT COALESCE(SUM(annual_premium), 0)::numeric(14,2)::text AS total FROM policies`),
    ]);

    const claimsPayload = claimsRes.rows.map((r) => ({
      ...r,
      incident_date: String(r.incident_date).slice(0, 10),
      policy_effective_date: r.policy_effective_date ? String(r.policy_effective_date).slice(0, 10) : null,
      submitted_at: new Date(String(r.submitted_at)).toISOString(),
      resolved_at: r.status === 'SETTLED' || r.status === 'REJECTED' || r.status === 'CLOSED'
        ? new Date(String(r.resolved_at)).toISOString()
        : null,
    }));

    const summary = await fetchAnalyticsSummary(
      claimsPayload,
      premRes.rows[0]?.total ?? '0.00',
      req.requestId
    );
    res.json({ data: summary });
  })
);

adminRouter.get(
  '/audit-logs',
  requireAuth,
  requireRoles('administrator', 'underwriter', 'claims_officer', 'finance_officer'),
  asyncHandler(async (req, res) => {
    const db = await getDb();
    const entityType = typeof req.query.entityType === 'string' ? req.query.entityType : null;
    const limit = Math.min(200, Math.max(1, Number(req.query.limit ?? 50)));

    const rows = entityType
      ? await db.query(
          `SELECT al.*, u.email AS actor_email
           FROM audit_logs al
           LEFT JOIN users u ON u.id = al.actor_user_id
           WHERE al.entity_type = $1
           ORDER BY al.created_at DESC LIMIT $2`,
          [entityType, limit]
        )
      : await db.query(
          `SELECT al.*, u.email AS actor_email
           FROM audit_logs al
           LEFT JOIN users u ON u.id = al.actor_user_id
           ORDER BY al.created_at DESC LIMIT $1`,
          [limit]
        );

    res.json({ data: rows.rows });
  })
);
