// @vitest-environment node

import { describe, expect, it } from "vitest";

import {
    ContentApiUrlError,
    resolveContentApiUrl,
} from "./contentApiUrl.js";

describe("resolveContentApiUrl", () => {
    it("accepts the canonical endpoint unchanged", () => {
        expect(
            resolveContentApiUrl({
                CONTENT_API_URL: "https://example.com/api/content",
            })
        ).toBe("https://example.com/api/content");
    });

    it("keeps the local default outside Vercel Preview", () => {
        expect(resolveContentApiUrl({})).toBe(
            "http://127.0.0.1:8001/api/content"
        );
        expect(
            resolveContentApiUrl({
                VERCEL_ENV: "production",
                CONTENT_API_URL: "https://portfolio-api-j7xc.onrender.com/api/content",
            })
        ).toBe("https://portfolio-api-j7xc.onrender.com/api/content");
    });

    it("requires an explicit content API for Vercel Preview builds", () => {
        expect(() => resolveContentApiUrl({ VERCEL_ENV: "preview" })).toThrow(
            /CONTENT_API_URL must be set/
        );
        expect(() =>
            resolveContentApiUrl({
                VERCEL_ENV: "preview",
                CONTENT_API_URL: "",
            })
        ).toThrow(/CONTENT_API_URL must be set/);
    });

    it.each([
        "https://portfolio-api-j7xc.onrender.com/api/content",
        "https://PORTFOLIO-API-J7XC.ONRENDER.COM./api/content",
        "https://riturajlabs.vercel.app/api/content",
        "https://portfolio-lxdx.onrender.com/api/content",
    ])("rejects production content API in Preview: %s", (value) => {
        expect(() =>
            resolveContentApiUrl({
                VERCEL_ENV: "preview",
                CONTENT_API_URL: value,
            })
        ).toThrow(/must not target a known production origin/);
    });

    it("accepts an explicit non-production content API in Preview", () => {
        expect(
            resolveContentApiUrl({
                VERCEL_ENV: "preview",
                CONTENT_API_URL: "https://portfolio-staging.example/api/content",
            })
        ).toBe("https://portfolio-staging.example/api/content");
    });

    it.each([
        "https://example.com/api/content?token=SENSITIVE_MARKER",
        "https://user:pass@example.com/api/content",
        "http://user:pa/ss@example.com/api/content",
        " https://example.com/api/content",
        "https://example.com/",
        "ftp://example.com/api/content",
    ])("does not echo unsafe CONTENT_API_URL %s", (value) => {
        let error;
        try {
            resolveContentApiUrl({ CONTENT_API_URL: value });
        } catch (caught) {
            error = caught;
        }

        expect(error).toBeInstanceOf(ContentApiUrlError);
        expect(error.message).not.toContain("SENSITIVE_MARKER");
        expect(error.message).not.toContain("user:pass");
        expect(error.message).not.toContain("user:pa/ss");
    });
});
