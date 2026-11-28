"""Commercial plans. Proposed starting prices (GH₵), pending validation with design partners.

Enterprise contracts separate the platform licence, integration, infrastructure, support and
usage; only the self-serve software tiers are priced here.
"""

from dataclasses import dataclass


@dataclass(frozen=True)
class Plan:
    code: str
    name: str
    monthly_price_ghs: int | None
    member_limit: int | None
    # Risk assessments per calendar month (None = per contract).
    monthly_assessments: int | None
    features: tuple[str, ...]
    webhooks: bool = True
    max_retention_days: int = 1825


PLANS: dict[str, Plan] = {
    "starter": Plan(
        "starter",
        "Fintech Starter",
        5_000,
        10,
        250_000,
        (
            "Real-time transaction risk API",
            "250,000 assessments a month",
            "Built-in Ghana fraud typologies",
            "Alerts and investigations",
            "Up to 10 analysts",
        ),
    ),
    "growth": Plan(
        "growth",
        "Fintech Growth",
        12_000,
        40,
        2_000_000,
        (
            "2 million assessments a month",
            "Custom detection rules with approvals",
            "Beneficiary network analysis",
            "Signed webhooks",
            "Up to 40 analysts",
        ),
    ),
    "enterprise": Plan(
        "enterprise",
        "Financial Enterprise",
        None,
        None,
        None,
        (
            "Contracted volumes and SLAs",
            "Private cloud option",
            "Dedicated support",
            "Integration and data-adapter services",
        ),
        max_retention_days=3650,
    ),
    "dedicated": Plan(
        "dedicated",
        "Dedicated Deployment",
        None,
        None,
        None,
        (
            "Customer-controlled infrastructure",
            "Separate database and keys",
            "Custom retention and audit support",
        ),
        max_retention_days=3650,
    ),
}


def get_plan(code: str) -> Plan:
    return PLANS.get(code, PLANS["starter"])
