import {
    CONTENT_API_PATH,
    resolveContentApiUrl,
} from "./contentApiUrl.js";

export const BOOTSTRAP_ADMIN_PATH = "/api/admin/bootstrap";

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

export class BootstrapUrlError extends Error {
    constructor(message) {
        super(message);
        this.name = "BootstrapUrlError";
    }
}

export function isLoopbackHost(hostname) {
    return LOOPBACK_HOSTS.has(String(hostname).toLowerCase());
}

export function validateBootstrapUrl(value, source = "BOOTSTRAP_URL") {
    const raw = typeof value === "string" ? value : "";

    if (!raw) {
        throw new BootstrapUrlError(`${source} must be an absolute HTTP(S) URL targeting ${BOOTSTRAP_ADMIN_PATH}.`);
    }

    if (raw !== raw.trim()) {
        throw new BootstrapUrlError(`${source} must not contain leading or trailing whitespace.`);
    }

    if (/\s/u.test(raw)) {
        throw new BootstrapUrlError(`${source} must not contain whitespace.`);
    }

    let parsed;
    try {
        parsed = new URL(raw);
    } catch {
        throw new BootstrapUrlError(`${source} must be a valid absolute URL targeting ${BOOTSTRAP_ADMIN_PATH}.`);
    }

    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        throw new BootstrapUrlError(`${source} must use http or https.`);
    }

    if (parsed.username || parsed.password) {
        throw new BootstrapUrlError(`${source} must not include credentials.`);
    }

    if (!parsed.hostname) {
        throw new BootstrapUrlError(`${source} must include a hostname.`);
    }

    if (parsed.protocol === "http:" && !isLoopbackHost(parsed.hostname)) {
        throw new BootstrapUrlError(`${source} must use https for non-loopback hosts.`);
    }

    if (
        raw.includes("?") ||
        raw.includes("#") ||
        parsed.pathname !== BOOTSTRAP_ADMIN_PATH
    ) {
        throw new BootstrapUrlError(`${source} must target ${BOOTSTRAP_ADMIN_PATH} exactly, with no query or fragment.`);
    }

    return `${parsed.protocol}//${parsed.host}${parsed.pathname}`;
}

export function resolveBootstrapUrl(env) {
    const explicit = env?.BOOTSTRAP_URL;
    if (explicit !== undefined && explicit !== null && explicit !== "") {
        return validateBootstrapUrl(String(explicit), "BOOTSTRAP_URL");
    }

    const base = env?.CONTENT_API_URL;
    if (typeof base !== "string" || base === "") {
        throw new BootstrapUrlError(
            `set CONTENT_API_URL (or BOOTSTRAP_URL) to your backend, e.g. https://example.com${CONTENT_API_PATH}`
        );
    }

    if (base !== base.trim()) {
        throw new BootstrapUrlError(
            "CONTENT_API_URL must not contain leading or trailing whitespace."
        );
    }

    let contentUrl;
    try {
        contentUrl = resolveContentApiUrl({ CONTENT_API_URL: base });
    } catch {
        throw new BootstrapUrlError(
            `CONTENT_API_URL must be a valid absolute HTTP(S) URL targeting ${CONTENT_API_PATH}.`
        );
    }

    const origin = contentUrl.slice(0, -CONTENT_API_PATH.length);
    return validateBootstrapUrl(`${origin}${BOOTSTRAP_ADMIN_PATH}`, "CONTENT_API_URL");
}

export function safeBootstrapTarget(value) {
    try {
        const parsed = new URL(String(value));
        return `${parsed.protocol}//${parsed.host}${parsed.pathname}`;
    } catch {
        return "<bootstrap endpoint>";
    }
}
