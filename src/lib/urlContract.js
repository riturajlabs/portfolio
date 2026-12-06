export const PROJECT_SLUG_MAX_LENGTH = 80;

const WHITESPACE = /\s/u;
const ENCODED_BACKSLASH = /%5c/i;
const MALFORMED_PERCENT_ESCAPE = /%(?![0-9a-f]{2})/i;
const FORBIDDEN_LITERALS = ["\"", "'", "<", ">", "\\"];
const PROJECT_SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const LOCAL_IMAGE_PREFIX = "/images/projects/";
const WEBP_SUFFIX = ".webp";
const EMAIL_PATTERN = /^mailto:([^?]+)(?:\?(.*))?$/;
const MAILTO_QUERY_DELIMITER = /[?#]/;
const ADDRESS_PATTERN = /^[^\s@:?#/]+@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/i;
const ENCODED_CONTROL_CHARACTER = /%(?:0[0-9a-f]|1[0-9a-f]|7f|[89][0-9a-f])/i;
const ABSOLUTE_SCHEME_PATTERN = /^[a-z][a-z0-9+.-]*:/i;

function hasForbiddenChars(value) {
    return (
        Array.from(value).some((char) => {
            const code = char.codePointAt(0);
            return (
                code <= 0x20 ||
                (code >= 0x7f && code <= 0x9f) ||
                (code >= 0xd800 && code <= 0xdfff) ||
                WHITESPACE.test(char) ||
                FORBIDDEN_LITERALS.includes(char)
            );
        }) || ENCODED_BACKSLASH.test(value)
    );
}

function rawHostname(value) {
    const match = value.match(/^[a-z][a-z0-9+.-]*:\/\/([^/?#]*)/i);
    if (!match) return null;

    const authority = match[1];
    if (!authority || authority.includes("@")) return null;

    if (authority.startsWith("[")) {
        const closingBracket = authority.indexOf("]");
        if (closingBracket === -1) return null;
        const suffix = authority.slice(closingBracket + 1);
        if (suffix && !/^:\d+$/.test(suffix)) return null;
        return authority.slice(1, closingBracket);
    }

    const colon = authority.lastIndexOf(":");
    let hostname = authority;
    if (colon !== -1) {
        const port = authority.slice(colon + 1);
        if (!/^\d+$/.test(port)) return null;
        hostname = authority.slice(0, colon);
    }

    if (!hostname) return null;
    try {
        return decodeURIComponent(hostname);
    } catch {
        return null;
    }
}

function isCanonicalIpv4(value) {
    const octets = value.split(".");
    return (
        octets.length === 4 &&
        octets.every(
            (octet) =>
                /^(?:0|[1-9]\d{0,2})$/.test(octet) && Number(octet) <= 255
        )
    );
}

function endsInNumber(hostname) {
    const withoutTrailingDot = hostname.endsWith(".")
        ? hostname.slice(0, -1)
        : hostname;
    const finalLabel = withoutTrailingDot.split(".").at(-1) ?? "";
    return /^(?:\d+|0x[0-9a-f]+)$/i.test(finalLabel);
}

function hasValidHostname(hostname, sourceHostname) {
    if (hostname.startsWith("[") && hostname.endsWith("]")) return true;
    if (isCanonicalIpv4(hostname)) {
        return sourceHostname === hostname && isCanonicalIpv4(sourceHostname);
    }
    if (endsInNumber(sourceHostname)) return false;

    const dnsHostname = hostname.endsWith(".") ? hostname.slice(0, -1) : hostname;
    if (!dnsHostname || dnsHostname.length > 253) return false;
    return dnsHostname.split(".").every(
        (label) =>
            label.length <= 63 &&
            /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(label)
    );
}

function parseExternalUrl(value) {
    if (typeof value !== "string" || value === "" || value === "#") return null;
    if (hasForbiddenChars(value) || MALFORMED_PERCENT_ESCAPE.test(value)) return null;

    let parsed;
    try {
        parsed = new URL(value);
    } catch {
        return null;
    }

    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    if (parsed.username || parsed.password) return null;
    if (!parsed.hostname) return null;
    const sourceHostname = rawHostname(value);
    if (!sourceHostname || !hasValidHostname(parsed.hostname, sourceHostname)) {
        return null;
    }

    return parsed;
}

export function normalizeExternalUrl(value) {
    const parsed = parseExternalUrl(value);
    return parsed ? parsed.href : null;
}

export function isExternalUrl(value) {
    return normalizeExternalUrl(value) !== null;
}

export function normalizeProjectSlug(value) {
    if (
        typeof value !== "string" ||
        value.length > PROJECT_SLUG_MAX_LENGTH ||
        !PROJECT_SLUG_PATTERN.test(value)
    ) {
        return null;
    }
    return value;
}

export function isProjectSlug(value) {
    return normalizeProjectSlug(value) !== null;
}

function normalizeLocalImageUrl(value) {
    if (typeof value !== "string" || value === "") return null;
    if (!value.startsWith(LOCAL_IMAGE_PREFIX) || !value.endsWith(WEBP_SUFFIX)) {
        return null;
    }

    const slug = value.slice(
        LOCAL_IMAGE_PREFIX.length,
        value.length - WEBP_SUFFIX.length
    );
    return isProjectSlug(slug) ? value : null;
}

export function normalizeImageUrl(value) {
    return normalizeLocalImageUrl(value) ?? normalizeExternalUrl(value);
}

export function isImageUrl(value) {
    return normalizeImageUrl(value) !== null;
}

function isSafeInternalPath(value) {
    return (
        typeof value === "string" &&
        value.startsWith("/") &&
        !value.startsWith("//") &&
        !hasForbiddenChars(value)
    );
}

function normalizeResume(value, normalize) {
    const external = normalize(value);
    if (external) return external;
    return isSafeInternalPath(value) ? value : null;
}

export function normalizeResumeUrl(value) {
    return normalizeResume(value, normalizeExternalUrl);
}

export function isResumeUrl(value) {
    return normalizeResumeUrl(value) !== null;
}

function normalizeGeneric(value, normalize) {
    if (typeof value !== "string" || value === "" || value === "#") return null;
    if (hasForbiddenChars(value)) return null;

    if (value.startsWith("#")) return value.length > 1 ? value : null;
    if (value.startsWith("/")) return value.startsWith("//") ? null : value;

    return normalize(value);
}

export function normalizeGenericHref(value) {
    return normalizeGeneric(value, normalizeExternalUrl);
}

export function isGenericHref(value) {
    return normalizeGenericHref(value) !== null;
}

export function normalizeEmailAddress(value) {
    if (
        typeof value !== "string" ||
        hasForbiddenChars(value) ||
        MALFORMED_PERCENT_ESCAPE.test(value) ||
        ENCODED_CONTROL_CHARACTER.test(value)
    ) {
        return null;
    }

    return ADDRESS_PATTERN.test(value) ? value : null;
}

export function isEmailAddress(value) {
    return normalizeEmailAddress(value) !== null;
}

export function normalizeEmailHref(value) {
    if (
        typeof value !== "string" ||
        hasForbiddenChars(value) ||
        MALFORMED_PERCENT_ESCAPE.test(value) ||
        ENCODED_CONTROL_CHARACTER.test(value)
    ) {
        return null;
    }

    const match = EMAIL_PATTERN.exec(value);
    if (!match) return null;
    if (match[2] !== undefined && MAILTO_QUERY_DELIMITER.test(match[2])) return null;

    return normalizeEmailAddress(match[1]) ? value : null;
}

export function isEmailHref(value) {
    return normalizeEmailHref(value) !== null;
}

export function isAbsoluteScheme(value) {
    return typeof value === "string" && ABSOLUTE_SCHEME_PATTERN.test(value);
}
