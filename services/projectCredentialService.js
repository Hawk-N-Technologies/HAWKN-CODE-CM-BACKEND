"use strict";

/**
 * P9 — project credentials (DB, server, any other login).
 *
 *   add     admin / BDE. The secret part { host, username, password, notes }
 *           is encrypted before it's saved (utils/credentialCrypto.js).
 *   list    admin / BDE: type + label only — never the secret part.
 *   reveal  ADMIN ONLY, and only after re-entering their own password.
 *           Every view is logged ("viewed"); a wrong password is logged too
 *           ("view_denied").
 *   delete  admin; logged.
 *   log     admin: who added / viewed / deleted what, and when.
 *
 * Without CREDENTIAL_KEY on the server, adding and viewing are switched off
 * (503) and the list says so.
 */

const bcrypt = require("bcrypt");
const sequelize = require("../config/db");
const ProjectCredential = require("../models/ProjectCredential");
const CredentialAccessLog = require("../models/CredentialAccessLog");
const User = require("../models/User");
const { keyState, encryptJson, decryptJson } = require("../utils/credentialCrypto");
const logger = require("../utils/logger");

const DEFAULT_TYPES = [
  "Database",
  "Server",
  "Hosting / Cloud",
  "Domain / DNS",
  "Email / SMTP",
  "Third-party API",
  "Admin panel",
  "Other",
];

const LOG_LIMIT = 100;

function createError(message, statusCode, errors) {
  const error = new Error(message);
  error.statusCode = statusCode;
  if (errors) error.errors = errors;
  return error;
}

const clean = (value) => String(value ?? "").trim();

// Request details stored with each log line
function requestMeta(req) {
  return {
    ipAddress: String(req?.ip || "").slice(0, 64) || null,
    userAgent: String(req?.get?.("user-agent") || "").slice(0, 255) || null,
  };
}

async function writeLog({ project, credential, label, action, userId, meta, transaction }) {
  await CredentialAccessLog.create(
    {
      companyId: project.companyId,
      projectId: project.id,
      credentialId: credential?.id ?? null,
      credentialLabel: (label ?? credential?.label ?? "").slice(0, 150),
      action,
      userId: userId || null,
      ipAddress: meta?.ipAddress ?? null,
      userAgent: meta?.userAgent ?? null,
    },
    { transaction },
  );
}

async function userNames(ids) {
  const unique = [...new Set(ids.filter(Boolean))];
  if (!unique.length) return new Map();
  const users = await User.findAll({
    where: { id: unique },
    attributes: ["id", "firstName", "lastName"],
  });
  return new Map(users.map((user) => [user.id, `${user.firstName} ${user.lastName}`.trim()]));
}

// --------------------------------------------------
// List (no secrets)
// --------------------------------------------------

async function listCredentials(project) {
  const state = keyState();

  const rows = await ProjectCredential.findAll({
    where: { projectId: project.id },
    attributes: ["id", "uuid", "type", "label", "createdBy", "createdAt"],
    order: [
      ["type", "ASC"],
      ["label", "ASC"],
    ],
  });

  const used = await ProjectCredential.findAll({
    where: { companyId: project.companyId },
    attributes: ["type"],
    group: ["type"],
    raw: true,
  });

  const seen = new Set();
  const types = [...DEFAULT_TYPES, ...used.map((row) => row.type)].filter((type) => {
    const key = type.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });

  const names = await userNames(rows.map((row) => row.createdBy));

  return {
    enabled: state === "ok",
    // Only a problem description — never the key itself
    problem:
      state === "missing"
        ? "Credential storage isn't set up on the server yet (CREDENTIAL_KEY)."
        : state === "invalid"
          ? "The server's CREDENTIAL_KEY is not valid (it must be 64 hex characters or base64 of 32 bytes)."
          : null,
    types,
    credentials: rows.map((row) => ({
      uuid: row.uuid,
      type: row.type,
      label: row.label,
      addedBy: names.get(row.createdBy) || null,
      addedAt: row.createdAt,
    })),
  };
}

// --------------------------------------------------
// Add
// --------------------------------------------------

// data = { type, label, host, username, password, notes } — already validated
async function addCredential(project, data, userId, req) {
  const secret = {
    host: clean(data.host),
    username: clean(data.username),
    password: String(data.password ?? ""),
    notes: clean(data.notes),
  };

  // encryptJson throws 503 when CREDENTIAL_KEY isn't set
  const secretData = encryptJson(secret);

  const transaction = await sequelize.startUnmanagedTransaction();
  try {
    const credential = await ProjectCredential.create(
      {
        companyId: project.companyId,
        projectId: project.id,
        type: clean(data.type).replace(/\s+/g, " "),
        label: clean(data.label).replace(/\s+/g, " "),
        secretData,
        createdBy: userId || null,
      },
      { transaction },
    );

    await writeLog({
      project,
      credential,
      action: "added",
      userId,
      meta: requestMeta(req),
      transaction,
    });

    await transaction.commit();

    logger.info("Project credential added", {
      projectId: project.id,
      credentialUuid: credential.uuid,
      type: credential.type,
    });

    return listCredentials(project);
  } catch (error) {
    await transaction.rollback();
    throw error;
  }
}

async function findCredential(project, credentialUuid) {
  const credential = await ProjectCredential.findOne({
    where: { uuid: credentialUuid, projectId: project.id },
  });
  if (!credential) throw createError("Credential not found", 404);
  return credential;
}

// --------------------------------------------------
// Reveal (admin + password again)
// --------------------------------------------------

async function revealCredential(project, credentialUuid, password, userId, req) {
  if (keyState() !== "ok") {
    throw createError(
      "Credential storage isn't set up on the server yet (CREDENTIAL_KEY). Ask the server admin to add it.",
      503,
    );
  }

  const credential = await findCredential(project, credentialUuid);
  const meta = requestMeta(req);

  const user = await User.findOne({
    where: { id: userId, companyId: project.companyId, isActive: true },
    attributes: ["id", "passwordHash"],
  });

  const passwordOk =
    Boolean(user?.passwordHash) &&
    typeof password === "string" &&
    (await bcrypt.compare(password, user.passwordHash));

  if (!passwordOk) {
    await writeLog({ project, credential, action: "view_denied", userId, meta });

    logger.warn("Credential view denied: wrong password", {
      projectId: project.id,
      credentialUuid,
      userId,
    });

    // 403 (not 401) — the session is fine, only this check failed
    throw createError("Validation failed.", 403, [
      { field: "password", message: "That password is incorrect." },
    ]);
  }

  let secret;
  try {
    secret = decryptJson(credential.secretData);
  } catch (error) {
    logger.error("Credential could not be decrypted", {
      projectId: project.id,
      credentialUuid,
      error: error.message,
    });
    throw createError(
      "This credential can't be read with the server's current CREDENTIAL_KEY (was the key changed?).",
      409,
    );
  }

  await writeLog({ project, credential, action: "viewed", userId, meta });

  logger.info("Project credential viewed", {
    projectId: project.id,
    credentialUuid,
    userId,
  });

  return {
    uuid: credential.uuid,
    type: credential.type,
    label: credential.label,
    host: secret.host || "",
    username: secret.username || "",
    password: secret.password || "",
    notes: secret.notes || "",
  };
}

// --------------------------------------------------
// Delete
// --------------------------------------------------

async function deleteCredential(project, credentialUuid, userId, req) {
  const credential = await findCredential(project, credentialUuid);

  const transaction = await sequelize.startUnmanagedTransaction();
  try {
    // Logged first; the log line keeps the label after the row is gone
    await writeLog({
      project,
      credential,
      action: "deleted",
      userId,
      meta: requestMeta(req),
      transaction,
    });
    await credential.destroy({ transaction });
    await transaction.commit();
  } catch (error) {
    await transaction.rollback();
    throw error;
  }

  logger.info("Project credential deleted", { projectId: project.id, credentialUuid });
  return listCredentials(project);
}

// --------------------------------------------------
// Access log (admin)
// --------------------------------------------------

async function getAccessLog(project) {
  const rows = await CredentialAccessLog.findAll({
    where: { projectId: project.id },
    order: [
      ["createdAt", "DESC"],
      ["id", "DESC"],
    ],
    limit: LOG_LIMIT,
  });

  const names = await userNames(rows.map((row) => row.userId));

  return rows.map((row) => ({
    action: row.action,
    credential: row.credentialLabel,
    user: names.get(row.userId) || "Deleted user",
    ipAddress: row.ipAddress,
    at: row.createdAt,
  }));
}

module.exports = {
  DEFAULT_TYPES,
  listCredentials,
  addCredential,
  revealCredential,
  deleteCredential,
  getAccessLog,
};
