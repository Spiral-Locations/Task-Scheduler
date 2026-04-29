from datetime import datetime
from typing import Any
from pydantic import BaseModel, ConfigDict, Field


class TaskBase(BaseModel):
    name: str
    description: str | None = None
    method: str = "POST"
    endpoint: str
    request_body: dict[str, Any] | None = None
    requires_auth: bool = True
    affected_field: str | None = None
    is_async: bool = False
    poll_endpoint_template: str | None = None
    poll_interval_seconds: int = 10
    poll_timeout_seconds: int = 1800
    enabled: bool = True
    notify_email: bool = True


class TaskCreate(TaskBase):
    pass


class TaskUpdate(BaseModel):
    name: str | None = None
    description: str | None = None
    method: str | None = None
    endpoint: str | None = None
    request_body: dict[str, Any] | None = None
    requires_auth: bool | None = None
    affected_field: str | None = None
    is_async: bool | None = None
    poll_endpoint_template: str | None = None
    poll_interval_seconds: int | None = None
    poll_timeout_seconds: int | None = None
    enabled: bool | None = None
    notify_email: bool | None = None


class TaskOut(TaskBase):
    id: int
    created_at: datetime
    updated_at: datetime

    model_config = ConfigDict(from_attributes=True)
