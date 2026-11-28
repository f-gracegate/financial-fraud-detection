"""Detection engine: typologies, scoring, alerts, rules governance and the risk policy."""

from datetime import UTC, datetime, timedelta

from tests.conftest import invite_and_join, tx


def _history(bank, account="ACC-1", n=8, amount=100, ben="BEN-HOME"):
    for i in range(n):
        bank.post(
            "/api/v1/transactions/assess",
            tx(
                f"H-{account}-{i}",
                account=account,
                amount=amount,
                beneficiary_ref=ben,
                minutes_ago=60 * 24 * (n - i),
                context={"device_ref": "DEV-OLD"},
            ),
        )


def _takeover(bank, account="ACC-1", ref="ATO-1", amount=4800):
    now = datetime.now(UTC)
    bank.post(
        "/api/v1/accounts/events",
        {
            "events": [
                {
                    "account_ref": account,
                    "event_type": "pin_reset",
                    "timestamp": (now - timedelta(minutes=12)).isoformat(),
                },
                {
                    "account_ref": account,
                    "event_type": "login_success",
                    "device_ref": "DEV-NEW",
                    "timestamp": (now - timedelta(minutes=10)).isoformat(),
                },
            ]
        },
    )
    return bank.post(
        "/api/v1/transactions/assess",
        tx(
            ref,
            account=account,
            amount=amount,
            beneficiary_ref="BEN-NEW",
            context={"device_ref": "DEV-NEW"},
        ),
    ).json()


def test_normal_payment_scores_low(bank):
    _history(bank)
    r = bank.post(
        "/api/v1/transactions/assess",
        tx("OK-1", amount=110, beneficiary_ref="BEN-HOME", context={"device_ref": "DEV-OLD"}),
    ).json()
    assert r["risk_level"] in {"low", "guarded"} and r["recommended_action"] == "allow"
    assert r["degraded"] is False


def test_account_takeover_is_flagged_with_reasons_and_alert(owner, bank):
    _history(bank)
    r = _takeover(bank)
    assert r["risk_level"] in {"high", "critical"}, r
    assert r["recommended_action"] == "review"  # hold is off until the institution enables it
    assert r["typology"] == "account_takeover"
    codes = {s["code"] for s in r["signals"]}
    assert {"ATO_RESET_THEN_TRANSFER", "ATO_NEW_DEVICE"} <= codes
    assert all(s["reason"] for s in r["signals"])
    assert r["alert_reference"].startswith("ALT-")
    alerts = owner.get("/api/v1/alerts").json()["items"]
    assert alerts[0]["reference"] == r["alert_reference"]


def test_related_activity_merges_into_one_open_alert(owner, bank):
    _history(bank)
    first = _takeover(bank, ref="ATO-1")
    second = bank.post(
        "/api/v1/transactions/assess",
        tx("ATO-2", amount=4700, beneficiary_ref="BEN-NEW2", context={"device_ref": "DEV-NEW"}),
    ).json()
    assert second["alert_reference"] == first["alert_reference"]
    assert owner.get("/api/v1/alerts").json()["total"] == 1


def test_hold_is_recommended_only_when_policy_enables_it(owner, bank):
    _history(bank)
    r = owner.put(
        "/api/v1/policy",
        {
            "review_at": 60,
            "hold_enabled": True,
            "hold_at": 70,
            "alert_at": 40,
            "fallback": "institution",
            "large_amount": 5000,
            "reason": "Pilot go-live",
        },
    )
    assert r.status_code == 200 and r.json()["version"] == 2
    res = _takeover(bank)
    assert res["recommended_action"] == "hold" and res["policy_version"] == 2


def test_mule_fan_in_detected(bank):
    for i in range(6):
        _history(bank, account=f"SRC-{i}", n=6, ben=f"HOME-{i}")
    last = None
    for i in range(6):
        last = bank.post(
            "/api/v1/transactions/assess",
            tx(f"FAN-{i}", account=f"SRC-{i}", amount=300, beneficiary_ref="MULE-1"),
        ).json()
    assert "MULE_FAN_IN" in {s["code"] for s in last["signals"]}


def test_confirmed_fraud_feeds_the_watchlist(owner, bank):
    _history(bank)
    r = _takeover(bank)
    alert = owner.get("/api/v1/alerts").json()["items"][0]
    case = owner.post("/api/v1/cases", {"title": "ATO on ACC-1", "alert_ids": [alert["id"]]}).json()
    assert case["case_number"] == "FC-00001" and case["value_at_risk"] > 0
    closed = owner.post(
        f"/api/v1/cases/{case['id']}/close",
        {
            "outcome": "confirmed_fraud",
            "summary": "Customer confirmed they did not do this.",
            "confirmed_loss": 0,
            "prevented_loss": 4800,
        },
    )
    assert closed.status_code == 200, closed.text
    wl = owner.get("/api/v1/watchlist").json()
    assert len(wl) == 1
    # A later payment from another account to the same recipient now carries the link.
    _history(bank, account="ACC-2", ben="BEN-B")
    nxt = bank.post(
        "/api/v1/transactions/assess",
        tx("AFTER", account="ACC-2", amount=200, beneficiary_ref="BEN-NEW"),
    ).json()
    assert "CONFIRMED_FRAUD_LINK" in {s["code"] for s in nxt["signals"]}
    assert nxt["risk_score"] >= 85
    assert r["alert_reference"]


def test_closing_as_false_positive_needs_a_reason(owner, bank):
    _history(bank)
    _takeover(bank)
    alert = owner.get("/api/v1/alerts").json()["items"][0]
    r = owner.patch(
        f"/api/v1/alerts/{alert['id']}", {"status": "closed", "disposition": "false_positive"}
    )
    assert r.json()["error"]["code"] == "reason_required"
    r = owner.patch(
        f"/api/v1/alerts/{alert['id']}",
        {
            "status": "closed",
            "disposition": "false_positive",
            "disposition_reason": "Customer changed phone; confirmed by call.",
        },
    )
    assert r.status_code == 200
    overview = owner.get("/api/v1/analytics/overview").json()
    assert overview["false_positive_rate"] == 1.0


def test_escalated_case_needs_a_different_approver(owner, bank):
    _history(bank)
    _takeover(bank)
    analyst = invite_and_join(owner, "ana@acme.example.com", "fraud_analyst")
    senior = invite_and_join(owner, "sen@acme.example.com", "senior_investigator")
    alert = analyst.get("/api/v1/alerts").json()["items"][0]
    case = analyst.post("/api/v1/cases", {"title": "ATO", "alert_ids": [alert["id"]]}).json()
    analyst.post(f"/api/v1/cases/{case['id']}/escalate", {"reason": "Large loss, needs sign-off"})
    close = {"outcome": "confirmed_fraud", "summary": "Confirmed by the customer on a call."}
    assert analyst.post(f"/api/v1/cases/{case['id']}/close", close).status_code == 403
    r = senior.post(f"/api/v1/cases/{case['id']}/close", close)
    assert r.status_code == 200 and r.json()["approved_by"]


def test_rule_changes_need_four_eyes(owner, bank):
    manager = invite_and_join(owner, "mgr@acme.example.com", "fraud_manager")
    rule = {
        "code": "BIG_CASHOUT",
        "name": "Big cash-out",
        "kind": "custom",
        "weight": 40,
        "severity": "high",
        "change_reason": "Agent cash-out losses",
        "config": {
            "all": [
                {"feature": "amount", "op": ">=", "value": 2000},
                {"feature": "transaction_type", "op": "==", "value": "cash_out"},
            ]
        },
    }
    r = manager.post("/api/v1/rules", rule)
    assert r.status_code == 201, r.text
    rid = r.json()["id"]
    manager.post(f"/api/v1/rules/{rid}/submit")
    assert (
        manager.post(
            f"/api/v1/rules/{rid}/approve", {"approve": True, "comment": "Reviewed"}
        ).status_code
        == 403
    )
    assert (
        owner.post(
            f"/api/v1/rules/{rid}/approve", {"approve": True, "comment": "Reviewed"}
        ).status_code
        == 200
    )
    res = bank.post(
        "/api/v1/transactions/assess", tx("CO-1", amount=2500, transaction_type="cash_out")
    ).json()
    assert "BIG_CASHOUT" in {s["code"] for s in res["signals"]}
    bad = {**rule, "code": "BAD", "config": {"all": [{"feature": "nope", "op": ">", "value": 1}]}}
    assert manager.post("/api/v1/rules", bad).json()["error"]["code"] == "invalid_rule"


def test_builtin_rule_can_be_tuned_and_disabled(owner, bank):
    manager = invite_and_join(owner, "mgr@acme.example.com", "fraud_manager")
    r = manager.post(
        "/api/v1/rules",
        {
            "code": "UNUSUAL_HOUR",
            "name": "Unusual hour",
            "kind": "builtin",
            "enabled": False,
            "change_reason": "Too noisy for night-shift traders",
        },
    )
    rid = r.json()["id"]
    manager.post(f"/api/v1/rules/{rid}/submit")
    owner.post(f"/api/v1/rules/{rid}/approve", {"approve": True, "comment": "Reviewed"})
    listed = owner.get("/api/v1/rules").json()
    hour = next(b for b in listed["builtins"] if b["code"] == "UNUSUAL_HOUR")
    assert hour["effective"]["enabled"] is False


def test_synthetic_sandbox_generates_alerts(owner):
    r = owner.post("/api/v1/sandbox/generate", {"customers": 30, "days": 14})
    assert r.status_code == 201, r.text
    assert r.json()["transactions"] > 100
    assert owner.get("/api/v1/alerts").json()["total"] >= 3
    overview = owner.get("/api/v1/analytics/overview").json()
    assert overview["assessed"] > 0 and overview["by_typology"]
    assert {"value_at_risk", "confirmed_loss", "prevented_loss"} <= set(overview)


def test_network_graph_separates_direct_and_inferred_links(owner):
    owner.post("/api/v1/sandbox/generate", {"customers": 30, "days": 7})
    accounts = owner.get("/api/v1/accounts").json()["items"]
    g = owner.get(f"/api/v1/accounts/{accounts[0]['id']}/relationships").json()
    assert "nodes" in g and "edges" in g
    for e in g["edges"]:
        assert e["kind"] in {"direct", "inferred"}
        if e["kind"] == "inferred":
            assert "lead, not proof" in e["why"]
