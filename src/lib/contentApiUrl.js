import { isProductionHostname } from "./productionOrigins.js";

export const CONTENT_API_PATH = "/api/content";

export const DEFAULT_CONTENT_API_URL = `http://127.0.0.1:8001${CONTENT_API_PATH}`;

export class ContentApiUrlError extends Error {
    constructor(message) {
        super(message);
        this.name = "ContentApiUrlError";
    }
}

export function resolveContentApiUrl(env = process.env) {
    const raw = env?.CONTENT_API_URL;
    const isPreviewBuild = env?.VERCEL_ENV === "preview";

    if (raw === undefined || raw === null || raw === "") {
        if (isPreviewBuild) {
            throw new ContentApiUrlError(
                `CONTENT_API_URL must be set to an explicit non-production endpoint targeting ${CONTENT_API_PATH} for Vercel Preview builds.`
            );
        }
        return DEFAULT_CONTENT_API_URL;
    }

    if (typeof raw !== "string") {
        throw new ContentApiUrlError(
            `CONTENT_API_URL must be a string absolute http(s) URL targeting ${CONTENT_API_PATH}.`
        );
    }

    if (/\s/u.test(raw)) {
        throw new ContentApiUrlError(
            "CONTENT_API_URL must not contain whitespace."
        );
    }

    let parsed;
    try {
        parsed = new URL(raw);
    } catch {
        throw new ContentApiUrlError(
            `CONTENT_API_URL is not a valid absolute URL targeting ${CONTENT_API_PATH}.`
        );
    }

    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        throw new ContentApiUrlError(
            "CONTENT_API_URL must use http or https."
        );
    }

    if (parsed.username || parsed.password) {
        throw new ContentApiUrlError(
            "CONTENT_API_URL must not include credentials."
        );
    }

    if (!parsed.hostname) {
        throw new ContentApiUrlError(
            "CONTENT_API_URL must include a hostname."
        );
    }

    if (
        raw.includes("?") ||
        raw.includes("#") ||
        parsed.pathname !== CONTENT_API_PATH
    ) {
        throw new ContentApiUrlError(
            `CONTENT_API_URL must target ${CONTENT_API_PATH} exactly, with no query or fragment.`
        );
    }

    if (isPreviewBuild && isProductionHostname(parsed.hostname)) {
        throw new ContentApiUrlError(
            "CONTENT_API_URL must not target a known production origin for Vercel Preview builds. Point Preview at an explicit non-production content API."
        );
    }

    return raw;
}
