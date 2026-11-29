const { DataTypes } = require("@sequelize/core");
const sequelize = require("../config/db");

// Uploaded project document (P9)
const ProjectDocument = sequelize.define(
  "ProjectDocument",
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

    projectId: {
      type: DataTypes.INTEGER,
      allowNull: false,
      field: "project_id",
    },

    name: {
      type: DataTypes.STRING(150),
      allowNull: false,
    },

    originalName: {
      type: DataTypes.STRING(255),
      allowNull: false,
      field: "original_name",
    },

    // File name inside uploads/project-documents (random, never the original)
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
    tableName: "project_documents",
    timestamps: true,
    underscored: true,
  },
);

module.exports = ProjectDocument;
