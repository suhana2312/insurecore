import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { Router } from 'express';
import { z } from 'zod';
import { config } from '../config.js';
import { getDb } from '../db/index.js';
import { conflict, unauthorized } from '../errors.js';
import { requireAuth, signAccessToken, type UserRole } from '../middleware/auth.js';
import { asyncHandler } from '../middleware/errorHandler.js';
import { recordAudit } from '../services/auditService.js';

export const authRouter = Router();

function hashToken(raw: string): string {
  return crypto.createHash('sha256').update(raw).digest('hex');
}

const registerSchema = z.object({
  email: z.string().email().max(255),
  password: z.string().min(8).max(128),
  fullName: z.string().min(2).max(160),
  dateOfBirth: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  phone: z.string().min(7).max(40),
  addressLine: z.string().min(3).max(255),
  city: z.string().min(2).max(100),
  state: z.string().min(2).max(80),
  postalCode: z.string().min(3).max(20),
});

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

const refreshSchema = z.object({
  refreshToken: z.string().min(20),
});

async function issueSession(
  userId: string,
  email: string,
  fullName: string,
  role: UserRole,
  reqIp?: string,
  userAgent?: string,
  familyId?: string
) {
  const db = await getDb();
  const accessToken = signAccessToken({ id: userId, email, fullName, role });
  const rawRefresh = crypto.randomBytes(40).toString('hex');
  const tokenId = crypto.randomUUID();
  const fam = familyId ?? crypto.randomUUID();
  const expiresAt = new Date(Date.now() + config.jwtRefreshTtlSeconds * 1000).toISOString();

  await db.query(
    `INSERT INTO refresh_tokens (id, user_id, token_hash, family_id, expires_at, created_ip, user_agent)
     VALUES ($1,$2,$3,$4,$5,$6,$7)`,
    [tokenId, userId, hashToken(rawRefresh), fam, expiresAt, reqIp ?? null, (userAgent ?? '').slice(0, 255) || null]
  );

  return { accessToken, refreshToken: rawRefresh, tokenId, expiresIn: config.jwtAccessTtlSeconds };
}

authRouter.post(
  '/register',
  asyncHandler(async (req, res) => {
    const input = registerSchema.parse(req.body);
    const db = await getDb();
    const existing = await db.query('SELECT id FROM users WHERE LOWER(email) = LOWER($1)', [input.email]);
    if (existing.rowCount > 0) {
      throw conflict('An account with this email already exists', 'EMAIL_EXISTS');
    }

    const userId = crypto.randomUUID();
    const insuredId = crypto.randomUUID();
    const passwordHash = await bcrypt.hash(input.password, 10);
    const syntheticLast4 = String(crypto.randomInt(1000, 9999));

    await db.withTransaction(async (tx) => {
      await tx.query(
        `INSERT INTO users (id, email, password_hash, full_name, role) VALUES ($1,$2,$3,$4,'policyholder')`,
        [userId, input.email.toLowerCase(), passwordHash, input.fullName]
      );
      await tx.query(
        `INSERT INTO insured_parties (
          id, user_id, full_name, date_of_birth, email, phone, address_line, city, state, postal_code,
          tax_id_masked, tax_id_encrypted, kyc_status, risk_tier
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'PENDING','STANDARD')`,
        [
          insuredId,
          userId,
          input.fullName,
          input.dateOfBirth,
          input.email.toLowerCase(),
          input.phone,
          input.addressLine,
          input.city,
          input.state,
          input.postalCode,
          `***-**-${syntheticLast4}`,
          `enc:syn:${insuredId.slice(0, 8)}-${syntheticLast4}`,
        ]
      );
      await recordAudit(tx, {
        actorUserId: userId,
        actorRole: 'policyholder',
        requestId: req.requestId,
        action: 'USER_REGISTERED',
        entityType: 'user',
        entityId: userId,
        ipAddress: req.ip,
        afterState: { email: input.email.toLowerCase(), role: 'policyholder' },
      });
    });

    const session = await issueSession(userId, input.email.toLowerCase(), input.fullName, 'policyholder', req.ip, req.header('user-agent'));
    res.status(201).json({
      user: { id: userId, email: input.email.toLowerCase(), fullName: input.fullName, role: 'policyholder', insuredPartyId: insuredId },
      accessToken: session.accessToken,
      refreshToken: session.refreshToken,
      expiresIn: session.expiresIn,
    });
  })
);

authRouter.post(
  '/login',
  asyncHandler(async (req, res) => {
    const input = loginSchema.parse(req.body);
    const db = await getDb();
    const result = await db.query<{
      id: string;
      email: string;
      password_hash: string;
      full_name: string;
      role: UserRole;
      is_active: boolean;
    }>('SELECT id, email, password_hash, full_name, role, is_active FROM users WHERE LOWER(email) = LOWER($1)', [input.email]);

    const user = result.rows[0];
    if (!user || !user.is_active) {
      throw unauthorized('Invalid email or password', 'INVALID_CREDENTIALS');
    }
    const ok = await bcrypt.compare(input.password, user.password_hash);
    if (!ok) {
      throw unauthorized('Invalid email or password', 'INVALID_CREDENTIALS');
    }

    const session = await issueSession(user.id, user.email, user.full_name, user.role, req.ip, req.header('user-agent'));
    await recordAudit(db, {
      actorUserId: user.id,
      actorRole: user.role,
      requestId: req.requestId,
      action: 'USER_LOGIN',
      entityType: 'user',
      entityId: user.id,
      ipAddress: req.ip,
    });

    res.json({
      user: { id: user.id, email: user.email, fullName: user.full_name, role: user.role },
      accessToken: session.accessToken,
      refreshToken: session.refreshToken,
      expiresIn: session.expiresIn,
    });
  })
);

authRouter.post(
  '/refresh',
  asyncHandler(async (req, res) => {
    const { refreshToken } = refreshSchema.parse(req.body);
    const db = await getDb();
    const hashed = hashToken(refreshToken);

    const found = await db.query<{
      id: string;
      user_id: string;
      family_id: string;
      expires_at: string;
      revoked_at: string | null;
      email: string;
      full_name: string;
      role: UserRole;
      is_active: boolean;
    }>(
      `SELECT rt.id, rt.user_id, rt.family_id, rt.expires_at, rt.revoked_at,
              u.email, u.full_name, u.role, u.is_active
       FROM refresh_tokens rt
       JOIN users u ON u.id = rt.user_id
       WHERE rt.token_hash = $1`,
      [hashed]
    );

    const tokenRow = found.rows[0];
    if (!tokenRow || !tokenRow.is_active) {
      throw unauthorized('Invalid refresh token', 'INVALID_REFRESH_TOKEN');
    }

    // Reuse detection: revoke entire token family if a rotated/revoked token is replayed!
    if (tokenRow.revoked_at) {
      await db.query('UPDATE refresh_tokens SET revoked_at = NOW() WHERE family_id = $1 AND revoked_at IS NULL', [
        tokenRow.family_id,
      ]);
      await recordAudit(db, {
        actorUserId: tokenRow.user_id,
        actorRole: tokenRow.role,
        requestId: req.requestId,
        action: 'REFRESH_TOKEN_REUSE_DETECTED',
        entityType: 'refresh_token',
        entityId: tokenRow.id,
        ipAddress: req.ip,
      });
      throw unauthorized('Refresh token reuse detected; session revoked', 'TOKEN_REVOKED');
    }

    if (new Date(tokenRow.expires_at).getTime() < Date.now()) {
      throw unauthorized('Refresh token expired', 'TOKEN_EXPIRED');
    }

    const session = await issueSession(
      tokenRow.user_id,
      tokenRow.email,
      tokenRow.full_name,
      tokenRow.role,
      req.ip,
      req.header('user-agent'),
      tokenRow.family_id
    );

    await db.query('UPDATE refresh_tokens SET revoked_at = NOW(), replaced_by_token_id = $1 WHERE id = $2', [
      session.tokenId,
      tokenRow.id,
    ]);

    res.json({
      accessToken: session.accessToken,
      refreshToken: session.refreshToken,
      expiresIn: session.expiresIn,
    });
  })
);

authRouter.post(
  '/logout',
  requireAuth,
  asyncHandler(async (req, res) => {
    const db = await getDb();
    await db.query('UPDATE refresh_tokens SET revoked_at = NOW() WHERE user_id = $1 AND revoked_at IS NULL', [
      req.user!.id,
    ]);
    await recordAudit(db, {
      actorUserId: req.user!.id,
      actorRole: req.user!.role,
      requestId: req.requestId,
      action: 'USER_LOGOUT',
      entityType: 'user',
      entityId: req.user!.id,
      ipAddress: req.ip,
    });
    res.json({ message: 'Logged out and refresh tokens revoked' });
  })
);

authRouter.get(
  '/me',
  requireAuth,
  asyncHandler(async (req, res) => {
    const db = await getDb();
    const ipRes = await db.query('SELECT id, kyc_status, risk_tier FROM insured_parties WHERE user_id = $1', [req.user!.id]);
    res.json({
      user: {
        ...req.user,
        insuredParty: ipRes.rows[0] ?? null,
      },
    });
  })
);
