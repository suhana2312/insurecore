import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';
import type { DbExecutor } from '../db/index.js';
import { unauthorized } from '../errors.js';

// 1. Webhook HMAC-SHA256 verification with replay protection (Assessment 08)
export function signWebhookPayload(rawBody: string, timestamp: string, secret: string): string {
  const signedPayload = `${timestamp}.${rawBody}`;
  return crypto.createHmac('sha256', secret).update(signedPayload).digest('hex');
}

export function verifyWebhookSignature(
  rawBody: string,
  signatureHeader: string | undefined,
  timestampHeader: string | undefined,
  secret: string
): void {
  if (!signatureHeader || !timestampHeader) {
    throw unauthorized('Missing webhook signature or timestamp header', 'INVALID_WEBHOOK_SIGNATURE');
  }
  const tsNum = Number(timestampHeader);
  if (!Number.isFinite(tsNum)) {
    throw unauthorized('Invalid webhook timestamp format', 'INVALID_WEBHOOK_TIMESTAMP');
  }
  const nowSec = Math.floor(Date.now() / 1000);
  if (Math.abs(nowSec - tsNum) > config.webhookMaxSkewSeconds) {
    throw unauthorized('Webhook timestamp outside allowed replay window', 'WEBHOOK_TIMESTAMP_EXPIRED');
  }

  const provided = signatureHeader.startsWith('sha256=') ? signatureHeader.slice(7) : signatureHeader;
  const expected = signWebhookPayload(rawBody, timestampHeader, secret);
  const a = Buffer.from(provided, 'hex');
  const b = Buffer.from(expected, 'hex');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    throw unauthorized('Webhook HMAC signature verification failed', 'INVALID_WEBHOOK_SIGNATURE');
  }
}

// 2. Object storage adapter (local safe storage + signed URL tokens, S3-ready contract)
export function saveDocumentFile(storageKey: string, content: Buffer): { sha256: string; fullPath: string } {
  const safeKey = path.basename(storageKey).replace(/[^a-zA-Z0-9._-]/g, '_');
  fs.mkdirSync(config.storageDir, { recursive: true });
  const fullPath = path.resolve(config.storageDir, safeKey);
  if (!fullPath.startsWith(config.storageDir)) {
    throw new Error('Invalid storage path traversal attempt');
  }
  fs.writeFileSync(fullPath, content);
  const sha256 = crypto.createHash('sha256').update(content).digest('hex');
  return { sha256, fullPath };
}

export function readDocumentFile(storageKey: string): Buffer | null {
  const safeKey = path.basename(storageKey).replace(/[^a-zA-Z0-9._-]/g, '_');
  const fullPath = path.resolve(config.storageDir, safeKey);
  if (!fullPath.startsWith(config.storageDir) || !fs.existsSync(fullPath)) return null;
  return fs.readFileSync(fullPath);
}

export function createSignedDocumentToken(documentId: string, userId: string): { token: string; expiresAt: number } {
  const expiresAt = Math.floor(Date.now() / 1000) + config.storageUrlTtlSeconds;
  const payload = `${documentId}.${userId}.${expiresAt}`;
  const sig = crypto.createHmac('sha256', config.storageSigningSecret).update(payload).digest('hex');
  return { token: `${expiresAt}.${sig}`, expiresAt };
}

export function verifySignedDocumentToken(documentId: string, userId: string, token: string): boolean {
  const parts = token.split('.');
  if (parts.length !== 2) return false;
  const [expStr, sig] = parts;
  const exp = Number(expStr);
  if (!Number.isFinite(exp) || exp < Math.floor(Date.now() / 1000)) return false;
  const payload = `${documentId}.${userId}.${expStr}`;
  const expected = crypto.createHmac('sha256', config.storageSigningSecret).update(payload).digest('hex');
  const a = Buffer.from(sig, 'hex');
  const b = Buffer.from(expected, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// 3. Sandbox Email / SMS notification logger (redacts recipient in storage)
function maskRecipient(recipient: string): string {
  if (recipient.includes('@')) {
    const [local, domain] = recipient.split('@');
    return `${local.slice(0, 2)}***@${domain}`;
  }
  return `***${recipient.slice(-4)}`;
}

export async function enqueueNotification(
  db: DbExecutor,
  params: {
    userId?: string | null;
    channel: 'EMAIL' | 'SMS';
    recipient: string;
    templateCode: string;
    subject: string;
    bodyPreview: string;
    idempotencyKey?: string;
  }
): Promise<void> {
  await db.query(
    `INSERT INTO notifications (
      id, user_id, channel, recipient_masked, template_code, subject, body_preview, status, idempotency_key
    ) VALUES ($1,$2,$3,$4,$5,$6,$7,'SENT',$8)
    ON CONFLICT (idempotency_key) DO NOTHING`,
    [
      crypto.randomUUID(),
      params.userId ?? null,
      params.channel,
      maskRecipient(params.recipient),
      params.templateCode,
      params.subject,
      params.bodyPreview.slice(0, 240),
      params.idempotencyKey ?? null,
    ]
  );
}

// 4. Retry-safe idempotent background job queue
export async function enqueueJob(
  db: DbExecutor,
  jobType: string,
  idempotencyKey: string,
  payload: Record<string, unknown>,
  maxAttempts = 3
): Promise<void> {
  await db.query(
    `INSERT INTO background_jobs (id, job_type, idempotency_key, payload, status, max_attempts)
     VALUES ($1,$2,$3,$4::jsonb,'QUEUED',$5)
     ON CONFLICT (idempotency_key) DO NOTHING`,
    [crypto.randomUUID(), jobType, idempotencyKey, JSON.stringify(payload), maxAttempts]
  );
}
