import assert from "node:assert/strict";

const financeViewerCapabilities = [
  "balances:read",
  "orders:read",
  "payouts:read",
  "platform:view_requirements",
  "transactions:read",
];
const fullOperatorCapabilities = [
  "balances:read",
  "orders:read",
  "payouts:read",
  "platform:view_requirements",
  "transactions:read",
];
const allSurfaces = [
  "overview", "transactions", "orders", "payouts", "reports", "financial_accounts", "refunds",
  "customers", "buy_links", "products", "prices", "communications", "payment_methods",
  "requirements",
];
const operatorOnlySurfaces = [
  "financial_accounts", "refunds", "customers", "buy_links", "products", "prices", "communications",
  "payment_methods",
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
    const surfaces = session.resolved_experience?.surfaces;
    assert.deepEqual(Object.keys(surfaces ?? {}).sort(), [...allSurfaces].sort(),
      `${operationId} did not synthesize the complete resolved surface manifest`);
    assert.notEqual(surfaces?.requirements, false,
      `${operationId} omitted mandatory requirements access`);
    assert.equal(surfaces?.requirements?.features?.status, true,
      `${operationId} omitted mandatory requirements status`);
    assert.equal(surfaces?.reports, false,
      `${operationId} exposed unauditable Gauss reports in Dashboard Access v1`);
    const entryPoint = session.resolved_experience?.entry_point;
    assert.ok(entryPoint in surfaces && surfaces[entryPoint] !== false,
      `${operationId} synthesized a disabled entry point`);
    if (session.access?.profile === "full_child_app_operator") {
      assert.deepEqual([...session.access.requested_capabilities].sort(), fullOperatorCapabilities,
        `${operationId} lost the operator requested read catalog`);
      assert.deepEqual([...effective].sort(), fullOperatorCapabilities,
        `${operationId} lost the operator effective read catalog`);
    } else {
      assert.ok(effective.every((capability) => financeViewerCapabilities.includes(capability)),
        `${operationId} synthesized an unknown read capability`);
      for (const surface of operatorOnlySurfaces) {
        assert.equal(surfaces?.[surface], false,
          `${operationId} exposed operator-only ${surface} to a read grant`);
      }
      if (surfaces?.orders !== false) {
        assert.equal(surfaces.orders.features.management, false,
          `${operationId} exposed order management to a read grant`);
      }
      if (surfaces?.payouts !== false) {
        assert.equal(surfaces.payouts.features.manual_payouts, false,
          `${operationId} exposed manual payouts to a read grant`);
      }
    }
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
