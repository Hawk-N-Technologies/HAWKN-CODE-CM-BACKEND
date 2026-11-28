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
  listProjectsQuerySchema,
};
