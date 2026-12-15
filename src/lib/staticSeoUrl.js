import { normalizeExternalUrl } from "./urlContract.js";

export function assertStaticSeoUrl(value, source = "src/config/seo.js") {
    const raw = typeof value === "string" ? value : "";
    if (
        !/^https:\/\/[^/?#\\@]+\/?$/i.test(raw) ||
        /[\s\uFEFF]/.test(raw)
    ) {
        throw new Error(
            `static seo.url must be an absolute HTTPS origin with no path, query, fragment, credentials, or malformed hostname. Update ${source}.`
        );
    }

    const normalized = normalizeExternalUrl(raw);
    if (normalized === null) {
        throw new Error(
            `static seo.url is not a valid absolute HTTPS origin. Set a canonical HTTPS origin in ${source}.`
        );
    }

    let parsed;
    try {
        parsed = new URL(normalized);
    } catch {
        throw new Error(
            `static seo.url is not a valid absolute HTTPS origin. Set a canonical HTTPS origin in ${source}.`
        );
    }

    const labels = parsed.hostname.split(".");
    const validHost =
        parsed.hostname.length > 0 &&
        parsed.hostname.length <= 253 &&
        !parsed.hostname.endsWith(".") &&
        labels.every(
            (label) =>
                label.length > 0 &&
                label.length <= 63 &&
                /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i.test(label)
        );

    if (
        parsed.protocol !== "https:" ||
        parsed.username ||
        parsed.password ||
        parsed.pathname !== "/" ||
        raw.includes("?") ||
        raw.includes("#") ||
        !validHost
    ) {
        throw new Error(
            `static seo.url must be an absolute HTTPS origin with no path, query, fragment, credentials, or malformed hostname. Update ${source}.`
        );
    }

    return parsed.origin;
}

export function assertEffectiveStaticSeoOrigin(
    effectiveSeoUrl,
    configuredSeoUrl,
    {
        effectiveSource = "compiled entry seo.url",
        configuredSource = "src/config/seo.js",
    } = {}
) {
    const configuredOrigin = assertStaticSeoUrl(configuredSeoUrl, configuredSource);
    const effectiveOrigin = assertStaticSeoUrl(effectiveSeoUrl, effectiveSource);

    if (effectiveOrigin !== configuredOrigin) {
        throw new Error(
            `effective static seo.url (${effectiveOrigin}) does not match the canonical origin (${configuredOrigin}) from ${configuredSource}. Rebuild the content snapshot before running this generator.`
        );
    }

    return effectiveOrigin;
}
