"use strict";

const bestPerformerService = require("../services/bestPerformerService");
const logger = require("../utils/logger");

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function sendError(error, req, res, next, label) {
  if (error.statusCode) {
    return res.status(error.statusCode).json({
      success: false,
      message: error.message,
      ...(Array.isArray(error.errors) && { errors: error.errors }),
    });
  }
  logger.error(label, { path: req.originalUrl, error: error.message, stack: error.stack });
  return next(error);
}

// GET /api/best-performers → all awards, newest month first
async function list(req, res, next) {
  try {
    const data = await bestPerformerService.listAwards(req.user.companyId);
    return res.status(200).json({ success: true, message: "Best performers fetched", data });
  } catch (error) {
    return sendError(error, req, res, next, "List best performers failed");
  }
}

// GET /api/best-performers/latest → newest award up to this month, or null
async function latest(req, res, next) {
  try {
    const data = await bestPerformerService.getLatestAward(req.user.companyId);
    return res.status(200).json({ success: true, message: "Best performer fetched", data });
  } catch (error) {
    return sendError(error, req, res, next, "Latest best performer failed");
  }
}

// GET /api/best-performers/candidates (admin)
async function candidates(req, res, next) {
  try {
    const data = await bestPerformerService.listCandidates(req.user.companyId);
    return res.status(200).json({ success: true, message: "Employees fetched", data });
  } catch (error) {
    return sendError(error, req, res, next, "Best performer candidates failed");
  }
}

// PUT /api/best-performers (admin) { employeeUuid, month, note } → 201 new / 200 replaced
async function set(req, res, next) {
  try {
    const { award, created } = await bestPerformerService.setAward(
      req.user.companyId,
      req.body,
      req.user.userId,
    );
    return res.status(created ? 201 : 200).json({
      success: true,
      message: `${award.employee.name} is the best performer of ${award.monthLabel}`,
      data: award,
    });
  } catch (error) {
    return sendError(error, req, res, next, "Set best performer failed");
  }
}

// DELETE /api/best-performers/:uuid (admin)
async function remove(req, res, next) {
  try {
    if (!UUID_PATTERN.test(req.params.uuid || "")) {
      return res.status(404).json({ success: false, message: "Award not found" });
    }
    await bestPerformerService.removeAward(req.user.companyId, req.params.uuid);
    return res.status(200).json({ success: true, message: "Award removed" });
  } catch (error) {
    return sendError(error, req, res, next, "Remove best performer failed");
  }
}

module.exports = { list, latest, candidates, set, remove };
