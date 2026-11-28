"""Behavioural features for one transaction, computed from the institution's own history.

Every feature is a plain number or boolean so it can be stored with the assessment, shown to
analysts and replayed when testing rule changes. Missing history lowers confidence rather
than inventing a value.
"""

import statistics
from datetime import timedelta
from decimal import Decimal

from sqlalchemy import and_, func, select
from sqlalchemy.orm import Session

from app.core.config import settings
from app.models import Account, AccountEvent, Beneficiary, Transaction, WatchlistEntry

# Features custom rules may use, with a short description for the rule editor.
FEATURE_CATALOGUE: dict[str, str] = {
    "amount": "Transaction amount",
    "amount_ratio": "Amount ÷ the account's average outgoing amount",
    "amount_zscore": "Standard deviations above the account's usual amount",
    "history_count": "Outgoing transactions in the look-back period",
    "debits_1h": "Outgoing transactions in the last hour",
    "debits_24h": "Outgoing transactions in the last 24 hours",
    "debit_sum_24h": "Total sent in the last 24 hours (including this one)",
    "distinct_beneficiaries_24h": "Different recipients in the last 24 hours",
    "beneficiary_is_new": "First payment from this account to this recipient (1/0)",
    "beneficiary_added_minutes": "Minutes since this recipient was added (999999 if never)",
    "beneficiary_age_minutes": "Minutes since the institution first saw the recipient",
    "beneficiary_fan_in_24h": "Different accounts that paid this recipient in 24 hours",
    "beneficiary_fraud_links": "Confirmed-fraud watchlist hits for recipient/device/account",
    "new_device": "Device never used by this account before (1/0)",
    "failed_logins_24h": "Failed sign-ins in the last 24 hours",
    "reset_minutes": "Minutes since a password or PIN reset (999999 if none in 3 days)",
    "contact_change_minutes": "Minutes since contact details changed (999999 if none)",
    "sim_swap_minutes": "Minutes since an authorised SIM-swap event (999999 if none)",
    "new_device_login_minutes": "Minutes since a sign-in from a new device (999999 if none)",
    "incoming_senders_24h": "Different senders paying into this account in 24 hours",
    "incoming_sum_24h": "Total received in the last 24 hours",
    "passthrough_ratio": "Share of money received in 24h that is leaving again",
    "near_threshold_24h": "Payments just under the large-amount threshold in 24 hours",
    "failed_tx_1h": "Failed transactions in the last hour",
    "account_age_days": "Days since the account was opened or first seen",
    "channel_is_new": "Channel never used by this account before (1/0)",
    "hour_share": "Share of the account's history at this hour of day",
    "reversals_7d": "Reversal transactions in the last 7 days",
}

NONE = 999_999


def _minutes(delta: timedelta | None) -> int:
    return NONE if delta is None else max(0, int(delta.total_seconds() // 60))


def compute(db: Session, tx: Transaction, large_amount: Decimal) -> tuple[dict, bool]:
    """Returns (features, degraded). Degraded means too little history to be confident."""
    now = tx.occurred_at
    acct = db.get(Account, tx.account_id)
    lookback = now - timedelta(days=settings.feature_lookback_days)
    prior = and_(
        Transaction.account_id == tx.account_id,
        Transaction.id != tx.id,
        Transaction.occurred_at < now,
    )
    debits = db.execute(
        select(
            Transaction.amount,
            Transaction.occurred_at,
            Transaction.beneficiary_id,
            Transaction.channel,
            Transaction.device_id,
        )
        .where(prior, Transaction.direction == "debit", Transaction.occurred_at >= lookback)
        .order_by(Transaction.occurred_at.desc())
        .limit(2000)
    ).all()
    amounts = [float(a) for a, *_ in debits]
    amount = float(tx.amount)
    mean = statistics.fmean(amounts) if amounts else 0.0
    stdev = statistics.pstdev(amounts) if len(amounts) >= 2 else 0.0
    f: dict = {"amount": amount, "history_count": len(amounts)}
    f["amount_ratio"] = round(amount / mean, 2) if mean > 0 else 0.0
    f["amount_zscore"] = round((amount - mean) / stdev, 2) if stdev > 0 else 0.0

    h1, h24 = now - timedelta(hours=1), now - timedelta(hours=24)
    recent24 = [d for d in debits if d[1] >= h24]
    f["debits_1h"] = sum(1 for d in debits if d[1] >= h1) + (tx.direction == "debit")
    f["debits_24h"] = len(recent24) + (tx.direction == "debit")
    f["debit_sum_24h"] = round(sum(float(d[0]) for d in recent24) + amount, 2)
    bens24 = {d[2] for d in recent24 if d[2]}
    if tx.beneficiary_id:
        bens24.add(tx.beneficiary_id)
    f["distinct_beneficiaries_24h"] = len(bens24)
    f["near_threshold_24h"] = sum(
        1
        for a in [float(d[0]) for d in recent24] + [amount]
        if float(large_amount) * 0.8 <= a < float(large_amount)
    )
    channels = {d[3] for d in debits}
    f["channel_is_new"] = int(bool(debits) and len(debits) >= 10 and tx.channel not in channels)
    hours = [d[1].hour for d in debits]
    f["hour_share"] = round(hours.count(now.hour) / len(hours), 3) if len(hours) >= 20 else 1.0

    # Beneficiary.
    f["beneficiary_is_new"] = 0
    f["beneficiary_added_minutes"] = NONE
    f["beneficiary_age_minutes"] = NONE
    f["beneficiary_fan_in_24h"] = 0
    watch_ids = []
    if tx.beneficiary_id:
        ben = db.get(Beneficiary, tx.beneficiary_id)
        f["beneficiary_is_new"] = int(tx.beneficiary_id not in {d[2] for d in debits})
        supplied = (tx.metadata_ or {}).get("beneficiary_age_minutes")
        f["beneficiary_age_minutes"] = (
            int(supplied)
            if isinstance(supplied, int | float)
            else _minutes(now - ben.first_seen_at)
        )
        added = db.scalar(
            select(func.max(AccountEvent.occurred_at)).where(
                AccountEvent.account_id == tx.account_id,
                AccountEvent.beneficiary_id == tx.beneficiary_id,
                AccountEvent.event_type == "beneficiary_added",
                AccountEvent.occurred_at <= now,
            )
        )
        f["beneficiary_added_minutes"] = _minutes(now - added) if added else NONE
        f["beneficiary_fan_in_24h"] = (
            db.scalar(
                select(func.count(func.distinct(Transaction.account_id))).where(
                    Transaction.beneficiary_id == tx.beneficiary_id,
                    Transaction.direction == "debit",
                    Transaction.occurred_at >= h24,
                    Transaction.occurred_at <= now,
                )
            )
            or 0
        )
        watch_ids.append(("beneficiary", tx.beneficiary_id))
        if ben.account_id:
            watch_ids.append(("account", ben.account_id))
    if tx.device_id:
        watch_ids.append(("device", tx.device_id))
    watch_ids.append(("account", tx.account_id))
    f["beneficiary_fraud_links"] = 0
    if watch_ids:
        f["beneficiary_fraud_links"] = (
            db.scalar(
                select(func.count()).where(
                    WatchlistEntry.organisation_id == tx.organisation_id,
                    WatchlistEntry.active.is_(True),
                    func.concat(WatchlistEntry.entity_type, ":", WatchlistEntry.entity_id).in_(
                        [f"{t}:{i}" for t, i in watch_ids]
                    ),
                )
            )
            or 0
        )

    # Account takeover signals.
    events = db.execute(
        select(
            AccountEvent.event_type,
            AccountEvent.occurred_at,
            AccountEvent.device_id,
            AccountEvent.source,
        )
        .where(
            AccountEvent.account_id == tx.account_id,
            AccountEvent.occurred_at >= now - timedelta(days=3),
            AccountEvent.occurred_at <= now,
        )
        .order_by(AccountEvent.occurred_at.desc())
    ).all()
    known_devices = {d[4] for d in debits if d[4]}
    older_logins = db.scalars(
        select(AccountEvent.device_id)
        .where(
            AccountEvent.account_id == tx.account_id,
            AccountEvent.event_type == "login_success",
            AccountEvent.occurred_at < now - timedelta(hours=24),
            AccountEvent.device_id.is_not(None),
        )
        .limit(500)
    ).all()
    known_devices |= set(older_logins)
    f["new_device"] = int(
        bool(tx.device_id) and bool(known_devices) and tx.device_id not in known_devices
    )

    def last(types: set[str]) -> int:
        when = next((e[1] for e in events if e[0] in types), None)
        return _minutes(now - when) if when else NONE

    f["failed_logins_24h"] = sum(1 for e in events if e[0] == "login_failed" and e[1] >= h24)
    f["reset_minutes"] = last({"password_reset", "pin_reset"})
    f["contact_change_minutes"] = last({"contact_change"})
    sim = next(
        (e for e in events if e[0] == "sim_swap" and e[3] in {"telecom_partner", "institution"}),
        None,
    )
    f["sim_swap_minutes"] = _minutes(now - sim[1]) if sim else NONE
    new_dev_login = next(
        (
            e
            for e in events
            if e[0] in {"login_success", "device_change"}
            and e[2]
            and known_devices
            and e[2] not in known_devices
        ),
        None,
    )
    f["new_device_login_minutes"] = _minutes(now - new_dev_login[1]) if new_dev_login else NONE

    # Mule indicators on this account: money in from many people and straight out again.
    credits = db.execute(
        select(Transaction.amount, Transaction.beneficiary_id).where(
            Transaction.account_id == tx.account_id,
            Transaction.direction == "credit",
            Transaction.occurred_at >= h24,
            Transaction.occurred_at <= now,
        )
    ).all()
    # Money arriving via other accounts paying this account as a beneficiary.
    as_beneficiary = db.execute(
        select(Transaction.amount, Transaction.account_id)
        .join(Beneficiary, Beneficiary.id == Transaction.beneficiary_id)
        .where(
            Beneficiary.account_id == tx.account_id,
            Transaction.direction == "debit",
            Transaction.occurred_at >= h24,
            Transaction.occurred_at <= now,
        )
    ).all()
    incoming = [float(a) for a, _ in credits] + [float(a) for a, _ in as_beneficiary]
    senders = {s for _, s in credits if s} | {s for _, s in as_beneficiary}
    f["incoming_senders_24h"] = len(senders)
    f["incoming_sum_24h"] = round(sum(incoming), 2)
    out24 = sum(float(d[0]) for d in recent24) + (amount if tx.direction == "debit" else 0)
    f["passthrough_ratio"] = round(min(out24 / sum(incoming), 9.99), 2) if incoming else 0.0

    f["failed_tx_1h"] = (
        db.scalar(
            select(func.count()).where(
                prior, Transaction.status == "failed", Transaction.occurred_at >= h1
            )
        )
        or 0
    )
    f["reversals_7d"] = (
        db.scalar(
            select(func.count()).where(
                prior,
                Transaction.transaction_type == "reversal",
                Transaction.occurred_at >= now - timedelta(days=7),
            )
        )
        or 0
    )
    since = acct.opened_at or acct.first_seen_at
    f["account_age_days"] = max(0, (now - since).days) if since else 0
    f["transaction_type"] = tx.transaction_type
    f["channel"] = tx.channel
    degraded = len(amounts) < 5
    return f, degraded
