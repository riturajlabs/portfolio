import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";

import Button from "./Button";

function renderButton(props = {}) {
    return render(<Button {...props}>Action</Button>);
}

describe("Button href safety", () => {
    it.each([
        ["#projects", "#projects"],
        ["/#projects", "/#projects"],
        ["/projects/webchat-ai/", "/projects/webchat-ai/"],
        [
            "/Ritu_Raj_Full_Stack_Developer_Resume.pdf",
            "/Ritu_Raj_Full_Stack_Developer_Resume.pdf",
        ],
        ["https://example.com/x", "https://example.com/x"],
        ["https://example.com", "https://example.com/"],
        ["http://localhost:4173/demo", "http://localhost:4173/demo"],
        ["HTTPS://EXAMPLE.com/X", "https://example.com/X"],
    ])("normalizes legitimate href %s to %s", (href, expected) => {
        renderButton({ href });

        expect(screen.getByRole("link", { name: "Action" })).toHaveAttribute(
            "href",
            expected
        );
    });

    it("keeps #projects as a valid GenericHref anchor", () => {
        renderButton({ href: "#projects" });

        expect(screen.getByRole("link", { name: "Action" })).toHaveAttribute(
            "href",
            "#projects"
        );
    });

    it.each([
        "javascript:alert(1)",
        "data:text/html,x",
        "vbscript:msgbox(1)",
        "file:///etc/passwd",
        "mailto:someone@example.com",
        "//evil.example/x",
        "https://example.com\\@evil.example",
        "/\\evil.example/x",
        "/%5C%5Cevil.example/x",
        "https://",
        "https://example.com/x y",
        "https://example.com/x\u0000y",
        "https://example.com/x\"onclick=\"alert(1)",
        "https://user:pass@example.com/x",
    ])("does not render an anchor for unsafe href %s", (href) => {
        const { container } = renderButton({ href });

        expect(container.querySelector("a")).toBeNull();
        expect(screen.getByRole("button", { name: "Action" })).toBeTruthy();
    });

    it("preserves external-link target and rel behavior", () => {
        renderButton({
            href: "https://example.com",
            target: "_blank",
            rel: "nofollow noreferrer",
        });

        const link = screen.getByRole("link", { name: "Action" });

        expect(link).toHaveAttribute("target", "_blank");
        expect(link.getAttribute("rel").split(/\s+/)).toEqual(
            expect.arrayContaining(["noopener", "noreferrer", "nofollow"])
        );
    });

    it("preserves no-href button behavior", () => {
        renderButton({ onClick: () => {} });

        expect(screen.getByRole("button", { name: "Action" })).toBeTruthy();
    });
});
