/**
 * Email service.
 *
 * Sends form submissions to the FastAPI backend at `/api/contact`.
 *
 * In production (`VITE_API_URL` unset) the call is same-origin and the
 * Vercel rewrite forwards it directly to the backend. Contact is public and is
 * handled by edge middleware for signed client identity, not the chat key.
 *
 * In local dev, Vite proxies `/api/contact` to the backend on port 8001
 * even when `VITE_BACKEND_URL` points to the local AI service on port 8000.
 */

import {
    BACKEND_BASE_URL,
    BACKEND_BASE_URL_ERROR,
} from "../lib/backendBaseUrl.js";

export const CONTACT_TIMEOUT_MS = 12000;

function requestError(name, message) {
    return Object.assign(new Error(message), { name });
}

export async function sendEmail(
    formData,
    { signal, timeoutMs = CONTACT_TIMEOUT_MS } = {},
) {
    if (signal?.aborted) {
        throw requestError("AbortError", "Message sending was cancelled.");
    }
    if (BACKEND_BASE_URL_ERROR) {
        throw requestError("ConfigurationError", BACKEND_BASE_URL_ERROR);
    }

    const controller = new AbortController();
    const timeoutError = requestError("TimeoutError", "The request timed out.");
    const cancelError = requestError("AbortError", "Message sending was cancelled.");
    let abortError = timeoutError;
    let removeAbortListener = () => {};

    const forwardAbort = () => {
        abortError = cancelError;
        controller.abort();
    };

    if (signal) {
        signal.addEventListener("abort", forwardAbort, { once: true });
        removeAbortListener = () => signal.removeEventListener("abort", forwardAbort);
    }

    const abortPromise = new Promise((_, reject) => {
        const onAbort = () => reject(abortError);
        controller.signal.addEventListener("abort", onAbort, { once: true });
    });

    const timer = setTimeout(() => {
        abortError = timeoutError;
        controller.abort();
    }, timeoutMs);

    try {
        const response = await Promise.race([
            fetch(`${BACKEND_BASE_URL}/api/contact`, {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    Accept: "application/json",
                },
                body: JSON.stringify({
                    name: formData.name,
                    email: formData.email,
                    message: formData.message,
                }),
                signal: controller.signal,
            }),
            abortPromise,
        ]);

        if (!response.ok) {
            let detail = `HTTP ${response.status}`;
            try {
                const data = await response.json();
                detail = data?.detail || data?.message || detail;
            } catch {
                detail = `HTTP ${response.status}`;
            }
            throw new Error(detail);
        }

        return response.json().catch(() => ({}));
    } catch (error) {
        if (controller.signal.aborted) throw abortError;
        throw error;
    } finally {
        clearTimeout(timer);
        removeAbortListener();
    }
}
