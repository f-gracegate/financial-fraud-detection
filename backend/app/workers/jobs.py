"""Background worker: webhooks, push, retention, erasures and billing.

    python -m app.workers.jobs

Assessments run inline in the API request (they must answer in milliseconds); this worker only
does the deferred, retryable work. Several workers can run side by side.
"""

import logging
import signal
import threading
import time

from app.billing.service import sweep_subscriptions
from app.core.db import SessionLocal
from app.core.observability import configure_logging, worker_heartbeat
from app.privacy.service import prune_activity, purge_expired, run_due_erasures
from app.services.push import dispatch_pending
from app.services.webhooks import deliver_due

log = logging.getLogger("app.workers.jobs")
FAST_SECONDS = 5
SLOW_SECONDS = 300

FAST = (("webhooks", deliver_due), ("push", dispatch_pending))
SLOW = (
    ("retention", purge_expired),
    ("activity retention", prune_activity),
    ("erasures", run_due_erasures),
    ("billing", sweep_subscriptions),
)


def run(jobs) -> None:
    for name, job in jobs:
        db = SessionLocal()
        db.info["rls"] = {"bypass": True}
        try:
            count = job(db)
            db.commit()
            if count:
                log.info("%s: %d", name, count)
        except Exception:  # noqa: BLE001
            log.exception("job %s failed", name)
            db.rollback()
        finally:
            db.close()


def main() -> None:
    configure_logging()
    logging.getLogger("httpx").setLevel(logging.WARNING)
    stop = threading.Event()
    for sig in (signal.SIGINT, signal.SIGTERM):
        signal.signal(sig, lambda *_: stop.set())
    log.info("job worker started")
    last_slow = 0.0
    while not stop.is_set():
        worker_heartbeat()
        run(FAST)
        if time.monotonic() - last_slow > SLOW_SECONDS:
            run(SLOW)
            last_slow = time.monotonic()
        stop.wait(FAST_SECONDS)
    log.info("job worker stopped")


if __name__ == "__main__":
    main()
