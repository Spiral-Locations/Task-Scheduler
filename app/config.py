from functools import lru_cache
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    database_url: str = "postgresql://postgres:postgres@localhost:5432/task_scheduler"

    photoapi_base_url: str = "https://photoapi-production-79d7.up.railway.app"
    photoapi_service_user: str = ""
    photoapi_service_password: str = ""

    sendgrid_api_key: str = ""
    email_from: str = "scheduler@example.com"
    email_to: str = "admin@example.com"

    admin_user: str = "admin"
    admin_password: str = "admin"

    secret_key: str = "change-me"
    timezone: str = "UTC"
    log_level: str = "INFO"


@lru_cache
def get_settings() -> Settings:
    return Settings()
