"use strict";

const birthdayService = require("../services/birthdayService");
const logger = require("../utils/logger");

// GET /api/birthdays/today → { date, people: [{ uuid, name, firstName, isYou }] }
async function today(req, res, next) {
  try {
    const data = await birthdayService.getTodaysBirthdays(
      req.user.companyId,
      req.user.userId,
    );
    return res.status(200).json({ success: true, message: "Today's birthdays fetched", data });
  } catch (error) {
    logger.error("Get today's birthdays failed", {
      path: req.originalUrl,
      error: error.message,
      stack: error.stack,
    });
    return next(error);
  }
}

module.exports = {
  today,
};
