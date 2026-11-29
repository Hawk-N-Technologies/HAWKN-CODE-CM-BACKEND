"use strict";

/**
 * P10 — Best performer of the month. Mounted at /api/best-performers.
 *   Staff (admin, HR, developer, tester, BDE) see the awards.
 *   Only admin chooses / removes. Clients have no access.
 */

const express = require("express");
const authenticate = require("../middleware/authenticate");
const validate = require("../middleware/validate");
const { bestPerformerSchema } = require("../validations/bestPerformer.validation");
const controller = require("../controllers/bestPerformerController");

const router = express.Router();

const STAFF = ["admin", "hr", "developer", "tester", "bde"];

router.get("/", authenticate(STAFF), controller.list);
router.get("/latest", authenticate(STAFF), controller.latest);
router.get("/candidates", authenticate(["admin"]), controller.candidates);
router.put("/", authenticate(["admin"]), validate(bestPerformerSchema), controller.set);
router.delete("/:uuid", authenticate(["admin"]), controller.remove);

module.exports = router;
