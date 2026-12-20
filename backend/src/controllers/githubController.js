import { AppError, sendSuccess } from "../utils/errors.js";
import {
  listRepositoryWorkflows,
  listRepositoryRuns,
} from "../services/githubWorkflowService.js";
import { handleGithubWebhook } from "../services/webhookService.js";
import {
  isGithubConfigured,
  buildAuthorizeUrl,
  createOAuthState,
  consumeOAuthState,
  exchangeCodeForToken,
  fetchGitHubUser,
  fetchRepositories,
  getAccessToken,
  getConnectionStatus,
  saveConnection,
  disconnectGitHub,
} from "../services/githubService.js";

const frontendUrl = () => (process.env.CLIENT_URL || "http://localhost:5173").replace(/\/+$/, "");

// GET /api/github/status — public GitHub profile + connection flag (never the token).
export async function statusHandler(req, res, next) {
  try {
    const status = await getConnectionStatus(req.userId);
    return sendSuccess(res, status);
  } catch (err) {
    next(err);
  }
}

// GET /api/github/connect — returns the GitHub authorize URL for the browser.
// It is an authenticated API call (Bearer JWT) because the frontend keeps the
// session token in storage; the browser navigation itself cannot send that header.
export async function connectHandler(req, res, next) {
  try {
    // Config check first so an unconfigured setup does not leave an orphan state row.
    if (!isGithubConfigured()) {
      throw new AppError(
        "GitHub integration is not configured. Add GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET to backend/.env and restart the server.",
        503,
        "GITHUB_NOT_CONFIGURED"
      );
    }
    const state = await createOAuthState(req.userId);
    return sendSuccess(res, { url: buildAuthorizeUrl(state) });
  } catch (err) {
    next(err);
  }
}

// GET /api/github/callback — public endpoint hit by GitHub's redirect.
export async function callbackHandler(req, res, next) {
  const { code, state, error, error_description: errorDescription } = req.query;

  try {
    if (error) {
      console.error(`GitHub authorization denied: ${error} — ${errorDescription || "no description"}`);
      return res.redirect(`${frontendUrl()}/dashboard?github=error&reason=${encodeURIComponent(error)}`);
    }

    if (typeof code !== "string" || !code) {
      throw new AppError("Missing GitHub authorization code.", 400, "MISSING_OAUTH_CODE");
    }

    const userId = await consumeOAuthState(state);
    const { accessToken, scopes } = await exchangeCodeForToken(code);
    const githubUser = await fetchGitHubUser(accessToken);
    await saveConnection(userId, { accessToken, scopes, user: githubUser });

    return res.redirect(`${frontendUrl()}/dashboard?github=connected`);
  } catch (err) {
    next(err);
  }
}

// GET /api/github/repos — safe repository fields for the connected account.
export async function reposHandler(req, res, next) {
  try {
    const accessToken = await getAccessToken(req.userId);
    const repositories = await fetchRepositories(accessToken);
    return sendSuccess(res, { repositories });
  } catch (err) {
    next(err);
  }
}

// POST /api/github/disconnect — removes the stored connection for this user.
export async function disconnectHandler(req, res, next) {
  try {
    await disconnectGitHub(req.userId);
    return sendSuccess(res, { connected: false, message: "GitHub disconnected." });
  } catch (err) {
    next(err);
  }
}

// GET /api/github/repos/:owner/:repo/workflows — GitHub Actions workflows for a
// repository linked to one of the caller's projects.
export async function workflowsHandler(req, res, next) {
  try {
    const data = await listRepositoryWorkflows(req.userId, req.params.owner, req.params.repo);
    return sendSuccess(res, data);
  } catch (err) {
    next(err);
  }
}

// GET /api/github/repos/:owner/:repo/runs — recent GitHub Actions runs (live
// from the GitHub API, owner-verified).
export async function runsHandler(req, res, next) {
  try {
    const data = await listRepositoryRuns(req.userId, req.params.owner, req.params.repo, {
      branch: req.query.branch,
      status: req.query.status,
      perPage: req.query.per_page,
      page: req.query.page,
    });
    return sendSuccess(res, data);
  } catch (err) {
    next(err);
  }
}

// POST /api/github/webhook — public endpoint authenticated by GitHub's HMAC
// signature over the raw request body. No app session is involved.
export async function webhookHandler(req, res, next) {
  try {
    const result = await handleGithubWebhook({
      rawBody: req.rawBody,
      signature: req.get("x-hub-signature-256"),
      deliveryId: req.get("x-github-delivery"),
      event: req.get("x-github-event"),
      payload: req.body,
    });
    return res.status(200).json({ success: true, data: result });
  } catch (err) {
    next(err);
  }
}
