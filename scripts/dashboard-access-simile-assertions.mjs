import assert from "node:assert/strict";

const deployedCapabilities = ["balances:read", "platform:view_requirements"];
const financeViewerCapabilities = [
  "balances:read",
  "orders:read",
  "payouts:read",
  "platform:view_requirements",
  "reports:read",
  "transactions:read",
];

export function assertDashboardAccessSynthesis(operationId, output) {
  if (!operationId.startsWith("createDashboardSession") &&
      !["lookupDashboardSession", "pageDashboardSessions", "revokeDashboardSession"].includes(operationId)) {
    return;
  }
  const body = typeof output === "string" ? JSON.parse(output) : output;
  if (operationId === "createDashboardSessionLaunch") {
    assert.equal(body.launch?.single_use, true, "dashboard launch synthesis lost single-use semantics");
    assert.ok(body.launch?.url, "dashboard launch synthesis omitted launch authority");
    return body;
  }
  const sessions = operationId === "pageDashboardSessions"
    ? body.page?.dashboard_sessions
    : [body.dashboard_session];
  assert.ok(Array.isArray(sessions), `${operationId} did not synthesize dashboard sessions`);
  if (operationId === "pageDashboardSessions") {
    assert.equal(body.page.count, sessions.length, "dashboard page count did not reconcile");
    assert.ok(body.page.count <= body.page.size, "dashboard page exceeded its requested size");
    if (body.page.count === 0) {
      assert.equal(body.page.has_more, false, "empty dashboard page claimed another page exists");
    }
  }
  for (const session of sessions) {
    assert.ok(session, `${operationId} synthesized an empty dashboard session`);
    const effective = session.access?.effective_capabilities;
    assert.ok(Array.isArray(effective), `${operationId} omitted effective capabilities`);
    assert.ok(effective.includes("platform:view_requirements"),
      `${operationId} omitted mandatory requirements access`);
    assert.ok(effective.every((capability) => deployedCapabilities.includes(capability)),
      `${operationId} synthesized an undeployed effective capability`);
    const surfaces = session.resolved_experience?.surfaces;
    assert.equal(surfaces?.overview === false || surfaces?.overview?.features?.recent_activity === false, true,
      `${operationId} synthesized undeployed recent activity`);
    for (const surface of ["transactions", "orders", "payouts", "reports"]) {
      assert.equal(surfaces?.[surface], false,
        `${operationId} synthesized undeployed ${surface} access`);
    }
    assert.equal(surfaces?.requirements?.features?.status, true,
      `${operationId} omitted mandatory requirements status`);
    assert.ok(["overview", "requirements"].includes(session.resolved_experience?.entry_point),
      `${operationId} synthesized an unavailable entry point`);
    if (session.access?.profile === "finance_viewer") {
      assert.deepEqual([...session.access.requested_capabilities].sort(), financeViewerCapabilities,
        `${operationId} lost the finance-viewer requested catalog`);
    }
  }
  if (operationId === "createDashboardSession") {
    assert.equal(body.launch?.single_use, true, "dashboard create synthesis lost single-use launch semantics");
    assert.ok(body.launch?.url, "dashboard create synthesis omitted launch authority");
    assert.ok(Date.parse(body.launch.expires_at) <= Date.parse(body.dashboard_session.expires_at),
      "dashboard launch outlived its session");
    assert.ok(Date.parse(body.launch.expires_at) >= Date.parse(body.dashboard_session.created_at),
      "dashboard launch expired before its session was created");
  }
  return body;
}
