"use strict";

/**
 * P9 — encryption for project credentials (Node's built-in crypto, no library).
 *
 * AES-256-GCM with the key from CREDENTIAL_KEY (server .env):
 *   - 64 hex characters, or base64 of exactly 32 bytes
 *   - generate:  node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
 *
 * Stored value (one text column): "v1:" + base64( iv[12] | authTag[16] | ciphertext )
 * GCM also detects tampering: a changed value fails to decrypt instead of
 * returning garbage.
 *
 * Losing or changing CREDENTIAL_KEY makes saved credentials unreadable —
 * keep it with the other server secrets and back it up.
 */

const crypto = require("crypto");

const ALGORITHM = "aes-256-gcm";
const PREFIX = "v1:";
const IV_BYTES = 12;
const TAG_BYTES = 16;

// Buffer(32) from CREDENTIAL_KEY, or null if it's missing / malformed
function readKey(raw = process.env.CREDENTIAL_KEY) {
  const value = String(raw || "").trim();
  if (!value) return null;

  if (/^[0-9a-f]{64}$/i.test(value)) return Buffer.from(value, "hex");

  if (/^[A-Za-z0-9+/]+={0,2}$/.test(value)) {
    const buffer = Buffer.from(value, "base64");
    if (buffer.length === 32) return buffer;
  }

  return null;
}

// "missing" | "invalid" | "ok"
function keyState(raw = process.env.CREDENTIAL_KEY) {
  if (!String(raw || "").trim()) return "missing";
  return readKey(raw) ? "ok" : "invalid";
}

function requireKey() {
  const key = readKey();
  if (!key) {
    const error = new Error(
      "Credential storage isn't set up on the server yet (CREDENTIAL_KEY). Ask the server admin to add it.",
    );
    error.statusCode = 503;
    throw error;
  }
  return key;
}

// Object → stored string
function encryptJson(data) {
  const key = requireKey();
  const iv = crypto.randomBytes(IV_BYTES);
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv);
  const encrypted = Buffer.concat([
    cipher.update(JSON.stringify(data), "utf8"),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();

  return PREFIX + Buffer.concat([iv, tag, encrypted]).toString("base64");
}

// Stored string → object (throws if the key is wrong or the value was changed)
function decryptJson(stored) {
  const key = requireKey();

  if (typeof stored !== "string" || !stored.startsWith(PREFIX)) {
    throw new Error("Unknown credential format");
  }

  const raw = Buffer.from(stored.slice(PREFIX.length), "base64");
  if (raw.length <= IV_BYTES + TAG_BYTES) throw new Error("Credential value is too short");

  const iv = raw.subarray(0, IV_BYTES);
  const tag = raw.subarray(IV_BYTES, IV_BYTES + TAG_BYTES);
  const encrypted = raw.subarray(IV_BYTES + TAG_BYTES);

  const decipher = crypto.createDecipheriv(ALGORITHM, key, iv);
  decipher.setAuthTag(tag);

  const text = Buffer.concat([decipher.update(encrypted), decipher.final()]).toString("utf8");
  return JSON.parse(text);
}

module.exports = { readKey, keyState, encryptJson, decryptJson };
