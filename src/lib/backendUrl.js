import { isProductionHostname } from "./productionOrigins.js";
import { normalizeExternalUrl } from "./urlContract.js";
import { isPreviewEnvironment } from "./vercelEnvironment.js";

const ORIGIN_ONLY_PATTERN = /^https?:\/\/[^/?#\\@]+\/?$/i;

const PREVIEW_BACKEND_ERROR_MESSAGE =
    "VITE_BACKEND_URL/VITE_API_URL must be unset or point at a safe " +
    "non-production http(s) origin in Vercel Preview.";

const INVALID_BACKEND_ERROR_MESSAGE =
    "VITE_BACKEND_URL/VITE_API_URL must be unset or point at a valid " +
    "http(s) origin.";

function validateSingleBackendOrigin(value, { vercelEnv = "" } = {}) {
    if (value === undefined || value === null || value === "") {
        return { configured: false, valid: true, origin: "" };
    }
    if (typeof value !== "string") {
        return { configured: true, valid: false, origin: "" };
    }
    if (value !== value.trim() || /[\s\\]/u.test(value)) {
        return { configured: true, valid: false, origin: "" };
    }
    if (
        value.includes("%") ||
        value.includes("?") ||
        value.includes("#")
    ) {
        return { configured: true, valid: false, origin: "" };
    }
    if (!ORIGIN_ONLY_PATTERN.test(value)) {
        return { configured: true, valid: false, origin: "" };
    }

    const normalized = normalizeExternalUrl(value);
    if (normalized === null) {
        return { configured: true, valid: false, origin: "" };
    }

    let parsed;
    try {
        parsed = new URL(normalized);
    } catch {
        return { configured: true, valid: false, origin: "" };
    }

    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        return { configured: true, valid: false, origin: "" };
    }
    if (parsed.username || parsed.password) {
        return { configured: true, valid: false, origin: "" };
    }
    if (parsed.pathname !== "/" && parsed.pathname !== "") {
        return { configured: true, valid: false, origin: "" };
    }
    if (parsed.search || parsed.hash) {
        return { configured: true, valid: false, origin: "" };
    }
    if (!parsed.hostname) {
        return { configured: true, valid: false, origin: "" };
    }

    if (isPreviewEnvironment(vercelEnv) && isProductionHostname(parsed.hostname)) {
        return { configured: true, valid: false, origin: "" };
    }

    return { configured: true, valid: true, origin: parsed.origin };
}

export function resolveBackendUrlState({
    backendUrl,
    apiUrl,
    vercelEnv = "",
} = {}) {
    const backendResult = validateSingleBackendOrigin(backendUrl, { vercelEnv });
    const apiResult = validateSingleBackendOrigin(apiUrl, { vercelEnv });

    if (
        (backendResult.configured && !backendResult.valid) ||
        (apiResult.configured && !apiResult.valid)
    ) {
        return {
            baseUrl: "",
            error: isPreviewEnvironment(vercelEnv)
                ? PREVIEW_BACKEND_ERROR_MESSAGE
                : INVALID_BACKEND_ERROR_MESSAGE,
        };
    }

    return {
        baseUrl: backendResult.origin || apiResult.origin || "",
        error: null,
    };
}

export function resolveBackendBaseUrl(options = {}) {
    return resolveBackendUrlState(options).baseUrl;
}

export function previewBackendConfigurationError({
    backendUrl,
    apiUrl,
    vercelEnv = "",
} = {}) {
    if (!isPreviewEnvironment(vercelEnv)) return null;
    return resolveBackendUrlState({ backendUrl, apiUrl, vercelEnv }).error;
}

export function backendConfigurationError({
    backendUrl,
    apiUrl,
    vercelEnv = "",
} = {}) {
    return resolveBackendUrlState({ backendUrl, apiUrl, vercelEnv }).error;
}
