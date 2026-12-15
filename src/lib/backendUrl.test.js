// @vitest-environment node

import { afterEach, describe, expect, it, vi } from "vitest";

import {
    backendConfigurationError,
    previewBackendConfigurationError,
    resolveBackendBaseUrl,
    resolveBackendUrlState,
} from "./backendUrl.js";
import {
    detectRuntimeVercelEnv,
    isPreviewEnvironment,
    normalizeVercelEnv,
} from "./vercelEnvironment.js";
import viteConfig from "../../vite.config.js";

describe("vercelEnvironment", () => {
    it("normalizes and detects preview environments", () => {
        expect(normalizeVercelEnv(" Preview ")).toBe("preview");
        expect(isPreviewEnvironment("preview")).toBe(true);
        expect(isPreviewEnvironment(" PREVIEW ")).toBe(true);
        expect(isPreviewEnvironment("production")).toBe(false);
        expect(isPreviewEnvironment("")).toBe(false);
    });

    it("prefers explicit buildEnv over hostname and classifies *.vercel.app as preview", () => {
        expect(
            detectRuntimeVercelEnv({
                buildEnv: "preview",
                hostname: "custom-preview.example",
            })
        ).toBe("preview");
        expect(
            detectRuntimeVercelEnv({
                buildEnv: "production",
                hostname: "portfolio-git-feature.vercel.app",
            })
        ).toBe("production");
        expect(
            detectRuntimeVercelEnv({
                buildEnv: "",
                hostname: "riturajlabs.vercel.app.",
            })
        ).toBe("production");
        expect(
            detectRuntimeVercelEnv({
                buildEnv: "",
                hostname: "portfolio-git-feature.vercel.app",
            })
        ).toBe("preview");
        expect(
            detectRuntimeVercelEnv({
                buildEnv: "",
                hostname: "localhost",
            })
        ).toBe("");
    });
});

describe("resolveBackendBaseUrl & configuration guards", () => {
    afterEach(() => {
        vi.unstubAllEnvs();
    });

    it("returns empty origin with no error when variables are unset", () => {
        for (const vercelEnv of ["", "development", "preview", "production"]) {
            expect(resolveBackendUrlState({ vercelEnv })).toEqual({
                baseUrl: "",
                error: null,
            });
            expect(
                resolveBackendBaseUrl({
                    backendUrl: "",
                    apiUrl: "",
                    vercelEnv,
                })
            ).toBe("");
            expect(
                previewBackendConfigurationError({
                    backendUrl: "",
                    apiUrl: "",
                    vercelEnv,
                })
            ).toBeNull();
        }
    });

    it("accepts legitimate staging and local development origins", () => {
        expect(
            resolveBackendUrlState({
                backendUrl: "https://portfolio-staging.example/",
                vercelEnv: "preview",
            })
        ).toEqual({
            baseUrl: "https://portfolio-staging.example",
            error: null,
        });

        expect(
            resolveBackendUrlState({
                apiUrl: "https://staging-api.example:8443",
                vercelEnv: "preview",
            })
        ).toEqual({
            baseUrl: "https://staging-api.example:8443",
            error: null,
        });

        expect(
            resolveBackendUrlState({
                backendUrl: "http://localhost:8000/",
                vercelEnv: "",
            })
        ).toEqual({
            baseUrl: "http://localhost:8000",
            error: null,
        });

        expect(
            resolveBackendUrlState({
                backendUrl: "http://127.0.0.1:4100",
                vercelEnv: "development",
            })
        ).toEqual({
            baseUrl: "http://127.0.0.1:4100",
            error: null,
        });
    });

    it.each([
        "https://portfolio-api-j7xc.onrender.com",
        "https://portfolio-api-j7xc.onrender.com/",
        "https://PORTFOLIO-API-J7XC.ONRENDER.COM.",
        "https://portfolio-api-j7xc.onrender.com:443",
        "http://portfolio-api-j7xc.onrender.com",
        "https://portfolio-lxdx.onrender.com",
        "https://riturajlabs.vercel.app",
    ])("rejects known production origin %s in Preview", (origin) => {
        expect(
            resolveBackendBaseUrl({
                backendUrl: origin,
                vercelEnv: "preview",
            })
        ).toBe("");
        expect(
            resolveBackendBaseUrl({
                apiUrl: origin,
                vercelEnv: "preview",
            })
        ).toBe("");
        expect(
            previewBackendConfigurationError({
                backendUrl: origin,
                vercelEnv: "preview",
            })
        ).toMatch(/non-production/);
        expect(
            previewBackendConfigurationError({
                apiUrl: origin,
                vercelEnv: "preview",
            })
        ).toMatch(/non-production/);

        // Production continues to accept valid production origins if explicitly set.
        expect(
            resolveBackendBaseUrl({
                backendUrl: origin,
                vercelEnv: "production",
            })
        ).toBe(new URL(origin).origin);
        expect(
            backendConfigurationError({
                backendUrl: origin,
                vercelEnv: "production",
            })
        ).toBeNull();
    });

    it("fails closed when either VITE_BACKEND_URL or VITE_API_URL targets production in Preview", () => {
        const state = resolveBackendUrlState({
            backendUrl: "https://staging-ai.example",
            apiUrl: "https://portfolio-api-j7xc.onrender.com",
            vercelEnv: "preview",
        });

        expect(state.baseUrl).toBe("");
        expect(state.error).toMatch(/non-production/);
        expect(
            previewBackendConfigurationError({
                backendUrl: "https://staging-ai.example",
                apiUrl: "https://portfolio-api-j7xc.onrender.com",
                vercelEnv: "preview",
            })
        ).toMatch(/non-production/);
    });

    it.each([
        "   ",
        "not-a-url",
        "javascript:alert(1)",
        "data:text/plain,hello",
        "ftp://staging.example",
        "//staging.example",
        "https://user:pass@staging.example",
        "https://@staging.example",
        "https://staging.example/api",
        "https://staging.example/.",
        "https://staging.example/..",
        "https://staging.example?foo=bar",
        "https://staging.example#hash",
        "https://staging.example\\",
        "https://staging.example%5c",
        "https://2130706433",
        "https://exa%6dple.com",
        " https://staging.example",
    ])("rejects malformed or unsafe origin %j in Preview and non-Preview", (value) => {
        for (const vercelEnv of ["", "preview", "production"]) {
            expect(
                resolveBackendBaseUrl({ backendUrl: value, vercelEnv })
            ).toBe("");
            expect(
                backendConfigurationError({ backendUrl: value, vercelEnv })
            ).toBeTruthy();
        }
        expect(
            previewBackendConfigurationError({
                apiUrl: value,
                vercelEnv: "preview",
            })
        ).toBeTruthy();
    });

    it("fails Vite build in Preview when VITE_BACKEND_URL or VITE_API_URL targets production or is malformed", () => {
        vi.stubEnv("VERCEL_ENV", "preview");
        vi.stubEnv("VITE_BACKEND_URL", "https://portfolio-api-j7xc.onrender.com");
        vi.stubEnv("VITE_API_URL", "");

        expect(() =>
            viteConfig({ command: "build", mode: "production" })
        ).toThrow(/non-production/);

        vi.stubEnv("VITE_BACKEND_URL", "");
        vi.stubEnv("VITE_API_URL", "https://portfolio-lxdx.onrender.com");

        expect(() =>
            viteConfig({ command: "build", mode: "production" })
        ).toThrow(/non-production/);

        vi.stubEnv("VITE_BACKEND_URL", "javascript:alert(1)");
        vi.stubEnv("VITE_API_URL", "");

        expect(() =>
            viteConfig({ command: "build", mode: "production" })
        ).toThrow();
    });

    it("allows Vite build in Preview with legitimate staging origin and injects __VERCEL_ENV__", () => {
        vi.stubEnv("VERCEL_ENV", "preview");
        vi.stubEnv("VITE_BACKEND_URL", "https://staging-ai.example");
        vi.stubEnv("VITE_API_URL", "");

        const resolved = viteConfig({ command: "build", mode: "production" });
        expect(resolved.define.__VERCEL_ENV__).toBe('"preview"');
    });

    it("keeps VITE_BACKEND_URL chat-only in backendBaseUrl.js while preserving VITE_API_URL", async () => {
        vi.resetModules();
        vi.stubEnv("VITE_BACKEND_URL", "http://localhost:8000");
        vi.stubEnv("VITE_API_URL", "");

        const mod = await import("./backendBaseUrl.js");
        expect(mod.CHAT_BACKEND_BASE_URL).toBe("http://localhost:8000");
        expect(mod.CHAT_BACKEND_BASE_URL_ERROR).toBeNull();
        expect(mod.BACKEND_BASE_URL).toBe("");
        expect(mod.BACKEND_BASE_URL_ERROR).toBeNull();
    });
});

