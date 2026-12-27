import crypto from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { config } from '../config.js';
import { getDb } from '../db/index.js';
import { notFound } from '../errors.js';
import { requireAuth, requireRoles } from '../middleware/auth.js';
import { asyncHandler } from '../middleware/errorHandler.js';
import { recordAudit } from '../services/auditService.js';
import { verifyWebhookSignature } from '../services/integrations.js';

export const webhooksRouter = Router();

const paymentWebhookSchema = z.object({
  eventId: z.string().min(3).max(120),
  eventType: z.enum(['payment.succeeded', 'payment.failed', 'payout.settled', 'payout.failed']),
  providerRef: z.string().min(3).max(120),
  amount: z.number().positive(),
  currency: z.string().length(3).default('USD'),
  failureReason: z.string().max(500).optional(),
});

const kycWebhookSchema = z.object({
  eventId: z.string().min(3).max(120),
  insuredPartyId: z.string().uuid(),
  externalRef: z.string().min(3).max(120),
  status: z.enum(['VERIFIED', 'FAILED', 'MANUAL_REVIEW']),
  confidenceScore: z.number().min(0).max(100),
  reasons: z.array(z.string()).default([]),
});

webhooksRouter.post(
  '/webhooks/payments',
  asyncHandler(async (req, res) => {
    const rawBody = req.rawBody ? req.rawBody.toString('utf-8') : JSON.stringify(req.body);
    verifyWebhookSignature(
      rawBody,
      req.header('x-insurecore-signature'),
      req.header('x-insurecore-timestamp'),
      config.paymentWebhookSecret
    );

    const payload = paymentWebhookSchema.parse(req.body);
    const payloadHash = crypto.createHash('sha256').update(rawBody).digest('hex');
    const db = await getDb();

    const outcome = await db.withTransaction(async (tx) => {
      const dup = await tx.query(
        'SELECT id, processing_status FROM webhook_events WHERE provider = $1 AND event_id = $2',
        ['PAYMENT_SANDBOX', payload.eventId]
      );
      if (dup.rowCount > 0) {
        return { duplicate: true, eventId: payload.eventId };
      }

      const evtId = crypto.randomUUID();
      await tx.query(
        `INSERT INTO webhook_events (
          id, provider, event_id, event_type, signature_valid, payload_hash, payload, processing_status, processed_at
        ) VALUES ($1,'PAYMENT_SANDBOX',$2,$3,TRUE,$4,$5::jsonb,'PROCESSED',NOW())`,
        [evtId, payload.eventId, payload.eventType, payloadHash, JSON.stringify(payload)]
      );

      if (payload.eventType === 'payout.failed') {
        await tx.query(
          `UPDATE settlements SET status = 'FAILED', failure_reason = $1 WHERE provider_reference = $2`,
          [payload.failureReason ?? 'Provider reported payout failure', payload.providerRef]
        );
      } else if (payload.eventType === 'payment.succeeded') {
        await tx.query(`UPDATE payments SET status = 'SUCCEEDED' WHERE provider_ref = $1`, [payload.providerRef]);
      } else if (payload.eventType === 'payment.failed') {
        await tx.query(`UPDATE payments SET status = 'FAILED' WHERE provider_ref = $1`, [payload.providerRef]);
      }

      await recordAudit(tx, {
        actorRole: 'webhook_payment_sandbox',
        requestId: req.requestId,
        action: 'PAYMENT_WEBHOOK_PROCESSED',
        entityType: 'webhook_event',
        entityId: evtId,
        afterState: { eventId: payload.eventId, eventType: payload.eventType, providerRef: payload.providerRef },
      });

      return { duplicate: false, eventId: payload.eventId, id: evtId };
    });

    res.status(outcome.duplicate ? 200 : 202).json({
      received: true,
      duplicate: outcome.duplicate,
      eventId: outcome.eventId,
    });
  })
);

webhooksRouter.post(
  '/webhooks/kyc',
  asyncHandler(async (req, res) => {
    const rawBody = req.rawBody ? req.rawBody.toString('utf-8') : JSON.stringify(req.body);
    verifyWebhookSignature(
      rawBody,
      req.header('x-insurecore-signature'),
      req.header('x-insurecore-timestamp'),
      config.kycWebhookSecret
    );

    const payload = kycWebhookSchema.parse(req.body);
    const payloadHash = crypto.createHash('sha256').update(rawBody).digest('hex');
    const db = await getDb();

    await db.withTransaction(async (tx) => {
      const dup = await tx.query('SELECT id FROM webhook_events WHERE provider = $1 AND event_id = $2', [
        'KYC_MOCK',
        payload.eventId,
      ]);
      if (dup.rowCount > 0) return;

      await tx.query(
        `INSERT INTO webhook_events (
          id, provider, event_id, event_type, signature_valid, payload_hash, payload, processing_status, processed_at
        ) VALUES ($1,'KYC_MOCK',$2,'kyc.completed',TRUE,$3,$4::jsonb,'PROCESSED',NOW())`,
        [crypto.randomUUID(), payload.eventId, payloadHash, JSON.stringify(payload)]
      );

      await tx.query(
        `INSERT INTO identity_verifications (id, insured_party_id, external_ref, status, confidence_score, reasons)
         VALUES ($1,$2,$3,$4,$5,$6::jsonb)
         ON CONFLICT (external_ref) DO UPDATE SET status = EXCLUDED.status, confidence_score = EXCLUDED.confidence_score`,
        [
          crypto.randomUUID(),
          payload.insuredPartyId,
          payload.externalRef,
          payload.status,
          payload.confidenceScore,
          JSON.stringify(payload.reasons),
        ]
      );

      await tx.query(`UPDATE insured_parties SET kyc_status = $1 WHERE id = $2`, [
        payload.status,
        payload.insuredPartyId,
      ]);
    });

    res.status(202).json({ received: true, eventId: payload.eventId });
  })
);

// Trigger mock KYC check
webhooksRouter.post(
  '/integrations/kyc/verify/:insuredPartyId',
  requireAuth,
  requireRoles('insurance_agent', 'underwriter', 'administrator'),
  asyncHandler(async (req, res) => {
    const db = await getDb();
    const partyRes = await db.query('SELECT id, full_name FROM insured_parties WHERE id = $1', [req.params.insuredPartyId]);
    if (partyRes.rowCount === 0) throw notFound('Insured party not found');

    const externalRef = `KYC-MOCK-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
    const score = 94.5;
    await db.withTransaction(async (tx) => {
      await tx.query(
        `INSERT INTO identity_verifications (id, insured_party_id, external_ref, status, confidence_score, reasons)
         VALUES ($1,$2,$3,'VERIFIED',$4,'["SYNTHETIC_DOCUMENT_MATCH"]'::jsonb)`,
        [crypto.randomUUID(), req.params.insuredPartyId, externalRef, score]
      );
      await tx.query(`UPDATE insured_parties SET kyc_status = 'VERIFIED' WHERE id = $1`, [req.params.insuredPartyId]);
    });

    res.status(201).json({
      data: {
        provider: 'KYC_MOCK',
        externalRef,
        status: 'VERIFIED',
        confidenceScore: score,
        sandbox: true,
      },
    });
  })
);

webhooksRouter.get(
  '/integrations/notifications',
  requireAuth,
  requireRoles('administrator', 'claims_officer', 'finance_officer'),
  asyncHandler(async (_req, res) => {
    const db = await getDb();
    const rows = await db.query('SELECT * FROM notifications ORDER BY created_at DESC LIMIT 100');
    res.json({ data: rows.rows });
  })
);

webhooksRouter.get(
  '/integrations/jobs',
  requireAuth,
  requireRoles('administrator'),
  asyncHandler(async (_req, res) => {
    const db = await getDb();
    const rows = await db.query('SELECT * FROM background_jobs ORDER BY created_at DESC LIMIT 100');
    res.json({ data: rows.rows });
  })
);

webhooksRouter.post(
  '/integrations/jobs/:id/retry',
  requireAuth,
  requireRoles('administrator'),
  asyncHandler(async (req, res) => {
    const db = await getDb();
    const upd = await db.query(
      `UPDATE background_jobs SET status = 'QUEUED', next_run_at = NOW(), last_error = NULL
       WHERE id = $1 AND status IN ('DEAD_LETTER', 'RETRYING') RETURNING *`,
      [req.params.id]
    );
    if (upd.rowCount === 0) throw notFound('Retryable job not found');
    res.json({ data: upd.rows[0] });
  })
);
