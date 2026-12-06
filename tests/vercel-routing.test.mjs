// @vitest-environment node

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const vercelConfig = JSON.parse(
    readFileSync(resolve(process.cwd(), "vercel.json"), "utf-8"),
);

function destinationFor(source) {
    return vercelConfig.rewrites.find((rewrite) => rewrite.source === source)
        ?.destination;
}

describe("Vercel production rewrites", () => {
    it.each([
        ["/health", "https://portfolio-lxdx.onrender.com/health"],
        ["/ready", "https://portfolio-lxdx.onrender.com/ready"],
    ])("routes %s to the AI service probe", (source, destination) => {
        expect(destinationFor(source)).toBe(destination);
    });

    it.each([
        ["/api/chat", "https://portfolio-lxdx.onrender.com/chat"],
        [
            "/api/chat/:path*",
            "https://portfolio-lxdx.onrender.com/chat/:path*",
        ],
        [
            "/api/contact",
            "https://portfolio-api-j7xc.onrender.com/api/contact",
        ],
        [
            "/api/admin",
            "https://portfolio-api-j7xc.onrender.com/api/admin",
        ],
        [
            "/api/admin/:path*",
            "https://portfolio-api-j7xc.onrender.com/api/admin/:path*",
        ],
        [
            "/api/resume",
            "https://portfolio-api-j7xc.onrender.com/api/resume",
        ],
        [
            "/api/github",
            "https://portfolio-api-j7xc.onrender.com/api/github",
        ],
    ])("keeps %s on its documented destination", (source, destination) => {
        expect(destinationFor(source)).toBe(destination);
    });
});
