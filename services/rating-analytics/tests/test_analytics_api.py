"""Integration tests for FastAPI endpoints (Assessments 05 & 06)."""
from fastapi.testclient import TestClient

from app import main as app_main


client = TestClient(app_main.app)


def test_health_ready_metrics_and_rules():
    assert client.get("/health").status_code == 200
    assert client.get("/ready").json()["rules_loaded"] >= 3
    assert "insurecore_rating_requests_total" in client.get("/metrics").text
    rules = client.get("/api/v1/rules")
    assert rules.status_code == 200
    assert any(r["version_code"] == "AUTO-2026.1" for r in rules.json()["rules"])


def test_quote_endpoint_success_and_invalid_input():
    ok = client.post(
        "/api/v1/rating/quote",
        json={
            "product_code": "AUTO-COMP",
            "rule_version": "AUTO-2026.1",
            "coverage_limit": "75000.00",
            "deductible": "1000.00",
            "risk_tier": "LOW",
            "insured_age": 40,
            "prior_claims_count": 0,
            "effective_date": "2026-01-01",
            "expiry_date": "2027-01-01",
        },
    )
    assert ok.status_code == 200
    assert "x-request-id" in ok.headers
    assert ok.json()["rule_version"] == "AUTO-2026.1"

    bad = client.post(
        "/api/v1/rating/quote",
        json={
            "product_code": "UNKNOWN",
            "coverage_limit": "50000.00",
            "deductible": "500.00",
            "effective_date": "2026-01-01",
            "expiry_date": "2027-01-01",
        },
    )
    assert bad.status_code == 422


def test_service_token_authorization_enforced_when_set(monkeypatch):
    monkeypatch.setattr(app_main, "INTERNAL_SERVICE_TOKEN", "secret-token-xyz")
    payload = {
        "product_code": "AUTO-COMP",
        "coverage_limit": "50000.00",
        "deductible": "500.00",
        "effective_date": "2026-01-01",
        "expiry_date": "2027-01-01",
    }
    denied = client.post("/api/v1/rating/quote", json=payload)
    assert denied.status_code == 401

    allowed = client.post(
        "/api/v1/rating/quote",
        json=payload,
        headers={"x-service-token": "secret-token-xyz"},
    )
    assert allowed.status_code == 200


def test_analytics_summary_and_anomaly_detection_are_advisory_only():
    claims = [
        {
            "claim_id": f"CLM-{i}",
            "product_code": "AUTO-COMP",
            "loss_type": "COLLISION",
            "status": "SETTLED",
            "claimed_amount": "2000.00",
            "approved_amount": "1500.00",
            "incident_date": "2026-04-01",
            "submitted_at": "2026-04-02T10:00:00Z",
            "resolved_at": "2026-04-04T10:00:00Z",
            "insured_party_id": "P-1",
            "policy_effective_date": "2026-01-01",
        }
        for i in range(10)
    ]
    # Add synthetic outlier early-policy claim
    claims.append(
        {
            "claim_id": "CLM-OUTLIER",
            "product_code": "AUTO-COMP",
            "loss_type": "THEFT",
            "status": "UNDER_REVIEW",
            "claimed_amount": "45000.00",
            "approved_amount": None,
            "incident_date": "2026-01-03",
            "submitted_at": "2026-01-03T12:00:00Z",
            "resolved_at": None,
            "insured_party_id": "P-2",
            "policy_effective_date": "2026-01-01",
        }
    )

    resp = client.post(
        "/api/v1/analytics/summary",
        json={"claims": claims, "total_earned_premium": "60000.00", "anomaly_z_threshold": 2.0},
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["advisory_only"] is True
    assert body["auto_decision"] is False
    assert body["total_claims"] == 11
    assert body["loss_ratio_pct"] == 25.0
    assert body["processing_time_hours"]["p50"] == 48.0
    assert body["anomaly_summary"]["flagged_count"] >= 1
    assert body["anomaly_summary"]["top_anomalies"][0]["claim_id"] == "CLM-OUTLIER"
