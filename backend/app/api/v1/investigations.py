"""Fraud alerts and investigation cases.

Alert dispositions and case outcomes are controlled lists. Escalated cases need a senior
investigator (someone other than the assignee) to approve the closing outcome. Confirming fraud
records the outcome on the transactions and adds the destination to the institution's
watchlist; it never freezes accounts or reverses payments.
"""

import hashlib
import uuid
from datetime import UTC, datetime
from decimal import Decimal
from typing import Literal

from fastapi import APIRouter, Depends, File, Query, Request, UploadFile
from fastapi.responses import Response
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.api.deps import OrgContext, org_scope
from app.core.config import settings
from app.core.db import get_db
from app.core.errors import APIError, forbidden, not_found
from app.fraud.engine import FAMILY_LABELS
from app.models import (
    Account,
    Alert,
    CaseEvent,
    CaseEvidence,
    FraudCase,
    Membership,
    Notification,
    RiskAssessment,
    Transaction,
    User,
    WatchlistEntry,
)
from app.security.rbac import Perm, permissions_for
from app.services import audit, storage, webhooks

router = APIRouter(tags=["Investigations"])

DISPOSITIONS = Literal[
    "confirmed_fraud", "false_positive", "legitimate_unusual", "duplicate", "insufficient_evidence"
]
OUTCOMES = Literal["confirmed_fraud", "false_positive", "legitimate", "inconclusive"]


def _name(db: Session, user_id) -> str | None:
    if not user_id:
        return None
    u = db.get(User, user_id)
    return (u.full_name or u.email) if u else None


def _check_member(db: Session, ctx: OrgContext, user_id, perm: Perm = Perm.ALERTS_MANAGE):
    if user_id is None:
        return
    m = db.scalar(
        select(Membership).where(
            Membership.organisation_id == ctx.org_id,
            Membership.user_id == user_id,
            Membership.status == "active",
        )
    )
    if m is None or perm not in permissions_for(m.role):
        raise APIError(422, "invalid_assignee", "Assign to a team member who handles fraud.")


def alert_out(db: Session, a: Alert) -> dict:
    acct = db.get(Account, a.account_id)
    return {
        "id": a.id,
        "reference": a.reference,
        "title": a.title,
        "status": a.status,
        "risk_level": a.risk_level,
        "risk_score": a.risk_score,
        "typology": a.typology,
        "typology_label": FAMILY_LABELS.get(a.typology or ""),
        "amount_at_risk": float(a.amount_at_risk),
        "transactions": len(a.assessment_ids),
        "account": {"id": acct.id, "ref_hint": acct.ref_hint},
        "assignee_id": a.assignee_id,
        "assignee": _name(db, a.assignee_id),
        "disposition": a.disposition,
        "disposition_reason": a.disposition_reason,
        "case_id": a.case_id,
        "merged_into": a.merged_into,
        "created_at": a.created_at,
        "updated_at": a.updated_at,
        "closed_at": a.closed_at,
    }


# --- Alerts -----------------------------------------------------------------------------------


@router.get("/alerts")
def list_alerts(
    status: str | None = Query(default="open"),
    level: str | None = None,
    typology: str | None = None,
    mine: bool = False,
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=50, ge=1, le=200),
    ctx: OrgContext = Depends(org_scope(Perm.ALERTS_READ)),
    db: Session = Depends(get_db),
) -> dict:
    q = select(Alert).where(Alert.organisation_id == ctx.org_id)
    if status == "open":
        q = q.where(Alert.status != "closed")
    elif status and status != "all":
        q = q.where(Alert.status == status)
    if level:
        q = q.where(Alert.risk_level == level)
    if typology:
        q = q.where(Alert.typology == typology)
    if mine:
        q = q.where(Alert.assignee_id == ctx.user.id)
    total = db.scalar(select(func.count()).select_from(q.subquery())) or 0
    rows = db.scalars(
        q.order_by(Alert.risk_score.desc(), Alert.created_at.desc())
        .offset((page - 1) * page_size)
        .limit(page_size)
    ).all()
    return {
        "items": [alert_out(db, a) for a in rows],
        "total": total,
        "page": page,
        "page_size": page_size,
    }


def _get_alert(db: Session, ctx: OrgContext, alert_id: uuid.UUID) -> Alert:
    a = db.scalar(select(Alert).where(Alert.id == alert_id, Alert.organisation_id == ctx.org_id))
    if a is None:
        raise not_found("Alert")
    return a


@router.get("/alerts/{alert_id}")
def get_alert(
    alert_id: uuid.UUID,
    ctx: OrgContext = Depends(org_scope(Perm.ALERTS_READ)),
    db: Session = Depends(get_db),
) -> dict:
    from app.api.v1.activity import tx_row

    a = _get_alert(db, ctx, alert_id)
    assessments = db.scalars(
        select(RiskAssessment)
        .where(RiskAssessment.id.in_([uuid.UUID(i) for i in a.assessment_ids]))
        .order_by(RiskAssessment.created_at)
    ).all()
    items = []
    for asmt in assessments:
        tx = db.get(Transaction, asmt.transaction_id)
        items.append(
            {
                **tx_row(db, tx, asmt),
                "signals": asmt.signals,
                "assessment_id": asmt.id,
                "confidence": asmt.confidence,
            }
        )
    return {**alert_out(db, a), "items": items}


class AlertPatch(BaseModel):
    status: Literal["assigned", "investigating", "escalated", "closed"] | None = None
    assignee_id: uuid.UUID | None = None
    disposition: DISPOSITIONS | None = None
    disposition_reason: str | None = Field(default=None, max_length=2000)


@router.patch("/alerts/{alert_id}")
def update_alert(
    alert_id: uuid.UUID,
    body: AlertPatch,
    request: Request,
    ctx: OrgContext = Depends(org_scope(Perm.ALERTS_MANAGE)),
    db: Session = Depends(get_db),
) -> dict:
    a = _get_alert(db, ctx, alert_id)
    changes = body.model_dump(exclude_unset=True)
    if "assignee_id" in changes:
        _check_member(db, ctx, body.assignee_id)
        a.assignee_id = body.assignee_id
        if a.status == "new":
            a.status = "assigned"
        if body.assignee_id and body.assignee_id != ctx.user.id:
            db.add(
                Notification(
                    user_id=body.assignee_id,
                    organisation_id=ctx.org_id,
                    kind="alert",
                    severity=a.risk_level,
                    title=f"Alert {a.reference} assigned to you",
                    body=a.title,
                    link=f"/alerts/{a.id}",
                )
            )
    if body.status == "closed":
        if not body.disposition:
            raise APIError(422, "disposition_required", "Choose a disposition to close.")
        if (
            body.disposition in {"false_positive", "legitimate_unusual"}
            and len((body.disposition_reason or "").strip()) < 5
        ):
            raise APIError(422, "reason_required", "Explain why this is not fraud.")
        a.status, a.disposition = "closed", body.disposition
        a.disposition_reason = body.disposition_reason
        a.closed_at, a.closed_by = datetime.now(UTC), ctx.user.id
        if body.disposition == "confirmed_fraud":
            _confirm(db, ctx, [a], None)
        elif body.disposition in {"false_positive", "legitimate_unusual"}:
            for asmt_id in a.assessment_ids:
                asmt = db.get(RiskAssessment, uuid.UUID(asmt_id))
                tx = db.get(Transaction, asmt.transaction_id)
                tx.outcome = tx.outcome or "legitimate"
    elif body.status:
        a.status = body.status
    audit.record(
        db,
        "alert.updated",
        actor=ctx.user,
        organisation_id=ctx.org_id,
        resource_type="alert",
        resource_id=a.id,
        details={k: str(v) for k, v in changes.items()},
        request=request,
    )
    webhooks.emit(
        db,
        ctx.org_id,
        "alert.updated",
        {"alert_id": str(a.id), "status": a.status, "disposition": a.disposition},
    )
    db.commit()
    return alert_out(db, a)


class MergeIn(BaseModel):
    alert_ids: list[uuid.UUID] = Field(min_length=1, max_length=50)


@router.post("/alerts/{alert_id}/merge")
def merge_alerts(
    alert_id: uuid.UUID,
    body: MergeIn,
    request: Request,
    ctx: OrgContext = Depends(org_scope(Perm.ALERTS_MANAGE)),
    db: Session = Depends(get_db),
) -> dict:
    target = _get_alert(db, ctx, alert_id)
    for other_id in body.alert_ids:
        if other_id == target.id:
            continue
        other = _get_alert(db, ctx, other_id)
        target.assessment_ids = [
            *target.assessment_ids,
            *[i for i in other.assessment_ids if i not in target.assessment_ids],
        ]
        target.amount_at_risk = Decimal(target.amount_at_risk) + Decimal(other.amount_at_risk)
        if other.risk_score > target.risk_score:
            target.risk_score, target.risk_level = other.risk_score, other.risk_level
        other.status, other.disposition, other.merged_into = "closed", "duplicate", target.id
        other.closed_at, other.closed_by = datetime.now(UTC), ctx.user.id
    audit.record(
        db,
        "alert.merged",
        actor=ctx.user,
        organisation_id=ctx.org_id,
        resource_type="alert",
        resource_id=target.id,
        details={"merged": [str(i) for i in body.alert_ids]},
        request=request,
    )
    db.commit()
    return alert_out(db, target)


# --- Cases ------------------------------------------------------------------------------------


def _event(db: Session, ctx: OrgContext, case: FraudCase, kind: str, message: str) -> None:
    db.add(
        CaseEvent(
            organisation_id=ctx.org_id,
            case_id=case.id,
            actor_id=ctx.user.id,
            actor_label=ctx.user.full_name or ctx.user.email,
            kind=kind,
            message=message,
        )
    )
    case.updated_at = datetime.now(UTC)


def case_out(db: Session, c: FraudCase) -> dict:
    return {
        "id": c.id,
        "case_number": c.case_number,
        "title": c.title,
        "summary": c.summary,
        "status": c.status,
        "priority": c.priority,
        "typology": c.typology,
        "typology_label": FAMILY_LABELS.get(c.typology or ""),
        "assignee_id": c.assignee_id,
        "assignee": _name(db, c.assignee_id),
        "created_by": _name(db, c.created_by),
        "account_ids": c.account_ids,
        "transaction_ids": c.transaction_ids,
        "value_at_risk": float(c.value_at_risk),
        "confirmed_loss": float(c.confirmed_loss),
        "prevented_loss": float(c.prevented_loss),
        "outcome": c.outcome,
        "approval_required": c.approval_required,
        "approved_by": _name(db, c.approved_by),
        "closed_at": c.closed_at,
        "created_at": c.created_at,
        "updated_at": c.updated_at,
    }


class CaseIn(BaseModel):
    title: str = Field(min_length=3, max_length=200)
    summary: str = Field(default="", max_length=10_000)
    priority: Literal["low", "medium", "high", "critical"] = "medium"
    alert_ids: list[uuid.UUID] = Field(default_factory=list, max_length=50)
    transaction_ids: list[uuid.UUID] = Field(default_factory=list, max_length=200)
    assignee_id: uuid.UUID | None = None


@router.post("/cases", status_code=201)
def create_case(
    body: CaseIn,
    request: Request,
    ctx: OrgContext = Depends(org_scope(Perm.CASES_MANAGE)),
    db: Session = Depends(get_db),
) -> dict:
    _check_member(db, ctx, body.assignee_id, Perm.CASES_MANAGE)
    n = (db.scalar(select(func.count()).where(FraudCase.organisation_id == ctx.org_id)) or 0) + 1
    tx_ids: list[str] = []
    accounts: list[str] = []
    value = Decimal(0)
    typology = None
    alerts = [_get_alert(db, ctx, i) for i in body.alert_ids]
    for a in alerts:
        typology = typology or a.typology
        for asmt_id in a.assessment_ids:
            asmt = db.get(RiskAssessment, uuid.UUID(asmt_id))
            if str(asmt.transaction_id) not in tx_ids:
                tx_ids.append(str(asmt.transaction_id))
    for t in body.transaction_ids:
        tx = db.scalar(
            select(Transaction).where(
                Transaction.id == t, Transaction.organisation_id == ctx.org_id
            )
        )
        if tx and str(tx.id) not in tx_ids:
            tx_ids.append(str(tx.id))
    for t in tx_ids:
        tx = db.get(Transaction, uuid.UUID(t))
        value += tx.amount
        if str(tx.account_id) not in accounts:
            accounts.append(str(tx.account_id))
    case = FraudCase(
        organisation_id=ctx.org_id,
        case_number=f"FC-{n:05d}",
        title=body.title,
        summary=body.summary,
        priority=body.priority,
        typology=typology,
        assignee_id=body.assignee_id or ctx.user.id,
        created_by=ctx.user.id,
        account_ids=accounts,
        transaction_ids=tx_ids,
        value_at_risk=value,
    )
    db.add(case)
    db.flush()
    for a in alerts:
        a.case_id = case.id
        if a.status in {"new", "assigned"}:
            a.status = "investigating"
    _event(
        db,
        ctx,
        case,
        "created",
        f"Case opened from {len(alerts)} alert(s) and {len(tx_ids)} transaction(s).",
    )
    webhooks.emit(
        db, ctx.org_id, "case.created", {"case_id": str(case.id), "case_number": case.case_number}
    )
    audit.record(
        db,
        "case.created",
        actor=ctx.user,
        organisation_id=ctx.org_id,
        resource_type="case",
        resource_id=case.id,
        request=request,
    )
    db.commit()
    return case_out(db, case)


@router.get("/cases")
def list_cases(
    status: str | None = Query(default="open"),
    mine: bool = False,
    priority: str | None = Query(default=None, pattern="^(low|medium|high|critical)$"),
    ctx: OrgContext = Depends(org_scope(Perm.CASES_READ)),
    db: Session = Depends(get_db),
) -> list[dict]:
    q = select(FraudCase).where(FraudCase.organisation_id == ctx.org_id)
    if status == "open":
        q = q.where(FraudCase.status != "closed")
    elif status and status != "all":
        q = q.where(FraudCase.status == status)
    if mine:
        q = q.where(FraudCase.assignee_id == ctx.user.id)
    if priority:
        q = q.where(FraudCase.priority == priority)
    return [case_out(db, c) for c in db.scalars(q.order_by(FraudCase.updated_at.desc()).limit(500))]


def _get_case(db: Session, ctx: OrgContext, case_id: uuid.UUID) -> FraudCase:
    c = db.scalar(
        select(FraudCase).where(FraudCase.id == case_id, FraudCase.organisation_id == ctx.org_id)
    )
    if c is None:
        raise not_found("Case")
    return c


@router.get("/cases/{case_id}")
def get_case(
    case_id: uuid.UUID,
    ctx: OrgContext = Depends(org_scope(Perm.CASES_READ)),
    db: Session = Depends(get_db),
) -> dict:
    from app.api.v1.activity import latest_assessments, tx_row

    c = _get_case(db, ctx, case_id)
    txs = (
        db.scalars(
            select(Transaction)
            .where(Transaction.id.in_([uuid.UUID(t) for t in c.transaction_ids]))
            .order_by(Transaction.occurred_at)
        ).all()
        if c.transaction_ids
        else []
    )
    assessments = latest_assessments(db, [t.id for t in txs])
    events = db.scalars(
        select(CaseEvent).where(CaseEvent.case_id == c.id).order_by(CaseEvent.created_at)
    ).all()
    evidence = db.scalars(
        select(CaseEvidence).where(CaseEvidence.case_id == c.id).order_by(CaseEvidence.created_at)
    ).all()
    alerts = db.scalars(select(Alert).where(Alert.case_id == c.id)).all()
    accounts = [db.get(Account, uuid.UUID(a)) for a in c.account_ids]
    return {
        **case_out(db, c),
        "transactions": [tx_row(db, t, assessments.get(t.id)) for t in txs],
        "accounts": [
            {"id": a.id, "ref_hint": a.ref_hint, "risk_level": a.risk_level} for a in accounts if a
        ],
        "alerts": [alert_out(db, a) for a in alerts],
        "timeline": [
            {
                "id": e.id,
                "kind": e.kind,
                "message": e.message,
                "actor": e.actor_label,
                "created_at": e.created_at,
            }
            for e in events
        ],
        "evidence": [
            {
                "id": e.id,
                "filename": e.filename,
                "content_type": e.content_type,
                "size_bytes": e.size_bytes,
                "sha256": e.sha256,
                "uploaded_by": _name(db, e.uploaded_by),
                "created_at": e.created_at,
            }
            for e in evidence
        ],
    }


class CasePatch(BaseModel):
    title: str | None = Field(default=None, min_length=3, max_length=200)
    summary: str | None = Field(default=None, max_length=10_000)
    priority: Literal["low", "medium", "high", "critical"] | None = None
    status: Literal["open", "investigating"] | None = None
    assignee_id: uuid.UUID | None = None


@router.patch("/cases/{case_id}")
def update_case(
    case_id: uuid.UUID,
    body: CasePatch,
    request: Request,
    ctx: OrgContext = Depends(org_scope(Perm.CASES_MANAGE)),
    db: Session = Depends(get_db),
) -> dict:
    c = _get_case(db, ctx, case_id)
    if c.status == "closed":
        raise APIError(409, "case_closed", "Closed cases can't be changed.")
    changes = body.model_dump(exclude_unset=True)
    if "assignee_id" in changes:
        _check_member(db, ctx, body.assignee_id, Perm.CASES_MANAGE)
        _event(db, ctx, c, "assigned", f"Assigned to {_name(db, body.assignee_id) or 'nobody'}")
        if body.assignee_id and body.assignee_id != ctx.user.id:
            db.add(
                Notification(
                    user_id=body.assignee_id,
                    organisation_id=ctx.org_id,
                    kind="case_assigned",
                    severity="info",
                    title=f"Case {c.case_number} assigned to you",
                    body=c.title,
                    link=f"/investigations/{c.id}",
                )
            )
    if body.status and body.status != c.status:
        _event(db, ctx, c, "status", f"Status changed from {c.status} to {body.status}")
    for k, v in changes.items():
        setattr(c, k, v)
    audit.record(
        db,
        "case.updated",
        actor=ctx.user,
        organisation_id=ctx.org_id,
        resource_type="case",
        resource_id=c.id,
        details={"fields": sorted(changes)},
        request=request,
    )
    db.commit()
    return case_out(db, c)


class NoteIn(BaseModel):
    message: str = Field(min_length=1, max_length=10_000)
    kind: Literal["note", "communication"] = "note"


@router.post("/cases/{case_id}/notes", status_code=201)
def add_note(
    case_id: uuid.UUID,
    body: NoteIn,
    ctx: OrgContext = Depends(org_scope(Perm.CASES_MANAGE)),
    db: Session = Depends(get_db),
) -> dict:
    c = _get_case(db, ctx, case_id)
    _event(db, ctx, c, body.kind, body.message)
    db.commit()
    return {"ok": True}


class EscalateIn(BaseModel):
    reason: str = Field(min_length=5, max_length=2000)
    to_user_id: uuid.UUID | None = None


@router.post("/cases/{case_id}/escalate")
def escalate_case(
    case_id: uuid.UUID,
    body: EscalateIn,
    request: Request,
    ctx: OrgContext = Depends(org_scope(Perm.CASES_MANAGE)),
    db: Session = Depends(get_db),
) -> dict:
    c = _get_case(db, ctx, case_id)
    if c.status == "closed":
        raise APIError(409, "case_closed", "Closed cases can't be escalated.")
    if body.to_user_id:
        _check_member(db, ctx, body.to_user_id, Perm.CASES_APPROVE)
    c.status, c.approval_required = "escalated", True
    _event(db, ctx, c, "escalated", f"Escalated: {body.reason}")
    recipients = (
        [body.to_user_id]
        if body.to_user_id
        else [
            uid
            for uid, role in db.execute(
                select(Membership.user_id, Membership.role).where(
                    Membership.organisation_id == ctx.org_id, Membership.status == "active"
                )
            ).all()
            if Perm.CASES_APPROVE in permissions_for(role) and uid != ctx.user.id
        ]
    )
    for uid in recipients:
        db.add(
            Notification(
                user_id=uid,
                organisation_id=ctx.org_id,
                kind="case_escalated",
                severity="high",
                title=f"Case {c.case_number} escalated",
                body=body.reason[:500],
                link=f"/investigations/{c.id}",
            )
        )
    audit.record(
        db,
        "case.escalated",
        actor=ctx.user,
        organisation_id=ctx.org_id,
        resource_type="case",
        resource_id=c.id,
        request=request,
    )
    db.commit()
    return case_out(db, c)


class CloseIn(BaseModel):
    outcome: OUTCOMES
    summary: str = Field(min_length=10, max_length=10_000)
    confirmed_loss: Decimal = Field(default=Decimal(0), ge=0)
    prevented_loss: Decimal = Field(default=Decimal(0), ge=0)
    add_to_watchlist: bool = True


def _confirm(
    db: Session,
    ctx: OrgContext,
    alerts: list[Alert],
    case: FraudCase | None,
    tx_ids: list[str] | None = None,
    watchlist: bool = True,
) -> None:
    ids = set(tx_ids or [])
    for a in alerts:
        for asmt_id in a.assessment_ids:
            asmt = db.get(RiskAssessment, uuid.UUID(asmt_id))
            ids.add(str(asmt.transaction_id))
    for t in ids:
        tx = db.get(Transaction, uuid.UUID(t))
        tx.outcome = "confirmed_fraud"
        if watchlist and tx.beneficiary_id:
            exists = db.scalar(
                select(WatchlistEntry).where(
                    WatchlistEntry.organisation_id == ctx.org_id,
                    WatchlistEntry.entity_type == "beneficiary",
                    WatchlistEntry.entity_id == tx.beneficiary_id,
                )
            )
            if exists is None:
                db.add(
                    WatchlistEntry(
                        organisation_id=ctx.org_id,
                        entity_type="beneficiary",
                        entity_id=tx.beneficiary_id,
                        added_by=ctx.user.id,
                        case_id=case.id if case else None,
                        reason=f"Received funds in confirmed fraud "
                        f"({case.case_number if case else 'alert'})",
                    )
                )
            else:
                exists.active = True


@router.post("/cases/{case_id}/close")
def close_case(
    case_id: uuid.UUID,
    body: CloseIn,
    request: Request,
    ctx: OrgContext = Depends(org_scope(Perm.CASES_MANAGE)),
    db: Session = Depends(get_db),
) -> dict:
    c = _get_case(db, ctx, case_id)
    if c.status == "closed":
        raise APIError(409, "case_closed", "This case is already closed.")
    if c.approval_required:
        if not ctx.has(Perm.CASES_APPROVE):
            raise forbidden("An escalated case must be closed by a senior investigator.")
        if c.assignee_id == ctx.user.id:
            raise forbidden(
                "Someone other than the assigned investigator must approve this outcome."
            )
        c.approved_by = ctx.user.id
    c.status, c.outcome, c.closed_at = "closed", body.outcome, datetime.now(UTC)
    c.confirmed_loss, c.prevented_loss = body.confirmed_loss, body.prevented_loss
    _event(db, ctx, c, "status", f"Closed as {body.outcome.replace('_', ' ')}: {body.summary}")
    alerts = db.scalars(select(Alert).where(Alert.case_id == c.id)).all()
    if body.outcome == "confirmed_fraud":
        _confirm(db, ctx, list(alerts), c, c.transaction_ids, body.add_to_watchlist)
    for a in alerts:
        if a.status != "closed":
            a.status = "closed"
            a.disposition = {
                "confirmed_fraud": "confirmed_fraud",
                "false_positive": "false_positive",
                "legitimate": "legitimate_unusual",
            }.get(body.outcome, "insufficient_evidence")
            a.closed_at, a.closed_by = datetime.now(UTC), ctx.user.id
    webhooks.emit(
        db,
        ctx.org_id,
        "case.closed",
        {"case_id": str(c.id), "case_number": c.case_number, "outcome": body.outcome},
    )
    audit.record(
        db,
        "case.closed",
        actor=ctx.user,
        organisation_id=ctx.org_id,
        resource_type="case",
        resource_id=c.id,
        details={"outcome": body.outcome, "approved": c.approval_required},
        request=request,
    )
    db.commit()
    return case_out(db, c)


ALLOWED_EVIDENCE = {
    "image/png",
    "image/jpeg",
    "application/pdf",
    "text/plain",
    "text/csv",
    "message/rfc822",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
}


@router.post("/cases/{case_id}/evidence", status_code=201)
async def add_evidence(
    case_id: uuid.UUID,
    request: Request,
    file: UploadFile = File(...),
    ctx: OrgContext = Depends(org_scope(Perm.CASES_MANAGE)),
    db: Session = Depends(get_db),
) -> dict:
    c = _get_case(db, ctx, case_id)
    ctype = (file.content_type or "").split(";")[0].lower()
    if ctype not in ALLOWED_EVIDENCE:
        raise APIError(
            415, "unsupported_type", "Attach a PDF, image, CSV, spreadsheet, text or email file."
        )
    data = await file.read(settings.max_evidence_bytes + 1)
    if len(data) > settings.max_evidence_bytes:
        raise APIError(413, "too_large", "Files can be up to 10 MB.")
    key = storage.put(ctx.org_id, "evidence", data)
    ev = CaseEvidence(
        organisation_id=ctx.org_id,
        case_id=c.id,
        storage_key=key,
        filename=(file.filename or "evidence")[:255],
        content_type=ctype,
        size_bytes=len(data),
        sha256=hashlib.sha256(data).hexdigest(),
        uploaded_by=ctx.user.id,
    )
    db.add(ev)
    _event(db, ctx, c, "evidence", f"Evidence added: {ev.filename} (SHA-256 {ev.sha256[:12]}…)")
    audit.record(
        db,
        "case.evidence_added",
        actor=ctx.user,
        organisation_id=ctx.org_id,
        resource_type="case",
        resource_id=c.id,
        details={"sha256": ev.sha256},
        request=request,
    )
    db.commit()
    return {"id": ev.id, "filename": ev.filename, "sha256": ev.sha256}


@router.get("/cases/{case_id}/evidence/{evidence_id}")
def download_evidence(
    case_id: uuid.UUID,
    evidence_id: uuid.UUID,
    request: Request,
    ctx: OrgContext = Depends(org_scope(Perm.CASES_READ)),
    db: Session = Depends(get_db),
) -> Response:
    c = _get_case(db, ctx, case_id)
    ev = db.scalar(
        select(CaseEvidence).where(CaseEvidence.id == evidence_id, CaseEvidence.case_id == c.id)
    )
    if ev is None:
        raise not_found("Evidence")
    data = storage.get(ctx.org_id, ev.storage_key)
    audit.record(
        db,
        "case.evidence_downloaded",
        actor=ctx.user,
        organisation_id=ctx.org_id,
        resource_type="case",
        resource_id=c.id,
        details={"evidence": str(ev.id)},
        request=request,
    )
    db.commit()
    return Response(
        data,
        media_type="application/octet-stream",
        headers={
            "Content-Disposition": f'attachment; filename="{ev.filename}"',
            "X-Content-Type-Options": "nosniff",
        },
    )


# --- Watchlist --------------------------------------------------------------------------------


@router.get("/watchlist")
def list_watchlist(
    ctx: OrgContext = Depends(org_scope(Perm.ALERTS_READ)), db: Session = Depends(get_db)
) -> list[dict]:
    from app.models import Beneficiary, Device

    out = []
    for w in db.scalars(
        select(WatchlistEntry)
        .where(WatchlistEntry.organisation_id == ctx.org_id)
        .order_by(WatchlistEntry.created_at.desc())
        .limit(500)
    ):
        model = {"beneficiary": Beneficiary, "account": Account, "device": Device}[w.entity_type]
        ent = db.get(model, w.entity_id)
        out.append(
            {
                "id": w.id,
                "entity_type": w.entity_type,
                "entity_id": w.entity_id,
                "hint": getattr(ent, "ref_hint", "device") if ent else "removed",
                "reason": w.reason,
                "case_id": w.case_id,
                "active": w.active,
                "created_at": w.created_at,
                "added_by": _name(db, w.added_by),
            }
        )
    return out


class WatchlistPatch(BaseModel):
    active: bool
    reason: str = Field(min_length=5, max_length=500)


@router.patch("/watchlist/{entry_id}")
def update_watchlist(
    entry_id: uuid.UUID,
    body: WatchlistPatch,
    request: Request,
    ctx: OrgContext = Depends(org_scope(Perm.WATCHLIST_MANAGE)),
    db: Session = Depends(get_db),
) -> dict:
    w = db.scalar(
        select(WatchlistEntry).where(
            WatchlistEntry.id == entry_id, WatchlistEntry.organisation_id == ctx.org_id
        )
    )
    if w is None:
        raise not_found("Watchlist entry")
    w.active = body.active
    audit.record(
        db,
        "watchlist.updated",
        actor=ctx.user,
        organisation_id=ctx.org_id,
        resource_type="watchlist",
        resource_id=w.id,
        details={"active": body.active, "reason": body.reason},
        request=request,
    )
    db.commit()
    return {"id": w.id, "active": w.active}
