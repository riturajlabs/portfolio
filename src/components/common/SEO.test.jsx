// Phase 10 (docs/TESTING.md §6): the homepage <SEO /> component. Asserted
// against the real <head> React Helmet writes, because that head is what a
// crawler actually reads.

import { HelmetProvider } from "react-helmet-async";
import { render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import SEO from "./SEO";
import { seo } from "../../lib/publicContent";
import { ROBOTS_DIRECTIVE } from "../../lib/projectPages";

const { seoState } = vi.hoisted(() => ({ seoState: { seo: null } }));

vi.mock("../../lib/publicContent", async (importOriginal) => {
    const actual = await importOriginal();
    seoState.seo = {
        ...actual.seo,
        person: { ...actual.seo.person },
    };
    return { ...actual, seo: seoState.seo };
});

const originalEmail = seo.person.email;
const originalUrl = seo.url;
const originalImage = seo.image;

afterEach(() => {
    seo.person.email = originalEmail;
    seo.url = originalUrl;
    seo.image = originalImage;
});

function renderSeo(props = {}) {
    return render(
        <HelmetProvider>
            <SEO {...props} />
        </HelmetProvider>
    );
}

function metaContent(attribute, value) {
    const tag = document.head.querySelector(`meta[${attribute}="${value}"]`);
    return tag ? tag.getAttribute("content") : null;
}

function graphNodes() {
    return [...document.querySelectorAll('script[type="application/ld+json"]')]
        .map((script) => JSON.parse(script.textContent))
        .flatMap((entry) => entry["@graph"] || [entry]);
}

function personNode() {
    return graphNodes().find((node) => node["@type"] === "Person");
}

describe("SEO", () => {
    it("applies the default title and description from the content snapshot", async () => {
        renderSeo();

        await waitFor(() => {
            expect(document.title).toBe(seo.title);
        });

        expect(metaContent("name", "description")).toBe(seo.description);
    });

    it("emits a canonical link and the robots directive", async () => {
        renderSeo();

        await waitFor(() => {
            const canonical = document.head.querySelector('link[rel="canonical"]');
            expect(canonical).not.toBeNull();
            expect(canonical.getAttribute("href")).toBe(seo.url);
        });

        expect(metaContent("name", "robots")).toBe(ROBOTS_DIRECTIVE);
    });

    it("emits Open Graph and Twitter card tags", async () => {
        renderSeo();

        await waitFor(() => {
            expect(metaContent("property", "og:title")).toBe(seo.title);
        });

        expect(metaContent("property", "og:description")).toBe(seo.description);
        expect(metaContent("property", "og:url")).toBe(seo.url);
        expect(metaContent("property", "og:image")).toBeTruthy();
        expect(metaContent("property", "og:type")).toBe(seo.type);
        expect(metaContent("name", "twitter:card")).toBe(seo.twitterCard);
        expect(metaContent("name", "twitter:title")).toBe(seo.title);
    });

    it("emits Person + WebSite structured data that parses as JSON-LD", async () => {
        renderSeo();

        await waitFor(() => {
            expect(document.querySelectorAll('script[type="application/ld+json"]').length).toBeGreaterThan(0);
        });

        const graph = graphNodes();
        const types = graph.map((node) => node["@type"]);

        expect(types).toContain("Person");
        expect(types).toContain("WebSite");

        const person = personNode();
        expect(person["@id"]).toBe(`${seo.url}#person`);
        expect(person.name).toBe(seo.person.name);
    });

    it("emits a validated mailto email in Person JSON-LD", async () => {
        renderSeo();

        await waitFor(() => {
            expect(document.querySelectorAll('script[type="application/ld+json"]').length).toBeGreaterThan(0);
        });

        expect(personNode().email).toBe(`mailto:${seo.person.email}`);
    });

    it("omits only Person.email when the email is invalid", async () => {
        seo.person.email = "a/b@example.com";

        renderSeo();

        await waitFor(() => {
            expect(document.querySelectorAll('script[type="application/ld+json"]').length).toBeGreaterThan(0);
        });

        const nodes = graphNodes();
        const person = nodes.find((node) => node["@type"] === "Person");
        const website = nodes.find((node) => node["@type"] === "WebSite");

        expect(person).toBeTruthy();
        expect(person).not.toHaveProperty("email");
        expect(person["@id"]).toBe(`${seo.url}#person`);
        expect(person.name).toBe(seo.person.name);
        expect(person.sameAs).toEqual(seo.sameAs);
        expect(website).toBeTruthy();
        expect(website["@id"]).toBe(`${seo.url}#website`);
    });

    it("honours explicit prop overrides", async () => {
        renderSeo({
            title: "Custom Title For Test",
            description: "Custom description for test.",
        });

        await waitFor(() => {
            expect(document.title).toBe("Custom Title For Test");
        });

        expect(metaContent("name", "description")).toBe(
            "Custom description for test."
        );
        expect(metaContent("property", "og:title")).toBe(
            "Custom Title For Test"
        );
    });

    it("uses one validated URL for canonical, social, and JSON-LD tags", async () => {
        const url = "https://example.com/custom/";
        renderSeo({ url });

        await waitFor(() => {
            expect(document.head.querySelector('link[rel="canonical"]')).toHaveAttribute(
                "href",
                url
            );
        });

        expect(metaContent("property", "og:url")).toBe(url);
        expect(personNode()["@id"]).toBe(`${url}#person`);
        expect(personNode().url).toBe(url);
        expect(
            graphNodes().find((node) => node["@type"] === "WebSite")["@id"]
        ).toBe(`${url}#website`);
        expect(
            graphNodes().find((node) => node["@type"] === "WebSite").url
        ).toBe(url);
    });

    it.each([
        "javascript:alert(1)",
        "https://user:pass@example.com/custom",
        "//example.com/custom",
        "not a url",
    ])("falls back to the snapshot URL for invalid url prop %s", async (url) => {
        renderSeo({ url });

        await waitFor(() => {
            expect(document.head.querySelector('link[rel="canonical"]')).toHaveAttribute(
                "href",
                seo.url
            );
        });

        expect(metaContent("property", "og:url")).toBe(seo.url);
        expect(personNode()["@id"]).toBe(`${seo.url}#person`);
        expect(personNode().url).toBe(seo.url);
    });

    it("uses one validated image across social and JSON-LD tags", async () => {
        const image = "https://media.example.com/custom.webp";
        renderSeo({ image });

        await waitFor(() => {
            expect(metaContent("property", "og:image")).toBe(image);
        });

        expect(metaContent("name", "twitter:image")).toBe(image);
        expect(personNode().image).toBe(image);
    });

    it("falls back to the snapshot image for an invalid image prop", async () => {
        renderSeo({ image: "javascript:alert(1)" });

        await waitFor(() => {
            expect(metaContent("property", "og:image")).toBe(seo.image);
        });

        expect(metaContent("name", "twitter:image")).toBe(seo.image);
        expect(personNode().image).toBe(seo.image);
    });
});
