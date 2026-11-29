const Joi = require("joi");
const projectService = require("../services/projectService");
const projectStatusService = require("../services/projectStatusService");
const logger = require("../utils/logger");

// --------------------------------------------------
// Validation
// --------------------------------------------------

const uuidSchema = Joi.string().guid().required();

function invalidId(res) {
  return res.status(400).json({
    success: false,
    message: "Invalid project ID",
  });
}

// --------------------------------------------------
// Error Handler
// --------------------------------------------------

function handleError(error, res, next, logLabel, req) {
  logger.error(logLabel, {
    userId: req.user?.userId,
    companyId: req.user?.companyId,
    uuid: req.params?.uuid,
    error: error.message,
    stack: error.stack,
  });

  // Service validation errors
  if (error.statusCode && Array.isArray(error.errors)) {
    return res.status(error.statusCode).json({
      success: false,
      message: error.message,
      errors: error.errors,
    });
  }

  // Known service errors
  if (error.statusCode) {
    return res.status(error.statusCode).json({
      success: false,
      message: error.message,
    });
  }

  // Unknown errors -> global error middleware
  return next(error);
}

// --------------------------------------------------
// Get Project Options
// GET /api/admin/projects/options
// --------------------------------------------------

async function getOptions(req, res, next) {
  try {
    const data = await projectService.getOptions(req.user.companyId);

    return res.status(200).json({
      success: true,
      message: "Project options fetched successfully",
      data,
    });
  } catch (error) {
    return handleError(error, res, next, "Get project options failed", req);
  }
}

// --------------------------------------------------
// Add Project Type (P7)
// POST /api/admin/projects/types   { name }
// 201 = added, 200 = already existed (same name, any case)
// --------------------------------------------------

async function addProjectType(req, res, next) {
  try {
    const { type, created } = await projectService.addProjectType(
      req.user.companyId,
      req.body.name,
      req.user.userId,
    );

    return res.status(created ? 201 : 200).json({
      success: true,
      message: created
        ? `Project type "${type.name}" added`
        : `Project type "${type.name}" already exists`,
      data: type,
    });
  } catch (error) {
    return handleError(error, res, next, "Add project type failed", req);
  }
}

// --------------------------------------------------
// Tick / untick one status (P8)
// PATCH /api/admin/projects/:uuid/statuses/:statusUuid   { isDone }
// Returns the fresh { client, internal } lists with their %.
// --------------------------------------------------

async function setStatusDone(req, res, next) {
  try {
    const statuses = await projectStatusService.setStatusDone(
      req.params.uuid,
      req.params.statusUuid,
      req.body.isDone,
      req.user.companyId,
      req.user.userId,
    );

    return res.status(200).json({
      success: true,
      message: req.body.isDone ? "Marked as done" : "Marked as not done",
      data: statuses,
    });
  } catch (error) {
    return handleError(error, res, next, "Update project status failed", req);
  }
}

// --------------------------------------------------
// Get All Projects
// GET /api/admin/projects
// --------------------------------------------------

async function listProjects(req, res, next) {
  try {
    const {
      page = 1,
      limit = 10,
      search = "",
      status = "",
      sortBy = "createdAt",
      sortOrder = "desc",
    } = req.query ?? {};

    const data = await projectService.listProjects(req.user.companyId, {
      page: Number(page),
      limit: Number(limit),
      search,
      status,
      sortBy,
      sortOrder,
    });

    return res.status(200).json({
      success: true,
      message: "Projects fetched successfully",
      data,
    });
  } catch (error) {
    return handleError(error, res, next, "Get projects failed", req);
  }
}
// --------------------------------------------------
// Get Single Project
// GET /api/admin/projects/:uuid
// --------------------------------------------------

async function getProject(req, res, next) {
  try {
    const { error } = uuidSchema.validate(req.params.uuid);

    if (error) {
      return invalidId(res);
    }

    const data = await projectService.getProject(
      req.params.uuid,
      req.user.companyId,
    );

    return res.status(200).json({
      success: true,
      message: "Project fetched successfully",
      data,
    });
  } catch (error) {
    return handleError(error, res, next, "Get project failed", req);
  }
}

// --------------------------------------------------
// Create Project
// POST /api/admin/projects
// --------------------------------------------------

// --------------------------------------------------
// Create Project
// POST /api/admin/projects
// --------------------------------------------------

async function createProject(req, res, next) {
  try {
    const data = await projectService.createProject(
      req.user.companyId,
      req.body,
      req.user.userId,
      req.file,
    );

    return res.status(201).json({
      success: true,
      message: `Project "${data.name}" created successfully`,
      data,
    });
  } catch (error) {
    return handleError(error, res, next, "Create project failed", req);
  }
} // --------------------------------------------------
// Update Project
// PUT /api/admin/projects/:uuid
// --------------------------------------------------

async function updateProject(req, res, next) {
  try {
    const { error } = uuidSchema.validate(req.params.uuid);

    if (error) {
      return invalidId(res);
    }

    const data = await projectService.updateProject(
      req.params.uuid,
      req.user.companyId,
      req.body,
      req.user.userId,
      req.file,
    );

    return res.status(200).json({
      success: true,
      message: `Project "${data.name}" updated successfully`,
      data,
    });
  } catch (error) {
    return handleError(error, res, next, "Update project failed", req);
  }
}
// --------------------------------------------------
// Delete Project
// DELETE /api/admin/projects/:uuid
// --------------------------------------------------

async function deleteProject(req, res, next) {
  try {
    const { error } = uuidSchema.validate(req.params.uuid);

    if (error) {
      return invalidId(res);
    }

    await projectService.deleteProject(req.params.uuid, req.user.companyId);

    return res.status(200).json({
      success: true,
      message: "Project deleted successfully",
      data: null,
    });
  } catch (error) {
    return handleError(error, res, next, "Delete project failed", req);
  }
}

// --------------------------------------------------
// Exports
// --------------------------------------------------

module.exports = {
  addProjectType,
  setStatusDone,
  getOptions,
  listProjects,
  getProject,
  createProject,
  updateProject,
  deleteProject,
};
