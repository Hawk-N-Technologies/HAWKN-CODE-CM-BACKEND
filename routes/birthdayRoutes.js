"use strict";

/**
 * Birthdays. Mounted at /api/birthdays.
 *   Every staff member (admin, CEO, HR, developer, tester, BDE) sees whose
 *   birthday it is today on their Overview page. Clients have no access.
 */

const express = require("express");
const authenticate = require("../middleware/authenticate");
const controller = require("../controllers/birthdayController");

const router = express.Router();

const STAFF = ["admin", "hr", "developer", "tester", "bde"];

router.get("/today", authenticate(STAFF), controller.today);

module.exports = router;
