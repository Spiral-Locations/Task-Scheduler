from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy.orm import Session

from app.api.deps import require_admin
from app.database import get_db
from app.models.schedule import Schedule
from app.models.task import Task
from app.schemas.schedule import ScheduleCreate, ScheduleOut, ScheduleUpdate
from app.services.scheduler import scheduler_service

router = APIRouter(prefix="/api/schedules", tags=["schedules"], dependencies=[Depends(require_admin)])


def _attach_next_run(s: Schedule) -> Schedule:
    nxt = scheduler_service.next_run_at(s.id)
    if nxt is not None:
        s.next_run_at = nxt
    return s


@router.get("", response_model=list[ScheduleOut])
def list_schedules(db: Session = Depends(get_db)):
    schedules = db.query(Schedule).order_by(Schedule.id).all()
    return [_attach_next_run(s) for s in schedules]


@router.post("", response_model=ScheduleOut, status_code=status.HTTP_201_CREATED)
def create_schedule(payload: ScheduleCreate, db: Session = Depends(get_db)):
    if not db.get(Task, payload.task_id):
        raise HTTPException(404, "Task not found")
    s = Schedule(**payload.model_dump())
    db.add(s)
    db.commit()
    db.refresh(s)
    scheduler_service.upsert(s.id)
    return _attach_next_run(s)


@router.get("/{schedule_id}", response_model=ScheduleOut)
def get_schedule(schedule_id: int, db: Session = Depends(get_db)):
    s = db.get(Schedule, schedule_id)
    if not s:
        raise HTTPException(404, "Schedule not found")
    return _attach_next_run(s)


@router.patch("/{schedule_id}", response_model=ScheduleOut)
def update_schedule(schedule_id: int, payload: ScheduleUpdate, db: Session = Depends(get_db)):
    s = db.get(Schedule, schedule_id)
    if not s:
        raise HTTPException(404, "Schedule not found")
    for k, v in payload.model_dump(exclude_unset=True).items():
        setattr(s, k, v)
    db.commit()
    db.refresh(s)
    scheduler_service.upsert(s.id)
    return _attach_next_run(s)


@router.delete("/{schedule_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_schedule(schedule_id: int, db: Session = Depends(get_db)):
    s = db.get(Schedule, schedule_id)
    if not s:
        raise HTTPException(404, "Schedule not found")
    db.delete(s)
    db.commit()
    scheduler_service.remove(schedule_id)
    return None
