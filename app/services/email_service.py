import logging

from sendgrid import SendGridAPIClient
from sendgrid.helpers.mail import Mail

from app.config import get_settings
from app.models.execution_log import ExecutionLog
from app.models.task import Task

logger = logging.getLogger(__name__)


class EmailService:
    def __init__(self) -> None:
        self._settings = get_settings()

    def _send(self, subject: str, html: str) -> None:
        if not self._settings.sendgrid_api_key:
            logger.warning("SENDGRID_API_KEY not set; skipping email '%s'", subject)
            return
        message = Mail(
            from_email=self._settings.email_from,
            to_emails=self._settings.email_to,
            subject=subject,
            html_content=html,
        )
        try:
            client = SendGridAPIClient(self._settings.sendgrid_api_key)
            resp = client.send(message)
            logger.info("Email '%s' sent (status=%s)", subject, resp.status_code)
        except Exception as exc:
            logger.exception("Failed to send email '%s': %s", subject, exc)

    def send_execution_result(self, task: Task, log: ExecutionLog) -> None:
        ok = log.status == "success"
        emoji = "OK" if ok else "ERROR"
        subject = f"[Task Scheduler] {emoji} - {task.name}"

        duration = f"{(log.duration_ms or 0) / 1000:.2f}s"
        affected_line = ""
        if log.affected_field is not None:
            affected_line = (
                f"<li><strong>{log.affected_field}:</strong> "
                f"{log.affected_count if log.affected_count is not None else 'n/a'}</li>"
            )
        error_block = ""
        if log.error_message:
            error_block = f"<p><strong>Error:</strong></p><pre>{log.error_message}</pre>"

        body = (log.response_body or {})
        body_pre = ""
        if body:
            import json
            body_pre = (
                "<p><strong>Response:</strong></p>"
                f"<pre>{json.dumps(body, indent=2, ensure_ascii=False)}</pre>"
            )

        html = f"""
        <h2>Task: {task.name}</h2>
        <ul>
          <li><strong>Status:</strong> {log.status}</li>
          <li><strong>HTTP:</strong> {log.http_status}</li>
          <li><strong>Endpoint:</strong> {task.method} {task.endpoint}</li>
          <li><strong>Started:</strong> {log.started_at}</li>
          <li><strong>Finished:</strong> {log.finished_at}</li>
          <li><strong>Duration:</strong> {duration}</li>
          {affected_line}
          <li><strong>Trigger:</strong> {log.trigger}</li>
        </ul>
        {error_block}
        {body_pre}
        """
        self._send(subject, html)


email_service = EmailService()
