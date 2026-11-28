# Detection and risk scoring

1. **Ingest.** References are pseudonymised (HMAC per institution). Account, beneficiary and
   device records are upserted; the transaction is stored once per `transaction_ref`.
2. **Features** (`app/fraud/features.py`, ~28): amount ratio to the account's history, account
   age, debits per hour/day, distinct beneficiaries, new beneficiary and minutes since it was
   added, new device, minutes since reset / contact change / SIM swap, failed logins, beneficiary
   fan-in, pass-through ratio, near-threshold payments, failed attempts, reversals, watchlist
   link, unusual channel and hour. Fewer than 5 past transactions marks the result `degraded`.
3. **Typologies** (`app/fraud/typologies.py`): 20 built-ins with tunable settings, plus custom
   rules (`all` of up to 10 conditions on catalogue features). Overrides and custom rules go
   through four-eyes approval.
4. **Score.** Hits are grouped by family; within a family weights add with diminishing returns,
   and families combine as `1 - Π(1 - w)`. A confirmed-fraud link floors the score at 85.
5. **Level.** low < 20 ≤ guarded < 40 ≤ medium < 60 ≤ high < 80 ≤ critical.
6. **Action** from the versioned policy: `review` at `review_at` (60), `hold` only if
   `hold_enabled` and score ≥ `hold_at`, otherwise `allow`.
7. **Alert** at `alert_at` (40): merged into an open alert on the same account within 30 minutes,
   otherwise a new `ALT-` alert; high/critical notify analysts and emit a webhook.

Outcome feedback (`confirmed_fraud` / `legitimate`) feeds precision and recall per typology and
the rule replay test. Confirmed fraud adds the receiving beneficiary to the watchlist.
