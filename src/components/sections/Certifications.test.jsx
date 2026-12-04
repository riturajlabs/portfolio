import { readFileSync } from "node:fs";
import path from "node:path";
import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import Certifications from "./Certifications";

const { certificatesMock } = vi.hoisted(() => ({ certificatesMock: [] }));

vi.mock("../../lib/publicContent", () => ({
    certificates: certificatesMock,
}));

const certificateFixtures = [
    {
        title: "Cert A",
        issuer: "Issuer A",
        icon: null,
        credential: "https://example.com/a",
    },
    {
        title: "Cert B",
        issuer: "Issuer B",
        icon: null,
        credential: "https://example.com/b",
        description: "Has a description",
    },
];

beforeEach(() => {
    certificatesMock.splice(
        0,
        certificatesMock.length,
        ...structuredClone(certificateFixtures)
    );
});

function readStyle(name) {
    return readFileSync(
        path.resolve(process.cwd(), `src/styles/${name}`),
        "utf8"
    );
}

describe("Certifications", () => {
    it("exposes a labelled Certifications region", () => {
        render(<Certifications />);
        expect(screen.getByRole("region", { name: "Certifications" })).toBeTruthy();
    });

    it("does not render an empty description paragraph when the field is absent", () => {
        const { container } = render(<Certifications />);
        expect(container.textContent).not.toContain("undefined");
        const paragraphs = container.querySelectorAll(".certificate-card p");
        expect(paragraphs.length).toBe(1);
        expect(paragraphs[0].textContent).toBe("Has a description");
    });

    // U6-R2: absent description is handled with a modifier class so the
    // card keeps its layout (button bottom-aligned) with no empty gap.
    it("tags description-less cards so the layout stays intact", () => {
        const { container } = render(<Certifications />);
        const cards = container.querySelectorAll(".certificate-card");

        expect(cards.length).toBe(2);
        expect(
            container.querySelectorAll(".certificate-card-no-description")
                .length
        ).toBe(1);
    });

    it("styles the no-description state via a token-free layout rule", () => {
        const css = readStyle("certifications.css");
        const rule = css.match(
            /\.certificate-card-no-description a\s*\{[^}]*\}/
        )?.[0];

        expect(rule, "no-description rule missing").toBeTruthy();
        expect(rule).toMatch(/margin-top:\s*auto/);
    });

    it("gives the credential button a ≥44px tap target (FE-13)", () => {
        const css = readStyle("certifications.css");
        const rule = css.match(/\.certificate-card a\s*\{[^}]*\}/)?.[0];

        expect(rule, ".certificate-card a rule missing").toBeTruthy();
        expect(rule).toMatch(/min-height:\s*44px/);
    });

    it("renders valid credential URLs as normalized anchors", () => {
        certificatesMock[0].credential = "HTTPS://CREDENTIAL.EXAMPLE/path";
        const { container } = render(<Certifications />);

        const links = [...container.querySelectorAll(".certificate-card a")];
        expect(links).toHaveLength(2);
        expect(links[0]).toHaveAttribute(
            "href",
            "https://credential.example/path"
        );
        expect(screen.getByText("Cert A")).toBeTruthy();
    });

    it.each([
        "javascript:alert(1)",
        "data:text/html,%3Cscript%3Ealert(1)%3C%2Fscript%3E",
        "vbscript:msgbox(1)",
        "file:///etc/passwd",
        "https://user:pass@example.com/cert",
        "https://",
        "https://exa mple.com/cert",
        "https://example.com\\@evil.example",
        "//evil.example/cert",
        "#",
        "",
    ])("does not create a credential anchor for %s", (credential) => {
        certificatesMock[0].credential = credential;
        const { container } = render(<Certifications />);

        const links = [...container.querySelectorAll(".certificate-card a")];
        expect(links).toHaveLength(1);
        expect(links[0]).toHaveAttribute("href", "https://example.com/b");
        expect(screen.getByText("Cert A")).toBeTruthy();
        expect(screen.getByText("Issuer A")).toBeTruthy();
    });

    it.each([undefined, null])(
        "does not create a credential anchor for a missing URL (%s)",
        (credential) => {
            certificatesMock[0].credential = credential;
            const { container } = render(<Certifications />);

            const links = [...container.querySelectorAll(".certificate-card a")];
            expect(links).toHaveLength(1);
            expect(screen.getByText("Cert A")).toBeTruthy();
        }
    );
});
