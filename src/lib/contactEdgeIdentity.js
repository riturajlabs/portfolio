export const CONTACT_EDGE_HEADERS = Object.freeze({
    version: "x-contact-edge-version",
    keyId: "x-contact-edge-key-id",
    clientIp: "x-contact-edge-client-ip",
    timestamp: "x-contact-edge-timestamp",
    nonce: "x-contact-edge-nonce",
    signature: "x-contact-edge-signature",
});

export function canonicalizeClientIp(value) {
    if (typeof value !== "string" || !value) return null;

    if (value.includes(":")) {
        try {
            const hostname = new URL(`http://[${value}]/`).hostname;
            return hostname.slice(1, -1) || null;
        } catch {
            return null;
        }
    }

    if (!/^\d{1,3}(?:\.\d{1,3}){3}$/.test(value)) return null;
    const octets = value.split(".").map(Number);
    if (octets.some((octet) => octet > 255)) return null;
    return octets.join(".");
}

export function contactEdgeSigningPayload({
    keyId,
    clientIp,
    timestamp,
    nonce,
}) {
    return [
        "contact-edge-v1",
        keyId,
        clientIp,
        timestamp,
        "POST",
        "/api/contact",
        nonce,
    ].join("\n");
}

export async function createContactEdgeAssertion({
    keyId,
    clientIp,
    timestamp,
    nonce,
    secret,
    cryptoProvider = globalThis.crypto,
}) {
    const canonicalIp = canonicalizeClientIp(clientIp);
    if (
        !canonicalIp
        || !/^[A-Za-z0-9._-]{1,32}$/.test(keyId)
        || !/^(0|[1-9]\d{0,10})$/.test(String(timestamp))
        || !/^[A-Za-z0-9_-]{22}$/.test(nonce)
        || typeof secret !== "string"
        || new TextEncoder().encode(secret).byteLength < 32
        || !cryptoProvider?.subtle
    ) {
        throw new TypeError("Invalid contact edge signing configuration.");
    }

    const timestampText = String(timestamp);
    const encoder = new TextEncoder();
    const key = await cryptoProvider.subtle.importKey(
        "raw",
        encoder.encode(secret),
        { name: "HMAC", hash: "SHA-256" },
        false,
        ["sign"],
    );
    const mac = await cryptoProvider.subtle.sign(
        "HMAC",
        key,
        encoder.encode(
            contactEdgeSigningPayload({
                keyId,
                clientIp: canonicalIp,
                timestamp: timestampText,
                nonce,
            }),
        ),
    );
    const signature = [...new Uint8Array(mac)]
        .map((byte) => byte.toString(16).padStart(2, "0"))
        .join("");

    return {
        [CONTACT_EDGE_HEADERS.version]: "1",
        [CONTACT_EDGE_HEADERS.keyId]: keyId,
        [CONTACT_EDGE_HEADERS.clientIp]: canonicalIp,
        [CONTACT_EDGE_HEADERS.timestamp]: timestampText,
        [CONTACT_EDGE_HEADERS.nonce]: nonce,
        [CONTACT_EDGE_HEADERS.signature]: signature,
    };
}

export function createContactEdgeNonce(cryptoProvider = globalThis.crypto) {
    if (!cryptoProvider?.getRandomValues) {
        throw new TypeError("Secure randomness is unavailable.");
    }
    const bytes = cryptoProvider.getRandomValues(new Uint8Array(16));
    let binary = "";
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}
