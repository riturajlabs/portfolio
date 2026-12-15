"""Fail-closed target validation for destructive PostgreSQL test fixtures."""

from __future__ import annotations

from collections.abc import Mapping
from ipaddress import ip_address

from sqlalchemy.engine import URL, make_url
from sqlalchemy.exc import ArgumentError

from app.config import normalise_database_url

TEST_DATABASE_NAMES = frozenset(
    {
        "portfolio_test",
        "portfolio_test_case_study",
        "portfolio_test_image_slug",
        "portfolio_test_pristine",
        "portfolio_test_rollback",
        "portfolio_test_rollback_preexisting",
        "portfolio_test_unmigrated",
    }
)
ADMIN_DATABASE_NAME = "postgres"
TEST_PORT = 5432
TEST_SOCKET_DIRECTORY = "/var/run/postgresql"


class DatabaseTargetError(ValueError):
    """Raised when a database URL cannot be proven to target a disposable test DB."""


def validate_database_url(
    url: str,
    *,
    allowed_databases: frozenset[str],
    expected_database: str | None = None,
) -> str:
    """Validate a local PostgreSQL URL without opening a connection."""
    if not isinstance(url, str) or not url.strip():
        raise DatabaseTargetError("Database URL is missing.")
    if any(ord(character) < 32 for character in url):
        raise DatabaseTargetError("Database URL contains control characters.")

    try:
        normalized_url = normalise_database_url(url)
    except ValueError as exc:
        raise DatabaseTargetError("Database URL is malformed.") from exc

    try:
        parsed = make_url(normalized_url)
        port = parsed.port
    except (ArgumentError, TypeError, ValueError) as exc:
        raise DatabaseTargetError("Database URL is malformed.") from exc

    if parsed.drivername != "postgresql+asyncpg":
        raise DatabaseTargetError("Database URL must use the normalized async PostgreSQL driver.")
    if not parsed.username:
        raise DatabaseTargetError("Database URL must identify a local database user.")
    if parsed.database not in allowed_databases:
        raise DatabaseTargetError("Database name is not on the disposable-test allowlist.")
    if expected_database is not None and parsed.database != expected_database:
        raise DatabaseTargetError(f"Database URL must target the {expected_database!r} database.")
    if port not in (None, TEST_PORT):
        raise DatabaseTargetError(f"Database port must be {TEST_PORT}.")

    query = dict(parsed.query)
    if parsed.host is None:
        if query != {"host": TEST_SOCKET_DIRECTORY} or port is not None:
            raise DatabaseTargetError(f"Unix-socket targets must use only {TEST_SOCKET_DIRECTORY!r}.")
        return normalized_url

    if query:
        raise DatabaseTargetError("Database URL query overrides are not allowed.")
    try:
        address = ip_address(parsed.host)
    except ValueError as exc:
        raise DatabaseTargetError(
            "Database host must be a loopback IP address or the approved Unix socket."
        ) from exc
    if not address.is_loopback:
        raise DatabaseTargetError("Database host must be a loopback IP address.")
    return normalized_url


def validate_test_database_url(url: str) -> str:
    return validate_database_url(url, allowed_databases=TEST_DATABASE_NAMES)


def validate_admin_database_url(url: str) -> str:
    return validate_database_url(
        url,
        allowed_databases=frozenset({ADMIN_DATABASE_NAME}),
        expected_database=ADMIN_DATABASE_NAME,
    )


def validate_disposable_database_name(name: str) -> str:
    if name not in TEST_DATABASE_NAMES:
        raise DatabaseTargetError("Database name is not on the disposable-test allowlist.")
    return name


def resolve_test_database_url(environ: Mapping[str, str]) -> str:
    """Resolve and validate the effective test URL, including environment overrides."""
    if "TEST_DATABASE_URL" in environ:
        raw_url = environ["TEST_DATABASE_URL"].strip()
        if not raw_url:
            raise DatabaseTargetError("TEST_DATABASE_URL is set but empty.")
    else:
        host = environ.get("PGHOST", "").strip()
        user = environ.get("PGUSER", "").strip()
        database = environ.get("PGDATABASE", "").strip()
        if not (host and user and database):
            raise DatabaseTargetError(
                "No test database configured. Set TEST_DATABASE_URL or PGHOST, PGUSER, and PGDATABASE."
            )

        port_text = environ.get("PGPORT", str(TEST_PORT)).strip()
        try:
            port = int(port_text)
        except ValueError as exc:
            raise DatabaseTargetError("PGPORT must be a valid port number.") from exc
        if port != TEST_PORT:
            raise DatabaseTargetError(f"PGPORT must be {TEST_PORT}.")
        password = environ.get("PGPASSWORD")
        is_socket = host.startswith("/")
        try:
            raw_url = URL.create(
                "postgresql+asyncpg",
                username=user,
                password=password or None,
                host=None if is_socket else host,
                port=None if is_socket else port,
                database=database,
                query={"host": host} if is_socket else None,
            ).render_as_string(hide_password=False)
        except (ArgumentError, TypeError, ValueError) as exc:
            raise DatabaseTargetError("PG* database settings are malformed.") from exc

    return validate_test_database_url(raw_url)
