"use strict";

/**
 * P9 — upload for project documents: field "files", up to 10 files, 20 MB each.
 * Files get random names in uploads/project-documents (never the original).
 * Upload errors (wrong type, too big, too many) answer 400 with a clear
 * message instead of a 500.
 */

const multer = require("multer");
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");

const uploadDirectory = path.resolve(__dirname, "..", "uploads", "project-documents");

fs.mkdirSync(uploadDirectory, { recursive: true });

const MAX_FILE_SIZE = 20 * 1024 * 1024;
const MAX_FILES = 10;

// Extension → allowed MIME types. No HTML / SVG / scripts (they could run in a browser).
const ALLOWED = {
  ".pdf": ["application/pdf"],
  ".doc": ["application/msword"],
  ".docx": ["application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
  ".xls": ["application/vnd.ms-excel"],
  ".xlsx": ["application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"],
  ".ppt": ["application/vnd.ms-powerpoint"],
  ".pptx": ["application/vnd.openxmlformats-officedocument.presentationml.presentation"],
  ".txt": ["text/plain"],
  ".csv": ["text/csv", "application/vnd.ms-excel", "text/plain"],
  ".png": ["image/png"],
  ".jpg": ["image/jpeg"],
  ".jpeg": ["image/jpeg"],
  ".webp": ["image/webp"],
  ".zip": ["application/zip", "application/x-zip-compressed"],
};

const ALLOWED_LABEL = "PDF, Word, Excel, PowerPoint, TXT, CSV, PNG, JPG, WEBP or ZIP";

const storage = multer.diskStorage({
  destination(req, file, callback) {
    fs.mkdir(uploadDirectory, { recursive: true }, (error) => callback(error, uploadDirectory));
  },
  filename(req, file, callback) {
    const extension = path.extname(file.originalname).toLowerCase();
    callback(null, `${crypto.randomUUID()}${extension}`);
  },
});

function fileFilter(req, file, callback) {
  const extension = path.extname(file.originalname).toLowerCase();
  const mimeTypes = ALLOWED[extension];

  if (!mimeTypes || !mimeTypes.includes(file.mimetype)) {
    const error = new Error(`"${file.originalname}" isn't allowed. Upload ${ALLOWED_LABEL} files.`);
    error.statusCode = 400;
    return callback(error);
  }

  return callback(null, true);
}

const upload = multer({
  storage,
  fileFilter,
  limits: { fileSize: MAX_FILE_SIZE, files: MAX_FILES },
}).array("files", MAX_FILES);

// Runs multer and turns its errors into 400 answers
function uploadProjectDocuments(req, res, next) {
  upload(req, res, (error) => {
    if (!error) return next();

    // Remove anything already written before the error
    for (const file of req.files || []) {
      fs.unlink(file.path, () => {});
    }

    let message = error.message;
    if (error instanceof multer.MulterError) {
      if (error.code === "LIMIT_FILE_SIZE") message = "Each file can be at most 20 MB.";
      else if (error.code === "LIMIT_FILE_COUNT" || error.code === "LIMIT_UNEXPECTED_FILE") {
        message = `Upload at most ${MAX_FILES} files at a time.`;
      }
    }

    return res.status(400).json({ success: false, message });
  });
}

module.exports = {
  uploadDirectory,
  uploadProjectDocuments,
  MAX_FILE_SIZE,
  MAX_FILES,
};
