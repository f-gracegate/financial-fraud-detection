# API

Base URL: `/api/v1`. Interactive docs at `/api/docs` in development.

## Institution integration (machine to machine)

Every request carries:

```
Authorization: Bearer ffk_...           # integration key, shown once
X-FFD-Timestamp: 1795822140             # unix seconds, within ±300 s
X-FFD-Signature: <hex HMAC-SHA256(signing_secret, "{timestamp}.{raw body}")>
```

Each signature is accepted once (replays get `409 replayed_request`). Keys can be restricted
to IP ranges.

| Method | Path | Purpose |
| --- | --- | --- |
| POST | `/transactions/assess` | Real-time score. Idempotent per `transaction_ref` (a repeat returns the stored result with `duplicate: true`) |
| POST | `/transactions/events` | Up to 1,000 transactions or status updates; bad rows are rejected individually |
| POST | `/accounts/events` | Logins, resets, contact/device changes, SIM swap (`source` must be `institution` or `telecom_partner`) |
| POST | `/beneficiaries/events` | Beneficiary added/removed |
| POST | `/transactions/{ref}/feedback` | Institution decision, final status, outcome (`confirmed_fraud`/`legitimate`) |
| GET | `/integration/ping` | Check credentials |

Example response from `/transactions/assess`:

```json
{
  "risk_score": 83, "risk_level": "critical", "recommended_action": "review",
  "confidence": "high", "typology": "account_takeover",
  "signals": [{"code": "ATO_RESET_THEN_TRANSFER", "severity": "high",
               "reason": "Password or PIN was reset 12 minute(s) before this payment."}],
  "next_steps": ["..."], "degraded": false, "alert_reference": "ALT-000001",
  "model_version": "ffd-rules-1.0", "ruleset_version": "...", "policy_version": 1,
  "disclaimer": "Recommendation only. Your institution's systems and policies decide the outcome."
}
```

Signing in Python:

```python
import hashlib, hmac, json, time, httpx
body = json.dumps(payload).encode()
ts = str(int(time.time()))
sig = hmac.new(SIGNING_SECRET.encode(), f"{ts}.".encode() + body, hashlib.sha256).hexdigest()
httpx.post(f"{BASE}/api/v1/transactions/assess", content=body, headers={
    "Authorization": f"Bearer {KEY}", "X-FFD-Timestamp": ts, "X-FFD-Signature": sig,
    "Content-Type": "application/json"})
```

## Webhooks

Events: `assessment.high_risk`, `alert.created`, `alert.updated`, `case.created`,
`case.closed`. Signed with `X-FFD-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256 of "{t}.{body}">`, retried with backoff.

## Console API (signed-in users, `X-Organisation-Id`)

Activity (`/transactions`, `/accounts`, `/accounts/{id}/profile`, `/accounts/{id}/relationships`,
`/beneficiaries/{id}/risk`), investigations (`/alerts`, `/cases`, `/watchlist`), rules
(`/rules`, `/policy`), `/analytics/overview`, `/analytics/performance`, `/integrations/*`,
`/sandbox`, plus the shared account, organisation, billing and privacy endpoints.
