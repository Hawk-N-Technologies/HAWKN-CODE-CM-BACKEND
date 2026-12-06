"use strict";

/**
 * P10 — Best performer of the month.
 *
 *   Admin picks an employee for a month (this month or an earlier one).
 *   One per month: picking again for the same month replaces the choice.
 *   Everyone on staff sees the latest award on their dashboard and the full
 *   list on the "Best Performers" page. The winner gets a notification.
 *
 * Months are India time ("this month" = the current month in Asia/Kolkata).
 */

const { Op } = require("@sequelize/core");
const { Employee, User, Role } = require("../models/associations");
const BestPerformer = require("../models/BestPerformer");
const eventNotifications = require("./eventNotifications");
const logger = require("../utils/logger");

const LIST_LIMIT = 60; // five years of months

// Each role's "Best Performers" page (frontend routes)
const PAGE_BY_ROLE = {
  admin: "/admin/best-performers",
  hr: "/hr/best-performers",
  bde: "/bd/best-performers",
  developer: "/developer/best-performers",
  tester: "/tester/best-performers",
  ceo: "/admin/best-performers",
};

const ROLE_LABELS = {
  admin: "Admin",
  hr: "HR",
  developer: "Developer",
  tester: "Tester",
  bde: "Business Development",
  ceo: "CEO",
};

function createError(message, statusCode, errors) {
  const error = new Error(message);
  error.statusCode = statusCode;
  if (errors) error.errors = errors;
  return error;
}

// "2026-11-29" in India time → "2026-11-01"
const currentMonthStart = () =>
  `${new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" }).slice(0, 7)}-01`;

// "2026-11-01" → "November 2026"
function monthLabel(monthStart) {
  const [year, month] = String(monthStart).split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, 1)).toLocaleDateString("en-IN", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });
}

const fullName = (user) => [user?.firstName, user?.lastName].filter(Boolean).join(" ");

const employeeInclude = {
  model: Employee,
  as: "employee",
  attributes: ["id", "uuid", "photoUrl"],
  include: [
    {
      model: User,
      as: "user",
      attributes: ["firstName", "lastName"],
      include: [{ model: Role, as: "role", attributes: ["name"] }],
    },
  ],
};

// BestPerformer has no association in models/associations.js, so the
// employee is loaded separately (keeps shared files untouched).
async function withEmployees(rows) {
  const ids = [...new Set(rows.map((row) => row.employeeId))];
  if (!ids.length) return new Map();

  const employees = await Employee.findAll({
    where: { id: ids },
    attributes: employeeInclude.attributes,
    include: employeeInclude.include,
  });

  return new Map(employees.map((employee) => [employee.id, employee]));
}

function format(row, employees) {
  const employee = employees.get(row.employeeId);
  const role = employee?.user?.role?.name;
  const month = String(row.month).slice(0, 10);

  return {
    uuid: row.uuid,
    month: month.slice(0, 7), // "2026-11"
    monthLabel: monthLabel(month),
    isCurrentMonth: month === currentMonthStart(),
    note: row.note || null,
    employee: {
      uuid: employee?.uuid ?? null,
      name: fullName(employee?.user) || "Former employee",
      role: ROLE_LABELS[role] || null,
      photoUrl: employee?.photoUrl || null,
    },
  };
}

// --------------------------------------------------
// Reading (all staff)
// --------------------------------------------------

async function listAwards(companyId) {
  const rows = await BestPerformer.findAll({
    where: { companyId },
    order: [["month", "DESC"]],
    limit: LIST_LIMIT,
  });
  const employees = await withEmployees(rows);
  return rows.map((row) => format(row, employees));
}

// The newest award up to this month (null if none yet)
async function getLatestAward(companyId) {
  const row = await BestPerformer.findOne({
    where: { companyId, month: { [Op.lte]: currentMonthStart() } },
    order: [["month", "DESC"]],
  });
  if (!row) return null;
  const employees = await withEmployees([row]);
  return format(row, employees);
}

// --------------------------------------------------
// Admin
// --------------------------------------------------

// Staff who can be chosen: active / on-leave employees with an active login
async function listCandidates(companyId) {
  const employees = await Employee.findAll({
    where: { companyId, employmentStatus: { [Op.ne]: "Exited" } },
    attributes: ["id", "uuid"],
    include: [
      {
        model: User,
        as: "user",
        required: true,
        where: { isActive: true },
        attributes: ["firstName", "lastName"],
        include: [{ model: Role, as: "role", attributes: ["name"] }],
      },
    ],
  });

  return employees
    .filter((employee) => employee.user?.role?.name !== "client")
    .map((employee) => ({
      uuid: employee.uuid,
      name: fullName(employee.user),
      role: ROLE_LABELS[employee.user?.role?.name] || null,
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

// data = { employeeUuid, month: "YYYY-MM", note } — already validated
async function setAward(companyId, data, userId) {
  const month = `${data.month}-01`;

  if (month > currentMonthStart()) {
    throw createError("Validation failed.", 400, [
      { field: "month", message: "You can't choose a best performer for a future month." },
    ]);
  }

  const employee = await Employee.findOne({
    where: {
      uuid: data.employeeUuid,
      companyId,
      employmentStatus: { [Op.ne]: "Exited" },
    },
    attributes: ["id"],
    include: [
      {
        model: User,
        as: "user",
        required: true,
        where: { isActive: true },
        attributes: ["id"],
        include: [{ model: Role, as: "role", attributes: ["name"] }],
      },
    ],
  });

  if (!employee || employee.user?.role?.name === "client") {
    throw createError("Validation failed.", 400, [
      { field: "employeeUuid", message: "Choose an active employee." },
    ]);
  }

  const note = String(data.note ?? "").trim() || null;

  const existing = await BestPerformer.findOne({ where: { companyId, month } });
  let row;
  let winnerChanged = true;

  if (existing) {
    winnerChanged = existing.employeeId !== employee.id;
    row = await existing.update({ employeeId: employee.id, note, selectedBy: userId || null });
  } else {
    row = await BestPerformer.create({
      companyId,
      employeeId: employee.id,
      month,
      note,
      selectedBy: userId || null,
    });
  }

  logger.info("Best performer set", { companyId, month, employeeId: employee.id });

  if (winnerChanged) {
    // Never throws (see eventNotifications)
    await eventNotifications.bestPerformerSelected({
      companyId,
      employeeId: employee.id,
      monthLabel: monthLabel(month),
      month: data.month,
      link: PAGE_BY_ROLE[employee.user?.role?.name] || null,
      byUserId: userId,
    });
  }

  const employees = await withEmployees([row]);
  return { award: format(row, employees), created: !existing };
}

async function removeAward(companyId, uuid) {
  const row = await BestPerformer.findOne({ where: { uuid, companyId } });
  if (!row) throw createError("Award not found", 404);
  await row.destroy();
  logger.info("Best performer removed", { companyId, uuid });
}

module.exports = {
  listAwards,
  getLatestAward,
  listCandidates,
  setAward,
  removeAward,
  // exported for tests
  currentMonthStart,
  monthLabel,
};
