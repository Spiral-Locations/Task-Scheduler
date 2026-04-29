import logging
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import Depends, FastAPI
from fastapi.responses import FileResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles

from app.api import logs, runs, schedules, tasks
from app.api.deps import require_admin
from app.config import get_settings
from app.database import init_db
from app.seed import run_seed
from app.services.scheduler import scheduler_service

settings = get_settings()

logging.basicConfig(
    level=getattr(logging, settings.log_level.upper(), logging.INFO),
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
)
logger = logging.getLogger(__name__)


@asynccontextmanager
async def lifespan(app: FastAPI):
    init_db()
    run_seed()
    scheduler_service.start()
    logger.info("Application started")
    try:
        yield
    finally:
        scheduler_service.shutdown()
        logger.info("Application stopped")


app = FastAPI(title="PhotoAPI Task Scheduler", version="1.0.0", lifespan=lifespan)

app.include_router(tasks.router)
app.include_router(schedules.router)
app.include_router(logs.router)
app.include_router(runs.router)


@app.get("/health", tags=["meta"])
def health():
    return {"status": "ok"}


# Admin static files
STATIC_DIR = Path(__file__).parent / "static" / "admin"
app.mount("/static", StaticFiles(directory=STATIC_DIR), name="static")


@app.get("/", include_in_schema=False)
def root():
    return RedirectResponse(url="/admin")


@app.get("/admin", include_in_schema=False)
def admin_index(_: str = Depends(require_admin)):
    return FileResponse(STATIC_DIR / "index.html")
