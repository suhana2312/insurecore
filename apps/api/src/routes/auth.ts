import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { Router, type Request, type Response } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { config } from '../config.js';
import { getDb } from '../db/index.js';
import { AppError, badRequest, conflict, forbidden, unauthorized } from '../errors.js';
import { requireAuth, signAccessToken, type UserRole } from '../middleware/auth.js';
import { asyncHandler } from '../middleware/errorHandler.js';
import { recordAudit } from '../services/auditService.js';
import { enqueueNotification } from '../services/integrations.js';

export const authRouter = Router();

// Pre-computed dummy bcrypt hash to equalize timing when email does not exist
const DUMMY_PASSWORD_HASH = bcrypt.hashSync('insurecore-dummy-timing-shield-value', 10);

function hashToken(raw: string): string {
  return crypto.createHash('sha256').update(raw).digest('hex');
}

function parseCookies(req: Request): Record<string, string> {
  const header = req.header('cookie');
  if (!header) return {};
  const out: Record<string, string> = {};
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = decodeURIComponent(part.slice(idx + 1).trim());
    out[key] = val;
  }
  return out;
}

export function getDashboardRouteForRole(role: UserRole): string {
  switch (role) {
    case 'policyholder':
      return '/';
    case 'insurance_agent':
      return '/quotes';
    case 'underwriter':
      return '/quotes';
    case 'claims_officer':
      return '/claims';
    case 'finance_officer':
      return '/admin';
    case 'administrator':
      return '/admin';
    default:
      return '/';
  }
}

function setSessionCookies(res: Response, refreshToken: string, maxAgeSeconds: number): string {
  const csrfToken = crypto.randomBytes(24).toString('hex');
  res.cookie(config.refreshCookieName, refreshToken, {
    httpOnly: true,
    secure: config.cookieSecure,
    sameSite: config.cookieSameSite,
    path: '/api/v1/auth',
    maxAge: maxAgeSeconds * 1000,
  });
  res.cookie(config.csrfCookieName, csrfToken, {
    httpOnly: false,
    secure: config.cookieSecure,
    sameSite: config.cookieSameSite,
    path: '/',
    maxAge: maxAgeSeconds * 1000,
  });
  return csrfToken;
}

function clearSessionCookies(res: Response): void {
  res.clearCookie(config.refreshCookieName, {
    httpOnly: true,
    secure: config.cookieSecure,
    sameSite: config.cookieSameSite,
    path: '/api/v1/auth',
  });
  res.clearCookie(config.csrfCookieName, {
    httpOnly: false,
    secure: config.cookieSecure,
    sameSite: config.cookieSameSite,
    path: '/',
  });
}

function verifyCsrfIfCookieAuth(req: Request): void {
  const cookies = parseCookies(req);
  const cookieCsrf = cookies[config.csrfCookieName];
  const headerCsrf = req.header('x-csrf-token');
  if (!cookieCsrf || !headerCsrf) {
    throw forbidden('Missing CSRF protection token for cookie session request', 'CSRF_INVALID');
  }
  const a = Buffer.from(cookieCsrf, 'utf-8');
  const b = Buffer.from(headerCsrf, 'utf-8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    throw forbidden('Invalid CSRF protection token', 'CSRF_INVALID');
  }
}

// Configurable per-IP rate limiters (also testable via AUTH_RATE_LIMIT_MAX env var)
const createAuthLimiter = (code: string, message: string, maxOverride?: number) =>
  rateLimit({
    windowMs: config.authRateLimitWindowMs,
    max: () => maxOverride ?? Number(process.env.AUTH_RATE_LIMIT_MAX || config.authRateLimitMax),
    standardHeaders: true,
    legacyHeaders: false,
    skip: () => config.nodeEnv === 'test' && process.env.ENABLE_AUTH_RATE_LIMIT_IN_TEST !== 'true',
    handler: (req, res) => {
      res.status(429).json({
        error: {
          code,
          message,
          requestId: req.requestId || 'unknown',
        },
      });
    },
  });

const loginLimiter = createAuthLimiter(
  'TOO_MANY_LOGIN_ATTEMPTS',
  'Too many login attempts from this IP. Please wait before trying again.'
);

const recoveryLimiter = createAuthLimiter(
  'TOO_MANY_RECOVERY_ATTEMPTS',
  'Too many password recovery requests. Please wait before trying again.'
);

const strongPasswordSchema = z
  .string()
  .min(8, 'Password must be at least 8 characters long')
  .max(128, 'Password is too long')
  .regex(/[A-Z]/, 'Password must include at least one uppercase letter')
  .regex(/[a-z]/, 'Password must include at least one lowercase letter')
  .regex(/[0-9]/, 'Password must include at least one number')
  .regex(/[^A-Za-z0-9]/, 'Password must include at least one special character');

// Strict schema prevents role-escalation injection (e.g., {"role": "administrator"})
const registerSchema = z
  .object({
    email: z.string().trim().email('Enter a valid email address').max(255),
    password: strongPasswordSchema,
    fullName: z.string().trim().min(2, 'Full name is required').max(160),
    dateOfBirth: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Date of birth must be YYYY-MM-DD'),
    phone: z.string().trim().min(7, 'Enter a valid phone number').max(40),
    addressLine: z.string().trim().min(3, 'Address is required').max(255),
    city: z.string().trim().min(2, 'City is required').max(100),
    state: z.string().trim().min(2, 'State is required').max(80),
    postalCode: z.string().trim().min(3, 'Postal code is required').max(20),
  })
  .strict();

const loginSchema = z.object({
  email: z.string().trim().email('Enter a valid email address').max(255),
  password: z.string().min(1, 'Password is required').max(128),
  rememberMe: z.boolean().optional().default(false),
});

const refreshSchema = z.object({
  refreshToken: z.string().min(20).optional(),
});

const forgotPasswordSchema = z.object({
  email: z.string().trim().email('Enter a valid email address').max(255),
});

const resetPasswordSchema = z
  .object({
    token: z.string().trim().min(20, 'Invalid or missing reset token'),
    password: strongPasswordSchema,
    confirmPassword: z.string().min(1, 'Please confirm your new password'),
  })
  .refine((data) => data.password === data.confirmPassword, {
    message: 'Passwords do not match',
    path: ['confirmPassword'],
  });

async function issueSession(
  userId: string,
  email: string,
  fullName: string,
  role: UserRole,
  rememberMe: boolean,
  reqIp?: string,
  userAgent?: string,
  familyId?: string
) {
  const db = await getDb();
  const accessToken = signAccessToken({ id: userId, email, fullName, role });
  const rawRefresh = crypto.randomBytes(40).toString('hex');
  const tokenId = crypto.randomUUID();
  const fam = familyId ?? crypto.randomUUID();
  const refreshTtlSec = rememberMe ? config.jwtRefreshRememberTtlSeconds : config.jwtRefreshTtlSeconds;
  const expiresAt = new Date(Date.now() + refreshTtlSec * 1000).toISOString();

  await db.query(
    `INSERT INTO refresh_tokens (id, user_id, token_hash, family_id, expires_at, remember_me, created_ip, user_agent)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [
      tokenId,
      userId,
      hashToken(rawRefresh),
      fam,
      expiresAt,
      rememberMe,
      reqIp ?? null,
      (userAgent ?? '').slice(0, 255) || null,
    ]
  );

  return { accessToken, refreshToken: rawRefresh, tokenId, expiresIn: config.jwtAccessTtlSeconds, refreshTtlSec };
}

authRouter.post(
  '/register',
  loginLimiter,
  asyncHandler(async (req, res) => {
    // Reject explicit role escalation attempts clearly
    if (req.body && typeof req.body === 'object' && 'role' in req.body) {
      throw badRequest('Self-registration cannot assign or override user roles', undefined, 'ROLE_ESCALATION_BLOCKED');
    }

    const input = registerSchema.parse(req.body);
    const emailNormalized = input.email.toLowerCase();
    const db = await getDb();
    const existing = await db.query('SELECT id FROM users WHERE LOWER(email) = LOWER($1)', [emailNormalized]);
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
        [userId, emailNormalized, passwordHash, input.fullName]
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
          emailNormalized,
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
        afterState: { email: emailNormalized, role: 'policyholder' },
      });
    });

    const session = await issueSession(
      userId,
      emailNormalized,
      input.fullName,
      'policyholder',
      false,
      req.ip,
      req.header('user-agent')
    );
    const csrfToken = setSessionCookies(res, session.refreshToken, session.refreshTtlSec);

    res.status(201).json({
      user: {
        id: userId,
        email: emailNormalized,
        fullName: input.fullName,
        role: 'policyholder',
        insuredPartyId: insuredId,
      },
      accessToken: session.accessToken,
      refreshToken: session.refreshToken,
      csrfToken,
      expiresIn: session.expiresIn,
      redirectTo: getDashboardRouteForRole('policyholder'),
    });
  })
);

authRouter.post(
  '/login',
  loginLimiter,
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
      failed_login_attempts: number;
      locked_until: string | null;
    }>(
      `SELECT id, email, password_hash, full_name, role, is_active, failed_login_attempts, locked_until
       FROM users WHERE LOWER(email) = LOWER($1)`,
      [input.email]
    );

    const user = result.rows[0];
    if (!user || !user.is_active) {
      await bcrypt.compare(input.password, DUMMY_PASSWORD_HASH);
      throw unauthorized('Invalid email or password', 'INVALID_CREDENTIALS');
    }

    // Brute-force lockout check
    if (user.locked_until && new Date(user.locked_until).getTime() > Date.now()) {
      await recordAudit(db, {
        actorUserId: user.id,
        actorRole: user.role,
        requestId: req.requestId,
        action: 'USER_LOGIN_BLOCKED_LOCKED',
        entityType: 'user',
        entityId: user.id,
        ipAddress: req.ip,
      });
      throw new AppError(
        423,
        'ACCOUNT_LOCKED',
        `Account is temporarily locked due to repeated failed sign-in attempts. Please try again later or reset your password.`
      );
    }

    const ok = await bcrypt.compare(input.password, user.password_hash);
    if (!ok) {
      const nextAttempts = Number(user.failed_login_attempts ?? 0) + 1;
      const shouldLock = nextAttempts >= config.maxFailedLoginAttempts;
      const lockUntil = shouldLock
        ? new Date(Date.now() + config.accountLockoutMinutes * 60_000).toISOString()
        : null;

      await db.query(
        `UPDATE users SET failed_login_attempts = $1, locked_until = $2 WHERE id = $3`,
        [nextAttempts, lockUntil, user.id]
      );
      await recordAudit(db, {
        actorUserId: user.id,
        actorRole: user.role,
        requestId: req.requestId,
        action: shouldLock ? 'USER_ACCOUNT_LOCKED' : 'USER_LOGIN_FAILED',
        entityType: 'user',
        entityId: user.id,
        ipAddress: req.ip,
        metadata: { failedAttempts: nextAttempts },
      });

      if (shouldLock) {
        throw new AppError(
          423,
          'ACCOUNT_LOCKED',
          `Account locked for ${config.accountLockoutMinutes} minutes due to repeated failed sign-in attempts.`
        );
      }
      throw unauthorized('Invalid email or password', 'INVALID_CREDENTIALS');
    }

    // Reset lockout counters upon valid authentication
    if (Number(user.failed_login_attempts ?? 0) > 0 || user.locked_until) {
      await db.query(`UPDATE users SET failed_login_attempts = 0, locked_until = NULL WHERE id = $1`, [user.id]);
    }

    const session = await issueSession(
      user.id,
      user.email,
      user.full_name,
      user.role,
      input.rememberMe,
      req.ip,
      req.header('user-agent')
    );
    const csrfToken = setSessionCookies(res, session.refreshToken, session.refreshTtlSec);

    await recordAudit(db, {
      actorUserId: user.id,
      actorRole: user.role,
      requestId: req.requestId,
      action: 'USER_LOGIN',
      entityType: 'user',
      entityId: user.id,
      ipAddress: req.ip,
      metadata: { rememberMe: input.rememberMe },
    });

    res.json({
      user: { id: user.id, email: user.email, fullName: user.full_name, role: user.role },
      accessToken: session.accessToken,
      refreshToken: session.refreshToken,
      csrfToken,
      rememberMe: input.rememberMe,
      expiresIn: session.expiresIn,
      redirectTo: getDashboardRouteForRole(user.role),
    });
  })
);

authRouter.post(
  '/refresh',
  asyncHandler(async (req, res) => {
    const parsed = refreshSchema.parse(req.body ?? {});
    const cookies = parseCookies(req);
    const usingCookie = !parsed.refreshToken && Boolean(cookies[config.refreshCookieName]);
    if (usingCookie) {
      verifyCsrfIfCookieAuth(req);
    }

    const rawRefresh = parsed.refreshToken || cookies[config.refreshCookieName];
    if (!rawRefresh || rawRefresh.length < 20) {
      throw unauthorized('Missing refresh token', 'INVALID_REFRESH_TOKEN');
    }

    const db = await getDb();
    const hashed = hashToken(rawRefresh);

    const found = await db.query<{
      id: string;
      user_id: string;
      family_id: string;
      expires_at: string;
      revoked_at: string | null;
      remember_me: boolean;
      email: string;
      full_name: string;
      role: UserRole;
      is_active: boolean;
    }>(
      `SELECT rt.id, rt.user_id, rt.family_id, rt.expires_at, rt.revoked_at, rt.remember_me,
              u.email, u.full_name, u.role, u.is_active
       FROM refresh_tokens rt
       JOIN users u ON u.id = rt.user_id
       WHERE rt.token_hash = $1`,
      [hashed]
    );

    const tokenRow = found.rows[0];
    if (!tokenRow || !tokenRow.is_active) {
      clearSessionCookies(res);
      throw unauthorized('Invalid refresh token', 'INVALID_REFRESH_TOKEN');
    }

    // Reuse detection: revoke entire token family if a rotated/revoked token is replayed!
    if (tokenRow.revoked_at) {
      await db.query('UPDATE refresh_tokens SET revoked_at = NOW() WHERE family_id = $1 AND revoked_at IS NULL', [
        tokenRow.family_id,
      ]);
      clearSessionCookies(res);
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
      clearSessionCookies(res);
      throw unauthorized('Refresh token expired', 'TOKEN_EXPIRED');
    }

    const session = await issueSession(
      tokenRow.user_id,
      tokenRow.email,
      tokenRow.full_name,
      tokenRow.role,
      Boolean(tokenRow.remember_me),
      req.ip,
      req.header('user-agent'),
      tokenRow.family_id
    );

    await db.query('UPDATE refresh_tokens SET revoked_at = NOW(), replaced_by_token_id = $1 WHERE id = $2', [
      session.tokenId,
      tokenRow.id,
    ]);

    const csrfToken = setSessionCookies(res, session.refreshToken, session.refreshTtlSec);

    res.json({
      user: {
        id: tokenRow.user_id,
        email: tokenRow.email,
        fullName: tokenRow.full_name,
        role: tokenRow.role,
      },
      accessToken: session.accessToken,
      refreshToken: session.refreshToken,
      csrfToken,
      expiresIn: session.expiresIn,
      redirectTo: getDashboardRouteForRole(tokenRow.role),
    });
  })
);

authRouter.post(
  '/logout',
  asyncHandler(async (req, res) => {
    const db = await getDb();
    let actorId: string | null = null;
    let actorRole = 'anonymous';

    // Support logout via Bearer access token OR HttpOnly refresh cookie
    const authHeader = req.header('authorization');
    if (authHeader && authHeader.startsWith('Bearer ')) {
      try {
        await new Promise<void>((resolve, reject) => {
          requireAuth(req, res, (err?: unknown) => (err ? reject(err) : resolve()));
        });
        actorId = req.user?.id ?? null;
        actorRole = req.user?.role ?? 'anonymous';
      } catch {
        // Fall through to cookie logout if access token already expired
      }
    }

    const cookies = parseCookies(req);
    const cookieToken = cookies[config.refreshCookieName];
    if (!actorId && cookieToken) {
      verifyCsrfIfCookieAuth(req);
      const found = await db.query<{ user_id: string; role: string }>(
        `SELECT rt.user_id, u.role FROM refresh_tokens rt JOIN users u ON u.id = rt.user_id WHERE rt.token_hash = $1`,
        [hashToken(cookieToken)]
      );
      if (found.rows[0]) {
        actorId = found.rows[0].user_id;
        actorRole = found.rows[0].role;
      }
    }

    if (actorId) {
      await db.query('UPDATE refresh_tokens SET revoked_at = NOW() WHERE user_id = $1 AND revoked_at IS NULL', [
        actorId,
      ]);
      await recordAudit(db, {
        actorUserId: actorId,
        actorRole,
        requestId: req.requestId,
        action: 'USER_LOGOUT',
        entityType: 'user',
        entityId: actorId,
        ipAddress: req.ip,
      });
    }

    clearSessionCookies(res);
    res.json({ message: 'Logged out and refresh tokens revoked' });
  })
);

authRouter.post(
  '/forgot-password',
  recoveryLimiter,
  asyncHandler(async (req, res) => {
    const input = forgotPasswordSchema.parse(req.body);
    const db = await getDb();
    const userRes = await db.query<{ id: string; email: string; role: UserRole; is_active: boolean }>(
      'SELECT id, email, role, is_active FROM users WHERE LOWER(email) = LOWER($1)',
      [input.email]
    );

    const genericMessage =
      'If an account exists for that email address, a password reset link has been sent (valid for 30 minutes).';

    const user = userRes.rows[0];
    let sandboxPayload: { sandboxResetUrl?: string; sandboxResetToken?: string; notice?: string } | undefined;

    if (user && user.is_active) {
      const rawToken = crypto.randomBytes(32).toString('hex');
      const tokenHash = hashToken(rawToken);
      const expiresAt = new Date(Date.now() + config.passwordResetTtlMinutes * 60_000).toISOString();
      const resetUrl = `${config.webAppUrl}/reset-password?token=${encodeURIComponent(rawToken)}`;

      await db.withTransaction(async (tx) => {
        await tx.query('UPDATE password_reset_tokens SET used_at = NOW() WHERE user_id = $1 AND used_at IS NULL', [
          user.id,
        ]);
        await tx.query(
          `INSERT INTO password_reset_tokens (id, user_id, token_hash, expires_at, created_ip)
           VALUES ($1,$2,$3,$4,$5)`,
          [crypto.randomUUID(), user.id, tokenHash, expiresAt, req.ip ?? null]
        );
        await enqueueNotification(tx, {
          userId: user.id,
          channel: 'EMAIL',
          recipient: user.email,
          templateCode: 'PASSWORD_RESET',
          subject: 'InsureCore Password Reset Request',
          bodyPreview: `Reset link valid for ${config.passwordResetTtlMinutes} minutes.`,
          idempotencyKey: `pwd-reset-${tokenHash.slice(0, 24)}`,
        });
        await recordAudit(tx, {
          actorUserId: user.id,
          actorRole: user.role,
          requestId: req.requestId,
          action: 'PASSWORD_RESET_REQUESTED',
          entityType: 'user',
          entityId: user.id,
          ipAddress: req.ip,
        });
      });

      // Expose sandbox preview ONLY outside staging/production (clearly labeled mocked email delivery)
      if (!config.isProdLike) {
        sandboxPayload = {
          sandboxResetToken: rawToken,
          sandboxResetUrl: resetUrl,
          notice: 'SANDBOX EMAIL MOCK: No SMTP credentials configured; reset link returned here in development only.',
        };
      }
    }

    res.json({
      message: genericMessage,
      ...(sandboxPayload ? { sandbox: sandboxPayload } : {}),
    });
  })
);

authRouter.post(
  '/reset-password',
  recoveryLimiter,
  asyncHandler(async (req, res) => {
    const input = resetPasswordSchema.parse(req.body);
    const db = await getDb();
    const tokenHash = hashToken(input.token);

    await db.withTransaction(async (tx) => {
      const found = await tx.query<{
        id: string;
        user_id: string;
        expires_at: string;
        used_at: string | null;
        role: UserRole;
      }>(
        `SELECT prt.id, prt.user_id, prt.expires_at, prt.used_at, u.role
         FROM password_reset_tokens prt
         JOIN users u ON u.id = prt.user_id
         WHERE prt.token_hash = $1 FOR UPDATE OF prt`,
        [tokenHash]
      );

      const row = found.rows[0];
      if (!row || row.used_at) {
        throw unauthorized('Invalid or already used password reset token', 'INVALID_RESET_TOKEN');
      }
      if (new Date(row.expires_at).getTime() < Date.now()) {
        throw unauthorized('Password reset token has expired. Please request a new link.', 'RESET_TOKEN_EXPIRED');
      }

      const newHash = await bcrypt.hash(input.password, 10);
      await tx.query(
        `UPDATE users
         SET password_hash = $1, password_changed_at = NOW(), failed_login_attempts = 0, locked_until = NULL
         WHERE id = $2`,
        [newHash, row.user_id]
      );
      await tx.query(`UPDATE password_reset_tokens SET used_at = NOW() WHERE user_id = $1 AND used_at IS NULL`, [
        row.user_id,
      ]);
      // Security requirement: invalidate ALL existing refresh tokens / sessions on password reset
      await tx.query(`UPDATE refresh_tokens SET revoked_at = NOW() WHERE user_id = $1 AND revoked_at IS NULL`, [
        row.user_id,
      ]);
      await recordAudit(tx, {
        actorUserId: row.user_id,
        actorRole: row.role,
        requestId: req.requestId,
        action: 'PASSWORD_RESET_COMPLETED',
        entityType: 'user',
        entityId: row.user_id,
        ipAddress: req.ip,
      });
    });

    clearSessionCookies(res);
    res.json({ message: 'Password reset successfully. All previous sessions were revoked; please sign in.' });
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
      redirectTo: getDashboardRouteForRole(req.user!.role),
    });
  })
);

const DEMO_ROLE_DIRECTORY: ReadonlyArray<{ role: UserRole; label: string; email: string }> = [
  { role: 'policyholder', label: 'Policyholder', email: 'alice@insurecore.test' },
  { role: 'insurance_agent', label: 'Insurance Agent', email: 'agent@insurecore.test' },
  { role: 'underwriter', label: 'Underwriter', email: 'underwriter@insurecore.test' },
  { role: 'claims_officer', label: 'Claims Officer', email: 'claims@insurecore.test' },
  { role: 'finance_officer', label: 'Finance Officer', email: 'finance@insurecore.test' },
  { role: 'administrator', label: 'Administrator', email: 'admin@insurecore.test' },
];

const demoLoginSchema = z.object({
  role: z.enum([
    'policyholder',
    'insurance_agent',
    'underwriter',
    'claims_officer',
    'finance_officer',
    'administrator',
  ]),
});

// Public synthetic demo-account list (only active when ENABLE_DEMO_LOGIN=true)
authRouter.get(
  '/demo-accounts',
  asyncHandler(async (_req, res) => {
    const enabled = process.env.ENABLE_DEMO_LOGIN
      ? process.env.ENABLE_DEMO_LOGIN === 'true'
      : config.enableDemoLogin;
    if (!enabled) {
      res.json({ enabled: false, accounts: [] });
      return;
    }
    res.json({
      enabled: true,
      sandbox: true,
      accounts: DEMO_ROLE_DIRECTORY.map((a) => ({
        ...a,
        redirectTo: getDashboardRouteForRole(a.role),
      })),
    });
  })
);

// Backend-controlled one-click synthetic demo sign-in (issues real JWT + HttpOnly cookie + CSRF + audit log)
// Disabled immediately in strict production by setting ENABLE_DEMO_LOGIN=false.
authRouter.post(
  '/demo-login',
  loginLimiter,
  asyncHandler(async (req, res) => {
    const enabled = process.env.ENABLE_DEMO_LOGIN
      ? process.env.ENABLE_DEMO_LOGIN === 'true'
      : config.enableDemoLogin;
    if (!enabled) {
      throw forbidden('Demo login is disabled in this environment', 'DEMO_LOGIN_DISABLED');
    }

    const { role } = demoLoginSchema.parse(req.body);
    const target = DEMO_ROLE_DIRECTORY.find((a) => a.role === role);
    if (!target) {
      throw badRequest('Unknown demo role');
    }

    const db = await getDb();
    const result = await db.query<{
      id: string;
      email: string;
      full_name: string;
      role: UserRole;
      is_active: boolean;
    }>('SELECT id, email, full_name, role, is_active FROM users WHERE LOWER(email) = LOWER($1)', [target.email]);

    const user = result.rows[0];
    if (!user || !user.is_active) {
      throw unauthorized('Demo account is not available', 'DEMO_ACCOUNT_MISSING');
    }

    const session = await issueSession(
      user.id,
      user.email,
      user.full_name,
      user.role,
      false,
      req.ip,
      req.header('user-agent')
    );
    const csrfToken = setSessionCookies(res, session.refreshToken, session.refreshTtlSec);

    await recordAudit(db, {
      actorUserId: user.id,
      actorRole: user.role,
      requestId: req.requestId,
      action: 'USER_DEMO_LOGIN',
      entityType: 'user',
      entityId: user.id,
      ipAddress: req.ip,
      metadata: { sandbox: true },
    });

    res.json({
      user: { id: user.id, email: user.email, fullName: user.full_name, role: user.role },
      accessToken: session.accessToken,
      refreshToken: session.refreshToken,
      csrfToken,
      sandbox: true,
      expiresIn: session.expiresIn,
      redirectTo: getDashboardRouteForRole(user.role),
    });
  })
);
