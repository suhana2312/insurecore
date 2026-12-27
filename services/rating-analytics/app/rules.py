"""Versioned Rating & Eligibility Rule Registry (Decimal precision only).

NOTE: Changes to this file are governed by CODEOWNERS review (Assessment 10).
"""
from __future__ import annotations

from dataclasses import dataclass
from datetime import date
from decimal import Decimal


@dataclass(frozen=True)
class RuleVersion:
    version_code: str
    product_code: str
    effective_from: date
    effective_to: date | None
    base_rate: Decimal
    tax_rate: Decimal
    exposure_unit: Decimal
    risk_tier_factors: dict[str, Decimal]
    deductible_discount_per_500: Decimal
    max_deductible_discount: Decimal
    default_waiting_period_days: int
    exclusions: tuple[str, ...]
    loss_sub_limits: dict[str, Decimal]


RULE_REGISTRY: dict[str, RuleVersion] = {
    "AUTO-2025.1": RuleVersion(
        version_code="AUTO-2025.1",
        product_code="AUTO-COMP",
        effective_from=date(2025, 1, 1),
        effective_to=date(2025, 12, 31),
        base_rate=Decimal("1120.00"),
        tax_rate=Decimal("0.0800"),
        exposure_unit=Decimal("50000.00"),
        risk_tier_factors={
            "LOW": Decimal("0.88"),
            "STANDARD": Decimal("1.00"),
            "ELEVATED": Decimal("1.28"),
            "HIGH": Decimal("1.60"),
        },
        deductible_discount_per_500=Decimal("0.045"),
        max_deductible_discount=Decimal("0.22"),
        default_waiting_period_days=0,
        exclusions=("INTENTIONAL_DAMAGE", "RACING", "UNLICENSED_DRIVER", "WAR"),
        loss_sub_limits={"GLASS": Decimal("2500.00"), "TOWING": Decimal("500.00")},
    ),
    "AUTO-2026.1": RuleVersion(
        version_code="AUTO-2026.1",
        product_code="AUTO-COMP",
        effective_from=date(2026, 1, 1),
        effective_to=None,
        base_rate=Decimal("1200.00"),
        tax_rate=Decimal("0.0825"),
        exposure_unit=Decimal("50000.00"),
        risk_tier_factors={
            "LOW": Decimal("0.85"),
            "STANDARD": Decimal("1.00"),
            "ELEVATED": Decimal("1.30"),
            "HIGH": Decimal("1.65"),
        },
        deductible_discount_per_500=Decimal("0.050"),
        max_deductible_discount=Decimal("0.25"),
        default_waiting_period_days=0,
        exclusions=("INTENTIONAL_DAMAGE", "RACING", "UNLICENSED_DRIVER", "WAR", "COMMERCIAL_USE_UNDECLARED"),
        loss_sub_limits={"GLASS": Decimal("3000.00"), "TOWING": Decimal("750.00"), "RENTAL": Decimal("1500.00")},
    ),
    "HOME-2026.1": RuleVersion(
        version_code="HOME-2026.1",
        product_code="HOME-SHIELD",
        effective_from=date(2026, 1, 1),
        effective_to=None,
        base_rate=Decimal("980.00"),
        tax_rate=Decimal("0.0650"),
        exposure_unit=Decimal("250000.00"),
        risk_tier_factors={
            "LOW": Decimal("0.82"),
            "STANDARD": Decimal("1.00"),
            "ELEVATED": Decimal("1.35"),
            "HIGH": Decimal("1.75"),
        },
        deductible_discount_per_500=Decimal("0.030"),
        max_deductible_discount=Decimal("0.20"),
        default_waiting_period_days=14,
        exclusions=("FLOOD_UNENDORSED", "EARTHQUAKE_UNENDORSED", "NEGLECT", "INTENTIONAL_DAMAGE", "WAR"),
        loss_sub_limits={"JEWELRY": Decimal("5000.00"), "ELECTRONICS": Decimal("10000.00")},
    ),
    "HEALTH-2026.1": RuleVersion(
        version_code="HEALTH-2026.1",
        product_code="HEALTH-ESS",
        effective_from=date(2026, 1, 1),
        effective_to=None,
        base_rate=Decimal("2400.00"),
        tax_rate=Decimal("0.0000"),
        exposure_unit=Decimal("100000.00"),
        risk_tier_factors={
            "LOW": Decimal("0.90"),
            "STANDARD": Decimal("1.00"),
            "ELEVATED": Decimal("1.25"),
            "HIGH": Decimal("1.55"),
        },
        deductible_discount_per_500=Decimal("0.035"),
        max_deductible_discount=Decimal("0.20"),
        default_waiting_period_days=30,
        exclusions=("COSMETIC_ELECTIVE", "EXPERIMENTAL_PROCEDURE", "PRE_EXISTING_WAITING"),
        loss_sub_limits={"DENTAL": Decimal("2000.00"), "OPTICAL": Decimal("1000.00")},
    ),
}

LATEST_BY_PRODUCT: dict[str, str] = {
    "AUTO-COMP": "AUTO-2026.1",
    "HOME-SHIELD": "HOME-2026.1",
    "HEALTH-ESS": "HEALTH-2026.1",
}


def resolve_rule_version(product_code: str, version_code: str | None = None) -> RuleVersion:
    if version_code:
        rule = RULE_REGISTRY.get(version_code)
        if not rule:
            raise ValueError(f"Unknown rule version: {version_code}")
        if rule.product_code != product_code:
            raise ValueError(
                f"Rule version {version_code} applies to {rule.product_code}, not {product_code}"
            )
        return rule
    latest_code = LATEST_BY_PRODUCT.get(product_code)
    if not latest_code:
        raise ValueError(f"No rating rules configured for product: {product_code}")
    return RULE_REGISTRY[latest_code]
