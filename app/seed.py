"""Seed predefined tasks and schedules. Idempotent: re-running won't create duplicates."""
import logging

from sqlalchemy.orm import Session

from app.database import SessionLocal, init_db
from app.models.schedule import Schedule
from app.models.task import Task

logger = logging.getLogger(__name__)


PREDEFINED = [
    {
        "task": {
            "name": "etiquetar_ia",
            "description": "Auto-tag images using AI",
            "method": "POST",
            "endpoint": "/api/v1/photos/etiquetarIA",
            "request_body": None,
            "requires_auth": True,
            "affected_field": "pendiente",
            "is_async": False,
        },
        "schedule": {
            "trigger_type": "interval",
            "interval_seconds": 30 * 60,
        },
    },
    {
        "task": {
            "name": "sync_tag_embeddings",
            "description": "Sync tag embeddings",
            "method": "POST",
            "endpoint": "/api/v1/search/tags/sync-embeddings",
            "request_body": None,
            "requires_auth": True,
            "affected_field": "tags_synced",
            "is_async": False,
        },
        "schedule": {
            "trigger_type": "interval",
            "interval_seconds": 2 * 60 * 60,
        },
    },
    {
        "task": {
            "name": "regenerate_clip",
            "description": "Regenerate CLIP embeddings (async + polling)",
            "method": "POST",
            "endpoint": "/api/v1/search/embeddings/regenerate",
            "request_body": {
                "worker_id": 0,
                "total_workers": 1,
                "batch_size": 50,
                "skip_existing": True,
                "max_images": 0,
            },
            "requires_auth": True,
            "affected_field": "async->poll",
            "is_async": True,
            "poll_endpoint_template": "/api/v1/search/embeddings/job/{job_id}",
            "poll_interval_seconds": 15,
            "poll_timeout_seconds": 3 * 60 * 60,
        },
        "schedule": {
            "trigger_type": "interval",
            "interval_seconds": 3 * 60 * 60,
        },
    },
    {
        "task": {
            "name": "embeddings_status",
            "description": "Read embeddings coverage status",
            "method": "GET",
            "endpoint": "/api/v1/search/embeddings/status",
            "request_body": None,
            "requires_auth": True,
            "affected_field": "coverage_percent",
            "is_async": False,
        },
        "schedule": {
            "trigger_type": "interval",
            "interval_seconds": 60 * 60,
        },
    },
    {
        "task": {
            "name": "clear_embedding_jobs",
            "description": "Clear stale embedding jobs",
            "method": "DELETE",
            "endpoint": "/api/v1/search/embeddings/jobs",
            "request_body": None,
            "requires_auth": True,
            "affected_field": "cleared",
            "is_async": False,
        },
        "schedule": {
            # Daily at 03:00
            "trigger_type": "cron",
            "cron_expression": "0 3 * * *",
        },
    },
    {
        "task": {
            "name": "clear_semantic_cache",
            "description": "Clear semantic search cache (no auth)",
            "method": "DELETE",
            "endpoint": "/api/v1/search/semantic/cache",
            "request_body": None,
            "requires_auth": False,
            "affected_field": "cleared",
            "is_async": False,
        },
        "schedule": {
            # Weekly Sunday at 04:00
            "trigger_type": "cron",
            "cron_expression": "0 4 * * 0",
        },
    },
]


def _upsert_task(db: Session, data: dict) -> Task:
    task = db.query(Task).filter(Task.name == data["name"]).one_or_none()
    if task:
        return task
    task = Task(**data)
    db.add(task)
    db.commit()
    db.refresh(task)
    logger.info("Seeded task: %s", task.name)
    return task


def _upsert_schedule(db: Session, task: Task, data: dict) -> Schedule:
    existing = db.query(Schedule).filter(Schedule.task_id == task.id).first()
    if existing:
        return existing
    s = Schedule(task_id=task.id, **data)
    db.add(s)
    db.commit()
    db.refresh(s)
    logger.info("Seeded schedule for %s: %s", task.name, data)
    return s


def run_seed() -> None:
    init_db()
    db = SessionLocal()
    try:
        for entry in PREDEFINED:
            task = _upsert_task(db, entry["task"])
            _upsert_schedule(db, task, entry["schedule"])
    finally:
        db.close()


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO)
    run_seed()
