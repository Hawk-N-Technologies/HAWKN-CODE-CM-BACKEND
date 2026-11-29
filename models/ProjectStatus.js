const { DataTypes } = require("@sequelize/core");
const sequelize = require("../config/db");

// One status (or sub-status) in a project's client / internal list (P8)
const ProjectStatus = sequelize.define(
  "ProjectStatus",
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

    // "client" or "internal"
    kind: {
      type: DataTypes.STRING(10),
      allowNull: false,
    },

    // null = main status; otherwise the main status this belongs to
    parentId: {
      type: DataTypes.INTEGER,
      allowNull: true,
      field: "parent_id",
    },

    name: {
      type: DataTypes.STRING(100),
      allowNull: false,
    },

    position: {
      type: DataTypes.INTEGER,
      allowNull: false,
      defaultValue: 0,
    },

    isDone: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false,
      field: "is_done",
    },

    doneAt: {
      type: DataTypes.DATE,
      allowNull: true,
      field: "done_at",
    },

    doneBy: {
      type: DataTypes.INTEGER,
      allowNull: true,
      field: "done_by",
    },
  },
  {
    tableName: "project_statuses",
    timestamps: true,
    underscored: true,
  },
);

module.exports = ProjectStatus;
