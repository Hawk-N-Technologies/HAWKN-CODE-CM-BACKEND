const { Op, UniqueConstraintError } = require("@sequelize/core");

const Project = require("../models/Project");
const ProjectType = require("../models/ProjectType");
const Company = require("../models/Company");
const { PROJECT_TYPES } = require("../validations/project.validation");
const projectStatusService = require("./projectStatusService");
const projectRepositoryService = require("./projectRepositoryService");
const projectDocumentService = require("./projectDocumentService");
const { keyState } = require("../utils/credentialCrypto");
const Client = require("../models/Client");
const Employee = require("../models/Employee");
const User = require("../models/User");
const Role = require("../models/Role");
const sequelize = require("../config/db");
const logger = require("../utils/logger");
const BRD = require("../models/BRD");
const BRDVersion = require("../models/BRDVersion");
const notificationService = require("../services/notificationService");
const events = require("./eventNotifications");
// --------------------------------------------------
// Constants
// --------------------------------------------------

const MAX_ROWS = 1000;

const DUE_SOON_DAYS = 14;

const CLOSED_STATUSES = ["Completed", "Cancelled"];

const DELETABLE_STATUSES = ["Planning", "Cancelled"];

// --------------------------------------------------
// Helpers
// --------------------------------------------------

function createError(message, statusCode = 400, errors = null) {
  const error = new Error(message);

  error.statusCode = statusCode;

  if (errors) {
    error.errors = errors;
  }

  return error;
}

function getToday() {
  const today = new Date();

  const year = today.getFullYear();
  const month = String(today.getMonth() + 1).padStart(2, "0");
  const day = String(today.getDate()).padStart(2, "0");

  return `${year}-${month}-${day}`;
}

function toDateOrNull(value) {
  if (!value) {
    return null;
  }

  const date = new Date(value);

  if (Number.isNaN(date.getTime())) {
    return null;
  }

  return date.toISOString().split("T")[0];
}

function dateOnly(value) {
  if (!value) {
    return null;
  }

  return String(value).slice(0, 10);
}

function fullName(firstName, lastName) {
  return [firstName, lastName].filter(Boolean).join(" ");
}

function daysBetween(from, to) {
  return Math.round(
    (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) /
      86400000,
  );
}

// --------------------------------------------------
// Project Includes
// --------------------------------------------------
const projectIncludes = [
  {
    model: Client,
    as: "client",
    required: true,
    include: [
      {
        model: User,
        as: "user",
        required: true,
        attributes: [
          "id",
          "firstName",
          "lastName",
          "first_name",
          "last_name",
          "email",
        ],
      },
    ],
  },

  {
    model: Employee,
    as: "projectLead",
    required: false,
    include: [
      {
        model: User,
        as: "user",
        // false: a project without a lead must still load (and show in lists)
        required: false,
        attributes: [
          "id",
          "firstName",
          "lastName",
          "first_name",
          "last_name",
          "email",
        ],
      },
    ],
  },

  // BRD and its uploaded versions
  {
    model: BRD,
    as: "brd",
    required: false,
    attributes: [
      "id",
      "uuid",
      "title",
      "description",
      "status",
      "createdAt",
      "updatedAt",
    ],
    include: [
      {
        model: BRDVersion,
        as: "versions",
        required: false,
        attributes: [
          "id",
          "version",
          "fileName",
          "fileUrl",
          "mimeType",
          "fileSize",
          "uploadedBy",
          "createdAt",
        ],
      },
    ],
  },
];

// --------------------------------------------------
// Project types (P7) — the dropdown list, per company
// --------------------------------------------------

// A company with no types yet (e.g. created after migration 050) gets the
// starting list, so the dropdown is never empty.
async function ensureDefaultTypes(companyId, transaction) {
  const count = await ProjectType.count({ where: { companyId }, transaction });
  if (count > 0) return;

  await ProjectType.bulkCreate(
    PROJECT_TYPES.map((name) => ({ companyId, name })),
    { transaction, ignoreDuplicates: true },
  );
}

async function listProjectTypes(companyId, transaction) {
  await ensureDefaultTypes(companyId, transaction);

  return ProjectType.findAll({
    where: { companyId },
    order: [["name", "ASC"]],
    transaction,
  });
}

// Add a type from the form. Same name (any case) → returns the existing one.
async function addProjectType(companyId, name, userId) {
  if (!companyId) {
    throw createError("Company ID is required", 400);
  }

  const cleanName = String(name || "").trim().replace(/\s+/g, " ");

  const types = await listProjectTypes(companyId);
  const existing = types.find(
    (type) => type.name.toLowerCase() === cleanName.toLowerCase(),
  );

  if (existing) {
    return { type: { uuid: existing.uuid, name: existing.name }, created: false };
  }

  try {
    const type = await ProjectType.create({
      companyId,
      name: cleanName,
      createdBy: userId || null,
    });

    logger.info("Project type added", { companyId, name: cleanName });

    return { type: { uuid: type.uuid, name: type.name }, created: true };
  } catch (error) {
    // Someone added the same name a moment ago
    if (error instanceof UniqueConstraintError) {
      const type = await ProjectType.findOne({ where: { companyId, name: cleanName } });
      if (type) return { type: { uuid: type.uuid, name: type.name }, created: false };
    }
    throw error;
  }
}

// --------------------------------------------------
// Project code (P7) — PRJ-0001, PRJ-0002, ... per company
// --------------------------------------------------

// A unique-index error on projects (company_id, code)
function isCodeConflict(error) {
  if (!(error instanceof UniqueConstraintError)) return false;
  const detail = [
    error.cause?.constraint,
    error.parent?.constraint,
    error.original?.constraint,
    JSON.stringify(error.fields || {}),
  ].join(" ");
  return detail.includes("code");
}

async function nextProjectCode(companyId, transaction) {
  const rows = await Project.findAll({
    where: { companyId, code: { [Op.like]: "PRJ-%" } },
    attributes: ["code"],
    raw: true,
    transaction,
  });

  const highest = rows.reduce((max, row) => {
    const match = /^PRJ-(\d+)$/.exec(row.code || "");
    return match ? Math.max(max, Number(match[1])) : max;
  }, 0);

  return `PRJ-${String(highest + 1).padStart(4, "0")}`;
}

// --------------------------------------------------
// Repositories (P9)
//   repositories sent → that list is saved
//   only the old githubRepos text sent → converted into named repositories
//   neither sent → unchanged
// --------------------------------------------------

async function saveRepositoriesFrom(project, data, transaction) {
  if (Array.isArray(data.repositories)) {
    await projectRepositoryService.saveRepositories(project, data.repositories, transaction);
  } else if (data.githubRepos !== undefined) {
    await projectRepositoryService.saveRepositories(
      project,
      projectRepositoryService.fromLegacyText(data.githubRepos),
      transaction,
    );
  }
}

// --------------------------------------------------
// Format Project Response
// --------------------------------------------------
function formatProject(project) {
  const today = getToday();

  const deadline = dateOnly(project.deadline);

  const isOpen = !CLOSED_STATUSES.includes(project.status);

  const daysLeft = isOpen && deadline ? daysBetween(today, deadline) : null;

  const client = project.client;
  const projectLead = project.projectLead;
  const brd = project.brd;

  return {
    uuid: project.uuid,

    name: project.name,

    code: project.code,

    tier: project.tier,

    projectType: project.projectType,

    // Client-side coordinator (P7)
    coordinatorName: project.coordinatorName || null,

    coordinatorPhone: project.coordinatorPhone || null,

    coordinatorEmail: project.coordinatorEmail || null,

    status: project.status,

    progress: Number(project.progress),

    // % of client statuses done (P8); null = no client statuses
    clientProgress:
      project.clientProgress === null || project.clientProgress === undefined
        ? null
        : Number(project.clientProgress),

    description: project.description,

    startDate: dateOnly(project.startDate),

    deadline,

    internalDeadline: dateOnly(project.internalDeadline),

    // Project links
    githubRepos: project.githubRepos || null,

    serverUrl: project.serverUrl || null,

    createdAt: project.createdAt,

    updatedAt: project.updatedAt,

    // Deadline calculations
    daysLeft,

    isOverdue: daysLeft !== null && daysLeft < 0,

    isDueSoon: daysLeft !== null && daysLeft >= 0 && daysLeft <= DUE_SOON_DAYS,

    canDelete: DELETABLE_STATUSES.includes(project.status),

    // Client information
    client: client
      ? {
          uuid: client.uuid,

          name: client.user
            ? fullName(
                client.user.firstName || client.user.first_name,
                client.user.lastName || client.user.last_name,
              )
            : null,

          contactPerson: client.user
            ? fullName(
                client.user.firstName || client.user.first_name,
                client.user.lastName || client.user.last_name,
              )
            : null,

          email: client.user?.email || null,

          phone: client.phone || null,
        }
      : null,

    // Project lead information
    projectLead: projectLead
      ? {
          uuid: projectLead.uuid,

          fullName: projectLead.user
            ? fullName(
                projectLead.user.firstName || projectLead.user.first_name,
                projectLead.user.lastName || projectLead.user.last_name,
              )
            : null,

          email: projectLead.user?.email || null,
        }
      : null,

    // BRD information
    brd: brd
      ? {
          uuid: brd.uuid,

          title: brd.title,

          description: brd.description,

          status: brd.status,

          createdAt: brd.createdAt,

          updatedAt: brd.updatedAt,

          // All uploaded versions, newest first
          versions: (brd.versions || [])
            .slice()
            .sort((a, b) => Number(b.version) - Number(a.version))
            .map((version) => ({
              version: version.version,

              fileName: version.fileName,

              fileUrl: version.fileUrl,

              mimeType: version.mimeType,

              fileSize: version.fileSize,

              uploadedAt: version.createdAt,
            })),
        }
      : null,
  };
}
async function prepareProjectData(
  companyId,
  data,
  currentProject = null,
  transaction = undefined,
) {
  const errors = {};

  const {
    code,
    coordinatorName,
    coordinatorPhone,
    coordinatorEmail,
    clientUuid,
    projectLeadUuid,
    name,
    tier,
    projectType,
    startDate,
    deadline,
    internalDeadline,
    status,
    progress,
    description,
    githubRepos,
    serverUrl,
  } = data;

  // --------------------------------------------------
  // Client
  // --------------------------------------------------

  const clientWhere = {
    uuid: clientUuid,
    companyId,
    isActive: true,
  };

  if (currentProject?.clientId) {
    clientWhere[Op.or] = [{ isActive: true }, { id: currentProject.clientId }];
  }

  const client = await Client.findOne({
    where: clientWhere,
  });

  if (!client) {
    errors.clientUuid = "Select an active client from the list";
  }

  // --------------------------------------------------
  // Project Lead
  // --------------------------------------------------

  let projectLeadId = null;

  if (projectLeadUuid) {
    const leadWhere = {
      uuid: projectLeadUuid,
      companyId,
      employmentStatus: {
        [Op.ne]: "Exited",
      },
    };

    if (currentProject?.projectLeadId) {
      leadWhere[Op.or] = [
        {
          employmentStatus: {
            [Op.ne]: "Exited",
          },
        },
        {
          id: currentProject.projectLeadId,
        },
      ];
    }

    const projectLead = await Employee.findOne({
      where: leadWhere,

      include: [
        {
          model: User,
          as: "user",
          required: true,

          where: {
            isActive: true,
          },

          include: [
            {
              model: Role,
              as: "role",
              required: true,

              where: {
                name: "developer",
              },
            },
          ],
        },
      ],
    });

    if (!projectLead) {
      errors.projectLeadUuid = "Select a project lead from the list";
    } else {
      projectLeadId = projectLead.id;
    }
  }

  // --------------------------------------------------
  // Project type — must be in the company's list.
  // Editing a project may keep an old type that is no longer listed.
  // --------------------------------------------------

  const types = await listProjectTypes(companyId, transaction);
  const requestedType = String(projectType || "").trim();
  const matchedType = types.find(
    (type) => type.name.toLowerCase() === requestedType.toLowerCase(),
  );

  let finalType = matchedType ? matchedType.name : null;

  if (
    !finalType &&
    currentProject?.projectType &&
    currentProject.projectType.toLowerCase() === requestedType.toLowerCase()
  ) {
    finalType = currentProject.projectType;
  }

  if (!finalType) {
    errors.projectType = "Select a project type from the list (or add it first)";
  }

  // --------------------------------------------------
  // Dates
  // --------------------------------------------------

  const formattedStartDate = toDateOrNull(startDate);

  const formattedDeadline = toDateOrNull(deadline);

  const formattedInternalDeadline = toDateOrNull(internalDeadline);

  // --------------------------------------------------
  // Date Validation
  // --------------------------------------------------

  if (
    formattedStartDate &&
    formattedDeadline &&
    formattedDeadline < formattedStartDate
  ) {
    errors.deadline = "Deadline can't be before the start date";
  }

  if (
    formattedInternalDeadline &&
    formattedStartDate &&
    formattedInternalDeadline < formattedStartDate
  ) {
    errors.internalDeadline =
      "Internal deadline can't be before the start date";
  }

  if (
    formattedInternalDeadline &&
    formattedDeadline &&
    formattedInternalDeadline > formattedDeadline
  ) {
    errors.internalDeadline =
      "Internal deadline should be on or before the client deadline";
  }

  // --------------------------------------------------
  // Validation Errors
  // --------------------------------------------------

  if (Object.keys(errors).length > 0) {
    throw createError(
      "Validation failed.",
      400,
      Object.entries(errors).map(([field, message]) => ({
        field,
        message,
      })),
    );
  }

  // --------------------------------------------------
  // Duplicate Project Name
  // --------------------------------------------------

  const normalizedName = name.trim();

  const duplicateWhere = {
    companyId,
    clientId: client.id,

    name: {
      [Op.iLike]: normalizedName,
    },
  };

  if (currentProject?.id) {
    duplicateWhere.id = {
      [Op.ne]: currentProject.id,
    };
  }

  const duplicateProject = await Project.findOne({
    where: duplicateWhere,
  });

  if (duplicateProject) {
    throw createError("Validation failed.", 409, [
      {
        field: "name",
        message: "This client already has a project with this name",
      },
    ]);
  }

  // --------------------------------------------------
  // Project code — empty keeps the current code (edit) or is generated
  // on create; a typed code must be unused in this company.
  // --------------------------------------------------

  const requestedCode = code ? String(code).trim().toUpperCase() : "";

  if (requestedCode && requestedCode !== currentProject?.code) {
    const codeWhere = { companyId, code: requestedCode };

    if (currentProject?.id) {
      codeWhere.id = { [Op.ne]: currentProject.id };
    }

    const codeTaken = await Project.findOne({ where: codeWhere, transaction });

    if (codeTaken) {
      throw createError("Validation failed.", 409, [
        { field: "code", message: "Another project already uses this code" },
      ]);
    }
  }

  // Optional text: undefined (field not sent) keeps the current value
  const keepOrClean = (value, current) =>
    value === undefined ? current ?? null : String(value ?? "").trim() || null;

  // --------------------------------------------------
  // Completed Project = 100%
  // --------------------------------------------------

  const finalProgress = status === "Completed" ? 100 : Number(progress ?? 0);

  // --------------------------------------------------
  // DB Ready Values
  // --------------------------------------------------

  return {
    clientId: client.id,

    projectLeadId,

    name: normalizedName,

    ...(requestedCode ? { code: requestedCode } : {}),

    coordinatorName: keepOrClean(coordinatorName, currentProject?.coordinatorName),

    coordinatorPhone: keepOrClean(coordinatorPhone, currentProject?.coordinatorPhone),

    coordinatorEmail: keepOrClean(
      coordinatorEmail === undefined ? undefined : String(coordinatorEmail || "").toLowerCase(),
      currentProject?.coordinatorEmail,
    ),

    tier,

    projectType: finalType,

    startDate: formattedStartDate,

    deadline: formattedDeadline,

    internalDeadline: formattedInternalDeadline,

    status,

    progress: finalProgress,

    description: keepOrClean(description, currentProject?.description),

    githubRepos: keepOrClean(githubRepos, currentProject?.githubRepos),

    serverUrl: keepOrClean(serverUrl, currentProject?.serverUrl),
  };
}

// --------------------------------------------------
// Get Project Options
// --------------------------------------------------

async function getOptions(companyId) {
  try {
    if (!companyId) {
      throw createError("Company ID is required", 400);
    }

    // --------------------------------------------------
    // Clients
    // --------------------------------------------------

    const clients = await Client.findAll({
      where: {
        companyId,
        isActive: true,
      },

      include: [
        {
          model: User,
          as: "user",

          required: true,

          where: {
            isActive: true,
          },

          attributes: [
            "id",
            "firstName",
            "lastName",
            "first_name",
            "last_name",
            "email",
          ],
        },
      ],

      order: [["id", "ASC"]],
    });

    // --------------------------------------------------
    // Project Leads
    // --------------------------------------------------

    const projectLeads = await Employee.findAll({
      where: {
        companyId,

        employmentStatus: {
          [Op.ne]: "Exited",
        },
      },

      include: [
        {
          model: User,
          as: "user",

          required: true,

          where: {
            isActive: true,
          },

          attributes: [
            "id",
            "firstName",
            "lastName",
            "first_name",
            "last_name",
            "email",
          ],

          include: [
            {
              model: Role,
              as: "role",

              required: true,

              where: {
                name: "developer",
              },

              attributes: ["id", "name"],
            },
          ],
        },
      ],

      order: [["id", "ASC"]],
    });

    const projectTypes = await listProjectTypes(companyId);

    // P8: "pick or add" status names → { client: [...], internal: [...] }
    const statusOptions = await projectStatusService.listOptions(companyId);

    return {
      statusOptions,

      // P9: is the credentials vault switched on (CREDENTIAL_KEY set)?
      credentialsEnabled: keyState() === "ok",

      projectTypes: projectTypes.map((type) => ({
        uuid: type.uuid,
        name: type.name,
      })),

      clients: clients.map((client) => ({
        uuid: client.uuid,

        name: client.user
          ? fullName(
              client.user.firstName || client.user.first_name,
              client.user.lastName || client.user.last_name,
            )
          : null,

        contactPerson: client.user
          ? fullName(
              client.user.firstName || client.user.first_name,
              client.user.lastName || client.user.last_name,
            )
          : null,

        email: client.user?.email || null,
      })),

      projectLeads: projectLeads.map((employee) => ({
        uuid: employee.uuid,

        fullName: employee.user
          ? fullName(
              employee.user.firstName || employee.user.first_name,
              employee.user.lastName || employee.user.last_name,
            )
          : null,

        email: employee.user?.email || null,
      })),
    };
  } catch (error) {
    logger.error("Failed to fetch project options", {
      companyId,
      error: error.message,
      stack: error.stack,
    });

    throw error;
  }
}

// --------------------------------------------------
// Get All Projects
// --------------------------------------------------

const PROJECT_SORT_FIELDS = {
  name: "name",
  status: "status",
  tier: "tier",
  startDate: "startDate",
  deadline: "deadline",
  progress: "progress",
  createdAt: "createdAt",
};

async function listProjects(
  companyId,
  {
    page = 1,
    limit = 10,
    search = "",
    status = "",
    sortBy = "createdAt",
    sortOrder = "desc",
  } = {},
) {
  try {
    if (!companyId) {
      throw createError("Company ID is required", 400);
    }

    // Pagination
    const currentPage = Math.max(1, Number.parseInt(page, 10) || 1);

    const pageLimit = Math.min(
      100,
      Math.max(1, Number.parseInt(limit, 10) || 10),
    );

    // Sorting
    const sortField = PROJECT_SORT_FIELDS[sortBy] || "createdAt";

    const direction =
      String(sortOrder).toLowerCase() === "asc" ? "ASC" : "DESC";

    // Base filters — declare before applying search
    const where = { companyId };

    const normalizedSearch = String(search || "").trim();

    if (status) {
      where.status = status;
    }

    // Search project fields only.
    // Avoid nested User fields until their SQL mappings are confirmed.
    if (normalizedSearch) {
      const pattern = {
        [Op.iLike]: `%${normalizedSearch}%`,
      };

      where[Op.or] = [
        { name: pattern },
        { code: pattern },
        { coordinatorName: pattern },
        { projectType: pattern },
        { description: pattern },
        { status: pattern },
        { tier: pattern },
      ];
    }

    // Company-wide summary counts, independent of search and pagination
    const [
      total,
      summaryTotal,
      summaryActive,
      summaryCompleted,
      summaryOverdue,
    ] = await Promise.all([
      Project.count({
        where,
        include: projectIncludes,
        distinct: true,
        col: "id",
      }),

      Project.count({
        where: { companyId },
      }),

      Project.count({
        where: {
          companyId,
          status: {
            [Op.in]: ["Planning", "In Development", "Testing", "On Hold"],
          },
        },
      }),

      Project.count({
        where: {
          companyId,
          status: "Completed",
        },
      }),

      Project.count({
        where: {
          companyId,
          deadline: {
            [Op.lt]: getToday(),
          },
          status: {
            [Op.notIn]: ["Completed", "Cancelled"],
          },
        },
      }),
    ]);

    // Calculate pagination
    const totalPages = Math.ceil(total / pageLimit);

    const safePage = totalPages > 0 ? Math.min(currentPage, totalPages) : 1;

    const offset = (safePage - 1) * pageLimit;

    // Fetch projects matching the filters
    const projects = await Project.findAll({
      where,
      include: projectIncludes,
      distinct: true,
      limit: pageLimit,
      offset,
      order: [
        [sortField, direction],
        ["createdAt", "DESC"],
        ["id", "DESC"],
      ],
    });

    logger.info("Projects fetched", {
      companyId,
      count: projects.length,
      total,
      page: safePage,
      limit: pageLimit,
      search: normalizedSearch,
      status: status || null,
    });

    return {
      projects: projects.map(formatProject),

      pagination: {
        page: safePage,
        limit: pageLimit,
        total,
        totalPages,
        hasNextPage: safePage < totalPages,
        hasPreviousPage: safePage > 1,
      },

      summary: {
        total: summaryTotal,
        active: summaryActive,
        completed: summaryCompleted,
        overdue: summaryOverdue,
      },
    };
  } catch (error) {
    logger.error("Failed to fetch projects", {
      companyId,
      error: error.message,
      stack: error.stack,
    });

    throw error;
  }
}

// --------------------------------------------------
// Get Single Project
// --------------------------------------------------

async function getProject(uuid, companyId) {
  try {
    if (!companyId) {
      throw createError("Company ID is required", 400);
    }

    if (!uuid) {
      throw createError("Project UUID is required", 400);
    }

    const project = await Project.findOne({
      where: {
        uuid,
        companyId,
      },

      include: projectIncludes,
    });

    if (!project) {
      throw createError("Project not found", 404);
    }

    return {
      ...formatProject(project),

      // P8: { client, internal } → { items, total, done, percent, current }
      statuses: await projectStatusService.getProjectStatuses(project.id),

      // P9: named GitHub repositories [{ uuid, name, url }]
      repositories: await projectRepositoryService.listRepositories(project.id),
    };
  } catch (error) {
    logger.error("Failed to fetch project", {
      companyId,
      uuid,
      error: error.message,
      stack: error.stack,
    });

    throw error;
  }
}

// --------------------------------------------------
// Create Project
// --------------------------------------------------
async function createProject(companyId, data, userId, file) {
  const transaction = await sequelize.startUnmanagedTransaction();

  try {
    if (!companyId) {
      throw createError("Company ID is required", 400);
    }

    if (!data || typeof data !== "object") {
      throw createError("Project data is required", 400);
    }

    if (!data.name?.trim()) {
      throw createError("Project name is required", 400);
    }

    // One project created at a time per company, so two people can't get
    // the same generated code.
    await Company.findByPk(companyId, { transaction, lock: "UPDATE" });

    const values = await prepareProjectData(companyId, data, null, transaction);

    if (!values.code) {
      values.code = await nextProjectCode(companyId, transaction);
    }

    const project = await Project.create(
      {
        companyId,
        ...values,
      },
      { transaction },
    );

    // P8: client / internal statuses (optional) → also sets the progress %
    await projectStatusService.saveStatuses(project, data.statuses, userId, transaction);

    // P9: named repositories (or the old one-link-per-line text)
    await saveRepositoriesFrom(project, data, transaction);

    let brd = null;
    let brdVersion = null;

    // Create BRD only when a file is uploaded.
    if (file) {
      if (!userId) {
        throw createError("User ID is required", 400);
      }

      brd = await BRD.create(
        {
          projectId: project.id,
          clientId: project.clientId,
          companyId,
          title: `${project.name} BRD`,
          description: null,
          status: "PENDING_ADMIN_APPROVAL",
          createdBy: userId,
        },
        { transaction },
      );

      brdVersion = await BRDVersion.create(
        {
          brdId: brd.id,
          version: 1,
          fileName: file.originalname,
          fileUrl: `/uploads/brds/${file.filename}`,
          storageKey: file.filename,
          mimeType: file.mimetype,
          fileSize: file.size,
          uploadedBy: userId,
        },
        { transaction },
      );
    }

    await transaction.commit();

    logger.info("Project created", {
      companyId,
      uuid: project.uuid,
      brdUploaded: Boolean(brd),
    });

    // Notify admins after successful commit.
    if (brd && brdVersion) {
      try {
        await notificationService.notifyAdmins({
          companyId,
          type: "BRD_SUBMITTED",
          title: "BRD awaiting Admin review",
          message: `${brd.title} has been submitted for Admin approval.`,
          link: "/admin/brd",
          eventKey: `brd-submitted-${brd.id}-${brdVersion.id}`,
          metadata: {
            brdId: brd.id,
            brdTitle: brd.title,
          },
          excludeUserId: userId,
        });
      } catch (notificationError) {
        logger.error("Failed to create BRD submission notification", {
          companyId,
          userId,
          error: notificationError.message,
        });
      }
    }

    // Project created with a lead → tell them (after commit)
    if (project.projectLeadId) {
      await events.projectLeadAssigned({
        companyId,
        projectId: project.id,
        leadEmployeeId: project.projectLeadId,
        byUserId: userId,
      });
    }

    return getProject(project.uuid, companyId);
  } catch (error) {
    if (!transaction.finished) {
      await transaction.rollback();
    }

    if (isCodeConflict(error)) {
      throw createError("Validation failed.", 409, [
        { field: "code", message: "Another project already uses this code" },
      ]);
    }

    logger.error("Failed to create project", {
      companyId,
      error: error.message,
      stack: error.stack,
    });

    throw error;
  }
}
// --------------------------------------------------
// Update Project
// --------------------------------------------------
async function updateProject(projectUuid, companyId, data, userId, file) {
  const transaction = await sequelize.startUnmanagedTransaction();

  try {
    if (!projectUuid) {
      throw createError("Project UUID is required", 400);
    }

    if (!companyId) {
      throw createError("Company ID is required", 400);
    }

    const project = await Project.findOne({
      where: {
        uuid: projectUuid,
        companyId,
      },
      transaction,
      lock: "UPDATE",
    });

    if (!project) {
      throw createError("Project not found", 404);
    }

    const values = await prepareProjectData(companyId, data, project, transaction);
    const previousLeadId = project.projectLeadId;
    await project.update(values, { transaction });

    // P8: statuses sent → replace those lists; always re-sync progress, so a
    // project with internal statuses keeps its calculated %
    await projectStatusService.saveStatuses(project, data.statuses, userId, transaction);

    // P9: named repositories (or the old one-link-per-line text)
    await saveRepositoriesFrom(project, data, transaction);

    let brd = null;
    let brdVersion = null;

    // Replace BRD only when a new file is uploaded.
    if (file) {
      if (!userId) {
        throw createError("User ID is required", 400);
      }

      brd = await BRD.findOne({
        where: {
          projectId: project.id,
          companyId,
        },
        transaction,
        lock: "UPDATE",
      });

      let versionNumber = 1;

      if (!brd) {
        brd = await BRD.create(
          {
            projectId: project.id,
            clientId: project.clientId,
            companyId,
            title: `${project.name} BRD`,
            description: null,
            status: "PENDING_ADMIN_APPROVAL",
            createdBy: userId,
          },
          { transaction },
        );
      } else {
        const latestVersion = await BRDVersion.findOne({
          where: {
            brdId: brd.id,
          },
          attributes: ["id", "version"],
          order: [["version", "DESC"]],
          transaction,
          lock: "UPDATE",
        });

        versionNumber = latestVersion ? latestVersion.version + 1 : 1;

        // New submission goes back to admin approval.
        brd.status = "PENDING_ADMIN_APPROVAL";

        await brd.save({ transaction });
      }

      brdVersion = await BRDVersion.create(
        {
          brdId: brd.id,
          version: versionNumber,
          fileName: file.originalname,
          fileUrl: `/uploads/brds/${file.filename}`,
          storageKey: file.filename,
          mimeType: file.mimetype,
          fileSize: file.size,
          uploadedBy: userId,
        },
        { transaction },
      );
    }

    await transaction.commit();

    logger.info("Project updated", {
      companyId,
      projectUuid,
      brdReplaced: Boolean(brdVersion),
    });

    if (brd && brdVersion) {
      try {
        await notificationService.notifyAdmins({
          companyId,
          type: "BRD_SUBMITTED",
          title: "BRD awaiting Admin review",
          message: `${brd.title} has been submitted for Admin approval.`,
          link: "/admin/brd",
          eventKey: `brd-submitted-${brd.id}-${brdVersion.id}`,
          metadata: {
            brdId: brd.id,
            brdTitle: brd.title,
          },
          excludeUserId: userId,
        });
      } catch (notificationError) {
        logger.error("Failed to create BRD submission notification", {
          companyId,
          userId,
          error: notificationError.message,
        });
      }
    }

    // New lead on this project → tell them (after commit)
    if (
      project.projectLeadId &&
      Number(project.projectLeadId) !== Number(previousLeadId)
    ) {
      await events.projectLeadAssigned({
        companyId,
        projectId: project.id,
        leadEmployeeId: project.projectLeadId,
        byUserId: userId,
      });
    }

    return getProject(project.uuid, companyId);
  } catch (error) {
    if (!transaction.finished) {
      await transaction.rollback();
    }

    if (isCodeConflict(error)) {
      throw createError("Validation failed.", 409, [
        { field: "code", message: "Another project already uses this code" },
      ]);
    }

    logger.error("Failed to update project", {
      companyId,
      projectUuid,
      error: error.message,
      stack: error.stack,
    });

    throw error;
  }
}

// --------------------------------------------------
// Delete Project
// --------------------------------------------------

async function deleteProject(uuid, companyId) {
  try {
    if (!companyId) {
      throw createError("Company ID is required", 400);
    }

    if (!uuid) {
      throw createError("Project UUID is required", 400);
    }

    const project = await Project.findOne({
      where: {
        uuid,
        companyId,
      },
    });

    if (!project) {
      throw createError("Project not found", 404);
    }

    if (!DELETABLE_STATUSES.includes(project.status)) {
      throw createError(
        `A project that is "${project.status}" can't be deleted — only Planning or Cancelled projects can. Cancel it first if it's no longer needed.`,
        409,
      );
    }

    // P9: uploaded documents go with the project (rows cascade; files here)
    const documentFiles = await projectDocumentService.storageKeysForProject(project.id);

    await project.destroy();

    documentFiles.forEach((storageKey) => projectDocumentService.removeFile(storageKey));

    logger.info("Project deleted", {
      companyId,
      uuid,
    });

    return {
      message: "Project deleted successfully",
    };
  } catch (error) {
    logger.error("Failed to delete project", {
      companyId,
      uuid,
      error: error.message,
      stack: error.stack,
    });

    throw error;
  }
}

// --------------------------------------------------
// Exports
// --------------------------------------------------

module.exports = {
  addProjectType,
  getOptions,
  listProjects,
  getProject,
  createProject,
  updateProject,
  deleteProject,
};
