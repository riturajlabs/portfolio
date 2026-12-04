// @vitest-environment node
/**
 * `scripts/compare-content.mjs` — snapshot ↔ API parity.
 *
 * `TESTING.md` §5.2 requires all three behaviours to be observable without a
 * live backend: exit 0 when the API serves the snapshot, exit 1 when any
 * field differs (either direction), exit 2 when the API cannot be reached or
 * does not return the contract payload. The API here is a stub HTTP server
 * serving a canned payload, so the script's contract is tested in isolation
 * from PostgreSQL; the real end-to-end pass is `npm run seed:verify` and
 * `backend/tests/test_seed.py`.
 */

import { execFile } from "node:child_process";
import { createServer } from "node:http";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const execFileAsync = promisify(execFile);
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = path.join(REPO_ROOT, "scripts", "compare-content.mjs");
const RUN_TIMEOUT = 20_000;

const SNAPSHOT = {
  profile: {
    name: "Ritu Raj",
    resume: "/Ritu_Raj_Full_Stack_Developer_Resume.pdf",
    roles: ["Developer"],
    stats: [{ label: "Projects", value: "5+" }],
    social: { github: "https://github.com/x", linkedin: "https://linkedin.com/in/x", email: "x@example.com" },
  },
  about: { paragraphs: ["one", "two"], cards: [{ icon_key: "FaCode", title: "Code", description: "d" }] },
  projects: [
    {
      slug: "sample",
      title: "Sample",
      description: "A sample project",
      image: "/images/projects/sample.webp",
      techStack: ["React"],
      status: "published",
      display_order: 0,
      live: "https://example.com",
      github: "https://github.com/x/sample",
      seoTitle: "Sample | Ritu Raj",
      seoDescription: "A sample project page",
    },
  ],
  skills: [{ name: "React", icon_key: "FaReact", display_order: 0, category: { name: "Frontend", icon_key: "FaReact", display_order: 0 } }],
  certifications: [{ title: "Cert", issuer: "Issuer", icon: "x", credential_url: "https://example.com/c" }],
  seo: { robots: { index: true, follow: true }, locale: "en_US" },
  _migration: { counts: { projects: 1 }, omitted: ["certifications[].description"] },
};

const META = { generated_at: "2026-01-01T00:00:00Z", version: 1 };

/** What the real API serves: the six entities plus `meta`, never `_migration`. */
const apiPayload = (overrides = {}) => {
  const { _migration, ...entities } = SNAPSHOT;
  return { ...entities, ...overrides, meta: META };
};

let workDir;
let snapshotPath;

const startServer = (payload) =>
  new Promise((resolve) => {
    const server = createServer((request, response) => {
      if (request.url === "/api/content") {
        response.setHeader("content-type", "application/json");
        response.end(JSON.stringify(payload));
        return;
      }
      response.statusCode = 404;
      response.end("not found");
    });
    server.listen(0, "127.0.0.1", () => {
      resolve({
        url: `http://127.0.0.1:${server.address().port}`,
        close: () => new Promise((done) => server.close(done)),
      });
    });
  });

const runCompare = async (contentApiUrl, snapshot = snapshotPath, exact = true) =>
  execFileAsync(process.execPath, [SCRIPT, snapshot], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      CONTENT_API_URL: exact
        ? `${contentApiUrl.replace(/\/+$/, "")}/api/content`
        : contentApiUrl,
    },
  })
    .then(({ stdout, stderr }) => ({ code: 0, stdout, stderr }))
    .catch((error) => ({ code: error.code ?? 1, stdout: error.stdout ?? "", stderr: error.stderr ?? "" }));

beforeAll(() => {
  workDir = mkdtempSync(path.join(tmpdir(), "compare-content-"));
  snapshotPath = path.join(workDir, "snapshot.json");
  writeFileSync(snapshotPath, `${JSON.stringify(SNAPSHOT, null, 2)}\n`);
});

afterAll(() => {
  rmSync(workDir, { recursive: true, force: true });
});

describe("compare-content.mjs", () => {
  it("exits 0 when the API serves the snapshot (plus per-request meta)", async () => {
    const api = await startServer(apiPayload());
    try {
      const result = await runCompare(api.url);
      expect(result.code).toBe(0);
      expect(result.stdout).toContain("6 entities match");
    } finally {
      await api.close();
    }
  }, RUN_TIMEOUT);

  it("exits 1 and names the field when a single value differs", async () => {
    const tampered = apiPayload({
      projects: [{ ...SNAPSHOT.projects[0], title: "TAMPERED" }],
    });
    const api = await startServer(tampered);
    try {
      const result = await runCompare(api.url);
      expect(result.code).toBe(1);
      expect(result.stdout).toContain("projects[0].title");
      expect(result.stdout).toContain("TAMPERED");
      expect(result.stderr).toContain("FAILED");
    } finally {
      await api.close();
    }
  }, RUN_TIMEOUT);

  it("keeps URL representation differences strict", async () => {
    const api = await startServer(
      apiPayload({
        projects: [
          { ...SNAPSHOT.projects[0], live: "https://example.com/" },
        ],
      })
    );
    try {
      const result = await runCompare(api.url);
      expect(result.code).toBe(1);
      expect(result.stdout).toContain("projects[0].live");
      expect(result.stdout).toContain("https://example.com");
      expect(result.stdout).toContain("https://example.com/");
    } finally {
      await api.close();
    }
  }, RUN_TIMEOUT);

  it("ignores only the explicit CMS-owned null case-study placeholder", async () => {
    const snapshot = structuredClone(SNAPSHOT);
    snapshot._migration.ownership = { "projects[].caseStudy": "cms" };
    snapshot.projects[0].caseStudy = null;
    const snapshotWithOwnership = path.join(workDir, "snapshot-with-ownership.json");
    writeFileSync(snapshotWithOwnership, `${JSON.stringify(snapshot, null, 2)}\n`);

    const api = await startServer(
      apiPayload({
        projects: [
          {
            ...SNAPSHOT.projects[0],
            caseStudy: { schemaVersion: 1, role: "CMS-owned" },
          },
        ],
      })
    );
    try {
      const result = await runCompare(api.url, snapshotWithOwnership);
      expect(result.code).toBe(0);
    } finally {
      await api.close();
    }
  }, RUN_TIMEOUT);

  it("keeps snapshot-owned project fields strict when caseStudy is CMS-owned", async () => {
    const snapshot = structuredClone(SNAPSHOT);
    snapshot._migration.ownership = { "projects[].caseStudy": "cms" };
    snapshot.projects[0].caseStudy = null;
    const snapshotWithOwnership = path.join(workDir, "snapshot-with-owned-field.json");
    writeFileSync(snapshotWithOwnership, `${JSON.stringify(snapshot, null, 2)}\n`);

    const api = await startServer(
      apiPayload({
        projects: [
          {
            ...SNAPSHOT.projects[0],
            title: "Changed snapshot-owned title",
            caseStudy: { schemaVersion: 1, role: "CMS-owned" },
          },
        ],
      })
    );
    try {
      const result = await runCompare(api.url, snapshotWithOwnership);
      expect(result.code).toBe(1);
      expect(result.stdout).toContain("projects[0].title");
      expect(result.stdout).not.toContain("projects[0].caseStudy");
    } finally {
      await api.close();
    }
  }, RUN_TIMEOUT);

  it("does not suppress case-study differences without the ownership marker", async () => {
    const snapshot = structuredClone(SNAPSHOT);
    snapshot.projects[0].caseStudy = null;
    const snapshotWithoutOwnership = path.join(workDir, "snapshot-without-ownership.json");
    writeFileSync(snapshotWithoutOwnership, `${JSON.stringify(snapshot, null, 2)}\n`);

    const api = await startServer(
      apiPayload({
        projects: [
          {
            ...SNAPSHOT.projects[0],
            caseStudy: { schemaVersion: 1, role: "CMS-owned" },
          },
        ],
      })
    );
    try {
      const result = await runCompare(api.url, snapshotWithoutOwnership);
      expect(result.code).toBe(1);
      expect(result.stdout).toContain("projects[0].caseStudy");
    } finally {
      await api.close();
    }
  }, RUN_TIMEOUT);

  it("still reports a missing API caseStudy field despite ownership metadata", async () => {
    const snapshot = structuredClone(SNAPSHOT);
    snapshot._migration.ownership = { "projects[].caseStudy": "cms" };
    snapshot.projects[0].caseStudy = null;
    const snapshotWithOwnership = path.join(workDir, "snapshot-with-missing-api-field.json");
    writeFileSync(snapshotWithOwnership, `${JSON.stringify(snapshot, null, 2)}\n`);

    const api = await startServer(apiPayload());
    try {
      const result = await runCompare(api.url, snapshotWithOwnership);
      expect(result.code).toBe(1);
      expect(result.stdout).toContain("projects[0].caseStudy");
      expect(result.stdout).toContain("(absent)");
    } finally {
      await api.close();
    }
  }, RUN_TIMEOUT);

  it("does not suppress an absent or non-null snapshot caseStudy", async () => {
    const snapshot = structuredClone(SNAPSHOT);
    snapshot._migration.ownership = { "projects[].caseStudy": "cms" };
    delete snapshot.projects[0].caseStudy;
    const snapshotWithoutCaseStudy = path.join(workDir, "snapshot-with-absent-case-study.json");
    writeFileSync(snapshotWithoutCaseStudy, `${JSON.stringify(snapshot, null, 2)}\n`);

    const api = await startServer(
      apiPayload({
        projects: [
          {
            ...SNAPSHOT.projects[0],
            caseStudy: { schemaVersion: 1, role: "CMS-owned" },
          },
        ],
      })
    );
    try {
      const absentResult = await runCompare(api.url, snapshotWithoutCaseStudy);
      expect(absentResult.code).toBe(1);
      expect(absentResult.stdout).toContain("projects[0].caseStudy");

      snapshot.projects[0].caseStudy = { schemaVersion: 1, role: "Snapshot-owned" };
      const snapshotWithCaseStudy = path.join(workDir, "snapshot-with-non-null-case-study.json");
      writeFileSync(snapshotWithCaseStudy, `${JSON.stringify(snapshot, null, 2)}\n`);
      const nonNullResult = await runCompare(api.url, snapshotWithCaseStudy);
      expect(nonNullResult.code).toBe(1);
      expect(nonNullResult.stdout).toContain("projects[0].caseStudy.role");
    } finally {
      await api.close();
    }
  }, RUN_TIMEOUT);

  it("exits 1 when the snapshot has content the API lacks (either direction)", async () => {
    const api = await startServer(apiPayload());
    try {
      const withExtraPath = path.join(workDir, "snapshot-with-blog-posts.json");
      writeFileSync(
        withExtraPath,
        `${JSON.stringify({ ...SNAPSHOT, blog_posts: [] }, null, 2)}\n`
      );
      const result = await runCompare(api.url, withExtraPath);
      expect(result.code).toBe(1);
      expect(result.stdout).toContain("blog_posts");
    } finally {
      await api.close();
    }
  }, RUN_TIMEOUT);

  it("exits 2 when the API omits an entity of the contract", async () => {
    const served = apiPayload();
    delete served.seo;
    const api = await startServer(served);
    try {
      const result = await runCompare(api.url);
      expect(result.code).toBe(2);
      expect(result.stderr).toContain('missing "seo"');
    } finally {
      await api.close();
    }
  }, RUN_TIMEOUT);

  it("exits 2 when nothing is listening", async () => {
    const api = await startServer(apiPayload());
    const url = api.url;
    await api.close();
    const result = await runCompare(url);
    expect(result.code).toBe(2);
    expect(result.stderr).toContain("cannot reach");
  }, RUN_TIMEOUT);

  it("exits 1 when the snapshot file does not exist", async () => {
    const api = await startServer(apiPayload());
    try {
      const result = await runCompare(api.url, path.join(workDir, "does-not-exist.json"));
      expect(result.code).toBe(1);
      expect(result.stderr).toContain("run `npm run seed:extract`");
    } finally {
      await api.close();
    }
  }, RUN_TIMEOUT);

  it("exits 1 for a bare CONTENT_API_URL origin", async () => {
    const result = await runCompare("http://127.0.0.1:1", snapshotPath, false);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("must target /api/content exactly");
  }, RUN_TIMEOUT);
});
