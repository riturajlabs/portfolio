import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import SocialLinks from "./SocialLinks";

const { socialsMock } = vi.hoisted(() => ({ socialsMock: [] }));

vi.mock("../../lib/publicContent", () => ({
    socials: socialsMock,
}));

const icon = () => null;
const github = { name: "GitHub", url: "https://github.com/example", icon };
const linkedin = { name: "LinkedIn", url: "https://linkedin.com/in/example", icon };
const email = (url) => ({ name: "Email", url, icon });

function setSocialEntries(entries) {
    socialsMock.splice(0, socialsMock.length, ...entries);
}

function setSocials(emailUrl = "mailto:hello@example.com") {
    setSocialEntries([github, linkedin, email(emailUrl)]);
}

beforeEach(() => {
    setSocials();
});

describe("SocialLinks", () => {
    it("renders with showLabel by default", () => {
        render(<SocialLinks />);
        expect(screen.getByText("GitHub")).toBeInTheDocument();
    });

    it("accepts showLabels prop for compatibility", () => {
        const { rerender } = render(<SocialLinks showLabels={false} />);
        expect(screen.queryByText("GitHub")).not.toBeInTheDocument();
        rerender(<SocialLinks showLabels />);
        expect(screen.getByText("GitHub")).toBeInTheDocument();
    });

    it("renders a valid email href through EmailHref", () => {
        setSocials("mailto:user+tag@example.com?subject=Hello%20World");
        render(<SocialLinks />);

        expect(screen.getByRole("link", { name: "Email" })).toHaveAttribute(
            "href",
            "mailto:user+tag@example.com?subject=Hello%20World"
        );
    });

    it.each([
        "mailto:",
        "mailto:not-an-email",
        "mailto:someone@example.com?subject=Hello%0D%0ABcc:evil@example.com",
        "mailto:someone@example.com?subject=%ZZ",
        "mailto:someone@example.com?subject=Hello#frag",
        "mailto:someone@example.com?subject=Hello?again=1",
        "https://example.com/contact",
    ])("does not render an invalid email anchor for %s", (url) => {
        setSocials(url);
        render(<SocialLinks />);

        expect(screen.queryByRole("link", { name: "Email" })).toBeNull();
        expect(screen.getByRole("link", { name: "GitHub" })).toHaveAttribute(
            "href",
            github.url
        );
        expect(screen.getByRole("link", { name: "LinkedIn" })).toHaveAttribute(
            "href",
            linkedin.url
        );
    });

    it("preserves non-email social hrefs", () => {
        render(<SocialLinks />);

        expect(screen.getByRole("link", { name: "GitHub" })).toHaveAttribute(
            "href",
            github.url
        );
        expect(screen.getByRole("link", { name: "LinkedIn" })).toHaveAttribute(
            "href",
            linkedin.url
        );
    });

    it("normalizes valid non-email social hrefs", () => {
        setSocialEntries([
            { name: "GitHub", url: "HTTPS://GitHub.EXAMPLE/path", icon },
            { name: "LinkedIn", url: "https://linkedin.example/in/example", icon },
        ]);
        render(<SocialLinks />);

        expect(screen.getByRole("link", { name: "GitHub" })).toHaveAttribute(
            "href",
            "https://github.example/path"
        );
        expect(screen.getByRole("link", { name: "LinkedIn" })).toHaveAttribute(
            "href",
            "https://linkedin.example/in/example"
        );
    });

    it.each([
        "javascript:alert(1)",
        "data:text/html,%3Cscript%3Ealert(1)%3C%2Fscript%3E",
        "https://user:pass@example.com/repo",
        "https://",
        "https://exa mple.com/repo",
        "https://example.com\\@evil.example",
        "//evil.example/repo",
        "mailto:someone@example.com",
        "#",
        "",
    ])("does not render an invalid social anchor for %s", (url) => {
        setSocialEntries([
            { name: "GitHub", url, icon },
            linkedin,
        ]);
        render(<SocialLinks />);

        expect(screen.queryByRole("link", { name: "GitHub" })).toBeNull();
        expect(screen.getByRole("link", { name: "LinkedIn" })).toHaveAttribute(
            "href",
            linkedin.url
        );
    });

    it.each([undefined, null])(
        "does not render a social anchor for a missing href (%s)",
        (url) => {
            setSocialEntries([{ name: "GitHub", url, icon }, linkedin]);
            render(<SocialLinks />);

            expect(screen.queryByRole("link", { name: "GitHub" })).toBeNull();
            expect(screen.getByRole("link", { name: "LinkedIn" })).toBeTruthy();
        }
    );
});
