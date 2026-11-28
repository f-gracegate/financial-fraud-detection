"""Relationship graphs for mule-account investigation.

Two kinds of edge, never mixed up:

* **direct** — money actually moved (account → beneficiary, with count, amount and timing);
* **inferred** — a shared attribute (same device, same beneficiary) that is an investigative
  lead, not evidence that the same person controls both accounts.
"""

import uuid
from collections import defaultdict
from datetime import UTC, datetime, timedelta

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.models import Account, Beneficiary, Transaction, WatchlistEntry


def graph(
    db: Session,
    org_id: uuid.UUID,
    account_id: uuid.UUID,
    *,
    days: int = 30,
    depth: int = 2,
    limit: int = 60,
) -> dict:
    since = datetime.now(UTC) - timedelta(days=days)
    nodes: dict[str, dict] = {}
    edges: dict[tuple, dict] = {}
    watch = {
        (t, str(i))
        for t, i in db.execute(
            select(WatchlistEntry.entity_type, WatchlistEntry.entity_id).where(
                WatchlistEntry.organisation_id == org_id, WatchlistEntry.active.is_(True)
            )
        )
    }

    def add_account(a: Account, focus: bool = False) -> str:
        key = f"account:{a.id}"
        nodes.setdefault(
            key,
            {
                "id": key,
                "type": "account",
                "label": f"Account {a.ref_hint}",
                "risk_level": a.risk_level,
                "focus": focus,
                "flagged": ("account", str(a.id)) in watch,
                "entity_id": str(a.id),
            },
        )
        return key

    def add_beneficiary(b: Beneficiary) -> str:
        if b.account_id:
            linked = db.get(Account, b.account_id)
            if linked:
                return add_account(linked)
        key = f"beneficiary:{b.id}"
        nodes.setdefault(
            key,
            {
                "id": key,
                "type": "beneficiary",
                "label": f"{b.kind.replace('_', ' ')} {b.ref_hint}",
                "flagged": ("beneficiary", str(b.id)) in watch,
                "entity_id": str(b.id),
            },
        )
        return key

    root = db.get(Account, account_id)
    if root is None or root.organisation_id != org_id:
        return {"nodes": [], "edges": []}
    frontier = {root.id}
    seen: set[uuid.UUID] = set()
    add_account(root, focus=True)
    for level in range(depth):
        if not frontier or len(nodes) >= limit:
            break
        next_frontier: set[uuid.UUID] = set()
        for acct_id in frontier:
            seen.add(acct_id)
            acct = db.get(Account, acct_id)
            src = add_account(acct, focus=acct_id == root.id)
            # Money out of this account.
            for ben_id, n, total, first, last in db.execute(
                select(
                    Transaction.beneficiary_id,
                    func.count(),
                    func.sum(Transaction.amount),
                    func.min(Transaction.occurred_at),
                    func.max(Transaction.occurred_at),
                )
                .where(
                    Transaction.account_id == acct_id,
                    Transaction.direction == "debit",
                    Transaction.beneficiary_id.is_not(None),
                    Transaction.occurred_at >= since,
                )
                .group_by(Transaction.beneficiary_id)
                .limit(limit)
            ).all():
                ben = db.get(Beneficiary, ben_id)
                dst = add_beneficiary(ben)
                edges[(src, dst, "direct")] = {
                    "source": src,
                    "target": dst,
                    "kind": "direct",
                    "count": n,
                    "amount": float(total),
                    "first_at": first.isoformat(),
                    "last_at": last.isoformat(),
                    "why": f"{n} payment(s) totalling GH₵{float(total):,.2f}",
                }
                if ben.account_id and ben.account_id not in seen:
                    next_frontier.add(ben.account_id)
            # Money into this account (other accounts paying it as a beneficiary).
            for payer_id, n, total, first, last in db.execute(
                select(
                    Transaction.account_id,
                    func.count(),
                    func.sum(Transaction.amount),
                    func.min(Transaction.occurred_at),
                    func.max(Transaction.occurred_at),
                )
                .join(Beneficiary, Beneficiary.id == Transaction.beneficiary_id)
                .where(
                    Beneficiary.account_id == acct_id,
                    Transaction.direction == "debit",
                    Transaction.occurred_at >= since,
                )
                .group_by(Transaction.account_id)
                .limit(limit)
            ).all():
                payer = db.get(Account, payer_id)
                p = add_account(payer)
                edges[(p, src, "direct")] = {
                    "source": p,
                    "target": src,
                    "kind": "direct",
                    "count": n,
                    "amount": float(total),
                    "first_at": first.isoformat(),
                    "last_at": last.isoformat(),
                    "why": f"{n} payment(s) totalling GH₵{float(total):,.2f}",
                }
                if payer_id not in seen:
                    next_frontier.add(payer_id)
        frontier = next_frontier
        _ = level

    # Inferred: accounts sharing a device or paying the same beneficiary as the focus account.
    root_devices = set(
        db.scalars(
            select(Transaction.device_id)
            .where(
                Transaction.account_id == root.id,
                Transaction.device_id.is_not(None),
                Transaction.occurred_at >= since,
            )
            .distinct()
        )
    )
    if root_devices:
        for other_id, _device_id in db.execute(
            select(Transaction.account_id, Transaction.device_id)
            .where(
                Transaction.device_id.in_(root_devices),
                Transaction.account_id != root.id,
                Transaction.occurred_at >= since,
            )
            .distinct()
            .limit(20)
        ).all():
            other = add_account(db.get(Account, other_id))
            edges[(f"account:{root.id}", other, "shared_device")] = {
                "source": f"account:{root.id}",
                "target": other,
                "kind": "inferred",
                "relation": "shared_device",
                "why": "Used the same device (lead, not proof)",
            }
    shared: dict[uuid.UUID, int] = defaultdict(int)
    root_bens = set(
        db.scalars(
            select(Transaction.beneficiary_id)
            .where(
                Transaction.account_id == root.id,
                Transaction.beneficiary_id.is_not(None),
                Transaction.occurred_at >= since,
            )
            .distinct()
        )
    )
    if root_bens:
        for other_id, _ben_id in db.execute(
            select(Transaction.account_id, Transaction.beneficiary_id)
            .where(
                Transaction.beneficiary_id.in_(root_bens),
                Transaction.account_id != root.id,
                Transaction.occurred_at >= since,
            )
            .distinct()
            .limit(100)
        ).all():
            shared[other_id] += 1
        for other_id, n in sorted(shared.items(), key=lambda kv: -kv[1])[:15]:
            other = add_account(db.get(Account, other_id))
            if (f"account:{root.id}", other, "shared_device") in edges:
                continue
            edges[(f"account:{root.id}", other, "shared_beneficiary")] = {
                "source": f"account:{root.id}",
                "target": other,
                "kind": "inferred",
                "relation": "shared_beneficiary",
                "why": f"Paid {n} of the same recipient(s) (lead, not proof)",
            }
    return {"nodes": list(nodes.values())[:limit], "edges": list(edges.values())}
