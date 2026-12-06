const { DataTypes } = require("@sequelize/core");
const sequelize = require("../config/db");

const Employee = sequelize.define(
  "Employee",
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

    userId: {
      type: DataTypes.INTEGER,
      allowNull: false,
      unique: true,
      field: "user_id",
    },

    companyId: {
      type: DataTypes.INTEGER,
      allowNull: false,
      field: "company_id",
    },

    phone1: {
      type: DataTypes.STRING(30),
      allowNull: true,
      field: "phone1",
    },

    companyEmail: {
      type: DataTypes.STRING,
      allowNull: true,
      field: "company_email",
    },

    address: {
      type: DataTypes.TEXT,
      allowNull: true,
    },

    city: {
      type: DataTypes.STRING(100),
      allowNull: true,
    },

    state: {
      type: DataTypes.STRING(100),
      allowNull: true,
    },

    country: {
      type: DataTypes.STRING(100),
      allowNull: true,
    },

    phone1CountryCode: {
      type: DataTypes.STRING(5),
      allowNull: true,
      field: "phone1_country_code",
    },

    phone2: {
      type: DataTypes.STRING(30),
      allowNull: true,
      field: "phone2",
    },

    phone2CountryCode: {
      type: DataTypes.STRING(5),
      allowNull: true,
      field: "phone2_country_code",
    },

    whatsapp: {
      type: DataTypes.STRING(30),
      allowNull: true,
    },

    whatsappCountryCode: {
      type: DataTypes.STRING(5),
      allowNull: true,
      field: "whatsapp_country_code",
    },

    joiningDate: {
      type: DataTypes.DATEONLY,
      allowNull: true,
      field: "joining_date",
    },

    dateOfBirth: {
      type: DataTypes.DATEONLY,
      allowNull: true,
      field: "date_of_birth",
    },

    linkedinUrl: {
      type: DataTypes.TEXT,
      allowNull: true,
      field: "linkedin_url",
    },

    githubUrl: {
      type: DataTypes.TEXT,
      allowNull: true,
      field: "github_url",
    },

    aadhaarLast4: {
      type: DataTypes.STRING(12),
      allowNull: true,
      field: "aadhaar_last4",
    },

    employmentType: {
      type: DataTypes.STRING(30),
      allowNull: false,
      defaultValue: "Full Time",
      field: "employment_type",
      validate: {
        isIn: [["Full Time", "Intern", "Probation"]],
      },
    },

    employmentStatus: {
      type: DataTypes.STRING(30),
      allowNull: false,
      defaultValue: "Active",
      field: "employment_status",
      validate: {
        isIn: [["Active", "On Leave", "Exited"]],
      },
    },

    photoUrl: {
      type: DataTypes.TEXT,
      allowNull: true,
      field: "photo_url",
    },

    // Bank account the salary is paid into
    bankAccountHolderName: {
      type: DataTypes.STRING(150),
      allowNull: true,
      field: "bank_account_holder_name",
    },

    bankAccountNumber: {
      type: DataTypes.STRING(20),
      allowNull: true,
      field: "bank_account_number",
    },

    bankName: {
      type: DataTypes.STRING(150),
      allowNull: true,
      field: "bank_name",
    },

    bankIfscCode: {
      type: DataTypes.STRING(11),
      allowNull: true,
      field: "bank_ifsc_code",
    },

    bankBranch: {
      type: DataTypes.STRING(150),
      allowNull: true,
      field: "bank_branch",
    },

    bankAccountType: {
      type: DataTypes.STRING(20),
      allowNull: true,
      field: "bank_account_type",
      validate: {
        isIn: [["Savings", "Current", "Salary"]],
      },
    },
  },
  {
    tableName: "employees",
    timestamps: true,
    underscored: true,
  },
);

module.exports = Employee;
