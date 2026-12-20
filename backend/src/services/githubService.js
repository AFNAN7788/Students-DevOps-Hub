// GitHub OAuth + REST integration.
//
// Tokens are kept server-side only: the OAuth access token is encrypted with
// AES-256-GCM (see utils/tokenCrypto.js) and stored against the app user. The
// API never returns it — /status only exposes the public GitHub profile.
import { randomBytes } from "node:crypto";
import { prisma } from "../config/prisma.js";
import { AppError } from "../utils/errors.js";
import { encryptToken, decryptToken } from "../utils/tokenCrypto.js";

const AUTHORIZE_URL = "https://github.com/login/oauth/authorize";
const TOKEN_URL = "https://github.com/login/oauth/access_token";
const API_BASE = "https://api.github.com";

export const GITHUB_SCOPES = "read:user user:email repo";
const STATE_TTL_MS = 10 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 15000;

function githubHeaders(accessToken) {
  return {
    Authorization: `Bearer ${accessToken}`,
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "student-devops-hub",
  };
}

function placeholder(value) {
  return !value || /^YOUR_|^replace-with/i.test(value);
}

export function isGithubConfigured() {
  return !placeholder(process.env.GITHUB_CLIENT_ID) && !placeholder(process.env.GITHUB_CLIENT_SECRET);
}

function requireGitHubConfig() {
  if (!isGithubConfigured()) {
    throw new AppError(
      "GitHub integration is not configured. Add GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET to backend/.env and restart the server.",
      503,
      "GITHUB_NOT_CONFIGURED"
    );
  }
  return {
    clientId: process.env.GITHUB_CLIENT_ID,
    clientSecret: process.env.GITHUB_CLIENT_SECRET,
  };
}

export function getCallbackUrl() {
  const base = process.env.BACKEND_URL || `http://localhost:${process.env.PORT || 3000}`;
  return `${base.replace(/\/+$/, "")}/api/github/callback`;
}

export function buildAuthorizeUrl(state) {
  const { clientId } = requireGitHubConfig();
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: getCallbackUrl(),
    scope: GITHUB_SCOPES,
    state,
    allow_signup: "true",
  });
  return `${AUTHORIZE_URL}?${params.toString()}`;
}

export async function githubRequest(url, options = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  try {
    const response = await fetch(url, { ...options, signal: controller.signal });
    const text = await response.text();
    let data = null;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = null;
      }
    }

    if (!response.ok) {
      const headers = response.headers;
      const remaining = headers?.get?.("x-ratelimit-remaining");
      const retryAfter = headers?.get?.("retry-after");
      console.error(
        `GitHub API error: ${response.status} ${options.method || "GET"} ${url} — ${data?.message || "no message"}`
      );

      if (response.status === 429 || (response.status === 403 && remaining === "0")) {
        const retrySeconds = Number.parseInt(retryAfter || headers?.get?.("x-ratelimit-reset") || "60", 10);
        throw new AppError(
          "GitHub API rate limit reached. Please try again shortly.",
          429,
          "GITHUB_RATE_LIMITED",
          { retryAfterSeconds: Number.isFinite(retrySeconds) ? Math.min(Math.max(retrySeconds, 1), 3600) : 60 }
        );
      }

      if (response.status === 401) {
        // 401 is reserved for this app's own session. GitHub token problems are
        // reported as 409 so the frontend asks the user to reconnect GitHub
        // instead of logging them out.
        throw new AppError(
          "GitHub authorization expired or was revoked. Please reconnect GitHub.",
          409,
          "GITHUB_RECONNECT_REQUIRED"
        );
      }

      if (response.status === 404) {
        throw new AppError(
          "The GitHub repository or workflow was not found, or your GitHub account cannot access it.",
          404,
          "GITHUB_RESOURCE_NOT_FOUND"
        );
      }

      const statusCode = response.status === 403 ? 403 : 502;
      throw new AppError(
        "GitHub rejected the request. Please try again or reconnect GitHub.",
        statusCode,
        response.status === 403 ? "GITHUB_FORBIDDEN" : "GITHUB_API_ERROR",
        { status: response.status }
      );
    }

    return data;
  } catch (err) {
    if (err instanceof AppError) throw err;
    console.error(`GitHub request failed: ${options.method || "GET"} ${url} — ${err.message}`);
    throw new AppError(
      "Could not reach GitHub. Check your connection and try again.",
      502,
      "GITHUB_API_UNREACHABLE"
    );
  } finally {
    clearTimeout(timer);
  }
}

export async function createOAuthState(userId) {
  // Opportunistic cleanup so expired, abandoned states do not pile up.
  await prisma.githubOAuthState.deleteMany({ where: { expires_at: { lt: new Date() } } });

  const state = randomBytes(32).toString("hex");
  await prisma.githubOAuthState.create({
    data: {
      state,
      user_id: userId,
      expires_at: new Date(Date.now() + STATE_TTL_MS),
    },
  });
  return state;
}

export async function consumeOAuthState(state) {
  if (typeof state !== "string" || !/^[a-f0-9]{64}$/i.test(state)) {
    throw new AppError("Invalid or missing OAuth state.", 400, "INVALID_OAUTH_STATE");
  }

  const row = await prisma.githubOAuthState.findUnique({ where: { state } });
  if (!row) {
    throw new AppError("Invalid or expired OAuth state. Please start again.", 400, "INVALID_OAUTH_STATE");
  }

  // Single use: delete before any further work.
  await prisma.githubOAuthState.delete({ where: { state } }).catch(() => {});

  if (row.expires_at.getTime() < Date.now()) {
    throw new AppError("OAuth state expired. Please start again.", 400, "OAUTH_STATE_EXPIRED");
  }

  return row.user_id;
}

export async function exchangeCodeForToken(code) {
  const { clientId, clientSecret } = requireGitHubConfig();

  const data = await githubRequest(TOKEN_URL, {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/json" },
    body: JSON.stringify({
      client_id: clientId,
      client_secret: clientSecret,
      code,
      redirect_uri: getCallbackUrl(),
    }),
  });

  if (!data?.access_token) {
    const reason = data?.error_description || data?.error || "no access token returned";
    console.error(`GitHub token exchange failed: ${reason}`);
    throw new AppError(
      "GitHub authorization failed. Please try connecting again.",
      502,
      "GITHUB_TOKEN_EXCHANGE_FAILED"
    );
  }

  return { accessToken: data.access_token, scopes: data.scope ?? null };
}

export async function fetchGitHubUser(accessToken) {
  const user = await githubRequest(`${API_BASE}/user`, {
    headers: githubHeaders(accessToken),
  });

  if (!user?.id || !user?.login) {
    throw new AppError("GitHub did not return a valid user profile.", 502, "GITHUB_USER_FETCH_FAILED");
  }

  return {
    id: String(user.id),
    login: user.login,
    name: user.name ?? null,
    avatar_url: user.avatar_url ?? null,
    html_url: user.html_url ?? `https://github.com/${user.login}`,
  };
}

export function mapRepository(repo) {
  return {
    id: repo.id,
    name: repo.name,
    full_name: repo.full_name,
    private: Boolean(repo.private),
    html_url: repo.html_url,
    description: repo.description ?? null,
    default_branch: repo.default_branch ?? null,
    language: repo.language ?? null,
    updated_at: repo.updated_at ?? null,
  };
}

export async function fetchRepositories(accessToken) {
  const repos = await githubRequest(
    `${API_BASE}/user/repos?sort=updated&per_page=100&affiliation=owner,collaborator,organization_member`,
    { headers: githubHeaders(accessToken) }
  );

  if (!Array.isArray(repos)) {
    throw new AppError("Unexpected response from GitHub.", 502, "GITHUB_REPOS_FETCH_FAILED");
  }

  // Only safe, display-oriented fields leave the backend.
  return repos.map(mapRepository);
}

export async function saveConnection(userId, { accessToken, scopes, user }) {
  const data = {
    github_id: user.id,
    login: user.login,
    name: user.name ?? null,
    avatar_url: user.avatar_url ?? null,
    html_url: user.html_url ?? null,
    access_token: encryptToken(accessToken),
    scopes: scopes ?? null,
  };

  return prisma.githubConnection.upsert({
    where: { user_id: userId },
    update: data,
    create: { user_id: userId, ...data },
  });
}

export async function getConnection(userId) {
  return prisma.githubConnection.findUnique({ where: { user_id: userId } });
}

export async function getConnectionStatus(userId) {
  const connection = await getConnection(userId);
  if (!connection) {
    return { connected: false, user: null };
  }

  return {
    connected: true,
    user: {
      id: connection.github_id,
      login: connection.login,
      name: connection.name ?? null,
      avatar_url: connection.avatar_url ?? null,
      html_url: connection.html_url ?? null,
    },
    scopes: connection.scopes ?? null,
    connected_at: connection.connected_at,
  };
}

export async function getAccessToken(userId) {
  const connection = await getConnection(userId);
  if (!connection) {
    // 409 (not 401) — the app session is still valid, only GitHub is missing.
    // A 401 here would make the frontend log the user out.
    throw new AppError(
      "GitHub is not connected for this account. Connect GitHub to load repositories and pipelines.",
      409,
      "GITHUB_NOT_CONNECTED"
    );
  }
  return decryptToken(connection.access_token);
}

export async function disconnectGitHub(userId) {
  await prisma.githubConnection.deleteMany({ where: { user_id: userId } });
}
