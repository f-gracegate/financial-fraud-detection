"""Row-Level Security: a second, database-enforced boundary around institution data.

The API already scopes every query. These policies make sure a missed filter can never return
another institution's transactions, alerts or cases to the application role.

Revision ID: 0002
Revises: 0001
"""

import os
from collections.abc import Sequence

from alembic import op

revision: str = "0002"
down_revision: str | None = "0001"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

APP_ROLE = os.environ.get("APP_DB_USER", "ffd_app")

ORG = "current_setting('app.current_org', true)"
USER = "current_setting('app.current_user', true)"
BYPASS = "current_setting('app.rls_bypass', true) = 'on'"

# Tables that belong to exactly one institution.
TENANT_TABLES = (
    "departments",
    "invitations",
    "subscriptions",
    "payments",
    "api_usage",
    "webhook_endpoints",
    "webhook_deliveries",
    "data_exports",
    "accounts",
    "beneficiaries",
    "devices",
    "transactions",
    "account_events",
    "risk_assessments",
    "fraud_alerts",
    "fraud_cases",
    "case_events",
    "case_evidence",
    "detection_rules",
    "risk_policies",
    "watchlist_entries",
    "ingestion_errors",
)

ALL = (
    *TENANT_TABLES,
    "api_keys",
    "memberships",
    "organisations",
    "audit_logs",
    "notifications",
    "user_consents",
    "push_devices",
)

# Append-only trails for the application role.
APPEND_ONLY = ("audit_logs", "case_events")


def _enable(table: str) -> None:
    op.execute(f"ALTER TABLE {table} ENABLE ROW LEVEL SECURITY")
    op.execute(f"ALTER TABLE {table} FORCE ROW LEVEL SECURITY")


def upgrade() -> None:
    for table in TENANT_TABLES:
        _enable(table)
        op.execute(
            f"CREATE POLICY tenant_isolation ON {table} "
            f"USING (organisation_id::text = {ORG} OR {BYPASS})"
        )

    _enable("api_keys")
    op.execute(
        "CREATE POLICY tenant_isolation ON api_keys USING ("
        f"(organisation_id IS NOT NULL AND organisation_id::text = {ORG}) "
        f"OR (organisation_id IS NULL AND user_id::text = {USER}) OR {BYPASS})"
    )

    _enable("memberships")
    op.execute(
        "CREATE POLICY tenant_isolation ON memberships "
        f"USING (organisation_id::text = {ORG} OR user_id::text = {USER} OR {BYPASS}) "
        f"WITH CHECK (organisation_id::text = {ORG} OR {BYPASS})"
    )

    _enable("organisations")
    op.execute(
        "CREATE POLICY tenant_isolation ON organisations "
        f"USING (id::text = {ORG} OR {BYPASS} OR EXISTS ("
        "  SELECT 1 FROM memberships m WHERE m.organisation_id = organisations.id"
        f"  AND m.user_id::text = {USER} AND m.status = 'active')) "
        f"WITH CHECK (id::text = {ORG} OR {BYPASS})"
    )

    _enable("audit_logs")
    op.execute(
        "CREATE POLICY tenant_isolation ON audit_logs "
        f"USING (organisation_id::text = {ORG} OR {BYPASS} "
        f"OR (organisation_id IS NULL AND actor_id::text = {USER}))"
    )

    # People read only their own notifications; colleagues in the same institution may create
    # them (an alert or an escalation notifies the right analysts).
    _enable("notifications")
    op.execute(
        f"CREATE POLICY tenant_isolation ON notifications USING (user_id::text = {USER} OR {BYPASS}) "
        f"WITH CHECK (user_id::text = {USER} OR organisation_id::text = {ORG} OR {BYPASS})"
    )

    for table in ("user_consents", "push_devices"):
        _enable(table)
        op.execute(
            f"CREATE POLICY tenant_isolation ON {table} USING (user_id::text = {USER} OR {BYPASS})"
        )

    for table in APPEND_ONLY:
        op.execute(f"REVOKE UPDATE, DELETE, TRUNCATE ON {table} FROM {APP_ROLE}")
    # Payment records are kept for accounting: the application can never delete them.
    op.execute(f"REVOKE DELETE, TRUNCATE ON payments FROM {APP_ROLE}")


def downgrade() -> None:
    op.execute(f"GRANT UPDATE, DELETE ON {', '.join(APPEND_ONLY)}, payments TO {APP_ROLE}")
    for table in ALL:
        op.execute(f"DROP POLICY IF EXISTS tenant_isolation ON {table}")
        op.execute(f"ALTER TABLE {table} NO FORCE ROW LEVEL SECURITY")
        op.execute(f"ALTER TABLE {table} DISABLE ROW LEVEL SECURITY")
