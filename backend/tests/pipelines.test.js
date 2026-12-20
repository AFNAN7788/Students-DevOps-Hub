import { jest } from "@jest/globals";
import AdmZip from "adm-zip";
import request from "supertest";
import app from "../src/app.js";
import {
  normalizeRunStatus,
  mapRunToPipeline,
  normalizeTestSummary,
  extractTestSummaryFromZip,
} from "../src/services/githubWorkflowService.js";
import { verifyGithubSignature, signGithubPayload } from "../src/utils/webhookSignature.js";

// Pure unit tests + route guards that never reach the database or network.
describe("GitHub Actions run mapping", () => {
  it("maps GitHub queued/in_progress/completed states onto dashboard statuses", () => {
    expect(normalizeRunStatus({ status: "queued" })).toBe("pending");
    expect(normalizeRunStatus({ status: "in_progress" })).toBe("running");
    expect(normalizeRunStatus({ status: "completed", conclusion: "success" })).toBe("success");
    expect(normalizeRunStatus({ status: "completed", conclusion: "neutral" })).toBe("success");
    expect(normalizeRunStatus({ status: "completed", conclusion: "failure" })).toBe("failed");
    expect(normalizeRunStatus({ status: "completed", conclusion: "timed_out" })).toBe("failed");
    expect(normalizeRunStatus({ status: "completed", conclusion: "cancelled" })).toBe("cancelled");
    expect(normalizeRunStatus({ status: "completed", conclusion: "skipped" })).toBe("skipped");
  });

  it("maps a workflow run to PipelineRun fields including duration", () => {
    const run = {
      id: 987654,
      name: "CI",
      workflow_id: 42,
      run_number: 12,
      run_attempt: 2,
      status: "completed",
      conclusion: "success",
      event: "push",
      head_branch: "main",
      head_sha: "a".repeat(40),
      display_title: "Fix build",
      html_url: "https://github.com/octo/repo/actions/runs/987654",
      run_started_at: "2026-12-19T10:00:00Z",
      updated_at: "2026-12-19T10:02:30Z",
      created_at: "2026-12-19T09:59:50Z",
    };

    const mapped = mapRunToPipeline(run, "octo/repo");
    expect(mapped.github_run_id).toBe("987654");
    expect(mapped.workflow_name).toBe("CI");
    expect(mapped.workflow_id).toBe("42");
    expect(mapped.repository_full_name).toBe("octo/repo");
    expect(mapped.status).toBe("success");
    expect(mapped.conclusion).toBe("success");
    expect(mapped.event).toBe("push");
    expect(mapped.ref).toBe("main");
    expect(mapped.commit_sha).toBe("a".repeat(40));
    expect(mapped.duration_ms).toBe(150000);
    expect(mapped.started_at).toBeInstanceOf(Date);
    expect(mapped.finished_at).toBeInstanceOf(Date);
    expect(mapped.workflow_url).toBe("https://github.com/octo/repo/actions/runs/987654");
    expect(mapped.logs_url).toBe("https://github.com/octo/repo/actions/runs/987654/attempts/2");
  });

  it("does not invent a duration for a run that is still in progress", () => {
    const mapped = mapRunToPipeline(
      { id: 1, status: "in_progress", run_started_at: "2026-12-19T10:00:00Z", updated_at: "2026-12-19T10:01:00Z" },
      "octo/repo"
    );
    expect(mapped.status).toBe("running");
    expect(mapped.finished_at).toBeNull();
    expect(mapped.duration_ms).toBeNull();
  });
});

describe("test summary normalization and artifact parsing", () => {
  it("accepts the compact summary format", () => {
    expect(
      normalizeTestSummary({ name: "Backend tests", total: 10, passed: 8, failed: 1, skipped: 1, durationMs: 500 })
    ).toEqual({ name: "Backend tests", total: 10, passed: 8, failed: 1, skipped: 1, durationMs: 500 });
  });

  it("accepts Jest JSON fallback output", () => {
    const summary = normalizeTestSummary({ numTotalTests: 5, numPassedTests: 4, numFailedTests: 1, numPendingTests: 0 });
    expect(summary.total).toBe(5);
    expect(summary.passed).toBe(4);
    expect(summary.failed).toBe(1);
    expect(summary.skipped).toBe(0);
  });

  it("rejects empty or nonsensical summaries", () => {
    expect(normalizeTestSummary(null)).toBeNull();
    expect(normalizeTestSummary({ foo: "bar" })).toBeNull();
    expect(normalizeTestSummary({ total: 0, passed: 0, failed: 0, skipped: 0 })).toBeNull();
  });

  it("clamps inconsistent counts to a valid split", () => {
    const summary = normalizeTestSummary({ total: 5, passed: 9, failed: 7, skipped: -2 });
    expect(summary.passed).toBe(5);
    expect(summary.failed).toBe(0);
    expect(summary.skipped).toBe(0);
  });

  it("extracts summary.json from the CI artifact zip", () => {
    const zip = new AdmZip();
    zip.addFile(
      "summary.json",
      Buffer.from(JSON.stringify({ name: "Backend tests", total: 12, passed: 10, failed: 1, skipped: 1, durationMs: 900 }))
    );
    const summary = extractTestSummaryFromZip(zip.toBuffer());
    expect(summary).toMatchObject({ name: "Backend tests", total: 12, passed: 10, failed: 1, skipped: 1 });
  });

  it("returns null when the archive has no summary", () => {
    const zip = new AdmZip();
    zip.addFile("readme.txt", Buffer.from("nothing here"));
    expect(extractTestSummaryFromZip(zip.toBuffer())).toBeNull();
  });
});

describe("webhook signature verification", () => {
  const secret = "unit-test-webhook-secret";
  const body = Buffer.from(JSON.stringify({ action: "completed" }), "utf8");

  it("accepts a valid sha256 signature", () => {
    const signature = signGithubPayload(body, secret);
    expect(verifyGithubSignature(body, signature, secret)).toBe(true);
  });

  it("rejects tampered bodies, wrong secrets, and malformed headers", () => {
    const signature = signGithubPayload(body, secret);
    expect(verifyGithubSignature(Buffer.from('{"action":"opened"}'), signature, secret)).toBe(false);
    expect(verifyGithubSignature(body, signature, "other-secret")).toBe(false);
    expect(verifyGithubSignature(body, "sha1=abc", secret)).toBe(false);
    expect(verifyGithubSignature(body, "", secret)).toBe(false);
    expect(verifyGithubSignature(body, signature, "")).toBe(false);
    expect(verifyGithubSignature(Buffer.alloc(0), signature, secret)).toBe(false);
  });
});

describe("unauthenticated route guards", () => {
  it("rejects /api/pipelines without a session token", async () => {
    const res = await request(app).get("/api/pipelines").expect(401);
    expect(res.body.error.code).toBe("MISSING_TOKEN");
    const detail = await request(app).get("/api/pipelines/00000000-0000-4000-8000-000000000001").expect(401);
    expect(detail.body.error.code).toBe("MISSING_TOKEN");
    const sync = await request(app).post("/api/pipelines/sync").send({}).expect(401);
    expect(sync.body.error.code).toBe("MISSING_TOKEN");
  });

  it("rejects GitHub workflow/run routes without a session token", async () => {
    const wf = await request(app).get("/api/github/repos/octo/repo/workflows").expect(401);
    expect(wf.body.error.code).toBe("MISSING_TOKEN");
    const runs = await request(app).get("/api/github/repos/octo/repo/runs").expect(401);
    expect(runs.body.error.code).toBe("MISSING_TOKEN");
  });
});

describe("webhook endpoint validation (no DB writes on rejection)", () => {
  const originalSecret = process.env.GITHUB_WEBHOOK_SECRET;

  beforeAll(() => {
    process.env.GITHUB_WEBHOOK_SECRET = "endpoint-test-webhook-secret";
  });

  afterAll(() => {
    process.env.GITHUB_WEBHOOK_SECRET = originalSecret;
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("rejects a missing signature with 401", async () => {
    const res = await request(app)
      .post("/api/github/webhook")
      .set("Content-Type", "application/json")
      .set("X-GitHub-Event", "workflow_run")
      .set("X-GitHub-Delivery", "11111111-1111-4111-8111-111111111111")
      .send(JSON.stringify({ action: "completed" }))
      .expect(401);
    expect(res.body.error.code).toBe("INVALID_WEBHOOK_SIGNATURE");
  });

  it("rejects an invalid signature with 401", async () => {
    const body = JSON.stringify({ action: "completed" });
    const res = await request(app)
      .post("/api/github/webhook")
      .set("Content-Type", "application/json")
      .set("X-GitHub-Event", "workflow_run")
      .set("X-GitHub-Delivery", "22222222-2222-4222-8222-222222222222")
      .set("X-Hub-Signature-256", "sha256=" + "0".repeat(64))
      .send(body)
      .expect(401);
    expect(res.body.error.code).toBe("INVALID_WEBHOOK_SIGNATURE");
  });

  it("rejects a valid signature with missing delivery headers with 400", async () => {
    const body = JSON.stringify({ action: "completed" });
    const signature = signGithubPayload(Buffer.from(body), "endpoint-test-webhook-secret");
    const res = await request(app)
      .post("/api/github/webhook")
      .set("Content-Type", "application/json")
      .set("X-GitHub-Event", "workflow_run")
      .set("X-Hub-Signature-256", signature)
      .send(body)
      .expect(400);
    expect(res.body.error.code).toBe("INVALID_DELIVERY_ID");
  });
});
