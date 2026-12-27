import crypto from 'node:crypto';
import { Router } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { getDb } from '../db/index.js';
import { hashFingerprint } from '../db/seed.js';
import { badRequest, conflict, forbidden, notFound } from '../errors.js';
import {
  canAccessDocumentClassification,
  maskAssessment,
  requireAuth,
  requireRoles,
  STAFF_ROLES,
} from '../middleware/auth.js';
import { asyncHandler } from '../middleware/errorHandler.js';
import { recordAudit } from '../services/auditService.js';
import { assertValidTransition, evaluateCompleteness, type ClaimStatus } from '../services/claimsWorkflow.js';
import {
  createSignedDocumentToken,
  enqueueJob,
  enqueueNotification,
  readDocumentFile,
  saveDocumentFile,
  verifySignedDocumentToken,
} from '../services/integrations.js';
import { evaluateEligibility } from '../services/ratingClient.js';

export const claimsRouter = Router();

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const allowed = [
      'application/pdf',
      'image/png',
      'image/jpeg',
      'text/plain',
      'application/json',
    ];
    if (allowed.includes(file.mimetype)) cb(null, true);
    else cb(badRequest(`Unsupported file MIME type: ${file.mimetype}`));
  },
});

const submitClaimSchema = z.object({
  policyId: z.string().uuid(),
  incidentDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  reportedDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  lossType: z.string().min(2).max(60),
  description: z.string().min(10).max(2000),
  claimedAmount: z.number().positive().max(10000000),
  idempotencyKey: z.string().max(120).optional(),
});

const assignSchema = z.object({
  officerId: z.string().uuid(),
});

const assessSchema = z.object({
  findingsSummary: z.string().min(5).max(2000),
  sensitiveNotes: z.string().max(2000).optional(),
});

const decisionSchema = z.object({
  decisionType: z.enum(['APPROVAL', 'REJECTION']),
  approvedAmount: z.number().min(0).optional(),
  rationale: z.string().min(5).max(2000),
  idempotencyKey: z.string().max(120).optional(),
});

const appealSchema = z.object({
  grounds: z.string().min(10).max(2000),
  additionalEvidenceSummary: z.string().max(1000).optional(),
  idempotencyKey: z.string().max(120).optional(),
});

const resolveAppealSchema = z.object({
  outcome: z.enum(['OVERTURNED', 'UPHELD']),
  approvedAmount: z.number().min(0).optional(),
  resolutionNotes: z.string().min(5).max(2000),
  idempotencyKey: z.string().max(120).optional(),
});

function dateStr(val: unknown): string {
  if (val instanceof Date) return val.toISOString().slice(0, 10);
  return String(val).slice(0, 10);
}

async function assertClaimAccess(claimId: string, userId: string, role: string) {
  const db = await getDb();
  const res = await db.query(
    `SELECT c.*, ip.user_id AS owner_user_id, ip.agent_id, ip.email AS owner_email,
            pol.policy_number, pol.status AS policy_status, pol.effective_date AS policy_effective_date,
            pol.expiry_date AS policy_expiry_date, pol.coverage_limit AS policy_coverage_limit,
            pol.deductible AS policy_deductible, pol.coinsurance_pct AS policy_coinsurance_pct,
            pol.total_paid_claims AS policy_total_paid_claims,
            pr.code AS product_code, pr.name AS product_name,
            pr.required_evidence_types, pr.waiting_period_days, pr.exclusions AS product_exclusions
     FROM claims c
     JOIN insured_parties ip ON ip.id = c.insured_party_id
     JOIN policies pol ON pol.id = c.policy_id
     JOIN insurance_products pr ON pr.id = pol.product_id
     WHERE c.id = $1`,
    [claimId]
  );
  const claim = res.rows[0];
  if (!claim) throw notFound('Claim not found');

  if (role === 'policyholder' && claim.owner_user_id !== userId) {
    throw forbidden('Not authorized to access this claim');
  }
  if (role === 'insurance_agent' && claim.agent_id !== userId) {
    throw forbidden('Not authorized to access this claim');
  }
  return claim;
}

claimsRouter.get(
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
      where.push(`ip.agent_id = $${params.length}`);
    }
    if (statusFilter) {
      params.push(statusFilter);
      where.push(`c.status = $${params.length}`);
    }

    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const result = await db.query(
      `SELECT c.*, ip.full_name AS insured_name, pol.policy_number, pr.code AS product_code,
              pr.name AS product_name, pol.coverage_limit AS policy_coverage_limit,
              pol.deductible AS policy_deductible
       FROM claims c
       JOIN insured_parties ip ON ip.id = c.insured_party_id
       JOIN policies pol ON pol.id = c.policy_id
       JOIN insurance_products pr ON pr.id = pol.product_id
       ${whereSql}
       ORDER BY c.created_at DESC
       LIMIT 100`,
      params
    );
    res.json({ data: result.rows });
  })
);

claimsRouter.get(
  '/:id',
  requireAuth,
  asyncHandler(async (req, res) => {
    const claim = await assertClaimAccess(String(req.params.id), req.user!.id, req.user!.role);
    const db = await getDb();

    const [docs, assessments, decisions, appeals, settlements] = await Promise.all([
      db.query(
        `SELECT id, claim_id, document_type, file_name, content_type, file_size_bytes,
                sha256_checksum, classification, scan_status, verification_status, notes, created_at
         FROM claim_documents WHERE claim_id = $1 ORDER BY created_at DESC`,
        [claim.id]
      ),
      db.query('SELECT * FROM claim_assessments WHERE claim_id = $1 ORDER BY created_at DESC', [claim.id]),
      db.query('SELECT * FROM claim_decisions WHERE claim_id = $1 ORDER BY created_at DESC', [claim.id]),
      db.query('SELECT * FROM claim_appeals WHERE claim_id = $1 ORDER BY created_at DESC', [claim.id]),
      db.query('SELECT * FROM settlements WHERE claim_id = $1 ORDER BY created_at DESC', [claim.id]),
    ]);

    const role = req.user!.role;
    const filteredDocs = docs.rows.filter((d) => canAccessDocumentClassification(role, String(d.classification)));

    res.json({
      data: {
        ...claim,
        documents: filteredDocs,
        assessments: assessments.rows.map((a) => maskAssessment(a, role)),
        decisions: decisions.rows,
        appeals: appeals.rows,
        settlements: settlements.rows,
      },
    });
  })
);

claimsRouter.post(
  '/',
  requireAuth,
  requireRoles('policyholder', 'insurance_agent', 'claims_officer', 'administrator'),
  asyncHandler(async (req, res) => {
    const input = submitClaimSchema.parse(req.body);
    const reportedDate = input.reportedDate ?? new Date().toISOString().slice(0, 10);
    if (reportedDate < input.incidentDate) {
      throw badRequest('reportedDate cannot be earlier than incidentDate');
    }

    const db = await getDb();
    // Idempotency return if same key already submitted
    if (input.idempotencyKey) {
      const existing = await db.query('SELECT * FROM claims WHERE idempotency_key = $1', [input.idempotencyKey]);
      if (existing.rowCount > 0) {
        res.status(200).json({ data: existing.rows[0], idempotentReplay: true });
        return;
      }
    }

    const created = await db.withTransaction(async (tx) => {
      const polRes = await tx.query(
        `SELECT pol.*, ip.user_id AS owner_user_id, ip.agent_id, ip.email AS owner_email,
                pr.code AS product_code, pr.required_evidence_types, pr.waiting_period_days
         FROM policies pol
         JOIN insured_parties ip ON ip.id = pol.insured_party_id
         JOIN insurance_products pr ON pr.id = pol.product_id
         WHERE pol.id = $1 FOR UPDATE OF pol`,
        [input.policyId]
      );
      const policy = polRes.rows[0];
      if (!policy) throw notFound('Policy not found');

      if (req.user!.role === 'policyholder' && policy.owner_user_id !== req.user!.id) {
        throw forbidden('Cannot submit a claim on another policyholder policy');
      }

      // Check policy active window boundary (warn/reject expired policies strictly!)
      const effDate = dateStr(policy.effective_date);
      const expDate = dateStr(policy.expiry_date);
      if (policy.status !== 'ACTIVE' || input.incidentDate < effDate || input.incidentDate > expDate) {
        throw conflict(
          `Policy ${policy.policy_number} is not active on incident date ${input.incidentDate} (status: ${policy.status}, term: ${effDate} to ${expDate}).`,
          'POLICY_INACTIVE_ON_INCIDENT_DATE'
        );
      }

      const fingerprint = hashFingerprint(String(policy.id), input.incidentDate, input.lossType, input.claimedAmount);
      const dupCheck = await tx.query(
        `SELECT id, claim_number FROM claims
         WHERE incident_fingerprint = $1 AND status NOT IN ('REJECTED', 'CLOSED', 'FAILED')`,
        [fingerprint]
      );
      if (dupCheck.rowCount > 0) {
        throw conflict(
          `Duplicate active claim detected (${dupCheck.rows[0].claim_number}) for the same policy, incident date, loss type, and amount.`,
          'DUPLICATE_CLAIM'
        );
      }

      const requiredEvidence = Array.isArray(policy.required_evidence_types)
        ? (policy.required_evidence_types as string[])
        : [];
      const claimId = crypto.randomUUID();
      const claimNumber = `CLM-${new Date().getUTCFullYear()}-${crypto.randomInt(10000, 99999)}`;
      const initialStatus: ClaimStatus = requiredEvidence.length > 0 ? 'INCOMPLETE' : 'SUBMITTED';

      const ins = await tx.query(
        `INSERT INTO claims (
          id, claim_number, policy_id, insured_party_id, submitted_by,
          incident_date, reported_date, loss_type, description, claimed_amount,
          deductible_applied, status, completeness_status, missing_documents,
          rule_version, incident_fingerprint, idempotency_key
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14::jsonb,$15,$16,$17)
        RETURNING *`,
        [
          claimId,
          claimNumber,
          policy.id,
          policy.insured_party_id,
          req.user!.id,
          input.incidentDate,
          reportedDate,
          input.lossType.trim().toUpperCase(),
          input.description,
          input.claimedAmount.toFixed(2),
          Number(policy.deductible).toFixed(2),
          initialStatus,
          requiredEvidence.length > 0 ? 'INCOMPLETE' : 'COMPLETE',
          JSON.stringify(requiredEvidence),
          policy.rule_version,
          fingerprint,
          input.idempotencyKey ?? null,
        ]
      );

      await enqueueNotification(tx, {
        userId: String(policy.owner_user_id ?? ''),
        channel: 'EMAIL',
        recipient: String(policy.owner_email),
        templateCode: 'CLAIM_SUBMITTED',
        subject: `Claim ${claimNumber} received`,
        bodyPreview: `Status: ${initialStatus}. Missing evidence: ${requiredEvidence.join(', ') || 'None'}.`,
        idempotencyKey: `notif-claim-sub-${claimId}`,
      });

      await enqueueJob(tx, 'CLAIM_INTAKE_NOTIFICATION', `job-claim-intake-${claimId}`, {
        claimId,
        claimNumber,
        policyNumber: policy.policy_number,
      });

      await recordAudit(tx, {
        actorUserId: req.user!.id,
        actorRole: req.user!.role,
        requestId: req.requestId,
        action: 'CLAIM_SUBMITTED',
        entityType: 'claim',
        entityId: claimId,
        afterState: { claimNumber, status: initialStatus, claimedAmount: input.claimedAmount, lossType: input.lossType },
      });

      return ins.rows[0];
    });

    res.status(201).json({ data: created });
  })
);

// Evidence upload (also re-evaluates completeness automatically!)
claimsRouter.post(
  '/:id/documents',
  requireAuth,
  upload.single('file'),
  asyncHandler(async (req, res) => {
    const claim = await assertClaimAccess(String(req.params.id), req.user!.id, req.user!.role);
    const metaSchema = z.object({
      documentType: z.string().min(2).max(60),
      classification: z
        .enum(['STANDARD', 'CONFIDENTIAL', 'RESTRICTED_MEDICAL', 'RESTRICTED_FINANCIAL'])
        .default('CONFIDENTIAL'),
      notes: z.string().max(500).optional(),
    });
    const meta = metaSchema.parse(req.body);
    if (!req.file) {
      throw badRequest('Evidence file is required (multipart field name: file)');
    }

    const docId = crypto.randomUUID();
    const ext = req.file.originalname.split('.').pop()?.replace(/[^a-zA-Z0-9]/g, '') || 'bin';
    const storageKey = `${claim.id}_${docId}.${ext}`;
    const saved = saveDocumentFile(storageKey, req.file.buffer);
    const db = await getDb();

    const docRecord = await db.withTransaction(async (tx) => {
      const ins = await tx.query(
        `INSERT INTO claim_documents (
          id, claim_id, policy_id, uploaded_by, document_type, file_name, content_type,
          file_size_bytes, sha256_checksum, storage_key, classification, scan_status, notes
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'PENDING',$12)
        RETURNING id, claim_id, document_type, file_name, content_type, file_size_bytes, sha256_checksum, classification, scan_status, verification_status, created_at`,
        [
          docId,
          claim.id,
          claim.policy_id,
          req.user!.id,
          meta.documentType.trim().toUpperCase(),
          req.file!.originalname.slice(0, 255),
          req.file!.mimetype,
          req.file!.size,
          saved.sha256,
          storageKey,
          meta.classification,
          meta.notes ?? null,
        ]
      );

      // Recompute completeness
      const allDocs = await tx.query<{ document_type: string }>(
        'SELECT document_type FROM claim_documents WHERE claim_id = $1',
        [claim.id]
      );
      const required = Array.isArray(claim.required_evidence_types) ? (claim.required_evidence_types as string[]) : [];
      const check = evaluateCompleteness(
        required,
        allDocs.rows.map((d) => d.document_type)
      );

      let nextStatus = String(claim.status);
      if (check.complete && claim.status === 'INCOMPLETE') {
        nextStatus = 'SUBMITTED';
      }
      await tx.query(
        `UPDATE claims SET completeness_status = $1, missing_documents = $2::jsonb, status = $3, version = version + 1
         WHERE id = $4`,
        [check.complete ? 'COMPLETE' : 'INCOMPLETE', JSON.stringify(check.missing), nextStatus, claim.id]
      );

      await enqueueJob(tx, 'DOCUMENT_SCAN_AND_VERIFY', `job-doc-scan-${docId}`, {
        documentId: docId,
        claimId: claim.id,
        storageKey,
        sha256: saved.sha256,
      });

      await recordAudit(tx, {
        actorUserId: req.user!.id,
        actorRole: req.user!.role,
        requestId: req.requestId,
        action: 'EVIDENCE_UPLOADED',
        entityType: 'claim_document',
        entityId: docId,
        afterState: { claimId: claim.id, documentType: meta.documentType.toUpperCase(), classification: meta.classification, completeness: check },
      });

      return { doc: ins.rows[0], completeness: check, claimStatus: nextStatus };
    });

    res.status(201).json({ data: docRecord.doc, completeness: docRecord.completeness, claimStatus: docRecord.claimStatus });
  })
);

// Generate short-lived signed download URL with strict role + classification check
claimsRouter.get(
  '/:id/documents/:docId/signed-url',
  requireAuth,
  asyncHandler(async (req, res) => {
    const claim = await assertClaimAccess(String(req.params.id), req.user!.id, req.user!.role);
    const db = await getDb();
    const docRes = await db.query('SELECT * FROM claim_documents WHERE id = $1 AND claim_id = $2', [
      req.params.docId,
      claim.id,
    ]);
    const doc = docRes.rows[0];
    if (!doc) throw notFound('Document not found');

    if (!canAccessDocumentClassification(req.user!.role, String(doc.classification))) {
      await recordAudit(db, {
        actorUserId: req.user!.id,
        actorRole: req.user!.role,
        requestId: req.requestId,
        action: 'UNAUTHORIZED_DOCUMENT_ACCESS_DENIED',
        entityType: 'claim_document',
        entityId: String(doc.id),
        metadata: { classification: doc.classification },
      });
      throw forbidden(`Role '${req.user!.role}' is not authorized to access ${doc.classification} documents`);
    }

    const signed = createSignedDocumentToken(String(doc.id), req.user!.id);
    await recordAudit(db, {
      actorUserId: req.user!.id,
      actorRole: req.user!.role,
      requestId: req.requestId,
      action: 'DOCUMENT_SIGNED_URL_ISSUED',
      entityType: 'claim_document',
      entityId: String(doc.id),
    });

    res.json({
      url: `/api/v1/claims/${claim.id}/documents/${doc.id}/download?token=${encodeURIComponent(signed.token)}&uid=${encodeURIComponent(req.user!.id)}`,
      expiresAt: signed.expiresAt,
      sha256Checksum: doc.sha256_checksum,
    });
  })
);

claimsRouter.get(
  '/:id/documents/:docId/download',
  asyncHandler(async (req, res) => {
    const token = typeof req.query.token === 'string' ? req.query.token : '';
    const uid = typeof req.query.uid === 'string' ? req.query.uid : '';
    if (!token || !uid || !verifySignedDocumentToken(String(req.params.docId), uid, token)) {
      throw forbidden('Invalid or expired signed document download token', 'INVALID_SIGNED_URL');
    }

    const db = await getDb();
    const docRes = await db.query('SELECT * FROM claim_documents WHERE id = $1 AND claim_id = $2', [
      req.params.docId,
      req.params.id,
    ]);
    const doc = docRes.rows[0];
    if (!doc) throw notFound('Document not found');

    const content = readDocumentFile(String(doc.storage_key));
    if (!content) throw notFound('Stored document content is missing from object storage');

    res.setHeader('Content-Type', String(doc.content_type));
    res.setHeader('Content-Disposition', `attachment; filename="${String(doc.file_name).replace(/"/g, '')}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.send(content);
  })
);

// Assign reviewer (moves claim to UNDER_REVIEW)
claimsRouter.post(
  '/:id/assign',
  requireAuth,
  requireRoles('claims_officer', 'underwriter', 'administrator'),
  asyncHandler(async (req, res) => {
    const { officerId } = assignSchema.parse(req.body);
    const db = await getDb();

    const updated = await db.withTransaction(async (tx) => {
      const cRes = await tx.query('SELECT * FROM claims WHERE id = $1 FOR UPDATE', [req.params.id]);
      const claim = cRes.rows[0];
      if (!claim) throw notFound('Claim not found');

      if (claim.status === 'SUBMITTED' || claim.status === 'INCOMPLETE') {
        assertValidTransition(claim.status as ClaimStatus, 'UNDER_REVIEW');
      }

      const upd = await tx.query(
        `UPDATE claims SET assigned_officer_id = $1, status = 'UNDER_REVIEW', version = version + 1
         WHERE id = $2 RETURNING *`,
        [officerId, claim.id]
      );
      await recordAudit(tx, {
        actorUserId: req.user!.id,
        actorRole: req.user!.role,
        requestId: req.requestId,
        action: 'CLAIM_ASSIGNED',
        entityType: 'claim',
        entityId: String(claim.id),
        beforeState: { status: claim.status, assignedOfficerId: claim.assigned_officer_id },
        afterState: { status: 'UNDER_REVIEW', assignedOfficerId: officerId },
      });
      return upd.rows[0];
    });

    res.json({ data: updated });
  })
);

// Run deterministic eligibility assessment via FastAPI
claimsRouter.post(
  '/:id/assess',
  requireAuth,
  requireRoles('claims_officer', 'underwriter', 'administrator'),
  asyncHandler(async (req, res) => {
    const input = assessSchema.parse(req.body);
    const claim = await assertClaimAccess(String(req.params.id), req.user!.id, req.user!.role);
    const db = await getDb();

    const covRes = await db.query('SELECT * FROM policy_coverages WHERE policy_id = $1 LIMIT 1', [claim.policy_id]);
    const cov = covRes.rows[0];

    const eligibility = await evaluateEligibility(
      {
        product_code: String(claim.product_code),
        rule_version: String(claim.rule_version),
        policy_status: String(claim.policy_status),
        policy_effective_date: dateStr(claim.policy_effective_date),
        policy_expiry_date: dateStr(claim.policy_expiry_date),
        waiting_period_days: Number(cov?.waiting_period_days ?? claim.waiting_period_days ?? 0),
        incident_date: dateStr(claim.incident_date),
        loss_type: String(claim.loss_type),
        claimed_amount: Number(claim.claimed_amount).toFixed(2),
        policy_coverage_limit: Number(claim.policy_coverage_limit).toFixed(2),
        total_paid_claims: Number(claim.policy_total_paid_claims).toFixed(2),
        deductible: Number(claim.policy_deductible).toFixed(2),
        coinsurance_pct: Number(claim.policy_coinsurance_pct).toFixed(2),
        policy_exclusions: Array.isArray(cov?.exclusions) ? (cov.exclusions as string[]) : (Array.isArray(claim.product_exclusions) ? (claim.product_exclusions as string[]) : []),
        sub_limits: (cov?.sub_limits as Record<string, number>) ?? {},
      },
      req.requestId
    );

    const assessmentId = crypto.randomUUID();
    const record = await db.withTransaction(async (tx) => {
      const ins = await tx.query(
        `INSERT INTO claim_assessments (
          id, claim_id, assessor_id, rule_version, is_policy_active_on_incident,
          is_within_coverage, exclusion_triggered, waiting_period_satisfied,
          recommended_payout, deductible_amount, eligibility_details, findings_summary, sensitive_notes
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12,$13) RETURNING *`,
        [
          assessmentId,
          claim.id,
          req.user!.id,
          eligibility.rule_version,
          eligibility.is_policy_active_on_incident,
          eligibility.is_within_coverage,
          eligibility.exclusion_triggered,
          eligibility.waiting_period_satisfied,
          eligibility.recommended_payout,
          eligibility.deductible_applied,
          JSON.stringify(eligibility),
          input.findingsSummary,
          input.sensitiveNotes ?? null,
        ]
      );

      if (claim.status === 'SUBMITTED' || claim.status === 'INCOMPLETE') {
        await tx.query(`UPDATE claims SET status = 'UNDER_REVIEW', version = version + 1 WHERE id = $1`, [claim.id]);
      }

      await recordAudit(tx, {
        actorUserId: req.user!.id,
        actorRole: req.user!.role,
        requestId: req.requestId,
        action: 'CLAIM_ASSESSED',
        entityType: 'claim_assessment',
        entityId: assessmentId,
        afterState: { claimId: claim.id, eligible: eligibility.eligible, recommendedPayout: eligibility.recommended_payout, source: eligibility.source },
      });

      return ins.rows[0];
    });

    res.status(201).json({ data: record, eligibility });
  })
);

// Approve or Reject claim (CAPSTONE INVARIANT: concurrency-safe, cannot be approved twice!)
claimsRouter.post(
  '/:id/decision',
  requireAuth,
  requireRoles('claims_officer', 'underwriter', 'administrator'),
  asyncHandler(async (req, res) => {
    const input = decisionSchema.parse(req.body);
    const db = await getDb();

    const outcome = await db.withTransaction(async (tx) => {
      if (input.idempotencyKey) {
        const prev = await tx.query('SELECT * FROM claim_decisions WHERE idempotency_key = $1', [input.idempotencyKey]);
        if (prev.rowCount > 0) {
          return { decision: prev.rows[0], idempotentReplay: true };
        }
      }

      const cRes = await tx.query(
        `SELECT c.*, pol.coverage_limit AS policy_coverage_limit, pol.total_paid_claims AS policy_total_paid_claims,
                pol.deductible AS policy_deductible, pol.status AS policy_status,
                pol.effective_date AS policy_effective_date, pol.expiry_date AS policy_expiry_date,
                ip.user_id AS owner_user_id, ip.email AS owner_email
         FROM claims c
         JOIN policies pol ON pol.id = c.policy_id
         JOIN insured_parties ip ON ip.id = c.insured_party_id
         WHERE c.id = $1 FOR UPDATE OF c`,
        [req.params.id]
      );
      const claim = cRes.rows[0];
      if (!claim) throw notFound('Claim not found');

      if (input.decisionType === 'APPROVAL') {
        if (claim.completeness_status === 'INCOMPLETE') {
          throw conflict('Cannot approve claim with missing required evidence documents', 'INCOMPLETE_EVIDENCE');
        }
        assertValidTransition(claim.status as ClaimStatus, 'APPROVED');

        const remaining = Math.max(0, Number(claim.policy_coverage_limit) - Number(claim.policy_total_paid_claims));
        const maxPossible = Math.min(Number(claim.claimed_amount), remaining);
        const approvedAmount = input.approvedAmount ?? Math.max(0, maxPossible - Number(claim.policy_deductible));
        if (approvedAmount <= 0 || approvedAmount > remaining) {
          throw badRequest(
            `Approved amount must be greater than 0 and within remaining policy limit (${remaining.toFixed(2)})`,
            undefined,
            'INVALID_APPROVED_AMOUNT'
          );
        }

        const existingApp = await tx.query(
          `SELECT id FROM claim_decisions WHERE claim_id = $1 AND decision_type IN ('APPROVAL','APPEAL_OVERTURN')`,
          [claim.id]
        );
        if (existingApp.rowCount > 0) {
          throw conflict('Claim has already received a final approval.', 'CLAIM_ALREADY_APPROVED');
        }

        const decisionId = crypto.randomUUID();
        const dec = await tx.query(
          `INSERT INTO claim_decisions (
            id, claim_id, decision_type, outcome_status, decided_by, approved_amount, rule_version, rationale, idempotency_key
          ) VALUES ($1,$2,'APPROVAL','APPROVED',$3,$4,$5,$6,$7) RETURNING *`,
          [decisionId, claim.id, req.user!.id, approvedAmount.toFixed(2), claim.rule_version, input.rationale, input.idempotencyKey ?? null]
        );

        await tx.query(
          `UPDATE claims SET status = 'APPROVED', approved_amount = $1, version = version + 1 WHERE id = $2`,
          [approvedAmount.toFixed(2), claim.id]
        );

        await enqueueNotification(tx, {
          userId: String(claim.owner_user_id ?? ''),
          channel: 'EMAIL',
          recipient: String(claim.owner_email),
          templateCode: 'CLAIM_APPROVED',
          subject: `Claim ${claim.claim_number} approved`,
          bodyPreview: `Approved amount: $${approvedAmount.toFixed(2)}. Settlement processing will follow.`,
          idempotencyKey: `notif-claim-approved-${claim.id}`,
        });

        await recordAudit(tx, {
          actorUserId: req.user!.id,
          actorRole: req.user!.role,
          requestId: req.requestId,
          action: 'CLAIM_APPROVED',
          entityType: 'claim',
          entityId: String(claim.id),
          beforeState: { status: claim.status },
          afterState: { status: 'APPROVED', approvedAmount: approvedAmount.toFixed(2), decisionId },
        });

        return { decision: dec.rows[0], idempotentReplay: false };
      }

      // REJECTION path
      assertValidTransition(claim.status as ClaimStatus, 'REJECTED');
      const decisionId = crypto.randomUUID();
      const dec = await tx.query(
        `INSERT INTO claim_decisions (
          id, claim_id, decision_type, outcome_status, decided_by, approved_amount, rule_version, rationale, idempotency_key
        ) VALUES ($1,$2,'REJECTION','REJECTED',$3,0.00,$4,$5,$6) RETURNING *`,
        [decisionId, claim.id, req.user!.id, claim.rule_version, input.rationale, input.idempotencyKey ?? null]
      );
      await tx.query(`UPDATE claims SET status = 'REJECTED', approved_amount = 0.00, version = version + 1 WHERE id = $1`, [
        claim.id,
      ]);

      await recordAudit(tx, {
        actorUserId: req.user!.id,
        actorRole: req.user!.role,
        requestId: req.requestId,
        action: 'CLAIM_REJECTED',
        entityType: 'claim',
        entityId: String(claim.id),
        beforeState: { status: claim.status },
        afterState: { status: 'REJECTED', rationale: input.rationale },
      });

      return { decision: dec.rows[0], idempotentReplay: false };
    });

    res.status(outcome.idempotentReplay ? 200 : 201).json({
      data: outcome.decision,
      idempotentReplay: outcome.idempotentReplay,
    });
  })
);

// Appeals workflow
claimsRouter.post(
  '/:id/appeals',
  requireAuth,
  requireRoles('policyholder', 'insurance_agent', 'administrator'),
  asyncHandler(async (req, res) => {
    const input = appealSchema.parse(req.body);
    const claim = await assertClaimAccess(String(req.params.id), req.user!.id, req.user!.role);
    const db = await getDb();

    const appeal = await db.withTransaction(async (tx) => {
      const cRes = await tx.query('SELECT status FROM claims WHERE id = $1 FOR UPDATE', [claim.id]);
      const currentStatus = String(cRes.rows[0].status) as ClaimStatus;
      assertValidTransition(currentStatus, 'APPEALED');

      const appealId = crypto.randomUUID();
      const appealNumber = `APL-${new Date().getUTCFullYear()}-${crypto.randomInt(10000, 99999)}`;
      const ins = await tx.query(
        `INSERT INTO claim_appeals (
          id, claim_id, appeal_number, submitted_by, grounds, additional_evidence_summary, status, idempotency_key
        ) VALUES ($1,$2,$3,$4,$5,$6,'OPEN',$7) RETURNING *`,
        [appealId, claim.id, appealNumber, req.user!.id, input.grounds, input.additionalEvidenceSummary ?? null, input.idempotencyKey ?? null]
      );
      await tx.query(`UPDATE claims SET status = 'APPEALED', version = version + 1 WHERE id = $1`, [claim.id]);

      await recordAudit(tx, {
        actorUserId: req.user!.id,
        actorRole: req.user!.role,
        requestId: req.requestId,
        action: 'CLAIM_APPEALED',
        entityType: 'claim_appeal',
        entityId: appealId,
        afterState: { claimId: claim.id, appealNumber, status: 'OPEN' },
      });

      return ins.rows[0];
    });

    res.status(201).json({ data: appeal });
  })
);

claimsRouter.post(
  '/:id/appeals/:appealId/resolve',
  requireAuth,
  requireRoles('underwriter', 'claims_officer', 'administrator'),
  asyncHandler(async (req, res) => {
    const input = resolveAppealSchema.parse(req.body);
    const db = await getDb();

    const result = await db.withTransaction(async (tx) => {
      const aRes = await tx.query(
        'SELECT * FROM claim_appeals WHERE id = $1 AND claim_id = $2 FOR UPDATE',
        [req.params.appealId, req.params.id]
      );
      const appeal = aRes.rows[0];
      if (!appeal) throw notFound('Appeal not found');
      if (appeal.status === 'OVERTURNED' || appeal.status === 'UPHELD') {
        throw conflict(`Appeal is already resolved (${appeal.status})`);
      }

      const cRes = await tx.query('SELECT * FROM claims WHERE id = $1 FOR UPDATE', [req.params.id]);
      const claim = cRes.rows[0];

      const isOverturned = input.outcome === 'OVERTURNED';
      const targetClaimStatus: ClaimStatus = isOverturned ? 'APPROVED' : 'REJECTED';
      assertValidTransition(claim.status as ClaimStatus, targetClaimStatus);

      const approvedAmt = isOverturned ? (input.approvedAmount ?? Number(claim.claimed_amount)) : 0;
      await tx.query(
        `UPDATE claim_appeals SET status = $1, assigned_reviewer_id = $2, resolution_notes = $3, resolved_at = NOW()
         WHERE id = $4`,
        [input.outcome, req.user!.id, input.resolutionNotes, appeal.id]
      );
      await tx.query(
        `INSERT INTO claim_decisions (
          id, claim_id, decision_type, outcome_status, decided_by, approved_amount, rule_version, rationale, idempotency_key
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [
          crypto.randomUUID(),
          claim.id,
          isOverturned ? 'APPEAL_OVERTURN' : 'APPEAL_UPHOLD',
          targetClaimStatus,
          req.user!.id,
          approvedAmt.toFixed(2),
          claim.rule_version,
          input.resolutionNotes,
          input.idempotencyKey ?? null,
        ]
      );
      await tx.query(`UPDATE claims SET status = $1, approved_amount = $2, version = version + 1 WHERE id = $3`, [
        targetClaimStatus,
        approvedAmt.toFixed(2),
        claim.id,
      ]);

      await recordAudit(tx, {
        actorUserId: req.user!.id,
        actorRole: req.user!.role,
        requestId: req.requestId,
        action: `APPEAL_${input.outcome}`,
        entityType: 'claim_appeal',
        entityId: String(appeal.id),
        afterState: { claimId: claim.id, claimStatus: targetClaimStatus, approvedAmt },
      });

      const upd = await tx.query('SELECT * FROM claim_appeals WHERE id = $1', [appeal.id]);
      return upd.rows[0];
    });

    res.json({ data: result });
  })
);

// Controlled recovery path for FAILED claim workflows (Assessment 15)
claimsRouter.post(
  '/:id/recover',
  requireAuth,
  requireRoles('claims_officer', 'administrator'),
  asyncHandler(async (req, res) => {
    const db = await getDb();
    const recovered = await db.withTransaction(async (tx) => {
      const cRes = await tx.query('SELECT * FROM claims WHERE id = $1 FOR UPDATE', [req.params.id]);
      const claim = cRes.rows[0];
      if (!claim) throw notFound('Claim not found');
      assertValidTransition(claim.status as ClaimStatus, 'UNDER_REVIEW');

      const upd = await tx.query(
        `UPDATE claims SET status = 'UNDER_REVIEW', failure_reason = NULL, version = version + 1
         WHERE id = $1 RETURNING *`,
        [claim.id]
      );
      await recordAudit(tx, {
        actorUserId: req.user!.id,
        actorRole: req.user!.role,
        requestId: req.requestId,
        action: 'CLAIM_WORKFLOW_RECOVERED',
        entityType: 'claim',
        entityId: String(claim.id),
        beforeState: { status: claim.status, failureReason: claim.failure_reason },
        afterState: { status: 'UNDER_REVIEW' },
      });
      return upd.rows[0];
    });
    res.json({ data: recovered });
  })
);
