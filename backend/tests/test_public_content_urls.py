"""Database-independent public content URL contract tests."""
from __future__ import annotations

import hashlib
import json
import logging
from datetime import UTC, datetime
from pathlib import Path
from typing import Any
from unittest.mock import AsyncMock

import pytest
from pydantic import ValidationError
from starlette.requests import Request

from app.routes import content as content_routes
from app.routes.content import _canonical_json, _etag
from app.schemas.content import Content, Project
from app.services.content import (
    InvalidStoredCaseStudyError,
    _case_study,
    _credential_url,
)

REPO_ROOT = Path(__file__).resolve().parents[2]
VECTORS = json.loads(
    (REPO_ROOT / "tests" / "url-contract" / "vectors.json").read_text(encoding="utf-8")
)


def _valid_payload() -> dict[str, Any]:
    return {
        "profile": {
            "name": "Ritu Raj",
            "title": "Developer",
            "resume": "/resume.pdf",
            "social": {
                "github": "https://github.com/riturajlabs",
                "linkedin": "https://linkedin.com/in/riturajlabs",
                "email": "riturajlabs@outlook.com",
            },
        },
        "about": {
            "tag": "About",
            "title": "About me",
            "description": "Developer.",
            "heading": "Hello",
        },
        "projects": [],
        "skills": [],
        "certifications": [
            {
                "title": "Certification",
                "issuer": "Issuer",
                "credential_url": "https://example.com/certificate",
            }
        ],
        "seo": {
            "siteName": "Portfolio",
            "title": "Ritu Raj",
            "description": "Portfolio.",
            "author": "Ritu Raj",
            "image": "https://example.com/og.jpg",
            "imageAlt": "Preview",
            "twitterCard": "summary_large_image",
            "locale": "en_US",
            "type": "website",
            "person": {"name": "Ritu Raj"},
            "sameAs": ["https://github.com/riturajlabs"],
        },
        "meta": {
            "generated_at": datetime(2026, 1, 1, tzinfo=UTC),
            "version": 1,
        },
    }


def _valid_project_payload(**overrides: Any) -> dict[str, Any]:
    return {
        "slug": "historic-project",
        "title": "Historic Project",
        "description": "A project.",
        "image": "/images/projects/historic-project.webp",
        "image_width": 1200,
        "image_height": 800,
        "imageAlt": "Project image",
        "status": "published",
        "seoTitle": "Historic Project",
        "seoDescription": "A project.",
        **overrides,
    }


def _set_field(payload: dict[str, Any], path: tuple[Any, ...], value: Any) -> None:
    target: Any = payload
    for key in path[:-1]:
        target = target[key]
    target[path[-1]] = value


def _get_field(payload: dict[str, Any], path: tuple[Any, ...]) -> Any:
    target: Any = payload
    for key in path:
        target = target[key]
    return target


FIELD_CASES = [
    ("ExternalUrl", ("profile", "social", "github"), False),
    ("ExternalUrl", ("profile", "social", "linkedin"), False),
    ("EmailAddress", ("profile", "social", "email"), False),
    ("ResumeUrl", ("profile", "resume"), False),
    ("ExternalUrl", ("certifications", 0, "credential_url"), True),
    ("ImageUrl", ("seo", "image"), False),
    ("ExternalUrl", ("seo", "sameAs", 0), False),
]


def _accepted_cases() -> list[tuple[str, tuple[Any, ...], dict[str, Any]]]:
    cases: list[tuple[str, tuple[Any, ...], dict[str, Any]]] = []
    for contract, path, _ in FIELD_CASES:
        for vector in VECTORS["contracts"][contract]["accepted"]:
            if isinstance(vector["value"], str):
                cases.append((contract, path, vector))
    return cases


def _rejected_cases() -> list[tuple[str, tuple[Any, ...], dict[str, Any]]]:
    cases: list[tuple[str, tuple[Any, ...], dict[str, Any]]] = []
    for contract, path, optional in FIELD_CASES:
        for vector in VECTORS["contracts"][contract]["rejected"]:
            value = vector["value"]
            if isinstance(value, str) and not (optional and value == ""):
                cases.append((contract, path, vector))
    return cases


def _case_id(case: tuple[str, tuple[Any, ...], dict[str, Any]]) -> str:
    contract, path, vector = case
    return f"{contract}-{'/'.join(str(part) for part in path)}-{vector['reason']}"


@pytest.mark.parametrize("case", _accepted_cases(), ids=_case_id)
def test_accepted_string_vectors_are_canonicalized_by_public_schema(
    case: tuple[str, tuple[Any, ...], dict[str, Any]],
) -> None:
    _, path, vector = case
    value = vector["value"]
    payload = _valid_payload()
    _set_field(payload, path, value)

    content = Content.model_validate(payload)

    assert _get_field(content.model_dump(), path) == vector["normalized"]


@pytest.mark.parametrize("case", _rejected_cases(), ids=_case_id)
def test_rejected_string_vectors_fail_public_schema(
    case: tuple[str, tuple[Any, ...], dict[str, Any]],
) -> None:
    _, path, vector = case
    payload = _valid_payload()
    _set_field(payload, path, vector["value"])

    with pytest.raises(ValidationError):
        Content.model_validate(payload)


def test_invalid_optional_credential_url_is_omitted_by_public_assembly(
    caplog: pytest.LogCaptureFixture,
) -> None:
    assert (
        _credential_url("Certification", "HTTPS://EXAMPLE.COM/certificate")
        == "https://example.com/certificate"
    )
    assert _credential_url("Certification", None) is None
    assert _credential_url("Certification", "") is None

    caplog.clear()
    assert _credential_url("Certification", "javascript:alert(1)") is None
    assert _credential_url("Certification", "https://example.com/a b") is None
    assert "public_credential_url_invalid" in caplog.text
    assert "javascript:alert(1)" not in caplog.text


def test_valid_noncanonical_values_are_canonicalized_before_etag() -> None:
    payload = _valid_payload()
    raw_values = {
        ("profile", "resume"): "HTTPS://EXAMPLE.COM/resume",
        ("profile", "social", "github"): "HTTPS://EXAMPLE.COM/a?b=1#c",
        ("profile", "social", "linkedin"): "HTTPS://LINKEDIN.COM/in/x",
        ("certifications", 0, "credential_url"): "HTTPS://EXAMPLE.COM/certificate",
        ("seo", "image"): "HTTPS://CDN.EXAMPLE.COM/og.jpg",
        ("seo", "sameAs", 0): "HTTPS://EXAMPLE.COM/a?b=1#c",
    }
    for path, value in raw_values.items():
        _set_field(payload, path, value)

    content = Content.model_validate(payload)
    body = _canonical_json(content)

    normalized_values = {
        "https://example.com/resume",
        "https://example.com/a?b=1#c",
        "https://linkedin.com/in/x",
        "https://example.com/certificate",
        "https://cdn.example.com/og.jpg",
    }
    for value in raw_values.values():
        assert value.encode("utf-8") not in body
    for value in normalized_values:
        assert value.encode("utf-8") in body
    assert _etag(body) == f'"{hashlib.sha256(body).hexdigest()}"'


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        (
            "https://stayora-cuh3.onrender.com",
            "https://stayora-cuh3.onrender.com/",
        ),
        (
            "https://ritu-scientific-calculator.netlify.app",
            "https://ritu-scientific-calculator.netlify.app/",
        ),
    ],
)
def test_public_project_schema_canonicalizes_historic_live_urls(
    raw: str, expected: str
) -> None:
    project = Project.model_validate(
        _valid_project_payload(live=raw)
    )

    assert project.live == expected


@pytest.mark.parametrize("field", ["live", "github"])
@pytest.mark.parametrize(("raw", "expected"), [(None, None), ("", None)])
def test_public_project_optional_urls_preserve_empty_semantics(
    field: str, raw: str | None, expected: str | None
) -> None:
    project = Project.model_validate(_valid_project_payload(**{field: raw}))

    assert getattr(project, field) == expected


@pytest.mark.parametrize("field", ["live", "github"])
@pytest.mark.parametrize("value", ["#", "javascript:alert(1)"])
def test_public_project_rejects_invalid_optional_urls(field: str, value: str) -> None:
    with pytest.raises(ValidationError):
        Project.model_validate(_valid_project_payload(**{field: value}))


def test_public_project_serializes_an_omitted_case_study_as_null() -> None:
    payload = _valid_payload()
    payload["projects"] = [_valid_project_payload()]

    serialized = json.loads(_canonical_json(Content.model_validate(payload)))

    assert serialized["projects"][0]["caseStudy"] is None


def test_stored_case_study_null_and_valid_values_are_preserved() -> None:
    assert _case_study("sample", None) is None

    case_study = _case_study("sample", {"schemaVersion": 1, "role": "Engineer"})

    assert case_study is not None
    assert case_study.role == "Engineer"


def test_invalid_stored_case_study_is_not_converted_to_null() -> None:
    with pytest.raises(InvalidStoredCaseStudyError) as exc_info:
        _case_study(
            "sample",
            {"schemaVersion": 2, "role": "Sensitive persisted value"},
        )

    assert exc_info.value.slug == "sample"
    assert exc_info.value.error_count > 0
    assert "Sensitive persisted value" not in str(exc_info.value)


@pytest.mark.asyncio
async def test_invalid_stored_case_study_returns_generic_public_error(
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    async def fail(_session: object) -> Content:
        raise InvalidStoredCaseStudyError("broken-project", 2)

    monkeypatch.setattr(content_routes, "load_content", fail)
    request = Request(
        {
            "type": "http",
            "method": "GET",
            "path": "/api/content",
            "headers": [],
        }
    )

    with caplog.at_level(logging.ERROR, logger="app.content"):
        response = await content_routes.content(request, None, AsyncMock())

    assert response.status_code == 500
    assert json.loads(response.body) == {"detail": "Internal server error."}
    assert "broken-project" not in response.body.decode("utf-8")
    invalid_events = [
        record
        for record in caplog.records
        if record.getMessage() == "public_case_study_invalid"
    ]
    assert len(invalid_events) == 1
    assert invalid_events[0].slug == "broken-project"
    assert invalid_events[0].errors == 2
