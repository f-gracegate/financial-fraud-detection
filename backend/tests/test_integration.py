"""Institution integration: key + signature auth, replay protection, idempotency, events."""

import json
import time

from tests.conftest import Institution, connect_institution, tx


def test_assessment_returns_explainable_recommendation(bank):
    r = bank.post("/api/v1/transactions/assess", tx("TX-1"))
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["transaction_ref"] == "TX-1"
    assert 0 <= body["risk_score"] <= 100
    assert body["risk_level"] in {"low", "guarded", "medium", "high", "critical"}
    assert body["recommended_action"] in {"allow", "review", "hold"}
    assert body["degraded"] is True  # no history yet: says so instead of pretending
    assert "Recommendation only" in body["disclaimer"]
    assert body["model_version"] and body["ruleset_version"] and body["policy_version"] == 1


def test_assessment_is_idempotent_per_transaction_ref(bank):
    first = bank.post("/api/v1/transactions/assess", tx("TX-9", amount=500)).json()
    again = bank.post("/api/v1/transactions/assess", tx("TX-9", amount=500)).json()
    assert again["duplicate"] is True and again["assessment_id"] == first["assessment_id"]


def test_unsigned_bad_and_stale_signatures_are_refused(bank):
    body = json.dumps(tx()).encode()
    unsigned = bank.client.post(
        "/api/v1/transactions/assess",
        content=body,
        headers={"authorization": f"Bearer {bank.key}", "content-type": "application/json"},
    )
    assert unsigned.status_code == 401
    assert unsigned.json()["error"]["code"] == "signature_required"
    r = bank.post("/api/v1/transactions/assess", tx(), secret="ffs_wrong")
    assert r.json()["error"]["code"] == "bad_signature"
    r = bank.post("/api/v1/transactions/assess", tx(), ts=int(time.time()) - 3600)
    assert r.json()["error"]["code"] == "stale_request"


def test_replayed_request_is_refused(bank):
    body = json.dumps(tx("TX-R")).encode()
    headers = bank.headers(body)
    assert (
        bank.client.post("/api/v1/transactions/assess", content=body, headers=headers).status_code
        == 200
    )
    r = bank.client.post("/api/v1/transactions/assess", content=body, headers=headers)
    assert r.status_code == 409 and r.json()["error"]["code"] == "replayed_request"


def test_revoked_key_and_ip_allow_list(owner, bank):
    key_id = owner.get("/api/v1/integrations/keys").json()[0]["id"]
    r = owner.patch(f"/api/v1/integrations/keys/{key_id}", {"allowed_ips": ["203.0.113.0/24"]})
    assert r.status_code == 200
    assert bank.get("/api/v1/integration/ping").json()["error"]["code"] == "ip_not_allowed"
    owner.patch(f"/api/v1/integrations/keys/{key_id}", {"allowed_ips": []})
    assert bank.get("/api/v1/integration/ping").json()["ok"] is True
    owner.delete(f"/api/v1/integrations/keys/{key_id}")
    assert bank.get("/api/v1/integration/ping").status_code == 401


def test_key_and_signing_secret_are_shown_once_and_stored_safely(owner):
    from sqlalchemy import select

    from app.core.db import SessionLocal, system_context
    from app.models import ApiKey

    r = owner.post("/api/v1/integrations/keys", {"name": "Switch"})
    secret, signing = r.json()["secret"], r.json()["signing_secret"]
    assert secret.startswith("ffk_") and signing.startswith("ffs_")
    listed = owner.get("/api/v1/integrations/keys").json()[0]
    assert "secret" not in listed and "signing_secret" not in listed
    db = SessionLocal()
    db.info["rls"] = {}
    with system_context(db):
        k = db.scalar(select(ApiKey))
        assert secret not in (k.key_hash, k.signing_secret_encrypted)
        assert signing not in k.signing_secret_encrypted
    db.close()


def test_validation_errors_are_logged_for_the_integration_engineer(owner, bank):
    r = bank.post("/api/v1/transactions/assess", tx(channel="carrier_pigeon"))
    assert r.status_code == 422 and r.json()["error"]["code"] == "invalid_channel"
    errors = owner.get("/api/v1/integrations/errors").json()
    assert errors[0]["code"] == "invalid_channel"
    health = owner.get("/api/v1/integrations/health").json()
    assert health["errors_24h"] == {"invalid_channel": 1}


def test_references_are_pseudonymised(owner, bank):
    from sqlalchemy import select

    from app.core.db import SessionLocal, system_context
    from app.models import Account

    bank.post("/api/v1/transactions/assess", tx(account="0244123456"))
    db = SessionLocal()
    db.info["rls"] = {}
    with system_context(db):
        acct = db.scalar(select(Account))
        assert "0244123456" not in acct.ref_hash and acct.ref_hint.endswith("3456")
    db.close()


def test_batch_events_accept_good_rows_and_reject_bad_ones(owner, bank):
    events = [
        {"transaction": tx("B-1")},
        {"transaction": tx("B-2", channel="nope")},
        {"transaction_ref": "B-1", "status": "completed", "outcome": "legitimate"},
        {"transaction_ref": "missing", "status": "completed"},
    ]
    r = bank.post("/api/v1/transactions/events", {"events": events})
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["accepted"] == 2 and body["assessed"] == 1
    assert [x["index"] for x in body["rejected"]] == [1, 3]


def test_sim_swap_must_come_from_an_authorised_source(bank):
    ev = {
        "account_ref": "ACC-1",
        "event_type": "sim_swap",
        "timestamp": "2026-11-27T10:00:00Z",
        "source": "customer",
    }
    r = bank.post("/api/v1/accounts/events", {"events": [ev]})
    assert r.json()["rejected"][0]["code"] == "unauthorised_source"
    ev["source"] = "telecom_partner"
    assert bank.post("/api/v1/accounts/events", {"events": [ev]}).json()["accepted"] == 1


def test_feedback_records_the_institutions_decision(bank):
    bank.post("/api/v1/transactions/assess", tx("TX-F"))
    r = bank.post(
        "/api/v1/transactions/TX-F/feedback",
        {"institution_decision": "hold", "outcome": "confirmed_fraud"},
    )
    assert r.json() == {
        "transaction_ref": "TX-F",
        "status": "initiated",
        "institution_decision": "hold",
        "outcome": "confirmed_fraud",
    }


def test_institutions_cannot_see_each_others_transactions(owner, bank):
    from tests.conftest import create_org, register

    other = register("b@beta.example.com")
    create_org(other, "Beta Bank")
    beta: Institution = connect_institution(other)
    bank.post("/api/v1/transactions/assess", tx("SHARED-REF"))
    # Same reference at another institution is a different transaction.
    r = beta.post("/api/v1/transactions/assess", tx("SHARED-REF"))
    assert r.json()["duplicate"] is False
    assert (
        beta.post("/api/v1/transactions/SHARED-REF/feedback", {"outcome": "legitimate"}).status_code
        == 200
    )
    a_items = owner.get("/api/v1/transactions").json()["items"]
    b_items = other.get("/api/v1/transactions").json()["items"]
    assert len(a_items) == 1 and len(b_items) == 1
    assert a_items[0]["id"] != b_items[0]["id"]
    assert other.get(f"/api/v1/transactions/{a_items[0]['id']}").status_code == 404
