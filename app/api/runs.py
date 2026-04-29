from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException

from app.api.deps import require_admin
from app.database import get_db
from app.models.task import Task
from app.services.executor import executor
from sqlalchemy.orm import Session

router = APIRouter(prefix="/api", tags=["runs"], dependencies=[Depends(require_admin)])


@router.post("/tasks/{task_id}/run", status_code=202)
def run_task_now(task_id: int, background: BackgroundTasks, db: Session = Depends(get_db)):
    task = db.get(Task, task_id)
    if not task:
        raise HTTPException(404, "Task not found")
    background.add_task(executor.run_task, task_id, "manual")
    return {"queued": True, "task_id": task_id, "name": task.name}
