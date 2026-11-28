"""Institution-facing integration API: real-time assessment, events and outcome feedback.

Authenticated with an institution key plus a request signature (see ``get_integration``).
The response is a recommendation; the institution's own payment system decides.
"""

import time
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from typing import Literal

from fastapi import APIRouter, Depends, Header
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from app.api.deps import Integration, get_integration
from app.core.db import get_db
from app.core.errors import APIError
from app.fraud import engine, ingest
from app.models import ApiUsage, IngestionError, RiskAssessment, Transaction

router = APIRouter(tags=["Integration"])

REF = Field(min_length=1, max_length=100, pattern=r"^[A-Za-z0-9._:\-]+$")


class Context(BaseModel):
    device_ref: str | None = Field(default=None, max_length=100)
    authentication_event_ref: str | None = Field(default=None, max_length=100)
    beneficiary_age_minutes: int | None = Field(default=None, ge=0)
    location: str | None = Field(default=None, max_length=80)
    agent_ref: str | None = Field(default=None, max_length=100)
    merchant_category: str | None = Field(default=None, max_length=40)


class TransactionIn(BaseModel):
    transaction_ref: str = REF
    account_ref: str = REF
    customer_ref: str | None = Field(default=None, max_length=100)
    account_type: str | None = Field(default=None, max_length=16)
    beneficiary_ref: str | None = Field(default=None, max_length=100)
    beneficiary_kind: Literal["wallet", "bank_account", "merchant", "agent", "external"] = "wallet"
    amount: Decimal = Field(gt=0, max_digits=18, decimal_places=2)
    currency: str = Field(default="GHS", min_length=3, max_length=3)
    channel: str = Field(max_length=20)
    transaction_type: str = Field(max_length=24)
    direction: Literal["debit", "credit"] = "debit"
    timestamp: datetime
    status: Literal["initiated", "completed", "failed", "reversed"] = "initiated"
    context: Context = Field(default_factory=Context)

    @field_validator("timestamp")
    @classmethod
    def _tz(cls, v: datetime) -> datetime:
        if v.tzinfo is None:
            raise ValueError("Include a timezone (e.g. 2026-11-27T18:00:00Z).")
        if v > datetime.now(UTC) + timedelta(minutes=10):
            raise ValueError("The timestamp is in the future.")
        return v

    def as_dict(self) -> dict:
        d = self.model_dump()
        d["context"] = {k: v for k, v in self.context.model_dump().items() if v is not None}
        return d


class Signal(BaseModel):
    code: str
    name: str
    family: str
    severity: str
    reason: str


class AssessmentOut(BaseModel):
    assessment_id: str
    transaction_ref: str
    risk_score: int
    risk_level: str
    recommended_action: str
    confidence: str
    typology: str | None
    signals: list[Signal]
    next_steps: list[str]
    degraded: bool
    model_version: str
    ruleset_version: str
    policy_version: int
    alert_reference: str | None
    latency_ms: int
    duplicate: bool = False
    disclaimer: str = (
        "Recommendation only. Your institution's systems and policies decide the outcome."
    )


def _meter(db: Session, integ: Integration, endpoint: str, n: int = 1) -> None:
    db.execute(
        insert(ApiUsage)
        .values(
            organisation_id=integ.org_id,
            day=datetime.now(UTC).date(),
            endpoint=endpoint,
            quantity=n,
        )
        .on_conflict_do_update(
            index_elements=["organisation_id", "day", "endpoint"],
            set_={"quantity": ApiUsage.quantity + n},
        )
    )


def _out(
    a: RiskAssessment,
    tx: Transaction,
    steps: list[str],
    alert_ref: str | None,
    duplicate: bool = False,
) -> AssessmentOut:
    return AssessmentOut(
        assessment_id=str(a.id),
        transaction_ref=tx.transaction_ref,
        risk_score=a.risk_score,
        risk_level=a.risk_level,
        recommended_action=a.recommended_action,
        confidence=a.confidence,
        typology=a.typology,
        signals=[
            Signal(**{k: s[k] for k in ("code", "name", "family", "severity", "reason")})
            for s in a.signals
        ],
        next_steps=steps,
        degraded=a.degraded,
        model_version=a.model_version,
        ruleset_version=a.ruleset_version,
        policy_version=a.policy_version,
        alert_reference=alert_ref,
        latency_ms=a.latency_ms,
        duplicate=duplicate,
    )


def _log_error(
    db: Session, integ: Integration, endpoint: str, exc: APIError, ref: str | None
) -> None:
    db.add(
        IngestionError(
            organisation_id=integ.org_id,
            api_key_id=integ.key.id,
            endpoint=endpoint,
            error_code=exc.code,
            message=exc.message[:500],
            reference=ref,
        )
    )
    db.commit()


@router.post("/transactions/assess", response_model=AssessmentOut)
def assess_transaction(
    body: TransactionIn,
    integ: Integration = Depends(get_integration),
    db: Session = Depends(get_db),
) -> AssessmentOut:
    """Real-time risk assessment. Idempotent per ``transaction_ref``."""
    started = time.perf_counter()
    org = integ.organisation
    try:
        tx, created = ingest.record_transaction(db, org, body.as_dict())
    except APIError as exc:
        db.rollback()
        _log_error(db, integ, "transactions.assess", exc, body.transaction_ref)
        raise
    if not created:
        prior = db.scalar(
            select(RiskAssessment)
            .where(RiskAssessment.transaction_id == tx.id)
            .order_by(RiskAssessment.created_at.desc())
        )
        if prior:
            return _out(
                prior,
                tx,
                engine.next_steps(prior.risk_level, prior.typology, prior.recommended_action),
                None,
                True,
            )
    result = engine.assess(db, org, tx, started=started)
    _meter(db, integ, "transactions.assess")
    db.commit()
    return _out(
        result.assessment, tx, result.steps, result.alert.reference if result.alert else None
    )


class TransactionEvent(BaseModel):
    """A transaction to record (batch / after the fact) or a status update for a known one."""

    transaction: TransactionIn | None = None
    transaction_ref: str | None = Field(default=None, max_length=100)
    status: Literal["completed", "failed", "reversed", "held", "rejected"] | None = None
    institution_decision: Literal["allow", "review", "hold", "reject"] | None = None
    outcome: Literal["confirmed_fraud", "legitimate", "unknown"] | None = None


class EventsIn(BaseModel):
    events: list[TransactionEvent] = Field(min_length=1, max_length=1000)
    assess: bool = True


class EventsOut(BaseModel):
    accepted: int
    assessed: int
    rejected: list[dict]


@router.post("/transactions/events", response_model=EventsOut)
def transaction_events(
    body: EventsIn, integ: Integration = Depends(get_integration), db: Session = Depends(get_db)
) -> EventsOut:
    org = integ.organisation
    accepted = assessed = 0
    rejected: list[dict] = []
    for i, ev in enumerate(body.events):
        try:
            with db.begin_nested():
                if ev.transaction:
                    tx, created = ingest.record_transaction(db, org, ev.transaction.as_dict())
                    if created and body.assess:
                        engine.assess(db, org, tx, source="batch")
                        assessed += 1
                else:
                    tx = db.scalar(
                        select(Transaction).where(
                            Transaction.organisation_id == org.id,
                            Transaction.transaction_ref == (ev.transaction_ref or ""),
                        )
                    )
                    if tx is None:
                        raise APIError(404, "unknown_transaction", "Unknown transaction_ref.")
                if ev.status:
                    tx.status = ev.status
                if ev.institution_decision:
                    tx.institution_decision = ev.institution_decision
                if ev.outcome:
                    tx.outcome = ev.outcome
                accepted += 1
        except APIError as exc:
            ref = ev.transaction.transaction_ref if ev.transaction else ev.transaction_ref
            rejected.append(
                {"index": i, "reference": ref, "code": exc.code, "message": exc.message}
            )
            db.add(
                IngestionError(
                    organisation_id=org.id,
                    api_key_id=integ.key.id,
                    endpoint="transactions.events",
                    error_code=exc.code,
                    message=exc.message[:500],
                    reference=ref,
                )
            )
    _meter(db, integ, "transactions.events", max(accepted, 1))
    db.commit()
    return EventsOut(accepted=accepted, assessed=assessed, rejected=rejected)


class AccountEventIn(BaseModel):
    account_ref: str = REF
    event_type: str = Field(max_length=24)
    timestamp: datetime
    event_ref: str | None = Field(default=None, max_length=100)
    device_ref: str | None = Field(default=None, max_length=100)
    beneficiary_ref: str | None = Field(default=None, max_length=100)
    source: Literal["institution", "telecom_partner", "customer"] = "institution"
    details: dict = Field(default_factory=dict)


class AccountEventsIn(BaseModel):
    events: list[AccountEventIn] = Field(min_length=1, max_length=1000)


@router.post("/accounts/events", response_model=EventsOut)
def account_events(
    body: AccountEventsIn,
    integ: Integration = Depends(get_integration),
    db: Session = Depends(get_db),
) -> EventsOut:
    org = integ.organisation
    accepted = 0
    rejected: list[dict] = []
    for i, ev in enumerate(body.events):
        try:
            with db.begin_nested():
                ingest.record_account_event(db, org, ev.model_dump())
                accepted += 1
        except APIError as exc:
            rejected.append(
                {"index": i, "reference": ev.event_ref, "code": exc.code, "message": exc.message}
            )
            db.add(
                IngestionError(
                    organisation_id=org.id,
                    api_key_id=integ.key.id,
                    endpoint="accounts.events",
                    error_code=exc.code,
                    message=exc.message[:500],
                    reference=ev.event_ref,
                )
            )
    _meter(db, integ, "accounts.events", max(accepted, 1))
    db.commit()
    return EventsOut(accepted=accepted, assessed=0, rejected=rejected)


class BeneficiaryEventIn(BaseModel):
    account_ref: str = REF
    beneficiary_ref: str = REF
    action: Literal["added", "removed"]
    timestamp: datetime
    event_ref: str | None = Field(default=None, max_length=100)
    device_ref: str | None = Field(default=None, max_length=100)


class BeneficiaryEventsIn(BaseModel):
    events: list[BeneficiaryEventIn] = Field(min_length=1, max_length=1000)


@router.post("/beneficiaries/events", response_model=EventsOut)
def beneficiary_events(
    body: BeneficiaryEventsIn,
    integ: Integration = Depends(get_integration),
    db: Session = Depends(get_db),
) -> EventsOut:
    converted = AccountEventsIn(
        events=[
            AccountEventIn(
                account_ref=e.account_ref,
                event_type=f"beneficiary_{e.action}",
                timestamp=e.timestamp,
                event_ref=e.event_ref,
                device_ref=e.device_ref,
                beneficiary_ref=e.beneficiary_ref,
            )
            for e in body.events
        ]
    )
    return account_events(converted, integ, db)


class FeedbackIn(BaseModel):
    institution_decision: Literal["allow", "review", "hold", "reject"] | None = None
    status: Literal["completed", "failed", "reversed", "held", "rejected"] | None = None
    outcome: Literal["confirmed_fraud", "legitimate", "unknown"] | None = None


@router.post("/transactions/{transaction_ref}/feedback")
def transaction_feedback(
    transaction_ref: str,
    body: FeedbackIn,
    integ: Integration = Depends(get_integration),
    db: Session = Depends(get_db),
) -> dict:
    tx = db.scalar(
        select(Transaction).where(
            Transaction.organisation_id == integ.org_id,
            Transaction.transaction_ref == transaction_ref,
        )
    )
    if tx is None:
        raise APIError(404, "unknown_transaction", "Unknown transaction_ref.")
    for k, v in body.model_dump(exclude_none=True).items():
        setattr(tx, k, v)
    db.commit()
    return {
        "transaction_ref": tx.transaction_ref,
        "status": tx.status,
        "institution_decision": tx.institution_decision,
        "outcome": tx.outcome,
    }


@router.get("/integration/ping")
def ping(
    integ: Integration = Depends(get_integration), x_request_id: str | None = Header(default=None)
) -> dict:
    return {
        "institution": integ.organisation.name,
        "key": integ.key.prefix,
        "ok": True,
        "request_id": x_request_id,
    }
