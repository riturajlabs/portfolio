"""One-time administrative bootstrap endpoint.

Phase 3: Secure bootstrap mechanism for first-time production deployment on
free-tier hosting where interactive shells, one-off jobs, and pre-deploy hooks
are unavailable.

Guards:
* High-entropy ADMIN_BOOTSTRAP_TOKEN (>= 32 chars) configured in environment.
* Constant-time token verification (hmac.compare_digest).
* Endpoint disabled (404 Not Found) if ADMIN_BOOTSTRAP_TOKEN is empty/unset.
* Strict HTTPS enforcement in production and staging environments.
* In-process rate limiting against brute force attempts.
* Module-level concurrency lock preventing race conditions.
* Atomic database transaction — failure leaves the database completely clean.
* Permanent lockout once an administrator account exists (409 Conflict).
* Strict payload validation (admin credentials + complete CMS content snapshot).
* No secrets, tokens, passwords, or hashes in logs or responses.
"""

from __future__ import annotations

import asyncio
import hashlib
import hmac
import logging
import math
import threading
import time
from typing import Any

from fastapi import APIRouter, Request, status
from pydantic import BaseModel, ConfigDict, EmailStr, Field
from sqlalchemy import func, select, text
from starlette.datastructures import Headers
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from app.config import Settings, get_settings
from app.db.migrations import expected_head
from app.dependencies.admin_auth import DatabaseSession
from app.errors import (
    BOOTSTRAP_VALIDATION_MESSAGE,
    FORBIDDEN,
    NOT_FOUND,
    PAYLOAD_TOO_LARGE,
    RATE_LIMITED,
    UNAUTHENTICATED,
    VALIDATION_ERROR,
    APIError,
    admin_error_response_from_error,
)
from app.logging import log_event
from app.models import AdminUser
from app.security.client_ip import client_ip
from app.security.passwords import hash_password
from app.services.seed import (
    SeedError,
    seed_content,
    validate_snapshot,
)

MIN_PASSWORD_LENGTH = 12

logger = logging.getLogger("app.admin.bootstrap")
router = APIRouter(prefix="/api/admin", tags=["admin-bootstrap"])

_bootstrap_lock = asyncio.Lock()
MAX_BOOTSTRAP_PAYLOAD_BYTES = 1_048_576  # 1 MB
_BOOTSTRAP_PREFLIGHT_KEY = "bootstrap_preflight_completed"


def _payload_too_large_error() -> APIError:
    return APIError(
        status_code=status.HTTP_413_CONTENT_TOO_LARGE,
        code=PAYLOAD_TOO_LARGE,
        message="Bootstrap payload exceeds size limit (1 MB).",
        event="admin_bootstrap_payload_too_large",
    )


class BootstrapPayloadLimitMiddleware:
    """Reject oversized bootstrap bodies before FastAPI parses them."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if (
            scope["type"] != "http"
            or scope["method"] != "POST"
            or scope["path"] != "/api/admin/bootstrap"
        ):
            await self.app(scope, receive, send)
            return

        request = Request(scope, receive)
        error = _bootstrap_preflight_error(
            settings=get_settings(),
            headers=request.headers,
            scheme=request.url.scheme,
            ip=client_ip(request),
        )
        if error is not None:
            await self._send_error(error, scope, receive, send)
            return

        scope.setdefault("state", {})[_BOOTSTRAP_PREFLIGHT_KEY] = True

        if _declared_payload_too_large(request.headers):
            await self._too_large(scope, receive, send)
            return

        body = bytearray()
        while True:
            message = await receive()
            if message["type"] == "http.disconnect":
                return
            chunk = message.get("body", b"")
            if len(body) + len(chunk) > MAX_BOOTSTRAP_PAYLOAD_BYTES:
                await self._too_large(scope, receive, send)
                return
            body.extend(chunk)
            if not message.get("more_body", False):
                break

        delivered = False

        async def replay() -> Message:
            nonlocal delivered
            if not delivered:
                delivered = True
                return {
                    "type": "http.request",
                    "body": bytes(body),
                    "more_body": False,
                }
            return {"type": "http.request", "body": b"", "more_body": False}

        await self.app(scope, replay, send)

    @staticmethod
    async def _send_error(error: APIError, scope: Scope, receive: Receive, send: Send) -> None:
        response = admin_error_response_from_error(error)
        await response(scope, receive, send)

    @classmethod
    async def _too_large(cls, scope: Scope, receive: Receive, send: Send) -> None:
        await cls._send_error(_payload_too_large_error(), scope, receive, send)


# A stable, arbitrary 64-bit key for a PostgreSQL transaction-scoped advisory
# lock. The in-process `_bootstrap_lock` serializes concurrent attempts within
# one worker; this lock serializes them across workers/processes, which is what
# makes "prevent concurrent bootstrap" true rather than merely likely. Derived
# from a fixed label so every worker computes the same key without coordination
# and no value needs configuring.
_BOOTSTRAP_ADVISORY_LOCK_KEY = int.from_bytes(
    hashlib.sha256(b"portfolio.admin.bootstrap").digest()[:8], "big", signed=True
)


# --------------------------------------------------------------------------
# Brute-force attempt limiter
# --------------------------------------------------------------------------


class BootstrapLimiter:
    """In-memory rate limiter for bootstrap attempts."""

    def __init__(self, limit: int = 5, window_seconds: int = 900) -> None:
        self.limit = limit
        self.window_seconds = window_seconds
        self._lock = threading.Lock()
        self._attempts: dict[str, list[float]] = {}

    def is_blocked(self, ip: str, now: float | None = None) -> tuple[bool, int]:
        current = now if now is not None else time.monotonic()
        with self._lock:
            timestamps = self._attempts.get(ip, [])
            cutoff = current - self.window_seconds
            valid = [t for t in timestamps if t > cutoff]
            self._attempts[ip] = valid
            if len(valid) >= self.limit:
                retry_after = max(1, math.ceil(valid[0] + self.window_seconds - current))
                return True, retry_after
            return False, 0

    def record_attempt(self, ip: str, now: float | None = None) -> None:
        current = now if now is not None else time.monotonic()
        with self._lock:
            self._attempts.setdefault(ip, []).append(current)

    def reset(self) -> None:
        with self._lock:
            self._attempts.clear()


_limiter = BootstrapLimiter()


def get_bootstrap_limiter() -> BootstrapLimiter:
    return _limiter


def _extract_bootstrap_token(headers: Headers) -> str | None:
    authorization = headers.get("authorization")
    if authorization and authorization.lower().startswith("bearer "):
        return authorization[7:].strip()
    fallback = headers.get("x-bootstrap-token")
    return fallback.strip() if fallback else None


def _bootstrap_token_matches(provided: str | None, configured: str) -> bool:
    if not provided:
        return False
    if provided.isascii() and configured.isascii():
        return hmac.compare_digest(provided, configured)
    try:
        provided_digest = hashlib.sha256(provided.encode("utf-8")).digest()
        configured_digest = hashlib.sha256(configured.encode("utf-8")).digest()
    except UnicodeEncodeError:
        return False
    return hmac.compare_digest(provided_digest, configured_digest)


def _declared_payload_too_large(headers: Headers) -> bool:
    values = headers.getlist("content-length")
    if not values:
        return False
    parsed: list[int] = []
    for value in values:
        candidate = value.strip()
        if not candidate.isascii() or not candidate.isdigit():
            return False
        parsed.append(int(candidate))
    if len(set(parsed)) != 1:
        return False
    return parsed[0] > MAX_BOOTSTRAP_PAYLOAD_BYTES


def _bootstrap_preflight_error(
    *,
    settings: Settings,
    headers: Headers,
    scheme: str,
    ip: str,
) -> APIError | None:
    configured_token = settings.ADMIN_BOOTSTRAP_TOKEN.strip()
    if not configured_token:
        log_event(logger, logging.INFO, "admin_bootstrap_disabled")
        return APIError(
            status_code=status.HTTP_404_NOT_FOUND,
            code=NOT_FOUND,
            message="Bootstrap endpoint not found.",
            event="admin_bootstrap_not_configured",
        )

    if settings.ENVIRONMENT in ("production", "staging"):
        proto = headers.get("x-forwarded-proto", scheme).lower()
        if proto != "https":
            log_event(logger, logging.WARNING, "admin_bootstrap_https_required", proto=proto)
            return APIError(
                status_code=status.HTTP_403_FORBIDDEN,
                code=FORBIDDEN,
                message="HTTPS is required for bootstrap.",
                event="admin_bootstrap_non_https",
            )

    blocked, retry_after = _limiter.is_blocked(ip)
    if blocked:
        log_event(logger, logging.WARNING, "admin_bootstrap_rate_limited", retry_after=retry_after)
        return APIError(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            code=RATE_LIMITED,
            message="Too many bootstrap attempts. Please retry later.",
            headers={"Retry-After": str(retry_after)},
            event="admin_bootstrap_rate_limited",
        )

    provided_token = _extract_bootstrap_token(headers)
    if not _bootstrap_token_matches(provided_token, configured_token):
        _limiter.record_attempt(ip)
        log_event(logger, logging.WARNING, "admin_bootstrap_unauthenticated")
        return APIError(
            status_code=status.HTTP_401_UNAUTHORIZED,
            code=UNAUTHENTICATED,
            message="Invalid or missing bootstrap token.",
            headers={"WWW-Authenticate": "Bearer"},
            event="admin_bootstrap_auth_failed",
        )

    return None


# --------------------------------------------------------------------------
# Request & Response Schemas
# --------------------------------------------------------------------------


class BootstrapAdminIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    email: EmailStr
    password: str = Field(min_length=MIN_PASSWORD_LENGTH)


class BootstrapRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    admin: BootstrapAdminIn
    content: dict[str, Any]


class BootstrapSummary(BaseModel):
    model_config = ConfigDict(extra="forbid")

    projects: int
    skills: int
    categories: int
    certifications: int


class BootstrapResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    ok: bool
    status: str
    admin_email: str
    summary: BootstrapSummary


def _bootstrap_seed_validation_error(exc: SeedError) -> APIError:
    return APIError(
        status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
        code=VALIDATION_ERROR,
        message=BOOTSTRAP_VALIDATION_MESSAGE,
        event="admin_bootstrap_invalid_snapshot",
        log_fields={"validation_error_type": type(exc).__name__},
    )


# --------------------------------------------------------------------------
# Endpoint
# --------------------------------------------------------------------------


@router.post(
    "/bootstrap",
    response_model=BootstrapResponse,
    status_code=status.HTTP_200_OK,
    openapi_extra={
        "parameters": [
            {
                "name": "Authorization",
                "in": "header",
                "required": False,
                "schema": {"anyOf": [{"type": "string"}, {"type": "null"}]},
                "description": "Bearer <ADMIN_BOOTSTRAP_TOKEN>; alternative to X-Bootstrap-Token.",
            },
            {
                "name": "X-Bootstrap-Token",
                "in": "header",
                "required": False,
                "schema": {"anyOf": [{"type": "string"}, {"type": "null"}]},
                "description": "Raw <ADMIN_BOOTSTRAP_TOKEN>; alternative to Authorization.",
            },
        ]
    },
)
async def bootstrap(
    payload: BootstrapRequest,
    request: Request,
    db: DatabaseSession,
) -> BootstrapResponse:
    """Execute one-time administrative setup and initial CMS content seeding.

    Requires ADMIN_BOOTSTRAP_TOKEN in backend environment variables and
    Authorization: Bearer <token> (or X-Bootstrap-Token: <token>).
    """
    if not request.scope.get("state", {}).get(_BOOTSTRAP_PREFLIGHT_KEY):
        error = _bootstrap_preflight_error(
            settings=get_settings(),
            headers=request.headers,
            scheme=request.url.scheme,
            ip=client_ip(request),
        )
        if error is not None:
            raise error

    # 1. Concurrency lock ensures single in-flight execution in this process.
    async with _bootstrap_lock:
        # 2. Check schema readiness, holding a transaction-scoped advisory lock.
        #
        # The advisory lock is the cross-worker half of the concurrency guard:
        # it is taken (blocking) before the count check and released by the
        # commit/rollback below, so a second worker's attempt waits its turn and
        # then observes the committed administrator instead of racing to create a
        # second one. `pg_advisory_xact_lock` needs no cleanup: the transaction
        # ends, the lock is gone.
        try:
            await db.execute(
                text("SELECT pg_advisory_xact_lock(:key)"),
                {"key": _BOOTSTRAP_ADVISORY_LOCK_KEY},
            )
            version_result = await db.execute(text("SELECT version_num FROM alembic_version"))
            applied = version_result.scalars().all()
            head = expected_head()
            if set(applied) != {head}:
                raise APIError(
                    status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                    code="NOT_READY",
                    message="Database schema migrations have not been completed.",
                    event="admin_bootstrap_unmigrated_db",
                )
        except Exception as exc:
            if isinstance(exc, APIError):
                raise
            raise APIError(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                code="NOT_READY",
                message="Database is not reachable or not migrated.",
                event="admin_bootstrap_db_error",
            ) from exc

        # 3. Verify no admin user exists
        admin_count = (await db.execute(select(func.count(AdminUser.id)))).scalar_one()
        if admin_count > 0:
            log_event(logger, logging.WARNING, "admin_bootstrap_already_exists")
            raise APIError(
                status_code=status.HTTP_409_CONFLICT,
                code="ALREADY_BOOTSTRAPPED",
                message="Bootstrap has already been executed. Administrator account already exists.",
                event="admin_bootstrap_conflict",
            )

        # 4. Validate snapshot payload
        try:
            seed_data = validate_snapshot(payload.content)
        except SeedError as exc:
            raise _bootstrap_seed_validation_error(exc) from exc

        # 5. Atomic transaction: create admin and seed content
        try:
            admin_user = AdminUser(
                email=str(payload.admin.email).casefold(),
                password_hash=hash_password(payload.admin.password),
                role="ADMIN",
                is_active=True,
                failed_attempts=0,
            )
            db.add(admin_user)
            await db.flush()

            await seed_content(db, seed_data)
            await db.commit()
        except Exception:
            await db.rollback()
            raise

        log_event(
            logger,
            logging.INFO,
            "admin_bootstrap_complete",
            admin_email=admin_user.email,
            projects=len(seed_data.projects),
            skills=len(seed_data.skills),
        )

        summary = BootstrapSummary(
            projects=len(seed_data.projects),
            skills=len(seed_data.skills),
            categories=len({s.category.name for s in seed_data.skills}),
            certifications=len(seed_data.certifications),
        )

        return BootstrapResponse(
            ok=True,
            status="bootstrapped",
            admin_email=admin_user.email,
            summary=summary,
        )
