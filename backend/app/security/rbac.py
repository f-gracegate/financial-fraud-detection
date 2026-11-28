"""Role-based access control, enforced by the API for every request.

Segregation of duties is built in: the person who drafts a production rule change cannot
approve it, auditors are read-only, and integration engineers manage connections but cannot
read investigations.
"""

from enum import StrEnum


class Role(StrEnum):
    OWNER = "owner"
    ADMIN = "admin"
    FRAUD_MANAGER = "fraud_manager"
    FRAUD_ANALYST = "fraud_analyst"
    SENIOR_INVESTIGATOR = "senior_investigator"
    COMPLIANCE_OFFICER = "compliance_officer"
    RISK_MANAGER = "risk_manager"
    AUDITOR = "auditor"
    INTEGRATION_ENGINEER = "integration_engineer"
    EXECUTIVE = "executive"


ROLE_LABELS = {
    Role.OWNER: "Institution Owner",
    Role.ADMIN: "Institution Administrator",
    Role.FRAUD_MANAGER: "Fraud Operations Manager",
    Role.FRAUD_ANALYST: "Fraud Analyst",
    Role.SENIOR_INVESTIGATOR: "Senior Investigator",
    Role.COMPLIANCE_OFFICER: "Compliance Officer",
    Role.RISK_MANAGER: "Risk Manager",
    Role.AUDITOR: "Auditor",
    Role.INTEGRATION_ENGINEER: "Integration Engineer",
    Role.EXECUTIVE: "Executive Viewer",
}


class Perm(StrEnum):
    ORG_READ = "org:read"
    ORG_UPDATE = "org:update"
    MEMBERS_READ = "members:read"
    MEMBERS_MANAGE = "members:manage"
    DEPARTMENTS_MANAGE = "departments:manage"
    AUDIT_READ = "audit:read"
    BILLING_READ = "billing:read"
    BILLING_MANAGE = "billing:manage"
    # Transactions, accounts, beneficiaries and networks (masked references).
    ACTIVITY_READ = "activity:read"
    ALERTS_READ = "alerts:read"
    ALERTS_MANAGE = "alerts:manage"
    CASES_READ = "cases:read"
    CASES_MANAGE = "cases:manage"
    CASES_APPROVE = "cases:approve"
    RULES_READ = "rules:read"
    RULES_EDIT = "rules:edit"
    RULES_APPROVE = "rules:approve"
    POLICY_MANAGE = "policy:manage"
    WATCHLIST_MANAGE = "watchlist:manage"
    ANALYTICS_READ = "analytics:read"
    INTEGRATIONS_MANAGE = "integrations:manage"
    INTEGRATIONS_READ = "integrations:read"
    # Generate synthetic demo data (development and pilot sandboxes).
    SANDBOX_MANAGE = "sandbox:manage"


_ALL = frozenset(Perm)
_INVESTIGATE = {
    Perm.ORG_READ,
    Perm.MEMBERS_READ,
    Perm.ACTIVITY_READ,
    Perm.ALERTS_READ,
    Perm.ALERTS_MANAGE,
    Perm.CASES_READ,
    Perm.CASES_MANAGE,
    Perm.RULES_READ,
    Perm.ANALYTICS_READ,
}

ROLE_PERMISSIONS: dict[Role, frozenset[Perm]] = {
    Role.OWNER: _ALL,
    Role.ADMIN: _ALL - {Perm.BILLING_MANAGE, Perm.CASES_APPROVE, Perm.RULES_APPROVE},
    Role.FRAUD_MANAGER: frozenset(
        _INVESTIGATE
        | {
            Perm.CASES_APPROVE,
            Perm.RULES_EDIT,
            Perm.RULES_APPROVE,
            Perm.WATCHLIST_MANAGE,
            Perm.AUDIT_READ,
            Perm.INTEGRATIONS_READ,
        }
    ),
    Role.FRAUD_ANALYST: frozenset(_INVESTIGATE),
    Role.SENIOR_INVESTIGATOR: frozenset(_INVESTIGATE | {Perm.CASES_APPROVE, Perm.WATCHLIST_MANAGE}),
    Role.COMPLIANCE_OFFICER: frozenset(
        {
            Perm.ORG_READ,
            Perm.MEMBERS_READ,
            Perm.ACTIVITY_READ,
            Perm.ALERTS_READ,
            Perm.CASES_READ,
            Perm.RULES_READ,
            Perm.ANALYTICS_READ,
            Perm.AUDIT_READ,
        }
    ),
    Role.RISK_MANAGER: frozenset(
        {
            Perm.ORG_READ,
            Perm.MEMBERS_READ,
            Perm.ACTIVITY_READ,
            Perm.ALERTS_READ,
            Perm.CASES_READ,
            Perm.RULES_READ,
            Perm.RULES_EDIT,
            Perm.RULES_APPROVE,
            Perm.POLICY_MANAGE,
            Perm.ANALYTICS_READ,
        }
    ),
    Role.AUDITOR: frozenset(
        {
            Perm.ORG_READ,
            Perm.MEMBERS_READ,
            Perm.ALERTS_READ,
            Perm.CASES_READ,
            Perm.RULES_READ,
            Perm.ANALYTICS_READ,
            Perm.AUDIT_READ,
            Perm.INTEGRATIONS_READ,
        }
    ),
    Role.INTEGRATION_ENGINEER: frozenset(
        {Perm.ORG_READ, Perm.INTEGRATIONS_READ, Perm.INTEGRATIONS_MANAGE, Perm.SANDBOX_MANAGE}
    ),
    Role.EXECUTIVE: frozenset({Perm.ORG_READ, Perm.ANALYTICS_READ}),
}

# What an institution integration key may do: send data and receive assessments.
API_KEY_PERMISSIONS = frozenset({Perm.ORG_READ, Perm.ACTIVITY_READ})


def permissions_for(role: str) -> frozenset[Perm]:
    try:
        return ROLE_PERMISSIONS[Role(role)]
    except ValueError:
        return frozenset()


def can_assign_role(actor_role: str, target_role: str) -> bool:
    """Only owners can grant or remove the owner role. Admins manage every other role."""
    if actor_role == Role.OWNER:
        return True
    if actor_role == Role.ADMIN:
        return target_role != Role.OWNER
    return False
