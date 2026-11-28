# Financial Fraud Detection — product status

Project 03 of the GraceGate suite. Real-time fraud-risk scoring, alerting and investigation for
Ghanaian banks, rural banks, savings and loans, microfinance, PSPs, EMIs, mobile money operators
and fintech lenders. Hybrid market; all detection categories; brand undecided
(`BRAND_PRODUCT_NAME`). Delivered as a web console, Android/iOS analyst app and an enterprise
integration API.

**Principle:** the platform recommends (allow / review / hold); the institution's own systems
decide. Every score is explained in plain language, and inferred links are leads, not proof.

## Built

| Area | Status |
| --- | --- |
| Integration API (assess, batch events, account and beneficiary events, feedback, ping) | ✅ Key + HMAC signature + replay protection + IP allow-list, idempotent per `transaction_ref`, metered |
| Pseudonymisation | ✅ Keyed HMAC per institution, last-4 hint only |
| Detection engine | ✅ 20 built-in typologies across amount, velocity, beneficiary, account takeover, SIM swap, mule, structuring, mobile money and confirmed-fraud links; custom rules; diminishing-returns score; levels; confidence; degraded flag |
| Risk policy | ✅ Versioned thresholds; hold off by default |
| Alerts | ✅ Deduplicated per account, assignment, dispositions (reason required for false positive), merge, notifications |
| Investigations | ✅ Cases from alerts/transactions, notes, encrypted evidence with SHA-256, escalation, four-eyes close, losses kept separate, confirmed fraud feeds watchlist |
| Rules governance | ✅ Draft → submit → approve by a different person; replay test against history |
| Network analysis | ✅ Direct payment edges vs inferred shared-device / shared-beneficiary edges |
| Analytics | ✅ Value at risk, confirmed loss, prevented loss separate; trends; precision/recall by typology; latency |
| Integration management | ✅ Keys (secret + signing secret shown once), rotation, IP allow-list, webhooks, health, ingestion errors, usage |
| Sandbox | ✅ Synthetic Ghanaian activity (`SYN-`) with five fraud scenarios; disabled in production |
| Tenancy and security | ✅ Postgres RLS forced on every institution table; append-only audit log and case events; RBAC with 10 roles |
| Web console | ✅ Dashboard, transactions, alerts, accounts + network graph, investigations, rules & policy, analytics, integrations, sandbox, team, settings |
| Mobile analyst app (Fraud Watch) | ✅ Alerts, alert actions, cases, notes, escalation, approvals (four-eyes), push; 10 Flutter tests |
| Backend tests | ✅ 95 tests (integration signing, engine typologies, four-eyes, tenancy, billing, hardening) |

## Left to do

1. **Mobile builds on devices**: Android APK and iOS build are checked in CI only; push not yet tried on a device (needs Firebase project files).
2. **Load test** for `POST /transactions/assess` (target p95 < 150 ms at pilot volume); the
   Project 01 load-test script was removed.
3. **Batch file upload** (CSV/SFTP) for institutions that can't call the API in real time.
4. **ML model** alongside rules (gradient boosting on labelled outcomes), shadow mode first.
5. **Telecom partner integration** for SIM-swap signals (needs an agreement with each MNO).
6. **Cross-institution consortium** for confirmed mule accounts: needs legal basis, BoG
   engagement and a data-sharing agreement. Not built; each institution's data stays separate.
7. **Regulatory reporting** helpers (suspicious transaction report drafts for FIC, BoG fraud
   returns). Owner to confirm formats.
8. **Case PDF export** (Poppins/Montserrat) for regulators and law enforcement.
9. **SSO (SAML/OIDC)** for bank staff.
10. **Independent security review** of the engine and integration API; external penetration test.
11. Owner-only items: lawyer review of terms and privacy notice and the DPA template; Data
    Protection Commission registration; BoG sandbox or no-objection discussion where needed;
    pilot partner; final brand; pricing validation (GH₵5,000 / 12,000 / 25–60k enterprise).
12. Timezone handling for hour-of-day features and date filters (currently database time, UTC).
13. Risk-level filter on transactions uses the highest score across reassessments, while the
    badge shows the latest. Align once reassessment is used.

## Regulatory notes (to confirm with counsel)

Bank of Ghana guidelines (Cyber and Information Security Directive, Risk Management
Directive), Payment Systems and Services Act 2019 (Act 987), Data Protection Act 2012
(Act 843), Anti-Money Laundering Act 2020 (Act 1044) and Cybersecurity Act 2020 (Act 1038).
Default retention is five years for transaction records.
