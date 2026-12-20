import { sendSuccess } from "../utils/errors.js";
import { getPipelineById, listPipelines } from "../services/pipelineService.js";
import { syncUserPipelines } from "../services/githubWorkflowService.js";

// GET /api/pipelines — owner-scoped history + overview counters.
export async function listPipelinesHandler(req, res, next) {
  try {
    const data = await listPipelines(req.userId, req.query);
    return sendSuccess(res, data);
  } catch (err) {
    next(err);
  }
}

// GET /api/pipelines/:id — single run with test reports + deployments.
export async function getPipelineHandler(req, res, next) {
  try {
    const pipeline = await getPipelineById(req.params.id, req.userId);
    return sendSuccess(res, pipeline);
  } catch (err) {
    next(err);
  }
}

// POST /api/pipelines/sync — pull the latest GitHub Actions runs for the
// caller's linked projects and upsert them locally.
export async function syncPipelinesHandler(req, res, next) {
  try {
    const result = await syncUserPipelines(req.userId, req.body || {});
    return sendSuccess(res, result);
  } catch (err) {
    next(err);
  }
}
