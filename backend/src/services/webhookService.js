// Verified GitHub webhook processing.
//
// Order matters:
//   1. Confirm the server has a webhook secret configured.
//   2. Verify the HMAC SHA-256 signature over the RAW body (never parsed JSON).
//   3. Record the delivery id (primary key) to reject re-deliveries.
//   4. Process the event, then mark the delivery processed.
// If processing fails the delivery row is removed so GitHub's retry can succeed.
import { prisma } from "../config/prisma.js";
import { AppError } from "../utils/errors.js";
import { verifyGithubSignature } from "../utils/webhookSignature.js";
import { processWorkflowRunPayload } from "./githubWorkflowService.js";

const DELIVERY_ID_PATTERN = /^[A-Za-z0-9-]{8,100}$/;
const EVENT_PATTERN = /^[a-z][a-z_]{1,60}$/;

function webhookSecret() {
  const secret = process.env.GITHUB_WEBHOOK_SECRET;
  if (!secret || /^YOUR_|^replace/i.test(secret)) return null;
  return secret;
}

export function isWebhookConfigured() {
  return Boolean(webhookSecret());
}

/**
 * @param {object} input
 * @param {Buffer} input.rawBody
 * @param {string} input.signature   X-Hub-Signature-256
 * @param {string} input.deliveryId  X-GitHub-Delivery
 * @param {string} input.event       X-GitHub-Event
 * @param {object} input.payload     parsed JSON body (after signature check)
 */
export async function handleGithubWebhook({ rawBody, signature, deliveryId, event, payload }) {
  const secret = webhookSecret();
  if (!secret) {
    throw new AppError(
      "GitHub webhook secret is not configured on the server.",
      503,
      "WEBHOOK_NOT_CONFIGURED"
    );
  }

  if (!rawBody || !Buffer.isBuffer(rawBody) || rawBody.length === 0) {
    throw new AppError("Webhook request body is missing.", 400, "WEBHOOK_BODY_MISSING");
  }
  if (!signature || typeof signature !== "string") {
    throw new AppError("Missing X-Hub-Signature-256 header.", 401, "INVALID_WEBHOOK_SIGNATURE");
  }
  if (!verifyGithubSignature(rawBody, signature, secret)) {
    throw new AppError("Invalid webhook signature.", 401, "INVALID_WEBHOOK_SIGNATURE");
  }
  if (!deliveryId || !DELIVERY_ID_PATTERN.test(deliveryId)) {
    throw new AppError("Missing or invalid X-GitHub-Delivery header.", 400, "INVALID_DELIVERY_ID");
  }
  if (!event || !EVENT_PATTERN.test(event)) {
    throw new AppError("Missing or invalid X-GitHub-Event header.", 400, "INVALID_EVENT");
  }
  if (!payload || typeof payload !== "object") {
    throw new AppError("Webhook payload must be a JSON object.", 400, "INVALID_WEBHOOK_PAYLOAD");
  }

  // Dedupe: delivery id is the primary key. A second delivery hits P2002.
  try {
    await prisma.githubWebhookDelivery.create({
      data: {
        id: deliveryId,
        event,
        action: typeof payload.action === "string" ? payload.action : null,
        repository: typeof payload.repository?.full_name === "string" ? payload.repository.full_name : null,
        status: "processing",
      },
    });
  } catch (err) {
    if (err.code === "P2002") {
      return { duplicate: true, event, processed: 0 };
    }
    throw err;
  }

  try {
    let result = { ignored: true, processed: 0 };
    let status = "ignored";

    if (event === "workflow_run") {
      result = await processWorkflowRunPayload(payload);
      status = result.ignored ? "ignored" : "processed";
    } else if (event === "workflow_job") {
      // Job-level events are acknowledged but do not change run state: a run
      // has several jobs and only `workflow_run` carries the authoritative
      // run status/conclusion/timestamps.
      result = { ignored: true, processed: 0, event };
    } else if (event === "push" || event === "ping") {
      result = { ignored: true, processed: 0, event };
    } else {
      result = { ignored: true, processed: 0, event };
    }

    await prisma.githubWebhookDelivery.update({
      where: { id: deliveryId },
      data: { status, processed_at: new Date() },
    });

    return { duplicate: false, event, ...result };
  } catch (err) {
    console.error(`GitHub webhook processing failed for delivery ${deliveryId}: ${err.message}`);
    await prisma.githubWebhookDelivery.delete({ where: { id: deliveryId } }).catch(() => {});
    throw err;
  }
}
