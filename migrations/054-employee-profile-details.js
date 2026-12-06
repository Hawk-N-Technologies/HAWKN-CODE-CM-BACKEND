"use strict";

/**
 * Employee profile details (HR "Add employee" + Admin "People Management").
 *
 * 1. employees: state + bank account details (and company_email widened to 255)
 * 2. employee_documents: PAN card, Aadhaar card, bank passbook and passport
 *    photo — one file of each kind per employee, stored in
 *    uploads/employee-documents under random names (never the original)
 * 3. roles: the "ceo" role (same access as admin + HR, no dashboard of its own)
 *
 * Safe to re-run: every step checks before it changes anything.
 */

const DOCUMENT_TYPES = ["pan_card", "aadhaar_card", "bank_passbook", "passport_photo"];
const ACCOUNT_TYPES = ["Savings", "Current", "Salary"];

module.exports = {
  async up(queryInterface, Sequelize) {
    const sequelize = queryInterface.sequelize;
    const isMysql = sequelize.dialect.name === "mysql";
    const uuidDefault = isMysql
      ? Sequelize.literal("(UUID())")
      : Sequelize.literal("gen_random_uuid()");
    const q = (column) => (isMysql ? `\`${column}\`` : `"${column}"`);
    const list = (values) => values.map((value) => `'${value}'`).join(", ");

    // ------------------------------------------------------------------
    // 1. employees: state + bank details
    // ------------------------------------------------------------------
    const columns = await queryInterface.describeTable("employees");

    const newColumns = {
      state: { type: Sequelize.STRING(100), allowNull: true },
      bank_account_holder_name: { type: Sequelize.STRING(150), allowNull: true },
      bank_account_number: { type: Sequelize.STRING(20), allowNull: true },
      bank_name: { type: Sequelize.STRING(150), allowNull: true },
      bank_ifsc_code: { type: Sequelize.STRING(11), allowNull: true },
      bank_branch: { type: Sequelize.STRING(150), allowNull: true },
      bank_account_type: { type: Sequelize.STRING(20), allowNull: true },
    };

    for (const [columnName, definition] of Object.entries(newColumns)) {
      if (!columns[columnName]) {
        await queryInterface.addColumn("employees", columnName, definition);
      }
    }

    // company_email was created as VARCHAR(30) (migration 008) while the model
    // allows 255 — long company emails failed to save
    const [companyEmailColumn] = await sequelize.query(
      `SELECT character_maximum_length AS max_length FROM information_schema.columns
       WHERE table_name = 'employees' AND column_name = 'company_email'
         AND table_schema = ${isMysql ? "DATABASE()" : "current_schema()"}`,
    );
    const companyEmailLength = Number(
      companyEmailColumn[0]?.max_length ?? companyEmailColumn[0]?.MAX_LENGTH,
    );
    if (companyEmailLength && companyEmailLength < 255) {
      await queryInterface.changeColumn("employees", "company_email", {
        type: Sequelize.STRING(255),
        allowNull: true,
      });
    }

    const [accountTypeCheck] = await sequelize.query(
      isMysql
        ? `SELECT CONSTRAINT_NAME FROM information_schema.TABLE_CONSTRAINTS
           WHERE TABLE_SCHEMA = DATABASE() AND CONSTRAINT_NAME = 'chk_employees_bank_account_type'`
        : "SELECT conname FROM pg_constraint WHERE conname = 'chk_employees_bank_account_type'",
    );

    if (!accountTypeCheck.length) {
      await queryInterface.addConstraint("employees", {
        fields: ["bank_account_type"],
        type: "check",
        where: Sequelize.literal(
          `${q("bank_account_type")} IS NULL OR ${q("bank_account_type")} IN (${list(ACCOUNT_TYPES)})`,
        ),
        name: "chk_employees_bank_account_type",
      });
    }

    // ------------------------------------------------------------------
    // 2. employee_documents
    // ------------------------------------------------------------------
    if (!(await queryInterface.tableExists("employee_documents"))) {
      await queryInterface.createTable("employee_documents", {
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
        // pan_card | aadhaar_card | bank_passbook | passport_photo
        document_type: { type: Sequelize.STRING(30), allowNull: false },
        original_name: { type: Sequelize.STRING(255), allowNull: false },
        // File name inside uploads/employee-documents (random, never the original)
        storage_key: { type: Sequelize.STRING(255), allowNull: false },
        mime_type: { type: Sequelize.STRING(150), allowNull: false },
        size_bytes: { type: Sequelize.INTEGER, allowNull: false },
        uploaded_by: {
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

      await queryInterface.addConstraint("employee_documents", {
        fields: ["document_type"],
        type: "check",
        where: Sequelize.literal(`${q("document_type")} IN (${list(DOCUMENT_TYPES)})`),
        name: "chk_employee_documents_type",
      });

      // One file of each kind per employee (a new upload replaces the old one)
      await queryInterface.addIndex("employee_documents", ["employee_id", "document_type"], {
        unique: true,
        name: "uq_employee_documents_employee_type",
      });
    }

    // ------------------------------------------------------------------
    // 3. CEO role
    // ------------------------------------------------------------------
    const [ceoRole] = await sequelize.query("SELECT id FROM roles WHERE name = 'ceo'");

    if (!ceoRole.length) {
      await sequelize.query("INSERT INTO roles (name, description) VALUES (?, ?)", {
        replacements: ["ceo", "Chief Executive Officer"],
      });
    }
  },

  async down(queryInterface) {
    const sequelize = queryInterface.sequelize;

    // Only remove the CEO role while nobody has it (users.role_id points at it)
    await sequelize.query(
      "DELETE FROM roles WHERE name = 'ceo' AND id NOT IN (SELECT role_id FROM users)",
    );

    if (await queryInterface.tableExists("employee_documents")) {
      await queryInterface.dropTable("employee_documents");
    }

    const columns = await queryInterface.describeTable("employees");

    const [accountTypeCheck] = await sequelize.query(
      sequelize.dialect.name === "mysql"
        ? `SELECT CONSTRAINT_NAME FROM information_schema.TABLE_CONSTRAINTS
           WHERE TABLE_SCHEMA = DATABASE() AND CONSTRAINT_NAME = 'chk_employees_bank_account_type'`
        : "SELECT conname FROM pg_constraint WHERE conname = 'chk_employees_bank_account_type'",
    );

    if (accountTypeCheck.length) {
      await queryInterface.removeConstraint("employees", "chk_employees_bank_account_type");
    }

    for (const columnName of [
      "bank_account_type",
      "bank_branch",
      "bank_ifsc_code",
      "bank_name",
      "bank_account_number",
      "bank_account_holder_name",
      "state",
    ]) {
      if (columns[columnName]) {
        await queryInterface.removeColumn("employees", columnName);
      }
    }
  },
};
