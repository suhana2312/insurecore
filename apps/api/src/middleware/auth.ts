import type { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import { config } from '../config.js';
import { forbidden, unauthorized } from '../errors.js';

export type UserRole =
  | 'policyholder'
  | 'insurance_agent'
  | 'underwriter'
  | 'claims_officer'
  | 'finance_officer'
  | 'administrator';

export interface AuthUser {
  id: string;
  email: string;
  role: UserRole;
  fullName: string;
}

declare global {
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

export function signAccessToken(user: AuthUser): string {
  return jwt.sign(
    { sub: user.id, email: user.email, role: user.role, fullName: user.fullName, typ: 'access' },
    config.jwtAccessSecret,
    { expiresIn: config.jwtAccessTtlSeconds }
  );
}

export function requireAuth(req: Request, _res: Response, next: NextFunction): void {
  const header = req.header('authorization');
  if (!header || !header.startsWith('Bearer ')) {
    next(unauthorized('Missing Bearer access token'));
    return;
  }
  const token = header.slice('Bearer '.length).trim();
  try {
    const decoded = jwt.verify(token, config.jwtAccessSecret) as {
      sub: string;
      email: string;
      role: UserRole;
      fullName: string;
      typ?: string;
    };
    if (decoded.typ !== 'access' || !decoded.sub || !decoded.role) {
      next(unauthorized('Invalid access token type'));
      return;
    }
    req.user = {
      id: decoded.sub,
      email: decoded.email,
      role: decoded.role,
      fullName: decoded.fullName,
    };
    next();
  } catch {
    next(unauthorized('Access token is invalid or expired'));
  }
}

export function requireRoles(...allowed: UserRole[]) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.user) {
      next(unauthorized());
      return;
    }
    if (!allowed.includes(req.user.role)) {
      next(forbidden(`Role '${req.user.role}' is not permitted to perform this action`));
      return;
    }
    next();
  };
}

export const STAFF_ROLES: UserRole[] = [
  'underwriter',
  'claims_officer',
  'finance_officer',
  'administrator',
];

export function canAccessDocumentClassification(role: UserRole, classification: string): boolean {
  if (role === 'administrator') return true;
  if (classification === 'RESTRICTED_MEDICAL') {
    return role === 'claims_officer' || role === 'policyholder';
  }
  if (classification === 'RESTRICTED_FINANCIAL') {
    return role === 'finance_officer' || role === 'claims_officer' || role === 'policyholder';
  }
  return true;
}

export function maskInsuredParty<T extends Record<string, unknown>>(row: T, viewerRole: UserRole): T {
  const copy: Record<string, unknown> = { ...row };
  // Never expose encrypted/internal tax ID blob in API responses
  delete copy.tax_id_encrypted;
  if (viewerRole === 'policyholder' || viewerRole === 'insurance_agent') {
    if (typeof copy.bank_routing_masked === 'string') {
      copy.bank_routing_masked = '****REDACTED';
    }
  }
  return copy as T;
}

export function maskAssessment<T extends Record<string, unknown>>(row: T, viewerRole: UserRole): T {
  const copy: Record<string, unknown> = { ...row };
  if (viewerRole === 'policyholder' || viewerRole === 'insurance_agent') {
    delete copy.sensitive_notes;
  }
  return copy as T;
}
