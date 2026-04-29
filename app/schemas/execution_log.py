from datetime import datetime
from typing import Any
from pydantic import BaseModel, ConfigDict


class ExecutionLogOut(BaseModel):
    id: int
    task_id: int
    started_at: datetime
    finished_at: datetime | None = None
    duration_ms: float | None = None
    status: str
    http_status: int | None = None
    response_body: dict[str, Any] | None = None
    affected_count: int | None = None
    affected_field: str | None = None
    error_message: str | None = None
    trigger: str

    model_config = ConfigDict(from_attributes=True)
