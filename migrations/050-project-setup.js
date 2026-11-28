"use strict";

/**
 * P7 — Project setup page.
 *
 * projects:
 *   + code               short project code, unique per company (e.g. PRJ-0007).
 *                        Existing projects get PRJ-<id> so the column can be NOT NULL.
 *   + coordinator_name   client-side coordinator (optional)
 *   + coordinator_phone
 *   + coordinator_email
 *
 * project_types: the "Project type" dropdown list, per company. Admin / BDE can
 * add new types from the project form. Seeded with the old fixed list plus any
 * type already used by an existing project.
 *
 * Safe to re-run: every step checks before it changes anything.
 */

const DEFAULT_TYPES = [
  "Web Application",
  "Mobile Application",
  "Website",
  "Backend / API",
  "AI / ML",
  "Desktop Application",
  "E-commerce",
  "Other",
];

module.exports = {
  async up(queryInterface, Sequelize) {
    const sequelize = queryInterface.sequelize;
    const isMysql = sequelize.dialect.name === "mysql";
    const uuidDefault = isMysql
      ? Sequelize.literal("(UUID())")
      : Sequelize.literal("gen_random_uuid()");

    // ------------------------------------------------------------------
    // 1. New project columns
    // ------------------------------------------------------------------
    const projectColumns = await queryInterface.describeTable("projects");

    const addIfMissing = async (column, definition) => {
      if (!projectColumns[column]) {
        await queryInterface.addColumn("projects", column, definition);
      }
    };

    await addIfMissing("code", { type: Sequelize.STRING(30), allowNull: true });
    await addIfMissing("coordinator_name", { type: Sequelize.STRING(150), allowNull: true });
    await addIfMissing("coordinator_phone", { type: Sequelize.STRING(20), allowNull: true });
    await addIfMissing("coordinator_email", { type: Sequelize.STRING(255), allowNull: true });

    // ------------------------------------------------------------------
    // 2. Give every existing project a code, then make it required + unique
    // ------------------------------------------------------------------
    const [withoutCode] = await sequelize.query(
      "SELECT id FROM projects WHERE code IS NULL OR code = '' ORDER BY id",
    );

    for (const row of withoutCode) {
      await sequelize.query("UPDATE projects SET code = ? WHERE id = ?", {
        replacements: [`PRJ-${String(row.id).padStart(4, "0")}`, row.id],
      });
    }

    await queryInterface.changeColumn("projects", "code", {
      type: Sequelize.STRING(30),
      allowNull: false,
    });

    const projectIndexes = await queryInterface.showIndex("projects");
    if (!projectIndexes.some((index) => index.name === "uq_projects_company_code")) {
      await queryInterface.addIndex("projects", ["company_id", "code"], {
        unique: true,
        name: "uq_projects_company_code",
      });
    }

    // ------------------------------------------------------------------
    // 3. project_types table
    // ------------------------------------------------------------------
    if (!(await queryInterface.tableExists("project_types"))) {
      await queryInterface.createTable("project_types", {
        id: { type: Sequelize.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
        uuid: { type: Sequelize.UUID, allowNull: false, unique: true, defaultValue: uuidDefault },
        company_id: {
          type: Sequelize.INTEGER,
          allowNull: false,
          references: { table: "companies", field: "id" },
          onDelete: "CASCADE",
          onUpdate: "CASCADE",
        },
        name: { type: Sequelize.STRING(100), allowNull: false },
        created_by: {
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

      await queryInterface.addIndex("project_types", ["company_id", "name"], {
        unique: true,
        name: "uq_project_types_company_name",
      });
    }

    // ------------------------------------------------------------------
    // 4. Seed: default list + types already used by projects, per company
    // ------------------------------------------------------------------
    const [companies] = await sequelize.query("SELECT id FROM companies");

    for (const company of companies) {
      const [used] = await sequelize.query(
        `SELECT DISTINCT project_type AS name FROM projects
         WHERE company_id = ? AND project_type IS NOT NULL AND project_type <> ''`,
        { replacements: [company.id] },
      );

      const [existing] = await sequelize.query(
        "SELECT name FROM project_types WHERE company_id = ?",
        { replacements: [company.id] },
      );
      const have = new Set(existing.map((row) => row.name.trim().toLowerCase()));

      const wanted = [...DEFAULT_TYPES, ...used.map((row) => row.name.trim())];

      for (const name of wanted) {
        const key = name.toLowerCase();
        if (!name || have.has(key)) continue;
        have.add(key);

        await sequelize.query(
          "INSERT INTO project_types (company_id, name) VALUES (?, ?)",
          { replacements: [company.id, name.slice(0, 100)] },
        );
      }
    }
  },

  async down(queryInterface) {
    await queryInterface.dropTable("project_types");
    await queryInterface.removeIndex("projects", "uq_projects_company_code");
    await queryInterface.removeColumn("projects", "coordinator_email");
    await queryInterface.removeColumn("projects", "coordinator_phone");
    await queryInterface.removeColumn("projects", "coordinator_name");
    await queryInterface.removeColumn("projects", "code");
  },
};
