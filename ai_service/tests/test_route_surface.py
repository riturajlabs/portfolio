"""The AI service exposes chat/admin only; contact and GitHub live in backend."""

from __future__ import annotations

from app import app


def _mounted_paths() -> set[str]:
    paths: set[str] = set()
    for route in app.routes:
        if path := getattr(route, "path", ""):
            paths.add(path)
        if original_router := getattr(route, "original_router", None):
            paths.update(
                getattr(nested, "path", "") for nested in original_router.routes
            )
    return paths


def test_legacy_public_routes_are_not_mounted() -> None:
    paths = _mounted_paths()

    assert "/api/contact" not in paths
    assert "/api/github" not in paths


def test_chat_and_admin_routes_are_still_mounted() -> None:
    paths = _mounted_paths()

    assert "/chat" in paths
    assert "/chat/stream" in paths
    assert any(path.startswith("/admin/") for path in paths)
