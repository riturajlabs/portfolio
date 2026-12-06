// @vitest-environment node

import { describe, expect, it } from "vitest";

import {
    isProductionResumeUrl,
    resolvePublicResumeUrl,
} from "./resumeUrl.js";

describe("resolvePublicResumeUrl", () => {
    describe("relative paths", () => {
        it("preserves safe static internal resume paths in Production and Preview", () => {
            for (const path of [
                "/Ritu_Raj_Full_Stack_Developer_Resume.pdf",
                "/resume.pdf",
                "/resume.pdf?download=1#top",
                "/files/resume-2026.pdf",
            ]) {
                expect(
                    resolvePublicResumeUrl(path, { vercelEnv: "production" })
                ).toBe(path);
                expect(
                    resolvePublicResumeUrl(path, { vercelEnv: "preview" })
                ).toBe(path);
            }
        });

        it("preserves /api/resume in Production and local dev, but blocks /api resume routes in Preview", () => {
            expect(
                resolvePublicResumeUrl("/api/resume", { vercelEnv: "production" })
            ).toBe("/api/resume");
            expect(
                resolvePublicResumeUrl("/api/resume", { vercelEnv: "" })
            ).toBe("/api/resume");

            for (const blockedPath of [
                "/api/resume",
                "/api/resume/",
                "/api/resume?download=1",
                "/api/resume#top",
                "/api/resume/extra",
                "/API/RESUME",
                "/api/%72esume",
                "/api/%2572esume",
                "/api%2fresume",
                "/%61pi/resume",
                "/api/x/../resume",
                "/%2e/api/resume",
                "/api/admin/profile/resume",
                "/api/admin",
            ]) {
                expect(
                    resolvePublicResumeUrl(blockedPath, { vercelEnv: "preview" }),
                    blockedPath
                ).toBe("");
            }
        });

        it("rejects non-leading-slash relative paths in all environments", () => {
            for (const value of [
                "resume.pdf",
                "Ritu_Raj_Full_Stack_Developer_Resume.pdf",
                "./resume.pdf",
                "../api/resume",
            ]) {
                expect(
                    resolvePublicResumeUrl(value, { vercelEnv: "production" })
                ).toBe("");
                expect(
                    resolvePublicResumeUrl(value, { vercelEnv: "preview" })
                ).toBe("");
            }
        });
    });

    describe("approved external URLs", () => {
        it("preserves and canonicalizes safe HTTPS external URLs in Production and Preview", () => {
            for (const [input, expected] of [
                ["https://example.com/resume.pdf", "https://example.com/resume.pdf"],
                ["HTTPS://CDN.EXAMPLE.COM/Resume.pdf?dl=1", "https://cdn.example.com/Resume.pdf?dl=1"],
                ["https://example.test", "https://example.test/"],
            ]) {
                expect(
                    resolvePublicResumeUrl(input, { vercelEnv: "production" })
                ).toBe(expected);
                expect(
                    resolvePublicResumeUrl(input, { vercelEnv: "preview" })
                ).toBe(expected);
            }
        });
    });

    describe("known production URLs", () => {
        it.each([
            "https://portfolio-api-j7xc.onrender.com/api/resume",
            "https://PORTFOLIO-API-J7XC.ONRENDER.COM./api/resume",
            "https://portfolio-api-j7xc.onrender.com:443/resume.pdf",
            "http://portfolio-api-j7xc.onrender.com/api/resume",
            "https://portfolio-lxdx.onrender.com/api/resume",
            "https://riturajlabs.vercel.app/api/resume",
            "https://riturajlabs.vercel.app/Ritu_Raj_Full_Stack_Developer_Resume.pdf",
        ])("blocks known production URL %s in Preview while preserving Production", (url) => {
            expect(isProductionResumeUrl(url)).toBe(true);
            expect(resolvePublicResumeUrl(url, { vercelEnv: "preview" })).toBe("");
            expect(
                resolvePublicResumeUrl(url, { vercelEnv: "production" })
            ).not.toBe("");
        });
    });

    describe("malformed URLs and protocol edge cases", () => {
        it.each([
            "",
            "   ",
            null,
            undefined,
            "#",
            "#resume",
            "//cdn.example.com/resume.pdf",
            "//api/resume",
            "/api\\resume",
            "/api%5Cresume",
            "/api resume",
            "/api\u0000resume",
            "javascript:alert(1)",
            "JAVASCRIPT:alert(1)",
            "data:application/pdf;base64,AAAA",
            "vbscript:msgbox(1)",
            "mailto:someone@example.com",
            "file:///etc/passwd",
            "ftp://example.com/resume.pdf",
            "blob:https://example.com/123",
            "https://user:pass@example.com/resume.pdf",
            "https://@example.com/resume.pdf",
            "https://example.com/resume.pdf?x=%5Cevil",
            "https://example.com/resume.pdf x",
            "https://2130706433/resume.pdf",
        ])("rejects malformed or unsafe URL %j in all environments", (value) => {
            expect(
                resolvePublicResumeUrl(value, { vercelEnv: "production" })
            ).toBe("");
            expect(
                resolvePublicResumeUrl(value, { vercelEnv: "preview" })
            ).toBe("");
        });

        it("blocks cleartext HTTP, localhost, private IP literals, and malformed path escapes in Preview", () => {
            for (const url of [
                "http://example.com/resume.pdf",
                "http://localhost:8001/api/resume",
                "https://localhost/api/resume",
                "https://127.0.0.1/api/resume",
                "https://[::1]/api/resume",
                "https://10.0.0.1/resume.pdf",
                "https://intranet/resume.pdf",
                "/api/resume%ZZ",
            ]) {
                expect(
                    resolvePublicResumeUrl(url, { vercelEnv: "preview" }),
                    url
                ).toBe("");
            }

            // Existing Production / local dev behavior for valid ExternalUrl remains intact.
            expect(
                resolvePublicResumeUrl("HTTP://localhost:8001/api/resume", {
                    vercelEnv: "",
                })
            ).toBe("http://localhost:8001/api/resume");
        });
    });
});

