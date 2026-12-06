# Staging Email Mock

**Status:** Staging-only, no-op mock. **Not for production email delivery.**

## Purpose
`scripts/staging-email-mock.mjs` provides a minimal Resend-compatible endpoint for isolated staging. It accepts contact-delivery requests and returns a synthetic success response **without** sending, forwarding, logging, persisting, or retaining email content.

## Endpoints
- `GET /health` → `200 {"status":"ok"}`
- `POST /resend` → `200 {"id":"staging-mock-email-id"}` when authenticated

Unknown routes return `404`. Unsupported methods return `405`.

## Authentication
- `POST /resend` requires `Authorization: Bearer <token>`.
- The expected token is read from `MOCK_RESEND_BEARER_TOKEN`.
- If `MOCK_RESEND_BEARER_TOKEN` is missing/empty at startup, the service **fails closed** and does not start.
- Credentials in query params or body are never accepted.
- Missing/invalid credentials return `401`.

## Privacy / Data Handling
- Request bodies are **discarded**, never parsed into application fields, never logged, never persisted, never forwarded, and never included in responses.
- A bounded request-size limit is enforced (`MOCK_RESEND_MAX_BODY_BYTES`, default 1 MiB); oversized requests return `413`.
- No third-party network calls or real email delivery.
- Logs are minimal operational logs only; no request headers, auth values, bodies, email addresses, or message data.

## Runtime Configuration
| Variable | Required | Purpose |
|---|---:|---|
| `MOCK_RESEND_BEARER_TOKEN` | Yes | Staging-only bearer token required by `POST /resend`. |
| `PORT` | Render-provided | Listen port. Defaults to `10000` for local dev only. |
| `MOCK_RESEND_MAX_BODY_BYTES` | No | Bounded discard limit; default `1048576`. |
| `MOCK_RESEND_REQUEST_TIMEOUT_MS` | No | Request timeout; default `10000`. |

## Render (separate approval required)
- Render service creation and deployment require **separate explicit approval**.
- Configure `MOCK_RESEND_BEARER_TOKEN` later through Render's secret store; never commit it.
- Never expose this mock publicly without bearer auth; treat it as staging-only infrastructure.
- Suggested hosted shape when approved: Node web service, bind `0.0.0.0:$PORT`, health check `/health`, auto-deploy off unless explicitly approved.

## Local dev
```bash
MOCK_RESEND_BEARER_TOKEN=test-token node scripts/staging-email-mock.mjs
```
