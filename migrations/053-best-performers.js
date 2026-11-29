"use strict";

/**
 * P10 — Best performer of the month.
 *
 * best_performers: one employee per company per month (month = 1st of the
 * month). Choosing again for the same month replaces the earlier choice.
 *
 * Safe to re-run: every step checks before it changes anything.
 */

module.exports = {
  async up(queryInterface, Sequelize) {
    const sequelize = queryInterface.sequelize;
    const isMysql = sequelize.dialect.name === "mysql";
    const uuidDefault = isMysql
      ? Sequelize.literal("(UUID())")
      : Sequelize.literal("gen_random_uuid()");
    const q = (column) => (isMysql ? `\`${column}\`` : `"${column}"`);

    if (await queryInterface.tableExists("best_performers")) return;

    await queryInterface.createTable("best_performers", {
      id: { type: Sequelize.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
      uuid: { type: Sequelize.UUID, allowNull: false, unique: true, defaultValue: uuidDefault },
      company_id: {
        type: Sequelize.INTEGER,
        allowNull: false,
        references: { table: "companies", field: "id" },
        onDelete: "CASCADE",
        onUpdate: "CASCADE",
      },
      employee_id: {
        type: Sequelize.INTEGER,
        allowNull: false,
        references: { table: "employees", field: "id" },
        onDelete: "CASCADE",
        onUpdate: "CASCADE",
      },
      // Always the 1st of the month (e.g. 2026-11-01)
      month: { type: Sequelize.DATEONLY, allowNull: false },
      // Optional short reason shown with the award
      note: { type: Sequelize.STRING(300), allowNull: true },
      selected_by: {
        type: Sequelize.INTEGER,
        allowNull: true,
        references: { table: "users", field: "id" },
        onDelete: "SET NULL",
        onUpdate: "CASCADE",
      },
      created_at: {
        type: Sequelize.DATE,
        allowNull: false,
        defaultValue: Sequelize.literal("CURRENT_TIMESTAMP"),
      },
      updated_at: {
        type: Sequelize.DATE,
        allowNull: false,
        defaultValue: Sequelize.literal("CURRENT_TIMESTAMP"),
      },
    });

    await queryInterface.addConstraint("best_performers", {
      fields: ["month"],
      type: "check",
      where: Sequelize.literal(`EXTRACT(DAY FROM ${q("month")}) = 1`),
      name: "chk_best_performers_first_of_month",
    });

    await queryInterface.addIndex("best_performers", ["company_id", "month"], {
      unique: true,
      name: "uq_best_performers_company_month",
    });
  },

  async down(queryInterface) {
    await queryInterface.dropTable("best_performers");
  },
};
