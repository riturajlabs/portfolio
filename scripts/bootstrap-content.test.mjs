// @vitest-environment node

import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it, vi } from "vitest";

import { main } from "../scripts/bootstrap-content.mjs";
import {
    resolveBootstrapUrl,
    safeBootstrapTarget,
    validateBootstrapUrl,
} from "../src/lib/bootstrapUrl.js";

const rootDir = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    ".."
);
const source = readFileSync(
    path.join(rootDir, "scripts", "bootstrap-content.mjs"),
    "utf8"
);

const PASSWORD = "SENTINEL_PASSWORD_123";
const TOKEN = "SENTINEL_TOKEN_012345678901234567890123456789";
const SNAPSHOT_MARKER = "SENTINEL_SNAPSHOT_MARKER";
const REDIRECT_MARKER = "SENTINEL_REDIRECT_TARGET";
const SNAPSHOT = { marker: SNAPSHOT_MARKER };

function envWith(overrides = {}) {
    return {
        ADMIN_EMAIL: "owner@example.test",
        ADMIN_PASSWORD: PASSWORD,
        ADMIN_BOOTSTRAP_TOKEN: TOKEN,
        BOOTSTRAP_URL: "https://example.test/api/admin/bootstrap",
        ...overrides,
    };
}

function stubExit() {
    vi.spyOn(process, "exit").mockImplementation((code) => {
        throw new Error(`EXIT:${code}`);
    });
}

function stubLogs() {
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
}

function loggedText() {
    return [...console.log.mock.calls, ...console.error.mock.calls]
        .flat()
        .map((part) => String(part))
        .join("\n");
}

function expectNoSecretsInLogs() {
    const logs = loggedText();
    for (const secret of [PASSWORD, TOKEN, SNAPSHOT_MARKER, REDIRECT_MARKER]) {
        expect(logs).not.toContain(secret);
    }
}

function okResponse() {
    return {
        status: 200,
        ok: true,
        json: async () => ({ admin_email: "owner@example.test", summary: {} }),
    };
}

afterEach(() => {
    vi.restoreAllMocks();
});

describe("bootstrap URL boundary", () => {
    it("accepts validated HTTPS admin bootstrap URLs", () => {
        expect(
            resolveBootstrapUrl({
                BOOTSTRAP_URL: "https://example.com/api/admin/bootstrap",
            })
        ).toBe("https://example.com/api/admin/bootstrap");
    });

    it.each([
        "http://localhost:3000/api/admin/bootstrap",
        "http://127.0.0.1:3000/api/admin/bootstrap",
        "http://[::1]:3000/api/admin/bootstrap",
    ])("accepts loopback HTTP for local development: %s", (value) => {
        expect(resolveBootstrapUrl({ BOOTSTRAP_URL: value })).toBe(value);
    });

    it("derives the admin endpoint from a validated CONTENT_API_URL", () => {
        expect(
            resolveBootstrapUrl({
                CONTENT_API_URL: "https://example.com/api/content",
            })
        ).toBe("https://example.com/api/admin/bootstrap");
        expect(
            resolveBootstrapUrl({
                CONTENT_API_URL: "http://localhost:8001/api/content",
            })
        ).toBe("http://localhost:8001/api/admin/bootstrap");
    });

    it.each([
        " http://example.com/api/admin/bootstrap",
        "http://example.com/api/admin/bootstrap ",
        "\thttp://example.com/api/admin/bootstrap",
        "http://example.com/api/admin/bootstrap\n",
        "http://example.com/api/admin/bootstrap",
        "https://example.com/api/content",
        "https://example.com/api/admin/bootstrap?token=SENSITIVE_MARKER",
        "https://example.com/api/admin/bootstrap#fragment",
        "https://user:pass@example.com/api/admin/bootstrap",
        "HTTPS://example.com/api/admin/bootstrap/",
        "//example.com/api/admin/bootstrap",
        "https://example.com/api/admin/bootstrap extra",
    ])("rejects unsafe bootstrap URL %s without echoing it", (value) => {
        let error;
        try {
            validateBootstrapUrl(value);
        } catch (caught) {
            error = caught;
        }

        expect(error).toBeDefined();
        expect(error.message).not.toContain("SENSITIVE_MARKER");
        expect(error.message).not.toContain("user:pass");
    });

    it("rejects whitespace-only overrides through resolveBootstrapUrl", () => {
        expect(() =>
            resolveBootstrapUrl({
                BOOTSTRAP_URL: "   ",
                CONTENT_API_URL: "https://example.test/api/content",
            })
        ).toThrow(/BOOTSTRAP_URL must not contain leading or trailing whitespace/);
    });

    it("uses a credential-free log target", () => {
        expect(
            safeBootstrapTarget(
                "https://user:pass@example.com/api/admin/bootstrap"
            )
        ).toBe("https://example.com/api/admin/bootstrap");
        expect(source).toContain("safeBootstrapTarget(url)");
        expect(source).not.toContain("console.log(`[bootstrap] POST ${url}`)");
    });
});

describe("bootstrap POST execution boundary", () => {
    it("passes redirect: error and makes exactly one request", async () => {
        stubExit();
        stubLogs();
        const fetchImpl = vi.fn(async () => okResponse());

        await expect(
            main({ env: envWith(), fetchImpl, snapshot: SNAPSHOT })
        ).rejects.toThrow("EXIT:0");

        expect(fetchImpl).toHaveBeenCalledTimes(1);
        const [url, init] = fetchImpl.mock.calls[0];
        expect(url).toBe("https://example.test/api/admin/bootstrap");
        expect(init.redirect).toBe("error");
        expect(init.method).toBe("POST");
        expect(JSON.stringify(init)).not.toContain(REDIRECT_MARKER);
        expectNoSecretsInLogs();
    });

    it("does not follow or contact a redirect target", async () => {
        stubExit();
        stubLogs();
        const fetchImpl = vi.fn(async (url) => {
            if (String(url).includes(REDIRECT_MARKER)) {
                throw new Error("unexpected second request to redirect target");
            }
            throw new TypeError("Unexpected redirect");
        });

        await expect(
            main({ env: envWith(), fetchImpl, snapshot: SNAPSHOT })
        ).rejects.toThrow("EXIT:3");

        expect(fetchImpl).toHaveBeenCalledTimes(1);
        expect(fetchImpl.mock.calls[0][0]).not.toContain(REDIRECT_MARKER);
        expectNoSecretsInLogs();
    });

    it("never calls fetch for an invalid BOOTSTRAP_URL", async () => {
        stubExit();
        stubLogs();
        const fetchImpl = vi.fn(async () => okResponse());

        await expect(
            main({
                env: envWith({
                    BOOTSTRAP_URL: `https://example.test/api/content?token=${REDIRECT_MARKER}`,
                }),
                fetchImpl,
                snapshot: SNAPSHOT,
            })
        ).rejects.toThrow("EXIT:2");

        expect(fetchImpl).not.toHaveBeenCalled();
        expectNoSecretsInLogs();
    });
});
