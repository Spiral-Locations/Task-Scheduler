import logging
import time
from datetime import datetime, timezone
from typing import Any

import httpx
from sqlalchemy.orm import Session

from app.config import get_settings
from app.database import SessionLocal
from app.models.execution_log import ExecutionLog
from app.models.task import Task
from app.services.auth_manager import auth_manager
from app.services.email_service import email_service

logger = logging.getLogger(__name__)


class Executor:
    """Executes a task: makes the HTTP call, polls if async, persists log,
    and triggers email notifications."""

    def __init__(self) -> None:
        self._settings = get_settings()

    # -------- public API --------

    def run_task(self, task_id: int, trigger: str = "scheduled") -> int:
        """Run a task by id. Returns the execution_log id."""
        db: Session = SessionLocal()
        try:
            task = db.get(Task, task_id)
            if task is None:
                raise ValueError(f"Task {task_id} not found")
            if not task.enabled and trigger == "scheduled":
                logger.info("Task %s disabled, skipping", task.name)
                return 0

            log = ExecutionLog(
                task_id=task.id,
                started_at=datetime.now(timezone.utc),
                status="running",
                trigger=trigger,
                affected_field=task.affected_field,
            )
            db.add(log)
            db.commit()
            db.refresh(log)

            t0 = time.perf_counter()
            try:
                http_status, payload = self._call(db, task)
                log.http_status = http_status

                if task.is_async and isinstance(payload, dict) and payload.get("job_id"):
                    payload = self._poll_job(db, task, payload["job_id"])

                log.response_body = payload if isinstance(payload, dict) else {"raw": payload}
                log.affected_count = self._extract_affected(task, log.response_body)
                log.status = "success"
            except httpx.TimeoutException as exc:
                log.status = "timeout"
                log.error_message = str(exc)
                logger.warning("Task %s timed out: %s", task.name, exc)
            except Exception as exc:
                log.status = "error"
                log.error_message = f"{type(exc).__name__}: {exc}"
                logger.exception("Task %s failed", task.name)
            finally:
                log.finished_at = datetime.now(timezone.utc)
                log.duration_ms = (time.perf_counter() - t0) * 1000.0
                db.commit()
                db.refresh(log)

            if task.notify_email:
                try:
                    email_service.send_execution_result(task, log)
                except Exception:
                    logger.exception("Email notification failed for task %s", task.name)

            return log.id
        finally:
            db.close()

    # -------- internals --------

    def _headers(self, db: Session, task: Task) -> dict[str, str]:
        headers = {"Accept": "application/json", "Content-Type": "application/json"}
        if task.requires_auth:
            token = auth_manager.get_token(db)
            headers["Authorization"] = f"Bearer {token}"
        return headers

    def _call(self, db: Session, task: Task) -> tuple[int, Any]:
        url = self._build_url(task.endpoint)
        method = task.method.upper()

        with httpx.Client(timeout=120.0) as client:
            resp = self._request(client, method, url, task.request_body, self._headers(db, task))

            # Auto-retry on 401 with a forced refresh
            if resp.status_code == 401 and task.requires_auth:
                logger.info("401 on %s, forcing token refresh", task.name)
                auth_manager.get_token(db, force_refresh=True)
                resp = self._request(client, method, url, task.request_body, self._headers(db, task))

            resp.raise_for_status()
            try:
                return resp.status_code, resp.json()
            except ValueError:
                return resp.status_code, {"raw": resp.text}

    @staticmethod
    def _request(
        client: httpx.Client,
        method: str,
        url: str,
        body: dict | None,
        headers: dict[str, str],
    ) -> httpx.Response:
        if method in ("POST", "PUT", "PATCH"):
            return client.request(method, url, json=body or None, headers=headers)
        return client.request(method, url, headers=headers)

    def _poll_job(self, db: Session, task: Task, job_id: str) -> dict:
        if not task.poll_endpoint_template:
            return {"job_id": job_id, "status": "started", "polling_disabled": True}

        path = task.poll_endpoint_template.replace("{job_id}", str(job_id))
        url = self._build_url(path)
        deadline = time.time() + task.poll_timeout_seconds
        last: dict = {}

        with httpx.Client(timeout=60.0) as client:
            while time.time() < deadline:
                resp = client.get(url, headers=self._headers(db, task))
                if resp.status_code == 401:
                    auth_manager.get_token(db, force_refresh=True)
                    resp = client.get(url, headers=self._headers(db, task))
                resp.raise_for_status()
                last = resp.json() if resp.headers.get("content-type", "").startswith("application/json") else {"raw": resp.text}
                status = (last.get("status") or "").lower()
                if status in ("completed", "success", "succeeded", "finished", "done"):
                    return last
                if status in ("failed", "error", "cancelled"):
                    raise RuntimeError(f"Polled job {job_id} ended with status={status}: {last}")
                time.sleep(task.poll_interval_seconds)

        raise TimeoutError(f"Polling for job {job_id} exceeded {task.poll_timeout_seconds}s; last={last}")

    def _build_url(self, path: str) -> str:
        if path.startswith("http"):
            return path
        base = self._settings.photoapi_base_url.rstrip("/")
        return f"{base}{path if path.startswith('/') else '/' + path}"

    @staticmethod
    def _extract_affected(task: Task, body: dict | None) -> int | None:
        if not body or not task.affected_field:
            return None
        # 'async->poll' is a placeholder marker, not a real field
        if task.affected_field == "async->poll":
            return None
        value = body.get(task.affected_field)
        if isinstance(value, bool):
            return int(value)
        if isinstance(value, (int, float)):
            return int(value)
        return None


executor = Executor()
