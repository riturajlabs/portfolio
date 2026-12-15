import os
from urllib.parse import urlsplit

from dotenv import load_dotenv

load_dotenv()

CONTENT_API_PATH = "/api/content"


def validate_content_api_url(value: str) -> str:
    raw = str(value)
    safe_error = (
        "CONTENT_API_URL must be an absolute http(s) URL targeting "
        f"{CONTENT_API_PATH} exactly, with no credentials, query, or fragment."
    )
    try:
        parts = urlsplit(raw)
        _ = parts.port
    except ValueError:
        raise ValueError(safe_error) from None

    valid = (
        bool(raw)
        and raw == raw.strip()
        and not any(character.isspace() for character in raw)
        and parts.scheme in ("http", "https")
        and bool(parts.hostname)
        and not parts.username
        and not parts.password
        and not parts.query
        and not parts.fragment
        and parts.path == CONTENT_API_PATH
    )
    if not valid:
        raise ValueError(safe_error)
    return raw


class Settings:
    # --- Auth ---
    # Shared secret between frontend and backend. Must be set in production.
    AI_SERVICE_KEY: str = os.getenv("AI_SERVICE_KEY", "")

    # --- Trusted client IP (rate-limit bucketing) ---
    # Header the Vercel edge (`middleware.js`) stamps with the signed real
    # client IP. Empty (default) disables header trust entirely, so local dev
    # and tests key on the socket peer. Only `x-vercel-client-ip` is accepted;
    # see core/client_ip.py.
    TRUSTED_CLIENT_IP_HEADER: str = os.getenv("TRUSTED_CLIENT_IP_HEADER", "")
    # Secret used to verify the edge signature. Defaults to AI_SERVICE_KEY so no
    # extra secret is required; set it separately to rotate independently, but
    # it must then carry the same value as BACKEND_API_KEY on the Vercel project.
    CLIENT_IP_SIGNING_SECRET: str = os.getenv(
        "CLIENT_IP_SIGNING_SECRET", AI_SERVICE_KEY
    )

    # --- AI API Keys ---
    GROQ_API_KEY: str = os.getenv("GROQ_API_KEY", "")
    GROQ_MODEL: str = os.getenv("GROQ_MODEL", "llama-3.3-70b-versatile")

    # 🚀 Gemini API Key Variable
    GEMINI_API_KEY: str = os.getenv("GEMINI_API_KEY", "")

    # --- Database & Knowledge Settings ---
    CHROMA_DB_PATH: str = os.getenv("CHROMA_DB_PATH", "./chroma_db")
    # Default path is relative to the ai_service/ directory at runtime.
    # knowledge_loader.py additionally searches ./knowledge_base.json and
    # ../server/knowledge_base.json as fallbacks to remain backward-compatible
    # with legacy layouts.
    KNOWLEDGE_FILE: str = os.getenv("KNOWLEDGE_FILE", "./knowledge_base.json")
    COLLECTION_NAME: str = os.getenv("COLLECTION_NAME", "portfolio_knowledge")

    # --- Content API (Phase 9): canonical knowledge source ---
    # Where GET /api/content lives. Production MUST set this to the deployed
    # backend URL (https://portfolio-api-j7xc.onrender.com/api/content); the local
    # default points at the dev backend so `uvicorn` keeps working out of the
    # box. The backend contract is mirrored + validated in
    # services/content_api.py; fetch failures fail closed (no silent fallback).
    CONTENT_API_URL: str = validate_content_api_url(
        os.getenv("CONTENT_API_URL", "http://127.0.0.1:8001/api/content")
    )
    # Hard cap on the GET, so a stalled backend can't hang startup ingestion.
    CONTENT_API_TIMEOUT: float = float(os.getenv("CONTENT_API_TIMEOUT", "10"))
    # Which knowledge source feeds the Chroma collection:
    #   "api"  (default) → GET /api/content, validated against the contract.
    #   "file"            → legacy knowledge_base.json (rollback path).
    KNOWLEDGE_SOURCE: str = os.getenv("KNOWLEDGE_SOURCE", "api")

    # --- Retrieval tuning ---
    # top_k=5 + score_threshold=0.7 outperforms (3, 0.65) on multi-part
    # questions (better recall) without losing precision: a slightly
    # stricter threshold keeps low-signal chunks out of the prompt, so
    # the model has fewer chances to hallucinate. See the retrieval bench
    # in perf-notes.md for the eval queries that justify these values.
    # Override at runtime via CHAT_TOP_K / CHAT_SCORE_THRESHOLD env vars.
    CHAT_TOP_K: int = int(os.getenv("CHAT_TOP_K", "5"))
    CHAT_SCORE_THRESHOLD: float = float(
        os.getenv("CHAT_SCORE_THRESHOLD", "0.7")
    )

    # --- Caching ---
    # LLM response TTL cache. TTL 60-300s is the sweet spot for portfolio
    # traffic — long enough to absorb refresh-spam and multi-tab spikes,
    # short enough to recover from prompt drift automatically.
    LLM_CACHE_ENABLED: bool = os.getenv("LLM_CACHE_ENABLED", "1") not in (
        "0",
        "false",
        "no",
    )
    LLM_CACHE_TTL_SECONDS: float = float(os.getenv("LLM_CACHE_TTL_SECONDS", "120"))
    LLM_CACHE_MAX_ENTRIES: int = int(os.getenv("LLM_CACHE_MAX_ENTRIES", "256"))

    # Embedding cache (SQLite-backed).
    EMBEDDING_CACHE_DISABLED: bool = os.getenv(
        "EMBEDDING_CACHE_DISABLED", "0"
    ) in ("1", "true", "yes")
    EMBEDDING_CACHE_MAX_ROWS: int = int(os.getenv("EMBEDDING_CACHE_MAX_ROWS", "1000"))
    EMBEDDING_CACHE_PATH: str = os.getenv(
        "EMBEDDING_CACHE_PATH", "./embedding_cache.sqlite"
    )

    # --- Provider routing ---
    # Queries whose total length (message + last-N-turn history) is below
    # this threshold go to Groq first; longer queries go to Gemini first.
    # Render's measurements: Groq TTFB ~150ms vs Gemini ~600ms cold-start,
    # so short questions get Groq and we save ~450ms per request. Long
    # multi-part questions still prefer Gemini for reasoning quality.
    SHORT_QUERY_TOKEN_THRESHOLD: int = int(
        os.getenv("SHORT_QUERY_TOKEN_THRESHOLD", "100")
    )
    # Hard override: pin the primary provider regardless of length.
    # "auto" | "groq" | "gemini". Use "gemini" to roll back cleanly.
    PRIMARY_PROVIDER: str = os.getenv("PRIMARY_PROVIDER", "auto")

    # --- Admin (cache management) ---
    # Token required by the `/admin/cache/*` endpoints. If empty, admin
    # routes are disabled (404). Distinct from AI_SERVICE_KEY so a
    # leaked chat key never grants cache-purge rights.
    ADMIN_TOKEN: str = os.getenv("ADMIN_TOKEN", "")


settings = Settings()