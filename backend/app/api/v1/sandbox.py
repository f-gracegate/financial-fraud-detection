"""Pilot sandbox: fill a workspace with clearly synthetic activity (SYN- references)."""

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.api.deps import OrgContext, org_scope
from app.core.config import settings
from app.core.db import get_db
from app.core.errors import APIError
from app.core.redis import rate_limit
from app.fraud import synthetic
from app.models import Transaction
from app.security.rbac import Perm
from app.services import audit

router = APIRouter(prefix="/sandbox", tags=["Sandbox"])


class GenerateIn(BaseModel):
    customers: int = Field(default=40, ge=30, le=500)
    days: int = Field(default=30, ge=7, le=120)
    seed: int = Field(default=7, ge=0, le=1_000_000)
    scenarios: list[str] = Field(default_factory=lambda: list(synthetic.SCENARIOS))


@router.get("")
def status(
    ctx: OrgContext = Depends(org_scope(Perm.SANDBOX_MANAGE)), db: Session = Depends(get_db)
) -> dict:
    n = (
        db.scalar(
            select(func.count()).where(
                Transaction.organisation_id == ctx.org_id, Transaction.transaction_ref.like("SYN-%")
            )
        )
        or 0
    )
    return {
        "enabled": settings.allow_synthetic_data,
        "synthetic_transactions": n,
        "scenarios": list(synthetic.SCENARIOS),
    }


@router.post("/generate", status_code=201)
def generate(
    body: GenerateIn,
    request: Request,
    ctx: OrgContext = Depends(org_scope(Perm.SANDBOX_MANAGE)),
    db: Session = Depends(get_db),
) -> dict:
    if not settings.allow_synthetic_data:
        raise APIError(403, "sandbox_disabled", "Synthetic data is turned off in this environment.")
    unknown = set(body.scenarios) - set(synthetic.SCENARIOS)
    if unknown:
        raise APIError(422, "unknown_scenario", f"Unknown scenario: {', '.join(sorted(unknown))}.")
    rate_limit(f"sandbox:{ctx.org_id}", limit=5, window_seconds=3600)
    counts = synthetic.generate(
        db,
        ctx.organisation,
        customers=body.customers,
        days=body.days,
        seed=body.seed,
        scenarios=tuple(body.scenarios),
    )
    audit.record(
        db,
        "sandbox.generated",
        actor=ctx.user,
        organisation_id=ctx.org_id,
        resource_type="organisation",
        resource_id=ctx.org_id,
        details={**counts, "seed": body.seed},
        request=request,
    )
    db.commit()
    return counts
