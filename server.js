require("./config/env");
const express = require("express");
const cors = require("cors");
const helmet = require("helmet");
const sequelize = require("./config/db");
const {
  checkProductionConfig,
  findActiveDemoAccounts,
} = require("./config/productionChecks");
const { Sequelize } = require("@sequelize/core");

const companyRoutes = require("./routes/companyRoutes");
const errorHandler = require("./middleware/errorHandler");
const cookieParser = require("cookie-parser");
const companyProfileRoutes = require("./routes/companyProfileRoutes");
const companyPolicyRoutes = require("./routes/companyPolicyRoutes");
const companyRolesResponsibilitiesRoutes = require("./routes/companyRolesResponsibilitiesRoutes");
const employeeHierarchyRoutes = require("./routes/employeeHierarchyRoutes");
const authRoutes = require("./routes/authRoutes");
const employeeRoutes = require("./routes/employeeRoutes");
const attendanceRoutes = require("./routes/attendanceRoutes");
const payrollRoutes = require("./routes/payrollRoutes");
const employeeOnboardingRoutes = require("./routes/employeeOnboardingRoutes");
const companyHolidayRoutes = require("./routes/companyHolidayRoutes");
const employeeLeaveRoutes = require("./routes/employeeLeaveRoutes");
const bonusRoutes = require("./routes/bonusRoutes");
const incrementRoutes = require("./routes/incrementRoutes");
const internshipProbationRoutes = require("./routes/internshipProbationRoutes");
const adminHrmsRoutes = require("./routes/adminHrmsRoutes");
const clientRoutes = require("./routes/clientRoutes");
const projectRoutes = require("./routes/projectRoutes");
const brdRoutes = require("./routes/brdRoutes");
const path = require("path");
const developerProjectRoutes = require("./routes/developerProjectRoutes");
const operationsRoutes = require("./routes/operationsRoutes");
const deploymentRoutes = require("./routes/deploymentRoutes");
const clientProjectRoutes = require("./routes/clientProjectRoutes");
const projectLeadPlanningRoutes = require("./routes/projectLeadPlanningRoutes");
const hrDashboardRoutes = require("./routes/hrDashboardRoutes");
const projectModuleRoutes = require("./routes/projectModuleRoutes");
const projectPhaseRoutes = require("./routes/projectPhaseRoutes");
const projectTaskRoutes = require("./routes/projectTaskRoutes");
const projectLeadTechStackRoutes = require("./routes/projectLeadTechStackRoutes");
const projectLeadTeamRoutes = require("./routes/projectLeadTeamRoutes");
const projectLeadStatusRoutes = require("./routes/projectLeadStatusRoutes");
const bestPerformerRoutes = require("./routes/bestPerformerRoutes");
const birthdayRoutes = require("./routes/birthdayRoutes");
const kanbanRoutes = require("./routes/kanbanRoutes");
const testerDashboardRoutes = require("./routes/testerDashboardRoutes");
const taskTestingRoutes = require("./routes/taskTestingRoutes");
const bugsRoutes = require("./routes/bugsRoutes");
const developerTestingRoutes = require("./routes/developerTestingRoutes");
const adminOverviewRoutes = require("./routes/adminOverviewRoutes");
const deliveryRoutes = require("./routes/deliveryRoutes");
const testingRoutes = require("./routes/testingRoutes");
const sopRoutes = require("./routes/sopRoutes");
const bdDashboardRoutes = require("./routes/bdDashboardRoutes");
const http = require("http");
const notificationRoutes = require("./routes/notificationRoutes");
const manualAttendanceRoutes = require("./routes/manualAttendanceRoutes");
const { initializeNotificationSocket } = require("./utils/notificationSocket");
const User = require("./models/User");

require("./models/associations");
const responseStandards = require("./middleware/responseStandards");
// const tempCompanyContext = require("./middlewares/tempCompanyContext");
const app = express();
// Security headers. This server is a JSON/file API (no HTML pages), so:
//  - contentSecurityPolicy off: protects HTML pages only, and can break the
//    browser's PDF viewer when a BRD is opened in a new tab
//  - crossOriginResourcePolicy "same-site": the portal on another
//    *.hawkntechnologies.com subdomain can still load files from this API
// Everything else (nosniff, anti-clickjacking, HSTS, no X-Powered-By, …) stays on.
app.use(
  helmet({
    contentSecurityPolicy: false,
    crossOriginResourcePolicy: { policy: "same-site" },
  }),
);

// Extra allowed frontends can be added with FRONTEND_URL (comma-separated)
const allowedOrigins = [
  "http://localhost:5173",
  "https://clientportal.hawkntechnologies.com",
  ...(process.env.FRONTEND_URL || "")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean),
];

app.use(
  cors({
    origin: allowedOrigins,
    // Login uses an HttpOnly cookie — the browser only sends it cross-origin
    // when the server allows credentials
    credentials: true,
  }),
);

app.use(express.json());
app.use(cookieParser());
// app.use(tempCompanyContext);
app.use(responseStandards);

app.get("/", (req, res) => {
  res.status(200).json({
    message: "Server started running......",
  });
});

app.use("/api/companies", companyRoutes);
app.use("/api/company", companyProfileRoutes);
app.use("/api/company", companyPolicyRoutes);
app.use("/api/company", companyRolesResponsibilitiesRoutes);
app.use("/api/company", employeeHierarchyRoutes);
app.use("/api/auth", authRoutes);
app.use("/api/employees", employeeRoutes);
app.use("/api/attendance", attendanceRoutes);
app.use("/api/payroll", payrollRoutes);
app.use("/api/onboarding", employeeOnboardingRoutes);
app.use("/api/company", companyHolidayRoutes);
app.use("/api/leave", employeeLeaveRoutes);
app.use("/api/bonuses", bonusRoutes);
app.use("/api/increments", incrementRoutes);
app.use("/api/internship-probation", internshipProbationRoutes);
app.use("/api/admin/hrms", adminHrmsRoutes);
app.use("/api/clients", clientRoutes);
app.use("/api/admin/projects", projectRoutes);
app.use("/api/brds", brdRoutes);
app.use("/api/developer/projects", developerProjectRoutes);
app.use("/api/operations", operationsRoutes);
app.use("/api/admin/deployments", deploymentRoutes);
app.use("/api/client/projects", clientProjectRoutes);
app.use("/api/project-lead/planning", projectLeadPlanningRoutes);
app.use("/api/hr/dashboard", hrDashboardRoutes);
app.use("/api", projectTaskRoutes);
app.use("/api/project-lead/tech-stack", projectLeadTechStackRoutes);
app.use("/api/project-lead/team", projectLeadTeamRoutes);
app.use("/api/project-lead/statuses", projectLeadStatusRoutes); // P9: lead ticks internal statuses
app.use("/api/best-performers", bestPerformerRoutes); // P10
app.use("/api/birthdays", birthdayRoutes); // Birthday line on every staff Overview
app.use("/api", projectModuleRoutes);
app.use("/api", projectPhaseRoutes);
app.use("/api/kanban", kanbanRoutes);
app.use("/api/tester", testerDashboardRoutes);
app.use("/api/task-testing", taskTestingRoutes);
app.use("/api/bugs", bugsRoutes);
app.use("/api/developer/testing", developerTestingRoutes);
app.use("/api/notifications", notificationRoutes);
app.use("/api/admin", adminOverviewRoutes);
app.use("/api/deliveries", deliveryRoutes);
app.use("/api/testing", testingRoutes);
app.use("/api/sops", sopRoutes);
app.use("/api/bd", bdDashboardRoutes);
app.use("/api/attendance/manual", manualAttendanceRoutes);
app.use(errorHandler);

const PORT = process.env.PORT || 3000;
const httpServer = http.createServer(app);

initializeNotificationSocket(httpServer);

async function startServer() {
  const isProduction = process.env.NODE_ENV === "production";

  // Production: refuse to start with an unsafe setup (see config/productionChecks.js)
  if (isProduction) {
    const { errors, warnings } = checkProductionConfig();
    warnings.forEach((message) => console.warn(`⚠️  ${message}`));

    if (errors.length) {
      errors.forEach((message) => console.error(`❌ ${message}`));
      console.error("Server not started. Fix the settings above and start again.");
      process.exit(1);
    }
  }

  try {
    await sequelize.authenticate();

    console.log(
      `PostgreSQL connected successfully [${process.env.NODE_ENV} mode]`
    );

    if (isProduction) {
      const demo = await findActiveDemoAccounts(sequelize).catch(() => []);
      if (demo.length) {
        console.warn(
          `⚠️  Demo accounts are still active on this database: ${demo.join(", ")}. ` +
            "Deactivate them before real users start (see GO_LIVE_CHECKLIST.md).",
        );
      }
    }

    httpServer.listen(PORT, () => {
      console.log(
        `Server started in ${process.env.NODE_ENV} mode on port ${PORT}`
      );
    });
  } catch (error) {
    console.error(
      `Database connection failed [${process.env.NODE_ENV} mode]:`,
      error.message
    );
    process.exit(1);
  }
}

async function alterEmployeeTable() {
  try {
    await sequelize.authenticate();

    console.log("PostgreSQL connected successfully");

    await sequelize
      .getQueryInterface()
      .changeColumn("employees", "aadhaar_last4", {
        type: Sequelize.STRING(12),
        allowNull: true, // Keep consistent with your existing schema
      });

    console.log("employee.aadhar_last4 altered successfully");
  } catch (error) {
    console.error("Failed to alter employee table:", error.message);
    process.exit(1);
  }
}

startServer();
