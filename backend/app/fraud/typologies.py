"""Built-in detection typologies and the custom-rule evaluator.

Each built-in rule has default thresholds and a weight; an institution can tune, disable or
add exceptions to it through the rules console (changes go through approval). Every hit
produces a plain-language reason that names the evidence behind it.
"""

from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Any

from app.fraud.features import FEATURE_CATALOGUE, NONE


@dataclass(frozen=True)
class Typology:
    code: str
    name: str
    family: str  # amount | velocity | beneficiary | account_takeover | mule | momo | intel
    weight: int
    severity: str
    defaults: dict[str, Any]
    check: Callable[[dict, dict], str | None]
    description: str = ""


def _amount(f, c):
    if (
        f["history_count"] >= c["min_history"]
        and f["amount_ratio"] >= c["ratio"]
        and f["amount"] >= c["min_amount"]
    ):
        return (
            f"GH₵{f['amount']:,.2f} is {f['amount_ratio']:.1f}× this account's average "
            f"outgoing amount."
        )
    return None


def _new_account_large(f, c):
    if f["account_age_days"] <= c["max_age_days"] and f["amount"] >= c["min_amount"]:
        return (
            f"The account is {f['account_age_days']} day(s) old and is sending "
            f"GH₵{f['amount']:,.2f}."
        )
    return None


def _velocity(f, c):
    if f["debits_1h"] >= c["per_hour"]:
        return f"{f['debits_1h']} outgoing transactions in the last hour."
    if f["debits_24h"] >= c["per_day"]:
        return f"{f['debits_24h']} outgoing transactions in the last 24 hours."
    return None


def _many_recipients(f, c):
    if f["distinct_beneficiaries_24h"] >= c["recipients"]:
        return f"Money sent to {f['distinct_beneficiaries_24h']} different recipients in 24 hours."
    return None


def _new_beneficiary_value(f, c):
    if f["beneficiary_is_new"] and f["amount"] >= c["min_amount"]:
        return f"First payment to this recipient, for GH₵{f['amount']:,.2f}."
    return None


def _beneficiary_just_added(f, c):
    if f["beneficiary_added_minutes"] <= c["minutes"]:
        return (
            f"The recipient was added {f['beneficiary_added_minutes']} minute(s) before "
            f"this payment."
        )
    return None


def _new_device(f, c):
    if f["new_device"] or f["new_device_login_minutes"] <= c["minutes"]:
        return "Activity from a device this account hasn't used before."
    return None


def _reset_then_transfer(f, c):
    if f["reset_minutes"] <= c["minutes"]:
        return f"Password or PIN was reset {f['reset_minutes']} minute(s) before this payment."
    return None


def _failed_logins(f, c):
    if f["failed_logins_24h"] >= c["count"]:
        return f"{f['failed_logins_24h']} failed sign-in attempts in the last 24 hours."
    return None


def _contact_change(f, c):
    if f["contact_change_minutes"] <= c["minutes"]:
        return (
            f"Contact details changed {f['contact_change_minutes']} minute(s) before this payment."
        )
    return None


def _sim_swap(f, c):
    if f["sim_swap_minutes"] <= c["minutes"]:
        return (
            f"An authorised source reported a SIM change {f['sim_swap_minutes']} "
            f"minute(s) before this payment."
        )
    return None


def _fan_in(f, c):
    if f["beneficiary_fan_in_24h"] >= c["senders"]:
        return (
            f"The recipient was paid by {f['beneficiary_fan_in_24h']} different accounts "
            f"in 24 hours."
        )
    return None


def _passthrough(f, c):
    if f["incoming_senders_24h"] >= c["senders"] and f["passthrough_ratio"] >= c["ratio"]:
        return (
            f"This account received money from {f['incoming_senders_24h']} senders in "
            f"24 hours and is moving {f['passthrough_ratio']:.0%} of it straight out."
        )
    return None


def _structuring(f, c):
    if f["near_threshold_24h"] >= c["count"]:
        return (
            f"{f['near_threshold_24h']} payments just under the large-amount threshold "
            f"in 24 hours (possible splitting)."
        )
    return None


def _failed_tx(f, c):
    if f["failed_tx_1h"] >= c["count"]:
        return f"{f['failed_tx_1h']} failed transaction attempts in the last hour."
    return None


def _watchlist(f, c):
    if f["beneficiary_fraud_links"] >= 1:
        return (
            "The recipient, device or account is linked to a confirmed fraud case at "
            "this institution."
        )
    return None


def _cashout_after_access(f, c):
    changed = min(f["sim_swap_minutes"], f["reset_minutes"], f["new_device_login_minutes"])
    if f.get("transaction_type") == "cash_out" and changed <= c["minutes"]:
        return f"Cash-out {changed} minute(s) after a wallet access change."
    return None


def _reversals(f, c):
    if f["reversals_7d"] >= c["count"]:
        return f"{f['reversals_7d']} reversal transactions on this account in 7 days."
    return None


def _unusual_channel(f, c):
    if f["channel_is_new"]:
        return f"First use of the {f.get('channel', 'this')} channel by this account."
    return None


def _unusual_hour(f, c):
    if f["hour_share"] <= c["max_share"]:
        return "Activity at an hour this account almost never transacts."
    return None


BUILTINS: tuple[Typology, ...] = (
    Typology(
        "AMOUNT_ANOMALY",
        "Unusual transaction amount",
        "amount",
        35,
        "high",
        {"ratio": 5.0, "min_history": 5, "min_amount": 200},
        _amount,
        "Amount far above the account's normal pattern.",
    ),
    Typology(
        "NEW_ACCOUNT_HIGH_VALUE",
        "New account sending a large amount",
        "amount",
        25,
        "medium",
        {"max_age_days": 7, "min_amount": 2000},
        _new_account_large,
    ),
    Typology(
        "VELOCITY_BURST",
        "Unusual transaction frequency",
        "velocity",
        30,
        "medium",
        {"per_hour": 6, "per_day": 25},
        _velocity,
    ),
    Typology(
        "MANY_RECIPIENTS",
        "Money spread across many recipients",
        "velocity",
        30,
        "medium",
        {"recipients": 6},
        _many_recipients,
    ),
    Typology(
        "STRUCTURING",
        "Possible transaction splitting",
        "velocity",
        35,
        "medium",
        {"count": 3},
        _structuring,
    ),
    Typology(
        "FAILED_ATTEMPTS",
        "Repeated failed transactions",
        "velocity",
        20,
        "low",
        {"count": 3},
        _failed_tx,
    ),
    Typology(
        "NEW_BENEFICIARY_HIGH_VALUE",
        "First payment to a new recipient",
        "beneficiary",
        20,
        "medium",
        {"min_amount": 1000},
        _new_beneficiary_value,
    ),
    Typology(
        "BENEFICIARY_JUST_ADDED",
        "Recipient added just before paying",
        "beneficiary",
        30,
        "high",
        {"minutes": 60},
        _beneficiary_just_added,
    ),
    Typology(
        "ATO_NEW_DEVICE",
        "New device",
        "account_takeover",
        25,
        "medium",
        {"minutes": 120},
        _new_device,
    ),
    Typology(
        "ATO_RESET_THEN_TRANSFER",
        "Reset followed by payment",
        "account_takeover",
        40,
        "high",
        {"minutes": 180},
        _reset_then_transfer,
    ),
    Typology(
        "ATO_FAILED_LOGINS",
        "Repeated failed sign-ins",
        "account_takeover",
        20,
        "medium",
        {"count": 3},
        _failed_logins,
    ),
    Typology(
        "CONTACT_CHANGE_THEN_TRANSFER",
        "Contact change followed by payment",
        "account_takeover",
        35,
        "high",
        {"minutes": 1440},
        _contact_change,
    ),
    Typology(
        "SIM_SWAP_RECENT",
        "Recent SIM change (authorised signal)",
        "account_takeover",
        45,
        "high",
        {"minutes": 4320},
        _sim_swap,
    ),
    Typology(
        "MULE_FAN_IN",
        "Recipient paid by many accounts",
        "mule",
        35,
        "high",
        {"senders": 5},
        _fan_in,
    ),
    Typology(
        "MULE_PASSTHROUGH",
        "Money in and straight out",
        "mule",
        40,
        "high",
        {"senders": 4, "ratio": 0.8},
        _passthrough,
    ),
    Typology(
        "CONFIRMED_FRAUD_LINK", "Linked to confirmed fraud", "intel", 70, "critical", {}, _watchlist
    ),
    Typology(
        "MOMO_CASHOUT_AFTER_ACCESS_CHANGE",
        "Cash-out after wallet access change",
        "momo",
        45,
        "high",
        {"minutes": 1440},
        _cashout_after_access,
    ),
    Typology(
        "MOMO_REVERSAL_PATTERN",
        "Repeated reversals",
        "momo",
        25,
        "medium",
        {"count": 3},
        _reversals,
    ),
    Typology("UNUSUAL_CHANNEL", "Unusual channel", "velocity", 10, "low", {}, _unusual_channel),
    Typology(
        "UNUSUAL_HOUR",
        "Unusual time of day",
        "velocity",
        10,
        "low",
        {"max_share": 0.02},
        _unusual_hour,
    ),
)
BY_CODE = {t.code: t for t in BUILTINS}

OPS: dict[str, Callable[[Any, Any], bool]] = {
    ">": lambda a, b: a > b,
    ">=": lambda a, b: a >= b,
    "<": lambda a, b: a < b,
    "<=": lambda a, b: a <= b,
    "==": lambda a, b: a == b,
    "!=": lambda a, b: a != b,
}
STRING_FEATURES = {"transaction_type", "channel"}


def validate_custom(config: dict) -> list[str]:
    errors = []
    conditions = config.get("all")
    if not isinstance(conditions, list) or not conditions or len(conditions) > 10:
        return ["Add between 1 and 10 conditions."]
    for i, c in enumerate(conditions, 1):
        if not isinstance(c, dict):
            errors.append(f"Condition {i} is not valid.")
            continue
        feat = c.get("feature")
        if feat not in FEATURE_CATALOGUE and feat not in STRING_FEATURES:
            errors.append(f"Condition {i}: unknown feature '{feat}'.")
        if c.get("op") not in OPS:
            errors.append(f"Condition {i}: unknown operator '{c.get('op')}'.")
        value = c.get("value")
        if feat in STRING_FEATURES:
            if not isinstance(value, str):
                errors.append(f"Condition {i}: '{feat}' needs a text value.")
        elif not isinstance(value, int | float) or isinstance(value, bool):
            errors.append(f"Condition {i}: '{feat}' needs a number.")
    return errors


def custom_hit(config: dict, f: dict) -> str | None:
    parts = []
    for c in config.get("all", []):
        actual = f.get(c["feature"])
        if actual is None:
            return None
        try:
            if not OPS[c["op"]](actual, c["value"]):
                return None
        except TypeError:
            return None
        shown = "never" if actual == NONE else actual
        parts.append(f"{c['feature']} = {shown} ({c['op']} {c['value']})")
    return "Matched: " + "; ".join(parts) if parts else None


@dataclass
class Hit:
    code: str
    name: str
    family: str
    weight: int
    severity: str
    reason: str
    rule_id: str | None = None
    rule_version: int | None = None
    custom: bool = False
    data: dict = field(default_factory=dict)
