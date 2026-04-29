from fastapi import APIRouter, Depends, Query
from sqlalchemy.orm import Session

from app.api.deps import require_admin
from app.database import get_db
from app.models.execution_log import ExecutionLog
from app.schemas.execution_log import ExecutionLogOut

router = APIRouter(prefix="/api/logs", tags=["logs"], dependencies=[Depends(require_admin)])


@router.get("", response_model=list[ExecutionLogOut])
def list_logs(
    task_id: int | None = None,
    status: str | None = None,
    limit: int = Query(100, ge=1, le=500),
    offset: int = Query(0, ge=0),
    db: Session = Depends(get_db),
):
    q = db.query(ExecutionLog)
    if task_id is not None:
        q = q.filter(ExecutionLog.task_id == task_id)
    if status:
        q = q.filter(ExecutionLog.status == status)
    return q.order_by(ExecutionLog.id.desc()).offset(offset).limit(limit).all()
