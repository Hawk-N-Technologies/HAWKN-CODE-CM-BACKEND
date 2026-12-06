const express = require("express");

const employeeController = require("../controllers/employeeController");
const authenticate = require("../middleware/authenticate");
const validate = require("../middleware/validate");
const { createEmployeeSchema } = require("../validations/employee.validation");
const { uploadEmployeeDocuments } = require("../middleware/employeeDocumentUpload");

const router = express.Router();

router.get(
  "/roles",
  authenticate(["hr", "admin"]),
  employeeController.getRoles,
);

router.get("/", authenticate(["hr"]), employeeController.getEmployees);
router.get("/getPeople", authenticate(["admin"]), employeeController.getPeople);

// Open an employee document (PAN, Aadhaar, passbook, photo) — HR + admin
router.get(
  "/documents/:documentUuid",
  authenticate(["hr", "admin"]),
  employeeController.downloadDocument,
);

router.get("/:id", authenticate(["hr"]), employeeController.getEmployee);

// Add / edit forms are multipart: fields + panCard, aadhaarCard,
// bankPassbook and passportPhoto files
router.post(
  "/create",
  authenticate(["admin"]),
  uploadEmployeeDocuments,
  employeeController.createPerson,
);
router.post(
  "/",
  authenticate(["hr"]),
  uploadEmployeeDocuments,
  validate(createEmployeeSchema),
  employeeController.createEmployee,
);
router.put(
  "/people/:id",
  authenticate(["admin"]),
  uploadEmployeeDocuments,
  employeeController.updatePerson,
);

// Update employee
router.put(
  "/:id",
  authenticate(["hr"]),
  uploadEmployeeDocuments,
  employeeController.updateEmployee,
);

// Delete employee
router.delete("/:id", authenticate(["hr"]), employeeController.deleteEmployee);

module.exports = router;
