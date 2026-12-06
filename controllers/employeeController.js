const employeeService = require("../services/employeeService");
const employeeDocumentService = require("../services/employeeDocumentService");
const { documentsFromRequest } = require("../middleware/employeeDocumentUpload");
const logger = require("../utils/logger");

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Uploaded documents + who uploaded them, for the service
function documentOptions(req) {
  return {
    documents: documentsFromRequest(req),
    uploadedBy: req.user.userId,
  };
}

// Field-level errors (e.g. bank details) go back with the message
const fieldErrors = (error) =>
  Array.isArray(error.errors) ? { errors: error.errors } : {};

const getEmployees = async (req, res) => {
  try {
    const companyId = req.user.companyId;

    const { search, page = 1, limit = 10, status, role } = req.query;

    const result = await employeeService.getAllEmployees(companyId, {
      search,
      page: Number(page),
      limit: Number(limit),
      status,
      role,
    });

    return res.status(200).json({
      success: true,
      data: result.rows,
      pagination: result.pagination,
    });
  } catch (error) {
    req.logger?.error?.("Get employees error:", {
      message: error.message,
      stack: error.stack,
    });

    return res.status(error.statusCode || 500).json({
      success: false,
      message: error.message || "Failed to fetch employees.",
    });
  }
};

const getEmployee = async (req, res) => {
  try {
    const companyId = req.user.companyId;
    const { id } = req.params;

    const employee = await employeeService.getEmployeeById(id, companyId);

    if (!employee) {
      return res.status(404).json({
        success: false,
        message: "Employee not found.",
      });
    }

    return res.status(200).json({
      success: true,
      data: employee,
    });
  } catch (error) {
    logger.error("Get employee error", { error: error?.message, stack: error?.stack });

    return res.status(500).json({
      success: false,
      message: "Failed to fetch employee.",
    });
  }
};

const getRoles = async (req, res) => {
  try {
    const roles = await employeeService.getAllRoles();

    return res.status(200).json({
      success: true,
      data: roles,
    });
  } catch (error) {
    logger.error("Get roles error", { error: error?.message, stack: error?.stack });

    return res.status(500).json({
      success: false,
      message: "Failed to fetch roles.",
    });
  }
};

const createEmployee = async (req, res) => {
  try {
    const companyId = req.user.companyId;
   

    const employee = await employeeService.createEmployee(
      req.body,
      companyId,
      documentOptions(req),
    );
    req.employeeDocumentsSaved = true;

    return res.status(201).json({
      success: true,
      message: "Employee created successfully.",
      data: employee,
    });
  } catch (error) {
    logger.error("Create employee error", { error: error?.message, stack: error?.stack });

    if (
      error.statusCode === 400 ||
      error.message === "Invalid or inactive role." ||
      error.message === "A user with this email already exists."
    ) {
      return res.status(400).json({
        success: false,
        message: error.message,
        ...fieldErrors(error),
      });
    }

    return res.status(500).json({
      success: false,
      message: "Failed to create employee.",
    });
  }
};

const updateEmployee = async (req, res) => {
  try {
    const companyId = req.user.companyId;
    const { id } = req.params;
    const employee = await employeeService.updateEmployee(
      id,
      companyId,
      req.body,
      documentOptions(req),
    );
    req.employeeDocumentsSaved = true;

    return res.status(200).json({
      success: true,
      message: "Employee updated successfully.",
      data: employee,
    });
  } catch (error) {
    logger.error("Update employee error", { error: error?.message, stack: error?.stack });

    if (
      error.statusCode === 400 ||
      error.message === "Employee not found." ||
      error.message === "Invalid or inactive role."
    ) {
      return res.status(400).json({
        success: false,
        message: error.message,
        ...fieldErrors(error),
      });
    }

    return res.status(500).json({
      success: false,
      message: "Failed to update employee.",
    });
  }
};

const deleteEmployee = async (req, res) => {
  try {
    const companyId = req.user.companyId;
    const { id } = req.params;

    await employeeService.deleteEmployee(id, companyId);

    return res.status(200).json({
      success: true,
      message: "Employee deleted successfully.",
    });
  } catch (error) {
    logger.error("Delete employee error", { error: error?.message, stack: error?.stack });

    if (error.message === "Employee not found.") {
      return res.status(404).json({
        success: false,
        message: error.message,
      });
    }

    return res.status(500).json({
      success: false,
      message: "Failed to delete employee.",
    });
  }
};

async function getPeople(req, res) {
  try {
    const companyId = req.user.companyId;

    const { search, page = 1, limit = 10, status, role } = req.query;
    const result = await employeeService.getPeople(companyId, {
      search,
      page: Number(page),
      limit: Number(limit),
      status,
      role,
    });

    return res.status(200).json({
      success: true,
      data: result.rows,
      pagination: result.pagination,
    });
  } catch (error) {
    req.logger?.error?.("Failed to fetch people", {
      error: error.message,
      stack: error.stack,
    });

    return res.status(error.statusCode || 500).json({
      success: false,
      message: error.message || "Failed to fetch people",
    });
  }
}

async function createPerson(req, res) {
  try {
    const companyId = req.user.companyId;

    const person = await employeeService.createPerson(
      req.body,
      companyId,
      documentOptions(req),
    );
    req.employeeDocumentsSaved = true;

    return res.status(201).json({
      success: true,
      message: "Person created successfully.",
      data: person,
    });
  } catch (error) {
    logger.error("Create person error", { error: error?.message, stack: error?.stack });

    return res.status(400).json({
      success: false,
      message: error.message || "Failed to create person.",
      ...fieldErrors(error),
    });
  }
}

async function updatePerson(req, res) {
  try {
    const companyId = req.user.companyId;
    const personId = req.params.id;
    const person = await employeeService.updatePerson(
      req.body,
      personId,
      companyId,
      documentOptions(req),
    );
    req.employeeDocumentsSaved = true;

    return res.status(200).json({
      success: true,
      message: "Person updated successfully.",
      data: person,
    });
  } catch (error) {
    logger.error("Update person error", { error: error?.message, stack: error?.stack });

    return res.status(400).json({
      success: false,
      message: error.message || "Failed to update person.",
      ...fieldErrors(error),
    });
  }
}

// Opens one employee document (PDF / image) of the user's company in the browser
async function downloadDocument(req, res) {
  try {
    if (!UUID_PATTERN.test(req.params.documentUuid || "")) {
      return res.status(404).json({ success: false, message: "Document not found." });
    }

    const file = await employeeDocumentService.getDocumentFile(
      req.user.companyId,
      req.params.documentUuid,
    );

    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader("Content-Type", file.mimeType);
    // Shown in the browser tab; saving it keeps the original file name
    res.setHeader(
      "Content-Disposition",
      `inline; filename*=UTF-8''${encodeURIComponent(file.fileName)}`,
    );

    return res.sendFile(file.filePath, (error) => {
      if (error && !res.headersSent) {
        logger.error("Send employee document failed", { error: error.message });
        res.status(500).json({ success: false, message: "Couldn't open the document." });
      }
    });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({ success: false, message: error.message });
    }

    logger.error("Open employee document error", { error: error?.message, stack: error?.stack });
    return res.status(500).json({ success: false, message: "Couldn't open the document." });
  }
}

module.exports = {
  getEmployees,
  getEmployee,
  getRoles,
  createEmployee,
  updateEmployee,
  deleteEmployee,
  getPeople,
  createPerson,
  updatePerson,
  downloadDocument,
};
