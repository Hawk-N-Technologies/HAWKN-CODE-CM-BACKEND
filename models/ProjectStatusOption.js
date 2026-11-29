const { DataTypes } = require("@sequelize/core");
const sequelize = require("../config/db");

// "Pick or add" list of status names, per company and kind (P8)
const ProjectStatusOption = sequelize.define(
  "ProjectStatusOption",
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

    // "client" or "internal"
    kind: {
      type: DataTypes.STRING(10),
      allowNull: false,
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
    tableName: "project_status_options",
    timestamps: true,
    underscored: true,
  },
);

module.exports = ProjectStatusOption;
