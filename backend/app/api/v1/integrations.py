"""Integration management: institution keys + signing secrets, webhooks, health and errors."""

import ipaddress
import secrets
import uuid
from datetime import UTC, date, datetime, timedelta
from typing import Literal

from fastapi import APIRouter, Depends, Query, Request
from pydantic import BaseModel, Field, HttpUrl, field_validator
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.api.deps import INTEGRATION_KEY_PREFIX, OrgContext, org_scope
from app.billing.service import ensure_can_grow, get_subscription, usage
from app.core.db import get_db
from app.core.errors import APIError, not_found
from app.core.redis import rate_limit
from app.models import ApiKey, ApiUsage, IngestionError, WebhookDelivery, WebhookEndpoint
from app.security.rbac import Perm
from app.security.tokens import encrypt_secret, hash_token
from app.services import audit, webhooks
from app.services.net_safety import UnsafeTarget
from app.services.plans import get_plan

router = APIRouter(prefix="/integrations", tags=["Integrations"])
READ = org_scope(Perm.INTEGRATIONS_READ)
MANAGE = org_scope(Perm.INTEGRATIONS_MANAGE)


class KeyIn(BaseModel):
    name: str = Field(min_length=2, max_length=100)
    expires_in_days: int | None = Field(default=None, ge=1, le=730)
    allowed_ips: list[str] = Field(default_factory=list, max_length=50)

    @field_validator("allowed_ips")
    @classmethod
    def _cidrs(cls, v: list[str]) -> list[str]:
        out = []
        for item in v:
            try:
                out.append(str(ipaddress.ip_network(item.strip(), strict=False)))
            except ValueError as exc:
                raise ValueError(f"'{item}' is not an IP address or CIDR range.") from exc
        return out


class KeyPatch(BaseModel):
    allowed_ips: list[str] | None = None

    _cidrs = field_validator("allowed_ips")(KeyIn._cidrs.__func__)


def _key_out(k: ApiKey) -> dict:
    return {
        "id": k.id,
        "name": k.name,
        "prefix": k.prefix,
        "status": k.status,
        "allowed_ips": k.allowed_ips,
        "created_at": k.created_at,
        "last_used_at": k.last_used_at,
        "expires_at": k.expires_at,
        "revoked_at": k.revoked_at,
    }


def _key(db: Session, ctx: OrgContext, key_id: uuid.UUID) -> ApiKey:
    k = db.scalar(select(ApiKey).where(ApiKey.id == key_id, ApiKey.organisation_id == ctx.org_id))
    if k is None:
        raise not_found("API key")
    return k


@router.get("/keys")
def list_keys(ctx: OrgContext = Depends(READ), db: Session = Depends(get_db)) -> list[dict]:
    return [
        _key_out(k)
        for k in db.scalars(
            select(ApiKey)
            .where(ApiKey.organisation_id == ctx.org_id, ApiKey.kind == "integration")
            .order_by(ApiKey.created_at.desc())
        )
    ]


@router.post("/keys", status_code=201)
def create_key(
    body: KeyIn, request: Request, ctx: OrgContext = Depends(MANAGE), db: Session = Depends(get_db)
) -> dict:
    """Both values are shown once. Store them in your secrets manager."""
    ensure_can_grow(db, ctx.org_id)
    rate_limit(f"apikey-create:{ctx.org_id}", limit=20, window_seconds=3600)
    secret = INTEGRATION_KEY_PREFIX + secrets.token_urlsafe(32)
    signing = "ffs_" + secrets.token_urlsafe(32)
    key = ApiKey(
        organisation_id=ctx.org_id,
        kind="integration",
        name=body.name,
        prefix=secret[:12],
        key_hash=hash_token(secret),
        signing_secret_encrypted=encrypt_secret(signing),
        allowed_ips=body.allowed_ips,
        scopes=["integration"],
        created_by=ctx.user.id,
        expires_at=datetime.now(UTC) + timedelta(days=body.expires_in_days)
        if body.expires_in_days
        else None,
    )
    db.add(key)
    db.flush()
    audit.record(
        db,
        "api_key.created",
        actor=ctx.user,
        organisation_id=ctx.org_id,
        resource_type="api_key",
        resource_id=key.id,
        details={"name": body.name, "allowed_ips": body.allowed_ips},
        request=request,
    )
    db.commit()
    return {**_key_out(key), "secret": secret, "signing_secret": signing}


@router.patch("/keys/{key_id}")
def update_key(
    key_id: uuid.UUID,
    body: KeyPatch,
    request: Request,
    ctx: OrgContext = Depends(MANAGE),
    db: Session = Depends(get_db),
) -> dict:
    k = _key(db, ctx, key_id)
    if body.allowed_ips is not None:
        k.allowed_ips = body.allowed_ips
    audit.record(
        db,
        "api_key.updated",
        actor=ctx.user,
        organisation_id=ctx.org_id,
        resource_type="api_key",
        resource_id=k.id,
        details={"allowed_ips": k.allowed_ips},
        request=request,
    )
    db.commit()
    return _key_out(k)


@router.post("/keys/{key_id}/rotate-signing-secret")
def rotate_signing(
    key_id: uuid.UUID,
    request: Request,
    ctx: OrgContext = Depends(MANAGE),
    db: Session = Depends(get_db),
) -> dict:
    k = _key(db, ctx, key_id)
    if k.status != "active":
        raise APIError(409, "key_inactive", "This key is no longer active.")
    signing = "ffs_" + secrets.token_urlsafe(32)
    k.signing_secret_encrypted = encrypt_secret(signing)
    audit.record(
        db,
        "api_key.signing_rotated",
        actor=ctx.user,
        organisation_id=ctx.org_id,
        resource_type="api_key",
        resource_id=k.id,
        request=request,
    )
    db.commit()
    return {**_key_out(k), "signing_secret": signing}


@router.delete("/keys/{key_id}")
def revoke_key(
    key_id: uuid.UUID,
    request: Request,
    ctx: OrgContext = Depends(MANAGE),
    db: Session = Depends(get_db),
) -> dict:
    k = _key(db, ctx, key_id)
    k.status, k.revoked_at = "revoked", datetime.now(UTC)
    audit.record(
        db,
        "api_key.revoked",
        actor=ctx.user,
        organisation_id=ctx.org_id,
        resource_type="api_key",
        resource_id=k.id,
        request=request,
    )
    db.commit()
    return _key_out(k)


@router.get("/health")
def health(ctx: OrgContext = Depends(READ), db: Session = Depends(get_db)) -> dict:
    """What an integration engineer checks first: are events arriving, and are they valid?"""
    now = datetime.now(UTC)
    keys = db.scalars(
        select(ApiKey).where(
            ApiKey.organisation_id == ctx.org_id,
            ApiKey.kind == "integration",
            ApiKey.status == "active",
        )
    ).all()
    last = max((k.last_used_at for k in keys if k.last_used_at), default=None)
    errors = db.execute(
        select(IngestionError.error_code, func.count())
        .where(
            IngestionError.organisation_id == ctx.org_id,
            IngestionError.created_at >= now - timedelta(hours=24),
        )
        .group_by(IngestionError.error_code)
    ).all()
    accepted = db.scalar(
        select(func.coalesce(func.sum(ApiUsage.quantity), 0)).where(
            ApiUsage.organisation_id == ctx.org_id, ApiUsage.day >= date.today() - timedelta(days=1)
        )
    )
    if not keys:
        state = "not_configured"
    elif last is None or last < now - timedelta(hours=1):
        state = "quiet"
    elif sum(n for _, n in errors) > max(10, (accepted or 0) * 0.05):
        state = "errors"
    else:
        state = "healthy"
    return {
        "state": state,
        "active_keys": len(keys),
        "last_event_at": last,
        "events_last_48h": accepted or 0,
        "errors_24h": {code: n for code, n in errors},
        "signed_requests_required": True,
    }


@router.get("/errors")
def ingestion_errors(
    limit: int = Query(default=100, le=500),
    ctx: OrgContext = Depends(READ),
    db: Session = Depends(get_db),
) -> list[dict]:
    rows = db.scalars(
        select(IngestionError)
        .where(IngestionError.organisation_id == ctx.org_id)
        .order_by(IngestionError.created_at.desc())
        .limit(limit)
    )
    return [
        {
            "id": e.id,
            "endpoint": e.endpoint,
            "code": e.error_code,
            "message": e.message,
            "reference": e.reference,
            "api_key_id": e.api_key_id,
            "at": e.created_at,
        }
        for e in rows
    ]


@router.get("/usage")
def api_usage(
    days: int = Query(default=30, ge=1, le=366),
    ctx: OrgContext = Depends(READ),
    db: Session = Depends(get_db),
) -> dict:
    since = date.today() - timedelta(days=days)
    rows = db.execute(
        select(ApiUsage.day, ApiUsage.endpoint, ApiUsage.quantity)
        .where(ApiUsage.organisation_id == ctx.org_id, ApiUsage.day >= since)
        .order_by(ApiUsage.day)
    ).all()
    used = usage(db, ctx.org_id)
    return {
        "assessments_this_month": used.assessments_this_month,
        "monthly_assessments": get_plan(
            get_subscription(db, ctx.org_id).plan_code
        ).monthly_assessments,
        "daily": [{"day": d.isoformat(), "endpoint": e, "quantity": q} for d, e, q in rows],
    }


# --- Webhooks ---------------------------------------------------------------------------------


class WebhookIn(BaseModel):
    url: HttpUrl
    description: str = Field(default="", max_length=200)
    events: list[
        Literal[
            "assessment.high_risk", "alert.created", "alert.updated", "case.created", "case.closed"
        ]
    ] = Field(min_length=1)


def _hook_out(db: Session, w: WebhookEndpoint) -> dict:
    last = db.scalar(
        select(WebhookDelivery)
        .where(WebhookDelivery.endpoint_id == w.id)
        .order_by(WebhookDelivery.created_at.desc())
        .limit(1)
    )
    return {
        "id": w.id,
        "url": w.url,
        "description": w.description,
        "events": w.events,
        "active": w.active,
        "consecutive_failures": w.consecutive_failures,
        "created_at": w.created_at,
        "last_delivery": {
            "status": last.status,
            "response_status": last.response_status,
            "error": last.last_error,
            "at": last.created_at,
        }
        if last
        else None,
    }


def _hook(db: Session, ctx: OrgContext, hook_id: uuid.UUID) -> WebhookEndpoint:
    w = db.scalar(
        select(WebhookEndpoint).where(
            WebhookEndpoint.id == hook_id, WebhookEndpoint.organisation_id == ctx.org_id
        )
    )
    if w is None:
        raise not_found("Webhook")
    return w


@router.get("/webhooks")
def list_webhooks(ctx: OrgContext = Depends(READ), db: Session = Depends(get_db)) -> list[dict]:
    return [
        _hook_out(db, w)
        for w in db.scalars(
            select(WebhookEndpoint).where(WebhookEndpoint.organisation_id == ctx.org_id)
        )
    ]


@router.post("/webhooks", status_code=201)
def create_webhook(
    body: WebhookIn,
    request: Request,
    ctx: OrgContext = Depends(MANAGE),
    db: Session = Depends(get_db),
) -> dict:
    url = str(body.url)
    try:
        webhooks.check_target(url)
    except (UnsafeTarget, LookupError) as exc:
        raise APIError(422, "invalid_webhook_url", str(exc)) from exc
    secret = "whsec_" + secrets.token_urlsafe(32)
    w = WebhookEndpoint(
        organisation_id=ctx.org_id,
        url=url,
        description=body.description,
        events=sorted(set(body.events)),
        secret_encrypted=encrypt_secret(secret),
        created_by=ctx.user.id,
    )
    db.add(w)
    db.flush()
    audit.record(
        db,
        "webhook.created",
        actor=ctx.user,
        organisation_id=ctx.org_id,
        resource_type="webhook",
        resource_id=w.id,
        details={"url": url},
        request=request,
    )
    db.commit()
    return {**_hook_out(db, w), "secret": secret}


@router.post("/webhooks/{hook_id}/test")
def test_webhook(
    hook_id: uuid.UUID, ctx: OrgContext = Depends(MANAGE), db: Session = Depends(get_db)
) -> dict:
    w = _hook(db, ctx, hook_id)
    rate_limit(f"webhook-test:{w.id}", limit=10, window_seconds=600)
    d = WebhookDelivery(
        endpoint_id=w.id,
        organisation_id=ctx.org_id,
        event="ping",
        payload={
            "id": uuid.uuid4().hex,
            "event": "ping",
            "created_at": datetime.now(UTC).isoformat(),
            "data": {"message": "Test delivery"},
        },
    )
    db.add(d)
    db.flush()
    ok = webhooks.deliver(db, d)
    db.commit()
    return {"delivered": ok, "response_status": d.response_status, "error": d.last_error}


@router.delete("/webhooks/{hook_id}")
def delete_webhook(
    hook_id: uuid.UUID,
    request: Request,
    ctx: OrgContext = Depends(MANAGE),
    db: Session = Depends(get_db),
) -> dict:
    w = _hook(db, ctx, hook_id)
    db.delete(w)
    audit.record(
        db,
        "webhook.deleted",
        actor=ctx.user,
        organisation_id=ctx.org_id,
        resource_type="webhook",
        resource_id=hook_id,
        request=request,
    )
    db.commit()
    return {"deleted": True}
