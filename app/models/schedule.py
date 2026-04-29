from datetime import datetime
from sqlalchemy import String, Integer, ForeignKey, Boolean, DateTime, func, JSON
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.database import Base


class Schedule(Base):
    __tablename__ = "schedules"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    task_id: Mapped[int] = mapped_column(ForeignKey("tasks.id", ondelete="CASCADE"), index=True)

    # 'interval' or 'cron'
    trigger_type: Mapped[str] = mapped_column(String(20), default="interval")

    # Interval (one of these is used when trigger_type == 'interval')
    interval_seconds: Mapped[int | None] = mapped_column(Integer, nullable=True)

    # Cron (used when trigger_type == 'cron')
    cron_expression: Mapped[str | None] = mapped_column(String(120), nullable=True)

    # Optional extras (e.g. start_date)
    extra: Mapped[dict | None] = mapped_column(JSON, nullable=True)

    enabled: Mapped[bool] = mapped_column(Boolean, default=True)
    last_run_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    next_run_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)

    created_at: Mapped[datetime] = mapped_column(DateTime, server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(DateTime, server_default=func.now(), onupdate=func.now())

    task = relationship("Task", back_populates="schedules")
