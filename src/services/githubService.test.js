import { afterEach, describe, expect, it, vi } from "vitest";

async function loadService() {
    vi.resetModules();
    return import("./githubService");
}

function invalidResponse() {
    return { ok: false, status: 503, json: async () => ({}) };
}

describe("getGithubData", () => {
    afterEach(() => {
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    it("returns a complete fallback profile with an explicit unavailable status", async () => {
        const { getGithubData } = await loadService();
        vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("ECONNREFUSED")));
        vi.spyOn(console, "warn").mockImplementation(() => {});

        const result = await getGithubData();

        expect(result.status).toBe("unavailable");
        expect(result.error).toContain("ECONNREFUSED");
        expect(result.profile.avatar_url).toBeTruthy();
        expect(result.profile.login).toBeTruthy();
        expect(result.profile.name).toBeTruthy();
        expect(result.profile.html_url).toBeTruthy();
        expect(result.repositories).toEqual([]);
    });

    it("returns live data from the proxy and caches it for the next failure", async () => {
        const { getGithubData } = await loadService();
        const backendPayload = {
            profile: { login: "someone", avatar_url: "https://x/a.png", name: "Some One" },
            repositories: [{ name: "repo" }],
        };
        vi.stubGlobal(
            "fetch",
            vi.fn().mockResolvedValue({
                ok: true,
                json: async () => backendPayload,
            })
        );

        const live = await getGithubData();

        expect(live.status).toBe("live");
        expect(live.error).toBe("");
        expect(live.profile.login).toBe("someone");
        expect(live.repositories).toHaveLength(1);

        vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
        vi.spyOn(console, "warn").mockImplementation(() => {});

        const cached = await getGithubData();

        expect(cached.status).toBe("cached");
        expect(cached.profile).toEqual(live.profile);
        expect(cached.repositories).toEqual(live.repositories);
        expect(cached.error).toContain("offline");
    });

    it("accepts the stable DTO fields consumed by useGithub and GithubStats", async () => {
        const { getGithubData, getContributionStatus } = await loadService();
        const pushedAt = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString();
        const dto = {
            profile: {
                login: "riturajlabs",
                name: "Ritu Raj",
                avatar_url: "https://x/a.png",
                html_url: "https://github.com/riturajlabs",
                bio: "Full-stack developer",
                public_repos: 12,
                followers: 34,
                following: 56,
            },
            repositories: [
                {
                    id: 1,
                    name: "portfolio",
                    html_url: "https://github.com/riturajlabs/portfolio",
                    description: "The site",
                    stargazers_count: 3,
                    forks_count: 2,
                    language: "JavaScript",
                    topics: ["react", "fastapi"],
                    fork: false,
                    pushed_at: pushedAt,
                    updated_at: pushedAt,
                },
            ],
            cached: false,
        };
        vi.stubGlobal(
            "fetch",
            vi.fn().mockResolvedValue({
                ok: true,
                json: async () => dto,
            })
        );

        const result = await getGithubData();

        expect(result.status).toBe("live");
        expect(result.profile).toEqual(dto.profile);
        expect(result.repositories).toEqual(dto.repositories);
        expect(result.profile.public_repos).toBe(12);
        expect(result.profile.followers).toBe(34);
        expect(result.profile.following).toBe(56);
        expect(result.profile.html_url).toBeTruthy();
        expect(getContributionStatus(result.repositories)).toBe("Active");
    });

    it("does not treat an invalid payload as live data", async () => {
        const { getGithubData } = await loadService();
        vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) }));
        vi.spyOn(console, "warn").mockImplementation(() => {});

        const result = await getGithubData();

        expect(result.status).toBe("unavailable");
        expect(result.profile.login).toBe("riturajlabs");
        expect(result.repositories).toEqual([]);
    });

    it("does not cache a failed request", async () => {
        const { getGithubData } = await loadService();
        vi.stubGlobal("fetch", vi.fn().mockResolvedValue(invalidResponse()));
        vi.spyOn(console, "warn").mockImplementation(() => {});

        const first = await getGithubData();
        vi.stubGlobal(
            "fetch",
            vi.fn().mockResolvedValue({
                ok: true,
                json: async () => ({
                    profile: { login: "late", avatar_url: "https://x/late.png", name: "Late" },
                    repositories: [],
                }),
            })
        );

        const second = await getGithubData();

        expect(first.status).toBe("unavailable");
        expect(second.status).toBe("live");
        expect(second.profile.login).toBe("late");
    });

    describe("backend origin isolation", () => {
        afterEach(() => {
            vi.unstubAllEnvs();
            vi.unstubAllGlobals();
            vi.resetModules();
        });

        it("keeps local GitHub requests on the same-origin Vite proxy even when VITE_BACKEND_URL is set for chat", async () => {
            vi.stubGlobal("__VERCEL_ENV__", "");
            vi.stubEnv("VITE_BACKEND_URL", "http://localhost:8000");
            vi.stubEnv("VITE_API_URL", "");
            const fetchMock = vi.fn().mockResolvedValue({
                ok: true,
                json: async () => ({
                    profile: { login: "riturajlabs", avatar_url: "https://x/a.png", name: "Ritu Raj" },
                    repositories: [],
                }),
            });
            vi.stubGlobal("fetch", fetchMock);

            const { getGithubData } = await loadService();
            const result = await getGithubData();

            expect(result.status).toBe("live");
            expect(fetchMock).toHaveBeenCalledWith(
                "/api/github",
                expect.objectContaining({ method: "GET" })
            );
        });

        it.each([
            "https://portfolio-api-j7xc.onrender.com",
            "https://riturajlabs.vercel.app",
        ])(
            "fails closed without fetching in Preview when VITE_API_URL is production %s",
            async (origin) => {
                vi.stubGlobal("__VERCEL_ENV__", "preview");
                vi.stubEnv("VITE_BACKEND_URL", "");
                vi.stubEnv("VITE_API_URL", origin);
                const fetchMock = vi.fn();
                vi.stubGlobal("fetch", fetchMock);
                vi.spyOn(console, "warn").mockImplementation(() => {});

                const { getGithubData } = await loadService();
                const result = await getGithubData();

                expect(result.status).toBe("unavailable");
                expect(result.error).toMatch(/non-production/);
                expect(fetchMock).not.toHaveBeenCalled();
            }
        );

        it("fetches from a legitimate staging VITE_API_URL in Preview", async () => {
            vi.stubGlobal("__VERCEL_ENV__", "preview");
            vi.stubEnv("VITE_BACKEND_URL", "");
            vi.stubEnv("VITE_API_URL", "https://staging-api.example");
            const fetchMock = vi.fn().mockResolvedValue({
                ok: true,
                json: async () => ({
                    profile: { login: "staging", avatar_url: "https://x/a.png", name: "Staging" },
                    repositories: [],
                }),
            });
            vi.stubGlobal("fetch", fetchMock);

            const { getGithubData } = await loadService();
            const result = await getGithubData();

            expect(result.status).toBe("live");
            expect(fetchMock).toHaveBeenCalledWith(
                "https://staging-api.example/api/github",
                expect.objectContaining({ method: "GET" })
            );
        });
    });
});
