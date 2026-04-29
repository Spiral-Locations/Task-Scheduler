import logging
from datetime import datetime, timezone

from apscheduler.schedulers.background import BackgroundScheduler
from apscheduler.triggers.cron import CronTrigger
from apscheduler.triggers.interval import IntervalTrigger

from app.config import get_settings
from app.database import SessionLocal
from app.models.schedule import Schedule
from app.services.executor import executor

logger = logging.getLogger(__name__)


def _job_id(schedule_id: int) -> str:
    return f"schedule:{schedule_id}"


def _build_trigger(s: Schedule):
    if s.trigger_type == "cron":
        if not s.cron_expression:
            raise ValueError(f"Schedule {s.id}: cron_expression required")
        return CronTrigger.from_crontab(s.cron_expression)
    if s.trigger_type == "interval":
        if not s.interval_seconds or s.interval_seconds <= 0:
            raise ValueError(f"Schedule {s.id}: interval_seconds required")
        return IntervalTrigger(seconds=s.interval_seconds)
    raise ValueError(f"Schedule {s.id}: unknown trigger_type={s.trigger_type}")


def _execute_schedule(schedule_id: int) -> None:
    """APScheduler-invoked callback. Runs the task and updates last_run_at."""
    db = SessionLocal()
    try:
        s = db.get(Schedule, schedule_id)
        if s is None:
            logger.warning("Schedule %s vanished, skipping", schedule_id)
            return
        if not s.enabled:
            return
        task_id = s.task_id
        s.last_run_at = datetime.now(timezone.utc)
        db.commit()
    finally:
        db.close()

    try:
        executor.run_task(task_id, trigger="scheduled")
    except Exception:
        logger.exception("Executor crashed for schedule %s", schedule_id)


class SchedulerService:
    def __init__(self) -> None:
        self._settings = get_settings()
        self._scheduler = BackgroundScheduler(timezone=self._settings.timezone)

    @property
    def scheduler(self) -> BackgroundScheduler:
        return self._scheduler

    def start(self) -> None:
        if not self._scheduler.running:
            self._scheduler.start()
            logger.info("Scheduler started (tz=%s)", self._settings.timezone)
        self.reload_all()

    def shutdown(self) -> None:
        if self._scheduler.running:
            self._scheduler.shutdown(wait=False)
            logger.info("Scheduler stopped")

    def reload_all(self) -> None:
        for job in list(self._scheduler.get_jobs()):
            job.remove()
        db = SessionLocal()
        try:
            schedules = db.query(Schedule).all()
            for s in schedules:
                self._add_or_replace(s)
        finally:
            db.close()

    def upsert(self, schedule_id: int) -> None:
        db = SessionLocal()
        try:
            s = db.get(Schedule, schedule_id)
            if s is None:
                self.remove(schedule_id)
                return
            self._add_or_replace(s)
        finally:
            db.close()

    def remove(self, schedule_id: int) -> None:
        try:
            self._scheduler.remove_job(_job_id(schedule_id))
        except Exception:
            pass

    def _add_or_replace(self, s: Schedule) -> None:
        jid = _job_id(s.id)
        try:
            self._scheduler.remove_job(jid)
        except Exception:
            pass

        if not s.enabled or not s.task or not s.task.enabled:
            return

        try:
            trigger = _build_trigger(s)
        except ValueError as exc:
            logger.error("Skipping schedule %s: %s", s.id, exc)
            return

        self._scheduler.add_job(
            _execute_schedule,
            trigger=trigger,
            args=[s.id],
            id=jid,
            name=f"task:{s.task.name}",
            replace_existing=True,
            max_instances=1,
            coalesce=True,
            misfire_grace_time=300,
        )
        logger.info(
            "Scheduled %s (task=%s, trigger=%s)",
            jid, s.task.name, s.trigger_type,
        )

    def next_run_at(self, schedule_id: int):
        job = self._scheduler.get_job(_job_id(schedule_id))
        return job.next_run_time if job else None


scheduler_service = SchedulerService()
