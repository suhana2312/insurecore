"""Unit tests for Assessment 05: Decimal premium, endorsement, and eligibility engine."""
from datetime import date
from decimal import Decimal

import pytest

from app.rating_engine import (
    calculate_endorsement_proration,
    calculate_quote_premium,
    evaluate_claim_eligibility,
)
from app.schemas import ClaimEligibilityRequest, EndorsementRatingRequest, QuoteRatingRequest


def test_quote_rating_uses_decimal_and_explicit_rule_version():
    res = calculate_quote_premium(
        QuoteRatingRequest(
            product_code="AUTO-COMP",
            rule_version="AUTO-2026.1",
            coverage_limit=Decimal("50000.00"),
            deductible=Decimal("500.00"),
            risk_tier="STANDARD",
            insured_age=35,
            prior_claims_count=0,
            effective_date=date(2026, 1, 1),
            expiry_date=date(2027, 1, 1),
        )
    )
    assert res.rule_version == "AUTO-2026.1"
    # Verify exact Decimal ROUND_HALF_UP arithmetic: 1200 * 1.0 * 1.0 * 1.0 * 1.0 * 0.92 * 0.95 = 1048.80
    assert res.annual_premium == "1048.80"
    # tax 8.25% on 1048.80 = 86.526 -> 86.53
    assert res.tax_amount == "86.53"
    assert res.total_premium == "1135.33"


def test_rule_version_2025_differs_from_2026_deterministically():
    base_kwargs = dict(
        product_code="AUTO-COMP",
        coverage_limit=Decimal("50000.00"),
        deductible=Decimal("500.00"),
        risk_tier="STANDARD",
        insured_age=35,
        prior_claims_count=0,
        effective_date=date(2026, 1, 1),
        expiry_date=date(2027, 1, 1),
    )
    r2025 = calculate_quote_premium(QuoteRatingRequest(**base_kwargs, rule_version="AUTO-2025.1"))
    r2026 = calculate_quote_premium(QuoteRatingRequest(**base_kwargs, rule_version="AUTO-2026.1"))
    assert Decimal(r2026.annual_premium) > Decimal(r2025.annual_premium)


def test_rejects_mismatched_rule_version_for_product():
    with pytest.raises(ValueError, match="applies to HOME-SHIELD"):
        calculate_quote_premium(
            QuoteRatingRequest(
                product_code="AUTO-COMP",
                rule_version="HOME-2026.1",
                coverage_limit=Decimal("50000.00"),
                deductible=Decimal("500.00"),
                effective_date=date(2026, 1, 1),
                expiry_date=date(2027, 1, 1),
            )
        )


def test_rejects_invalid_expiry_before_effective():
    with pytest.raises(Exception):
        QuoteRatingRequest(
            product_code="AUTO-COMP",
            coverage_limit=Decimal("50000.00"),
            deductible=Decimal("500.00"),
            effective_date=date(2026, 6, 1),
            expiry_date=date(2026, 5, 1),
        )


def test_endorsement_proration_calculates_positive_delta():
    res = calculate_endorsement_proration(
        EndorsementRatingRequest(
            product_code="AUTO-COMP",
            rule_version="AUTO-2026.1",
            current_annual_premium=Decimal("1048.80"),
            current_coverage_limit=Decimal("50000.00"),
            new_coverage_limit=Decimal("100000.00"),
            current_deductible=Decimal("500.00"),
            new_deductible=Decimal("500.00"),
            risk_tier="STANDARD",
            insured_age=35,
            prior_claims_count=0,
            policy_effective_date=date(2026, 1, 1),
            policy_expiry_date=date(2027, 1, 1),
            endorsement_effective_date=date(2026, 7, 2),
        )
    )
    assert Decimal(res.annual_difference) > 0
    assert Decimal(res.prorated_premium_delta) > 0
    assert res.remaining_days == 183


def test_claim_eligibility_boundary_expired_policy():
    res = evaluate_claim_eligibility(
        ClaimEligibilityRequest(
            product_code="AUTO-COMP",
            rule_version="AUTO-2026.1",
            policy_status="ACTIVE",
            policy_effective_date=date(2025, 1, 1),
            policy_expiry_date=date(2025, 12, 31),
            incident_date=date(2026, 1, 1),
            loss_type="COLLISION",
            claimed_amount=Decimal("5000.00"),
            policy_coverage_limit=Decimal("50000.00"),
            deductible=Decimal("500.00"),
        )
    )
    assert res.eligible is False
    assert res.is_policy_active_on_incident is False
    assert res.recommended_payout == "0.00"


def test_claim_eligibility_waiting_period_and_exclusion():
    waiting = evaluate_claim_eligibility(
        ClaimEligibilityRequest(
            product_code="HEALTH-ESS",
            rule_version="HEALTH-2026.1",
            policy_status="ACTIVE",
            policy_effective_date=date(2026, 1, 1),
            policy_expiry_date=date(2027, 1, 1),
            incident_date=date(2026, 1, 10),
            loss_type="HOSPITALIZATION",
            claimed_amount=Decimal("4000.00"),
            policy_coverage_limit=Decimal("100000.00"),
            deductible=Decimal("500.00"),
        )
    )
    assert waiting.eligible is False
    assert waiting.waiting_period_satisfied is False

    excluded = evaluate_claim_eligibility(
        ClaimEligibilityRequest(
            product_code="AUTO-COMP",
            rule_version="AUTO-2026.1",
            policy_status="ACTIVE",
            policy_effective_date=date(2026, 1, 1),
            policy_expiry_date=date(2027, 1, 1),
            incident_date=date(2026, 3, 1),
            loss_type="RACING",
            claimed_amount=Decimal("12000.00"),
            policy_coverage_limit=Decimal("50000.00"),
            deductible=Decimal("500.00"),
        )
    )
    assert excluded.eligible is False
    assert excluded.exclusion_triggered is True


def test_claim_eligibility_sublimit_deductible_coinsurance_and_aggregate_cap():
    res = evaluate_claim_eligibility(
        ClaimEligibilityRequest(
            product_code="AUTO-COMP",
            rule_version="AUTO-2026.1",
            policy_status="ACTIVE",
            policy_effective_date=date(2026, 1, 1),
            policy_expiry_date=date(2027, 1, 1),
            incident_date=date(2026, 5, 1),
            loss_type="GLASS",
            claimed_amount=Decimal("6000.00"),
            policy_coverage_limit=Decimal("50000.00"),
            total_paid_claims=Decimal("48500.00"),
            deductible=Decimal("500.00"),
            coinsurance_pct=Decimal("10.00"),
        )
    )
    # GLASS sub-limit = 3000 -> minus 500 deductible = 2500 -> minus 10% coinsurance (250) = 2250 -> capped by remaining limit 1500
    assert res.eligible is True
    assert res.sub_limit_applied == "3000.00"
    assert res.deductible_applied == "500.00"
    assert res.coinsurance_applied == "250.00"
    assert res.recommended_payout == "1500.00"
