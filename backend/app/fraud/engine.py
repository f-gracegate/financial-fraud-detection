"""The risk engine: rules → score → level → recommendation, with a full audit record.

Scores combine with diminishing returns (each extra signal closes part of the gap to 100, and
signals from the same typology family count for less). The score is an assessment, not a
calibrated probability. The institution's own system makes the payment decision.
"""

import hashlib
import json
import time
import uuid
from collections import defaultdict
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from decimal import Decimal

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.config import settings
from app.fraud import features as feature_engine
from app.fraud.typologies import BUILTINS, Hit, custom_hit
from app.models import (
    Account,
    Alert,
    Membership,
    Notification,
    Organisation,
    RiskAssessment,
    RiskPolicy,
    Rule,
    Transaction,
)
from app.security.rbac import Perm, permissions_for
from app.services import webhooks

MODEL_VERSION = "ffd-rules-1.0"
LEVELS = ((80, "critical"), (60, "high"), (40, "medium"), (20, "guarded"), (0, "low"))
FAMILY_LABELS = {
    "amount": "Unusual amount",
    "velocity": "Velocity and frequency",
    "beneficiary": "Beneficiary risk",
    "account_takeover": "Account takeover",
    "mule": "Mule-account indicators",
    "momo": "Mobile money fraud",
    "intel": "Confirmed fraud link",
    "custom": "Institution rule",
}


def level_for(score: int) -> str:
    return next(level for floor, level in LEVELS if score >= floor)


def get_policy(db: Session, org_id: uuid.UUID) -> RiskPolicy:
    policy = db.scalar(
        select(RiskPolicy)
        .where(RiskPolicy.organisation_id == org_id, RiskPolicy.active.is_(True))
        .order_by(RiskPolicy.version.desc())
    )
    if policy is None:
        policy = RiskPolicy(organisation_id=org_id, version=1)
        db.add(policy)
        db.flush()
    return policy


def active_rules(db: Session, org_id: uuid.UUID) -> list[Rule]:
    return list(
        db.scalars(select(Rule).where(Rule.organisation_id == org_id, Rule.status == "active"))
    )


def ruleset_version(rules: list[Rule]) -> str:
    stamp = ",".join(sorted(f"{r.code}:{r.version}" for r in rules))
    return "rules-" + hashlib.sha256(stamp.encode()).hexdigest()[:10]


def evaluate(features: dict, rules: list[Rule], refs: set[str]) -> list[Hit]:
    """Run built-ins (with any approved overrides) and custom rules against features."""
    overrides = {r.code: r for r in rules if r.kind == "builtin"}
    hits: list[Hit] = []
    for t in BUILTINS:
        r = overrides.get(t.code)
        if r is not None and (not r.enabled or refs & set(r.exceptions)):
            continue
        config = {**t.defaults, **(r.config if r else {})}
        reason = t.check(features, config)
        if reason:
            hits.append(
                Hit(
                    t.code,
                    t.name,
                    t.family,
                    r.weight if r else t.weight,
                    r.severity if r else t.severity,
                    reason,
                    str(r.id) if r else None,
                    r.version if r else None,
                )
            )
    for r in rules:
        if r.kind != "custom" or not r.enabled or refs & set(r.exceptions):
            continue
        reason = custom_hit(r.config, features)
        if reason:
            hits.append(
                Hit(
                    r.code,
                    r.name,
                    r.typology or "custom",
                    r.weight,
                    r.severity,
                    reason,
                    str(r.id),
                    r.version,
                    custom=True,
                )
            )
    return hits


def score(hits: list[Hit]) -> int:
    remaining = 1.0
    per_family: dict[str, int] = defaultdict(int)
    for h in sorted(hits, key=lambda h: -h.weight):
        n = per_family[h.family]
        factor = 1.0 if n == 0 else (0.6 if n == 1 else 0.35)
        remaining *= 1 - min(h.weight, 99) / 100 * factor
        per_family[h.family] += 1
    value = round((1 - remaining) * 100)
    if any(h.family == "intel" for h in hits):
        value = max(value, 85)
    return max(0, min(100, value))


def confidence(hits: list[Hit], degraded: bool) -> str:
    families = {h.family for h in hits if h.weight >= 25}
    if any(h.family == "intel" for h in hits) or len(families) >= 3:
        return "high"
    if degraded:
        return "low"
    if len(families) >= 2 or any(h.weight >= 40 for h in hits):
        return "medium" if len(hits) < 3 else "high"
    return "medium" if hits else "medium"


def recommend(value: int, policy: RiskPolicy) -> str:
    if policy.hold_enabled and value >= policy.hold_at:
        return "hold"
    if value >= policy.review_at:
        return "review"
    return "allow"


def next_steps(level: str, typology: str | None, action: str) -> list[str]:
    steps: list[str] = []
    if action == "hold":
        steps.append(
            "Hold under your approved policy and verify with the customer through an "
            "independent, known channel before releasing."
        )
    elif action == "review":
        steps.append("Review before or soon after processing; consider step-up verification.")
    if typology == "account_takeover":
        steps.append("Confirm recent sign-ins, resets and contact changes with the customer.")
    if typology == "mule":
        steps.append("Review the beneficiary network for linked accounts before concluding.")
    if typology == "momo":
        steps.append(
            "Check wallet access changes (SIM, PIN, device) with the customer and telecom partner."
        )
    if level in {"high", "critical"}:
        steps.append("Record the outcome so detection can improve.")
    return steps or ["No action needed beyond normal processing."]


@dataclass
class Result:
    assessment: RiskAssessment
    hits: list[Hit]
    steps: list[str]
    alert: Alert | None


def assess(
    db: Session,
    org: Organisation,
    tx: Transaction,
    *,
    source: str = "realtime",
    started: float | None = None,
) -> Result:
    started = started or time.perf_counter()
    policy = get_policy(db, org.id)
    rules = active_rules(db, org.id)
    feats, degraded = feature_engine.compute(db, tx, policy.large_amount)
    refs = {db.get(Account, tx.account_id).ref_hash}
    hits = evaluate(feats, rules, refs)
    value = score(hits)
    level = level_for(value)
    action = recommend(value, policy)
    fam: dict[str, int] = defaultdict(int)
    for h in hits:
        fam[h.family] += h.weight
    typology = max(fam, key=fam.get) if fam else None
    assessment = RiskAssessment(
        organisation_id=org.id,
        transaction_id=tx.id,
        risk_score=value,
        risk_level=level,
        recommended_action=action,
        confidence=confidence(hits, degraded),
        typology=typology,
        signals=[
            {
                "code": h.code,
                "name": h.name,
                "family": h.family,
                "family_label": FAMILY_LABELS.get(h.family, h.family),
                "severity": h.severity,
                "weight": h.weight,
                "reason": h.reason,
                "rule_id": h.rule_id,
                "rule_version": h.rule_version,
                "custom": h.custom,
                "source": "rules",
            }
            for h in sorted(hits, key=lambda h: -h.weight)
        ],
        features=json.loads(json.dumps(feats, default=str)),
        ruleset_version=ruleset_version(rules),
        model_version=MODEL_VERSION,
        policy_version=policy.version,
        degraded=degraded,
        source=source,
    )
    db.add(assessment)
    db.flush()
    assessment.latency_ms = int((time.perf_counter() - started) * 1000)
    acct = db.get(Account, tx.account_id)
    order = {"low": 0, "guarded": 1, "medium": 2, "high": 3, "critical": 4}
    if order[level] > order.get(acct.risk_level, 0):
        acct.risk_level = level
    alert = None
    if value >= policy.alert_at:
        alert = raise_alert(db, org, tx, assessment)
    if level in {"high", "critical"}:
        webhooks.emit(
            db,
            org.id,
            "assessment.high_risk",
            {
                "assessment_id": str(assessment.id),
                "transaction_ref": tx.transaction_ref,
                "risk_score": value,
                "risk_level": level,
                "recommended_action": action,
            },
        )
    return Result(assessment, hits, next_steps(level, typology, action), alert)


def _alert_title(tx: Transaction, assessment: RiskAssessment) -> str:
    label = FAMILY_LABELS.get(assessment.typology or "", "Suspicious activity")
    return f"{label}: GH₵{tx.amount:,.2f} {tx.transaction_type.replace('_', ' ')}"


def raise_alert(
    db: Session, org: Organisation, tx: Transaction, assessment: RiskAssessment
) -> Alert:
    """Create an alert, or merge into an open one for the same account (deduplication)."""
    window = datetime.now(UTC) - timedelta(minutes=settings.alert_dedupe_minutes)
    existing = db.scalar(
        select(Alert)
        .where(
            Alert.organisation_id == org.id,
            Alert.account_id == tx.account_id,
            Alert.status.in_(("new", "assigned", "investigating")),
            Alert.updated_at >= window,
        )
        .order_by(Alert.created_at.desc())
    )
    if existing:
        existing.assessment_ids = [*existing.assessment_ids, str(assessment.id)]
        existing.amount_at_risk = Decimal(existing.amount_at_risk) + tx.amount
        if assessment.risk_score > existing.risk_score:
            existing.risk_score = assessment.risk_score
            existing.risk_level = assessment.risk_level
            existing.assessment_id = assessment.id
            existing.typology = assessment.typology
            existing.title = _alert_title(tx, assessment)
        existing.updated_at = datetime.now(UTC)
        webhooks.emit(
            db,
            org.id,
            "alert.updated",
            {"alert_id": str(existing.id), "risk_score": existing.risk_score},
        )
        return existing
    n = (db.scalar(select(func.count()).where(Alert.organisation_id == org.id)) or 0) + 1
    alert = Alert(
        organisation_id=org.id,
        reference=f"ALT-{n:06d}",
        account_id=tx.account_id,
        assessment_id=assessment.id,
        assessment_ids=[str(assessment.id)],
        title=_alert_title(tx, assessment),
        risk_level=assessment.risk_level,
        risk_score=assessment.risk_score,
        typology=assessment.typology,
        amount_at_risk=tx.amount,
    )
    db.add(alert)
    db.flush()
    webhooks.emit(
        db,
        org.id,
        "alert.created",
        {
            "alert_id": str(alert.id),
            "reference": alert.reference,
            "risk_level": alert.risk_level,
            "transaction_ref": tx.transaction_ref,
        },
    )
    if assessment.risk_level in {"high", "critical"}:
        for user_id, role in db.execute(
            select(Membership.user_id, Membership.role).where(
                Membership.organisation_id == org.id, Membership.status == "active"
            )
        ).all():
            if Perm.ALERTS_MANAGE in permissions_for(role):
                db.add(
                    Notification(
                        user_id=user_id,
                        organisation_id=org.id,
                        kind="alert",
                        severity=assessment.risk_level,
                        title=f"{assessment.risk_level.title()} fraud alert {alert.reference}",
                        body=alert.title,
                        link=f"/alerts/{alert.id}",
                    )
                )
    return alert
