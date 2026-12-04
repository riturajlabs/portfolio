// @vitest-environment node

import { webcrypto } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@vercel/functions", () => ({
    ipAddress: vi.fn(),
    next: vi.fn((options = {}) => ({
        forwardedHeaders: options.request?.headers,
    })),
    rewrite: vi.fn((destination, options = {}) => ({
        destination: String(destination),
        forwardedHeaders: options.request?.headers,
    })),
}));

import { ipAddress, next, rewrite } from "@vercel/functions";
import middleware, { config } from "../middleware.js";
import { isProductionHostname } from "../src/lib/productionOrigins.js";

const vercelConfig = JSON.parse(
    readFileSync(resolve(process.cwd(), "vercel.json"), "utf-8"),
);

const BLOCKED_ROOTS = Object.freeze([
    "/api/chat",
    "/api/admin",
    "/api/resume",
    "/api/github",
    "/health",
    "/ready",
]);

const NESTED_AND_ALTERNATE_PATHS = Object.freeze([
    "/api/chat/",
    "/api/chat/stream",
    "/api/chat/stream/",
    "/api/chat%2Fstream",
    "/api/chat/..%2F..%2Fapi%2Fadmin",
    "/api/admin/",
    "/api/admin/projects/example",
    "/api/admin/auth/login",
    "/api/admin/uploads",
    "/api/admin/profile/resume",
    "/API/ADMIN/projects",
    "/api/%61dmin/projects",
    "/api/admin%2Fprojects",
    "/api/admin%252Fprojects",
    "//api/admin/projects",
    "/api/resume/",
    "/api/resume/extra",
    "/api/resume%2Fextra",
    "/api/github/",
    "/api/github/extra",
    "/api/github%2Fextra",
    "/health/",
    "/health/extra",
    "/health%2Fextra",
    "/ready/",
    "/ready/extra",
    "/ready%2Fextra",
]);

const METHODS = Object.freeze([
    "GET",
    "HEAD",
    "POST",
    "PUT",
    "PATCH",
    "DELETE",
    "OPTIONS",
]);

const PUBLIC_PATHS = Object.freeze([
    "/",
    "/projects/example/",
    "/admin",
    "/admin/login",
    "/api/content",
    "/robots.txt",
    "/sitemap.xml",
    "/llms.txt",
    "/assets/app.js",
]);

const PREVIEW_ALLOWED_PRODUCTION_REWRITES = new Set(["/api/contact"]);

function makeRequest(pathname, method = "GET") {
    return new Request(`https://portfolio.example${pathname}`, { method });
}

function productionRewrites() {
    return vercelConfig.rewrites.filter(({ destination }) => {
        let hostname;
        try {
            hostname = new URL(destination).hostname;
        } catch {
            return false;
        }
        return isProductionHostname(hostname);
    });
}

beforeEach(() => {
    vi.stubGlobal("crypto", webcrypto);
    vi.stubEnv("VERCEL_ENV", "preview");
    vi.stubEnv("BACKEND_API_KEY", "");
    vi.mocked(ipAddress).mockReset();
    vi.mocked(next).mockClear();
    vi.mocked(rewrite).mockClear();
});

afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
});

describe("Vercel Preview route isolation", () => {
    it.each(
        BLOCKED_ROOTS.flatMap((pathname) =>
            METHODS.map((method) => [pathname, method])
        ),
    )("blocks %s %s in Preview", async (pathname, method) => {
        const response = await middleware(makeRequest(pathname, method));

        expect(response.status).toBe(404);
        expect(vi.mocked(next)).not.toHaveBeenCalled();
        expect(vi.mocked(rewrite)).not.toHaveBeenCalled();
    });

    it.each(NESTED_AND_ALTERNATE_PATHS)(
        "blocks nested or alternate Preview path %s",
        async (pathname) => {
            const response = await middleware(makeRequest(pathname));

            expect(response.status).toBe(404);
            expect(vi.mocked(next)).not.toHaveBeenCalled();
            expect(vi.mocked(rewrite)).not.toHaveBeenCalled();
        },
    );

    it("blocks chat even when BACKEND_API_KEY is configured", async () => {
        vi.stubEnv("BACKEND_API_KEY", "must-not-be-used-in-preview");

        const response = await middleware(
            makeRequest("/api/chat/stream", "POST"),
        );

        expect(response.status).toBe(404);
        expect(vi.mocked(next)).not.toHaveBeenCalled();
        expect(vi.mocked(rewrite)).not.toHaveBeenCalled();
    });

    it.each(["", "development", "staging", "Preview", "production-ish"])(
        "fails closed when VERCEL_ENV is %j",
        async (vercelEnv) => {
            vi.stubEnv("VERCEL_ENV", vercelEnv);

            for (const pathname of ["/api/chat/stream", "/api/admin/projects"]) {
                const response = await middleware(makeRequest(pathname, "POST"));

                expect(response.status, `${vercelEnv} ${pathname}`).toBe(404);
            }

            expect(vi.mocked(next)).not.toHaveBeenCalled();
            expect(vi.mocked(rewrite)).not.toHaveBeenCalled();
        },
    );

    it("fails closed when VERCEL_ENV is absent", async () => {
        const previous = process.env.VERCEL_ENV;
        delete process.env.VERCEL_ENV;

        try {
            const response = await middleware(
                makeRequest("/api/admin/projects"),
            );

            expect(response.status).toBe(404);
            expect(vi.mocked(next)).not.toHaveBeenCalled();
            expect(vi.mocked(rewrite)).not.toHaveBeenCalled();
        } finally {
            if (previous === undefined) {
                delete process.env.VERCEL_ENV;
            } else {
                process.env.VERCEL_ENV = previous;
            }
        }
    });

    it.each(PUBLIC_PATHS)(
        "keeps unrelated Preview route %s available",
        async (pathname) => {
            await middleware(makeRequest(pathname));

            expect(vi.mocked(next)).toHaveBeenCalledOnce();
            expect(vi.mocked(rewrite)).not.toHaveBeenCalled();
        },
    );
});

describe("Vercel Production routing", () => {
    beforeEach(() => {
        vi.stubEnv("VERCEL_ENV", "production");
        vi.stubEnv("BACKEND_API_KEY", "existing-chat-secret");
    });

    it.each(BLOCKED_ROOTS)(
        "does not block Production route %s",
        async (pathname) => {
            await middleware(makeRequest(pathname));

            expect(vi.mocked(next)).toHaveBeenCalledOnce();
            expect(vi.mocked(rewrite)).not.toHaveBeenCalled();
        },
    );

    it("injects the chat key only on the chat route", async () => {
        vi.mocked(ipAddress).mockReturnValue("203.0.113.7");

        await middleware(makeRequest("/api/chat/stream", "POST"));

        const chatHeaders = vi.mocked(next).mock.calls[0][0].request.headers;
        expect(chatHeaders.get("x-api-key")).toBe("existing-chat-secret");
        expect(chatHeaders.get("x-vercel-client-ip")).toBe("203.0.113.7");

        vi.mocked(next).mockClear();
        await middleware(makeRequest("/api/admin/projects"));

        expect(vi.mocked(next)).toHaveBeenCalledWith();
    });

    it("keeps every Production rewrite covered by the middleware matcher", () => {
        const rewrites = productionRewrites();
        expect(rewrites.length).toBeGreaterThan(0);

        for (const { source, destination } of rewrites) {
            if (PREVIEW_ALLOWED_PRODUCTION_REWRITES.has(source)) continue;

            expect(
                config.matcher,
                `${source} -> ${destination} has no Preview isolation matcher`,
            ).toContain(source);
        }
    });

    it("covers exact and nested paths for every isolated root", () => {
        for (const pathname of BLOCKED_ROOTS) {
            expect(config.matcher).toContain(pathname);
            expect(config.matcher).toContain(`${pathname}/:path*`);
        }
    });
});
