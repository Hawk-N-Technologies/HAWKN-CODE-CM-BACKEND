const { DataTypes } = require("@sequelize/core");
const sequelize = require("../config/db");

// Who added / viewed / deleted a credential (P9)
const CredentialAccessLog = sequelize.define(
  "CredentialAccessLog",
  {
    id: {
      type: DataTypes.INTEGER,
      primaryKey: true,
      autoIncrement: true,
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

    credentialId: {
      type: DataTypes.INTEGER,
      allowNull: true,
      field: "credential_id",
    },

    credentialLabel: {
      type: DataTypes.STRING(150),
      allowNull: false,
      field: "credential_label",
    },

    // added | viewed | view_denied | deleted
    action: {
      type: DataTypes.STRING(20),
      allowNull: false,
    },

    userId: {
      type: DataTypes.INTEGER,
      allowNull: true,
      field: "user_id",
    },

    ipAddress: {
      type: DataTypes.STRING(64),
      allowNull: true,
      field: "ip_address",
    },

    userAgent: {
      type: DataTypes.STRING(255),
      allowNull: true,
      field: "user_agent",
    },
  },
  {
    tableName: "credential_access_logs",
    timestamps: true,
    updatedAt: false,
    underscored: true,
  },
);

module.exports = CredentialAccessLog;
