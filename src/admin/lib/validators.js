// Client-side mirrors of the backend validators in
// `backend/app/schemas/admin_content.py`. The UI must mirror them for immediate
// feedback — never as the only gate (docs/SECURITY.md §6). Inline these in the
// admin forms so a save is never attempted with a rule the server would reject.

import {
  PROJECT_SLUG_MAX_LENGTH,
  isExternalUrl,
  isProjectSlug,
  normalizeExternalUrl,
  normalizeImageUrl,
} from "../../lib/urlContract.js";

export const SLUG_MAX_LENGTH = PROJECT_SLUG_MAX_LENGTH;

function trimmedValue(value) {
  return typeof value === "string" ? value.trim() : value;
}


export function normalizeFieldPath(path) {
  if (typeof path !== "string") return "";
  return path
    .trim()
    .replace(/\[([^\]]+)\]/g, ".$1")
    .replace(/\.{2,}/g, ".")
    .replace(/^\.+/, "")
    .replace(/\.+$/, "");
}

export function isRemoteImage(value) {
  return isExternalUrl(trimmedValue(value));
}

export function validateSlug(value) {
  if (!value) return "Slug is required.";
  if (value.length > SLUG_MAX_LENGTH) return `Slug must be ${SLUG_MAX_LENGTH} characters or fewer.`;
  if (!isProjectSlug(value)) {
    return "Only lowercase letters, digits and single hyphens between words are allowed.";
  }
  return null;
}

export function validateImagePath(value) {
  if (!value) return "Image is required.";
  if (normalizeImageUrl(trimmedValue(value)) !== null) return null;
  return "Upload an image, or use a path like /images/projects/your-project.webp";
}

export function validateImageDimensions(number) {
  const value = Number(number);
  if (!Number.isFinite(value) || value <= 0 || !Number.isInteger(value)) {
    return "Must be a positive whole number.";
  }
  return null;
}

export function validateUrl(value) {
  const trimmed = trimmedValue(value);
  if (trimmed === null || trimmed === undefined || trimmed === "") return null;
  if (trimmed === "#") {
    return "Bare # is not a URL. Leave this field empty for no link.";
  }
  return normalizeExternalUrl(trimmed) !== null ? null : "Must be a full http(s) URL.";
}

export function normalizeUrlValue(value) {
  const trimmed = trimmedValue(value);
  if (trimmed === null || trimmed === undefined) return trimmed;
  if (trimmed === "#") return "";
  return normalizeExternalUrl(trimmed) ?? trimmed;
}

export function normalizeImageValue(value) {
  const trimmed = trimmedValue(value);
  return normalizeImageUrl(trimmed) ?? trimmed;
}

export function normalizeCaseStudyUrls(value) {
  if (value === null || typeof value !== "object") return value;
  const next = { ...value };

  if (value.architecture && typeof value.architecture === "object") {
    next.architecture = { ...value.architecture };
    if (value.architecture.diagram && typeof value.architecture.diagram === "object") {
      next.architecture.diagram = {
        ...value.architecture.diagram,
        src: normalizeImageValue(value.architecture.diagram.src),
      };
    }
  }

  if (Array.isArray(value.outcomes)) {
    next.outcomes = value.outcomes.map((outcome) => {
      if (!outcome || typeof outcome !== "object" || !outcome.evidence || typeof outcome.evidence !== "object") {
        return outcome;
      }
      return {
        ...outcome,
        evidence: {
          ...outcome.evidence,
          ...("url" in outcome.evidence ? { url: normalizeUrlValue(outcome.evidence.url) } : {}),
        },
      };
    });
  }

  if (Array.isArray(value.gallery)) {
    next.gallery = value.gallery.map((image) =>
      image && typeof image === "object" && "src" in image
        ? { ...image, src: normalizeImageValue(image.src) }
        : image
    );
  }

  if (Array.isArray(value.links)) {
    next.links = value.links.map((link) =>
      link && typeof link === "object" && "url" in link
        ? { ...link, url: normalizeUrlValue(link.url) }
        : link
    );
  }

  return next;
}

/**
 * Human-readable "slugify" for an unstyled preview only. The saved value is
 * always the typed one — the server owns canonicalisation.
 */
export function slugPreview(slug) {
  const cleaned = (slug || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, SLUG_MAX_LENGTH);
  return cleaned;
}

export function formatDateTime(iso) {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  return new Intl.DateTimeFormat("en-GB", {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
}

export function todayDateInputValue() {
  return new Date().toISOString().slice(0, 10);
}