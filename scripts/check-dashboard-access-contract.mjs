import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import YAML from "yaml";
import { relationExceptions } from "./request-response-relation-exceptions.mjs";
import { requiredApplicationContextPaths } from "./application-context-contract.mjs";
import { assertDashboardAccessSynthesis } from "./dashboard-access-simile-assertions.mjs";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const resource = YAML.parse(readFileSync(resolve(scriptDir, "../src/resources/dashboard-access.yml"), "utf8"));
const actionResource = YAML.parse(readFileSync(resolve(scriptDir, "../src/resources/dashboard-access-actions.generated.yml"), "utf8"));
const actionCatalog = JSON.parse(readFileSync(resolve(scriptDir, "../src/catalogs/dashboard-access-actions.v1.json"), "utf8"));
const bundled = YAML.parse(readFileSync(resolve(scriptDir, "../commerce.yml"), "utf8"));
const platform = YAML.parse(readFileSync(resolve(scriptDir, "../src/resources/platform.yml"), "utf8"));
const common = YAML.parse(readFileSync(resolve(scriptDir, "../src/resources/common.yml"), "utf8"));
const schemas = resource.components.schemas;
const actionSchemas = actionResource.components.schemas;
const platformSchemas = platform.components.schemas;

assert.equal(schemas?.DashboardAccessPrincipalInput?.properties?.external_id?.pattern,
  "^\\S(?:.*\\S)?$", "principal external_id must reject surrounding whitespace before exact echo");
assert.equal(schemas?.DashboardAccessPrincipal?.properties?.external_id?.pattern,
  "^\\S(?:.*\\S)?$", "response principal external_id must preserve the canonical request value");

const privateTopologyFingerprint = "3b8d14199277153e41eae9674136add80f12c2e06a04df0cbf33e999f4583ef2";
for (const relativePath of [
  "scripts/check-dashboard-access-contract.mjs",
  "scripts/check-dashboard-access-simile.mjs",
  "scripts/dashboard-access-simile-assertions.mjs",
  "src/catalogs/dashboard-access-actions.v1.json",
  "src/resources/dashboard-access-actions.generated.yml",
  "src/resources/dashboard-access.yml",
]) {
  const contents = readFileSync(resolve(scriptDir, "..", relativePath), "utf8");
  const tokenFingerprints = (contents.toLowerCase().match(/[a-z][a-z0-9_-]*/g) ?? [])
    .map((token) => createHash("sha256").update(token).digest("hex"));
  assert.ok(!tokenFingerprints.includes(privateTopologyFingerprint),
    `${relativePath} exposes a private topology identifier`);
}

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
  assert.deepEqual(
    bundled.paths[path].parameters,
    [{ $ref: "#/components/parameters/DashboardAccessApplicationContextAppID" }],
    `${path} must declare the required child selector at the bundled Path Item boundary`,
  );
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
    { from: "/experience/catalog_version", to: "/dashboard_session/resolved_experience/catalog_version" },
    { from: "/experience/entry_point", to: "/dashboard_session/resolved_experience/entry_point" },
    { from: "/experience/action_catalog_version", to: "/dashboard_session/access/action_catalog_version" },
    { from: "/experience/action_catalog_version", to: "/dashboard_session/resolved_experience/action_catalog_version" },
    { from: "/access/profile", to: "/dashboard_session/access/profile" },
    { from: "/lifetime/inactivity_timeout", to: "/dashboard_session/inactivity_timeout", default: 900 },
  ],
});
const createExamples = resource.paths["/dashboard_sessions/create"].post.requestBody
  .content["application/json"].examples;
assert.equal(createExamples.full_child_app_operator.value.experience.entry_point, "overview");
assert.equal(createExamples.action_aware_operator.value.experience.entry_point, "requirements");
assert.equal(createExamples.action_aware_orders.value.experience.catalog_version, "v2");
assert.equal(createExamples.action_aware_orders.value.experience.entry_point, "orders");
assert.equal(createExamples.action_aware_orders.value.experience.surfaces.orders, true);
const actionAccessLoss = resource.components.examples.ActionAwareAccessLossDashboardSession.value;
const actionAccessLossPage = resource.components.examples.ActionAwareAccessLossDashboardSessionPage.value;
assertDashboardAccessSynthesis("lookupDashboardSession", actionAccessLoss);
assertDashboardAccessSynthesis("pageDashboardSessions", actionAccessLossPage);
assertDashboardAccessSynthesis("revokeDashboardSession", actionAccessLoss);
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
for (const name of ["ChildrenPolicyDashboardAccessLegacyCapabilities", "OperatingPolicyDashboardAccessLegacyCapabilities"]) {
  const operatorProfiles = platformSchemas[name].properties.operator_profiles;
  assert.equal(operatorProfiles.maxItems, 1, `${name} must allow at most one operator profile`);
  assert.equal(operatorProfiles.uniqueItems, true, `${name} must reject duplicate operator profiles`);
  assert.equal(operatorProfiles.items.$ref, "#/components/schemas/DashboardAccessOperatorProfile");
}
for (const prefix of ["ChildrenPolicy", "OperatingPolicy"]) {
  const wrapper = platformSchemas[`${prefix}DashboardAccessCapabilities`];
  assert.deepEqual(wrapper.oneOf.map((entry) => entry.$ref), [
    `#/components/schemas/${prefix}DashboardAccessLegacyCapabilities`,
    `#/components/schemas/${prefix}DashboardAccessActionCapabilities`,
  ]);
  const actionWrapper = platformSchemas[`${prefix}DashboardAccessActionCapabilities`];
  assert.deepEqual(actionWrapper.anyOf.map((entry) => entry.$ref), [
    `#/components/schemas/${prefix}DashboardAccessActionCapabilitiesDenyAll`,
    `#/components/schemas/${prefix}DashboardAccessActionCapabilitiesAllow`,
  ]);
  const denyAll = platformSchemas[`${prefix}DashboardAccessActionCapabilitiesDenyAll`];
  const allow = platformSchemas[`${prefix}DashboardAccessActionCapabilitiesAllow`];
  for (const branch of [denyAll, allow]) {
    assert.deepEqual(branch.required, [
      "operator_profiles", "read_capabilities", "action_catalog_version", "allowed_action_ids",
    ]);
    assert.equal(branch.properties.operator_profiles.minItems, 1);
    assert.equal(branch.properties.operator_profiles.maxItems, 1);
  }
  assert.equal(denyAll.properties.allowed_action_ids.allOf[1].maxItems, 0);
  assert.equal(allow.properties.allowed_action_ids.allOf[1].minItems, 1);
  assert.ok(allow["x-simile-constraints"].some((constraint) =>
    constraint.implies?.then?.all?.some((predicate) =>
      predicate.path === "/allowed_action_ids" && predicate.contains === "requirements.view")),
  `${prefix} nonempty action ceiling must retain mandatory requirements access`);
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
  "the full operator manifest must exclude reports until the reporting surface accepts dashboard-v2 evidence");
assert.deepEqual(schemas.InlineDashboardExperienceSurfaces.properties.reports.enum, [false],
  "inline grants must exclude reports until the reporting surface accepts dashboard-v2 evidence");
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

assert.deepEqual(Object.keys(actionCatalog).sort(), ["actions", "surfaces", "version"],
  "the public action catalog must not carry private transport metadata");
assert.equal(actionCatalog.version, "v1");
const serializedActionCatalog = JSON.stringify(actionCatalog);
for (const privateTerm of [
  "transport_execution_id", "reviewed_transports", "transport_executions", "local_executions",
  "deferred_local_bindings", "support_local_bindings", "unbound_transports", "page_routes",
]) {
  assert.ok(!serializedActionCatalog.includes(`\"${privateTerm}\"`),
    `public action catalog must not expose ${privateTerm}`);
}
const publicActionIDs = actionCatalog.actions.map((action) => action.id).sort();
assert.deepEqual(actionSchemas.DashboardAccessActionID.enum, publicActionIDs,
  "generated action enum must exactly match the public catalog");
assert.equal(actionSchemas.DashboardAccessAllowedActionIDs.minItems, 0,
  "policy action ceilings must preserve explicit deny-all");
assert.equal(actionSchemas.DashboardAccessRequestedActionIDs.minItems, 1);
assert.equal(actionSchemas.DashboardAccessEffectiveActionIDs.minItems, 0,
  "terminal action-aware sessions must be able to disclose complete access loss");
assert.deepEqual(actionSchemas.DashboardActionAwareExperience.required,
  ["catalog_version", "action_catalog_version", "surfaces", "entry_point"]);
assert.deepEqual(actionSchemas.DashboardActionAwareExperience.properties.catalog_version.enum, ["v2"]);
assert.deepEqual(actionSchemas.ResolvedDashboardActionAwareExperience.anyOf.map((entry) => entry.$ref), [
  "#/components/schemas/ResolvedDashboardActiveActionAwareExperience",
  "#/components/schemas/ResolvedDashboardTerminalActionAwareExperience",
], "active resolved experiences are also valid terminal snapshots, so this union must not be oneOf");
assert.deepEqual(actionSchemas.ResolvedDashboardActiveActionAwareExperience.properties.catalog_version.enum, ["v2"]);
assert.deepEqual(actionSchemas.ResolvedDashboardTerminalActionAwareExperience.properties.catalog_version.enum, ["v2"]);
assert.ok(actionSchemas.DashboardActionAwareExperience.properties.surfaces.required.includes("requirements"));
assert.deepEqual(actionSchemas.DashboardActionAwareExperience.properties.surfaces.properties.reports.enum, [false]);
assert.deepEqual(actionSchemas.ResolvedDashboardActiveActionAwareExperience.properties.surfaces.properties.reports.enum, [false]);
assert.deepEqual(actionSchemas.ResolvedDashboardTerminalActionAwareExperience.properties.surfaces.properties.reports.enum, [false]);
assert.deepEqual(
  actionSchemas.ResolvedDashboardTerminalActionAwareExperience.properties.surfaces.properties.requirements.oneOf[0].enum,
  [false],
  "terminal access-loss sessions must be able to disable the mandatory live requirements surface",
);
assert.ok(
  actionSchemas.ResolvedDashboardTerminalActionAwareExperience.properties.surfaces.properties.requirements.oneOf[1],
  "terminal sessions must also be able to retain their last fully resolved requirements snapshot",
);
assert.equal(
  actionSchemas.ResolvedDashboardTerminalActionAwareExperience.oneOf,
  undefined,
  "terminal snapshots must not require their historical entry point to remain enabled",
);
assert.deepEqual(actionSchemas.DashboardActionAwareSessionAccess.anyOf.map((entry) => entry.$ref), [
  "#/components/schemas/DashboardActionAwareNonemptySessionAccess",
  "#/components/schemas/DashboardActionAwareEmptySessionAccess",
], "the broad access projection accepts either live authority or complete terminal access loss");
assert.equal(
  actionSchemas.DashboardActionAwareEmptySessionAccess.properties.effective_action_ids.allOf[2].maxItems,
  0,
);
assert.equal(
  actionSchemas.DashboardActionAwareNonemptySessionAccess.properties.effective_action_ids.allOf[1].minItems,
  1,
);
for (const [name, experience] of Object.entries({
  DashboardActionAwareExperience: actionSchemas.DashboardActionAwareExperience,
  ResolvedDashboardActiveActionAwareExperience: actionSchemas.ResolvedDashboardActiveActionAwareExperience,
})) {
  assert.equal(experience.oneOf.length, actionCatalog.surfaces.length,
    `${name} must bind every entry point to an enabled surface`);
  for (const surface of actionCatalog.surfaces) {
    assert.ok(experience.oneOf.some((alternative) =>
      alternative.properties?.entry_point?.enum?.[0] === surface.id &&
      alternative.properties?.surfaces?.required?.includes(surface.id) &&
      alternative.properties?.surfaces?.properties?.[surface.id]),
    `${name} must reject entry_point=${surface.id} when that surface is disabled or absent`);
  }
}
assert.deepEqual(
  schemas.CreateDashboardSessionWithFullOperatorRequest.properties.experience.oneOf.map((entry) => entry.$ref),
  [
    "#/components/schemas/DashboardExperience",
    "./dashboard-access-actions.generated.yml#/components/schemas/DashboardActionAwareExperience",
  ],
);
assert.deepEqual(schemas.DashboardLegacySession.properties.experience_catalog_version.enum, ["v1"]);
assert.deepEqual(schemas.DashboardSession.oneOf.map((entry) => entry.$ref), [
  "#/components/schemas/DashboardLegacySession",
  "./dashboard-access-actions.generated.yml#/components/schemas/DashboardActionAwareSession",
]);
assert.equal(
  schemas.DashboardSession.discriminator.propertyName,
  "experience_catalog_version",
  "session schema must reject mixed experience and action projections",
);
const actionSessionStatusBranches = actionSchemas.DashboardActionAwareSession.allOf[0].oneOf;
assert.deepEqual(actionSessionStatusBranches[0].required, ["status", "access", "resolved_experience"]);
assert.deepEqual(actionSessionStatusBranches[0].properties.status.enum, ["created", "ready", "active"]);
assert.equal(
  actionSessionStatusBranches[0].properties.access.$ref,
  "#/components/schemas/DashboardActionAwareNonemptySessionAccess",
  "live action-aware sessions must retain at least one effective action",
);
assert.equal(
  actionSessionStatusBranches[0].properties.resolved_experience.$ref,
  "#/components/schemas/ResolvedDashboardActiveActionAwareExperience",
  "live action-aware sessions must retain requirements and a usable entry point",
);
assert.deepEqual(actionSessionStatusBranches[1].properties.status.enum, ["ended", "expired", "revoked"]);
assert.deepEqual(actionSessionStatusBranches[1].required, ["status", "resolved_experience"]);
assert.equal(
  actionSessionStatusBranches[1].properties.resolved_experience.$ref,
  "#/components/schemas/ResolvedDashboardTerminalActionAwareExperience",
  "terminal action-aware sessions must remain representable after complete access loss",
);
const actionConsistency = actionSchemas.DashboardActionAwareSession["x-simile-constraints"];
for (const action of actionCatalog.actions) {
  for (const state of action.risk === "write" ? ["enabled", "read_only"] : ["enabled"]) {
    const pointer = `/resolved_experience/surfaces/${action.surface}/features/${action.feature}/actions/${action.id}`;
    assert.ok(actionConsistency.some((constraint) =>
      constraint.implies?.when?.path === pointer &&
      constraint.implies.when.equals === state &&
      constraint.implies.then.all.some((predicate) =>
        predicate.path === "/access/effective_action_ids" && predicate.contains === action.id)),
    `${action.id}=${state} must be projected into effective_action_ids`);
  }
  if (action.risk === "read") {
    const pointer = `/resolved_experience/surfaces/${action.surface}/features/${action.feature}/actions/${action.id}`;
    assert.ok(actionConsistency.some((constraint) =>
      constraint.implies?.when?.path === "/access/effective_action_ids" &&
      constraint.implies.when.contains === action.id &&
      constraint.implies.then.all.some((predicate) =>
        predicate.path === pointer && predicate.equals === "enabled")),
    `${action.id} effective membership must require its only visible read state`);
  }
}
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

const transitions = schemas.DashboardLegacySession["x-simile-constraints"]
  .find((constraint) => constraint.lifecycle).lifecycle.transitions;
assert.deepEqual(
  transitions.find((transition) => transition.to === "ended").from,
  "active",
);
assert.ok(
  schemas.DashboardLegacySession["x-simile-constraints"].some((constraint) =>
    constraint.implies?.when?.path === "/status" &&
    constraint.implies.when.equals === "active" &&
    constraint.implies.then.all.some((predicate) =>
      predicate.path === "/last_active_at" && predicate.state === "non-null")),
  "active sessions must require last_active_at",
);
assert.ok(
  schemas.DashboardLegacySession["x-simile-constraints"].some((constraint) =>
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
  "full operator example must not claim unavailable reports access");
const createdProfile = resource.components.examples.CreatedDashboardSession.value.dashboard_session;
assert.deepEqual(createdProfile.access.requested_capabilities, [
  "balances:read",
  "orders:read",
  "payouts:read",
  "platform:view_requirements",
  "transactions:read",
], "full operator must disclose its canonical non-reporting read grant");
assert.deepEqual(createdProfile.access.effective_capabilities, [
  "balances:read",
  "orders:read",
  "payouts:read",
  "platform:view_requirements",
  "transactions:read",
], "full operator effective reads must equal its canonical non-reporting read grant");
assert.equal(createdProfile.access.profile, "full_child_app_operator");
assert.equal(createdProfile.resolved_experience.surfaces.reports, false,
  "full operator response must retain the explicit reports exclusion");
assert.equal(createdProfile.resolved_experience.surfaces.orders.features.management, true,
  "full operator response must expose ordinary Merx order management");
const createdActionAware = resource.paths["/dashboard_sessions/create"].post.responses["200"]
  .content["application/json"].examples.action_aware_ready.value.dashboard_session;
assert.equal(createdActionAware.experience_catalog_version, "v2");
assert.equal(createdActionAware.access.action_catalog_version, "v1");
assert.deepEqual(createdActionAware.access.requested_action_ids, ["requirements.view"]);
assert.deepEqual(createdActionAware.access.effective_action_ids, ["requirements.view"]);
assert.equal(
  createdActionAware.resolved_experience.surfaces.requirements.features.status.actions["requirements.view"],
  "enabled",
);
assert.equal(createdActionAware.resolved_experience.action_catalog_version,
  createdActionAware.access.action_catalog_version,
  "session action catalog projections must agree");

const actionAwareRequest = {
  principal: { external_id: "merchant-user-42" },
  access: { profile: "full_child_app_operator" },
  experience: {
    catalog_version: "v2",
    action_catalog_version: "v1",
    surfaces: { requirements: true },
    entry_point: "requirements",
  },
};
assert.deepEqual(actionAwareViolations(actionAwareRequest), [],
  "mandatory requirements-only action-aware request must be sound");
const readOnlyOrderManagement = mutate(actionAwareRequest, (value) => {
  value.experience.surfaces.orders = {
    features: {
      history: true,
      management: {
        actions: Object.fromEntries(actionCatalog.actions
          .filter((action) => action.surface === "orders" && action.feature === "management")
          .map((action) => [action.id, action.id === "orders.create" ? "read_only" : "hidden"])),
      },
    },
  };
  value.experience.entry_point = "orders";
});
assert.deepEqual(actionAwareViolations(readOnlyOrderManagement), [],
  "a write action may remain visibly read-only while invocation stays denied");
const actionAwareInvalidFixtures = [
  ["private reports surface", mutate(actionAwareRequest, (value) => {
    value.experience.surfaces.reports = true;
  })],
  ["read action marked read_only", mutate(actionAwareRequest, (value) => {
    value.experience.surfaces.requirements = {
      features: { status: { actions: { "requirements.view": "read_only" } } },
    };
  })],
  ["cross-feature action override", mutate(actionAwareRequest, (value) => {
    value.experience.surfaces.requirements = {
      features: { status: { actions: { "orders.create": "hidden" } } },
    };
  })],
  ["mandatory action hidden", mutate(actionAwareRequest, (value) => {
    value.experience.surfaces.requirements = {
      features: { status: { actions: { "requirements.view": "hidden" } } },
    };
  })],
  ["feature dependency missing", mutate(actionAwareRequest, (value) => {
    value.experience.surfaces.orders = { features: { details: true, history: false } };
    value.experience.entry_point = "orders";
  })],
];
for (const [name, fixture] of actionAwareInvalidFixtures) {
  assert.ok(actionAwareViolations(fixture).length > 0, `${name} must remain unsound`);
}
const disabledDependentFeature = mutate(actionAwareRequest, (value) => {
  value.experience.surfaces.payouts = {
    features: {
      details: {
        actions: Object.fromEntries(actionCatalog.actions
          .filter((action) => action.surface === "payouts" && action.feature === "details")
          .map((action) => [action.id, "hidden"])),
      },
      manual_payouts: true,
    },
  };
  value.experience.entry_point = "payouts";
});
assert.deepEqual(actionAwareViolations(disabledDependentFeature), [],
  "a fully hidden feature must not require its dependency when another feature keeps the surface enabled");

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

function actionAwareViolations(value) {
  const violations = [];
  const experience = value.experience ?? {};
  if (value.access?.profile !== "full_child_app_operator") violations.push("full operator profile is required");
  if (experience.catalog_version !== "v2") violations.push("experience catalog v2 is required");
  if (experience.action_catalog_version !== actionCatalog.version) violations.push("action catalog version is unsupported");

  const surfaceCatalog = new Map(actionCatalog.surfaces.map((surface) => [surface.id, surface]));
  const actionByID = new Map(actionCatalog.actions.map((action) => [action.id, action]));
  const surfaces = experience.surfaces ?? {};
  if (surfaces.reports !== undefined && surfaces.reports !== false) violations.push("reports is unavailable");

  const surfaceEnabled = new Map();
  for (const [surfaceID, configured] of Object.entries(surfaces)) {
    if (surfaceID === "reports") continue;
    const definition = surfaceCatalog.get(surfaceID);
    if (!definition) {
      violations.push(`unknown surface ${surfaceID}`);
      continue;
    }
    if (configured === false) {
      surfaceEnabled.set(surfaceID, false);
      continue;
    }
    if (configured === true) {
      surfaceEnabled.set(surfaceID, true);
      continue;
    }
    if (!configured || typeof configured !== "object" || !configured.features || typeof configured.features !== "object") {
      violations.push(`invalid surface ${surfaceID}`);
      continue;
    }
    const featureCatalog = new Map(definition.features.map((feature) => [feature.id, feature]));
    const featureEnabled = new Map();
    for (const [featureID, featureValue] of Object.entries(configured.features)) {
      const feature = featureCatalog.get(featureID);
      if (!feature) {
        violations.push(`unknown feature ${surfaceID}.${featureID}`);
        continue;
      }
      if (featureValue === false) {
        featureEnabled.set(featureID, false);
        continue;
      }
      if (featureValue === true) {
        featureEnabled.set(featureID, true);
        continue;
      }
      if (!featureValue || typeof featureValue !== "object") {
        violations.push(`invalid feature ${surfaceID}.${featureID}`);
        continue;
      }
      const featureActions = actionCatalog.actions.filter((action) =>
        action.surface === surfaceID && action.feature === featureID);
      const overrides = featureValue.actions ?? {};
      if (!overrides || typeof overrides !== "object" || Array.isArray(overrides)) {
        violations.push(`invalid action map ${surfaceID}.${featureID}`);
        continue;
      }
      for (const [actionID, state] of Object.entries(overrides)) {
        const action = actionByID.get(actionID);
        if (!action || action.surface !== surfaceID || action.feature !== featureID) {
          violations.push(`action ${actionID} does not belong to ${surfaceID}.${featureID}`);
          continue;
        }
        if (!action.supported_states.includes(state)) violations.push(`unsupported state ${state} for ${actionID}`);
      }
      const visible = featureActions.some((action) => {
        const state = Object.hasOwn(overrides, action.id) ? overrides[action.id] : "enabled";
        return state === "enabled" || state === "read_only";
      });
      featureEnabled.set(featureID, visible);
    }
    for (const feature of definition.features) {
      if (!featureEnabled.get(feature.id)) continue;
      for (const dependency of feature.dependencies) {
        if (!featureEnabled.get(dependency)) {
          violations.push(`${surfaceID}.${feature.id} requires ${dependency}`);
        }
      }
    }
    surfaceEnabled.set(surfaceID, [...featureEnabled.values()].some(Boolean));
  }
  if (!surfaceEnabled.get("requirements")) violations.push("requirements is mandatory");
  const requirements = surfaces.requirements;
  if (requirements && requirements !== true && requirements !== false) {
    const state = requirements.features?.status?.actions?.["requirements.view"] ?? "enabled";
    if (state !== "enabled") violations.push("requirements.view must be enabled");
  }
  if (!surfaceEnabled.get(experience.entry_point)) violations.push("entry_point is disabled");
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
