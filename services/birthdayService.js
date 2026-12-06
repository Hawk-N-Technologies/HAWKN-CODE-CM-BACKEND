"use strict";

/**
 * Birthdays: whose birthday is it today (India time)?
 * Shown as a cheerful line on every staff Overview page.
 * Uses employees.date_of_birth; exited employees and inactive accounts are
 * left out. Someone born on 29 February celebrates on 28 February in years
 * that aren't leap years.
 */

const { Op } = require("@sequelize/core");
const Employee = require("../models/Employee");
const User = require("../models/User");

// "2026-12-06" in India time
const todayIst = () => new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });

const isLeapYear = (year) => (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;

// Does a "YYYY-MM-DD" birth date fall on today ("YYYY-MM-DD")?
function isBirthdayOn(dateOfBirth, today) {
  const birth = String(dateOfBirth || "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(birth)) return false;

  const birthMonthDay = birth.slice(5);
  const todayMonthDay = today.slice(5);
  if (birthMonthDay === todayMonthDay) return true;

  return (
    birthMonthDay === "02-29" &&
    todayMonthDay === "02-28" &&
    !isLeapYear(Number(today.slice(0, 4)))
  );
}

async function getTodaysBirthdays(companyId, userId) {
  const today = todayIst();

  const employees = await Employee.findAll({
    where: {
      companyId,
      dateOfBirth: { [Op.ne]: null },
      employmentStatus: { [Op.ne]: "Exited" },
    },
    attributes: ["id", "uuid", "dateOfBirth"],
    include: [
      {
        model: User,
        as: "user",
        required: true,
        where: { isActive: true },
        attributes: ["id", "firstName", "lastName"],
      },
    ],
  });

  const people = employees
    .filter((employee) => isBirthdayOn(employee.dateOfBirth, today))
    .map((employee) => {
      const firstName = String(employee.user.firstName || "").trim();
      const lastName = String(employee.user.lastName || "").trim();

      return {
        uuid: employee.uuid,
        firstName: firstName || "Team member",
        name: `${firstName} ${lastName}`.trim() || "Team member",
        isYou: Number(employee.user.id) === Number(userId),
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));

  return { date: today, people };
}

module.exports = {
  getTodaysBirthdays,
  isBirthdayOn,
};
