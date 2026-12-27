import crypto from 'node:crypto';
import type { DbExecutor } from '../db/index.js';

export interface AuditInput {
  actorUserId?: string | null;
  actorRole?: string;
  requestId?: string | null;
  action: string;
  entityType: string;
  entityId: string;
  beforeState?: unknown;
  afterState?: unknown;
  ipAddress?: string | null;
  metadata?: Record<string, unknown>;
}

const REDACT_FIELDS = ['password_hash', 'tax_id_encrypted', 'token_hash', 'sensitive_notes'];

function redactState(state: unknown): unknown {
  if (!state || typeof state !== 'object' || Array.isArray(state)) return state ?? null;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(state as Record<string, unknown>)) {
    if (REDACT_FIELDS.includes(k)) {
      out[k] = '[REDACTED]';
    } else {
      out[k] = v;
    }
  }
  return out;
}

export async function recordAudit(db: DbExecutor, input: AuditInput): Promise<void> {
  await db.query(
    `INSERT INTO audit_logs (
      id, actor_user_id, actor_role, request_id, action, entity_type, entity_id,
      before_state, after_state, ip_address, metadata
    ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9::jsonb,$10,$11::jsonb)`,
    [
      crypto.randomUUID(),
      input.actorUserId ?? null,
      input.actorRole ?? 'system',
      input.requestId ?? null,
      input.action,
      input.entityType,
      input.entityId,
      input.beforeState !== undefined ? JSON.stringify(redactState(input.beforeState)) : null,
      input.afterState !== undefined ? JSON.stringify(redactState(input.afterState)) : null,
      input.ipAddress ?? null,
      JSON.stringify(input.metadata ?? {}),
    ]
  );
}
