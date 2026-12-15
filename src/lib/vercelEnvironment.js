import { PRODUCTION_FRONTEND_HOST } from "./productionOrigins.js";

export function normalizeVercelEnv(value) {
    return typeof value === "string" ? value.trim().toLowerCase() : "";
}

export function isPreviewEnvironment(value) {
    return normalizeVercelEnv(value) === "preview";
}

export function detectRuntimeVercelEnv({ buildEnv, hostname } = {}) {
    const normalizedBuildEnv = normalizeVercelEnv(buildEnv);
    if (normalizedBuildEnv) return normalizedBuildEnv;

    const normalizedHostname =
        typeof hostname === "string"
            ? hostname.trim().toLowerCase().replace(/\.+$/u, "")
            : "";

    if (!normalizedHostname) return "";
    if (normalizedHostname === PRODUCTION_FRONTEND_HOST) return "production";
    if (normalizedHostname.endsWith(".vercel.app")) return "preview";
    return "";
}

export const BUILD_VERCEL_ENV = normalizeVercelEnv(
    typeof __VERCEL_ENV__ === "string" ? __VERCEL_ENV__ : ""
);

export const RUNTIME_VERCEL_ENV = detectRuntimeVercelEnv({
    buildEnv: BUILD_VERCEL_ENV,
    hostname:
        typeof window !== "undefined" ? window.location?.hostname : "",
});
