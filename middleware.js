import { ipAddress, next, rewrite } from "@vercel/functions";
import {
    CONTACT_EDGE_HEADERS,
    createContactEdgeAssertion,
    createContactEdgeNonce,
} from "./src/lib/contactEdgeIdentity.js";
import { isProductionHostname } from "./src/lib/productionOrigins.js";

const CONTACT_PATH = "/api/contact";
const CHAT_PATH = "/api/chat";
// Preview must not reach production through the static rewrites. Only the
// literal production environment is allowed through these paths; a missing or
// unknown VERCEL_ENV fails closed.
const PREVIEW_BLOCKED_ROOTS = Object.freeze([
    CHAT_PATH,
    "/api/admin",
    "/api/resume",
    "/api/github",
    "/health",
    "/ready",
]);
const PREVIEW_BLOCKED_MATCHERS = Object.freeze(
    PREVIEW_BLOCKED_ROOTS.flatMap((pathname) => [
        pathname,
        `${pathname}/:path*`,
    ]),
);

export const config = {
    matcher: [...PREVIEW_BLOCKED_MATCHERS, CONTACT_PATH],
};

// Chat's AI service trusts the forwarded client IP only when its signature
// matches. The source IP comes from Vercel's `ipAddress()` accessor; the
// contact path uses a separate HMAC key and assertion contract.
const CLIENT_IP_HEADER = "x-vercel-client-ip";
const CLIENT_IP_SIGNATURE_HEADER = "x-vercel-client-ip-signature";
const CONTACT_EDGE_HEADER_NAMES = Object.values(CONTACT_EDGE_HEADERS);
const HOST_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const PREVIEW_SIGNING_ENV = Object.freeze({
    keyId: "CONTACT_PREVIEW_EDGE_KEY_ID",
    secret: "CONTACT_PREVIEW_EDGE_SIGNING_SECRET",
});
const PRODUCTION_SIGNING_ENV = Object.freeze({
    keyId: "CONTACT_EDGE_KEY_ID",
    secret: "CONTACT_EDGE_SIGNING_SECRET",
});

function normalizePathname(pathname) {
    let value = pathname;
    for (let attempt = 0; attempt < 3; attempt += 1) {
        try {
            const decoded = decodeURIComponent(value);
            if (decoded === value) break;
            value = decoded;
        } catch {
            // Keep the encoded path; decoding malformed input cannot map it
            // onto a blocked prefix.
            break;
        }
    }

    value = value
        .toLowerCase()
        .replace(/\\/gu, "/")
        .replace(/\/{2,}/gu, "/")
        .replace(/\/+$/u, "");

    return value || "/";
}

function isPathOrDescendant(pathname, root) {
    return pathname === root || pathname.startsWith(`${root}/`);
}

function isPreviewBlockedPath(pathname) {
    const normalized = normalizePathname(pathname);
    return PREVIEW_BLOCKED_ROOTS.some((root) =>
        isPathOrDescendant(normalized, root)
    );
}

function previewBlockedResponse() {
    return new Response(
        JSON.stringify({ detail: "Not found." }),
        {
            status: 404,
            headers: {
                "cache-control": "no-store",
                "content-type": "application/json",
            },
        },
    );
}

function getPreviewContactApiOrigin(value) {
    if (
        typeof value !== "string"
        || value.length === 0
        || value.length > 2048
        || value.trim() !== value
        || /[\s\\]/u.test(value)
    ) {
        return null;
    }

    const match = /^https:\/\/([^/?#@]+)\/?$/.exec(value);
    if (!match) {
        return null;
    }

    const authority = match[1];
    if (
        authority.length === 0
        || authority.includes("%")
        || authority.endsWith(":")
    ) {
        return null;
    }

    let url;
    try {
        url = new URL(value);
    } catch {
        return null;
    }

    if (
        url.protocol !== "https:"
        || url.username
        || url.password
        || url.port === "0"
        || url.pathname !== "/"
        || url.search
        || url.hash
    ) {
        return null;
    }

    let hostname = url.hostname.toLowerCase();
    if (
        hostname.length === 0
        || hostname.length > 253
        || hostname.endsWith("..")
        || hostname.includes("..")
        || hostname.startsWith("[")
        || hostname.includes(":")
        || hostname === "localhost"
        || hostname.endsWith(".localhost")
        || hostname.endsWith(".local")
        || /^[0-9.]+$/u.test(hostname)
    ) {
        return null;
    }

    if (hostname.endsWith(".")) {
        hostname = hostname.slice(0, -1);
    }

    const labels = hostname.split(".");
    if (
        labels.length < 2
        || labels.some((label) => !HOST_LABEL.test(label))
        || isProductionHostname(hostname)
    ) {
        return null;
    }

    return url.port ? `https://${hostname}:${url.port}` : `https://${hostname}`;
}

async function signHex(secret, value) {
    const encoder = new TextEncoder();
    const key = await crypto.subtle.importKey(
        "raw",
        encoder.encode(secret),
        { name: "HMAC", hash: "SHA-256" },
        false,
        ["sign"]
    );
    const mac = await crypto.subtle.sign("HMAC", key, encoder.encode(value));
    return [...new Uint8Array(mac)]
        .map((byte) => byte.toString(16).padStart(2, "0"))
        .join("");
}

export default async function middleware(request) {
    const requestUrl = new URL(request.url);
    const pathname = requestUrl.pathname;
    const vercelEnv = process.env.VERCEL_ENV;
    const isPreview = vercelEnv === "preview";

    if (vercelEnv !== "production" && isPreviewBlockedPath(pathname)) {
        return previewBlockedResponse();
    }

    if (pathname === CONTACT_PATH) {
        const headers = new Headers(request.headers);
        for (const name of CONTACT_EDGE_HEADER_NAMES) headers.delete(name);

        if (vercelEnv !== "production" && !isPreview) {
            return new Response(
                JSON.stringify({ detail: "Contact submission is unavailable." }),
                {
                    status: 503,
                    headers: { "content-type": "application/json" },
                },
            );
        }

        const previewOrigin = isPreview
            ? getPreviewContactApiOrigin(process.env.CONTACT_PREVIEW_API_ORIGIN)
            : null;
        if (isPreview && !previewOrigin) {
            return new Response(
                JSON.stringify({ detail: "Contact submission is unavailable." }),
                {
                    status: 503,
                    headers: { "content-type": "application/json" },
                },
            );
        }

        if (request.method !== "POST") {
            if (isPreview) {
                const destination = new URL(CONTACT_PATH, `${previewOrigin}/`);
                destination.search = requestUrl.search;
                return rewrite(destination, { request: { headers } });
            }
            return next({ request: { headers } });
        }

        const signingEnv = isPreview
            ? PREVIEW_SIGNING_ENV
            : PRODUCTION_SIGNING_ENV;
        const keyId = process.env[signingEnv.keyId];
        const secret = process.env[signingEnv.secret];
        const clientIp = ipAddress(request);

        try {
            if (!keyId || !secret || !clientIp) {
                throw new TypeError("Contact edge identity is unavailable.");
            }
            const assertion = await createContactEdgeAssertion({
                keyId,
                clientIp,
                timestamp: Math.floor(Date.now() / 1000),
                nonce: createContactEdgeNonce(),
                secret,
            });
            for (const [name, value] of Object.entries(assertion)) {
                headers.set(name, value);
            }
        } catch {
            return new Response(
                JSON.stringify({ detail: "Contact submission is unavailable." }),
                {
                    status: 503,
                    headers: { "content-type": "application/json" },
                },
            );
        }

        if (isPreview) {
            const destination = new URL(CONTACT_PATH, `${previewOrigin}/`);
            destination.search = requestUrl.search;
            return rewrite(destination, { request: { headers } });
        }
        return next({ request: { headers } });
    }

    if (!isPathOrDescendant(normalizePathname(pathname), CHAT_PATH)) {
        return next();
    }

    const apiKey = process.env.BACKEND_API_KEY;

    if (!apiKey) {
        return new Response(
            JSON.stringify({ error: "Missing BACKEND_API_KEY" }),
            {
                status: 503,
                headers: {
                    "content-type": "application/json",
                },
            }
        );
    }

    // Clone the request headers and inject the shared secret. Returning
    // `next({ request: { headers } })` forwards the modified headers to
    // the rewritten origin (the Render backend) — the secret never
    // reaches the browser bundle.
    const headers = new Headers(request.headers);
    headers.set("X-API-Key", apiKey);

    // Stamp and sign the real client IP so the AI service can bucket its rate
    // limit per client instead of per shared proxy address. `set` overwrites,
    // so an inbound spoof of either header never survives to the origin.
    const clientIp = ipAddress(request);
    if (clientIp) {
        headers.set(CLIENT_IP_HEADER, clientIp);
        headers.set(
            CLIENT_IP_SIGNATURE_HEADER,
            await signHex(apiKey, clientIp)
        );
    } else {
        headers.delete(CLIENT_IP_HEADER);
        headers.delete(CLIENT_IP_SIGNATURE_HEADER);
    }

    return next({ request: { headers } });
}
