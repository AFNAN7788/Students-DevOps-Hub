// AES-256-GCM helpers for the stored GitHub access token.
// The token never leaves the backend and is encrypted at rest so a database
// dump alone cannot be used to call the GitHub API.
import crypto from "node:crypto";
import { AppError } from "./errors.js";

const VERSION = "v1";
const IV_BYTES = 12;
const TAG_BYTES = 16;

function getKey() {
  const secret =
    process.env.GITHUB_TOKEN_SECRET ||
    process.env.SESSION_SECRET ||
    process.env.SUPABASE_SERVICE_KEY;

  if (!secret || secret.startsWith("YOUR_") || secret === "replace-with-a-long-random-secret") {
    throw new AppError(
      "GitHub token encryption is not configured. Set GITHUB_TOKEN_SECRET in backend/.env.",
      503,
      "GITHUB_TOKEN_SECRET_MISSING"
    );
  }

  return crypto.createHash("sha256").update(secret, "utf8").digest();
}

export function encryptToken(plaintext) {
  if (typeof plaintext !== "string" || !plaintext) {
    throw new AppError("Cannot encrypt an empty GitHub token.", 500, "GITHUB_TOKEN_ENCRYPT_FAILED");
  }

  const iv = crypto.randomBytes(IV_BYTES);
  const cipher = crypto.createCipheriv("aes-256-gcm", getKey(), iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();

  return [
    VERSION,
    iv.toString("base64url"),
    tag.toString("base64url"),
    ciphertext.toString("base64url"),
  ].join(".");
}

export function decryptToken(payload) {
  const parts = typeof payload === "string" ? payload.split(".") : [];
  if (parts.length !== 4 || parts[0] !== VERSION) {
    throw new AppError("Stored GitHub token is malformed.", 500, "GITHUB_TOKEN_DECRYPT_FAILED");
  }

  const [, ivPart, tagPart, dataPart] = parts;
  const iv = Buffer.from(ivPart, "base64url");
  const tag = Buffer.from(tagPart, "base64url");
  const data = Buffer.from(dataPart, "base64url");

  if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES) {
    throw new AppError("Stored GitHub token is malformed.", 500, "GITHUB_TOKEN_DECRYPT_FAILED");
  }

  try {
    const decipher = crypto.createDecipheriv("aes-256-gcm", getKey(), iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]).toString("utf8");
  } catch (err) {
    if (err instanceof AppError) throw err;
    throw new AppError(
      "Stored GitHub token could not be decrypted. Please reconnect GitHub.",
      500,
      "GITHUB_TOKEN_DECRYPT_FAILED"
    );
  }
}
