"""Synthetic Ghanaian payment activity for demos, tests and pilot sandboxes.

Everything generated here is fake: references are prefixed ``SYN-`` so they can never be
mistaken for real customers. Normal customers have stable habits; a handful of injected
scenarios reproduce the typologies the engine looks for.
"""

import random
import time
from datetime import UTC, datetime, timedelta
from decimal import Decimal

from sqlalchemy.orm import Session

from app.fraud import engine, ingest
from app.models import Organisation

SCENARIOS = (
    "account_takeover",
    "mule_ring",
    "structuring",
    "sim_swap_cashout",
    "new_beneficiary_spike",
)


def _tx(
    db,
    org,
    *,
    ref,
    account,
    amount,
    when,
    ben=None,
    channel="mobile_money",
    ttype="wallet_transfer",
    device=None,
    direction="debit",
    assess=True,
):
    data = {
        "transaction_ref": ref,
        "account_ref": account,
        "beneficiary_ref": ben,
        "amount": str(Decimal(amount).quantize(Decimal("0.01"))),
        "currency": "GHS",
        "channel": channel,
        "transaction_type": ttype,
        "timestamp": when,
        "direction": direction,
        "status": "completed",
        "context": {"device_ref": device} if device else {},
    }
    tx, created = ingest.record_transaction(db, org, data)
    if created and assess:
        result = engine.assess(db, org, tx, source="batch", started=time.perf_counter())
        # Date the assessment with the transaction so dashboards show a realistic history.
        result.assessment.created_at = when
    return tx


def _event(db, org, account, event_type, when, **extra):
    ingest.record_account_event(
        db, org, {"account_ref": account, "event_type": event_type, "timestamp": when, **extra}
    )


def generate(
    db: Session,
    org: Organisation,
    *,
    customers: int = 40,
    days: int = 30,
    seed: int = 7,
    scenarios: tuple[str, ...] = SCENARIOS,
) -> dict:
    customers = max(customers, 30)  # the injected scenarios use the first 30 accounts
    rng = random.Random(seed)  # noqa: S311 - synthetic data, not security
    now = datetime.now(UTC).replace(microsecond=0)
    start = now - timedelta(days=days)
    counts = {"transactions": 0, "events": 0}
    accounts = [f"SYN-ACC-{i:04d}" for i in range(customers)]
    merchants = [f"SYN-MER-{i:03d}" for i in range(15)]
    for i, acct in enumerate(accounts):
        a = ingest.get_account(db, org, acct, account_type="wallet")
        a.opened_at = start - timedelta(days=rng.randint(90, 900))
        device = f"SYN-DEV-{i:04d}"
        _event(db, org, acct, "login_success", start, device_ref=device)
        habitual = rng.sample(merchants, 3) + [rng.choice(accounts)]
        typical = rng.choice([40, 80, 150, 300])
        when = start
        n = 0
        while True:
            when += timedelta(hours=rng.uniform(10, 40))
            if when >= now - timedelta(hours=6):
                break
            when = when.replace(hour=rng.randint(8, 20))
            n += 1
            _tx(
                db,
                org,
                ref=f"SYN-{seed}-{acct}-{n}",
                account=acct,
                amount=max(5, rng.gauss(typical, typical * 0.25)),
                when=when,
                ben=rng.choice(habitual),
                device=device,
                ttype=rng.choice(["wallet_transfer", "merchant_payment", "bill_payment"]),
                # Score the last week of normal activity too, so the demo shows realistic
                # flag rates; older history only builds each customer's profile.
                assess=when >= now - timedelta(days=7),
            )
            counts["transactions"] += 1
    db.flush()

    t = now - timedelta(hours=3)
    if "account_takeover" in scenarios:
        victim = accounts[0]
        _event(db, org, victim, "login_failed", t - timedelta(minutes=50), device_ref="SYN-DEV-X1")
        _event(db, org, victim, "login_failed", t - timedelta(minutes=48), device_ref="SYN-DEV-X1")
        _event(db, org, victim, "login_failed", t - timedelta(minutes=47), device_ref="SYN-DEV-X1")
        _event(db, org, victim, "password_reset", t - timedelta(minutes=40))
        _event(db, org, victim, "login_success", t - timedelta(minutes=38), device_ref="SYN-DEV-X1")
        _event(
            db,
            org,
            victim,
            "beneficiary_added",
            t - timedelta(minutes=20),
            beneficiary_ref="SYN-MULE-001",
        )
        for k in range(3):
            _tx(
                db,
                org,
                ref=f"SYN-{seed}-ATO-{k}",
                account=victim,
                amount=2400 + k * 300,
                when=t + timedelta(minutes=k * 4),
                ben="SYN-MULE-001",
                device="SYN-DEV-X1",
            )
        counts["events"] += 6
    if "mule_ring" in scenarios:
        hub = "SYN-MULE-HUB"
        ingest.get_account(db, org, hub).opened_at = now - timedelta(days=4)
        for k, payer in enumerate(accounts[5:12]):
            _tx(
                db,
                org,
                ref=f"SYN-{seed}-RING-IN-{k}",
                account=payer,
                amount=rng.uniform(300, 900),
                when=t + timedelta(minutes=k * 6),
                ben=hub,
            )
        for k in range(3):
            _tx(
                db,
                org,
                ref=f"SYN-{seed}-RING-OUT-{k}",
                account=hub,
                amount=1500,
                when=t + timedelta(minutes=50 + k * 3),
                ben=f"SYN-CASHOUT-{k}",
                ttype="cash_out",
                channel="agent",
            )
    if "structuring" in scenarios:
        acct = accounts[15]
        for k in range(4):
            _tx(
                db,
                org,
                ref=f"SYN-{seed}-SPLIT-{k}",
                account=acct,
                amount=4800 + k * 25,
                when=t + timedelta(minutes=k * 20),
                ben="SYN-EXT-SPLIT",
                channel="bank_transfer",
                ttype="bank_transfer",
            )
    if "sim_swap_cashout" in scenarios:
        acct = accounts[20]
        _event(db, org, acct, "sim_swap", t - timedelta(minutes=90), source="telecom_partner")
        _event(db, org, acct, "pin_reset", t - timedelta(minutes=70))
        _tx(
            db,
            org,
            ref=f"SYN-{seed}-SIM-CASHOUT",
            account=acct,
            amount=1900,
            when=t,
            ben="SYN-AGENT-77",
            ttype="cash_out",
            channel="agent",
        )
    if "new_beneficiary_spike" in scenarios:
        acct = accounts[25]
        _event(
            db,
            org,
            acct,
            "beneficiary_added",
            t - timedelta(minutes=10),
            beneficiary_ref="SYN-NEW-BEN",
        )
        _tx(db, org, ref=f"SYN-{seed}-NEWBEN", account=acct, amount=3500, when=t, ben="SYN-NEW-BEN")
    db.flush()
    counts["accounts"] = customers
    return counts
