"""Dashboard metrics. Value at risk, confirmed loss and prevented loss are always separate."""

from datetime import UTC, datetime, timedelta

from fastapi import APIRouter, Depends, Query
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.api.deps import OrgContext, org_scope
from app.core.db import get_db
from app.fraud.engine import FAMILY_LABELS
from app.models import Alert, ApiKey, FraudCase, IngestionError, RiskAssessment, Transaction
from app.security.rbac import Perm

router = APIRouter(prefix="/analytics", tags=["Analytics"])
READ = org_scope(Perm.ANALYTICS_READ)


def _pct(values: list[int], q: float) -> int:
    if not values:
        return 0
    values = sorted(values)
    return values[min(len(values) - 1, int(len(values) * q))]


@router.get("/overview")
def overview(
    days: int = Query(default=30, ge=1, le=365),
    ctx: OrgContext = Depends(READ),
    db: Session = Depends(get_db),
) -> dict:
    since = datetime.now(UTC) - timedelta(days=days)
    in_window = (RiskAssessment.organisation_id == ctx.org_id, RiskAssessment.created_at >= since)
    total = db.scalar(select(func.count()).where(*in_window)) or 0
    flagged = (
        db.scalar(select(func.count()).where(*in_window, RiskAssessment.risk_score >= 40)) or 0
    )
    high = (
        db.scalar(
            select(func.count()).where(
                *in_window, RiskAssessment.risk_level.in_(("high", "critical"))
            )
        )
        or 0
    )
    exposure = (
        db.scalar(
            select(func.coalesce(func.sum(Transaction.amount), 0))
            .join(RiskAssessment, RiskAssessment.transaction_id == Transaction.id)
            .where(*in_window, RiskAssessment.risk_level.in_(("high", "critical")))
        )
        or 0
    )
    cases_window = (FraudCase.organisation_id == ctx.org_id, FraudCase.closed_at >= since)
    confirmed_loss = (
        db.scalar(select(func.coalesce(func.sum(FraudCase.confirmed_loss), 0)).where(*cases_window))
        or 0
    )
    prevented = (
        db.scalar(select(func.coalesce(func.sum(FraudCase.prevented_loss), 0)).where(*cases_window))
        or 0
    )
    confirmed_value = (
        db.scalar(
            select(func.coalesce(func.sum(Transaction.amount), 0)).where(
                Transaction.organisation_id == ctx.org_id,
                Transaction.outcome == "confirmed_fraud",
                Transaction.occurred_at >= since,
            )
        )
        or 0
    )
    open_cases = (
        db.scalar(
            select(func.count()).where(
                FraudCase.organisation_id == ctx.org_id, FraudCase.status != "closed"
            )
        )
        or 0
    )
    open_alerts = (
        db.scalar(
            select(func.count()).where(
                Alert.organisation_id == ctx.org_id, Alert.status != "closed"
            )
        )
        or 0
    )
    closed = db.execute(
        select(Alert.disposition, func.count())
        .where(
            Alert.organisation_id == ctx.org_id,
            Alert.closed_at >= since,
            Alert.disposition.is_not(None),
        )
        .group_by(Alert.disposition)
    ).all()
    dispositions = dict(closed)
    labelled = dispositions.get("confirmed_fraud", 0) + dispositions.get("false_positive", 0)
    latencies = db.scalars(
        select(RiskAssessment.latency_ms)
        .where(*in_window, RiskAssessment.source == "realtime")
        .limit(20000)
    ).all()
    day = func.date_trunc("day", RiskAssessment.created_at)
    trend = db.execute(
        select(
            day,
            func.count(),
            func.count().filter(RiskAssessment.risk_score >= 40),
            func.count().filter(RiskAssessment.risk_level.in_(("high", "critical"))),
        )
        .where(*in_window)
        .group_by(day)
        .order_by(day)
    ).all()
    by_channel = db.execute(
        select(
            Transaction.channel, func.count(), func.count().filter(RiskAssessment.risk_score >= 40)
        )
        .join(RiskAssessment, RiskAssessment.transaction_id == Transaction.id)
        .where(*in_window)
        .group_by(Transaction.channel)
    ).all()
    by_typology = db.execute(
        select(RiskAssessment.typology, func.count())
        .where(*in_window, RiskAssessment.risk_score >= 40, RiskAssessment.typology.is_not(None))
        .group_by(RiskAssessment.typology)
        .order_by(func.count().desc())
    ).all()
    keys = db.scalars(
        select(ApiKey).where(ApiKey.organisation_id == ctx.org_id, ApiKey.status == "active")
    ).all()
    last_event = max((k.last_used_at for k in keys if k.last_used_at), default=None)
    errors_24h = (
        db.scalar(
            select(func.count()).where(
                IngestionError.organisation_id == ctx.org_id,
                IngestionError.created_at >= datetime.now(UTC) - timedelta(hours=24),
            )
        )
        or 0
    )
    return {
        "days": days,
        "assessed": total,
        "flagged": flagged,
        "high_risk": high,
        "open_alerts": open_alerts,
        "open_investigations": open_cases,
        "value_at_risk": float(exposure),
        "confirmed_fraud_value": float(confirmed_value),
        "confirmed_loss": float(confirmed_loss),
        "prevented_loss": float(prevented),
        "false_positive_rate": round(dispositions.get("false_positive", 0) / labelled, 3)
        if labelled
        else None,
        "dispositions": dispositions,
        "latency_p50_ms": _pct(latencies, 0.5),
        "latency_p95_ms": _pct(latencies, 0.95),
        "trend": [
            {"day": d.date().isoformat(), "assessed": n, "flagged": f, "high": h}
            for d, n, f, h in trend
        ],
        "by_channel": [{"channel": c, "assessed": n, "flagged": f} for c, n, f in by_channel],
        "by_typology": [
            {"typology": t, "label": FAMILY_LABELS.get(t, t), "count": n} for t, n in by_typology
        ],
        "integration": {
            "active_keys": len(keys),
            "last_event_at": last_event,
            "errors_24h": errors_24h,
        },
    }


@router.get("/performance")
def performance(
    days: int = Query(default=90, ge=7, le=365),
    ctx: OrgContext = Depends(READ),
    db: Session = Depends(get_db),
) -> dict:
    """Detection quality from labelled outcomes, by typology."""
    since = datetime.now(UTC) - timedelta(days=days)
    rows = db.execute(
        select(
            RiskAssessment.typology,
            func.count().filter(
                Transaction.outcome == "confirmed_fraud", RiskAssessment.risk_score >= 40
            ),
            func.count().filter(
                Transaction.outcome == "legitimate", RiskAssessment.risk_score >= 40
            ),
            func.count().filter(
                Transaction.outcome == "confirmed_fraud", RiskAssessment.risk_score < 40
            ),
        )
        .join(Transaction, Transaction.id == RiskAssessment.transaction_id)
        .where(RiskAssessment.organisation_id == ctx.org_id, RiskAssessment.created_at >= since)
        .group_by(RiskAssessment.typology)
    ).all()
    out = []
    for typ, tp, fp, fn in rows:
        if not (tp or fp or fn):
            continue
        out.append(
            {
                "typology": typ or "none",
                "label": FAMILY_LABELS.get(typ or "", "No typology"),
                "true_positives": tp,
                "false_positives": fp,
                "missed": fn,
                "precision": round(tp / (tp + fp), 3) if tp + fp else None,
                "recall": round(tp / (tp + fn), 3) if tp + fn else None,
            }
        )
    close_times = db.execute(
        select(Alert.created_at, Alert.closed_at).where(
            Alert.organisation_id == ctx.org_id, Alert.closed_at >= since
        )
    ).all()
    hours = [int((c - o).total_seconds() // 3600) for o, c in close_times]
    return {
        "days": days,
        "by_typology": out,
        "alerts_closed": len(hours),
        "median_hours_to_close": _pct(hours, 0.5),
        "note": "Precision and recall use only transactions with a recorded outcome. Measure "
        "against your existing controls before drawing conclusions.",
    }
