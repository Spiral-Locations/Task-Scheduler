from datetime import datetime
from sqlalchemy import String, Integer, ForeignKey, DateTime, JSON, Text, Float, func
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.database import Base


class ExecutionLog(Base):
    __tablename__ = "execution_logs"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    task_id: Mapped[int] = mapped_column(ForeignKey("tasks.id", ondelete="CASCADE"), index=True)

    started_at: Mapped[datetime] = mapped_column(DateTime, server_default=func.now())
    finished_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    duration_ms: Mapped[float | None] = mapped_column(Float, nullable=True)

    # 'success', 'error', 'timeout', 'running'
    status: Mapped[str] = mapped_column(String(20), default="running", index=True)
    http_status: Mapped[int | None] = mapped_column(Integer, nullable=True)

    # The response payload (or polled job final result)
    response_body: Mapped[dict | None] = mapped_column(JSON, nullable=True)

    # Numeric value extracted from response (e.g. tags_synced, cleared)
    affected_count: Mapped[int | None] = mapped_column(Integer, nullable=True)
    affected_field: Mapped[str | None] = mapped_column(String(120), nullable=True)

    error_message: Mapped[str | None] = mapped_column(Text, nullable=True)

    # Trigger origin: 'scheduled' | 'manual'
    trigger: Mapped[str] = mapped_column(String(20), default="scheduled")

    task = relationship("Task", back_populates="logs")
