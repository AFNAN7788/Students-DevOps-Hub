# Student DevOps Hub

A modern SaaS dashboard where students register software projects and monitor CI/CD builds, automated tests, deployments, and application health from one place. The frontend is fully wired to a real backend: **Node.js + Express + Prisma + Supabase Postgres, with authentication provided by Supabase Auth (email/password).**

## Architecture

- **Frontend**: React 18 + Vite, Tailwind CSS, React Router 6, Lucide React, Axios; served by Nginx in Docker
- **Backend**: Node.js 22 LTS in Docker (ESM), Express 4, Prisma 5 ORM, Supabase PostgreSQL, Supabase Auth (`@supabase/supabase-js`)
- **Containers**: Docker multi-stage images + root `docker-compose.yml` (frontend Nginx proxies `/api` to the internal backend service)
- **Layout**: Separate `frontend/` and `backend/` folders, plus Docker files at the root and per app

```
Students-DevOps-Hub/
├── .github/workflows/
│   ├── ci.yml                            # CI: frontend lint/build, backend prisma/syntax/tests, Docker compose + image builds
│   └── cd.yml                            # CD: gated on successful CI; optional registry publish + SSH Docker deploy
├── docs/CI_CD.md                         # CI/CD, webhook, deployment setup and limitations
├── docker-compose.yml                    # frontend + backend services, health checks, internal network
├── .env.example                          # Docker Compose env template (copy to .env at repo root)
├── backend/
│   ├── Dockerfile                        # Node 22 multi-stage production image (Prisma Client, no dev deps)
│   ├── .dockerignore
│   ├── package.json
│   ├── .env.example                      # local dev env template (copy to backend/.env)
│   ├── prisma/
│   │   ├── schema.prisma                 # User / Project / PipelineRun / TestReport / Deployment / GithubConnection / GithubOAuthState / GithubWebhookDelivery
│   │   ├── migrations/                   # SQL migrations (apply with prisma migrate deploy)
│   │   └── sql/
│   │       ├── profile-trigger.sql       # auth.users → "User" profile sync triggers
│   │       └── rls.sql                   # Row Level Security policies
│   ├── scripts/summarize-jest.mjs        # Jest JSON → compact test-report summary for CI artifact
│   ├── src/
│   │   ├── server.js                     # boot + graceful shutdown
│   │   ├── app.js                        # middleware, single /api/health, raw-body capture, routers
│   │   ├── config/                       # prisma.js, supabase.js (clients, token verify + cache)
│   │   ├── routes/                       # auth.js, profile.js, projects.js, github.js, pipelines.js
│   │   ├── controllers/                  # authController, profileController, projectController, githubController, pipelineController
│   │   ├── services/                     # authService, projectService, githubService, githubWorkflowService, pipelineService, webhookService
│   │   ├── middleware/                   # auth.js (authenticate), validate.js (Joi)
│   │   ├── utils/                        # errors.js, tokenCrypto.js (AES-256-GCM), webhookSignature.js (HMAC-SHA256)
│   │   └── tests.js helpers             # (tests live in backend/tests/)
│   └── tests/
│       ├── unit.test.js                  # offline: envelopes, error mapping, Joi schemas
│       ├── api.test.js                   # live auth + CRUD + guards
│       ├── ownership.test.js             # live cross-user authorization + safety
│       ├── github.test.js                # offline: OAuth URL/state, encrypted-token storage, repo whitelist
│       ├── pipelines.test.js             # offline: run/status mapping, test summary/zip, webhook signature + route guards
│       └── pipelines.integration.test.js # live: signed webhooks, dedupe, ownership isolation, sync, test reports
├── frontend/
│   ├── Dockerfile                        # Node 22 Vite build → Nginx production image
│   ├── nginx.conf                        # SPA fallback, security headers, /api reverse proxy
│   ├── .dockerignore
│   ├── package.json
│   ├── .env.example                      # VITE_API_BASE (local dev vs Docker)
│   ├── vite.config.js, tailwind.config.js
│   └── src/
│       ├── App.jsx                       # route map + protected/public-only routes + error boundary
│       ├── api/
│       │   ├── client.js                 # THE service layer: axios + envelope unwrap + authApi/projectApi/githubApi/pipelineApi
│       │   └── session.js                # single owner of access/refresh token storage
│       ├── hooks/                        # useAuth.jsx (AuthProvider), useApi.js
│       ├── pages/                        # Landing, Login, Signup, ForgotPassword, ResetPassword,
│       │                                 # VerifyEmail, Dashboard, MyProjects, AddProject, EditProject,
│       │                                 # ProjectDetail, PipelineDetail, Settings, NotFound
│       ├── utils/pipelines.js            # status labels + duration/date formatting
│       └── components/                   # layout/, ui/, forms/ProjectForm, GitHubConnect, PipelinesPanel, ErrorBoundary
└── README.md
```

## API (implemented in `backend/`)

| Method | Endpoint                        | Auth | Notes |
| ------ | ------------------------------- | ---- | ----- |
| GET    | `/api/health`                    | No   | Checks DB connectivity (`SELECT 1`); `200 service: ok` or `503 SERVICE_UNAVAILABLE` |
| POST   | `/api/auth/signup`               | No   | Supabase Auth signup + profile row; returns `tokens` **or** `needsEmailVerification: true` |
| POST   | `/api/auth/login`                | No   | Returns `{ user, tokens: { access_token, refresh_token } }`; **403 `EMAIL_NOT_VERIFIED`** before confirmation |
| POST   | `/api/auth/refresh`              | No   | Refresh-token grant; returns new `{ user, tokens }` |
| POST   | `/api/auth/logout`               | Yes  | Ends the local Supabase session |
| POST   | `/api/auth/change-password`      | Yes  | Validates current password, then `updateUser({ password })` |
| POST   | `/api/auth/forgot-password`      | No   | `resetPasswordForEmail(email, { redirectTo: CLIENT_URL + '/reset-password' })` — never reveals account existence |
| POST   | `/api/auth/reset-password`       | No   | Tokens from the recovery link hash; sets the new password |
| POST   | `/api/auth/resend-verification`  | No   | Re-sends the signup verification email |
| GET    | `/api/profile`                    | Yes  | Session-derived profile (creates the row if missing) |
| PATCH  | `/api/profile`                    | Yes  | Update `name` / `avatar_url` only |
| GET    | `/api/projects/dashboard`         | Yes  | `{ stats, recentProjects, recentPipelines, recentDeployments }` |
| POST   | `/api/projects`                   | Yes  | Create; **201** |
| GET    | `/api/projects`                   | Yes  | `{ items, pagination: { page, limit, total, totalPages } }`; search / filter / sort |
| GET    | `/api/projects/:id`               | Yes  | Includes recent pipelines (each with `test_reports`, `deployments`), top-level `test_reports`/`deployments`, and `_counts` |
| PATCH  | `/api/projects/:id`               | Yes  | Update |
| DELETE | `/api/projects/:id`               | Yes  | Delete |
| GET    | `/api/projects/:id/pipelines`     | Yes  | Paginated pipeline history |
| GET    | `/api/projects/:id/tests`         | Yes  | Test report views |
| GET    | `/api/projects/:id/deployments`   | Yes  | Paginated deployments |
| GET    | `/api/github/status`              | Yes  | `{ connected, user, scopes?, connected_at }` or `{ connected: false, user: null }` — never the token |
| GET    | `/api/github/connect`             | Yes  | Returns `{ url }` — the GitHub OAuth authorize URL (single-use `state` stored in DB, 10-min TTL) |
| GET    | `/api/github/callback`            | No   | GitHub's redirect target; validates `state`, exchanges `code`, stores the token encrypted, then redirects to `/dashboard?github=connected` |
| GET    | `/api/github/repos`               | Yes  | Proxied GitHub `/user/repos` (owner/collaborator/org, 100 latest by update); safe fields only |
| POST   | `/api/github/disconnect`          | Yes  | Deletes the stored connection for this user |
| GET    | `/api/github/repos/:owner/:repo/workflows` | Yes | GitHub Actions workflows for a repository linked to one of the caller's projects |
| GET    | `/api/github/repos/:owner/:repo/runs` | Yes | GitHub Actions runs for a linked repository (`branch`, `status`, `per_page`, `page`) |
| POST   | `/api/github/webhook`             | No (HMAC) | GitHub webhook endpoint; verifies `X-Hub-Signature-256` on the raw body, dedupes `X-GitHub-Delivery`, processes `workflow_run` |
| GET    | `/api/pipelines`                  | Yes  | Owner-scoped pipeline history + overview counters (`projectId`, `status`, `conclusion`, `branch` filters) |
| POST   | `/api/pipelines/sync`             | Yes  | Pulls recent GitHub Actions runs for the caller's linked repositories and upserts them |
| GET    | `/api/pipelines/:id`              | Yes  | Run detail with project, test reports, deployments; 404 for unknown/unowned |

**Conventions**

- Every response is an envelope: success `{ "success": true, "data": { ... } }`, failure `{ "success": false, "error": { "code", "message", "details?" } }`.
- Every `/api/projects` request requires `Authorization: Bearer <access_token>`; tokens are verified with `supabase.auth.getUser()` and cached for 60 s.
- Malformed `:id` (not a UUID) → **400 VALIDATION_ERROR**; valid-but-not-owned (or absent) → **404 PROJECT_NOT_FOUND** (no 403 information leak).
- Pagination defaults: 12 (projects), 20 (pipelines/deployments); max 50.
- CORS allows only `CLIENT_URL` (+ `http://localhost:5173` in dev). Helmet, morgan, 1 MB JSON body limit retained.
- Pipeline runs are ingested from GitHub Actions via the `workflow_run` webhook and `POST /api/pipelines/sync`; test reports are ingested from the CI `test-reports` artifact. Deployments remain read-only until CD is configured. See `docs/CI_CD.md`.

## GitHub OAuth integration (Phase 1)

The dashboard has a "GitHub integration" card that drives the full OAuth flow. Manual setup:

1. Create an OAuth App at <https://github.com/settings/developers>:
   - Application name: `Student DevOps Hub`
   - Homepage URL: `http://localhost:5173`
   - Authorization callback URL (must match exactly): `http://localhost:3000/api/github/callback`
2. Fill `backend/.env`:
   - `GITHUB_CLIENT_ID` / `GITHUB_CLIENT_SECRET` — from the OAuth App
   - `BACKEND_URL="http://localhost:3000"` (already set)
   - `GITHUB_TOKEN_SECRET` — random 32-byte hex (already generated; regenerate with `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`)
3. Restart the backend.

**Security**

- The GitHub access token never reaches the browser. `/status` returns only the public profile; `/repos` is proxied server-side with a field whitelist.
- Tokens are stored encrypted at rest (AES-256-GCM, key = SHA-256 of `GITHUB_TOKEN_SECRET`), one row per user (`GithubConnection`).
- The OAuth `state` is stored single-use in the `GithubOAuthState` table (10-minute TTL) and deleted at the callback start — CSRF + replay protection.
- GitHub scopes: `read:user user:email repo`.

**Deliberate deviations from the original spec** (to preserve the existing architecture): the backend stays on port 3000 (no separate 5000 server); no `express-session` — the app is JWT-based, so `/connect` is an authenticated API call that returns the authorize URL (browser navigation cannot send the Bearer header); the UI uses the existing dark-theme components instead of white cards; the new tables have RLS enabled (owner-read on `GithubConnection`, state rows service-role only).

Manual testing performed: `curl` checks (401 no-token, 400 missing/bogus state, 503 GITHUB_NOT_CONFIGURED, fake-token repos 502, disconnect 200), 10 unit tests for the new code, and a full browser pass (6/6) for connect/disconnect/error states.

## CI/CD & pipeline monitoring (Phase 2)

Full setup, deployment gate details, and limitations are in [`docs/CI_CD.md`](docs/CI_CD.md).

**GitHub Actions workflows**

- `.github/workflows/ci.yml` — push/PR to `main` + manual dispatch; Node 22. Runs frontend `npm ci` → `npm run lint` → optional test script (logged as skipped when absent) → `npm run build` and uploads `frontend-dist`; backend `npm ci` → `prisma generate` → `prisma validate` → `node --check` → Jest with `test-reports` summary artifact; plus a `docker` job that validates `docker compose config` and builds both images (Phase 3); final summary job writes `ci-metadata.json`.
- `.github/workflows/cd.yml` — triggered by a completed `CI` run on `main` or manual dispatch. Preflight verifies CI succeeded from a main push/manual run, then requires `vars.DEPLOY_ENABLED=true` plus `DEPLOY_HOST`, `DEPLOY_USER`, `DEPLOY_SSH_KEY`, `DEPLOY_COMMAND` (optional `DEPLOY_KNOWN_HOSTS` secret, `DEPLOY_PORT` variable). Without a configured hosting target the deploy job is skipped with a notice — **no deployment has been executed yet** and no fake deployment is shown.

**Backend webhook + pipeline APIs**

- `POST /api/github/webhook` is public but authenticated by GitHub's HMAC-SHA256 signature over the raw request body (`GITHUB_WEBHOOK_SECRET`). `X-GitHub-Delivery` dedupes deliveries via `GithubWebhookDelivery`; invalid signatures return `401 INVALID_WEBHOOK_SIGNATURE`; processing failures remove the delivery row so retries work.
- `workflow_run` upserts `PipelineRun` rows for every project linked to that repository (new columns: `workflow_name`, `workflow_id`, `run_number`, `run_attempt`, `conclusion`, `event`, `repository_full_name`, `updated_at`; unique key is now `(project_id, github_run_id)`). Completed runs ingest a `test-reports*` artifact zip containing `summary.json` into `TestReport`.
- `GET /api/pipelines` (history + counters), `GET /api/pipelines/:id`, `POST /api/pipelines/sync`; `GET /api/github/repos/:owner/:repo/workflows` and `/runs`. All owner-scoped, repo-link verified, and token-safe.
- Status mapping: `pending` = Queued, `running` = In progress, `success`, `failed`, `cancelled`, `skipped`.

**Frontend**

- Dashboard "CI/CD pipelines" panel with overview counters, history table, loading/empty/error states, status badges and Refresh (sync + reload).
- `/pipelines/:id` detail page with run summary, source, timing, test results, deployments, GitHub link, and 404 state.
- Project detail pipelines table links to run details and shows workflow/trigger labels.

**Database**

- Migration `20261219000000_add_github_actions_pipelines` applied; additive and data-preserving.
- RLS: `backend/prisma/sql/rls.sql` enables RLS on all 6 tables including `GithubWebhookDelivery` (server-only, no policies).

**Setup quick start** (details in `docs/CI_CD.md`):

1. Add `GITHUB_WEBHOOK_SECRET` to `backend/.env` (generate with `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`).
2. In GitHub repo → *Settings → Webhooks*: Payload URL `https://<public-backend>/api/github/webhook` (use a cloudflared/ngrok tunnel for localhost:3000), content type `application/json`, same secret, event "Workflow runs" (optionally "Workflow jobs"/"Pushes").
3. Push workflows to `main`, connect GitHub OAuth, link a project's `repo_owner`/`repo_name`, run the workflow, then click Refresh or wait for the webhook.
4. For CD later, choose a hosting provider and configure the deployment environment/secrets listed in `docs/CI_CD.md`.

## Docker & production deployment (Phase 3)

Phase 3 containerizes the existing frontend and backend without changing the
application architecture. Supabase PostgreSQL remains the database (no local
PostgreSQL container is created), Prisma remains the ORM, and Supabase Auth +
GitHub OAuth/tokens stay on the backend only.

### Docker installation requirements

- **Docker Desktop** on Windows/macOS (with Linux containers enabled), or
  **Docker Engine + Compose plugin v2** on Linux.
- Docker Compose command is `docker compose` (v2).
- ~4 GB free disk space for images/build cache.
- Existing Supabase project + `backend/.env` values (or a production Supabase
  project) and internet access.

Check installation:

```bash
docker --version
docker compose version
docker info
```

### Docker architecture

```
Browser
  │  http(s)://<host>:8080  (local)  or  https://<domain>  (production, via TLS proxy)
  ▼
┌──────────────────────────────┐      internal Docker network (sdh)      ┌──────────────────────────────┐
│ frontend container           │      /api/* proxied by Nginx            │ backend container            │
│ Nginx :80                    │ ──────────────────────────────────────► │ Node 22 + Express :3000      │
│ - serves Vite dist (SPA)     │      http://backend:3000/api/...        │ - Prisma Client              │
│ - React Router fallback      │                                         │ - Supabase Auth / GitHub API │
│ - security headers + gzip    │                                         │ - webhook HMAC verification  │
│ - /healthz                   │                                         │ - /api/health (DB SELECT 1)  │
└──────────────────────────────┘                                         └──────────────┬───────────────┘
                                                                                        │ TLS (DATABASE_URL)
                                                                                        ▼
                                                                           Supabase PostgreSQL + Supabase Auth
```

- Only the frontend port is published on the host; the backend is
  `expose`-only on the private Compose network (`3000/tcp`, no host port).
- The frontend is built with `VITE_API_BASE=/api`, so the browser calls the
  same origin and Nginx forwards `/api/*` to `http://backend:3000`. Nginx
  resolves `backend` at request time via Docker DNS (`resolver 127.0.0.11`),
  so recreating the backend container with a new IP does not break the proxy.
- Both services have health checks (`/api/health` for backend, `/healthz` for
  frontend), `restart: unless-stopped`, log rotation, and no persistent
  volumes (the app is stateless; data lives in Supabase).
- Frontend image is multi-stage (`node:22-bookworm-slim` build →
  `nginx:1.27-alpine` runtime). Backend image is multi-stage
  (`node:22-bookworm-slim`, production deps only, Prisma Client generated at
  build time, runs as non-root `node` user). Node 22+ is required because the
  installed Supabase client uses native `WebSocket` for auth requests.

### Environment setup (Docker Compose)

Docker Compose reads a root `.env` file (gitignored). Local non-Docker dev
still uses `backend/.env` and `frontend/.env`.

```bash
cp .env.example .env
# edit .env and fill in the real values
```

Never commit `.env`; `.gitignore` ignores `.env`, `.env.*` (except
`.env.example`), `node_modules/`, `dist/`, logs, and `backend/test-results/`.
The frontend build only receives `VITE_API_BASE` (public `/api`), never
Supabase service keys, database URLs, or GitHub secrets.

Root `.env` variables:

| Variable | Purpose / example |
| --- | --- |
| `CLIENT_URL` | Public frontend origin for CORS + password-reset links. Local Docker: `http://localhost:8080`; production: `https://your-domain` |
| `BACKEND_URL` | Public API base used to build the GitHub OAuth callback. With the bundled Nginx proxy this is the same origin as `CLIENT_URL`; callback URL = `${BACKEND_URL}/api/github/callback` |
| `FRONTEND_BIND` | Host interface for the frontend port; `127.0.0.1` (default, safe behind a local reverse proxy) or `0.0.0.0` to expose directly |
| `FRONTEND_PORT` | Host port mapped to Nginx `80` (default `8080`) |
| `VITE_API_BASE` | Build arg baked into the frontend; keep `/api` for the bundled Nginx proxy |
| `NODE_ENV` / `PORT` | Forced inside Compose (`production`, `3000`) |
| `DATABASE_URL` | Runtime Supabase PostgreSQL connection (session/transaction pooler with SSL) |
| `DIRECT_URL` | Direct non-pooled connection used by Prisma migrations |
| `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_KEY` | Supabase project URL + keys (service key stays server-side only) |
| `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` | GitHub OAuth App credentials |
| `GITHUB_TOKEN_SECRET` | Random secret encrypting stored GitHub tokens (AES-256-GCM) |
| `GITHUB_WEBHOOK_SECRET` | Shared HMAC-SHA256 secret matching GitHub repository webhook |
| `BACKEND_IMAGE` / `FRONTEND_IMAGE` (optional) | Image overrides used by CD for registry-published SHA tags |

### Build & run with Docker Compose

From the repository root:

```bash
docker compose config           # validate compose + .env interpolation
docker compose build            # build backend + frontend images
docker compose up -d            # start in background
docker compose ps               # STATUS should show both containers (healthy)
docker compose logs -f backend  # or: docker compose logs -f
```

Open <http://localhost:8080>. Useful health URLs:

- Frontend liveness: <http://localhost:8080/healthz> → `200 ok`
- Backend + database via Nginx proxy: <http://localhost:8080/api/health> →
  `200 { "success": true, "data": { "status": "ok", "database": "connected", ... } }`

Other commands:

```bash
docker compose stop                 # stop without removing containers
docker compose restart              # restart both services
docker compose down                 # stop + remove containers/network (no volumes used)
docker compose up -d --build        # rebuild after code changes
docker compose up -d --force-recreate backend   # recreate only backend
```

Port conflicts: local dev servers on `5173`/`3000` do not conflict with the
Docker default (`8080`), but if `8080` is busy set another `FRONTEND_PORT` in
root `.env`. The backend has no host port, so host `3000` can still run the
local dev backend if needed.

### CI/CD integration (Phase 3)

`.github/workflows/ci.yml` now has a `docker` job that:

1. copies `.env.example` to `.env` (placeholder values only) and runs
   `docker compose config --quiet`;
2. builds the backend image tagged with `${GITHUB_SHA}` + `:ci`;
3. builds the frontend image with `VITE_API_BASE=/api`, tagged with
   `${GITHUB_SHA}` + `:ci`;
4. is included in `ci-summary` (CI fails if Docker validation fails).

`.github/workflows/cd.yml` keeps the Phase 2 gate and adds:

- **Optional registry publishing** (`publish` job): only runs when repository
  variable `CONTAINER_REGISTRY` (e.g. `ghcr.io/<owner>`) and secrets
  `REGISTRY_USERNAME` + `REGISTRY_PASSWORD` exist. Builds and pushes
  `<registry>/student-devops-hub-backend:<sha>` and
  `<registry>/student-devops-hub-frontend:<sha>`, plus `:latest`. Requires
  `packages: write` only on this job. Without registry config it is skipped
  with a notice — nothing is faked.
- **Deploy after Docker validation**: `deploy` runs only when CI (including
  Docker build validation) succeeded and, if publishing was enabled, the
  `publish` job succeeded. It still requires `DEPLOY_ENABLED=true` +
  `DEPLOY_HOST`, `DEPLOY_USER`, `DEPLOY_SSH_KEY`, `DEPLOY_COMMAND` (optional
  `DEPLOY_KNOWN_HOSTS`, `DEPLOY_PORT`). The remote command receives
  `DEPLOY_SHA`, plus `BACKEND_IMAGE`/`FRONTEND_IMAGE` when images were pushed.

See [`docs/CI_CD.md`](docs/CI_CD.md) for the deploy command template. Until a
server and those secrets are configured, CD skips deployment and the dashboard
never shows a fake deployment.

### Production deployment (Docker on a VPS)

**Current status: not publicly deployed yet.** No hosting server/account,
domain, or registry credentials are configured in this repository, so actual
deployment is blocked on external infrastructure. The configuration below is
ready to use once those are provided.

Recommended target: a Docker-capable Linux VPS (Ubuntu 22.04/24.04 or similar)
with SSH access, a domain pointing to its public IP, and Caddy or Nginx on the
host for HTTPS. (Render/Railway/Fly.io or a cloud VM with Docker work too, but
require their own credentials/setup.)

1. **Provision the server** and install Docker Engine + Compose plugin.
2. **DNS:** create an `A` (and `AAAA` if IPv6) record for your domain pointing
   to the server IP. Open only ports `22`, `80`, `443` in the firewall.
3. **Clone the repo** on the server, e.g. `/opt/student-devops-hub`.
4. **Create root `.env`** from `.env.example` with production values:
   - `CLIENT_URL=https://your-domain`
   - `BACKEND_URL=https://your-domain`
   - `FRONTEND_BIND=127.0.0.1`, `FRONTEND_PORT=8080`
   - `VITE_API_BASE=/api`
   - real `DATABASE_URL`, `DIRECT_URL`, `SUPABASE_*`, `GITHUB_*` values
5. **Run migrations + start containers:**
   ```bash
   docker compose pull        # if using published images
   docker compose run --rm backend npx prisma migrate deploy
   docker compose up -d
   docker compose ps
   curl -fsS http://127.0.0.1:8080/api/health
   ```
   Existing development DB migrations are already applied; this step is for a
   fresh production Supabase project (also apply `backend/prisma/sql/*.sql`
   per the backend setup section).
6. **HTTPS reverse proxy** (example with Caddy on the host):
   ```caddyfile
   your-domain.example {
       encode zstd gzip
       reverse_proxy 127.0.0.1:8080
   }
   ```
   Caddy obtains/renews Let's Encrypt certificates automatically. With Nginx,
   terminate TLS and `proxy_pass http://127.0.0.1:8080;` with the usual
   `X-Forwarded-*` headers.
7. **Update external settings to the public URLs:**
   - GitHub OAuth App → Authorization callback URL:
     `https://your-domain/api/github/callback`; Homepage URL:
     `https://your-domain`
   - GitHub repository webhook → Payload URL:
     `https://your-domain/api/github/webhook` (same
     `GITHUB_WEBHOOK_SECRET`, content type `application/json`, event
     `Workflow runs`). Ngrok is no longer needed once the app is deployed.
   - Supabase Auth → Site URL / redirect allowlist:
     `https://your-domain/**` (password reset uses
     `${CLIENT_URL}/reset-password`).
8. **Configure GitHub Actions CD** (repo Settings → Environments/Variables/
   Secrets): create `production` (and optional `staging`) environment with
   reviewers; set `DEPLOY_ENABLED=true`, `DEPLOY_HOST`, `DEPLOY_USER`,
   `DEPLOY_SSH_KEY`, `DEPLOY_COMMAND`, optionally `DEPLOY_KNOWN_HOSTS` /
   `DEPLOY_PORT`; optionally `CONTAINER_REGISTRY` + `REGISTRY_USERNAME` +
   `REGISTRY_PASSWORD` for registry publishing. If the GHCR package is
   private, log the server in once (`docker login ghcr.io`). Use the Docker
   `DEPLOY_COMMAND` template in `docs/CI_CD.md`.
9. **Verify after deployment:** `https://your-domain` loads, `/api/health`
   reports `database: "connected"`, login works, GitHub OAuth connects,
   webhook ping succeeds, a pushed commit completes CI → CD and updates the
   dashboard.

### Local Docker verification (executed 2026-12-31)

- `docker compose config --quiet` → exit `0`
- `docker compose build` → both images built successfully
  (`student-devops-hub-backend:local`, `student-devops-hub-frontend:local`)
- `docker compose up -d` → backend healthy (internal `3000/tcp` only),
  frontend healthy (`127.0.0.1:8080->80/tcp`)
- `GET http://localhost:8080/api/health` → `200`, `database: "connected"`
  (backend → Supabase PostgreSQL via Prisma works)
- `GET /healthz` → `200 ok`; `GET /` and deep SPA routes (`/login`,
  `/dashboard`, `/pipelines/abc`, `/projects/new`) → `200` index fallback;
  built JS asset → `200`
- Protected API routes through the proxy (`/api/projects`, `/api/pipelines`,
  `/api/github/status`) → `401 MISSING_TOKEN`; invalid login →
  `401 INVALID_CREDENTIALS` (Supabase Auth reachable from the container)
- Signed webhook `ping` through the proxy → `200`; invalid signature → `401
  INVALID_WEBHOOK_SIGNATURE` (HMAC verification + database delivery write work)
- `docker compose up -d --force-recreate backend` then proxy health → `200`;
  `docker compose restart` then proxy health + `/login` → `200`
- Image hygiene: backend has Prisma Client, no `.env`, no `jest`/`supertest`
  dev deps; frontend has no `.env`; built bundle has no `localhost:3000`

### Troubleshooting

| Symptom | Check / fix |
| --- | --- |
| `docker: daemon not running` / pipe error | Start Docker Desktop (Windows) or `sudo systemctl start docker` (Linux); ensure Linux containers are selected |
| `docker compose config` fails on `.env` | Create root `.env` from `.env.example`; `env_file: .env` must exist |
| Backend unhealthy / `/api/health` returns `503` | Check `docker compose logs backend`; verify `DATABASE_URL` / `DIRECT_URL` (URL-encode special password characters) and Supabase network access |
| Frontend shows `502 Bad Gateway` on `/api` | Backend not healthy yet: `docker compose ps`, `docker compose logs backend`; wait for backend health then retry |
| Auth endpoints return `500` with "native WebSocket not found" | Use Node 22+ images (already set in `backend/Dockerfile`/`frontend/Dockerfile`); rebuild after Dockerfile changes |
| Browser network calls go to `localhost:3000` | Rebuild frontend: `docker compose build --no-cache frontend`; ensure build arg `VITE_API_BASE=/api` and root `.env` has `VITE_API_BASE=/api` |
| Port already in use | Change `FRONTEND_PORT` in root `.env` or stop the conflicting process |
| OAuth redirect mismatch / webhook 404 | `BACKEND_URL` must be the public origin; GitHub OAuth callback = `${BACKEND_URL}/api/github/callback`; webhook = `${BACKEND_URL}/api/github/webhook` |
| CORS error in browser | Set `CLIENT_URL` to the exact public frontend origin (no trailing slash mismatch) and restart backend |
| Prisma migration error | Use the non-pooled `DIRECT_URL`; ensure schema SQL utilities/RLS are applied on a fresh DB; run `docker compose run --rm backend npx prisma migrate deploy` |
| Registry push fails in CD | Check `CONTAINER_REGISTRY` is `registry/namespace`, credentials have package write permission; GHCR needs a PAT with `write:packages` (and server `docker login` if package is private) |

## Backend setup (Supabase)

1. Create a project at [supabase.com](https://supabase.com) and enable **Email** auth in *Authentication → Providers*.
2. Grab the settings listed in `backend/.env.example`:
   - `DATABASE_URL` (session-pooler) and `DIRECT_URL` (direct) — *Project Settings → Database → Connection string*
   - `SUPABASE_URL`, `SUPABASE_ANON_KEY` — *Project Settings → API*
   - `SUPABASE_SERVICE_KEY` — same page (*service_role*, secret)
3. Generate a prisma client and apply migrations (migrations run over `DIRECT_URL`):

   ```bash
   cd backend
   cp .env.example .env    # then edit with your project's values
   npm install
   npm run prisma:generate
   npm run prisma:migrate  # or: npx prisma migrate deploy (must be run with real credentials)
   ```
4. Apply the SQL utilities after Prisma migrations (both are idempotent):

   ```bash
   # run from backend/ (uses the direct, non-pooled connection)
   npx prisma db execute --file prisma/sql/profile-trigger.sql --url "$DIRECT_URL"
   npx prisma db execute --file prisma/sql/rls.sql            --url "$DIRECT_URL"
   ```

   - `backend/prisma/sql/profile-trigger.sql` — keeps the public `"User"` profile row in sync with `auth.users` (create/update/delete).
   - `backend/prisma/sql/rls.sql` — Row Level Security defense-in-depth for direct PostgREST access.
5. Start the API:

   ```bash
   npm run dev     # http://localhost:3000
   npm start       # production-style boot
   npm test        # Jest + Supertest integration tests
   ```

`GET /api/health` reports live database connectivity: `200 { data: { status: "ok", database: "connected" } }` or `503 SERVICE_UNAVAILABLE` if the database is not reachable — the server still boots in that state and logs a warning.

### Backend env vars

| Variable            | Purpose |
| ------------------- | ------- |
| `DATABASE_URL`      | Supabase session-pooler connection used by Prisma at runtime |
| `DIRECT_URL`        | Direct connection used for Prisma migrations (`datasource db.directUrl`) |
| `SUPABASE_URL`      | Supabase project URL (`https://<ref>.supabase.co`) |
| `SUPABASE_ANON_KEY` | anon/public key — token verification via `supabase.auth.getUser()` |
| `SUPABASE_SERVICE_KEY` | service_role key — server-only admin operations |
| `PORT`              | API port (default 3000) |
| `NODE_ENV`          | `development` / `production` |
| `CLIENT_URL`        | Allowed CORS origin + reset-password redirect base |
| `GITHUB_CLIENT_ID` / `GITHUB_CLIENT_SECRET` | GitHub OAuth App credentials (Phase 1) |
| `BACKEND_URL`       | Public API base URL used to build the OAuth callback (e.g. `http://localhost:3000`) |
| `GITHUB_TOKEN_SECRET` | Random secret used to encrypt stored GitHub tokens (AES-256-GCM) |
| `GITHUB_WEBHOOK_SECRET` | Shared secret for verifying GitHub webhook HMAC-SHA256 signatures (Phase 2) |

## Frontend setup

```bash
cd frontend
cp .env.example .env     # VITE_API_BASE=http://localhost:3000/api
npm install
npm run dev              # http://localhost:5173
npm run lint             # 0 errors / 0 warnings expected
npm run build            # production bundle
```

All network traffic flows through `src/api/client.js`. Pages never call `fetch()` or use axios directly. On any 401 the unwrapped envelope error is surfaced, the session is cleared, and the user is redirected to `/login` (returning to the original page afterwards). The refresh token is stored beside the access token under the same remember-me policy (`localStorage` / `sessionStorage`).

## Auth flows (implemented end to end)

- **Signup** → if the Supabase project requires email confirmation, the API returns `needsEmailVerification: true` and the SPA navigates to `/verify-email` ("check your inbox"). Otherwise tokens are stored and the user lands on the dashboard.
- **Login before confirming** → the API rejects with `403 EMAIL_NOT_VERIFIED`; the Login page shows the reason **and a "Resend verification email"** button (`POST /api/auth/resend-verification`).
- **Forgot password** → email link targets `${CLIENT_URL}/reset-password`; the SPA reads `access_token` / `refresh_token` from the URL hash and sets the new password through `POST /api/auth/reset-password`.
- **Change password (Settings)** → validates the current password, then updates it with an authenticated client (`POST /api/auth/change-password`).
- **Token refresh** → `POST /api/auth/refresh` rotates `{ user, tokens }`.

## Tests

Backend: `npm test` (Jest + Supertest, ESM). Six suites, **88 tests** when run with live credentials (offline suites always run):

| Suite | Contents | Needs credentials |
| ----- | -------- | ----------------- |
| `tests/unit.test.js` | Error envelope helpers, Prisma error mapping, all Joi schemas (defaults, stripping, unsafe sort/limit rejection) | No — always runs |
| `tests/api.test.js` | Live auth + CRUD: signup probe, wrong/right login, `EMAIL_NOT_VERIFIED` 403, profile GET/PATCH, project CRUD, dashboard, pipelines/tests, 400/404 semantics, refresh, change-password, logout, route guards | Yes (skips visibly with reasons) |
| `tests/ownership.test.js` | **Cross-user authorization**: second user cannot list/read/update/delete another user's project or read its pipelines/tests/deployments (404, no existence leak), body `owner_id` is ignored, invalid payload/query rejection, forgot-password non-enumeration, garbage reset/refresh tokens fail safely, owner data intact afterwards | Yes (skips visibly) |
| `tests/github.test.js` | Offline: authorize-URL shape (client_id/state/scope/redirect), token-exchange request body + failure mapping, repo request headers + field whitelist, AES-256-GCM roundtrip, tamper rejection, missing-secret guard | No — always runs |
| `tests/pipelines.test.js` | Offline: GitHub status/conclusion → dashboard status mapping, run duration/metadata mapping, test summary normalization/clamping + zip extraction, HMAC-SHA256 signature verify/reject, unauthenticated pipeline/GitHub route guards, webhook endpoint 401/400 validation | No — always runs |
| `tests/pipelines.integration.test.js` | Live (GitHub `fetch` mocked): invalid webhook signature rejected with no DB write, signed `workflow_run` stored + readable, cross-user list/detail isolation (404), duplicate delivery ignored, updated conclusion upserts, unlinked repo ignored, workflows/runs/sync endpoint owner checks, test-report artifact download + upsert | Yes (skips visibly) |

The live suites use the Supabase **service-role admin API** to create throwaway confirmed users (never touching existing rows) and delete them in `afterAll`; the signup probe deletes the account it creates. A test run leaves the database exactly as it found it (verified: after a run only the real account remains, zero projects).

## QA audit (Phase 1 baseline, end-to-end, executed)

**Commands (all run from the repo root/packages):**

```bash
cd backend && npm install && npx prisma generate && npx prisma migrate deploy && npm test
cd frontend && npm install && npm run lint && npm run build && npm run dev
cd backend && npm run dev
```

**Results:**

- `npm test` → **64/64 passed** (4 suites), DB left clean afterwards
- `npm run lint` (frontend) → **0 errors / 0 warnings**
- `npm run build` (frontend) → production bundle built (≈361 kB JS / 33 kB CSS)
- `npx prisma validate` → schema valid; `npx prisma migrate status` → **"Database schema is up to date"** (1 migration applied)
- Live DB audit (read-only queries): all 5 tables have RLS enabled + 7 policies; 6 foreign keys with expected `CASCADE`/`SET NULL`; all schema indexes present (`User_email`, `Project_owner_id/repo_url/project_type`, `PipelineRun_project_id/status/github_run_id`, `TestReport_pipeline_id/project_id`, `Deployment_project_id/environment/status`); 3 auth triggers enabled
- `GET /api/health` → **200** `database: "connected"`; protected routes without a token → **401**; unknown route → **404** envelope
- Production bundle scanned for `SUPABASE_SERVICE_KEY`, anon-key suffix, `service_role`, `postgresql://` and the DB password → **clean** (only `VITE_API_BASE` is exposed); `.env` files are gitignored and `backend/prisma/migrations/` is now tracked (it had been ignored)

**Bugs found by the audit and fixed:**

1. `ProjectDetail` read `data.project` from an already-unwrapped payload → project page crashed into the error boundary. Now reads the project directly and shows the 404 state when absent.
2. `Settings` effect depended on `user.email/user.name` while `user` can still be `null` right after login → crash. Now optional-chained, and `AuthProvider.login()` hydrates the profile via `GET /api/profile` immediately.
3. `signup` treated autoconfirmed users as unverified (`confirmed_at` is null when Supabase uses `email_confirmed_at`) and returned tokens together with `needsEmailVerification: true`. Flag now matches `login`.
4. `forgot-password` mapped Supabase's "email address is invalid" 400 to `401 INVALID_CREDENTIALS`; now `400 VALIDATION_ERROR`, while unknown-but-valid addresses still return `200 { sent: true }` (no account enumeration).
5. Auth logs printed raw email addresses; they are masked now.
6. Earlier: delete-profile trigger compared `text` to `uuid` (every user deletion failed with 500 and left an orphan profile) — fixed with explicit casts.
7. Stray root `package.json`/`package-lock.json`/`node_modules` (single unused dependency) removed; test suites now clean up the users they create.

**Current Supabase project setting (observed):** *Confirm email* is **disabled**, so signup returns tokens and logs in immediately. The unconfirmed-user path (`403 EMAIL_NOT_VERIFIED`) is still verified by creating an unconfirmed user through the admin API.

## What was verified — and what was NOT verified

**Verified against a live Supabase project (executed):**

- `npx prisma migrate deploy` → initial migration applied to the real database; Phase 2 migration `20261219000000_add_github_actions_pipelines` also applied (`prisma migrate status` → up to date)
- `prisma/sql/profile-trigger.sql` applied → `on_auth_user_created`, `on_auth_user_email_updated`, `on_auth_user_deleted` triggers present; the profile row appears automatically after signup
- `prisma/sql/rls.sql` applied → RLS enabled on all 6 tables (including `GithubWebhookDelivery`, server-only with no policies), 7 policies created
- `npm test` → **88/88 passed** across 6 suites (Phase 2 added `pipelines.test.js` + `pipelines.integration.test.js`; see `docs/CI_CD.md`)
- `GET /api/health` against the live database → **200** `{ status: "ok", database: "connected" }`
- Frontend `npm run lint` (0 errors/warnings) and `npm run build` (production bundle) pass
- Both servers running together: frontend `http://localhost:5173`, backend `http://localhost:3000`
- Migration status: up to date; indexes, foreign keys, RLS policies and auth triggers inspected directly in Postgres

**NOT VERIFIED (requires a real inbox or a browser):**

- Real email delivery and the click-through of the signup confirmation link (the project currently has email confirmation disabled; the `needsEmailVerification` and `403 EMAIL_NOT_VERIFIED` paths are verified through the API)
- The forgot-password email → `/reset-password#access_token=…&refresh_token=…` click-through end to end (the endpoint, link parsing and token-based reset are implemented and tested with valid/garbage tokens, but no real emailed link was clicked)
- Browser-level manual UI walk-through and responsive rendering at desktop/tablet/mobile breakpoints (lint/build pass and the layout uses responsive Tailwind breakpoints across 18 files; no browser automation is installed in this environment)
- Frontend network-failure UX is implemented (axios timeout 15 s, "Cannot reach the server…" message, error states with retry) and reviewed, but not exercised with a browser against a stopped backend
- **Real GitHub webhook delivery**: the webhook endpoint is verified locally with valid/invalid/duplicate signed requests, but no real delivery from GitHub via a public tunnel has been received yet (requires repository admin + tunnel)
- **Workflows on GitHub**: live Phase 2 verification ran CI successfully, ran the CD workflow with the deploy job skipped (gate only), and delivered `ping` + `workflow_run` webhooks with `200 OK`; **actual CD deployment has still not executed** because no hosting server/target is configured (`DEPLOY_ENABLED` unset → deploy job skipped). Phase 3 local Docker build/Compose testing is listed in the Docker section above; public Docker deployment is also pending external infrastructure.
- **Live GitHub API calls for workflows/runs/artifact**: integration tests mock `fetch`; a real connected GitHub OAuth account is needed to verify live API behavior
- **Browser pass for new pipeline UI**: the dashboard pipelines panel and `/pipelines/:id` detail page were not walked through in a browser (lint + production build pass)

> Note on connection strings: `DATABASE_URL` may use the **transaction pooler** (port `6543` + `?pgbouncer=true`, as in the supplied env) or the **session pooler** (port `5432`). `DIRECT_URL` must point at the direct/non-pooled connection (`5432`) for migrations. If the password contains `/`, `@`, `#`, etc., it must be URL-encoded in the URI (e.g. `15/09/2004` → `15%2F09%2F2004`).## Remaining setup / hardening tasks

- **Email**: for production, keep *Confirm email* enabled, configure a custom SMTP provider, and set the Supabase **Site URL / redirect allowlist** to `http://localhost:5173/**` (dev) or your real origin; then click-test the confirmation and reset links. Running tests against a live project sends no emails except the optional forgot-password probe.
- **Test database**: the live suites isolate themselves with throwaway users and clean up, but they still run against the configured project. For CI, point `DATABASE_URL`/`SUPABASE_*` at a dedicated Supabase test project.
- **Auth hardening**: add rate limiting (e.g. `express-rate-limit`) to `/api/auth/*`, enable Supabase CAPTCHA, and consider refreshing tokens client-side before expiry (the API already exposes `/api/auth/refresh`).
- **CORS**: `http://localhost:5173` is always allowed in addition to `CLIENT_URL`; remove it for production deployments.
- **Live webhook + tunnel**: add the repository webhook with `GITHUB_WEBHOOK_SECRET`, expose the local API (e.g. cloudflared/ngrok), run a workflow in a linked repo, and confirm the delivery updates the dashboard.
- **CI/CD deployment target**: choose a Docker-capable hosting server, configure the `staging`/`production` GitHub Environments + deployment secrets/variables documented in `docs/CI_CD.md` (optionally `CONTAINER_REGISTRY` + registry secrets), then arm `DEPLOY_ENABLED`; until then CD skips publishing/deployment by design.
- **CI live integration tests**: GitHub Actions currently runs the offline suites (live DB/Supabase suites skip); optionally add a dedicated Supabase test project and pass its secrets to the CI test step.
- **GitHub OAuth live pass**: once you fill `GITHUB_CLIENT_ID`/`GITHUB_CLIENT_SECRET`, click-test the real redirect → approve → `/dashboard?github=connected` loop and a real repo list (everything except the GitHub-controlled screens is already verified; see the GitHub integration section).
- **Unused column**: `Project.project_type` exists in the schema/DB but is not accepted by the API/UI yet.
- **Browser QA**: run a manual responsive pass (desktop/tablet/mobile) and a network-failure pass in a real browser; no browser automation is installed here.

## Installation & run (summary)

### Prerequisites
- Node.js 22+ (LTS; required by the current Supabase JS client for auth WebSocket support)
- npm
- A Supabase project (free tier is enough)
- Docker Desktop or Docker Engine + Compose v2 (for the Docker workflow)

### Docker (recommended for production-like run)

```bash
cp .env.example .env    # fill in root .env (Supabase, GitHub, CLIENT_URL/BACKEND_URL)
docker compose up -d --build
# open http://localhost:8080
```

### Backend
```bash
cd backend
npm install
cp .env.example .env   # fill in Supabase credentials
npm run prisma:generate
npm run prisma:migrate
npm run dev            # http://localhost:3000
```

### Frontend
```bash
cd frontend
npm install
cp .env.example .env   # VITE_API_BASE=http://localhost:3000/api
npm run dev            # http://localhost:5173
```

## License

MIT
