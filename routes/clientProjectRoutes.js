const express = require("express");

const clientProjectController = require("../controllers/clientProjectController");
const clientProjectPhasesController = require("../controllers/clientProjectPhasesController");
const authenticate = require("../middleware/authenticate");
const { projectFrom, requireProjectAccess } = require("../middleware/projectAccess");
const projectStatusService = require("../services/projectStatusService");

/**
 * Client dashboard is read-only.
 * Clients can access only their own projects and project progress.
 */
const router = express.Router();

router.use(authenticate(["client"]));

router.get("/", clientProjectController.getDashboardProjects);

router.get(
  "/:projectUuid/phases",
  clientProjectPhasesController.getProjectPhases,
);

router.get("/", clientProjectController.listProjects);

// P10: the client's own status steps for one of THEIR projects (read-only).
// Only the client list — internal statuses are never sent to clients.
router.get(
  "/:projectUuid/statuses",
  requireProjectAccess(projectFrom.param("projectUuid")),
  async (req, res, next) => {
    try {
      const statuses = await projectStatusService.getProjectStatuses(
        req.projectAccess.project.id,
      );
      return res.status(200).json({
        success: true,
        message: "Project steps fetched",
        data: { client: statuses.client },
      });
    } catch (error) {
      return next(error);
    }
  },
);

module.exports = router;
