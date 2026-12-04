"""Phase 6 — the content seed (`db.seed`) against the real test database.

`MIGRATION.md` §Phase 6 and `TESTING.md` §7.1. The pipeline under test is the
one that ships: `.cache/content-snapshot.json` (produced from `src/data/*.js` by
`scripts/extract-content.mjs`) → `validate_snapshot` → `run_seed` →
`GET /api/content`. Every assertion reads back through the API or the database,
never a fixture, so a green run means PostgreSQL holds what the sources said.

Covered here:

* validation rejects content with no column or no entity (`extra="forbid"`)
* row counts 5/4/16/3/1 plus the about block, per `MIGRATION.md` Phase 6
* idempotency: a second run reports `unchanged` and byte-identical timestamps
* a mid-seed failure rolls the whole transaction back
* orphan rows are reported, not deleted; operational tables are never touched
* `image_width`/`image_height` match the real WebP headers on disk
* the API payload deep-equals the snapshot (the Python twin of
  `scripts/compare-content.mjs`)
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest
from httpx import AsyncClient
from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncEngine

from app.services.seed import _normalize_snapshot_urls
from db.seed import (
    DEFAULT_SNAPSHOT,
    SeedEnvironmentError,
    SeedError,
    load_snapshot,
    preflight,
    run_seed,
    validate_snapshot,
)

BACKEND_ROOT = Path(__file__).resolve().parents[1]
REPO_ROOT = BACKEND_ROOT.parent

EXPECTED_COUNTS = {
    "site_profile": 1,
    "project": 5,
    "skill_category": 4,
    "skill": 16,
    "certification": 3,
}


def _snapshot() -> Any:
    """Validate the real snapshot exactly the way the CLI does."""
    return validate_snapshot(load_snapshot(DEFAULT_SNAPSHOT))


CASE_STUDY_SLUG = "webchat-ai"


def _valid_case_study(role: str = "Full-stack engineer") -> dict[str, Any]:
    return {
        "schemaVersion": 1,
        "role": role,
        "timeline": {"label": "Build", "start": "2025-01", "end": "2025-06"},
        "team": {"size": 1, "roles": ["Engineer"]},
        "problem": {"summary": "Users could not find relevant project detail."},
        "constraints": ["No dedicated backend team."],
        "approach": [{"heading": "Approach", "body": "We shipped an incremental migration."}],
        "architecture": {
            "summary": "FastAPI services write JSONB documents read by the public API.",
            "components": [{"name": "API", "role": "Persist and serve content"}],
            "diagram": {
                "src": "/images/projects/webchat-ai.webp",
                "alt": "Architecture diagram",
                "width": 1200,
                "height": 630,
            },
        },
        "keyDecisions": [
            {"decision": "Use JSONB", "rationale": "Keep nested case-study data together."}
        ],
        "challenges": [
            {"problem": "Presence mattered.", "resolution": "Track model_fields_set."}
        ],
        "outcomes": [
            {
                "kind": "qualitative",
                "statement": "Case studies now survive seeding.",
                "evidence": {"status": "unverified", "note": "Observed in tests."},
            }
        ],
        "learnings": ["Idempotency fingerprints must include case studies."],
        "gallery": [
            {
                "src": "/images/projects/webchat-ai.webp",
                "alt": "Gallery image",
                "width": 1200,
                "height": 630,
                "caption": "Result",
            }
        ],
        "links": [
            {"label": "Demo", "url": "https://EXAMPLE.com/Demo", "kind": "demo"}
        ],
    }


def _snapshot_with_case_study(slug: str, case_study: dict[str, Any] | None) -> Any:
    snapshot = load_snapshot(DEFAULT_SNAPSHOT)
    project = next(item for item in snapshot["projects"] if item["slug"] == slug)
    project["caseStudy"] = case_study
    return validate_snapshot(snapshot)


def _snapshot_without_case_study(slug: str) -> Any:
    snapshot = load_snapshot(DEFAULT_SNAPSHOT)
    project = next(item for item in snapshot["projects"] if item["slug"] == slug)
    project.pop("caseStudy", None)
    return validate_snapshot(snapshot)


async def _stored_case_study(engine: AsyncEngine, slug: str) -> Any:
    async with engine.connect() as connection:
        result = await connection.execute(
            text("SELECT case_study FROM project WHERE slug = :slug"), {"slug": slug}
        )
        return result.scalar_one()


async def _set_stored_case_study(
    engine: AsyncEngine, slug: str, case_study: dict[str, Any]
) -> None:
    async with engine.begin() as connection:
        await connection.execute(
            text(
                "UPDATE project SET case_study = CAST(:case_study AS jsonb) "
                "WHERE slug = :slug"
            ),
            {"case_study": json.dumps(case_study), "slug": slug},
        )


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


async def _count(engine: AsyncEngine, table: str) -> int:
    async with engine.connect() as connection:
        result = await connection.execute(text(f"SELECT count(*) FROM {table}"))
        return int(result.scalar_one())


_FINGERPRINT_COLUMNS = {
    "site_profile": "name, resume",
    "project": "slug, title, case_study::text",
    "skill_category": "name, icon_key",
    "skill": "category_id, name",
    "certification": "title, issuer",
}
_FINGERPRINT_ORDER = {
    "site_profile": "",
    "project": "ORDER BY slug",
    "skill_category": "ORDER BY name",
    "skill": "ORDER BY category_id, name",
    "certification": "ORDER BY title, issuer",
}


async def _fingerprint(
    engine: AsyncEngine, *, include_timestamps: bool = True
) -> list[tuple[str, list[tuple[Any, ...]]]]:
    """Every seeded row's business columns, optionally plus both timestamps.

    Equality of two timestamped fingerprints taken after two runs is the
    strongest possible idempotency statement: not merely "same values" but
    "the database does not know a second run happened".
    """
    suffix = ", created_at, updated_at" if include_timestamps else ""
    queries = {
        name: f"SELECT {columns}{suffix} FROM {name} {_FINGERPRINT_ORDER[name]}"
        for name, columns in _FINGERPRINT_COLUMNS.items()
    }
    fingerprint: list[tuple[str, list[tuple[Any, ...]]]] = []
    async with engine.connect() as connection:
        for name, query in queries.items():
            rows = await connection.execute(text(query))
            fingerprint.append((name, [tuple(row) for row in rows.all()]))
    return fingerprint


def _assert_deep_equal(snapshot_value: Any, api_value: Any, path: str = "") -> None:
    """Strict structural equality — `True` never equals `1` here."""
    where = path or "(root)"
    if isinstance(snapshot_value, dict) or isinstance(api_value, dict):
        assert isinstance(snapshot_value, dict), f"{where}: snapshot is not an object"
        assert isinstance(api_value, dict), f"{where}: API is not an object"
        assert set(snapshot_value) == set(api_value), (
            f"{where}: keys differ — snapshot {sorted(snapshot_value)}, "
            f"API {sorted(api_value)}"
        )
        for key in sorted(snapshot_value):
            _assert_deep_equal(snapshot_value[key], api_value[key], f"{where}.{key}")
        return
    if isinstance(snapshot_value, list) or isinstance(api_value, list):
        assert isinstance(snapshot_value, list), f"{where}: snapshot is not an array"
        assert isinstance(api_value, list), f"{where}: API is not an array"
        assert len(snapshot_value) == len(api_value), (
            f"{where}: length {len(snapshot_value)} != {len(api_value)}"
        )
        for index, item in enumerate(snapshot_value):
            _assert_deep_equal(item, api_value[index], f"{where}[{index}]")
        return
    assert type(snapshot_value) is type(api_value), (
        f"{where}: type {type(snapshot_value).__name__} != {type(api_value).__name__}"
    )
    assert snapshot_value == api_value, f"{where}: {snapshot_value!r} != {api_value!r}"


def _webp_size(path: Path) -> tuple[int, int]:
    """Read `(width, height)` from a real WebP header.

    The three formats the project ships: VP8X (extended), VP8L (lossless) and
    VP8 (lossy). Mirrors `scripts/extract-content.mjs` so a wrong dimension can
    fail on either side of the language boundary.
    """
    header = path.read_bytes()[:64]
    if header[:4] != b"RIFF" or header[8:12] != b"WEBP":
        raise AssertionError(f"{path}: not a WebP file")
    chunk = header[12:16]
    if chunk == b"VP8X":
        canvas_width = int.from_bytes(header[24:27], "little") + 1
        canvas_height = int.from_bytes(header[27:30], "little") + 1
        return canvas_width, canvas_height
    if chunk == b"VP8L":
        if header[20] != 0x2F:
            raise AssertionError(f"{path}: VP8L signature byte missing")
        bits = int.from_bytes(header[21:25], "little")
        return (bits & 0x3FFF) + 1, ((bits >> 14) & 0x3FFF) + 1
    if chunk == b"VP8 ":
        if header[23:26] != b"\x9d\x01\x2a":
            raise AssertionError(f"{path}: VP8 start code missing")
        width = int.from_bytes(header[26:28], "little") & 0x3FFF
        height = int.from_bytes(header[28:30], "little") & 0x3FFF
        return width, height
    raise AssertionError(f"{path}: unknown WebP chunk {chunk!r}")


# ---------------------------------------------------------------------------
# Validation (no database)
# ---------------------------------------------------------------------------


def test_real_snapshot_validates_with_phase6_counts() -> None:
    data = _snapshot()
    assert len(data.projects) == EXPECTED_COUNTS["project"]
    assert len(data.certifications) == EXPECTED_COUNTS["certification"]
    assert len(data.skills) == EXPECTED_COUNTS["skill"]
    assert len({skill.category.name for skill in data.skills}) == EXPECTED_COUNTS[
        "skill_category"
    ]
    assert data.profile.resume == "/Ritu_Raj_Full_Stack_Developer_Resume.pdf"
    assert len(data.about.cards) == 4
    assert len(data.about.paragraphs) == 2
    assert data.omitted, "the snapshot must carry its documented omissions"


@pytest.mark.parametrize(
    ("mutation", "label"),
    [
        (
            lambda snap: snap["certifications"][0].__setitem__("description", "nope"),
            "certifications[].description has no column",
        ),
        (
            lambda snap: snap["profile"].__setitem__("seo", {}),
            "profile.seo is a dead key",
        ),
        (
            lambda snap: snap.__setitem__("blog_posts", []),
            "blog_post has no entity or table",
        ),
        (
            lambda snap: snap["projects"][0].__setitem__("id", 7),
            "projects[].id is not part of the payload contract",
        ),
    ],
)
def test_validation_rejects_content_that_has_nowhere_to_live(
    mutation: Any, label: str
) -> None:
    snapshot = load_snapshot(DEFAULT_SNAPSHOT)
    mutation(snapshot)
    with pytest.raises(SeedError):
        validate_snapshot(snapshot)


# ---------------------------------------------------------------------------
# Seed → API end to end
# ---------------------------------------------------------------------------


async def test_seed_writes_expected_counts(
    engine: AsyncEngine, client: AsyncClient, test_database_url: str
) -> None:
    report = await run_seed(test_database_url, _snapshot())
    for table, expected in EXPECTED_COUNTS.items():
        assert report[table].inserted == expected, f"{table}: wrong inserted count"
        assert report[table].orphans == [], f"{table}: unexpected orphans on a fresh database"
        assert await _count(engine, table) == expected, f"{table}: wrong row count"

    response = await client.get("/api/content")
    assert response.status_code == 200
    payload = response.json()

    assert len(payload["projects"]) == 5
    assert len(payload["skills"]) == 16
    assert len(payload["certifications"]) == 3
    assert len({skill["category"]["name"] for skill in payload["skills"]}) == 4
    assert len(payload["about"]["cards"]) == 4
    assert len(payload["about"]["paragraphs"]) == 2
    assert payload["profile"]["resume"] == "/Ritu_Raj_Full_Stack_Developer_Resume.pdf"
    assert payload["meta"]["version"] == 1

    # Dead keys and omitted fields never reach the wire.
    for key in ("seo", "techStack", "profileImage"):
        assert key not in payload["profile"], f"profile.{key} must not migrate"
    assert "blog_posts" not in payload
    for certification in payload["certifications"]:
        assert "description" not in certification, (
            "certifications[].description has no column (docs/CONTENT_MAPPING.md §8)"
        )
    for project in payload["projects"]:
        assert "updatedAt" not in project
        assert "publishedAt" not in project
    assert "url" not in payload["seo"]
    assert "verification" not in payload["seo"]


async def test_seed_is_idempotent_across_three_runs(
    engine: AsyncEngine, test_database_url: str
) -> None:
    await run_seed(test_database_url, _snapshot())
    first = await _fingerprint(engine)

    for run in (2, 3):
        report = await run_seed(test_database_url, _snapshot())
        for table, counts in report.items():
            assert counts.inserted == 0, f"run {run}: {table} inserted again"
            assert counts.updated == 0, f"run {run}: {table} updated again"
            assert counts.unchanged == EXPECTED_COUNTS[table], (
                f"run {run}: {table} not reported unchanged"
            )
        second = await _fingerprint(engine)
        assert second == first, f"run {run}: rows or timestamps changed"


async def test_seed_never_touches_operational_tables(
    engine: AsyncEngine, test_database_url: str
) -> None:
    async with engine.begin() as connection:
        await connection.execute(
            text(
                "INSERT INTO contact_message (name, email, subject, message) "
                "VALUES ('Ops', 'ops@example.com', 'Hello', "
                "'This row must survive the seed untouched')"
            )
        )

    await run_seed(test_database_url, _snapshot())

    assert await _count(engine, "contact_message") == 1
    async with engine.connect() as connection:
        row = (
            await connection.execute(
                text("SELECT email, status FROM contact_message")
            )
        ).one()
    assert row.email == "ops@example.com"
    assert row.status == "unread"

    for table in ("admin_user", "admin_session", "admin_audit_log"):
        assert await _count(engine, table) == 0, f"{table} must stay empty"

    async with engine.connect() as connection:
        present = {
            row[0]
            for row in (
                await connection.execute(
                    text(
                        "SELECT table_name FROM information_schema.tables "
                        "WHERE table_schema = 'public'"
                    )
                )
            ).all()
        }
    forbidden = present & {
        "project_technology",
        "project_category",
        "social_link",
        "education",
        "about_card",
        "blog_post",
        "redirect",
        "media_asset",
    }
    assert not forbidden, f"forbidden tables exist: {sorted(forbidden)}"


async def test_seed_failure_rolls_back_the_whole_transaction(
    engine: AsyncEngine, test_database_url: str
) -> None:
    data = _snapshot()
    # Bypass `validate_snapshot` on purpose: this is the database's CHECK
    # failing after rows have already been flushed, which is the case that
    # proves "one transaction" is not a comment but a rollback.
    data.projects[0].slug = "Bad Slug!"

    with pytest.raises(SQLAlchemyError):
        await run_seed(test_database_url, data)

    for table in EXPECTED_COUNTS:
        assert await _count(engine, table) == 0, (
            f"{table}: partial rows survived the rollback"
        )


async def test_seed_reports_orphans_without_deleting_them(
    engine: AsyncEngine, test_database_url: str
) -> None:
    await run_seed(test_database_url, _snapshot())

    async with engine.begin() as connection:
        await connection.execute(
            text(
                "INSERT INTO project (slug, title, short_description, image, "
                "image_width, image_height, image_alt, seo_title, seo_description) "
                "SELECT 'legacy-project', title, short_description, "
                "'/images/projects/legacy-project.webp', image_width, image_height, "
                "image_alt, seo_title, seo_description "
                "FROM project WHERE slug = 'webchat-ai'"
            )
        )

    report = await run_seed(test_database_url, _snapshot())
    assert report["project"].orphans == ["legacy-project"]
    assert await _count(engine, "project") == 6, "the orphan must be left in place"

    # And it stays an orphan on every subsequent run instead of vanishing.
    report = await run_seed(test_database_url, _snapshot())
    assert report["project"].orphans == ["legacy-project"]


async def test_seeded_dimensions_match_real_webp_headers(
    engine: AsyncEngine, test_database_url: str
) -> None:
    await run_seed(test_database_url, _snapshot())

    async with engine.connect() as connection:
        rows = (
            await connection.execute(
                text("SELECT image, image_width, image_height FROM project ORDER BY slug")
            )
        ).all()

    assert rows, "no projects seeded"
    for image, width, height in rows:
        webp_path = REPO_ROOT / "public" / image.lstrip("/")
        assert webp_path.exists(), f"missing image file {webp_path}"
        actual = _webp_size(webp_path)
        assert actual == (width, height), (
            f"{image}: DB says {(width, height)} but the WebP header says {actual}"
        )


async def test_api_payload_deep_equals_snapshot(
    client: AsyncClient, test_database_url: str
) -> None:
    """The Python twin of `scripts/compare-content.mjs` (TESTING.md §5.2)."""
    data = _snapshot()
    await run_seed(test_database_url, data)

    response = await client.get("/api/content")
    assert response.status_code == 200
    payload = response.json()
    payload.pop("meta", None)  # generated per request (API.md §5.1.4)

    snapshot = _normalize_snapshot_urls(load_snapshot(DEFAULT_SNAPSHOT))
    snapshot.pop("_migration", None)  # extractor bookkeeping

    _assert_deep_equal(snapshot, payload)


async def test_preflight_refuses_an_unmigrated_database(
    unmigrated_database_url: str,
) -> None:
    with pytest.raises(SeedEnvironmentError, match="alembic"):
        await preflight(unmigrated_database_url)


def test_validate_snapshot_preserves_case_study_field_presence() -> None:
    present = _snapshot_with_case_study(CASE_STUDY_SLUG, None)
    missing = _snapshot_without_case_study(CASE_STUDY_SLUG)
    present_project = next(item for item in present.projects if item.slug == CASE_STUDY_SLUG)
    missing_project = next(item for item in missing.projects if item.slug == CASE_STUDY_SLUG)

    assert present_project.caseStudy is None
    assert "caseStudy" in present_project.model_fields_set
    assert missing_project.caseStudy is None
    assert "caseStudy" not in missing_project.model_fields_set


async def test_seed_persists_new_project_case_study(
    engine: AsyncEngine, test_database_url: str
) -> None:
    report = await run_seed(
        test_database_url,
        _snapshot_with_case_study(CASE_STUDY_SLUG, _valid_case_study("Maintainer")),
    )
    assert report["project"].inserted == EXPECTED_COUNTS["project"]

    stored = await _stored_case_study(engine, CASE_STUDY_SLUG)
    assert stored["schemaVersion"] == 1
    assert stored["role"] == "Maintainer"
    assert stored["timeline"]["start"] == "2025-01"
    assert stored["team"]["size"] == 1
    assert stored["problem"]["summary"] == "Users could not find relevant project detail."
    assert stored["architecture"]["diagram"]["src"] == "/images/projects/webchat-ai.webp"
    assert stored["keyDecisions"][0]["decision"] == "Use JSONB"
    assert stored["challenges"][0]["problem"] == "Presence mattered."
    assert stored["outcomes"][0]["evidence"]["status"] == "unverified"
    assert stored["learnings"] == ["Idempotency fingerprints must include case studies."]
    assert stored["gallery"][0]["caption"] == "Result"
    assert stored["links"][0]["url"] == "https://example.com/Demo"


@pytest.mark.parametrize("snapshot_case_study", ["absent", "null", "non-null"])
async def test_seed_preserves_existing_cms_case_study_for_snapshot_values(
    snapshot_case_study: str,
    engine: AsyncEngine,
    test_database_url: str,
) -> None:
    await run_seed(
        test_database_url,
        _snapshot_with_case_study(CASE_STUDY_SLUG, _valid_case_study("Initial")),
    )
    cms_case_study = _valid_case_study("CMS-owned")
    await _set_stored_case_study(engine, CASE_STUDY_SLUG, cms_case_study)
    before = await _project_business_row(engine, CASE_STUDY_SLUG)
    before_fingerprint = await _fingerprint(engine)

    if snapshot_case_study == "absent":
        snapshot = _snapshot_without_case_study(CASE_STUDY_SLUG)
    elif snapshot_case_study == "null":
        snapshot = _snapshot_with_case_study(CASE_STUDY_SLUG, None)
    else:
        snapshot = _snapshot_with_case_study(
            CASE_STUDY_SLUG, _valid_case_study("Snapshot-owned")
        )

    for _ in range(2):
        report = await run_seed(test_database_url, snapshot)
        assert report["project"].updated == 0
        assert report["project"].unchanged == 1
        assert await _stored_case_study(engine, CASE_STUDY_SLUG) == cms_case_study
        assert await _project_business_row(engine, CASE_STUDY_SLUG) == before
        assert await _fingerprint(engine) == before_fingerprint


@pytest.mark.parametrize("snapshot_case_study", ["absent", "null"])
async def test_seed_new_project_without_case_study_stays_null(
    snapshot_case_study: str,
    engine: AsyncEngine,
    test_database_url: str,
) -> None:
    snapshot = (
        _snapshot_without_case_study(CASE_STUDY_SLUG)
        if snapshot_case_study == "absent"
        else _snapshot_with_case_study(CASE_STUDY_SLUG, None)
    )
    report = await run_seed(test_database_url, snapshot)
    assert report["project"].inserted == EXPECTED_COUNTS["project"]
    assert await _stored_case_study(engine, CASE_STUDY_SLUG) is None


async def test_seed_rejects_invalid_case_study_before_writes(engine: AsyncEngine) -> None:
    snapshot = load_snapshot(DEFAULT_SNAPSHOT)
    project = next(item for item in snapshot["projects"] if item["slug"] == CASE_STUDY_SLUG)
    project["caseStudy"] = {"schemaVersion": 2}

    with pytest.raises(SeedError):
        validate_snapshot(snapshot)

    assert await _count(engine, "project") == 0


async def test_seed_fingerprint_detects_case_study_only_changes(
    engine: AsyncEngine, test_database_url: str
) -> None:
    first_data = _snapshot_with_case_study(CASE_STUDY_SLUG, _valid_case_study("First"))
    await run_seed(test_database_url, first_data)
    first = await _fingerprint(engine, include_timestamps=False)

    second_data = _snapshot_with_case_study(CASE_STUDY_SLUG, _valid_case_study("Second"))
    report = await run_seed(test_database_url, second_data)
    assert report["project"].updated == 1
    second = await _fingerprint(engine, include_timestamps=False)

    first_rows = next(rows for name, rows in first if name == "project")
    second_rows = next(rows for name, rows in second if name == "project")
    first_row = next(row for row in first_rows if row[0] == CASE_STUDY_SLUG)
    second_row = next(row for row in second_rows if row[0] == CASE_STUDY_SLUG)
    assert first_row[1] == second_row[1]
    assert first_row[2] != second_row[2]
    assert second != first

    report = await run_seed(test_database_url, second_data)
    assert report["project"].updated == 0
    third = await _fingerprint(engine, include_timestamps=False)
    third_rows = next(rows for name, rows in third if name == "project")
    third_row = next(row for row in third_rows if row[0] == CASE_STUDY_SLUG)
    assert third_row[2] == second_row[2]
    assert third == second


async def test_seed_failure_rolls_back_case_study_and_unrelated_changes(
    engine: AsyncEngine, test_database_url: str
) -> None:
    await run_seed(
        test_database_url,
        _snapshot_with_case_study(CASE_STUDY_SLUG, _valid_case_study("Before")),
    )
    before_case_study = await _stored_case_study(engine, CASE_STUDY_SLUG)
    before_row = await _project_business_row(engine, CASE_STUDY_SLUG)

    data = _snapshot_with_case_study(CASE_STUDY_SLUG, _valid_case_study("After"))
    target = next(item for item in data.projects if item.slug == CASE_STUDY_SLUG)
    target.description = "Changed description"
    data.projects[-1].slug = "Bad Slug!"

    with pytest.raises(SQLAlchemyError):
        await run_seed(test_database_url, data)

    assert await _count(engine, "project") == EXPECTED_COUNTS["project"]
    assert await _stored_case_study(engine, CASE_STUDY_SLUG) == before_case_study
    assert await _project_business_row(engine, CASE_STUDY_SLUG) == before_row
