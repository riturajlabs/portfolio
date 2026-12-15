// Browser-layer sandbox for the public services in the built bundle.
//
// CI builds with `VITE_BACKEND_URL=http://localhost:8000` for chat, while
// contact and GitHub stay same-origin (`VITE_API_URL` is unset). During e2e we
// must guarantee two things: nothing from the browser ever reaches the real
// docker `webchat-api` service (or the internet), and chat "AI" output is
// deterministic.
//
// So chat requests to `http://localhost:8000/**` are intercepted with a canned
// SSE stream, and same-origin `/api/contact` / `/api/github` requests are
// intercepted too: contact is relayed to the disposable :8901 backend so the
// row is really persisted, while GitHub returns a benign empty payload.
//
// Cross-origin chat responses carry the CORS headers the browser would
// otherwise enforce; same-origin API responses need none but harmlessly
// include them.

import { fail } from "node:assert";

const BACKEND = `http://127.0.0.1:${process.env.E2E_BACKEND_PORT || 8901}`;
const SITE_ORIGIN = `http://127.0.0.1:${process.env.E2E_SITE_PORT || 4173}`;
const ALLOW_ORIGIN = SITE_ORIGIN;

const MODEL_NAME = "Mock AI";
const TOKENS = ["Hello from the", " e2e mock assistant!", " It works."];
const SOURCE = "webchat-docs";

function sse(event, data) {
  return `data: ${JSON.stringify({ event, data })}\n\n`;
}

export function chatSseBody() {
  const chunks = [];
  chunks.push(sse("meta", { model: MODEL_NAME }));
  chunks.push(sse("sources", [{ source: SOURCE, score: 0.91 }]));
  for (const token of TOKENS) chunks.push(sse("token", token));
  chunks.push(sse("done", MODEL_NAME));
  return chunks.join("");
}

export const MOCK_CHAT_TEXT = TOKENS.join("");
export const MOCK_CHAT_SOURCE = SOURCE;
export const MOCK_CHAT_MODEL = MODEL_NAME;

function cors(response) {
  if (!response.headers) response.headers = {};
  response.headers["Access-Control-Allow-Origin"] = ALLOW_ORIGIN;
  response.headers["Access-Control-Allow-Methods"] = "GET,POST,OPTIONS";
  response.headers["Access-Control-Allow-Headers"] = "Content-Type, Accept";
  return response;
}

export async function attachBrowserSandbox(page) {
  const sandbox = async (route) => {
    const request = route.request();
    const { pathname } = new URL(request.url());

    if (request.method() === "OPTIONS") {
      await route.fulfill(cors({ status: 204, body: "" }));
      return;
    }

    if (pathname === "/chat" || pathname === "/chat/stream") {
      await route.fulfill(
        cors({
          status: 200,
          headers: {
            "Content-Type": "text/event-stream",
            "Cache-Control": "no-store",
          },
          body: chatSseBody(),
        })
      );
      return;
    }

    if (pathname === "/api/contact") {
      const upstream = await fetch(`${BACKEND}/api/contact`, {
        method: request.method(),
        headers: { "Content-Type": "application/json" },
        body: request.postData(),
      });
      await route.fulfill(
        cors({
          status: upstream.status,
          headers: { "Content-Type": "application/json" },
          body: await upstream.text(),
        })
      );
      return;
    }

    if (pathname.startsWith("/api/github") || pathname === "/github") {
      await route.fulfill(cors({ status: 200, json: {} }));
      return;
    }

    // Hard catch-all: nothing escapes the sandbox.
    fail(`[sandbox] unexpected request reached the spec: ${request.method()} ${request.url()}`);
  };

  await page.route("http://localhost:8000/**", sandbox);
  await page.route(`${SITE_ORIGIN}/api/contact`, sandbox);
  await page.route(`${SITE_ORIGIN}/api/github**`, sandbox);
}
