from datetime import datetime
from typing import Any
from pydantic import BaseModel, ConfigDict


class ScheduleBase(BaseModel):
    task_id: int
    trigger_type: str = "interval"  # 'interval' | 'cron'
    interval_seconds: int | None = None
    cron_expression: str | None = None
    extra: dict[str, Any] | None = None
    enabled: bool = True


class ScheduleCreate(ScheduleBase):
    pass


class ScheduleUpdate(BaseModel):
    trigger_type: str | None = None
    interval_seconds: int | None = None
    cron_expression: str | None = None
    extra: dict[str, Any] | None = None
    enabled: bool | None = None


class ScheduleOut(ScheduleBase):
    id: int
    last_run_at: datetime | None = None
    next_run_at: datetime | None = None
    created_at: datetime
    updated_at: datetime

    model_config = ConfigDict(from_attributes=True)
