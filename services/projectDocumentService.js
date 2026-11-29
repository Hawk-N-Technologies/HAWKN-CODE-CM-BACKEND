"use strict";

/**
 * P9 — project documents: upload, list, download, delete.
 * Files live in uploads/project-documents under random names; the database
 * keeps the display name and the original file name.
 */

const fs = require("fs");
const path = require("path");
const ProjectDocument = require("../models/ProjectDocument");
const User = require("../models/User");
const { uploadDirectory } = require("../middleware/projectDocumentUpload");
const logger = require("../utils/logger");

function createError(message, statusCode, errors) {
  const error = new Error(message);
  error.statusCode = statusCode;
  if (errors) error.errors = errors;
  return error;
}

const removeFile = (storageKey) => {
  if (!storageKey) return;
  fs.unlink(path.join(uploadDirectory, path.basename(storageKey)), () => {});
};

// "Design spec v2.pdf" → "Design spec v2"
const baseName = (fileName) => path.basename(fileName, path.extname(fileName)).trim();

// Display names sent alongside the files: JSON array (multipart) or array
function parseNames(raw, count) {
  let names = raw;
  if (typeof names === "string") {
    try {
      names = JSON.parse(names);
    } catch {
      names = [];
    }
  }
  if (!Array.isArray(names)) names = [];
  return Array.from({ length: count }, (_, index) =>
    typeof names[index] === "string" ? names[index].trim().replace(/\s+/g, " ") : "",
  );
}

async function uploaderNames(rows) {
  const ids = [...new Set(rows.map((row) => row.uploadedBy).filter(Boolean))];
  if (!ids.length) return new Map();
  const users = await User.findAll({
    where: { id: ids },
    attributes: ["id", "firstName", "lastName"],
  });
  return new Map(users.map((user) => [user.id, `${user.firstName} ${user.lastName}`.trim()]));
}

function format(row, names) {
  return {
    uuid: row.uuid,
    name: row.name,
    fileName: row.originalName,
    mimeType: row.mimeType,
    sizeBytes: row.sizeBytes,
    uploadedBy: names.get(row.uploadedBy) || null,
    uploadedAt: row.createdAt,
  };
}

async function listDocuments(project) {
  const rows = await ProjectDocument.findAll({
    where: { projectId: project.id },
    order: [
      ["createdAt", "DESC"],
      ["id", "DESC"],
    ],
  });
  const names = await uploaderNames(rows);
  return rows.map((row) => format(row, names));
}

/**
 * files = multer files; rawNames = optional display names (same order).
 * All-or-nothing: if any name is invalid, nothing is saved and the files
 * are removed.
 */
async function uploadDocuments(project, files, rawNames, userId) {
  if (!files?.length) {
    throw createError("Choose at least one file to upload.", 400);
  }

  const names = parseNames(rawNames, files.length).map(
    (name, index) => name || baseName(files[index].originalname) || "Document",
  );

  const tooLong = names.find((name) => name.length > 150);
  if (tooLong) {
    files.forEach((file) => removeFile(file.filename));
    throw createError("Validation failed.", 400, [
      { field: "names", message: "Document names can be at most 150 characters" },
    ]);
  }

  try {
    const rows = await ProjectDocument.bulkCreate(
      files.map((file, index) => ({
        companyId: project.companyId,
        projectId: project.id,
        name: names[index],
        originalName: path.basename(file.originalname).slice(0, 255),
        storageKey: file.filename,
        mimeType: file.mimetype,
        sizeBytes: file.size,
        uploadedBy: userId || null,
      })),
    );

    logger.info("Project documents uploaded", {
      projectId: project.id,
      count: rows.length,
    });

    return listDocuments(project);
  } catch (error) {
    files.forEach((file) => removeFile(file.filename));
    throw error;
  }
}

async function findDocument(project, documentUuid) {
  const document = await ProjectDocument.findOne({
    where: { uuid: documentUuid, projectId: project.id },
  });
  if (!document) throw createError("Document not found", 404);
  return document;
}

// → { filePath, downloadName, mimeType }
async function getDocumentFile(project, documentUuid) {
  const document = await findDocument(project, documentUuid);
  const filePath = path.join(uploadDirectory, path.basename(document.storageKey));

  if (!fs.existsSync(filePath)) {
    throw createError("The file for this document is missing on the server.", 404);
  }

  return {
    filePath,
    downloadName: document.originalName,
    mimeType: document.mimeType,
  };
}

async function deleteDocument(project, documentUuid) {
  const document = await findDocument(project, documentUuid);
  const storageKey = document.storageKey;
  await document.destroy();
  removeFile(storageKey);

  logger.info("Project document deleted", { projectId: project.id, documentUuid });
}

// Before a project is deleted: its file names (rows go with the project)
async function storageKeysForProject(projectId) {
  const rows = await ProjectDocument.findAll({
    where: { projectId },
    attributes: ["storageKey"],
    raw: true,
  });
  return rows.map((row) => row.storageKey);
}

module.exports = {
  listDocuments,
  uploadDocuments,
  getDocumentFile,
  deleteDocument,
  storageKeysForProject,
  removeFile,
};
