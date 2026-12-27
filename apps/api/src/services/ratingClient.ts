import { config } from '../config.js';
import { AppError } from '../errors.js';
import { logger } from '../logger.js';

export interface QuoteRateInput {
  product_code: string;
  rule_version?: string;
  coverage_limit: string;
  deductible: string;
  plan_multiplier: string;
  risk_tier: 'LOW' | 'STANDARD' | 'ELEVATED' | 'HIGH';
  insured_age: number;
  prior_claims_count: number;
  effective_date: string;
  expiry_date: string;
}

export interface QuoteRateResult {
  product_code: string;
  rule_version: string;
  annual_premium: string;
  monthly_premium: string;
  tax_amount: string;
  total_premium: string;
  term_days: number;
  waiting_period_days: number;
  exclusions: string[];
  breakdown: Record<string, string>;
  source: 'fastapi_rating_service' | 'local_decimal_fallback';
}

export interface EligibilityInput {
  product_code: string;
  rule_version: string;
  policy_status: string;
  policy_effective_date: string;
  policy_expiry_date: string;
  waiting_period_days: number;
  incident_date: string;
  loss_type: string;
  claimed_amount: string;
  policy_coverage_limit: string;
  total_paid_claims: string;
  deductible: string;
  coinsurance_pct: string;
  policy_exclusions: string[];
  sub_limits: Record<string, number>;
}

export interface EligibilityResult {
  eligible: boolean;
  rule_version: string;
  is_policy_active_on_incident: boolean;
  waiting_period_satisfied: boolean;
  exclusion_triggered: boolean;
  is_within_coverage: boolean;
  remaining_coverage_limit: string;
  sub_limit_applied: string | null;
  eligible_loss_amount: string;
  deductible_applied: string;
  coinsurance_applied: string;
  recommended_payout: string;
  reasons: string[];
  source: 'fastapi_rating_service' | 'local_decimal_fallback';
}

function roundCents(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

async function callFastApi<T>(path: string, body: unknown, requestId?: string): Promise<T> {
  const url = `${config.ratingServiceUrl.replace(/\/$/, '')}${path}`;
  const timeoutMs = Number(process.env.RATING_SERVICE_TIMEOUT_MS || '25000');
  let lastError: unknown;

  for (let attempt = 1; attempt <= 2; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const headers: Record<string, string> = {
        'content-type': 'application/json',
        ...(requestId ? { 'x-request-id': requestId } : {}),
        ...(config.internalServiceToken ? { 'x-service-token': config.internalServiceToken } : {}),
      };
      const res = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      clearTimeout(timer);
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        throw new Error(`Rating service returned ${res.status}: ${text.slice(0, 200)}`);
      }
      return (await res.json()) as T;
    } catch (err) {
      clearTimeout(timer);
      lastError = err;
      if (attempt < 2) {
        await new Promise((r) => setTimeout(r, 500));
      }
    }
  }
  throw lastError instanceof Error ? lastError : new Error('Rating service unreachable');
}

export async function warmUpRatingService(): Promise<void> {
  const url = `${config.ratingServiceUrl.replace(/\/$/, '')}/health`;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 30000);
    await fetch(url, { signal: controller.signal }).catch(() => {});
    clearTimeout(timer);
  } catch {
    // Non-fatal startup warm-up ping
  }
}

// Local deterministic fallback used ONLY when ALLOW_LOCAL_RATING_FALLBACK=true (never silently in prod)
const LOCAL_RULES: Record<
  string,
  { version: string; baseRate: number; taxRate: number; unit: number; waiting: number; exclusions: string[]; subLimits: Record<string, number> }
> = {
  'AUTO-COMP': {
    version: 'AUTO-2026.1',
    baseRate: 1200,
    taxRate: 0.0825,
    unit: 50000,
    waiting: 0,
    exclusions: ['INTENTIONAL_DAMAGE', 'RACING', 'UNLICENSED_DRIVER', 'WAR', 'COMMERCIAL_USE_UNDECLARED'],
    subLimits: { GLASS: 3000, TOWING: 750, RENTAL: 1500 },
  },
  'HOME-SHIELD': {
    version: 'HOME-2026.1',
    baseRate: 980,
    taxRate: 0.065,
    unit: 250000,
    waiting: 14,
    exclusions: ['FLOOD_UNENDORSED', 'EARTHQUAKE_UNENDORSED', 'NEGLECT', 'INTENTIONAL_DAMAGE', 'WAR'],
    subLimits: { JEWELRY: 5000, ELECTRONICS: 10000 },
  },
  'HEALTH-ESS': {
    version: 'HEALTH-2026.1',
    baseRate: 2400,
    taxRate: 0,
    unit: 100000,
    waiting: 30,
    exclusions: ['COSMETIC_ELECTIVE', 'EXPERIMENTAL_PROCEDURE', 'PRE_EXISTING_WAITING'],
    subLimits: { DENTAL: 2000, OPTICAL: 1000 },
  },
};

function daysBetween(start: string, end: string): number {
  const s = new Date(start + 'T00:00:00Z').getTime();
  const e = new Date(end + 'T00:00:00Z').getTime();
  return Math.round((e - s) / 86400000);
}

function localQuoteFallback(input: QuoteRateInput): QuoteRateResult {
  const r = LOCAL_RULES[input.product_code] ?? LOCAL_RULES['AUTO-COMP'];
  const cov = Number(input.coverage_limit);
  const ded = Number(input.deductible);
  const mult = Number(input.plan_multiplier);
  const termDays = Math.max(1, daysBetween(input.effective_date, input.expiry_date));
  const covFactor = Math.max(0.4, Math.sqrt(cov / r.unit));
  const tierFactor = { LOW: 0.85, STANDARD: 1, ELEVATED: 1.3, HIGH: 1.65 }[input.risk_tier] ?? 1;
  const ageFactor = input.insured_age < 25 ? 1.35 : input.insured_age < 30 ? 1.12 : input.insured_age <= 60 ? 1 : 1.18;
  const claimsFactor = input.prior_claims_count === 0 ? 0.92 : Math.min(1.8, 1 + 0.12 * input.prior_claims_count);
  const dedDisc = Math.min(0.25, Math.max(0, Math.round(ded / 500) * 0.05));
  const annual = roundCents(Math.max(50, r.baseRate * covFactor * mult * tierFactor * ageFactor * claimsFactor * (1 - dedDisc)));
  const subtotal = roundCents(annual * (termDays / 365));
  const tax = roundCents(subtotal * r.taxRate);
  const total = roundCents(subtotal + tax);
  const monthly = roundCents((annual * (1 + r.taxRate)) / 12);

  return {
    product_code: input.product_code,
    rule_version: input.rule_version || r.version,
    annual_premium: annual.toFixed(2),
    monthly_premium: monthly.toFixed(2),
    tax_amount: tax.toFixed(2),
    total_premium: total.toFixed(2),
    term_days: termDays,
    waiting_period_days: r.waiting,
    exclusions: r.exclusions,
    breakdown: { base_rate: r.baseRate.toFixed(2), tax_rate: r.taxRate.toFixed(4), fallback: 'true' },
    source: 'local_decimal_fallback',
  };
}

function localEligibilityFallback(input: EligibilityInput): EligibilityResult {
  const r = LOCAL_RULES[input.product_code] ?? LOCAL_RULES['AUTO-COMP'];
  const reasons: string[] = [];
  const statusOk = input.policy_status.toUpperCase() === 'ACTIVE';
  const inWindow = input.incident_date >= input.policy_effective_date && input.incident_date <= input.policy_expiry_date;
  const isActive = statusOk && inWindow;
  if (!statusOk) reasons.push(`Policy status is ${input.policy_status}; only ACTIVE policies are eligible.`);
  if (!inWindow) reasons.push(`Incident date ${input.incident_date} is outside policy term [${input.policy_effective_date}, ${input.policy_expiry_date}].`);

  const daysSince = daysBetween(input.policy_effective_date, input.incident_date);
  const waitDays = Math.max(input.waiting_period_days, r.waiting);
  const waitOk = daysSince >= waitDays;
  if (!waitOk) reasons.push(`Waiting period of ${waitDays} days not satisfied (${daysSince} days elapsed).`);

  const lossNorm = input.loss_type.trim().toUpperCase();
  const excl = new Set([...r.exclusions, ...input.policy_exclusions].map((e) => e.trim().toUpperCase()));
  const exclHit = excl.has(lossNorm);
  if (exclHit) reasons.push(`Loss type ${lossNorm} is excluded under rule version ${input.rule_version}.`);

  const remaining = roundCents(Math.max(0, Number(input.policy_coverage_limit) - Number(input.total_paid_claims)));
  const mergedSubs: Record<string, number> = { ...r.subLimits, ...input.sub_limits };
  const sub = mergedSubs[lossNorm] ?? null;
  let eligibleLoss = Number(input.claimed_amount);
  if (sub !== null && eligibleLoss > sub) {
    eligibleLoss = sub;
    reasons.push(`Sub-limit of ${sub.toFixed(2)} applied for ${lossNorm}.`);
  }
  const within = remaining > 0;
  if (!within) reasons.push('Policy aggregate coverage limit exhausted.');

  if (!isActive || !waitOk || exclHit || !within) {
    return {
      eligible: false,
      rule_version: input.rule_version,
      is_policy_active_on_incident: isActive,
      waiting_period_satisfied: waitOk,
      exclusion_triggered: exclHit,
      is_within_coverage: within,
      remaining_coverage_limit: remaining.toFixed(2),
      sub_limit_applied: sub !== null ? sub.toFixed(2) : null,
      eligible_loss_amount: roundCents(eligibleLoss).toFixed(2),
      deductible_applied: '0.00',
      coinsurance_applied: '0.00',
      recommended_payout: '0.00',
      reasons,
      source: 'local_decimal_fallback',
    };
  }

  const ded = roundCents(Math.min(eligibleLoss, Number(input.deductible)));
  const afterDed = Math.max(0, eligibleLoss - ded);
  const coins = roundCents(afterDed * (Number(input.coinsurance_pct) / 100));
  const payout = roundCents(Math.min(Math.max(0, afterDed - coins), remaining));
  if (payout <= 0) reasons.push('Claimed amount does not exceed deductible.');
  else reasons.push('Claim meets all deterministic policy eligibility checks.');

  return {
    eligible: payout > 0,
    rule_version: input.rule_version,
    is_policy_active_on_incident: true,
    waiting_period_satisfied: true,
    exclusion_triggered: false,
    is_within_coverage: true,
    remaining_coverage_limit: remaining.toFixed(2),
    sub_limit_applied: sub !== null ? sub.toFixed(2) : null,
    eligible_loss_amount: roundCents(eligibleLoss).toFixed(2),
    deductible_applied: ded.toFixed(2),
    coinsurance_applied: coins.toFixed(2),
    recommended_payout: payout.toFixed(2),
    reasons,
    source: 'local_decimal_fallback',
  };
}

export async function rateQuote(input: QuoteRateInput, requestId?: string): Promise<QuoteRateResult> {
  try {
    const res = await callFastApi<Omit<QuoteRateResult, 'source'>>('/api/v1/rating/quote', input, requestId);
    return { ...res, source: 'fastapi_rating_service' };
  } catch (err) {
    if (!config.allowLocalRatingFallback) {
      logger.error('rating_service_unavailable_no_fallback', {
        requestId,
        reason: err instanceof Error ? err.message : String(err),
      });
      throw new AppError(
        503,
        'RATING_SERVICE_UNAVAILABLE',
        'The rating engine is temporarily waking up or unreachable. Please retry in a few seconds.'
      );
    }
    logger.warn('rating_service_fallback_used', {
      requestId,
      reason: err instanceof Error ? err.message : String(err),
    });
    return localQuoteFallback(input);
  }
}

export async function evaluateEligibility(input: EligibilityInput, requestId?: string): Promise<EligibilityResult> {
  try {
    const res = await callFastApi<Omit<EligibilityResult, 'source'>>('/api/v1/eligibility/evaluate', input, requestId);
    return { ...res, source: 'fastapi_rating_service' };
  } catch (err) {
    if (!config.allowLocalRatingFallback) {
      logger.error('eligibility_service_unavailable_no_fallback', {
        requestId,
        reason: err instanceof Error ? err.message : String(err),
      });
      throw new AppError(
        503,
        'RATING_SERVICE_UNAVAILABLE',
        'The eligibility engine is temporarily waking up or unreachable. Please retry in a few seconds.'
      );
    }
    logger.warn('eligibility_service_fallback_used', {
      requestId,
      reason: err instanceof Error ? err.message : String(err),
    });
    return localEligibilityFallback(input);
  }
}

export async function fetchAnalyticsSummary(
  claims: Array<Record<string, unknown>>,
  totalEarnedPremium: string,
  requestId?: string
): Promise<Record<string, unknown>> {
  try {
    return await callFastApi<Record<string, unknown>>(
      '/api/v1/analytics/summary',
      { claims, total_earned_premium: totalEarnedPremium, anomaly_z_threshold: 2.0 },
      requestId
    );
  } catch (err) {
    logger.warn('analytics_service_unavailable', {
      requestId,
      reason: err instanceof Error ? err.message : String(err),
    });
    return {
      advisory_only: true,
      auto_decision: false,
      degraded: true,
      message: 'FastAPI analytics service is currently unreachable; returning basic counts.',
      total_claims: claims.length,
    };
  }
}
