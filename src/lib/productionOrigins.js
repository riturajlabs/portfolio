export const PRODUCTION_FRONTEND_HOST = "riturajlabs.vercel.app";
export const PRODUCTION_API_HOST = "portfolio-api-j7xc.onrender.com";
export const PRODUCTION_AI_HOST = "portfolio-lxdx.onrender.com";

export const PRODUCTION_HOSTS = Object.freeze([
    PRODUCTION_FRONTEND_HOST,
    PRODUCTION_API_HOST,
    PRODUCTION_AI_HOST,
]);

const PRODUCTION_HOST_SET = new Set(PRODUCTION_HOSTS);

export function isProductionHostname(hostname) {
    if (typeof hostname !== "string") {
        return false;
    }

    return PRODUCTION_HOST_SET.has(
        hostname.toLowerCase().replace(/\.+$/u, "")
    );
}
