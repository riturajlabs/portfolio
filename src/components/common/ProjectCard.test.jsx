import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";

import ProjectCard from "./ProjectCard";

function readStyle(name) {
    return readFileSync(
        path.resolve(process.cwd(), `src/styles/${name}`),
        "utf8"
    );
}

const PROJECT = {
    title: "WebChat AI",
    description: "A multi-tenant AI support chatbot.",
    slug: "webchat-ai",
    image: "/images/projects/webchat-ai.webp",
    imageAlt: "WebChat AI dashboard",
    featured: true,
    techStack: ["React", "Node.js"],
    github: "https://github.com/riturajlabs/webchat-AI",
    live: "https://webchat-ai.vercel.app/",
};

function renderCard(overrides = {}) {
    return render(<ProjectCard project={{ ...PROJECT, ...overrides }} />);
}

describe("ProjectCard (simple action model)", () => {
    it("renders one primary case-study action and a linked image", () => {
        const { container } = render(<ProjectCard project={PROJECT} />);

        expect(screen.getByText("WebChat AI")).toBeTruthy();
        expect(screen.getByText("React")).toBeTruthy();
        expect(screen.getByText("Featured")).toBeTruthy();

        const primary = screen.getByRole("link", {
            name: "View case study: WebChat AI",
        });
        expect(primary).toHaveAttribute("href", "/projects/webchat-ai/");

        const imageLink = screen.getByRole("link", {
            name: "View case study image: WebChat AI",
        });
        expect(imageLink).toHaveAttribute("href", "/projects/webchat-ai/");

        const image = container.querySelector(".project-image-link img");
        expect(image).toHaveAttribute("width");
        expect(image).toHaveAttribute("height");
        expect(image).toHaveAttribute("loading", "lazy");
    });

    it("keeps the visible case-study label in both accessible names", () => {
        render(<ProjectCard project={PROJECT} />);

        const links = screen.getAllByRole("link", {
            name: /view case study/i,
        });
        expect(links).toHaveLength(2);

        for (const link of links) {
            expect(link.getAttribute("aria-label")).toMatch(/^View case study/);
        }
    });

    it("keeps GitHub and live demo as compact, safe external links", () => {
        render(<ProjectCard project={PROJECT} />);

        const github = screen.getByRole("link", {
            name: "View WebChat AI source code on GitHub",
        });
        expect(github).toHaveAttribute("href", PROJECT.github);
        expect(github).toHaveAttribute("target", "_blank");
        expect(github.getAttribute("rel")).toContain("noopener");
        expect(github.getAttribute("rel")).toContain("noreferrer");

        const demo = screen.getByRole("link", {
            name: "View WebChat AI live demo",
        });
        expect(demo).toHaveAttribute("href", PROJECT.live);
        expect(demo.getAttribute("rel")).toContain("noopener");
    });

    it("does not render a details modal, duplicate overlay button or admin notice", () => {
        render(<ProjectCard project={{ ...PROJECT, requiresAuth: true }} />);

        expect(screen.queryByRole("button", { name: /details/i })).toBeNull();
        expect(screen.queryByRole("dialog")).toBeNull();
        expect(screen.queryByText(/signed-in admins only/i)).toBeNull();
    });
});

describe("ProjectCard (URL contract)", () => {
    it("keeps approved HTTPS and HTTP external URLs", () => {
        renderCard({
            github: "http://github.com/riturajlabs/legacy-repo",
            live: "https://demo.example.com/app",
        });

        const github = screen.getByRole("link", {
            name: "View WebChat AI source code on GitHub",
        });
        expect(github).toHaveAttribute(
            "href",
            "http://github.com/riturajlabs/legacy-repo"
        );

        const demo = screen.getByRole("link", {
            name: "View WebChat AI live demo",
        });
        expect(demo).toHaveAttribute("href", "https://demo.example.com/app");
    });

    it("keeps root-relative case-study paths and approved image URLs", () => {
        const card = renderCard();
        const primary = screen.getByRole("link", {
            name: "View case study: WebChat AI",
        });
        expect(primary).toHaveAttribute("href", "/projects/webchat-ai/");
        expect(card.container.querySelector(".project-image-link img"))
            .toHaveAttribute("src", "/images/projects/webchat-ai.webp");
        card.unmount();

        const remote = renderCard({
            image: "https://cdn.example.com/projects/webchat-ai.webp",
        });
        expect(remote.container.querySelector(".project-image-link img"))
            .toHaveAttribute("src", "https://cdn.example.com/projects/webchat-ai.webp");
        remote.unmount();
    });

    it("does not create external links for unsafe or malformed URLs", () => {
        const unsafe = [
            "javascript:alert(1)",
            "data:text/html,%3Cscript%3Ealert(1)%3C%2Fscript%3E",
            "vbscript:msgbox(1)",
            "file:///etc/passwd",
            "//evil.example/repo",
            "/projects/webchat-ai/",
            "not a url",
            "https://",
            "",
            "   ",
        ];

        for (const value of unsafe) {
            const card = renderCard({ github: value, live: value });

            expect(screen.queryByRole("link", { name: /source code on GitHub/ }))
                .toBeNull();
            expect(screen.queryByRole("link", { name: /live demo/ })).toBeNull();
            for (const anchor of card.container.querySelectorAll("a[href]")) {
                expect(anchor.getAttribute("href")).toMatch(/^\/projects\/[a-z0-9-]+\/$/);
            }
            card.unmount();
        }
    });

    it("does not render images or case-study links from unsafe values", () => {
        const unsafeImages = [
            "javascript:alert(1)",
            "data:image/svg+xml,%3Csvg%3E%3C%2Fsvg%3E",
            "vbscript:msgbox(1)",
            "file:///etc/passwd",
            "//evil.example/image.webp",
            "/images/projects/../../etc/passwd.webp",
            "https://",
            "",
        ];

        for (const image of unsafeImages) {
            const card = renderCard({ image });
            expect(screen.queryByRole("link", { name: /case study image/ }))
                .toBeNull();
            expect(card.container.querySelector("img")).toBeNull();
            card.unmount();
        }

        const badSlug = renderCard({ slug: "../bad" });
        expect(screen.queryByRole("link", { name: /View case study/ })).toBeNull();
        expect(screen.queryByRole("link", { name: /case study image/ })).toBeNull();
        badSlug.unmount();
    });
});

describe("ProjectCard (theme-consistency contracts)", () => {
    it("uses tokenized image hint, tokens and no removed modal styles", () => {
        const css = readStyle("projects.css");

        expect(css).not.toMatch(/rgba\(2,\s*6,\s*23/);
        expect(css).not.toMatch(/\.project-modal/);
        expect(css).not.toMatch(/\.project-image-overlay/);

        const hint = css.match(/\.project-image-hint\s*\{[^}]*\}/)?.[0];
        expect(hint, ".project-image-hint rule missing").toBeTruthy();
        expect(hint).toMatch(/background:\s*var\(--primary\)/);

        const icon = css.match(/\.project-icon-link\s*\{[^}]*\}/)?.[0];
        expect(icon, ".project-icon-link rule missing").toBeTruthy();
        expect(icon).toMatch(/min-width:\s*44px/);

        const image = css.match(/\.project-image-link img\s*\{[^}]*\}/)?.[0];
        expect(image, ".project-image-link img rule missing").toBeTruthy();
        expect(image).toMatch(/object-fit:\s*cover/);
        expect(css).not.toMatch(/(?<![\w-])\.project-image\s*\{/);
    });

    it("pins card elevation to the token scale, base and hover", () => {
        const css = readStyle("projects.css");

        const base = css.match(/(?<![\w-])\.project-card\s*\{[^}]*\}/)?.[0];
        expect(base, ".project-card rule missing").toBeTruthy();
        expect(base).toMatch(/box-shadow:\s*var\(--elev-1\)/);

        const hover = css.match(/\.project-card:hover\s*\{[^}]*\}/)?.[0];
        expect(hover, ".project-card:hover rule missing").toBeTruthy();
        expect(hover).toMatch(/box-shadow:\s*var\(--elev-2\),\s*var\(--glow-brand-soft\)/);
        expect(hover).not.toMatch(/rgba\(/);
    });

    it("paints tech tags with AA tokens (--primary-soft + --link)", () => {
        const css = readStyle("projects.css");
        const rule = css.match(/\.project-tech span\s*\{[^}]*\}/)?.[0];

        expect(rule, ".project-tech span rule missing").toBeTruthy();
        expect(rule).toMatch(/background:\s*var\(--primary-soft\)/);
        expect(rule).toMatch(/color:\s*var\(--link\)/);
    });

    it("repaints ghost and secondary hover text with --link-hover", () => {
        const css = readStyle("button.css");

        const ghost = css.match(/\.btn-ghost:hover\s*\{[^}]*\}/)?.[0];
        expect(ghost, ".btn-ghost:hover rule missing").toBeTruthy();
        expect(ghost).toMatch(/color:\s*var\(--link-hover\)/);

        const secondary = css.match(/\.btn-secondary:hover\s*\{[^}]*\}/)?.[0];
        expect(secondary, ".btn-secondary:hover rule missing").toBeTruthy();
        expect(secondary).toMatch(/color:\s*var\(--link-hover\)/);
    });

    it("defines --secondary-text in both theme token blocks", () => {
        const vars = readStyle("variables.css");
        const lightStart = vars.indexOf('[data-theme="light"]');
        expect(lightStart).toBeGreaterThan(-1);

        const darkBlock = vars.slice(0, lightStart);
        const lightBlock = vars.slice(lightStart);

        expect(darkBlock).toMatch(/--secondary-text:\s*#A78BFA/);
        expect(lightBlock).toMatch(/--secondary-text:\s*#6D28D9/);
    });
});
