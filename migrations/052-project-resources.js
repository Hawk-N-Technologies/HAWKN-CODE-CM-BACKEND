"use strict";

/**
 * P9 — Project resources.
 *
 * project_repositories    GitHub links with a name (replaces the free-text
 *                         list). projects.github_repos is kept in step (one
 *                         URL per line) for pages that still read it.
 *                         Existing links are copied in.
 * project_documents       uploaded project files (stored in uploads/project-documents)
 * project_credentials     DB / server / other logins, ENCRYPTED (AES-256-GCM,
 *                         key = CREDENTIAL_KEY in the server .env)
 * credential_access_logs  who added / viewed / deleted a credential, and failed
 *                         view attempts
 *
 * Safe to re-run: every step checks before it changes anything.
 */

// "https://github.com/acme/portal-api" → "portal-api"
function nameFromUrl(url, index) {
  const parts = String(url).replace(/\/+$/, "").split("/").filter(Boolean);
  const last = parts[parts.length - 1] || "";
  const name = last && !/^github\.com$/i.test(last) ? last : `Repository ${index + 1}`;
  return name.slice(0, 100);
}

module.exports = {
  async up(queryInterface, Sequelize) {
    const sequelize = queryInterface.sequelize;
    const isMysql = sequelize.dialect.name === "mysql";
    const uuidDefault = isMysql
      ? Sequelize.literal("(UUID())")
      : Sequelize.literal("gen_random_uuid()");
    const q = (column) => (isMysql ? `\`${column}\`` : `"${column}"`);

    const ref = (table, onDelete) => ({
      references: { table, field: "id" },
      onDelete,
      onUpdate: "CASCADE",
    });

    const base = () => ({
      id: { type: Sequelize.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
      uuid: { type: Sequelize.UUID, allowNull: false, unique: true, defaultValue: uuidDefault },
      company_id: { type: Sequelize.INTEGER, allowNull: false, ...ref("companies", "CASCADE") },
      project_id: { type: Sequelize.INTEGER, allowNull: false, ...ref("projects", "CASCADE") },
    });

    const timestamps = () => ({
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

    // ------------------------------------------------------------------
    // 1. project_repositories (+ copy existing github_repos lines)
    // ------------------------------------------------------------------
    if (!(await queryInterface.tableExists("project_repositories"))) {
      await queryInterface.createTable("project_repositories", {
        ...base(),
        name: { type: Sequelize.STRING(100), allowNull: false },
        url: { type: Sequelize.STRING(500), allowNull: false },
        position: { type: Sequelize.INTEGER, allowNull: false, defaultValue: 0 },
        ...timestamps(),
      });

      await queryInterface.addIndex("project_repositories", ["project_id", "position"], {
        name: "idx_project_repositories_project",
      });

      const [projects] = await sequelize.query(
        "SELECT id, company_id, github_repos FROM projects WHERE github_repos IS NOT NULL AND github_repos <> ''",
      );

      for (const project of projects) {
        const urls = [
          ...new Set(
            String(project.github_repos)
              .split(/\r?\n/)
              .map((line) => line.trim())
              .filter(Boolean),
          ),
        ];

        for (const [index, url] of urls.entries()) {
          await sequelize.query(
            "INSERT INTO project_repositories (company_id, project_id, name, url, position) VALUES (?, ?, ?, ?, ?)",
            {
              replacements: [project.company_id, project.id, nameFromUrl(url, index), url.slice(0, 500), index],
            },
          );
        }
      }
    }

    // ------------------------------------------------------------------
    // 2. project_documents
    // ------------------------------------------------------------------
    if (!(await queryInterface.tableExists("project_documents"))) {
      await queryInterface.createTable("project_documents", {
        ...base(),
        name: { type: Sequelize.STRING(150), allowNull: false },
        original_name: { type: Sequelize.STRING(255), allowNull: false },
        storage_key: { type: Sequelize.STRING(255), allowNull: false },
        mime_type: { type: Sequelize.STRING(150), allowNull: false },
        size_bytes: { type: Sequelize.INTEGER, allowNull: false },
        uploaded_by: { type: Sequelize.INTEGER, allowNull: true, ...ref("users", "SET NULL") },
        ...timestamps(),
      });

      await queryInterface.addIndex("project_documents", ["project_id", "created_at"], {
        name: "idx_project_documents_project",
      });
    }

    // ------------------------------------------------------------------
    // 3. project_credentials (secret_data is encrypted)
    // ------------------------------------------------------------------
    if (!(await queryInterface.tableExists("project_credentials"))) {
      await queryInterface.createTable("project_credentials", {
        ...base(),
        type: { type: Sequelize.STRING(50), allowNull: false },
        label: { type: Sequelize.STRING(150), allowNull: false },
        secret_data: { type: Sequelize.TEXT, allowNull: false },
        created_by: { type: Sequelize.INTEGER, allowNull: true, ...ref("users", "SET NULL") },
        ...timestamps(),
      });

      await queryInterface.addIndex("project_credentials", ["project_id"], {
        name: "idx_project_credentials_project",
      });
    }

    // ------------------------------------------------------------------
    // 4. credential_access_logs
    // ------------------------------------------------------------------
    if (!(await queryInterface.tableExists("credential_access_logs"))) {
      await queryInterface.createTable("credential_access_logs", {
        id: { type: Sequelize.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
        company_id: { type: Sequelize.INTEGER, allowNull: false, ...ref("companies", "CASCADE") },
        project_id: { type: Sequelize.INTEGER, allowNull: false, ...ref("projects", "CASCADE") },
        // Kept when the credential is deleted (log stays readable via the label)
        credential_id: {
          type: Sequelize.INTEGER,
          allowNull: true,
          ...ref("project_credentials", "SET NULL"),
        },
        credential_label: { type: Sequelize.STRING(150), allowNull: false },
        action: { type: Sequelize.STRING(20), allowNull: false },
        user_id: { type: Sequelize.INTEGER, allowNull: true, ...ref("users", "SET NULL") },
        ip_address: { type: Sequelize.STRING(64), allowNull: true },
        user_agent: { type: Sequelize.STRING(255), allowNull: true },
        created_at: {
          type: Sequelize.DATE,
          allowNull: false,
          defaultValue: Sequelize.literal("CURRENT_TIMESTAMP"),
        },
      });

      await queryInterface.addConstraint("credential_access_logs", {
        fields: ["action"],
        type: "check",
        where: Sequelize.literal(`${q("action")} IN ('added', 'viewed', 'view_denied', 'deleted')`),
        name: "chk_credential_access_logs_action",
      });

      await queryInterface.addIndex("credential_access_logs", ["project_id", "created_at"], {
        name: "idx_credential_access_logs_project",
      });
    }
  },

  async down(queryInterface) {
    await queryInterface.dropTable("credential_access_logs");
    await queryInterface.dropTable("project_credentials");
    await queryInterface.dropTable("project_documents");
    await queryInterface.dropTable("project_repositories");
  },
};
