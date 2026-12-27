"""Pydantic v2 contracts with strict Decimal money handling."""
from __future__ import annotations

from datetime import date, datetime
from decimal import Decimal
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator


RiskTier = Literal["LOW", "STANDARD", "ELEVATED", "HIGH"]


class QuoteRatingRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    product_code: str = Field(..., min_length=3, max_length=40)
    rule_version: str | None = Field(default=None, max_length=40)
    coverage_limit: Decimal = Field(..., gt=Decimal("0"), max_digits=14, decimal_places=2)
    deductible: Decimal = Field(..., ge=Decimal("0"), max_digits=14, decimal_places=2)
    plan_multiplier: Decimal = Field(default=Decimal("1.0000"), gt=Decimal("0"), le=Decimal("5.0000"))
    risk_tier: RiskTier = "STANDARD"
    insured_age: int = Field(default=35, ge=18, le=100)
    prior_claims_count: int = Field(default=0, ge=0, le=20)
    effective_date: date
    expiry_date: date

    @field_validator("expiry_date")
    @classmethod
    def check_dates(cls, expiry: date, info):
        eff = info.data.get("effective_date")
        if eff and expiry <= eff:
            raise ValueError("expiry_date must be after effective_date")
        return expiry


class RatingBreakdown(BaseModel):
    base_rate: str
    coverage_factor: str
    plan_multiplier: str
    risk_tier_factor: str
    age_factor: str
    claims_history_factor: str
    deductible_discount_rate: str
    term_factor: str
    subtotal_before_tax: str
    tax_rate: str
    tax_amount: str
    annual_premium: str
    monthly_premium: str
    total_premium: str


class QuoteRatingResponse(BaseModel):
    product_code: str
    rule_version: str
    currency: str = "USD"
    annual_premium: str
    monthly_premium: str
    tax_amount: str
    total_premium: str
    term_days: int
    waiting_period_days: int
    exclusions: list[str]
    breakdown: RatingBreakdown


class EndorsementRatingRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    product_code: str = Field(..., min_length=3, max_length=40)
    rule_version: str = Field(..., max_length=40)
    current_annual_premium: Decimal = Field(..., ge=Decimal("0"))
    current_coverage_limit: Decimal = Field(..., gt=Decimal("0"))
    new_coverage_limit: Decimal = Field(..., gt=Decimal("0"))
    current_deductible: Decimal = Field(..., ge=Decimal("0"))
    new_deductible: Decimal = Field(..., ge=Decimal("0"))
    plan_multiplier: Decimal = Field(default=Decimal("1.0000"), gt=Decimal("0"))
    risk_tier: RiskTier = "STANDARD"
    insured_age: int = Field(default=35, ge=18, le=100)
    prior_claims_count: int = Field(default=0, ge=0, le=20)
    endorsement_effective_date: date
    policy_effective_date: date
    policy_expiry_date: date


class EndorsementRatingResponse(BaseModel):
    rule_version: str
    new_annual_premium: str
    annual_difference: str
    remaining_days: int
    total_policy_days: int
    prorated_premium_delta: str


class ClaimEligibilityRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    product_code: str = Field(..., min_length=3, max_length=40)
    rule_version: str = Field(..., max_length=40)
    policy_status: str = Field(..., max_length=32)
    policy_effective_date: date
    policy_expiry_date: date
    waiting_period_days: int = Field(default=0, ge=0)
    incident_date: date
    loss_type: str = Field(..., min_length=2, max_length=60)
    claimed_amount: Decimal = Field(..., gt=Decimal("0"))
    policy_coverage_limit: Decimal = Field(..., gt=Decimal("0"))
    total_paid_claims: Decimal = Field(default=Decimal("0.00"), ge=Decimal("0"))
    deductible: Decimal = Field(default=Decimal("0.00"), ge=Decimal("0"))
    coinsurance_pct: Decimal = Field(default=Decimal("0.00"), ge=Decimal("0"), le=Decimal("100"))
    policy_exclusions: list[str] = Field(default_factory=list)
    sub_limits: dict[str, Decimal] = Field(default_factory=dict)


class ClaimEligibilityResponse(BaseModel):
    eligible: bool
    rule_version: str
    is_policy_active_on_incident: bool
    waiting_period_satisfied: bool
    exclusion_triggered: bool
    is_within_coverage: bool
    remaining_coverage_limit: str
    sub_limit_applied: str | None
    eligible_loss_amount: str
    deductible_applied: str
    coinsurance_applied: str
    recommended_payout: str
    reasons: list[str]
    disclaimer: str = "Deterministic rule calculation using Decimal arithmetic; final claim approval requires authorized staff."


class SyntheticClaimRecord(BaseModel):
    claim_id: str
    product_code: str
    loss_type: str
    status: str
    claimed_amount: Decimal = Field(..., ge=Decimal("0"))
    approved_amount: Decimal | None = Field(default=None, ge=Decimal("0"))
    incident_date: date
    submitted_at: datetime
    resolved_at: datetime | None = None
    insured_party_id: str | None = None
    policy_effective_date: date | None = None


class AnalyticsRequest(BaseModel):
    claims: list[SyntheticClaimRecord] = Field(default_factory=list, max_length=50000)
    total_earned_premium: Decimal = Field(default=Decimal("0.00"), ge=Decimal("0"))
    anomaly_z_threshold: float = Field(default=2.5, ge=1.0, le=5.0)
