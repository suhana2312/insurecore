"""FastAPI application for InsureCore Rating, Eligibility & Claims Analytics."""
from __future__ import annotations

import hmac
import time
import uuid
from collections import Counter

from fastapi import Depends, FastAPI, Header, HTTPException, Request, status
from fastapi.responses import JSONResponse, PlainTextResponse

from app.analytics_engine import build_analytics_summary, detect_anomalies
from app.config import ENVIRONMENT, INTERNAL_SERVICE_TOKEN, SERVICE_VERSION, configure_logging
from app.rating_engine import (
    calculate_endorsement_proration,
    calculate_quote_premium,
    evaluate_claim_eligibility,
)
from app.rules import RULE_REGISTRY
from app.schemas import (
    AnalyticsRequest,
    ClaimEligibilityRequest,
    ClaimEligibilityResponse,
    EndorsementRatingRequest,
    EndorsementRatingResponse,
    QuoteRatingRequest,
    QuoteRatingResponse,
)

logger = configure_logging()
METRICS: Counter[str] = Counter()

app = FastAPI(
    title="InsureCore Rating, Eligibility & Analytics Service",
    version=SERVICE_VERSION,
    description=(
        "Deterministic Decimal-based premium rating, endorsement proration, policy eligibility engine "
        "(Assessment 05) and advisory-only synthetic claims analytics service (Assessment 06)."
    ),
)


@app.middleware("http")
async def request_context_middleware(request: Request, call_next):
    request_id = request.headers.get("x-request-id") or str(uuid.uuid4())
    start = time.perf_counter()
    try:
        response = await call_next(request)
    except Exception:
        METRICS["requests_5xx"] += 1
        logger.exception("Unhandled error in rating service", extra={"request_id": request_id})
        return JSONResponse(
            status_code=500,
            content={"error": {"code": "INTERNAL_ERROR", "message": "Internal rating service error", "requestId": request_id}},
            headers={"x-request-id": request_id},
        )
    duration_ms = round((time.perf_counter() - start) * 1000, 2)
    METRICS["requests_total"] += 1
    METRICS[f"status_{response.status_code}"] += 1
    response.headers["x-request-id"] = request_id
    response.headers["x-response-time-ms"] = str(duration_ms)
    return response


def verify_service_token(x_service_token: str | None = Header(default=None)):
    """Enforce internal token when configured (always enforced in staging/production)."""
    if INTERNAL_SERVICE_TOKEN:
        if not x_service_token or not hmac.compare_digest(x_service_token, INTERNAL_SERVICE_TOKEN):
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail={"code": "UNAUTHORIZED_SERVICE", "message": "Invalid or missing internal service token"},
            )
    elif ENVIRONMENT in ("staging", "production"):
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail={"code": "MISCONFIGURED_AUTH", "message": "Internal service token not configured"},
        )


@app.get("/", tags=["Operations"])
def root():
    return {
        "status": "ok",
        "service": "insurecore-rating-analytics",
        "version": SERVICE_VERSION,
        "docs": "/docs",
        "health": "/health",
        "ready": "/ready",
    }


@app.get("/health", tags=["Operations"])
def health():
    return {"status": "ok", "service": "insurecore-rating-analytics", "version": SERVICE_VERSION}


@app.get("/ready", tags=["Operations"])
def ready():
    return {"status": "ready", "rules_loaded": len(RULE_REGISTRY)}


@app.get("/metrics", response_class=PlainTextResponse, tags=["Operations"])
def metrics():
    lines = [
        "# HELP insurecore_rating_requests_total Total HTTP requests handled",
        "# TYPE insurecore_rating_requests_total counter",
        f'insurecore_rating_requests_total {METRICS["requests_total"]}',
        f'insurecore_rating_requests_5xx {METRICS["requests_5xx"]}',
        f'insurecore_rating_rules_loaded {len(RULE_REGISTRY)}',
    ]
    return "\n".join(lines) + "\n"


@app.get("/api/v1/rules", tags=["Rules"])
def list_rules():
    return {
        "rules": [
            {
                "version_code": r.version_code,
                "product_code": r.product_code,
                "effective_from": r.effective_from.isoformat(),
                "effective_to": r.effective_to.isoformat() if r.effective_to else None,
                "base_rate": str(r.base_rate),
                "tax_rate": str(r.tax_rate),
                "waiting_period_days": r.default_waiting_period_days,
                "exclusions": list(r.exclusions),
                "loss_sub_limits": {k: str(v) for k, v in r.loss_sub_limits.items()},
            }
            for r in RULE_REGISTRY.values()
        ]
    }


@app.post("/api/v1/rating/quote", response_model=QuoteRatingResponse, tags=["Rating"], dependencies=[Depends(verify_service_token)])
def rate_quote(payload: QuoteRatingRequest):
    try:
        return calculate_quote_premium(payload)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail={"code": "INVALID_RATING_REQUEST", "message": str(exc)}) from exc


@app.post("/api/v1/rating/endorsement", response_model=EndorsementRatingResponse, tags=["Rating"], dependencies=[Depends(verify_service_token)])
def rate_endorsement(payload: EndorsementRatingRequest):
    try:
        return calculate_endorsement_proration(payload)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail={"code": "INVALID_ENDORSEMENT_REQUEST", "message": str(exc)}) from exc


@app.post("/api/v1/eligibility/evaluate", response_model=ClaimEligibilityResponse, tags=["Eligibility"], dependencies=[Depends(verify_service_token)])
def evaluate_eligibility(payload: ClaimEligibilityRequest):
    try:
        return evaluate_claim_eligibility(payload)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail={"code": "INVALID_ELIGIBILITY_REQUEST", "message": str(exc)}) from exc


@app.post("/api/v1/analytics/summary", tags=["Analytics"], dependencies=[Depends(verify_service_token)])
def analytics_summary(payload: AnalyticsRequest):
    return build_analytics_summary(payload)


@app.post("/api/v1/analytics/anomalies", tags=["Analytics"], dependencies=[Depends(verify_service_token)])
def analytics_anomalies(payload: AnalyticsRequest):
    anomalies = detect_anomalies(payload.claims, payload.anomaly_z_threshold)
    return {
        "advisory_only": True,
        "auto_decision": False,
        "count": len(anomalies),
        "anomalies": anomalies,
    }
