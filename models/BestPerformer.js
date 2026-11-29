const { DataTypes } = require("@sequelize/core");
const sequelize = require("../config/db");

// Best performer of the month (P10) — one per company per month
const BestPerformer = sequelize.define(
  "BestPerformer",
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

    // Always the 1st of the month, "YYYY-MM-01"
    month: {
      type: DataTypes.DATEONLY,
      allowNull: false,
    },

    note: {
      type: DataTypes.STRING(300),
      allowNull: true,
    },

    selectedBy: {
      type: DataTypes.INTEGER,
      allowNull: true,
      field: "selected_by",
    },
  },
  {
    tableName: "best_performers",
    timestamps: true,
    underscored: true,
  },
);

module.exports = BestPerformer;
