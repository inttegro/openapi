import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import YAML from "yaml";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(scriptDir, "..");
const catalogPath = resolve(rootDir, "src/catalogs/dashboard-access-controls.json");
const outputPath = resolve(rootDir, "src/resources/dashboard-access-controls.generated.yml");
const catalog = JSON.parse(readFileSync(catalogPath, "utf8"));

validateCatalog(catalog);
const generated = renderCatalog(catalog);

if (process.argv.includes("--check")) {
  assert.equal(
    readFileSync(outputPath, "utf8"),
    generated,
    "dashboard access control schemas are stale; run npm run dashboard-controls:bundle",
  );
  console.log("Dashboard Access control schemas match the public catalog");
} else {
  writeFileSync(outputPath, generated);
  console.log(`Generated ${outputPath}`);
}

function validateCatalog(value) {
  assert.deepEqual(Object.keys(value).sort(), ["controls", "surfaces"]);
  assert.ok(Array.isArray(value.controls) && value.controls.length > 0);
  assert.ok(Array.isArray(value.surfaces) && value.surfaces.length > 0);

  const controlIDs = new Set();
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

  for (const control of value.controls) {
    assert.deepEqual(
      Object.keys(control).sort(),
      ["confirmation", "description", "feature", "id", "risk", "summary", "supported_states", "surface"],
      `control ${control.id ?? "<missing>"} contains private or unsupported fields`,
    );
    assert.match(control.id, /^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$/);
    assert.ok(!controlIDs.has(control.id), `duplicate control ${control.id}`);
    controlIDs.add(control.id);
    assert.ok(features.has(`${control.surface}.${control.feature}`),
      `control ${control.id} belongs to unknown feature ${control.surface}.${control.feature}`);
    assert.ok(control.risk === "read" || control.risk === "write", `control ${control.id} has invalid risk`);
    assert.equal(typeof control.summary, "string");
    assert.ok(control.summary.trim().length > 0, `control ${control.id} needs a summary`);
    assert.equal(typeof control.description, "string");
    assert.ok(control.description.trim().length > 0, `control ${control.id} needs a description`);
    assert.equal(typeof control.confirmation, "string");
    const expectedStates = control.risk === "read"
      ? ["enabled", "disabled", "hidden"]
      : ["enabled", "read_only", "disabled", "hidden"];
    assert.deepEqual(control.supported_states, expectedStates,
      `control ${control.id} must use the canonical ${control.risk} state order`);
  }

  const controlsByFeature = groupControls(value.controls);
  for (const key of features.keys()) {
    assert.ok(controlsByFeature.get(key)?.length > 0, `feature ${key} has no public controls`);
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
  const controls = [...value.controls].sort((left, right) => left.id.localeCompare(right.id));
  const surfaces = value.surfaces;
  const controlsByFeature = groupControls(controls);
  const controlIDs = controls.map((control) => control.id);
  const readControlIDs = controls.filter((control) => control.risk === "read").map((control) => control.id);
  const surfaceIDs = surfaces.map((surface) => surface.id);
  const schemas = {
    DashboardAccessControlState: {
      type: "string",
      enum: ["enabled", "read_only", "disabled", "hidden"],
      description: "Presentation and invocation state selected for one public dashboard control. read_only is valid only for write controls and never admits the write.",
    },
    DashboardAccessControlID: {
      type: "string",
      enum: controlIDs,
      description: "Stable public Merx control identifier. It describes user intent and never exposes a service, route, or implementation operation.",
    },
    DashboardAccessControlIDs: {
      type: "array",
      maxItems: controlIDs.length,
      uniqueItems: true,
      items: { $ref: "#/components/schemas/DashboardAccessControlID" },
      description: "Canonical lexically sorted set of stable public Merx control identifiers.",
    },
    DashboardAccessReadControlID: {
      type: "string",
      enum: readControlIDs,
      description: "Stable public read control that can be admitted without an operator profile.",
    },
  };
  for (const surface of surfaces) {
    schemas[requestSurfaceSchemaName(surface)] = requestSurfaceSchema(surface, controlsByFeature);
    schemas[resolvedSurfaceSchemaName(surface)] = resolvedSurfaceSchema(surface, controlsByFeature);
  }

  schemas.DashboardAccessExperience = requestExperienceSchema(surfaces, surfaceIDs);
  schemas.ResolvedDashboardActiveExperience = resolvedExperienceSchema(
    surfaces,
    surfaceIDs,
    { requirementsMayBeDisabled: false, bindEntryPoint: true },
  );
  schemas.ResolvedDashboardTerminalExperience = resolvedExperienceSchema(
    surfaces,
    surfaceIDs,
    { requirementsMayBeDisabled: true, bindEntryPoint: false },
  );
  schemas.ResolvedDashboardExperience = {
    anyOf: [
      { $ref: "#/components/schemas/ResolvedDashboardActiveExperience" },
      { $ref: "#/components/schemas/ResolvedDashboardTerminalExperience" },
    ],
  };

  return [
    "# Generated from src/catalogs/dashboard-access-controls.json by `npm run dashboard-controls:bundle`. Do not edit directly.\n",
    quoteExternalReferences(YAML.stringify({ components: { schemas } }, { indent: 4, lineWidth: 0 })),
  ].join("");
}

function quoteExternalReferences(value) {
  return value.replace(/^(\s*\$ref:\s+)(\.\/\S+)$/gm, '$1"$2"');
}

function requestExperienceSchema(surfaces, surfaceIDs) {
  const surfaceProperties = {};
  for (const surface of surfaces) {
    surfaceProperties[surface.id] = surface.mandatory === true
      ? enabledRequestSurfaceReference(surface)
      : { oneOf: [{ type: "boolean" }, requestSurfaceReference(surface)] };
  }
  return {
    type: "object",
    additionalProperties: false,
    required: ["surfaces", "entry_point"],
    description: "Unversioned hosted Merx experience. Boolean shorthand selects safe defaults; feature objects select stable public control states without exposing private execution topology.",
    oneOf: entryPointBindingAlternatives(surfaces, enabledRequestSurfaceReference),
    properties: {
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
  surfaces,
  surfaceIDs,
  { requirementsMayBeDisabled, bindEntryPoint },
) {
  const surfaceProperties = {};
  for (const surface of surfaces) {
    const enabled = resolvedSurfaceReference(surface);
    surfaceProperties[surface.id] = surface.mandatory === true && !requirementsMayBeDisabled
      ? enabled
      : { oneOf: [{ type: "boolean", enum: [false] }, enabled] };
  }
  const schema = {
    type: "object",
    additionalProperties: false,
    required: ["surfaces", "entry_point"],
    description: "Fully resolved public experience. Every surface, feature, and public control is explicit.",
    properties: {
      surfaces: {
        type: "object",
        additionalProperties: false,
        required: surfaceIDs,
        properties: surfaceProperties,
      },
      entry_point: { type: "string", enum: surfaceIDs },
    },
  };
  if (bindEntryPoint) {
    schema.oneOf = entryPointBindingAlternatives(surfaces, resolvedSurfaceReference);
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
        type: "object",
        additionalProperties: false,
        required: [surface.id],
        properties: Object.fromEntries(surfaces.map((candidate) => [
          candidate.id,
          candidate.id === surface.id ? enabledSurfaceSchema(candidate) : {},
        ])),
      },
    },
  }));
}

function requestSurfaceSchema(surface, controlsByFeature) {
  const properties = {};
  for (const feature of surface.features) {
    properties[feature.id] = requestFeatureSchema(controlsByFeature.get(`${surface.id}.${feature.id}`));
  }
  return {
    type: "object",
    additionalProperties: false,
    required: ["features"],
    properties: {
      features: featureCollectionSchema(surface, properties, (feature) =>
        enabledRequestFeatureSchema(controlsByFeature.get(`${surface.id}.${feature.id}`)), (feature) =>
        disabledRequestFeatureSchema(controlsByFeature.get(`${surface.id}.${feature.id}`))),
    },
  };
}

function resolvedSurfaceSchema(surface, controlsByFeature) {
  const properties = {};
  for (const feature of surface.features) {
    properties[feature.id] = resolvedFeatureSchema(controlsByFeature.get(`${surface.id}.${feature.id}`));
  }
  return {
    type: "object",
    additionalProperties: false,
    required: ["features"],
    properties: {
      features: featureCollectionSchema(surface, properties, (feature) =>
        enabledResolvedFeatureSchema(controlsByFeature.get(`${surface.id}.${feature.id}`)), () =>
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

function requestFeatureSchema(controls) {
  return {
    oneOf: [
      { type: "boolean" },
      requestFeatureConfiguration(controls),
    ],
  };
}

function enabledRequestFeatureSchema(controls) {
  return {
    oneOf: [
      { type: "boolean", enum: [true] },
      visibleRequestFeatureConfiguration(controls),
    ],
  };
}

function disabledRequestFeatureSchema(controls) {
  return {
    oneOf: [
      { type: "boolean", enum: [false] },
      disabledRequestFeatureConfiguration(controls),
    ],
  };
}

function requestFeatureConfiguration(controls) {
  return {
    type: "object",
    additionalProperties: false,
    required: ["controls"],
    properties: {
      controls: {
        type: "object",
        additionalProperties: false,
        minProperties: 1,
        properties: Object.fromEntries(controls.map((control) => [
          control.id,
          controlStateSchema(control),
        ])),
      },
    },
  };
}

function visibleRequestFeatureConfiguration(controls) {
  const schema = requestFeatureConfiguration(controls);
  const visibility = controls.map((control) => ({
    required: [control.id],
    properties: {
      [control.id]: { enum: visibleStates(control) },
    },
  }));
  if (visibility.length === 1) Object.assign(schema.properties.controls, visibility[0]);
  else schema.properties.controls.anyOf = visibility;
  return schema;
}

function disabledRequestFeatureConfiguration(controls) {
  const schema = requestFeatureConfiguration(controls);
  schema.properties.controls.properties = Object.fromEntries(controls.map((control) => [
    control.id,
    { enum: ["disabled", "hidden"] },
  ]));
  return schema;
}

function resolvedFeatureSchema(controls) {
  return {
    oneOf: [
      { type: "boolean", enum: [false] },
      resolvedFeatureConfiguration(controls, false),
    ],
  };
}

function enabledResolvedFeatureSchema(controls) {
  return resolvedFeatureConfiguration(controls, true);
}

function resolvedFeatureConfiguration(controls, visible) {
  const controlProperties = Object.fromEntries(controls.map((control) => [
    control.id,
    controlStateSchema(control),
  ]));
  const schema = {
    type: "object",
    additionalProperties: false,
    required: ["controls"],
    properties: {
      controls: {
        type: "object",
        additionalProperties: false,
        required: controls.map((control) => control.id),
        properties: controlProperties,
      },
    },
  };
  if (visible && controls.length === 1) {
    const [control] = controls;
    schema.properties.controls.properties[control.id] = {
      ...schema.properties.controls.properties[control.id],
      enum: visibleStates(control),
    };
  } else if (visible) {
    const visibility = controls.map((control) => ({
      required: [control.id],
      properties: { [control.id]: { enum: visibleStates(control) } },
    }));
    schema.properties.controls.anyOf = visibility;
  }
  return schema;
}

function controlStateSchema(control) {
  return {
    allOf: [
      { $ref: "#/components/schemas/DashboardAccessControlState" },
      { type: "string", enum: control.supported_states },
    ],
    description: control.description,
  };
}

function visibleStates(control) {
  return control.risk === "write" ? ["enabled", "read_only"] : ["enabled"];
}

function groupControls(controls) {
  const groups = new Map();
  for (const control of controls) {
    const key = `${control.surface}.${control.feature}`;
    const group = groups.get(key) ?? [];
    group.push(control);
    groups.set(key, group);
  }
  for (const group of groups.values()) group.sort((left, right) => left.id.localeCompare(right.id));
  return groups;
}
