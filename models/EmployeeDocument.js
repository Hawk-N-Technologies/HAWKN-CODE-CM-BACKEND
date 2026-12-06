const { DataTypes } = require("@sequelize/core");
const sequelize = require("../config/db");

// Employee identity / bank documents — one file of each type per employee
const EmployeeDocument = sequelize.define(
  "EmployeeDocument",
  {
    id: {
      type: DataTypes.INTEGER,
      primaryKey: true,
      autoIncrement: true,
    },

    uuid: {
      type: DataTypes.UUID,
      allowNull: false,
      unique: true,
      defaultValue: DataTypes.UUIDV4,
    },

    companyId: {
      type: DataTypes.INTEGER,
      allowNull: false,
      field: "company_id",
    },

    employeeId: {
      type: DataTypes.INTEGER,
      allowNull: false,
      field: "employee_id",
    },

    documentType: {
      type: DataTypes.STRING(30),
      allowNull: false,
      field: "document_type",
      validate: {
        isIn: [["pan_card", "aadhaar_card", "bank_passbook", "passport_photo"]],
      },
    },

    originalName: {
      type: DataTypes.STRING(255),
      allowNull: false,
      field: "original_name",
    },

    // File name inside uploads/employee-documents (random, never the original)
    storageKey: {
      type: DataTypes.STRING(255),
      allowNull: false,
      field: "storage_key",
    },

    mimeType: {
      type: DataTypes.STRING(150),
      allowNull: false,
      field: "mime_type",
    },

    sizeBytes: {
      type: DataTypes.INTEGER,
      allowNull: false,
      field: "size_bytes",
    },

    uploadedBy: {
      type: DataTypes.INTEGER,
      allowNull: true,
      field: "uploaded_by",
    },
  },
  {
    tableName: "employee_documents",
    timestamps: true,
    underscored: true,
  },
);

module.exports = EmployeeDocument;
