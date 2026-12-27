import { conflict } from '../errors.js';

export type ClaimStatus =
  | 'DRAFT'
  | 'SUBMITTED'
  | 'INCOMPLETE'
  | 'UNDER_REVIEW'
  | 'APPROVED'
  | 'REJECTED'
  | 'APPEALED'
  | 'SETTLEMENT_PENDING'
  | 'SETTLED'
  | 'CLOSED'
  | 'FAILED';

const ALLOWED_TRANSITIONS: Record<ClaimStatus, ClaimStatus[]> = {
  DRAFT: ['SUBMITTED'],
  SUBMITTED: ['INCOMPLETE', 'UNDER_REVIEW', 'FAILED'],
  INCOMPLETE: ['SUBMITTED', 'UNDER_REVIEW', 'CLOSED'],
  UNDER_REVIEW: ['INCOMPLETE', 'APPROVED', 'REJECTED', 'FAILED'],
  APPROVED: ['SETTLEMENT_PENDING', 'SETTLED', 'FAILED'],
  REJECTED: ['APPEALED', 'CLOSED'],
  APPEALED: ['APPROVED', 'REJECTED', 'CLOSED'],
  SETTLEMENT_PENDING: ['SETTLED', 'FAILED'],
  SETTLED: ['CLOSED'],
  CLOSED: [],
  FAILED: ['UNDER_REVIEW', 'SETTLEMENT_PENDING', 'CLOSED'],
};

export function assertValidTransition(from: ClaimStatus, to: ClaimStatus): void {
  const allowed = ALLOWED_TRANSITIONS[from] ?? [];
  if (!allowed.includes(to)) {
    throw conflict(
      `Invalid claim state transition from ${from} to ${to}`,
      'INVALID_STATE_TRANSITION',
      { from, to, allowed }
    );
  }
}

export function evaluateCompleteness(
  requiredEvidenceTypes: string[],
  uploadedDocumentTypes: string[]
): { complete: boolean; missing: string[] } {
  const uploaded = new Set(uploadedDocumentTypes.map((d) => d.trim().toUpperCase()));
  const missing = requiredEvidenceTypes
    .map((r) => r.trim().toUpperCase())
    .filter((reqType) => !uploaded.has(reqType));
  return { complete: missing.length === 0, missing };
}
