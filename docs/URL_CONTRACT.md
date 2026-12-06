# Unified URL Contract Specification

**Status:** Shared URL validation and canonicalization are applied at extraction, seed/admin writes, backend public serialization, frontend content validation and AI content reads. Bare `#` is rejected as an `ExternalUrl` and serialized by admin boundaries to the backend-compatible empty value. Valid public URLs use the canonical serializer (including a trailing `/` for bare hosts); invalid required values fail closed and invalid optional certification URLs are omitted. The project image database CHECK now matches the application slug grammar through migration `0006_project_image_slug`; this migration has not been run here. Static SEO origins are validated by both runtime project-page construction and build-time generators. The committed generated API snapshot remains unchanged and still needs an authorized content build to refresh historic bare-host URLs.

**Authoritative vectors:** `tests/url-contract/vectors.mjs`  
**Shared JSON fixture:** `tests/url-contract/vectors.json`  
**Backend implementation:** `backend/app/schemas/url_contract.py`  
**AI implementation:** `ai_service/services/url_contract.py`  
**Specification tests:** `tests/url-contract.test.mjs`, `backend/tests/test_url_contract.py`, `backend/tests/test_public_content_urls.py` and `ai_service/tests/test_content_url_contract.py`

## 1. Contract summary

| Contract | Scope | Canonical form |
|---|---|---|
| `ExternalUrl` | Absolute HTTP(S) URLs in CMS fields, metadata and external links | Shared canonical HTTP(S) serialization defined below |
| `ImageUrl` | In-repo project images and remote object-storage images | Local path unchanged; remote URL as `ExternalUrl` |
| `ProjectSlug` | Permanent project URL segment and filesystem path key | Lowercase letters, digits and single hyphens; max 80 |
| `ResumeUrl` | Resume file links | Approved single-leading-slash internal path or `ExternalUrl` |
| `GenericHref` | JSX `href` values that are not specifically email links | Fragment, safe root-relative path, or `ExternalUrl` |
| `EmailAddress` | Stored/displayed bare email addresses | Bare `local@domain.tld`, case preserved |
| `EmailHref` | Email-specific UI only | `mailto:` address; never accepted by `ExternalUrl` |

These contracts are deliberately distinct. A value being valid in one contract does not make it valid in another: `#projects` is a `GenericHref`, not an `ExternalUrl`; `mailto:someone@example.com` is an `EmailHref`, not a `GenericHref` or an `ExternalUrl`; `a@example.com?subject=x`, `a@example.com#frag` and `a/b@example.com` are rejected as bare `EmailAddress` values.

## 2. ExternalUrl

### Rules

- Accept only absolute `http://` or `https://` URLs.
- Lowercase the scheme and hostname.
- Convert Unicode/IDN hostnames using UTS #46 non-transitional processing with STD3 rules.
- Compress IPv6 literals; accept IPv4 only in canonical dotted-decimal form.
- Remove the scheme's default port; serialize other numeric ports without leading zeroes.
- Add `/` when the path is empty.
- Resolve literal and percent-encoded dot segments before serialization.
- UTF-8 percent-encode unescaped Unicode in path, query and fragment while preserving valid existing `%HH` escapes verbatim.
- Reject malformed percent escapes, including in the hostname.
- Allow ports, IPv4 addresses, IPv6 addresses and `localhost`.
- Reject username/password credentials, including username-only authorities.
- Reject raw backslashes and encoded backslashes (`%5c`, `%5C`).
- Reject whitespace, control characters, quotes and angle brackets.
- Reject protocol-relative URLs such as `//example.com/x`.
- Reject malformed URLs such as `https://` and strings without a scheme.
- Reject bare `#`.
- Preserve valid paths, query strings and fragments.

### Normalization

| Input | Normalized result |
|---|---|
| `HTTPS://example.com/a?b=1#c` | `https://example.com/a?b=1#c` |
| `https://example.com` | `https://example.com/` |
| `HTTPS://EXAMPLE.COM` | `https://example.com/` |
| `""` | `null` from the normalizer; optional CMS fields preserve the existing empty shape |
| `null` / `undefined` | `null` from the normalizer; optional CMS fields preserve the existing shape |
| `#` | `null` from the normalizer; admin `ExternalUrl` writes serialize it to the backend empty value, never `#` |
| `#section` | Rejected; fragment-only values belong to `GenericHref` |

The canonical policy is a deliberately bounded, cross-language subset of WHATWG URL serialization. It does not depend on whichever parser happens to be installed in each layer: the JavaScript helper and both Python implementations are tested against the same vectors. For example, `HTTPS://EXAMPLE.COM:443/a` becomes `https://example.com/a`, `/a/../b` becomes `/b`, `bücher.example` becomes `xn--bcher-kva.example`, and Unicode components are emitted as UTF-8 percent escapes. Existing valid escapes such as `%2f` are preserved as written; malformed escapes are rejected rather than repaired.

Shared helpers expose canonical serializers only; the admin form buffer keeps raw/invalid text until submit, then each save path sends canonical values. Empty values are not `ExternalUrl` values: the normalizer returns `null`, optional CMS fields send their backend-compatible empty representation (`null` or `""`), and bare `#` is never sent to the admin API. Valid destinations are preserved, but representation changes such as IDN punycode, default-port removal and dot-segment resolution can change stored/API bytes and ETags. The strict snapshot comparator does not normalize either side and will continue to report representation-only differences.

Extraction, seed normalization and public API/AI validation use the same canonical representation. The historic values `https://stayora-cuh3.onrender.com` and `https://ritu-scientific-calculator.netlify.app` therefore serialize with a trailing `/`; neither destination changes. Public serialization can change ETag bytes for valid legacy rows whose stored representation was noncanonical. The strict snapshot comparator is unchanged.

Static SEO origins are a narrower contract than `ExternalUrl`: only an HTTPS origin (optionally followed by `/`) is accepted, with no credentials, path, query or fragment. Valid `localhost`, IPv4-with-port and production HTTPS origins remain supported. The same `assertStaticSeoUrl()` is used by runtime project-page URL construction and the build-time project/discovery generators; malformed raw forms are rejected before URL-parser normalization can disguise them.

### Vectors

The complete accepted/rejected list is in `contracts.ExternalUrl` in `tests/url-contract/vectors.mjs`. It covers baseline HTTPS, localhost, IPv4, IPv6, ports, host casing, default ports, dot segments, IDNs, Unicode components, percent encoding, empty/null/undefined, bare `#`, fragment-only values, protocol-relative URLs, malformed hosts and escapes, unsafe schemes, credentials, raw/encoded backslashes, whitespace, control characters, quotes and angle brackets. The JavaScript, backend Python and AI-service Python vector tests assert each accepted vector's exact canonical output and reject every rejected vector.

## 3. ImageUrl

### Rules

- Accept local paths matching `/images/projects/<slug>.webp`, where `<slug>` satisfies `ProjectSlug`.
- The database CHECK enforces the same lowercase alphanumeric/single-hyphen slug grammar and 80-character maximum for local paths.
- Accept remote values that satisfy `ExternalUrl`.
- Reject protocol-relative URLs and malformed local paths.
- Reject path traversal, wrong extensions, relative paths and slug segments such as `--`.

### Normalization

| Input | Normalized result |
|---|---|
| `/images/projects/webchat-ai.webp` | Unchanged |
| `/images/projects/a-b-c.webp` | Unchanged |
| `HTTPS://cdn.example.com/x.webp` | `https://cdn.example.com/x.webp` |
| `""` / `#` | Invalid; images are required |

Migration `0006_project_image_slug` replaces the looser database CHECK without rewriting rows. Upgrade fails closed if existing local image paths violate the application contract; downgrade restores the prior `0003` path rule. No migration was executed as part of this work.

## 4. ProjectSlug

### Rules

- Match exactly `^[a-z0-9]+(?:-[a-z0-9]+)*$`.
- Maximum length is 80 characters.
- Validate before any filesystem path construction, generated metadata URL or SEO discovery output is derived from the slug.

### Normalization

There is no silent slug normalization in this contract. Explicit empty and malformed slugs are invalid. Server-side slug generation on create is a separate workflow and is not a normalization rule for this contract.

## 5. ResumeUrl

### Rules

- Accept any valid `ExternalUrl`.
- Accept approved single-leading-slash internal paths, including `/api/resume` and `/Ritu_Raj_Full_Stack_Developer_Resume.pdf`.
- Reject `//` prefixes.
- Reject raw or encoded backslashes.
- Reject whitespace and control characters.
- Do not permit `mailto:` or any other non-HTTP(S) scheme.

### Normalization

| Input | Normalized result |
|---|---|
| `/api/resume` | Unchanged |
| `HTTP://localhost:8001/api/resume` | `http://localhost:8001/api/resume` |
| `""` / `#` | Invalid; resume is required |

## 6. GenericHref

### Rules

- Preserve `#fragment` navigation.
- Preserve safe root-relative paths that start with exactly one `/`.
- Preserve valid absolute HTTP(S) URLs using `ExternalUrl`.
- Reject bare `#`.
- Reject unsafe schemes, protocol-relative URLs, credentials, raw/encoded backslashes, whitespace, control characters, quotes and angle brackets.
- Do not permit `mailto:` here; use `EmailHref` in email-specific UI.

### Normalization

| Input | Normalized result |
|---|---|
| `#projects` | Unchanged |
| `/projects/webchat-ai/` | Unchanged |
| `HTTPS://example.com/a?b=1#c` | `https://example.com/a?b=1#c` |
| `""` / `#` | Invalid |

## 7. EmailAddress

### Rules

- Accept a bare `local@domain.tld` address; do not require or permit a `mailto:` prefix.
- Permit a plus tag, dotted local part, percent-encoded local characters and case in either label.
- Reject empty values, `null`, `undefined`, whitespace, control characters, quotes, angle brackets and backslashes.
- Reject query strings, fragments and path separators: `a@example.com?subject=x`, `a@example.com#frag` and `a/b@example.com` are invalid.
- Reject malformed percent escapes and percent-encoded control characters (`%00`-`%1F`, `%7F`-`%9F`).
- Validate every stored/displayed bare email at build and runtime boundaries; invalid values never become clickable `mailto:` links.

### Normalization

`riturajlabs@outlook.com`, `user+tag@example.com` and `USER@EXAMPLE.COM` remain unchanged. `mailto:someone@example.com` is invalid here.

## 8. EmailHref

### Rules

- Accept `mailto:` only in email-specific UI contexts.
- Require a syntactically plausible address after the scheme, validated by the `EmailAddress` rules.
- Keep `mailto:` out of `ExternalUrl`, `ResumeUrl` and `GenericHref`.
- Reject empty values, bare `#`, unsafe schemes, whitespace, control characters, quotes, angle brackets and backslashes.
- Reject fragments and additional query delimiters inside the query; one `?` followed by query text is allowed.
- Reject malformed percent escapes and percent-encoded control characters (`%00`-`%1F`, `%7F`-`%9F`); encoded spaces in subject queries remain valid.
- Validate every email-specific rendered href and JSON-LD email with `normalizeEmailHref()`; invalid values render no email anchor or copy action and omit only `Person.email`.

### Normalization

`mailto:riturajlabs@outlook.com` and `mailto:user+tag@example.com?subject=Hello%20World` remain unchanged. Empty strings and bare `#` are invalid.

## 9. Shared test vectors

`tests/url-contract/vectors.mjs` exports:

- `CONTRACT_NAMES`
- `NORMALIZATION`
- `MAX_LENGTH_SLUG` and `TOO_LONG_SLUG`
- `contracts`, keyed by the seven contract names, each with `accepted` and `rejected` vector arrays
- `CURRENT_INCONSISTENCIES`, the recorded pre-existing implementation drift

Each accepted vector has `value`, `normalized` and `reason`. Each rejected vector has `value` and `reason`; `undefined` values are encoded in JSON fixtures as `{"$undefined": true}` so they remain distinct from `null`. The specification tests apply the production predicates and normalizers imported from `src/lib/urlContract.js` to these vectors; no test-only duplicates remain. `scripts/export-url-vectors.mjs` writes the same data to `tests/url-contract/vectors.json`, and the specification test asserts that fixture stays synchronized. `backend/tests/test_url_contract.py` and `ai_service/tests/test_content_url_contract.py` consume that JSON fixture through their respective Python implementations. Python uses the directly declared `idna` dependency for the same UTS #46 non-transitional/STD3 host processing. The comparator separately compares literal snapshot/API representations; its URL representation regression test ensures canonicalization is not silently applied during comparison. `CURRENT_INCONSISTENCIES` records only genuinely deferred drift.

## 10. Deferred representation refresh

The implementation contracts are aligned. One generated artifact remains stale and is deliberately not rewritten without the authorized API-backed content build:

| Layer / field | Current behavior | Exact refs | Target contract |
|---|---|---|---|
| Committed generated snapshot | Two historical bare-host `live` URLs remain in the committed API snapshot. Extraction and API contracts now emit canonical values; refresh only through an authorized content build. | `src/generated/content.js:183`, `:244` | `ExternalUrl` canonical form |

Backend admin and seed write paths validate and canonicalize before persistence. Public backend and AI schemas canonicalize valid external URLs, image URLs and resume URLs before serializing/consuming content; invalid required values fail closed, and invalid optional certification URLs are omitted by public assembly. Public case-study URLs are validated on read as well. A valid legacy URL with a noncanonical scheme/host or bare host may therefore change the public payload and ETag representation, without changing its destination. Stored email addresses stay bare while `mailto:` remains valid only at email-specific boundaries.

## 11. Verification scope

Focused tests cover:

- All seven contract vector sets against the JavaScript, backend Python and AI-service Python production helpers, including explicit `EmailAddress` query/fragment/slash rejection.
- The generated JSON fixture staying synchronized with the authoritative JavaScript vectors.
- Bare-host and uppercase canonicalization through `ExternalUrl`, `ImageUrl`, `ResumeUrl` and `GenericHref`.
- Exact historic live URLs through extraction, backend public schemas and the AI content schema.
- Slug length boundaries at 80 and 81 characters.
- Runtime and build-time static SEO origin acceptance/rejection, including local HTTPS origins and malformed URL spellings.
- Empty, `null`, `undefined` and bare `#` behavior at normalizer and admin-save boundaries, including backend empty serialization.
- Admin save payloads carrying canonical values, and invalid URLs blocking save/API calls.
- Backend project, profile, case-study, certification and seed-validation boundaries without a database connection.
- Completeness and accuracy of the deferred inconsistency record.
- Current committed generated content remaining valid under the specification.

Run the hermetic backend subset with `python3 -m pytest --noconftest -q tests/test_url_contract.py tests/test_public_content_urls.py`; normal pytest collection loads `backend/tests/conftest.py`, which requires a database. Run the AI subset with `python3 -m pytest -q tests/test_content_url_contract.py tests/test_content_api_url.py` from `ai_service/`.
