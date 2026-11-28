"""Test setup: a dedicated database and Redis DB, migrated once and truncated between tests.

Run inside the dev stack:  docker compose run --rm backend pytest
"""

import hashlib
import hmac
import json as jsonlib
import os
import tempfile
import time
import uuid
from datetime import UTC, datetime, timedelta

os.environ["ENVIRONMENT"] = "test"
os.environ["DATABASE_URL"] = os.environ.get(
    "TEST_DATABASE_URL", "postgresql+psycopg://ffd_app:ffd_app_dev@localhost:5732/ffd_test"
)
os.environ["MIGRATION_DATABASE_URL"] = os.environ.get(
    "TEST_MIGRATION_DATABASE_URL",
    "postgresql+psycopg://ffd_owner:ffd_owner_dev@localhost:5732/ffd_test",
)
os.environ["REDIS_URL"] = os.environ.get("TEST_REDIS_URL", "redis://localhost:6679/1")
os.environ.pop("ALEMBIC_DATABASE_URL", None)
# Evidence and reports go to a throwaway directory, never the real object store.
os.environ["STORAGE_DIR"] = tempfile.mkdtemp(prefix="ffd-objects-")
os.environ["ALLOW_SYNTHETIC_DATA"] = "true"
os.environ["REQUIRE_SIGNED_REQUESTS"] = "true"

import pyotp  # noqa: E402
import pytest  # noqa: E402
from alembic import command  # noqa: E402
from alembic.config import Config  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402
from sqlalchemy import create_engine, text  # noqa: E402
from sqlalchemy.orm import close_all_sessions  # noqa: E402

from app.core.config import settings  # noqa: E402
from app.core.redis import redis_client  # noqa: E402
from app.main import app  # noqa: E402
from app.models import Base  # noqa: E402

PASSWORD = "Correct-Horse-Battery-9"


@pytest.fixture(scope="session")
def owner_engine():
    command.upgrade(Config("alembic.ini"), "head")
    engine = create_engine(settings.migration_database_url)
    yield engine
    engine.dispose()


@pytest.fixture(autouse=True)
def clean_state(owner_engine):
    # A test that failed mid-way can leave a session open; close it so TRUNCATE can't hang.
    close_all_sessions()
    tables = ", ".join(t.name for t in Base.metadata.sorted_tables)
    with owner_engine.begin() as conn:
        conn.execute(text(f"TRUNCATE {tables} RESTART IDENTITY CASCADE"))
    redis_client.flushdb()
    yield


class Api:
    """A signed-in browser: keeps cookies, sends the CSRF header and the organisation header."""

    def __init__(self) -> None:
        self.client = TestClient(app)
        self.org_id: str | None = None

    def _headers(self, extra: dict | None = None) -> dict:
        headers = {}
        csrf = self.client.cookies.get("ffd_csrf")
        if csrf:
            headers["x-csrf-token"] = csrf
        if self.org_id:
            headers["x-organisation-id"] = self.org_id
        headers.update(extra or {})
        return headers

    def get(self, url, **kw):
        return self.client.get(url, headers=self._headers(kw.pop("headers", None)), **kw)

    def post(self, url, json=None, **kw):
        return self.client.post(
            url, json=json, headers=self._headers(kw.pop("headers", None)), **kw
        )

    def patch(self, url, json=None, **kw):
        return self.client.patch(
            url, json=json, headers=self._headers(kw.pop("headers", None)), **kw
        )

    def put(self, url, json=None, **kw):
        return self.client.put(url, json=json, headers=self._headers(kw.pop("headers", None)), **kw)

    def delete(self, url, **kw):
        return self.client.delete(url, headers=self._headers(kw.pop("headers", None)), **kw)


def register(
    email: str, name: str = "Test User", password: str = PASSWORD, verify: bool = True, **extra
) -> Api:
    api = Api()
    r = api.post(
        "/api/v1/auth/register", {"email": email, "password": password, "full_name": name, **extra}
    )
    assert r.status_code == 201, r.text
    if verify and "invitation_token" not in extra:
        verify_email(api, email)
    return api


def verify_email(api: Api, email: str) -> None:
    """Follow the confirmation link from the development mailbox."""
    from app.services.email import read_dev_mailbox

    mail = next(m for m in read_dev_mailbox() if m["to"] == email and "verify-email" in m["body"])
    token = mail["body"].split("verify-email?token=")[1].split()[0]
    r = api.post("/api/v1/auth/email/verify", {"token": token})
    assert r.status_code == 200, r.text


def create_org(api: Api, name: str = "Acme Ltd") -> str:
    r = api.post(
        "/api/v1/organisations",
        {"name": name, "industry": "financial_services", "institution_type": "mobile_money"},
    )
    assert r.status_code == 201, r.text
    api.org_id = r.json()["id"]
    return api.org_id


def invite_and_join(owner: Api, email: str, role: str) -> Api:
    r = owner.post(
        f"/api/v1/organisations/{owner.org_id}/invitations", {"email": email, "role": role}
    )
    assert r.status_code == 201, r.text
    token = r.json()["invite_url"].rsplit("/", 1)[1]
    member = register(email, invitation_token=token)
    member.org_id = owner.org_id
    return member


def enable_mfa(api: Api) -> pyotp.TOTP:
    r = api.post("/api/v1/auth/mfa/setup")
    assert r.status_code == 200, r.text
    totp = pyotp.TOTP(r.json()["secret"])
    r = api.post("/api/v1/auth/mfa/enable", {"code": totp.now()})
    assert r.status_code == 200, r.text
    return totp


@pytest.fixture
def owner() -> Api:
    api = register("owner@acme.example.com", "Ama Owner")
    create_org(api)
    return api


class Institution:
    """An institution's payment system: signs every request with its key's signing secret."""

    def __init__(self, key: str, signing_secret: str) -> None:
        self.client = TestClient(app)
        self.key = key
        self.secret = signing_secret

    def headers(self, body: bytes, ts: int | None = None, secret: str | None = None) -> dict:
        ts = ts or int(time.time())
        sig = hmac.new(
            (secret or self.secret).encode(), f"{ts}.".encode() + body, hashlib.sha256
        ).hexdigest()
        return {
            "authorization": f"Bearer {self.key}",
            "x-ffd-timestamp": str(ts),
            "x-ffd-signature": sig,
            "content-type": "application/json",
        }

    def post(self, url, payload, **kw):
        body = jsonlib.dumps(payload, default=str).encode()
        return self.client.post(url, content=body, headers=self.headers(body, **kw))

    def get(self, url):
        return self.client.get(url, headers=self.headers(b""))


def connect_institution(api: Api, name: str = "Core banking") -> Institution:
    r = api.post("/api/v1/integrations/keys", {"name": name})
    assert r.status_code == 201, r.text
    return Institution(r.json()["secret"], r.json()["signing_secret"])


def tx(
    ref: str | None = None,
    account: str = "ACC-1",
    amount: float = 100,
    minutes_ago: int = 0,
    **extra,
) -> dict:
    when = datetime.now(UTC) - timedelta(minutes=minutes_ago)
    return {
        "transaction_ref": ref or f"TX-{uuid.uuid4().hex[:10]}",
        "account_ref": account,
        "amount": f"{amount:.2f}",
        "channel": "mobile_money",
        "transaction_type": "wallet_transfer",
        "timestamp": when.isoformat(),
        **extra,
    }


@pytest.fixture
def bank(owner) -> Institution:
    return connect_institution(owner)
