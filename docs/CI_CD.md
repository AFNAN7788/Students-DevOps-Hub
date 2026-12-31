# CI/CD integration (GitHub Actions + webhooks)

This document covers the Phase 2 CI/CD integration: the repository's own
GitHub Actions workflows (`CI` and `CD`), the backend GitHub Actions API
endpoints, webhook ingestion, test-report ingestion, and the dashboard
pipeline views.

> **Reality check:** the CI workflow runs real lint/build/test commands and
> uploads real artifacts. The CD workflow is fully wired and gated, but **no
> production deployment has been executed yet** because a hosting provider /
> deployment target has not been chosen. Until the deployment settings below
> are configured, CD deliberately skips the deploy job and never reports a fake
> deployment.

---

## 1. Workflows

### `.github/workflows/ci.yml`

Triggers: `push` to `main`, `pull_request` targeting `main`, and manual
`workflow_dispatch`.

| Job | What it does |
| --- | --- |
| `start` | Records the UTC start time used by the CI summary metadata |
| `frontend` | Node 22, `npm ci`, `npm run lint`, runs `npm test` only if a `test` script exists (currently none — skipped with a visible notice, never reported as passing), `npm run build`, uploads `frontend-dist` artifact |
| `backend` | Node 22, `npm ci`, `npm run build` (`prisma generate`), `npx prisma validate` with a dummy CI URL, `node --check` on every `src/**/*.js`, `npm test -- --ci --json --outputFile=test-results/jest.json`, writes `test-results/summary.json` via `backend/scripts/summarize-jest.mjs`, uploads the `test-reports` artifact, then fails the job if tests failed |
| `docker` | Validates `docker-compose.yml` (`cp .env.example .env && docker compose config --quiet`) and builds the backend + frontend Docker images tagged with the commit SHA (frontend built with `VITE_API_BASE=/api`). No images are pushed from CI |
| `ci-summary` | Computes the real overall result/duration from frontend + backend + docker jobs, writes a GitHub Step Summary and uploads `ci-run-metadata` (`ci-metadata.json`) |

Details:

- **Test reports:** the backend uploads an artifact whose name starts with
  `test-reports` and contains `summary.json`
  (`{ name, total, passed, failed, skipped, durationMs }`). The backend
  pipeline ingestion looks for artifacts with that prefix.
- **Live integration tests in CI:** the CI test step intentionally does not
  receive Supabase credentials, so the live DB/Supabase suites skip themselves
  (Jest still exits 0 for skipped suites). Offline suites always run
  (`unit.test.js`, `github.test.js`, `pipelines.test.js`). To run live suites
  in Actions, add repository secrets `DATABASE_URL`, `DIRECT_URL`,
  `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_KEY` and pass them to
  the test step's `env:` block.
- **Frontend tests:** `frontend/package.json` has no `test` script yet; the
  workflow only runs tests when one is added.
- CI permissions are minimal (`contents: read`, `actions: read`). In CD, `packages: write` is granted only to the optional `publish` job when registry image push is configured.

### `.github/workflows/cd.yml`

Triggers:

- `workflow_run` for the `CI` workflow, type `completed`, branch `main`.
- Manual `workflow_dispatch` with an `environment` choice (`staging` /
  `production`, default `staging`).

Gate logic in the `preflight` job:

1. For `workflow_run` events: refuses to continue unless CI concluded
   `success`, was triggered by a `push` (or manual CI dispatch), and ran on
   `main`. Otherwise deployment/image publishing is skipped with a notice.
   Because CI includes the `docker` build-validation job, CI `success` means
   Docker Compose config + both image builds passed too.
2. For manual dispatch on any unconfigured target: fails loudly with the list
   of missing configuration.
3. Registry publishing is opt-in: only when repository variable
   `CONTAINER_REGISTRY` is set AND secrets `REGISTRY_USERNAME` +
   `REGISTRY_PASSWORD` exist does the `publish` job build/push images.
   Otherwise it is skipped with a notice (never faked).
4. Deployment requires ALL of:
   - Repository variable `DEPLOY_ENABLED` = `true`
   - Repository/environment secrets `DEPLOY_HOST`, `DEPLOY_USER`,
     `DEPLOY_SSH_KEY`, `DEPLOY_COMMAND`
5. `deploy` runs only when the deploy gate is enabled and, if a registry was
   selected, the `publish` job succeeded (so deployment happens only after
   both CI + Docker build validation). It runs in the GitHub Environment named
   `staging` or `production`, so required reviewers can be configured.

Jobs:

- `publish` (when registry configured): checks out the exact commit, logs in to
  the selected registry, builds and pushes `student-devops-hub-backend` and
  `student-devops-hub-frontend` tagged with the full commit SHA and `latest`.
  Requires `packages: write` only on this job. Image names:
  `<CONTAINER_REGISTRY>/student-devops-hub-backend:<sha>` and
  `<CONTAINER_REGISTRY>/student-devops-hub-frontend:<sha>`
  (e.g. `CONTAINER_REGISTRY=ghcr.io/<owner>`).
- `deploy`: checks out the exact CI commit SHA and runs the owner-defined
  `DEPLOY_COMMAND` on `DEPLOY_HOST` over SSH as `DEPLOY_USER` using
  `DEPLOY_SSH_KEY`. When images were published, the remote command also
  receives `$BACKEND_IMAGE` and `$FRONTEND_IMAGE` (full SHA tags) plus
  `$DEPLOY_SHA`.

| Name | Type | Purpose |
| --- | --- | --- |
| `DEPLOY_ENABLED` | repo/org variable | Must be the literal string `true` to arm CD |
| `DEPLOY_HOST` | secret | SSH host / IP of the server or VM |
| `DEPLOY_USER` | secret | SSH user |
| `DEPLOY_SSH_KEY` | secret | Private SSH key (PEM/OpenSSH) |
| `DEPLOY_COMMAND` | secret | Shell command run on the host; receives `$DEPLOY_SHA` (and image vars when published) |
| `DEPLOY_KNOWN_HOSTS` | secret (optional) | Pinned `known_hosts` entry for strict host key checking |
| `DEPLOY_PORT` | variable (optional) | SSH port, default `22` |
| `CONTAINER_REGISTRY` | variable (optional) | Registry/namespace prefix, e.g. `ghcr.io/<owner>`; publishing is enabled only with both registry secrets |
| `REGISTRY_USERNAME` | secret (optional) | Registry username (e.g. GitHub username for GHCR) |
| `REGISTRY_PASSWORD` | secret (optional) | Registry password/PAT with package write permission |

Example `DEPLOY_COMMAND` for a VPS running Docker Compose (adjust to the chosen
provider; this is a template, not something this repository has run):

```bash
set -euo pipefail
cd /opt/student-devops-hub
git fetch origin main
git checkout --detach "$DEPLOY_SHA"

if [ -n "${BACKEND_IMAGE:-}" ] && [ -n "${FRONTEND_IMAGE:-}" ]; then
  # Images were published by the CD publish job; tags are the exact SHA.
  docker compose pull backend frontend
  docker compose up -d --remove-orphans
else
  # No registry configured: build images from the checked-out commit on the host.
  docker compose up -d --build --remove-orphans
fi

# Apply additive Prisma migrations using the new backend image.
docker compose run --rm backend npx prisma migrate deploy
docker compose ps
```

Alternative (non-Docker) example, still supported by the same deploy job:

```bash
set -euo pipefail
cd /opt/student-devops-hub
git fetch origin main
git checkout --detach "$DEPLOY_SHA"
cd backend && npm ci && npx prisma generate && npx prisma migrate deploy
cd ../frontend && npm ci && npm run build
sudo systemctl restart student-devops-hub
```

If `DEPLOY_KNOWN_HOSTS` is not configured, the workflow falls back to
`ssh-keyscan` and emits a warning; pin the host key for stronger protection.
The SSH key is written only on the ephemeral GitHub runner, and variables are
sent over SSH stdin rather than as command-line arguments.

### Configuring deployment later

1. Choose the hosting target: a Docker-capable Linux VPS/VM with SSH and a
   reverse proxy (Caddy/Nginx/Traefik) for HTTPS is recommended. See the
   Docker & production deployment section in `README.md`.
2. Create GitHub Environment(s) `staging` and/or `production`, add required
   reviewers/protection rules, and add secrets/variables there (or at repo
   level).
3. Optionally select a registry: set variable `CONTAINER_REGISTRY` and secrets
   `REGISTRY_USERNAME` / `REGISTRY_PASSWORD` (e.g. GHCR with a PAT that has
   `write:packages`). If selected, the server must be logged in if the package
   is private.
4. Set `DEPLOY_ENABLED=true` only when ready.
5. Push to `main`; CI (including Docker validation) must pass before CD allows
   publishing/deployment.
6. Verify the first deployment manually and update this document with the
   actual provider-specific details.

**Current state:** no VPS/hosting account, domain, or registry credentials are
configured in this repository, so `publish` and `deploy` remain skipped. Local
Docker build + Compose runtime was verified (see README), but no public
deployment has been performed.

---

## 2. Backend API additions

All app-session routes require `Authorization: Bearer <supabase access token>`
and are scoped to the caller's own projects.

| Method | Endpoint | Auth | Notes |
| --- | --- | --- | --- |
| `POST` | `/api/github/webhook` | GitHub HMAC signature | Public endpoint mounted before app auth; verifies `X-Hub-Signature-256` over raw body, dedupes `X-GitHub-Delivery`, processes `workflow_run` |
| `GET` | `/api/github/repos/:owner/:repo/workflows` | Yes | Lists real GitHub Actions workflows for a repo linked to one of the caller's projects (only safe fields returned) |
| `GET` | `/api/github/repos/:owner/:repo/runs` | Yes | Lists real GitHub Actions runs (optional `branch`, `status`, `per_page`, `page`); safe fields only |
| `GET` | `/api/pipelines` | Yes | Owner-scoped pipeline history with pagination + overview counters (`totalRuns`, `successfulRuns`, `failedRuns`, `runningRuns`, `queuedRuns`, `cancelledRuns`, `skippedRuns`); filterable by `projectId`, `status`, `conclusion`, `branch` |
| `GET` | `/api/pipelines/:id` | Yes | Single run with project, test reports, and recent deployments; another user's id returns 404 `PIPELINE_NOT_FOUND` |
| `POST` | `/api/pipelines/sync` | Yes | Pulls the latest GitHub Actions runs for the caller's linked repos via the GitHub API and upserts them; returns `{ projectsChecked, projectsSynced, runsSynced, errors, rateLimited }` |

### Webhook behavior

- **Signature verification:** `backend/src/utils/webhookSignature.js` computes
  HMAC-SHA256 over the exact raw request bytes (`req.rawBody`, captured by the
  `express.json({ verify })` hook) and compares with `timingSafeEqual`.
  Missing/invalid signature → `401 INVALID_WEBHOOK_SIGNATURE`.
- **Deduplication:** the `X-GitHub-Delivery` header is the primary key of the
  `GithubWebhookDelivery` table. A repeated delivery returns `200` with
  `duplicate: true` without modifying runs. Processing failures delete the
  delivery record so GitHub's retry can be processed.
- **Event handling:** `workflow_run` upserts `PipelineRun` rows for every
  project linked (case-insensitive owner/repo) to the payload repository and,
  when the run is `completed`, ingests the run's test-report artifact. Other
  signed events (`workflow_job`, `push`, `ping`, unknown) are acknowledged and
  recorded as `ignored`.
- **Status mapping:** GitHub `queued/waiting/pending/requested` → `pending`
  (shown as "Queued"); `in_progress` → `running` ("In progress");
  completed `success/neutral` → `success`; `skipped` → `skipped`;
  `cancelled` → `cancelled`; other conclusions (`failure`, `timed_out`,
  `startup_failure`, `action_required`, `stale`) → `failed`. The raw
  `conclusion` and `event` are stored alongside so the detail UI can show them.
- **Test reports:** for completed runs, the backend lists the run's artifacts
  via GitHub API using the project owner's decrypted GitHub token, finds an
  unexpired artifact whose name starts with `test-reports`, downloads the zip
  without forwarding the token to the storage host (manual redirect handling
  with HTTPS-only redirect validation), and reads `summary.json` (or a JSON
  file fallback). The report is stored on `TestReport` and upserted by name.

### Data model / migration

Migration `backend/prisma/migrations/20261219000000_add_github_actions_pipelines/`

- Adds nullable workflow metadata columns to `PipelineRun`:
  `workflow_name`, `workflow_id`, `run_number`, `run_attempt`, `conclusion`,
  `event`, `repository_full_name`, `updated_at`.
- Replaces the global unique constraint on `github_run_id` with a compound
  unique `(project_id, github_run_id)` so the same GitHub run can belong to
  multiple students' projects without duplicate rows per project.
- Adds indexes on `(project_id, created_at)` and `conclusion`.
- Creates `GithubWebhookDelivery` (delivery id primary key, event, action,
  repository, status, error, received/processed timestamps).
- Existing `PipelineRun` and `TestReport` rows are preserved (additive).
- `backend/prisma/sql/rls.sql` now also enables RLS on
  `GithubWebhookDelivery` with no policies (server-only table; default deny).
  Re-run that file in Supabase after pulling migrations.

### Security properties

- GitHub access tokens remain server-side (AES-256-GCM encrypted at rest) and
  are never returned by the new API endpoints or logged.
- Repository routes verify the repo is linked to a project owned by the caller
  and that the caller's GitHub account can access it before returning data.
- Cross-user pipeline reads return 404 for unknown or unowned IDs.
- GitHub rate limits (429/403 rate limit) are mapped to `429 GITHUB_RATE_LIMITED`;
  expired tokens map to `409 GITHUB_RECONNECT_REQUIRED`; missing connections
  map to `409 GITHUB_NOT_CONNECTED` (deliberately not 401, so the frontend does
  not log the user out of the app).
- No repository code is executed by the backend; only metadata/artifact JSON is
  read. The 1 MB JSON limit and Helmet remain in place.

---

## 3. Environment variables

Existing GitHub OAuth variables from Phase 1 (`GITHUB_CLIENT_ID`,
`GITHUB_CLIENT_SECRET`, `BACKEND_URL`, `GITHUB_TOKEN_SECRET`) are still
required for connecting GitHub.

New in Phase 2 (`backend/.env` and `backend/.env.example`):

| Variable | Purpose |
| --- | --- |
| `GITHUB_WEBHOOK_SECRET` | Shared secret configured in each GitHub repository webhook; used for HMAC-SHA256 verification |

Generate a secret:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

Add it to `backend/.env`, restart the API, and use the same value in the
GitHub webhook settings.

---

## 4. GitHub repository setup (manual)

1. **Push workflows:** commit and push `.github/workflows/ci.yml` and
   `.github/workflows/cd.yml` to `main` and enable Actions.
2. **GitHub OAuth app** (already needed for Phase 1): Authorization callback
   URL must be `http://localhost:3000/api/github/callback` for local dev (or
   your public API URL + `/api/github/callback`). Connect GitHub from the
   dashboard.
3. **Link a project to a repository:** create/edit a project and set
   `repo_owner` / `repo_name` (the repo must be accessible to the connected
   GitHub account).
4. **Webhook:** in the GitHub repository (or organization) go to
   *Settings → Webhooks → Add webhook*:
   - **Payload URL:** `https://<public-backend>/api/github/webhook`
     (for local dev, expose port 3000 with e.g.
     `cloudflared tunnel --url http://localhost:3000` or ngrok and use that
     HTTPS URL)
   - **Content type:** `application/json`
   - **Secret:** the exact `GITHUB_WEBHOOK_SECRET` value from `backend/.env`
   - **SSL verification:** enabled
   - **Events:** at minimum "Workflow runs"; optionally "Workflow jobs" and
     "Pushes" (acknowledged and ignored by the handler)
5. **Apply DB changes:** from `backend/`:
   ```bash
   npx prisma migrate deploy
   npx prisma db execute --file prisma/sql/rls.sql --url "$DIRECT_URL"
   ```
   (The RLS SQL is idempotent; in Supabase you can also paste it into the SQL
   editor.)
6. Trigger a workflow (push or `workflow_dispatch` in the linked repo), open
   the dashboard, and click **Refresh** in the CI/CD pipelines section, or wait
   for the webhook delivery.

---

## 5. Frontend

- **Dashboard (`/dashboard`):** new "CI/CD pipelines" section
  (`frontend/src/components/PipelinesPanel.jsx`) with overview counters
  (total/successful/failed/in progress), a history table, status badges,
  duration/trigger/repository columns, loading skeleton, empty and error
  states, and a **Refresh** button. Refresh calls `POST /api/pipelines/sync`
  (best-effort) and then reloads `GET /api/pipelines`; sync errors are shown as
  a notice without hiding existing database data.
- **Pipeline detail (`/pipelines/:id`):** run summary, source info, timing,
  test-result cards, deployments linked to the run, GitHub workflow link, and
  honest failure guidance. Unowned/missing runs render a not-found state.
- **Project detail:** the existing pipelines table now links each run to its
  detail page and shows workflow name, trigger, and status label.
- All data comes from the backend/database; no mock/fake runs are displayed.

---

## 6. Tests and verification

From `backend/` (with valid `.env`):

```bash
npm test
```

Local verification results (Windows, Node 24.14.0, real Supabase/Postgres):

- `Tests: 88 passed, 88 total` across 6 suites
  - `unit.test.js`, `github.test.js`, `pipelines.test.js` — offline (new
    `pipelines.test.js` covers status mapping, duration, summary parsing,
    zip extraction, HMAC signature verification, unauthenticated guards, and
    webhook endpoint validation)
  - `api.test.js`, `ownership.test.js`, `pipelines.integration.test.js` — live
    (new integration suite covers invalid-signature rejection with no DB
    writes, valid signed delivery + owner-scoped list/detail, cross-user
    isolation, duplicate delivery, conclusion update upsert, unlinked repo
    no-op, mocked-GitHub workflows/runs/sync with ownership check, test report
    artifact ingestion/upsert)
- `npx prisma validate` → valid; `npx prisma migrate status` → up to date
- RLS verified on `GithubWebhookDelivery` and existing tables
- `frontend`: `npm run lint` → clean; `npm run build` → succeeds

Note: `pipelines.integration.test.js` mocks `global.fetch` for GitHub API calls,
so no real GitHub network calls or real GitHub webhook deliveries are exercised
by the automated tests. The workflows' own execution happens on GitHub after
pushing to a repository with Actions enabled.

### Manual local test of CD gate

Because `DEPLOY_ENABLED` is unset in the repository, a CD run on GitHub shows
the preflight notice and skips deployment. That is the expected current state.
