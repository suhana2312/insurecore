"""Deterministic Decimal rating, endorsement proration, and claim eligibility engine."""
from __future__ import annotations

from decimal import Decimal, ROUND_HALF_UP

from app.rules import resolve_rule_version
from app.schemas import (
    ClaimEligibilityRequest,
    ClaimEligibilityResponse,
    EndorsementRatingRequest,
    EndorsementRatingResponse,
    QuoteRatingRequest,
    QuoteRatingResponse,
    RatingBreakdown,
)

TWO_DP = Decimal("0.01")
FOUR_DP = Decimal("0.0001")
ONE = Decimal("1")
ZERO = Decimal("0.00")


def money(value: Decimal) -> Decimal:
    return value.quantize(TWO_DP, rounding=ROUND_HALF_UP)


def rate4(value: Decimal) -> Decimal:
    return value.quantize(FOUR_DP, rounding=ROUND_HALF_UP)


def _age_factor(age: int) -> Decimal:
    if age < 25:
        return Decimal("1.3500")
    if age < 30:
        return Decimal("1.1200")
    if age <= 60:
        return Decimal("1.0000")
    if age <= 75:
        return Decimal("1.1800")
    return Decimal("1.3200")


def _claims_history_factor(prior_claims_count: int) -> Decimal:
    if prior_claims_count == 0:
        return Decimal("0.9200")
    # +12% per prior claim, capped at +80%
    factor = ONE + (Decimal("0.12") * Decimal(prior_claims_count))
    return min(factor, Decimal("1.8000")).quantize(FOUR_DP, rounding=ROUND_HALF_UP)


def _deductible_discount(deductible: Decimal, per_500: Decimal, max_discount: Decimal) -> Decimal:
    steps = (deductible / Decimal("500")).to_integral_value(rounding=ROUND_HALF_UP)
    discount = min(steps * per_500, max_discount)
    return max(ZERO, discount).quantize(FOUR_DP, rounding=ROUND_HALF_UP)


def calculate_quote_premium(req: QuoteRatingRequest) -> QuoteRatingResponse:
    rule = resolve_rule_version(req.product_code, req.rule_version)
    term_days = (req.expiry_date - req.effective_date).days
    if term_days <= 0:
        raise ValueError("Policy term must be at least 1 day")

    # Mildly concave exposure scaling using square-root proxy implemented deterministically via Decimal.sqrt()
    exposure_ratio = req.coverage_limit / rule.exposure_unit
    coverage_factor = rate4(max(Decimal("0.40"), exposure_ratio.sqrt()))
    tier_factor = rate4(rule.risk_tier_factors[req.risk_tier])
    age_factor = _age_factor(req.insured_age)
    claims_factor = _claims_history_factor(req.prior_claims_count)
    ded_discount = _deductible_discount(
        req.deductible,
        rule.deductible_discount_per_500,
        rule.max_deductible_discount,
    )
    term_factor = rate4(Decimal(term_days) / Decimal("365"))

    annual_raw = (
        rule.base_rate
        * coverage_factor
        * req.plan_multiplier
        * tier_factor
        * age_factor
        * claims_factor
        * (ONE - ded_discount)
    )
    annual_premium = money(max(Decimal("50.00"), annual_raw))
    subtotal = money(annual_premium * term_factor)
    tax_amount = money(subtotal * rule.tax_rate)
    total_premium = money(subtotal + tax_amount)
    monthly_premium = money((annual_premium * (ONE + rule.tax_rate)) / Decimal("12"))

    breakdown = RatingBreakdown(
        base_rate=str(money(rule.base_rate)),
        coverage_factor=str(coverage_factor),
        plan_multiplier=str(rate4(req.plan_multiplier)),
        risk_tier_factor=str(tier_factor),
        age_factor=str(age_factor),
        claims_history_factor=str(claims_factor),
        deductible_discount_rate=str(ded_discount),
        term_factor=str(term_factor),
        subtotal_before_tax=str(subtotal),
        tax_rate=str(rate4(rule.tax_rate)),
        tax_amount=str(tax_amount),
        annual_premium=str(annual_premium),
        monthly_premium=str(monthly_premium),
        total_premium=str(total_premium),
    )

    return QuoteRatingResponse(
        product_code=req.product_code,
        rule_version=rule.version_code,
        annual_premium=str(annual_premium),
        monthly_premium=str(monthly_premium),
        tax_amount=str(tax_amount),
        total_premium=str(total_premium),
        term_days=term_days,
        waiting_period_days=rule.default_waiting_period_days,
        exclusions=list(rule.exclusions),
        breakdown=breakdown,
    )


def calculate_endorsement_proration(req: EndorsementRatingRequest) -> EndorsementRatingResponse:
    total_days = (req.policy_expiry_date - req.policy_effective_date).days
    if total_days <= 0:
        raise ValueError("policy_expiry_date must be after policy_effective_date")
    if req.endorsement_effective_date < req.policy_effective_date or req.endorsement_effective_date > req.policy_expiry_date:
        raise ValueError("endorsement_effective_date must fall within the policy term")

    remaining_days = (req.policy_expiry_date - req.endorsement_effective_date).days
    new_quote = calculate_quote_premium(
        QuoteRatingRequest(
            product_code=req.product_code,
            rule_version=req.rule_version,
            coverage_limit=req.new_coverage_limit,
            deductible=req.new_deductible,
            plan_multiplier=req.plan_multiplier,
            risk_tier=req.risk_tier,
            insured_age=req.insured_age,
            prior_claims_count=req.prior_claims_count,
            effective_date=req.policy_effective_date,
            expiry_date=req.policy_expiry_date,
        )
    )
    new_annual = Decimal(new_quote.annual_premium)
    annual_diff = money(new_annual - req.current_annual_premium)
    prorated_delta = money(annual_diff * (Decimal(remaining_days) / Decimal(total_days)))

    return EndorsementRatingResponse(
        rule_version=new_quote.rule_version,
        new_annual_premium=str(new_annual),
        annual_difference=str(annual_diff),
        remaining_days=remaining_days,
        total_policy_days=total_days,
        prorated_premium_delta=str(prorated_delta),
    )


def evaluate_claim_eligibility(req: ClaimEligibilityRequest) -> ClaimEligibilityResponse:
    rule = resolve_rule_version(req.product_code, req.rule_version)
    reasons: list[str] = []

    # 1. Policy status & effective date window check
    status_ok = req.policy_status.upper() == "ACTIVE"
    in_date_window = req.policy_effective_date <= req.incident_date <= req.policy_expiry_date
    is_policy_active = status_ok and in_date_window

    if not status_ok:
        reasons.append(f"Policy status is {req.policy_status}; only ACTIVE policies are eligible.")
    if not in_date_window:
        reasons.append(
            f"Incident date {req.incident_date.isoformat()} is outside policy term "
            f"[{req.policy_effective_date.isoformat()}, {req.policy_expiry_date.isoformat()}]."
        )

    # 2. Waiting period check
    days_since_inception = (req.incident_date - req.policy_effective_date).days
    effective_waiting = max(req.waiting_period_days, rule.default_waiting_period_days)
    waiting_satisfied = days_since_inception >= effective_waiting
    if not waiting_satisfied:
        reasons.append(
            f"Waiting period of {effective_waiting} days not satisfied "
            f"(incident occurred {days_since_inception} days after policy inception)."
        )

    # 3. Exclusion check (policy snapshot + rule registry)
    normalized_loss = req.loss_type.strip().upper()
    all_exclusions = {e.strip().upper() for e in (*rule.exclusions, *req.policy_exclusions)}
    exclusion_triggered = normalized_loss in all_exclusions
    if exclusion_triggered:
        reasons.append(f"Loss type {normalized_loss} is excluded under rule version {rule.version_code}.")

    # 4. Remaining aggregate limit & sub-limits
    remaining_limit = money(max(ZERO, req.policy_coverage_limit - req.total_paid_claims))
    sub_limits_normalized = {k.strip().upper(): Decimal(str(v)) for k, v in {**rule.loss_sub_limits, **req.sub_limits}.items()}
    sub_limit = sub_limits_normalized.get(normalized_loss)

    eligible_loss = req.claimed_amount
    if sub_limit is not None and eligible_loss > sub_limit:
        eligible_loss = sub_limit
        reasons.append(f"Sub-limit of {money(sub_limit)} applied for loss type {normalized_loss}.")

    within_coverage = remaining_limit > ZERO
    if not within_coverage:
        reasons.append("Policy aggregate coverage limit has been exhausted.")

    # 5. Deductible + Coinsurance + Remaining aggregate cap
    if not (is_policy_active and waiting_satisfied and not exclusion_triggered and within_coverage):
        return ClaimEligibilityResponse(
            eligible=False,
            rule_version=rule.version_code,
            is_policy_active_on_incident=is_policy_active,
            waiting_period_satisfied=waiting_satisfied,
            exclusion_triggered=exclusion_triggered,
            is_within_coverage=within_coverage,
            remaining_coverage_limit=str(remaining_limit),
            sub_limit_applied=str(money(sub_limit)) if sub_limit is not None else None,
            eligible_loss_amount=str(money(eligible_loss)),
            deductible_applied=str(ZERO),
            coinsurance_applied=str(ZERO),
            recommended_payout=str(ZERO),
            reasons=reasons,
        )

    deductible_applied = money(min(eligible_loss, req.deductible))
    after_deductible = max(ZERO, eligible_loss - deductible_applied)
    coinsurance_applied = money(after_deductible * (req.coinsurance_pct / Decimal("100")))
    after_coinsurance = max(ZERO, after_deductible - coinsurance_applied)
    recommended_payout = money(min(after_coinsurance, remaining_limit))

    if recommended_payout == ZERO:
        reasons.append("Claimed amount does not exceed the applicable deductible.")
    elif after_coinsurance > remaining_limit:
        reasons.append(f"Payout capped at remaining policy aggregate limit ({remaining_limit}).")
    else:
        reasons.append("Claim meets all deterministic policy eligibility checks.")

    return ClaimEligibilityResponse(
        eligible=recommended_payout > ZERO,
        rule_version=rule.version_code,
        is_policy_active_on_incident=True,
        waiting_period_satisfied=True,
        exclusion_triggered=False,
        is_within_coverage=True,
        remaining_coverage_limit=str(remaining_limit),
        sub_limit_applied=str(money(sub_limit)) if sub_limit is not None else None,
        eligible_loss_amount=str(money(eligible_loss)),
        deductible_applied=str(deductible_applied),
        coinsurance_applied=str(coinsurance_applied),
        recommended_payout=str(recommended_payout),
        reasons=reasons,
    )
