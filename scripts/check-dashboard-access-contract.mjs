import assert from "node:assert/strict";
import { isIP } from "node:net";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import YAML from "yaml";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(scriptDir, "..");
const resource = readYAML("src/resources/dashboard-access.yml");
const profiles = readYAML("src/resources/dashboard-profiles.yml");
const platform = readYAML("src/resources/platform.yml");
const generated = readYAML("src/resources/dashboard-access-controls.generated.yml");
const catalog = readJSON("src/catalogs/dashboard-access-controls.json");
const schemas = resource.components.schemas;
const generatedSchemas = generated.components.schemas;
const platformSchemas = platform.components.schemas;
const forbiddenPublicFields = [
  "action_catalog_version",
  "allowed_action_ids",
  "catalog_digest",
  "catalog_version",
  "effective_action_ids",
  "experience_catalog_version",
  "operation_grants",
  "owner_catalogs",
  "profile_version",
  "requested_action_ids",
];

assert.deepEqual(Object.keys(catalog).sort(), ["controls", "surfaces"]);
assert.ok(catalog.controls.length > 0);
assert.ok(catalog.surfaces.length > 0);
assert.deepEqual(catalog.controls.map((control) => control.id),
  [...catalog.controls].map((control) => control.id).sort(),
  "public controls must use canonical lexical order");
assert.equal(new Set(catalog.controls.map((control) => control.id)).size, catalog.controls.length);
assert.equal(new Set(catalog.surfaces.map((surface) => surface.id)).size, catalog.surfaces.length);

const surfaceIDs = catalog.surfaces.map((surface) => surface.id);
const controlIDs = catalog.controls.map((control) => control.id);
const readControlIDs = catalog.controls.filter((control) => control.risk === "read").map((control) => control.id);
assert.deepEqual(generatedSchemas.DashboardAccessControlID.enum, controlIDs);
assert.deepEqual(generatedSchemas.DashboardAccessReadControlID.enum, readControlIDs);
assert.equal(generatedSchemas.DashboardAccessControlIDs.maxItems, controlIDs.length);
assert.equal(generatedSchemas.DashboardAccessControlIDs.uniqueItems, true);
assert.deepEqual(generatedSchemas.DashboardAccessControlState.enum,
  ["enabled", "read_only", "disabled", "hidden"]);

for (const surface of catalog.surfaces) {
  const request = generatedSchemas[`DashboardAccess${schemaNamePart(surface.id)}RequestSurface`];
  const resolved = generatedSchemas[`DashboardAccess${schemaNamePart(surface.id)}ResolvedSurface`];
  assert.ok(request && resolved, `missing generated schemas for ${surface.id}`);
  assert.equal(request.additionalProperties, false);
  assert.equal(resolved.additionalProperties, false);
  assert.deepEqual(Object.keys(request.properties.features.properties).sort(),
    surface.features.map((feature) => feature.id).sort());
  assert.deepEqual(resolved.properties.features.required.sort(),
    surface.features.map((feature) => feature.id).sort());
  for (const feature of surface.features) {
    const controls = catalog.controls.filter((control) =>
      control.surface === surface.id && control.feature === feature.id);
    assert.ok(controls.length > 0, `${surface.id}.${feature.id} has no public controls`);
    const requestFeature = request.properties.features.properties[feature.id].oneOf[1];
    const resolvedFeature = resolved.properties.features.properties[feature.id].oneOf?.[1] ??
      resolved.properties.features.properties[feature.id];
    assert.deepEqual(Object.keys(requestFeature.properties.controls.properties).sort(),
      controls.map((control) => control.id).sort());
    assert.deepEqual(resolvedFeature.properties.controls.required.sort(),
      controls.map((control) => control.id).sort());
  }
}

const requestExperience = generatedSchemas.DashboardAccessExperience;
assert.deepEqual(requestExperience.required, ["surfaces", "entry_point"]);
assert.deepEqual(Object.keys(requestExperience.properties).sort(), ["entry_point", "surfaces"]);
assert.deepEqual(Object.keys(requestExperience.properties.surfaces.properties).sort(), [...surfaceIDs].sort());
assert.equal(requestExperience.properties.surfaces.properties.reports, undefined);
for (const name of ["ResolvedDashboardActiveExperience", "ResolvedDashboardTerminalExperience"]) {
  const resolved = generatedSchemas[name];
  assert.deepEqual(Object.keys(resolved.properties).sort(), ["entry_point", "surfaces"]);
  assert.deepEqual(resolved.properties.surfaces.required.sort(), [...surfaceIDs].sort());
  assert.equal(resolved.properties.surfaces.properties.reports, undefined);
}

assert.deepEqual(Object.keys(schemas.DashboardSession.properties).sort(), [
  "access", "activated_at", "created_at", "ended_at", "expired_at", "expires_at", "id",
  "inactivity_timeout", "issuer_app_id", "last_active_at", "principal", "ready_at",
  "resolved_experience", "revoked_at", "status", "subject_app_id",
]);
assert.deepEqual(Object.keys(schemas.DashboardReadSessionAccess.properties).sort(),
  ["effective_capabilities", "requested_capabilities", "role"]);
assert.deepEqual(Object.keys(schemas.DashboardFullOperatorSessionAccess.properties).sort(),
  ["effective_capabilities", "requested_capabilities", "role"]);
assert.equal(schemas.DashboardSession.properties.resolved_experience.$ref,
  "./dashboard-access-controls.generated.yml#/components/schemas/ResolvedDashboardExperience");
assert.deepEqual(schemas.DashboardSession.oneOf.map((branch) => branch.properties.status.enum), [
  ["active", "created", "ready"],
  ["ended", "expired", "revoked"],
]);
assert.ok(schemas.DashboardSession["x-simile-constraints"].some((constraint) => constraint.lifecycle));

const lookup = resource.paths["/dashboard_sessions/lookup"].post.responses["200"];
assert.equal(lookup.content["application/json"].schema.$ref, "#/components/schemas/LookupDashboardSessionResponse");
assert.deepEqual(lookup.headers["Cache-Control"].schema.enum, ["no-store"]);
assert.equal(schemas.LookupDashboardSessionResponse.properties.dashboard_session.$ref,
  "#/components/schemas/DashboardSessionDetail");
const detail = schemas.DashboardSessionDetail;
const session = schemas.DashboardSession;
assert.deepEqual(detail.required, [...session.required, "usage"]);
assert.deepEqual(detail.properties, { ...session.properties, profile: { $ref: "./dashboard-profiles.yml#/components/schemas/DashboardProfileReference" }, usage: { $ref: "#/components/schemas/DashboardSessionUsage" } });
assert.deepEqual(detail.oneOf, session.oneOf);
assert.deepEqual(detail["x-simile-constraints"].slice(0, session["x-simile-constraints"].length),
  session["x-simile-constraints"]);
const usage = schemas.DashboardSessionUsage;
const redemption = schemas.DashboardSessionRedemption;
assert.deepEqual(usage.required, ["launches"]);
assert.deepEqual(usage.properties.launches.required, ["issued", "redeemed"]);
assert.deepEqual(redemption.required, ["at"]);
for (const [schema, allowed] of [
  [usage, ["launches", "first_redemption", "last_redemption", "last_active_at"]],
  [usage.properties.launches, ["issued", "redeemed"]],
  [redemption, ["at", "device", "network"]],
  [redemption.properties.device, ["type", "os", "browser", "user_agent", "fingerprint"]],
  [redemption.properties.network, ["ip_address", "country_code", "asn"]],
]) {
  assert.equal(schema.additionalProperties, false);
  assert.deepEqual(Object.keys(schema.properties).sort(), allowed.sort());
}
assert.equal(detail.additionalProperties, false);
assert.equal(redemption.properties.device.minProperties, 1);
assert.equal(redemption.properties.network.minProperties, 1);
const device = redemption.properties.device.properties;
const address = redemption.properties.network.properties.ip_address;
const exampleUsage = resource.components.examples.ActiveDashboardSession.value.dashboard_session.usage;
for (const snapshot of [exampleUsage.first_redemption, exampleUsage.last_redemption]) {
  assert.match(snapshot.device.user_agent, new RegExp(device.user_agent.pattern));
  assert.ok(snapshot.device.user_agent.length <= device.user_agent.maxLength);
  assert.match(snapshot.device.fingerprint, new RegExp(device.fingerprint.pattern));
  const ip = snapshot.network.ip_address;
  const variants = address.oneOf.map(({ $ref }) => schemas[$ref.split("/").at(-1)]);
  const matches = variants.filter((schema) =>
    ip.length >= schema.minLength && ip.length <= schema.maxLength && !new RegExp(schema.not.pattern).test(ip));
  assert.deepEqual(matches.map(({ format }) => format), [`ipv${isIP(ip)}`]);
}

for (const name of ["ChildrenPolicyDashboardAccessCapabilities", "OperatingPolicyDashboardAccessCapabilities"]) {
  const policy = platformSchemas[name];
  assert.equal(policy.additionalProperties, false);
  assert.deepEqual(policy.required, ["read_capabilities"]);
  assert.deepEqual(Object.keys(policy.properties).sort(), ["controls", "operator_profiles", "read_capabilities"]);
  assert.equal(policy.properties.controls.allOf[0].$ref,
    "./dashboard-access-controls.generated.yml#/components/schemas/DashboardAccessControlIDs");
  assert.ok(policy.anyOf.some((branch) => branch.not?.required?.includes("controls")),
    `${name} must preserve unconfigured control ceilings`);
  assert.ok(policy.anyOf.some((branch) => branch.properties?.controls?.maxItems === 0),
    `${name} must preserve explicit deny-all ceilings`);
  assert.ok(policy.anyOf.some((branch) =>
    branch.properties?.controls?.items?.$ref?.endsWith("/DashboardAccessReadControlID")),
  `${name} must admit read controls without an operator profile`);
  assert.ok(policy.anyOf.some((branch) =>
    branch.required?.includes("operator_profiles") && branch.properties?.controls?.minItems === 1),
  `${name} must require an operator profile for write controls`);
}

const profileSchemas = profiles.components.schemas;
const profileID = new RegExp(profileSchemas.DashboardProfileID.pattern);
for (const action of ["create", "lookup", "page", "update", "archive", "restore"]) {
  const operation = profiles.paths[`/dashboard_profiles/${action}`].post;
  const reads = ["lookup", "page"].includes(action);
  assert.deepEqual((operation.parameters ?? []).map(({ $ref }) => $ref),
    reads ? [] : ["./common.yml#/components/parameters/IdempotencyKey"],
    `${action} must use the issuer's own key without a subject header`);
  assert.equal(operation.requestBody.required, true);
  assert.equal(operation.operationId, `${action}DashboardProfile${action === "page" ? "s" : ""}`);
}
for (const name of ["CreateDashboardProfileRequest", "UpdateDashboardProfileRequest"]) {
  const definition = profileSchemas[name];
  assert.equal(definition.additionalProperties, false);
  assert.deepEqual(Object.keys(definition.properties).sort(),
    ["access", "description", "experience", "lifetime", "name", ...(name.startsWith("Update") ? ["id"] : [])].sort());
}
for (const [name, example] of Object.entries(profiles.components.examples)) {
  assertNoPrivateFields(example.value, name);
  const entries = example.value.dashboard_profile
    ? [example.value.dashboard_profile] : example.value.page.dashboard_profiles;
  for (const profile of entries) {
    assert.match(profile.id, profileID);
    assert.equal(profile.access.profile, undefined);
    assert.equal("archived_at" in profile, profile.status === "archived");
    assertResolvedExperience(profile.experience, `${name}.experience`);
  }
}
const saved = schemas.CreateDashboardSessionWithProfileRequest;
assert.equal(saved.additionalProperties, false);
assert.deepEqual(saved.required, ["principal", "profile_id"]);
assert.deepEqual(Object.keys(saved.properties).sort(), ["lifetime", "principal", "profile_id"]);
const create = resource.paths["/dashboard_sessions/create"].post;
assert.equal(create.operationId, "createDashboardSession");
const bindings = create.responses["200"].content["application/json"]["x-simile-from-request"].bindings;
assert.deepEqual(bindings.map((binding) => [binding.from, binding.to]), [
  ["/principal/external_id", "/dashboard_session/principal/external_id"],
  [{ header: "Inttegro-App-ID" }, "/dashboard_session/subject_app_id"],
  ["/experience/entry_point", "/dashboard_session/resolved_experience/entry_point"],
  ["/access/role", "/dashboard_session/access/role"],
  ["/lifetime/inactivity_timeout", "/dashboard_session/inactivity_timeout"],
]);
for (const [name, example] of Object.entries(create.requestBody.content["application/json"].examples)) {
  if (name === "saved_profile") {
    assert.match(example.value.profile_id, profileID);
    assert.deepEqual(Object.keys(example.value).sort(), ["lifetime", "principal", "profile_id"]);
    continue;
  }
  assert.equal(example.value.access.profile, undefined);
  assertRequestExperience(example.value.experience, `create example ${name}`);
}
for (const [name, example] of Object.entries(resource.components.examples)) {
  assertNoPrivateFields(example.value, `response example ${name}`);
  const sessions = example.value.dashboard_session
    ? [example.value.dashboard_session]
    : example.value.page?.dashboard_sessions ?? [];
  for (const session of sessions) {
    assertResolvedExperience(session.resolved_experience, `${name}.resolved_experience`);
    assert.equal("usage" in session, name === "ActiveDashboardSession", `${name} must respect lookup-only usage`);
  }
}

for (const file of [
  "src/resources/dashboard-access.yml",
  "src/resources/dashboard-profiles.yml",
  "src/resources/dashboard-access-controls.generated.yml",
  "src/resources/platform.yml",
]) {
  const text = readFileSync(resolve(rootDir, file), "utf8");
  for (const field of forbiddenPublicFields) {
    assert.ok(!text.includes(field), `${file} exposes forbidden ${field}`);
  }
}

const privateSourcePath = resolve(rootDir, "../design/contracts/dashboard_access_controls.json");
if (existsSync(privateSourcePath)) {
  const privateSource = JSON.parse(readFileSync(privateSourcePath, "utf8"));
  const privateControlIDs = privateSource.controls.map((control) => control.id).sort();
  assert.deepEqual(controlIDs, privateControlIDs,
    "public control IDs drifted from the shared private control authority");
}

console.log(`Dashboard Access contract verified: ${surfaceIDs.length} surfaces, ${controlIDs.length} stable public controls, unversioned sessions and policies`);

function assertRequestExperience(experience, label) {
  assert.deepEqual(Object.keys(experience).sort(), ["entry_point", "surfaces"], `${label} must be unversioned`);
  assert.ok(surfaceIDs.includes(experience.entry_point), `${label} has an unknown entry point`);
  assert.ok(Object.hasOwn(experience.surfaces, "requirements"), `${label} omitted mandatory requirements`);
  assertNoPrivateFields(experience, label);
}

function assertResolvedExperience(experience, label) {
  assert.deepEqual(Object.keys(experience).sort(), ["entry_point", "surfaces"], `${label} must be unversioned`);
  assert.deepEqual(Object.keys(experience.surfaces).sort(), [...surfaceIDs].sort(),
    `${label} must explicitly resolve every public surface`);
  assertNoPrivateFields(experience, label);
}

function assertNoPrivateFields(value, label) {
  if (Array.isArray(value)) {
    value.forEach((entry) => assertNoPrivateFields(entry, label));
    return;
  }
  if (value === null || typeof value !== "object") return;
  for (const [key, nested] of Object.entries(value)) {
    assert.ok(!forbiddenPublicFields.includes(key), `${label} exposes ${key}`);
    assertNoPrivateFields(nested, label);
  }
}

function schemaNamePart(value) {
  return value.split("_").map((part) => part[0].toUpperCase() + part.slice(1)).join("");
}

function readYAML(path) {
  return YAML.parse(readFileSync(resolve(rootDir, path), "utf8"));
}

function readJSON(path) {
  return JSON.parse(readFileSync(resolve(rootDir, path), "utf8"));
}
