"""AI content client URL contract parity tests."""
from __future__ import annotations

import json
from collections.abc import Callable
from copy import deepcopy
from pathlib import Path
from typing import Any

import pytest
from pydantic import ValidationError

from services.content_api import (
    ContentAPIError,
    Project,
    validate_content_payload,
)
from services.url_contract import (
    is_email_address,
    is_email_href,
    is_external_url,
    is_generic_href,
    is_image_url,
    is_project_slug,
    is_resume_url,
    normalize_email_address,
    normalize_email_href,
    normalize_external_url,
    normalize_generic_href,
    normalize_image_url,
    normalize_project_slug,
    normalize_resume_url,
)

REPO_ROOT = Path(__file__).resolve().parents[2]
VECTORS = json.loads(
    (REPO_ROOT / "tests" / "url-contract" / "vectors.json").read_text(encoding="utf-8")
)
PREDICATES: dict[str, Callable[[Any], bool]] = {
    "ExternalUrl": is_external_url,
    "ImageUrl": is_image_url,
    "ProjectSlug": is_project_slug,
    "ResumeUrl": is_resume_url,
    "GenericHref": is_generic_href,
    "EmailAddress": is_email_address,
    "EmailHref": is_email_href,
}
NORMALIZERS: dict[str, Callable[[Any], Any]] = {
    "ExternalUrl": normalize_external_url,
    "ImageUrl": normalize_image_url,
    "ProjectSlug": normalize_project_slug,
    "ResumeUrl": normalize_resume_url,
    "GenericHref": normalize_generic_href,
    "EmailAddress": normalize_email_address,
    "EmailHref": normalize_email_href,
}

FIELD_CASES = [
    ("ExternalUrl", ("profile", "social", "github"), False),
    ("ExternalUrl", ("profile", "social", "linkedin"), False),
    ("EmailAddress", ("profile", "social", "email"), False),
    ("ResumeUrl", ("profile", "resume"), False),
    ("ExternalUrl", ("certifications", 0, "credential_url"), True),
    ("ImageUrl", ("seo", "image"), False),
    ("ExternalUrl", ("seo", "sameAs", 0), False),
]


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


def _predicate_cases() -> list[tuple[str, bool, Any, str]]:
    cases: list[tuple[str, bool, Any, str]] = []
    for contract in PREDICATES:
        for expected, outcome in ((True, "accepted"), (False, "rejected")):
            for vector in VECTORS["contracts"][contract][outcome]:
                cases.append((contract, expected, vector["value"], vector["reason"]))
    return cases


def _normalizer_cases() -> list[tuple[str, Any, Any, str]]:
    cases: list[tuple[str, Any, Any, str]] = []
    for contract in NORMALIZERS:
        for vector in VECTORS["contracts"][contract]["accepted"]:
            cases.append(
                (contract, vector["value"], vector["normalized"], vector["reason"])
            )
    return cases


def _fixture_cases() -> list[tuple[str, tuple[Any, ...], Any, bool, Any, str]]:
    cases: list[tuple[str, tuple[Any, ...], Any, bool, Any, str]] = []
    for contract, path, optional in FIELD_CASES:
        for outcome, expected in (("accepted", True), ("rejected", False)):
            for vector in VECTORS["contracts"][contract][outcome]:
                value = vector["value"]
                if not isinstance(value, str) or (optional and value == ""):
                    continue
                cases.append(
                    (
                        contract,
                        path,
                        value,
                        expected,
                        vector.get("normalized"),
                        f"{outcome}-{vector['reason']}",
                    )
                )
    return cases


def _predicate_case_id(case: tuple[str, bool, Any, str]) -> str:
    contract, expected, _, reason = case
    return f"{contract}-{'accept' if expected else 'reject'}-{reason}"


def _normalizer_case_id(case: tuple[str, Any, Any, str]) -> str:
    contract, _, _, reason = case
    return f"{contract}-normalize-{reason}"


def _fixture_case_id(case: tuple[str, tuple[Any, ...], Any, bool, Any, str]) -> str:
    contract, path, _, _, _, reason = case
    return f"{contract}-{'/'.join(str(part) for part in path)}-{reason}"


@pytest.mark.parametrize("case", _predicate_cases(), ids=_predicate_case_id)
def test_ai_url_contract_matches_shared_vectors(
    case: tuple[str, bool, Any, str],
) -> None:
    contract, expected, value, _ = case

    assert PREDICATES[contract](value) is expected


@pytest.mark.parametrize("case", _normalizer_cases(), ids=_normalizer_case_id)
def test_ai_url_normalizers_match_shared_vectors(
    case: tuple[str, Any, Any, str],
) -> None:
    contract, value, expected, _ = case

    assert NORMALIZERS[contract](value) == expected


@pytest.mark.parametrize("case", _fixture_cases(), ids=_fixture_case_id)
def test_ai_content_fields_match_shared_vector_outcomes(
    case: tuple[str, tuple[Any, ...], Any, bool, Any, str],
    canonical_payload: dict[str, Any],
) -> None:
    _, path, value, expected, normalized, _ = case
    payload = deepcopy(canonical_payload)
    _set_field(payload, path, value)

    if not expected:
        with pytest.raises((ContentAPIError, ValidationError)):
            validate_content_payload(payload)
        return

    content = validate_content_payload(payload)

    assert _get_field(content.model_dump(), path) == normalized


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
def test_ai_project_schema_canonicalizes_historic_live_urls(
    raw: str, expected: str
) -> None:
    project = Project.model_validate(
        _valid_project_payload(live=raw)
    )

    assert project.live == expected


@pytest.mark.parametrize("field", ["live", "github"])
@pytest.mark.parametrize(("raw", "expected"), [(None, None), ("", None)])
def test_ai_project_optional_urls_preserve_empty_semantics(
    field: str, raw: str | None, expected: str | None
) -> None:
    project = Project.model_validate(_valid_project_payload(**{field: raw}))

    assert getattr(project, field) == expected


@pytest.mark.parametrize("field", ["live", "github"])
@pytest.mark.parametrize("value", ["#", "javascript:alert(1)"])
def test_ai_project_rejects_invalid_optional_urls(field: str, value: str) -> None:
    with pytest.raises(ValidationError):
        Project.model_validate(_valid_project_payload(**{field: value}))
