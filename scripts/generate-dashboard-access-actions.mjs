import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import YAML from "yaml";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(scriptDir, "..");
const catalogPath = resolve(rootDir, "src/catalogs/dashboard-access-actions.v1.json");
const outputPath = resolve(rootDir, "src/resources/dashboard-access-actions.generated.yml");
const catalog = JSON.parse(readFileSync(catalogPath, "utf8"));

validateCatalog(catalog);
const generated = renderCatalog(catalog);

if (process.argv.includes("--check")) {
  assert.equal(
    readFileSync(outputPath, "utf8"),
    generated,
    "dashboard access action schemas are stale; run npm run dashboard-actions:bundle",
  );
  console.log("Dashboard Access action schemas match the public catalog");
} else {
  writeFileSync(outputPath, generated);
  console.log(`Generated ${outputPath}`);
}

function validateCatalog(value) {
  assert.deepEqual(Object.keys(value).sort(), ["actions", "surfaces", "version"]);
  assert.equal(value.version, "v1");
  assert.ok(Array.isArray(value.actions) && value.actions.length > 0);
  assert.ok(Array.isArray(value.surfaces) && value.surfaces.length > 0);

  const actionIDs = new Set();
  const surfaceIDs = new Set();
  const features = new Map();

  for (const surface of value.surfaces) {
    assert.deepEqual(
      Object.keys(surface).sort(),
      ["features", "id", "mandatory"].filter((key) => Object.hasOwn(surface, key)),
      `surface ${surface.id ?? "<missing>"} contains private or unsupported fields`,
    );
    validateIdentifier(surface.id, "surface id");
    assert.ok(!surfaceIDs.has(surface.id), `duplicate surface ${surface.id}`);
    surfaceIDs.add(surface.id);
    if (Object.hasOwn(surface, "mandatory")) {
      assert.equal(surface.mandatory, true, `surface ${surface.id} mandatory must be true when present`);
    }
    assert.ok(Array.isArray(surface.features) && surface.features.length > 0,
      `surface ${surface.id} must own at least one feature`);

    const featureIDs = new Set();
    for (const feature of surface.features) {
      assert.deepEqual(
        Object.keys(feature).sort(),
        ["dependencies", "id", "mandatory"].filter((key) => Object.hasOwn(feature, key)),
        `feature ${surface.id}.${feature.id ?? "<missing>"} contains private or unsupported fields`,
      );
      validateIdentifier(feature.id, "feature id");
      assert.ok(!featureIDs.has(feature.id), `duplicate feature ${surface.id}.${feature.id}`);
      featureIDs.add(feature.id);
      if (Object.hasOwn(feature, "mandatory")) {
        assert.equal(feature.mandatory, true,
          `feature ${surface.id}.${feature.id} mandatory must be true when present`);
      }
      assert.ok(Array.isArray(feature.dependencies), `${surface.id}.${feature.id} dependencies must be an array`);
      assert.equal(new Set(feature.dependencies).size, feature.dependencies.length,
        `${surface.id}.${feature.id} dependencies must be unique`);
      features.set(`${surface.id}.${feature.id}`, feature);
    }
    for (const feature of surface.features) {
      for (const dependency of feature.dependencies) {
        assert.ok(featureIDs.has(dependency),
          `${surface.id}.${feature.id} depends on unknown feature ${dependency}`);
        assert.notEqual(dependency, feature.id, `${surface.id}.${feature.id} cannot depend on itself`);
      }
    }
    assertAcyclic(surface);
  }

  for (const action of value.actions) {
    assert.deepEqual(
      Object.keys(action).sort(),
      ["confirmation", "description", "feature", "id", "risk", "summary", "supported_states", "surface"],
      `action ${action.id ?? "<missing>"} contains private or unsupported fields`,
    );
    assert.match(action.id, /^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$/);
    assert.ok(!actionIDs.has(action.id), `duplicate action ${action.id}`);
    actionIDs.add(action.id);
    assert.ok(features.has(`${action.surface}.${action.feature}`),
      `action ${action.id} belongs to unknown feature ${action.surface}.${action.feature}`);
    assert.ok(action.risk === "read" || action.risk === "write", `action ${action.id} has invalid risk`);
    assert.equal(typeof action.summary, "string");
    assert.ok(action.summary.trim().length > 0, `action ${action.id} needs a summary`);
    assert.equal(typeof action.description, "string");
    assert.ok(action.description.trim().length > 0, `action ${action.id} needs a description`);
    assert.equal(typeof action.confirmation, "string");
    const expectedStates = action.risk === "read"
      ? ["enabled", "disabled", "hidden"]
      : ["enabled", "read_only", "disabled", "hidden"];
    assert.deepEqual(action.supported_states, expectedStates,
      `action ${action.id} must use the canonical ${action.risk} state order`);
  }

  const actionsByFeature = groupActions(value.actions);
  for (const key of features.keys()) {
    assert.ok(actionsByFeature.get(key)?.length > 0, `feature ${key} has no public actions`);
  }
}

function validateIdentifier(value, label) {
  assert.equal(typeof value, "string", `${label} must be a string`);
  assert.match(value, /^[a-z][a-z0-9_]*$/, `${label} must be a stable snake_case identifier`);
}

function assertAcyclic(surface) {
  const dependencies = new Map(surface.features.map((feature) => [feature.id, feature.dependencies]));
  const visiting = new Set();
  const visited = new Set();
  const visit = (featureID) => {
    if (visited.has(featureID)) return;
    assert.ok(!visiting.has(featureID), `feature dependency cycle on ${surface.id}.${featureID}`);
    visiting.add(featureID);
    for (const dependency of dependencies.get(featureID) ?? []) visit(dependency);
    visiting.delete(featureID);
    visited.add(featureID);
  };
  for (const feature of surface.features) visit(feature.id);
}

function renderCatalog(value) {
  const actions = [...value.actions].sort((left, right) => left.id.localeCompare(right.id));
  const surfaces = value.surfaces;
  const actionsByFeature = groupActions(actions);
  const actionIDs = actions.map((action) => action.id);
  const surfaceIDs = surfaces.map((surface) => surface.id);
  const schemas = {
    DashboardAccessActionCatalogVersion: {
      type: "string",
      enum: [value.version],
      description: "Version of the public Merx Dashboard Access action catalog.",
    },
    DashboardAccessActionState: {
      type: "string",
      enum: ["enabled", "read_only", "disabled", "hidden"],
      description: "Presentation and invocation state selected for one public dashboard action. read_only is valid only for write actions and never admits the write.",
    },
    DashboardAccessActionID: {
      type: "string",
      enum: actionIDs,
      description: "Stable public Merx action identifier. It describes user intent and does not expose a service route or implementation step.",
    },
    DashboardAccessAllowedActionIDs: actionIDArray(actionIDs.length, 0),
    DashboardAccessRequestedActionIDs: actionIDArray(actionIDs.length, 1),
    DashboardAccessEffectiveActionIDs: actionIDArray(actionIDs.length, 0),
  };
  for (const surface of surfaces) {
    schemas[requestSurfaceSchemaName(surface)] = requestSurfaceSchema(surface, actionsByFeature);
    schemas[resolvedSurfaceSchemaName(surface)] = resolvedSurfaceSchema(surface, actionsByFeature);
  }

  schemas.DashboardActionAwareExperience = requestExperienceSchema(value, surfaces, surfaceIDs);
  schemas.ResolvedDashboardActiveActionAwareExperience = resolvedExperienceSchema(
    value,
    surfaces,
    surfaceIDs,
    { requirementsMayBeDisabled: false, bindEntryPoint: true },
  );
  schemas.ResolvedDashboardTerminalActionAwareExperience = resolvedExperienceSchema(
    value,
    surfaces,
    surfaceIDs,
    { requirementsMayBeDisabled: true, bindEntryPoint: false },
  );
  schemas.ResolvedDashboardActionAwareExperience = {
    anyOf: [
      { $ref: "#/components/schemas/ResolvedDashboardActiveActionAwareExperience" },
      { $ref: "#/components/schemas/ResolvedDashboardTerminalActionAwareExperience" },
    ],
  };
  schemas.DashboardActionAwareNonemptySessionAccess = actionAwareAccessSchema({
    effectiveMinimum: 1,
    requireRequirements: true,
  });
  schemas.DashboardActionAwareEmptySessionAccess = actionAwareAccessSchema({
    effectiveMinimum: 0,
    effectiveMaximum: 0,
    requireRequirements: false,
  });
  schemas.DashboardActionAwareSessionAccess = {
    anyOf: [
      { $ref: "#/components/schemas/DashboardActionAwareNonemptySessionAccess" },
      { $ref: "#/components/schemas/DashboardActionAwareEmptySessionAccess" },
    ],
  };
  schemas.DashboardActionAwareSession = actionAwareSessionSchema(actions);

  return [
    "# Generated from src/catalogs/dashboard-access-actions.v1.json by `npm run dashboard-actions:bundle`. Do not edit directly.\n",
    quoteExternalReferences(YAML.stringify({ components: { schemas } }, { indent: 4, lineWidth: 0 })),
  ].join("");
}

function quoteExternalReferences(value) {
  return value.replace(/^(\s*\$ref:\s+)(\.\/\S+)$/gm, '$1"$2"');
}

function actionIDArray(maxItems, minItems) {
  return {
    type: "array",
    minItems,
    maxItems,
    uniqueItems: true,
    items: { $ref: "#/components/schemas/DashboardAccessActionID" },
  };
}

function requestExperienceSchema(value, surfaces, surfaceIDs) {
  const surfaceProperties = { reports: { type: "boolean", enum: [false] } };
  for (const surface of surfaces) {
    surfaceProperties[surface.id] = surface.mandatory === true
      ? enabledRequestSurfaceReference(surface)
      : { oneOf: [{ type: "boolean" }, requestSurfaceReference(surface)] };
  }
  return {
    type: "object",
    additionalProperties: false,
    required: ["catalog_version", "action_catalog_version", "surfaces", "entry_point"],
    oneOf: entryPointBindingAlternatives(
      surfaces,
      enabledRequestSurfaceReference,
    ),
    properties: {
      catalog_version: { type: "string", enum: ["v2"] },
      action_catalog_version: { $ref: "#/components/schemas/DashboardAccessActionCatalogVersion" },
      surfaces: {
        type: "object",
        additionalProperties: false,
        minProperties: 1,
        required: surfaces.filter((surface) => surface.mandatory === true).map((surface) => surface.id),
        properties: surfaceProperties,
      },
      entry_point: { type: "string", enum: surfaceIDs },
    },
  };
}

function resolvedExperienceSchema(
  value,
  surfaces,
  surfaceIDs,
  { requirementsMayBeDisabled, bindEntryPoint },
) {
  const surfaceProperties = { reports: { type: "boolean", enum: [false] } };
  for (const surface of surfaces) {
    const enabled = resolvedSurfaceReference(surface);
    surfaceProperties[surface.id] = surface.mandatory === true && !requirementsMayBeDisabled
      ? enabled
      : { oneOf: [{ type: "boolean", enum: [false] }, enabled] };
  }
  const schema = {
    type: "object",
    additionalProperties: false,
    required: ["catalog_version", "action_catalog_version", "surfaces", "entry_point"],
    properties: {
      catalog_version: { type: "string", enum: ["v2"] },
      action_catalog_version: { $ref: "#/components/schemas/DashboardAccessActionCatalogVersion" },
      surfaces: {
        type: "object",
        additionalProperties: false,
        required: [...surfaceIDs, "reports"],
        properties: surfaceProperties,
      },
      entry_point: { type: "string", enum: surfaceIDs },
    },
  };
  if (bindEntryPoint) {
    schema.oneOf = entryPointBindingAlternatives(
      surfaces,
      resolvedSurfaceReference,
    );
  }
  return schema;
}

function requestSurfaceSchemaName(surface) {
  return `DashboardAccess${schemaNamePart(surface.id)}RequestSurface`;
}

function resolvedSurfaceSchemaName(surface) {
  return `DashboardAccess${schemaNamePart(surface.id)}ResolvedSurface`;
}

function schemaNamePart(value) {
  return value.split("_").map((part) => part[0].toUpperCase() + part.slice(1)).join("");
}

function requestSurfaceReference(surface) {
  return { $ref: `#/components/schemas/${requestSurfaceSchemaName(surface)}` };
}

function enabledRequestSurfaceReference(surface) {
  return {
    oneOf: [
      { type: "boolean", enum: [true] },
      requestSurfaceReference(surface),
    ],
  };
}

function resolvedSurfaceReference(surface) {
  return { $ref: `#/components/schemas/${resolvedSurfaceSchemaName(surface)}` };
}

function entryPointBindingAlternatives(surfaces, enabledSurfaceSchema) {
  return surfaces.map((surface) => ({
    required: ["entry_point", "surfaces"],
    properties: {
      entry_point: { type: "string", enum: [surface.id] },
      surfaces: {
        required: [surface.id],
        properties: {
          [surface.id]: enabledSurfaceSchema(surface),
        },
      },
    },
  }));
}

function requestSurfaceSchema(surface, actionsByFeature) {
  const properties = {};
  for (const feature of surface.features) {
    properties[feature.id] = requestFeatureSchema(actionsByFeature.get(`${surface.id}.${feature.id}`));
  }
  return {
    type: "object",
    additionalProperties: false,
    required: ["features"],
    properties: {
      features: featureCollectionSchema(surface, properties, (feature) =>
        enabledRequestFeatureSchema(actionsByFeature.get(`${surface.id}.${feature.id}`)), (feature) =>
        disabledRequestFeatureSchema(actionsByFeature.get(`${surface.id}.${feature.id}`))),
    },
  };
}

function enabledRequestSurfaceSchema(surface, actionsByFeature) {
  return {
    oneOf: [
      { type: "boolean", enum: [true] },
      requestSurfaceSchema(surface, actionsByFeature),
    ],
  };
}

function resolvedSurfaceSchema(surface, actionsByFeature) {
  const properties = {};
  for (const feature of surface.features) {
    properties[feature.id] = resolvedFeatureSchema(actionsByFeature.get(`${surface.id}.${feature.id}`));
  }
  return {
    type: "object",
    additionalProperties: false,
    required: ["features"],
    properties: {
      features: featureCollectionSchema(surface, properties, (feature) =>
        enabledResolvedFeatureSchema(actionsByFeature.get(`${surface.id}.${feature.id}`)), () =>
        ({ type: "boolean", enum: [false] }), true),
    },
  };
}

function featureCollectionSchema(surface, properties, enabledSchema, disabledSchema, resolved = false) {
  const mandatoryFeatureIDs = surface.features
    .filter((feature) => feature.mandatory === true)
    .map((feature) => feature.id);
  const schema = {
    type: "object",
    additionalProperties: false,
    properties,
    anyOf: surface.features.map((feature) => ({
      required: [feature.id],
      properties: { [feature.id]: enabledSchema(feature) },
    })),
  };
  if (resolved) schema.required = surface.features.map((feature) => feature.id);
  else {
    schema.minProperties = 1;
    if (mandatoryFeatureIDs.length > 0) schema.required = mandatoryFeatureIDs;
  }
  for (const feature of surface.features.filter((candidate) => candidate.mandatory === true)) {
    schema.properties[feature.id] = enabledSchema(feature);
  }
  if (surface.features.length === 1) {
    const [feature] = surface.features;
    schema.required = [feature.id];
    schema.properties[feature.id] = enabledSchema(feature);
    delete schema.anyOf;
  }

  const dependencyClauses = [];
  for (const feature of surface.features) {
    for (const dependency of feature.dependencies) {
      dependencyClauses.push({
        anyOf: [
          { not: { required: [feature.id], properties: { [feature.id]: {} } } },
          { required: [feature.id], properties: { [feature.id]: disabledSchema(feature) } },
          {
            required: [dependency],
            properties: { [dependency]: enabledSchema(surface.features.find((candidate) => candidate.id === dependency)) },
          },
        ],
      });
    }
  }
  if (dependencyClauses.length > 0) schema.allOf = dependencyClauses;
  return schema;
}

function requestFeatureSchema(actions) {
  return {
    oneOf: [
      { type: "boolean" },
      requestFeatureConfiguration(actions),
    ],
  };
}

function enabledRequestFeatureSchema(actions) {
  return {
    oneOf: [
      { type: "boolean", enum: [true] },
      visibleRequestFeatureConfiguration(actions),
    ],
  };
}

function disabledRequestFeatureSchema(actions) {
  return {
    oneOf: [
      { type: "boolean", enum: [false] },
      {
        type: "object",
        additionalProperties: false,
        required: ["actions"],
        properties: {
          actions: {
            type: "object",
            additionalProperties: false,
            required: actions.map((action) => action.id),
            properties: Object.fromEntries(actions.map((action) => [
              action.id,
              {
                allOf: [
                  { $ref: "#/components/schemas/DashboardAccessActionState" },
                  { type: "string", enum: ["disabled", "hidden"] },
                ],
              },
            ])),
          },
        },
      },
    ],
  };
}

function requestFeatureConfiguration(actions) {
  return {
    type: "object",
    additionalProperties: false,
    properties: {
      actions: {
        type: "object",
        additionalProperties: false,
        properties: Object.fromEntries(actions.map((action) => [
          action.id,
          actionStateSchema(action),
        ])),
      },
    },
  };
}

function visibleRequestFeatureConfiguration(actions) {
  const schema = requestFeatureConfiguration(actions);
  schema.anyOf = [
    { not: { required: ["actions"], properties: { actions: {} } } },
    { properties: { actions: { maxProperties: 0 } } },
    ...actions.map((action) => ({
      properties: {
        actions: {
          required: [action.id],
          properties: {
            [action.id]: { enum: visibleStates(action) },
          },
        },
      },
    })),
  ];
  return schema;
}

function resolvedFeatureSchema(actions) {
  return {
    oneOf: [
      { type: "boolean", enum: [false] },
      resolvedFeatureConfiguration(actions, false),
    ],
  };
}

function enabledResolvedFeatureSchema(actions) {
  return resolvedFeatureConfiguration(actions, true);
}

function resolvedFeatureConfiguration(actions, visible) {
  const actionProperties = Object.fromEntries(actions.map((action) => [
    action.id,
    actionStateSchema(action),
  ]));
  const schema = {
    type: "object",
    additionalProperties: false,
    required: ["actions"],
    properties: {
      actions: {
        type: "object",
        additionalProperties: false,
        required: actions.map((action) => action.id),
        properties: actionProperties,
      },
    },
  };
  if (visible && actions.length === 1) {
    const [action] = actions;
    schema.properties.actions.properties[action.id] = {
      ...schema.properties.actions.properties[action.id],
      enum: visibleStates(action),
    };
  } else if (visible) {
    schema.properties.actions.anyOf = actions.map((action) => ({
      properties: { [action.id]: { enum: visibleStates(action) } },
    }));
  }
  return schema;
}

function actionStateSchema(action) {
  return {
    allOf: [
      { $ref: "#/components/schemas/DashboardAccessActionState" },
      { type: "string", enum: action.supported_states },
    ],
    description: action.description,
  };
}

function visibleStates(action) {
  return action.risk === "write" ? ["enabled", "read_only"] : ["enabled"];
}

function actionAwareAccessSchema({ effectiveMinimum, effectiveMaximum, requireRequirements }) {
  const effectiveActionIDs = {
    allOf: [
      { $ref: "#/components/schemas/DashboardAccessEffectiveActionIDs" },
      { minItems: effectiveMinimum },
    ],
  };
  if (effectiveMaximum !== undefined) {
    effectiveActionIDs.allOf.push({ maxItems: effectiveMaximum });
  }
  const constraints = [
    {
      set: {
        left: "/effective_action_ids",
        relation: "subset-of",
        right: "/requested_action_ids",
      },
    },
  ];
  if (requireRequirements) {
    constraints.push({
      implies: {
        when: { path: "/effective_action_ids", state: "present" },
        then: { all: [{ path: "/effective_action_ids", contains: "requirements.view" }] },
      },
    });
  }
  return {
    type: "object",
    additionalProperties: false,
    required: [
      "profile",
      "requested_capabilities",
      "effective_capabilities",
      "action_catalog_version",
      "requested_action_ids",
      "effective_action_ids",
    ],
    properties: {
      profile: { type: "string", enum: ["full_child_app_operator"] },
      requested_capabilities: { $ref: "./dashboard-access.yml#/components/schemas/DashboardFullOperatorReadCapabilities" },
      effective_capabilities: { $ref: "./dashboard-access.yml#/components/schemas/DashboardFullOperatorReadCapabilities" },
      action_catalog_version: { $ref: "#/components/schemas/DashboardAccessActionCatalogVersion" },
      requested_action_ids: { $ref: "#/components/schemas/DashboardAccessRequestedActionIDs" },
      effective_action_ids: effectiveActionIDs,
    },
    "x-simile-constraints": constraints,
  };
}

function actionAwareSessionSchema(actions) {
  const constraints = [
    {
      ordered: {
        paths: ["/created_at", "/ready_at", "/activated_at", "/last_active_at", "/expires_at"],
      },
    },
    {
      lifecycle: {
        state: "/status",
        "created-at": "/created_at",
        transitions: [
          { from: "created", to: "ready", at: "/ready_at" },
          { from: "ready", to: "active", at: "/activated_at" },
          { from: "active", to: "ended", at: "/ended_at" },
          { from: ["created", "ready", "active"], to: "revoked", at: "/revoked_at" },
          { from: ["created", "ready", "active"], to: "expired", at: "/expired_at" },
        ],
      },
    },
    {
      implies: {
        when: { path: "/status", equals: "active" },
        then: { all: [{ path: "/last_active_at", state: "non-null" }] },
      },
    },
    {
      implies: {
        when: { path: "/activated_at", state: "non-null" },
        then: { all: [{ path: "/last_active_at", state: "non-null" }] },
      },
    },
    {
      implies: {
        when: { path: "/experience_catalog_version", equals: "v2" },
        then: {
          all: [
            { path: "/access/action_catalog_version", equals: "v1" },
            { path: "/resolved_experience/catalog_version", equals: "v2" },
            { path: "/resolved_experience/action_catalog_version", equals: "v1" },
          ],
        },
      },
    },
  ];
  for (const action of actions) {
    const statePath = `/resolved_experience/surfaces/${action.surface}/features/${action.feature}/actions/${escapePointer(action.id)}`;
    for (const state of visibleStates(action)) {
      constraints.push({
        implies: {
          when: {
            path: statePath,
            equals: state,
          },
          then: {
            all: [
              { path: "/access/requested_action_ids", contains: action.id },
              { path: "/access/effective_action_ids", contains: action.id },
            ],
          },
        },
      });
    }
    if (action.risk === "read") {
      constraints.push({
        implies: {
          when: { path: "/access/effective_action_ids", contains: action.id },
          then: { all: [{ path: statePath, equals: "enabled" }] },
        },
      });
    }
  }
  return {
    type: "object",
    additionalProperties: false,
    required: [
      "id", "issuer_app_id", "subject_app_id", "principal", "status", "access",
      "experience_catalog_version", "resolved_experience", "created_at", "expires_at",
      "inactivity_timeout",
    ],
    properties: {
      id: { $ref: "./dashboard-access.yml#/components/schemas/DashboardSessionID" },
      issuer_app_id: {
        type: "string",
        pattern: "^app_[A-Za-z0-9]+$",
        description: "Parent application whose credential issued the session.",
      },
      subject_app_id: {
        type: "string",
        pattern: "^app_[A-Za-z0-9]+$",
        description: "Child application selected by Inttegro-App-ID and bound to the session.",
      },
      principal: { $ref: "./dashboard-access.yml#/components/schemas/DashboardAccessPrincipal" },
      status: { $ref: "./dashboard-access.yml#/components/schemas/DashboardSessionStatus" },
      experience_catalog_version: { type: "string", enum: ["v2"] },
      access: { $ref: "#/components/schemas/DashboardActionAwareSessionAccess" },
      resolved_experience: { $ref: "#/components/schemas/ResolvedDashboardActionAwareExperience" },
      created_at: { type: "string", format: "date-time" },
      ready_at: { type: "string", format: "date-time" },
      activated_at: { type: "string", format: "date-time" },
      last_active_at: {
        type: "string",
        format: "date-time",
        description: "Last visible activity time. Present once the session has activated and retained after a terminal transition.",
      },
      ended_at: { type: "string", format: "date-time" },
      revoked_at: { type: "string", format: "date-time" },
      expired_at: { type: "string", format: "date-time" },
      expires_at: { type: "string", format: "date-time" },
      inactivity_timeout: { type: "integer", minimum: 60, maximum: 3600 },
    },
    allOf: [
      {
        oneOf: [
          {
            required: ["status", "access", "resolved_experience"],
            properties: {
              status: { type: "string", enum: ["created", "ready", "active"] },
              access: { $ref: "#/components/schemas/DashboardActionAwareNonemptySessionAccess" },
              resolved_experience: { $ref: "#/components/schemas/ResolvedDashboardActiveActionAwareExperience" },
            },
          },
          {
            required: ["status", "resolved_experience"],
            properties: {
              status: { type: "string", enum: ["ended", "expired", "revoked"] },
              resolved_experience: { $ref: "#/components/schemas/ResolvedDashboardTerminalActionAwareExperience" },
            },
          },
        ],
      },
    ],
    "x-simile-constraints": constraints,
  };
}

function groupActions(actions) {
  const groups = new Map();
  for (const action of actions) {
    const key = `${action.surface}.${action.feature}`;
    const group = groups.get(key) ?? [];
    group.push(action);
    groups.set(key, group);
  }
  for (const group of groups.values()) group.sort((left, right) => left.id.localeCompare(right.id));
  return groups;
}

function escapePointer(value) {
  return value.replaceAll("~", "~0").replaceAll("/", "~1");
}
