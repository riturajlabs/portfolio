import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import seoConfig from "../src/config/seo.js";
import { assertEffectiveStaticSeoOrigin } from "../src/lib/staticSeoUrl.js";
import {
    isSafeProjectImageUrl,
    isSafeProjectSlug,
} from "../src/lib/projectPages.js";

const rootDir = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    ".."
);
const source = readFileSync(
    path.join(rootDir, "scripts", "generate-project-pages.mjs"),
    "utf8"
);
const discoverySource = readFileSync(
    path.join(rootDir, "scripts", "generate-seo-discovery.mjs"),
    "utf8"
);

describe("generate-project-pages slug boundary", () => {
    it("rejects slugs that could escape the projects output directory", () => {
        for (const slug of [
            "../outside",
            "..\\outside",
            "a/b",
            "/projects/a/",
            "https://evil.example/x",
        ]) {
            expect(isSafeProjectSlug(slug), `${slug} should be rejected`).toBe(
                false
            );
        }
    });

    it("validates slugs before deriving image or output paths", () => {
        const guard = source.indexOf("if (!isSafeProjectSlug(project.slug)) {");
        const imagePath = source.indexOf("const imagePath = path.join(");
        const outputDir = source.indexOf(
            'const outputDir = path.join(distDir, "projects", project.slug);'
        );

        expect(guard).toBeGreaterThan(-1);
        expect(imagePath).toBeGreaterThan(guard);
        expect(outputDir).toBeGreaterThan(guard);
    });
});

describe("generate-project-pages image boundary", () => {
    it.each([
        "javascript:alert(1)",
        "data:image/svg+xml,%3Csvg%3E%3C%2Fsvg%3E",
        "ftp://cdn.example.com/x.webp",
        "https://user:pass@cdn.example.com/x.webp",
        "https://",
        "https://exa mple.com/x.webp",
        "//cdn.example.com/x.webp",
        "/images/projects/../secret.webp",
        "/images/projects/x.png",
        "/images/projects/x.webp?query=1",
    ])("rejects unsafe or malformed project image %s", (image) => {
        expect(isSafeProjectImageUrl(image)).toBe(false);
    });

    it.each([
        "/images/projects/webchat-ai.webp",
        "https://cdn.example.com/x.webp",
        "HTTPS://cdn.example.com/x.webp",
    ])("accepts valid project image %s", (image) => {
        expect(isSafeProjectImageUrl(image)).toBe(true);
    });

    it("validates and canonicalizes images before dimension processing", () => {
        const guard = source.indexOf("if (!isSafeProjectImageUrl(project.image)) {");
        const canonical = source.indexOf(
            "if (normalizedImage !== project.image) {"
        );
        const declared = source.indexOf(
            "const declared = PROJECT_IMAGE_DIMENSIONS[project.slug];"
        );

        expect(guard).toBeGreaterThan(-1);
        expect(canonical).toBeGreaterThan(guard);
        expect(declared).toBeGreaterThan(canonical);
    });

    it("uses shared URL contracts instead of prefix-only remote detection", () => {
        expect(source).not.toMatch(/function isRemoteImage/);
        expect(source).toContain("normalizeImageUrl(project.image)");
        expect(source).toContain("normalizeExternalUrl(project.image)");
    });
});

describe("standalone static SEO origin boundary", () => {
    it("fails closed behaviorally for stale compiled site metadata", () => {
        const canonical = seoConfig.url.replace(/\/+$/, "");

        expect(() =>
            assertEffectiveStaticSeoOrigin("https://stale.example.com/", seoConfig.url)
        ).toThrow(/does not match the canonical origin/);
        expect(
            assertEffectiveStaticSeoOrigin(`${canonical}/`, seoConfig.url)
        ).toBe(canonical);
    });

    it("validates the compiled entry origin before project generation", () => {
        const guard = source.indexOf(
            "assertEffectiveStaticSeoOrigin(effectiveSiteUrl, staticSeo.url)"
        );
        const indexable = source.indexOf("const indexable = indexableProjects();");

        expect(guard).toBeGreaterThan(-1);
        expect(indexable).toBeGreaterThan(guard);
    });

    it("validates the compiled entry origin before discovery generation", () => {
        const guard = discoverySource.indexOf(
            "assertEffectiveStaticSeoOrigin(effectiveSiteUrl, staticSeo.url)"
        );
        const distCheck = discoverySource.indexOf(
            'if (!fs.existsSync(path.join(distDir, "index.html"))) {'
        );

        expect(guard).toBeGreaterThan(-1);
        expect(distCheck).toBeGreaterThan(guard);
    });

    it("validates bare discovery emails before emitting llms.txt", () => {
        const guard = discoverySource.indexOf("if (!isEmailAddress(email)) {");
        const write = discoverySource.indexOf(
            '{ name: "llms.txt", contents: llmsTxt }'
        );

        expect(guard).toBeGreaterThan(-1);
        expect(write).toBeGreaterThan(guard);
    });
});
