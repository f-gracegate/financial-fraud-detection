"""Detection rules and the institution risk policy, with versioning and four-eyes approval.

A change is drafted, submitted, then approved by someone other than the author or submitter.
Approval activates the new version and retires the previous one; nothing is edited in place,
so every historical assessment can be traced to the exact rule versions that produced it.
"""

import uuid
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from typing import Literal

from fastapi import APIRouter, Depends, Query, Request
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.api.deps import OrgContext, org_scope
from app.core.db import get_db
from app.core.errors import APIError, forbidden, not_found
from app.fraud import engine
from app.fraud.features import FEATURE_CATALOGUE
from app.fraud.typologies import BUILTINS, BY_CODE, OPS, validate_custom
from app.models import Account, RiskAssessment, RiskPolicy, Rule, Transaction, User
from app.security.rbac import Perm
from app.services import audit

router = APIRouter(tags=["Rules"])


def _name(db: Session, uid) -> str | None:
    u = db.get(User, uid) if uid else None
    return (u.full_name or u.email) if u else None


def rule_out(db: Session, r: Rule) -> dict:
    return {
        "id": r.id,
        "code": r.code,
        "name": r.name,
        "description": r.description,
        "kind": r.kind,
        "typology": r.typology,
        "version": r.version,
        "status": r.status,
        "enabled": r.enabled,
        "weight": r.weight,
        "severity": r.severity,
        "config": r.config,
        "exceptions": r.exceptions,
        "change_reason": r.change_reason,
        "created_by": _name(db, r.created_by),
        "submitted_by": _name(db, r.submitted_by),
        "approved_by": _name(db, r.approved_by),
        "approved_at": r.approved_at,
        "created_at": r.created_at,
        "updated_at": r.updated_at,
    }


@router.get("/rules")
def list_rules(
    ctx: OrgContext = Depends(org_scope(Perm.RULES_READ)), db: Session = Depends(get_db)
) -> dict:
    rules = db.scalars(
        select(Rule)
        .where(Rule.organisation_id == ctx.org_id)
        .order_by(Rule.code, Rule.version.desc())
    ).all()
    active = {r.code: r for r in rules if r.status == "active"}
    builtins = []
    for t in BUILTINS:
        r = active.get(t.code)
        builtins.append(
            {
                "code": t.code,
                "name": t.name,
                "family": t.family,
                "family_label": engine.FAMILY_LABELS.get(t.family),
                "description": t.description,
                "default_weight": t.weight,
                "default_severity": t.severity,
                "defaults": t.defaults,
                "override": rule_out(db, r) if r else None,
                "effective": {
                    "enabled": r.enabled if r else True,
                    "weight": r.weight if r else t.weight,
                    "config": {**t.defaults, **(r.config if r else {})},
                },
            }
        )
    return {
        "builtins": builtins,
        "custom": [rule_out(db, r) for r in rules if r.kind == "custom"],
        "pending": [rule_out(db, r) for r in rules if r.status == "pending_approval"],
        "drafts": [rule_out(db, r) for r in rules if r.status == "draft"],
        "history": [rule_out(db, r) for r in rules if r.status in {"retired", "rejected"}][:100],
        "ruleset_version": engine.ruleset_version(list(active.values())),
        "features": FEATURE_CATALOGUE,
        "operators": list(OPS),
    }


class RuleIn(BaseModel):
    code: str = Field(min_length=3, max_length=48, pattern=r"^[A-Z0-9_]+$")
    name: str = Field(min_length=3, max_length=160)
    description: str = Field(default="", max_length=2000)
    kind: Literal["builtin", "custom"] = "custom"
    typology: str = Field(default="custom", max_length=24)
    enabled: bool = True
    weight: int = Field(default=30, ge=1, le=95)
    severity: Literal["low", "medium", "high", "critical"] = "medium"
    config: dict = Field(default_factory=dict)
    exceptions: list[str] = Field(default_factory=list, max_length=500)
    change_reason: str = Field(min_length=5, max_length=2000)


def _validate(body: RuleIn) -> None:
    if body.kind == "builtin":
        t = BY_CODE.get(body.code)
        if t is None:
            raise APIError(422, "unknown_builtin", "That built-in rule doesn't exist.")
        unknown = set(body.config) - set(t.defaults)
        if unknown:
            raise APIError(422, "invalid_config", f"Unknown setting(s): {', '.join(unknown)}.")
        for k, v in body.config.items():
            if not isinstance(v, int | float) or isinstance(v, bool) or v < 0:
                raise APIError(422, "invalid_config", f"'{k}' must be a positive number.")
    else:
        if body.code in BY_CODE:
            raise APIError(422, "reserved_code", "That code belongs to a built-in rule.")
        errors = validate_custom(body.config)
        if errors:
            raise APIError(422, "invalid_rule", " ".join(errors))


@router.post("/rules", status_code=201)
def draft_rule(
    body: RuleIn,
    request: Request,
    ctx: OrgContext = Depends(org_scope(Perm.RULES_EDIT)),
    db: Session = Depends(get_db),
) -> dict:
    """Create a draft: a new custom rule, a new version of one, or a built-in override."""
    _validate(body)
    current = db.scalar(
        select(Rule)
        .where(Rule.organisation_id == ctx.org_id, Rule.code == body.code)
        .order_by(Rule.version.desc())
    )
    if current and current.status in {"draft", "pending_approval"}:
        raise APIError(
            409,
            "change_in_progress",
            "A change to this rule is already waiting. Finish or reject it first.",
        )
    r = Rule(
        organisation_id=ctx.org_id,
        **body.model_dump(),
        status="draft",
        version=(current.version + 1) if current else 1,
        previous_id=current.id if current else None,
        created_by=ctx.user.id,
    )
    if body.kind == "builtin":
        t = BY_CODE[body.code]
        r.typology = t.family
    db.add(r)
    db.flush()
    audit.record(
        db,
        "rule.drafted",
        actor=ctx.user,
        organisation_id=ctx.org_id,
        resource_type="rule",
        resource_id=r.id,
        details={"code": r.code, "version": r.version},
        request=request,
    )
    db.commit()
    return rule_out(db, r)


def _get(db: Session, ctx: OrgContext, rule_id: uuid.UUID) -> Rule:
    r = db.scalar(select(Rule).where(Rule.id == rule_id, Rule.organisation_id == ctx.org_id))
    if r is None:
        raise not_found("Rule")
    return r


@router.post("/rules/{rule_id}/submit")
def submit_rule(
    rule_id: uuid.UUID,
    request: Request,
    ctx: OrgContext = Depends(org_scope(Perm.RULES_EDIT)),
    db: Session = Depends(get_db),
) -> dict:
    r = _get(db, ctx, rule_id)
    if r.status != "draft":
        raise APIError(409, "not_draft", "Only drafts can be submitted.")
    r.status, r.submitted_by = "pending_approval", ctx.user.id
    audit.record(
        db,
        "rule.submitted",
        actor=ctx.user,
        organisation_id=ctx.org_id,
        resource_type="rule",
        resource_id=r.id,
        request=request,
    )
    from app.models import Membership, Notification
    from app.security.rbac import permissions_for

    for uid, role in db.execute(
        select(Membership.user_id, Membership.role).where(
            Membership.organisation_id == ctx.org_id, Membership.status == "active"
        )
    ).all():
        if Perm.RULES_APPROVE in permissions_for(role) and uid not in {r.created_by, ctx.user.id}:
            db.add(
                Notification(
                    user_id=uid,
                    organisation_id=ctx.org_id,
                    kind="rule_approval",
                    severity="info",
                    title=f"Rule change awaiting approval: {r.name}",
                    body=r.change_reason[:300],
                    link="/rules",
                )
            )
    db.commit()
    return rule_out(db, r)


class Decision(BaseModel):
    approve: bool
    comment: str = Field(min_length=3, max_length=2000)


@router.post("/rules/{rule_id}/approve")
def approve_rule(
    rule_id: uuid.UUID,
    body: Decision,
    request: Request,
    ctx: OrgContext = Depends(org_scope(Perm.RULES_APPROVE)),
    db: Session = Depends(get_db),
) -> dict:
    r = _get(db, ctx, rule_id)
    if r.status != "pending_approval":
        raise APIError(409, "not_pending", "This change isn't waiting for approval.")
    if ctx.user.id in {r.created_by, r.submitted_by}:
        raise forbidden("A different person must approve a rule change they didn't make.")
    if body.approve:
        for old in db.scalars(
            select(Rule).where(
                Rule.organisation_id == ctx.org_id, Rule.code == r.code, Rule.status == "active"
            )
        ):
            old.status = "retired"
        r.status, r.approved_by, r.approved_at = "active", ctx.user.id, datetime.now(UTC)
    else:
        r.status = "rejected"
    audit.record(
        db,
        "rule.approved" if body.approve else "rule.rejected",
        actor=ctx.user,
        organisation_id=ctx.org_id,
        resource_type="rule",
        resource_id=r.id,
        details={"code": r.code, "version": r.version, "comment": body.comment},
        request=request,
    )
    db.commit()
    return rule_out(db, r)


@router.post("/rules/{rule_id}/retire")
def retire_rule(
    rule_id: uuid.UUID,
    request: Request,
    ctx: OrgContext = Depends(org_scope(Perm.RULES_APPROVE)),
    db: Session = Depends(get_db),
) -> dict:
    r = _get(db, ctx, rule_id)
    if r.status not in {"active", "draft"}:
        raise APIError(409, "not_active", "Only active rules or drafts can be retired.")
    r.status = "retired"
    audit.record(
        db,
        "rule.retired",
        actor=ctx.user,
        organisation_id=ctx.org_id,
        resource_type="rule",
        resource_id=r.id,
        request=request,
    )
    db.commit()
    return rule_out(db, r)


class TestIn(BaseModel):
    days: int = Field(default=30, ge=1, le=365)
    limit: int = Field(default=5000, ge=10, le=50_000)


@router.post("/rules/{rule_id}/test")
def test_rule(
    rule_id: uuid.UUID,
    body: TestIn,
    ctx: OrgContext = Depends(org_scope(Perm.RULES_READ)),
    db: Session = Depends(get_db),
) -> dict:
    """Replay a rule version against stored assessment features (no live effect)."""
    r = _get(db, ctx, rule_id)
    since = datetime.now(UTC) - timedelta(days=body.days)
    rows = db.execute(
        select(
            RiskAssessment.features,
            Transaction.outcome,
            Transaction.amount,
            Account.ref_hash,
            RiskAssessment.risk_score,
        )
        .join(Transaction, Transaction.id == RiskAssessment.transaction_id)
        .join(Account, Account.id == Transaction.account_id)
        .where(RiskAssessment.organisation_id == ctx.org_id, RiskAssessment.created_at >= since)
        .order_by(RiskAssessment.created_at.desc())
        .limit(body.limit)
    ).all()
    hits = fraud_hits = legit_hits = fraud_total = 0
    value = Decimal(0)
    examples = []
    for features, outcome, amount, ref, score in rows:
        if outcome == "confirmed_fraud":
            fraud_total += 1
        got = engine.evaluate(features, [r], {ref})
        if not any(h.code == r.code for h in got):
            continue
        hits += 1
        value += amount
        if outcome == "confirmed_fraud":
            fraud_hits += 1
        elif outcome == "legitimate":
            legit_hits += 1
        if len(examples) < 5:
            examples.append({"amount": float(amount), "outcome": outcome, "score": score})
    labelled = fraud_hits + legit_hits
    return {
        "evaluated": len(rows),
        "hits": hits,
        "hit_rate": round(hits / len(rows), 4) if rows else 0,
        "value_flagged": float(value),
        "confirmed_fraud_caught": fraud_hits,
        "confirmed_fraud_total": fraud_total,
        "known_legitimate_flagged": legit_hits,
        "precision_on_labelled": round(fraud_hits / labelled, 3) if labelled else None,
        "examples": examples,
        "note": "Replayed against features stored with past assessments. Labels come from "
        "case outcomes and institution feedback; unlabelled hits are unknown, not "
        "false positives.",
    }


# --- Risk policy ------------------------------------------------------------------------------


class PolicyIn(BaseModel):
    review_at: int = Field(ge=1, le=100)
    hold_enabled: bool
    hold_at: int = Field(ge=1, le=100)
    alert_at: int = Field(ge=1, le=100)
    fallback: Literal["fail_open", "fail_closed", "institution"]
    large_amount: Decimal = Field(gt=0)
    reason: str = Field(min_length=5, max_length=2000)


def policy_out(p: RiskPolicy) -> dict:
    return {
        "version": p.version,
        "review_at": p.review_at,
        "hold_enabled": p.hold_enabled,
        "hold_at": p.hold_at,
        "alert_at": p.alert_at,
        "fallback": p.fallback,
        "large_amount": float(p.large_amount),
        "created_at": p.created_at,
    }


@router.get("/policy")
def get_policy(
    ctx: OrgContext = Depends(org_scope(Perm.RULES_READ)), db: Session = Depends(get_db)
) -> dict:
    p = engine.get_policy(db, ctx.org_id)
    db.commit()
    history = db.scalars(
        select(RiskPolicy)
        .where(RiskPolicy.organisation_id == ctx.org_id)
        .order_by(RiskPolicy.version.desc())
        .limit(20)
    ).all()
    return {**policy_out(p), "history": [policy_out(h) for h in history]}


@router.put("/policy")
def set_policy(
    body: PolicyIn,
    request: Request,
    ctx: OrgContext = Depends(org_scope(Perm.POLICY_MANAGE)),
    db: Session = Depends(get_db),
) -> dict:
    if body.hold_enabled and body.hold_at < body.review_at:
        raise APIError(422, "invalid_policy", "The hold level must be at or above review.")
    current = engine.get_policy(db, ctx.org_id)
    current.active = False
    p = RiskPolicy(
        organisation_id=ctx.org_id,
        version=current.version + 1,
        **body.model_dump(exclude={"reason"}),
        created_by=ctx.user.id,
    )
    db.add(p)
    audit.record(
        db,
        "policy.changed",
        actor=ctx.user,
        organisation_id=ctx.org_id,
        resource_type="policy",
        resource_id=p.version,
        details={**{k: str(v) for k, v in body.model_dump().items()}},
        request=request,
    )
    db.commit()
    return policy_out(p)


@router.get("/rules/catalogue")
def catalogue(
    ctx: OrgContext = Depends(org_scope(Perm.RULES_READ)), days: int = Query(default=7, ge=1, le=90)
) -> dict:
    return {"features": FEATURE_CATALOGUE, "operators": list(OPS), "days": days}
