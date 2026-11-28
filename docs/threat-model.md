# Threat model (Project 03)

| Threat | Control |
| --- | --- |
| Leaked integration key used to inject or probe transactions | HMAC signature with a separate secret; IP allow-list; revocation and signing-secret rotation |
| Replay of a captured request | ±300 s timestamp window and single-use signatures (Redis SETNX, fail closed) |
| One institution reading another's data | RLS forced on every institution table; per-institution reference keys, so the same customer hashes differently at each institution |
| Re-identification of customers | Only keyed hashes and a short hint are stored; raw references never persisted |
| Insider tampering with rules to let fraud through | Four-eyes approval, versioned rules and policy, append-only audit |
| Insider closing a case to hide fraud | Escalated cases need a different approver with `cases:approve`; case events are append-only |
| Forged SIM-swap signal | Only `institution` or `telecom_partner` sources accepted |
| Wrongful action against a customer | Recommendations only; hold off by default; inferred links labelled as leads; reasons shown |
| Evidence tampering | Encrypted object storage, SHA-256 recorded, downloads audited |
| Webhook SSRF | Public-address check on every delivery; signed payloads |
| Synthetic data reaching production | `ALLOW_SYNTHETIC_DATA` refused by the production config validator |
| Unsigned traffic in production | `REQUIRE_SIGNED_REQUESTS=false` refused by the production config validator |
