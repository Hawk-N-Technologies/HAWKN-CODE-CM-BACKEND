const Joi = require("joi");

// P10 — choose the best performer for a month (admin)
const bestPerformerSchema = Joi.object({
  employeeUuid: Joi.string().guid().required().messages({
    "any.required": "Choose an employee",
    "string.empty": "Choose an employee",
    "string.guid": "Choose an employee",
  }),
  // "2026-11"
  month: Joi.string()
    .pattern(/^\d{4}-(0[1-9]|1[0-2])$/)
    .required()
    .messages({
      "any.required": "Choose a month",
      "string.empty": "Choose a month",
      "string.pattern.base": "Choose a month",
    }),
  note: Joi.string().trim().max(300).allow("", null).messages({
    "string.max": "The note can be at most 300 characters",
  }),
})
  .required()
  .prefs({ errors: { wrap: { label: false } } });

module.exports = { bestPerformerSchema };
