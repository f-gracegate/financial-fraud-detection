"""Turning institution data into pseudonymous records.

References (account, customer, beneficiary, device) arrive as institution-generated tokens.
We hash them with a per-institution key before storing, so the database never holds the raw
reference and one institution's hashes can't be matched against another's.
"""

import hashlib
import hmac
import secrets
import uuid
from datetime import UTC, datetime
from decimal import Decimal

from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from app.core.errors import APIError
from app.models import Account, AccountEvent, Beneficiary, Device, Organisation, Transaction
from app.security.tokens import decrypt_secret, encrypt_secret

ACCOUNT_EVENT_TYPES = {
    "login_success",
    "login_failed",
    "password_reset",
    "pin_reset",
    "contact_change",
    "device_change",
    "beneficiary_added",
    "beneficiary_removed",
    "sim_swap",
    "limit_change",
    "account_opened",
    "account_frozen",
}
CHANNELS = {
    "mobile_money",
    "bank_transfer",
    "card",
    "ussd",
    "internet_banking",
    "agent",
    "pos",
    "other",
}
TRANSACTION_TYPES = {
    "wallet_transfer",
    "cash_out",
    "cash_in",
    "bill_payment",
    "merchant_payment",
    "bank_transfer",
    "airtime",
    "loan_disbursement",
    "reversal",
    "other",
}
ACCOUNT_TYPES = {"wallet", "current", "savings", "merchant", "agent", "loan", "card", "other"}


def _org_key(db: Session, org: Organisation) -> bytes:
    if not org.ref_key_encrypted:
        org.ref_key_encrypted = encrypt_secret(secrets.token_hex(32))
        db.flush()
    key = decrypt_secret(org.ref_key_encrypted)
    if not key:
        raise RuntimeError("institution reference key unavailable")
    return key.encode()


def ref_hash(db: Session, org: Organisation, kind: str, ref: str) -> str:
    return hmac.new(_org_key(db, org), f"{kind}:{ref.strip()}".encode(), hashlib.sha256).hexdigest()


def hint(ref: str) -> str:
    ref = ref.strip()
    return ("…" + ref[-4:]) if len(ref) > 4 else ref


def _upsert(db: Session, model, org: Organisation, digest: str, **values):
    stmt = (
        insert(model)
        .values(id=uuid.uuid4(), organisation_id=org.id, ref_hash=digest, **values)
        .on_conflict_do_nothing(index_elements=["organisation_id", "ref_hash"])
    )
    db.execute(stmt)
    return db.scalar(select(model).where(model.organisation_id == org.id, model.ref_hash == digest))


def get_account(
    db: Session,
    org: Organisation,
    ref: str,
    *,
    account_type: str | None = None,
    customer_ref: str | None = None,
    opened_at: datetime | None = None,
) -> Account:
    acct = _upsert(
        db,
        Account,
        org,
        ref_hash(db, org, "account", ref),
        ref_hint=hint(ref),
        account_type=account_type if account_type in ACCOUNT_TYPES else "wallet",
    )
    if customer_ref and not acct.customer_ref_hash:
        acct.customer_ref_hash = ref_hash(db, org, "customer", customer_ref)
    if opened_at and not acct.opened_at:
        acct.opened_at = opened_at
    return acct


def get_beneficiary(db: Session, org: Organisation, ref: str, kind: str = "wallet") -> Beneficiary:
    digest = ref_hash(db, org, "beneficiary", ref)
    ben = _upsert(db, Beneficiary, org, digest, ref_hint=hint(ref), kind=kind)
    if ben.account_id is None:
        # Same institution reference used as an account? Link them so money can be traced on.
        account_digest = ref_hash(db, org, "account", ref)
        linked = db.scalar(
            select(Account.id).where(
                Account.organisation_id == org.id, Account.ref_hash == account_digest
            )
        )
        if linked:
            ben.account_id = linked
    return ben


def get_device(db: Session, org: Organisation, ref: str) -> Device:
    return _upsert(db, Device, org, ref_hash(db, org, "device", ref))


def record_transaction(db: Session, org: Organisation, data: dict) -> tuple[Transaction, bool]:
    """Store (or find) a transaction. Returns (transaction, created)."""
    existing = db.scalar(
        select(Transaction).where(
            Transaction.organisation_id == org.id,
            Transaction.transaction_ref == data["transaction_ref"],
        )
    )
    if existing:
        return existing, False
    if data["channel"] not in CHANNELS:
        raise APIError(422, "invalid_channel", f"Unknown channel '{data['channel']}'.")
    if data["transaction_type"] not in TRANSACTION_TYPES:
        raise APIError(
            422,
            "invalid_transaction_type",
            f"Unknown transaction type '{data['transaction_type']}'.",
        )
    ctx = data.get("context") or {}
    acct = get_account(
        db,
        org,
        data["account_ref"],
        account_type=data.get("account_type"),
        customer_ref=data.get("customer_ref"),
    )
    ben = (
        get_beneficiary(db, org, data["beneficiary_ref"], data.get("beneficiary_kind", "wallet"))
        if data.get("beneficiary_ref")
        else None
    )
    dev = get_device(db, org, ctx["device_ref"]) if ctx.get("device_ref") else None
    occurred = data.get("timestamp") or datetime.now(UTC)
    tx = Transaction(
        organisation_id=org.id,
        transaction_ref=data["transaction_ref"],
        account_id=acct.id,
        beneficiary_id=ben.id if ben else None,
        device_id=dev.id if dev else None,
        direction=data.get("direction", "debit"),
        amount=Decimal(str(data["amount"])),
        currency=data.get("currency", "GHS"),
        channel=data["channel"],
        transaction_type=data["transaction_type"],
        occurred_at=occurred,
        status=data.get("status", "initiated"),
        location_hint=(ctx.get("location") or None),
        metadata_={
            k: v
            for k, v in ctx.items()
            if k
            in {
                "beneficiary_age_minutes",
                "authentication_event_ref",
                "agent_ref",
                "merchant_category",
            }
        },
    )
    db.add(tx)
    acct.last_activity_at = max(acct.last_activity_at or occurred, occurred)
    db.flush()
    # A credit to an account we know about is also money arriving at that beneficiary-account.
    return tx, True


def record_account_event(db: Session, org: Organisation, data: dict) -> AccountEvent:
    if data["event_type"] not in ACCOUNT_EVENT_TYPES:
        raise APIError(422, "invalid_event_type", f"Unknown event type '{data['event_type']}'.")
    if data["event_type"] == "sim_swap" and data.get("source") not in {
        "telecom_partner",
        "institution",
    }:
        raise APIError(
            422,
            "unauthorised_source",
            "SIM-swap events must come from the institution or an authorised telecom partner.",
        )
    acct = get_account(db, org, data["account_ref"])
    if data.get("event_ref"):
        dup = db.scalar(
            select(AccountEvent).where(
                AccountEvent.organisation_id == org.id,
                AccountEvent.account_id == acct.id,
                AccountEvent.event_ref == data["event_ref"],
            )
        )
        if dup:
            return dup
    dev = get_device(db, org, data["device_ref"]) if data.get("device_ref") else None
    ben = get_beneficiary(db, org, data["beneficiary_ref"]) if data.get("beneficiary_ref") else None
    ev = AccountEvent(
        organisation_id=org.id,
        account_id=acct.id,
        event_type=data["event_type"],
        device_id=dev.id if dev else None,
        beneficiary_id=ben.id if ben else None,
        source=data.get("source") or "institution",
        occurred_at=data.get("timestamp") or datetime.now(UTC),
        event_ref=data.get("event_ref"),
        details={
            k: v
            for k, v in (data.get("details") or {}).items()
            if k in {"location", "channel", "reason", "provider"}
        },
    )
    db.add(ev)
    if data["event_type"] == "account_opened" and not acct.opened_at:
        acct.opened_at = ev.occurred_at
    db.flush()
    return ev
