"use strict";

const multer = require("multer");
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");

const uploadDirectory = path.resolve(
  __dirname,
  "..",
  "uploads",
  "project-planning",
);

fs.mkdirSync(uploadDirectory, { recursive: true });

const allowedExtensions = new Set([
  ".pdf",
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
  ".svg",
]);

const allowedMimeTypes = new Set([
  "application/pdf",
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/svg+xml",
]);

const storage = multer.diskStorage({
  destination(req, file, callback) {
    callback(null, uploadDirectory);
  },

  filename(req, file, callback) {
    const extension = path.extname(file.originalname).toLowerCase();
    callback(null, `${crypto.randomUUID()}${extension}`);
  },
});

const fileFilter = (req, file, callback) => {
  const extension = path.extname(file.originalname).toLowerCase();

  if (
    !allowedExtensions.has(extension) ||
    !allowedMimeTypes.has(file.mimetype)
  ) {
    return callback(
      new Error("Upload a PDF, PNG, JPG, WEBP, or SVG document."),
    );
  }

  callback(null, true);
};

const upload = multer({
  storage,
  fileFilter,
  limits: {
    fileSize: 10 * 1024 * 1024,
    files: 2,
  },
}).fields([
  { name: "erDiagram", maxCount: 1 },
  { name: "flowchart", maxCount: 1 },
]);

// Every uploaded file, from req.files of .fields() ({ erDiagram: [..], flowchart: [..] })
function uploadedFiles(req) {
  return Object.values(req.files || {}).flat();
}

// Delete files this request wrote (used when the request fails)
function removeUploadedFiles(req) {
  for (const file of uploadedFiles(req)) {
    fs.unlink(file.path, () => {});
  }
}

// Same pattern as hierarchyUpload.js: upload problems become a clear 400
// (not a 500), and nothing half-written is left on disk
function uploadPlanningDocuments(req, res, next) {
  upload(req, res, (error) => {
    if (!error) return next();

    removeUploadedFiles(req);

    const messages = {
      LIMIT_FILE_SIZE: "Each document must be 10 MB or smaller.",
      LIMIT_FILE_COUNT: "Upload one ER diagram and one flowchart at most.",
      LIMIT_UNEXPECTED_FILE: "Upload one ER diagram and one flowchart at most.",
    };

    return res.status(400).json({
      success: false,
      message: messages[error.code] || error.message,
    });
  });
}

module.exports = {
  uploadDirectory,
  uploadPlanningDocuments,
  removeUploadedFiles,
};