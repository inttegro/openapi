import assert from "node:assert/strict";
import YAML from "yaml";

import {
  applicationContextExcludedPaths,
  applicationContextPaths,
  requiredApplicationContextPaths,
} from "./application-context-contract.mjs";

const methods = new Set(["get", "post", "put", "patch", "delete"]);
const directErrorSchemas = new Set([
  "#/components/schemas/Error",
  "#/components/schemas/FileApiError",
]);

export function applyApplicationContextContract(source) {
  const document = YAML.parseDocument(source, { keepSourceTokens: true });
  const paths = document.get("paths", true);
  const publicPaths = new Set(paths.items.map((pair) => pair.key.value));
  assertPartition(publicPaths);

  for (const path of applicationContextPaths) {
    const pathItem = paths.get(path, true);
    const operations = pathItem.items.filter((pair) => methods.has(pair.key.value));
    assert.equal(operations.length, 1, `${path} must have exactly one public operation`);
    addApplicationContextParameter(document, pathItem, path);
    addApplicationContextResponse(document, operations[0].value, path, 403, "application_context_forbidden");
    addApplicationContextResponse(document, operations[0].value, path, 503, "application_context_unavailable");
  }

  // Why: Dashboard Access shares reviewed source response components, but the
  // application-context overlay must clone each 403/503 per operation. Those
  // four source-only components have no remaining bundled reference afterward.
  const responses = document.getIn(["components", "responses"], true);
  for (const name of [
    "DashboardAccessAuthorizationDenied",
    "DashboardAccessReadUnavailable",
    "DashboardAccessSessionUnavailable",
    "DashboardAccessLaunchUnavailable",
  ]) {
    responses?.delete(name);
  }

  return document.toString({ indent: 4, lineWidth: 0, flowCollectionPadding: false });
}

function assertPartition(publicPaths) {
  const reviewed = new Set([...applicationContextPaths, ...applicationContextExcludedPaths]);
  assert.equal(applicationContextPaths.size, 118, "delegated public operation inventory changed");
  assert.equal(applicationContextExcludedPaths.size, 24, "excluded public operation inventory changed");
  assert.equal(reviewed.size, 142, "application-context partition overlaps");
  assert.deepEqual([...publicPaths].sort(), [...reviewed].sort(), "public operation inventory is not exactly partitioned");
}

function addApplicationContextParameter(document, pathItem, path) {
  const parameters = pathItem.get("parameters", true) ?? document.createNode([]);
  const required = requiredApplicationContextPaths.has(path);
  const reference = required
    ? "#/components/parameters/DashboardAccessApplicationContextAppID"
    : "#/components/parameters/ApplicationContextAppID";
  assert.equal(
    parameters.items.some((item) => [
      "#/components/parameters/ApplicationContextAppID",
      "#/components/parameters/DashboardAccessApplicationContextAppID",
    ].includes(item.get("$ref"))),
    false,
    "application-context parameter was applied twice",
  );
  parameters.add(document.createNode({ $ref: reference }));
  if (!pathItem.has("parameters")) pathItem.set("parameters", parameters);
}

function addApplicationContextResponse(document, operation, path, status, code) {
  const responses = operation.get("responses", true);
  assert.ok(responses, "delegated operation is missing responses");
  let existing = responses.get(String(status), true);
  const responseReference = existing?.get?.("$ref");
  if (typeof responseReference === "string") {
    existing = document.createNode(localResponse(document, responseReference).toJSON());
    responses.set(String(status), existing);
  }
  const media = existing?.getIn(["content", "application/json"], true);
  const existingSchema = media?.get("schema", true);
  if (existing) assert.ok(existingSchema, `existing ${status} response has no JSON schema`);
  const authSchema = operation.getIn(["responses", "401", "content", "application/json", "schema"], true);
  const familySchema = existingSchema ?? authSchema ?? firstErrorSchema(responses);
  assert.ok(familySchema, `${path} has no JSON error schema from which to derive its response family`);
  const family = errorFamily(document, familySchema);
  if (existing) {
    assert.equal(schemaMentionsCode(existingSchema, code), false, `${status} response already admits ${code}`);
    const choice = document.createNode({ oneOf: [] });
    choice.get("oneOf", true).add(existingSchema);
    choice.get("oneOf", true).add(document.createNode(exactSchema(family, applicationContextErrorTuple(code))));
    media.set("schema", choice);
    addExactExample(document, existing, code, family);
    return;
  }

  const response = document.createNode({
    description: code === "application_context_forbidden"
      ? "Application context is not authorized"
      : "Application context authorization is temporarily unavailable",
    headers: {
      "X-Request-Id": { $ref: "#/components/headers/RequestId" },
    },
    content: {
      "application/json": {
        schema: exactSchema(family, applicationContextErrorTuple(code)),
        examples: {
          [code]: { value: exampleBody(code, family) },
        },
      },
    },
  });
  responses.set(String(status), response);
}

function localResponse(document, reference) {
  const prefix = "#/components/responses/";
  assert.ok(reference.startsWith(prefix), `unsupported response reference ${reference}`);
  const response = document.getIn(["components", "responses", reference.slice(prefix.length)], true);
  assert.ok(response, `missing response ${reference}`);
  return response;
}

function firstErrorSchema(responses) {
  for (const pair of responses.items) {
    if (Number(pair.key.value) < 400) continue;
    const schema = pair.value.getIn?.(["content", "application/json", "schema"], true);
    if (schema) return schema;
  }
  return undefined;
}

function errorFamily(document, schema) {
  return rootErrorFamily(document, schema, new Set());
}

function rootErrorFamily(document, schema, seen) {
  const reference = schema.get?.("$ref");
  if (typeof reference === "string") {
    if (directErrorSchemas.has(reference)) return { reference, direct: true };
    if (seen.has(reference)) throw new Error(`cyclic error schema reference ${reference}`);

    seen.add(reference);
    const resolved = localSchema(document, reference);
    const base = resolved.getIn?.(["allOf", 0], true);
    // Why: operation-specific authentication envelopes narrow the same public
    // wrapper used by the rest of the API. Application-context errors are a
    // sibling outcome, so deriving the root structurally avoids composing an
    // exact tuple with an incompatible operation-specific code enum.
    if (base) return rootErrorFamily(document, base, seen);
    return { reference, direct: false };
  }

  const base = schema.getIn?.(["allOf", 0], true);
  assert.ok(base, "error schema is missing its base reference");
  return rootErrorFamily(document, base, seen);
}

function localSchema(document, reference) {
  const prefix = "#/components/schemas/";
  assert.ok(reference.startsWith(prefix), `unsupported error schema reference ${reference}`);
  const schema = document.getIn(["components", "schemas", reference.slice(prefix.length)], true);
  assert.ok(schema, `missing error schema ${reference}`);
  return schema;
}

function exactSchema(family, tuple) {
  const unavailable = tuple.properties.code.enum[0] === "application_context_unavailable";
  const name = unavailable ? "ApplicationContextUnavailableError" : "ApplicationContextForbiddenError";
  return {
    $ref: `#/components/schemas/${family.direct ? name : `${name}Envelope`}`,
  };
}

function schemaMentionsCode(schema, code) {
  return JSON.stringify(schema.toJSON()).includes(`"${code}"`);
}

function addExactExample(document, response, code, family) {
  const media = response.getIn(["content", "application/json"], true);
  let examples = media.get("examples", true);
  if (!examples) {
    examples = document.createNode({});
    media.set("examples", examples);
  }
  examples.set(code, document.createNode({ value: exampleBody(code, family) }));
}

export function applicationContextErrorTuple(code) {
  const unavailable = code === "application_context_unavailable";
  const message = unavailable
    ? "application context authorization is temporarily unavailable"
    : "application context is not authorized";
  const detail = unavailable
    ? "retry the same request later"
    : "the requested application context could not be authorized";
  return {
    type: "object",
    additionalProperties: false,
    required: ["message", "detail", "cause", "code", "fix_code", "type", "url"],
    properties: {
      message: { enum: [message] },
      detail: { enum: [detail] },
      cause: { enum: [unavailable ? "service_unavailable" : "authorization_failed"] },
      code: { enum: [code] },
      fix_code: { enum: [unavailable ? "repeat_same_request" : "use_authorized_credentials"] },
      type: { enum: [unavailable ? "transient_error" : "authorization_error"] },
      url: { enum: [unavailable
        ? "https://studio.inttegro.com/e/t-transient_error"
        : "https://studio.inttegro.com/e/c-authorization_failed"] },
    },
  };
}

function exampleBody(code, family) {
  const error = Object.fromEntries(
    Object.entries(applicationContextErrorTuple(code).properties).map(([name, schema]) => [name, schema.enum[0]]),
  );
  return family.direct ? error : { error };
}
