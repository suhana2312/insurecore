import 'dotenv/config';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(__dirname, '../../..');

function env(name: string, fallback = ''): string {
  return process.env[name]?.trim() || fallback;
}

const nodeEnv = env('NODE_ENV', 'development');
const isProdLike = nodeEnv === 'production' || env('APP_ENV') === 'staging' || env('APP_ENV') === 'production';

export const config = {
  nodeEnv,
  appEnv: env('APP_ENV', nodeEnv),
  isProdLike,
  port: Number(env('API_PORT', '4000')),
  corsOrigin: env('CORS_ORIGIN', 'http://localhost:3000'),
  databaseUrl: env('DATABASE_URL', 'pglite://./data/insurecore-pg'),
  redisUrl: env('REDIS_URL', ''),
  logLevel: env('LOG_LEVEL', 'info'),

  jwtAccessSecret: env('JWT_ACCESS_SECRET', isProdLike ? '' : 'insurecore-dev-access-secret-min-32-chars-only'),
  jwtRefreshSecret: env('JWT_REFRESH_SECRET', isProdLike ? '' : 'insurecore-dev-refresh-secret-min-32-chars-only'),
  jwtAccessTtlSeconds: Number(env('JWT_ACCESS_TTL_SECONDS', '900')),
  jwtRefreshTtlSeconds: Number(env('JWT_REFRESH_TTL_SECONDS', '86400')),
  jwtRefreshRememberTtlSeconds: Number(env('JWT_REFRESH_REMEMBER_TTL_SECONDS', '2592000')), // 30 days
  passwordResetTtlMinutes: Number(env('PASSWORD_RESET_TTL_MINUTES', '30')),
  maxFailedLoginAttempts: Number(env('MAX_FAILED_LOGIN_ATTEMPTS', '5')),
  accountLockoutMinutes: Number(env('ACCOUNT_LOCKOUT_MINUTES', '15')),
  authRateLimitWindowMs: Number(env('AUTH_RATE_LIMIT_WINDOW_MS', '900000')), // 15 min
  authRateLimitMax: Number(env('AUTH_RATE_LIMIT_MAX', '20')),
  cookieSecure: env('COOKIE_SECURE', isProdLike ? 'true' : 'false') === 'true',
  cookieSameSite: (env('COOKIE_SAME_SITE', 'lax') as 'lax' | 'strict' | 'none'),
  webAppUrl: env('WEB_APP_URL', 'http://localhost:3000'),
  enableDemoLogin: env('ENABLE_DEMO_LOGIN', 'true') === 'true',
  csrfCookieName: 'insurecore_csrf',
  refreshCookieName: 'insurecore_refresh',

  ratingServiceUrl: env('RATING_SERVICE_URL', 'http://localhost:8000'),
  internalServiceToken: env('INTERNAL_SERVICE_TOKEN', ''),
  allowLocalRatingFallback: env('ALLOW_LOCAL_RATING_FALLBACK', isProdLike ? 'false' : 'true') === 'true',

  storageDir: path.resolve(REPO_ROOT, env('OBJECT_STORAGE_DIR', 'data/storage')),
  storageSigningSecret: env('STORAGE_SIGNING_SECRET', isProdLike ? '' : 'insurecore-dev-storage-signing-secret-32c'),
  storageUrlTtlSeconds: Number(env('STORAGE_URL_TTL_SECONDS', '300')),

  paymentWebhookSecret: env('PAYMENT_WEBHOOK_SECRET', isProdLike ? '' : 'insurecore-dev-payment-webhook-secret'),
  kycWebhookSecret: env('KYC_WEBHOOK_SECRET', isProdLike ? '' : 'insurecore-dev-kyc-webhook-secret'),
  webhookMaxSkewSeconds: Number(env('WEBHOOK_MAX_SKEW_SECONDS', '300')),

  migrationsDir: path.resolve(REPO_ROOT, 'database/migrations'),
  openApiPath: path.resolve(REPO_ROOT, 'docs/openapi/insurecore-api.yaml'),
};

export function assertProductionSecrets(): void {
  if (!config.isProdLike) return;
  const required = [
    ['JWT_ACCESS_SECRET', config.jwtAccessSecret],
    ['JWT_REFRESH_SECRET', config.jwtRefreshSecret],
    ['STORAGE_SIGNING_SECRET', config.storageSigningSecret],
    ['PAYMENT_WEBHOOK_SECRET', config.paymentWebhookSecret],
    ['KYC_WEBHOOK_SECRET', config.kycWebhookSecret],
  ] as const;
  for (const [name, val] of required) {
    if (!val || val.length < 32 || val.includes('CHANGE_ME') || val.includes('REPLACE_')) {
      throw new Error(`Security configuration error: ${name} must be a strong secret (>=32 chars) in ${config.appEnv}`);
    }
  }
}
