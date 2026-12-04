from __future__ import annotations

import pytest

from tests.database_safety import (
    DatabaseTargetError,
    resolve_test_database_url,
    validate_admin_database_url,
    validate_disposable_database_name,
    validate_test_database_url,
)

SAFE_TCP_URL = "postgresql://test_user@127.0.0.1:5432/portfolio_test"
SAFE_SOCKET_URL = "postgresql://test_user@/portfolio_test?host=/var/run/postgresql"


@pytest.mark.parametrize("url", [SAFE_TCP_URL, SAFE_SOCKET_URL])
def test_accepts_explicit_local_disposable_targets(url: str) -> None:
    assert validate_test_database_url(url).startswith("postgresql+asyncpg://")


def test_accepts_image_slug_migration_fixture_database() -> None:
    url = "postgresql://test_user@127.0.0.1:5432/portfolio_test_image_slug"

    assert (
        validate_disposable_database_name("portfolio_test_image_slug")
        == "portfolio_test_image_slug"
    )
    assert validate_test_database_url(url).endswith("/portfolio_test_image_slug")


@pytest.mark.parametrize(
    "url",
    [
        "postgresql://user@db.example.com:5432/portfolio_test",
        "postgresql://user@10.0.0.12:5432/portfolio_test",
        "postgresql://user@localhost:5432/portfolio_test",
        "postgresql://user@127.0.0.1:5433/portfolio_test",
        "postgresql://user@127.0.0.1:5432/portfolio",
        "postgresql://user@127.0.0.1:5432/portfolio_test_extra",
        "postgresql://user@127.0.0.1:5432/portfolio_test?host=db.example.com",
    ],
)
def test_rejects_remote_ambiguous_or_non_disposable_targets(url: str) -> None:
    with pytest.raises(DatabaseTargetError):
        validate_test_database_url(url)


@pytest.mark.parametrize(
    "url",
    [
        "",
        "not-a-url",
        "https://user@127.0.0.1/portfolio_test",
        "postgresql://user@127.0.0.1:bad/portfolio_test",
    ],
)
def test_rejects_malformed_database_urls(url: str) -> None:
    with pytest.raises(DatabaseTargetError):
        validate_test_database_url(url)


def test_admin_url_is_restricted_to_local_postgres_database() -> None:
    assert validate_admin_database_url("postgresql://test_user@127.0.0.1:5432/postgres")

    with pytest.raises(DatabaseTargetError):
        validate_admin_database_url("postgresql://test_user@db.example.com/postgres")
    with pytest.raises(DatabaseTargetError):
        validate_admin_database_url("postgresql://test_user@127.0.0.1/portfolio_test")


def test_missing_configuration_fails_closed() -> None:
    with pytest.raises(DatabaseTargetError, match="No test database configured"):
        resolve_test_database_url({})

    with pytest.raises(DatabaseTargetError, match="No test database configured"):
        resolve_test_database_url({"DATABASE_URL": "postgresql://user@production.example.com/portfolio"})


def test_pg_environment_builds_a_valid_local_socket_url() -> None:
    url = resolve_test_database_url(
        {
            "PGHOST": "/var/run/postgresql",
            "PGUSER": "test_user",
            "PGDATABASE": "portfolio_test",
        }
    )

    assert url.startswith("postgresql+asyncpg://")
    assert "host=%2Fvar%2Frun%2Fpostgresql" in url


@pytest.mark.parametrize(
    "environment",
    [
        {
            "PGHOST": "production.example.com",
            "PGUSER": "test_user",
            "PGDATABASE": "portfolio_test",
        },
        {
            "PGHOST": "127.0.0.1",
            "PGUSER": "test_user",
            "PGDATABASE": "portfolio",
        },
    ],
)
def test_pg_environment_rejects_unverifiable_targets(environment: dict[str, str]) -> None:
    with pytest.raises(DatabaseTargetError):
        resolve_test_database_url(environment)


def test_explicit_test_url_overrides_other_database_environment() -> None:
    url = resolve_test_database_url(
        {
            "TEST_DATABASE_URL": SAFE_TCP_URL,
            "DATABASE_URL": "postgresql://user@production.example.com/portfolio",
            "PGHOST": "production.example.com",
            "PGUSER": "prod_user",
            "PGDATABASE": "portfolio",
        }
    )

    assert url.startswith("postgresql+asyncpg://test_user@127.0.0.1")


def test_unsafe_explicit_override_is_rejected_even_with_safe_pg_environment() -> None:
    with pytest.raises(DatabaseTargetError):
        resolve_test_database_url(
            {
                "TEST_DATABASE_URL": "postgresql://user@db.example.com/portfolio_test",
                "PGHOST": "127.0.0.1",
                "PGUSER": "test_user",
                "PGDATABASE": "portfolio_test",
            }
        )


def test_empty_explicit_override_does_not_fall_back_to_pg_environment() -> None:
    with pytest.raises(DatabaseTargetError, match="set but empty"):
        resolve_test_database_url(
            {
                "TEST_DATABASE_URL": " ",
                "PGHOST": "127.0.0.1",
                "PGUSER": "test_user",
                "PGDATABASE": "portfolio_test",
            }
        )


def test_destructive_helpers_reject_before_creating_an_engine(monkeypatch) -> None:
    import conftest

    def unexpected_connection(*_args, **_kwargs):
        pytest.fail("database engine must not be created for an unsafe target")

    monkeypatch.setattr(conftest, "create_async_engine", unexpected_connection)
    monkeypatch.setattr(conftest.subprocess, "run", unexpected_connection)

    with pytest.raises(DatabaseTargetError):
        conftest._drop_and_create_database(
            "postgresql://user@production.example.com/postgres",
            "portfolio_test_rollback",
        )
    with pytest.raises(DatabaseTargetError):
        conftest._drop_and_create_database(
            "postgresql://user@127.0.0.1/postgres",
            "portfolio",
        )
    with pytest.raises(DatabaseTargetError):
        conftest._reset_schema("postgresql://user@production.example.com/portfolio_test")
    with pytest.raises(DatabaseTargetError):
        conftest._run_alembic(
            ["upgrade", "head"],
            "postgresql://user@production.example.com/portfolio_test",
        )
