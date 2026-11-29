const { Op } = require("@sequelize/core");
const {
  Project,
  Client,
  Employee,
  User,
  ProjectPhase,
  ProjectTask,
  ProjectOperation,
} = require("../models/associations");
const projectStatusService = require("./projectStatusService");
const logger = require("../utils/logger");

/**
 * Developer → My Projects (READ-ONLY).
 * A developer sees every project where THEY are the project lead:
 *   projects.project_lead_id → employees.id → employees.user_id = logged-in user
 * Uses the existing Sequelize models + associations only — no raw SQL.
 */

const MAX_ROWS = 500; // safety cap until the list gets pagination
const DUE_SOON_DAYS = 14;
const CLOSED_STATUSES = ["Completed", "Cancelled"];

// Today in India as "YYYY-MM-DD" (the company works in IST)
const todayIst = () => new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });

// Whole days between two "YYYY-MM-DD" dates (UTC → no daylight-saving drift)
const daysBetween = (from, to) =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000);

const fullName = (user) => [user?.firstName, user?.lastName].filter(Boolean).join(" ");
const dateOnly = (value) => (value ? String(value).slice(0, 10) : null);

// Only safe, useful fields go to the frontend — never internal integer ids
function toResponse(project) {
  const deadline = dateOnly(project.deadline);
  const isOpen = !CLOSED_STATUSES.includes(project.status);
  const daysLeft = isOpen && deadline ? daysBetween(todayIst(), deadline) : null;
  const clientUser = project.client?.user;

  return {
    uuid: project.uuid,
    name: project.name,
    code: project.code, // P7 project code
    tier: project.tier,
    status: project.status,
    progress: Number(project.progress),
    description: project.description,
    startDate: dateOnly(project.startDate),
    deadline,
    internalDeadline: dateOnly(project.internalDeadline),
    // Only open projects with a deadline can be late
    daysLeft,
    isOverdue: daysLeft !== null && daysLeft < 0,
    isDueSoon: daysLeft !== null && daysLeft >= 0 && daysLeft <= DUE_SOON_DAYS,
    client: {
      uuid: project.client?.uuid ?? null,
      // A client IS a user (clients.user_id) → name + email live on users
      name: fullName(clientUser) || "—",
      email: clientUser?.email ?? null,
      phone: project.client?.phone ?? null,
    },
  };
}

async function listMyProjects(userId, companyId) {
  try {
    const projects = await Project.findAll({
      where: { companyId },
      include: [
        {
          // required: true → only projects led by THIS user's employee record
          model: Employee,
          as: "projectLead",
          required: true,
          attributes: ["uuid"],
          where: { userId, companyId },
        },
        {
          model: Client,
          as: "client",
          attributes: ["uuid", "phone"],
          include: [{ model: User, as: "user", attributes: ["firstName", "lastName", "email"] }],
        },
      ],
      // Postgres puts empty deadlines last for ASC
      order: [
        ["deadline", "ASC"],
        ["createdAt", "DESC"],
      ],
      limit: MAX_ROWS,
    });

    // Open projects first, then Completed / Cancelled (stable sort keeps deadline order)
    const rows = projects
      .map(toResponse)
      .sort((a, b) => Number(CLOSED_STATUSES.includes(a.status)) - Number(CLOSED_STATUSES.includes(b.status)));

    logger.info("Developer projects fetched", { companyId, userId, count: rows.length });
    return rows;
  } catch (error) {
    logger.error("Failed to fetch developer projects", {
      companyId,
      userId,
      error: error.message,
      stack: error.stack,
    });
    throw error;
  }
}

/**
 * Project Lead dashboard numbers, across every project this user leads
 * (Cancelled projects don't count):
 *   activePhases   → phases "In Progress"
 *   openTasks      → tasks not "Done"
 *   completedTasks → tasks "Done"
 */
async function getMySummary(userId, companyId) {
  try {
    const projects = await Project.findAll({
      where: { companyId, status: { [Op.ne]: "Cancelled" } },
      attributes: ["id"],
      include: [
        {
          model: Employee,
          as: "projectLead",
          required: true,
          attributes: [],
          where: { userId, companyId },
        },
      ],
      raw: true,
    });

    const projectIds = projects.map((project) => project.id);

    if (projectIds.length === 0) {
      return { activePhases: 0, openTasks: 0, completedTasks: 0 };
    }

    const inProjects = { projectId: { [Op.in]: projectIds } };

    const [activePhases, openTasks, completedTasks] = await Promise.all([
      ProjectPhase.count({ where: { ...inProjects, status: "In Progress" } }),
      ProjectTask.count({ where: { ...inProjects, status: { [Op.ne]: "Done" } } }),
      ProjectTask.count({ where: { ...inProjects, status: "Done" } }),
    ]);

    return { activePhases, openTasks, completedTasks };
  } catch (error) {
    logger.error("Failed to fetch project lead summary", {
      companyId,
      userId,
      error: error.message,
      stack: error.stack,
    });
    throw error;
  }
}

// --------------------------------------------------
// Developer → All Projects board (P8, READ-ONLY)
//
// Every developer sees the company's projects: name, code, who's involved,
// lead, (internal) deadline, progress and the current status step.
// No client details, documents or anything editable.
// "status" = the current internal status step, or the project status when
// no internal statuses are set up. The word "internal" is never sent.
// --------------------------------------------------

const BOARD_MAX_LIMIT = 50;

async function listBoard(companyId, { search = "", page = 1, limit = 9, scope = "ongoing" } = {}) {
  try {
    const currentPage = Math.max(1, Number.parseInt(page, 10) || 1);
    const pageLimit = Math.min(BOARD_MAX_LIMIT, Math.max(1, Number.parseInt(limit, 10) || 9));
    const term = String(search || "").trim().slice(0, 100);

    const where = { companyId };

    if (scope !== "all") {
      where.status = { [Op.notIn]: CLOSED_STATUSES };
    }

    if (term) {
      // Escape LIKE wildcards so "50%" searches for "50%"
      const safe = term.replace(/[\\%_]/g, (char) => `\\${char}`);
      where[Op.or] = [
        { name: { [Op.iLike]: `%${safe}%` } },
        { code: { [Op.iLike]: `%${safe}%` } },
      ];
    }

    const result = await Project.findAndCountAll({
      where,
      attributes: ["id", "uuid", "name", "code", "status", "progress", "internalDeadline"],
      include: [
        {
          model: Employee,
          as: "projectLead",
          required: false,
          attributes: ["id"],
          include: [{ model: User, as: "user", required: false, attributes: ["firstName", "lastName"] }],
        },
      ],
      distinct: true,
      col: "id",
      limit: pageLimit,
      offset: (currentPage - 1) * pageLimit,
      order: [
        ["name", "ASC"],
        ["id", "ASC"],
      ],
    });

    const projectIds = result.rows.map((project) => project.id);

    // Team (developers + testers) from the project lead's operations plan
    const plans = projectIds.length
      ? await ProjectOperation.findAll({
          where: { companyId, projectId: projectIds },
          attributes: ["id", "projectId"],
          include: [
            {
              model: Employee,
              as: "developers",
              required: false,
              through: { attributes: [] },
              attributes: ["id"],
              include: [{ model: User, as: "user", required: false, attributes: ["firstName", "lastName"] }],
            },
            {
              model: Employee,
              as: "testers",
              required: false,
              through: { attributes: [] },
              attributes: ["id"],
              include: [{ model: User, as: "user", required: false, attributes: ["firstName", "lastName"] }],
            },
          ],
        })
      : [];

    const planByProject = new Map(plans.map((plan) => [plan.projectId, plan]));
    const statusesByProject = await projectStatusService.getStatusesForProjects(projectIds);
    const today = todayIst();

    const projects = result.rows.map((project) => {
      const leadName = fullName(project.projectLead?.user) || null;
      const plan = planByProject.get(project.id);

      // Lead first, then developers, then testers — each person once
      const members = [];
      const seen = new Set();
      const add = (employee, role) => {
        const name = fullName(employee?.user);
        if (!employee || !name || seen.has(employee.id)) return;
        seen.add(employee.id);
        members.push({ name, role });
      };

      add(project.projectLead, "Project Lead");
      (plan?.developers || []).forEach((employee) => add(employee, "Developer"));
      (plan?.testers || []).forEach((employee) => add(employee, "Tester"));

      const internal = statusesByProject.get(project.id)?.internal;
      const deadline = dateOnly(project.internalDeadline);
      const isOpen = !CLOSED_STATUSES.includes(project.status);

      return {
        uuid: project.uuid,
        name: project.name,
        code: project.code,
        status: internal?.total ? internal.current : project.status,
        progress: Number(project.progress) || 0,
        projectLead: leadName,
        members,
        deadline,
        isOverdue: Boolean(isOpen && deadline && deadline < today),
      };
    });

    const totalPages = Math.ceil(result.count / pageLimit);

    return {
      projects,
      pagination: {
        page: currentPage,
        limit: pageLimit,
        total: result.count,
        totalPages,
        hasNextPage: currentPage < totalPages,
        hasPreviousPage: currentPage > 1,
      },
    };
  } catch (error) {
    logger.error("Failed to load developer projects board", {
      companyId,
      error: error.message,
      stack: error.stack,
    });
    throw error;
  }
}

module.exports = {
  listMyProjects,
  getMySummary,
  listBoard,
};