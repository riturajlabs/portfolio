"""Database-independent backend tests for the shared URL contract.

The accepted/rejected vectors come from the generated JSON export of
`tests/url-contract/vectors.mjs`; the JavaScript test suite asserts that the
fixture stays synchronized with the authoritative JS vectors. No test here
touches a database. Run this file with `python3 -m pytest --noconftest
tests/test_url_contract.py`; normal pytest collection loads
`backend/tests/conftest.py`, which requires a database.
"""

from __future__ import annotations

import json
from copy import deepcopy
from pathlib import Path
from typing import Any

import pytest
from pydantic import ValidationError

from app.schemas.admin_content import (
    CertificationCreateIn,
    CertificationUpdateIn,
    ProfileUpdateIn,
    ProjectCreateIn,
    ProjectUpdateIn,
)
from app.schemas.content import CaseStudy
from app.schemas.url_contract import (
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
from app.services.seed import SeedError, validate_snapshot

REPO_ROOT = Path(__file__).resolve().parents[2]
VECTORS = json.loads(
    (REPO_ROOT / "tests" / "url-contract" / "vectors.json").read_text(encoding="utf-8")
)
UNDEFINED_VECTOR = object()
UNDEFINED_VECTOR_MARKER = {"$undefined": True}
SNAPSHOT_PATH = REPO_ROOT / ".cache" / "content-snapshot.json"


def decode_vector_value(value: Any) -> Any:
    if isinstance(value, dict) and value == UNDEFINED_VECTOR_MARKER:
        return UNDEFINED_VECTOR
    return value


PREDICATES = {
    "ExternalUrl": is_external_url,
    "ImageUrl": is_image_url,
    "ProjectSlug": is_project_slug,
    "ResumeUrl": is_resume_url,
    "GenericHref": is_generic_href,
    "EmailAddress": is_email_address,
    "EmailHref": is_email_href,
}
NORMALIZERS = {
    "ExternalUrl": normalize_external_url,
    "ImageUrl": normalize_image_url,
    "ProjectSlug": normalize_project_slug,
    "ResumeUrl": normalize_resume_url,
    "GenericHref": normalize_generic_href,
    "EmailAddress": normalize_email_address,
    "EmailHref": normalize_email_href,
}


@pytest.mark.parametrize("name", VECTORS["contractNames"])
def test_accepts_every_shared_vector(name: str) -> None:
    accepted = VECTORS["contracts"][name]["accepted"]
    assert accepted, f"{name} has no accepted vectors"
    for vector in accepted:
        value = decode_vector_value(vector.get("value"))
        label = f"{name} accepted {value!r} ({vector['reason']})"
        assert PREDICATES[name](value) is True, label
        assert NORMALIZERS[name](value) == vector["normalized"], label


@pytest.mark.parametrize("name", VECTORS["contractNames"])
def test_rejects_every_shared_vector(name: str) -> None:
    rejected = VECTORS["contracts"][name]["rejected"]
    assert rejected, f"{name} has no rejected vectors"
    for vector in rejected:
        value = decode_vector_value(vector.get("value"))
        label = f"{name} rejected {value!r} ({vector['reason']})"
        assert PREDICATES[name](value) is False, label


def test_undefined_vectors_are_explicit_and_distinct_from_null() -> None:
    address_rejected = VECTORS["contracts"]["EmailAddress"]["rejected"]
    href_rejected = VECTORS["contracts"]["EmailHref"]["rejected"]
    address_undefined = [
        vector
        for vector in address_rejected
        if vector["reason"] == "undefined bare email"
    ]
    href_undefined = [
        vector for vector in href_rejected if vector["reason"] == "undefined email href"
    ]

    assert len(address_undefined) == 1
    assert len(href_undefined) == 1
    assert address_undefined[0]["value"] == UNDEFINED_VECTOR_MARKER
    assert href_undefined[0]["value"] == UNDEFINED_VECTOR_MARKER
    assert decode_vector_value(address_undefined[0]["value"]) is UNDEFINED_VECTOR
    assert is_email_address(None) is False
    assert is_email_href(None) is False


def test_slug_length_boundaries_match_the_shared_vectors() -> None:
    assert len(VECTORS["maxLengthSlug"]) == 80
    assert len(VECTORS["tooLongSlug"]) == 81
    assert is_project_slug(VECTORS["maxLengthSlug"]) is True
    assert is_project_slug(VECTORS["tooLongSlug"]) is False


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("https://example.com", "https://example.com/"),
        ("HTTPS://EXAMPLE.COM", "https://example.com/"),
        ("HTTPS://EXAMPLE.COM/a?b=1#c", "https://example.com/a?b=1#c"),
        ("https://[::1]:4173/demo", "https://[::1]:4173/demo"),
        ("http://localhost:4173/demo", "http://localhost:4173/demo"),
        ("https://Example.COM./Path?q=1#F", "https://example.com./Path?q=1#F"),
        ("HTTP://localhost:9000/media/a.webp", "http://localhost:9000/media/a.webp"),
    ],
)
def test_canonicalization_subset(raw: str, expected: str) -> None:
    assert normalize_external_url(raw) == expected
    assert normalize_image_url(raw) == expected
    assert normalize_resume_url(raw) == expected


def test_fragment_and_internal_path_contracts_stay_distinct() -> None:
    assert normalize_generic_href("#projects") == "#projects"
    assert is_external_url("#projects") is False
    assert is_generic_href("#") is False
    assert is_external_url("#") is False
    assert normalize_resume_url("/api/resume") == "/api/resume"
    assert is_resume_url("//api/resume") is False


def test_bare_email_addresses_are_validated_without_mailto() -> None:
    assert normalize_email_address("riturajlabs@outlook.com") == "riturajlabs@outlook.com"
    assert is_email_address("mailto:riturajlabs@outlook.com") is False
    assert is_email_href("mailto:riturajlabs@outlook.com") is True
    assert normalize_email_href("https://example.com/contact") is None


@pytest.mark.parametrize(
    "value",
    [
        "a@example.com?subject=x",
        "a@example.com#frag",
        "a/b@example.com",
        "mailto:a@example.com?subject=x#frag",
    ],
)
def test_email_contract_rejects_query_fragment_and_slash_injected_values(value: str) -> None:
    assert is_email_address(value) is False
    assert normalize_email_address(value) is None
    assert is_email_href(value) is False
    assert normalize_email_href(value) is None


def _project_payload(**overrides: Any) -> dict[str, Any]:
    payload: dict[str, Any] = {
        "title": "WebChat AI",
        "short_description": "A full-stack conversational AI project.",
        "image": "/images/projects/webchat-ai.webp",
        "image_width": 1200,
        "image_height": 630,
        "image_alt": "WebChat AI dashboard",
        "seo_title": "WebChat AI",
        "seo_description": "A full-stack conversational AI project.",
    }
    payload.update(overrides)
    return payload


@pytest.mark.parametrize("field", ["live_url", "github_url"])
def test_project_create_normalizes_external_urls(field: str) -> None:
    project = ProjectCreateIn.model_validate(_project_payload(**{field: "HTTPS://EXAMPLE.COM"}))
    assert getattr(project, field) == "https://example.com/"


@pytest.mark.parametrize(
    "value",
    [
        "https://",
        "https://user:pass@example.com/x",
        "https://example.com/%5Cevil",
        "https://example.com/x y",
        "https://example.com/x\u0000y",
        "https://example.com/x\"onclick=\"alert(1)",
        "#",
        "//example.com/x",
        "javascript:alert(1)",
    ],
)
def test_project_create_rejects_unsafe_external_urls(value: str) -> None:
    with pytest.raises(ValidationError):
        ProjectCreateIn.model_validate(_project_payload(live_url=value))


@pytest.mark.parametrize("value", [None, ""])
def test_optional_external_url_empty_shape(value: str | None) -> None:
    project = ProjectCreateIn.model_validate(_project_payload(live_url=value))
    assert project.live_url is None


@pytest.mark.parametrize(
    "image",
    [
        "/images/projects/--.webp",
        "/images/projects/-webchat.webp",
        "/images/projects/webchat-.webp",
        "/images/projects/../secret.webp",
        "images/projects/webchat-ai.webp",
        "//example.com/a.webp",
        "https://user:pass@cdn.example.com/a.webp",
    ],
)
def test_project_create_rejects_invalid_images(image: str) -> None:
    with pytest.raises(ValidationError):
        ProjectCreateIn.model_validate(_project_payload(image=image))


def test_project_create_normalizes_remote_image() -> None:
    project = ProjectCreateIn.model_validate(
        _project_payload(image="HTTPS://EXAMPLE.COM/a.webp")
    )
    assert project.image == "https://example.com/a.webp"


def test_project_slug_boundaries_and_create_generation() -> None:
    explicit = ProjectCreateIn.model_validate(_project_payload(slug=VECTORS["maxLengthSlug"]))
    assert explicit.slug == VECTORS["maxLengthSlug"]
    with pytest.raises(ValidationError):
        ProjectCreateIn.model_validate(_project_payload(slug=VECTORS["tooLongSlug"]))
    generated = ProjectCreateIn.model_validate(_project_payload(slug=""))
    assert generated.slug is None


def test_project_update_omitted_null_and_empty_semantics() -> None:
    with pytest.raises(ValidationError):
        ProjectUpdateIn.model_validate({})
    clearing = ProjectUpdateIn.model_validate({"live_url": None, "github_url": ""})
    assert clearing.live_url is None and clearing.github_url is None
    assert clearing.model_fields_set == {"live_url", "github_url"}
    for field in ("title", "image", "seo_title"):
        with pytest.raises(ValidationError):
            ProjectUpdateIn.model_validate({field: None})


def test_certification_url_normalization_and_clearing() -> None:
    created = CertificationCreateIn.model_validate(
        {"title": "AWS", "issuer": "Amazon", "credential_url": "HTTPS://EXAMPLE.COM/cert"}
    )
    assert created.credential_url == "https://example.com/cert"
    cleared = CertificationUpdateIn.model_validate({"credential_url": ""})
    assert cleared.credential_url is None
    with pytest.raises(ValidationError):
        CertificationCreateIn.model_validate(
            {"title": "AWS", "issuer": "Amazon", "credential_url": "https://"}
        )


def _seo_payload(**overrides: Any) -> dict[str, Any]:
    payload: dict[str, Any] = {
        "siteName": "Ritu Raj",
        "title": "Ritu Raj",
        "description": "desc",
        "keywords": ["ai"],
        "author": "Ritu Raj",
        "image": "HTTPS://EXAMPLE.COM/og.jpg",
        "imageAlt": "Ritu Raj",
        "twitterCard": "summary",
 "twitterSite": "@riturajlabs",
        "locale": "en",
        "type": "website",
        "robots": {"index": True, "follow": True},
        "person": {"name": "Ritu Raj", "email": "riturajlabs@outlook.com"},
    }
    payload.update(overrides)
    return payload


def test_profile_update_normalizes_urls_and_keeps_emails_bare() -> None:
    profile = ProfileUpdateIn.model_validate(
        {
            "resume": "HTTPS://EXAMPLE.COM/resume.pdf",
            "social": {
                "github": "HTTPS://EXAMPLE.COM/riturajlabs",
                "linkedin": "https://example.com/in/riturajlabs",
                "email": "riturajlabs@outlook.com",
            },
            "seo": _seo_payload(),
        }
    )
    assert profile.resume == "https://example.com/resume.pdf"
    assert profile.social is not None
    assert profile.social.github == "https://example.com/riturajlabs"
    assert profile.social.email == "riturajlabs@outlook.com"
    assert profile.seo is not None
    assert profile.seo.image == "https://example.com/og.jpg"
    assert profile.seo.person.email == "riturajlabs@outlook.com"


@pytest.mark.parametrize("value", [None, "", "#", "mailto:someone@example.com", "//api/resume"])
def test_profile_update_rejects_invalid_resume(value: str | None) -> None:
    with pytest.raises(ValidationError):
        ProfileUpdateIn.model_validate({"resume": value})


@pytest.mark.parametrize("field", ["resume", "social", "about", "seo"])
def test_profile_update_rejects_explicit_nulls(field: str) -> None:
    with pytest.raises(ValidationError):
        ProfileUpdateIn.model_validate({field: None})


@pytest.mark.parametrize(
    "email",
    ["mailto:riturajlabs@outlook.com", "not-an-email", "a@b c@example.com", "#"],
)
def test_profile_update_rejects_non_bare_emails(email: str) -> None:
    with pytest.raises(ValidationError):
        ProfileUpdateIn.model_validate(
            {"social": {"github": "https://example.com", "linkedin": "https://example.com", "email": email}}
        )


def test_case_study_urls_are_normalized_before_validation() -> None:
    project = ProjectCreateIn.model_validate(
        _project_payload(
            case_study={
                "schemaVersion": 1,
                "links": [{"label": "Demo", "url": "HTTPS://EXAMPLE.COM/x", "kind": "demo"}],
                "gallery": [
                    {
                        "src": "HTTPS://EXAMPLE.COM/a.webp",
                        "alt": "Diagram",
                        "width": 1,
                        "height": 1,
                    }
                ],
                "architecture": {
                    "summary": "summary",
                    "diagram": {
                        "src": "HTTPS://EXAMPLE.COM/diagram.webp",
                        "alt": "Diagram",
                        "width": 1,
                        "height": 1,
                    },
                },
                "outcomes": [
                    {
                        "kind": "qualitative",
                        "statement": "Faster",
                        "evidence": {
                            "status": "unverified",
                            "url": "HTTPS://EXAMPLE.COM/evidence",
                        },
                    }
                ],
            }
        )
    )
    assert project.case_study is not None
    assert project.case_study.links[0].url == "https://example.com/x"
    assert project.case_study.gallery[0].src == "https://example.com/a.webp"
    assert project.case_study.architecture is not None
    assert project.case_study.architecture.diagram is not None
    assert project.case_study.architecture.diagram.src == "https://example.com/diagram.webp"
    assert project.case_study.outcomes[0].evidence is not None
    assert project.case_study.outcomes[0].evidence.url == "https://example.com/evidence"


@pytest.mark.parametrize(
    "case_study",
    [
        {
            "schemaVersion": 1,
            "links": [{"label": "Demo", "url": "https://user:pass@example.com", "kind": "demo"}],
        },
        {
            "schemaVersion": 1,
            "gallery": [
                {"src": "/images/projects/--.webp", "alt": "x", "width": 1, "height": 1}
            ],
        },
        {
            "schemaVersion": 1,
            "architecture": {
                "summary": "summary",
                "diagram": {
                    "src": "/images/projects/--.webp",
                    "alt": "x",
                    "width": 1,
                    "height": 1,
                },
            },
        },
    ],
)
def test_case_study_rejects_unsafe_urls(case_study: dict[str, Any]) -> None:
    with pytest.raises(ValidationError):
        CaseStudy.model_validate(case_study)


def _load_snapshot() -> dict[str, Any]:
    return json.loads(SNAPSHOT_PATH.read_text(encoding="utf-8"))


def test_seed_validates_unmodified_snapshot() -> None:
    data = validate_snapshot(_load_snapshot())
    assert data.profile.resume == "/Ritu_Raj_Full_Stack_Developer_Resume.pdf"


def test_seed_normalizes_urls_before_persistence() -> None:
    snapshot = _load_snapshot()
    snapshot["profile"]["social"]["github"] = "HTTPS://EXAMPLE.COM/riturajlabs"
    snapshot["seo"]["image"] = "HTTPS://EXAMPLE.COM/og.jpg"
    snapshot["seo"]["sameAs"][0] = "HTTPS://EXAMPLE.COM/riturajlabs"
    snapshot["projects"][0]["live"] = "HTTPS://EXAMPLE.COM/live"
    snapshot["certifications"][0]["credential_url"] = "HTTPS://EXAMPLE.COM/cert"

    data = validate_snapshot(snapshot)
    assert data.profile.social.github == "https://example.com/riturajlabs"
    assert data.seo.image == "https://example.com/og.jpg"
    assert data.seo.sameAs[0] == "https://example.com/riturajlabs"
    assert data.projects[0].live == "https://example.com/live"
    assert data.certifications[0].credential_url == "https://example.com/cert"


def test_seed_canonicalizes_historic_bare_project_hosts() -> None:
    snapshot = _load_snapshot()
    snapshot["projects"][2]["live"] = "https://stayora-cuh3.onrender.com"
    snapshot["projects"][4]["live"] = "https://ritu-scientific-calculator.netlify.app"

    data = validate_snapshot(snapshot)

    assert data.projects[2].live == "https://stayora-cuh3.onrender.com/"
    assert data.projects[4].live == "https://ritu-scientific-calculator.netlify.app/"


@pytest.mark.parametrize(
    ("section", "path", "value"),
    [
        ("projects", ("live",), "https://user:pass@example.com"),
        ("certifications", ("credential_url",), "https://"),
        ("profile", ("social", "github"), "https://example.com/%5Cevil"),
        ("seo", ("image",), "javascript:alert(1)"),
        ("profile", ("social", "email"), "mailto:someone@example.com"),
        ("seo", ("person", "email"), "mailto:someone@example.com"),
    ],
)
def test_seed_rejects_unsafe_urls(section: str, path: tuple[str, ...], value: str) -> None:
    snapshot = _load_snapshot()
    target: Any = snapshot[section]
    if section in ("projects", "certifications"):
        target = target[0]
    for key in path[:-1]:
        target = target[key]
    target[path[-1]] = value
    with pytest.raises(SeedError):
        validate_snapshot(snapshot)


def test_seed_does_not_mutate_the_supplied_snapshot() -> None:
    snapshot = _load_snapshot()
    before = deepcopy(snapshot)
    validate_snapshot(snapshot)
    assert snapshot == before
