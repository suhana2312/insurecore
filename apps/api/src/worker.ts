import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { closeDb, getDb, type DbClient } from './db/index.js';
import { logger } from './logger.js';
import { recordAudit } from './services/auditService.js';
import { readDocumentFile } from './services/integrations.js';

/**
 * Retry-safe idempotent background job worker (Assessments 08 & 09).
 * Handles DOCUMENT_SCAN_AND_VERIFY and CLAIM_INTAKE_NOTIFICATION jobs with exponential backoff + DLQ.
 */
export async function processNextJobs(db?: DbClient, batchSize = 10): Promise<number> {
  const client = db ?? (await getDb());
  let processed = 0;

  for (let i = 0; i < batchSize; i++) {
    const job = await client.withTransaction(async (tx) => {
      const picked = await tx.query<{
        id: string;
        job_type: string;
        payload: Record<string, unknown>;
        attempts: number;
        max_attempts: number;
      }>(
        `SELECT id, job_type, payload, attempts, max_attempts
         FROM background_jobs
         WHERE status IN ('QUEUED', 'RETRYING') AND next_run_at <= NOW()
         ORDER BY created_at ASC
         LIMIT 1
         FOR UPDATE`
      );
      const row = picked.rows[0];
      if (!row) return null;
      await tx.query(
        `UPDATE background_jobs SET status = 'RUNNING', attempts = attempts + 1 WHERE id = $1`,
        [row.id]
      );
      return { ...row, attempts: row.attempts + 1 };
    });

    if (!job) break;

    try {
      if (job.job_type === 'DOCUMENT_SCAN_AND_VERIFY') {
        const storageKey = String(job.payload.storageKey ?? '');
        const expectedHash = String(job.payload.sha256 ?? '');
        const docId = String(job.payload.documentId ?? '');
        const fileBuf = readDocumentFile(storageKey);

        if (!fileBuf) {
          throw new Error(`Document file missing in storage: ${storageKey}`);
        }
        const actualHash = crypto.createHash('sha256').update(fileBuf).digest('hex');
        const scanStatus = actualHash === expectedHash ? 'CLEAN' : 'QUARANTINED';

        await client.query(
          `UPDATE claim_documents SET scan_status = $1, verification_status = $2 WHERE id = $3`,
          [scanStatus, scanStatus === 'CLEAN' ? 'VERIFIED' : 'REJECTED', docId]
        );
        await recordAudit(client, {
          actorRole: 'document_worker',
          action: 'DOCUMENT_SCAN_COMPLETED',
          entityType: 'claim_document',
          entityId: docId,
          afterState: { scanStatus, checksumMatch: actualHash === expectedHash },
        });
      } else if (job.job_type === 'CLAIM_INTAKE_NOTIFICATION') {
        await recordAudit(client, {
          actorRole: 'document_worker',
          action: 'CLAIM_INTAKE_JOB_COMPLETED',
          entityType: 'claim',
          entityId: String(job.payload.claimId ?? ''),
          afterState: { claimNumber: job.payload.claimNumber },
        });
      } else {
        throw new Error(`Unknown job type: ${job.job_type}`);
      }

      await client.query(
        `UPDATE background_jobs SET status = 'SUCCEEDED', completed_at = NOW(), last_error = NULL WHERE id = $1`,
        [job.id]
      );
      processed += 1;
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      const isDead = job.attempts >= job.max_attempts;
      const backoffSec = Math.min(300, Math.pow(2, job.attempts) * 5);

      await client.query(
        `UPDATE background_jobs
         SET status = $1, last_error = $2, next_run_at = NOW() + ($3 || ' seconds')::interval
         WHERE id = $4`,
        [isDead ? 'DEAD_LETTER' : 'RETRYING', errMsg.slice(0, 500), String(backoffSec), job.id]
      );
      logger.warn('background_job_failed', { jobId: job.id, jobType: job.job_type, attempts: job.attempts, status: isDead ? 'DEAD_LETTER' : 'RETRYING', error: errMsg });
    }
  }

  return processed;
}

const isCli = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isCli) {
  let stopping = false;
  process.on('SIGINT', () => { stopping = true; });
  process.on('SIGTERM', () => { stopping = true; });

  const loop = async () => {
    logger.info('InsureCore document worker started');
    while (!stopping) {
      try {
        const count = await processNextJobs();
        if (count === 0) {
          await new Promise((r) => setTimeout(r, 3000));
        }
      } catch (err) {
        logger.error('worker_loop_error', { error: err instanceof Error ? err.message : String(err) });
        await new Promise((r) => setTimeout(r, 5000));
      }
    }
    await closeDb();
    logger.info('InsureCore document worker stopped cleanly');
  };

  loop();
}
