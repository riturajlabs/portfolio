from __future__ import annotations

import logging
from copy import deepcopy
from typing import Any

import pytest
from fastapi.testclient import TestClient

from app import app
from core import startup
from routes import admin
from services import content_api
from services.content_api import ContentAPIError

_SENSITIVE_URL = "https://user:SENSITIVE_MARKER@example.com/x?token=QUERY_TOKEN_MARKER"
_SENSITIVE_MARKERS = ("SENSITIVE_MARKER", "QUERY_TOKEN_MARKER")


def _set_field(payload: dict[str, Any], path: tuple[Any, ...], value: Any) -> None:
    target: Any = payload
    for key in path[:-1]:
        target = target[key]
    target[path[-1]] = value


def _sensitive_validation_error(canonical_payload: dict[str, Any]) -> ContentAPIError:
    payload = deepcopy(canonical_payload)
    _set_field(payload, ("profile", "social", "github"), _SENSITIVE_URL)
    with pytest.raises(ContentAPIError) as exc_info:
        content_api.validate_content_payload(payload)
    return exc_info.value


@pytest.mark.parametrize(
    "path",
    [
        ("profile", "social", "github"),
        ("profile", "social", "linkedin"),
        ("profile", "resume"),
        ("certifications", 0, "credential_url"),
        ("seo", "image"),
        ("seo", "sameAs", 0),
    ],
)
def test_validation_error_redacts_sensitive_url(
    path: tuple[Any, ...], canonical_payload: dict[str, Any]
) -> None:
    payload = deepcopy(canonical_payload)
    _set_field(payload, path, _SENSITIVE_URL)

    with pytest.raises(ContentAPIError) as exc_info:
        content_api.validate_content_payload(payload)

    error = exc_info.value
    message = str(error)
    exposed = f"{message}|{error!r}|{error.args!r}"

    for marker in _SENSITIVE_MARKERS:
        assert marker not in exposed
    assert error.__cause__ is None
    assert error.__suppress_context__ is True
    assert "content API violates the /api/content contract" in message
    assert "1 validation error(s)" in message
    assert f"first location={path[0]}" in message
    assert "type=value_error" in message


def test_validation_error_redacts_unknown_field_name(
    canonical_payload: dict[str, Any],
) -> None:
    payload = deepcopy(canonical_payload)
    payload["SENSITIVE_MARKER"] = "QUERY_TOKEN_MARKER"

    with pytest.raises(ContentAPIError) as exc_info:
        content_api.validate_content_payload(payload)

    error = exc_info.value
    message = str(error)
    exposed = f"{message}|{error!r}|{error.args!r}"

    for marker in _SENSITIVE_MARKERS:
        assert marker not in exposed
    assert error.__cause__ is None
    assert error.__suppress_context__ is True
    assert "first location=unknown" in message
    assert "type=extra_forbidden" in message


def test_semantic_error_does_not_echo_raw_slug(
    canonical_payload: dict[str, Any],
) -> None:
    payload = deepcopy(canonical_payload)
    payload["projects"] = [
        dict(payload["projects"][0], slug="sensitive-marker"),
        dict(payload["projects"][0], slug="sensitive-marker"),
    ]

    with pytest.raises(ContentAPIError) as exc_info:
        content_api.validate_content_payload(payload)

    message = str(exc_info.value)
    assert "sensitive-marker" not in message
    assert "duplicate project slug(s); count=1" in message


def test_fetch_url_guard_error_is_not_chained_to_raw_value(monkeypatch) -> None:
    monkeypatch.setattr(
        content_api.settings,
        "CONTENT_API_URL",
        "https://example.com/api/content?token=QUERY_TOKEN_MARKER",
    )

    with pytest.raises(ContentAPIError) as exc_info:
        content_api.fetch_validated_content()

    error = exc_info.value
    exposed = f"{error!s}|{error!r}|{error.args!r}"
    for marker in _SENSITIVE_MARKERS:
        assert marker not in exposed
    assert error.__cause__ is None
    assert error.__suppress_context__ is True


def test_startup_log_does_not_echo_sensitive_url(
    canonical_payload: dict[str, Any], monkeypatch, caplog
) -> None:
    error = _sensitive_validation_error(canonical_payload)

    def fail(force: bool) -> dict[str, int]:
        raise error

    monkeypatch.setattr(startup, "_ingest", fail)

    with caplog.at_level(logging.ERROR):
        startup._run_ingestion()

    assert "Failed to load knowledge base" in caplog.text
    for marker in _SENSITIVE_MARKERS:
        assert marker not in caplog.text


def test_admin_reingest_error_response_and_log_are_redacted(
    canonical_payload: dict[str, Any], monkeypatch, caplog
) -> None:
    error = _sensitive_validation_error(canonical_payload)

    async def fail() -> dict[str, int]:
        raise error

    monkeypatch.setattr(admin.settings, "ADMIN_TOKEN", "test-admin-token")
    monkeypatch.setattr(admin, "reingest_knowledge_async", fail)

    with caplog.at_level(logging.ERROR):
        response = TestClient(app).post(
            "/admin/reingest", headers={"X-Admin-Token": "test-admin-token"}
        )

    assert response.status_code == 502
    assert response.json() == {"detail": "Knowledge re-ingestion failed."}
    assert "Admin re-ingest failed" in caplog.text
    for marker in _SENSITIVE_MARKERS:
        assert marker not in caplog.text
    for marker in _SENSITIVE_MARKERS:
        assert marker not in response.text
