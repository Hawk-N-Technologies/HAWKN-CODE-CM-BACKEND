"use strict";

/**
 * Employee documents (HR "Add / Edit employee" and Admin "People Management").
 *
 * Form fields, one file each:
 *   panCard        PDF, JPG, JPEG or PNG
 *   aadhaarCard    PDF, JPG, JPEG or PNG
 *   bankPassbook   PDF, JPG, JPEG or PNG
 *   passportPhoto  JPG, JPEG or PNG
 *
 * Files get random names in uploads/employee-documents (never the original).
 * Upload errors (wrong type, too big, too many) answer 400 with a clear
 * message instead of a 500, and if the request fails later (validation,
 * duplicate email, …) the files it wrote are removed again.
 */

const multer = require("multer");
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");

const uploadDirectory = path.resolve(__dirname, "..", "uploads", "employee-documents");

fs.mkdirSync(uploadDirectory, { recursive: true });

const MAX_FILE_SIZE = 5 * 1024 * 1024;

// Extension → allowed MIME types. No HTML / SVG / scripts (they could run in a browser).
const PDF_OR_IMAGE = {
  ".pdf": ["application/pdf"],
  ".jpg": ["image/jpeg"],
  ".jpeg": ["image/jpeg"],
  ".png": ["image/png"],
};

const IMAGE_ONLY = {
  ".jpg": ["image/jpeg"],
  ".jpeg": ["image/jpeg"],
  ".png": ["image/png"],
};

// Form field → document type stored in employee_documents
const DOCUMENT_FIELDS = {
  panCard: { type: "pan_card", label: "PAN card", allowed: PDF_OR_IMAGE, allowedLabel: "PDF, JPG, JPEG or PNG" },
  aadhaarCard: { type: "aadhaar_card", label: "Aadhaar card", allowed: PDF_OR_IMAGE, allowedLabel: "PDF, JPG, JPEG or PNG" },
  bankPassbook: { type: "bank_passbook", label: "Bank passbook", allowed: PDF_OR_IMAGE, allowedLabel: "PDF, JPG, JPEG or PNG" },
  passportPhoto: { type: "passport_photo", label: "Passport size photo", allowed: IMAGE_ONLY, allowedLabel: "JPG, JPEG or PNG" },
};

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
  const field = DOCUMENT_FIELDS[file.fieldname];
  const extension = path.extname(file.originalname).toLowerCase();
  const mimeTypes = field?.allowed[extension];

  if (!field || !mimeTypes || !mimeTypes.includes(file.mimetype)) {
    const error = new Error(
      field
        ? `${field.label}: upload a ${field.allowedLabel} file.`
        : "Unexpected file in the form.",
    );
    error.statusCode = 400;
    return callback(error);
  }

  return callback(null, true);
}

const upload = multer({
  storage,
  fileFilter,
  limits: { fileSize: MAX_FILE_SIZE, files: Object.keys(DOCUMENT_FIELDS).length },
}).fields(Object.keys(DOCUMENT_FIELDS).map((name) => ({ name, maxCount: 1 })));

// Every uploaded file, from req.files of .fields() ({ panCard: [..], … })
function uploadedFiles(req) {
  return Object.values(req.files || {}).flat();
}

// Delete files this request wrote
function removeUploadedFiles(req) {
  for (const file of uploadedFiles(req)) {
    fs.unlink(file.path, () => {});
  }
}

// Runs multer, turns its errors into 400 answers, and removes the files
// again when the request doesn't end in success
function uploadEmployeeDocuments(req, res, next) {
  upload(req, res, (error) => {
    if (error) {
      removeUploadedFiles(req);

      let message = error.message;
      if (error instanceof multer.MulterError) {
        if (error.code === "LIMIT_FILE_SIZE") message = "Each document can be at most 5 MB.";
        else if (error.code === "LIMIT_FILE_COUNT" || error.code === "LIMIT_UNEXPECTED_FILE") {
          message = "Upload one file for each document.";
        }
      }

      return res.status(400).json({ success: false, message });
    }

    // The controller sets req.employeeDocumentsSaved once the files are in
    // the database; any other ending (400 validation, 500, …) cleans up
    res.on("finish", () => {
      if (!req.employeeDocumentsSaved) removeUploadedFiles(req);
    });

    return next();
  });
}

// { panCard: [file] } → [{ type: "pan_card", file }]
function documentsFromRequest(req) {
  return Object.entries(DOCUMENT_FIELDS)
    .map(([fieldName, field]) => ({ type: field.type, file: req.files?.[fieldName]?.[0] }))
    .filter((item) => item.file);
}

module.exports = {
  uploadDirectory,
  uploadEmployeeDocuments,
  removeUploadedFiles,
  documentsFromRequest,
  DOCUMENT_FIELDS,
  MAX_FILE_SIZE,
};
