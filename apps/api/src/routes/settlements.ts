import crypto from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { getDb } from '../db/index.js';
import { conflict, notFound } from '../errors.js';
import { requireAuth, requireRoles } from '../middleware/auth.js';
import { asyncHandler } from '../middleware/errorHandler.js';
import { recordAudit } from '../services/auditService.js';
import { enqueueNotification } from '../services/integrations.js';

export const settlementsRouter = Router();

const createSettlementSchema = z.object({
  claimId: z.string().uuid(),
  idempotencyKey: z.string().min(4).max(120),
});

settlementsRouter.get(
  '/',
  requireAuth,
  requireRoles('finance_officer', 'claims_officer', 'underwriter', 'administrator'),
  asyncHandler(async (_req, res) => {
    const db = await getDb();
    const rows = await db.query(
      `SELECT s.*, c.claim_number, pol.policy_number, ip.full_name AS insured_name
       FROM settlements s
       JOIN claims c ON c.id = s.claim_id
       JOIN policies pol ON pol.id = s.policy_id
       JOIN insured_parties ip ON ip.id = pol.insured_party_id
       ORDER BY s.created_at DESC LIMIT 100`
    );
    res.json({ data: rows.rows });
  })
);

settlementsRouter.get(
  '/payments',
  requireAuth,
  requireRoles('finance_officer', 'administrator'),
  asyncHandler(async (_req, res) => {
    const db = await getDb();
    const rows = await db.query(
      `SELECT p.*, pol.policy_number, s.settlement_number
       FROM payments p
       LEFT JOIN policies pol ON pol.id = p.policy_id
       LEFT JOIN settlements s ON s.id = p.settlement_id
       ORDER BY p.created_at DESC LIMIT 100`
    );
    res.json({ data: rows.rows });
  })
);

// Initiate & execute settlement payout (CAPSTONE INVARIANT: claim MUST NOT be paid twice!)
settlementsRouter.post(
  '/',
  requireAuth,
  requireRoles('finance_officer', 'administrator'),
  asyncHandler(async (req, res) => {
    const headerKey = req.header('idempotency-key');
    const body = createSettlementSchema.parse({
      claimId: req.body?.claimId,
      idempotencyKey: req.body?.idempotencyKey || headerKey,
    });

    const db = await getDb();
    const result = await db.withTransaction(async (tx) => {
      // 1. Safe idempotent replay by idempotency key
      const existingKey = await tx.query('SELECT * FROM settlements WHERE idempotency_key = $1', [body.idempotencyKey]);
      if (existingKey.rowCount > 0) {
        return { settlement: existingKey.rows[0], idempotentReplay: true };
      }

      // 2. Lock claim + policy rows to serialize concurrent settlement attempts
      const cRes = await tx.query(
        `SELECT c.*, pol.coverage_limit, pol.total_paid_claims, pol.policy_number,
                ip.user_id AS owner_user_id, ip.email AS owner_email, ip.bank_account_last4
         FROM claims c
         JOIN policies pol ON pol.id = c.policy_id
         JOIN insured_parties ip ON ip.id = c.insured_party_id
         WHERE c.id = $1 FOR UPDATE OF c, pol`,
        [body.claimId]
      );
      const claim = cRes.rows[0];
      if (!claim) throw notFound('Claim not found');

      if (claim.status === 'SETTLED') {
        throw conflict('Claim has already been settled and paid.', 'CLAIM_ALREADY_SETTLED');
      }
      if (claim.status !== 'APPROVED' && claim.status !== 'SETTLEMENT_PENDING') {
        throw conflict(`Claim status '${claim.status}' must be APPROVED before settlement payout.`, 'CLAIM_NOT_APPROVED');
      }

      // 3. Explicit active settlement check (backed by uq_settlement_single_active_per_claim partial unique index)
      const activeStl = await tx.query(
        `SELECT id, settlement_number FROM settlements
         WHERE claim_id = $1 AND status IN ('INITIATED', 'PROCESSING', 'PAID')`,
        [claim.id]
      );
      if (activeStl.rowCount > 0) {
        throw conflict(
          `Settlement ${activeStl.rows[0].settlement_number} already exists for this claim.`,
          'DUPLICATE_SETTLEMENT'
        );
      }

      const amount = Number(claim.approved_amount ?? 0);
      if (amount <= 0) {
        throw conflict('Approved payout amount must be greater than zero.');
      }
      const nextTotalPaid = Number(claim.total_paid_claims) + amount;
      if (nextTotalPaid > Number(claim.coverage_limit)) {
        throw conflict('Settlement payout would exceed policy aggregate coverage limit.', 'COVERAGE_LIMIT_EXCEEDED');
      }

      const settlementId = crypto.randomUUID();
      const settlementNumber = `STL-${new Date().getUTCFullYear()}-${crypto.randomInt(10000, 99999)}`;
      const providerRef = `PAY-SBX-${settlementId.slice(0, 12).toUpperCase()}`;

      const ins = await tx.query(
        `INSERT INTO settlements (
          id, settlement_number, claim_id, policy_id, initiated_by, approved_by, amount,
          payee_account_masked, status, provider_reference, idempotency_key, settled_at
        ) VALUES ($1,$2,$3,$4,$5,$5,$6,$7,'PAID',$8,$9,NOW()) RETURNING *`,
        [
          settlementId,
          settlementNumber,
          claim.id,
          claim.policy_id,
          req.user!.id,
          amount.toFixed(2),
          `****${claim.bank_account_last4 || '0000'}`,
          providerRef,
          body.idempotencyKey,
        ]
      );

      await tx.query(
        `INSERT INTO payments (
          id, payment_number, policy_id, settlement_id, direction, amount, status, provider_ref, idempotency_key, metadata
        ) VALUES ($1,$2,$3,$4,'OUTBOUND_PAYOUT',$5,'SUCCEEDED',$6,$7,$8::jsonb)`,
        [
          crypto.randomUUID(),
          `PAY-${new Date().getUTCFullYear()}-${crypto.randomInt(10000, 99999)}`,
          claim.policy_id,
          settlementId,
          amount.toFixed(2),
          providerRef,
          `pay-out-${body.idempotencyKey}`,
          JSON.stringify({ claimNumber: claim.claim_number, sandbox: true }),
        ]
      );

      await tx.query(
        `UPDATE policies SET total_paid_claims = $1, version = version + 1 WHERE id = $2`,
        [nextTotalPaid.toFixed(2), claim.policy_id]
      );
      await tx.query(
        `UPDATE claims SET status = 'SETTLED', version = version + 1 WHERE id = $1`,
        [claim.id]
      );

      await enqueueNotification(tx, {
        userId: String(claim.owner_user_id ?? ''),
        channel: 'EMAIL',
        recipient: String(claim.owner_email),
        templateCode: 'SETTLEMENT_PAID',
        subject: `Settlement ${settlementNumber} paid for claim ${claim.claim_number}`,
        bodyPreview: `Payout of $${amount.toFixed(2)} sent to account ****${claim.bank_account_last4 || '0000'}.`,
        idempotencyKey: `notif-stl-paid-${settlementId}`,
      });

      await recordAudit(tx, {
        actorUserId: req.user!.id,
        actorRole: req.user!.role,
        requestId: req.requestId,
        action: 'SETTLEMENT_PAID',
        entityType: 'settlement',
        entityId: settlementId,
        afterState: { settlementNumber, claimId: claim.id, amount: amount.toFixed(2), providerRef, idempotencyKey: body.idempotencyKey },
      });

      return { settlement: ins.rows[0], idempotentReplay: false };
    });

    res.status(result.idempotentReplay ? 200 : 201).json({
      data: result.settlement,
      idempotentReplay: result.idempotentReplay,
    });
  })
);
