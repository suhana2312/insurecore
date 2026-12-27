"""Advisory-only Claims Analytics Engine (Assessment 06).

IMPORTANT: All outputs are strictly advisory indicators for human reviewers.
This service NEVER automatically approves, rejects, or underwrites policies or claims.
"""
from __future__ import annotations

import math
from collections import Counter, defaultdict
from decimal import Decimal, ROUND_HALF_UP
from typing import Any

from app.schemas import AnalyticsRequest, SyntheticClaimRecord


def _percentile(values: list[float], pct: float) -> float:
    if not values:
        return 0.0
    sorted_v = sorted(values)
    k = (len(sorted_v) - 1) * (pct / 100.0)
    f = math.floor(k)
    c = math.ceil(k)
    if f == c:
        return round(sorted_v[int(k)], 2)
    return round(sorted_v[f] + (sorted_v[c] - sorted_v[f]) * (k - f), 2)


def detect_anomalies(claims: list[SyntheticClaimRecord], z_threshold: float = 2.5) -> list[dict[str, Any]]:
    if not claims:
        return []

    amounts = [float(c.claimed_amount) for c in claims]
    mean_amt = sum(amounts) / len(amounts)
    variance = sum((x - mean_amt) ** 2 for x in amounts) / max(len(amounts), 1)
    std_amt = math.sqrt(variance)

    # Track frequency per insured party for rapid-claim bursts
    party_counts = Counter(c.insured_party_id for c in claims if c.insured_party_id)

    anomalies: list[dict[str, Any]] = []
    for c in claims:
        flags: list[str] = []
        severity_score = 0.0
        amt = float(c.claimed_amount)

        if std_amt > 0:
            z = (amt - mean_amt) / std_amt
            if z >= z_threshold:
                flags.append(f"HIGH_CLAIM_OUTLIER_Z_{z:.2f}")
                severity_score += min(45.0, z * 12.0)

        if c.policy_effective_date:
            days_after = (c.incident_date - c.policy_effective_date).days
            if 0 <= days_after <= 7:
                flags.append("EARLY_POLICY_INCIDENT_0_7_DAYS")
                severity_score += 30.0

        if c.insured_party_id and party_counts[c.insured_party_id] >= 3:
            flags.append(f"HIGH_CLAIM_FREQUENCY_{party_counts[c.insured_party_id]}")
            severity_score += 25.0

        if c.status == "INCOMPLETE":
            flags.append("MISSING_REQUIRED_EVIDENCE")
            severity_score += 10.0

        if flags:
            anomalies.append({
                "claim_id": c.claim_id,
                "product_code": c.product_code,
                "loss_type": c.loss_type,
                "claimed_amount": str(c.claimed_amount.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)),
                "risk_score": round(min(100.0, severity_score), 2),
                "flags": flags,
                "advisory_only": True,
                "requires_human_review": True,
            })

    anomalies.sort(key=lambda item: item["risk_score"], reverse=True)
    return anomalies


def build_analytics_summary(req: AnalyticsRequest) -> dict[str, Any]:
    claims = req.claims
    by_status = Counter(c.status for c in claims)
    by_product: dict[str, dict[str, Any]] = defaultdict(lambda: {"count": 0, "claimed": Decimal("0.00"), "approved": Decimal("0.00")})
    by_loss_type = Counter(c.loss_type for c in claims)

    total_claimed = Decimal("0.00")
    total_approved = Decimal("0.00")
    processing_hours: list[float] = []

    for c in claims:
        total_claimed += c.claimed_amount
        approved = c.approved_amount or Decimal("0.00")
        total_approved += approved

        bucket = by_product[c.product_code]
        bucket["count"] += 1
        bucket["claimed"] += c.claimed_amount
        bucket["approved"] += approved

        if c.resolved_at and c.resolved_at >= c.submitted_at:
            hrs = (c.resolved_at - c.submitted_at).total_seconds() / 3600.0
            processing_hours.append(hrs)

    anomalies = detect_anomalies(claims, req.anomaly_z_threshold)
    loss_ratio_pct = 0.0
    if req.total_earned_premium > 0:
        loss_ratio_pct = float(
            ((total_approved / req.total_earned_premium) * Decimal("100")).quantize(
                Decimal("0.01"), rounding=ROUND_HALF_UP
            )
        )

    avg_hours = round(sum(processing_hours) / len(processing_hours), 2) if processing_hours else 0.0

    return {
        "advisory_only": True,
        "auto_decision": False,
        "disclaimer": "Analytics outputs are synthetic advisory indicators only and do not make automated underwriting or claim decisions.",
        "total_claims": len(claims),
        "total_claimed_amount": str(total_claimed.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)),
        "total_approved_amount": str(total_approved.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)),
        "total_earned_premium": str(req.total_earned_premium.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)),
        "loss_ratio_pct": loss_ratio_pct,
        "claims_by_status": dict(by_status),
        "claims_by_loss_type": dict(by_loss_type),
        "claims_by_product": {
            code: {
                "count": data["count"],
                "claimed_amount": str(data["claimed"].quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)),
                "approved_amount": str(data["approved"].quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)),
            }
            for code, data in by_product.items()
        },
        "processing_time_hours": {
            "sample_size": len(processing_hours),
            "avg": avg_hours,
            "p50": _percentile(processing_hours, 50),
            "p90": _percentile(processing_hours, 90),
            "p95": _percentile(processing_hours, 95),
        },
        "anomaly_summary": {
            "flagged_count": len(anomalies),
            "high_risk_count": sum(1 for a in anomalies if a["risk_score"] >= 50),
            "top_anomalies": anomalies[:10],
        },
    }
