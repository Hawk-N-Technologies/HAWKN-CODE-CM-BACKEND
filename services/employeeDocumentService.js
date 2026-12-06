"use strict";

/**
 * Employee documents: PAN card, Aadhaar card, bank passbook, passport photo.
 * One file of each type per employee; uploading a type again replaces it.
 * Files live in uploads/employee-documents under random names; the database
 * keeps the original file name.
 */

const fs = require("fs");
const path = require("path");
const { Op } = require("@sequelize/core");
const EmployeeDocument = require("../models/EmployeeDocument");
const Employee = require("../models/Employee");
const { uploadDirectory, DOCUMENT_FIELDS } = require("../middleware/employeeDocumentUpload");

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

// "pan_card" → "panCard" (the form field / response key)
const KEY_BY_TYPE = Object.fromEntries(
  Object.entries(DOCUMENT_FIELDS).map(([fieldName, field]) => [field.type, fieldName]),
);

function format(row) {
  return {
    uuid: row.uuid,
    type: row.documentType,
    fileName: row.originalName,
    mimeType: row.mimeType,
    sizeBytes: row.sizeBytes,
    uploadedAt: row.updatedAt || row.createdAt,
  };
}

/**
 * Documents of many employees at once → Map(employeeId → { panCard, … }).
 * A missing document is null.
 */
async function documentsByEmployee(employeeIds) {
  const ids = [...new Set(employeeIds.filter(Boolean))];
  const result = new Map(ids.map((id) => [id, emptyDocuments()]));
  if (!ids.length) return result;

  const rows = await EmployeeDocument.findAll({
    where: { employeeId: { [Op.in]: ids } },
  });

  for (const row of rows) {
    const key = KEY_BY_TYPE[row.documentType];
    if (key && result.has(row.employeeId)) result.get(row.employeeId)[key] = format(row);
  }

  return result;
}

function emptyDocuments() {
  return Object.fromEntries(Object.keys(DOCUMENT_FIELDS).map((key) => [key, null]));
}

// Adding an employee: all four documents are required
function assertAllDocuments(documents) {
  const uploaded = new Set(documents.map((item) => item.type));
  const missing = Object.entries(DOCUMENT_FIELDS).filter(([, field]) => !uploaded.has(field.type));

  if (missing.length) {
    throw createError(
      `Upload the ${missing.map(([, field]) => field.label).join(", ")}.`,
      400,
      missing.map(([fieldName, field]) => ({ field: fieldName, message: `${field.label} is required.` })),
    );
  }
}

/**
 * Saves uploaded documents for one employee inside the caller's transaction.
 * documents = [{ type, file }] (multer files). Returns the storage keys of
 * files that were replaced — delete them only after the transaction commits.
 */
async function saveDocuments({ employee, documents, uploadedBy, transaction }) {
  const replacedKeys = [];

  for (const { type, file } of documents) {
    const values = {
      originalName: path.basename(file.originalname).slice(0, 255),
      storageKey: file.filename,
      mimeType: file.mimetype,
      sizeBytes: file.size,
      uploadedBy: uploadedBy || null,
    };

    const existing = await EmployeeDocument.findOne({
      where: { employeeId: employee.id, documentType: type },
      transaction,
    });

    if (existing) {
      replacedKeys.push(existing.storageKey);
      await existing.update(values, { transaction });
    } else {
      await EmployeeDocument.create(
        { ...values, companyId: employee.companyId, employeeId: employee.id, documentType: type },
        { transaction },
      );
    }
  }

  return replacedKeys;
}

// Before an employee is deleted: their file names (rows go with the employee)
async function storageKeysForEmployee(employeeId, transaction) {
  const rows = await EmployeeDocument.findAll({
    where: { employeeId },
    attributes: ["storageKey"],
    transaction,
  });
  return rows.map((row) => row.storageKey);
}

// → { filePath, fileName, mimeType } for a document of the user's company
async function getDocumentFile(companyId, documentUuid) {
  const document = await EmployeeDocument.findOne({
    where: { uuid: documentUuid, companyId },
  });
  if (!document) throw createError("Document not found.", 404);

  // The employee must still belong to the same company
  const employee = await Employee.findOne({
    where: { id: document.employeeId, companyId },
    attributes: ["id"],
  });
  if (!employee) throw createError("Document not found.", 404);

  // basename: a stored name can never point outside the upload folder
  const filePath = path.join(uploadDirectory, path.basename(document.storageKey));
  if (!fs.existsSync(filePath)) {
    throw createError("The file for this document is missing on the server.", 404);
  }

  return {
    filePath,
    fileName: document.originalName,
    mimeType: document.mimeType,
  };
}

module.exports = {
  documentsByEmployee,
  emptyDocuments,
  assertAllDocuments,
  saveDocuments,
  storageKeysForEmployee,
  getDocumentFile,
  removeFile,
};
