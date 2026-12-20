// Owner-scoped pipeline queries. Every read filters through
// `project.owner_id = caller`, so another student's runs are never visible or
// distinguishable (404, not 403).
import { prisma } from "../config/prisma.js";
import { AppError } from "../utils/errors.js";

const PROJECT_SELECT = {
  id: true,
  name: true,
  repo_owner: true,
  repo_name: true,
  default_branch: true,
};

const TEST_REPORT_SELECT = {
  id: true,
  name: true,
  total: true,
  passed: true,
  failed: true,
  skipped: true,
  status: true,
  duration_ms: true,
  report_url: true,
  created_at: true,
};

function buildOverview(counts) {
  const byStatus = Object.fromEntries(counts.map((row) => [row.status, row._count._all]));
  const overview = {
    totalRuns: 0,
    successfulRuns: byStatus.success || 0,
    failedRuns: byStatus.failed || 0,
    runningRuns: byStatus.running || 0,
    queuedRuns: byStatus.pending || 0,
    cancelledRuns: byStatus.cancelled || 0,
    skippedRuns: byStatus.skipped || 0,
  };
  overview.totalRuns = Object.values(byStatus).reduce((sum, n) => sum + n, 0);
  return overview;
}

export async function getPipelineOverview(userId) {
  const counts = await prisma.pipelineRun.groupBy({
    by: ["status"],
    where: { project: { owner_id: userId } },
    _count: { _all: true },
  });
  return buildOverview(counts);
}

export async function listPipelines(userId, { page = 1, limit = 20, projectId, status, conclusion, branch } = {}) {
  const where = {
    project: { owner_id: userId },
    ...(projectId && { project_id: projectId }),
    ...(status && { status }),
    ...(conclusion && { conclusion }),
    ...(branch && { ref: { equals: branch, mode: "insensitive" } }),
  };

  const [items, total, counts] = await Promise.all([
    prisma.pipelineRun.findMany({
      where,
      orderBy: [{ created_at: "desc" }, { updated_at: "desc" }],
      skip: (page - 1) * limit,
      take: limit,
      include: {
        project: { select: PROJECT_SELECT },
        test_reports: { select: TEST_REPORT_SELECT, orderBy: { created_at: "desc" } },
      },
    }),
    prisma.pipelineRun.count({ where }),
    prisma.pipelineRun.groupBy({
      by: ["status"],
      where: { project: { owner_id: userId } },
      _count: { _all: true },
    }),
  ]);

  return {
    items,
    overview: buildOverview(counts),
    pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
  };
}

export async function getPipelineById(id, userId) {
  const pipeline = await prisma.pipelineRun.findFirst({
    where: { id, project: { owner_id: userId } },
    include: {
      project: { select: PROJECT_SELECT },
      test_reports: { select: TEST_REPORT_SELECT, orderBy: { created_at: "desc" } },
      deployments: { orderBy: { created_at: "desc" }, take: 10 },
    },
  });

  if (!pipeline) {
    throw new AppError("Pipeline run not found.", 404, "PIPELINE_NOT_FOUND");
  }

  return pipeline;
}
