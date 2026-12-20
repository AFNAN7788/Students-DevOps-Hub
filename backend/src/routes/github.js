import { Router } from "express";
import { authenticate } from "../middleware/auth.js";
import { validate, schemas } from "../middleware/validate.js";
import {
  statusHandler,
  connectHandler,
  callbackHandler,
  reposHandler,
  disconnectHandler,
  workflowsHandler,
  runsHandler,
  webhookHandler,
} from "../controllers/githubController.js";

const router = Router();

// GitHub calls this endpoint server-to-server; it is authenticated by the HMAC
// webhook signature (validated inside the handler), not by an app session.
router.post("/webhook", webhookHandler);

// GitHub redirects the browser here — no Bearer token is available, so the
// one-time OAuth state (validated inside the handler) authorizes the callback.
router.get("/callback", callbackHandler);

router.use(authenticate);

router.get("/status", statusHandler);
router.get("/connect", connectHandler);
router.get("/repos", reposHandler);
router.get(
  "/repos/:owner/:repo/workflows",
  validate(schemas.githubRepoSchema, "params"),
  workflowsHandler
);
router.get(
  "/repos/:owner/:repo/runs",
  validate(schemas.githubRepoSchema, "params"),
  validate(schemas.githubRunsQuery, "query"),
  runsHandler
);
router.post("/disconnect", disconnectHandler);

export default router;
