"""Analyst views of transactions, accounts and beneficiaries (references are masked)."""

import uuid
from datetime import datetime, timedelta
from decimal import Decimal

from fastapi import APIRouter, Depends, Query, Request
from pydantic import BaseModel
from sqlalchemy import and_, func, or_, select
from sqlalchemy.orm import Session

from app.api.deps import OrgContext, org_scope
from app.core.db import get_db
from app.core.errors import not_found
from app.fraud import engine
from app.fraud.engine import FAMILY_LABELS
from app.fraud.network import graph
from app.models import (
    Account,
    AccountEvent,
    Alert,
    AuditLog,
    Beneficiary,
    FraudCase,
    RiskAssessment,
    Transaction,
    WatchlistEntry,
)
from app.security.rbac import Perm
from app.services import audit

router = APIRouter(tags=["Activity"])
READ = org_scope(Perm.ACTIVITY_READ)


def _ben_label(db: Session, ben_id) -> dict | None:
    if not ben_id:
        return None
    b = db.get(Beneficiary, ben_id)
    return {"id": b.id, "ref_hint": b.ref_hint, "kind": b.kind, "account_id": b.account_id}


def tx_row(
    db: Session,
    tx: Transaction,
    a: RiskAssessment | None,
    acct: Account | None = None,
    alert: Alert | None = None,
) -> dict:
    acct = acct or db.get(Account, tx.account_id)
    return {
        "id": tx.id,
        "transaction_ref": tx.transaction_ref,
        "occurred_at": tx.occurred_at,
        "account": {"id": acct.id, "ref_hint": acct.ref_hint, "type": acct.account_type},
        "beneficiary": _ben_label(db, tx.beneficiary_id),
        "direction": tx.direction,
        "amount": float(tx.amount),
        "currency": tx.currency,
        "channel": tx.channel,
        "transaction_type": tx.transaction_type,
        "status": tx.status,
        "institution_decision": tx.institution_decision,
        "outcome": tx.outcome,
        "risk_score": a.risk_score if a else None,
        "risk_level": a.risk_level if a else None,
        "recommended_action": a.recommended_action if a else None,
        "typology": a.typology if a else None,
        "typology_label": FAMILY_LABELS.get(a.typology or "") if a else None,
        "alert": {"id": alert.id, "reference": alert.reference, "status": alert.status}
        if alert
        else None,
    }


def latest_assessments(db: Session, tx_ids: list) -> dict:
    if not tx_ids:
        return {}
    rows = db.scalars(
        select(RiskAssessment)
        .where(RiskAssessment.transaction_id.in_(tx_ids))
        .order_by(RiskAssessment.created_at)
    ).all()
    return {r.transaction_id: r for r in rows}


@router.get("/transactions")
def list_transactions(
    level: str | None = None,
    channel: str | None = None,
    transaction_type: str | None = None,
    min_amount: Decimal | None = None,
    max_amount: Decimal | None = None,
    since: datetime | None = None,
    until: datetime | None = None,
    account_id: uuid.UUID | None = None,
    q: str | None = Query(default=None, max_length=100),
    flagged: bool = False,
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=50, ge=1, le=200),
    ctx: OrgContext = Depends(READ),
    db: Session = Depends(get_db),
) -> dict:
    latest = (
        select(RiskAssessment.transaction_id, func.max(RiskAssessment.risk_score).label("score"))
        .group_by(RiskAssessment.transaction_id)
        .subquery()
    )
    query = (
        select(Transaction, latest.c.score)
        .outerjoin(latest, latest.c.transaction_id == Transaction.id)
        .where(Transaction.organisation_id == ctx.org_id)
    )
    if level:
        floors = {
            "critical": (80, 101),
            "high": (60, 80),
            "medium": (40, 60),
            "guarded": (20, 40),
            "low": (0, 20),
        }
        lo, hi = floors.get(level, (0, 101))
        query = query.where(latest.c.score >= lo, latest.c.score < hi)
    if flagged:
        query = query.where(latest.c.score >= 40)
    if channel:
        query = query.where(Transaction.channel == channel)
    if transaction_type:
        query = query.where(Transaction.transaction_type == transaction_type)
    if min_amount is not None:
        query = query.where(Transaction.amount >= min_amount)
    if max_amount is not None:
        query = query.where(Transaction.amount <= max_amount)
    if since:
        query = query.where(Transaction.occurred_at >= since)
    if until:
        query = query.where(Transaction.occurred_at <= until)
    if account_id:
        query = query.where(Transaction.account_id == account_id)
    if q:
        query = query.where(Transaction.transaction_ref.ilike(f"%{q.replace('%', '')}%"))
    total = db.scalar(select(func.count()).select_from(query.subquery())) or 0
    rows = db.execute(
        query.order_by(Transaction.occurred_at.desc())
        .offset((page - 1) * page_size)
        .limit(page_size)
    ).all()
    txs = [t for t, _ in rows]
    assessments = latest_assessments(db, [t.id for t in txs])
    alert_by_assessment = {}
    ids = [a.id for a in assessments.values()]
    if ids:
        for al in db.scalars(select(Alert).where(Alert.organisation_id == ctx.org_id)):
            for aid in al.assessment_ids:
                alert_by_assessment[aid] = al
    items = []
    for t in txs:
        a = assessments.get(t.id)
        items.append(tx_row(db, t, a, alert=alert_by_assessment.get(str(a.id)) if a else None))
    return {"items": items, "total": total, "page": page, "page_size": page_size}


@router.get("/transactions/{tx_id}")
def get_transaction(
    tx_id: uuid.UUID,
    request: Request,
    ctx: OrgContext = Depends(READ),
    db: Session = Depends(get_db),
) -> dict:
    tx = db.scalar(
        select(Transaction).where(
            Transaction.id == tx_id, Transaction.organisation_id == ctx.org_id
        )
    )
    if tx is None:
        raise not_found("Transaction")
    assessments = db.scalars(
        select(RiskAssessment)
        .where(RiskAssessment.transaction_id == tx.id)
        .order_by(RiskAssessment.created_at)
    ).all()
    latest = assessments[-1] if assessments else None
    acct = db.get(Account, tx.account_id)
    history = db.scalars(
        select(Transaction)
        .where(Transaction.account_id == tx.account_id, Transaction.occurred_at < tx.occurred_at)
        .order_by(Transaction.occurred_at.desc())
        .limit(15)
    ).all()
    ben_history = []
    if tx.beneficiary_id:
        ben_history = db.scalars(
            select(Transaction)
            .where(Transaction.beneficiary_id == tx.beneficiary_id, Transaction.id != tx.id)
            .order_by(Transaction.occurred_at.desc())
            .limit(15)
        ).all()
    events = db.scalars(
        select(AccountEvent)
        .where(
            AccountEvent.account_id == tx.account_id,
            AccountEvent.occurred_at <= tx.occurred_at,
            AccountEvent.occurred_at >= tx.occurred_at - timedelta(days=3),
        )
        .order_by(AccountEvent.occurred_at.desc())
        .limit(30)
    ).all()
    ids = [str(a.id) for a in assessments]
    alerts = [
        al
        for al in db.scalars(
            select(Alert).where(
                Alert.organisation_id == ctx.org_id, Alert.account_id == tx.account_id
            )
        )
        if set(al.assessment_ids) & set(ids)
    ]
    trail = db.scalars(
        select(AuditLog)
        .where(AuditLog.organisation_id == ctx.org_id, AuditLog.resource_id == str(tx.id))
        .order_by(AuditLog.created_at.desc())
        .limit(50)
    ).all()
    audit.record(
        db,
        "transaction.viewed",
        actor=ctx.user,
        organisation_id=ctx.org_id,
        resource_type="transaction",
        resource_id=tx.id,
        request=request,
    )
    db.commit()
    return {
        **tx_row(db, tx, latest, acct, alerts[0] if alerts else None),
        "location_hint": tx.location_hint,
        "device_seen": bool(tx.device_id),
        "next_steps": engine.next_steps(
            latest.risk_level, latest.typology, latest.recommended_action
        )
        if latest
        else [],
        "assessments": [
            {
                "id": a.id,
                "risk_score": a.risk_score,
                "risk_level": a.risk_level,
                "recommended_action": a.recommended_action,
                "confidence": a.confidence,
                "typology": a.typology,
                "signals": a.signals,
                "features": a.features,
                "ruleset_version": a.ruleset_version,
                "model_version": a.model_version,
                "policy_version": a.policy_version,
                "latency_ms": a.latency_ms,
                "degraded": a.degraded,
                "source": a.source,
                "created_at": a.created_at,
            }
            for a in assessments
        ],
        "account_history": [tx_row(db, h, None, acct) for h in history],
        "beneficiary_history": [tx_row(db, h, None) for h in ben_history],
        "account_events": [
            {
                "event_type": e.event_type,
                "occurred_at": e.occurred_at,
                "source": e.source,
                "new_device": bool(e.device_id),
                "details": e.details,
            }
            for e in events
        ],
        "alerts": [
            {"id": a.id, "reference": a.reference, "status": a.status, "risk_level": a.risk_level}
            for a in alerts
        ],
        "audit": [
            {"action": r.action, "actor": r.actor_label, "created_at": r.created_at} for r in trail
        ],
    }


@router.get("/accounts")
def list_accounts(
    risk_level: str | None = None,
    watch: bool | None = None,
    q: str | None = Query(default=None, max_length=20),
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=50, ge=1, le=200),
    ctx: OrgContext = Depends(READ),
    db: Session = Depends(get_db),
) -> dict:
    query = select(Account).where(Account.organisation_id == ctx.org_id)
    if risk_level:
        query = query.where(Account.risk_level == risk_level)
    if watch is not None:
        query = query.where(Account.watch.is_(watch))
    if q:
        query = query.where(Account.ref_hint.ilike(f"%{q.replace('%', '')}%"))
    total = db.scalar(select(func.count()).select_from(query.subquery())) or 0
    order = {"critical": 0, "high": 1, "medium": 2, "guarded": 3, "low": 4}
    rows = db.scalars(
        query.order_by(Account.last_activity_at.desc().nullslast())
        .offset((page - 1) * page_size)
        .limit(page_size)
    ).all()
    items = sorted(
        [
            {
                "id": a.id,
                "ref_hint": a.ref_hint,
                "account_type": a.account_type,
                "risk_level": a.risk_level,
                "watch": a.watch,
                "last_activity_at": a.last_activity_at,
                "opened_at": a.opened_at,
            }
            for a in rows
        ],
        key=lambda r: order.get(r["risk_level"], 9),
    )
    return {"items": items, "total": total, "page": page, "page_size": page_size}


@router.get("/accounts/{account_id}/profile")
def account_profile(
    account_id: uuid.UUID, ctx: OrgContext = Depends(READ), db: Session = Depends(get_db)
) -> dict:
    acct = db.scalar(
        select(Account).where(Account.id == account_id, Account.organisation_id == ctx.org_id)
    )
    if acct is None:
        raise not_found("Account")
    since = func.now() - timedelta(days=90)
    debit = and_(
        Transaction.account_id == acct.id,
        Transaction.direction == "debit",
        Transaction.occurred_at >= since,
    )
    stats = db.execute(
        select(
            func.count(),
            func.avg(Transaction.amount),
            func.percentile_cont(0.5).within_group(Transaction.amount),
            func.max(Transaction.amount),
        ).where(debit)
    ).one()
    days_active = (
        db.scalar(
            select(
                func.count(func.distinct(func.date_trunc("day", Transaction.occurred_at)))
            ).where(debit)
        )
        or 0
    )
    top_bens = db.execute(
        select(Transaction.beneficiary_id, func.count(), func.sum(Transaction.amount))
        .where(debit, Transaction.beneficiary_id.is_not(None))
        .group_by(Transaction.beneficiary_id)
        .order_by(func.count().desc())
        .limit(8)
    ).all()
    channels = db.execute(
        select(Transaction.channel, func.count())
        .where(debit)
        .group_by(Transaction.channel)
        .order_by(func.count().desc())
    ).all()
    hours = db.execute(
        select(func.extract("hour", Transaction.occurred_at), func.count())
        .where(debit)
        .group_by(func.extract("hour", Transaction.occurred_at))
    ).all()
    events = db.scalars(
        select(AccountEvent)
        .where(AccountEvent.account_id == acct.id)
        .order_by(AccountEvent.occurred_at.desc())
        .limit(25)
    ).all()
    alerts = db.scalars(
        select(Alert).where(Alert.account_id == acct.id).order_by(Alert.created_at.desc()).limit(20)
    ).all()
    devices = db.scalar(select(func.count(func.distinct(Transaction.device_id))).where(debit)) or 0
    watch = db.scalar(
        select(WatchlistEntry).where(
            WatchlistEntry.organisation_id == ctx.org_id,
            WatchlistEntry.entity_type == "account",
            WatchlistEntry.entity_id == acct.id,
            WatchlistEntry.active.is_(True),
        )
    )
    cases = [
        c
        for c in db.scalars(select(FraudCase).where(FraudCase.organisation_id == ctx.org_id))
        if str(acct.id) in c.account_ids
    ]
    count, avg, median, mx = stats
    return {
        "account": {
            "id": acct.id,
            "ref_hint": acct.ref_hint,
            "account_type": acct.account_type,
            "risk_level": acct.risk_level,
            "watch": acct.watch,
            "opened_at": acct.opened_at,
            "first_seen_at": acct.first_seen_at,
            "last_activity_at": acct.last_activity_at,
            "confirmed_fraud_link": bool(watch),
        },
        "behaviour": {
            "outgoing_90d": count,
            "average_amount": float(avg or 0),
            "median_amount": float(median or 0),
            "largest_amount": float(mx or 0),
            "per_active_day": round(count / days_active, 1) if days_active else 0,
            "devices_used": devices,
            "channels": [{"channel": c, "count": n} for c, n in channels],
            "hours": sorted(
                [{"hour": int(h), "count": n} for h, n in hours], key=lambda r: r["hour"]
            ),
            "common_beneficiaries": [
                {**(_ben_label(db, b) or {}), "count": n, "total": float(t)} for b, n, t in top_bens
            ],
        },
        "events": [
            {
                "event_type": e.event_type,
                "occurred_at": e.occurred_at,
                "source": e.source,
                "new_device": bool(e.device_id),
            }
            for e in events
        ],
        "alerts": [
            {
                "id": a.id,
                "reference": a.reference,
                "title": a.title,
                "risk_level": a.risk_level,
                "status": a.status,
                "created_at": a.created_at,
            }
            for a in alerts
        ],
        "cases": [{"id": c.id, "case_number": c.case_number, "status": c.status} for c in cases],
    }


@router.get("/accounts/{account_id}/relationships")
def account_relationships(
    account_id: uuid.UUID,
    days: int = Query(default=30, ge=1, le=180),
    depth: int = Query(default=2, ge=1, le=3),
    ctx: OrgContext = Depends(READ),
    db: Session = Depends(get_db),
):
    if (
        db.scalar(
            select(Account.id).where(
                Account.id == account_id, Account.organisation_id == ctx.org_id
            )
        )
        is None
    ):
        raise not_found("Account")
    return graph(db, ctx.org_id, account_id, days=days, depth=depth)


class WatchIn(BaseModel):
    watch: bool


@router.post("/accounts/{account_id}/watch")
def set_watch(
    account_id: uuid.UUID,
    body: WatchIn,
    request: Request,
    ctx: OrgContext = Depends(org_scope(Perm.WATCHLIST_MANAGE)),
    db: Session = Depends(get_db),
) -> dict:
    acct = db.scalar(
        select(Account).where(Account.id == account_id, Account.organisation_id == ctx.org_id)
    )
    if acct is None:
        raise not_found("Account")
    acct.watch = body.watch
    audit.record(
        db,
        "account.watch_changed",
        actor=ctx.user,
        organisation_id=ctx.org_id,
        resource_type="account",
        resource_id=acct.id,
        details={"watch": body.watch},
        request=request,
    )
    db.commit()
    return {"watch": acct.watch}


@router.get("/beneficiaries/{beneficiary_id}/risk")
def beneficiary_risk(
    beneficiary_id: uuid.UUID, ctx: OrgContext = Depends(READ), db: Session = Depends(get_db)
) -> dict:
    ben = db.scalar(
        select(Beneficiary).where(
            Beneficiary.id == beneficiary_id, Beneficiary.organisation_id == ctx.org_id
        )
    )
    if ben is None:
        raise not_found("Beneficiary")
    day = func.now() - timedelta(days=1)
    week = func.now() - timedelta(days=7)
    senders_24h = (
        db.scalar(
            select(func.count(func.distinct(Transaction.account_id))).where(
                Transaction.beneficiary_id == ben.id, Transaction.occurred_at >= day
            )
        )
        or 0
    )
    senders_7d = (
        db.scalar(
            select(func.count(func.distinct(Transaction.account_id))).where(
                Transaction.beneficiary_id == ben.id, Transaction.occurred_at >= week
            )
        )
        or 0
    )
    received_7d = (
        db.scalar(
            select(func.coalesce(func.sum(Transaction.amount), 0)).where(
                Transaction.beneficiary_id == ben.id, Transaction.occurred_at >= week
            )
        )
        or 0
    )
    flagged = db.scalar(
        select(WatchlistEntry).where(
            WatchlistEntry.organisation_id == ctx.org_id,
            or_(
                and_(
                    WatchlistEntry.entity_type == "beneficiary", WatchlistEntry.entity_id == ben.id
                ),
                and_(
                    WatchlistEntry.entity_type == "account",
                    WatchlistEntry.entity_id == ben.account_id,
                ),
            ),
            WatchlistEntry.active.is_(True),
        )
    )
    reasons = []
    if flagged:
        reasons.append("Linked to a confirmed fraud case.")
    if senders_24h >= 5:
        reasons.append(f"Paid by {senders_24h} different accounts in 24 hours.")
    level = "high" if flagged or senders_24h >= 5 else ("medium" if senders_7d >= 8 else "low")
    return {
        "id": ben.id,
        "ref_hint": ben.ref_hint,
        "kind": ben.kind,
        "first_seen_at": ben.first_seen_at,
        "senders_24h": senders_24h,
        "senders_7d": senders_7d,
        "received_7d": float(received_7d),
        "linked_account_id": ben.account_id,
        "risk_level": level,
        "reasons": reasons,
    }
