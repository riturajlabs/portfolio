"""Backend implementation of the shared URL contract.

Canonicalization behavior is specified in ``docs/URL_CONTRACT.md`` and checked
against the shared vectors. Nothing here reads the network or the database.
"""

from __future__ import annotations

import ipaddress
import re
from typing import Any
from urllib.parse import SplitResult, quote, unquote_to_bytes, urlsplit, urlunsplit

import idna

PROJECT_SLUG_MAX_LENGTH = 80
PROJECT_SLUG_PATTERN = re.compile(r"^[a-z0-9]+(?:-[a-z0-9]+)*$")

_LOCAL_IMAGE_PREFIX = "/images/projects/"
_WEBP_SUFFIX = ".webp"
_FORBIDDEN_LITERALS = frozenset({'"', "'", "<", ">", "\\"})
_ENCODED_BACKSLASH = re.compile(r"%5c", re.IGNORECASE)
_MALFORMED_PERCENT_ESCAPE = re.compile(r"%(?![0-9a-f]{2})", re.IGNORECASE)
_ENCODED_CONTROL_CHARACTER = re.compile(
    r"%(?:0[0-9a-f]|1[0-9a-f]|7f|[89][0-9a-f])", re.IGNORECASE
)
_EMAIL_PATTERN = re.compile(r"^mailto:([^?]+)(?:\?(.*))?$")
_MAILTO_QUERY_DELIMITER = re.compile(r"[?#]")
_ADDRESS_PATTERN = re.compile(
    r"^[^\s@:?#/]+@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$",
    re.ASCII | re.IGNORECASE,
)
_ABSOLUTE_SCHEME_PATTERN = re.compile(r"^[a-z][a-z0-9+.-]*:", re.IGNORECASE)
_IPV4_NUMBER = re.compile(r"(?:[0-9]+|0x[0-9a-f]+)\Z", re.IGNORECASE)
_PATH_SAFE = "/%:@!$&()*+,;=[]|.-_~"
_QUERY_SAFE = "/?%:@!$&()*+,;=[]|^`{}-._~"
_FRAGMENT_SAFE = "/?#%:@!$&()*+,;=[]|^{}-._~"


def _has_forbidden_chars(value: str) -> bool:
    if _ENCODED_BACKSLASH.search(value):
        return True
    return any(
        ord(char) <= 0x20
        or 0x7F <= ord(char) <= 0x9F
        or 0xD800 <= ord(char) <= 0xDFFF
        or char in _FORBIDDEN_LITERALS
        or char.isspace()
        or char == "\ufeff"
        for char in value
    )


def _raw_hostname(netloc: str) -> tuple[str, bool] | None:
    if not netloc or "@" in netloc:
        return None
    if netloc.startswith("["):
        closing_bracket = netloc.find("]")
        if closing_bracket == -1:
            return None
        suffix = netloc[closing_bracket + 1 :]
        if suffix and re.fullmatch(r":[0-9]+", suffix) is None:
            return None
        return netloc[1:closing_bracket], True
    if netloc.count(":") > 1:
        return None
    if ":" in netloc:
        hostname, port = netloc.rsplit(":", 1)
        if not port.isascii() or not port.isdigit():
            return None
    else:
        hostname = netloc
    return (hostname, False) if hostname else None


def _ends_in_number(hostname: str) -> bool:
    without_trailing_dot = hostname.removesuffix(".")
    final_label = without_trailing_dot.rsplit(".", 1)[-1]
    return _IPV4_NUMBER.fullmatch(final_label) is not None


def _canonical_host(raw_hostname: str, is_ipv6: bool) -> str | None:
    if is_ipv6:
        if "%" in raw_hostname:
            return None
        try:
            return ipaddress.IPv6Address(raw_hostname).compressed.lower()
        except ipaddress.AddressValueError:
            return None

    try:
        decoded_hostname = unquote_to_bytes(raw_hostname).decode("utf-8")
        ascii_hostname = idna.encode(
            decoded_hostname,
            uts46=True,
            transitional=False,
            std3_rules=True,
        ).decode("ascii").lower()
    except (UnicodeDecodeError, idna.IDNAError):
        return None

    if _ends_in_number(ascii_hostname):
        try:
            address = ipaddress.IPv4Address(ascii_hostname)
        except ipaddress.AddressValueError:
            return None
        canonical_address = str(address)
        return canonical_address if decoded_hostname == canonical_address else None
    return ascii_hostname


def _parse_external_url(value: Any) -> SplitResult | None:
    if not isinstance(value, str) or value in ("", "#"):
        return None
    if _has_forbidden_chars(value) or _MALFORMED_PERCENT_ESCAPE.search(value):
        return None
    try:
        parsed = urlsplit(value)
    except ValueError:
        return None
    if parsed.scheme.lower() not in ("http", "https"):
        return None
    if "@" in parsed.netloc or parsed.username or parsed.password:
        return None
    if not parsed.hostname:
        return None
    try:
        port = parsed.port
    except ValueError:
        return None
    raw_host = _raw_hostname(parsed.netloc)
    if raw_host is None:
        return None
    canonical_host = _canonical_host(*raw_host)
    if canonical_host is None:
        return None

    scheme = parsed.scheme.lower()
    netloc = f"[{canonical_host}]" if raw_host[1] else canonical_host
    default_port = 80 if scheme == "http" else 443
    if port is not None and port != default_port:
        netloc = f"{netloc}:{port}"
    return parsed._replace(scheme=scheme, netloc=netloc)


def _normalize_path(path: str) -> str:
    segments = path.split("/")
    normalized: list[str] = []
    for index, segment in enumerate(segments):
        folded = segment.lower()
        is_last = index == len(segments) - 1
        if folded in (".", "%2e"):
            if is_last:
                normalized.append("")
        elif folded in ("..", ".%2e", "%2e.", "%2e%2e"):
            if len(normalized) > 1:
                normalized.pop()
            if is_last:
                normalized.append("")
        else:
            normalized.append(segment)
    return "/".join(normalized)


def _serialize_external(parsed: SplitResult) -> str:
    return urlunsplit(
        (
            parsed.scheme,
            parsed.netloc,
            quote(_normalize_path(parsed.path) if parsed.path else "/", safe=_PATH_SAFE),
            quote(parsed.query, safe=_QUERY_SAFE),
            quote(parsed.fragment, safe=_FRAGMENT_SAFE),
        )
    )


def normalize_external_url(value: Any) -> str | None:
    """Return the canonical ExternalUrl form, or ``None`` when invalid."""
    parsed = _parse_external_url(value)
    return _serialize_external(parsed) if parsed is not None else None


def is_external_url(value: Any) -> bool:
    return normalize_external_url(value) is not None


def normalize_project_slug(value: Any) -> str | None:
    """Return an explicit ProjectSlug unchanged, or ``None`` when invalid."""
    if (
        not isinstance(value, str)
        or len(value) > PROJECT_SLUG_MAX_LENGTH
        or PROJECT_SLUG_PATTERN.fullmatch(value) is None
    ):
        return None
    return value


def is_project_slug(value: Any) -> bool:
    return normalize_project_slug(value) is not None


def _normalize_local_image_url(value: Any) -> str | None:
    if not isinstance(value, str) or not value.startswith(_LOCAL_IMAGE_PREFIX):
        return None
    if not value.endswith(_WEBP_SUFFIX):
        return None
    slug = value[len(_LOCAL_IMAGE_PREFIX) : -len(_WEBP_SUFFIX)]
    return value if is_project_slug(slug) else None


def normalize_image_url(value: Any) -> str | None:
    """Accept an approved local project path or a canonical ExternalUrl."""
    return _normalize_local_image_url(value) or normalize_external_url(value)


def is_image_url(value: Any) -> bool:
    return normalize_image_url(value) is not None


def _is_safe_internal_path(value: Any) -> bool:
    return (
        isinstance(value, str)
        and value.startswith("/")
        and not value.startswith("//")
        and not _has_forbidden_chars(value)
    )


def normalize_resume_url(value: Any) -> str | None:
    """Accept a canonical ExternalUrl or a single-leading-slash internal path."""
    external = normalize_external_url(value)
    if external is not None:
        return external
    return value if _is_safe_internal_path(value) else None


def is_resume_url(value: Any) -> bool:
    return normalize_resume_url(value) is not None


def normalize_generic_href(value: Any) -> str | None:
    """Accept ``#fragment``, a safe root-relative path, or an ExternalUrl."""
    if not isinstance(value, str) or value in ("", "#"):
        return None
    if _has_forbidden_chars(value):
        return None
    if value.startswith("#"):
        return value if len(value) > 1 else None
    if value.startswith("/"):
        return None if value.startswith("//") else value
    return normalize_external_url(value)


def is_generic_href(value: Any) -> bool:
    return normalize_generic_href(value) is not None


def normalize_email_href(value: Any) -> str | None:
    """Validate a ``mailto:`` href used only at email-specific boundaries."""
    if (
        not isinstance(value, str)
        or _has_forbidden_chars(value)
        or _MALFORMED_PERCENT_ESCAPE.search(value)
        or _ENCODED_CONTROL_CHARACTER.search(value)
    ):
        return None
    match = _EMAIL_PATTERN.fullmatch(value)
    if match is None or normalize_email_address(match.group(1)) is None:
        return None
    if match.group(2) is not None and _MAILTO_QUERY_DELIMITER.search(match.group(2)):
        return None
    return value


def is_email_href(value: Any) -> bool:
    return normalize_email_href(value) is not None


def normalize_email_address(value: Any) -> str | None:
    """Validate a *bare* stored address; ``mailto:`` is never stored."""
    if not isinstance(value, str) or ":" in value or value.lower().startswith("mailto:"):
        return None
    if (
        _has_forbidden_chars(value)
        or _MALFORMED_PERCENT_ESCAPE.search(value)
        or _ENCODED_CONTROL_CHARACTER.search(value)
    ):
        return None
    return value if _ADDRESS_PATTERN.fullmatch(value) is not None else None


def is_email_address(value: Any) -> bool:
    return normalize_email_address(value) is not None


def is_absolute_scheme(value: Any) -> bool:
    return isinstance(value, str) and _ABSOLUTE_SCHEME_PATTERN.match(value) is not None


def _normalize_items(value: Any, key: str, normalizer: Any) -> Any:
    if not isinstance(value, list):
        return value
    result: list[Any] = []
    for item in value:
        if isinstance(item, dict) and key in item:
            normalized = normalizer(item[key])
            if normalized is not None:
                result.append({**item, key: normalized})
                continue
        result.append(item)
    return result


def normalize_case_study_urls(value: Any) -> Any:
    """Normalize case-study URLs before validation/persistence.

    Invalid values are left untouched so the case-study Pydantic model rejects
    them; the normalizer never turns an invalid URL into a valid one.
    """
    if not isinstance(value, dict):
        return value

    result = dict(value)
    architecture = result.get("architecture")
    if isinstance(architecture, dict):
        updated_architecture = dict(architecture)
        diagram = updated_architecture.get("diagram")
        if isinstance(diagram, dict):
            updated_architecture["diagram"] = _normalize_items(
                [diagram], "src", normalize_image_url
            )[0]
        result["architecture"] = updated_architecture

    if "gallery" in result:
        result["gallery"] = _normalize_items(
            result["gallery"], "src", normalize_image_url
        )
    if "links" in result:
        result["links"] = _normalize_items(
            result["links"], "url", normalize_external_url
        )

    outcomes = result.get("outcomes")
    if isinstance(outcomes, list):
        updated_outcomes: list[Any] = []
        for outcome in outcomes:
            if isinstance(outcome, dict) and isinstance(outcome.get("evidence"), dict):
                evidence = dict(outcome["evidence"])
                if "url" in evidence:
                    normalized = normalize_external_url(evidence["url"])
                    if normalized is not None:
                        evidence["url"] = normalized
                updated_outcomes.append({**outcome, "evidence": evidence})
            else:
                updated_outcomes.append(outcome)
        result["outcomes"] = updated_outcomes

    return result
