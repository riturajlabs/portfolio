"""Contact message persistence and delivery via Resend.

`POST /api/contact` is the contact form's write path. This module owns the two
things the route composes: storing a `contact_message` row, and delivering the
same contents by email.

The ordering is fixed by `DATABASE.md` §5.6 and `API.md` §5.2: **store first,
then send**. The row is committed as `status='unread'`,
`delivery_status='pending'` before Resend is called, so a Resend outage loses
nothing — the message exists, and the route marks it `failed` instead of letting
it disappear with the request.

Resend speaks HTTPS rather than SMTP because Render's free tier blocks outbound
SMTP; the same endpoint `ai_service` used is reused here so the outbound contract
does not change.
"""

from __future__ import annotations

import logging
import re
from typing import Any

import httpx
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import get_settings
from app.models import ContactMessage

logger = logging.getLogger("app.contact")
_EMAIL_RE = re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}")

# Characters that can terminate an SMTP header line. A contact `name` or a
# subject must never contain one: even though Resend's HTTPS API takes JSON (not
# raw headers), a value that later reaches an `email.message` header writer or a
# log line must not be able to forge one. The request schema rejects these too;
# this is the last boundary before the outbound call, so it defends even a direct
# caller of `send_via_resend`.
_HEADER_UNSAFE = str.maketrans({"\r": " ", "\n": " ", "\x00": " "})


def _single_line(value: str) -> str:
    """Collapse CR/LF/NUL to spaces so a value cannot inject a header line."""
    return value.translate(_HEADER_UNSAFE)


def derive_subject(name: str) -> str:
    """The subject stored when the form supplies none.

    The frontend that exists today sends only name/email/message (`API.md` §2.3),
    but the database requires a subject (3–150 chars). Deriving it server-side
    keeps an unmodified form working without inventing a page-level field; the
    text mirrors what `ai_service` put on the outgoing email.
    """
    return f"Portfolio contact: {name}"


async def create_message(
    db: AsyncSession,
    *,
    name: str,
    email: str,
    subject: str,
    message: str,
    source_ip_hash: str | None,
    user_agent: str | None,
) -> ContactMessage:
    """Insert the row as `unread`/`pending` and commit it before any send attempt."""
    record = ContactMessage(
        name=name,
        email=email,
        subject=subject,
        message=message,
        source_ip_hash=source_ip_hash,
        user_agent=user_agent,
    )
    db.add(record)
    await db.commit()
    await db.refresh(record)
    return record


async def mark_delivery(db: AsyncSession, record: ContactMessage, delivery_status: str) -> None:
    """Record the Resend outcome. `failed` is a real state, not an error: the
    row must survive a send outage so nothing is lost (`DATABASE.md` §5.6)."""
    record.delivery_status = delivery_status
    await db.commit()


def _safe_provider_error_name(value: Any) -> str | None:
    if not isinstance(value, str):
        return None
    name = value.strip()
    if not name:
        return None
    # Keep only a compact machine-readable token; never log raw provider text.
    return re.sub(r"[^A-Za-z0-9_.-]+", "_", name)[:64] or None


def _redact_provider_detail(value: Any) -> str | None:
    if not isinstance(value, str):
        return None
    detail = value.strip()
    if not detail:
        return None
    if _EMAIL_RE.search(detail) or "<" in detail or ">" in detail:
        return "<email>"
    # Never log provider message text; it may contain personal data.
    return None


def _provider_error_fields(response: httpx.Response) -> dict[str, Any]:
    fields: dict[str, Any] = {"status_code": response.status_code}
    try:
        body = response.json()
    except Exception:
        fields["provider_error_body"] = "unparseable error body"
        return fields

    if isinstance(body, dict):
        name = _safe_provider_error_name(body.get("name"))
        if name:
            fields["provider_error_name"] = name
        detail = _redact_provider_detail(body.get("message"))
        if detail:
            fields["provider_error_detail"] = detail
        if "name" not in body and "message" not in body:
            fields["provider_error_body"] = "unrecognized error body"
        return fields

    fields["provider_error_body"] = "unrecognized error body"
    return fields


async def send_via_resend(
    *,
    name: str,
    email: str,
    message: str,
    transport: httpx.AsyncBaseTransport | None = None,
) -> str:
    """Deliver `name`/`email`/`message` through Resend's HTTPS API and return the message id.

    Asynchronous (`httpx.AsyncClient`): this runs inside the async request path,
    and the synchronous client would block the event loop for the duration of the
    outbound call — stalling every other request on the same worker.

    `transport` exists only so the outbound call can be exercised against an
    `httpx.MockTransport` in tests; the route never passes it and production uses
    the default network transport.

    Raises:
        RuntimeError: Resend is not configured (`RESEND_API_KEY` unset).
        httpx.HTTPError: The API was unreachable or answered with an error.
    """
    settings = get_settings()
    if not settings.RESEND_API_KEY:
        raise RuntimeError(
            "Resend is not configured on the server (RESEND_API_KEY missing)."
        )

    safe_name = _single_line(name)
    # `email` is an `EmailStr` (no CR/LF possible), but run it through the same
    # transform so no header path can be forged if that validation ever loosens.
    safe_email = _single_line(email)

    payload = {
        "from": settings.CONTACT_FROM_EMAIL,
        "to": [settings.CONTACT_TO_EMAIL],
        "reply_to": [safe_email],
        "subject": f"Portfolio contact: {safe_name}",
        "text": (
            f"Name:    {safe_name}\n"
            f"Email:   {safe_email}\n"
            f"Message:\n\n{message}\n"
        ),
    }
    headers = {
        "Authorization": f"Bearer {settings.RESEND_API_KEY}",
        "Content-Type": "application/json",
        "User-Agent": "riturajlabs-portfolio/1.0",
    }

    # 10 s: Resend is normally sub-second, and the route stores the row first, so
    # a long hang would otherwise occupy a server worker for nothing.
    async with httpx.AsyncClient(timeout=10.0, transport=transport) as client:
        response = await client.post(
            settings.RESEND_API_URL, json=payload, headers=headers
        )

    if response.status_code >= 400:
        error_fields = _provider_error_fields(response)
        safe_parts = ["contact_provider_response_failed", f"status={response.status_code}"]
        error_name = error_fields.get("provider_error_name")
        if error_name:
            safe_parts.append(f"error={error_name}")
        error_body = error_fields.get("provider_error_body")
        if error_body:
            safe_parts.append(str(error_body))
        error_detail = error_fields.get("provider_error_detail")
        if error_detail:
            safe_parts.append(f"detail={error_detail}")
        # Stable event name for structured filtering; message includes safe tokens
        # for human-readable logs without exposing provider PII/body content.
        logger.log(
            logging.ERROR,
            " ".join(safe_parts),
            extra={
                "event": "contact_provider_response_failed",
                "error": "HTTPStatusError",
                "provider": "resend",
                "operation": "send",
                **error_fields,
            },
        )
        raise httpx.HTTPStatusError(
            f"Resend returned {response.status_code}",
            request=response.request,
            response=response,
        )

    try:
        return response.json().get("id", "")
    except Exception:  # pragma: no cover - a 2xx without a JSON id is a Resend change
        return ""