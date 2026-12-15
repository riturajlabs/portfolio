import { createHmac, webcrypto } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@vercel/functions", () => ({
    ipAddress: vi.fn(),
    next: vi.fn(({ request }) => ({ forwardedHeaders: request.headers })),
    rewrite: vi.fn((destination, { request }) => ({
        destination: String(destination),
        forwardedHeaders: request.headers,
    })),
}));

import { ipAddress, next, rewrite } from "@vercel/functions";
import middleware from "../middleware.js";
import {
    CONTACT_EDGE_HEADERS,
    contactEdgeSigningPayload,
    createContactEdgeAssertion,
} from "../src/lib/contactEdgeIdentity.js";

const vectors = JSON.parse(
    readFileSync(
        resolve(process.cwd(), "tests/contact-edge-identity/vectors.json"),
        "utf-8",
    ),
);

describe("signed contact identity", () => {
    beforeEach(() => {
        vi.stubGlobal("crypto", webcrypto);
        vi.stubEnv("BACKEND_API_KEY", "");
        vi.stubEnv("CONTACT_EDGE_KEY_ID", "");
        vi.stubEnv("CONTACT_EDGE_SIGNING_SECRET", "");
        vi.stubEnv("CONTACT_PREVIEW_EDGE_KEY_ID", "");
        vi.stubEnv("CONTACT_PREVIEW_EDGE_SIGNING_SECRET", "");
        vi.stubEnv("CONTACT_PREVIEW_API_ORIGIN", "");
        vi.stubEnv("VERCEL_ENV", "production");
        vi.mocked(ipAddress).mockReset();
        vi.mocked(next).mockClear();
        vi.mocked(rewrite).mockClear();
    });

    it("uses the documented deterministic payload and shared HMAC vector", async () => {
        expect(
            contactEdgeSigningPayload({
                keyId: vectors.key_id,
                clientIp: vectors.client_ip,
                timestamp: vectors.timestamp,
                nonce: vectors.nonce,
            }),
        ).toBe(vectors.payload);

        const assertion = await createContactEdgeAssertion({
            keyId: vectors.key_id,
            clientIp: vectors.client_ip,
            timestamp: vectors.timestamp,
            nonce: vectors.nonce,
            secret: vectors.secret,
        });

        expect(assertion[CONTACT_EDGE_HEADERS.signature]).toBe(vectors.signature);
        expect(assertion[CONTACT_EDGE_HEADERS.clientIp]).toBe(vectors.client_ip);
    });

    it("overwrites spoofed headers and signs contact without the chat key", async () => {
        vi.stubEnv("CONTACT_EDGE_KEY_ID", vectors.key_id);
        vi.stubEnv("CONTACT_EDGE_SIGNING_SECRET", vectors.secret);
        vi.mocked(ipAddress).mockReturnValue(vectors.client_ip);
        const request = new Request("https://portfolio.example/api/contact", {
            method: "POST",
            headers: {
                [CONTACT_EDGE_HEADERS.version]: "forged-version",
                [CONTACT_EDGE_HEADERS.clientIp]: "198.51.100.111",
                [CONTACT_EDGE_HEADERS.signature]: "forged",
                [CONTACT_EDGE_HEADERS.keyId]: "attacker-key",
                [CONTACT_EDGE_HEADERS.timestamp]: "0",
                [CONTACT_EDGE_HEADERS.nonce]: "AAAAAAAAAAAAAAAAAAAAAA",
                "x-real-ip": "198.51.100.223",
                "x-forwarded-for": "198.51.100.222",
            },
        });

        await middleware(request);

        const forwarded = vi.mocked(next).mock.calls[0][0].request.headers;
        expect(forwarded.get(CONTACT_EDGE_HEADERS.version)).toBe("1");
        expect(forwarded.get(CONTACT_EDGE_HEADERS.clientIp)).toBe(vectors.client_ip);
        expect(forwarded.get(CONTACT_EDGE_HEADERS.keyId)).toBe(vectors.key_id);
        expect(forwarded.get(CONTACT_EDGE_HEADERS.timestamp)).not.toBe("0");
        expect(forwarded.get(CONTACT_EDGE_HEADERS.nonce)).not.toBe(
            "AAAAAAAAAAAAAAAAAAAAAA",
        );
        expect(forwarded.get(CONTACT_EDGE_HEADERS.signature)).toMatch(/^[0-9a-f]{64}$/);
        expect(forwarded.get("x-forwarded-for")).toBe("198.51.100.222");
        expect(forwarded.has("x-api-key")).toBe(false);
    });

    it("fails closed when contact signing configuration or IP is unavailable", async () => {
        const request = new Request("https://portfolio.example/api/contact", {
            method: "POST",
        });

        const missingConfigResponse = await middleware(request);
        expect(missingConfigResponse.status).toBe(503);
        expect(vi.mocked(next)).not.toHaveBeenCalled();

        vi.stubEnv("CONTACT_EDGE_KEY_ID", vectors.key_id);
        vi.stubEnv("CONTACT_EDGE_SIGNING_SECRET", vectors.secret);
        vi.mocked(ipAddress).mockReturnValue(undefined);

        const response = await middleware(request);

        expect(response.status).toBe(503);
        expect(vi.mocked(next)).not.toHaveBeenCalled();
    });

    it("routes Preview contact requests to the configured origin with fresh signed headers", async () => {
        vi.stubEnv("VERCEL_ENV", "preview");
        vi.stubEnv("CONTACT_PREVIEW_API_ORIGIN", "https://portfolio-staging.example/");
        vi.stubEnv("CONTACT_PREVIEW_EDGE_KEY_ID", vectors.key_id);
        vi.stubEnv("CONTACT_PREVIEW_EDGE_SIGNING_SECRET", vectors.secret);
        vi.mocked(ipAddress).mockReturnValue(vectors.client_ip);
        const request = new Request(
            "https://portfolio.example/api/contact?source=preview",
            {
                method: "POST",
                headers: Object.fromEntries(
                    Object.values(CONTACT_EDGE_HEADERS).map((name) => [name, "forged"]),
                ),
            },
        );

        const result = await middleware(request);

        expect(result.destination).toBe(
            "https://portfolio-staging.example/api/contact?source=preview",
        );
        expect(vi.mocked(next)).not.toHaveBeenCalled();
        const forwarded = vi.mocked(rewrite).mock.calls[0][1].request.headers;
        expect(forwarded.get(CONTACT_EDGE_HEADERS.version)).toBe("1");
        expect(forwarded.get(CONTACT_EDGE_HEADERS.keyId)).toBe(vectors.key_id);
        expect(forwarded.get(CONTACT_EDGE_HEADERS.clientIp)).toBe(vectors.client_ip);
        expect(forwarded.get(CONTACT_EDGE_HEADERS.timestamp)).not.toBe("forged");
        expect(forwarded.get(CONTACT_EDGE_HEADERS.nonce)).not.toBe("forged");
        expect(forwarded.get(CONTACT_EDGE_HEADERS.signature)).toMatch(/^[0-9a-f]{64}$/);
    });

    it("normalizes a single trailing dot in the Preview origin", async () => {
        vi.stubEnv("VERCEL_ENV", "preview");
        vi.stubEnv("CONTACT_PREVIEW_API_ORIGIN", "https://PORTFOLIO-STAGING.EXAMPLE.");
        vi.stubEnv("CONTACT_PREVIEW_EDGE_KEY_ID", vectors.key_id);
        vi.stubEnv("CONTACT_PREVIEW_EDGE_SIGNING_SECRET", vectors.secret);
        vi.mocked(ipAddress).mockReturnValue(vectors.client_ip);

        const result = await middleware(new Request(
            "https://portfolio.example/api/contact",
            { method: "POST" },
        ));

        expect(result.destination).toBe(
            "https://portfolio-staging.example/api/contact",
        );
    });

    it("does not fall back to production signing variables in Preview", async () => {
        vi.stubEnv("VERCEL_ENV", "preview");
        vi.stubEnv("CONTACT_PREVIEW_API_ORIGIN", "https://portfolio-staging.example");
        vi.stubEnv("CONTACT_EDGE_KEY_ID", vectors.key_id);
        vi.stubEnv("CONTACT_EDGE_SIGNING_SECRET", vectors.secret);
        vi.mocked(ipAddress).mockReturnValue(vectors.client_ip);

        const response = await middleware(new Request(
            "https://portfolio.example/api/contact",
            { method: "POST" },
        ));

        expect(response.status).toBe(503);
        expect(vi.mocked(next)).not.toHaveBeenCalled();
        expect(vi.mocked(rewrite)).not.toHaveBeenCalled();
    });

    it("fails closed for missing, invalid, or production Preview origins", async () => {
        vi.stubEnv("VERCEL_ENV", "preview");
        const invalidOrigins = [
            "",
            "http://portfolio-staging.example",
            "https://user:pass@portfolio-staging.example",
            "https://@portfolio-staging.example",
            "https://portfolio-staging.example/api",
            "https://portfolio-staging.example?route=contact",
            "https://portfolio-staging.example#contact",
            "https://portfolio-api-j7xc.onrender.com",
            "https://PORTFOLIO-API-J7XC.ONRENDER.COM.",
            "https://portfolio-api-j7xc.onrender.com..",
            "https://riturajlabs.vercel.app",
            "https://RITURAJLABS.VERCEL.APP.",
            "https://portfolio-lxdx.onrender.com",
            "https://portfolio-staging.example:",
            "https://portfolio-staging.example:0",
            "https://exa%6dple.com",
            "https://portfolio-staging.example\\@portfolio-api-j7xc.onrender.com",
            "https://portfolio-staging.example\\",
            "https://localhost",
            "https://127.0.0.1",
            "https://10.0.0.1",
            "https://[::1]",
            "https://2130706433",
            "https://portfolio-staging.example..",
            "https://portfolio-staging.example/.",
            "https://portfolio-staging.example/..",
        ];

        for (const origin of invalidOrigins) {
            vi.stubEnv("CONTACT_PREVIEW_API_ORIGIN", origin);
            vi.mocked(next).mockClear();
            vi.mocked(rewrite).mockClear();

            const response = await middleware(new Request(
                "https://portfolio.example/api/contact",
                { method: "POST" },
            ));

            expect(response.status, origin).toBe(503);
            expect(vi.mocked(next), origin).not.toHaveBeenCalled();
            expect(vi.mocked(rewrite), origin).not.toHaveBeenCalled();
        }
    });

    it("fails closed outside explicit Production and Preview deployments", async () => {
        vi.stubEnv("VERCEL_ENV", "development");
        const response = await middleware(new Request(
            "https://portfolio.example/api/contact",
            { method: "POST" },
        ));

        expect(response.status).toBe(503);
        expect(vi.mocked(next)).not.toHaveBeenCalled();
        expect(vi.mocked(rewrite)).not.toHaveBeenCalled();
    });

    it("routes Preview non-POST contact requests to staging and strips incoming assertions", async () => {
        vi.stubEnv("VERCEL_ENV", "preview");
        vi.stubEnv("CONTACT_PREVIEW_API_ORIGIN", "https://portfolio-staging.example");
        const request = new Request("https://portfolio.example/api/contact", {
            headers: {
                [CONTACT_EDGE_HEADERS.signature]: "forged",
            },
        });

        const result = await middleware(request);

        expect(result.destination).toBe(
            "https://portfolio-staging.example/api/contact",
        );
        const forwarded = vi.mocked(rewrite).mock.calls[0][1].request.headers;
        expect(forwarded.has(CONTACT_EDGE_HEADERS.signature)).toBe(false);
    });

    it("keeps production contact on its existing static rewrite", async () => {
        vi.stubEnv("VERCEL_ENV", "production");
        vi.stubEnv("CONTACT_EDGE_KEY_ID", vectors.key_id);
        vi.stubEnv("CONTACT_EDGE_SIGNING_SECRET", vectors.secret);
        vi.mocked(ipAddress).mockReturnValue(vectors.client_ip);

        await middleware(new Request("https://portfolio.example/api/contact", {
            method: "POST",
        }));

        const vercelConfig = JSON.parse(
            readFileSync(resolve(process.cwd(), "vercel.json"), "utf-8"),
        );
        const contactRewrite = vercelConfig.rewrites.find(
            ({ source }) => source === "/api/contact",
        );
        expect(contactRewrite.destination).toBe(
            "https://portfolio-api-j7xc.onrender.com/api/contact",
        );
        expect(vi.mocked(rewrite)).not.toHaveBeenCalled();
        expect(vi.mocked(next)).toHaveBeenCalledOnce();
    });

    it("preserves chat key and client-IP signing behavior", async () => {
        vi.stubEnv("BACKEND_API_KEY", "existing-chat-secret");
        vi.mocked(ipAddress).mockReturnValue(vectors.client_ip);
        const request = new Request("https://portfolio.example/api/chat", {
            method: "POST",
        });

        await middleware(request);

        const forwarded = vi.mocked(next).mock.calls[0][0].request.headers;
        const expected = createHmac("sha256", "existing-chat-secret")
            .update(vectors.client_ip)
            .digest("hex");
        expect(forwarded.get("x-api-key")).toBe("existing-chat-secret");
        expect(forwarded.get("x-vercel-client-ip")).toBe(vectors.client_ip);
        expect(forwarded.get("x-vercel-client-ip-signature")).toBe(expected);
    });
});
