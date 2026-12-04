import { isProductionHostname } from "./productionOrigins.js";
import { normalizeResumeUrl } from "./urlContract.js";
import {
    RUNTIME_VERCEL_ENV,
    isPreviewEnvironment,
} from "./vercelEnvironment.js";

function extractInternalPathname(value) {
    const queryIndex = value.indexOf("?");
    const hashIndex = value.indexOf("#");
    const end = [queryIndex, hashIndex]
        .filter((index) => index !== -1)
        .reduce((min, index) => Math.min(min, index), value.length);
    return value.slice(0, end);
}

function normalizeInternalPathname(pathname) {
    let decoded = pathname;
    for (let attempt = 0; attempt < 3; attempt += 1) {
        try {
            const next = decodeURIComponent(decoded);
            if (next === decoded) break;
            decoded = next;
        } catch {
            return null;
        }
    }

    const collapsed = decoded
        .replace(/\\/gu, "/")
        .replace(/\/{2,}/gu, "/");

    const resolved = [];
    for (const segment of collapsed.split("/")) {
        if (!segment || segment === ".") continue;
        if (segment === "..") {
            if (resolved.length > 0) resolved.pop();
            continue;
        }
        resolved.push(segment.toLowerCase());
    }

    return `/${resolved.join("/")}`;
}

function isPreviewBlockedInternalPath(value) {
    const pathname = normalizeInternalPathname(extractInternalPathname(value));
    if (pathname === null) return true;
    return pathname === "/api" || pathname.startsWith("/api/");
}

function isDisallowedPreviewExternalHost(hostname) {
    const normalized =
        typeof hostname === "string"
            ? hostname.trim().toLowerCase().replace(/\.+$/u, "")
            : "";

    if (!normalized) return true;
    if (isProductionHostname(normalized)) return true;
    if (
        normalized === "localhost" ||
        normalized.endsWith(".localhost") ||
        normalized.endsWith(".local")
    ) {
        return true;
    }
    if (
        normalized.startsWith("[") ||
        /^[0-9.]+$/u.test(normalized) ||
        !normalized.includes(".")
    ) {
        return true;
    }

    return false;
}

export function isProductionResumeUrl(value) {
    const trimmed = typeof value === "string" ? value.trim() : "";
    const normalized = normalizeResumeUrl(trimmed);
    if (!normalized || normalized.startsWith("/")) return false;

    let parsed;
    try {
        parsed = new URL(normalized);
    } catch {
        return false;
    }

    return isProductionHostname(parsed.hostname);
}

export function resolvePublicResumeUrl(
    value,
    { vercelEnv = RUNTIME_VERCEL_ENV } = {}
) {
    const trimmed = typeof value === "string" ? value.trim() : "";
    const normalized = normalizeResumeUrl(trimmed);
    if (normalized === null) return "";

    if (!isPreviewEnvironment(vercelEnv)) {
        return normalized;
    }

    if (normalized.startsWith("/")) {
        return isPreviewBlockedInternalPath(normalized) ? "" : normalized;
    }

    let parsed;
    try {
        parsed = new URL(normalized);
    } catch {
        return "";
    }

    if (parsed.protocol !== "https:") return "";
    if (isDisallowedPreviewExternalHost(parsed.hostname)) return "";

    return normalized;
}

