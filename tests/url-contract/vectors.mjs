export const CONTRACT_NAMES = Object.freeze([
    "ExternalUrl",
    "ImageUrl",
    "ProjectSlug",
    "ResumeUrl",
    "GenericHref",
    "EmailAddress",
    "EmailHref",
]);

export const MAX_LENGTH_SLUG = `a${"b".repeat(78)}c`;
export const TOO_LONG_SLUG = `a${"b".repeat(78)}cd`;

export const UNDEFINED_VECTOR_MARKER = Object.freeze({ $undefined: true });

export function replaceUndefinedVectorValue(_key, value) {
    return value === undefined ? UNDEFINED_VECTOR_MARKER : value;
}

export const NORMALIZATION = Object.freeze({
    ExternalUrl: Object.freeze({
        emptyString: "null",
        null: "null",
        undefined: "null",
        bareHash: "null",
        uppercaseScheme: "lowercase scheme",
        urlParser: "standard URL serialization",
    }),
    ImageUrl: Object.freeze({
        emptyString: "invalid; image is required",
        bareHash: "invalid; image is required",
        uppercaseScheme: "lowercase scheme for remote URLs",
        localPath: "unchanged",
    }),
    ProjectSlug: Object.freeze({
        emptyString: "invalid on explicit write; create-only generation is outside this contract",
        bareHash: "invalid",
        generatedSlug: "unchanged",
    }),
    ResumeUrl: Object.freeze({
        emptyString: "invalid; resume is required",
        bareHash: "invalid",
        uppercaseScheme: "lowercase scheme for remote URLs",
        internalPath: "unchanged",
    }),
    GenericHref: Object.freeze({
        emptyString: "invalid",
        bareHash: "invalid",
        hashFragment: "unchanged",
        rootRelativePath: "unchanged",
        uppercaseScheme: "lowercase scheme for absolute HTTP(S)",
    }),
    EmailAddress: Object.freeze({
        emptyString: "invalid",
        null: "invalid",
        undefined: "invalid",
        address: "unchanged",
    }),
    EmailHref: Object.freeze({
        emptyString: "invalid",
        null: "invalid",
        undefined: "invalid",
        bareHash: "invalid",
        address: "unchanged",
    }),
});

export const contracts = {
    ExternalUrl: {
        accepted: [
            {
                value: "https://example.com/x",
                normalized: "https://example.com/x",
                reason: "baseline HTTPS URL",
            },
            {
                value: "http://localhost:4173/demo",
                normalized: "http://localhost:4173/demo",
                reason: "localhost with port",
            },
            {
                value: "http://127.0.0.1:8000/api?x=1#top",
                normalized: "http://127.0.0.1:8000/api?x=1#top",
                reason: "IPv4, port, query string and fragment",
            },
            {
                value: "https://[::1]:4173/demo",
                normalized: "https://[::1]:4173/demo",
                reason: "IPv6 loopback with port",
            },
            {
                value: "HTTPS://example.com/a?b=1#c",
                normalized: "https://example.com/a?b=1#c",
                reason: "uppercase scheme normalized",
            },
            {
                value: "HTTPS://EXAMPLE.COM:443/a",
                normalized: "https://example.com/a",
                reason: "host casing and HTTPS default port normalized",
            },
            {
                value: "http://EXAMPLE.com:80/a",
                normalized: "http://example.com/a",
                reason: "host casing and HTTP default port normalized",
            },
            {
                value: "https://example.com:0444/a",
                normalized: "https://example.com:444/a",
                reason: "non-default port serialized as a number",
            },
            {
                value: "https://example.com/a/../b",
                normalized: "https://example.com/b",
                reason: "literal dot segments resolved",
            },
            {
                value: "https://example.com/a/%2E%2e/b",
                normalized: "https://example.com/b",
                reason: "percent-encoded dot segments resolved",
            },
            {
                value: "https://bücher.example/café?q=café",
                normalized: "https://xn--bcher-kva.example/caf%C3%A9?q=caf%C3%A9",
                reason: "IDN host and Unicode URL components canonicalized",
            },
            {
                value: "https://faß.de/",
                normalized: "https://xn--fa-hia.de/",
                reason: "non-transitional IDNA mapping",
            },
            {
                value: "https://exa%6dple.com/",
                normalized: "https://example.com/",
                reason: "percent-encoded ASCII hostname serialized",
            },
            {
                value: "https://example.com/%7e/%2f/%2F/%41",
                normalized: "https://example.com/%7e/%2f/%2F/%41",
                reason: "valid percent escapes preserved without rewriting",
            },
            {
                value: "https://example.com/café?term=naïve#résumé",
                normalized: "https://example.com/caf%C3%A9?term=na%C3%AFve#r%C3%A9sum%C3%A9",
                reason: "Unicode path, query and fragment UTF-8 encoded",
            },
            {
                value: "https://example.com/a\u180eb",
                normalized: "https://example.com/a%E1%A0%8Eb",
                reason: "U+180E path character UTF-8 percent-encoded",
            },
            {
                value: "https://example.com/a\u200bb",
                normalized: "https://example.com/a%E2%80%8Bb",
                reason: "U+200B path character UTF-8 percent-encoded",
            },
            {
                value: "https://[0:0:0:0:0:0:0:1]:443/a/../b",
                normalized: "https://[::1]/b",
                reason: "IPv6 compressed with default port removed and path resolved",
            },
            {
                value: "https://example.com",
                normalized: "https://example.com/",
                reason: "bare host serialized with trailing slash",
            },
            {
                value: "https://stayora-cuh3.onrender.com",
                normalized: "https://stayora-cuh3.onrender.com/",
                reason: "historic project URL serialized canonically",
            },
            {
                value: "https://ritu-scientific-calculator.netlify.app",
                normalized: "https://ritu-scientific-calculator.netlify.app/",
                reason: "historic project URL serialized canonically",
            },
        ],
        rejected: [
            { value: "", reason: "empty string normalizes to null" },
            { value: null, reason: "null normalizes to null" },
            { value: undefined, reason: "undefined normalizes to null" },
            { value: "#", reason: "bare hash normalizes to null" },
            { value: "#section", reason: "fragment-only value is not ExternalUrl" },
            { value: "//example.com/x", reason: "protocol-relative URL" },
            { value: "https://", reason: "malformed host" },
            { value: "not a url", reason: "missing scheme" },
            { value: "javascript:alert(1)", reason: "unsafe scheme" },
            { value: "data:text/html,x", reason: "unsafe scheme" },
            { value: "vbscript:msgbox(1)", reason: "unsafe scheme" },
            { value: "file:///etc/passwd", reason: "unsafe scheme" },
            { value: "mailto:someone@example.com", reason: "email-specific scheme" },
            { value: "https://user:pass@example.com/x", reason: "credentials" },
            { value: "https://user@example.com/x", reason: "username credential" },
            { value: "https://example.com\\@evil.example/x", reason: "raw backslash" },
            { value: "https://example.com/%5Cevil", reason: "encoded backslash uppercase" },
            { value: "https://example.com/%5cevil", reason: "encoded backslash lowercase" },
            { value: "https://example.com/a b", reason: "space" },
            { value: "https://example.com/a\tb", reason: "tab" },
            { value: "https://example.com/a\u0000b", reason: "NUL control character" },
            { value: "https://example.com/x\"onclick=\"alert(1)", reason: "double quote" },
            { value: "https://example.com/'quote", reason: "single quote" },
            { value: "https://example.com/<script>", reason: "angle brackets" },
            { value: "https://example.com/%GG", reason: "malformed percent escape" },
            { value: "https://exa_mple.com/x", reason: "underscore in DNS hostname" },
            { value: "https://-bad.com/x", reason: "leading hyphen in DNS label" },
            { value: "https://127.1/", reason: "non-canonical abbreviated IPv4 address" },
            { value: "https://example.com:/x", reason: "empty port" },
            { value: "https://example.com:99999/x", reason: "port out of range" },
        ],
    },

    ImageUrl: {
        accepted: [
            {
                value: "/images/projects/webchat-ai.webp",
                normalized: "/images/projects/webchat-ai.webp",
                reason: "local project image path",
            },
            {
                value: "/images/projects/a-b-c.webp",
                normalized: "/images/projects/a-b-c.webp",
                reason: "local image slug with separated hyphens",
            },
            {
                value: `/images/projects/${MAX_LENGTH_SLUG}.webp`,
                normalized: `/images/projects/${MAX_LENGTH_SLUG}.webp`,
                reason: "local image slug at the maximum length",
            },
            {
                value: "https://storage.example.com/project-images/a1b2.webp",
                normalized: "https://storage.example.com/project-images/a1b2.webp",
                reason: "remote object-storage URL",
            },
            {
                value: "HTTP://localhost:9000/media/a.webp",
                normalized: "http://localhost:9000/media/a.webp",
                reason: "uppercase scheme normalized for localhost",
            },
            {
                value: "HTTPS://cdn.example.com/x.webp",
                normalized: "https://cdn.example.com/x.webp",
                reason: "uppercase scheme normalized",
            },
        ],
        rejected: [
            { value: "", reason: "image is required" },
            { value: "#", reason: "bare hash is not an image" },
            { value: "/images/projects/../secret.webp", reason: "path traversal" },
            { value: "/images/projects/webchat-ai.jpg", reason: "wrong extension" },
            { value: "/images/projects/--.webp", reason: "slug segment is not a ProjectSlug" },
            { value: "/images/projects/a--b.webp", reason: "repeated hyphen in slug segment" },
            {
                value: `/images/projects/${TOO_LONG_SLUG}.webp`,
                reason: "slug segment exceeds the ProjectSlug length",
            },
            { value: "images/projects/webchat-ai.webp", reason: "relative path" },
            { value: "//example.com/a.webp", reason: "protocol-relative URL" },
            { value: "https://user:pass@cdn.example.com/a.webp", reason: "credentials" },
            { value: "https://cdn.example.com/%5Ceil.webp", reason: "encoded backslash" },
            { value: "https://cdn.example.com/a b.webp", reason: "whitespace" },
            { value: "javascript:alert(1)", reason: "unsafe scheme" },
        ],
    },

    ProjectSlug: {
        accepted: [
            { value: "a", normalized: "a", reason: "minimum slug" },
            { value: "project-1", normalized: "project-1", reason: "letters, digits and one hyphen" },
            { value: "9lives", normalized: "9lives", reason: "leading digit" },
            { value: "webchat-ai", normalized: "webchat-ai", reason: "existing generated slug" },
            { value: MAX_LENGTH_SLUG, normalized: MAX_LENGTH_SLUG, reason: "maximum length 80" },
        ],
        rejected: [
            { value: "", reason: "empty explicit slug" },
            { value: "-a", reason: "leading hyphen" },
            { value: "a-", reason: "trailing hyphen" },
            { value: "a--b", reason: "double hyphen" },
            { value: "BadSlug", reason: "uppercase letter" },
            { value: "with space", reason: "space" },
            { value: "under_score", reason: "underscore" },
            { value: "../etc", reason: "path traversal" },
            { value: "a/b", reason: "slash" },
            { value: "a.b", reason: "dot" },
            { value: "ünïcode", reason: "non-ASCII" },
            { value: TOO_LONG_SLUG, reason: "length 81" },
        ],
    },

    ResumeUrl: {
        accepted: [
            {
                value: "/Ritu_Raj_Full_Stack_Developer_Resume.pdf",
                normalized: "/Ritu_Raj_Full_Stack_Developer_Resume.pdf",
                reason: "current generated internal path",
            },
            {
                value: "/api/resume",
                normalized: "/api/resume",
                reason: "uploaded resume route",
            },
            {
                value: "/resume.pdf?download=1#top",
                normalized: "/resume.pdf?download=1#top",
                reason: "internal path with query and fragment",
            },
            {
                value: "https://example.com/resume.pdf",
                normalized: "https://example.com/resume.pdf",
                reason: "valid ExternalUrl",
            },
            {
                value: "HTTP://localhost:8001/api/resume",
                normalized: "http://localhost:8001/api/resume",
                reason: "uppercase scheme normalized",
            },
        ],
        rejected: [
            { value: "", reason: "resume is required" },
            { value: "#", reason: "bare hash is not a resume" },
            { value: "//cdn.example.com/resume.pdf", reason: "protocol-relative URL" },
            { value: "//api/resume", reason: "double leading slash" },
            { value: "/api\\resume", reason: "raw backslash" },
            { value: "/api%5Cresume", reason: "encoded backslash" },
            { value: "/api resume", reason: "whitespace" },
            { value: "/api\u0000resume", reason: "control character" },
            { value: "mailto:someone@example.com", reason: "email-specific scheme" },
            { value: "javascript:alert(1)", reason: "unsafe scheme" },
            { value: "https://user:pass@example.com/resume.pdf", reason: "credentials" },
        ],
    },

    GenericHref: {
        accepted: [
            { value: "#projects", normalized: "#projects", reason: "fragment navigation" },
            { value: "/#projects", normalized: "/#projects", reason: "root path with fragment" },
            { value: "/projects/webchat-ai/", normalized: "/projects/webchat-ai/", reason: "safe root-relative path" },
            { value: "/api/resume", normalized: "/api/resume", reason: "internal route" },
            {
                value: "https://example.com/x",
                normalized: "https://example.com/x",
                reason: "valid absolute HTTPS",
            },
            {
                value: "http://localhost:4173/demo",
                normalized: "http://localhost:4173/demo",
                reason: "valid absolute HTTP with localhost",
            },
            {
                value: "HTTPS://example.com/a?b=1#c",
                normalized: "https://example.com/a?b=1#c",
                reason: "uppercase scheme normalized",
            },
        ],
        rejected: [
            { value: "", reason: "empty href" },
            { value: "#", reason: "bare hash" },
            { value: "//evil.example/x", reason: "protocol-relative URL" },
            { value: "javascript:alert(1)", reason: "unsafe scheme" },
            { value: "data:text/html,x", reason: "unsafe scheme" },
            { value: "vbscript:msgbox(1)", reason: "unsafe scheme" },
            { value: "file:///etc/passwd", reason: "unsafe scheme" },
            { value: "mailto:someone@example.com", reason: "email-specific scheme" },
            { value: "https://user:pass@example.com/x", reason: "credentials" },
            { value: "https://example.com\\@evil.example", reason: "raw backslash" },
            { value: "/%5Cevil.example/x", reason: "encoded backslash" },
            { value: "https://", reason: "malformed URL" },
            { value: "https://example.com/x y", reason: "whitespace" },
            { value: "https://example.com/x\u0000y", reason: "control character" },
            { value: "https://example.com/x\"onclick=\"alert(1)", reason: "quote injection" },
        ],
    },

    EmailAddress: {
        accepted: [
            {
                value: "riturajlabs@outlook.com",
                normalized: "riturajlabs@outlook.com",
                reason: "current generated bare email",
            },
            {
                value: "user+tag@example.com",
                normalized: "user+tag@example.com",
                reason: "plus tag",
            },
            {
                value: "first.last@sub.example.co.in",
                normalized: "first.last@sub.example.co.in",
                reason: "dotted local part and multi-label domain",
            },
            {
                value: "user%20tag@example.com",
                normalized: "user%20tag@example.com",
                reason: "percent-encoded space in local part",
            },
            {
                value: "USER@EXAMPLE.COM",
                normalized: "USER@EXAMPLE.COM",
                reason: "case is preserved",
            },
        ],
        rejected: [
            { value: "", reason: "empty bare email" },
            { value: null, reason: "null bare email" },
            { value: undefined, reason: "undefined bare email" },
            { value: "mailto:someone@example.com", reason: "mailto prefix" },
            { value: "someone@example.com?subject=Hello", reason: "query string" },
            { value: "someone@example.com#frag", reason: "fragment" },
            { value: "someone/example.com", reason: "missing @ and slash in local part" },
            { value: "a/b@example.com", reason: "slash in local part" },
            { value: "someone@example.com/x", reason: "path after domain" },
            { value: "someone@@example.com", reason: "double @" },
            { value: "someone@example", reason: "missing dot in domain" },
            { value: "someone@example..com", reason: "empty domain label" },
            { value: "someone@-example.com", reason: "leading hyphen in domain label" },
            { value: "someone@example.com<script>", reason: "angle-bracket injection" },
            { value: "someone@example.com\"onclick=\"alert(1)", reason: "quote injection" },
            { value: "someone@example.com x", reason: "whitespace" },
            { value: "someone@example.com\u0000x", reason: "control character" },
            { value: "someone@example.com\\bad", reason: "raw backslash" },
            { value: "someone@example.com%ZZ", reason: "malformed percent escape" },
            { value: "someone@example.com%0D%0Aevil@example.com", reason: "encoded CRLF" },
            { value: "someone@example.com%7F", reason: "encoded DEL" },
            { value: "a@exİmple.com", reason: "Unicode dotted capital I case-fold" },
            { value: "a@exımple.com", reason: "Unicode dotless i case-fold" },
            { value: "a@exſmple.com", reason: "Unicode long s case-fold" },
            { value: "a@exKmple.com", reason: "Unicode Kelvin sign case-fold" },
        ],
    },

    EmailHref: {
        accepted: [
            {
                value: "mailto:riturajlabs@outlook.com",
                normalized: "mailto:riturajlabs@outlook.com",
                reason: "current generated email",
            },
            {
                value: "mailto:user+tag@example.com?subject=Hello",
                normalized: "mailto:user+tag@example.com?subject=Hello",
                reason: "address with query",
            },
            {
                value: "mailto:user+tag@example.com?subject=Hello+World",
                normalized: "mailto:user+tag@example.com?subject=Hello+World",
                reason: "plus-encoded space in subject query",
            },
            {
                value: "mailto:user+tag@example.com?subject=Hello%20World",
                normalized: "mailto:user+tag@example.com?subject=Hello%20World",
                reason: "percent-encoded space in subject query",
            },
        ],
        rejected: [
            { value: "", reason: "empty email href" },
            { value: null, reason: "null email href" },
            { value: undefined, reason: "undefined email href" },
            { value: "#", reason: "bare hash" },
            { value: "#frag", reason: "bare fragment" },
            { value: "mailto:", reason: "missing address" },
            { value: "mailto:#frag", reason: "bare fragment as address" },
            { value: "mailto:someone@example.com/x", reason: "path in address" },
            { value: "mailto:not-an-email", reason: "missing @ and domain" },
            { value: "mailto:not-an-email?subject=Hello", reason: "invalid address with query" },
            { value: "mailto:a@exİmple.com", reason: "Unicode dotted capital I case-fold" },
            { value: "mailto:a@exımple.com", reason: "Unicode dotless i case-fold" },
            { value: "mailto:a@exſmple.com", reason: "Unicode long s case-fold" },
            { value: "mailto:a@exKmple.com", reason: "Unicode Kelvin sign case-fold" },
            { value: "mailto:someone@example.com<script>", reason: "angle brackets" },
            { value: "mailto:someone@example.com x", reason: "whitespace" },
            { value: "mailto:someone@example.com\\bad", reason: "raw backslash" },
            { value: "mailto:someone@example.com?subject=Hello%0D%0ABcc:evil@example.com", reason: "encoded CRLF" },
            { value: "mailto:someone@example.com?subject=%09tab", reason: "encoded tab control character" },
            { value: "mailto:someone@example.com?subject=%7Fdel", reason: "encoded DEL control character" },
            { value: "mailto:someone@example.com?subject=%ZZ", reason: "malformed percent escape" },
            { value: "mailto:someone@example.com?subject=100%", reason: "trailing percent escape" },
            { value: "mailto:someone@example.com?subject=%A", reason: "truncated percent escape" },
            { value: "mailto:someone@example.com?subject=Hello#frag", reason: "fragment in mailto query" },
            { value: "mailto:someone@example.com?subject=Hello?again=1", reason: "second query delimiter" },
            { value: "https://example.com/contact", reason: "not an email-specific scheme" },
            { value: "javascript:alert(1)", reason: "unsafe scheme" },
        ],
    },
};

export const CURRENT_INCONSISTENCIES = Object.freeze([
    {
        layer: "committed generated snapshot",
        field: "projects[2].live, projects[4].live",
        refs: ["src/generated/content.js:183", "src/generated/content.js:244"],
        current:
            "committed snapshot retains historic bare-host live URLs; extraction and API contracts now emit canonical URLs, so refresh the snapshot only through an authorized content build",
        target: "ExternalUrl canonical form",
    },
]);
