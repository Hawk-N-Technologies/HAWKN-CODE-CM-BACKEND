const { DataTypes } = require("@sequelize/core");
const sequelize = require("../config/db");

// "Project type" dropdown list, per company (P7). Admin / BDE can add new ones.
const ProjectType = sequelize.define(
  "ProjectType",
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

    name: {
      type: DataTypes.STRING(100),
      allowNull: false,
    },

    createdBy: {
      type: DataTypes.INTEGER,
      allowNull: true,
      field: "created_by",
    },
  },
  {
    tableName: "project_types",
    timestamps: true,
    underscored: true,
  },
);

module.exports = ProjectType;
