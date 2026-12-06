const Joi = require("joi");

/**
 * State + bank account details. Required when an employee is added (HR
 * "Add employee" and Admin "People Management"); optional when one is
 * edited, so older employees can still be saved without them.
 */
const employeeDetailsFields = {
  state: Joi.string().trim().max(100).required().messages({
    "any.required": "State is required.",
    "string.empty": "State is required.",
    "string.max": "State must be at most 100 characters.",
  }),

  bankAccountHolderName: Joi.string()
    .trim()
    .min(2)
    .max(150)
    .pattern(/^[a-zA-Z\s.'-]+$/)
    .required()
    .messages({
      "any.required": "Account holder name is required.",
      "string.empty": "Account holder name is required.",
      "string.min": "Account holder name must be at least 2 characters.",
      "string.max": "Account holder name must be at most 150 characters.",
      "string.pattern.base": "Account holder name can contain letters, spaces, dots, apostrophes and hyphens only.",
    }),

  bankAccountNumber: Joi.string()
    .trim()
    .pattern(/^\d{9,18}$/)
    .required()
    .messages({
      "any.required": "Account number is required.",
      "string.empty": "Account number is required.",
      "string.pattern.base": "Account number must contain 9 to 18 digits.",
    }),

  bankName: Joi.string().trim().min(2).max(150).required().messages({
    "any.required": "Bank name is required.",
    "string.empty": "Bank name is required.",
    "string.min": "Bank name must be at least 2 characters.",
    "string.max": "Bank name must be at most 150 characters.",
  }),

  bankIfscCode: Joi.string()
    .trim()
    .uppercase()
    .pattern(/^[A-Z]{4}0[A-Z0-9]{6}$/)
    .required()
    .messages({
      "any.required": "IFSC code is required.",
      "string.empty": "IFSC code is required.",
      "string.pattern.base": "Enter a valid 11-character IFSC code (e.g. SBIN0001234).",
    }),

  bankBranch: Joi.string().trim().max(150).allow("", null).messages({
    "string.max": "Branch name must be at most 150 characters.",
  }),

  bankAccountType: Joi.string()
    .valid("Savings", "Current", "Salary")
    .required()
    .messages({
      "any.required": "Account type is required.",
      "string.empty": "Account type is required.",
      "any.only": "Account type must be Savings, Current or Salary.",
    }),
};

const EMPLOYEE_DETAIL_KEYS = Object.keys(employeeDetailsFields);

// Adding an employee: everything above is required (except the branch)
const employeeDetailsSchema = Joi.object(employeeDetailsFields);

// Editing an employee: each field is optional, but must be valid when filled
const employeeDetailsUpdateSchema = employeeDetailsSchema.fork(
  EMPLOYEE_DETAIL_KEYS,
  (schema) => schema.optional().allow("", null),
);

const createEmployeeSchema = Joi.object({
  firstName: Joi.string().trim().min(2).max(50).required(),

  lastName: Joi.string().trim().min(2).max(50).required(),

  email: Joi.string().trim().lowercase().email().max(255).required(),

  companyEmail: Joi.string().trim().lowercase().email().max(255).allow("", null).messages({
    "string.email": "Enter a valid company email address.",
  }),

  password: Joi.string().min(8).max(128).required(),

  confirmPassword: Joi.string().valid(Joi.ref("password")).required().messages({
    "any.only": "Password and confirm password do not match.",
  }),

  roleUuid: Joi.string()
    .guid({
      version: ["uuidv4", "uuidv5"],
    })
    .required(),

  salary: Joi.number().integer().min(0).required().messages({
    "number.base": "Salary must be a valid number.",
    "number.integer": "Salary must be a whole number without decimals.",
    "number.min": "Salary cannot be negative.",
    "any.required": "Salary is required.",
  }),

  phone1: Joi.string()
    .pattern(/^\d{4,15}$/)
    .required()
    .messages({
      "any.required": "Phone number is required.",
      "string.empty": "Phone number is required.",
      "string.pattern.base": "Phone number must contain 4 to 15 digits.",
    }),

  phone2: Joi.string()
    .pattern(/^\d{4,15}$/)
    .allow("", null)
    .messages({
      "string.pattern.base": "Phone number must contain 4 to 15 digits.",
    }),

  whatsapp: Joi.string()
    .pattern(/^\d{4,15}$/)
    .allow("", null)
    .messages({
      "string.pattern.base": "WhatsApp number must contain 4 to 15 digits.",
    }),

  address: Joi.string().trim().max(500).allow("", null),

  city: Joi.string().trim().max(100).allow("", null),

  country: Joi.string().trim().max(100).allow("", null),

  phone1CountryCode: Joi.string()
    .pattern(/^\+[1-9]\d{0,2}$/)
    .allow("", null)
    .messages({
      "string.pattern.base":
        "Phone 1 country code must be a valid international dialing code.",
    }),

  phone2CountryCode: Joi.string()
    .pattern(/^\+[1-9]\d{0,2}$/)
    .allow("", null)
    .messages({
      "string.pattern.base":
        "Phone 2 country code must be a valid international dialing code.",
    }),

  whatsappCountryCode: Joi.string()
    .pattern(/^\+[1-9]\d{0,2}$/)
    .allow("", null)
    .messages({
      "string.pattern.base":
        "WhatsApp country code must be a valid international dialing code.",
    }),

  joiningDate: Joi.date().iso().allow("", null),

  dateOfBirth: Joi.date().iso().required().messages({
    "any.required": "Date of birth is required.",
    "date.base": "Date of birth must be a valid ISO date.",
    "date.format": "Date of birth must be a valid ISO date.",
  }),

  linkedinUrl: Joi.string()
    .uri({
      scheme: ["http", "https"],
    })
    .required()
    .messages({
      "any.required": "LinkedIn URL is required.",
      "string.empty": "LinkedIn URL is required.",
    }),

  githubUrl: Joi.string()
    .uri({
      scheme: ["http", "https"],
    })
    .required()
    .messages({
      "any.required": "GitHub URL is required.",
      "string.empty": "GitHub URL is required.",
    }),

  aadhaarLast4: Joi.string()
    .pattern(/^\d{12}$/)
    .required()
    .messages({
      "any.required": "Aadhaar number is required.",
      "string.empty": "Aadhaar number is required.",
      "string.pattern.base": "Aadhaar number must contain exactly 12 digits.",
    }),

  employmentType: Joi.string()
    .valid("Full Time", "Intern", "Probation")
    .default("Full Time"),

  employmentStatus: Joi.string()
    .valid("Active", "On Leave", "Exited")
    .default("Active"),

  photoUrl: Joi.string()
    .uri({
      scheme: ["http", "https"],
    })
    .allow("", null),

  ...employeeDetailsFields,
});

module.exports = {
  createEmployeeSchema,
  employeeDetailsSchema,
  employeeDetailsUpdateSchema,
  EMPLOYEE_DETAIL_KEYS,
};
