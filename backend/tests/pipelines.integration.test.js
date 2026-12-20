import { jest } from "@jest/globals";
import AdmZip from "adm-zip";
import request from "supertest";
import app from "../src/app.js";
import { prisma } from "../src/config/prisma.js";
import { getSupabaseAdminClient } from "../src/config/supabase.js";
import { encryptToken } from "../src/utils/tokenCrypto.js";
import { signGithubPayload } from "../src/utils/webhookSignature.js";
import { ingestTestReportForRun } from "../src/services/githubWorkflowService.js";

// Live integration tests against real Supabase + Postgres. They skip visibly
// when credentials are absent (e.g. CI without secrets). Throwaway users and
// their rows are removed in afterAll.

const hasSupabase =
  Boolean(process.env.SUPABASE_URL) &&
  typeof process.env.SUPABASE_ANON_KEY === "string" &&
  !process.env.SUPABASE_ANON_KEY.includes("PLACEHOLDER");
const hasDatabase = Boolean(
  process.env.DATABASE_URL && !process.env.DATABASE_URL.includes("PLACEHOLDER")
);
const hasServiceRole =
  Boolean(process.env.SUPABASE_SERVICE_KEY) &&
  !String(process.env.SUPABASE_SERVICE_KEY).includes("PLACEHOLDER");

const describeIfLive =
  hasSupabase && hasDatabase && hasServiceRole ? describe : describe.skip;

const skipReasons = [];
if (!hasSupabase) skipReasons.push("SUPABASE creds missing");
if (!hasDatabase) skipReasons.push("DATABASE_URL missing");
if (!hasServiceRole) skipReasons.push("SUPABASE_SERVICE_KEY missing");

const WEBHOOK_SECRET = "integration-test-webhook-secret";
const password = "Pipeline-Passw0rd!";

function jsonResponse(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

function buildWorkflowRun(runId, overrides = {}) {
  return {
    id: runId,
    name: "CI",
    workflow_id: 77,
    run_number: 3,
    run_attempt: 1,
    status: "completed",
    conclusion: "success",
    event: "push",
    head_branch: "main",
    head_sha: "b".repeat(40),
    display_title: "Test commit",
    html_url: `https://github.com/test-owner/test-repo/actions/runs/${runId}`,
    created_at: "2026-12-19T10:00:00Z",
    run_started_at: "2026-12-19T10:00:05Z",
    updated_at: "2026-12-19T10:01:05Z",
    ...overrides,
  };
}

function webhookPayload(run, repoFullName) {
  return {
    action: "completed",
    repository: { full_name: repoFullName },
    workflow_run: run,
  };
}

describeIfLive(`GitHub Actions pipeline integration (skipped: ${skipReasons.join("; ")})`, () => {
  const admin = getSupabaseAdminClient();
  const stamp = Date.now();
  const owner = `sdh-owner-${stamp}`;
  const repo = `sdh-repo-${stamp}`;
  const repoFullName = `${owner}/${repo}`;
  const runId = 900000000 + (stamp % 100000000);

  const userA = { email: `sdh-pipe-a-${stamp}@example.com`, id: null, token: null };
  const userB = { email: `sdh-pipe-b-${stamp}@example.com`, id: null, token: null };
  let projectId = null;
  let pipelineId = null;
  const originalSecret = process.env.GITHUB_WEBHOOK_SECRET;
  const originalFetch = global.fetch;

  async function createUser(user, name) {
    const { data, error } = await admin.auth.admin.createUser({
      email: user.email,
      password,
      email_confirm: true,
      user_metadata: { name },
    });
    if (error) throw new Error(`createUser ${user.email}: ${error.message}`);
    user.id = data.user.id;
    const login = await request(app)
      .post("/api/auth/login")
      .send({ email: user.email, password })
      .expect(200);
    user.token = login.body.data.tokens.access_token;
  }

  function sendWebhook({ deliveryId, event, payload, secret = WEBHOOK_SECRET, signature }) {
    const body = JSON.stringify(payload);
    const sig = signature ?? signGithubPayload(Buffer.from(body, "utf8"), secret);
    return request(app)
      .post("/api/github/webhook")
      .set("Content-Type", "application/json")
      .set("X-GitHub-Event", event)
      .set("X-GitHub-Delivery", deliveryId)
      .set("X-Hub-Signature-256", sig)
      .send(payload);
  }

  function auth(req, user) {
    return req.set("Authorization", `Bearer ${user.token}`);
  }

  beforeAll(async () => {
    process.env.GITHUB_WEBHOOK_SECRET = WEBHOOK_SECRET;
    await createUser(userA, "Pipeline Owner A");
    await createUser(userB, "Pipeline Owner B");

    const created = await auth(request(app).post("/api/projects"), userA)
      .send({
        name: "CI pipeline test project",
        repo_url: `https://github.com/${repoFullName}`,
        repo_owner: owner,
        repo_name: repo,
        default_branch: "main",
      })
      .expect(201);
    projectId = created.body.data.id;
  }, 90000);

  afterAll(async () => {
    global.fetch = originalFetch;
    process.env.GITHUB_WEBHOOK_SECRET = originalSecret;
    for (const user of [userA, userB]) {
      if (user.id) {
        await prisma.project.deleteMany({ where: { owner_id: user.id } }).catch(() => {});
        await prisma.githubWebhookDelivery.deleteMany({ where: { repository: repoFullName } }).catch(() => {});
        await admin.auth.admin.deleteUser(user.id).catch(() => {});
        await prisma.user.deleteMany({ where: { id: user.id } }).catch(() => {});
      }
    }
    await prisma.$disconnect();
  }, 90000);

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it("rejects a webhook with an invalid signature (401) and stores nothing", async () => {
    const payload = webhookPayload(buildWorkflowRun(runId), repoFullName);
    const res = await sendWebhook({
      deliveryId: `bad-${stamp}`,
      event: "workflow_run",
      payload,
      secret: "wrong-secret",
    }).expect(401);
    expect(res.body.error.code).toBe("INVALID_WEBHOOK_SIGNATURE");

    const count = await prisma.pipelineRun.count({ where: { github_run_id: String(runId) } });
    expect(count).toBe(0);
  }, 30000);

  it("verifies signature, stores the run, and exposes it through owner-scoped APIs", async () => {
    const payload = webhookPayload(buildWorkflowRun(runId), repoFullName);
    const res = await sendWebhook({
      deliveryId: `delivery-1-${stamp}`,
      event: "workflow_run",
      payload,
    }).expect(200);

    expect(res.body.data.duplicate).toBe(false);
    expect(res.body.data.processed).toBe(1);

    const list = await auth(request(app).get("/api/pipelines"), userA).expect(200);
    const run = list.body.data.items.find((item) => item.github_run_id === String(runId));
    expect(run).toBeTruthy();
    expect(run.status).toBe("success");
    expect(run.conclusion).toBe("success");
    expect(run.workflow_name).toBe("CI");
    expect(run.event).toBe("push");
    expect(run.project.id).toBe(projectId);
    expect(run.duration_ms).toBe(60000);
    expect(list.body.data.overview.successfulRuns).toBeGreaterThanOrEqual(1);
    pipelineId = run.id;

    const detail = await auth(request(app).get(`/api/pipelines/${pipelineId}`), userA).expect(200);
    expect(detail.body.data.workflow_url).toContain("/actions/runs/");
    expect(detail.body.data.repository_full_name).toBe(repoFullName);
    // The API must never expose a GitHub token field.
    expect(JSON.stringify(detail.body)).not.toMatch(/access_token|token/i);
  }, 30000);

  it("prevents another user from listing or reading the run", async () => {
    const list = await auth(request(app).get("/api/pipelines"), userB).expect(200);
    expect(list.body.data.items.some((item) => item.github_run_id === String(runId))).toBe(false);

    const filtered = await auth(
      request(app).get(`/api/pipelines?projectId=${projectId}`),
      userB
    ).expect(200);
    expect(filtered.body.data.items).toEqual([]);

    const detail = await auth(request(app).get(`/api/pipelines/${pipelineId}`), userB).expect(404);
    expect(detail.body.error.code).toBe("PIPELINE_NOT_FOUND");
  }, 30000);

  it("ignores a re-delivered webhook (same delivery id) without duplicating the run", async () => {
    const payload = webhookPayload(buildWorkflowRun(runId), repoFullName);
    const res = await sendWebhook({
      deliveryId: `delivery-1-${stamp}`,
      event: "workflow_run",
      payload,
    }).expect(200);
    expect(res.body.data.duplicate).toBe(true);

    const count = await prisma.pipelineRun.count({
      where: { project_id: projectId, github_run_id: String(runId) },
    });
    expect(count).toBe(1);
  }, 30000);

  it("upserts (not duplicates) when a new delivery reports an updated conclusion", async () => {
    const payload = webhookPayload(
      buildWorkflowRun(runId, { conclusion: "failure", updated_at: "2026-12-19T10:02:05Z" }),
      repoFullName
    );
    const res = await sendWebhook({
      deliveryId: `delivery-2-${stamp}`,
      event: "workflow_run",
      payload,
    }).expect(200);
    expect(res.body.data.duplicate).toBe(false);

    const rows = await prisma.pipelineRun.findMany({
      where: { project_id: projectId, github_run_id: String(runId) },
    });
    expect(rows).toHaveLength(1);
    expect(rows[0].status).toBe("failed");
    expect(rows[0].conclusion).toBe("failure");
    expect(rows[0].duration_ms).toBe(120000);
  }, 30000);

  it("accepts signed webhooks for unlinked repositories without creating rows", async () => {
    const otherRunId = runId + 1;
    const payload = webhookPayload(buildWorkflowRun(otherRunId), `someone-else/repo-${stamp}`);
    const res = await sendWebhook({
      deliveryId: `delivery-other-${stamp}`,
      event: "workflow_run",
      payload,
    }).expect(200);
    expect(res.body.data.ignored).toBe(true);

    const count = await prisma.pipelineRun.count({ where: { github_run_id: String(otherRunId) } });
    expect(count).toBe(0);
  }, 30000);

  it("serves workflows/runs only for a repository linked to the caller and verifies GitHub access", async () => {
    await prisma.githubConnection.upsert({
      where: { user_id: userA.id },
      create: {
        user_id: userA.id,
        login: "pipeline-test-user",
        access_token: encryptToken("fake-github-token"),
      },
      update: { access_token: encryptToken("fake-github-token") },
    });

    const fetchMock = jest.fn(async (url) => {
      const u = String(url);
      if (u === `https://api.github.com/repos/${owner}/${repo}`) {
        return jsonResponse({ id: 1, full_name: repoFullName, default_branch: "main", private: true, html_url: `https://github.com/${repoFullName}` });
      }
      if (u.includes(`/repos/${owner}/${repo}/actions/workflows?per_page=100`)) {
        return jsonResponse({
          total_count: 1,
          workflows: [{ id: 77, name: "CI", path: ".github/workflows/ci.yml", state: "active", html_url: `https://github.com/${repoFullName}/blob/main/.github/workflows/ci.yml` }],
        });
      }
      if (u.includes(`/repos/${owner}/${repo}/actions/runs?per_page=20&page=1`)) {
        return jsonResponse({ total_count: 1, workflow_runs: [buildWorkflowRun(runId)] });
      }
      throw new Error(`Unexpected fetch: ${u}`);
    });
    global.fetch = fetchMock;

    const workflows = await auth(
      request(app).get(`/api/github/repos/${owner}/${repo}/workflows`),
      userA
    ).expect(200);
    expect(workflows.body.data.workflows).toHaveLength(1);
    expect(workflows.body.data.workflows[0].name).toBe("CI");
    expect(JSON.stringify(workflows.body)).not.toContain("fake-github-token");

    const runs = await auth(
      request(app).get(`/api/github/repos/${owner}/${repo}/runs`),
      userA
    ).expect(200);
    expect(runs.body.data.runs[0].id).toBe(runId);
    expect(runs.body.data.runs[0].workflow_url).toBeUndefined();

    // Another user has no project linked to this repo: rejected before any API call.
    const before = fetchMock.mock.calls.length;
    const denied = await auth(
      request(app).get(`/api/github/repos/${owner}/${repo}/workflows`),
      userB
    ).expect(404);
    expect(denied.body.error.code).toBe("REPOSITORY_NOT_LINKED");
    expect(fetchMock.mock.calls.length).toBe(before);

    // Sync pulls the latest runs for the caller's linked project.
    const sync = await auth(request(app).post("/api/pipelines/sync"), userA).send({}).expect(200);
    expect(sync.body.data.projectsSynced).toBe(1);
    expect(sync.body.data.runsSynced).toBeGreaterThanOrEqual(1);
    expect(sync.body.data.errors).toEqual([]);
  }, 45000);

  it("ingests the CI test-report artifact and attaches it to the run", async () => {
    const zip = new AdmZip();
    zip.addFile(
      "summary.json",
      Buffer.from(
        JSON.stringify({ name: "Backend tests", total: 12, passed: 10, failed: 1, skipped: 1, durationMs: 1500 })
      )
    );
    const zipBuffer = zip.toBuffer();
    const redirectUrl = "https://pipelines.actions.githubusercontent.com/test-artifact.zip";

    global.fetch = jest.fn(async (url, options = {}) => {
      const u = String(url);
      if (u.includes(`/actions/runs/${runId}/artifacts?per_page=100`)) {
        return jsonResponse({
          total_count: 1,
          artifacts: [
            {
              id: 4242,
              name: "test-reports",
              expired: false,
              archive_download_url: `https://api.github.com/repos/${owner}/${repo}/actions/artifacts/4242/zip`,
            },
          ],
        });
      }
      if (u.endsWith("/actions/artifacts/4242/zip")) {
        // Authenticated API call: must not be auto-followed (token-safe redirect).
        expect(options.redirect).toBe("manual");
        return new Response(null, { status: 302, headers: { location: redirectUrl } });
      }
      if (u === redirectUrl) {
        expect(options.headers).toBeUndefined();
        return new Response(zipBuffer, { status: 200 });
      }
      throw new Error(`Unexpected fetch: ${u}`);
    });

    const run = buildWorkflowRun(runId, { conclusion: "failure" });
    const report = await ingestTestReportForRun(
      { id: projectId, owner_id: userA.id },
      pipelineId,
      run,
      owner,
      repo
    );
    expect(report).toBeTruthy();
    expect(report.total).toBe(12);
    expect(report.status).toBe("failed");

    // Re-ingesting updates the same report instead of creating duplicates.
    await ingestTestReportForRun({ id: projectId, owner_id: userA.id }, pipelineId, run, owner, repo);
    const reports = await prisma.testReport.findMany({
      where: { pipeline_id: pipelineId, name: "Backend tests" },
    });
    expect(reports).toHaveLength(1);

    const detail = await auth(request(app).get(`/api/pipelines/${pipelineId}`), userA).expect(200);
    expect(detail.body.data.test_reports).toHaveLength(1);
    expect(detail.body.data.test_reports[0]).toMatchObject({
      name: "Backend tests",
      total: 12,
      passed: 10,
      failed: 1,
      skipped: 1,
      status: "failed",
    });
  }, 45000);
});
