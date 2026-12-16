import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import YAML from "yaml";
import { relationExceptions } from "./request-response-relation-exceptions.mjs";
import { requiredApplicationContextPaths } from "./application-context-contract.mjs";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const resource = YAML.parse(readFileSync(resolve(scriptDir, "../src/resources/dashboard-access.yml"), "utf8"));
const platform = YAML.parse(readFileSync(resolve(scriptDir, "../src/resources/platform.yml"), "utf8"));
const common = YAML.parse(readFileSync(resolve(scriptDir, "../src/resources/common.yml"), "utf8"));
const schemas = resource.components.schemas;
const platformSchemas = platform.components.schemas;

assert.deepEqual(Object.keys(resource.paths), [
  "/dashboard_sessions/create",
  "/dashboard_sessions/lookup",
  "/dashboard_sessions/page",
  "/dashboard_sessions/revoke",
  "/dashboard_sessions/create_launch",
]);

for (const [path, item] of Object.entries(resource.paths)) {
  assert.ok(requiredApplicationContextPaths.has(path),
    `${path} must receive the required child application context overlay`);
  assert.ok(!(item.post.parameters ?? []).some((parameter) =>
    parameter.$ref === "#/components/parameters/DashboardAccessApplicationContextAppID"),
  `${path} must not duplicate the path-level application context overlay`);
}

for (const path of ["/dashboard_sessions/create", "/dashboard_sessions/create_launch"]) {
  const headers = resource.paths[path].post.responses["200"].headers;
  assert.deepEqual(headers["Cache-Control"].schema.enum, ["no-store"],
    `${path} must prevent storage of launch capability material`);
  assert.equal(headers["Cache-Control"].example, "no-store");
}
for (const path of ["/dashboard_sessions/lookup", "/dashboard_sessions/page", "/dashboard_sessions/revoke"]) {
  assert.equal(resource.paths[path].post.responses["200"].headers["Cache-Control"], undefined,
    `${path} must not claim runtime no-store behavior`);
}

const relationInventory = new Map(
  Object.values(resource.paths).map((item) => {
    const operation = item.post;
    return [
      operation.operationId,
      operation.responses["200"].content["application/json"]["x-simile-from-request"] ?? null,
    ];
  }),
);
assert.deepEqual(relationInventory.get("createDashboardSession"), {
  bindings: [
    { from: "/principal/external_id", to: "/dashboard_session/principal/external_id" },
    { from: { header: "Inttegro-App-ID" }, to: "/dashboard_session/subject_app_id" },
    { from: "/experience/catalog_version", to: "/dashboard_session/experience_catalog_version" },
    { from: "/access/profile", to: "/dashboard_session/access/profile" },
    { from: "/lifetime/inactivity_timeout", to: "/dashboard_session/inactivity_timeout", default: 900 },
  ],
});
assert.deepEqual(relationInventory.get("lookupDashboardSession"), {
  bindings: [
    { from: "/id", to: "/dashboard_session/id" },
    { from: { header: "Inttegro-App-ID" }, to: "/dashboard_session/subject_app_id" },
  ],
});
assert.deepEqual(relationInventory.get("pageDashboardSessions"), {
  bindings: [{ from: "/size", to: "/page/size", default: 20 }],
});
assert.deepEqual(relationInventory.get("revokeDashboardSession"), {
  bindings: [
    { from: "/id", to: "/dashboard_session/id" },
    { from: { header: "Inttegro-App-ID" }, to: "/dashboard_session/subject_app_id" },
  ],
});
assert.equal(relationInventory.get("createDashboardSessionLaunch"), null,
  "launch response must not pretend to echo its requested session id");
assert.equal(
  relationExceptions.get("createDashboardSessionLaunch"),
  "the response contains only fresh server-generated, single-use launch capability material and intentionally does not echo the requested dashboard session identifier",
);

assert.deepEqual(
  schemas.CreateDashboardSessionRequest.anyOf.map((entry) => entry.$ref),
  [
    "#/components/schemas/CreateDashboardSessionWithProfileRequest",
    "#/components/schemas/CreateDashboardSessionWithCapabilitiesRequest",
  ],
);
assert.deepEqual(
  schemas.CreateDashboardSessionWithProfileRequest.anyOf.map((entry) => entry.$ref),
  [
    "#/components/schemas/CreateDashboardSessionWithFinanceViewerRequest",
    "#/components/schemas/CreateDashboardSessionWithFullOperatorRequest",
  ],
);
assert.deepEqual(schemas.DashboardFinanceViewerProfileAccessSelection.properties.profile.enum, ["finance_viewer"]);
assert.deepEqual(schemas.DashboardFullOperatorProfileAccessSelection.properties.profile.enum, ["full_child_app_operator"]);
assert.deepEqual(platformSchemas.DashboardAccessOperatorProfile.enum, ["full_child_app_operator"]);
for (const name of ["ChildrenPolicyDashboardAccessCapabilities", "OperatingPolicyDashboardAccessCapabilities"]) {
  const operatorProfiles = platformSchemas[name].properties.operator_profiles;
  assert.equal(operatorProfiles.maxItems, 1, `${name} must allow at most one operator profile`);
  assert.equal(operatorProfiles.uniqueItems, true, `${name} must reject duplicate operator profiles`);
  assert.equal(operatorProfiles.items.$ref, "#/components/schemas/DashboardAccessOperatorProfile");
}
assert.deepEqual(
  schemas.DashboardPayoutsFeatures.oneOf.map((entry) => entry.$ref),
  [
    "#/components/schemas/DashboardPayoutsFeaturesWithoutReconciliation",
    "#/components/schemas/DashboardPayoutsFeaturesWithDefaultReconciliation",
    "#/components/schemas/DashboardPayoutsFeaturesWithConfiguredReconciliation",
  ],
);
assert.deepEqual(schemas.DashboardPayoutsFeaturesWithoutReconciliation.properties.manual_payouts.enum, [false]);
assert.deepEqual(schemas.DashboardAccessCapability.enum, [
  "balances:read",
  "orders:read",
  "payouts:read",
  "platform:view_requirements",
  "transactions:read",
]);
assert.deepEqual(schemas.DashboardAccessEffectiveCapability.enum, [
  "balances:read",
  "orders:read",
  "payouts:read",
  "platform:view_requirements",
  "transactions:read",
]);
assert.equal(schemas.DashboardAccessEffectiveCapabilities.type, "array");
assert.equal(schemas.DashboardAccessEffectiveCapabilities.minItems, 1);
assert.equal(schemas.DashboardAccessEffectiveCapabilities.maxItems, 5);
assert.deepEqual(schemas.DashboardFullOperatorReadCapability.enum, [
  "balances:read",
  "orders:read",
  "payouts:read",
  "platform:view_requirements",
  "transactions:read",
]);
assert.equal(schemas.DashboardFullOperatorReadCapabilities.minItems, 5);
assert.equal(schemas.DashboardFullOperatorReadCapabilities.maxItems, 5);
assert.ok(schemas.DashboardReadSessionAccess["x-simile-constraints"].some((constraint) =>
  constraint.implies?.when?.path === "/effective_capabilities" &&
  constraint.implies.when.state === "present" &&
  constraint.implies.then.all.some((predicate) =>
    predicate.path === "/effective_capabilities" &&
    predicate.contains === "platform:view_requirements")),
"every successful grant must retain mandatory requirements access");
assert.equal(schemas.ResolvedDashboardOverviewFeatures.properties.recent_activity.type, "boolean");
assert.deepEqual(
  schemas.ResolvedDashboardExperienceSurfaces.required,
  ["overview", "transactions", "orders", "payouts", "reports", "financial_accounts", "refunds", "customers", "buy_links", "products", "prices", "communications", "payment_methods", "requirements"],
);
assert.deepEqual(schemas.DashboardExperienceSurfaces.properties.reports.enum, [false],
  "the full operator manifest must exclude reports until Gauss accepts dashboard-v2 evidence");
assert.deepEqual(schemas.InlineDashboardExperienceSurfaces.properties.reports.enum, [false],
  "inline grants must exclude reports until Gauss accepts dashboard-v2 evidence");
assert.deepEqual(schemas.ResolvedDashboardExperienceSurfaces.properties.reports.enum, [false],
  "every resolved v1 manifest must preserve the reports exclusion");
assert.ok(schemas.ResolvedDashboardExperienceSurfaces.properties.orders.oneOf,
  "ordinary Merx operator surfaces must be representable in resolved manifests");
assert.deepEqual(schemas.ResolvedDashboardExperience.properties.entry_point.enum, [
  "overview", "transactions", "orders", "payouts", "financial_accounts", "refunds",
  "customers", "buy_links", "products", "prices", "communications", "payment_methods",
  "requirements",
]);
assert.ok(!schemas.InlineDashboardExperience.properties.entry_point.enum.includes("reports"),
  "inline grants must reject the unavailable reports entry point");
assert.deepEqual(schemas.CreateDashboardSessionResponse["x-simile-constraints"], [{
  ordered: {
    paths: [
      "/dashboard_session/created_at",
      "/launch/expires_at",
      "/dashboard_session/expires_at",
    ],
  },
}], "launch authority must expire within the owning session lifetime");

assert.deepEqual(Object.keys(schemas.PageDashboardSessionsRequest.properties), [
  "size",
  "starting_after",
]);
assert.equal(
  schemas.PageDashboardSessionsRequest.properties.starting_after.allOf[0].$ref,
  "#/components/schemas/DashboardSessionID",
  "the continuation anchor must be a public dashboard-session id",
);
assert.deepEqual(schemas.DashboardSessionPage.required, [
  "size",
  "count",
  "has_more",
  "dashboard_sessions",
]);
assert.deepEqual(Object.keys(schemas.DashboardSessionPage.properties), [
  "size",
  "count",
  "has_more",
  "dashboard_sessions",
]);
assert.ok(
  !JSON.stringify(schemas.PageDashboardSessionsRequest).includes("statuses") &&
    !JSON.stringify(schemas.DashboardSessionPage).includes("total") &&
    !JSON.stringify(schemas.DashboardSessionPage).includes("number"),
  "v1 paging must remain bounded keyset pagination without status filtering or exact totals",
);
const pageConstraints = schemas.DashboardSessionPage["x-simile-constraints"];
assert.ok(pageConstraints.some((constraint) =>
  constraint.aggregate?.target === "/count" &&
  constraint.aggregate?.operation === "count" &&
  constraint.aggregate?.source === "/dashboard_sessions/*"),
"page count must equal the returned collection size");
assert.ok(pageConstraints.some((constraint) =>
  constraint.bounded?.path === "/count" &&
  constraint.bounded?.maximum?.path === "/size"),
"page count must not exceed the requested page size");
assert.ok(pageConstraints.some((constraint) =>
  constraint.implies?.when?.path === "/count" &&
  constraint.implies.when.equals === 0 &&
  constraint.implies.then.all.some((predicate) =>
    predicate.path === "/has_more" && predicate.equals === false)),
"an empty keyset page cannot claim that another page exists");
const pageDescription = resource.paths["/dashboard_sessions/page"].post.description;
for (const requiredText of ["created_at", "id", "newest to oldest", "eventually consistent", "starting_after"]) {
  assert.ok(pageDescription.includes(requiredText), `page contract must document ${requiredText}`);
}

const inlineConstraints = schemas.CreateDashboardSessionWithCapabilitiesRequest["x-simile-constraints"];
for (const [surface, capability] of Object.entries({
  transactions: "transactions:read",
  orders: "orders:read",
  payouts: "payouts:read",
  requirements: "platform:view_requirements",
})) {
  assert.ok(inlineConstraints.some((constraint) =>
    constraint.implies?.when?.path === `/experience/surfaces/${surface}` &&
    constraint.implies.when.equals === true &&
    constraint.implies.then.all.some((predicate) =>
      predicate.path === "/access/capabilities" && predicate.contains === capability)),
  `${surface}:true must construct its base capability`);
}
assert.ok(!inlineConstraints.some((constraint) =>
  constraint.implies?.when?.path === "/experience/surfaces/overview" &&
  constraint.implies.when.equals === true),
"overview:true must remain the authorized default intersection");

const transitions = schemas.DashboardSession["x-simile-constraints"]
  .find((constraint) => constraint.lifecycle).lifecycle.transitions;
assert.deepEqual(
  transitions.find((transition) => transition.to === "ended").from,
  "active",
);
assert.ok(
  schemas.DashboardSession["x-simile-constraints"].some((constraint) =>
    constraint.implies?.when?.path === "/status" &&
    constraint.implies.when.equals === "active" &&
    constraint.implies.then.all.some((predicate) =>
      predicate.path === "/last_active_at" && predicate.state === "non-null")),
  "active sessions must require last_active_at",
);
assert.ok(
  schemas.DashboardSession["x-simile-constraints"].some((constraint) =>
    constraint.implies?.when?.path === "/activated_at" &&
    constraint.implies.when.state === "non-null" &&
    constraint.implies.then.all.some((predicate) =>
      predicate.path === "/last_active_at" && predicate.state === "non-null")),
  "every activated session, including terminal sessions, must retain last_active_at",
);

const source = JSON.stringify(resource);
assert.ok(!source.includes("return_destination_id"), "v1 must not publish an unimplemented return registry");
assert.ok(!source.includes("dashboard_access_session_terminal"), "terminal launch failures use not_launchable");
assert.ok(!source.includes("dashboard_access_return_destination_not_allowed"));

for (const name of [
  "DashboardAccessAuthorizationErrorEnvelope",
  "DashboardAccessSessionNotFoundErrorEnvelope",
  "DashboardAccessIdempotencyInProgressErrorEnvelope",
  "DashboardAccessIdempotencyConflictErrorEnvelope",
]) {
  const error = schemas[name].allOf[1].properties.error;
  assert.equal(error.type, "object", `${name}.error must remain an object`);
  assert.equal(error.additionalProperties, true,
    `${name}.error overlay must leave shared Error fields visible to allOf`);
  assert.deepEqual(Object.keys(error.properties), ["cause", "code", "fix_code", "type", "url"],
    `${name}.error overlay must narrow only the operation-specific protocol tuple`);
}

const sharedErrorSchema = common.components.schemas.Error;
assert.equal(sharedErrorSchema.additionalProperties, false,
  "shared Error must reject undeclared fields for every operation overlay");
assert.deepEqual(Object.keys(sharedErrorSchema.properties).slice(0, 4),
  ["message", "fix_code", "detail", "parameters"],
  "shared Error must retain the standard optional diagnostic fields");

const authorizationErrorSchema = schemas.DashboardAccessAuthorizationErrorEnvelope
  .allOf[1].properties.error;
const fullAuthorizationError = {
  message: "dashboard access is not authorized",
  detail: "the parent cannot delegate the requested capability to this child",
  parameters: ["access.capabilities[0]"],
  cause: "authorization_failed",
  code: "dashboard_access_capability_not_delegable",
  fix_code: "use_authorized_credentials",
  type: "authorization_error",
  url: "https://studio.inttegro.com/errors",
};
assert.deepEqual(closedObjectViolations(sharedErrorSchema, fullAuthorizationError), [],
  "shared Error must accept the full public Dashboard Access error shape");
assert.ok(closedObjectViolations(sharedErrorSchema, {
  ...fullAuthorizationError,
  internal_debug: "must not escape",
}).length > 0, "closed dashboard errors must reject unknown fields");
for (const [name, candidate] of Object.entries(fullAuthorizationError)) {
  const property = authorizationErrorSchema.properties[name];
  if (!property?.enum) continue;
  assert.ok(property.enum.includes(candidate),
    `Dashboard Access authorization overlay must accept ${name}=${candidate}`);
}

const inline = resource.paths["/dashboard_sessions/create"].post.requestBody.content["application/json"]
  .examples.inline_read_only.value;
assert.equal(inlineViolations(inline).length, 0, "published inline request example must be coherent");

const profile = resource.paths["/dashboard_sessions/create"].post.requestBody.content["application/json"]
  .examples.finance_viewer.value;
assert.equal(profile.access.profile, "finance_viewer");
assert.deepEqual(profile.experience.surfaces.overview, {
  features: {
    balances: true,
    recent_activity: false,
    requirements: true,
  },
}, "published profile example must request only currently implemented overview features");
assert.equal("transactions" in profile.experience.surfaces, false,
  "published profile example must not request the unavailable transactions surface");
assert.equal("payouts" in profile.experience.surfaces, false,
  "published profile example must not request the unavailable payouts surface");
const operatorRequest = resource.paths["/dashboard_sessions/create"].post.requestBody.content["application/json"]
  .examples.full_child_app_operator.value;
assert.equal(operatorRequest.access.profile, "full_child_app_operator");
for (const surface of [
  "overview", "transactions", "orders", "payouts", "financial_accounts", "refunds", "customers",
  "buy_links", "products", "prices", "communications", "payment_methods", "requirements",
]) {
  assert.equal(operatorRequest.experience.surfaces[surface], true,
    `full operator example must request ${surface}`);
}
assert.equal("reports" in operatorRequest.experience.surfaces, false,
  "full operator example must not claim unauditable Gauss reports access");
const createdProfile = resource.components.examples.CreatedDashboardSession.value.dashboard_session;
assert.deepEqual(createdProfile.access.requested_capabilities, [
  "balances:read",
  "orders:read",
  "payouts:read",
  "platform:view_requirements",
  "transactions:read",
], "full operator must disclose its canonical non-Gauss read grant");
assert.deepEqual(createdProfile.access.effective_capabilities, [
  "balances:read",
  "orders:read",
  "payouts:read",
  "platform:view_requirements",
  "transactions:read",
], "full operator effective reads must equal its canonical non-Gauss read grant");
assert.equal(createdProfile.access.profile, "full_child_app_operator");
assert.equal(createdProfile.resolved_experience.surfaces.reports, false,
  "full operator response must retain the explicit reports exclusion");
assert.equal(createdProfile.resolved_experience.surfaces.orders.features.management, true,
  "full operator response must expose ordinary Merx order management");

const balancesOnly = mutate(inline, (value) => {
  value.access.capabilities = ["balances:read", "platform:view_requirements"];
  value.experience.surfaces = {
    overview: { features: { balances: true } },
    requirements: { features: { status: true } },
  };
  value.experience.entry_point = "overview";
});
assert.deepEqual(inlineViolations(balancesOnly), [],
  "balances-only overview must not require unrelated overview capabilities");

const balancesOnlyShorthand = mutate(balancesOnly, (value) => {
  value.experience.surfaces.overview = true;
  value.experience.surfaces.requirements = true;
});
assert.deepEqual(inlineViolations(balancesOnlyShorthand), [],
  "inline true shorthand must remain valid with a narrowed capability set");
assert.deepEqual(resolveAuthorizedDefaults(balancesOnlyShorthand), {
  catalog_version: "v1",
  surfaces: {
    overview: { features: { balances: true, recent_activity: false, requirements: true } },
    transactions: false,
    orders: false,
    payouts: false,
    reports: false,
    financial_accounts: false,
    refunds: false,
    customers: false,
    buy_links: false,
    products: false,
    prices: false,
    communications: false,
    payment_methods: false,
    requirements: { features: { status: true } },
  },
  entry_point: "overview",
}, "true shorthand must resolve to the authorized catalog-default intersection");

const trueSurfaceCapabilities = {
  transactions: "transactions:read",
  orders: "orders:read",
  payouts: "payouts:read",
};
for (const [surface, capability] of Object.entries(trueSurfaceCapabilities)) {
  const sound = mutate(balancesOnly, (value) => {
    value.access.capabilities.push(capability);
    value.experience.surfaces[surface] = true;
    value.experience.entry_point = surface;
  });
  assert.deepEqual(inlineViolations(sound), [],
    `${surface}:true must be sound with its base read capability`);

  const missingCapability = mutate(sound, (value) => {
    value.access.capabilities = value.access.capabilities.filter((entry) => entry !== capability);
  });
  assert.ok(inlineViolations(missingCapability).length > 0,
    `${surface}:true without ${capability} must remain unsound`);
}
const requirementsTrueWithoutCapability = mutate(balancesOnlyShorthand, (value) => {
  value.access.capabilities = value.access.capabilities.filter((entry) => entry !== "platform:view_requirements");
});
assert.ok(inlineViolations(requirementsTrueWithoutCapability).length > 0,
  "requirements:true without platform:view_requirements must remain unsound");

const invalidFixtures = [
  ["missing per-feature capability", mutate(balancesOnly, (value) => {
    value.experience.surfaces.overview.features.recent_activity = true;
  })],
  ["details without history", mutate(inline, (value) => value.experience.surfaces.transactions = { features: { history: false, details: true } })],
  ["reconciliation without history", mutate(inline, (value) => {
    value.access.capabilities.push("payouts:read");
    value.experience.surfaces.payouts = { features: { reconciliation: true } };
  })],
  ["all-false feature object", mutate(balancesOnly, (value) => {
    value.experience.surfaces.overview = { features: { balances: false, recent_activity: false, requirements: false } };
  })],
  ["manual payout write", mutate(inline, (value) => {
    value.access.capabilities.push("payouts:read");
    value.experience.surfaces.payouts = { features: { manual_payouts: true } };
  })],
  ["reports surface", mutate(inline, (value) => {
    value.experience.surfaces.reports = true;
  })],
  ["disabled entry point", mutate(inline, (value) => {
    value.experience.surfaces.overview = false;
  })],
];
for (const [name, fixture] of invalidFixtures) {
  assert.ok(inlineViolations(fixture).length > 0, `${name} fixture must remain unsound`);
}

for (const name of ["RevokedDashboardSession"]) {
  const value = resource.components.examples[name].value;
  const session = value.dashboard_session;
  const overview = session.resolved_experience.surfaces.overview;
  if (overview !== false && overview.features.recent_activity) {
    assert.ok(session.access.effective_capabilities.includes("transactions:read"),
      `${name} enables recent_activity without transactions:read`);
  }
  assert.equal("launch" in value, false, `${name} must not expose launch material`);
}
const dashboardPageExample = resource.paths["/dashboard_sessions/page"].post.responses["200"]
  .content["application/json"].examples.mixed_states.value;
const dashboardPage = dashboardPageExample.page;
const dashboardPageSession = dashboardPage.dashboard_sessions[0];
const dashboardPageOverview = dashboardPageSession.resolved_experience.surfaces.overview;
if (dashboardPageOverview !== false && dashboardPageOverview.features.recent_activity) {
  assert.ok(dashboardPageSession.access.effective_capabilities.includes("transactions:read"),
    "page example enables recent_activity without transactions:read");
}
assert.equal("launch" in dashboardPageExample, false,
  "page example must not expose launch material");
assert.equal(dashboardPage.count, dashboardPage.dashboard_sessions.length,
  "page example count must reconcile with the returned sessions");
assert.ok(dashboardPage.count <= dashboardPage.size,
  "page example count must fit within its requested size");
assert.equal("number" in dashboardPage, false,
  "keyset pages must not expose a page number");
assert.equal("total" in dashboardPage, false,
  "bounded keyset pages must not pretend to expose an exact collection total");

const activeSession = resource.components.examples.ActiveDashboardSession.value.dashboard_session;
assert.deepEqual(sessionActivityViolations(activeSession), [],
  "active session example must include its last activity");
const terminalAfterActivation = mutate(activeSession, (session) => {
  session.status = "revoked";
  session.revoked_at = "2026-12-12T10:20:00Z";
});
assert.deepEqual(sessionActivityViolations(terminalAfterActivation), [],
  "terminal sessions retain last_active_at after activation");
assert.equal(terminalAfterActivation.last_active_at, activeSession.last_active_at,
  "terminal transition must not erase the last activity timestamp");
const activatedWithoutActivity = mutate(terminalAfterActivation, (session) => {
  delete session.last_active_at;
});
assert.ok(sessionActivityViolations(activatedWithoutActivity).length > 0,
  "an activated terminal session without last_active_at must remain unsound");

console.log("Dashboard Access source contract and soundness fixtures verified");

function inlineViolations(value) {
  const violations = [];
  const capabilities = new Set(value.access?.capabilities ?? []);
  const surfaces = value.experience?.surfaces ?? {};
  const featureCapabilities = {
    overview: {
      balances: "balances:read",
      recent_activity: "transactions:read",
      requirements: "platform:view_requirements",
    },
    transactions: { history: "transactions:read", details: "transactions:read" },
    orders: { history: "orders:read", details: "orders:read" },
    payouts: { history: "payouts:read", details: "payouts:read" },
    requirements: { status: "platform:view_requirements" },
  };
  const shorthandCapabilities = {
    transactions: "transactions:read",
    orders: "orders:read",
    payouts: "payouts:read",
    requirements: "platform:view_requirements",
  };

  for (const [surface, capabilityByFeature] of Object.entries(featureCapabilities)) {
    const configured = surfaces[surface];
    if (configured === undefined || configured === false) continue;
    if (configured === true) {
      const capability = shorthandCapabilities[surface];
      if (capability && !capabilities.has(capability)) {
        violations.push(`${surface}:true requires ${capability}`);
      }
      continue;
    }
    const features = configured.features ?? {};
    const enabled = Object.entries(features).filter(([, setting]) => setting === true ||
      (typeof setting === "object" && setting !== null));
    const meaningful = enabled.filter(([feature]) => feature !== "manual_payouts");
    if (meaningful.length === 0) violations.push(`${surface} must enable at least one feature`);
    for (const [feature, capability] of Object.entries(capabilityByFeature)) {
      if (features[feature] === true && !capabilities.has(capability)) {
        violations.push(`${surface}.${feature} requires ${capability}`);
      }
    }
  }
  for (const surface of ["transactions", "orders", "payouts"]) {
    const features = surfaces[surface]?.features;
    if (features?.details === true && features.history !== true) violations.push(`${surface}.details requires history`);
  }
  const payoutFeatures = surfaces.payouts?.features;
  if ((payoutFeatures?.reconciliation === true ||
       (typeof payoutFeatures?.reconciliation === "object" && payoutFeatures.reconciliation !== null)) &&
      payoutFeatures.history !== true) violations.push("payouts.reconciliation requires history");
  if (surfaces.payouts?.features?.manual_payouts !== undefined &&
      surfaces.payouts.features.manual_payouts !== false) violations.push("manual_payouts is unpublished");
  if (surfaces.reports !== undefined && surfaces.reports !== false) {
    violations.push("reports is unavailable");
  }
  const entry = value.experience?.entry_point;
  if (!entry || !(entry in surfaces) || surfaces[entry] === false) violations.push("entry_point is disabled");
  if (!("requirements" in surfaces) || surfaces.requirements === false) violations.push("requirements is mandatory");
  return violations;
}

function mutate(value, change) {
  const clone = structuredClone(value);
  change(clone);
  return clone;
}

function resolveAuthorizedDefaults(value) {
  const capabilities = new Set(value.access.capabilities);
  const requested = value.experience.surfaces;
  const resolved = {
    overview: false,
    transactions: false,
    orders: false,
    payouts: false,
    reports: false,
    financial_accounts: false,
    refunds: false,
    customers: false,
    buy_links: false,
    products: false,
    prices: false,
    communications: false,
    payment_methods: false,
    requirements: false,
  };
  if (requested.overview === true) {
    resolved.overview = { features: {
      balances: capabilities.has("balances:read"),
      recent_activity: capabilities.has("transactions:read"),
      requirements: capabilities.has("platform:view_requirements"),
    } };
  }
  if (requested.requirements === true && capabilities.has("platform:view_requirements")) {
    resolved.requirements = { features: { status: true } };
  }
  return {
    catalog_version: value.experience.catalog_version,
    surfaces: resolved,
    entry_point: value.experience.entry_point,
  };
}

function sessionActivityViolations(session) {
  if (session.activated_at != null && session.last_active_at == null) {
    return ["activated_at requires last_active_at"];
  }
  return [];
}

function closedObjectViolations(schema, value) {
  const violations = [];
  const properties = schema.properties ?? {};
  for (const name of schema.required ?? []) {
    if (!(name in value)) violations.push(`missing ${name}`);
  }
  if (schema.additionalProperties === false) {
    for (const name of Object.keys(value)) {
      if (!(name in properties)) violations.push(`unknown ${name}`);
    }
  }
  for (const [name, candidate] of Object.entries(value)) {
    const property = properties[name];
    if (!property) continue;
    if (property.enum && !property.enum.includes(candidate)) violations.push(`${name} is not allowed`);
    if (property.type === "string" && typeof candidate !== "string") violations.push(`${name} is not a string`);
    if (property.type === "array") {
      if (!Array.isArray(candidate)) {
        violations.push(`${name} is not an array`);
      } else {
        if (property.minItems && candidate.length < property.minItems) violations.push(`${name} is too short`);
        if (property.uniqueItems && new Set(candidate).size !== candidate.length) violations.push(`${name} is not unique`);
        if (property.items?.type === "string" && candidate.some((item) => typeof item !== "string")) {
          violations.push(`${name} contains a non-string`);
        }
      }
    }
  }
  return violations;
}
