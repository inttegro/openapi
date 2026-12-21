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
const child = "app_2LBJqPrTzbXW9E7lFZgMhFtfoytCxewNwXqoUAXe";

if (!existsSync(simile)) {
  throw new Error(`Simile binary not found at ${simile}; set SIMILE_BIN to override it`);
}

for (const operationId of [
  "createDashboardSession",
  "lookupDashboardSession",
  "pageDashboardSessions",
  "revokeDashboardSession",
  "createDashboardSessionLaunch",
]) {
  assertDashboardAccessSynthesis(operationId, run(operationId));
}

const profileRequest = {
  principal: { external_id: "contract-user-17", display_name: "Ama Mensah", email_address: "ama@example.test" },
  access: { profile: "finance_viewer" },
  experience: {
    surfaces: { overview: true, requirements: true },
    entry_point: "overview",
  },
  lifetime: { expires_in: 14_400, inactivity_timeout: 900 },
};
const profile = assertDashboardAccessSynthesis("createDashboardSession", run(
  "createDashboardSession",
  profileRequest,
  { "Inttegro-App-ID": child, "Idempotency-Key": "dashboard-profile-contract-1" },
));
assert.equal(profile.dashboard_session.principal.external_id, profileRequest.principal.external_id);
assert.equal(profile.dashboard_session.subject_app_id, child);
assert.equal(profile.dashboard_session.access.profile, "finance_viewer");
assert.equal(profile.dashboard_session.inactivity_timeout, 900);

const operatorRequest = {
  principal: { external_id: "operator-user-19", display_name: "Kwame Mensah" },
  access: { profile: "full_child_app_operator" },
  experience: {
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
const operator = assertDashboardAccessSynthesis("createDashboardSession", run(
  "createDashboardSession",
  operatorRequest,
  { "Inttegro-App-ID": child, "Idempotency-Key": "dashboard-operator-contract-1" },
));
assert.equal(operator.dashboard_session.access.profile, "full_child_app_operator");

const controlRequest = {
  principal: { external_id: "operator-user-20", display_name: "Esi Mensah" },
  access: { profile: "full_child_app_operator" },
  experience: {
    surfaces: {
      requirements: {
        features: {
          status: { controls: { "requirements.view": "enabled" } },
        },
      },
    },
    entry_point: "requirements",
  },
};
const controlled = assertDashboardAccessSynthesis("createDashboardSession", run(
  "createDashboardSession",
  controlRequest,
  { "Inttegro-App-ID": child, "Idempotency-Key": "dashboard-controls-contract-1" },
));
assert.equal(controlled.dashboard_session.resolved_experience.surfaces.requirements
  .features.status.controls["requirements.view"], "enabled");

for (const [name, invalid] of [
  ["disabled mandatory surface", structuredClone(controlRequest)],
  ["read control marked read_only", structuredClone(controlRequest)],
  ["private operation key", structuredClone(controlRequest)],
]) {
  if (name === "disabled mandatory surface") invalid.experience.surfaces.requirements = false;
  if (name === "read control marked read_only") {
    invalid.experience.surfaces.requirements.features.status.controls["requirements.view"] = "read_only";
  }
  if (name === "private operation key") {
    invalid.experience.surfaces.requirements.features.status.controls["upper.requirements.lookup"] = "enabled";
  }
  assertRunRejected("createDashboardSession", invalid, {
    "Inttegro-App-ID": child,
    "Idempotency-Key": `dashboard-controls-invalid-${name.replaceAll(" ", "-")}`,
  });
}

const inlineRequest = {
  principal: { external_id: "support-user-11" },
  access: { capabilities: ["balances:read", "platform:view_requirements"] },
  experience: {
    surfaces: {
      overview: { features: { balances: true } },
      requirements: true,
    },
    entry_point: "overview",
  },
};
const inline = assertDashboardAccessSynthesis("createDashboardSession", run(
  "createDashboardSession",
  inlineRequest,
  { "Inttegro-App-ID": child, "Idempotency-Key": "dashboard-inline-contract-1" },
));
assert.equal(inline.dashboard_session.principal.external_id, inlineRequest.principal.external_id);
assert.equal(inline.dashboard_session.subject_app_id, child);

const sessionID = "das_contractsession01";
for (const operationId of ["lookupDashboardSession", "revokeDashboardSession"]) {
  const headers = { "Inttegro-App-ID": child };
  if (operationId === "revokeDashboardSession") headers["Idempotency-Key"] = "dashboard-revoke-contract-1";
  const response = assertDashboardAccessSynthesis(operationId, run(operationId, { id: sessionID }, headers));
  assert.equal(response.dashboard_session.id, sessionID);
  assert.equal(response.dashboard_session.subject_app_id, child);
}
const page = assertDashboardAccessSynthesis("pageDashboardSessions", run(
  "pageDashboardSessions",
  { size: 20 },
  { "Inttegro-App-ID": "app_childexample1" },
  "mixed_states",
));
assert.equal(page.page.size, 20);
assert.equal(page.page.count, 1);
assert.equal(page.page.dashboard_sessions[0].subject_app_id, "app_childexample1");

console.log("Dashboard Access Simile synthesis verified: unversioned controls, five operations, request bindings, and invalid control states");

function run(operationId, body, headers, outcome) {
  const args = ["run", specificationPath, "--operation-id", operationId, ...moduleArguments];
  if (outcome !== undefined) args.push("--outcome", outcome);
  if (body !== undefined || headers !== undefined) args.push("--request", JSON.stringify({ body, headers }));
  args.push("--output", "json");
  const result = spawnSync(simile, args, {
    cwd: openapiDir,
    encoding: "utf8",
    env: { ...process.env, SIMILE_COLOR: "never" },
  });
  if (result.status !== 0) {
    throw new Error(`Expected simile ${args.join(" ")} to succeed\nstdout:\n${result.stdout}\nstderr:\n${result.stderr}`);
  }
  return result.stdout;
}

function assertRunRejected(operationId, body, headers) {
  const args = [
    "run", specificationPath, "--operation-id", operationId,
    ...moduleArguments,
    "--request", JSON.stringify({ body, headers }),
    "--output", "json",
  ];
  const result = spawnSync(simile, args, {
    cwd: openapiDir,
    encoding: "utf8",
    env: { ...process.env, SIMILE_COLOR: "never" },
  });
  assert.notEqual(result.status, 0, `Expected simile to reject ${operationId} request ${JSON.stringify(body)}`);
}
