"""Vercel contact identity assertions and strict-mode behavior."""

from __future__ import annotations

import hashlib
import hmac
import json
import time
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from fastapi import FastAPI, HTTPException
from httpx import ASGITransport, AsyncClient
from starlette.requests import Request

from app.config import Settings
from app.db.session import get_session
from app.rate_limit import FixedWindowLimiter
from app.routes import contact as contact_routes
from app.security import contact_edge_identity as identity
from app.security.contact_edge_identity import (
    CONTACT_EDGE_CLIENT_IP_HEADER,
    CONTACT_EDGE_KEY_ID_HEADER,
    CONTACT_EDGE_MAX_AGE_SECONDS,
    CONTACT_EDGE_NONCE_HEADER,
    CONTACT_EDGE_SIGNATURE_HEADER,
    CONTACT_EDGE_TIMESTAMP_HEADER,
    CONTACT_EDGE_VERSION_HEADER,
    require_contact_client_ip,
    verify_contact_edge_identity,
)

ROOT = Path(__file__).resolve().parents[2]
VECTOR = json.loads(
    (ROOT / "tests" / "contact-edge-identity" / "vectors.json").read_text(
        encoding="utf-8"
    )
)


def _settings(
    keys: dict[str, str] | None = None,
    *,
    strict: bool = True,
) -> SimpleNamespace:
    return SimpleNamespace(
        CONTACT_REQUIRE_SIGNED_EDGE_IDENTITY=strict,
        contact_edge_signing_keys=keys or {},
    )


def _headers(
    *,
    client_ip: str = "203.0.113.7",
    key_id: str = "test-key-1",
    timestamp: int = 1_796_083_200,
    nonce: str = "AAECAwQFBgcICQoLDA0ODw",
    secret: str = VECTOR["secret"],
) -> dict[str, str]:
    payload = "\n".join(
        (
            "contact-edge-v1",
            key_id,
            client_ip,
            str(timestamp),
            "POST",
            "/api/contact",
            nonce,
        )
    )
    signature = hmac.new(
        secret.encode("utf-8"), payload.encode("utf-8"), hashlib.sha256
    ).hexdigest()
    return {
        CONTACT_EDGE_VERSION_HEADER: "1",
        CONTACT_EDGE_KEY_ID_HEADER: key_id,
        CONTACT_EDGE_CLIENT_IP_HEADER: client_ip,
        CONTACT_EDGE_TIMESTAMP_HEADER: str(timestamp),
        CONTACT_EDGE_NONCE_HEADER: nonce,
        CONTACT_EDGE_SIGNATURE_HEADER: signature,
    }


def _request(
    headers: dict[str, str] | None = None,
    *,
    peer: tuple[str, int] | None = ("10.0.0.1", 443),
    method: str = "POST",
    path: str = "/api/contact",
) -> Request:
    return Request(
        {
            "type": "http",
            "http_version": "1.1",
            "method": method,
            "scheme": "https",
            "path": path,
            "raw_path": path.encode("ascii"),
            "query_string": b"",
            "headers": [
                (name.encode("latin-1"), value.encode("latin-1"))
                for name, value in (headers or {}).items()
            ],
            "client": peer,
        }
    )


def _clear_replay_cache(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(identity, "_SEEN_NONCES", {})


def test_shared_signature_vector_is_accepted(monkeypatch: pytest.MonkeyPatch) -> None:
    _clear_replay_cache(monkeypatch)
    settings = _settings({VECTOR["key_id"]: VECTOR["secret"]})
    request = _request(
        {
            CONTACT_EDGE_VERSION_HEADER: "1",
            CONTACT_EDGE_KEY_ID_HEADER: VECTOR["key_id"],
            CONTACT_EDGE_CLIENT_IP_HEADER: VECTOR["client_ip"],
            CONTACT_EDGE_TIMESTAMP_HEADER: VECTOR["timestamp"],
            CONTACT_EDGE_NONCE_HEADER: VECTOR["nonce"],
            CONTACT_EDGE_SIGNATURE_HEADER: VECTOR["signature"],
        }
    )

    assert (
        verify_contact_edge_identity(
            request, settings, now=int(VECTOR["timestamp"]) + 10
        )
        == VECTOR["client_ip"]
    )


def test_invalid_and_missing_signatures_are_rejected(monkeypatch: pytest.MonkeyPatch) -> None:
    _clear_replay_cache(monkeypatch)
    settings = _settings({VECTOR["key_id"]: VECTOR["secret"]})
    headers = _headers(timestamp=1_796_083_200)
    headers[CONTACT_EDGE_SIGNATURE_HEADER] = "0" * 64

    assert verify_contact_edge_identity(
        _request(headers), settings, now=1_796_083_210
    ) is None
    assert verify_contact_edge_identity(
        _request({}), settings, now=1_796_083_210
    ) is None


def test_expired_timestamp_is_rejected(monkeypatch: pytest.MonkeyPatch) -> None:
    _clear_replay_cache(monkeypatch)
    timestamp = 1_796_083_200
    request = _request(_headers(timestamp=timestamp))

    assert (
        verify_contact_edge_identity(
            request,
            _settings({VECTOR["key_id"]: VECTOR["secret"]}),
            now=timestamp + CONTACT_EDGE_MAX_AGE_SECONDS + 1,
        )
        is None
    )


@pytest.mark.parametrize(
    ("method", "path"),
    [("GET", "/api/contact"), ("POST", "/api/contact/"), ("POST", "/api/github")],
)
def test_wrong_method_or_path_is_rejected(
    monkeypatch: pytest.MonkeyPatch, method: str, path: str
) -> None:
    _clear_replay_cache(monkeypatch)
    timestamp = 1_796_083_200

    assert (
        verify_contact_edge_identity(
            _request(_headers(timestamp=timestamp), method=method, path=path),
            _settings({VECTOR["key_id"]: VECTOR["secret"]}),
            now=timestamp,
        )
        is None
    )


def test_unknown_key_id_and_missing_backend_secret_are_rejected(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _clear_replay_cache(monkeypatch)
    timestamp = 1_796_083_200
    request = _request(_headers(timestamp=timestamp))

    assert (
        verify_contact_edge_identity(request, _settings({"other-key": VECTOR["secret"]}), now=timestamp)
        is None
    )
    assert verify_contact_edge_identity(request, _settings(), now=timestamp) is None


def test_legacy_spoofed_headers_cannot_override_verified_identity(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _clear_replay_cache(monkeypatch)
    timestamp = 1_796_083_200
    headers = {
        **_headers(timestamp=timestamp),
        "cf-connecting-ip": "198.51.100.90",
        "x-forwarded-for": "198.51.100.91",
        "x-real-ip": "198.51.100.92",
    }

    assert (
        verify_contact_edge_identity(
            _request(headers),
            _settings({VECTOR["key_id"]: VECTOR["secret"]}),
            now=timestamp,
        )
        == VECTOR["client_ip"]
    )


def test_replayed_nonce_is_rejected(monkeypatch: pytest.MonkeyPatch) -> None:
    _clear_replay_cache(monkeypatch)
    timestamp = 1_796_083_200
    request = _request(_headers(timestamp=timestamp))
    settings = _settings({VECTOR["key_id"]: VECTOR["secret"]})

    assert verify_contact_edge_identity(request, settings, now=timestamp) is not None
    assert verify_contact_edge_identity(request, settings, now=timestamp + 1) is None


@pytest.mark.parametrize(
    ("first_now", "replay_now"),
    [
        (1_796_083_200, 1_796_083_260),
        (1_796_083_140, 1_796_083_260),
    ],
)
def test_replay_is_rejected_through_entire_timestamp_validity_window(
    monkeypatch: pytest.MonkeyPatch,
    first_now: int,
    replay_now: int,
) -> None:
    _clear_replay_cache(monkeypatch)
    timestamp = 1_796_083_200
    request = _request(_headers(timestamp=timestamp))
    settings = _settings({VECTOR["key_id"]: VECTOR["secret"]})

    assert verify_contact_edge_identity(request, settings, now=first_now) is not None
    assert verify_contact_edge_identity(request, settings, now=replay_now) is None


def test_replay_cache_capacity_fails_closed(monkeypatch: pytest.MonkeyPatch) -> None:
    _clear_replay_cache(monkeypatch)
    monkeypatch.setattr(identity, "_MAX_REPLAY_ENTRIES", 1)
    timestamp = 1_796_083_200
    settings = _settings({VECTOR["key_id"]: VECTOR["secret"]})

    assert (
        verify_contact_edge_identity(
            _request(_headers(timestamp=timestamp)), settings, now=timestamp
        )
        is not None
    )
    assert (
        verify_contact_edge_identity(
            _request(
                _headers(
                    timestamp=timestamp,
                    nonce="AQECAwQFBgcICQoLDA0ODw",
                )
            ),
            settings,
            now=timestamp,
        )
        is None
    )


async def test_strict_direct_origin_request_is_rejected_before_database(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _clear_replay_cache(monkeypatch)
    settings = _settings({VECTOR["key_id"]: VECTOR["secret"]})
    monkeypatch.setattr(identity, "get_settings", lambda: settings)
    app = FastAPI()
    app.include_router(contact_routes.router)

    async def forbidden_session():
        raise AssertionError("database dependency must not run for invalid identity")

    app.dependency_overrides[get_session] = forbidden_session

    async def run() -> int:
        async with AsyncClient(
            transport=ASGITransport(app=app), base_url="https://testserver"
        ) as client:
            response = await client.post(
                "/api/contact",
                headers={
                    "cf-connecting-ip": "198.51.100.90",
                    "x-forwarded-for": "198.51.100.91",
                    "x-real-ip": "198.51.100.92",
                },
                json={
                    "name": "Test Sender",
                    "email": "sender@example.com",
                    "message": "A test message with enough characters.",
                },
            )
            return response.status_code

    assert await run() == 403


async def test_valid_signed_contact_request_uses_verified_identity(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _clear_replay_cache(monkeypatch)
    timestamp = int(time.time())
    settings = _settings({VECTOR["key_id"]: VECTOR["secret"]})
    monkeypatch.setattr(identity, "get_settings", lambda: settings)
    monkeypatch.setattr(
        contact_routes,
        "limiter",
        FixedWindowLimiter(limit=5, window_seconds=60),
    )
    monkeypatch.setattr(
        contact_routes,
        "client_ip_hash",
        lambda client_ip: f"hash:{client_ip}",
    )
    record = SimpleNamespace(id="contact-test-id")
    create_message = AsyncMock(return_value=record)
    send_via_resend = AsyncMock()
    mark_delivery = AsyncMock()
    monkeypatch.setattr(contact_routes.contact_service, "create_message", create_message)
    monkeypatch.setattr(contact_routes.contact_service, "send_via_resend", send_via_resend)
    monkeypatch.setattr(contact_routes.contact_service, "mark_delivery", mark_delivery)

    async def fake_session():
        yield object()

    app = FastAPI()
    app.include_router(contact_routes.router)
    app.dependency_overrides[get_session] = fake_session

    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="https://testserver"
    ) as client:
        response = await client.post(
            "/api/contact",
            headers=_headers(timestamp=timestamp),
            json={
                "name": "Test Sender",
                "email": "sender@example.com",
                "message": "A test message with enough characters.",
            },
        )

    assert response.status_code == 200
    assert response.json() == {
        "success": True,
        "message": "Message sent successfully.",
    }
    assert create_message.await_args.kwargs["source_ip_hash"] == "hash:203.0.113.7"
    assert send_via_resend.await_count == 1
    assert mark_delivery.await_count == 1


def test_transition_mode_uses_only_socket_peer(monkeypatch: pytest.MonkeyPatch) -> None:
    settings = _settings(strict=False)
    monkeypatch.setattr(identity, "get_settings", lambda: settings)
    headers = {
        **_headers(timestamp=1_796_083_200),
        "cf-connecting-ip": "198.51.100.90",
        "x-forwarded-for": "198.51.100.91",
        "x-real-ip": "198.51.100.92",
    }

    assert require_contact_client_ip(
        _request(headers, peer=("10.0.0.2", 443))
    ) == "10.0.0.2"
    with pytest.raises(HTTPException) as raised:
        require_contact_client_ip(_request(headers, peer=None))
    assert raised.value.status_code == 403


def test_verified_clients_behind_one_proxy_get_separate_limiter_buckets(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _clear_replay_cache(monkeypatch)
    timestamp = int(time.time())
    settings = _settings({VECTOR["key_id"]: VECTOR["secret"]})
    monkeypatch.setattr(identity, "get_settings", lambda: settings)
    limiter = FixedWindowLimiter(limit=1, window_seconds=60)
    first = require_contact_client_ip(
        _request(_headers(client_ip="203.0.113.7", timestamp=timestamp), peer=("10.0.0.1", 1))
    )
    second = require_contact_client_ip(
        _request(
            _headers(
                client_ip="203.0.113.8",
                timestamp=timestamp,
                nonce="AQECAwQFBgcICQoLDA0ODw",
            ),
            peer=("10.0.0.1", 2),
        )
    )
    repeat = require_contact_client_ip(
        _request(
            _headers(
                client_ip="203.0.113.7",
                timestamp=timestamp,
                nonce="AgECAwQFBgcICQoLDA0ODw",
            ),
            peer=("10.0.0.1", 3),
        )
    )

    assert first == "203.0.113.7"
    assert second == "203.0.113.8"
    assert repeat == first
    assert limiter.check(first).allowed is True
    assert limiter.check(second).allowed is True
    assert limiter.check(repeat).allowed is False


def test_contact_edge_signing_keys_are_validated_without_echoing_values() -> None:
    empty_settings = Settings(
        DATABASE_URL="postgresql://user@localhost/db",
        CONTACT_EDGE_SIGNING_KEYS="",
    )
    secret_sentinel = "CONTACT_EDGE_SECRET_SENTINEL_123456"
    settings = Settings(
        DATABASE_URL="postgresql://user@localhost/db",
        CONTACT_EDGE_SIGNING_KEYS=json.dumps({"key-1": VECTOR["secret"]}),
    )

    assert empty_settings.contact_edge_signing_keys == {}
    assert settings.contact_edge_signing_keys == {"key-1": VECTOR["secret"]}
    with pytest.raises(ValueError, match="CONTACT_EDGE_SIGNING_KEYS") as raised:
        Settings(
            DATABASE_URL="postgresql://user@localhost/db",
            CONTACT_EDGE_SIGNING_KEYS=json.dumps({"invalid key": secret_sentinel}),
        )
    assert secret_sentinel not in str(raised.value)


@pytest.mark.parametrize("environment", ["production", "staging"])
def test_non_development_requires_strict_contact_identity(
    environment: str,
) -> None:
    base = {
        "DATABASE_URL": "postgresql://user@localhost/db",
        "ENVIRONMENT": environment,
    }

    with pytest.raises(ValueError, match="CONTACT_REQUIRE_SIGNED_EDGE_IDENTITY"):
        Settings(**base)

    with pytest.raises(ValueError, match="CONTACT_EDGE_SIGNING_KEYS"):
        Settings(
            **base,
            CONTACT_REQUIRE_SIGNED_EDGE_IDENTITY=True,
        )

    settings = Settings(
        **base,
        CONTACT_REQUIRE_SIGNED_EDGE_IDENTITY=True,
        CONTACT_EDGE_SIGNING_KEYS=json.dumps({"key-1": VECTOR["secret"]}),
    )
    assert settings.CONTACT_REQUIRE_SIGNED_EDGE_IDENTITY is True
    assert settings.contact_edge_signing_keys == {"key-1": VECTOR["secret"]}

