const { DataTypes } = require("@sequelize/core");
const sequelize = require("../config/db");

// GitHub link of a project, with a name (P9)
const ProjectRepository = sequelize.define(
  "ProjectRepository",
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
      type: DataTypes.STRING(100),
      allowNull: false,
    },

    url: {
      type: DataTypes.STRING(500),
      allowNull: false,
    },

    position: {
      type: DataTypes.INTEGER,
      allowNull: false,
      defaultValue: 0,
    },
  },
  {
    tableName: "project_repositories",
    timestamps: true,
    underscored: true,
  },
);

module.exports = ProjectRepository;
