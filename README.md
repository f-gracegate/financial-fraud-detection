# Financial Fraud Detection

Real-time fraud-risk scoring, alerts and investigations for Ghanaian **banks, fintechs and
mobile money operators**. Institutions send transactions and account events through a signed
API; the engine returns an explainable risk score and a recommendation (allow / review / hold),
raises alerts, and gives fraud teams a console and mobile app to investigate.

Powered by **GraceGate Technologies**. Brand name: undecided (`BRAND_PRODUCT_NAME`).

| Part | Stack | Folder |
| --- | --- | --- |
| API, fraud engine, workers | Python 3.15, FastAPI, SQLAlchemy, PostgreSQL (RLS), Redis | `backend/` |
| Web console | Next.js 16, React 19, Tailwind 4 | `apps/web/` |
| Mobile analyst app (Android, iOS) | Flutter | `apps/mobile/` |

## Run it locally

```bash
docker compose up --build
```

- Web: http://localhost:3830, API: http://localhost:8300/api/docs
- Sign in as `Admin` / `password` (development seed only; you must change it at first sign-in).
- The seed creates "Demo Mobile Money Ltd" filled with synthetic activity (`SYN-` references)
  including account-takeover, mule-ring, structuring and SIM-swap scenarios. Generate more under
  **Sandbox**.

Tests:

```bash
docker compose run --rm -T backend pytest -q
```

Mobile app (iOS Simulator reaches the local API on localhost; Android emulator on 10.0.2.2):

```bash
cd apps/mobile && flutter run
```

## Docs

- [Product status and what's left](docs/PRD.md)
- [Detection and risk scoring](docs/detection.md)
- [Threat model](docs/threat-model.md)
- [API](docs/API.md)
- [Security](docs/security.md), [Deployment](docs/deployment.md), [Operations](docs/operations.md)

Fonts: Poppins (text) and Montserrat (headings) only, across web, mobile and PDFs.
