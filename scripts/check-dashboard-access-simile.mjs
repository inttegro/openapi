import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { assertDashboardAccessSynthesis } from "./dashboard-access-simile-assertions.mjs";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const openapiDir = resolve(scriptDir, "..");
const specificationPath = resolve(openapiDir, "commerce.yml");
const simile = process.env.SIMILE_BIN ?? resolve(openapiDir, "../simile/target/debug/simile");
const moduleArguments = ["principals.hcl", "behaviors.hcl", "errors.hcl", "state.hcl", "faults.hcl"]
  .flatMap((file) => ["--module", resolve(openapiDir, "simile", file)]);

if (!existsSync(simile)) {
  throw new Error(`Simile binary not found at ${simile}; set SIMILE_BIN to override it`);
}

const synthesizedOperations = [
  "createDashboardSession",
  "lookupDashboardSession",
  "pageDashboardSessions",
  "revokeDashboardSession",
  "createDashboardSessionLaunch",
];
for (const operationId of synthesizedOperations) {
  assertDashboardAccessSynthesis(operationId, run(operationId));
}

const profileRequest = {
  principal: {
    external_id: "contract-user-17",
    display_name: "Ama Mensah",
    email_address: "ama@example.test",
  },
  access: { profile: "finance_viewer" },
  experience: {
    catalog_version: "v1",
    surfaces: { overview: true, requirements: true },
    entry_point: "overview",
  },
  lifetime: { expires_in: 14_400, inactivity_timeout: 900 },
};
const profile = assertDashboardAccessSynthesis(
  "createDashboardSession",
  run("createDashboardSession", profileRequest, {
    "Inttegro-App-ID": "app_2LBJqPrTzbXW9E7lFZgMhFtfoytCxewNwXqoUAXe",
    "Idempotency-Key": "dashboard-profile-contract-1",
  }),
);
assert.equal(profile.dashboard_session.principal.external_id, profileRequest.principal.external_id);
assert.equal(profile.dashboard_session.subject_app_id, "app_2LBJqPrTzbXW9E7lFZgMhFtfoytCxewNwXqoUAXe");
assert.equal(profile.dashboard_session.access.profile, "finance_viewer");
assert.equal(profile.dashboard_session.inactivity_timeout, 900);

const operatorRequest = {
  principal: { external_id: "operator-user-19", display_name: "Kwame Mensah" },
  access: { profile: "full_child_app_operator" },
  experience: {
    catalog_version: "v1",
    surfaces: {
      overview: true,
      transactions: true,
      orders: true,
      payouts: true,
      financial_accounts: true,
      refunds: true,
      customers: true,
      buy_links: true,
      products: true,
      prices: true,
      communications: true,
      payment_methods: true,
      requirements: true,
    },
    entry_point: "overview",
  },
};
const operator = assertDashboardAccessSynthesis(
  "createDashboardSession",
  run("createDashboardSession", operatorRequest, {
    "Inttegro-App-ID": "app_2LBJqPrTzbXW9E7lFZgMhFtfoytCxewNwXqoUAXe",
    "Idempotency-Key": "dashboard-operator-contract-1",
  }),
);
assert.equal(operator.dashboard_session.principal.external_id, operatorRequest.principal.external_id);
assert.equal(operator.dashboard_session.access.profile, "full_child_app_operator");
assert.equal(operator.dashboard_session.resolved_experience.surfaces.reports, false);

const actionAwareRequest = {
  principal: { external_id: "operator-user-20", display_name: "Esi Mensah" },
  access: { profile: "full_child_app_operator" },
  experience: {
    catalog_version: "v2",
    action_catalog_version: "v1",
    surfaces: { requirements: true },
    entry_point: "requirements",
  },
};
const actionAware = assertDashboardAccessSynthesis(
  "createDashboardSession",
  // Why: the current constraint vocabulary cannot express the reverse
  // membership disjunction for a write action resolved as enabled or
  // read_only. Exercise the exact provider witness and reject any divergence
  // between its resolved states and effective authority below.
  run("createDashboardSession", actionAwareRequest, {
    "Inttegro-App-ID": "app_2LBJqPrTzbXW9E7lFZgMhFtfoytCxewNwXqoUAXe",
    "Idempotency-Key": "dashboard-action-aware-contract-1",
  }, "action_aware_ready"),
);
assert.equal(actionAware.dashboard_session.experience_catalog_version, "v2");
assert.equal(actionAware.dashboard_session.access.action_catalog_version, "v1");
assert.ok(actionAware.dashboard_session.access.requested_action_ids.includes("requirements.view"));
assert.ok(actionAware.dashboard_session.access.effective_action_ids.includes("requirements.view"));
assert.equal(
  actionAware.dashboard_session.resolved_experience.surfaces.requirements.features.status.actions["requirements.view"],
  "enabled",
);

for (const [name, invalid] of [
  ["missing action catalog version", structuredClone(actionAwareRequest)],
  ["disabled mandatory surface", structuredClone(actionAwareRequest)],
  ["read action marked read_only", structuredClone(actionAwareRequest)],
]) {
  if (name === "missing action catalog version") delete invalid.experience.action_catalog_version;
  if (name === "disabled mandatory surface") invalid.experience.surfaces.requirements = false;
  if (name === "read action marked read_only") {
    invalid.experience.surfaces.requirements = {
      features: { status: { actions: { "requirements.view": "read_only" } } },
    };
  }
  assertRunRejected("createDashboardSession", invalid, {
    "Inttegro-App-ID": "app_2LBJqPrTzbXW9E7lFZgMhFtfoytCxewNwXqoUAXe",
    "Idempotency-Key": `dashboard-action-aware-invalid-${name.replaceAll(" ", "-")}`,
  });
}

const inlineRequest = {
  principal: { external_id: "support-user-11" },
  access: { capabilities: ["balances:read", "platform:view_requirements"] },
  experience: {
    catalog_version: "v1",
    surfaces: {
      overview: { features: { balances: true, requirements: true } },
      requirements: true,
    },
    entry_point: "overview",
  },
};
const inline = assertDashboardAccessSynthesis(
  "createDashboardSession",
  run("createDashboardSession", inlineRequest, {
    "Inttegro-App-ID": "app_KxsCMhuEAfpR53n7Kyf53LDHdQCNXkBFyKqC97tV",
    "Idempotency-Key": "dashboard-inline-contract-1",
  }),
);
assert.equal(inline.dashboard_session.principal.external_id, inlineRequest.principal.external_id);
assert.equal(inline.dashboard_session.subject_app_id, "app_KxsCMhuEAfpR53n7Kyf53LDHdQCNXkBFyKqC97tV");
assert.equal(inline.dashboard_session.experience_catalog_version, "v1");
assert.equal(inline.dashboard_session.inactivity_timeout, 900);

const sessionID = "das_contractsession01";
for (const operationId of ["lookupDashboardSession", "revokeDashboardSession"]) {
  const headers = { "Inttegro-App-ID": "app_KxsCMhuEAfpR53n7Kyf53LDHdQCNXkBFyKqC97tV" };
  if (operationId === "revokeDashboardSession") headers["Idempotency-Key"] = "dashboard-revoke-contract-1";
  const response = assertDashboardAccessSynthesis(operationId, run(operationId, { id: sessionID }, headers));
  assert.equal(response.dashboard_session.id, sessionID, `${operationId} lost the requested session id`);
  assert.equal(response.dashboard_session.subject_app_id, headers["Inttegro-App-ID"], `${operationId} lost the application context`);
}
const pageSubjectAppID = "app_childexample1";
const pageSessionID = "das_01jz8w9h6mbx7vf4d3t2q1p0nr";
const page = assertDashboardAccessSynthesis(
  "pageDashboardSessions",
  run("pageDashboardSessions", { size: 20 }, { "Inttegro-App-ID": pageSubjectAppID }, "mixed_states"),
);
assert.equal(page.page.size, 20, "dashboard page lost the requested page size");
assert.equal(page.page.count, 1, "provider-authored dashboard page outcome was not selected");
assert.equal(page.page.dashboard_sessions.length, 1, "provider-authored dashboard page must contain exactly one session");
assert.equal(page.page.dashboard_sessions[0].id, pageSessionID, "provider-authored dashboard page changed session identity");
for (const session of page.page.dashboard_sessions) {
  assert.equal(
    session.subject_app_id,
    pageSubjectAppID,
    "provider-authored dashboard page example crossed the selected child boundary",
  );
}

console.log("Dashboard Access Simile synthesis verified: 5 operations, 6 supplied-request relations, 3 rejected action-aware requests, 1 fixed-subject page outcome");

function run(operationId, body, headers, outcome) {
  const args = [
    "run",
    specificationPath,
    "--operation-id",
    operationId,
    ...moduleArguments,
  ];
  if (outcome !== undefined) args.push("--outcome", outcome);
  if (body !== undefined || headers !== undefined) args.push("--request", JSON.stringify({ body, headers }));
  args.push("--output", "json");
  const result = spawnSync(simile, args, {
    cwd: openapiDir,
    encoding: "utf8",
    env: { ...process.env, SIMILE_COLOR: "never" },
  });
  if (result.status !== 0) {
    throw new Error(
      `Expected simile ${args.join(" ")} to succeed\nstdout:\n${result.stdout}\nstderr:\n${result.stderr}`,
    );
  }
  return result.stdout;
}

function assertRunRejected(operationId, body, headers) {
  const args = [
    "run",
    specificationPath,
    "--operation-id",
    operationId,
    ...moduleArguments,
    "--request",
    JSON.stringify({ body, headers }),
    "--output",
    "json",
  ];
  const result = spawnSync(simile, args, {
    cwd: openapiDir,
    encoding: "utf8",
    env: { ...process.env, SIMILE_COLOR: "never" },
  });
  assert.notEqual(result.status, 0, `Expected invalid Dashboard Access request to be rejected: ${JSON.stringify(body)}`);
}
