const { DataTypes } = require("@sequelize/core");
const sequelize = require("../config/db");

const Project = sequelize.define(
  "Project",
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

    clientId: {
      type: DataTypes.INTEGER,
      allowNull: false,
      field: "client_id",
    },

    name: {
      type: DataTypes.STRING(255),
      allowNull: false,
    },

    // Short project code, unique per company (e.g. PRJ-0007)
    code: {
      type: DataTypes.STRING(30),
      allowNull: false,
    },

    // Client-side coordinator for this project (all optional)
    coordinatorName: {
      type: DataTypes.STRING(150),
      allowNull: true,
      field: "coordinator_name",
    },

    coordinatorPhone: {
      type: DataTypes.STRING(20),
      allowNull: true,
      field: "coordinator_phone",
    },

    coordinatorEmail: {
      type: DataTypes.STRING(255),
      allowNull: true,
      field: "coordinator_email",
    },

    projectLeadId: {
      type: DataTypes.INTEGER,
      allowNull: true,
      field: "project_lead_id",
    },

    tier: {
      type: DataTypes.STRING(30),
      allowNull: false,
      defaultValue: "Tier I",
      validate: {
        isIn: [["Tier I", "Tier II", "Tier III"]],
      },
    },

    projectType: {
      type: DataTypes.STRING(100),
      allowNull: true,
      field: "project_type",
    },

    startDate: {
      type: DataTypes.DATEONLY,
      allowNull: true,
      field: "start_date",
    },

    deadline: {
      type: DataTypes.DATEONLY,
      allowNull: true,
    },

    internalDeadline: {
      type: DataTypes.DATEONLY,
      allowNull: true,
      field: "internal_deadline",
    },

    status: {
      type: DataTypes.STRING(50),
      allowNull: false,
      defaultValue: "Planning",
      validate: {
        isIn: [
          [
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
          ],
        ],
      },
    },

    progress: {
      type: DataTypes.INTEGER,
      allowNull: false,
      defaultValue: 0,
      validate: {
        min: 0,
        max: 100,
        isInt: true,
      },
    },

    // % of client statuses done (P8). null = no client statuses set up.
    // The internal-status % is written to "progress".
    clientProgress: {
      type: DataTypes.INTEGER,
      allowNull: true,
      field: "client_progress",
    },

    description: {
      type: DataTypes.TEXT,
      allowNull: true,
    },

    githubRepos: {
      type: DataTypes.TEXT,
      allowNull: true,
      field: "github_repos",
    },

    serverUrl: {
      type: DataTypes.TEXT,
      allowNull: true,
      field: "server_url",
      validate: {
        isUrl: true,
      },
    },
  },
  {
    tableName: "projects",
    timestamps: true,
    underscored: true,
  },
);

module.exports = Project;
