"""Operational commands.

python -m app.cli seed          administrator (development seed; password change forced)
python -m app.cli seed --demo   also a demo institution filled with synthetic (SYN-) activity
"""

import argparse
import sys
from datetime import UTC, datetime, timedelta

from sqlalchemy import func, or_, select

from app.core.config import settings
from app.core.db import SessionLocal, system_context
from app.fraud import engine, synthetic
from app.models import Department, Membership, Organisation, Subscription, Transaction, User
from app.security.passwords import hash_password, password_policy_errors
from app.security.rbac import Role
from app.services import audit

DEMO_ORG_NAME = "Demo Mobile Money Ltd"


def seed(demo: bool) -> None:
    password = settings.seed_admin_password
    db = SessionLocal()
    db.info["rls"] = {}
    with system_context(db):
        if not password:
            print("SEED_ADMIN_PASSWORD is not set; skipping administrator seed.")
            db.commit()
            db.close()
            return
        if not settings.is_development and password_policy_errors(password):
            sys.exit("Refusing to seed: SEED_ADMIN_PASSWORD is too weak for this environment.")
        admin = db.scalar(
            select(User).where(
                or_(
                    func.lower(User.username) == settings.seed_admin_username.lower(),
                    User.email == settings.seed_admin_email.lower(),
                )
            )
        )
        if admin is None:
            admin = User(
                email=settings.seed_admin_email.lower(),
                username=settings.seed_admin_username,
                full_name="Platform Administrator",
                password_hash=hash_password(password),
                is_platform_admin=True,
                must_change_password=True,
                password_changed_at=datetime.now(UTC),
                email_verified_at=datetime.now(UTC),
            )
            db.add(admin)
            db.flush()
            audit.record(
                db,
                "user.seeded",
                actor=admin,
                resource_type="user",
                resource_id=admin.id,
                actor_label="system",
            )
            print(f"Created administrator '{admin.username}' (password change required).")
        else:
            print(f"Administrator '{admin.username}' already exists; left unchanged.")

        if demo:
            org = db.scalar(
                select(Organisation)
                .join(Membership, Membership.organisation_id == Organisation.id)
                .where(Organisation.name == DEMO_ORG_NAME, Membership.user_id == admin.id)
            )
            if org is None:
                org = Organisation(
                    name=DEMO_ORG_NAME,
                    institution_type="mobile_money",
                    industry="financial_services",
                    size="201-1000",
                    phone="+233 30 000 0000",
                    address="Accra, Ghana",
                    created_by=admin.id,
                )
                db.add(org)
                db.flush()
                db.add(Membership(organisation_id=org.id, user_id=admin.id, role=Role.OWNER))
                db.add(
                    Subscription(
                        organisation_id=org.id,
                        plan_code="growth",
                        status="trialing",
                        current_period_end=datetime.now(UTC) + timedelta(days=30),
                    )
                )
                for name in ("Fraud operations", "Compliance", "Risk"):
                    db.add(Department(organisation_id=org.id, name=name))
                audit.record(
                    db,
                    "organisation.created",
                    actor=admin,
                    organisation_id=org.id,
                    resource_type="organisation",
                    resource_id=org.id,
                    details={"name": org.name, "seeded": True},
                )
                print(f"Created demo institution '{DEMO_ORG_NAME}'.")
            engine.get_policy(db, org.id)
            db.flush()
            if settings.allow_synthetic_data and not db.scalar(
                select(func.count()).where(Transaction.organisation_id == org.id)
            ):
                counts = synthetic.generate(db, org)
                print(f"Generated synthetic activity: {counts}.")
        db.commit()
    db.close()


def main() -> None:
    parser = argparse.ArgumentParser(prog="app.cli")
    sub = parser.add_subparsers(dest="command", required=True)
    seed_cmd = sub.add_parser("seed")
    seed_cmd.add_argument("--demo", action="store_true")
    args = parser.parse_args()
    if args.command == "seed":
        seed(args.demo)


if __name__ == "__main__":
    main()
