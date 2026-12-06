// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import http from "node:http";
import { createMockServer, startMockServer } from "./staging-email-mock.mjs";

const TOKEN = "staging-test-token";

function request(server, { method = "GET", path = "/", headers = {}, body }) {
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : address;
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: "127.0.0.1", port, method, path, headers },
      (res) => {
        let data = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => (data += chunk));
        res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: data }));
      },
    );
    req.on("error", reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

async function startServer(options = {}) {
  const server = createMockServer({ expectedToken: TOKEN, requestTimeoutMs: 1000, ...options });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
  return server;
}

const servers = [];
afterEach(async () => {
  vi.restoreAllMocks();
  while (servers.length) {
    const s = servers.pop();
    await new Promise((resolve) => s.close(resolve));
  }
});

describe("staging-email-mock", () => {
  it("GET /health returns 200 ok", async () => {
    const server = await startServer();
    servers.push(server);
    const res = await request(server, { path: "/health" });
    expect(res.status).toBe(200);
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(JSON.parse(res.body)).toEqual({ status: "ok" });
  });

  it("authenticated POST /resend returns synthetic success", async () => {
    const server = await startServer({ syntheticId: "staging-mock-email-id" });
    servers.push(server);
    const res = await request(server, {
      method: "POST",
      path: "/resend",
      headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from: "a@b.com", to: ["c@d.com"], text: "secret-body" }),
    });
    expect(res.status).toBe(200);
    expect(JSON.parse(res.body)).toEqual({ id: "staging-mock-email-id" });
  });

  it("missing token configuration prevents startup", async () => {
    const prev = process.env.MOCK_RESEND_BEARER_TOKEN;
    delete process.env.MOCK_RESEND_BEARER_TOKEN;
    try {
      expect(() => createMockServer()).toThrow(/MOCK_RESEND_BEARER_TOKEN is required/);
    } finally {
      if (prev === undefined) delete process.env.MOCK_RESEND_BEARER_TOKEN;
      else process.env.MOCK_RESEND_BEARER_TOKEN = prev;
    }
  });

  it("missing Authorization returns 401", async () => {
    const server = await startServer();
    servers.push(server);
    const res = await request(server, { method: "POST", path: "/resend", body: "{}" });
    expect(res.status).toBe(401);
    expect(JSON.parse(res.body).error).toBe("unauthorized");
  });

  it("invalid bearer token returns 401", async () => {
    const server = await startServer();
    servers.push(server);
    const res = await request(server, {
      method: "POST",
      path: "/resend",
      headers: { Authorization: "Bearer wrong-token" },
      body: "{}",
    });
    expect(res.status).toBe(401);
  });

  it("rejects credentials in query params", async () => {
    const server = await startServer();
    servers.push(server);
    const res = await request(server, {
      method: "POST",
      path: `/resend?authorization=Bearer%20${TOKEN}`,
      headers: { Authorization: `Bearer ${TOKEN}` },
      body: "{}",
    });
    expect(res.status).toBe(401);
  });

  it("request body is discarded and never appears in logs/responses", async () => {
    const logs = [];
    const spy = vi.spyOn(console, "log").mockImplementation((...args) => logs.push(args.join(" ")));
    const spyErr = vi.spyOn(console, "error").mockImplementation((...args) => logs.push(args.join(" ")));
    const server = await startServer();
    servers.push(server);
    const sentinel = "SENSITIVE_BODY_SENTINEL_SHOULD_NOT_LEAK";
    const res = await request(server, {
      method: "POST",
      path: "/resend",
      headers: { Authorization: `Bearer ${TOKEN}` },
      body: JSON.stringify({ message: sentinel, email: "secret@example.com" }),
    });
    expect(res.status).toBe(200);
    expect(res.body).not.toContain(sentinel);
    expect(res.body).not.toContain("secret@example.com");
    const allLogs = logs.join("\n");
    expect(allLogs).not.toContain(sentinel);
    expect(allLogs).not.toContain("secret@example.com");
    expect(allLogs).not.toContain(TOKEN);
    spy.mockRestore();
    spyErr.mockRestore();
  });

  it("oversized request returns 413", async () => {
    const server = await startServer({ maxBodyBytes: 64 });
    servers.push(server);
    const res = await request(server, {
      method: "POST",
      path: "/resend",
      headers: { Authorization: `Bearer ${TOKEN}` },
      body: "x".repeat(200),
    });
    expect(res.status).toBe(413);
  });

  it("unknown route returns 404", async () => {
    const server = await startServer();
    servers.push(server);
    const res = await request(server, { path: "/nope" });
    expect(res.status).toBe(404);
  });

  it("unsupported method returns 405", async () => {
    const server = await startServer();
    servers.push(server);
    const health = await request(server, { method: "POST", path: "/health" });
    expect(health.status).toBe(405);
    const resend = await request(server, { method: "GET", path: "/resend", headers: { Authorization: `Bearer ${TOKEN}` } });
    expect(resend.status).toBe(405);
  });

  it("binds and configures host/port when started", async () => {
    const prev = process.env.MOCK_RESEND_BEARER_TOKEN;
    process.env.MOCK_RESEND_BEARER_TOKEN = TOKEN;
    try {
      const server = await startMockServer({ port: 0, host: "127.0.0.1" });
      servers.push(server);
      const addr = server.address();
      expect(addr.address).toBe("127.0.0.1");
      expect(addr.port).toBeGreaterThan(0);
    } finally {
      if (prev === undefined) delete process.env.MOCK_RESEND_BEARER_TOKEN;
      else process.env.MOCK_RESEND_BEARER_TOKEN = prev;
    }
  });
});
