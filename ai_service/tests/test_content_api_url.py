"""Tests for the AI service's exact CONTENT_API_URL endpoint contract."""
from __future__ import annotations

import httpx
import pytest

from config.settings import validate_content_api_url
from services import content_api
from services.content_api import ContentAPIError


@pytest.mark.parametrize(
    "value",
    [
        "https://example.com/api/content",
        "http://127.0.0.1:8001/api/content",
    ],
)
def test_validator_accepts_canonical_endpoint(value: str) -> None:
    assert validate_content_api_url(value) == value


@pytest.mark.parametrize(
    "value",
    [
        "https://example.com",
        "https://example.com/other",
        "https://example.com/api/content?token=SENSITIVE_MARKER",
        "https://example.com/api/content#fragment",
        "https://user:pass@example.com/api/content",
        "http://user:pa/ss@example.com/api/content",
        "//example.com/api/content",
        " https://example.com/api/content",
        "https://example.com/api/content ",
        "https://example.com\t/api/content",
        "https://example.com:65536/api/content",
        "https://example.com:abc/api/content",
        "ftp://example.com/api/content",
        "file:///api/content",
    ],
)
def test_validator_rejects_non_endpoint_without_echoing_value(value: str) -> None:
    with pytest.raises(ValueError) as excinfo:
        validate_content_api_url(value)

    message = str(excinfo.value)
    assert "/api/content" in message
    assert "SENSITIVE_MARKER" not in message
    assert "user:pass" not in message
    assert "user:pa/ss" not in message


def test_fetch_guards_config_before_any_request(monkeypatch) -> None:
    monkeypatch.setattr(content_api.settings, "CONTENT_API_URL", "https://example.com")

    def fail_if_called(request):
        raise AssertionError("request must not be made for an invalid endpoint")

    client = httpx.Client(transport=httpx.MockTransport(fail_if_called))

    with pytest.raises(ContentAPIError, match="CONTENT_API_URL"):
        content_api.fetch_validated_content(client)


def test_fetch_converts_invalid_url_errors_to_safe_content_api_error(monkeypatch) -> None:
    monkeypatch.setattr(
        content_api.settings, "CONTENT_API_URL", "https://example.com/api/content"
    )

    def fail_with_invalid_url(request):
        raise httpx.InvalidURL("SENSITIVE_MARKER")

    client = httpx.Client(transport=httpx.MockTransport(fail_with_invalid_url))

    with pytest.raises(ContentAPIError) as excinfo:
        content_api.fetch_validated_content(client)

    message = str(excinfo.value)
    assert "content API unreachable" in message
    assert "SENSITIVE_MARKER" not in message
    assert excinfo.value.__cause__ is None
    assert excinfo.value.__suppress_context__ is True
