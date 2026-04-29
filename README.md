# PhotoAPI Task Scheduler

Programador de tareas para la API de **photoapi**. Ejecuta llamadas HTTP de forma periódica, registra logs de ejecución, y notifica resultados por email.

**Stack:** FastAPI · APScheduler · SQLAlchemy · PostgreSQL · SendGrid · Railway.

---

## Tareas predefinidas

| Tarea | Endpoint | Método | Frecuencia | Campo afectado |
|---|---|---|---|---|
| Etiquetar IA | `/api/v1/photos/etiquetarIA` | POST | 30 min | `pendiente` |
| Sync Tag Embeddings | `/api/v1/search/tags/sync-embeddings` | POST | 2 h | `tags_synced` |
| Regenerar CLIP | `/api/v1/search/embeddings/regenerate` | POST | 3 h | async (poll) |
| Status Embeddings | `/api/v1/search/embeddings/status` | GET | 1 h | `coverage_percent` |
| Limpiar Jobs | `/api/v1/search/embeddings/jobs` | DELETE | Diario 03:00 | `cleared` |
| Limpiar Cache | `/api/v1/search/semantic/cache` | DELETE | Domingo 04:00 | `cleared` (sin auth) |

Las tareas se cargan automáticamente al iniciar (idempotente). Editables desde la UI de admin.

---

## Estructura

```
app/
  main.py              # FastAPI + lifespan (init DB, seed, scheduler)
  config.py            # Settings (pydantic-settings)
  database.py          # Engine + session
  models/              # SQLAlchemy: Task, Schedule, ExecutionLog, AuthToken
  schemas/             # Pydantic schemas
  services/
    auth_manager.py    # Login + auto-refresh JWT (caché en DB)
    executor.py        # HTTP + polling + persistencia + email
    scheduler.py       # Wrapper APScheduler (interval / cron)
    email_service.py   # SendGrid
  api/
    tasks.py           # CRUD /api/tasks
    schedules.py       # CRUD /api/schedules
    logs.py            # GET /api/logs
    runs.py            # POST /api/tasks/{id}/run
    deps.py            # HTTP Basic auth
  static/admin/        # UI HTML/JS
  seed.py              # Tareas predefinidas
Dockerfile
railway.toml
requirements.txt
.env.example
```

---

## Variables de entorno

```bash
# PostgreSQL
DATABASE_URL=postgresql://user:pass@host:5432/db

# PhotoAPI
PHOTOAPI_BASE_URL=https://photoapi-production-79d7.up.railway.app
PHOTOAPI_SERVICE_USER=scheduler@example.com
PHOTOAPI_SERVICE_PASSWORD=xxxxx

# SendGrid
SENDGRID_API_KEY=SG.xxxxx
EMAIL_FROM=scheduler@tudominio.com
EMAIL_TO=admin@tudominio.com

# Admin (HTTP Basic)
ADMIN_USER=admin
ADMIN_PASSWORD=changeme

# App
SECRET_KEY=xxx
TIMEZONE=UTC
LOG_LEVEL=INFO
```

---

## Local

```bash
python -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
cp .env.example .env  # editar valores
uvicorn app.main:app --reload
```

- UI admin: http://localhost:8000/admin (HTTP Basic con `ADMIN_USER`/`ADMIN_PASSWORD`)
- Swagger: http://localhost:8000/docs
- Health: http://localhost:8000/health

Las tareas predefinidas se siembran al primer arranque. El scheduler arranca en `lifespan` y carga todos los `Schedule` habilitados.

---

## Deploy en Railway

1. Crear servicio PostgreSQL en el proyecto. Railway expone `DATABASE_URL`.
2. Conectar el repo. El `Dockerfile` se detecta vía `railway.toml`.
3. Definir las variables de entorno (`PHOTOAPI_*`, `SENDGRID_*`, `EMAIL_*`, `ADMIN_*`, `SECRET_KEY`).
4. Deploy.

Healthcheck en `/health`.

---

## API REST (admin)

Todos los endpoints requieren **HTTP Basic** con `ADMIN_USER`/`ADMIN_PASSWORD`.

- `GET    /api/tasks`
- `POST   /api/tasks`
- `GET    /api/tasks/{id}`
- `PATCH  /api/tasks/{id}`
- `DELETE /api/tasks/{id}`
- `POST   /api/tasks/{id}/run`  (ejecución manual, async)
- `GET    /api/schedules`
- `POST   /api/schedules`
- `PATCH  /api/schedules/{id}`
- `DELETE /api/schedules/{id}`
- `GET    /api/logs?task_id=&status=&limit=&offset=`

---

## Notas técnicas

- **JWT refresh**: `AuthManager` lee `exp` del JWT, refresca con margen de 120 s y comparte el token via tabla `auth_tokens`. Si una llamada devuelve 401, fuerza refresh y reintenta una vez.
- **Tareas async**: `is_async=true` + `poll_endpoint_template` (con `{job_id}`). El executor hace polling hasta `completed`/`success` o falla.
- **Reload de schedules en caliente**: cada CRUD sobre `Schedule`/`Task` llama a `scheduler_service.upsert/remove` para reflejar cambios sin reiniciar.
- **Idempotencia del seed**: las tareas predefinidas no se duplican; solo se insertan si faltan.
