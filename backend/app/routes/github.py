"""`GET /api/github` — server-side GitHub proxy.

Phase 8 moves this endpoint from `ai_service` to `backend/`. The contract keeps
profile + repositories in one payload and `cached` reflecting the in-process
300 s TTL cache. Upstream objects are projected onto an explicit allow-list of
public fields, preserving the documented response fields while omitting raw
GitHub metadata. Error mapping is preserved exactly (network → 502, 403 rate
limit → 429, 404 user → 404, other errors → upstream status).
"""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, HTTPException
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from app.services import github as github_service

router = APIRouter(prefix="/api", tags=["github"])

_NOT_FOUND_DETAIL = "GitHub user not found."


class GithubProfileSummary(BaseModel):
    login: str
    name: str | None = None
    avatar_url: str
    html_url: str
    bio: str | None = None
    public_repos: int = 0
    followers: int = 0
    following: int = 0


class GithubRepositorySummary(BaseModel):
    id: int = 0
    name: str
    html_url: str
    description: str | None = None
    stargazers_count: int = 0
    forks_count: int = 0
    language: str | None = None
    topics: list[str] = Field(default_factory=list)
    fork: bool = False
    pushed_at: str | None = None
    updated_at: str | None = None


class GithubResponse(BaseModel):
    profile: GithubProfileSummary
    repositories: list[GithubRepositorySummary]
    cached: bool


def _summarize_profile(profile: dict[str, Any]) -> GithubProfileSummary:
    return GithubProfileSummary(
        login=profile.get("login", ""),
        name=profile.get("name"),
        avatar_url=profile.get("avatar_url", ""),
        html_url=profile.get("html_url", ""),
        bio=profile.get("bio"),
        public_repos=profile.get("public_repos", 0),
        followers=profile.get("followers", 0),
        following=profile.get("following", 0),
    )


def _summarize_repositories(
    repositories: list[dict[str, Any]],
) -> list[GithubRepositorySummary]:
    return [
        GithubRepositorySummary(
            id=repo.get("id", 0),
            name=repo.get("name", ""),
            html_url=repo.get("html_url", ""),
            description=repo.get("description"),
            stargazers_count=repo.get("stargazers_count", 0),
            forks_count=repo.get("forks_count", 0),
            language=repo.get("language"),
            topics=repo.get("topics") or [],
            fork=repo.get("fork", False),
            pushed_at=repo.get("pushed_at"),
            updated_at=repo.get("updated_at"),
        )
        for repo in repositories
    ]


@router.get("/github", response_model=GithubResponse)
async def get_github_data() -> GithubResponse:
    """Return the configured user's profile + public repos, with the cache flag."""
    try:
        profile, repositories, cached = await github_service.fetch_profile_and_repositories()
    except HTTPException as exc:
        if exc.status_code == 404:
            # The application registers a global handler for the 404 *status code*
            # (main.py), which would otherwise rewrite the documented upstream
            # "user not found" body into a generic route-not-found message. Return
            # the intended body directly so the API.md §2.2 mapping survives.
            return JSONResponse(
                status_code=404,
                content={"detail": _NOT_FOUND_DETAIL},
                headers={"Cache-Control": "no-store"},
            )
        raise
    return GithubResponse(
        profile=_summarize_profile(profile),
        repositories=_summarize_repositories(repositories),
        cached=cached,
    )
