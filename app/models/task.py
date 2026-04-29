from datetime import datetime
from sqlalchemy import String, Boolean, DateTime, Integer, JSON, Text, func
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.database import Base


class Task(Base):
    __tablename__ = "tasks"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    name: Mapped[str] = mapped_column(String(120), unique=True, index=True)
    description: Mapped[str | None] = mapped_column(Text, nullable=True)

    # HTTP target
    method: Mapped[str] = mapped_column(String(10), default="POST")
    endpoint: Mapped[str] = mapped_column(String(500))
    request_body: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    requires_auth: Mapped[bool] = mapped_column(Boolean, default=True)

    # Affected field name in the response (for emails / logs)
    affected_field: Mapped[str | None] = mapped_column(String(120), nullable=True)

    # Async / polling support
    is_async: Mapped[bool] = mapped_column(Boolean, default=False)
    poll_endpoint_template: Mapped[str | None] = mapped_column(String(500), nullable=True)
    poll_interval_seconds: Mapped[int] = mapped_column(Integer, default=10)
    poll_timeout_seconds: Mapped[int] = mapped_column(Integer, default=1800)

    enabled: Mapped[bool] = mapped_column(Boolean, default=True)
    notify_email: Mapped[bool] = mapped_column(Boolean, default=True)

    created_at: Mapped[datetime] = mapped_column(DateTime, server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(DateTime, server_default=func.now(), onupdate=func.now())

    schedules = relationship("Schedule", back_populates="task", cascade="all, delete-orphan")
    logs = relationship("ExecutionLog", back_populates="task", cascade="all, delete-orphan")
