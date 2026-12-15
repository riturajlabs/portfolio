// @vitest-environment node

import { describe, expect, it } from "vitest";

import {
    assertEffectiveStaticSeoOrigin,
    assertStaticSeoUrl,
} from "./staticSeoUrl.js";

describe("assertStaticSeoUrl", () => {
    it("accepts an absolute HTTPS origin with a dotted hostname", () => {
        expect(assertStaticSeoUrl("https://riturajlabs.dev")).toBe(
            "https://riturajlabs.dev"
        );
        expect(assertStaticSeoUrl("https://www.riturajlabs.dev")).toBe(
            "https://www.riturajlabs.dev"
        );
    });

    it.each([
        ["https://localhost:4173", "https://localhost:4173"],
        ["https://127.0.0.1:4173/", "https://127.0.0.1:4173"],
    ])("accepts a valid local HTTPS origin %s", (value, expected) => {
        expect(assertStaticSeoUrl(value)).toBe(expected);
    });

    it.each([
        "http://riturajlabs.dev",
        "https://riturajlabs.dev/path",
        "https://example.test/%2e%2e",
        " https://example.test ",
        "https://example.test\\path",
        "https://riturajlabs.dev/?x=1",
        "https://riturajlabs.dev/#section",
        "https://riturajlabs.dev?",
        "https://riturajlabs.dev#",
        "https://riturajlabs.dev/?",
        "https://riturajlabs.dev/#",
        "https://user:pass@riturajlabs.dev",
        "https://@riturajlabs.dev",
        "https://user:pa/ss@riturajlabs.dev",
        "https://user:pass?word@riturajlabs.dev",
        "https://user:pass#frag@riturajlabs.dev",
        "https://riturajlabs.dev./",
        "https://rituraj_labs.dev",
        "https://-bad.riturajlabs.dev",
        "https://bad-.riturajlabs.dev",
        "https://riturajlabs..dev",
        "https://",
        "not a url",
        "riturajlabs.dev",
    ])("rejects invalid static seo.url %s", (value) => {
        expect(() => assertStaticSeoUrl(value)).toThrow(/static seo\.url/);
    });

    it("omits credentials from error messages and names the source", () => {
        let message = "";
        try {
            assertStaticSeoUrl(
                "https://user:pass@riturajlabs.dev",
                "custom/seo.js"
            );
        } catch (error) {
            message = error.message;
        }

        expect(message).toContain("custom/seo.js");
        expect(message).not.toContain("user:pass");
        expect(message).not.toContain("riturajlabs.dev");
    });

    it.each([
        ["https://user:pa/ss@riturajlabs.dev", "user:pa/ss"],
        ["https://user:pass?word@riturajlabs.dev", "pass?word"],
        ["https://user:pass#frag@riturajlabs.dev", "pass#frag"],
    ])("omits malformed credential text from error for %s", (value, marker) => {
        let message = "";
        try {
            assertStaticSeoUrl(value);
        } catch (error) {
            message = error.message;
        }

        expect(message).toMatch(/static seo\.url/);
        expect(message).not.toContain(marker);
        expect(message).not.toContain("riturajlabs.dev");
    });
});

describe("assertEffectiveStaticSeoOrigin", () => {
    it("accepts a compiled entry whose effective origin matches the canonical config", () => {
        expect(
            assertEffectiveStaticSeoOrigin(
                "https://riturajlabs.dev/",
                "https://riturajlabs.dev"
            )
        ).toBe("https://riturajlabs.dev");
    });

    it.each([
        ["https://staging.example.com", "https://riturajlabs.dev"],
        ["https://www.riturajlabs.dev", "https://riturajlabs.dev"],
    ])("rejects mismatched effective origin %s", (effective, configured) => {
        expect(() =>
            assertEffectiveStaticSeoOrigin(effective, configured)
        ).toThrow(/does not match the canonical origin/);
    });
});
