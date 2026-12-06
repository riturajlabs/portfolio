// =========================================================
// 💬 CHAT ASSISTANT TESTS — COLD-START RECOVERY IN THE UI
// =========================================================
// The widget must survive the Render free-tier cold start: a transient 503
// ("store still loading") should recover silently, and only a request that
// exhausts its bounded retries should surface an error — with a manual retry
// that reuses the same bubble instead of appending duplicate turns.
//
// `chatTransport` injects the fetch/sleep seams from `chatClient.js`, so these
// tests never touch the network or real timers.

import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { readFileSync } from "node:fs";
import path from "node:path";
import { StrictMode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import ChatAssistant from "./ChatAssistant";

vi.mock("react-markdown", () => ({
    default: ({ children }) => <span>{children}</span>,
}));

vi.mock("remark-gfm", () => ({
    default: () => {},
}));

function readStyle(name) {
    return readFileSync(
        path.resolve(process.cwd(), `src/styles/${name}`),
        "utf8",
    );
}

// jsdom has no layout, so scroll-into-view is a no-op stub.
if (!Element.prototype.scrollIntoView) {
    Element.prototype.scrollIntoView = () => {};
}

const encoder = new TextEncoder();

function sse(event, data) {
    return encoder.encode(`data: ${JSON.stringify({ event, data })}\n\n`);
}

function streamResponse(frames) {
    let i = 0;
    return {
        ok: true,
        status: 200,
        headers: { get: () => null },
        body: {
            getReader: () => ({
                read: async () =>
                    i < frames.length
                        ? { value: frames[i++], done: false }
                        : { value: undefined, done: true },
            }),
        },
    };
}

function errorResponse(status) {
    return {
        ok: false,
        status,
        headers: { get: () => null },
        body: null,
    };
}

function successFrames(text) {
    return [
        sse("meta", {}),
        sse("sources", []),
        sse("token", text),
        sse("done", "Gemini"),
    ];
}

async function send(question) {
    const input = screen.getByPlaceholderText(/ask about my skills/i);
    fireEvent.change(input, { target: { value: question } });
    fireEvent.submit(input.closest("form"));
}

async function ask(question) {
    fireEvent.click(screen.getByLabelText("Open AI Chat"));
    await send(question);
}

describe("ChatAssistant", () => {
    beforeEach(() => {
        sessionStorage.clear();
        localStorage.clear();
    });

    it("recovers from a cold-start 503 and renders the answer (never 'Offline')", async () => {
        let call = 0;
        const fetchImpl = vi.fn(async () => {
            call += 1;
            // First attempt (both endpoints) is the cold-start 503.
            if (call <= 2) return errorResponse(503);
            return streamResponse(successFrames("Hello there"));
        });

        render(
            <ChatAssistant
                chatTransport={{ fetchImpl, sleep: vi.fn(async () => {}) }}
            />,
        );

        await ask("What do you know?");

        await waitFor(() =>
            expect(screen.getByText("Hello there")).toBeTruthy(),
        );
        expect(fetchImpl.mock.calls.length).toBeGreaterThan(2);
        expect(screen.queryByText("Offline")).toBeNull();
    });

    it("shows a temporary 'waking up' notice, then a manual retry on failure", async () => {
        const sleep = vi.fn(
            () => new Promise((resolve) => resolvers.push(resolve)),
        );
        const resolvers = [];
        const fetchImpl = vi.fn(async () => errorResponse(503));

        render(<ChatAssistant chatTransport={{ fetchImpl, sleep }} />);

        await ask("ping");
        // First backoff: the temporary notice is visible while retrying.
        // Scoped to the visible status line — the a11y live region (U7)
        // carries the same sentence for screen readers.
        await waitFor(() =>
            expect(
                document.querySelector(".chat-searching-hint"),
            ).toHaveTextContent(/waking up the ai service/i),
        );
        expect(resolvers.length).toBe(1);

        // Finish backoff 1 → attempt 2 fails → second backoff.
        await act(async () => resolvers[0]());
        await waitFor(() => expect(resolvers.length).toBe(2));
        act(() => resolvers[1]()); // finish backoff → attempt 3 fails → error

        const retry = await screen.findByLabelText("Try again");
        expect(retry).toBeInTheDocument();
        // The temporary notice is cleared once the send is over.
        expect(document.querySelector(".chat-searching-hint")).toBeNull();
    });

    it("recovers a failed answer in place via the Try again action", async () => {
        let call = 0;
        const fetchImpl = vi.fn(async () => {
            call += 1;
            // Three attempts × two endpoints all fail, then the manual retry
            // succeeds on the primary endpoint.
            if (call <= 6) return errorResponse(503);
            return streamResponse(successFrames("Recovered"));
        });
        const sleep = vi.fn(async () => {});

        render(<ChatAssistant chatTransport={{ fetchImpl, sleep }} />);
        await ask("status?");

        const retry = await screen.findByLabelText("Try again");
        const userTurnsBefore = screen.getAllByText("status?").length;

        fireEvent.click(retry);

        await waitFor(() => expect(screen.getByText("Recovered")).toBeTruthy());
        expect(screen.getAllByText("status?").length).toBe(userTurnsBefore);
        expect(screen.queryByLabelText("Try again")).toBeNull();
    });

    it("regenerates a successful answer in the same bubble", async () => {
        let call = 0;
        const fetchImpl = vi.fn(async () => {
            call += 1;
            return streamResponse(successFrames(`answer-${call}`));
        });

        render(
            <ChatAssistant
                chatTransport={{ fetchImpl, sleep: vi.fn(async () => {}) }}
            />,
        );

        await ask("best projects?");
        await waitFor(() => expect(screen.getByText("answer-1")).toBeTruthy());
        const userTurnsBefore = screen.getAllByText("best projects?").length;

        fireEvent.click(screen.getByLabelText("Regenerate response"));

        await waitFor(() => expect(screen.getByText("answer-2")).toBeTruthy());
        expect(screen.queryByText("answer-1")).toBeNull();
        expect(screen.getAllByText("best projects?").length).toBe(userTurnsBefore);
    });

    it("clears loading and streams again under React StrictMode", async () => {
        let call = 0;
        const fetchImpl = vi.fn(async () => {
            call += 1;
            return streamResponse(successFrames(`answer-${call}`));
        });

        render(
            <StrictMode>
                <ChatAssistant
                    chatTransport={{ fetchImpl, sleep: vi.fn(async () => {}) }}
                />
            </StrictMode>,
        );

        await ask("first question");
        await waitFor(() => expect(screen.getByText("answer-1")).toBeTruthy());

        // A second send only proceeds if loading was cleared — i.e. StrictMode's
        // dev-only mount cleanup did not permanently disable state updates.
        await send("second question");
        await waitFor(() => expect(screen.getByText("answer-2")).toBeTruthy());
    });
});

// =========================================================
// U7 — CHAT UI POLISH REGRESSION
// =========================================================
// The chat widget's accessibility/finish work: a concise polite live region
// (not the transcript), ≥44px interactive targets, and token-only colours.
// The CSS assertions read the stylesheet directly (no browser), mirroring the
// component CSS-contract tests used elsewhere in this repo.
describe("ChatAssistant (U7)", () => {
    beforeEach(() => {
        sessionStorage.clear();
        localStorage.clear();
    });

    it("announces state transitions via a concise polite status region", async () => {
        const fetchImpl = vi.fn(async () =>
            streamResponse(successFrames("A complete answer")),
        );

        render(
            <ChatAssistant chatTransport={{ fetchImpl, sleep: vi.fn(async () => {}) }} />,
        );

        await ask("hi");

        const status = await screen.findByRole("status");
        await waitFor(() =>
            expect(status).toHaveTextContent(/assistant response ready/i),
        );
        // The announcement is a short sentence, never the streamed answer.
        expect(status.textContent).not.toContain("A complete answer");
    });

    it("never marks the streamed transcript as a live region", async () => {
        render(<ChatAssistant />);
        fireEvent.click(screen.getByLabelText("Open AI Chat"));

        const body = document.querySelector(".chat-body");
        expect(body).not.toBeNull();
        expect(body.getAttribute("aria-live")).toBeNull();
    });

    it("keeps every interactive chat control at ≥44px and colour-token-only", () => {
        const css = readStyle("chat.css");

        for (const selector of [
            ".chat-close-btn",
            ".chat-newchat-btn",
            ".chat-action",
            ".chat-send-btn",
            ".chat-stop-btn",
            ".suggested-btn",
            ".markdown-code-copy-btn",
        ]) {
            const rule = css.match(
                new RegExp(`${selector.replace(".", "\\.")}\\s*\\{[^}]*\\}`),
            )?.[0];
            expect(rule, `${selector} rule missing`).toBeTruthy();
            const dims = [...rule.matchAll(
                /(?:min-width|min-height|width|height):\s*(\d+)px/g,
            )].map((m) => Number(m[1]));
            expect(
                dims.some((d) => d >= 44),
                `${selector} lacks a ≥44px dimension`,
            ).toBe(true);
        }

        // No literal rgb()/hex colours remain in the chat stylesheet (D4).
        expect(css).not.toMatch(/rgba?\(\s*[\d.]/);
        expect(css).not.toMatch(/#[0-9a-fA-F]{3,6}\b/);
    });

    it("shows a labelled prompt group and sends the full prompt, not the chip label", async () => {
        const fetchImpl = vi.fn(async () =>
            streamResponse(successFrames("Projects answer")),
        );

        render(
            <ChatAssistant
                chatTransport={{ fetchImpl, sleep: vi.fn(async () => {}) }}
            />,
        );
        fireEvent.click(screen.getByLabelText("Open AI Chat"));

        const group = screen.getByRole("group", { name: "Try asking about" });
        const chip = within(group).getByRole("button", { name: "Best projects" });
        fireEvent.click(chip);

        expect(await screen.findByText("Show me your best projects")).toBeTruthy();
        expect(await screen.findByText("Projects answer")).toBeTruthy();
    });

    it("uses skeleton loaders for a pending response", async () => {
        const fetchImpl = vi.fn(() => new Promise(() => {}));

        render(
            <ChatAssistant
                chatTransport={{ fetchImpl, sleep: vi.fn(async () => {}) }}
            />,
        );
        fireEvent.click(screen.getByLabelText("Open AI Chat"));
        fireEvent.click(screen.getByRole("button", { name: "Best projects" }));

        expect(document.querySelector(".chat-typing-skeleton")).not.toBeNull();
        expect(document.querySelector(".chat-skeleton-line")).not.toBeNull();
    });

    describe("backend origin isolation", () => {
        beforeEach(() => {
            vi.unstubAllEnvs();
            vi.unstubAllGlobals();
        });

        it("fails closed in Preview when VITE_BACKEND_URL targets a known production host", async () => {
            vi.resetModules();
            vi.stubGlobal("__VERCEL_ENV__", "preview");
            vi.stubEnv("VITE_BACKEND_URL", "https://portfolio-lxdx.onrender.com");
            vi.spyOn(console, "warn").mockImplementation(() => {});
            const fetchImpl = vi.fn();

            try {
                const { default: IsolatedChat } = await import("./ChatAssistant");
                render(
                    <IsolatedChat
                        chatTransport={{ fetchImpl, sleep: vi.fn(async () => {}) }}
                    />
                );
                fireEvent.click(screen.getByLabelText("Open AI Chat"));
                fireEvent.click(screen.getByRole("button", { name: "About Ritu" }));

                expect(
                    await screen.findByText(/The AI service is temporarily unavailable/i)
                ).toBeTruthy();
                expect(fetchImpl).not.toHaveBeenCalled();
            } finally {
                vi.unstubAllEnvs();
                vi.unstubAllGlobals();
                vi.restoreAllMocks();
                vi.resetModules();
            }
        });

        it("uses a legitimate staging VITE_BACKEND_URL in Preview", async () => {
            vi.resetModules();
            vi.stubGlobal("__VERCEL_ENV__", "preview");
            vi.stubEnv("VITE_BACKEND_URL", "https://staging-ai.example/");
            const fetchImpl = vi.fn(async () =>
                streamResponse(successFrames("Staging AI answer"))
            );

            try {
                const { default: IsolatedChat } = await import("./ChatAssistant");
                render(
                    <IsolatedChat
                        chatTransport={{ fetchImpl, sleep: vi.fn(async () => {}) }}
                    />
                );
                fireEvent.click(screen.getByLabelText("Open AI Chat"));
                fireEvent.click(screen.getByRole("button", { name: "About Ritu" }));

                expect(await screen.findByText("Staging AI answer")).toBeTruthy();
                expect(fetchImpl).toHaveBeenCalledWith(
                    "https://staging-ai.example/chat/stream",
                    expect.objectContaining({ method: "POST" })
                );
            } finally {
                vi.unstubAllEnvs();
                vi.unstubAllGlobals();
                vi.resetModules();
            }
        });
    });
});
