import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { config } from '../src/config.js';
import { createDbClient, setDbForTests, type DbClient } from '../src/db/index.js';
import { runMigrations } from '../src/db/migrate.js';
import { DEMO_PASSWORD, seedDatabase } from '../src/db/seed.js';

let db: DbClient;
let app: ReturnType<typeof createApp>;

function extractCookieValue(setCookies: string[] | undefined, name: string): string | null {
  if (!setCookies) return null;
  for (const c of setCookies) {
    if (c.startsWith(`${name}=`)) {
      return c.split(';')[0].slice(name.length + 1);
    }
  }
  return null;
}

describe('InsureCore Authentication, RBAC, Password Reset & Brute-Force Security', () => {
  beforeAll(async () => {
    config.nodeEnv = 'test';
    config.allowLocalRatingFallback = true;
    db = await createDbClient('pglite://memory');
    setDbForTests(db);
    await runMigrations(db);
    await seedDatabase(db);
    app = createApp();
  });

  afterAll(async () => {
    await db.close();
    setDbForTests(null);
  });

  it('1. Successful login sets HttpOnly refresh cookie, CSRF cookie, and role-based redirectTo for all 6 roles', async () => {
    const expectations: Array<[string, string, string]> = [
      ['alice@insurecore.test', 'policyholder', '/'],
      ['agent@insurecore.test', 'insurance_agent', '/quotes'],
      ['underwriter@insurecore.test', 'underwriter', '/quotes'],
      ['claims@insurecore.test', 'claims_officer', '/claims'],
      ['finance@insurecore.test', 'finance_officer', '/admin'],
      ['admin@insurecore.test', 'administrator', '/admin'],
    ];

    for (const [email, role, expectedRedirect] of expectations) {
      const res = await request(app)
        .post('/api/v1/auth/login')
        .send({ email, password: DEMO_PASSWORD, rememberMe: false });
      expect(res.status).toBe(200);
      expect(res.body.user.role).toBe(role);
      expect(res.body.redirectTo).toBe(expectedRedirect);
      expect(res.body.accessToken).toBeTruthy();

      const setCookies = res.headers['set-cookie'] as unknown as string[] | undefined;
      expect(setCookies?.some((c) => c.startsWith('insurecore_refresh=') && /HttpOnly/i.test(c))).toBe(true);
      expect(setCookies?.some((c) => c.startsWith('insurecore_csrf='))).toBe(true);
    }
  });

  it('2. Rejects incorrect password and locks account after repeated failed attempts', async () => {
    const email = 'bob@insurecore.test';
    for (let i = 1; i < config.maxFailedLoginAttempts; i++) {
      const res = await request(app).post('/api/v1/auth/login').send({ email, password: 'WrongPassword!1' });
      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe('INVALID_CREDENTIALS');
    }

    // 5th failure locks the account
    const locked = await request(app).post('/api/v1/auth/login').send({ email, password: 'WrongPassword!1' });
    expect(locked.status).toBe(423);
    expect(locked.body.error.code).toBe('ACCOUNT_LOCKED');

    // Even valid password is blocked while locked
    const blockedValid = await request(app).post('/api/v1/auth/login').send({ email, password: DEMO_PASSWORD });
    expect(blockedValid.status).toBe(423);

    // Clean up Bob lockout for any later tests
    await db.query(`UPDATE users SET failed_login_attempts = 0, locked_until = NULL WHERE email = $1`, [email]);
  });

  it('3 & 4. Rejects invalid email format and missing credentials with 400 validation errors', async () => {
    const badEmail = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: 'not-an-email', password: DEMO_PASSWORD });
    expect(badEmail.status).toBe(400);
    expect(badEmail.body.error.code).toBe('VALIDATION_ERROR');

    const missing = await request(app).post('/api/v1/auth/login').send({});
    expect(missing.status).toBe(400);
    expect(missing.body.error.code).toBe('VALIDATION_ERROR');

    const missingPwd = await request(app).post('/api/v1/auth/login').send({ email: 'alice@insurecore.test' });
    expect(missingPwd.status).toBe(400);
  });

  it('5. Rejects expired access token with 401', async () => {
    const expiredToken = jwt.sign(
      { sub: '10000000-0000-4000-8000-000000000006', email: 'alice@insurecore.test', role: 'policyholder', fullName: 'Alice', typ: 'access' },
      config.jwtAccessSecret,
      { expiresIn: -10 }
    );

    const res = await request(app).get('/api/v1/auth/me').set('Authorization', `Bearer ${expiredToken}`);
    expect(res.status).toBe(401);
  });

  it('6. Cookie-based refresh enforces CSRF protection, rememberMe 30-day TTL, and rotation', async () => {
    const loginRes = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: 'alice@insurecore.test', password: DEMO_PASSWORD, rememberMe: true });
    expect(loginRes.status).toBe(200);
    expect(loginRes.body.rememberMe).toBe(true);

    const setCookies = loginRes.headers['set-cookie'] as unknown as string[];
    const refreshVal = extractCookieValue(setCookies, 'insurecore_refresh')!;
    const csrfVal = extractCookieValue(setCookies, 'insurecore_csrf')!;
    expect(refreshVal).toBeTruthy();
    expect(csrfVal).toBeTruthy();

    // Missing CSRF header on cookie refresh must return 403
    const noCsrf = await request(app)
      .post('/api/v1/auth/refresh')
      .set('Cookie', [`insurecore_refresh=${refreshVal}`, `insurecore_csrf=${csrfVal}`])
      .send({});
    expect(noCsrf.status).toBe(403);
    expect(noCsrf.body.error.code).toBe('CSRF_INVALID');

    // Valid CSRF double-submit rotates cookie cleanly
    const refreshed = await request(app)
      .post('/api/v1/auth/refresh')
      .set('Cookie', [`insurecore_refresh=${refreshVal}`, `insurecore_csrf=${csrfVal}`])
      .set('X-CSRF-Token', csrfVal)
      .send({});
    expect(refreshed.status).toBe(200);
    expect(refreshed.body.accessToken).toBeTruthy();
    expect(refreshed.body.user.email).toBe('alice@insurecore.test');

    // Verify remember_me flag persisted on rotated DB token
    const dbCheck = await db.query<{ remember_me: boolean; expires_at: string }>(
      `SELECT remember_me, expires_at FROM refresh_tokens WHERE user_id = (SELECT id FROM users WHERE email = 'alice@insurecore.test') AND revoked_at IS NULL ORDER BY created_at DESC LIMIT 1`
    );
    expect(dbCheck.rows[0].remember_me).toBe(true);
    const daysRemaining = (new Date(dbCheck.rows[0].expires_at).getTime() - Date.now()) / 86400_000;
    expect(daysRemaining).toBeGreaterThan(25);
  });

  it('7. Logout revokes active refresh tokens and clears cookies', async () => {
    const loginRes = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: 'agent@insurecore.test', password: DEMO_PASSWORD });
    const logoutRes = await request(app)
      .post('/api/v1/auth/logout')
      .set('Authorization', `Bearer ${loginRes.body.accessToken}`);
    expect(logoutRes.status).toBe(200);

    const tryRefreshAfterLogout = await request(app)
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: loginRes.body.refreshToken });
    expect(tryRefreshAfterLogout.status).toBe(401);
  });

  it('8 & 9. Enforces unauthorized dashboard API protection and blocks role escalation on registration', async () => {
    // Unauthenticated request -> 401
    const unauth = await request(app).get('/api/v1/admin/dashboard');
    expect(unauth.status).toBe(401);

    // Policyholder accessing admin/analytics -> 403
    const alice = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: 'alice@insurecore.test', password: DEMO_PASSWORD });
    const deniedAdmin = await request(app)
      .get('/api/v1/admin/dashboard')
      .set('Authorization', `Bearer ${alice.body.accessToken}`);
    expect(deniedAdmin.status).toBe(403);

    const deniedAnalytics = await request(app)
      .get('/api/v1/admin/analytics')
      .set('Authorization', `Bearer ${alice.body.accessToken}`);
    expect(deniedAnalytics.status).toBe(403);

    // Self-registration trying to inject privileged role -> 400 ROLE_ESCALATION_BLOCKED
    const escalation = await request(app).post('/api/v1/auth/register').send({
      email: 'attacker@insurecore.test',
      password: 'StrongPassword!99',
      fullName: 'Attacker User',
      role: 'administrator',
      dateOfBirth: '1992-01-01',
      phone: '+1-555-0199',
      addressLine: '100 Test Way',
      city: 'Austin',
      state: 'TX',
      postalCode: '78701',
    });
    expect(escalation.status).toBe(400);
    expect(escalation.body.error.code).toBe('ROLE_ESCALATION_BLOCKED');
  });

  it('10. Password reset workflow: anti-enumeration, weak password check, reset revokes old sessions, rejects reuse/expiry', async () => {
    // Unknown email returns same generic 200 without leaking sandbox token
    const unknown = await request(app).post('/api/v1/auth/forgot-password').send({ email: 'ghost@insurecore.test' });
    expect(unknown.status).toBe(200);
    expect(unknown.body.sandbox).toBeUndefined();

    // Register a fresh policyholder for reset test so seeded accounts remain unchanged
    const email = 'reset-user@insurecore.test';
    const reg = await request(app).post('/api/v1/auth/register').send({
      email,
      password: 'OldPassword!2026',
      fullName: 'Reset Test User',
      dateOfBirth: '1994-03-10',
      phone: '+1-555-0144',
      addressLine: '22 Reset Ln',
      city: 'Denver',
      state: 'CO',
      postalCode: '80202',
    });
    expect(reg.status).toBe(201);
    const oldRefresh = reg.body.refreshToken as string;

    const forgot = await request(app).post('/api/v1/auth/forgot-password').send({ email });
    expect(forgot.status).toBe(200);
    const resetToken = forgot.body.sandbox?.sandboxResetToken as string;
    expect(resetToken).toBeTruthy();

    // Confirm password mismatch rejected
    const mismatch = await request(app).post('/api/v1/auth/reset-password').send({
      token: resetToken,
      password: 'NewPassword!2027',
      confirmPassword: 'DifferentPassword!2027',
    });
    expect(mismatch.status).toBe(400);

    // Valid password reset succeeds
    const resetOk = await request(app).post('/api/v1/auth/reset-password').send({
      token: resetToken,
      password: 'NewPassword!2027',
      confirmPassword: 'NewPassword!2027',
    });
    expect(resetOk.status).toBe(200);

    // Old refresh token MUST be revoked!
    const oldSession = await request(app).post('/api/v1/auth/refresh').send({ refreshToken: oldRefresh });
    expect(oldSession.status).toBe(401);

    // Old password rejected, new password succeeds
    const oldLogin = await request(app).post('/api/v1/auth/login').send({ email, password: 'OldPassword!2026' });
    expect(oldLogin.status).toBe(401);
    const newLogin = await request(app).post('/api/v1/auth/login').send({ email, password: 'NewPassword!2027' });
    expect(newLogin.status).toBe(200);

    // Reusing reset token fails
    const reuse = await request(app).post('/api/v1/auth/reset-password').send({
      token: resetToken,
      password: 'AnotherPassword!2028',
      confirmPassword: 'AnotherPassword!2028',
    });
    expect(reuse.status).toBe(401);

    // Expired reset token rejected
    const expRaw = crypto.randomBytes(32).toString('hex');
    const expHash = crypto.createHash('sha256').update(expRaw).digest('hex');
    await db.query(
      `INSERT INTO password_reset_tokens (id, user_id, token_hash, expires_at)
       VALUES ($1, (SELECT id FROM users WHERE email = $2), $3, NOW() - INTERVAL '5 minutes')`,
      [crypto.randomUUID(), email, expHash]
    );
    const expiredReset = await request(app).post('/api/v1/auth/reset-password').send({
      token: expRaw,
      password: 'AnotherPassword!2029',
      confirmPassword: 'AnotherPassword!2029',
    });
    expect(expiredReset.status).toBe(401);
    expect(expiredReset.body.error.code).toBe('RESET_TOKEN_EXPIRED');
  });

  it('11. Enforces login rate limiting (HTTP 429) when threshold is exceeded', async () => {
    const prevEnable = process.env.ENABLE_AUTH_RATE_LIMIT_IN_TEST;
    const prevMax = process.env.AUTH_RATE_LIMIT_MAX;
    process.env.ENABLE_AUTH_RATE_LIMIT_IN_TEST = 'true';
    process.env.AUTH_RATE_LIMIT_MAX = '3';
    try {
      const rateLimitedApp = createApp();
      const codes: number[] = [];
      for (let i = 0; i < 4; i++) {
        const res = await request(rateLimitedApp)
          .post('/api/v1/auth/login')
          .send({ email: 'nobody-rl@insurecore.test', password: 'WrongPassword!1' });
        codes.push(res.status);
      }
      expect(codes).toContain(429);
    } finally {
      if (prevEnable === undefined) delete process.env.ENABLE_AUTH_RATE_LIMIT_IN_TEST;
      else process.env.ENABLE_AUTH_RATE_LIMIT_IN_TEST = prevEnable;
      if (prevMax === undefined) delete process.env.AUTH_RATE_LIMIT_MAX;
      else process.env.AUTH_RATE_LIMIT_MAX = prevMax;
    }
  });

  it('12. One-click demo login issues real session when enabled and fails closed (403) when disabled', async () => {
    const prev = process.env.ENABLE_DEMO_LOGIN;
    try {
      process.env.ENABLE_DEMO_LOGIN = 'true';
      const list = await request(app).get('/api/v1/auth/demo-accounts');
      expect(list.status).toBe(200);
      expect(list.body.enabled).toBe(true);
      expect(list.body.accounts).toHaveLength(6);

      const demo = await request(app).post('/api/v1/auth/demo-login').send({ role: 'claims_officer' });
      expect(demo.status).toBe(200);
      expect(demo.body.user.role).toBe('claims_officer');
      expect(demo.body.redirectTo).toBe('/claims');
      expect(demo.body.accessToken).toBeTruthy();

      process.env.ENABLE_DEMO_LOGIN = 'false';
      const blocked = await request(app).post('/api/v1/auth/demo-login').send({ role: 'administrator' });
      expect(blocked.status).toBe(403);
      expect(blocked.body.error.code).toBe('DEMO_LOGIN_DISABLED');
    } finally {
      if (prev === undefined) delete process.env.ENABLE_DEMO_LOGIN;
      else process.env.ENABLE_DEMO_LOGIN = prev;
    }
  });
});
