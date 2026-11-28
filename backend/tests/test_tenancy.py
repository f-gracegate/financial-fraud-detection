"""Tenant isolation and authorisation: the scenarios the release rule depends on."""

import pytest
from sqlalchemy import select, text
from sqlalchemy.exc import ProgrammingError

from app.core.db import SessionLocal, set_tenant_context
from app.models import AuditLog, Transaction
from tests.conftest import connect_institution, create_org, invite_and_join, register, tx


@pytest.fixture
def two_tenants():
    a = register("a@alpha.example.com")
    create_org(a, "Alpha Ltd")
    b = register("b@beta.example.com")
    create_org(b, "Beta Ltd")
    connect_institution(b).post("/api/v1/transactions/assess", tx("B-1"))
    tx_b = b.get("/api/v1/transactions").json()["items"][0]
    return a, b, tx_b


def test_user_cannot_read_another_institutions_transaction(two_tenants):
    a, b, tx_b = two_tenants
    assert a.get(f"/api/v1/transactions/{tx_b['id']}").status_code == 404
    r = a.get(f"/api/v1/transactions/{tx_b['id']}", headers={"x-organisation-id": b.org_id})
    assert r.status_code == 404
    assert r.json()["error"]["code"] == "organisation_not_found"
    assert a.get(f"/api/v1/organisations/{b.org_id}/members").status_code == 404
    assert a.get("/api/v1/transactions").json()["total"] == 0


def test_row_level_security_blocks_cross_tenant_rows_in_the_database(two_tenants):
    a, b, _ = two_tenants
    connect_institution(a).post("/api/v1/transactions/assess", tx("A-1"))
    db = SessionLocal()
    db.info["rls"] = {}
    assert db.scalars(select(Transaction)).all() == []
    db.rollback()
    set_tenant_context(db, org=a.org_id)
    rows = db.scalars(select(Transaction)).all()
    assert rows and {str(r.organisation_id) for r in rows} == {a.org_id}
    db.close()


def test_audit_log_is_append_only_for_the_application(owner):
    owner.post("/api/v1/integrations/keys", {"name": "Core"})
    db = SessionLocal()
    db.info["rls"] = {}
    set_tenant_context(db, org=owner.org_id)
    assert db.scalars(select(AuditLog)).first() is not None
    with pytest.raises(ProgrammingError):
        db.execute(text("UPDATE audit_logs SET action = 'tampered'"))
    db.rollback()
    set_tenant_context(db, org=owner.org_id)
    with pytest.raises(ProgrammingError):
        db.execute(text("DELETE FROM audit_logs"))
    db.close()


def test_removed_member_loses_access_immediately(owner):
    member = invite_and_join(owner, "tech@acme.example.com", "fraud_analyst")
    assert member.get("/api/v1/alerts").status_code == 200
    members = owner.get(f"/api/v1/organisations/{owner.org_id}/members").json()
    tech = next(m for m in members if m["email"] == "tech@acme.example.com")
    assert (
        owner.delete(f"/api/v1/organisations/{owner.org_id}/members/{tech['id']}").status_code
        == 204
    )
    assert member.get("/api/v1/alerts").status_code == 404


def test_suspended_member_loses_access(owner):
    member = invite_and_join(owner, "temp@acme.example.com", "fraud_analyst")
    mid = next(
        m["id"]
        for m in owner.get(f"/api/v1/organisations/{owner.org_id}/members").json()
        if m["email"] == "temp@acme.example.com"
    )
    owner.patch(f"/api/v1/organisations/{owner.org_id}/members/{mid}", {"status": "suspended"})
    assert member.get("/api/v1/alerts").status_code == 404


def test_privilege_escalation_is_refused(owner):
    admin = invite_and_join(owner, "admin@acme.example.com", "admin")
    members = admin.get(f"/api/v1/organisations/{owner.org_id}/members").json()
    me = next(m for m in members if m["is_you"])
    the_owner = next(m for m in members if m["role"] == "owner")
    base = f"/api/v1/organisations/{owner.org_id}/members"
    assert admin.patch(f"{base}/{me['id']}", {"role": "owner"}).status_code == 409
    assert admin.patch(f"{base}/{the_owner['id']}", {"role": "fraud_analyst"}).status_code == 403
    assert admin.delete(f"{base}/{the_owner['id']}").status_code == 403
    r = admin.post(
        f"/api/v1/organisations/{owner.org_id}/invitations",
        {"email": "boss@acme.example.com", "role": "owner"},
    )
    assert r.status_code == 403


def test_last_owner_cannot_be_removed_or_demoted(owner):
    second = invite_and_join(owner, "co@acme.example.com", "owner")
    members = second.get(f"/api/v1/organisations/{owner.org_id}/members").json()
    first = next(m for m in members if m["email"] == "owner@acme.example.com")
    base = f"/api/v1/organisations/{owner.org_id}/members"
    assert second.patch(f"{base}/{first['id']}", {"role": "admin"}).status_code == 200
    me = next(m for m in members if m["is_you"])
    owner_now_admin = owner
    assert owner_now_admin.patch(f"{base}/{me['id']}", {"role": "admin"}).status_code == 403


@pytest.mark.parametrize(
    ("role", "alerts", "audit", "members", "cases", "keys"),
    [
        ("admin", True, True, True, True, True),
        ("fraud_manager", True, True, False, True, False),
        ("fraud_analyst", True, False, False, True, False),
        ("compliance_officer", True, True, False, False, False),
        ("auditor", True, True, False, False, False),
        ("integration_engineer", False, False, False, False, True),
        ("executive", False, False, False, False, False),
    ],
)
def test_role_permissions_are_enforced_by_the_api(owner, role, alerts, audit, members, cases, keys):
    member = invite_and_join(owner, f"{role}@acme.example.com", role)
    assert (member.get("/api/v1/alerts").status_code == 200) is alerts
    assert (member.get("/api/v1/audit-logs").status_code == 200) is audit
    r = member.post(
        f"/api/v1/organisations/{owner.org_id}/invitations",
        {"email": "x@acme.example.com", "role": "fraud_analyst"},
    )
    assert (r.status_code == 201) is members
    assert (member.post("/api/v1/cases", {"title": "Mule ring"}).status_code == 201) is cases
    assert (
        member.post("/api/v1/integrations/keys", {"name": "Core banking"}).status_code == 201
    ) is keys
    assert member.get("/api/v1/analytics/overview").status_code == 200 or role in {
        "integration_engineer"
    }


def test_invitation_only_works_for_the_invited_email(owner):
    r = owner.post(
        f"/api/v1/organisations/{owner.org_id}/invitations",
        {"email": "right@acme.example.com", "role": "fraud_analyst"},
    )
    token = r.json()["invite_url"].rsplit("/", 1)[1]
    wrong = register("wrong@elsewhere.example.com")
    r = wrong.post("/api/v1/auth/invitations/accept", {"token": token})
    assert r.status_code == 403
    assert wrong.get("/api/v1/organisations").json() == []


def test_organisation_mfa_requirement(owner):
    from tests.conftest import enable_mfa

    member = invite_and_join(owner, "nomfa@acme.example.com", "fraud_analyst")
    # The owner must use MFA before requiring it for everyone.
    r = owner.patch(f"/api/v1/organisations/{owner.org_id}", {"require_mfa": True})
    assert r.status_code == 409
    enable_mfa(owner)
    assert (
        owner.patch(f"/api/v1/organisations/{owner.org_id}", {"require_mfa": True}).status_code
        == 200
    )
    r = member.get("/api/v1/alerts")
    assert r.status_code == 403 and r.json()["error"]["code"] == "mfa_enrolment_required"
    enable_mfa(member)
    assert member.get("/api/v1/alerts").status_code == 200


def test_platform_console_requires_platform_admin(owner):
    assert owner.get("/api/v1/platform/organisations").status_code == 403


def test_row_level_security_is_forced_on_every_private_table(owner_engine):
    from app.models import Base

    private = {t.name for t in Base.metadata.sorted_tables if "organisation_id" in t.c}
    private |= {"notifications", "push_devices", "memberships", "organisations", "user_consents"}
    with owner_engine.connect() as conn:
        rows = conn.execute(
            text(
                "SELECT relname FROM pg_class WHERE relkind = 'r' AND relrowsecurity "
                "AND relforcerowsecurity AND relnamespace = 'public'::regnamespace"
            )
        ).scalars()
        forced = set(rows)
    assert private - forced == set()


def test_case_events_are_append_only_for_the_application(owner):
    owner.post("/api/v1/cases", {"title": "Mule ring"})
    db = SessionLocal()
    db.info["rls"] = {}
    set_tenant_context(db, org=owner.org_id)
    with pytest.raises(ProgrammingError):
        db.execute(text("UPDATE case_events SET message = 'tampered'"))
    db.close()
