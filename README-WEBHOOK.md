# Webhook Verification Note

This file was added to trigger the GitHub Actions CI workflow and verify the
real-time GitHub webhook integration end to end.

- Workflow: `.github/workflows/ci.yml`
- Webhook endpoint: `POST /api/github/webhook`
- Subscribed event: `workflow_run`
- Expected result: CI run completes, the webhook delivery returns `200`, and the
  pipeline status is updated in the Student DevOps Hub dashboard.
