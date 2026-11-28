"""Gauges for /api/metrics, read from the database."""

from datetime import UTC, datetime, timedelta

from sqlalchemy import func, select

from app.core.db import SessionLocal
from app.models import Alert, IngestionError, Notification, RiskAssessment, WebhookDelivery


def collect_gauges() -> dict[str, float]:
    db = SessionLocal()
    db.info["rls"] = {"bypass": True}
    hour = datetime.now(UTC) - timedelta(hours=1)
    try:
        latencies = db.scalars(
            select(RiskAssessment.latency_ms).where(RiskAssessment.created_at > hour)
        ).all()
        p95 = sorted(latencies)[int(len(latencies) * 0.95)] if latencies else 0
        return {
            "ffd_assessments_last_hour": float(len(latencies)),
            "ffd_assessment_latency_p95_ms": float(p95),
            "ffd_alerts_open": float(
                db.scalar(select(func.count()).where(Alert.status != "closed")) or 0
            ),
            "ffd_ingestion_errors_last_hour": float(
                db.scalar(select(func.count()).where(IngestionError.created_at > hour)) or 0
            ),
            "ffd_webhooks_pending": float(
                db.scalar(select(func.count()).where(WebhookDelivery.status == "pending")) or 0
            ),
            "ffd_push_backlog": float(
                db.scalar(select(func.count()).where(Notification.pushed_at.is_(None))) or 0
            ),
        }
    finally:
        db.close()
