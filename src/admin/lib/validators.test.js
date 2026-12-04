import { describe, expect, it } from "vitest";

import {
  formatDateTime,
  isRemoteImage,
  normalizeCaseStudyUrls,
  normalizeFieldPath,
  normalizeImageValue,
  normalizeUrlValue,
  SLUG_MAX_LENGTH,
  slugPreview,
  todayDateInputValue,
  validateImageDimensions,
  validateImagePath,
  validateSlug,
  validateUrl,
} from "./validators.js";

describe("normalizeFieldPath", () => {
  it("returns an empty path for null, non-string, and blank values", () => {
    expect(normalizeFieldPath(null)).toBe("");
    expect(normalizeFieldPath(undefined)).toBe("");
    expect(normalizeFieldPath(42)).toBe("");
    expect(normalizeFieldPath("   ")).toBe("");
  });

  it("normalizes bracket notation, repeated separators, and outer dots", () => {
    expect(normalizeFieldPath("[case_study][outcomes][0].source")).toBe(
      "case_study.outcomes.0.source",
    );
    expect(normalizeFieldPath(".case_study..role.")).toBe("case_study.role");
    expect(normalizeFieldPath(" case_study.gallery[2].alt ")).toBe(
      "case_study.gallery.2.alt",
    );
  });
});

describe("validateSlug", () => {
  it("accepts lowercase slugs with single hyphens", () => {
    expect(validateSlug("hello-world")).toBeNull();
    expect(validateSlug("a")).toBeNull();
    expect(validateSlug("a1-b2")).toBeNull();
  });

  it("rejects empty, uppercase, double-hyphens, and symbols", () => {
    expect(validateSlug("")).toBe("Slug is required.");
    expect(validateSlug("Hello")).toMatch(/lowercase/);
    expect(validateSlug("a--b")).toMatch(/hyphens/);
    expect(validateSlug("a_b")).toMatch(/lowercase/);
    expect(validateSlug("a b")).toMatch(/lowercase/);
  });

  it("caps the length at the backend limit", () => {
    expect(validateSlug("a".repeat(SLUG_MAX_LENGTH))).toBeNull();
    const tooLong = `p-${"a".repeat(SLUG_MAX_LENGTH)}`;
    expect(validateSlug(tooLong)).toBe(`Slug must be ${SLUG_MAX_LENGTH} characters or fewer.`);
  });
});

describe("validateImagePath", () => {
  it("accepts the /images/projects/*.webp shape", () => {
    expect(validateImagePath("/images/projects/hello.webp")).toBeNull();
  });

  it("accepts an absolute http(s) object-storage URL", () => {
    expect(validateImagePath("https://example.neon.tech/media/project-images/a1b2.webp")).toBeNull();
    expect(validateImagePath("http://localhost:9000/media/project-images/a1b2.png")).toBeNull();
    expect(validateImagePath("HTTPS://example.neon.tech/media/a1b2.webp")).toBeNull();
  });

  it("normalizes image URLs without guessing invalid destinations", () => {
    expect(normalizeImageValue("HTTPS://EXAMPLE.com/x.webp")).toBe("https://example.com/x.webp");
    expect(normalizeImageValue("HTTPS://EXAMPLE.com")).toBe("https://example.com/");
    expect(normalizeImageValue("/images/projects/hello.webp")).toBe(
      "/images/projects/hello.webp"
    );
    expect(normalizeImageValue("javascript:alert(1)")).toBe("javascript:alert(1)");
  });

  it("rejects empty, wrong directory, non-webp and non-http values", () => {
    expect(validateImagePath("")).toBe("Image is required.");
    expect(validateImagePath("/img/hello.webp")).toMatch(/like \/images/);
    expect(validateImagePath("/images/projects/hello.png")).toMatch(/webp/);
    // A scheme that is not http(s) can never be an <img src>.
    expect(validateImagePath("javascript:alert(1)")).toMatch(/like \/images/);
    expect(validateImagePath("data:image/png;base64,AAAA")).toMatch(/like \/images/);
    // Whitespace/quote/angle bracket would break the emitted attribute.
    expect(validateImagePath('https://x.test/a"b.webp')).toMatch(/like \/images/);
    expect(validateImagePath("https://x.test/a b.webp")).toMatch(/like \/images/);
  });
});

describe("isRemoteImage", () => {
  it("distinguishes a stored URL from an in-repo path", () => {
    expect(isRemoteImage("https://example.neon.tech/media/x.webp")).toBe(true);
    expect(isRemoteImage("HTTPS://EXAMPLE.com/x.webp")).toBe(true);
    expect(isRemoteImage("/images/projects/hello.webp")).toBe(false);
    expect(isRemoteImage("")).toBe(false);
  });
});

describe("validateImageDimensions", () => {
  it("accepts positive integers", () => {
    expect(validateImageDimensions(1200)).toBeNull();
    expect(validateImageDimensions("800")).toBeNull();
  });

  it("rejects zero, negatives, floats, and non-numbers", () => {
    expect(validateImageDimensions(0)).toMatch(/positive/);
    expect(validateImageDimensions(-5)).toMatch(/positive/);
    expect(validateImageDimensions(12.5)).toMatch(/whole/);
    expect(validateImageDimensions("n/a")).toMatch(/whole/);
  });
});

describe("validateUrl", () => {
  it("allows empty and full http(s) URLs", () => {
    expect(validateUrl("")).toBeNull();
    expect(validateUrl("https://example.com/a?b=1")).toBeNull();
    expect(validateUrl("http://localhost:8001")).toBeNull();
    expect(validateUrl("HTTPS://EXAMPLE.com/X")).toBeNull();
  });

  it("rejects bare # as an ExternalUrl while leaving GenericHref fragments to GenericHref", () => {
    expect(validateUrl("#")).toMatch(/bare #/i);
    expect(validateUrl("#projects")).toMatch(/http/);
  });

  it("rejects protocol-less, non-http and unsafe URLs", () => {
    expect(validateUrl("example.com")).toMatch(/http/);
    expect(validateUrl("javascript:alert(1)")).toMatch(/http/);
    expect(validateUrl("https://user:pass@example.com/x")).toMatch(/http/);
    expect(validateUrl("https://example.com/x y")).toMatch(/http/);
    expect(validateUrl("https://example.com/x\u0000y")).toMatch(/http/);
  });

  it("normalizes URLs without guessing invalid destinations", () => {
    expect(normalizeUrlValue("HTTPS://EXAMPLE.com/X")).toBe("https://example.com/X");
    expect(normalizeUrlValue("HTTPS://EXAMPLE.COM")).toBe("https://example.com/");
    expect(normalizeUrlValue("javascript:alert(1)")).toBe("javascript:alert(1)");
  });

  it("serializes optional empty URL shapes for the admin API", () => {
    expect(normalizeUrlValue("")).toBe("");
    expect(normalizeUrlValue("#")).toBe("");
    expect(normalizeUrlValue("  #  ")).toBe("");
    expect(normalizeUrlValue(null)).toBeNull();
    expect(normalizeUrlValue(undefined)).toBeUndefined();
  });
});

describe("normalizeCaseStudyUrls", () => {
  it("canonicalizes only URL-bearing fields and preserves the document shape", () => {
    const normalized = normalizeCaseStudyUrls({
      schemaVersion: 1,
      role: "Solo developer",
      architecture: { diagram: { src: "HTTPS://CDN.EXAMPLE.com/a.webp", alt: "Diagram" } },
      outcomes: [
        {
          status: "verified",
          source: "Dashboard export",
          evidence: { url: "HTTPS://EXAMPLE.COM/metrics", note: "Screenshot" },
        },
      ],
      gallery: [{ src: "HTTPS://CDN.EXAMPLE.com/b.webp", alt: "Gallery" }],
      links: [{ label: "Demo", url: "HTTPS://EXAMPLE.COM" }],
    });

    expect(normalized).toMatchObject({
      schemaVersion: 1,
      role: "Solo developer",
      architecture: { diagram: { src: "https://cdn.example.com/a.webp", alt: "Diagram" } },
      outcomes: [
        {
          status: "verified",
          source: "Dashboard export",
          evidence: { url: "https://example.com/metrics", note: "Screenshot" },
        },
      ],
      gallery: [{ src: "https://cdn.example.com/b.webp", alt: "Gallery" }],
      links: [{ label: "Demo", url: "https://example.com/" }],
    });
  });

  it("serializes a bare # evidence URL as empty without inventing absent fields", () => {
    const input = {
      schemaVersion: 1,
      role: "Solo developer",
      outcomes: [
        {
          kind: "qualitative",
          statement: "Launched the pilot.",
          evidence: { status: "reported", source: "Launch log", url: "#" },
        },
      ],
      links: [{ label: "Writeup", url: "#" }],
    };

    expect(normalizeCaseStudyUrls(input)).toEqual({
      schemaVersion: 1,
      role: "Solo developer",
      outcomes: [
        {
          kind: "qualitative",
          statement: "Launched the pilot.",
          evidence: { status: "reported", source: "Launch log", url: "" },
        },
      ],
      links: [{ label: "Writeup", url: "" }],
    });
  });
});

describe("slugPreview", () => {
  it("slugifies then trims to the max length", () => {
    expect(slugPreview("Hello, World!")).toBe("hello-world");
    expect(slugPreview("  a  b  ")).toBe("a-b");
    expect(slugPreview("--x--")).toBe("x");
    expect(slugPreview("a".repeat(200)).length).toBeLessThanOrEqual(SLUG_MAX_LENGTH);
  });
});

describe("formatDateTime", () => {
  it("renders a stable en-GB summary or the placeholder", () => {
    expect(formatDateTime(null)).toBe("—");
    expect(formatDateTime("not-a-date")).toBe("—");
    expect(formatDateTime("2024-05-06T08:30:00Z")).toMatch(/6 May 2024/);
  });
});

describe("todayDateInputValue", () => {
  it("returns a YYYY-MM-DD value", () => {
    expect(todayDateInputValue()).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });
});