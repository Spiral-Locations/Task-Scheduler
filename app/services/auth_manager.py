import logging
from datetime import datetime, timedelta, timezone
from threading import Lock

import httpx
from jose import jwt
from sqlalchemy.orm import Session

from app.config import get_settings
from app.models.auth_token import AuthToken

logger = logging.getLogger(__name__)


class AuthManager:
    """Handles login + auto-refresh of the JWT for the PhotoAPI service user.

    Tokens expire in ~60 minutes. We refresh when less than `_refresh_margin`
    seconds remain. The latest token is persisted in the DB so all workers
    can share it.
    """

    _refresh_margin_seconds = 120

    def __init__(self) -> None:
        self._settings = get_settings()
        self._lock = Lock()
        self._cached_token: str | None = None
        self._cached_expiry: datetime | None = None

    def _login(self) -> tuple[str, datetime]:
        url = f"{self._settings.photoapi_base_url}/api/v1/auth/login"
        payload = {
            "email": self._settings.photoapi_service_user,
            "password": self._settings.photoapi_service_password,
        }
        # Try JSON first, fall back to form-encoded (FastAPI OAuth2 style)
        with httpx.Client(timeout=30.0) as client:
            resp = client.post(url, json=payload)
            if resp.status_code in (415, 422):
                form = {
                    "username": self._settings.photoapi_service_user,
                    "password": self._settings.photoapi_service_password,
                }
                resp = client.post(url, data=form)
            resp.raise_for_status()
            data = resp.json()

        token = (
            data.get("access_token")
            or data.get("token")
            or (data.get("data") or {}).get("access_token")
        )
        if not token:
            raise RuntimeError(f"No access_token in login response: {data}")

        expires_at = self._extract_expiry(token) or (
            datetime.now(timezone.utc) + timedelta(minutes=55)
        )
        return token, expires_at

    @staticmethod
    def _extract_expiry(token: str) -> datetime | None:
        try:
            claims = jwt.get_unverified_claims(token)
            exp = claims.get("exp")
            if exp:
                return datetime.fromtimestamp(int(exp), tz=timezone.utc)
        except Exception:
            return None
        return None

    def _is_valid(self, expires_at: datetime | None) -> bool:
        if not expires_at:
            return False
        if expires_at.tzinfo is None:
            expires_at = expires_at.replace(tzinfo=timezone.utc)
        return expires_at - datetime.now(timezone.utc) > timedelta(
            seconds=self._refresh_margin_seconds
        )

    def get_token(self, db: Session, force_refresh: bool = False) -> str:
        """Return a valid JWT, refreshing/loading from DB as needed."""
        with self._lock:
            if (
                not force_refresh
                and self._cached_token
                and self._is_valid(self._cached_expiry)
            ):
                return self._cached_token

            user = self._settings.photoapi_service_user
            row = db.query(AuthToken).filter(AuthToken.user_email == user).one_or_none()

            if not force_refresh and row and self._is_valid(row.expires_at):
                self._cached_token = row.access_token
                self._cached_expiry = row.expires_at
                return row.access_token

            logger.info("Refreshing PhotoAPI JWT for %s", user)
            token, expires_at = self._login()

            if row is None:
                row = AuthToken(user_email=user, access_token=token, expires_at=expires_at)
                db.add(row)
            else:
                row.access_token = token
                row.expires_at = expires_at
            db.commit()

            self._cached_token = token
            self._cached_expiry = expires_at
            return token


auth_manager = AuthManager()
