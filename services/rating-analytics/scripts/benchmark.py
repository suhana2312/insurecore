"""Performance and correctness benchmark for the Decimal rating & eligibility engine."""
from __future__ import annotations

import json
import sys
import time
from datetime import date
from decimal import Decimal
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.rating_engine import calculate_quote_premium, evaluate_claim_eligibility
from app.schemas import ClaimEligibilityRequest, QuoteRatingRequest


def run_benchmark(iterations: int = 2000) -> None:
    quote_req = QuoteRatingRequest(
        product_code="AUTO-COMP",
        rule_version="AUTO-2026.1",
        coverage_limit=Decimal("100000.00"),
        deductible=Decimal("1000.00"),
        plan_multiplier=Decimal("1.1500"),
        risk_tier="STANDARD",
        insured_age=34,
        prior_claims_count=1,
        effective_date=date(2026, 1, 1),
        expiry_date=date(2027, 1, 1),
    )

    t0 = time.perf_counter()
    first = calculate_quote_premium(quote_req)
    for _ in range(iterations - 1):
        res = calculate_quote_premium(quote_req)
        assert res.total_premium == first.total_premium, "Determinism violation!"
    quote_elapsed_ms = (time.perf_counter() - t0) * 1000

    elig_req = ClaimEligibilityRequest(
        product_code="HOME-SHIELD",
        rule_version="HOME-2026.1",
        policy_status="ACTIVE",
        policy_effective_date=date(2026, 1, 1),
        policy_expiry_date=date(2027, 1, 1),
        incident_date=date(2026, 4, 10),
        loss_type="FIRE",
        claimed_amount=Decimal("25000.00"),
        policy_coverage_limit=Decimal("250000.00"),
        total_paid_claims=Decimal("10000.00"),
        deductible=Decimal("1500.00"),
        coinsurance_pct=Decimal("10.00"),
    )
    t1 = time.perf_counter()
    first_elig = evaluate_claim_eligibility(elig_req)
    for _ in range(iterations - 1):
        r = evaluate_claim_eligibility(elig_req)
        assert r.recommended_payout == first_elig.recommended_payout
    elig_elapsed_ms = (time.perf_counter() - t1) * 1000

    print(json.dumps({
        "iterations": iterations,
        "quote_rating_ms": round(quote_elapsed_ms, 2),
        "quote_ops_per_sec": round(iterations / (quote_elapsed_ms / 1000), 1),
        "sample_quote_output": {
            "rule_version": first.rule_version,
            "annual_premium": first.annual_premium,
            "tax_amount": first.tax_amount,
            "total_premium": first.total_premium,
        },
        "eligibility_eval_ms": round(elig_elapsed_ms, 2),
        "eligibility_ops_per_sec": round(iterations / (elig_elapsed_ms / 1000), 1),
        "sample_eligibility_output": {
            "eligible": first_elig.eligible,
            "recommended_payout": first_elig.recommended_payout,
            "deductible_applied": first_elig.deductible_applied,
            "coinsurance_applied": first_elig.coinsurance_applied,
        },
    }, indent=2))


if __name__ == "__main__":
    run_benchmark()
