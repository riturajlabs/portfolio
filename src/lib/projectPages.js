// =========================================================
// 📄 PROJECT PAGE SEO — SINGLE SOURCE OF TRUTH
// =========================================================
// Every piece of metadata and structured data for the static
// `/projects/<slug>/` documents is produced HERE, and only
// here. The build-time prerenderer (`scripts/prerender/`) is
// the only consumer, so there is exactly one authoritative
// project-page metadata path — no second implementation can
// drift away from this one.
//
// Canonical URLs are DERIVED from the site URL + slug. There is
// deliberately no `canonicalUrl` field on the project objects:
// a hand-maintained canonical is the classic source of
// duplicate-content bugs, so it is computed instead.
//
// Everything below reads only from `src/generated/content.js` (the
// build-time snapshot of `GET /api/content`) and the site URL config
// it carries. No project fact is invented here.
// =========================================================

import { projects, seo } from "../generated/content.js";
import { assertStaticSeoUrl } from "./staticSeoUrl.js";
import {
    PROJECT_SLUG_MAX_LENGTH,
    isExternalUrl,
    isGenericHref,
    isImageUrl,
    isProjectSlug,
    isAbsoluteScheme,
    normalizeExternalUrl,
} from "./urlContract.js";



// =========================================================
// SITE IDENTITY
// =========================================================

export function resolveSiteOrigin(value) {
    return assertStaticSeoUrl(value, "public content seo.url");
}

export const SITE_URL = resolveSiteOrigin(seo.url);

export const SITE_NAME = seo.siteName;

export const LOCALE = seo.locale;

export const TWITTER_CARD = seo.twitterCard;

// The Person node is emitted by index.html with this @id, so
// project pages reference the author by the same identifier
// instead of inventing a second author identity.
export const PERSON_ID = `${SITE_URL}/#person`;



// =========================================================
// URL HELPERS
// =========================================================

export function isHttpUrl(value) {
    return isExternalUrl(value);
}

export function isSafeProjectImageUrl(value) {
    return isImageUrl(value);
}

export function isSafeProjectPagePath(value) {
    if (typeof value !== "string") return false;
    const match = /^\/projects\/(.+)\/$/.exec(value);
    return Boolean(match && isProjectSlug(match[1]));
}

export function isSafeProjectSlug(value) {
    return isProjectSlug(value);
}

export function assertSafeProjectSlug(value) {
    if (!isSafeProjectSlug(value)) {
        throw new Error(
            `Invalid project slug "${String(value)}". Expected ^[a-z0-9]+(?:-[a-z0-9]+)*$ with at most ${PROJECT_SLUG_MAX_LENGTH} characters.`
        );
    }

    return value;
}

export function safeHref(value) {
    return isGenericHref(value);
}

/**
 * Turn a root-relative path into an absolute URL.
 * Absolute URLs are required by Open Graph, Twitter cards and
 * JSON-LD `image`/`url`, all of which must survive being read
 * outside the site (social scrapers, crawlers).
 */
export function absoluteUrl(path) {
    if (typeof path !== "string" || path === "") return SITE_URL;

    const external = normalizeExternalUrl(path);
    if (external) return external;

    if (isAbsoluteScheme(path) || path.startsWith("//")) return SITE_URL;

    return `${SITE_URL}${path.startsWith("/") ? "" : "/"}${path}`;
}

/**
 * Canonical path for one project page.
 *
 * The trailing slash is deliberate. Each page is a real
 * `projects/<slug>/index.html` directory index, so the
 * slash-terminated form is the one that reliably returns 200 as this
 * page. Requesting the form without the slash is ambiguous on a plain
 * static host: it can 308-redirect to the directory, or — as
 * `vite preview` does locally — fall through to the SPA shell and
 * return the homepage at 200. Canonicalising on the directory form is
 * correct in the first case and still points at the right page in the
 * second, so no host behaviour can turn the canonical into a redirect.
 */
export function projectPagePath(slug) {
    return `/projects/${slug}/`;
}

export function projectPageUrl(slug) {
    assertSafeProjectSlug(slug);
    return absoluteUrl(projectPagePath(slug));
}

// The portfolio keeps its projects inside the single-page
// homepage under `#projects`; there is no separate /projects
// index page, so this anchor is the real list destination.
export const PROJECTS_LIST_PATH = "/#projects";



// =========================================================
// IMAGE DIMENSIONS
// =========================================================
// Measured from the genuine WebP files in `public/images/projects/`
// and carried by the content API (`image_width`/`image_height`,
// docs/DATABASE.md §11.3). They are declared here so the prerendered
// <img> can emit width/height (which reserves layout space and
// avoids CLS) without shipping an image decoder.
//
// Derived from the build-time snapshot so the declared intrinsic
// size always travels with the project it belongs to. Every value is
// cross-checked at build time against the real file headers by
// scripts/generate-project-pages.mjs, so a mismatch fails the build
// instead of silently shipping a wrong intrinsic size.

export const PROJECT_IMAGE_DIMENSIONS = Object.fromEntries(
    projects.map((project) => [
        project.slug,
        { width: project.image_width, height: project.image_height },
    ])
);

// The `<meta name="robots">` directive serialised from the SEO
// payload's `robots` object ({index, follow}, docs/API.md §5.1.2).
// Project pages emit the fully verbose directive directly; the
// homepage's <SEO /> component builds the same string from the same
// object so the two outputs can never drift.
export const ROBOTS_DIRECTIVE =
    "index,follow,max-image-preview:large,max-snippet:-1,max-video-preview:-1";

/**
 * Serialise the `robots` object ({index, follow}) to the directory
 * directive string shared by the homepage and every project page.
 * `crawlable` cannot be true when either flag is false.
 */
export function robotsDirective(robots) {
    const index = robots?.index !== false;
    const follow = robots?.follow !== false;

    if (index && follow) {
        return ROBOTS_DIRECTIVE;
    }

    const parts = [];
    if (!index) parts.push("noindex");
    if (!follow) parts.push("nofollow");
    return parts.join(",");
}

export function projectImageDimensions(project) {
    const dimensions = PROJECT_IMAGE_DIMENSIONS[project.slug];

    if (!dimensions) {
        throw new Error(
            `Missing PROJECT_IMAGE_DIMENSIONS entry for slug "${project.slug}". ` +
            `Add the measured intrinsic size of ${project.image}.`
        );
    }

    return dimensions;
}



// =========================================================
// PROJECT SELECTION
// =========================================================

/**
 * Projects that should get a public page.
 *
 * `indexable: false` projects are excluded from static output
 * entirely — they are neither emitted nor linked from a sitemap.
 * Nothing in the codebase acts on `indexable` yet beyond this
 * filter; no noindex behaviour is applied anywhere.
 */
export function indexableProjects() {
    return projects.filter((project) => project.indexable !== false);
}



// =========================================================
// RELATED PROJECTS
// =========================================================

/**
 * Projects genuinely related to `project`, most relevant first.
 *
 * Relevance is derived only from facts already in the data:
 *
 *   1. Shared technologies in `techStack` (ranked by how many match)
 *   2. An identical `category`
 *
 * A project is returned only if it shares at least one technology or
 * the exact same category. There is no popularity, recency or
 * hand-curated "related" list, because nothing in the repository
 * supports those — inventing a recommendation order would be
 * fabricating a relationship the data does not contain.
 *
 * Results are drawn from indexableProjects(), so a related-project
 * link can never point at a page the build does not emit, and a
 * project is never related to itself.
 *
 * Returns fewer than `limit` entries when the data does not support
 * more; it never pads the list with unrelated projects.
 */
export function relatedProjects(project, { limit = 3 } = {}) {
    const ownTech = new Set(project.techStack || []);

    return indexableProjects()
        .filter((candidate) => candidate.slug !== project.slug)
        .map((candidate) => ({
            project: candidate,
            sharedTech: (candidate.techStack || []).filter((tech) =>
                ownTech.has(tech)
            ),
            sameCategory:
                Boolean(project.category) &&
                candidate.category === project.category,
        }))
        .filter(
            (entry) => entry.sharedTech.length > 0 || entry.sameCategory
        )
        .sort(
            (a, b) =>
                b.sharedTech.length - a.sharedTech.length ||
                Number(b.sameCategory) - Number(a.sameCategory)
        )
        .slice(0, limit)
        .map((entry) => entry.project);
}



// =========================================================
// APPLICATION CATEGORY
// =========================================================
// Mirrors the mapping the homepage already uses in
// components/common/SEO.jsx (`category === "AI"` ->
// "AIApplication", otherwise "WebApplication"), extended to
// cover the "AI SaaS" category so the two stay consistent for
// the categories they share.
//
// NOTE: the homepage component deliberately keeps its own
// inline mapping. Routing it through this helper would change
// WebChat AI's homepage JSON-LD from "WebApplication" to
// "AIApplication", i.e. a homepage structured-data change, which
// is out of scope for this phase.

export function applicationCategory(category) {
    if (!category) return "WebApplication";

    if (category === "AI" || category.startsWith("AI ")) {
        return "AIApplication";
    }

    return "WebApplication";
}



// =========================================================
// PAGE METADATA
// =========================================================

function safeAbsoluteProjectImage(project) {
    return isSafeProjectImageUrl(project.image)
        ? absoluteUrl(project.image)
        : null;
}

/**
 * All <head> values for one project page.
 *
 * Every field is derived from the project object — nothing is
 * hardcoded per project and nothing is invented. `seoTitle` and
 * `seoDescription` come from the Phase C1 data model, the
 * canonical is computed from the slug.
 */
export function buildProjectMetadata(project) {
    assertSafeProjectSlug(project.slug);

    const canonical = projectPageUrl(project.slug);

    const title = project.seoTitle;
    const description = project.seoDescription;
    const image = safeAbsoluteProjectImage(project);
    const dimensions = image ? projectImageDimensions(project) : null;

    return {
        title,
        description,
        canonical,

        author: seo.author,

        robots: robotsDirective(seo.robots),

        openGraph: {
            type: "article",
            siteName: SITE_NAME,
            locale: LOCALE,
            title,
            description,
            url: canonical,
            ...(image
                ? {
                    image,
                    imageWidth: dimensions.width,
                    imageHeight: dimensions.height,
                }
                : {}),
            imageAlt: project.imageAlt,
        },

        twitter: {
            card: TWITTER_CARD,
            title,
            description,
            ...(image ? { image } : {}),
            imageAlt: project.imageAlt,
        },
    };
}



// =========================================================
// STRUCTURED DATA
// =========================================================

/**
 * SoftwareApplication for the project page.
 *
 * `url` is the portfolio's own project page — that is the page
 * the entity describes. The external demo and repository are
 * exposed separately through `sameAs` / `codeRepository` so a
 * crawler is never told the project page *is* the demo.
 *
 * Deliberately absent because the repository holds no evidence
 * for them: aggregateRating, review, offers/pricing, numberOfDownloads,
 * user counts, awards.
 */
function buildSoftwareApplication(project) {
    const canonical = projectPageUrl(project.slug);
    const image = safeAbsoluteProjectImage(project);

    const app = {
        "@type": "SoftwareApplication",
        "@id": canonical,
        name: project.title,
        description: project.seoDescription,
        url: canonical,
        applicationCategory: applicationCategory(project.category),
        operatingSystem: "Web",
        ...(image ? { image } : {}),
        author: { "@id": PERSON_ID },
    };

    const github = normalizeExternalUrl(project.github);
    if (github) {
        app.codeRepository = github;
    }

    const sameAs = [github, normalizeExternalUrl(project.live)].filter(Boolean);

    if (sameAs.length > 0) {
        app.sameAs = [...new Set(sameAs)];
    }

    return app;
}

/**
 * Minimal Person node, emitted alongside every project page so
 * the `author: { "@id": PERSON_ID }` reference resolves inside
 * the same document instead of dangling. Values are the existing
 * author facts from src/config/seo.js.
 */
function buildAuthorPerson() {
    const sameAs = seo.sameAs
        .map(normalizeExternalUrl)
        .filter(Boolean);

    return {
        "@type": "Person",
        "@id": PERSON_ID,
        name: seo.person.name,
        alternateName: seo.person.alternateName,
        jobTitle: seo.person.jobTitle,
        url: SITE_URL,
        ...(sameAs.length > 0 ? { sameAs } : {}),
    };
}

/**
 * BreadcrumbList.
 *
 * There is no `/projects` index page, so no intermediate crumb is
 * invented. Only real, reachable URLs appear: the homepage, then
 * this project page.
 */
function buildBreadcrumbList(project) {
    return {
        "@type": "BreadcrumbList",
        "@id": `${projectPageUrl(project.slug)}#breadcrumb`,
        itemListElement: [
            {
                "@type": "ListItem",
                position: 1,
                name: "Home",
                item: absoluteUrl("/"),
            },
            {
                "@type": "ListItem",
                position: 2,
                name: project.title,
                item: projectPageUrl(project.slug),
            },
        ],
    };
}

/**
 * The complete @graph for one project page: SoftwareApplication +
 * BreadcrumbList (+ the author Person they reference).
 */
export function buildProjectStructuredData(project) {
    assertSafeProjectSlug(project.slug);

    return {
        "@context": "https://schema.org",
        "@graph": [
            buildAuthorPerson(),
            buildSoftwareApplication(project),
            buildBreadcrumbList(project),
        ],
    };
}

/**
 * Serialise structured data for embedding in a <script> block.
 * `<` is escaped so the payload can never terminate the script
 * element early.
 */
export function serializeStructuredData(data) {
    return JSON.stringify(data, null, 2).replace(/</g, "\\u003c");
}