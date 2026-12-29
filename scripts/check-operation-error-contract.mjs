import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import YAML from "yaml";

import {
  operationErrorCodes,
  operationErrorTupleDefaults,
  operationErrorTupleOverrides,
} from "./operation-error-codes.mjs";
import { applicationContextPaths } from "./application-context-contract.mjs";
import { applicationContextErrorTuple } from "./apply-application-context-contract.mjs";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const openapiDir = resolve(scriptDir, "..");
const specificationPath = resolve(openapiDir, "commerce.yml");
const simile = process.env.SIMILE_BIN ?? resolve(openapiDir, "../simile/target/debug/simile");
const document = YAML.parse(readFileSync(specificationPath, "utf8"));
const expectedOperationErrorCodes = operationErrorInventory(document);
const methods = new Set(["get", "post", "put", "patch", "delete"]);
const directErrorSchemas = new Set(["#/components/schemas/Error", "#/components/schemas/FileApiError"]);
const supportedErrorSchemas = new Set([
  ...directErrorSchemas,
  "#/components/schemas/ErrorEnvelope",
  "#/components/schemas/CheckoutOrderErrorResponse",
  "#/components/schemas/OrderErrorResponse",
  "#/components/schemas/OrderDocumentDeliveryErrorResponse",
  "#/components/schemas/UploadRequestValidationErrorResponse",
]);

if (!existsSync(simile)) {
  throw new Error(`Simile binary not found at ${simile}; set SIMILE_BIN to override it`);
}

const operationLocations = new Map();
let statusCount = 0;
for (const [pathName, pathItem] of Object.entries(document.paths)) {
  for (const [method, operation] of Object.entries(pathItem)) {
    if (!methods.has(method)) continue;
    const operationId = operation.operationId;
    assert.ok(operationId, `${method.toUpperCase()} ${pathName} is missing operationId`);
    assert.ok(!operationLocations.has(operationId), `duplicate operationId ${operationId}`);
    operationLocations.set(operationId, { method, pathName });

    const expectedStatuses = expectedOperationErrorCodes[operationId];
    assert.ok(expectedStatuses, `${operationId} has no audited error-code inventory`);
    const actualStatuses = Object.entries(operation.responses ?? {})
      .filter(([status, response]) => Number(status) >= 400 &&
        resolveLocalResponse(response, operationId, status)?.content?.["application/json"]?.schema)
      .map(([status]) => status);
    assert.deepEqual(
      actualStatuses,
      Object.keys(expectedStatuses),
      `${operationId} error status inventory drifted`,
    );

    for (const status of actualStatuses) {
      const schema = responseSchema(operationId, status);
      const expectedCodes = expectedStatuses[status];
      const branches = operationErrorBranches(operationId, status, schema);
      const families = new Set(branches.map(({ family }) => family));
      assert.equal(families.size, 1, `${operationId} ${status} mixes direct and enveloped error families`);
      const family = branches[0].family;
      const tupleVariants = family === "upload"
        ? undefined
        : branches.flatMap(({ tupleVariants: variants }) => variants);
      const actualCodes = family === "upload"
        ? branches.flatMap(({ codes }) => codes)
        : [...new Set(tupleVariants?.flatMap((variant) => variant.properties?.code?.enum ?? []))].sort();
      assert.ok(Array.isArray(actualCodes) && actualCodes.length > 0, `${operationId} ${status} has no code enum`);
      assert.deepEqual(actualCodes, expectedCodes, `${operationId} ${status} error codes drifted`);
      assert.deepEqual(actualCodes, [...actualCodes].sort(), `${operationId} ${status} codes must remain sorted`);
      assert.equal(new Set(actualCodes).size, actualCodes.length, `${operationId} ${status} repeats an error code`);
      for (const code of actualCodes) {
        assert.ok(document.components.schemas.ErrorCode.enum.includes(code), `${operationId} ${status} uses unknown ${code}`);
      }
      if (family !== "upload") {
        assert.ok(Array.isArray(tupleVariants) && tupleVariants.length > 0, `${operationId} ${status} has no error tuples`);
        const normalizedTupleVariants = structuredClone(tupleVariants);
        normalizedTupleVariants.forEach((variant) => delete variant.additionalProperties);
        const expectedTupleVariants = selectTupleVariants(operationId, status, expectedCodes);
        expectedTupleVariants.forEach((variant) => delete variant.additionalProperties);
        assert.deepEqual(
          sortTupleVariants(normalizedTupleVariants),
          sortTupleVariants(expectedTupleVariants),
          `${operationId} ${status} tuple constructors drifted`,
        );
      }
      statusCount += 1;
    }
  }
}

assert.deepEqual(
  [...operationLocations.keys()].sort(),
  Object.keys(expectedOperationErrorCodes).sort(),
  "operation error inventory contains missing or obsolete operations",
);
assert.equal(operationLocations.size, 153, "public operation inventory changed");
assert.equal(
  statusCount,
  Object.values(expectedOperationErrorCodes).reduce(
    (count, statuses) => count + Object.keys(statuses).length,
    0,
  ),
  "public operation/status error inventory changed",
);

for (const [key, overrides] of Object.entries(operationErrorTupleOverrides)) {
  const split = key.lastIndexOf(":");
  const operationId = key.slice(0, split);
  const status = key.slice(split + 1);
  assert.ok(expectedOperationErrorCodes[operationId]?.[status], `tuple override ${key} targets no public error response`);
  for (const [code, tuple] of Object.entries(overrides)) {
    assert.ok(expectedOperationErrorCodes[operationId][status].includes(code), `tuple override ${key} targets absent ${code}`);
    assert.ok(tupleExists(code, tuple), `tuple override ${key}.${code} is not globally public`);
  }
}
for (const [code, tuple] of Object.entries(operationErrorTupleDefaults)) {
  assert.ok(tupleExists(code, tuple), `default tuple override for ${code} is not globally public`);
}

// Why: exercising every wrapper family proves that the overlay reaches the actual code field,
// rather than merely looking correct in YAML while Simile synthesizes through the shared schema.
const representativeCases = [
  ["initiateOTP", "400"],
  ["lookupDashboardProfile", "404"],
  ["archiveDashboardProfile", "409"],
  ["createCustomer", "400"],
  ["payCheckout", "400"],
  ["confirmPayment", "409"],
  ["sendOrderInvoice", "400"],
  ["createFile", "400"],
  ["fulfillUploadRequest", "400"],
  // Why: this provider-authored application-context example exercises the exact
  // sibling branch added beside a payment-method-settings-specific envelope.
  ["setPaymentMethodSettings", "403", "application_context_forbidden"],
];
const work = mkdtempSync(resolve(tmpdir(), "commerce-operation-errors-"));
try {
  const projected = projectedContract();
  const contractPath = resolve(work, "operation-errors.yml");
  writeFileSync(contractPath, YAML.stringify(projected));
  runSimile([
    "compile",
    contractPath,
    "--artifact",
    resolve(work, "operation-errors.simile"),
    "--heuristics",
    "off",
    "--output",
    "json",
  ]);

  representativeCases.forEach(([operationId, status, exactExample], index) => {
    const syntheticOperationId = `simileOperationError${index}`;
    const result = runSimile([
      "run",
      contractPath,
      "--operation-id",
      syntheticOperationId,
      "--outcome",
      "witness",
      "--heuristics",
      "off",
      "--output",
      "json",
    ]);
    const sound = JSON.parse(result.stdout);
    const allowed = expectedOperationErrorCodes[operationId][status];
    const branches = operationErrorBranches(operationId, status, responseSchema(operationId, status));
    const family = branches[0].family;
    const soundCode = family === "direct" ? sound.code : sound.error.code;
    assert.ok(allowed.includes(soundCode), `Simile synthesized ${soundCode} for ${operationId} ${status}`);
    if (exactExample) {
      assert.deepEqual(
        sound,
        responseExample(operationId, status, exactExample),
        `${operationId} ${status} did not preserve its provider-authored ${exactExample} example`,
      );
    }

    const soundPath = writeRequest(`sound-${index}`, sound);
    runSimile([
      "run",
      contractPath,
      "--operation-id",
      syntheticOperationId,
      "--request",
      soundPath,
      "--outcome",
      "witness",
      "--output",
      "json",
    ], `${operationId} ${status} rejected its synthesized sound payload`);

    const unsound = unsoundPayload(sound, family, allowed);
    const unsoundPath = writeRequest(`unsound-${index}`, unsound);
    runSimile([
      "run",
      contractPath,
      "--operation-id",
      syntheticOperationId,
      "--request",
      unsoundPath,
      "--outcome",
      "witness",
      "--output",
      "json",
    ], `${operationId} ${status} accepted an operation-inapplicable error`, false);
  });

  console.log(
    `Operation error contract verified: ${operationLocations.size} operations, ` +
      `${statusCount} statuses, ${representativeCases.length} wrapper families synthesized`,
  );
} finally {
  rmSync(work, { recursive: true, force: true });
}

function projectedContract() {
  const paths = {};
  representativeCases.forEach(([operationId, status, exactExample], index) => {
    const sourceSchema = responseSchema(operationId, status);
    const branches = operationErrorBranches(operationId, status, sourceSchema);
    const family = branches[0].family;
    // Why: the full upload-attempt snapshot has its own large lifecycle search space; this
    // projection isolates the error-code relationship so a synthesis failure cannot be
    // mistaken for evidence about the operation-specific enum.
    const schema = family === "upload"
      ? uploadValidationErrorProjection(sourceSchema)
      : structuredClone(sourceSchema);
    const witness = exactExample
      ? responseExample(operationId, status, exactExample)
      : operationErrorWitness(operationId, status, family);
    paths[`/__simile_operation_error/${index}`] = {
      post: {
        operationId: `simileOperationError${index}`,
        requestBody: {
          required: true,
          content: { "application/json": { schema } },
        },
        responses: {
          "200": {
            description: "Synthetic operation-specific error response",
            content: {
              "application/json": {
                schema,
                // Why: exact coherent tuples exercise each wrapper without relying on finite
                // search through the global Error union, which is orthogonal to this projection.
                examples: { witness: { value: witness } },
              },
            },
          },
        },
      },
    };
  });
  return {
    openapi: document.openapi,
    info: { title: "Commerce operation error contract fixture", version: "1.0.0" },
    paths,
    components: document.components,
  };
}

function operationErrorWitness(operationId, status, family) {
  const allowed = expectedOperationErrorCodes[operationId][status];
  if (family === "upload") {
    return { error: { code: allowed[0], message: "The upload request is invalid.", retryable: false } };
  }
  const variants = selectTupleVariants(operationId, status, allowed);
  const variant = variants.find((candidate) =>
    !candidate.properties.code.enum.some((code) =>
      code === "application_context_forbidden" || code === "application_context_unavailable")) ?? variants[0];
  const error = {
    cause: variant.properties.cause.enum[0],
    code: variant.properties.code.enum[0],
    fix_code: variant.properties.fix_code.enum[0],
    type: variant.properties.type.enum[0],
    url: variant.properties.url.enum[0],
  };
  return family === "direct" ? error : { error };
}

function uploadValidationErrorProjection(sourceSchema) {
  const codes = sourceSchema.allOf[1].properties.error.properties.code.enum;
  return {
    type: "object",
    additionalProperties: false,
    required: ["error"],
    properties: {
      error: {
        type: "object",
        additionalProperties: false,
        required: ["code", "message", "retryable"],
        properties: {
          code: { type: "string", enum: codes },
          message: { type: "string" },
          retryable: { type: "boolean" },
        },
      },
    },
  };
}

function responseSchema(operationId, status) {
  return responseMedia(operationId, status).schema;
}

function responseExample(operationId, status, name) {
  const example = responseMedia(operationId, status).examples?.[name]?.value;
  assert.ok(example, `${operationId} ${status} is missing named example ${name}`);
  return structuredClone(example);
}

function responseMedia(operationId, status) {
  const { method, pathName } = operationLocations.get(operationId);
  const response = resolveLocalResponse(
    document.paths[pathName][method].responses[status],
    operationId,
    status,
  );
  const media = response.content["application/json"];
  const schema = media.schema;
  if (!schema?.$ref) return media;

  const prefix = "#/components/schemas/";
  assert.ok(schema.$ref.startsWith(prefix), `${operationId} ${status} uses a non-local error schema`);
  const name = schema.$ref.slice(prefix.length);
  const resolved = document.components.schemas[name];
  assert.ok(resolved, `${operationId} ${status} references missing schema ${name}`);
  return { ...media, schema: resolved };
}

function resolveLocalResponse(response, operationId, status) {
  if (!response?.$ref) return response;
  const prefix = "#/components/responses/";
  assert.ok(response.$ref.startsWith(prefix), `${operationId} ${status} uses a non-local response`);
  const name = response.$ref.slice(prefix.length);
  const resolved = document.components.responses?.[name];
  assert.ok(resolved, `${operationId} ${status} references missing response ${name}`);
  return resolved;
}

function operationErrorBranches(operationId, status, input) {
  const schema = resolveLocalSchema(input, operationId, status);
  if (Array.isArray(schema.oneOf)) {
    return schema.oneOf.flatMap((branch) =>
      operationErrorBranches(operationId, status, branch));
  }

  // Why: application-context failures are deliberately standalone operation-
  // scoped branches. They must not be added to the global Error union, because
  // excluded operations use that union too.
  if (schema.type === "object" && schema.properties?.code?.enum) {
    return [{ family: "direct", tupleVariants: [schema] }];
  }
  if (schema.type === "object" && schema.properties?.error) {
    const tupleNode = resolveLocalSchema(schema.properties.error, operationId, status);
    const tupleVariants = tupleNode.oneOf ?? [tupleNode];
    return [{ family: "enveloped", tupleVariants }];
  }

  const reference = schema.allOf?.[0]?.$ref;
  const overlay = schema.allOf?.[1];
  assert.ok(supportedErrorSchemas.has(reference), `${operationId} ${status} has an unsupported error schema`);
  assert.ok(overlay, `${operationId} ${status} is missing its narrowing overlay`);
  if (reference === "#/components/schemas/UploadRequestValidationErrorResponse") {
    const codes = overlay.properties?.error?.properties?.code?.enum;
    assert.ok(Array.isArray(codes), `${operationId} ${status} upload error branch has no code enum`);
    return [{ family: "upload", codes }];
  }

  const tupleNode = directErrorSchemas.has(reference)
    ? overlay
    : overlay.properties?.error;
  assert.ok(tupleNode, `${operationId} ${status} is missing its error tuple`);
  const tupleVariants = tupleNode.oneOf ?? [tupleNode];
  return [{
    family: directErrorSchemas.has(reference) ? "direct" : "enveloped",
    tupleVariants,
  }];
}

function resolveLocalSchema(schema, operationId, status) {
  if (!schema?.$ref) return schema;
  const prefix = "#/components/schemas/";
  assert.ok(schema.$ref.startsWith(prefix), `${operationId} ${status} uses a non-local error schema`);
  const name = schema.$ref.slice(prefix.length);
  const resolved = document.components.schemas[name];
  assert.ok(resolved, `${operationId} ${status} references missing schema ${name}`);
  return resolved;
}

function sortTupleVariants(variants) {
  return [...variants].sort((left, right) => {
    const leftKey = JSON.stringify(left.properties?.code?.enum ?? []);
    const rightKey = JSON.stringify(right.properties?.code?.enum ?? []);
    return leftKey.localeCompare(rightKey) || JSON.stringify(left).localeCompare(JSON.stringify(right));
  });
}

function operationErrorInventory(contract) {
  const inventory = structuredClone(operationErrorCodes);
  for (const path of applicationContextPaths) {
    const operation = contract.paths[path]?.post;
    assert.ok(operation?.operationId, `${path} is missing its delegated POST operation`);
    const statuses = inventory[operation.operationId];
    assert.ok(statuses, `${operation.operationId} has no handler error inventory`);

    // Why: these two failures are emitted by the shared authentication boundary,
    // independently of the operation handler. Keeping them derived from the exact
    // reviewed path manifest avoids copying the same cross-cutting errors into 122
    // handler inventories while still proving every published response schema.
    statuses["403"] = [...new Set([...(statuses["403"] ?? []), "application_context_forbidden"])].sort();
    statuses["503"] = [...new Set([...(statuses["503"] ?? []), "application_context_unavailable"])].sort();
  }
  return inventory;
}

function unsoundPayload(sound, family, allowed) {
  const disallowed = document.components.schemas.Error.oneOf
    .flatMap((variant) => variant.properties.code.enum)
    .find((code) => !allowed.includes(code));
  assert.ok(disallowed, "representative operation unexpectedly permits every public error code");
  if (family === "upload") {
    const payload = structuredClone(sound);
    payload.error.code = disallowed;
    return payload;
  }
  const error = errorForCode(disallowed);
  if (family === "direct") return error;
  const payload = structuredClone(sound);
  payload.error = error;
  return payload;
}

function errorForCode(code) {
  const variant = document.components.schemas.Error.oneOf.find((candidate) =>
    candidate.properties.code.enum.includes(code),
  );
  assert.ok(variant, `no coherent global Error tuple exists for ${code}`);
  return {
    cause: variant.properties.cause.enum[0],
    code,
    fix_code: variant.properties.fix_code.enum[0],
    type: variant.properties.type.enum[0],
    url: variant.properties.url.enum[0],
  };
}

function selectTupleVariants(operationId, status, codes) {
  const rules = {
    ...operationErrorTupleDefaults,
    ...(operationErrorTupleOverrides[`${operationId}:${status}`] ?? {}),
  };
  const variants = [];
  for (const code of codes) {
    if (code === "application_context_forbidden" || code === "application_context_unavailable") {
      variants.push(applicationContextErrorTuple(code));
    }
  }
  for (const globalVariant of document.components.schemas.Error.oneOf) {
    const selectedCodes = globalVariant.properties.code.enum.filter((code) =>
      codes.includes(code) && (!rules[code] || tupleMatches(globalVariant, rules[code]))
    );
    if (selectedCodes.length === 0) continue;
    const variant = structuredClone(globalVariant);
    variant.properties.code.enum = selectedCodes;
    variants.push(variant);
  }
  assert.deepEqual(
    [...new Set(variants.flatMap((variant) => variant.properties.code.enum))].sort(),
    [...codes].sort(),
    `${operationId} ${status} has codes without a constructible tuple`,
  );
  return variants;
}

function tupleExists(code, tuple) {
  return document.components.schemas.Error.oneOf.some((variant) =>
    variant.properties.code.enum.includes(code) && tupleMatches(variant, tuple)
  );
}

function tupleMatches(variant, tuple) {
  return ["cause", "fix_code", "type", "url"].every((field) =>
    variant.properties?.[field]?.enum?.[0] === tuple[field]
  );
}

function writeRequest(name, body) {
  const path = resolve(work, `${name}.json`);
  writeFileSync(path, `${JSON.stringify({ headers: { "Content-Type": "application/json" }, body }, null, 2)}\n`);
  return path;
}

function runSimile(args, message = "Simile command failed", shouldSucceed = true) {
  const result = spawnSync(simile, args, {
    cwd: openapiDir,
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
  });
  const succeeded = result.status === 0;
  if (succeeded !== shouldSucceed) {
    const output = [result.stdout, result.stderr].filter(Boolean).join("\n").trim();
    throw new Error(`${message}\n$ ${simile} ${args.join(" ")}\n${output}`);
  }
  return result;
}
