-- GitHub Actions pipeline ingestion + webhook delivery deduplication.
-- Additive only: existing PipelineRun/TestReport rows are preserved.

-- Workflow metadata reported by the GitHub Actions API / workflow_run webhook.
ALTER TABLE "PipelineRun"
    ADD COLUMN "workflow_name" TEXT,
    ADD COLUMN "workflow_id" TEXT,
    ADD COLUMN "run_number" INTEGER,
    ADD COLUMN "run_attempt" INTEGER,
    ADD COLUMN "conclusion" TEXT,
    ADD COLUMN "event" TEXT,
    ADD COLUMN "repository_full_name" TEXT,
    ADD COLUMN "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- A GitHub run can be attached to more than one student project, so the run id
-- is unique per project instead of globally unique.
DROP INDEX "PipelineRun_github_run_id_key";
CREATE UNIQUE INDEX "PipelineRun_project_id_github_run_id_key"
    ON "PipelineRun"("project_id", "github_run_id");
CREATE INDEX "PipelineRun_project_id_created_at_idx"
    ON "PipelineRun"("project_id", "created_at");
CREATE INDEX "PipelineRun_conclusion_idx" ON "PipelineRun"("conclusion");

-- Webhook delivery log (idempotency guard).
CREATE TABLE "GithubWebhookDelivery" (
    "id" TEXT NOT NULL,
    "event" TEXT NOT NULL,
    "action" TEXT,
    "repository" TEXT,
    "status" TEXT NOT NULL DEFAULT 'processing',
    "error" TEXT,
    "received_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "processed_at" TIMESTAMP(3),

    CONSTRAINT "GithubWebhookDelivery_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "GithubWebhookDelivery_event_idx" ON "GithubWebhookDelivery"("event");
CREATE INDEX "GithubWebhookDelivery_received_at_idx" ON "GithubWebhookDelivery"("received_at");
