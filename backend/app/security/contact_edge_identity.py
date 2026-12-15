"""Verify short-lived Vercel assertions for public contact requests."""

from __future__ import annotations

import hashlib
import hmac
import ipaddress
import re
import threading
import time
from typing import TYPE_CHECKING

from fastapi import HTTPException, Request

from app.config import get_settings

if TYPE_CHECKING:
    from app.config import Settings

CONTACT_EDGE_VERSION_HEADER = "x-contact-edge-version"
CONTACT_EDGE_KEY_ID_HEADER = "x-contact-edge-key-id"
CONTACT_EDGE_CLIENT_IP_HEADER = "x-contact-edge-client-ip"
CONTACT_EDGE_TIMESTAMP_HEADER = "x-contact-edge-timestamp"
CONTACT_EDGE_NONCE_HEADER = "x-contact-edge-nonce"
CONTACT_EDGE_SIGNATURE_HEADER = "x-contact-edge-signature"
CONTACT_EDGE_MAX_AGE_SECONDS = 60

_KEY_ID = re.compile(r"^[A-Za-z0-9._-]{1,32}$")
_TIMESTAMP = re.compile(r"^(0|[1-9]\d{0,10})$")
_NONCE = re.compile(r"^[A-Za-z0-9_-]{22}$")
_SIGNATURE = re.compile(r"^[0-9a-f]{64}$")
_MAX_REPLAY_ENTRIES = 65_536
_REPLAY_LOCK = threading.Lock()
_SEEN_NONCES: dict[tuple[str, str], int] = {}


def _canonical_ip(value: str | None) -> str | None:
    if value is None:
        return None
    try:
        parsed = ipaddress.ip_address(value)
    except ValueError:
        return None
    canonical = str(parsed)
    return canonical if canonical == value else None


def _signing_payload(key_id: str, client_ip: str, timestamp: str, nonce: str) -> bytes:
    return "\n".join(
        (
            "contact-edge-v1",
            key_id,
            client_ip,
            timestamp,
            "POST",
            "/api/contact",
            nonce,
        )
    ).encode("utf-8")


def verify_contact_edge_identity(
    request: Request,
    settings: Settings | None = None,
    now: int | None = None,
) -> str | None:
    """Return a verified canonical client IP, rejecting malformed or replayed assertions."""
    settings = settings or get_settings()
    headers = request.headers
    version = headers.get(CONTACT_EDGE_VERSION_HEADER)
    key_id = headers.get(CONTACT_EDGE_KEY_ID_HEADER)
    client_ip = headers.get(CONTACT_EDGE_CLIENT_IP_HEADER)
    timestamp_text = headers.get(CONTACT_EDGE_TIMESTAMP_HEADER)
    nonce = headers.get(CONTACT_EDGE_NONCE_HEADER)
    signature = headers.get(CONTACT_EDGE_SIGNATURE_HEADER)

    if (
        version != "1"
        or key_id is None
        or not _KEY_ID.fullmatch(key_id)
        or client_ip is None
        or timestamp_text is None
        or not _TIMESTAMP.fullmatch(timestamp_text)
        or nonce is None
        or not _NONCE.fullmatch(nonce)
        or signature is None
        or not _SIGNATURE.fullmatch(signature)
        or request.method != "POST"
        or request.url.path != "/api/contact"
    ):
        return None

    canonical_ip = _canonical_ip(client_ip)
    if canonical_ip is None:
        return None

    timestamp = int(timestamp_text)
    current_time = int(time.time()) if now is None else now
    if abs(current_time - timestamp) > CONTACT_EDGE_MAX_AGE_SECONDS:
        return None

    secret = settings.contact_edge_signing_keys.get(key_id)
    if secret is None:
        return None
    expected = hmac.new(
        secret.encode("utf-8"),
        _signing_payload(key_id, canonical_ip, timestamp_text, nonce),
        hashlib.sha256,
    ).hexdigest()
    if not hmac.compare_digest(signature, expected):
        return None

    expires_at = timestamp + CONTACT_EDGE_MAX_AGE_SECONDS + 1
    nonce_key = (key_id, nonce)
    with _REPLAY_LOCK:
        if len(_SEEN_NONCES) >= _MAX_REPLAY_ENTRIES:
            expired = [key for key, expiry in _SEEN_NONCES.items() if expiry <= current_time]
            for key in expired:
                del _SEEN_NONCES[key]
        if len(_SEEN_NONCES) >= _MAX_REPLAY_ENTRIES:
            return None
        if _SEEN_NONCES.get(nonce_key, 0) > current_time:
            return None
        _SEEN_NONCES[nonce_key] = expires_at
    return canonical_ip


def resolve_contact_client_ip(request: Request) -> str | None:
    """Use only the signed assertion in strict mode, or the socket peer in transition mode."""
    settings = get_settings()
    if settings.CONTACT_REQUIRE_SIGNED_EDGE_IDENTITY:
        return verify_contact_edge_identity(request, settings)

    peer = request.client
    if peer is None or not peer.host:
        return None
    return _canonical_ip(peer.host)


def require_contact_client_ip(request: Request) -> str:
    """Resolve contact identity and reject unverifiable strict-mode requests."""
    client_ip = resolve_contact_client_ip(request)
    if client_ip is None:
        raise HTTPException(
            status_code=403,
            detail="Contact submission is unavailable.",
        )
    return client_ip
