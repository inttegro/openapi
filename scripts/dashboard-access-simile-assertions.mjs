import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const catalog = JSON.parse(readFileSync(
  resolve(scriptDir, "../src/catalogs/dashboard-access-controls.json"),
  "utf8",
));
const surfaceIDs = catalog.surfaces.map((surface) => surface.id);
const controlsByFeature = new Map();
for (const control of catalog.controls) {
  const key = `${control.surface}.${control.feature}`;
  const controls = controlsByFeature.get(key) ?? [];
  controls.push(control);
  controlsByFeature.set(key, controls);
}
const publicCapabilities = new Set([
  "balances:read",
  "orders:read",
  "payouts:read",
  "platform:view_requirements",
  "transactions:read",
]);
const fullOperatorCapabilities = [...publicCapabilities].sort();
const forbiddenPublicFields = new Set([
  "action_catalog_version",
  "catalog_digest",
  "catalog_version",
  "effective_action_ids",
  "experience_catalog_version",
  "operation_grants",
  "owner_catalogs",
  "profile_version",
  "requested_action_ids",
]);

export function assertDashboardAccessSynthesis(operationId, output) {
  if (!operationId.startsWith("createDashboardSession") &&
      !["lookupDashboardSession", "pageDashboardSessions", "revokeDashboardSession"].includes(operationId)) {
    return;
  }
  const body = typeof output === "string" ? JSON.parse(output) : output;
  assertNoPrivateFields(body);
  if (operationId === "createDashboardSessionLaunch") {
    assertLaunch(body.launch);
    return body;
  }

  const sessions = operationId === "pageDashboardSessions"
    ? body.page?.dashboard_sessions
    : [body.dashboard_session];
  assert.ok(Array.isArray(sessions), `${operationId} did not synthesize dashboard sessions`);
  if (operationId === "pageDashboardSessions") {
    assert.equal(body.page.count, sessions.length, "dashboard page count did not reconcile");
    assert.ok(body.page.count <= body.page.size, "dashboard page exceeded its requested size");
    if (body.page.count === 0) assert.equal(body.page.has_more, false);
  }

  for (const session of sessions) assertSession(operationId, session);
  if (operationId === "createDashboardSession") {
    assertLaunch(body.launch);
    assert.ok(Date.parse(body.launch.expires_at) <= Date.parse(body.dashboard_session.expires_at),
      "dashboard launch outlived its session");
    assert.ok(Date.parse(body.launch.expires_at) >= Date.parse(body.dashboard_session.created_at),
      "dashboard launch expired before its session was created");
  }
  return body;
}

function assertSession(operationId, session) {
  assert.ok(session, `${operationId} synthesized an empty dashboard session`);
  const accessKeys = Object.keys(session.access ?? {}).sort();
  assert.ok(accessKeys.every((key) =>
    ["effective_capabilities", "profile", "requested_capabilities"].includes(key)),
  `${operationId} exposed non-public access evidence`);
  const requested = session.access?.requested_capabilities;
  const effective = session.access?.effective_capabilities;
  assert.ok(Array.isArray(requested) && requested.length > 0,
    `${operationId} omitted requested capabilities`);
  assert.ok(Array.isArray(effective) && effective.length > 0,
    `${operationId} omitted effective capabilities`);
  assert.ok(effective.every((capability) => requested.includes(capability)),
    `${operationId} widened effective capabilities`);
  assert.ok(requested.every((capability) => publicCapabilities.has(capability)),
    `${operationId} exposed an unknown requested capability`);
  assert.ok(effective.every((capability) => publicCapabilities.has(capability)),
    `${operationId} exposed an unknown effective capability`);
  if (session.access.profile === "full_child_app_operator") {
    assert.deepEqual([...requested].sort(), fullOperatorCapabilities);
    assert.deepEqual([...effective].sort(), fullOperatorCapabilities);
  }

  const experience = session.resolved_experience;
  assert.deepEqual(Object.keys(experience?.surfaces ?? {}).sort(), [...surfaceIDs].sort(),
    `${operationId} did not synthesize the complete resolved surface manifest`);
  const terminal = ["ended", "expired", "revoked"].includes(session.status);
  for (const surface of catalog.surfaces) {
    const resolved = experience.surfaces[surface.id];
    if (resolved === false) continue;
    assert.deepEqual(Object.keys(resolved.features).sort(),
      surface.features.map((feature) => feature.id).sort(),
      `${operationId} omitted resolved features for ${surface.id}`);
    for (const feature of surface.features) {
      const state = resolved.features[feature.id];
      if (state === false) continue;
      const controls = controlsByFeature.get(`${surface.id}.${feature.id}`) ?? [];
      assert.deepEqual(Object.keys(state.controls).sort(), controls.map((control) => control.id).sort(),
        `${operationId} omitted resolved controls for ${surface.id}.${feature.id}`);
      for (const control of controls) {
        assert.ok(control.supported_states.includes(state.controls[control.id]),
          `${operationId} synthesized an invalid state for ${control.id}`);
      }
    }
  }
  if (!terminal) {
    assert.notEqual(experience.surfaces.requirements, false,
      `${operationId} omitted mandatory requirements access`);
    assert.notEqual(experience.surfaces[experience.entry_point], false,
      `${operationId} synthesized a disabled entry point`);
  }
  assert.ok(surfaceIDs.includes(experience.entry_point),
    `${operationId} synthesized an unknown entry point`);
}

function assertLaunch(launch) {
  assert.equal(launch?.single_use, true, "dashboard launch synthesis lost single-use semantics");
  assert.ok(launch?.url, "dashboard launch synthesis omitted launch authority");
}

function assertNoPrivateFields(value) {
  if (Array.isArray(value)) {
    for (const item of value) assertNoPrivateFields(item);
    return;
  }
  if (value === null || typeof value !== "object") return;
  for (const [key, nested] of Object.entries(value)) {
    assert.ok(!forbiddenPublicFields.has(key), `public payload exposed ${key}`);
    assertNoPrivateFields(nested);
  }
}
