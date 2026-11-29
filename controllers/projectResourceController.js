"use strict";

/**
 * P9 — project documents and credentials.
 * Routes: routes/projectRoutes.js (under /api/admin/projects/:uuid/...).
 * The project is always looked up inside the logged-in user's company.
 */

const Project = require("../models/Project");
const projectDocumentService = require("../services/projectDocumentService");
const projectCredentialService = require("../services/projectCredentialService");
const logger = require("../utils/logger");

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function notFound(message) {
  const error = new Error(message);
  error.statusCode = 404;
  return error;
}

async function loadProject(req) {
  const { uuid } = req.params;
  if (!UUID_PATTERN.test(uuid || "")) throw notFound("Project not found");

  const project = await Project.findOne({
    where: { uuid, companyId: req.user.companyId },
    attributes: ["id", "uuid", "companyId", "name"],
  });
  if (!project) throw notFound("Project not found");
  return project;
}

// Child ids (document / credential) must look like UUIDs too
function checkChildUuid(value, label) {
  if (!UUID_PATTERN.test(value || "")) throw notFound(`${label} not found`);
}

function sendError(error, req, res, next, label) {
  if (error.statusCode) {
    if (error.statusCode >= 500) {
      logger.error(label, { path: req.originalUrl, error: error.message });
    }
    return res.status(error.statusCode).json({
      success: false,
      message: error.message,
      ...(Array.isArray(error.errors) && { errors: error.errors }),
    });
  }
  logger.error(label, { path: req.originalUrl, error: error.message, stack: error.stack });
  return next(error);
}

// --------------------------------------------------
// Documents
// --------------------------------------------------

async function listDocuments(req, res, next) {
  try {
    const project = await loadProject(req);
    const data = await projectDocumentService.listDocuments(project);
    return res.status(200).json({ success: true, message: "Documents fetched", data });
  } catch (error) {
    return sendError(error, req, res, next, "List project documents failed");
  }
}

async function uploadDocuments(req, res, next) {
  try {
    const project = await loadProject(req);
    const data = await projectDocumentService.uploadDocuments(
      project,
      req.files,
      req.body?.names,
      req.user.userId,
    );
    const count = req.files.length;
    return res.status(201).json({
      success: true,
      message: count === 1 ? "Document uploaded" : `${count} documents uploaded`,
      data,
    });
  } catch (error) {
    // Project not found etc. → don't keep the uploaded files
    for (const file of req.files || []) projectDocumentService.removeFile(file.filename);
    return sendError(error, req, res, next, "Upload project documents failed");
  }
}

async function downloadDocument(req, res, next) {
  try {
    const project = await loadProject(req);
    checkChildUuid(req.params.documentUuid, "Document");
    const file = await projectDocumentService.getDocumentFile(project, req.params.documentUuid);

    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "private, no-store");
    // Always a download (never shown inline), with the original file name
    return res.download(file.filePath, file.downloadName, (error) => {
      if (error && !res.headersSent) {
        logger.error("Send project document failed", { error: error.message });
        res.status(500).json({ success: false, message: "Couldn't send the file." });
      }
    });
  } catch (error) {
    return sendError(error, req, res, next, "Download project document failed");
  }
}

async function deleteDocument(req, res, next) {
  try {
    const project = await loadProject(req);
    checkChildUuid(req.params.documentUuid, "Document");
    await projectDocumentService.deleteDocument(project, req.params.documentUuid);
    const data = await projectDocumentService.listDocuments(project);
    return res.status(200).json({ success: true, message: "Document deleted", data });
  } catch (error) {
    return sendError(error, req, res, next, "Delete project document failed");
  }
}

// --------------------------------------------------
// Credentials
// --------------------------------------------------

async function listCredentials(req, res, next) {
  try {
    const project = await loadProject(req);
    const data = await projectCredentialService.listCredentials(project);
    return res.status(200).json({ success: true, message: "Credentials fetched", data });
  } catch (error) {
    return sendError(error, req, res, next, "List project credentials failed");
  }
}

async function addCredential(req, res, next) {
  try {
    const project = await loadProject(req);
    const data = await projectCredentialService.addCredential(project, req.body, req.user.userId, req);
    return res.status(201).json({ success: true, message: "Credential saved (encrypted)", data });
  } catch (error) {
    return sendError(error, req, res, next, "Add project credential failed");
  }
}

async function revealCredential(req, res, next) {
  try {
    const project = await loadProject(req);
    checkChildUuid(req.params.credentialUuid, "Credential");
    const data = await projectCredentialService.revealCredential(
      project,
      req.params.credentialUuid,
      req.body.password,
      req.user.userId,
      req,
    );
    // Secrets must never be cached by the browser or a proxy
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Pragma", "no-cache");
    return res.status(200).json({ success: true, message: "Credential view logged", data });
  } catch (error) {
    return sendError(error, req, res, next, "Reveal project credential failed");
  }
}

async function deleteCredential(req, res, next) {
  try {
    const project = await loadProject(req);
    checkChildUuid(req.params.credentialUuid, "Credential");
    const data = await projectCredentialService.deleteCredential(
      project,
      req.params.credentialUuid,
      req.user.userId,
      req,
    );
    return res.status(200).json({ success: true, message: "Credential deleted", data });
  } catch (error) {
    return sendError(error, req, res, next, "Delete project credential failed");
  }
}

async function getAccessLog(req, res, next) {
  try {
    const project = await loadProject(req);
    const data = await projectCredentialService.getAccessLog(project);
    return res.status(200).json({ success: true, message: "Access log fetched", data });
  } catch (error) {
    return sendError(error, req, res, next, "Credential access log failed");
  }
}

module.exports = {
  listDocuments,
  uploadDocuments,
  downloadDocument,
  deleteDocument,
  listCredentials,
  addCredential,
  revealCredential,
  deleteCredential,
  getAccessLog,
};
