import { resolveBackendUrlState } from "./backendUrl.js";
import { RUNTIME_VERCEL_ENV } from "./vercelEnvironment.js";

// Keep `VITE_BACKEND_URL` scoped strictly to the AI chat service so local dev
// (`VITE_BACKEND_URL=http://localhost:8000`) continues routing `/api/contact`
// and `/api/github` through Vite's same-origin `:8001` backend proxy unless
// `VITE_API_URL` is explicitly configured.
export const BACKEND_URL_STATE = resolveBackendUrlState({
    apiUrl: import.meta.env.VITE_API_URL,
    vercelEnv: RUNTIME_VERCEL_ENV,
});

export const BACKEND_BASE_URL = BACKEND_URL_STATE.baseUrl;
export const BACKEND_BASE_URL_ERROR = BACKEND_URL_STATE.error;

export const CHAT_BACKEND_URL_STATE = resolveBackendUrlState({
    backendUrl: import.meta.env.VITE_BACKEND_URL,
    vercelEnv: RUNTIME_VERCEL_ENV,
});

export const CHAT_BACKEND_BASE_URL = CHAT_BACKEND_URL_STATE.baseUrl;
export const CHAT_BACKEND_BASE_URL_ERROR = CHAT_BACKEND_URL_STATE.error;
