"use strict";

/**
 * P8 — Client & internal statuses of a project, and the % completion.
 *
 * Each project has two lists ("kinds"):
 *   client   → what the client sees. Its % is saved in projects.client_progress.
 *   internal → the team's own steps. Its % is saved in projects.progress
 *              (the progress shown on internal pages and the developer board).
 *
 * A main status can have sub-statuses (one level).
 *   % done  = finished ÷ all, counting each sub-status, plus each main status
 *             that has no sub-statuses. A main status with sub-statuses is
 *             done exactly when all its sub-statuses are done.
 *   current = the first main status (in order) that isn't done; with its first
 *             unfinished sub-status, e.g. "Development · API integration".
 *
 * A project with no internal statuses keeps its manual progress (P7 form).
 * A Completed project always shows 100%.
 */

const sequelize = require("../config/db");
const Project = require("../models/Project");
const ProjectStatus = require("../models/ProjectStatus");
const ProjectStatusOption = require("../models/ProjectStatusOption");
const logger = require("../utils/logger");

const KINDS = ["client", "internal"];

// Starting "pick or add" lists (same as migration 051)
const DEFAULT_OPTIONS = {
  client: [
    "Requirement Gathering",
    "BRD Approval",
    "Design",
    "Development",
    "Testing",
    "UAT",
    "Deployment",
    "Handover",
  ],
  internal: [
    "Planning",
    "UI/UX Design",
    "Frontend Development",
    "Backend Development",
    "Integration",
    "Internal Testing",
    "Bug Fixing",
    "Deployment",
  ],
};

function createError(message, statusCode = 500, errors = undefined) {
  const error = new Error(message);
  error.statusCode = statusCode;
  if (errors) error.errors = errors;
  return error;
}

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const cleanName = (value) =>
  String(value ?? "")
    .trim()
    .replace(/\s+/g, " ");

// --------------------------------------------------
// "Pick or add" options
// --------------------------------------------------

async function ensureDefaultOptions(companyId, transaction) {
  const count = await ProjectStatusOption.count({
    where: { companyId },
    transaction,
  });
  if (count > 0) return;

  const rows = [];
  for (const kind of KINDS) {
    for (const name of DEFAULT_OPTIONS[kind]) {
      rows.push({ companyId, kind, name });
    }
  }

  await ProjectStatusOption.bulkCreate(rows, {
    transaction,
    ignoreDuplicates: true,
  });
}

// { client: ["Design", ...], internal: [...] } sorted A→Z
async function listOptions(companyId, transaction) {
  await ensureDefaultOptions(companyId, transaction);

  const rows = await ProjectStatusOption.findAll({
    where: { companyId },
    attributes: ["kind", "name"],
    order: [["name", "ASC"]],
    raw: true,
    transaction,
  });

  const result = { client: [], internal: [] };
  for (const row of rows) {
    if (result[row.kind]) result[row.kind].push(row.name);
  }
  return result;
}

// New main-status names typed in the form join the "pick" list
async function rememberOptions(companyId, kind, names, userId, transaction) {
  const existing = await ProjectStatusOption.findAll({
    where: { companyId, kind },
    attributes: ["name"],
    raw: true,
    transaction,
  });
  const have = new Set(existing.map((row) => row.name.toLowerCase()));

  const fresh = [];
  for (const name of names) {
    const key = name.toLowerCase();
    if (have.has(key)) continue;
    have.add(key);
    fresh.push({ companyId, kind, name, createdBy: userId || null });
  }

  if (fresh.length) {
    await ProjectStatusOption.bulkCreate(fresh, {
      transaction,
      ignoreDuplicates: true,
    });
  }
}

// --------------------------------------------------
// Tree building + % maths (pure — no database)
// --------------------------------------------------

// Flat rows (one kind) → ordered tree
function buildTree(rows) {
  const byPosition = (a, b) => a.position - b.position || a.id - b.id;

  const mains = rows.filter((row) => !row.parentId).sort(byPosition);

  return mains.map((main) => ({
    row: main,
    children: rows.filter((row) => row.parentId === main.id).sort(byPosition),
  }));
}

// Tree → { items, total, done, percent, current }
function summarise(tree) {
  let total = 0;
  let done = 0;
  let current = null;

  const items = tree.map(({ row, children }) => {
    const mainDone = children.length
      ? children.every((child) => child.isDone)
      : Boolean(row.isDone);

    if (children.length) {
      total += children.length;
      done += children.filter((child) => child.isDone).length;
    } else {
      total += 1;
      if (row.isDone) done += 1;
    }

    if (!current && !mainDone) {
      const nextChild = children.find((child) => !child.isDone);
      current = nextChild ? `${row.name} · ${nextChild.name}` : row.name;
    }

    return {
      uuid: row.uuid,
      name: row.name,
      isDone: mainDone,
      doneAt: mainDone && !children.length ? row.doneAt || null : null,
      children: children.map((child) => ({
        uuid: child.uuid,
        name: child.name,
        isDone: Boolean(child.isDone),
        doneAt: child.isDone ? child.doneAt || null : null,
      })),
    };
  });

  const percent = total ? Math.round((done / total) * 100) : null;

  if (total && done === total) current = "Completed";

  return { items, total, done, percent, current };
}

// --------------------------------------------------
// Reading
// --------------------------------------------------

// { client: summary, internal: summary } for one project
async function getProjectStatuses(projectId, transaction) {
  const rows = await ProjectStatus.findAll({
    where: { projectId },
    transaction,
  });

  const result = {};
  for (const kind of KINDS) {
    result[kind] = summarise(buildTree(rows.filter((row) => row.kind === kind)));
  }
  return result;
}

// Many projects at once (lists / board): Map projectId → { client, internal }
async function getStatusesForProjects(projectIds, transaction) {
  const map = new Map();
  if (!projectIds.length) return map;

  const rows = await ProjectStatus.findAll({
    where: { projectId: projectIds },
    transaction,
  });

  for (const projectId of projectIds) {
    const own = rows.filter((row) => row.projectId === projectId);
    const entry = {};
    for (const kind of KINDS) {
      entry[kind] = summarise(buildTree(own.filter((row) => row.kind === kind)));
    }
    map.set(projectId, entry);
  }

  return map;
}

// --------------------------------------------------
// Keep projects.progress / client_progress in step with the lists
// --------------------------------------------------

async function syncProgress(project, transaction) {
  const statuses = await getProjectStatuses(project.id, transaction);

  const updates = {
    clientProgress: statuses.client.total ? statuses.client.percent : null,
  };

  // Internal list present → it decides progress; otherwise keep manual value.
  // A Completed project is always 100% (same rule as the form and delivery).
  if (statuses.internal.total) {
    updates.progress =
      project.status === "Completed" ? 100 : statuses.internal.percent;
  }

  await Project.update(updates, {
    where: { id: project.id },
    transaction,
  });

  return statuses;
}

// --------------------------------------------------
// Saving the lists from the project form
// --------------------------------------------------

/**
 * Replace one kind's list with what the form sent, keeping the "done" state
 * of statuses that are still there (matched by uuid).
 *
 * items = [{ uuid?, name, children: [{ uuid?, name }] }] — already validated.
 * A uuid that isn't from this project + kind is treated as a new status.
 */
async function replaceKind(project, kind, items, userId, transaction) {
  const existing = await ProjectStatus.findAll({
    where: { projectId: project.id, kind },
    transaction,
  });
  const byUuid = new Map(existing.map((row) => [row.uuid, row]));
  const used = new Set();

  const keep = async (item, parentId, position) => {
    const name = cleanName(item.name);
    const match = item.uuid && !used.has(item.uuid) ? byUuid.get(item.uuid) : null;

    if (match) {
      used.add(match.uuid);
      await match.update({ name, parentId, position }, { transaction });
      return match;
    }

    return ProjectStatus.create(
      {
        companyId: project.companyId,
        projectId: project.id,
        kind,
        parentId,
        name,
        position,
        isDone: false,
      },
      { transaction },
    );
  };

  for (const [mainIndex, item] of items.entries()) {
    const main = await keep(item, null, mainIndex);

    for (const [childIndex, child] of (item.children || []).entries()) {
      await keep(child, main.id, childIndex);
    }
  }

  // Remove what the form dropped. Every kept status was already re-attached
  // above, so nothing kept still points at a dropped one.
  const droppedIds = existing
    .filter((row) => !used.has(row.uuid))
    .map((row) => row.id);

  if (droppedIds.length) {
    await ProjectStatus.destroy({ where: { id: droppedIds }, transaction });
  }

  // A main status with sub-statuses mirrors them
  const rows = await ProjectStatus.findAll({
    where: { projectId: project.id, kind },
    transaction,
  });

  for (const main of rows.filter((row) => !row.parentId)) {
    const children = rows.filter((row) => row.parentId === main.id);
    if (!children.length) continue;

    const allDone = children.every((child) => child.isDone);
    if (allDone !== Boolean(main.isDone)) {
      await main.update(
        {
          isDone: allDone,
          doneAt: allDone ? new Date() : null,
          doneBy: allDone ? userId || null : null,
        },
        { transaction },
      );
    }
  }

  await rememberOptions(
    project.companyId,
    kind,
    items.map((item) => cleanName(item.name)),
    userId,
    transaction,
  );
}

/**
 * statuses = { client?: [...], internal?: [...] }. A missing kind is left as
 * it is. Always re-syncs progress afterwards.
 */
async function saveStatuses(project, statuses, userId, transaction) {
  for (const kind of KINDS) {
    if (Array.isArray(statuses?.[kind])) {
      await replaceKind(project, kind, statuses[kind], userId, transaction);
    }
  }

  return syncProgress(project, transaction);
}

// --------------------------------------------------
// Ticking a status done / not done
// --------------------------------------------------

/**
 * Main status with sub-statuses → all its sub-statuses follow.
 * Sub-status → its main status is done when all of them are.
 * Returns the project's fresh { client, internal } summaries.
 *
 * onlyKind (P9): "internal" → a client status answers "not found"
 * (used for project leads, who may tick internal statuses only).
 */
async function setStatusDone(
  projectUuid,
  statusUuid,
  isDone,
  companyId,
  userId,
  { onlyKind = null } = {},
) {
  if (!companyId) throw createError("Company ID is required", 400);

  // A malformed id can't match anything (and would be a database error)
  if (!UUID_PATTERN.test(projectUuid || "")) throw createError("Project not found", 404);
  if (!UUID_PATTERN.test(statusUuid || "")) throw createError("Status not found", 404);

  const transaction = await sequelize.startUnmanagedTransaction();

  try {
    const project = await Project.findOne({
      where: { uuid: projectUuid, companyId },
      transaction,
      lock: "UPDATE",
    });

    if (!project) throw createError("Project not found", 404);

    const status = await ProjectStatus.findOne({
      where: {
        uuid: statusUuid,
        projectId: project.id,
        ...(onlyKind ? { kind: onlyKind } : {}),
      },
      transaction,
    });

    if (!status) throw createError("Status not found", 404);

    const stamp = {
      isDone,
      doneAt: isDone ? new Date() : null,
      doneBy: isDone ? userId || null : null,
    };

    const children = await ProjectStatus.findAll({
      where: { parentId: status.id },
      transaction,
    });

    if (children.length) {
      // Main status → every sub-status follows (keep existing done times)
      for (const child of children) {
        if (Boolean(child.isDone) !== isDone) {
          await child.update(stamp, { transaction });
        }
      }
      await status.update(stamp, { transaction });
    } else {
      await status.update(stamp, { transaction });

      if (status.parentId) {
        const siblings = await ProjectStatus.findAll({
          where: { parentId: status.parentId },
          transaction,
        });
        const allDone = siblings.every((row) => row.isDone);

        const parent = await ProjectStatus.findByPk(status.parentId, { transaction });
        if (parent && Boolean(parent.isDone) !== allDone) {
          await parent.update(
            {
              isDone: allDone,
              doneAt: allDone ? new Date() : null,
              doneBy: allDone ? userId || null : null,
            },
            { transaction },
          );
        }
      }
    }

    const statuses = await syncProgress(project, transaction);

    await transaction.commit();

    logger.info("Project status updated", {
      projectUuid,
      statusUuid,
      isDone,
      companyId,
    });

    return statuses;
  } catch (error) {
    await transaction.rollback();
    throw error;
  }
}

module.exports = {
  KINDS,
  DEFAULT_OPTIONS,
  listOptions,
  summarise,
  buildTree,
  getProjectStatuses,
  getStatusesForProjects,
  saveStatuses,
  syncProgress,
  setStatusDone,
};
