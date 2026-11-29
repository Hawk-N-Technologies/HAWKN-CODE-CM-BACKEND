const { DataTypes } = require("@sequelize/core");
const sequelize = require("../config/db");

// Project login (DB / server / other), secret part encrypted (P9)
const ProjectCredential = sequelize.define(
  "ProjectCredential",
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

    // e.g. "Database", "Server" — free text with suggestions
    type: {
      type: DataTypes.STRING(50),
      allowNull: false,
    },

    label: {
      type: DataTypes.STRING(150),
      allowNull: false,
    },

    // ENCRYPTED { host, username, password, notes } — see utils/credentialCrypto.js
    secretData: {
      type: DataTypes.TEXT,
      allowNull: false,
      field: "secret_data",
    },

    createdBy: {
      type: DataTypes.INTEGER,
      allowNull: true,
      field: "created_by",
    },
  },
  {
    tableName: "project_credentials",
    timestamps: true,
    underscored: true,
  },
);

module.exports = ProjectCredential;
