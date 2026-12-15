"""Tests for the one-time admin bootstrap endpoint (POST /api/admin/bootstrap).

Phase 3 validation covering:
* Unauthenticated requests (missing/malformed auth header)
* Invalid secrets (wrong token)
* Bootstrap disabled (ADMIN_BOOTSTRAP_TOKEN unset)
* Password length and email validation
* Payload size limit (413)
* Non-HTTPS rejection in production/staging
* Successful one-time initialization (creates admin + seeds content)
* Conflict prevention on repeat attempt (409)
* Atomic rollback on failure
* Rate limiting on repeated bad attempts
"""

from __future__ import annotations

import asyncio
import json
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Any
from unittest.mock import patch

import pytest
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker
from starlette.requests import Request

from app.config import Settings, get_settings
from app.db.session import get_engine, get_session
from app.errors import (
    BOOTSTRAP_VALIDATION_MESSAGE,
    INTERNAL,
    PAYLOAD_TOO_LARGE,
    VALIDATION_ERROR,
    APIError,
    admin_error_response_from_error,
    register_admin_error_handlers,
)
from app.main import create_app
from app.models import AdminUser, Project, SiteProfile
from app.routes.admin_bootstrap import (
    MAX_BOOTSTRAP_PAYLOAD_BYTES,
    BootstrapPayloadLimitMiddleware,
    BootstrapRequest,
    _bootstrap_seed_validation_error,
    get_bootstrap_limiter,
)
from app.routes.admin_bootstrap import (
    bootstrap as bootstrap_endpoint,
)
from app.security.passwords import verify_password
from app.services.seed import SeedError, validate_snapshot
from db.seed import DEFAULT_SNAPSHOT, load_snapshot

VALID_BOOTSTRAP_TOKEN = "a" * 32
INVALID_ASCII_TOKEN = "wrong-token-that-is-32-chars!!"
NON_ASCII_TOKEN = "é" * 32
OTHER_NON_ASCII_TOKEN = "è" * 32
SENSITIVE_MARKER = "TOPSECRET_VALUE"
SAMPLE_PASSWORD = "CorrectHorseBatteryStaple123!"
SAMPLE_EMAIL = "owner@example.com"


@pytest.fixture(autouse=True)
def _reset_limiter():
    limiter = get_bootstrap_limiter()
    limiter.reset()
    yield
    limiter.reset()


def _record_attempt_spy(limiter: Any) -> tuple[list[str], Any]:
    recorded: list[str] = []
    original_record = limiter.record_attempt

    def record_attempt(client: str, now: float | None = None) -> None:
        recorded.append(client)
        original_record(client, now)

    return recorded, record_attempt


def _valid_content() -> dict[str, Any]:
    return load_snapshot(DEFAULT_SNAPSHOT)


def _bootstrap_case_study(role: str = "Bootstrap engineer") -> dict[str, Any]:
    return {
        "schemaVersion": 1,
        "role": role,
        "architecture": {
            "summary": "Seed writes a JSONB case study during bootstrap.",
            "diagram": {
                "src": "/images/projects/webchat-ai.webp",
                "alt": "Bootstrap diagram",
                "width": 1200,
                "height": 630,
            },
        },
        "links": [{"label": "Demo", "url": "https://EXAMPLE.com/Demo", "kind": "demo"}],
        "outcomes": [
            {
                "kind": "qualitative",
                "statement": "Bootstrap persists case studies.",
                "evidence": {"status": "unverified", "note": "Observed in tests."},
            }
        ],
    }


def _content_with_case_study(
    case_study: dict[str, Any] | None, *, omit: bool = False
) -> dict[str, Any]:
    content = _valid_content()
    project = next(item for item in content["projects"] if item["slug"] == "webchat-ai")
    if omit:
        project.pop("caseStudy", None)
    else:
        project["caseStudy"] = case_study
    return content


def _bootstrap_payload(content: dict[str, Any]) -> dict[str, Any]:
    return {
        "admin": {"email": SAMPLE_EMAIL, "password": SAMPLE_PASSWORD},
        "content": content,
    }


async def _project_business_row(engine: AsyncEngine, slug: str) -> tuple[Any, ...]:
    async with engine.connect() as connection:
        result = await connection.execute(
            text(
                "SELECT title, short_description, long_description, image, "
                "image_width, image_height, image_alt, category, tech_stack, "
                "status, featured, indexable, display_order, live_url, "
                "github_url, seo_title, seo_description "
                "FROM project WHERE slug = :slug"
            ),
            {"slug": slug},
        )
        return tuple(result.one())


def _bootstrap_settings(**overrides: Any) -> Settings:
    base = get_settings().model_dump()
    base.update(
        {
            "ADMIN_BOOTSTRAP_TOKEN": VALID_BOOTSTRAP_TOKEN,
            "ENVIRONMENT": "development",
            **overrides,
        }
    )
    if base["ENVIRONMENT"] in {"staging", "production"}:
        base["CONTACT_REQUIRE_SIGNED_EDGE_IDENTITY"] = True
        base["CONTACT_EDGE_SIGNING_KEYS"] = json.dumps(
            {"test-key": "test-only-contact-edge-secret-32-bytes!!"}
        )
    return Settings.model_validate(base)


BOOTSTRAP_PATH = "/api/admin/bootstrap"


def _bootstrap_validation_app() -> FastAPI:
    app = FastAPI()
    register_admin_error_handlers(app)

    @app.post(BOOTSTRAP_PATH)
    async def validate(payload: BootstrapRequest) -> dict[str, str]:
        return {"status": "ok" if payload else "invalid"}

    return app


def _assert_bootstrap_validation_response(response: Any) -> dict[str, Any]:
    assert response.status_code == 422
    if callable(getattr(response, "json", None)):
        data = response.json()
    else:
        data = json.loads(response.body)
    assert set(data) == {"error"}
    error = data["error"]
    assert set(error) == {"code", "message", "request_id"}
    assert error["code"] == VALIDATION_ERROR
    assert error["message"] == BOOTSTRAP_VALIDATION_MESSAGE
    assert error["request_id"]
    return data


def _payload_bytes(size: int) -> bytes:
    payload = {
        "admin": {"email": SAMPLE_EMAIL, "password": SAMPLE_PASSWORD},
        "content": _valid_content(),
    }
    payload["content"]["profile"]["description"] = ""
    base = json.dumps(payload, separators=(",", ":")).encode()
    assert size >= len(base)
    payload["content"]["profile"]["description"] = "x" * (size - len(base))
    encoded = json.dumps(payload, separators=(",", ":")).encode()
    assert len(encoded) == size
    return encoded


def _auth_headers(
    token: str = VALID_BOOTSTRAP_TOKEN, *, encoding: str = "utf-8"
) -> list[tuple[bytes, bytes]]:
    return [
        (b"host", b"test"),
        (b"authorization", f"Bearer {token}".encode(encoding)),
    ]


def _bootstrap_scope(headers: list[tuple[bytes, bytes]], *, scheme: str = "http") -> dict[str, Any]:
    return {
        "type": "http",
        "asgi": {"version": "3.0"},
        "http_version": "1.1",
        "method": "POST",
        "scheme": scheme,
        "path": BOOTSTRAP_PATH,
        "raw_path": BOOTSTRAP_PATH.encode(),
        "query_string": b"",
        "root_path": "",
        "headers": headers,
        "client": ("127.0.0.1", 12345),
        "server": ("test", 80),
        "state": {},
    }


def _chunks_receive(chunks: list[bytes] | None = None) -> Any:
    remaining = list(chunks or [])

    async def receive() -> dict[str, Any]:
        if not remaining:
            return {"type": "http.request", "body": b"", "more_body": False}
        body = remaining.pop(0)
        return {"type": "http.request", "body": body, "more_body": bool(remaining)}

    return receive


def _unexpected_receive(message: str) -> Any:
    async def receive() -> dict[str, Any]:
        raise AssertionError(message)

    return receive


def _collect_send() -> tuple[list[dict[str, Any]], Any]:
    messages: list[dict[str, Any]] = []

    async def send(message: dict[str, Any]) -> None:
        messages.append(message)

    return messages, send


def _response_from_messages(
    messages: list[dict[str, Any]],
) -> tuple[int, bytes, dict[bytes, bytes]]:
    start = next(message for message in messages if message["type"] == "http.response.start")
    body = b"".join(
        message.get("body", b"")
        for message in messages
        if message["type"] == "http.response.body"
    )
    headers = {key: value for key, value in start.get("headers", [])}
    return start["status"], body, headers


async def _call_middleware(
    settings: Settings,
    *,
    headers: list[tuple[bytes, bytes]],
    chunks: list[bytes] | None = None,
    receive: Any | None = None,
    downstream_app: Any | None = None,
) -> tuple[int, bytes, dict[bytes, bytes]]:
    if downstream_app is None:

        async def downstream_app(scope: dict[str, Any], receive: Any, send: Any) -> None:
            await send(
                {
                    "type": "http.response.start",
                    "status": 200,
                    "headers": [(b"content-type", b"application/json")],
                }
            )
            await send({"type": "http.response.body", "body": b"{}"})

    with patch("app.routes.admin_bootstrap.get_settings", return_value=settings):
        middleware = BootstrapPayloadLimitMiddleware(downstream_app)
        messages, send = _collect_send()
        await middleware(
            _bootstrap_scope(headers),
            receive if receive is not None else _chunks_receive(chunks),
            send,
        )
    return _response_from_messages(messages)


def _bootstrap_request() -> BootstrapRequest:
    return BootstrapRequest.model_validate(
        {
            "admin": {"email": SAMPLE_EMAIL, "password": SAMPLE_PASSWORD},
            "content": _valid_content(),
        }
    )


@pytest.mark.asyncio
async def test_real_application_protects_bootstrap_before_body_parsing() -> None:
    """The shipped app rejects the body before FastAPI can parse it."""
    from app.main import app as application

    settings = _bootstrap_settings()
    malformed = b"{" + b"x" * (MAX_BOOTSTRAP_PAYLOAD_BYTES + 1) + b"}"
    headers = {
        "authorization": f"Bearer {VALID_BOOTSTRAP_TOKEN}",
        "content-type": "application/json",
    }

    with patch("app.routes.admin_bootstrap.get_settings", return_value=settings):
        async with AsyncClient(
            transport=ASGITransport(app=application), base_url="http://test"
        ) as client:
            response = await client.post(BOOTSTRAP_PATH, content=malformed, headers=headers)

    assert response.status_code == 413
    assert response.json()["error"]["code"] == PAYLOAD_TOO_LARGE


def test_bootstrap_openapi_documents_both_supported_auth_headers() -> None:
    """Both accepted bootstrap headers stay in the published API contract."""
    from app.main import app as application

    operation = application.openapi()["paths"][BOOTSTRAP_PATH]["post"]
    names = [
        parameter["name"].lower()
        for parameter in operation.get("parameters", [])
        if parameter.get("in") == "header"
        and parameter.get("name", "").lower() in ("authorization", "x-bootstrap-token")
    ]

    assert names.count("authorization") == 1
    assert names.count("x-bootstrap-token") == 1


@pytest.mark.asyncio
async def test_middleware_accepts_empty_chunks_around_valid_body() -> None:
    """Empty ASGI chunks are harmless and the downstream replay is complete."""
    received: list[dict[str, Any]] = []

    async def downstream_app(scope: dict[str, Any], receive: Any, send: Any) -> None:
        received.append(await receive())
        received.append(await receive())
        await send(
            {
                "type": "http.response.start",
                "status": 200,
                "headers": [(b"content-type", b"application/json")],
            }
        )
        await send({"type": "http.response.body", "body": b"{}"})

    status, _, _ = await _call_middleware(
        _bootstrap_settings(),
        headers=_auth_headers(),
        chunks=[b"", b'{"ok":', b"", b"true}"],
        downstream_app=downstream_app,
    )

    assert status == 200
    assert received[0]["body"] == b'{"ok":true}'
    assert received[0]["more_body"] is False
    assert received[1] == {"type": "http.request", "body": b"", "more_body": False}


@pytest.mark.asyncio
async def test_middleware_ignores_disconnect_before_complete_body() -> None:
    """A client that disappears mid-body gets no response and reaches no route."""
    attempts = iter(
        [
            {"type": "http.request", "body": b'{"admin":', "more_body": True},
            {"type": "http.disconnect"},
        ]
    )

    async def receive() -> dict[str, Any]:
        return next(attempts)

    called = False

    async def downstream_app(scope: dict[str, Any], receive: Any, send: Any) -> None:
        nonlocal called
        called = True

    messages, send = _collect_send()
    with patch(
        "app.routes.admin_bootstrap.get_settings", return_value=_bootstrap_settings()
    ):
        middleware = BootstrapPayloadLimitMiddleware(downstream_app)
        await middleware(_bootstrap_scope(_auth_headers()), receive, send)

    assert called is False
    assert messages == []


@pytest.mark.asyncio
async def test_middleware_stream_limit_wins_over_smaller_declared_length() -> None:
    """A lying small Content-Length cannot bypass the one-megabyte stream cap."""
    body = b"{" + b"x" * MAX_BOOTSTRAP_PAYLOAD_BYTES + b"}"
    midpoint = len(body) // 2
    headers = _auth_headers() + [
        (b"content-type", b"application/json"),
        (b"content-length", str(midpoint).encode()),
    ]

    status, _, _ = await _call_middleware(
        _bootstrap_settings(),
        headers=headers,
        chunks=[body[:midpoint], body[midpoint:]],
    )

    assert status == 413


@pytest.mark.asyncio
async def test_middleware_rejects_duplicate_identical_oversized_length() -> None:
    """Repeated identical oversized lengths are rejected before reading the body."""
    oversized = str(MAX_BOOTSTRAP_PAYLOAD_BYTES + 1).encode()
    headers = _auth_headers() + [
        (b"content-type", b"application/json"),
        (b"content-length", oversized),
        (b"content-length", oversized),
    ]

    status, _, _ = await _call_middleware(
        _bootstrap_settings(),
        headers=headers,
        receive=_unexpected_receive("body must not be read after oversized Content-Length"),
    )

    assert status == 413


@pytest.mark.asyncio
async def test_middleware_scope_state_is_isolated_between_requests() -> None:
    """A bootstrap preflight flag written for one request cannot leak to another."""
    observed: list[dict[str, Any]] = []

    async def downstream_app(scope: dict[str, Any], receive: Any, send: Any) -> None:
        scope["state"]["caller"] = len(observed)
        observed.append(dict(scope["state"]))
        await send(
            {
                "type": "http.response.start",
                "status": 200,
                "headers": [(b"content-type", b"application/json")],
            }
        )
        await send({"type": "http.response.body", "body": b"{}"})

    settings = _bootstrap_settings()
    with patch("app.routes.admin_bootstrap.get_settings", return_value=settings):
        middleware = BootstrapPayloadLimitMiddleware(downstream_app)
        for _ in range(2):
            messages, send = _collect_send()
            await middleware(
                _bootstrap_scope(_auth_headers()), _chunks_receive([b"{}"]), send
            )
            assert _response_from_messages(messages)[0] == 200

    assert observed[0]["caller"] == 0
    assert observed[1]["caller"] == 1
    assert len(observed[0]) == len(observed[1])


@pytest.mark.asyncio
async def test_route_fallback_counts_failed_auth_once() -> None:
    """When the route must repeat preflight, one bad token is one attempt."""
    limiter = get_bootstrap_limiter()
    ip = "127.0.0.1"
    recorded: list[str] = []
    original_record = limiter.record_attempt

    def record_attempt(client: str, now: float | None = None) -> None:
        recorded.append(client)
        original_record(client, now)

    scope = _bootstrap_scope(_auth_headers("wrong-token"))
    request = Request(scope, _chunks_receive([b""]))
    with patch("app.routes.admin_bootstrap.get_settings", return_value=_bootstrap_settings()), patch.object(
        limiter, "record_attempt", record_attempt
    ):
        with pytest.raises(APIError) as exc_info:
            await bootstrap_endpoint(_bootstrap_request(), request, None)

    assert exc_info.value.status_code == 401
    assert recorded == [ip]


@pytest.mark.asyncio
async def test_route_fallback_counts_non_ascii_token_once() -> None:
    """A Unicode fallback token is rejected and recorded exactly once."""
    limiter = get_bootstrap_limiter()
    recorded, record_attempt = _record_attempt_spy(limiter)
    request = Request(_bootstrap_scope(_auth_headers(NON_ASCII_TOKEN)), _chunks_receive([b""]))

    with patch("app.routes.admin_bootstrap.get_settings", return_value=_bootstrap_settings()), patch.object(
        limiter, "record_attempt", record_attempt
    ):
        with pytest.raises(APIError) as exc_info:
            await bootstrap_endpoint(_bootstrap_request(), request, None)

    assert exc_info.value.status_code == 401
    assert recorded == ["127.0.0.1"]
    assert NON_ASCII_TOKEN not in str(exc_info.value)


@pytest.mark.asyncio
async def test_route_fallback_does_not_count_blocked_requests() -> None:
    """A rate-limited fallback rejects without adding another failed attempt."""
    limiter = get_bootstrap_limiter()
    ip = "127.0.0.1"
    for _ in range(limiter.limit):
        limiter.record_attempt(ip)

    recorded: list[str] = []
    original_record = limiter.record_attempt

    def record_attempt(client: str, now: float | None = None) -> None:
        recorded.append(client)
        original_record(client, now)

    request = Request(_bootstrap_scope(_auth_headers()), _chunks_receive([b""]))
    with patch("app.routes.admin_bootstrap.get_settings", return_value=_bootstrap_settings()), patch.object(
        limiter, "record_attempt", record_attempt
    ):
        with pytest.raises(APIError) as exc_info:
            await bootstrap_endpoint(_bootstrap_request(), request, None)

    assert exc_info.value.status_code == 429
    assert recorded == []


@asynccontextmanager
async def _bootstrap_client(
    engine: AsyncEngine, settings: Settings
) -> AsyncIterator[AsyncClient]:
    """A client whose app is wired to the per-test `engine`.

    These tests build their own app (to inject `settings`), so — unlike the
    shared `client` fixture — they must install the session overrides
    themselves. Without this, `get_session` resolves the process-wide cached
    engine, whose asyncpg connections are bound to whichever event loop first
    opened them. pytest-asyncio gives every test a fresh loop, so the second
    test that reaches the database gets a spurious 503 unless the app is
    pointed at the fixture engine that runs in *this* loop.
    """
    with patch("app.main.get_settings", return_value=settings), patch(
        "app.routes.admin_bootstrap.get_settings", return_value=settings
    ):
        app = create_app()
        factory = async_sessionmaker(engine, class_=AsyncSession, expire_on_commit=False)

        async def _session() -> AsyncIterator[AsyncSession]:
            async with factory() as session:
                yield session

        app.dependency_overrides[get_engine] = lambda: engine
        app.dependency_overrides[get_session] = _session
        try:
            async with AsyncClient(
                transport=ASGITransport(app=app), base_url="http://test"
            ) as client:
                yield client
        finally:
            app.dependency_overrides.clear()


@pytest.mark.asyncio
async def test_bootstrap_disabled_returns_404(engine: AsyncEngine):
    settings = _bootstrap_settings(ADMIN_BOOTSTRAP_TOKEN="")
    with patch("app.main.get_settings", return_value=settings), patch(
        "app.routes.admin_bootstrap.get_settings", return_value=settings
    ):
        app = create_app()
        async with AsyncClient(
            transport=ASGITransport(app=app), base_url="http://test"
        ) as client:
            response = await client.post(
                "/api/admin/bootstrap",
                headers={"Authorization": f"Bearer {VALID_BOOTSTRAP_TOKEN}"},
                json={
                    "admin": {"email": SAMPLE_EMAIL, "password": SAMPLE_PASSWORD},
                    "content": _valid_content(),
                },
            )
            assert response.status_code == 404
            data = response.json()
            assert data["error"]["code"] == "NOT_FOUND"


@pytest.mark.asyncio
async def test_bootstrap_missing_token_returns_401(engine: AsyncEngine):
    settings = _bootstrap_settings()
    with patch("app.main.get_settings", return_value=settings), patch(
        "app.routes.admin_bootstrap.get_settings", return_value=settings
    ):
        app = create_app()
        async with AsyncClient(
            transport=ASGITransport(app=app), base_url="http://test"
        ) as client:
            response = await client.post(
                "/api/admin/bootstrap",
                json={
                    "admin": {"email": SAMPLE_EMAIL, "password": SAMPLE_PASSWORD},
                    "content": _valid_content(),
                },
            )
            assert response.status_code == 401
            assert response.headers["WWW-Authenticate"] == "Bearer"
            data = response.json()
            assert data["error"]["code"] == "UNAUTHENTICATED"


@pytest.mark.asyncio
async def test_bootstrap_invalid_token_returns_401(engine: AsyncEngine):
    settings = _bootstrap_settings()
    with patch("app.main.get_settings", return_value=settings), patch(
        "app.routes.admin_bootstrap.get_settings", return_value=settings
    ):
        app = create_app()
        async with AsyncClient(
            transport=ASGITransport(app=app), base_url="http://test"
        ) as client:
            response = await client.post(
                "/api/admin/bootstrap",
                headers={"Authorization": "Bearer wrong_token_value_that_is_32_chars!"},
                json={
                    "admin": {"email": SAMPLE_EMAIL, "password": SAMPLE_PASSWORD},
                    "content": _valid_content(),
                },
            )
            assert response.status_code == 401
            data = response.json()
            assert data["error"]["code"] == "UNAUTHENTICATED"


@pytest.mark.asyncio
async def test_bootstrap_requires_https_in_production(engine: AsyncEngine):
    settings = _bootstrap_settings(ENVIRONMENT="production")
    with patch("app.main.get_settings", return_value=settings), patch(
        "app.routes.admin_bootstrap.get_settings", return_value=settings
    ):
        app = create_app()
        async with AsyncClient(
            transport=ASGITransport(app=app), base_url="http://test"
        ) as client:
            response = await client.post(
                "/api/admin/bootstrap",
                headers={
                    "Authorization": f"Bearer {VALID_BOOTSTRAP_TOKEN}",
                    "x-forwarded-proto": "http",
                },
                json={
                    "admin": {"email": SAMPLE_EMAIL, "password": SAMPLE_PASSWORD},
                    "content": _valid_content(),
                },
            )
            assert response.status_code == 403
            data = response.json()
            assert data["error"]["code"] == "FORBIDDEN"


@pytest.mark.asyncio
async def test_bootstrap_validates_password_length(engine: AsyncEngine):
    settings = _bootstrap_settings()
    with patch("app.main.get_settings", return_value=settings), patch(
        "app.routes.admin_bootstrap.get_settings", return_value=settings
    ):
        app = create_app()
        async with AsyncClient(
            transport=ASGITransport(app=app), base_url="http://test"
        ) as client:
            response = await client.post(
                "/api/admin/bootstrap",
                headers={"Authorization": f"Bearer {VALID_BOOTSTRAP_TOKEN}"},
                json={
                    "admin": {"email": SAMPLE_EMAIL, "password": "short"},
                    "content": _valid_content(),
                },
            )
            assert response.status_code == 422
            data = response.json()
            assert data["error"]["code"] == "VALIDATION_ERROR"


@pytest.mark.asyncio
async def test_bootstrap_validates_email_format(engine: AsyncEngine):
    settings = _bootstrap_settings()
    with patch("app.main.get_settings", return_value=settings), patch(
        "app.routes.admin_bootstrap.get_settings", return_value=settings
    ):
        app = create_app()
        async with AsyncClient(
            transport=ASGITransport(app=app), base_url="http://test"
        ) as client:
            response = await client.post(
                "/api/admin/bootstrap",
                headers={"Authorization": f"Bearer {VALID_BOOTSTRAP_TOKEN}"},
                json={
                    "admin": {"email": "not-an-email", "password": SAMPLE_PASSWORD},
                    "content": _valid_content(),
                },
            )
            assert response.status_code == 422
            data = response.json()
            assert data["error"]["code"] == "VALIDATION_ERROR"


@pytest.mark.asyncio
async def test_bootstrap_invalid_field_type_response_does_not_reflect_input(
    caplog: pytest.LogCaptureFixture,
) -> None:
    async with AsyncClient(
        transport=ASGITransport(app=_bootstrap_validation_app()), base_url="http://test"
    ) as client:
        response = await client.post(
            BOOTSTRAP_PATH,
            json={
                "admin": {
                    "email": SAMPLE_EMAIL,
                    "password": {"nested": {"secret": SENSITIVE_MARKER}},
                },
                "content": _valid_content(),
            },
        )

    _assert_bootstrap_validation_response(response)
    assert SENSITIVE_MARKER not in response.text
    assert "input_value" not in response.text
    assert "ctx" not in response.text
    assert SENSITIVE_MARKER not in caplog.text


@pytest.mark.asyncio
async def test_bootstrap_missing_required_field_response_does_not_reflect_input(
    caplog: pytest.LogCaptureFixture,
) -> None:
    async with AsyncClient(
        transport=ASGITransport(app=_bootstrap_validation_app()), base_url="http://test"
    ) as client:
        response = await client.post(
            BOOTSTRAP_PATH,
            json={
                "admin": {"password": SENSITIVE_MARKER},
                "content": _valid_content(),
            },
        )

    _assert_bootstrap_validation_response(response)
    assert SENSITIVE_MARKER not in response.text
    assert SENSITIVE_MARKER not in caplog.text


def test_bootstrap_snapshot_validation_error_is_generic(caplog: pytest.LogCaptureFixture) -> None:
    bad_content = _valid_content()
    bad_content["profile"]["name"] = {"nested": {"secret": SENSITIVE_MARKER}}
    with pytest.raises(SeedError) as exc_info:
        validate_snapshot(bad_content)

    error = _bootstrap_seed_validation_error(exc_info.value)
    response = admin_error_response_from_error(error)

    assert SENSITIVE_MARKER in str(exc_info.value)
    _assert_bootstrap_validation_response(response)
    assert error.log_fields == {"validation_error_type": "SeedError"}
    assert SENSITIVE_MARKER not in str(error)
    assert SENSITIVE_MARKER not in response.body.decode()
    assert "input_value" not in response.body.decode()
    assert "pydantic" not in response.body.decode()
    assert SENSITIVE_MARKER not in caplog.text


@pytest.mark.asyncio
async def test_bootstrap_rejects_payload_too_large(engine: AsyncEngine):
    settings = _bootstrap_settings()
    with patch("app.main.get_settings", return_value=settings), patch(
        "app.routes.admin_bootstrap.get_settings", return_value=settings
    ):
        app = create_app()
        async with AsyncClient(
            transport=ASGITransport(app=app), base_url="http://test"
        ) as client:
            response = await client.post(
                "/api/admin/bootstrap",
                headers={
                    "Authorization": f"Bearer {VALID_BOOTSTRAP_TOKEN}",
                    "Content-Type": "text/plain",
                },
                content="x" * (MAX_BOOTSTRAP_PAYLOAD_BYTES + 1),
            )
            assert response.status_code == 413
            data = response.json()
            assert data["error"]["code"] == "PAYLOAD_TOO_LARGE"


@pytest.mark.asyncio
async def test_bootstrap_accepts_payload_exactly_at_limit(engine: AsyncEngine):
    settings = _bootstrap_settings()
    async with _bootstrap_client(engine, settings) as client:
        response = await client.post(
            BOOTSTRAP_PATH,
            headers={
                "Authorization": f"Bearer {VALID_BOOTSTRAP_TOKEN}",
                "Content-Type": "application/json",
            },
            content=_payload_bytes(MAX_BOOTSTRAP_PAYLOAD_BYTES),
        )
        assert response.status_code == 200
        assert response.json()["ok"] is True


@pytest.mark.asyncio
async def test_bootstrap_rejects_payload_one_byte_over_limit(engine: AsyncEngine):
    settings = _bootstrap_settings()
    async with _bootstrap_client(engine, settings) as client:
        response = await client.post(
            BOOTSTRAP_PATH,
            headers={
                "Authorization": f"Bearer {VALID_BOOTSTRAP_TOKEN}",
                "Content-Type": "application/json",
            },
            content=_payload_bytes(MAX_BOOTSTRAP_PAYLOAD_BYTES + 1),
        )
        assert response.status_code == 413
        assert response.json()["error"]["code"] == "PAYLOAD_TOO_LARGE"


@pytest.mark.asyncio
async def test_bootstrap_declared_oversized_payload_does_not_read_body():
    settings = _bootstrap_settings()
    status, raw, _ = await _call_middleware(
        settings,
        headers=_auth_headers() + [(b"content-length", b"999999999")],
        receive=_unexpected_receive("body read despite oversized Content-Length"),
    )
    assert status == 413
    assert json.loads(raw)["error"]["code"] == "PAYLOAD_TOO_LARGE"


@pytest.mark.asyncio
async def test_bootstrap_streamed_without_content_length_is_limited():
    settings = _bootstrap_settings()
    status, raw, _ = await _call_middleware(
        settings,
        headers=_auth_headers(),
        chunks=[b"x" * 400_000, b"x" * 400_000, b"x" * 300_000],
    )
    assert status == 413
    assert json.loads(raw)["error"]["code"] == "PAYLOAD_TOO_LARGE"


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "content_length_headers",
    [
        [(b"content-length", b"not-a-number")],
        [(b"content-length", b"10"), (b"content-length", b"999999999")],
    ],
)
async def test_bootstrap_untrusted_content_length_uses_stream_limit(
    content_length_headers: list[tuple[bytes, bytes]],
):
    settings = _bootstrap_settings()
    status, raw, _ = await _call_middleware(
        settings,
        headers=_auth_headers() + content_length_headers,
        chunks=[b"x" * (MAX_BOOTSTRAP_PAYLOAD_BYTES + 1)],
    )
    assert status == 413
    assert json.loads(raw)["error"]["code"] == "PAYLOAD_TOO_LARGE"


@pytest.mark.asyncio
async def test_bootstrap_unauthenticated_oversized_request_returns_401_without_reading_body():
    settings = _bootstrap_settings()
    status, raw, response_headers = await _call_middleware(
        settings,
        headers=[(b"host", b"test"), (b"content-length", b"999999999")],
        receive=_unexpected_receive("body read before authentication"),
    )
    assert status == 401
    assert response_headers[b"www-authenticate"] == b"Bearer"
    assert json.loads(raw)["error"]["code"] == "UNAUTHENTICATED"


@pytest.mark.asyncio
async def test_bootstrap_disabled_oversized_request_returns_404_without_reading_body():
    settings = _bootstrap_settings(ADMIN_BOOTSTRAP_TOKEN="")
    status, raw, _ = await _call_middleware(
        settings,
        headers=_auth_headers() + [(b"content-length", b"999999999")],
        receive=_unexpected_receive("body read while bootstrap is disabled"),
    )
    assert status == 404
    assert json.loads(raw)["error"]["code"] == "NOT_FOUND"


@pytest.mark.asyncio
async def test_bootstrap_non_https_production_oversized_request_returns_403_without_reading_body():
    settings = _bootstrap_settings(ENVIRONMENT="production")
    status, raw, _ = await _call_middleware(
        settings,
        headers=_auth_headers() + [(b"content-length", b"999999999")],
        receive=_unexpected_receive("body read before HTTPS enforcement"),
    )
    assert status == 403
    assert json.loads(raw)["error"]["code"] == "FORBIDDEN"


@pytest.mark.asyncio
async def test_bootstrap_oversized_unauthenticated_requests_are_rate_limited():
    settings = _bootstrap_settings()
    bad_headers = [(b"host", b"test"), (b"content-length", b"999999999")]
    for _ in range(5):
        status, _, _ = await _call_middleware(
            settings,
            headers=bad_headers,
            receive=_unexpected_receive("body read before rate-limit accounting"),
        )
        assert status == 401

    status, raw, response_headers = await _call_middleware(
        settings,
        headers=_auth_headers() + [(b"content-length", b"999999999")],
        receive=_unexpected_receive("body read before rate-limit check"),
    )
    assert status == 429
    assert b"retry-after" in response_headers
    assert json.loads(raw)["error"]["code"] == "RATE_LIMITED"


@pytest.mark.asyncio
async def test_middleware_accepts_valid_ascii_token_without_rate_attempt() -> None:
    limiter = get_bootstrap_limiter()
    recorded, record_attempt = _record_attempt_spy(limiter)

    with patch.object(limiter, "record_attempt", record_attempt):
        status, _, _ = await _call_middleware(
            _bootstrap_settings(),
            headers=_auth_headers(),
            chunks=[b"{}"],
        )

    assert status == 200
    assert recorded == []


@pytest.mark.asyncio
@pytest.mark.parametrize("token", [INVALID_ASCII_TOKEN, NON_ASCII_TOKEN, ""])
async def test_middleware_bad_token_shapes_are_rejected_and_counted_once(token: str) -> None:
    limiter = get_bootstrap_limiter()
    recorded, record_attempt = _record_attempt_spy(limiter)

    with patch.object(limiter, "record_attempt", record_attempt):
        status, raw, response_headers = await _call_middleware(
            _bootstrap_settings(),
            headers=_auth_headers(token),
            receive=_unexpected_receive("body read before authentication"),
        )

    assert status == 401
    assert response_headers[b"www-authenticate"] == b"Bearer"
    assert json.loads(raw)["error"]["code"] == "UNAUTHENTICATED"
    assert recorded == ["127.0.0.1"]
    if token:
        assert token not in raw.decode()


@pytest.mark.asyncio
async def test_middleware_non_ascii_configured_token_remains_valid() -> None:
    settings = _bootstrap_settings(ADMIN_BOOTSTRAP_TOKEN=NON_ASCII_TOKEN)
    status, _, _ = await _call_middleware(
        settings,
        headers=_auth_headers(NON_ASCII_TOKEN, encoding="latin-1"),
        chunks=[b"{}"],
    )

    assert status == 200


@pytest.mark.asyncio
async def test_middleware_non_ascii_configured_token_rejects_ascii_token(
    caplog: pytest.LogCaptureFixture,
) -> None:
    settings = _bootstrap_settings(ADMIN_BOOTSTRAP_TOKEN=NON_ASCII_TOKEN)
    limiter = get_bootstrap_limiter()
    recorded, record_attempt = _record_attempt_spy(limiter)

    with patch.object(limiter, "record_attempt", record_attempt):
        status, raw, response_headers = await _call_middleware(
            settings,
            headers=_auth_headers(INVALID_ASCII_TOKEN),
            receive=_unexpected_receive("body read before authentication"),
        )

    body = raw.decode()
    assert status == 401
    assert response_headers[b"www-authenticate"] == b"Bearer"
    assert json.loads(body)["error"]["code"] == "UNAUTHENTICATED"
    assert recorded == ["127.0.0.1"]
    assert NON_ASCII_TOKEN not in body
    assert INVALID_ASCII_TOKEN not in body
    assert NON_ASCII_TOKEN not in caplog.text
    assert INVALID_ASCII_TOKEN not in caplog.text


@pytest.mark.asyncio
async def test_middleware_non_ascii_configured_token_rejects_different_non_ascii_token(
    caplog: pytest.LogCaptureFixture,
) -> None:
    settings = _bootstrap_settings(ADMIN_BOOTSTRAP_TOKEN=NON_ASCII_TOKEN)
    limiter = get_bootstrap_limiter()
    recorded, record_attempt = _record_attempt_spy(limiter)

    with patch.object(limiter, "record_attempt", record_attempt):
        status, raw, response_headers = await _call_middleware(
            settings,
            headers=_auth_headers(OTHER_NON_ASCII_TOKEN, encoding="latin-1"),
            receive=_unexpected_receive("body read before authentication"),
        )

    body = raw.decode()
    assert status == 401
    assert response_headers[b"www-authenticate"] == b"Bearer"
    assert json.loads(body)["error"]["code"] == "UNAUTHENTICATED"
    assert recorded == ["127.0.0.1"]
    assert NON_ASCII_TOKEN not in body
    assert OTHER_NON_ASCII_TOKEN not in body
    assert NON_ASCII_TOKEN not in caplog.text
    assert OTHER_NON_ASCII_TOKEN not in caplog.text


@pytest.mark.asyncio
async def test_middleware_mixed_malformed_tokens_share_one_rate_limit() -> None:
    limiter = get_bootstrap_limiter()
    recorded, record_attempt = _record_attempt_spy(limiter)
    malformed_tokens = [INVALID_ASCII_TOKEN, NON_ASCII_TOKEN, ""]

    for index in range(limiter.limit):
        with patch.object(limiter, "record_attempt", record_attempt):
            status, _, _ = await _call_middleware(
                _bootstrap_settings(),
                headers=_auth_headers(malformed_tokens[index % len(malformed_tokens)]),
                receive=_unexpected_receive("body read before rate-limit accounting"),
            )
        assert status == 401

    with patch.object(limiter, "record_attempt", record_attempt):
        status, raw, response_headers = await _call_middleware(
            _bootstrap_settings(),
            headers=_auth_headers(VALID_BOOTSTRAP_TOKEN),
            receive=_unexpected_receive("body read before rate-limit check"),
        )

    assert status == 429
    assert b"retry-after" in response_headers
    assert json.loads(raw)["error"]["code"] == "RATE_LIMITED"
    assert len(recorded) == limiter.limit


@pytest.mark.asyncio
async def test_middleware_does_not_echo_or_log_non_ascii_token(
    caplog: pytest.LogCaptureFixture,
) -> None:
    token = f"bad-token-{NON_ASCII_TOKEN}"
    status, raw, _ = await _call_middleware(
        _bootstrap_settings(),
        headers=_auth_headers(token),
        receive=_unexpected_receive("body read before authentication"),
    )

    assert status == 401
    assert "bad-token-" not in raw.decode()
    assert token not in caplog.text


@pytest.mark.asyncio
async def test_bootstrap_replays_streamed_body_to_downstream():
    settings = _bootstrap_settings()
    body = b'{"ok":true}'
    received = bytearray()

    async def downstream(scope: dict[str, Any], receive: Any, send: Any) -> None:
        while True:
            message = await receive()
            if message["type"] == "http.disconnect":
                return
            received.extend(message.get("body", b""))
            if not message.get("more_body", False):
                break
        await send(
            {
                "type": "http.response.start",
                "status": 200,
                "headers": [(b"content-type", b"application/json")],
            }
        )
        await send({"type": "http.response.body", "body": b"{}"})

    status, _, _ = await _call_middleware(
        settings,
        headers=_auth_headers(),
        chunks=[body[:3], body[3:]],
        downstream_app=downstream,
    )
    assert status == 200
    assert bytes(received) == body


@pytest.mark.asyncio
async def test_bootstrap_rate_limiting(engine: AsyncEngine):
    settings = _bootstrap_settings()
    with patch("app.main.get_settings", return_value=settings), patch(
        "app.routes.admin_bootstrap.get_settings", return_value=settings
    ):
        app = create_app()
        async with AsyncClient(
            transport=ASGITransport(app=app), base_url="http://test"
        ) as client:
            for _ in range(5):
                res = await client.post(
                    "/api/admin/bootstrap",
                    headers={"Authorization": "Bearer bad-token-that-is-not-correct!"},
                    json={
                        "admin": {"email": SAMPLE_EMAIL, "password": SAMPLE_PASSWORD},
                        "content": _valid_content(),
                    },
                )
                assert res.status_code == 401

            blocked_res = await client.post(
                "/api/admin/bootstrap",
                headers={"Authorization": f"Bearer {VALID_BOOTSTRAP_TOKEN}"},
                json={
                    "admin": {"email": SAMPLE_EMAIL, "password": SAMPLE_PASSWORD},
                    "content": _valid_content(),
                },
            )
            assert blocked_res.status_code == 429
            assert "Retry-After" in blocked_res.headers
            data = blocked_res.json()
            assert data["error"]["code"] == "RATE_LIMITED"


@pytest.mark.asyncio
async def test_bootstrap_success_and_conflict_repeat(engine: AsyncEngine):
    # Ensure database is clean of admin users
    session_factory = async_sessionmaker(engine, class_=AsyncSession, expire_on_commit=False)
    async with session_factory() as session:
        existing = (await session.execute(select(AdminUser))).scalars().all()
        for u in existing:
            await session.delete(u)
        await session.commit()

    settings = _bootstrap_settings()
    async with _bootstrap_client(engine, settings) as client:
        # First bootstrap attempt -> Success 200
        response = await client.post(
            "/api/admin/bootstrap",
            headers={"Authorization": f"Bearer {VALID_BOOTSTRAP_TOKEN}"},
            json={
                "admin": {"email": SAMPLE_EMAIL, "password": SAMPLE_PASSWORD},
                "content": _valid_content(),
            },
        )
        assert response.status_code == 200
        data = response.json()
        assert data["ok"] is True
        assert data["status"] == "bootstrapped"
        assert data["admin_email"] == SAMPLE_EMAIL
        assert data["summary"]["projects"] == 5
        assert data["summary"]["skills"] == 16

        # Verify admin user created in DB with Argon2id hash
        async with session_factory() as session:
            admin = (
                await session.execute(
                    select(AdminUser).where(AdminUser.email == SAMPLE_EMAIL)
                )
            ).scalar_one_or_none()
            assert admin is not None
            assert admin.role == "ADMIN"
            assert verify_password(admin.password_hash, SAMPLE_PASSWORD)

            # Verify content was seeded
            profile = await session.scalar(select(SiteProfile))
            assert profile is not None
            projects_count = (await session.execute(select(func.count(Project.id)))).scalar_one()
            assert projects_count == 5

        # Second bootstrap attempt -> 409 Conflict
        repeat = await client.post(
            "/api/admin/bootstrap",
            headers={"Authorization": f"Bearer {VALID_BOOTSTRAP_TOKEN}"},
            json={
                "admin": {"email": "another@example.com", "password": SAMPLE_PASSWORD},
                "content": _valid_content(),
            },
        )
        assert repeat.status_code == 409
        repeat_data = repeat.json()
        assert repeat_data["error"]["code"] == "ALREADY_BOOTSTRAPPED"


@pytest.mark.asyncio
async def test_bootstrap_atomic_rollback_on_content_failure(engine: AsyncEngine):
    # Ensure database is clean of admin users
    session_factory = async_sessionmaker(engine, class_=AsyncSession, expire_on_commit=False)
    async with session_factory() as session:
        existing = (await session.execute(select(AdminUser))).scalars().all()
        for u in existing:
            await session.delete(u)
        await session.commit()

    bad_content = _valid_content()
    # Invalidate content: remove projects
    bad_content.pop("projects")

    settings = _bootstrap_settings()
    async with _bootstrap_client(engine, settings) as client:
        response = await client.post(
            "/api/admin/bootstrap",
            headers={"Authorization": f"Bearer {VALID_BOOTSTRAP_TOKEN}"},
            json={
                "admin": {"email": SAMPLE_EMAIL, "password": SAMPLE_PASSWORD},
                "content": bad_content,
            },
        )
        assert response.status_code == 422
        data = response.json()
        assert data["error"]["code"] == "VALIDATION_ERROR"

        # Assert no admin was created because validation failed before transaction
        async with session_factory() as session:
            admin_count = (await session.execute(select(func.count(AdminUser.id)))).scalar_one()
            assert admin_count == 0


@pytest.mark.asyncio
async def test_bootstrap_is_atomic_under_concurrent_attempts(engine: AsyncEngine):
    """Two simultaneous valid bootstraps must not create two administrators.

    The in-process lock serialises them and the transaction-scoped advisory lock
    serialises them across workers; either way only one request can observe an
    empty `admin_user` table. The other must see the winner's committed row and
    answer 409 — never insert a second administrator.
    """
    settings = _bootstrap_settings()

    async with _bootstrap_client(engine, settings) as client:

        def _attempt(email: str):
            return client.post(
                "/api/admin/bootstrap",
                headers={"Authorization": f"Bearer {VALID_BOOTSTRAP_TOKEN}"},
                json={
                    "admin": {"email": email, "password": SAMPLE_PASSWORD},
                    "content": _valid_content(),
                },
            )

        first, second = await asyncio.gather(
            _attempt("first@example.com"),
            _attempt("second@example.com"),
        )

    assert sorted([first.status_code, second.status_code]) == [200, 409], (
        first.status_code,
        second.status_code,
    )

    session_factory = async_sessionmaker(engine, class_=AsyncSession, expire_on_commit=False)
    async with session_factory() as session:
        admin_count = (await session.execute(select(func.count(AdminUser.id)))).scalar_one()
    assert admin_count == 1


@pytest.mark.asyncio
async def test_bootstrap_persists_non_null_case_study(engine: AsyncEngine):
    settings = _bootstrap_settings()
    async with _bootstrap_client(engine, settings) as client:
        response = await client.post(
            BOOTSTRAP_PATH,
            headers={"Authorization": f"Bearer {VALID_BOOTSTRAP_TOKEN}"},
            json=_bootstrap_payload(
                _content_with_case_study(_bootstrap_case_study("Bootstrap engineer"))
            ),
        )
    assert response.status_code == 200

    session_factory = async_sessionmaker(engine, class_=AsyncSession, expire_on_commit=False)
    async with session_factory() as session:
        stored = (
            await session.execute(
                select(Project.case_study).where(Project.slug == "webchat-ai")
            )
        ).scalar_one()

    assert stored["schemaVersion"] == 1
    assert stored["role"] == "Bootstrap engineer"
    assert stored["architecture"]["diagram"]["alt"] == "Bootstrap diagram"
    assert stored["links"][0]["url"] == "https://example.com/Demo"
    assert stored["outcomes"][0]["evidence"]["status"] == "unverified"


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "snapshot_case_study",
    [None, _bootstrap_case_study("Snapshot-owned")],
    ids=["null", "non-null"],
)
async def test_bootstrap_preserves_existing_cms_case_study(
    engine: AsyncEngine,
    snapshot_case_study: dict[str, Any] | None,
):
    content = _content_with_case_study(snapshot_case_study)
    snapshot_project = next(
        item
        for item in validate_snapshot(content).projects
        if item.slug == "webchat-ai"
    )
    cms_case_study = _bootstrap_case_study("CMS-owned")
    session_factory = async_sessionmaker(engine, class_=AsyncSession, expire_on_commit=False)
    async with session_factory() as session:
        session.add(
            Project(
                slug=snapshot_project.slug,
                title=snapshot_project.title,
                short_description=snapshot_project.description,
                long_description=snapshot_project.longDescription,
                image=snapshot_project.image,
                image_width=snapshot_project.image_width,
                image_height=snapshot_project.image_height,
                image_alt=snapshot_project.imageAlt,
                category=snapshot_project.category,
                tech_stack=list(snapshot_project.techStack),
                status=snapshot_project.status,
                featured=snapshot_project.featured,
                indexable=snapshot_project.indexable,
                display_order=snapshot_project.display_order,
                live_url=snapshot_project.live,
                github_url=snapshot_project.github,
                seo_title=snapshot_project.seoTitle,
                seo_description=snapshot_project.seoDescription,
                case_study=cms_case_study,
            )
        )
        await session.commit()

    before = await _project_business_row(engine, snapshot_project.slug)
    settings = _bootstrap_settings()
    async with _bootstrap_client(engine, settings) as client:
        response = await client.post(
            BOOTSTRAP_PATH,
            headers={"Authorization": f"Bearer {VALID_BOOTSTRAP_TOKEN}"},
            json=_bootstrap_payload(content),
        )
    assert response.status_code == 200

    async with session_factory() as session:
        stored = (
            await session.execute(
                select(Project.case_study).where(Project.slug == snapshot_project.slug)
            )
        ).scalar_one()
    assert stored == cms_case_study
    assert await _project_business_row(engine, snapshot_project.slug) == before


@pytest.mark.asyncio
async def test_bootstrap_preserves_case_study_when_field_is_omitted(engine: AsyncEngine):
    marker = {"schemaVersion": 1, "marker": "admin-authored"}
    session_factory = async_sessionmaker(engine, class_=AsyncSession, expire_on_commit=False)
    async with session_factory() as session:
        session.add(
            Project(
                slug="webchat-ai",
                title="Pre-existing",
                short_description="Pre-existing",
                image="/images/projects/webchat-ai.webp",
                image_width=1200,
                image_height=630,
                image_alt="Pre-existing",
                status="published",
                seo_title="Pre-existing",
                seo_description="Pre-existing",
                case_study=marker,
            )
        )
        await session.commit()

    settings = _bootstrap_settings()
    async with _bootstrap_client(engine, settings) as client:
        response = await client.post(
            BOOTSTRAP_PATH,
            headers={"Authorization": f"Bearer {VALID_BOOTSTRAP_TOKEN}"},
            json=_bootstrap_payload(_content_with_case_study(None, omit=True)),
        )
    assert response.status_code == 200

    async with session_factory() as session:
        stored = (
            await session.execute(
                select(Project.case_study).where(Project.slug == "webchat-ai")
            )
        ).scalar_one()
    assert stored == marker


@pytest.mark.asyncio
async def test_bootstrap_rolls_back_when_seed_fails_after_admin_flush(engine: AsyncEngine):
    settings = _bootstrap_settings()

    async def failing_seed(db: AsyncSession, seed_data: Any) -> None:
        db.add(
            Project(
                slug="seed-failure",
                title="Temporary",
                short_description="Temporary",
                image="/images/projects/seed-failure.webp",
                image_width=1200,
                image_height=630,
                image_alt="Temporary",
                status="published",
                seo_title="Temporary",
                seo_description="Temporary",
                case_study=_bootstrap_case_study("Temporary"),
            )
        )
        await db.flush()
        raise APIError(500, INTERNAL, "Seed failed.")

    with patch("app.routes.admin_bootstrap.seed_content", new=failing_seed):
        async with _bootstrap_client(engine, settings) as client:
            response = await client.post(
                BOOTSTRAP_PATH,
                headers={"Authorization": f"Bearer {VALID_BOOTSTRAP_TOKEN}"},
                json=_bootstrap_payload(_valid_content()),
            )

    assert response.status_code == 500
    assert response.json()["error"]["code"] == INTERNAL

    session_factory = async_sessionmaker(engine, class_=AsyncSession, expire_on_commit=False)
    async with session_factory() as session:
        admin_count = (await session.execute(select(func.count(AdminUser.id)))).scalar_one()
        project_count = (await session.execute(select(func.count(Project.id)))).scalar_one()
    assert admin_count == 0
    assert project_count == 0
