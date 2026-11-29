"use strict";

/**
 * P8 — Client & internal statuses, % completion.
 *
 * project_status_options: the "pick or add" list of status names, per company
 *                         and per kind ("client" / "internal").
 * project_statuses:       each project's own status list for each kind.
 *                         A status can have sub-statuses (one level, parent_id).
 *                         % done = finished statuses ÷ all statuses, where a
 *                         status with sub-statuses counts through them.
 * projects.client_progress: the client-status % (shown to the client).
 *                         The internal-status % goes into projects.progress.
 *
 * Safe to re-run: every step checks before it changes anything.
 */

const DEFAULT_OPTIONS = {
  client: [
    "Requirement Gathering",
    "BRD Approval",
    "Design",
    "Development",
    "Testing",
    "UAT",
    "Deployment",
    "Handover",
  ],
  internal: [
    "Planning",
    "UI/UX Design",
    "Frontend Development",
    "Backend Development",
    "Integration",
    "Internal Testing",
    "Bug Fixing",
    "Deployment",
  ],
};

module.exports = {
  async up(queryInterface, Sequelize) {
    const sequelize = queryInterface.sequelize;
    const isMysql = sequelize.dialect.name === "mysql";
    const uuidDefault = isMysql
      ? Sequelize.literal("(UUID())")
      : Sequelize.literal("gen_random_uuid()");

    // Quote a column for the active database (MySQL `x`, Postgres "x")
    const q = (column) => (isMysql ? `\`${column}\`` : `"${column}"`);

    const timestamps = {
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
    };

    // ------------------------------------------------------------------
    // 1. projects.client_progress
    // ------------------------------------------------------------------
    const projectColumns = await queryInterface.describeTable("projects");

    if (!projectColumns.client_progress) {
      await queryInterface.addColumn("projects", "client_progress", {
        type: Sequelize.INTEGER,
        allowNull: true,
      });
    }

    const constraints = await queryInterface.showConstraints("projects");
    const hasCheck = constraints.some(
      (constraint) =>
        (constraint.constraintName || constraint.name) ===
        "chk_projects_client_progress",
    );

    if (!hasCheck) {
      await queryInterface.addConstraint("projects", {
        fields: ["client_progress"],
        type: "check",
        where: Sequelize.literal(`${q("client_progress")} BETWEEN 0 AND 100`),
        name: "chk_projects_client_progress",
      });
    }

    // ------------------------------------------------------------------
    // 2. project_status_options
    // ------------------------------------------------------------------
    if (!(await queryInterface.tableExists("project_status_options"))) {
      await queryInterface.createTable("project_status_options", {
        id: { type: Sequelize.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
        uuid: { type: Sequelize.UUID, allowNull: false, unique: true, defaultValue: uuidDefault },
        company_id: {
          type: Sequelize.INTEGER,
          allowNull: false,
          references: { table: "companies", field: "id" },
          onDelete: "CASCADE",
          onUpdate: "CASCADE",
        },
        kind: { type: Sequelize.STRING(10), allowNull: false },
        name: { type: Sequelize.STRING(100), allowNull: false },
        created_by: {
          type: Sequelize.INTEGER,
          allowNull: true,
          references: { table: "users", field: "id" },
          onDelete: "SET NULL",
          onUpdate: "CASCADE",
        },
        ...timestamps,
      });

      await queryInterface.addConstraint("project_status_options", {
        fields: ["kind"],
        type: "check",
        where: Sequelize.literal(`${q("kind")} IN ('client', 'internal')`),
        name: "chk_project_status_options_kind",
      });

      await queryInterface.addIndex("project_status_options", ["company_id", "kind", "name"], {
        unique: true,
        name: "uq_project_status_options_company_kind_name",
      });
    }

    // ------------------------------------------------------------------
    // 3. project_statuses
    // ------------------------------------------------------------------
    if (!(await queryInterface.tableExists("project_statuses"))) {
      await queryInterface.createTable("project_statuses", {
        id: { type: Sequelize.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
        uuid: { type: Sequelize.UUID, allowNull: false, unique: true, defaultValue: uuidDefault },
        company_id: {
          type: Sequelize.INTEGER,
          allowNull: false,
          references: { table: "companies", field: "id" },
          onDelete: "CASCADE",
          onUpdate: "CASCADE",
        },
        project_id: {
          type: Sequelize.INTEGER,
          allowNull: false,
          references: { table: "projects", field: "id" },
          onDelete: "CASCADE",
          onUpdate: "CASCADE",
        },
        kind: { type: Sequelize.STRING(10), allowNull: false },
        // null = a main status; otherwise the main status this sub-status belongs to
        parent_id: {
          type: Sequelize.INTEGER,
          allowNull: true,
          references: { table: "project_statuses", field: "id" },
          onDelete: "CASCADE",
          onUpdate: "CASCADE",
        },
        name: { type: Sequelize.STRING(100), allowNull: false },
        position: { type: Sequelize.INTEGER, allowNull: false, defaultValue: 0 },
        is_done: { type: Sequelize.BOOLEAN, allowNull: false, defaultValue: false },
        done_at: { type: Sequelize.DATE, allowNull: true },
        done_by: {
          type: Sequelize.INTEGER,
          allowNull: true,
          references: { table: "users", field: "id" },
          onDelete: "SET NULL",
          onUpdate: "CASCADE",
        },
        ...timestamps,
      });

      await queryInterface.addConstraint("project_statuses", {
        fields: ["kind"],
        type: "check",
        where: Sequelize.literal(`${q("kind")} IN ('client', 'internal')`),
        name: "chk_project_statuses_kind",
      });

      await queryInterface.addIndex("project_statuses", ["project_id", "kind", "parent_id", "position"], {
        name: "idx_project_statuses_project_kind",
      });
    }

    // ------------------------------------------------------------------
    // 4. Seed the starting status lists for every company
    // ------------------------------------------------------------------
    const [companies] = await sequelize.query("SELECT id FROM companies");

    for (const company of companies) {
      for (const [kind, names] of Object.entries(DEFAULT_OPTIONS)) {
        const [existing] = await sequelize.query(
          "SELECT name FROM project_status_options WHERE company_id = ? AND kind = ?",
          { replacements: [company.id, kind] },
        );
        const have = new Set(existing.map((row) => row.name.toLowerCase()));

        for (const name of names) {
          if (have.has(name.toLowerCase())) continue;

          await sequelize.query(
            "INSERT INTO project_status_options (company_id, kind, name) VALUES (?, ?, ?)",
            { replacements: [company.id, kind, name] },
          );
        }
      }
    }
  },

  async down(queryInterface) {
    await queryInterface.dropTable("project_statuses");
    await queryInterface.dropTable("project_status_options");
    await queryInterface.removeConstraint("projects", "chk_projects_client_progress");
    await queryInterface.removeColumn("projects", "client_progress");
  },
};
