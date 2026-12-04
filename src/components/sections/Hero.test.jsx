// U4 contrast regression (docs/PORTFOLIO_UPGRADE.md §7 U4): the
// above-the-fold hero text the axe gate scans must draw its colour from
// link/status tokens that pass AA in both themes. `--primary` as text
// (#2563EB) is only 3.45:1 on the dark background — the exact
// `color-contrast` nodes U4 fixes at source. This pins the three fixes:
// the greeting and the resume outline button use `--link`, the
// availability pill uses `--success-text`, and both tokens exist in
// both theme blocks of variables.css (docs/DESIGN_SYSTEM.md D4).

import { readFileSync } from "node:fs";
import path from "node:path";
import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import Hero from "./Hero";
import { profile as realProfile } from "../../lib/publicContent";

function readStyle(name) {
    return readFileSync(
        path.resolve(process.cwd(), `src/styles/${name}`),
        "utf8"
    );
}

describe("Hero (U4 contrast: link/status tokens at source)", () => {
    it("renders the gated hero text nodes the rules target", () => {
        const { container } = render(<Hero />);

        expect(container.querySelector(".hero-greeting")).toBeTruthy();
        expect(container.querySelector(".hero-status > span")).toBeTruthy();
        expect(container.querySelector(".btn-outline")).toBeTruthy();
    });

    it("paints the greeting with the link token, not --primary", () => {
        const rule = readStyle("hero.css").match(
            /\.hero-greeting\s*\{[^}]*\}/
        )?.[0];

        expect(rule, ".hero-greeting rule missing").toBeTruthy();
        expect(rule).toMatch(/color:\s*var\(--link\)/);
        expect(rule).not.toMatch(/--primary/);
    });

    it("paints the availability pill text with the success-text token", () => {
        const rule = readStyle("hero.css").match(
            /\.hero-status\s*>\s*span\s*\{[^}]*\}/
        )?.[0];

        expect(rule, ".hero-status > span rule missing").toBeTruthy();
        expect(rule).toMatch(/color:\s*var\(--success-text\)/);
    });

    it("defines --success-text and --link in both theme token blocks", () => {
        const vars = readStyle("variables.css");
        const lightStart = vars.indexOf('[data-theme="light"]');
        expect(lightStart).toBeGreaterThan(-1);

        const darkBlock = vars.slice(0, lightStart);
        const lightBlock = vars.slice(lightStart);

        expect(darkBlock).toMatch(/--success-text:\s*#22C55E/);
        expect(lightBlock).toMatch(/--success-text:\s*#166534/);
        expect(darkBlock).toMatch(/--link:\s*#60A5FA/);
        expect(lightBlock).toMatch(/--link:\s*#1D4ED8/);
    });

    it("paints the resume outline button text with the link token", () => {
        const rule = readStyle("button.css").match(
            /\.btn-outline\s*\{[^}]*\}/
        )?.[0];

        expect(rule, ".btn-outline rule missing").toBeTruthy();
        expect(rule).toMatch(/color:\s*var\(--link\)/);
        expect(rule).toMatch(/border-color:\s*var\(--primary/);
    });
});

describe("Hero (CMS resume)", () => {
    it("labels the region and links to the CMS resume when present", () => {
        render(<Hero />);

        expect(screen.getByRole("region", { name: "Home" })).toBeTruthy();
        expect(screen.getByRole("link", { name: /download resume/i })).toHaveAttribute(
            "href",
            realProfile.resume
        );
    });

    it("shows a clear message instead of a broken download when the resume is missing", async () => {
        vi.resetModules();
        vi.doMock("../../lib/publicContent", () => ({
            profile: { ...realProfile, resume: "" },
            socials: [],
        }));

        try {
            const { default: FreshHero } = await import("./Hero");
            render(<FreshHero />);

            expect(
                screen.getByText("Resume is currently unavailable.")
            ).toBeTruthy();
            expect(
                screen.queryByRole("link", { name: /download resume/i })
            ).toBeNull();
        } finally {
            vi.doUnmock("../../lib/publicContent");
            vi.resetModules();
        }
    });
});

function readHeroStats(container) {
    return Array.from(container.querySelectorAll(".hero-stat")).map((node) => ({
        label: node.querySelector("span")?.textContent,
        value: node.querySelector("h3")?.textContent,
    }));
}

async function renderHeroWith(options = {}) {
    const {
        stats,
        projects = [],
        certifications = [],
        resume = "/api/resume",
        name = "Test Developer",
        title = "Software Engineer",
    } = options;

    vi.resetModules();
    vi.doMock("../../generated/content", () => ({
        projects,
        certifications,
        seo: { url: "https://example.test/" },
    }));
    vi.doMock("../../lib/publicContent", () => ({
        profile: {
            availableForInternship: false,
            description: "Test description",
            greeting: "Hello",
            internshipText: "Available",
            location: "Test City",
            name,
            profileImage: "/portrait.webp",
            resume,
            roles: ["Software Engineer"],
            stats,
            title,
        },
        socials: [],
    }));

    const { default: FreshHero } = await import("./Hero");
    return render(<FreshHero />);
}

describe("Hero (CMS content contracts)", () => {
    afterEach(() => {
        vi.doUnmock("../../generated/content");
        vi.doUnmock("../../lib/publicContent");
        vi.resetModules();
    });

    it("renders valid CMS-provided stats", async () => {
        const { container } = await renderHeroWith({
            stats: [
                { label: "Projects", value: "12" },
                { label: "DSA Problems", value: "50+" },
            ],
        });

        expect(readHeroStats(container)).toEqual([
            { label: "Projects", value: "12" },
            { label: "DSA Problems", value: "50+" },
        ]);
    });

    it.each([
        ["missing", undefined],
        ["empty", []],
    ])("falls back to generated counts when stats are %s", async (_case, stats) => {
        const { container } = await renderHeroWith({
            stats,
            projects: [{ slug: "one" }, { slug: "two", indexable: false }],
            certifications: [{}, {}, {}],
        });

        expect(readHeroStats(container)).toEqual([
            { label: "Projects", value: "1" },
            { label: "Certifications", value: "3" },
        ]);
        expect(container.textContent).not.toContain("MERN");
    });

    it("renders only valid entries when CMS stats contain unexpected values", async () => {
        const { container } = await renderHeroWith({
            stats: [
                null,
                { label: "  Projects  ", value: "  12  " },
                { label: "", value: "ignored" },
                { label: "Numeric", value: 7 },
                { label: "DSA Problems", value: "50+" },
            ],
        });

        expect(readHeroStats(container)).toEqual([
            { label: "Projects", value: "12" },
            { label: "DSA Problems", value: "50+" },
        ]);
    });

    it("falls back when CMS stats are not an array", async () => {
        const { container } = await renderHeroWith({
            stats: "Projects: 4",
            projects: [{ slug: "one" }],
            certifications: [{}, {}],
        });

        expect(readHeroStats(container)).toEqual([
            { label: "Projects", value: "1" },
            { label: "Certifications", value: "2" },
        ]);
    });

    it("accepts canonical http(s) and root-relative resume URLs", async () => {
        for (const [resume, expected] of [
            ["https://example.test/resume.pdf", "https://example.test/resume.pdf"],
            ["HTTPS://EXAMPLE.TEST/Resume.PDF", "https://example.test/Resume.PDF"],
            ["https://example.test", "https://example.test/"],
            ["/api/resume", "/api/resume"],
        ]) {
            const { container } = await renderHeroWith({ resume });
            const link = container.querySelector(".hero-buttons a[download]");

            expect(link).toHaveAttribute("href", expected);
            expect(link).toHaveAttribute("download");
        }
    });

    it.each([
        "//evil.test/resume.pdf",
        "javascript:alert(1)",
        "data:application/pdf;base64,AAAA",
        "mailto:someone@example.test",
        "https://user:pass@example.test/resume.pdf",
        "https://example.test/resume.pdf?x=%5Cevil",
        "https://example.test/resume.pdf x",
    ])("does not create a resume link for %s", async (resume) => {
        const { container } = await renderHeroWith({ resume });

        expect(container.querySelector(".hero-buttons a[download]")).toBeNull();
        expect(container.querySelector(".hero-resume-note")).toBeTruthy();
    });

    it("describes the portrait using the CMS name", async () => {
        const { container } = await renderHeroWith({ name: "Ada Lovelace" });

        expect(container.querySelector(".hero-image")).toHaveAttribute(
            "alt",
            "Portrait of Ada Lovelace"
        );
    });

    describe("Preview resume isolation", () => {
        afterEach(() => {
            vi.unstubAllGlobals();
            vi.doUnmock("../../generated/content");
            vi.doUnmock("../../lib/publicContent");
            vi.resetModules();
        });

        it.each([
            "/api/resume",
            "/API/resume/",
            "/api/%72esume",
            "https://portfolio-api-j7xc.onrender.com/api/resume",
            "https://riturajlabs.vercel.app/api/resume",
            "https://portfolio-lxdx.onrender.com/api/resume",
            "http://example.test/resume.pdf",
        ])("does not render a resume link in Preview for %s", async (resume) => {
            vi.stubGlobal("__VERCEL_ENV__", "preview");
            const { container } = await renderHeroWith({ resume });

            expect(container.querySelector(".hero-buttons a[download]")).toBeNull();
            expect(container.querySelector(".hero-resume-note")).toBeTruthy();
        });

        it.each([
            ["/Ritu_Raj_Full_Stack_Developer_Resume.pdf", "/Ritu_Raj_Full_Stack_Developer_Resume.pdf"],
            ["https://cdn.example.com/resume.pdf", "https://cdn.example.com/resume.pdf"],
        ])("preserves safe resume %s in Preview", async (resume, expected) => {
            vi.stubGlobal("__VERCEL_ENV__", "preview");
            const { container } = await renderHeroWith({ resume });
            const link = container.querySelector(".hero-buttons a[download]");

            expect(link).toHaveAttribute("href", expected);
        });
    });
});
