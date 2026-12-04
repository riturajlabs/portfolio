"""Database-free tests for seed and CMS case-study ownership."""

from __future__ import annotations

from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock, Mock

import pytest

from app.schemas.admin_content import ProjectUpdateIn
from app.services.seed import Counts, _upsert_project, validate_snapshot
from db.seed import DEFAULT_SNAPSHOT, load_snapshot

CASE_STUDY_SLUG = "webchat-ai"


def _project(snapshot_case_study: str) -> Any:
    snapshot = load_snapshot(DEFAULT_SNAPSHOT)
    project = next(item for item in snapshot["projects"] if item["slug"] == CASE_STUDY_SLUG)
    if snapshot_case_study == "absent":
        project.pop("caseStudy", None)
    elif snapshot_case_study == "null":
        project["caseStudy"] = None
    else:
        project["caseStudy"] = {
            "schemaVersion": 1,
            "role": "Snapshot-owned",
            "timeline": {"label": "Build", "start": "2025-01", "end": "2025-06"},
            "team": {"size": 1, "roles": ["Engineer"]},
            "problem": {"summary": "A sample project problem."},
            "constraints": [],
            "approach": [{"heading": "Approach", "body": "A sample approach."}],
            "architecture": {
                "summary": "A sample architecture.",
                "components": [{"name": "API", "role": "Serve content"}],
                "diagram": {
                    "src": "/images/projects/webchat-ai.webp",
                    "alt": "Architecture",
                    "width": 1200,
                    "height": 630,
                },
            },
            "keyDecisions": [{"decision": "JSONB", "rationale": "Nested content."}],
            "challenges": [{"problem": "A challenge.", "resolution": "A resolution."}],
            "outcomes": [{"kind": "qualitative", "statement": "A result."}],
            "learnings": ["Keep CMS content owned by the CMS."],
            "gallery": [],
            "links": [],
        }
    return next(
        item
        for item in validate_snapshot(snapshot).projects
        if item.slug == CASE_STUDY_SLUG
    )


def _existing_row(project: Any, case_study: Any) -> SimpleNamespace:
    return SimpleNamespace(
        title=project.title,
        short_description=project.description,
        long_description=project.longDescription,
        image=project.image,
        image_width=project.image_width,
        image_height=project.image_height,
        image_alt=project.imageAlt,
        category=project.category,
        tech_stack=list(project.techStack),
        status=project.status,
        featured=project.featured,
        indexable=project.indexable,
        display_order=project.display_order,
        live_url=project.live,
        github_url=project.github,
        seo_title=project.seoTitle,
        seo_description=project.seoDescription,
        case_study=case_study,
    )


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("snapshot_case_study", "existing_case_study"),
    [
        ("absent", {"schemaVersion": 1, "role": "CMS-owned"}),
        ("null", {"schemaVersion": 1, "role": "CMS-owned"}),
        ("non-null", {"schemaVersion": 1, "role": "CMS-owned"}),
        ("non-null", None),
    ],
)
async def test_existing_project_seed_never_overwrites_cms_case_study(
    snapshot_case_study: str,
    existing_case_study: dict[str, Any] | None,
) -> None:
    project = _project(snapshot_case_study)
    row = _existing_row(project, existing_case_study)
    session = SimpleNamespace(scalar=AsyncMock(return_value=row), add=Mock())
    counts = Counts()

    await _upsert_project(session, project, counts)
    await _upsert_project(session, project, counts)

    assert counts.updated == 0
    assert counts.unchanged == 2
    assert row.case_study == existing_case_study
    session.add.assert_not_called()


@pytest.mark.asyncio
@pytest.mark.parametrize("snapshot_case_study", ["absent", "null", "non-null"])
async def test_new_project_seed_initializes_case_study_from_snapshot(
    snapshot_case_study: str,
) -> None:
    project = _project(snapshot_case_study)
    session = SimpleNamespace(scalar=AsyncMock(return_value=None), add=Mock())
    counts = Counts()

    await _upsert_project(session, project, counts)

    created = session.add.call_args.args[0]
    expected = (
        project.caseStudy.model_dump(mode="json", by_alias=True)
        if project.caseStudy is not None
        else None
    )
    assert created.case_study == expected
    assert counts.inserted == 1


def test_explicit_cms_null_case_study_remains_a_deletion_instruction() -> None:
    update = ProjectUpdateIn.model_validate({"case_study": None})

    assert update.model_dump(exclude_unset=True) == {"case_study": None}
