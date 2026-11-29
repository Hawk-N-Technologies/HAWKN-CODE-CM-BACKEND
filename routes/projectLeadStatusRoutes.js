"use strict";

/**
 * P9 add-on — a project lead ticks their OWN project's INTERNAL statuses.
 * Mounted at /api/project-lead/statuses.
 *
 *   GET   /:projectUuid                → { internal } list with its %
 *   PATCH /:projectUuid/:statusUuid    → { isDone } → fresh { internal }
 *
 * Client statuses are never shown or changed here (admin / BDE only).
 */

const express = require("express");
const authenticate = require("../middleware/authenticate");
const validate = require("../middleware/validate");
const { projectFrom, requireLeadOfProject } = require("../middleware/projectAccess");
const { statusDoneSchema } = require("../validations/project.validation");
const projectStatusService = require("../services/projectStatusService");

const router = express.Router();

router.use(authenticate(["developer"]));

router.get(
  "/:projectUuid",
  requireLeadOfProject(projectFrom.param("projectUuid")),
  async (req, res, next) => {
    try {
      const { project } = req.projectAccess;
      const statuses = await projectStatusService.getProjectStatuses(project.id);
      return res.status(200).json({
        success: true,
        message: "Statuses fetched",
        data: { internal: statuses.internal },
      });
    } catch (error) {
      return next(error);
    }
  },
);

router.patch(
  "/:projectUuid/:statusUuid",
  requireLeadOfProject(projectFrom.param("projectUuid")),
  validate(statusDoneSchema),
  async (req, res, next) => {
    try {
      const { project } = req.projectAccess;
      const statuses = await projectStatusService.setStatusDone(
        project.uuid,
        req.params.statusUuid,
        req.body.isDone,
        req.user.companyId,
        req.user.userId,
        { onlyKind: "internal" },
      );
      return res.status(200).json({
        success: true,
        message: req.body.isDone ? "Marked as done" : "Marked as not done",
        data: { internal: statuses.internal },
      });
    } catch (error) {
      if (error.statusCode) {
        return res.status(error.statusCode).json({ success: false, message: error.message });
      }
      return next(error);
    }
  },
);

module.exports = router;
