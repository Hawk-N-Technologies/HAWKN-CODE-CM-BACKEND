const Joi = require("joi");

// Must match the Sequelize model and projects table CHECK constraints.
const TIERS = ["Tier I", "Tier II", "Tier III"];

const STATUSES = [
  "Planning",
  "Phase 1",
  "Phase 2",
  "Phase 3",
  "Brd Approval",
  "In Development",
  "Testing",
  "Completed",
  "On Hold",
  "Cancelled",
];

// Starting list for the "Project type" dropdown. The live list is the
// project_types table (P7) — admin / BDE can add more from the form.
const PROJECT_TYPES = [
  "Web Application",
  "Mobile Application",
  "Website",
  "Backend / API",
  "AI / ML",
  "Desktop Application",
  "E-commerce",
  "Other",
];

// --------------------------------------------------
// P8 — client / internal status lists
// Sent as a JSON object (API) or a JSON string (multipart form with a BRD).
// { client?: [{ uuid?, name, children?: [{ uuid?, name }] }], internal?: [...] }
// A missing kind = leave that list unchanged.
// --------------------------------------------------

const MAX_MAIN_STATUSES = 30;
const MAX_SUB_STATUSES = 20;

const statusNameSchema = Joi.string().trim().min(2).max(100).required().messages({
  "any.required": "Every status needs a name",
  "string.empty": "Every status needs a name",
  "string.min": "Status names need at least 2 characters",
  "string.max": "Status names can be at most 100 characters",
});

const statusUuidSchema = Joi.string().guid().allow(null, "").messages({
  "string.guid": "A status reference is invalid. Reload the page and try again.",
});

const subStatusSchema = Joi.object({
  uuid: statusUuidSchema,
  name: statusNameSchema,
});

const mainStatusSchema = Joi.object({
  uuid: statusUuidSchema,
  name: statusNameSchema,
  children: Joi.array().items(subStatusSchema).max(MAX_SUB_STATUSES).default([]).messages({
    "array.max": `A status can have at most ${MAX_SUB_STATUSES} sub-statuses`,
  }),
});

const statusListSchema = Joi.array()
  .items(mainStatusSchema)
  .max(MAX_MAIN_STATUSES)
  .messages({
    "array.max": `At most ${MAX_MAIN_STATUSES} statuses per list`,
  });

const statusesObjectSchema = Joi.object({
  client: statusListSchema,
  internal: statusListSchema,
}).prefs({ errors: { wrap: { label: false } } });

// First name repeated (any case, extra spaces ignored) in a list, or null
function findDuplicateName(items) {
  const seen = new Set();
  for (const item of items) {
    const key = item.name.trim().replace(/\s+/g, " ").toLowerCase();
    if (seen.has(key)) return item.name.trim();
    seen.add(key);
  }
  return null;
}

function parseStatuses(value, helpers) {
  let data = value;

  if (typeof data === "string") {
    if (!data.trim()) return undefined; // empty = no change
    try {
      data = JSON.parse(data);
    } catch {
      return helpers.message({ custom: "Statuses could not be read. Please try again." });
    }
  }

  const { error, value: clean } = statusesObjectSchema.validate(data, {
    abortEarly: true,
    stripUnknown: true,
  });

  if (error) {
    return helpers.message({ custom: error.details[0].message });
  }

  for (const kind of ["client", "internal"]) {
    const list = clean[kind];
    if (!list) continue;

    const label = kind === "client" ? "Client" : "Internal";

    const mainDuplicate = findDuplicateName(list);
    if (mainDuplicate) {
      return helpers.message({
        custom: `${label} statuses: "${mainDuplicate}" is listed twice`,
      });
    }

    for (const item of list) {
      const subDuplicate = findDuplicateName(item.children || []);
      if (subDuplicate) {
        return helpers.message({
          custom: `${label} statuses: "${subDuplicate}" is listed twice under "${item.name.trim()}"`,
        });
      }
    }
  }

  return clean;
}

// Project code: letters, numbers, "-" or "_", stored in capitals (e.g. PRJ-0007)
const PROJECT_CODE_REGEX = /^[A-Za-z0-9][A-Za-z0-9_-]{1,29}$/;

// Phone: digits with optional +, spaces, dashes, brackets
const PHONE_REGEX = /^\+?[0-9][0-9\s()-]{5,18}[0-9]$/;

const optionalDate = (label) =>
  Joi.date()
    .iso()
    .allow(null, "")
    .messages({
      "date.base": `${label} must be a valid date`,
      "date.format": `${label} must be YYYY-MM-DD`,
    });

// Allows:
// https://github.com/username
// https://github.com/username/repository
const GITHUB_URL_REGEX = /^https:\/\/github\.com\/[^/\s]+(?:\/[^/\s]+)?\/?$/;

// --------------------------------------------------
// P9 — GitHub repositories with a name: [{ name, url }]
// Sent as an array (API) or a JSON string (multipart form). Replaces the
// whole list; missing = unchanged.
// --------------------------------------------------

const MAX_REPOSITORIES = 10;

const repositoryItemSchema = Joi.object({
  uuid: Joi.string().guid().allow(null, ""),
  name: Joi.string().trim().min(2).max(100).required().messages({
    "any.required": "Every repository needs a name",
    "string.empty": "Every repository needs a name",
    "string.min": "Repository names need at least 2 characters",
    "string.max": "Repository names can be at most 100 characters",
  }),
  url: Joi.string().trim().max(500).pattern(GITHUB_URL_REGEX).required().messages({
    "any.required": "Every repository needs a GitHub link",
    "string.empty": "Every repository needs a GitHub link",
    "string.max": "GitHub links can be at most 500 characters",
    "string.pattern.base":
      "Enter a GitHub link like https://github.com/company/project",
  }),
});

const repositoryListSchema = Joi.array()
  .items(repositoryItemSchema)
  .max(MAX_REPOSITORIES)
  .messages({ "array.max": `At most ${MAX_REPOSITORIES} repositories` })
  .prefs({ errors: { wrap: { label: false } } });

function parseRepositories(value, helpers) {
  let data = value;

  if (typeof data === "string") {
    if (!data.trim()) return undefined; // empty = no change
    try {
      data = JSON.parse(data);
    } catch {
      return helpers.message({ custom: "Repositories could not be read. Please try again." });
    }
  }

  const { error, value: clean } = repositoryListSchema.validate(data, {
    abortEarly: true,
    stripUnknown: true,
  });

  if (error) return helpers.message({ custom: error.details[0].message });

  const seen = new Set();
  for (const item of clean) {
    const key = item.url.replace(/\/+$/, "").toLowerCase();
    if (seen.has(key)) {
      return helpers.message({ custom: `"${item.url}" is listed twice` });
    }
    seen.add(key);
  }

  return clean;
}

// GitHub links: maximum 4, one URL per line.
const githubReposSchema = Joi.string()
  .trim()
  .allow("", null)
  .custom((value, helpers) => {
    if (!value) return value;

    const urls = value
      .split(/\r?\n/)
      .map((url) => url.trim())
      .filter(Boolean);

    if (urls.length > 4) {
      return helpers.error("github.maxLinks");
    }

    const invalidUrl = urls.find((url) => !GITHUB_URL_REGEX.test(url));

    if (invalidUrl) {
      return helpers.error("github.invalidUrl", { invalidUrl });
    }

    return urls.join("\n");
  })
  .messages({
    "github.maxLinks": "Maximum 4 GitHub links allowed",
    "github.invalidUrl": "Invalid GitHub URL",
  });

// Create + edit use the same body.
const projectSchema = Joi.object({
  name: Joi.string().trim().min(2).max(255).required().messages({
    "string.empty": "Project name is required",
    "any.required": "Project name is required",
    "string.min": "Project name is too short",
    "string.max": "Project name is too long (max 255)",
  }),

  clientUuid: Joi.string().guid().required().messages({
    "any.required": "Select a client",
    "string.empty": "Select a client",
    "string.guid": "Select a client from the list",
  }),

  // Optional — a project can start without a lead.
  projectLeadUuid: Joi.string().guid().allow(null, "").messages({
    "string.guid": "Select a project lead from the list",
  }),

  tier: Joi.string()
    .valid(...TIERS)
    .default("Tier I")
    .messages({
      "any.only": `Tier must be one of: ${TIERS.join(", ")}`,
    }),

  // Must be one of the company's project types (checked in the service)
  projectType: Joi.string().trim().min(2).max(100).required().messages({
    "any.required": "Select a project type",
    "string.empty": "Select a project type",
    "string.min": "Select a project type",
    "string.max": "Project type is too long (max 100)",
  }),

  // Optional: left empty → the server generates the next PRJ-0001 style code
  code: Joi.string()
    .trim()
    .uppercase()
    .pattern(PROJECT_CODE_REGEX)
    .allow("", null)
    .messages({
      "string.pattern.base":
        "Code: 2–30 letters, numbers, - or _ (e.g. PRJ-0012)",
    }),

  coordinatorName: Joi.string().trim().max(150).allow("", null).messages({
    "string.max": "Coordinator name is too long (max 150)",
  }),

  coordinatorPhone: Joi.string()
    .trim()
    .pattern(PHONE_REGEX)
    .allow("", null)
    .messages({
      "string.pattern.base": "Enter a valid phone number",
    }),

  coordinatorEmail: Joi.string()
    .trim()
    .lowercase()
    .email({ tlds: { allow: false } })
    .max(255)
    .allow("", null)
    .messages({
      "string.email": "Enter a valid email address",
      "string.max": "Email is too long (max 255)",
    }),

  startDate: optionalDate("Start date"),

  deadline: optionalDate("Deadline"),

  internalDeadline: optionalDate("Internal deadline"),

  status: Joi.string()
    .valid(...STATUSES)
    .default("Planning")
    .messages({
      "any.only": `Status must be one of: ${STATUSES.join(", ")}`,
    }),

  progress: Joi.number().integer().min(0).max(100).default(0).messages({
    "number.base": "Progress must be a number",
    "number.integer": "Progress must be a whole number",
    "number.min": "Progress can't be below 0%",
    "number.max": "Progress can't be above 100%",
  }),

  description: Joi.string().trim().max(5000).allow("", null).messages({
    "string.max": "Description is too long (max 5000)",
  }),

  githubRepos: githubReposSchema,

  serverUrl: Joi.string()
    .trim()
    .uri({
      scheme: ["http", "https"],
    })
    .allow("", null)
    .messages({
      "string.uri": "Enter a valid server URL",
    }),

  // P8: client / internal status lists (optional)
  statuses: Joi.any().custom(parseStatuses),

  // P9: named GitHub repositories (optional; replaces githubRepos text)
  repositories: Joi.any().custom(parseRepositories),
})
  .required()
  .messages({
    "any.required": "Request body is required",
  })
  .prefs({
    errors: {
      wrap: {
        label: false,
      },
    },
  });

// Tick / untick one status: PATCH /api/admin/projects/:uuid/statuses/:statusUuid
const statusDoneSchema = Joi.object({
  isDone: Joi.boolean().strict().required().messages({
    "any.required": "isDone is required",
    "boolean.base": "isDone must be true or false",
  }),
})
  .required()
  .prefs({ errors: { wrap: { label: false } } });

// --------------------------------------------------
// P9 — credentials
// --------------------------------------------------

const credentialSchema = Joi.object({
  type: Joi.string().trim().min(2).max(50).required().messages({
    "any.required": "Choose or type a credential type",
    "string.empty": "Choose or type a credential type",
    "string.min": "Type needs at least 2 characters",
    "string.max": "Type can be at most 50 characters",
  }),
  label: Joi.string().trim().min(2).max(150).required().messages({
    "any.required": "Give this credential a name",
    "string.empty": "Give this credential a name",
    "string.min": "Name needs at least 2 characters",
    "string.max": "Name can be at most 150 characters",
  }),
  host: Joi.string().trim().max(500).allow("", null).messages({
    "string.max": "Host / URL can be at most 500 characters",
  }),
  username: Joi.string().trim().max(255).allow("", null).messages({
    "string.max": "Username can be at most 255 characters",
  }),
  // Not trimmed: spaces can be part of a password
  password: Joi.string().max(1000).allow("", null).messages({
    "string.max": "Password / secret can be at most 1000 characters",
  }),
  notes: Joi.string().trim().max(2000).allow("", null).messages({
    "string.max": "Notes can be at most 2000 characters",
  }),
})
  .custom((value, helpers) => {
    const hasSecret = ["host", "username", "password", "notes"].some(
      (key) => typeof value[key] === "string" && value[key].trim() !== "",
    );
    return hasSecret
      ? value
      : helpers.message({ custom: "Fill in at least one of host, username, password or notes" });
  })
  .required()
  .prefs({ errors: { wrap: { label: false } } });

// Viewing a credential: the admin's own password again
const revealCredentialSchema = Joi.object({
  password: Joi.string().min(1).max(200).required().messages({
    "any.required": "Enter your password",
    "string.empty": "Enter your password",
  }),
})
  .required()
  .prefs({ errors: { wrap: { label: false } } });

// Add a new project type from the form: POST /api/admin/projects/types
const projectTypeSchema = Joi.object({
  name: Joi.string().trim().min(2).max(100).required().messages({
    "any.required": "Type name is required",
    "string.empty": "Type name is required",
    "string.min": "Type name is too short",
    "string.max": "Type name is too long (max 100)",
  }),
})
  .required()
  .prefs({ errors: { wrap: { label: false } } });

const listProjectsQuerySchema = Joi.object({
  status: Joi.string()
    .valid(...STATUSES)
    .messages({
      "any.only": `Status must be one of: ${STATUSES.join(", ")}`,
    }),
});

module.exports = {
  TIERS,
  STATUSES,
  PROJECT_TYPES,
  projectSchema,
  projectTypeSchema,
  statusDoneSchema,
  credentialSchema,
  revealCredentialSchema,
  listProjectsQuerySchema,
};
