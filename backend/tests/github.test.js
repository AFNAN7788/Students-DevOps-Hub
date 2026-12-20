import { jest } from "@jest/globals";
import {
  buildAuthorizeUrl,
  getCallbackUrl,
  exchangeCodeForToken,
  fetchRepositories,
  mapRepository,
  isGithubConfigured,
} from "../src/services/githubService.js";
import { encryptToken, decryptToken } from "../src/utils/tokenCrypto.js";

const ORIGINAL_ENV = { ...process.env };

function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => (typeof body === "string" ? body : JSON.stringify(body)),
  };
}

beforeEach(() => {
  process.env.GITHUB_CLIENT_ID = "test-client-id";
  process.env.GITHUB_CLIENT_SECRET = "test-client-secret";
  process.env.BACKEND_URL = "http://localhost:3000";
  process.env.GITHUB_TOKEN_SECRET = "unit-test-token-secret";
});

afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
  jest.restoreAllMocks();
  delete global.fetch;
});

describe("GitHub OAuth helpers", () => {
  it("builds the callback URL from BACKEND_URL", () => {
    expect(getCallbackUrl()).toBe("http://localhost:3000/api/github/callback");
    process.env.BACKEND_URL = "https://api.example.com/";
    expect(getCallbackUrl()).toBe("https://api.example.com/api/github/callback");
  });

  it("builds a GitHub authorize URL with state, scope, and redirect", () => {
    const url = new URL(buildAuthorizeUrl("a".repeat(64)));
    expect(url.origin + url.pathname).toBe("https://github.com/login/oauth/authorize");
    expect(url.searchParams.get("client_id")).toBe("test-client-id");
    expect(url.searchParams.get("state")).toBe("a".repeat(64));
    expect(url.searchParams.get("scope")).toBe("read:user user:email repo");
    expect(url.searchParams.get("redirect_uri")).toBe(
      "http://localhost:3000/api/github/callback"
    );
  });

  it("reports not configured when credentials are placeholders", () => {
    process.env.GITHUB_CLIENT_ID = "YOUR_GITHUB_CLIENT_ID";
    expect(isGithubConfigured()).toBe(false);
    expect(() => buildAuthorizeUrl("a".repeat(64))).toThrow(/not configured/i);
  });

  it("exchanges a code for a token with the expected request body", async () => {
    const fetchMock = jest.fn().mockResolvedValue(
      jsonResponse({ access_token: "gho_token", scope: "repo,read:user" })
    );
    global.fetch = fetchMock;

    const result = await exchangeCodeForToken("auth-code");

    expect(result).toEqual({ accessToken: "gho_token", scopes: "repo,read:user" });
    const [url, options] = fetchMock.mock.calls[0];
    expect(url).toBe("https://github.com/login/oauth/access_token");
    expect(options.method).toBe("POST");
    expect(options.headers.Accept).toBe("application/json");
    const body = JSON.parse(options.body);
    expect(body).toMatchObject({
      client_id: "test-client-id",
      client_secret: "test-client-secret",
      code: "auth-code",
      redirect_uri: "http://localhost:3000/api/github/callback",
    });
  });

  it("fails cleanly when GitHub returns no access token", async () => {
    global.fetch = jest.fn().mockResolvedValue(
      jsonResponse({ error: "bad_verification_code" })
    );

    await expect(exchangeCodeForToken("bad")).rejects.toMatchObject({
      code: "GITHUB_TOKEN_EXCHANGE_FAILED",
      statusCode: 502,
    });
  });

  it("requests repositories with the required GitHub headers and whitelists fields", async () => {
    const fetchMock = jest.fn().mockResolvedValue(
      jsonResponse([
        {
          id: 42,
          name: "demo",
          full_name: "student/demo",
          private: true,
          html_url: "https://github.com/student/demo",
          description: "Demo repository",
          default_branch: "main",
          language: "JavaScript",
          updated_at: "2026-01-01T00:00:00Z",
          owner: { email: "secret@example.com" },
          permissions: { admin: true },
        },
      ])
    );
    global.fetch = fetchMock;

    const repos = await fetchRepositories("gho_token");

    expect(repos).toHaveLength(1);
    expect(repos[0]).toEqual({
      id: 42,
      name: "demo",
      full_name: "student/demo",
      private: true,
      html_url: "https://github.com/student/demo",
      description: "Demo repository",
      default_branch: "main",
      language: "JavaScript",
      updated_at: "2026-01-01T00:00:00Z",
    });
    expect(repos[0]).not.toHaveProperty("owner");
    expect(repos[0]).not.toHaveProperty("permissions");

    const [url, options] = fetchMock.mock.calls[0];
    expect(url).toContain("/user/repos?sort=updated&per_page=100");
    expect(options.headers.Authorization).toBe("Bearer gho_token");
    expect(options.headers.Accept).toBe("application/vnd.github+json");
    expect(options.headers["X-GitHub-Api-Version"]).toBe("2022-11-28");
  });

  it("maps a repository to safe display fields only", () => {
    const mapped = mapRepository({
      id: 1,
      name: "repo",
      full_name: "user/repo",
      private: false,
      html_url: "https://github.com/user/repo",
      description: null,
      default_branch: "main",
      language: null,
      updated_at: "2026-01-01T00:00:00Z",
      extra: "should not leak",
    });
    expect(mapped).not.toHaveProperty("extra");
    expect(mapped.description).toBeNull();
  });
});

describe("GitHub token encryption", () => {
  it("round-trips the token through AES-256-GCM", () => {
    const token = "gho_very-secret-token";
    const payload = encryptToken(token);
    expect(payload).not.toContain(token);
    expect(payload.startsWith("v1.")).toBe(true);
    expect(decryptToken(payload)).toBe(token);
  });

  it("rejects a tampered token payload", () => {
    const payload = encryptToken("gho_very-secret-token");
    const parts = payload.split(".");
    parts[3] = Buffer.from("tampered").toString("base64url");
    expect(() => decryptToken(parts.join("."))).toThrow(/could not be decrypted|malformed/i);
  });

  it("requires a token encryption secret", () => {
    delete process.env.GITHUB_TOKEN_SECRET;
    delete process.env.SESSION_SECRET;
    delete process.env.SUPABASE_SERVICE_KEY;
    expect(() => encryptToken("gho_x")).toThrow(/not configured/i);
  });
});
