import { Router } from "express";
import { authenticate } from "../middleware/auth.js";
import { validate, schemas } from "../middleware/validate.js";
import * as pipelineController from "../controllers/pipelineController.js";

const router = Router();

// Every pipeline route requires a valid Supabase session token.
router.use(authenticate);

// Sync must be registered before "/:id" so it is never parsed as an id.
router.post("/sync", validate(schemas.syncPipelines), pipelineController.syncPipelinesHandler);

router.get("/", validate(schemas.pipelineQuery, "query"), pipelineController.listPipelinesHandler);

router.get("/:id", validate(schemas.uuidParam, "params"), pipelineController.getPipelineHandler);

export default router;
