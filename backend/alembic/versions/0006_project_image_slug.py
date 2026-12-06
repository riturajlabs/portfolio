"""project.image: require application-valid local image slugs

The local image path branch now matches `ProjectSlug`: lowercase alphanumeric
segments separated by single hyphens, with an 80-character slug limit. Remote
image URLs retain the existing rule. Creating the CHECK validates existing
rows and fails rather than rewriting any incompatible value.

Revision ID: 0006_project_image_slug
Revises: 0005_project_case_study
"""

from __future__ import annotations

from collections.abc import Sequence

from alembic import op

revision: str = "0006_project_image_slug"
down_revision: str | None = "0005_project_case_study"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_PATH_OR_URL = (
    "(image ~ '^/images/projects/[a-z0-9]+(-[a-z0-9]+)*\\.webp$' "
    # 17-char path prefix + 80-char slug + 5-char suffix.
    "AND char_length(image) <= 102) "
    "OR image ~ '^https?://[^[:space:]\"<>]+$'"
)
_PREVIOUS_PATH_OR_URL = (
    "image ~ '^/images/projects/[a-z0-9-]+\\.webp$' "
    "OR image ~ '^https?://[^[:space:]\"<>]+$'"
)


def upgrade() -> None:
    op.drop_constraint(op.f("ck_project_image_path"), "project", type_="check")
    op.create_check_constraint(
        op.f("ck_project_image_path"),
        "project",
        _PATH_OR_URL,
    )


def downgrade() -> None:
    op.drop_constraint(op.f("ck_project_image_path"), "project", type_="check")
    op.create_check_constraint(
        op.f("ck_project_image_path"),
        "project",
        _PREVIOUS_PATH_OR_URL,
    )
