// U5 regression (docs/PORTFOLIO_UPGRADE.md §7 U5): the prerendered
// project pages gain a header band and a sticky, no-JS section nav.
// These tests pin the authorable contract: the nav exists, every
// anchor it emits resolves to a section the page actually renders
// (no dead links), sections carry the ids the nav targets, and the
// CSS carries the U5 theme-consistency fixes (link tokens for hover
// text, --secondary-text for the category chip, the sticky/focus
// rules the static pages need without global.css).

import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";

import ProjectPage from "./ProjectPage";

function readStyle(name) {
    return readFileSync(
        path.resolve(process.cwd(), `src/styles/${name}`),
        "utf8"
    );
}

// A fixture that renders every conditional block: real slug (the
// image-dimensions map keys on it), tech, highlights, category.
// live/github left as "#" so no external action buttons render.
const PROJECT = {
    title: "WebChat AI",
    description: "A multi-tenant AI support chatbot.",
    slug: "webchat-ai",
    image: "/images/projects/webchat-ai.webp",
    imageAlt: "WebChat AI dashboard",
    category: "AI SaaS",
    live: "#",
    github: "#",
    techStack: ["React", "Node.js", "Gemini"],
    highlights: ["Multi-tenant by design"],
};

function renderPage(overrides = {}) {
    return render(<ProjectPage project={{ ...PROJECT, ...overrides }} />);
}

function expectNoUnsafeUrls(container) {
    for (const node of container.querySelectorAll("a[href], img[src]")) {
        const value = node.getAttribute(node.tagName === "A" ? "href" : "src");
        expect(value, `${node.tagName} ${value}`).not.toMatch(
            /^(?:javascript:|data:|vbscript:|file:|\/\/)/i
        );
    }
}

describe("ProjectPage (U5 header band + sticky section nav)", () => {
    it("renders a labelled section nav", () => {
        const { container } = render(<ProjectPage project={PROJECT} />);

        const nav = container.querySelector(".project-page-section-nav");
        expect(nav, "sticky section nav missing").toBeTruthy();
        expect(nav).toHaveAttribute("aria-label", "Section navigation");
    });

    it("emits only anchors that resolve to a section on the page", () => {
        const { container } = render(<ProjectPage project={PROJECT} />);

        const links = container.querySelectorAll(
            ".project-page-section-nav a"
        );
        expect(links.length).toBeGreaterThan(0);

        for (const link of links) {
            const id = link.getAttribute("href").slice(1);
            expect(
                container.querySelector(`#${id}`),
                `nav links to #${id} but no such section exists`
            ).toBeTruthy();
        }

        // The sections that always render are always linked.
        const hrefs = [...links].map((a) => a.getAttribute("href"));
        expect(hrefs).toContain("#project-about");
        expect(hrefs).toContain("#project-tech");
        expect(hrefs).toContain("#project-highlights");
    });

    it("gives the content sections the ids the nav targets", () => {
        const { container } = render(<ProjectPage project={PROJECT} />);

        expect(container.querySelector("#project-about")).toBeTruthy();
        expect(container.querySelector("#project-tech")).toBeTruthy();
        expect(container.querySelector("#project-highlights")).toBeTruthy();
    });

    it("does not expose admin sign-in notices on public project pages", () => {
        const { container } = render(
            <ProjectPage project={{ ...PROJECT, requiresAuth: true }} />
        );

        expect(container.querySelector(".project-auth-notice")).toBeNull();
        expect(
            screen.queryByRole("link", { name: "Sign in to the admin area" })
        ).toBeNull();
    });

    it("keeps explicit image dimensions on the LCP figure", () => {
        const { container } = render(<ProjectPage project={PROJECT} />);

        const img = container.querySelector(".project-page-figure img");
        expect(img, "project figure image missing").toBeTruthy();
        expect(img).toHaveAttribute("width");
        expect(img).toHaveAttribute("height");
        expect(img).toHaveAttribute("loading", "eager");
    });

    it("styles the header as a raised band and the nav as sticky", () => {
        const css = readStyle("project-page.css");

        const header = css.match(/\.project-page-header\s*\{[^}]*\}/)?.[0];
        expect(header, ".project-page-header rule missing").toBeTruthy();
        expect(header).toMatch(/border-radius:\s*var\(--radius-card\)/);
        expect(header).toMatch(/var\(--card\)/);

        const nav = css.match(/\.project-page-section-nav\s*\{[^}]*\}/)?.[0];
        expect(nav, ".project-page-section-nav rule missing").toBeTruthy();
        expect(nav).toMatch(/position:\s*sticky/);
        expect(nav).toMatch(/top:\s*0/);

        const navLink = css.match(
            /\.project-page-section-nav a\s*\{[^}]*\}/
        )?.[0];
        expect(navLink, "nav link rule missing").toBeTruthy();
        expect(navLink).toMatch(/min-height:\s*44px/);

        expect(css).toMatch(/scroll-margin-top/);
        expect(css).toMatch(/\.project-page-section-nav a:focus-visible/);
    });

    it("paints page hover text with link tokens and the chip with --secondary-text", () => {
        const css = readStyle("project-page.css");

        const backHover = css.match(/\.project-page-back:hover\s*\{[^}]*\}/)?.[0];
        expect(backHover, ".project-page-back:hover rule missing").toBeTruthy();
        expect(backHover).toMatch(/color:\s*var\(--link-hover\)/);

        const relatedHover = css.match(
            /\.project-page-related-link:hover\s*\{[^}]*\}/
        )?.[0];
        expect(relatedHover, "related-link hover rule missing").toBeTruthy();
        expect(relatedHover).toMatch(/color:\s*var\(--link-hover\)/);

        const chip = css.match(/\.project-page-category\s*\{[^}]*\}/)?.[0];
        expect(chip, ".project-page-category rule missing").toBeTruthy();
        expect(chip).toMatch(/color:\s*var\(--secondary-text\)/);

        const tech = css.match(/\.project-page-tech li\s*\{[^}]*\}/)?.[0];
        expect(tech, ".project-page-tech li rule missing").toBeTruthy();
        expect(tech).toMatch(/color:\s*var\(--link\)/);
        expect(tech).toMatch(/background:\s*var\(--primary-soft\)/);
    });

    it("keeps the related link at ≥44px", () => {
        const css = readStyle("project-page.css");
        const related = css.match(/\.project-page-related-link\s*\{[^}]*\}/)?.[0];

        expect(related, ".project-page-related-link rule missing").toBeTruthy();
        expect(related).toMatch(/min-height:\s*44px/);
        expect(css).not.toMatch(/\.project-auth-notice/);
    });
});

describe("ProjectPage (URL contract)", () => {
    it("keeps approved HTTP and HTTPS external URLs clickable", () => {
        const { container } = renderPage({
            live: "http://localhost:4173/demo",
            github: "https://github.com/riturajlabs/webchat-AI",
        });

        const live = screen.getByRole("link", { name: "Live demo" });
        const github = screen.getByRole("link", { name: "View source code" });

        expect(live).toHaveAttribute("href", "http://localhost:4173/demo");
        expect(live).toHaveAttribute("target", "_blank");
        expect(live.getAttribute("rel")).toContain("noopener");
        expect(github).toHaveAttribute(
            "href",
            "https://github.com/riturajlabs/webchat-AI"
        );
        expect(github.getAttribute("rel")).toContain("noreferrer");
        expect(container.querySelector(".project-page-figure img")).toBeTruthy();
        expectNoUnsafeUrls(container);
    });

    it("keeps approved local and absolute HTTP(S) image URLs", () => {
        const images = [
            "/images/projects/webchat-ai.webp",
            "https://cdn.example.com/images/projects/webchat-ai.webp",
        ];

        for (const image of images) {
            const { container, unmount } = renderPage({ image });
            const img = container.querySelector(".project-page-figure img");

            expect(img, `approved image ${image} missing`).toBeTruthy();
            expect(img).toHaveAttribute("src", image);
            expect(img).toHaveAttribute("width");
            expect(img).toHaveAttribute("height");
            expectNoUnsafeUrls(container);
            unmount();
        }
    });

    it("drops unsafe external links and image sources", () => {
        const { container } = renderPage({
            live: "javascript:alert(1)",
            github: "data:text/html,<script>alert(1)</script>",
            image: "javascript:alert(1)",
        });

        expect(screen.queryByRole("link", { name: "Live demo" })).toBeNull();
        expect(screen.queryByRole("link", { name: "View source code" })).toBeNull();
        expect(container.querySelector(".project-page-figure img")).toBeNull();
        expectNoUnsafeUrls(container);
    });

    it("rejects protocol-relative, malformed, empty, and placeholder URLs", () => {
        const unsafeValues = [
            "vbscript:msgbox(1)",
            "file:///etc/passwd",
            "//evil.example/x",
            "https://",
            "http://",
            "not a url",
            "#",
            "",
        ];

        for (const value of unsafeValues) {
            const { container, unmount } = renderPage({
                live: value,
                github: value,
                image: value,
            });

            expect(
                screen.queryByRole("link", { name: "Live demo" }),
                `live URL ${value} became a link`
            ).toBeNull();
            expect(
                screen.queryByRole("link", { name: "View source code" }),
                `source URL ${value} became a link`
            ).toBeNull();
            expect(
                container.querySelector(".project-page-figure img"),
                `image URL ${value} became an image source`
            ).toBeNull();
            expectNoUnsafeUrls(container);
            unmount();
        }
    });

    it("emits only validated root-relative related-project paths", () => {
        const { container } = renderPage();
        const links = container.querySelectorAll(".project-page-related-link");

        expect(links.length).toBeGreaterThan(0);
        for (const link of links) {
            expect(link.getAttribute("href")).toMatch(
                /^\/projects\/[a-z0-9]+(?:-[a-z0-9]+)*\/$/
            );
        }
        expectNoUnsafeUrls(container);
    });
});
