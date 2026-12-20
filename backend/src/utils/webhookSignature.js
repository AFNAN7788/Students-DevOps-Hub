import { createHmac, timingSafeEqual } from "node:crypto";

const SIGNATURE_PREFIX = "sha256=";

/**
 * Verify a GitHub webhook signature (`X-Hub-Signature-256`) against the raw
 * request body. Returns false for anything malformed or mismatched.
 *
 * @param {Buffer|string} rawBody - exact bytes GitHub signed
 * @param {string} signatureHeader - value of X-Hub-Signature-256
 * @param {string} secret - configured webhook secret
 */
export function verifyGithubSignature(rawBody, signatureHeader, secret) {
  if (!rawBody || !signatureHeader || !secret) return false;
  if (typeof signatureHeader !== "string" || !signatureHeader.startsWith(SIGNATURE_PREFIX)) {
    return false;
  }

  const body = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(String(rawBody), "utf8");
  const provided = Buffer.from(signatureHeader, "utf8");
  const expected = Buffer.from(
    `${SIGNATURE_PREFIX}${createHmac("sha256", secret).update(body).digest("hex")}`,
    "utf8"
  );

  if (provided.length !== expected.length) return false;
  return timingSafeEqual(provided, expected);
}

/**
 * Build the signature header GitHub would send. Used by tests and local
 * webhook simulations; never exposed through the API.
 */
export function signGithubPayload(rawBody, secret) {
  const body = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(String(rawBody), "utf8");
  return `${SIGNATURE_PREFIX}${createHmac("sha256", secret).update(body).digest("hex")}`;
}
