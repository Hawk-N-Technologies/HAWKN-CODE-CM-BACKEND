const express = require("express");

const projectController = require("../controllers/projectController");
const authenticate = require("../middleware/authenticate");
const validate = require("../middleware/validate");
const validateQuery = require("../middleware/validateQuery");
const brdUpload = require("../middleware/brdUpload");

const {
  projectSchema,
  projectTypeSchema,
  statusDoneSchema,
  credentialSchema,
  revealCredentialSchema,
  listProjectsQuerySchema,
} = require("../validations/project.validation");
const projectResourceController = require("../controllers/projectResourceController");
const { uploadProjectDocuments } = require("../middleware/projectDocumentUpload");

const router = express.Router();

// Admin-only (Project Lead pages will get their own routes later)
router.use(authenticate(["admin", "bde"]));

// Dropdown data: active clients + project leads — keep ABOVE "/:uuid"
router.get(
  "/options",
  authenticate(["admin", "bde"]),
  projectController.getOptions,
);

// Add a project type from the form — keep ABOVE "/:uuid"
router.post(
  "/types",
  authenticate(["admin", "bde"]),
  validate(projectTypeSchema),
  projectController.addProjectType,
);

// List: ?status= (optional)
router.get(
  "/",
  authenticate(["admin", "bde"]),
  validateQuery(listProjectsQuerySchema),
  projectController.listProjects,
);
router.get(
  "/:uuid",
  authenticate(["admin", "bde"]),
  projectController.getProject,
);

router.post(
  "/",
  authenticate(["admin", "bde"]),
  brdUpload.single("brdFile"),
  validate(projectSchema),
  projectController.createProject,
);
router.put(
  "/:uuid",
  authenticate(["admin", "bde"]),
  brdUpload.single("brdFile"),
  validate(projectSchema),
  projectController.updateProject,
);

// Only Planning / Cancelled projects
// P8: tick / untick a client or internal status
router.patch(
  "/:uuid/statuses/:statusUuid",
  authenticate(["admin", "bde"]),
  validate(statusDoneSchema),
  projectController.setStatusDone,
);

// --------------------------------------------------
// P9: documents (admin + BDE)
// --------------------------------------------------
router.get(
  "/:uuid/documents",
  authenticate(["admin", "bde"]),
  projectResourceController.listDocuments,
);
router.post(
  "/:uuid/documents",
  authenticate(["admin", "bde"]),
  uploadProjectDocuments,
  projectResourceController.uploadDocuments,
);
router.get(
  "/:uuid/documents/:documentUuid/download",
  authenticate(["admin", "bde"]),
  projectResourceController.downloadDocument,
);
router.delete(
  "/:uuid/documents/:documentUuid",
  authenticate(["admin", "bde"]),
  projectResourceController.deleteDocument,
);

// --------------------------------------------------
// P9: credentials — admin + BDE can list (no secrets) and add;
// ONLY admin can view (with their password again), delete, or see the log
// --------------------------------------------------
router.get(
  "/:uuid/credentials",
  authenticate(["admin", "bde"]),
  projectResourceController.listCredentials,
);
router.post(
  "/:uuid/credentials",
  authenticate(["admin", "bde"]),
  validate(credentialSchema),
  projectResourceController.addCredential,
);
router.get(
  "/:uuid/credentials/log",
  authenticate(["admin"]),
  projectResourceController.getAccessLog,
);
router.post(
  "/:uuid/credentials/:credentialUuid/reveal",
  authenticate(["admin"]),
  validate(revealCredentialSchema),
  projectResourceController.revealCredential,
);
router.delete(
  "/:uuid/credentials/:credentialUuid",
  authenticate(["admin"]),
  projectResourceController.deleteCredential,
);

router.delete(
  "/:uuid",
  authenticate(["admin"]),
  projectController.deleteProject,
);

module.exports = router;
