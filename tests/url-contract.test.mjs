import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import {
    certifications,
    profile,
    projects,
    seo,
} from "../src/generated/content.js";
import {
    isEmailAddress,
    isEmailHref,
    isExternalUrl,
    isGenericHref,
    isImageUrl,
    isProjectSlug,
    isResumeUrl,
    normalizeEmailAddress,
    normalizeEmailHref,
    normalizeExternalUrl,
    normalizeGenericHref,
    normalizeImageUrl,
    normalizeProjectSlug,
    normalizeResumeUrl,
} from "../src/lib/urlContract.js";
import {
    CONTRACT_NAMES,
    CURRENT_INCONSISTENCIES,
    MAX_LENGTH_SLUG,
    NORMALIZATION,
    TOO_LONG_SLUG,
    contracts,
    replaceUndefinedVectorValue,
} from "./url-contract/vectors.mjs";

const REPO_ROOT = process.cwd();

const predicates = {
    ExternalUrl: isExternalUrl,
    ImageUrl: isImageUrl,
    ProjectSlug: isProjectSlug,
    ResumeUrl: isResumeUrl,
    GenericHref: isGenericHref,
    EmailAddress: isEmailAddress,
    EmailHref: isEmailHref,
};

const normalizers = {
    ExternalUrl: normalizeExternalUrl,
    ImageUrl: normalizeImageUrl,
    ProjectSlug: normalizeProjectSlug,
    ResumeUrl: normalizeResumeUrl,
    GenericHref: normalizeGenericHref,
    EmailAddress: normalizeEmailAddress,
    EmailHref: normalizeEmailHref,
};

describe("unified URL contract specification", () => {
    for (const name of CONTRACT_NAMES) {
        const contract = contracts[name];

        it(`${name} accepts every accepted vector`, () => {
            expect(contract.accepted.length).toBeGreaterThan(0);

            for (const vector of contract.accepted) {
                const label = `${name} accepted ${String(vector.value)} (${vector.reason})`;
                expect(predicates[name](vector.value), label).toBe(true);
                expect(normalizers[name](vector.value), `${label} normalization`).toBe(
                    vector.normalized
                );
            }
        });

        it(`${name} rejects every rejected vector`, () => {
            expect(contract.rejected.length).toBeGreaterThan(0);

            for (const vector of contract.rejected) {
                const label = `${name} rejected ${String(vector.value)} (${vector.reason})`;
                expect(predicates[name](vector.value), label).toBe(false);
            }
        });
    }

    it("uses exact slug length boundaries", () => {
        expect(MAX_LENGTH_SLUG).toHaveLength(80);
        expect(TOO_LONG_SLUG).toHaveLength(81);
        expect(isProjectSlug(MAX_LENGTH_SLUG)).toBe(true);
        expect(isProjectSlug(TOO_LONG_SLUG)).toBe(false);
    });

    it("keeps the shared JSON vector fixture synchronized", () => {
        const fixturePath = resolve(REPO_ROOT, "tests/url-contract/vectors.json");
        const fixture = JSON.parse(readFileSync(fixturePath, "utf8"));
        const expected = JSON.parse(
            JSON.stringify(
                {
                    contractNames: CONTRACT_NAMES,
                    normalization: NORMALIZATION,
                    maxLengthSlug: MAX_LENGTH_SLUG,
                    tooLongSlug: TOO_LONG_SLUG,
                    contracts,
                    currentInconsistencies: CURRENT_INCONSISTENCIES,
                },
                replaceUndefinedVectorValue
            )
        );

        expect(fixture).toEqual(expected);
    });

    it("exports undefined vector values distinctly from null", () => {
        const sourceVector = contracts.EmailAddress.rejected.find(
            (vector) => vector.reason === "undefined bare email"
        );
        const sourceHrefVector = contracts.EmailHref.rejected.find(
            (vector) => vector.reason === "undefined email href"
        );
        const fixture = JSON.parse(readFileSync(resolve(REPO_ROOT, "tests/url-contract/vectors.json"), "utf8"));
        const fixtureVector = fixture.contracts.EmailAddress.rejected.find(
            (vector) => vector.reason === "undefined bare email"
        );
        const fixtureHrefVector = fixture.contracts.EmailHref.rejected.find(
            (vector) => vector.reason === "undefined email href"
        );

        expect(sourceVector.value).toBeUndefined();
        expect(sourceHrefVector.value).toBeUndefined();
        expect(fixtureVector.value).toEqual({ $undefined: true });
        expect(fixtureHrefVector.value).toEqual({ $undefined: true });
    });

    it("canonicalizes bare-host values and uppercase schemes through production helpers", () => {
        expect(normalizeExternalUrl("https://example.com")).toBe("https://example.com/");
        expect(normalizeExternalUrl("HTTPS://EXAMPLE.COM")).toBe("https://example.com/");
        expect(normalizeImageUrl("HTTPS://EXAMPLE.COM")).toBe("https://example.com/");
        expect(normalizeResumeUrl("HTTPS://EXAMPLE.COM")).toBe("https://example.com/");
        expect(normalizeGenericHref("https://example.com")).toBe("https://example.com/");
        expect(normalizeGenericHref("HTTPS://EXAMPLE.COM/a?b=1#c")).toBe(
            "https://example.com/a?b=1#c"
        );
    });

    it("records empty string and bare # normalization", () => {
        const externalReason = (value) =>
            contracts.ExternalUrl.rejected.find((vector) => vector.value === value)?.reason;

        expect(externalReason("")).toMatch(/null/);
        expect(externalReason("#")).toMatch(/null/);
        expect(NORMALIZATION.ExternalUrl.emptyString).toBe("null");
        expect(NORMALIZATION.ExternalUrl.bareHash).toBe("null");
        expect(
            contracts.GenericHref.accepted.some((vector) => vector.value === "#projects")
        ).toBe(true);
        expect(
            contracts.GenericHref.rejected.some((vector) => vector.value === "#")
        ).toBe(true);
    });

    it("records current implementation inconsistencies with exact refs", () => {
        expect(CURRENT_INCONSISTENCIES.length).toBeGreaterThan(0);

        for (const inconsistency of CURRENT_INCONSISTENCIES) {
            expect(typeof inconsistency.layer).toBe("string");
            expect(typeof inconsistency.field).toBe("string");
            expect(typeof inconsistency.current).toBe("string");
            expect(typeof inconsistency.target).toBe("string");
            expect(inconsistency.refs.length).toBeGreaterThan(0);

            for (const ref of inconsistency.refs) {
                const match = ref.match(/^([^:]+):(\d+)(?:-(\d+))?$/);
                expect(match).not.toBeNull();

                const absolutePath = resolve(REPO_ROOT, match[1]);
                expect(existsSync(absolutePath)).toBe(true);
                const lineCount = readFileSync(absolutePath, "utf8").split(/\r?\n/).length;
                expect(Number(match[2])).toBeLessThanOrEqual(lineCount);
                if (match[3]) {
                    expect(Number(match[3])).toBeLessThanOrEqual(lineCount);
                    expect(Number(match[3])).toBeGreaterThanOrEqual(Number(match[2]));
                }
            }
        }
    });

    it("records only the unresolved generated-snapshot representation debt", () => {
        const serialized = JSON.stringify(CURRENT_INCONSISTENCIES);
        expect(serialized).not.toMatch(/rootPath/);
        expect(serialized).not.toMatch(/build loader checks only non-empty/);
        expect(serialized).not.toMatch(/storage-preserving variant/);
        expect(serialized).not.toMatch(/live_url/);
        expect(serialized).not.toMatch(/credential_url/);
        expect(serialized).not.toMatch(/backend has no validator/);
        expect(serialized).not.toMatch(/shape differs by layer/);
        expect(CURRENT_INCONSISTENCIES).toHaveLength(1);

        const generatedSnapshot = CURRENT_INCONSISTENCIES.find(
            (record) => record.layer === "committed generated snapshot"
        );
        expect(generatedSnapshot.current).toMatch(/historic bare-host live URLs/);
        expect(generatedSnapshot.current).toMatch(/authorized content build/);
        expect(generatedSnapshot.current).not.toMatch(/database CHECK/);
        expect(generatedSnapshot.current).not.toMatch(/runtime metadata is unvalidated/);
    });
});

describe("committed generated content satisfies the contract", () => {
    const optionalExternalValues = [
        ...projects.flatMap((project, index) => [
            [`projects[${index}].live`, project.live],
            [`projects[${index}].github`, project.github],
        ]),
        ...certifications.map((certification, index) => [
            `certifications[${index}].credential_url`,
            certification.credential_url,
        ]),
        ["profile.social.github", profile.social.github],
        ["profile.social.linkedin", profile.social.linkedin],
        ["seo.image", seo.image],
        ["seo.url", seo.url],
        ...seo.sameAs.map((url, index) => [`seo.sameAs[${index}]`, url]),
    ];

    it("has committed external values to check", () => {
        expect(optionalExternalValues.length).toBeGreaterThan(0);
        expect(projects.length).toBeGreaterThan(0);
    });

    it("uses ExternalUrl for committed external values", () => {
        for (const [label, value] of optionalExternalValues) {
            if (value === null || value === undefined || value === "" || value === "#") {
                continue;
            }
            expect(isExternalUrl(value), `${label}: ${String(value)}`).toBe(true);
        }
    });

    it("uses ImageUrl for committed project images", () => {
        for (const [index, project] of projects.entries()) {
            expect(isImageUrl(project.image), `projects[${index}].image`).toBe(true);
        }
    });

    it("uses ProjectSlug for committed project slugs", () => {
        for (const [index, project] of projects.entries()) {
            expect(isProjectSlug(project.slug), `projects[${index}].slug`).toBe(true);
        }
    });

    it("uses ResumeUrl for the committed resume", () => {
        expect(isResumeUrl(profile.resume)).toBe(true);
    });

    it("keeps the committed email out of ExternalUrl but valid as EmailHref", () => {
        const emailHref = `mailto:${profile.social.email}`;

        expect(isExternalUrl(emailHref)).toBe(false);
        expect(isEmailHref(emailHref)).toBe(true);
    });
});
