#!/usr/bin/env node
/**
 * Staging-only no-op Resend-compatible mock.
 *
 * Safety contract:
 * - Never delivers, forwards, logs, persists, or retains email content.
 * - Requires bearer auth for POST /resend.
 * - Fails closed if MOCK_RESEND_BEARER_TOKEN is missing.
 * - Discards request bodies with a bounded size limit.
 *
 * Not for production email delivery. Configure secrets through Render secret
 * store only when service creation/deployment is separately approved.
 */
import { createServer } from "node:http";
import { timingSafeEqual } from "node:crypto";

const HOST = "0.0.0.0";
const DEFAULT_PORT = 10000;
const MAX_BODY_BYTES = Number(process.env.MOCK_RESEND_MAX_BODY_BYTES || 1_048_576); // 1 MiB default bound
const REQUEST_TIMEOUT_MS = Number(process.env.MOCK_RESEND_REQUEST_TIMEOUT_MS || 10_000);
const SYNTHETIC_ID = "staging-mock-email-id";

function getPort() {
  const raw = process.env.PORT;
  if (raw === undefined || raw === "") return DEFAULT_PORT;
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("invalid PORT");
  }
  return port;
}

function getExpectedToken() {
  const token = process.env.MOCK_RESEND_BEARER_TOKEN;
  if (typeof token !== "string" || token.length === 0) {
    throw new Error("MOCK_RESEND_BEARER_TOKEN is required");
  }
  return token;
}

function safeTokenEquals(provided, expected) {
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function parseBearerAuthorization(headerValue) {
  if (typeof headerValue !== "string") return null;
  const match = /^Bearer[ \t]+(.+)$/i.exec(headerValue.trim());
  return match ? match[1] : null;
}

function parsePathname(url) {
  try {
    return new URL(url, "http://localhost").pathname;
  } catch {
    return "/";
  }
}

function hasCredentialInUrl(url) {
  try {
    const parsed = new URL(url, "http://localhost");
    const authParams = ["authorization", "token", "bearer", "api_key", "apikey", "access_token"];
    return authParams.some((key) => parsed.searchParams.has(key));
  } catch {
    return false;
  }
}

function writeJson(res, statusCode, body) {
  if (res.writableEnded) return;
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  res.end(payload);
}

function discardBody(req, maxBytes) {
  return new Promise((resolve) => {
    let bytes = 0;
    let settled = false;

    const finish = (result) => {
      if (settled) return;
      settled = true;
      req.removeListener("data", onData);
      req.removeListener("end", onEnd);
      req.removeListener("error", onError);
      req.removeListener("aborted", onAborted);
      req.removeListener("close", onClose);
      resolve(result);
    };

    const onData = (chunk) => {
      bytes += chunk.length;
      if (bytes > maxBytes) {
        // Discard remaining bytes without storing; signal oversized.
        req.pause();
        finish({ ok: false, status: 413, error: "too_large" });
      }
    };
    const onEnd = () => finish({ ok: true, bytes });
    const onError = () => finish({ ok: false, status: 400, error: "bad_request" });
    const onAborted = () => finish({ ok: false, status: 400, error: "aborted" });
    const onClose = () => {
      if (!req.complete) finish({ ok: false, status: 400, error: "closed" });
    };

    req.on("data", onData);
    req.on("end", onEnd);
    req.on("error", onError);
    req.on("aborted", onAborted);
    req.on("close", onClose);
  });
}

export function createMockServer(options = {}) {
  const expectedToken = options.expectedToken ?? getExpectedToken();
  const maxBodyBytes = options.maxBodyBytes ?? MAX_BODY_BYTES;
  const requestTimeoutMs = options.requestTimeoutMs ?? REQUEST_TIMEOUT_MS;
  const syntheticId = options.syntheticId ?? SYNTHETIC_ID;

  const server = createServer(async (req, res) => {
    try {
      const method = req.method || "";
      const url = req.url || "/";
      const pathname = parsePathname(url);

      if (pathname === "/health") {
        if (method !== "GET") {
          writeJson(res, 405, { error: "method_not_allowed" });
          return;
        }
        writeJson(res, 200, { status: "ok" });
        return;
      }

      if (pathname === "/resend") {
        if (method !== "POST") {
          writeJson(res, 405, { error: "method_not_allowed" });
          return;
        }

        if (hasCredentialInUrl(url)) {
          const bodyResult = await discardBody(req, maxBodyBytes);
          if (!bodyResult.ok && bodyResult.status === 413) {
            writeJson(res, 413, { error: "payload_too_large" });
            return;
          }
          writeJson(res, 401, { error: "unauthorized" });
          return;
        }

        const provided = parseBearerAuthorization(req.headers.authorization);
        if (!provided || !safeTokenEquals(provided, expectedToken)) {
          const bodyResult = await discardBody(req, maxBodyBytes);
          if (!bodyResult.ok && bodyResult.status === 413) {
            writeJson(res, 413, { error: "payload_too_large" });
            return;
          }
          writeJson(res, 401, { error: "unauthorized" });
          return;
        }

        const bodyResult = await discardBody(req, maxBodyBytes);
        if (!bodyResult.ok) {
          if (bodyResult.status === 413) {
            writeJson(res, 413, { error: "payload_too_large" });
            return;
          }
          writeJson(res, 400, { error: "bad_request" });
          return;
        }

        writeJson(res, 200, { id: syntheticId });
        return;
      }

      // For unknown routes, discard any body to avoid socket issues, then 404.
      await discardBody(req, maxBodyBytes);
      writeJson(res, 404, { error: "not_found" });
    } catch {
      if (!res.writableEnded) writeJson(res, 500, { error: "internal_error" });
    }
  });

  server.requestTimeout = requestTimeoutMs;
  server.headersTimeout = Math.max(requestTimeoutMs, 11_000);
  server.keepAliveTimeout = 5_000;
  server.maxRequestsPerSocket = 100;

  return server;
}

export function startMockServer(options = {}) {
  const expectedToken = options.expectedToken ?? getExpectedToken();
  const port = options.port ?? getPort();
  const host = options.host ?? HOST;
  const server = createMockServer({ ...options, expectedToken });

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      server.off("error", reject);
      const address = server.address();
      const actualPort = typeof address === "object" && address ? address.port : port;
      console.log(`[staging-email-mock] listening on ${host}:${actualPort}`);
      resolve(server);
    });
  });
}

function shutdown(server, signal) {
  console.log(`[staging-email-mock] received ${signal}, shutting down`);
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(1), 10_000).unref();
}

const isMain = process.argv[1] && new URL(`file://${process.argv[1]}`).href === import.meta.url;
if (isMain) {
  try {
    const server = await startMockServer();
    process.on("SIGTERM", () => shutdown(server, "SIGTERM"));
    process.on("SIGINT", () => shutdown(server, "SIGINT"));
  } catch (err) {
    console.error("[staging-email-mock] startup failed: configuration error");
    process.exit(1);
  }
}
