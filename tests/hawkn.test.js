"use strict";

/**
 * HawkN backend checks — run with:  npm test
 *
 * Builds a fresh test database (TEST_DATABASE_URL, name must end in "_test"),
 * starts the real server, and checks what must never break:
 *   - project access control (P0)
 *   - the bug flow: lead → developer → lead → tester → lead (P0)
 *   - safe responses + timezone (P1)
 *   - security headers + CORS (P2)
 */

const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const bcrypt = require("bcrypt");
const helpers = require("./helpers");

process.env.DATABASE_URL = helpers.testDatabaseUrl();

// Throwaway phone/laptop alert keys for the test server
// P9: credentials are encrypted with this key (test-only value)
if (!process.env.CREDENTIAL_KEY) {
  process.env.CREDENTIAL_KEY = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
}

if (!process.env.VAPID_PUBLIC_KEY) {
  const vapid = require("web-push").generateVAPIDKeys();
  process.env.VAPID_PUBLIC_KEY = vapid.publicKey;
  process.env.VAPID_PRIVATE_KEY = vapid.privateKey;
  process.env.VAPID_SUBJECT = "mailto:test@example.com";
}
const sequelize = require("../config/db");

const PASSWORD = "Test@1234";
const q = (sql, replacements = {}) =>
  sequelize.query(sql, { replacements, type: "SELECT" });
const run = (sql, replacements = {}) => sequelize.query(sql, { replacements });
const one = async (sql, replacements) => (await q(sql, replacements))[0];

let server;
const S = {}; // logged-in sessions
const D = {}; // ids of test data

// ---------------------------------------------------------------------------
// Test data: Company A (2 projects) + Company B (1 project)
// ---------------------------------------------------------------------------

async function createUser(companyId, role, firstName, lastName, email, hash) {
  await run(
    `INSERT INTO users (company_id, role_id, first_name, last_name, email, password_hash)
     VALUES (:companyId, (SELECT id FROM roles WHERE name = :role), :firstName, :lastName, :email, :hash)`,
    { companyId, role, firstName, lastName, email, hash },
  );

  if (!["admin", "client"].includes(role)) {
    await run(
      `INSERT INTO employees (user_id, company_id, joining_date)
       SELECT id, company_id, '2026-01-01' FROM users WHERE email = :email`,
      { email },
    );
  }
}

const employeeId = async (email) =>
  (
    await one(
      `SELECT e.id FROM employees e JOIN users u ON u.id = e.user_id WHERE u.email = :email`,
      { email },
    )
  ).id;

async function createClient(adminSession, firstName, email) {
  const res = await adminSession.request("POST", "/clients", {
    firstName,
    lastName: "Client",
    email,
    password: PASSWORD,
    confirmPassword: PASSWORD,
    type: "converted",
    phone: "9876543210",
  });
  assert.equal(res.status, 201, `create client ${email}: ${JSON.stringify(res.body)}`);
}

async function createProject(adminSession, name, clientName, leadName) {
  const options = (await adminSession.request("GET", "/admin/projects/options")).body.data;
  const client = options.clients.find((item) => item.name === clientName);
  const lead = options.projectLeads.find((item) => item.fullName === leadName);

  const res = await adminSession.request("POST", "/admin/projects", {
    name,
    clientUuid: client.uuid,
    projectLeadUuid: lead.uuid,
    projectType: "Website",
  });
  assert.equal(res.status, 201, `create project ${name}: ${JSON.stringify(res.body)}`);

  // the API only exposes the UUID; tests also need the internal id
  const row = await one(`SELECT id FROM projects WHERE uuid = :uuid`, { uuid: res.body.data.uuid });
  return { ...res.body.data, id: row.id };
}

async function createTeam(project, companyId, leadEmail, testerEmail, developerEmails = []) {
  await run(
    `INSERT INTO project_operations (project_id, company_id, project_lead_id, tester_id)
     VALUES (:projectId, :companyId, :leadId, :testerId)`,
    {
      projectId: project.id,
      companyId,
      leadId: await employeeId(leadEmail),
      testerId: await employeeId(testerEmail),
    },
  );

  const operation = await one(
    `SELECT id FROM project_operations WHERE project_id = :projectId`,
    { projectId: project.id },
  );

  await run(
    `INSERT INTO project_operation_testers (project_operation_id, employee_id) VALUES (:op, :emp)`,
    { op: operation.id, emp: await employeeId(testerEmail) },
  );

  for (const email of developerEmails) {
    await run(
      `INSERT INTO project_operation_developers (project_operation_id, employee_id) VALUES (:op, :emp)`,
      { op: operation.id, emp: await employeeId(email) },
    );
  }
}

before(async () => {
  await helpers.resetDatabase(sequelize);
  server = await helpers.startServer();

  const hash = await bcrypt.hash(PASSWORD, 10);
  await run(`INSERT INTO companies (name) VALUES ('Company B')`);
  const companyA = (await one(`SELECT company_id AS id FROM users WHERE email = 'admin@gmail.com'`)).id;
  const companyB = (await one(`SELECT id FROM companies WHERE name = 'Company B'`)).id;
  D.companyA = companyA;

  const users = [
    [companyA, "developer", "Lead", "A", "lead.a@test.com"],
    [companyA, "developer", "Lead", "A2", "lead.a2@test.com"],
    [companyA, "developer", "Team", "Dev", "team.dev@test.com"],
    [companyA, "tester", "Tester", "A", "tester.a@test.com"],
    [companyA, "tester", "Tester", "A2", "tester.a2@test.com"],
    [companyB, "admin", "Admin", "B", "admin.b@test.com"],
    [companyB, "developer", "Lead", "B", "lead.b@test.com"],
    [companyB, "tester", "Tester", "B", "tester.b@test.com"],
  ];
  for (const [companyId, role, first, last, email] of users) {
    await createUser(companyId, role, first, last, email, hash);
  }
  // onboarded user who has no password yet
  await run(
    `INSERT INTO users (company_id, role_id, first_name, email)
     VALUES (:companyA, (SELECT id FROM roles WHERE name = 'developer'), 'NoPass', 'nopass@test.com')`,
    { companyA },
  );

  S.adminA = await helpers.Session.login("admin@gmail.com", "Admin@123");
  S.adminB = await helpers.Session.login("admin.b@test.com", PASSWORD);

  await createClient(S.adminA, "Alpha", "client.a@test.com");
  await createClient(S.adminB, "Beta", "client.b@test.com");

  D.projectA = await createProject(S.adminA, "A Project", "Alpha Client", "Lead A");
  D.projectA2 = await createProject(S.adminA, "A Project 2", "Alpha Client", "Lead A2");
  D.projectB = await createProject(S.adminB, "B Project", "Beta Client", "Lead B");

  await createTeam(D.projectA, companyA, "lead.a@test.com", "tester.a@test.com", ["team.dev@test.com"]);
  await createTeam(D.projectA2, companyA, "lead.a2@test.com", "tester.a2@test.com");
  await createTeam(D.projectB, companyB, "lead.b@test.com", "tester.b@test.com");

  for (const [key, email] of Object.entries({
    leadA: "lead.a@test.com",
    leadA2: "lead.a2@test.com",
    teamDev: "team.dev@test.com",
    testerA: "tester.a@test.com",
    testerA2: "tester.a2@test.com",
    leadB: "lead.b@test.com",
    testerB: "tester.b@test.com",
    clientA: "client.a@test.com",
    clientB: "client.b@test.com",
  })) {
    S[key] = await helpers.Session.login(email, PASSWORD);
  }

  D.teamDevId = await employeeId("team.dev@test.com");
  D.leadA2Id = await employeeId("lead.a2@test.com");
  D.leadBId = await employeeId("lead.b@test.com");

  // Company B module + a bug in A Project 2
  const moduleB = await S.leadB.request("POST", `/projects/${D.projectB.uuid}/modules`, { name: "B Payments" });
  assert.equal(moduleB.status, 201);
  D.moduleB = moduleB.body.data;

  await run(
    `INSERT INTO project_bugs (project_id, title, severity, status, discovery_source)
     VALUES (:projectId, 'A2 bug', 'Low', 'Open', 'Testing')`,
    { projectId: D.projectA2.id },
  );
  D.bugA2 = (await one(`SELECT uuid FROM project_bugs WHERE title = 'A2 bug'`)).uuid;

  // BRDs (one per company) with a version each
  for (const project of [D.projectA, D.projectB]) {
    await run(
      `INSERT INTO brds (project_id, company_id, client_id, title, status, created_by)
       SELECT p.id, p.company_id, p.client_id, :title, 'PENDING_ADMIN_APPROVAL', 1
       FROM projects p WHERE p.id = :projectId`,
      { projectId: project.id, title: `BRD of ${project.name}` },
    );
  }
  await run(
    `INSERT INTO brd_versions (brd_id, version, file_name, file_url, storage_key, mime_type, file_size, uploaded_by)
     SELECT id, 1, 'v1.pdf', '/x', 'missing-on-disk.pdf', 'application/pdf', 10, 1 FROM brds`,
  );
});

after(async () => {
  if (server) server.kill();
  await sequelize.close();
});

// ---------------------------------------------------------------------------
// P0 — access control
// ---------------------------------------------------------------------------

describe("Access control: another company's project", () => {
  it("can't list, read, create, edit or delete its modules", async () => {
    const { leadA } = S;
    assert.equal((await leadA.request("GET", `/projects/${D.projectB.uuid}/modules`)).status, 404);
    assert.equal((await leadA.request("GET", `/modules/${D.moduleB.uuid}`)).status, 404);
    assert.equal((await leadA.request("POST", `/projects/${D.projectB.uuid}/modules`, { name: "x" })).status, 404);
    assert.equal((await leadA.request("PUT", `/modules/${D.moduleB.uuid}`, { name: "x" })).status, 404);
    assert.equal((await leadA.request("DELETE", `/modules/${D.moduleB.uuid}`)).status, 404);

    const still = await one(`SELECT name FROM project_modules WHERE uuid = :uuid`, { uuid: D.moduleB.uuid });
    assert.equal(still.name, "B Payments");
  });

  it("can't see its tasks, Kanban or bugs", async () => {
    const { leadA } = S;
    assert.equal((await leadA.request("GET", `/projects/${D.projectB.uuid}/tasks`)).status, 404);
    assert.equal((await leadA.request("GET", `/kanban/projects/${D.projectB.uuid}`)).status, 404);
    assert.equal((await leadA.request("GET", `/bugs/projects/${D.projectB.uuid}/bugs`)).status, 404);
  });
});

describe("Access control: same company, wrong project", () => {
  it("only the lead of THIS project can change it", async () => {
    const res = await S.leadA2.request("POST", `/projects/${D.projectA.uuid}/modules`, { name: "x" });
    assert.equal(res.status, 403);
  });

  it("a tester can't touch a project they don't test", async () => {
    const create = await S.testerA.request("POST", "/bugs/createByTester", { projectId: D.projectA2.uuid, title: "x" });
    assert.equal(create.status, 403);

    const edit = await S.testerA.request("PATCH", `/bugs/tester/bugs/${D.bugA2}`, {
      title: "x", status: "Open", severity: "Low", discoverySource: "Testing",
    });
    assert.equal(edit.status, 403);
  });

  it("dropdowns only show the user's own projects and team", async () => {
    const developers = (await S.leadA.request("GET", "/bugs/developers")).body.data;
    assert.deepEqual(developers.map((item) => item.name), ["Team Dev"]);

    const testerProjects = (await S.testerA.request("GET", "/bugs/projects-dropdown")).body.data;
    assert.deepEqual(testerProjects.map((item) => item.name), ["A Project"]);

    const leadProjects = (await S.leadA.request("GET", "/bugs/projects-dropdown")).body.data;
    assert.deepEqual(leadProjects.map((item) => item.name), ["A Project"]);
  });

  it("clients only see their own project", async () => {
    assert.equal((await S.clientA.request("GET", `/projects/${D.projectA.uuid}/modules`)).status, 200);
    assert.equal((await S.clientB.request("GET", `/projects/${D.projectA.uuid}/modules`)).status, 404);
  });
});

describe("Lead's own work still works", () => {
  it("creates and edits modules, phases and tasks", async () => {
    const created = await S.leadA.request("POST", `/projects/${D.projectA.uuid}/modules`, { name: "Payments" });
    assert.equal(created.status, 201);
    D.moduleA = created.body.data;

    assert.equal((await S.leadA.request("PUT", `/modules/${D.moduleA.uuid}`, { name: "Payments v2" })).status, 200);

    const phase = await S.leadA.request("POST", `/projects/${D.projectA.uuid}/modules/${D.moduleA.uuid}/phases`, { name: "Phase 1" });
    assert.equal(phase.status, 201);

    const task = await S.leadA.request("POST", `/projects/${D.projectA.uuid}/tasks`, {
      title: "Build API", moduleId: D.moduleA.id, phaseId: phase.body.data.id, assignedTo: D.teamDevId,
    });
    assert.equal(task.status, 201);

    const dropdown = await S.leadA.request("GET", `/task-dropdown/${phase.body.data.uuid}`);
    assert.deepEqual(dropdown.body.data.map((item) => item.name), ["Build API"]);
  });

  it("can't assign a task to another company's employee (clear 400)", async () => {
    const res = await S.leadA.request("POST", `/projects/${D.projectA.uuid}/tasks`, { title: "x", assignedTo: D.leadBId });
    assert.equal(res.status, 400);
    assert.match(res.body.message, /must belong/);
  });
});

// ---------------------------------------------------------------------------
// P0 — bug flow: lead → developer → lead → tester → lead
// ---------------------------------------------------------------------------

describe("Bug flow", () => {
  const bugStatus = async (uuid) =>
    one(`SELECT status, assigned_to AS "assignedTo" FROM project_bugs WHERE uuid = :uuid`, { uuid });
  const attempts = async (uuid) =>
    (await q(
      `SELECT attempt_number AS n, status FROM bug_testing
       WHERE bug_id = (SELECT id FROM project_bugs WHERE uuid = :uuid) ORDER BY attempt_number`,
      { uuid },
    )).map((row) => `${row.n}:${row.status}`);

  it("lead can only assign bugs to developers on the project's team", async () => {
    const notTeam = await S.leadA.request("POST", "/bugs/createBug", { projectId: D.projectA.uuid, title: "x", assignedTo: D.leadA2Id });
    assert.equal(notTeam.status, 400);

    const otherCompany = await S.leadA.request("POST", "/bugs/createBug", { projectId: D.projectA.uuid, title: "x", assignedTo: D.leadBId });
    assert.equal(otherCompany.status, 400);
  });

  it("goes lead → developer → lead → tester → back to lead → closed", async () => {
    const created = await S.leadA.request("POST", "/bugs/createBug", {
      projectId: D.projectA.uuid, title: "Login breaks", severity: "High",
      discoverySource: "Development", assignedTo: D.teamDevId,
    });
    assert.equal(created.status, 201);
    const bug = created.body.data.uuid;
    assert.deepEqual(await bugStatus(bug), { status: "Assigned", assignedTo: D.teamDevId });

    // visible to lead, tester and the assigned developer
    assert.ok((await S.leadA.request("GET", `/bugs/projects/${D.projectA.uuid}/bugs`)).body.data.some((b) => b.uuid === bug));
    assert.ok((await S.testerA.request("GET", "/bugs/tester/bugs")).body.data.some((b) => b.uuid === bug));
    assert.ok((await S.teamDev.request("GET", `/bugs/projects/${D.projectA.id}/assigned-bugs`)).body.data.some((b) => b.uuid === bug));
    assert.ok((await S.teamDev.request("GET", `/bugs/projects/${D.projectA.uuid}/assigned-bugs`)).body.data.some((b) => b.uuid === bug));

    // another developer can't touch it
    assert.equal((await S.leadA2.request("PUT", `/bugs/developer/${bug}/status`, { status: "Fixed" })).status, 404);

    // developer fixes
    assert.equal((await S.teamDev.request("PUT", `/bugs/developer/${bug}/status`, { status: "In Progress" })).status, 200);
    assert.equal((await S.teamDev.request("PUT", `/bugs/developer/${bug}/status`, { status: "Fixed" })).status, 200);

    // tester can't close before the lead sends it for retest
    const early = await S.testerA.request("PATCH", `/bugs/tester/bugs/${bug}`, {
      title: "Login breaks", status: "Closed", severity: "High", discoverySource: "Development",
    });
    assert.equal(early.status, 409);

    // lead → retest (attempt 1)
    assert.equal((await S.leadA.request("PATCH", `/bugs/projects/${D.projectA.uuid}/bugs/${bug}`, { status: "Ready for Retest" })).status, 200);
    assert.deepEqual(await attempts(bug), ["1:Pending"]);
    assert.equal((await S.teamDev.request("PUT", `/bugs/developer/${bug}/status`, { status: "In Progress" })).status, 409);

    // tester reopens → back to the lead, developer no longer sees it
    const reopen = await S.testerA.request("PATCH", `/bugs/tester/bugs/${bug}`, {
      title: "Login breaks", status: "Reopened", severity: "High", discoverySource: "Development",
    });
    assert.equal(reopen.status, 200);
    assert.deepEqual(await bugStatus(bug), { status: "Reopened", assignedTo: null });
    assert.deepEqual(await attempts(bug), ["1:Failed"]);

    // lead reassigns, developer fixes, retest attempt 2, tester closes
    assert.equal((await S.leadA.request("PATCH", `/bugs/projects/${D.projectA.uuid}/bugs/${bug}`, { assignedTo: D.teamDevId, status: "Assigned" })).status, 200);
    assert.equal((await S.teamDev.request("PUT", `/bugs/developer/${bug}/status`, { status: "Fixed" })).status, 200);
    assert.equal((await S.leadA.request("PATCH", `/bugs/projects/${D.projectA.uuid}/bugs/${bug}`, { status: "Ready for Retest" })).status, 200);
    assert.deepEqual(await attempts(bug), ["1:Failed", "2:Pending"]);

    const close = await S.testerA.request("PATCH", `/bugs/tester/bugs/${bug}`, {
      title: "Login breaks", status: "Closed", severity: "High", discoverySource: "Development",
    });
    assert.equal(close.status, 200);
    assert.deepEqual(await attempts(bug), ["1:Failed", "2:Passed"]);
    assert.equal((await S.teamDev.request("PUT", `/bugs/developer/${bug}/status`, { status: "In Progress" })).status, 409);
  });

  it("a tester's bug always goes to the lead (Open, unassigned)", async () => {
    const created = await S.testerA.request("POST", "/bugs/createByTester", {
      projectId: D.projectA.uuid, moduleId: D.moduleA.uuid, title: "Typo",
      severity: "Low", status: "Closed", assignedTo: D.teamDevId,
    });
    assert.equal(created.status, 201);
    assert.deepEqual(await bugStatus(created.body.data.uuid), { status: "Open", assignedTo: null });

    const assign = await S.testerA.request("PATCH", `/bugs/tester/bugs/${created.body.data.uuid}`, {
      title: "Typo", status: "Assigned", severity: "Low", discoverySource: "Testing",
    });
    assert.equal(assign.status, 409);

    const move = await S.testerA.request("PATCH", `/bugs/tester/bugs/${created.body.data.uuid}`, {
      projectId: D.projectA2.uuid, title: "Typo", status: "Open", severity: "Low", discoverySource: "Testing",
    });
    assert.equal(move.status, 400);
  });
});

// ---------------------------------------------------------------------------
// P0 — BRD and login
// ---------------------------------------------------------------------------

describe("BRD and login", () => {
  const version = async (projectName) =>
    (await one(
      `SELECT v.uuid FROM brd_versions v JOIN brds b ON b.id = v.brd_id WHERE b.title = :title`,
      { title: `BRD of ${projectName}` },
    )).uuid;

  it("admin can open and approve ANY company's BRD", async () => {
    const brdB = await one(`SELECT id, uuid FROM brds WHERE title = 'BRD of B Project'`);
    assert.equal((await S.adminA.request("GET", `/brds/admin/${brdB.id}`)).status, 200);
    assert.equal((await S.adminA.request("GET", `/brds/admin/${brdB.uuid}`)).status, 200);
    assert.equal((await S.adminA.request("PATCH", `/brds/admin/${brdB.id}/decision`, { action: "APPROVED" })).status, 200);
  });

  it("clients can only download their own BRD file", async () => {
    const own = await S.clientA.request("GET", `/brds/versions/${await version("A Project")}/file`);
    assert.notEqual(own.body?.message, "BRD file not found"); // passed the access check

    const other = await S.clientB.request("GET", `/brds/versions/${await version("A Project")}/file`);
    assert.equal(other.status, 404);
    assert.equal(other.body.message, "BRD file not found");
  });

  it("a user without a password gets a clear 401", async () => {
    const res = await new helpers.Session().request("POST", "/auth/login", { email: "nopass@test.com", password: "anything" });
    assert.equal(res.status, 401);
    assert.match(res.body.message, /not activated/);
  });
});

// ---------------------------------------------------------------------------
// P1 — responses + timezone,  P2 — headers + CORS
// ---------------------------------------------------------------------------

describe("Responses, timezone, security headers", () => {
  it("every JSON response has `success`", async () => {
    const ok = await S.leadA.request("GET", `/projects/${D.projectA.uuid}/modules`);
    assert.equal(ok.body.success, true);

    const bad = await S.leadA.request("POST", `/projects/${D.projectA.uuid}/modules`, {});
    assert.equal(bad.status, 400);
    assert.equal(bad.body.success, false);
  });

  it("database time zone is India time", async () => {
    const row = await one(
      `SELECT current_setting('TimeZone') AS tz,
              (TIMESTAMPTZ '2026-11-11 09:00:00+05:30')::date::text AS day`,
    );
    assert.equal(row.tz, "Asia/Kolkata");
    assert.equal(row.day, "2026-11-11");
  });

  it("sends security headers and hides the server type", async () => {
    const res = await S.leadA.request("GET", `/projects/${D.projectA.uuid}/modules`);
    assert.equal(res.headers.get("x-content-type-options"), "nosniff");
    assert.equal(res.headers.get("x-frame-options"), "SAMEORIGIN");
    assert.equal(res.headers.get("cross-origin-resource-policy"), "same-site");
    assert.equal(res.headers.get("x-powered-by"), null);
  });

  it("CORS allows the portal with credentials, and nobody else", async () => {
    const portal = await fetch(`${helpers.BASE}/auth/me`, {
      headers: { Origin: "https://clientportal.hawkntechnologies.com" },
    });
    assert.equal(portal.headers.get("access-control-allow-origin"), "https://clientportal.hawkntechnologies.com");
    assert.equal(portal.headers.get("access-control-allow-credentials"), "true");

    const stranger = await fetch(`${helpers.BASE}/auth/me`, { headers: { Origin: "https://evil.example.com" } });
    assert.equal(stranger.headers.get("access-control-allow-origin"), null);
  });
});
// ---------------------------------------------------------------------------
// P3 (A) — pages connected to real data
// ---------------------------------------------------------------------------

describe("Project task list (Project Progress / Tasks pages)", () => {
  it("returns the project's tasks in `data`", async () => {
    const res = await S.leadA.request("GET", `/projects/${D.projectA.uuid}/tasks`);
    assert.equal(res.status, 200);
    assert.ok(Array.isArray(res.body.data), "data must be an array");
    assert.ok(res.body.data.some((task) => task.title === "Build API"));
  });

  it("another company's lead still can't read them", async () => {
    assert.equal((await S.leadB.request("GET", `/projects/${D.projectA.uuid}/tasks`)).status, 404);
  });
});

describe("Retesting (tester)", () => {
  const sendForRetest = async (title) => {
    const created = await S.leadA.request("POST", "/bugs/createBug", {
      projectId: D.projectA.uuid, title, severity: "Medium",
      discoverySource: "Development", assignedTo: D.teamDevId,
    });
    const uuid = created.body.data.uuid;
    await S.teamDev.request("PUT", `/bugs/developer/${uuid}/status`, { status: "Fixed" });
    await S.leadA.request("PATCH", `/bugs/projects/${D.projectA.uuid}/bugs/${uuid}`, { status: "Ready for Retest" });
    return uuid;
  };

  it("queue shows only the tester's projects, waiting bugs first", async () => {
    const uuid = await sendForRetest("Retest me");
    const mine = (await S.testerA.request("GET", "/bugs/tester/retests")).body.data;
    const row = mine.find((item) => item.uuid === uuid);
    assert.ok(row, "bug is in tester A's queue");
    assert.equal(row.result, "Pending");
    assert.equal(row.canRecord, true);
    assert.equal(mine[0].canRecord, true);

    const other = (await S.testerA2.request("GET", "/bugs/tester/retests")).body.data;
    assert.ok(!other.some((item) => item.uuid === uuid), "tester A2 doesn't see it");
  });

  it("Failed needs a note, then goes back to the lead (Reopened, unassigned)", async () => {
    const uuid = await sendForRetest("Fails retest");
    assert.equal((await S.testerA.request("PATCH", `/bugs/tester/retests/${uuid}`, { result: "Failed" })).status, 400);

    const failed = await S.testerA.request("PATCH", `/bugs/tester/retests/${uuid}`, { result: "Failed", testNotes: "Still broken" });
    assert.equal(failed.status, 200);

    const bug = await one(`SELECT status, assigned_to AS "assignedTo" FROM project_bugs WHERE uuid = :uuid`, { uuid });
    assert.deepEqual(bug, { status: "Reopened", assignedTo: null });

    // can't record twice
    assert.equal((await S.testerA.request("PATCH", `/bugs/tester/retests/${uuid}`, { result: "Passed" })).status, 409);
  });

  it("Passed closes the bug; other testers and companies can't record", async () => {
    const uuid = await sendForRetest("Passes retest");
    assert.equal((await S.testerA2.request("PATCH", `/bugs/tester/retests/${uuid}`, { result: "Passed" })).status, 403);
    assert.equal((await S.testerB.request("PATCH", `/bugs/tester/retests/${uuid}`, { result: "Passed" })).status, 404);

    assert.equal((await S.testerA.request("PATCH", `/bugs/tester/retests/${uuid}`, { result: "Passed" })).status, 200);
    const bug = await one(`SELECT status FROM project_bugs WHERE uuid = :uuid`, { uuid });
    assert.equal(bug.status, "Closed");
  });
});

describe("Employee hierarchy (admin uploads, HR views)", () => {
  // smallest valid PNG (1×1 pixel)
  const PNG = Buffer.from(
    "89504E470D0A1A0A0000000D49484452000000010000000108060000001F15C4890000000D4944415478DA63F8CFC0F01F0005000201E2D8E2A90000000049454E44AE426082",
    "hex",
  );

  const upload = async (session, name, type, bytes) => {
    const form = new FormData();
    form.append("images", new Blob([bytes], { type }), name);
    const res = await fetch(`${helpers.BASE}/company/hierarchy`, {
      method: "POST",
      headers: { Cookie: session.cookie },
      body: form,
    });
    return { status: res.status, body: await res.json() };
  };

  it("admin uploads an image; HR can list and view it", async () => {
    const res = await upload(S.adminA, "org.png", "image/png", PNG);
    assert.equal(res.status, 201, JSON.stringify(res.body));

    S.hrA = await helpers.Session.login("hr@gmail.com", "Hr@12345");
    const list = await S.hrA.request("GET", "/company/hierarchy");
    assert.equal(list.status, 200);
    D.imageUuid = list.body.data[0].uuid;
    assert.ok(!String(list.body.data[0].fileUrl).includes("/"), "no server path is exposed");

    const file = await fetch(`${helpers.BASE}/company/hierarchy/${D.imageUuid}/file`, {
      headers: { Cookie: S.hrA.cookie },
    });
    assert.equal(file.status, 200);
    assert.equal(file.headers.get("content-type"), "image/png");
  });

  it("only admins upload; wrong file types get a clear 400", async () => {
    assert.equal((await upload(S.hrA, "x.png", "image/png", PNG)).status, 403);

    const bad = await upload(S.adminA, "notes.txt", "text/plain", Buffer.from("hi"));
    assert.equal(bad.status, 400);
    assert.match(bad.body.message, /PNG, JPG or WEBP/);
  });

  it("other companies and other roles can't see it", async () => {
    const otherCompany = await fetch(`${helpers.BASE}/company/hierarchy/${D.imageUuid}/file`, {
      headers: { Cookie: S.adminB.cookie },
    });
    assert.equal(otherCompany.status, 404);
    assert.equal((await S.leadA.request("GET", "/company/hierarchy")).status, 403);
  });
});

// ---------------------------------------------------------------------------
// GO 1 · Part 1 — passwords, notifications, phone/laptop alerts
// ---------------------------------------------------------------------------

describe("Passwords: HR sets them, a reset ends old logins", () => {
  it("onboarding needs a password, and the new employee can log in with it", async () => {
    S.hr = S.hrA || (await helpers.Session.login("hr@gmail.com", "Hr@12345"));
    const roles = (await S.hr.request("GET", "/onboarding/roles")).body.data;
    const developerRole = roles.find((role) => role.name === "developer");

    const base = {
      firstName: "New", lastName: "Joiner", email: "new.joiner@test.com",
      roleUuid: developerRole.uuid, joiningDate: "2026-11-01",
    };

    const missing = await S.hr.request("POST", "/onboarding", base);
    assert.equal(missing.status, 400);
    assert.ok(missing.body.errors?.password || /password/i.test(JSON.stringify(missing.body)));

    const mismatch = await S.hr.request("POST", "/onboarding", { ...base, password: "Joiner@123", confirmPassword: "Other@123" });
    assert.equal(mismatch.status, 400);

    const created = await S.hr.request("POST", "/onboarding", { ...base, password: "Joiner@123", confirmPassword: "Joiner@123" });
    assert.equal(created.status, 201, JSON.stringify(created.body));

    S.joiner = await helpers.Session.login("new.joiner@test.com", "Joiner@123");
    assert.equal((await S.joiner.request("GET", "/notifications")).status, 200);
  });

  it("employees can't change passwords (only HR/Admin can)", async () => {
    const joiner = await one(`SELECT e.id FROM employees e JOIN users u ON u.id = e.user_id WHERE u.email = 'new.joiner@test.com'`);
    const self = await S.joiner.request("PUT", `/employees/${joiner.id}`, { password: "Hacked@123", confirmPassword: "Hacked@123" });
    assert.equal(self.status, 403);
  });

  it("an HR password reset logs the person out everywhere; the new password works", async () => {
    const joiner = await one(`SELECT e.id FROM employees e JOIN users u ON u.id = e.user_id WHERE u.email = 'new.joiner@test.com'`);

    // logins issued in the same second as a reset count as old: wait a tick
    await new Promise((resolve) => setTimeout(resolve, 1100));

    const reset = await S.hr.request("PUT", `/employees/${joiner.id}`, { password: "Reset@1234", confirmPassword: "Reset@1234" });
    assert.equal(reset.status, 200, JSON.stringify(reset.body));

    const old = await S.joiner.request("GET", "/notifications");
    assert.equal(old.status, 401);
    assert.match(old.body.message, /session has ended/i);

    await new Promise((resolve) => setTimeout(resolve, 1100));
    const fresh = await helpers.Session.login("new.joiner@test.com", "Reset@1234");
    assert.equal((await fresh.request("GET", "/notifications")).status, 200);
    S.joiner = fresh;
  });

  it("HR's own login is not affected by resetting someone else", async () => {
    assert.equal((await S.hr.request("GET", "/onboarding/roles")).status, 200);
  });

  it("a deactivated user's login stops working immediately", async () => {
    await run(`UPDATE users SET is_active = false WHERE email = 'new.joiner@test.com'`);
    assert.equal((await S.joiner.request("GET", "/notifications")).status, 401);
    await run(`UPDATE users SET is_active = true WHERE email = 'new.joiner@test.com'`);

    // the refused request cleared the login cookie (as a browser would): log in again
    S.joiner = await helpers.Session.login("new.joiner@test.com", "Reset@1234");
  });
});

describe("Notifications reach every role, for the agreed events", () => {
  const latest = async (email, type) =>
    one(
      `SELECT n.type, n.title, n.message, n.link FROM notifications n
       JOIN users u ON u.id = n.recipient_user_id
       WHERE u.email = :email AND n.type = :type ORDER BY n.id DESC LIMIT 1`,
      { email, type },
    );

  it("testers and clients can open their notifications", async () => {
    assert.equal((await S.testerA.request("GET", "/notifications")).status, 200);
    assert.equal((await S.clientA.request("GET", "/notifications")).status, 200);
  });

  it("lead was told when made lead of a new project", async () => {
    const note = await latest("lead.a@test.com", "PROJECT_ASSIGNED");
    assert.ok(note, "lead got PROJECT_ASSIGNED");
    assert.equal(note.link, "/project-lead/projects");
  });

  it("tester's bug → lead; lead assigns → developer; retest → tester; failed → lead", async () => {
    const reported = await S.testerA.request("POST", "/bugs/createByTester", {
      projectId: D.projectA.uuid, title: "Alert flow bug", severity: "High",
    });
    assert.equal(reported.status, 201);
    const bug = reported.body.data.uuid;
    assert.ok(await latest("lead.a@test.com", "BUG_REPORTED"));

    await S.leadA.request("PATCH", `/bugs/projects/${D.projectA.uuid}/bugs/${bug}`, { assignedTo: D.teamDevId });
    const assigned = await latest("team.dev@test.com", "BUG_ASSIGNED");
    assert.ok(assigned && assigned.message.includes("Alert flow bug"));

    await S.teamDev.request("PUT", `/bugs/developer/${bug}/status`, { status: "Fixed" });
    await S.leadA.request("PATCH", `/bugs/projects/${D.projectA.uuid}/bugs/${bug}`, { status: "Ready for Retest" });
    const retest = await latest("tester.a@test.com", "RETEST_REQUESTED");
    assert.ok(retest && retest.message.includes("Alert flow bug"));
    assert.equal(await latest("tester.a2@test.com", "RETEST_REQUESTED"), undefined, "other project's tester not told");

    await S.testerA.request("PATCH", `/bugs/tester/retests/${bug}`, { result: "Failed", testNotes: "Still broken" });
    const back = await latest("lead.a@test.com", "BUG_REOPENED");
    assert.ok(back && back.message.includes("Alert flow bug"));
  });

  it("only newly added team members are told", async () => {
    const before = await one(`SELECT count(*)::int AS n FROM notifications n JOIN users u ON u.id = n.recipient_user_id WHERE u.email = 'team.dev@test.com' AND n.type = 'TEAM_ADDED'`);
    const testerId = await employeeId("tester.a@test.com");
    const joinerId = await employeeId("new.joiner@test.com");
    const leadId = await employeeId("lead.a@test.com");

    const saved = await S.leadA.request("PUT", `/project-lead/team/projects/${D.projectA.uuid}`, {
      projectLeadId: leadId, developerIds: [D.teamDevId, joinerId], testerIds: [testerId],
    });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));

    assert.ok(await latest("new.joiner@test.com", "TEAM_ADDED"), "new member told");
    const after = await one(`SELECT count(*)::int AS n FROM notifications n JOIN users u ON u.id = n.recipient_user_id WHERE u.email = 'team.dev@test.com' AND n.type = 'TEAM_ADDED'`);
    assert.equal(after.n, before.n, "existing member not told again");
  });

  it("client is told when a BRD needs their approval", async () => {
    const note = await latest("client.b@test.com", "BRD_APPROVAL_NEEDED");
    assert.ok(note, "client B was told after Admin approved BRD of B Project");
    assert.equal(note.link, "/client/brd-approval");
  });

  it("admin is told when a phase is completed", async () => {
    const phase = await one(`SELECT uuid FROM project_phases WHERE name = 'Phase 1' LIMIT 1`);
    const res = await S.leadA.request("PUT", `/phases/${phase.uuid}`, { status: "Completed" });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const note = await latest("admin@gmail.com", "PHASE_COMPLETED");
    assert.ok(note && note.message.includes("Phase 1"));
  });
});

describe("Phone / laptop alerts", () => {
  const FCM = "https://fcm.googleapis.com/fcm/send/test-device-123";
  const keys = { p256dh: "BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM", auth: "tBHItJI5svbpez7KI4CCXg" };

  it("server shares its public key", async () => {
    const res = await S.leadA.request("GET", "/notifications/push/public-key");
    assert.equal(res.status, 200);
    assert.equal(res.body.data.enabled, true);
    assert.ok(res.body.data.publicKey);
  });

  it("only real browser push services are accepted", async () => {
    const evil = await S.joiner.request("POST", "/notifications/push/subscribe", {
      subscription: { endpoint: "https://evil.example.com/collect", keys },
    });
    assert.equal(evil.status, 400);

    const ok = await S.joiner.request("POST", "/notifications/push/subscribe", {
      subscription: { endpoint: FCM, keys },
    });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    const row = await one(`SELECT count(*)::int AS n FROM push_subscriptions WHERE endpoint = :e`, { e: FCM });
    assert.equal(row.n, 1);
  });

  it("a password reset removes that person's devices", async () => {
    const joiner = await one(`SELECT e.id FROM employees e JOIN users u ON u.id = e.user_id WHERE u.email = 'new.joiner@test.com'`);
    await S.hr.request("PUT", `/employees/${joiner.id}`, { password: "Again@1234", confirmPassword: "Again@1234" });
    const row = await one(`SELECT count(*)::int AS n FROM push_subscriptions WHERE endpoint = :e`, { e: FCM });
    assert.equal(row.n, 0);
  });
});

describe("Project Lead dashboard numbers", () => {
  // Counted straight from the database, for one lead's (non-cancelled) projects
  const expected = (email) =>
    one(
      `SELECT
         (SELECT count(*)::int FROM project_phases ph
            WHERE ph.project_id = ANY(ids.list) AND ph.status = 'In Progress') AS "activePhases",
         (SELECT count(*)::int FROM project_tasks t
            WHERE t.project_id = ANY(ids.list) AND t.status <> 'Done') AS "openTasks",
         (SELECT count(*)::int FROM project_tasks t
            WHERE t.project_id = ANY(ids.list) AND t.status = 'Done') AS "completedTasks"
       FROM (
         SELECT coalesce(array_agg(p.id), '{}') AS list
         FROM projects p
         JOIN employees e ON e.id = p.project_lead_id
         JOIN users u ON u.id = e.user_id
         WHERE u.email = :email AND p.status <> 'Cancelled'
       ) ids`,
      { email },
    );

  it("shows real active phases, open tasks and completed tasks", async () => {
    const before = await S.leadA2.request("GET", "/developer/projects/summary");
    assert.equal(before.status, 200, JSON.stringify(before.body));

    // Give Lead A2's project one active phase, one open and two done tasks
    const mod = await S.leadA2.request("POST", `/projects/${D.projectA2.uuid}/modules`, { name: "Dash module" });
    const phase = await S.leadA2.request(
      "POST",
      `/projects/${D.projectA2.uuid}/modules/${mod.body.data.uuid}/phases`,
      { name: "Dash phase" },
    );
    await run(`UPDATE project_phases SET status = 'In Progress' WHERE uuid = :uuid`, { uuid: phase.body.data.uuid });

    for (const [title, status] of [["Dash open", "To Do"], ["Dash done 1", "Done"], ["Dash done 2", "Done"]]) {
      const task = await S.leadA2.request("POST", `/projects/${D.projectA2.uuid}/tasks`, { title });
      assert.equal(task.status, 201, JSON.stringify(task.body));
      await run(`UPDATE project_tasks SET status = :status WHERE uuid = :uuid`, { status, uuid: task.body.data.uuid });
    }

    const after = await S.leadA2.request("GET", "/developer/projects/summary");
    assert.deepEqual(after.body.data, await expected("lead.a2@test.com"));
    assert.equal(after.body.data.activePhases, before.body.data.activePhases + 1);
    assert.equal(after.body.data.openTasks, before.body.data.openTasks + 1);
    assert.equal(after.body.data.completedTasks, before.body.data.completedTasks + 2);
  });

  it("each lead only counts their own projects; other roles can't call it", async () => {
    const leadA = await S.leadA.request("GET", "/developer/projects/summary");
    assert.deepEqual(leadA.body.data, await expected("lead.a@test.com"));

    const leadB = await S.leadB.request("GET", "/developer/projects/summary");
    assert.deepEqual(leadB.body.data, await expected("lead.b@test.com"));

    assert.equal((await S.testerA.request("GET", "/developer/projects/summary")).status, 403);
    assert.equal((await S.adminA.request("GET", "/developer/projects/summary")).status, 403);
  });

  it("a cancelled project stops counting", async () => {
    const { status } = await one(`SELECT status FROM projects WHERE uuid = :uuid`, { uuid: D.projectA2.uuid });
    await run(`UPDATE projects SET status = 'Cancelled' WHERE uuid = :uuid`, { uuid: D.projectA2.uuid });
    const res = await S.leadA2.request("GET", "/developer/projects/summary");
    assert.deepEqual(res.body.data, { activePhases: 0, openTasks: 0, completedTasks: 0 });
    await run(`UPDATE projects SET status = :status WHERE uuid = :uuid`, { status, uuid: D.projectA2.uuid });
  });
});

describe("Development Monitoring (admin, read-only)", () => {
  it("shows open projects, overdue tasks, open bugs and developer workload", async () => {
    // A task 5 days overdue, assigned to Team Dev on A Project
    const task = await S.leadA.request("POST", `/projects/${D.projectA.uuid}/tasks`, {
      title: "Late monitoring task", assignedTo: D.teamDevId,
    });
    assert.equal(task.status, 201, JSON.stringify(task.body));
    await run(
      `UPDATE project_tasks SET due_date = (now() AT TIME ZONE 'Asia/Kolkata')::date - 5, status = 'In Progress'
       WHERE uuid = :uuid`,
      { uuid: task.body.data.uuid },
    );

    const res = await S.adminA.request("GET", "/admin/development-monitoring");
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const { summary, projects, overdueTasks, workload } = res.body.data;

    const late = overdueTasks.find((row) => row.uuid === task.body.data.uuid);
    assert.ok(late, "overdue task is listed");
    assert.equal(late.daysOverdue, 5);
    assert.equal(late.assignees, "Team Dev");
    assert.equal(late.projectName, "A Project");

    const dev = workload.find((row) => row.name === "Team Dev");
    assert.ok(dev.openTasks >= 1 && dev.overdueTasks >= 1);

    const expected = await one(
      `SELECT count(*)::int AS n FROM project_bugs b JOIN projects p ON p.id = b.project_id
       WHERE p.company_id = :c AND p.status NOT IN ('Completed','Cancelled')
         AND b.status NOT IN ('Closed','Rejected')`,
      { c: D.companyA },
    );
    assert.equal(summary.openBugs, expected.n);
    assert.equal(summary.activeProjects, projects.length);
    assert.ok(projects.some((row) => row.uuid === D.projectA.uuid));
    assert.ok(!projects.some((row) => row.uuid === D.projectB.uuid), "no other company's projects");
  });

  it("only admins can open it, and it never changes anything", async () => {
    assert.equal((await S.leadA.request("GET", "/admin/development-monitoring")).status, 403);
    assert.equal((await S.testerA.request("GET", "/admin/development-monitoring")).status, 403);
    assert.equal((await S.adminA.request("POST", "/admin/development-monitoring", {})).status, 404);

    const mine = await S.adminB.request("GET", "/admin/development-monitoring");
    assert.ok(!mine.body.data.projects.some((row) => row.uuid === D.projectA.uuid));
  });
});

describe("Delivery & Handover", () => {
  const note = (email, type) =>
    one(
      `SELECT n.message, n.link FROM notifications n JOIN users u ON u.id = n.recipient_user_id
       WHERE u.email = :email AND n.type = :type ORDER BY n.id DESC LIMIT 1`,
      { email, type },
    );

  const goodDelivery = () => ({
    projectId: D.projectA.uuid,
    versionLabel: "v1.0",
    liveUrl: "https://alpha.example.com",
    deliverables: ["Admin panel", "Customer website"],
    docs: [{ title: "How to add a product", url: "https://docs.example.com/products" }],
    notes: "Login details were shared on the call.",
  });

  it("tester sees their projects; bad input and the wrong people are refused", async () => {
    const projects = await S.testerA.request("GET", "/deliveries/tester/projects");
    assert.equal(projects.status, 200);
    const a = projects.body.data.find((row) => row.uuid === D.projectA.uuid);
    assert.equal(a.canSubmit, true);
    assert.ok(!projects.body.data.some((row) => row.uuid === D.projectA2.uuid), "not their project");

    const badLink = await S.testerA.request("POST", "/deliveries", { ...goodDelivery(), liveUrl: "javascript:alert(1)" });
    assert.equal(badLink.status, 400);
    const noItems = await S.testerA.request("POST", "/deliveries", { ...goodDelivery(), deliverables: [] });
    assert.equal(noItems.status, 400);

    // Not the tester of A Project / wrong role / other company
    assert.equal((await S.testerA2.request("POST", "/deliveries", goodDelivery())).status, 404);
    assert.equal((await S.testerB.request("POST", "/deliveries", goodDelivery())).status, 404);
    assert.equal((await S.clientA.request("POST", "/deliveries", goodDelivery())).status, 403);
    assert.equal((await S.leadA.request("POST", "/deliveries", goodDelivery())).status, 403);
  });

  it("submit → admin sends back with a note → tester fixes → admin approves", async () => {
    const created = await S.testerA.request("POST", "/deliveries", goodDelivery());
    assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.equal(created.body.data.status, "Pending Admin Approval");
    D.delivery = created.body.data;

    assert.match((await note("admin@gmail.com", "DELIVERY_SUBMITTED")).message, /A Project/);
    assert.equal((await S.testerA.request("POST", "/deliveries", goodDelivery())).status, 409, "one open delivery per project");

    // Client can't see it before Admin approves
    const early = await S.clientA.request("GET", "/deliveries");
    assert.ok(!early.body.data.some((row) => row.uuid === D.delivery.uuid));
    assert.equal((await S.clientA.request("PATCH", `/deliveries/${D.delivery.uuid}/accept`)).status, 404);

    // Send back: note required; only admins of this company
    assert.equal((await S.adminA.request("PATCH", `/deliveries/${D.delivery.uuid}/send-back`, {})).status, 400);
    assert.equal((await S.adminB.request("PATCH", `/deliveries/${D.delivery.uuid}/send-back`, { note: "Fix it" })).status, 404);
    assert.equal((await S.testerA.request("PATCH", `/deliveries/${D.delivery.uuid}/approve`)).status, 403);

    const back = await S.adminA.request("PATCH", `/deliveries/${D.delivery.uuid}/send-back`, { note: "Add the user guide link" });
    assert.equal(back.status, 200);
    assert.equal(back.body.data.status, "Sent Back");
    assert.match((await note("tester.a@test.com", "DELIVERY_SENT_BACK")).message, /Add the user guide link/);
    assert.equal((await S.adminA.request("PATCH", `/deliveries/${D.delivery.uuid}/approve`)).status, 409);

    // Tester fixes and resubmits (same delivery)
    const fixed = await S.testerA.request("PUT", `/deliveries/${D.delivery.uuid}`, {
      ...goodDelivery(),
      projectId: undefined,
      docs: [...goodDelivery().docs, { title: "User guide", url: "https://docs.example.com/guide" }],
    });
    assert.equal(fixed.status, 200, JSON.stringify(fixed.body));
    assert.equal(fixed.body.data.status, "Pending Admin Approval");
    assert.equal(fixed.body.data.docs.length, 2);
    assert.equal((await S.testerA.request("PUT", `/deliveries/${D.delivery.uuid}`, goodDelivery())).status, 409, "only sent-back deliveries can be edited");

    const approved = await S.adminA.request("PATCH", `/deliveries/${D.delivery.uuid}/approve`);
    assert.equal(approved.status, 200);
    assert.equal(approved.body.data.status, "Sent to Client");
    assert.match((await note("client.a@test.com", "DELIVERY_READY")).link, /\/client\/delivery/);
    assert.ok(await note("tester.a@test.com", "DELIVERY_APPROVED"));
  });

  it("client sees only what's meant for them — never the codebase or internal notes", async () => {
    const list = await S.clientA.request("GET", "/deliveries");
    const mine = list.body.data.find((row) => row.uuid === D.delivery.uuid);
    assert.ok(mine);
    assert.equal(mine.liveUrl, "https://alpha.example.com");
    assert.deepEqual(mine.deliverables, ["Admin panel", "Customer website"]);
    for (const hidden of ["adminNote", "submittedBy", "repositoryUrl", "repository", "codebase"]) {
      assert.ok(!(hidden in mine), `client response must not include ${hidden}`);
    }
    assert.ok(!JSON.stringify(list.body).match(/github|gitlab|bitbucket/i));

    const other = await S.clientB.request("GET", "/deliveries");
    assert.ok(!other.body.data.some((row) => row.uuid === D.delivery.uuid));
    assert.equal((await S.clientB.request("PATCH", `/deliveries/${D.delivery.uuid}/accept`)).status, 404);
    assert.equal((await S.clientA.request("PATCH", "/deliveries/not-a-uuid/accept")).status, 404);
  });

  it("follow-up raises a Change Request ticket the tester can see", async () => {
    assert.equal((await S.clientA.request("POST", `/deliveries/${D.delivery.uuid}/follow-up`, {})).status, 400);

    const res = await S.clientA.request("POST", `/deliveries/${D.delivery.uuid}/follow-up`, {
      title: "Add a dark mode", description: "Our staff work nights.", severity: "Low",
    });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    assert.equal(res.body.data.status, "Follow-up Requested");
    assert.equal(res.body.data.followUp.title, "Add a dark mode");

    const ticket = await one(`SELECT classification, status, description FROM issue_reports WHERE uuid = :uuid`, {
      uuid: res.body.data.followUp.uuid,
    });
    assert.equal(ticket.classification, "Change Request");
    assert.match(ticket.description, /Raised from delivery v1.0/);

    // Same ticket shows up in the client's tickets and the tester's Issues
    const clientTickets = await S.clientA.request("GET", "/bugs/issued-bugs");
    assert.ok(JSON.stringify(clientTickets.body).includes("Add a dark mode"));
    const testerIssues = await S.testerA.request("GET", "/bugs/issuesForTester");
    assert.ok(JSON.stringify(testerIssues.body).includes("Add a dark mode"));

    assert.match((await note("tester.a@test.com", "DELIVERY_FOLLOW_UP")).link, /\/tester\/issues/);
    assert.equal((await S.clientA.request("PATCH", `/deliveries/${D.delivery.uuid}/accept`)).status, 409, "already answered");
  });

  it("new delivery → approved → client accepts → project is Completed", async () => {
    const second = await S.testerA.request("POST", "/deliveries", { ...goodDelivery(), versionLabel: "v1.1" });
    assert.equal(second.status, 201, JSON.stringify(second.body));
    assert.equal((await S.adminA.request("PATCH", `/deliveries/${second.body.data.uuid}/approve`)).status, 200);

    const accepted = await S.clientA.request("PATCH", `/deliveries/${second.body.data.uuid}/accept`);
    assert.equal(accepted.status, 200, JSON.stringify(accepted.body));
    assert.equal(accepted.body.data.status, "Accepted");

    const project = await one(`SELECT status, progress FROM projects WHERE uuid = :uuid`, { uuid: D.projectA.uuid });
    assert.equal(project.status, "Completed");
    assert.equal(Number(project.progress), 100);

    assert.ok(await note("admin@gmail.com", "DELIVERY_ACCEPTED"));
    assert.ok(await note("lead.a@test.com", "DELIVERY_ACCEPTED"));

    // Completed project: no more deliveries; history stays visible
    const after = await S.testerA.request("GET", "/deliveries/tester/projects");
    assert.equal(after.body.data.find((row) => row.uuid === D.projectA.uuid).canSubmit, false);
    assert.equal((await S.testerA.request("POST", "/deliveries", goodDelivery())).status, 409);

    const history = await S.adminA.request("GET", "/deliveries");
    const statuses = history.body.data.filter((row) => row.project.uuid === D.projectA.uuid).map((row) => row.status);
    assert.deepEqual(statuses.sort(), ["Accepted", "Follow-up Requested"]);
  });
});

describe("Testing module", () => {
  const note = (email, type) =>
    one(
      `SELECT n.message, n.link FROM notifications n JOIN users u ON u.id = n.recipient_user_id
       WHERE u.email = :email AND n.type = :type ORDER BY n.id DESC LIMIT 1`,
      { email, type },
    );
  const count = async (email, type) =>
    (await one(
      `SELECT count(*)::int AS n FROM notifications n JOIN users u ON u.id = n.recipient_user_id
       WHERE u.email = :email AND n.type = :type`,
      { email, type },
    )).n;

  it("Build Testing: tester adds a build and records the result; lead is told", async () => {
    const good = { projectId: D.projectA.uuid, versionLabel: "v2.0", environment: "Staging", buildUrl: "https://staging.example.com" };

    assert.equal((await S.testerA.request("POST", "/testing/builds", { ...good, buildUrl: "javascript:alert(1)" })).status, 400);
    assert.equal((await S.testerA2.request("POST", "/testing/builds", good)).status, 404, "not their project");
    assert.equal((await S.testerB.request("POST", "/testing/builds", good)).status, 404, "other company");
    assert.equal((await S.clientA.request("POST", "/testing/builds", good)).status, 403);

    const created = await S.testerA.request("POST", "/testing/builds", good);
    assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.equal(created.body.data.result, "Pending");
    const uuid = created.body.data.uuid;

    assert.equal((await S.testerA.request("PATCH", `/testing/builds/${uuid}/result`, { result: "Failed" })).status, 400, "failed needs a note");
    assert.equal((await S.testerA2.request("PATCH", `/testing/builds/${uuid}/result`, { result: "Passed" })).status, 404);

    const failed = await S.testerA.request("PATCH", `/testing/builds/${uuid}/result`, { result: "Failed", testNotes: "Login crashes" });
    assert.equal(failed.status, 200);
    assert.equal(failed.body.data.testedBy, "Tester A");
    assert.match((await note("lead.a@test.com", "BUILD_FAILED")).message, /v2.0 \(Staging\).*Login crashes/);

    const passed = await S.testerA.request("PATCH", `/testing/builds/${uuid}/result`, { result: "Passed" });
    assert.equal(passed.body.data.result, "Passed");
    assert.ok(await note("lead.a@test.com", "BUILD_PASSED"));

    assert.ok((await S.testerA.request("GET", "/testing/builds")).body.data.some((b) => b.uuid === uuid));
    assert.ok((await S.adminA.request("GET", "/testing/builds")).body.data.some((b) => b.uuid === uuid));
    assert.ok(!(await S.testerA2.request("GET", "/testing/builds")).body.data.some((b) => b.uuid === uuid));
    assert.ok(!(await S.adminB.request("GET", "/testing/builds")).body.data.some((b) => b.uuid === uuid));
  });

  it("Phase Testing → client approval (only phases the lead ticked)", async () => {
    const base = `/projects/${D.projectA.uuid}/modules/${D.moduleA.uuid}/phases`;
    const ui = await S.leadA.request("POST", base, { name: "UI design", needsClientApproval: true });
    assert.equal(ui.status, 201, JSON.stringify(ui.body));
    assert.equal(ui.body.data.needsClientApproval, true);
    const api = await S.leadA.request("POST", base, { name: "API work" });
    assert.equal(api.body.data.needsClientApproval, false);
    D.uiPhase = ui.body.data.uuid;

    // Tester sees the phases of their projects only
    const list = await S.testerA.request("GET", "/testing/phases");
    assert.ok(list.body.data.some((p) => p.uuid === D.uiPhase && p.testStatus === "Pending"));
    assert.ok(!(await S.testerA2.request("GET", "/testing/phases")).body.data.some((p) => p.uuid === D.uiPhase));
    assert.equal((await S.testerA2.request("PATCH", `/testing/phases/${D.uiPhase}/sign-off`, { testStatus: "Passed" })).status, 404);
    assert.equal((await S.testerA.request("PATCH", `/testing/phases/${D.uiPhase}/sign-off`, { testStatus: "Failed" })).status, 400);

    // Not passed yet → client sees nothing
    assert.ok(!(await S.clientA.request("GET", "/testing/client/phases")).body.data.some((p) => p.uuid === D.uiPhase));

    // Passed → goes to the client
    const passed = await S.testerA.request("PATCH", `/testing/phases/${D.uiPhase}/sign-off`, { testStatus: "Passed", testNotes: "Looks right" });
    assert.equal(passed.status, 200, JSON.stringify(passed.body));
    assert.equal(passed.body.data.clientApprovalStatus, "Pending");
    assert.match((await note("client.a@test.com", "PHASE_APPROVAL_NEEDED")).link, /\/client\/phase-approval/);
    assert.ok(await note("lead.a@test.com", "PHASE_TEST_PASSED"));

    // A phase without the tick never reaches the client
    await S.testerA.request("PATCH", `/testing/phases/${api.body.data.uuid}/sign-off`, { testStatus: "Passed" });
    const clientList = await S.clientA.request("GET", "/testing/client/phases");
    assert.ok(clientList.body.data.some((p) => p.uuid === D.uiPhase));
    assert.ok(!clientList.body.data.some((p) => p.uuid === api.body.data.uuid));
    const mine = clientList.body.data.find((p) => p.uuid === D.uiPhase);
    for (const hidden of ["testNotes", "testedBy", "testStatus"]) assert.ok(!(hidden in mine), `client must not see ${hidden}`);

    // Other client / other company can't see or answer
    assert.ok(!(await S.clientB.request("GET", "/testing/client/phases")).body.data.some((p) => p.uuid === D.uiPhase));
    assert.equal((await S.clientB.request("PATCH", `/testing/client/phases/${D.uiPhase}/decision`, { decision: "Approved" })).status, 404);

    // Changes requested needs a note → lead + tester told
    assert.equal((await S.clientA.request("PATCH", `/testing/client/phases/${D.uiPhase}/decision`, { decision: "Changes Requested" })).status, 400);
    const changes = await S.clientA.request("PATCH", `/testing/client/phases/${D.uiPhase}/decision`, { decision: "Changes Requested", note: "Make the buttons bigger" });
    assert.equal(changes.status, 200);
    assert.match((await note("lead.a@test.com", "PHASE_CLIENT_DECISION")).message, /asked for changes.*Make the buttons bigger/);
    assert.match((await note("tester.a@test.com", "PHASE_CLIENT_DECISION")).link, /\/tester\/client-testing/);
    assert.equal((await S.clientA.request("PATCH", `/testing/client/phases/${D.uiPhase}/decision`, { decision: "Approved" })).status, 409, "already answered");

    // Fixed and re-tested → back with the client → approved
    const again = await S.testerA.request("PATCH", `/testing/phases/${D.uiPhase}/sign-off`, { testStatus: "Passed" });
    assert.equal(again.body.data.clientApprovalStatus, "Pending");
    const approved = await S.clientA.request("PATCH", `/testing/client/phases/${D.uiPhase}/decision`, { decision: "Approved" });
    assert.equal(approved.body.data.clientApprovalStatus, "Approved");
  });

  it("lead ticking / unticking 'Needs client approval' moves a passed phase to / from the client", async () => {
    const base = `/projects/${D.projectA.uuid}/modules/${D.moduleA.uuid}/phases`;
    const phase = (await S.leadA.request("POST", base, { name: "Reports UI" })).body.data;
    await S.testerA.request("PATCH", `/testing/phases/${phase.uuid}/sign-off`, { testStatus: "Passed" });
    const before = await count("client.a@test.com", "PHASE_APPROVAL_NEEDED");

    assert.equal((await S.leadA.request("PUT", `/phases/${phase.uuid}`, { needsClientApproval: "yes" })).status, 400);
    const ticked = await S.leadA.request("PUT", `/phases/${phase.uuid}`, { needsClientApproval: true });
    assert.equal(ticked.status, 200, JSON.stringify(ticked.body));
    assert.equal(ticked.body.data.clientApprovalStatus, "Pending");
    assert.equal(await count("client.a@test.com", "PHASE_APPROVAL_NEEDED"), before + 1);

    await S.leadA.request("PUT", `/phases/${phase.uuid}`, { needsClientApproval: false });
    assert.ok(!(await S.clientA.request("GET", "/testing/client/phases")).body.data.some((p) => p.uuid === phase.uuid));

    // Only the lead can tick it
    assert.equal((await S.testerA.request("PUT", `/phases/${phase.uuid}`, { needsClientApproval: true })).status, 403);
  });

  it("Field Training: tester schedules, client sees it and is told about changes", async () => {
    const at = new Date(Date.now() + 3 * 86400000).toISOString();
    const good = { projectId: D.projectA.uuid, title: "Admin panel walkthrough", scheduledAt: at, durationMinutes: 60, meetingLink: "https://meet.google.com/abc-defg-hij" };

    assert.equal((await S.testerA.request("POST", "/testing/trainings", { ...good, meetingLink: "javascript:x" })).status, 400);
    assert.equal((await S.testerA.request("POST", "/testing/trainings", { ...good, scheduledAt: "tomorrow" })).status, 400);
    assert.equal((await S.clientA.request("POST", "/testing/trainings", good)).status, 403);
    assert.equal((await S.testerA2.request("POST", "/testing/trainings", good)).status, 404);

    const created = await S.testerA.request("POST", "/testing/trainings", good);
    assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.equal(created.body.data.status, "Scheduled");
    assert.match((await note("client.a@test.com", "TRAINING_SCHEDULED")).message, /Admin panel walkthrough/);

    const clientView = await S.clientA.request("GET", "/testing/trainings");
    assert.equal(clientView.body.data.find((t) => t.uuid === created.body.data.uuid).meetingLink, good.meetingLink);
    assert.ok(!(await S.clientB.request("GET", "/testing/trainings")).body.data.some((t) => t.uuid === created.body.data.uuid));

    const later = new Date(Date.now() + 5 * 86400000).toISOString();
    const moved = await S.testerA.request("PUT", `/testing/trainings/${created.body.data.uuid}`, { ...good, projectId: undefined, scheduledAt: later });
    assert.equal(moved.status, 200, JSON.stringify(moved.body));
    assert.equal(moved.body.data.status, "Rescheduled");
    assert.match((await note("client.a@test.com", "TRAINING_UPDATED")).message, /moved/);

    const done = await S.testerA.request("PUT", `/testing/trainings/${created.body.data.uuid}`, { ...good, projectId: undefined, scheduledAt: later, status: "Completed", notes: "Went well" });
    assert.equal(done.body.data.status, "Completed");
    assert.equal(done.body.data.notes, "Went well");
    assert.equal((await S.testerA2.request("PUT", `/testing/trainings/${created.body.data.uuid}`, { ...good, projectId: undefined })).status, 404);
  });
});

describe("SOPs", () => {
  const good = {
    title: "How to raise a leave request",
    department: "HR",
    effectiveDate: "2026-11-01",
    content: "<h2>Steps</h2><ol><li>Open My Leave</li><li>Click Apply</li></ol>",
  };

  before(async () => {
    S.hr = S.hr || (await helpers.Session.login("hr@gmail.com", "Hr@12345"));
    const hash = await bcrypt.hash(PASSWORD, 10);
    await createUser(D.companyA, "bde", "Bee", "Dee", "bde.a@test.com", hash);
    S.bdeA = await helpers.Session.login("bde.a@test.com", PASSWORD);
  });

  it("Admin and HR write SOPs; bad input is refused", async () => {
    assert.equal((await S.hr.request("POST", "/sops", { ...good, title: "" })).status, 400);
    assert.equal((await S.hr.request("POST", "/sops", { ...good, department: "Space" })).status, 400);
    assert.equal((await S.hr.request("POST", "/sops", { ...good, content: "<p>  </p>" })).status, 400, "empty procedure");

    const created = await S.hr.request("POST", "/sops", good);
    assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.ok(created.body.data.updatedBy, "shows who last edited it");
    assert.match(created.body.data.preview, /Steps Open My Leave Click Apply/);
    D.sop = created.body.data;

    const edited = await S.adminA.request("PUT", `/sops/${D.sop.uuid}`, { ...good, title: "Leave requests" });
    assert.equal(edited.status, 200);
    assert.equal(edited.body.data.title, "Leave requests");
  });

  it("every employee reads SOPs; only Admin / HR can change them; clients see nothing", async () => {
    for (const session of [S.leadA, S.teamDev ?? S.leadA2, S.testerA, S.bdeA]) {
      const list = await session.request("GET", "/sops");
      assert.equal(list.status, 200);
      assert.ok(list.body.data.some((sop) => sop.uuid === D.sop.uuid));
      assert.ok(!("content" in list.body.data[0]), "list has no full content");

      const one = await session.request("GET", `/sops/${D.sop.uuid}`);
      assert.match(one.body.data.content, /Open My Leave/);

      assert.equal((await session.request("PUT", `/sops/${D.sop.uuid}`, good)).status, 403);
      assert.equal((await session.request("DELETE", `/sops/${D.sop.uuid}`)).status, 403);
      assert.equal((await session.request("POST", "/sops", good)).status, 403);
    }

    assert.equal((await S.clientA.request("GET", "/sops")).status, 403);
    assert.equal((await S.adminB.request("GET", `/sops/${D.sop.uuid}`)).status, 404, "other company");
    assert.ok(!(await S.adminB.request("GET", "/sops")).body.data.some((sop) => sop.uuid === D.sop.uuid));
    assert.equal((await S.adminA.request("GET", "/sops/not-a-uuid")).status, 404);
  });

  it("HR deletes an SOP", async () => {
    assert.equal((await S.adminB.request("DELETE", `/sops/${D.sop.uuid}`)).status, 404);
    assert.equal((await S.hr.request("DELETE", `/sops/${D.sop.uuid}`)).status, 200);
    assert.equal((await S.leadA.request("GET", `/sops/${D.sop.uuid}`)).status, 404);
  });
});

describe("BD Dashboard", () => {
  it("shows leads vs converted, BRDs by status and projects this month — straight from the database", async () => {
    const res = await S.bdeA.request("GET", "/bd/dashboard");
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const { clients, brds, projects } = res.body.data;

    const db = await one(
      `SELECT
         (SELECT count(*)::int FROM clients WHERE company_id = :c AND is_active AND type = 'lead') AS leads,
         (SELECT count(*)::int FROM clients WHERE company_id = :c AND is_active AND type = 'converted') AS converted,
         (SELECT count(*)::int FROM brds WHERE company_id = :c) AS brds,
         (SELECT count(*)::int FROM brds WHERE company_id = :c AND status = 'APPROVED') AS approved,
         (SELECT count(*)::int FROM projects WHERE company_id = :c
            AND created_at >= date_trunc('month', now() AT TIME ZONE 'Asia/Kolkata') AT TIME ZONE 'Asia/Kolkata') AS this_month`,
      { c: D.companyA },
    );

    assert.equal(clients.leads, db.leads);
    assert.equal(clients.converted, db.converted);
    assert.equal(clients.conversionRate, Math.round((db.converted / (db.leads + db.converted)) * 100));
    assert.equal(brds.total, db.brds);
    assert.equal(brds.byStatus.APPROVED, db.approved);
    assert.equal(projects.createdThisMonth, db.this_month);
    assert.ok(projects.createdThisMonth >= 2, "test projects were created this month");
  });

  it("a new lead shows up straight away; other roles and companies are kept out", async () => {
    const before = (await S.bdeA.request("GET", "/bd/dashboard")).body.data.clients;
    const lead = await S.adminA.request("POST", "/clients", {
      firstName: "Prospect", lastName: "Co", email: "prospect@test.com",
      password: PASSWORD, confirmPassword: PASSWORD, type: "lead", phone: "9876543211",
    });
    assert.equal(lead.status, 201, JSON.stringify(lead.body));

    const after = (await S.bdeA.request("GET", "/bd/dashboard")).body.data;
    assert.equal(after.clients.leads, before.leads + 1);
    assert.equal(after.clients.newLeadsThisMonth, before.newLeadsThisMonth + 1);
    assert.equal(after.recentLeads[0].email, "prospect@test.com");

    assert.equal((await S.testerA.request("GET", "/bd/dashboard")).status, 403);
    assert.equal((await S.clientA.request("GET", "/bd/dashboard")).status, 403);
    const other = (await S.adminB.request("GET", "/bd/dashboard")).body.data;
    assert.ok(!other.recentLeads.some((row) => row.email === "prospect@test.com"));
  });
});

describe("Production readiness", () => {
  const { spawnSync } = require("node:child_process");
  const path = require("node:path");
  const { checkProductionConfig, findActiveDemoAccounts } = require("../config/productionChecks");

  const ROOT = path.join(__dirname, "..");
  const STRONG_SECRET = "x".repeat(16) + "Kq83!pZ2wLm9vRt4Yc7";
  // Run a backend command as the live server would (NODE_ENV=production)
  const runCommand = (args, extraEnv = {}) =>
    spawnSync(process.execPath, args, {
      cwd: ROOT,
      env: {
        ...process.env,
        NODE_ENV: "production",
        DATABASE_URL: helpers.testDatabaseUrl(),
        JWT_SECRET: STRONG_SECRET,
        DOTENV_CONFIG_QUIET: "true",
        ...extraEnv,
      },
      encoding: "utf8",
      timeout: 30000,
    });

  it("startup checks refuse unsafe settings", () => {
    const base = { DATABASE_URL: "postgresql://u:p@db.internal:5432/hawkn", VAPID_PUBLIC_KEY: "a", VAPID_PRIVATE_KEY: "b", VAPID_SUBJECT: "mailto:x@y.z" };

    assert.deepEqual(checkProductionConfig({ ...base, JWT_SECRET: STRONG_SECRET }), { errors: [], warnings: [] });
    assert.match(checkProductionConfig({ ...base, JWT_SECRET: "your-very-long-random-secret-key" }).errors[0], /example value/);
    assert.match(checkProductionConfig({ ...base, JWT_SECRET: "short-secret" }).errors[0], /too short/);
    assert.match(checkProductionConfig({ ...base, JWT_SECRET: "" }).errors[0], /JWT_SECRET is not set/);
    assert.match(checkProductionConfig({ JWT_SECRET: STRONG_SECRET }).errors.join(" "), /DATABASE_URL is not set/);

    const warn = checkProductionConfig({ JWT_SECRET: STRONG_SECRET, DATABASE_URL: "postgresql://u:p@localhost:5432/x" }).warnings.join(" ");
    assert.match(warn, /localhost/);
    assert.match(warn, /alerts are turned off/);
  });

  it("finds active demo accounts on the database", async () => {
    const demo = await findActiveDemoAccounts(sequelize);
    assert.ok(demo.includes("hr@gmail.com"));
  });

  it("the server won't start in production with an unsafe JWT secret", () => {
    const res = runCommand(["server.js"], { JWT_SECRET: "your-very-long-random-secret-key", PORT: "3997" });
    assert.equal(res.status, 1, res.stdout + res.stderr);
    assert.match(res.stderr, /example value/);
    assert.match(res.stderr, /Server not started/);
  });

  it("`npm run seed` (demo accounts) is blocked in production", async () => {
    await run(`UPDATE users SET email = 'admin.renamed@test.com' WHERE email = 'admin@gmail.com'`);
    const res = runCommand(["scripts.js", "seed"]);
    try {
      assert.equal(res.status, 1, res.stdout + res.stderr);
      assert.match(res.stderr, /blocked in production/);
      assert.equal((await one(`SELECT count(*)::int AS n FROM users WHERE email = 'admin@gmail.com'`)).n, 0, "no demo admin was created");
    } finally {
      await run(`UPDATE users SET email = 'admin@gmail.com' WHERE email = 'admin.renamed@test.com'`);
    }
  });

  it("setup:production creates roles, the company and a real first admin — once", async () => {
    const settings = {
      COMPANY_NAME: "Live Company Test",
      FIRST_ADMIN_EMAIL: "owner@livecompany.test",
      FIRST_ADMIN_PASSWORD: "Str0ng!Passw0rd#2026",
      FIRST_ADMIN_FIRST_NAME: "Riya",
      FIRST_ADMIN_LAST_NAME: "Owner",
    };

    const weak = runCommand(["scripts.js", "setup"], { ...settings, FIRST_ADMIN_PASSWORD: "Admin@123" });
    assert.equal(weak.status, 1);
    assert.match(weak.stderr, /12–72 characters/);

    const demo = runCommand(["scripts.js", "setup"], { ...settings, FIRST_ADMIN_EMAIL: "admin@gmail.com" });
    assert.equal(demo.status, 1);
    assert.match(demo.stderr, /demo account/);

    const ok = runCommand(["scripts.js", "setup"], settings);
    assert.equal(ok.status, 0, ok.stdout + ok.stderr);
    assert.match(ok.stdout, /First admin created: owner@livecompany.test/);
    assert.ok(!ok.stdout.includes(settings.FIRST_ADMIN_PASSWORD), "password is never printed");

    const admin = await one(
      `SELECT r.name AS role, c.name AS company, u.is_active
       FROM users u JOIN roles r ON r.id = u.role_id JOIN companies c ON c.id = u.company_id
       WHERE u.email = 'owner@livecompany.test'`,
    );
    assert.deepEqual(admin, { role: "admin", company: "Live Company Test", is_active: true });

    // The new admin can log in, and only sees their own (empty) company
    const owner = await helpers.Session.login("owner@livecompany.test", settings.FIRST_ADMIN_PASSWORD);
    const projects = await owner.request("GET", "/admin/projects?limit=100");
    assert.equal(projects.status, 200);
    assert.equal(projects.body.data.projects.length, 0);

    // Running it again changes nothing
    const again = runCommand(["scripts.js", "setup"], { ...settings, FIRST_ADMIN_EMAIL: "second@livecompany.test" });
    assert.equal(again.status, 0, again.stdout + again.stderr);
    assert.match(again.stdout, /already has an admin \(owner@livecompany.test\)/);
    assert.equal((await one(`SELECT count(*)::int AS n FROM users WHERE email = 'second@livecompany.test'`)).n, 0);
  });
});

// ---------------------------------------------------------------------------
// P7 — Project setup: code, type list, coordinator
// ---------------------------------------------------------------------------

describe("Project setup (P7)", () => {
  const clientUuid = async (session, name) =>
    (await session.request("GET", "/admin/projects/options")).body.data.clients.find(
      (item) => item.name === name,
    ).uuid;

  it("gives every project a code: PRJ-0001, PRJ-0002 … counted per company", async () => {
    const a = await one(`SELECT code FROM projects WHERE uuid = :uuid`, { uuid: D.projectA.uuid });
    const a2 = await one(`SELECT code FROM projects WHERE uuid = :uuid`, { uuid: D.projectA2.uuid });
    const b = await one(`SELECT code FROM projects WHERE uuid = :uuid`, { uuid: D.projectB.uuid });

    assert.equal(a.code, "PRJ-0001");
    assert.equal(a2.code, "PRJ-0002");
    assert.equal(b.code, "PRJ-0001", "company B has its own numbering");
    assert.equal(D.projectA.code, "PRJ-0001", "the API returns the code");
  });

  it("accepts a typed code (saved in capitals) and refuses one already used", async () => {
    const alpha = await clientUuid(S.adminA, "Alpha Client");

    const custom = await S.adminA.request("POST", "/admin/projects", {
      name: "Coded Project",
      clientUuid: alpha,
      projectType: "Website",
      code: "web-01",
    });
    assert.equal(custom.status, 201, JSON.stringify(custom.body));
    assert.equal(custom.body.data.code, "WEB-01");
    assert.equal(custom.body.data.projectLead, null, "no lead chosen");

    // A project without a lead still opens and still shows in the list
    assert.equal((await S.adminA.request("GET", `/admin/projects/${custom.body.data.uuid}`)).status, 200);
    const listed = await S.adminA.request("GET", "/admin/projects?search=Coded%20Project&limit=100");
    assert.ok(listed.body.data.projects.some((project) => project.code === "WEB-01"));

    const duplicate = await S.adminA.request("POST", "/admin/projects", {
      name: "Coded Project 2",
      clientUuid: alpha,
      projectType: "Website",
      code: "WEB-01",
    });
    assert.equal(duplicate.status, 409);
    assert.equal(duplicate.body.errors[0].field, "code");

    const bad = await S.adminA.request("POST", "/admin/projects", {
      name: "Coded Project 3",
      clientUuid: alpha,
      projectType: "Website",
      code: "has space",
    });
    assert.equal(bad.status, 400);
    assert.equal(bad.body.errors[0].field, "code");

    // Another company may use the same code
    const beta = await clientUuid(S.adminB, "Beta Client");
    const other = await S.adminB.request("POST", "/admin/projects", {
      name: "B Coded",
      clientUuid: beta,
      projectType: "Website",
      code: "WEB-01",
    });
    assert.equal(other.status, 201, JSON.stringify(other.body));

    // The next generated code skips past typed PRJ- codes
    const next = await S.adminA.request("POST", "/admin/projects", {
      name: "After Custom",
      clientUuid: alpha,
      projectType: "Website",
    });
    assert.equal(next.status, 201);
    assert.equal(next.body.data.code, "PRJ-0003");
    D.codedProject = custom.body.data;
  });

  it("editing: empty code keeps it, a used code is refused, other fields are kept", async () => {
    const alpha = await clientUuid(S.adminA, "Alpha Client");
    const base = {
      name: "Coded Project",
      clientUuid: alpha,
      projectType: "Website",
      githubRepos: "https://github.com/hawkn/coded",
    };

    const first = await S.adminA.request("PUT", `/admin/projects/${D.codedProject.uuid}`, {
      ...base,
      code: "",
    });
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.equal(first.body.data.code, "WEB-01");
    assert.equal(first.body.data.githubRepos, "https://github.com/hawkn/coded");

    // A form that doesn't send githubRepos (older BD form) doesn't wipe it
    const partial = await S.adminA.request("PUT", `/admin/projects/${D.codedProject.uuid}`, {
      name: "Coded Project",
      clientUuid: alpha,
      projectType: "Website",
    });
    assert.equal(partial.status, 200);
    assert.equal(partial.body.data.githubRepos, "https://github.com/hawkn/coded");

    const taken = await S.adminA.request("PUT", `/admin/projects/${D.codedProject.uuid}`, {
      ...base,
      code: "PRJ-0001",
    });
    assert.equal(taken.status, 409);
    assert.equal(taken.body.errors[0].field, "code");
  });

  it("project type: only listed types; admin and BDE can add one; lists are per company", async () => {
    const alpha = await clientUuid(S.adminA, "Alpha Client");

    const options = (await S.adminA.request("GET", "/admin/projects/options")).body.data;
    assert.ok(options.projectTypes.some((type) => type.name === "Website"));

    const unknown = await S.adminA.request("POST", "/admin/projects", {
      name: "Unknown Type",
      clientUuid: alpha,
      projectType: "Spaceship",
    });
    assert.equal(unknown.status, 400);
    assert.equal(unknown.body.errors[0].field, "projectType");

    const added = await S.adminA.request("POST", "/admin/projects/types", { name: "  SaaS   Platform " });
    assert.equal(added.status, 201, JSON.stringify(added.body));
    assert.equal(added.body.data.name, "SaaS Platform");

    const again = await S.adminA.request("POST", "/admin/projects/types", { name: "saas platform" });
    assert.equal(again.status, 200);
    assert.equal(again.body.data.uuid, added.body.data.uuid, "same type, not a duplicate");

    const created = await S.adminA.request("POST", "/admin/projects", {
      name: "SaaS One",
      clientUuid: alpha,
      projectType: "saas platform",
    });
    assert.equal(created.status, 201);
    assert.equal(created.body.data.projectType, "SaaS Platform", "saved with the list's spelling");

    const typesB = (await S.adminB.request("GET", "/admin/projects/options")).body.data.projectTypes;
    assert.ok(!typesB.some((type) => type.name === "SaaS Platform"), "company B doesn't see it");

    // BDE: add a type and create a project with it
    const hash = await bcrypt.hash(PASSWORD, 10);
    await createUser(D.companyA, "bde", "Bde", "P7", "bde.p7@test.com", hash);
    const bde = await helpers.Session.login("bde.p7@test.com", PASSWORD);
    const bdeType = await bde.request("POST", "/admin/projects/types", { name: "CRM" });
    assert.equal(bdeType.status, 201);
    const bdeProject = await bde.request("POST", "/admin/projects", {
      name: "BDE CRM",
      clientUuid: alpha,
      projectType: "CRM",
    });
    assert.equal(bdeProject.status, 201, JSON.stringify(bdeProject.body));

    // Other roles can't add types
    assert.equal((await S.leadA.request("POST", "/admin/projects/types", { name: "X Type" })).status, 403);
  });

  it("saves the coordinator, checks phone/email, and search finds code + coordinator", async () => {
    const alpha = await clientUuid(S.adminA, "Alpha Client");

    const bad = await S.adminA.request("POST", "/admin/projects", {
      name: "Coordinated",
      clientUuid: alpha,
      projectType: "Website",
      coordinatorEmail: "not-an-email",
      coordinatorPhone: "abc",
    });
    assert.equal(bad.status, 400);
    assert.deepEqual(bad.body.errors.map((error) => error.field).sort(), ["coordinatorEmail", "coordinatorPhone"]);

    const ok = await S.adminA.request("POST", "/admin/projects", {
      name: "Coordinated",
      clientUuid: alpha,
      projectType: "Website",
      code: "COORD-1",
      coordinatorName: "Riya Shah",
      coordinatorPhone: "+91 98765 43210",
      coordinatorEmail: "Riya@Client.com",
      deadline: "2027-03-31",
      internalDeadline: "2027-03-15",
    });
    assert.equal(ok.status, 201, JSON.stringify(ok.body));
    assert.equal(ok.body.data.coordinatorName, "Riya Shah");
    assert.equal(ok.body.data.coordinatorPhone, "+91 98765 43210");
    assert.equal(ok.body.data.coordinatorEmail, "riya@client.com");
    assert.equal(ok.body.data.deadline, "2027-03-31");
    assert.equal(ok.body.data.internalDeadline, "2027-03-15");

    const byCode = await S.adminA.request("GET", "/admin/projects?search=coord-1");
    assert.equal(byCode.body.data.projects.length, 1);
    const byCoordinator = await S.adminA.request("GET", "/admin/projects?search=riya");
    assert.equal(byCoordinator.body.data.projects[0].code, "COORD-1");
  });
});

// ---------------------------------------------------------------------------
// P8 — Client & internal statuses, % completion, developer board
// ---------------------------------------------------------------------------

describe("Project statuses + developer board (P8)", () => {
  const alphaUuid = async () =>
    (await S.adminA.request("GET", "/admin/projects/options")).body.data.clients.find(
      (item) => item.name === "Alpha Client",
    ).uuid;
  const leadAUuid = async () =>
    (await S.adminA.request("GET", "/admin/projects/options")).body.data.projectLeads.find(
      (item) => item.fullName === "Lead A",
    ).uuid;

  const findStatus = (block, name) => {
    for (const item of block.items) {
      if (item.name === name) return item;
      const child = item.children.find((sub) => sub.name === name);
      if (child) return child;
    }
    throw new Error(`status ${name} not found`);
  };

  const tick = (project, block, name, isDone, session = S.adminA) =>
    session.request(
      "PATCH",
      `/admin/projects/${project.uuid}/statuses/${findStatus(block, name).uuid}`,
      { isDone },
    );

  const STATUSES = {
    internal: [
      { name: "Design", children: [{ name: "Wireframes" }, { name: "Mockups" }] },
      { name: "Development" },
      { name: "Testing" },
    ],
    client: [{ name: "UAT" }, { name: "Handover" }],
  };

  it("options list the starting client + internal status names", async () => {
    const { statusOptions } = (await S.adminA.request("GET", "/admin/projects/options")).body.data;
    assert.ok(statusOptions.client.includes("UAT"));
    assert.ok(statusOptions.internal.includes("Internal Testing"));
  });

  it("creates a project with both lists; % starts at 0 and manual progress is ignored", async () => {
    const res = await S.adminA.request("POST", "/admin/projects", {
      name: "Status Project",
      clientUuid: await alphaUuid(),
      projectType: "Website",
      projectLeadUuid: await leadAUuid(),
      progress: 40,
      internalDeadline: "2099-01-31",
      statuses: STATUSES,
    });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    const { statuses } = res.body.data;

    assert.equal(statuses.internal.total, 4, "Wireframes, Mockups, Development, Testing");
    assert.equal(statuses.internal.percent, 0);
    assert.equal(statuses.internal.current, "Design · Wireframes");
    assert.equal(statuses.client.total, 2);
    assert.equal(res.body.data.progress, 0, "internal list decides progress");
    assert.equal(res.body.data.clientProgress, 0);
    D.statusProject = res.body.data;
  });

  it("ticking: sub-status, then main status (all its sub-statuses follow), then untick", async () => {
    let block = D.statusProject.statuses.internal;

    let res = await tick(D.statusProject, block, "Wireframes", true);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.data.internal.percent, 25);
    assert.equal(res.body.data.internal.current, "Design · Mockups");

    res = await tick(D.statusProject, res.body.data.internal, "Design", true);
    assert.equal(res.body.data.internal.percent, 50);
    assert.equal(res.body.data.internal.current, "Development");
    assert.ok(findStatus(res.body.data.internal, "Mockups").isDone);

    res = await tick(D.statusProject, res.body.data.internal, "Mockups", false);
    assert.equal(res.body.data.internal.percent, 25);
    assert.equal(findStatus(res.body.data.internal, "Design").isDone, false, "main follows its subs");

    const stored = await one(`SELECT progress, client_progress FROM projects WHERE uuid = :uuid`, {
      uuid: D.statusProject.uuid,
    });
    assert.equal(Number(stored.progress), 25);
    assert.equal(stored.client_progress, 0);

    // Client list is separate: UAT done → client 50%, internal unchanged
    res = await tick(D.statusProject, res.body.data.client, "UAT", true);
    assert.equal(res.body.data.client.percent, 50);
    assert.equal(res.body.data.internal.percent, 25);
    D.statusProject = (await S.adminA.request("GET", `/admin/projects/${D.statusProject.uuid}`)).body.data;
    assert.equal(D.statusProject.progress, 25);
    assert.equal(D.statusProject.clientProgress, 50);
  });

  it("the client portal shows the client-status %, not the internal one", async () => {
    const list = await S.clientA.request("GET", "/client/projects?limit=100");
    assert.equal(list.status, 200);
    const mine = list.body.data.projects.find((project) => project.uuid === D.statusProject.uuid);
    assert.equal(mine.progress, 50);
  });

  it("editing keeps done states by id, renames/reorders, drops removed ones, and leaves unsent lists alone", async () => {
    const internal = D.statusProject.statuses.internal.items;
    const design = internal.find((item) => item.name === "Design");
    const wireframes = design.children.find((child) => child.name === "Wireframes");

    const res = await S.adminA.request("PUT", `/admin/projects/${D.statusProject.uuid}`, {
      name: "Status Project",
      clientUuid: await alphaUuid(),
      projectType: "Website",
      projectLeadUuid: await leadAUuid(),
      internalDeadline: "2099-01-31",
      statuses: {
        // Testing dropped, Development renamed + moved first, Wireframes kept (done), new "QA Review"
        internal: [
          { uuid: internal.find((item) => item.name === "Development").uuid, name: "Build" },
          { uuid: design.uuid, name: "Design", children: [{ uuid: wireframes.uuid, name: "Wireframes" }] },
          { name: "QA Review" },
        ],
      },
    });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const updated = res.body.data.statuses;

    assert.deepEqual(updated.internal.items.map((item) => item.name), ["Build", "Design", "QA Review"]);
    assert.equal(findStatus(updated.internal, "Wireframes").isDone, true, "done state kept");
    assert.equal(findStatus(updated.internal, "Design").isDone, true, "only sub is done → main done");
    assert.equal(updated.internal.total, 3);
    assert.equal(updated.internal.percent, 33);
    assert.equal(updated.internal.current, "Build");
    assert.equal(res.body.data.progress, 33);
    assert.equal(updated.client.percent, 50, "client list not sent → unchanged");

    const options = (await S.adminA.request("GET", "/admin/projects/options")).body.data.statusOptions;
    assert.ok(options.internal.includes("QA Review"), "new main status joins the pick list");
    D.statusProject = res.body.data;
  });

  it("a Completed project shows 100%; a project without internal statuses keeps manual progress", async () => {
    const base = {
      name: "Status Project",
      clientUuid: await alphaUuid(),
      projectType: "Website",
      projectLeadUuid: await leadAUuid(),
      internalDeadline: "2099-01-31",
    };
    let res = await S.adminA.request("PUT", `/admin/projects/${D.statusProject.uuid}`, {
      ...base,
      status: "Completed",
    });
    assert.equal(res.body.data.progress, 100);

    res = await S.adminA.request("PUT", `/admin/projects/${D.statusProject.uuid}`, {
      ...base,
      status: "In Development",
    });
    assert.equal(res.body.data.progress, 33, "back to the calculated %");

    const manual = await S.adminA.request("POST", "/admin/projects", {
      name: "Manual Progress",
      clientUuid: await alphaUuid(),
      projectType: "Website",
      progress: 40,
    });
    assert.equal(manual.body.data.progress, 40);
    assert.equal(manual.body.data.clientProgress, null);
    assert.equal(manual.body.data.statuses.internal.total, 0);
  });

  it("statuses can arrive as a JSON string (multipart form) and are validated", async () => {
    const asString = await S.adminA.request("POST", "/admin/projects", {
      name: "String Statuses",
      clientUuid: await alphaUuid(),
      projectType: "Website",
      statuses: JSON.stringify({ client: [{ name: "Kickoff" }] }),
    });
    assert.equal(asString.status, 201, JSON.stringify(asString.body));
    assert.equal(asString.body.data.statuses.client.total, 1);

    const duplicate = await S.adminA.request("POST", "/admin/projects", {
      name: "Dup Statuses",
      clientUuid: await alphaUuid(),
      projectType: "Website",
      statuses: { internal: [{ name: "Design" }, { name: " design " }] },
    });
    assert.equal(duplicate.status, 400);
    assert.equal(duplicate.body.errors[0].field, "statuses");

    const short = await S.adminA.request("POST", "/admin/projects", {
      name: "Short Statuses",
      clientUuid: await alphaUuid(),
      projectType: "Website",
      statuses: { internal: [{ name: "Dev", children: [{ name: "x" }] }] },
    });
    assert.equal(short.status, 400);
  });

  it("ticking is locked to admin/BDE of the same company and the right project", async () => {
    const block = D.statusProject.statuses.internal;
    const build = findStatus(block, "Build");

    // Another company's admin
    assert.equal(
      (await S.adminB.request("PATCH", `/admin/projects/${D.statusProject.uuid}/statuses/${build.uuid}`, { isDone: true })).status,
      404,
    );
    // Status of this project used with a different project
    assert.equal(
      (await S.adminA.request("PATCH", `/admin/projects/${D.projectA.uuid}/statuses/${build.uuid}`, { isDone: true })).status,
      404,
    );
    // Malformed ids
    assert.equal((await S.adminA.request("PATCH", `/admin/projects/nope/statuses/nope`, { isDone: true })).status, 404);
    // Not admin / BDE
    assert.equal(
      (await S.leadA.request("PATCH", `/admin/projects/${D.statusProject.uuid}/statuses/${build.uuid}`, { isDone: true })).status,
      403,
    );
    // isDone must be a real boolean
    assert.equal(
      (await S.adminA.request("PATCH", `/admin/projects/${D.statusProject.uuid}/statuses/${build.uuid}`, { isDone: "yes" })).status,
      400,
    );
    // Nothing changed
    const fresh = (await S.adminA.request("GET", `/admin/projects/${D.statusProject.uuid}`)).body.data;
    assert.equal(findStatus(fresh.statuses.internal, "Build").isDone, false);
  });

  it("developer board: company projects with code, current step, %, team, deadline — nothing else", async () => {
    const res = await S.teamDev.request("GET", "/developer/projects/board?search=Status%20Project");
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const card = res.body.data.projects.find((project) => project.uuid === D.statusProject.uuid);
    assert.ok(card, "a developer who isn't on the project still sees it");

    assert.equal(card.code, D.statusProject.code);
    assert.equal(card.status, "Build");
    assert.equal(card.progress, 33);
    assert.equal(card.projectLead, "Lead A");
    assert.equal(card.deadline, "2099-01-31");
    assert.equal(card.isOverdue, false);
    assert.deepEqual(Object.keys(card).sort(), [
      "code", "deadline", "isOverdue", "members", "name", "progress", "projectLead", "status", "uuid",
    ]);
    assert.ok(!JSON.stringify(res.body).toLowerCase().includes("internal"), "no 'internal' wording");

    // Team: lead + developers + testers from the operations plan (project A —
    // completed by the delivery tests earlier, so look in "all")
    const board = await S.teamDev.request("GET", `/developer/projects/board?scope=all&search=${D.projectA.code}`);
    const cardA = board.body.data.projects.find((project) => project.uuid === D.projectA.uuid);
    // (earlier team tests may have added more developers)
    assert.deepEqual(cardA.members[0], { name: "Lead A", role: "Project Lead" });
    assert.ok(cardA.members.some((m) => m.name === "Team Dev" && m.role === "Developer"));
    assert.deepEqual(cardA.members.at(-1), { name: "Tester A", role: "Tester" });
    assert.equal(new Set(cardA.members.map((m) => m.name)).size, cardA.members.length, "each person once");
    assert.equal(cardA.status, "Completed", "no statuses → the project status");

    // Other company's projects never appear; pagination is reported
    const all = await S.teamDev.request("GET", "/developer/projects/board?scope=all&limit=50");
    assert.ok(!all.body.data.projects.some((project) => project.uuid === D.projectB.uuid));
    assert.equal(all.body.data.pagination.limit, 50);

    // Only developers
    assert.equal((await S.adminA.request("GET", "/developer/projects/board")).status, 403);
    assert.equal((await S.testerA.request("GET", "/developer/projects/board")).status, 403);
  });

  it("developer board: 'ongoing' hides Completed / Cancelled, 'all' shows them", async () => {
    const done = await S.adminA.request("POST", "/admin/projects", {
      name: "Board Finished",
      clientUuid: await alphaUuid(),
      projectType: "Website",
      status: "Completed",
    });
    assert.equal(done.status, 201);

    const ongoing = await S.teamDev.request("GET", "/developer/projects/board?search=Board%20Finished");
    assert.equal(ongoing.body.data.projects.length, 0);

    const all = await S.teamDev.request("GET", "/developer/projects/board?search=Board%20Finished&scope=all");
    assert.equal(all.body.data.projects.length, 1);
    assert.equal(all.body.data.projects[0].progress, 100);
  });
});

// ---------------------------------------------------------------------------
// P9 — Repositories, documents, credentials vault, lead ticks internal statuses
// ---------------------------------------------------------------------------

describe("Project resources + lead status ticking (P9)", () => {
  const fs = require("fs");
  const path = require("path");
  const DOC_DIR = path.join(__dirname, "..", "uploads", "project-documents");

  const alphaUuid = async () =>
    (await S.adminA.request("GET", "/admin/projects/options")).body.data.clients.find(
      (item) => item.name === "Alpha Client",
    ).uuid;

  // multipart upload with the session's login cookie
  async function upload(session, projectUuid, files, names) {
    const form = new FormData();
    for (const file of files) {
      form.append("files", new Blob([file.content], { type: file.type }), file.name);
    }
    if (names) form.append("names", JSON.stringify(names));
    const res = await fetch(`${helpers.BASE}/admin/projects/${projectUuid}/documents`, {
      method: "POST",
      headers: session.cookie ? { Cookie: session.cookie } : {},
      body: form,
    });
    return { status: res.status, body: await res.json() };
  }

  async function download(session, url) {
    const res = await fetch(`${helpers.BASE}${url}`, {
      headers: session.cookie ? { Cookie: session.cookie } : {},
    });
    return { status: res.status, headers: res.headers, text: await res.text() };
  }

  it("repositories: named GitHub links are saved, replaced, validated, and kept in the old text field", async () => {
    const created = await S.adminA.request("POST", "/admin/projects", {
      name: "Resource Project",
      clientUuid: await alphaUuid(),
      projectType: "Website",
      repositories: [
        { name: "Portal web", url: "https://github.com/hawkn/portal-web" },
        { name: "Portal API", url: "https://github.com/hawkn/portal-api" },
      ],
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.deepEqual(
      created.body.data.repositories.map((repo) => repo.name),
      ["Portal web", "Portal API"],
    );
    assert.equal(
      created.body.data.githubRepos,
      "https://github.com/hawkn/portal-web\nhttps://github.com/hawkn/portal-api",
    );
    D.resourceProject = created.body.data;

    const replaced = await S.adminA.request("PUT", `/admin/projects/${D.resourceProject.uuid}`, {
      name: "Resource Project",
      clientUuid: await alphaUuid(),
      projectType: "Website",
      repositories: JSON.stringify([{ name: "Mono repo", url: "https://github.com/hawkn/mono" }]),
    });
    assert.equal(replaced.status, 200, JSON.stringify(replaced.body));
    assert.deepEqual(replaced.body.data.repositories.map((repo) => repo.url), ["https://github.com/hawkn/mono"]);
    assert.equal(replaced.body.data.githubRepos, "https://github.com/hawkn/mono");

    const bad = await S.adminA.request("PUT", `/admin/projects/${D.resourceProject.uuid}`, {
      name: "Resource Project",
      clientUuid: await alphaUuid(),
      projectType: "Website",
      repositories: [{ name: "Elsewhere", url: "https://gitlab.com/x/y" }],
    });
    assert.equal(bad.status, 400);
    assert.equal(bad.body.errors[0].field, "repositories");

    // The old one-link-per-line text still works (becomes named repositories)
    const legacy = await S.adminA.request("PUT", `/admin/projects/${D.resourceProject.uuid}`, {
      name: "Resource Project",
      clientUuid: await alphaUuid(),
      projectType: "Website",
      githubRepos: "https://github.com/hawkn/legacy-one",
    });
    assert.deepEqual(legacy.body.data.repositories.map((repo) => repo.name), ["legacy-one"]);
  });

  it("documents: upload (with names), list, download as attachment, delete removes the file", async () => {
    const uuid = D.resourceProject.uuid;

    const res = await upload(
      S.bdeA ?? S.adminA,
      uuid,
      [
        { name: "Scope v2.pdf", type: "application/pdf", content: "%PDF-1.4 scope" },
        { name: "notes.txt", type: "text/plain", content: "hello notes" },
      ],
      ["Signed scope", ""],
    );
    assert.equal(res.status, 201, JSON.stringify(res.body));
    const names = res.body.data.map((doc) => doc.name).sort();
    assert.deepEqual(names, ["Signed scope", "notes"], "empty name → file name without extension");

    const list = await S.adminA.request("GET", `/admin/projects/${uuid}/documents`);
    const notes = list.body.data.find((doc) => doc.name === "notes");
    assert.equal(notes.fileName, "notes.txt");
    assert.equal(notes.sizeBytes, 11);
    assert.equal(notes.uploadedBy !== null, true);

    const file = await download(S.adminA, `/admin/projects/${uuid}/documents/${notes.uuid}/download`);
    assert.equal(file.status, 200);
    assert.equal(file.text, "hello notes");
    assert.match(file.headers.get("content-disposition"), /attachment; filename="notes\.txt"/);
    assert.equal(file.headers.get("x-content-type-options"), "nosniff");

    const stored = await one(`SELECT storage_key FROM project_documents WHERE uuid = :uuid`, { uuid: notes.uuid });
    assert.ok(fs.existsSync(path.join(DOC_DIR, stored.storage_key)));
    assert.notEqual(stored.storage_key, "notes.txt", "stored under a random name");

    const removed = await S.adminA.request("DELETE", `/admin/projects/${uuid}/documents/${notes.uuid}`);
    assert.equal(removed.status, 200);
    assert.equal(removed.body.data.length, 1);
    assert.ok(!fs.existsSync(path.join(DOC_DIR, stored.storage_key)), "file deleted from disk");
  });

  it("documents: blocked types, too many files, other company, other roles", async () => {
    const uuid = D.resourceProject.uuid;

    const html = await upload(S.adminA, uuid, [{ name: "page.html", type: "text/html", content: "<script>" }]);
    assert.equal(html.status, 400);
    assert.match(html.body.message, /isn't allowed/);

    const many = await upload(
      S.adminA,
      uuid,
      Array.from({ length: 11 }, (_, i) => ({ name: `f${i}.txt`, type: "text/plain", content: "x" })),
    );
    assert.equal(many.status, 400);
    assert.match(many.body.message, /at most 10 files/);

    const none = await upload(S.adminA, uuid, []);
    assert.equal(none.status, 400);

    const otherCompany = await upload(S.adminB, uuid, [{ name: "a.txt", type: "text/plain", content: "x" }]);
    assert.equal(otherCompany.status, 404);
    assert.equal((await S.adminB.request("GET", `/admin/projects/${uuid}/documents`)).status, 404);

    assert.equal((await S.leadA.request("GET", `/admin/projects/${uuid}/documents`)).status, 403);
    assert.equal((await S.clientA.request("GET", `/admin/projects/${uuid}/documents`)).status, 403);

    // Nothing extra was saved by the failed uploads
    const list = await S.adminA.request("GET", `/admin/projects/${uuid}/documents`);
    assert.equal(list.body.data.length, 1);
  });

  it("credentials: saved encrypted; list never contains secrets; validation", async () => {
    const uuid = D.resourceProject.uuid;

    const empty = await S.adminA.request("POST", `/admin/projects/${uuid}/credentials`, {
      type: "Database",
      label: "Prod DB",
    });
    assert.equal(empty.status, 400);

    const added = await S.adminA.request("POST", `/admin/projects/${uuid}/credentials`, {
      type: "Database",
      label: "Prod DB",
      host: "db.internal:5432",
      username: "hawkn_app",
      password: "S3cret pass!",
      notes: "Read-write user",
    });
    assert.equal(added.status, 201, JSON.stringify(added.body));
    assert.equal(added.body.data.enabled, true);
    const options = (await S.adminA.request("GET", "/admin/projects/options")).body.data;
    assert.equal(options.credentialsEnabled, true);
    const cred = added.body.data.credentials.find((item) => item.label === "Prod DB");
    assert.deepEqual(Object.keys(cred).sort(), ["addedAt", "addedBy", "label", "type", "uuid"]);
    assert.ok(added.body.data.types.includes("Server"));
    assert.ok(!JSON.stringify(added.body).includes("S3cret"), "no secret in the list");

    const row = await one(`SELECT secret_data FROM project_credentials WHERE uuid = :uuid`, { uuid: cred.uuid });
    assert.ok(row.secret_data.startsWith("v1:"));
    for (const plain of ["S3cret", "hawkn_app", "db.internal", "Read-write"]) {
      assert.ok(!row.secret_data.includes(plain), `"${plain}" must not be stored in plain text`);
    }
    D.credential = cred;
  });

  it("credentials: only admin can view, only with the right password; every attempt is logged", async () => {
    const uuid = D.resourceProject.uuid;
    const url = `/admin/projects/${uuid}/credentials/${D.credential.uuid}/reveal`;

    const hash = await bcrypt.hash(PASSWORD, 10);
    await createUser(D.companyA, "bde", "Bde", "Vault", "bde.vault@test.com", hash);
    const bde = await helpers.Session.login("bde.vault@test.com", PASSWORD);

    // BDE can list + add, but never view
    assert.equal((await bde.request("GET", `/admin/projects/${uuid}/credentials`)).status, 200);
    assert.equal((await bde.request("POST", url, { password: PASSWORD })).status, 403);

    const wrong = await S.adminA.request("POST", url, { password: "not-my-password" });
    assert.equal(wrong.status, 403);
    assert.equal(wrong.body.errors[0].field, "password");
    assert.ok(!JSON.stringify(wrong.body).includes("S3cret"));

    // Admin A is the seeded admin (password Admin@123)
    const ok = await S.adminA.request("POST", url, { password: "Admin@123" });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.deepEqual(ok.body.data, {
      uuid: D.credential.uuid,
      type: "Database",
      label: "Prod DB",
      host: "db.internal:5432",
      username: "hawkn_app",
      password: "S3cret pass!",
      notes: "Read-write user",
    });
    assert.equal(ok.headers.get("cache-control"), "no-store");

    // Other company's admin can't even find it
    assert.equal((await S.adminB.request("POST", url, { password: PASSWORD })).status, 404);

    const log = await S.adminA.request("GET", `/admin/projects/${uuid}/credentials/log`);
    assert.equal(log.status, 200);
    const actions = log.body.data.map((entry) => entry.action);
    assert.deepEqual(actions.slice(0, 3), ["viewed", "view_denied", "added"], "newest first");
    assert.equal(log.body.data[0].credential, "Prod DB");
    assert.ok(log.body.data[0].user.length > 0);

    assert.equal((await bde.request("GET", `/admin/projects/${uuid}/credentials/log`)).status, 403);
  });

  it("credentials: delete is admin-only and the log keeps the name", async () => {
    const uuid = D.resourceProject.uuid;
    const url = `/admin/projects/${uuid}/credentials/${D.credential.uuid}`;

    const bde = await helpers.Session.login("bde.vault@test.com", PASSWORD);
    assert.equal((await bde.request("DELETE", url)).status, 403);

    const removed = await S.adminA.request("DELETE", url);
    assert.equal(removed.status, 200);
    assert.equal(removed.body.data.credentials.length, 0);

    const log = await S.adminA.request("GET", `/admin/projects/${uuid}/credentials/log`);
    assert.equal(log.body.data[0].action, "deleted");
    assert.equal(log.body.data[0].credential, "Prod DB");
    assert.equal(log.body.data.length, 4, "added, view_denied, viewed, deleted");

    assert.equal((await S.adminA.request("DELETE", url)).status, 404);
  });

  it("deleting a project removes its uploaded files", async () => {
    const created = await S.adminA.request("POST", "/admin/projects", {
      name: "Throwaway Docs",
      clientUuid: await alphaUuid(),
      projectType: "Website",
    });
    const up = await upload(S.adminA, created.body.data.uuid, [
      { name: "a.txt", type: "text/plain", content: "bye" },
    ]);
    assert.equal(up.status, 201);
    const stored = await one(`SELECT storage_key FROM project_documents WHERE uuid = :uuid`, {
      uuid: up.body.data[0].uuid,
    });
    assert.ok(fs.existsSync(path.join(DOC_DIR, stored.storage_key)));

    assert.equal((await S.adminA.request("DELETE", `/admin/projects/${created.body.data.uuid}`)).status, 200);
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.ok(!fs.existsSync(path.join(DOC_DIR, stored.storage_key)));
  });

  it("add-on: the project lead ticks INTERNAL statuses of their own project only", async () => {
    // D.statusProject (P8 tests) is led by Lead A
    const listed = await S.leadA.request("GET", `/project-lead/statuses/${D.statusProject.uuid}`);
    assert.equal(listed.status, 200, JSON.stringify(listed.body));
    assert.deepEqual(Object.keys(listed.body.data), ["internal"], "client list isn't shown to leads");

    const build = listed.body.data.internal.items.find((item) => item.name === "Build");
    const before = listed.body.data.internal.percent;

    const ticked = await S.leadA.request("PATCH", `/project-lead/statuses/${D.statusProject.uuid}/${build.uuid}`, {
      isDone: true,
    });
    assert.equal(ticked.status, 200, JSON.stringify(ticked.body));
    assert.ok(ticked.body.data.internal.percent > before);

    const stored = await one(`SELECT progress FROM projects WHERE uuid = :uuid`, { uuid: D.statusProject.uuid });
    assert.equal(Number(stored.progress), ticked.body.data.internal.percent, "project progress follows");

    // A client status can't be ticked by the lead
    const full = (await S.adminA.request("GET", `/admin/projects/${D.statusProject.uuid}`)).body.data;
    const handover = full.statuses.client.items.find((item) => item.name === "Handover");
    assert.equal(
      (await S.leadA.request("PATCH", `/project-lead/statuses/${D.statusProject.uuid}/${handover.uuid}`, { isDone: true })).status,
      404,
    );

    // Another developer (not the lead) can't
    assert.equal((await S.teamDev.request("GET", `/project-lead/statuses/${D.statusProject.uuid}`)).status, 403);
    assert.equal(
      (await S.teamDev.request("PATCH", `/project-lead/statuses/${D.statusProject.uuid}/${build.uuid}`, { isDone: false })).status,
      403,
    );
    // Malformed / other company project
    assert.equal((await S.leadA.request("GET", `/project-lead/statuses/not-a-uuid`)).status, 400);
    assert.equal((await S.leadA.request("GET", `/project-lead/statuses/${D.projectB.uuid}`)).status, 404);

    // Put it back
    await S.leadA.request("PATCH", `/project-lead/statuses/${D.statusProject.uuid}/${build.uuid}`, { isDone: false });
  });
});

// ---------------------------------------------------------------------------
// P10 — Best performer of the month + client sees their status steps
// ---------------------------------------------------------------------------

describe("Best performer of the month + client status steps (P10)", () => {
  const bestPerformerService = require("../services/bestPerformerService");

  // "YYYY-MM" for this month (India time) and n months earlier / later
  const monthShift = (n) => {
    const [y, m] = bestPerformerService.currentMonthStart().split("-").map(Number);
    const d = new Date(Date.UTC(y, m - 1 + n, 1));
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
  };
  const THIS_MONTH = monthShift(0);
  const LAST_MONTH = monthShift(-1);
  const NEXT_MONTH = monthShift(1);

  const candidate = async (name) =>
    (await S.adminA.request("GET", "/best-performers/candidates")).body.data.find(
      (person) => person.name === name,
    );

  it("candidates: active staff of the company only (no clients, no other company)", async () => {
    const res = await S.adminA.request("GET", "/best-performers/candidates");
    assert.equal(res.status, 200);
    const names = res.body.data.map((person) => person.name);
    assert.ok(names.includes("Lead A") && names.includes("Team Dev") && names.includes("Tester A"));
    assert.ok(!names.includes("Lead B"), "other company");
    assert.ok(!names.some((name) => name.includes("Alpha")), "no clients");
    assert.equal(res.body.data.find((p) => p.name === "Tester A").role, "Tester");

    assert.equal((await S.leadA.request("GET", "/best-performers/candidates")).status, 403);
  });

  it("admin picks this month's best performer; every staff role sees it; clients can't", async () => {
    const empty = await S.teamDev.request("GET", "/best-performers/latest");
    assert.equal(empty.status, 200);
    assert.equal(empty.body.data, null, "nothing chosen yet");

    const leadA = await candidate("Lead A");
    const set = await S.adminA.request("PUT", "/best-performers", {
      employeeUuid: leadA.uuid,
      month: THIS_MONTH,
      note: "  Shipped the client portal  ",
    });
    assert.equal(set.status, 201, JSON.stringify(set.body));
    assert.equal(set.body.data.employee.name, "Lead A");
    assert.equal(set.body.data.month, THIS_MONTH);
    assert.equal(set.body.data.note, "Shipped the client portal");
    assert.equal(set.body.data.isCurrentMonth, true);
    assert.match(set.body.data.monthLabel, /^[A-Z][a-z]+ \d{4}$/);

    for (const session of [S.teamDev, S.testerA, S.hrA ?? S.adminA, S.leadA]) {
      const latest = await session.request("GET", "/best-performers/latest");
      assert.equal(latest.status, 200);
      assert.equal(latest.body.data.employee.name, "Lead A");
    }

    assert.equal((await S.clientA.request("GET", "/best-performers/latest")).status, 403);
    assert.equal((await S.clientA.request("GET", "/best-performers")).status, 403);
    assert.equal(
      (await S.teamDev.request("PUT", "/best-performers", { employeeUuid: leadA.uuid, month: THIS_MONTH })).status,
      403,
    );

    // The winner was notified, with a link to their own page
    const note = await one(
      `SELECT n.title, n.link FROM notifications n JOIN users u ON u.id = n.recipient_user_id
       WHERE u.email = 'lead.a@test.com' AND n.type = 'BEST_PERFORMER'`,
    );
    assert.equal(note.title, "Best performer of the month");
    assert.equal(note.link, "/developer/best-performers");
  });

  it("one per month: choosing again replaces it; earlier months can be filled in", async () => {
    const teamDev = await candidate("Team Dev");
    const replaced = await S.adminA.request("PUT", "/best-performers", {
      employeeUuid: teamDev.uuid,
      month: THIS_MONTH,
    });
    assert.equal(replaced.status, 200, "replaced, not added");
    assert.equal(replaced.body.data.employee.name, "Team Dev");
    assert.equal(replaced.body.data.note, null);

    const tester = await candidate("Tester A");
    const past = await S.adminA.request("PUT", "/best-performers", {
      employeeUuid: tester.uuid,
      month: LAST_MONTH,
    });
    assert.equal(past.status, 201);
    assert.equal(past.body.data.isCurrentMonth, false);

    const list = await S.testerA.request("GET", "/best-performers");
    assert.deepEqual(
      list.body.data.map((award) => [award.month, award.employee.name]),
      [
        [THIS_MONTH, "Team Dev"],
        [LAST_MONTH, "Tester A"],
      ],
      "newest month first, one row per month",
    );

    const latest = await S.leadA.request("GET", "/best-performers/latest");
    assert.equal(latest.body.data.employee.name, "Team Dev");
  });

  it("validation: no future months, bad months, non-staff, other company, long notes", async () => {
    const teamDev = await candidate("Team Dev");

    const future = await S.adminA.request("PUT", "/best-performers", { employeeUuid: teamDev.uuid, month: NEXT_MONTH });
    assert.equal(future.status, 400);
    assert.equal(future.body.errors[0].field, "month");

    const badMonth = await S.adminA.request("PUT", "/best-performers", { employeeUuid: teamDev.uuid, month: "2026-13" });
    assert.equal(badMonth.status, 400);

    const longNote = await S.adminA.request("PUT", "/best-performers", {
      employeeUuid: teamDev.uuid,
      month: THIS_MONTH,
      note: "x".repeat(301),
    });
    assert.equal(longNote.status, 400);

    // Company B's employee can't be chosen by company A
    const leadB = (await S.adminB.request("GET", "/best-performers/candidates")).body.data.find((p) => p.name === "Lead B");
    const otherCompany = await S.adminA.request("PUT", "/best-performers", { employeeUuid: leadB.uuid, month: THIS_MONTH });
    assert.equal(otherCompany.status, 400);
    assert.equal(otherCompany.body.errors[0].field, "employeeUuid");

    // Company B sees none of company A's awards
    assert.deepEqual((await S.adminB.request("GET", "/best-performers")).body.data, []);
  });

  it("removing an award: admin only, own company; latest falls back to the earlier month", async () => {
    const list = (await S.adminA.request("GET", "/best-performers")).body.data;
    const current = list.find((award) => award.month === THIS_MONTH);

    assert.equal((await S.adminB.request("DELETE", `/best-performers/${current.uuid}`)).status, 404);
    assert.equal((await S.leadA.request("DELETE", `/best-performers/${current.uuid}`)).status, 403);
    assert.equal((await S.adminA.request("DELETE", "/best-performers/not-a-uuid")).status, 404);

    assert.equal((await S.adminA.request("DELETE", `/best-performers/${current.uuid}`)).status, 200);

    const latest = await S.teamDev.request("GET", "/best-performers/latest");
    assert.equal(latest.body.data.month, LAST_MONTH);
    assert.equal(latest.body.data.employee.name, "Tester A");
  });

  it("add-on: a client sees the client status steps of THEIR project only — never internal ones", async () => {
    // D.statusProject (P8 tests) belongs to Alpha Client and has both lists
    const res = await S.clientA.request("GET", `/client/projects/${D.statusProject.uuid}/statuses`);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.deepEqual(Object.keys(res.body.data), ["client"]);
    assert.deepEqual(res.body.data.client.items.map((item) => item.name), ["UAT", "Handover"]);
    assert.ok(!JSON.stringify(res.body).includes("Build"), "no internal status names");

    assert.equal((await S.clientA.request("GET", `/client/projects/${D.projectB.uuid}/statuses`)).status, 404);
    assert.equal((await S.clientA.request("GET", `/client/projects/nope/statuses`)).status, 400);
    assert.equal((await S.adminA.request("GET", `/client/projects/${D.statusProject.uuid}/statuses`)).status, 403);
  });
});

// ---------------------------------------------------------------------------
// Employee profile details: state, bank details, documents, CEO, birthdays
// ---------------------------------------------------------------------------

describe("Employee details, documents, CEO role and birthdays", () => {
  const fs = require("fs");
  const path = require("path");
  const DOCUMENT_DIR = path.join(__dirname, "..", "uploads", "employee-documents");
  const PDF = Buffer.from("%PDF-1.4\n%test\n");
  const PNG = Buffer.from(
    "89504E470D0A1A0A0000000D49484452000000010000000108060000001F15C4890000000D4944415478DA63F8CFC0F01F0005000201E2D8E2A90000000049454E44AE426082",
    "hex",
  );
  const ALL_FILES = {
    panCard: ["pan.pdf", "application/pdf", PDF],
    aadhaarCard: ["aadhaar.pdf", "application/pdf", PDF],
    bankPassbook: ["passbook.png", "image/png", PNG],
    passportPhoto: ["photo.png", "image/png", PNG],
  };
  const TODAY_IST = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
  // Files in uploads/employee-documents
  const filesOnDisk = () => (fs.existsSync(DOCUMENT_DIR) ? fs.readdirSync(DOCUMENT_DIR).length : 0);

  // Multipart request with fields + files, like the Add / Edit forms send
  const sendForm = async (session, method, url, fields, files = {}) => {
    const form = new FormData();
    for (const [key, value] of Object.entries(fields)) form.append(key, String(value));
    for (const [key, [name, type, bytes]] of Object.entries(files)) {
      form.append(key, new Blob([bytes], { type }), name);
    }
    const res = await fetch(`${helpers.BASE}${url}`, {
      method,
      headers: { Cookie: session.cookie },
      body: form,
    });
    return { status: res.status, body: await res.json() };
  };

  const roleUuid = async (name) =>
    (await one(`SELECT uuid FROM roles WHERE name = :name`, { name })).uuid;

  const employeeFields = async (email, role = "developer") => ({
    firstName: "Asha",
    lastName: "Kulkarni",
    email,
    password: PASSWORD,
    confirmPassword: PASSWORD,
    roleUuid: await roleUuid(role),
    salary: 45000,
    phone1: "9876543210",
    phone1CountryCode: "+91",
    city: "Pune",
    state: "Maharashtra",
    country: "India",
    joiningDate: "2026-01-05",
    dateOfBirth: "1998-08-12",
    linkedinUrl: "https://linkedin.com/in/asha",
    githubUrl: "https://github.com/asha",
    aadhaarLast4: "123412341234",
    bankAccountHolderName: "Asha Kulkarni",
    bankAccountNumber: "123456789012",
    bankName: "HDFC Bank",
    bankIfscCode: "hdfc0001234",
    bankAccountType: "Savings",
  });

  before(async () => {
    S.hr = S.hr || S.hrA || (await helpers.Session.login("hr@gmail.com", "Hr@12345"));
  });

  it("migration 054: CEO role, new employee columns, documents table, company email length", async () => {
    assert.ok(await one(`SELECT id FROM roles WHERE name = 'ceo'`));
    const columns = (await q(
      `SELECT column_name, character_maximum_length AS len FROM information_schema.columns WHERE table_name = 'employees'`,
    )).reduce((all, row) => ({ ...all, [row.column_name]: row.len }), {});
    for (const column of ["state", "bank_account_holder_name", "bank_account_number", "bank_name", "bank_ifsc_code", "bank_branch", "bank_account_type"]) {
      assert.ok(column in columns, `${column} exists`);
    }
    assert.equal(Number(columns.company_email), 255);
    assert.ok(await one(`SELECT to_regclass('employee_documents') AS t`).then((row) => row.t));
  });

  it("HR adds an employee with state, bank details and all 4 documents", async () => {
    const before = filesOnDisk();
    const res = await sendForm(S.hr, "POST", "/employees", await employeeFields("asha.k@test.com"), ALL_FILES);
    assert.equal(res.status, 201, JSON.stringify(res.body));

    const data = res.body.data;
    assert.equal(data.state, "Maharashtra");
    assert.equal(data.bankIfscCode, "HDFC0001234", "IFSC stored in capitals");
    assert.equal(data.bankAccountType, "Savings");
    assert.equal(data.documents.panCard.fileName, "pan.pdf");
    assert.equal(data.documents.passportPhoto.fileName, "photo.png");
    assert.equal(filesOnDisk(), before + 4);
    D.asha = data;
  });

  it("adding needs every document, valid bank details and a photo image — nothing is left on disk", async () => {
    const before = filesOnDisk();

    const missing = await sendForm(S.hr, "POST", "/employees", await employeeFields("no.docs@test.com"), {
      panCard: ALL_FILES.panCard,
      passportPhoto: ALL_FILES.passportPhoto,
    });
    assert.equal(missing.status, 400);
    assert.match(missing.body.message, /Aadhaar card, Bank passbook/);

    const badIfsc = await sendForm(
      S.hr, "POST", "/employees",
      { ...(await employeeFields("bad.ifsc@test.com")), bankIfscCode: "1234" },
      ALL_FILES,
    );
    assert.equal(badIfsc.status, 400);
    assert.ok(badIfsc.body.errors.some((error) => error.field === "bankIfscCode"));

    const noState = await employeeFields("no.state@test.com");
    delete noState.state;
    assert.equal((await sendForm(S.hr, "POST", "/employees", noState, ALL_FILES)).status, 400);

    const pdfPhoto = await sendForm(S.hr, "POST", "/employees", await employeeFields("pdf.photo@test.com"), {
      ...ALL_FILES,
      passportPhoto: ["photo.pdf", "application/pdf", PDF],
    });
    assert.equal(pdfPhoto.status, 400);
    assert.match(pdfPhoto.body.message, /Passport size photo/);

    await new Promise((resolve) => setTimeout(resolve, 200)); // file removal is async
    assert.equal(filesOnDisk(), before, "failed requests remove their uploads");
    assert.equal(await one(`SELECT id FROM users WHERE email IN ('no.docs@test.com','bad.ifsc@test.com','no.state@test.com','pdf.photo@test.com')`), undefined);
  });

  it("documents open for HR and admin of the same company only", async () => {
    const url = `${helpers.BASE}/employees/documents/${D.asha.documents.panCard.uuid}`;
    const asHr = await fetch(url, { headers: { Cookie: S.hr.cookie } });
    assert.equal(asHr.status, 200);
    assert.equal(asHr.headers.get("content-type"), "application/pdf");
    assert.equal(asHr.headers.get("x-content-type-options"), "nosniff");

    assert.equal((await fetch(url, { headers: { Cookie: S.adminA.cookie } })).status, 200);
    assert.equal((await fetch(url, { headers: { Cookie: S.adminB.cookie } })).status, 404);
    assert.equal((await fetch(url, { headers: { Cookie: S.leadA.cookie } })).status, 403);
    assert.equal((await fetch(`${helpers.BASE}/employees/documents/not-a-uuid`, { headers: { Cookie: S.hr.cookie } })).status, 404);
  });

  it("editing: a new file replaces the old one; bank details stay optional", async () => {
    const oldKey = (await one(
      `SELECT storage_key FROM employee_documents WHERE uuid = :uuid`,
      { uuid: D.asha.documents.panCard.uuid },
    )).storage_key;

    const res = await sendForm(S.hr, "PUT", `/employees/${D.asha.id}`, { bankBranch: "Baner" }, {
      panCard: ["pan-new.pdf", "application/pdf", PDF],
    });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.data.documents.panCard.fileName, "pan-new.pdf");
    assert.equal(res.body.data.bankBranch, "Baner");
    assert.equal(res.body.data.bankName, "HDFC Bank", "untouched fields stay");
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.ok(!fs.existsSync(path.join(DOCUMENT_DIR, oldKey)), "old PAN file removed");

    // an older employee without bank details can still be edited (JSON, no files)
    const teamDev = await S.hr.request("PUT", `/employees/${D.teamDevId}`, { city: "Mumbai" });
    assert.equal(teamDev.status, 200, JSON.stringify(teamDev.body));
  });

  it("admin People Management: same fields + documents; account status and salary save", async () => {
    const fields = { ...(await employeeFields("ceo@test.com", "ceo")), firstName: "Vikram", lastName: "Shah", isActive: "true" };
    const res = await sendForm(S.adminA, "POST", "/employees/create", fields, ALL_FILES);
    assert.equal(res.status, 201, JSON.stringify(res.body));
    assert.ok(res.body.data.userUuid);

    const row = await one(
      `SELECT e.state, e.bank_ifsc_code, e.joining_date::text AS joining_date, s.salary
         FROM employees e JOIN users u ON u.id = e.user_id
         LEFT JOIN employee_salaries s ON s.employee_id = e.id
        WHERE u.email = 'ceo@test.com'`,
    );
    assert.equal(row.state, "Maharashtra");
    assert.equal(row.bank_ifsc_code, "HDFC0001234");
    assert.equal(row.joining_date, "2026-01-05");
    assert.equal(Number(row.salary), 45000);

    const people = (await S.adminA.request("GET", "/employees/getPeople?search=Vikram")).body.data;
    assert.equal(people[0].role, "ceo");
    assert.equal(people[0].bankName, "HDFC Bank");
    assert.equal(people[0].documents.aadhaarCard.fileName, "aadhaar.pdf");
  });

  it("only one CEO per company", async () => {
    const second = await sendForm(S.adminA, "POST", "/employees/create", await employeeFields("ceo2@test.com", "ceo"), ALL_FILES);
    assert.equal(second.status, 400);
    assert.match(second.body.message, /CEO account already exists/);

    const viaHr = await sendForm(S.hr, "PUT", `/employees/${D.asha.id}`, { roleUuid: await roleUuid("ceo") });
    assert.equal(viaHr.status, 400);
  });

  it("the CEO opens every Admin and HR area, nothing else", async () => {
    S.ceo = await helpers.Session.login("ceo@test.com", PASSWORD);
    assert.equal((await S.ceo.request("GET", "/admin/overview")).status, 200);
    assert.equal((await S.ceo.request("GET", "/employees")).status, 200);
    assert.equal((await S.ceo.request("GET", "/payroll/salaries")).status, 200);
    assert.equal((await S.ceo.request("GET", "/developer/projects")).status, 403);
    assert.equal((await S.ceo.request("GET", "/client/projects")).status, 403);
    assert.equal((await S.hr.request("GET", "/admin/overview")).status, 403, "HR still can't open admin pages");
  });

  it("today's birthdays: own company, active staff only, 'isYou' for the viewer, no clients", async () => {
    await run(
      `UPDATE employees SET date_of_birth = :dob WHERE id = :id`,
      { dob: `1996-${TODAY_IST.slice(5)}`, id: D.teamDevId },
    );

    const asLead = await S.leadA.request("GET", "/birthdays/today");
    assert.equal(asLead.status, 200);
    assert.equal(asLead.body.data.date, TODAY_IST);
    const teamDev = asLead.body.data.people.find((person) => person.name === "Team Dev");
    assert.ok(teamDev, JSON.stringify(asLead.body.data));
    assert.equal(teamDev.isYou, false);

    const asSelf = await S.teamDev.request("GET", "/birthdays/today");
    assert.equal(asSelf.body.data.people.find((person) => person.name === "Team Dev").isYou, true);

    const otherCompany = await S.adminB.request("GET", "/birthdays/today");
    assert.ok(!otherCompany.body.data.people.some((person) => person.name === "Team Dev"));

    assert.equal((await S.ceo.request("GET", "/birthdays/today")).status, 200);
    assert.equal((await S.clientA.request("GET", "/birthdays/today")).status, 403);

    await run(`UPDATE employees SET employment_status = 'Exited' WHERE id = :id`, { id: D.teamDevId });
    const afterExit = await S.leadA.request("GET", "/birthdays/today");
    assert.ok(!afterExit.body.data.people.some((person) => person.name === "Team Dev"), "exited staff are left out");
    await run(`UPDATE employees SET employment_status = 'Active', date_of_birth = NULL WHERE id = :id`, { id: D.teamDevId });
  });
});
