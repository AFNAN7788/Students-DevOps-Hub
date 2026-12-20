// GitHub Actions integration: workflow/run lookups, run syncing into the local
// PipelineRun table, and ingestion of CI test-report artifacts.
//
// Security: the decrypted GitHub token stays in this module and is only sent
// to api.github.com (never to browsers or third-party hosts).
import AdmZip from "adm-zip";
import { prisma } from "../config/prisma.js";
import { AppError } from "../utils/errors.js";
import { githubRequest, getAccessToken, getConnection } from "./githubService.js";
import { decryptToken } from "../utils/tokenCrypto.js";

const API_BASE = "https://api.github.com";
const DOWNLOAD_TIMEOUT_MS = 20000;
const TEST_ARTIFACT_PREFIX = "test-reports";

function githubHeaders(accessToken) {
  return {
    Authorization: `Bearer ${accessToken}`,
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "student-devops-hub",
  };
}

function parseDate(value) {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function durationBetween(start, end) {
  if (!start || !end) return null;
  const ms = new Date(end).getTime() - new Date(start).getTime();
  return Number.isFinite(ms) && ms >= 0 ? Math.round(ms) : null;
}

/**
 * Map GitHub's run status/conclusion onto the dashboard's pipeline status set
 * (pending=queued, running=in progress, success, failed, cancelled, skipped).
 */
export function normalizeRunStatus(run = {}) {
  if (run.status === "queued" || run.status === "waiting" || run.status === "pending" || run.status === "requested") {
    return "pending";
  }
  if (run.status === "in_progress") return "running";
  if (run.status === "completed") {
    switch (run.conclusion) {
      case "success":
      case "neutral":
        return "success";
      case "skipped":
        return "skipped";
      case "cancelled":
        return "cancelled";
      case "failure":
      case "timed_out":
      case "startup_failure":
      case "action_required":
      case "stale":
      default:
        return "failed";
    }
  }
  return "pending";
}

/**
 * Convert a GitHub Actions run object into PipelineRun fields.
 * `repositoryFullName` is required because some payloads don't embed it.
 */
export function mapRunToPipeline(run, repositoryFullName = null) {
  const startedAt = parseDate(run.run_started_at || run.created_at);
  const completedAt = run.status === "completed" ? parseDate(run.updated_at) : null;
  const htmlUrl = run.html_url || null;
  const attempt = run.run_attempt || 1;

  return {
    github_run_id: run.id != null ? String(run.id) : null,
    workflow_name: run.name ?? null,
    workflow_id: run.workflow_id != null ? String(run.workflow_id) : null,
    run_number: Number.isInteger(run.run_number) ? run.run_number : null,
    run_attempt: Number.isInteger(run.run_attempt) ? run.run_attempt : null,
    ref: run.head_branch ?? null,
    commit_sha: run.head_sha ?? null,
    commit_msg: run.display_title ?? run.head_commit?.message ?? null,
    status: normalizeRunStatus(run),
    conclusion: run.conclusion ?? null,
    event: run.event ?? null,
    trigger: run.event ?? "webhook",
    repository_full_name: repositoryFullName ?? run.repository?.full_name ?? null,
    started_at: startedAt,
    finished_at: completedAt,
    duration_ms: durationBetween(startedAt, completedAt),
    logs_url: htmlUrl ? `${htmlUrl}/attempts/${attempt}` : null,
    workflow_url: htmlUrl,
  };
}

/** Safe display fields for GET .../actions/workflows. */
export function mapWorkflow(workflow) {
  return {
    id: workflow.id,
    name: workflow.name,
    path: workflow.path,
    state: workflow.state,
    html_url: workflow.html_url ?? null,
    created_at: workflow.created_at ?? null,
    updated_at: workflow.updated_at ?? null,
  };
}

/** Safe display fields for GET .../actions/runs (no tokens, no raw payloads). */
export function mapWorkflowRun(run) {
  return {
    id: run.id,
    name: run.name ?? null,
    workflow_id: run.workflow_id ?? null,
    run_number: run.run_number ?? null,
    run_attempt: run.run_attempt ?? null,
    event: run.event ?? null,
    status: run.status ?? null,
    conclusion: run.conclusion ?? null,
    head_branch: run.head_branch ?? null,
    head_sha: run.head_sha ?? null,
    display_title: run.display_title ?? null,
    html_url: run.html_url ?? null,
    created_at: run.created_at ?? null,
    run_started_at: run.run_started_at ?? null,
    updated_at: run.updated_at ?? null,
    actor: run.actor?.login ?? null,
  };
}

/**
 * Verify the repository is linked to one of the caller's projects AND that the
 * caller's GitHub account can actually access it. Prevents IDOR / repo probing.
 */
export async function getRepositoryContext(userId, owner, repo) {
  const project = await prisma.project.findFirst({
    where: {
      owner_id: userId,
      repo_owner: { equals: owner, mode: "insensitive" },
      repo_name: { equals: repo, mode: "insensitive" },
    },
    select: { id: true, name: true, repo_owner: true, repo_name: true, default_branch: true },
  });

  if (!project) {
    throw new AppError(
      "Repository is not linked to any of your projects.",
      404,
      "REPOSITORY_NOT_LINKED"
    );
  }

  const accessToken = await getAccessToken(userId);
  const repository = await githubRequest(
    `${API_BASE}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`,
    { headers: githubHeaders(accessToken) }
  );

  return { project, accessToken, repository };
}

export async function listRepositoryWorkflows(userId, owner, repo) {
  const { accessToken } = await getRepositoryContext(userId, owner, repo);
  const data = await githubRequest(
    `${API_BASE}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/actions/workflows?per_page=100`,
    { headers: githubHeaders(accessToken) }
  );
  const workflows = Array.isArray(data?.workflows) ? data.workflows : [];
  return { totalCount: data?.total_count ?? workflows.length, workflows: workflows.map(mapWorkflow) };
}

export async function listRepositoryRuns(userId, owner, repo, { branch, status, perPage = 20, page = 1 } = {}) {
  const { accessToken } = await getRepositoryContext(userId, owner, repo);
  const params = new URLSearchParams({
    per_page: String(perPage),
    page: String(page),
  });
  if (branch) params.set("branch", branch);
  if (status) params.set("status", status);

  const data = await githubRequest(
    `${API_BASE}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/actions/runs?${params.toString()}`,
    { headers: githubHeaders(accessToken) }
  );
  const runs = Array.isArray(data?.workflow_runs) ? data.workflow_runs : [];
  return {
    totalCount: data?.total_count ?? runs.length,
    page,
    perPage,
    runs: runs.map(mapWorkflowRun),
  };
}

/**
 * Upsert one GitHub run for one project. Uses the compound unique key
 * (project_id, github_run_id) so the same run can be linked to multiple
 * students' projects but never duplicated within one project.
 */
export async function upsertRunForProject(projectId, run, repositoryFullName) {
  const githubRunId = run?.id != null ? String(run.id) : null;
  if (!githubRunId) {
    throw new AppError("GitHub workflow run is missing an id.", 400, "INVALID_GITHUB_RUN");
  }

  const data = mapRunToPipeline(run, repositoryFullName);
  return prisma.pipelineRun.upsert({
    where: {
      project_id_github_run_id: { project_id: projectId, github_run_id: githubRunId },
    },
    create: { project_id: projectId, ...data },
    update: data,
  });
}

function looksRateLimited(err) {
  return err?.code === "GITHUB_RATE_LIMITED" || err?.statusCode === 429;
}

/**
 * Pull the latest GitHub Actions runs for the caller's linked projects and
 * upsert them locally. Owner-scoped; never touches another user's projects.
 */
export async function syncUserPipelines(userId, { projectId } = {}) {
  const connection = await getConnection(userId);
  if (!connection) {
    throw new AppError(
      "GitHub is not connected for this account. Connect GitHub to sync pipelines.",
      409,
      "GITHUB_NOT_CONNECTED"
    );
  }
  const accessToken = decryptToken(connection.access_token);

  const where = {
    owner_id: userId,
    repo_owner: { not: null },
    repo_name: { not: null },
    ...(projectId ? { id: projectId } : {}),
  };

  const projects = await prisma.project.findMany({
    where,
    select: { id: true, name: true, repo_owner: true, repo_name: true },
  });

  if (projectId && projects.length === 0) {
    throw new AppError("Project not found.", 404, "PROJECT_NOT_FOUND");
  }

  const result = {
    projectsChecked: projects.length,
    projectsSynced: 0,
    runsSynced: 0,
    errors: [],
    rateLimited: false,
  };

  for (const project of projects) {
    const owner = project.repo_owner;
    const repo = project.repo_name;
    try {
      const data = await githubRequest(
        `${API_BASE}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/actions/runs?per_page=20&page=1`,
        { headers: githubHeaders(accessToken) }
      );
      const runs = Array.isArray(data?.workflow_runs) ? data.workflow_runs : [];
      for (const run of runs) {
        await upsertRunForProject(project.id, run, data?.repository?.full_name || `${owner}/${repo}`);
        result.runsSynced += 1;
      }
      result.projectsSynced += 1;
    } catch (err) {
      console.error(`Pipeline sync failed for ${owner}/${repo}: ${err.message}`);
      if (looksRateLimited(err)) {
        result.rateLimited = true;
        result.errors.push({
          projectId: project.id,
          repo: `${owner}/${repo}`,
          code: err.code || "GITHUB_RATE_LIMITED",
          message: "GitHub API rate limit reached. Try again later.",
        });
        break;
      }
      if (err.code === "GITHUB_RECONNECT_REQUIRED") {
        result.errors.push({
          projectId: project.id,
          repo: `${owner}/${repo}`,
          code: err.code,
          message: err.message,
        });
        break;
      }
      result.errors.push({
        projectId: project.id,
        repo: `${owner}/${repo}`,
        code: err.code || "GITHUB_SYNC_FAILED",
        message: err.message || "Could not sync this repository.",
      });
    }
  }

  return result;
}

// ---------------------------------------------------------------------------
// Test report artifact ingestion
// ---------------------------------------------------------------------------

/**
 * Normalise a test-summary payload. Accepts our compact summary.json
 * ({ name, total, passed, failed, skipped, durationMs }) and Jest's JSON output
 * as a fallback.
 */
export function normalizeTestSummary(raw) {
  if (!raw || typeof raw !== "object") return null;

  let summary;
  if (Number.isFinite(Number(raw.total))) {
    summary = {
      name: typeof raw.name === "string" ? raw.name : "Tests",
      total: Number(raw.total),
      passed: Number(raw.passed) || 0,
      failed: Number(raw.failed) || 0,
      skipped: Number(raw.skipped) || 0,
      durationMs: Number.isFinite(Number(raw.durationMs)) ? Number(raw.durationMs) : null,
    };
  } else if (Number.isFinite(Number(raw.numTotalTests))) {
    const passed = Number(raw.numPassedTests) || 0;
    const failed = Number(raw.numFailedTests) || 0;
    const skipped = Number(raw.numPendingTests) || 0;
    summary = {
      name: "Tests",
      total: passed + failed + skipped,
      passed,
      failed,
      skipped,
      durationMs: null,
    };
  } else {
    return null;
  }

  if (summary.total <= 0) return null;
  // Clamp inconsistent payloads so the UI never shows negative/over-total data.
  summary.passed = Math.max(0, Math.min(summary.passed, summary.total));
  summary.failed = Math.max(0, Math.min(summary.failed, summary.total - summary.passed));
  summary.skipped = Math.max(0, summary.total - summary.passed - summary.failed);
  return summary;
}

/**
 * Extract the compact test summary from artifact zip bytes.
 * Throws on malformed archives.
 */
export function extractTestSummaryFromZip(zipBuffer) {
  const zip = new AdmZip(zipBuffer);
  const entries = zip.getEntries();
  const summaryEntry =
    entries.find((e) => !e.isDirectory && /(^|\/)summary\.json$/i.test(e.entryName)) ||
    entries.find((e) => !e.isDirectory && /\.json$/i.test(e.entryName));
  if (!summaryEntry) return null;
  const text = summaryEntry.getData().toString("utf8");
  return normalizeTestSummary(JSON.parse(text));
}

function isSafeGithubRedirect(location) {
  try {
    const url = new URL(location);
    return url.protocol === "https:";
  } catch {
    return false;
  }
}

async function downloadArtifactZip(accessToken, downloadUrl) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DOWNLOAD_TIMEOUT_MS);
  try {
    // Step 1: authenticated API call returns a short-lived redirect. We do not
    // follow redirects automatically so the GitHub token is never forwarded to
    // the storage host that serves the archive.
    const apiRes = await fetch(downloadUrl, {
      headers: githubHeaders(accessToken),
      redirect: "manual",
      signal: controller.signal,
    });
    if (apiRes.status >= 300 && apiRes.status < 400) {
      const location = apiRes.headers.get("location");
      if (!location || !isSafeGithubRedirect(location)) {
        throw new Error("GitHub artifact redirect was missing or unsafe.");
      }
      const blobRes = await fetch(location, { signal: controller.signal });
      if (!blobRes.ok) throw new Error(`Artifact download failed (${blobRes.status}).`);
      return Buffer.from(await blobRes.arrayBuffer());
    }
    if (!apiRes.ok) throw new Error(`Artifact download failed (${apiRes.status}).`);
    return Buffer.from(await apiRes.arrayBuffer());
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Best-effort ingestion of the CI test-report artifact attached to a completed
 * GitHub Actions run. Failure never breaks webhook processing; it is logged and
 * the run metadata is still saved.
 */
export async function ingestTestReportForRun(project, pipelineId, run, owner, repo) {
  let accessToken;
  try {
    accessToken = await getAccessToken(project.owner_id);
  } catch (err) {
    console.error(`Test report skipped for run ${run.id}: GitHub not connected (${err.message})`);
    return null;
  }

  try {
    const list = await githubRequest(
      `${API_BASE}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/actions/runs/${run.id}/artifacts?per_page=100`,
      { headers: githubHeaders(accessToken) }
    );
    const artifacts = Array.isArray(list?.artifacts) ? list.artifacts : [];
    const artifact = artifacts.find(
      (a) => !a.expired && typeof a.name === "string" && a.name.startsWith(TEST_ARTIFACT_PREFIX)
    );
    if (!artifact?.archive_download_url) return null;

    const zipBuffer = await downloadArtifactZip(accessToken, artifact.archive_download_url);
    const summary = extractTestSummaryFromZip(zipBuffer);
    if (!summary) return null;

    const name = summary.name || "Backend tests";
    const status = summary.failed > 0 ? "failed" : "passed";
    const existing = await prisma.testReport.findFirst({
      where: { pipeline_id: pipelineId, name },
      select: { id: true },
    });

    const data = {
      pipeline_id: pipelineId,
      project_id: project.id,
      name,
      total: summary.total,
      passed: summary.passed,
      failed: summary.failed,
      skipped: summary.skipped,
      duration_ms: summary.durationMs,
      status,
      report_url: run.html_url ?? null,
      report_metadata: {
        source: "github-actions-artifact",
        artifact: artifact.name,
        artifactId: artifact.id,
        workflowRunId: run.id,
      },
    };

    if (existing) {
      return prisma.testReport.update({ where: { id: existing.id }, data });
    }
    return prisma.testReport.create({ data });
  } catch (err) {
    console.error(`Test report ingestion failed for run ${run.id}: ${err.message}`);
    return null;
  }
}

/**
 * Process a verified `workflow_run` webhook payload: upsert the run for every
 * project linked to the repository, then ingest test artifacts on completion.
 */
export async function processWorkflowRunPayload(payload) {
  const run = payload?.workflow_run;
  const fullName = payload?.repository?.full_name;
  if (!run?.id || !fullName || !fullName.includes("/")) {
    return { matchedProjects: 0, processed: 0, ignored: true };
  }

  const [owner, repo] = fullName.split("/", 2);
  const projects = await prisma.project.findMany({
    where: {
      repo_owner: { equals: owner, mode: "insensitive" },
      repo_name: { equals: repo, mode: "insensitive" },
    },
    select: { id: true, owner_id: true },
  });

  if (projects.length === 0) {
    return { matchedProjects: 0, processed: 0, ignored: true };
  }

  let processed = 0;
  for (const project of projects) {
    const pipeline = await upsertRunForProject(project.id, run, fullName);
    processed += 1;

    if (run.status === "completed") {
      await ingestTestReportForRun(project, pipeline.id, run, owner, repo);
    }
  }

  return { matchedProjects: projects.length, processed };
}
