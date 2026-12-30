import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import YAML from "yaml";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const document = YAML.parse(readFileSync(resolve(scriptDir, "..", "commerce.yml"), "utf8"));
const schemas = document.components.schemas;

// Why: these assertions cover operation-level facts that a broad component schema cannot
// preserve on its own. They keep generation from regressing to merely schema-shaped output.
assertClosedShipmentUnion();
assertProductResponseSemantics();
assertPurchaseIntentTargetUnion();
assertOrderDeliveryResponses();
assertPayoutLifecycleResponses();
assertBoundedSecretKeyPage();
assertSecretKeyUsageAttribution();
assertOperatingPolicyUpdateRelation();
assertTokenizationRelation();
assertNativeCheckout();
assertBalanceTransactionResponses();

console.log("Response fidelity verified for shipment, document delivery, payouts, balance transactions, Buy links, key usage, policies, tokenization, and native checkout");

function assertClosedShipmentUnion() {
  const shipment = schemas.ProductShipment;
  assert.equal(shipment.oneOf?.length, 5);

  const expected = new Set(["delivery", "download", "render", "service", "stream"]);
  for (const branch of shipment.oneOf) {
    assert.equal(branch.additionalProperties, false);
    assert.deepEqual(branch.required, ["type"]);
    const [kind] = branch.properties.type.enum;
    assert.ok(expected.delete(kind), `unexpected or duplicate ProductShipment branch ${kind}`);
    assert.deepEqual(
      Object.keys(branch.properties).sort(),
      ["type", kind].sort(),
      `${kind} shipment branch exposes another fulfillment marker`,
    );
  }
  assert.equal(expected.size, 0, `missing ProductShipment branches: ${[...expected].join(", ")}`);
}

function assertProductResponseSemantics() {
  assert.equal(
    schemas.Product.properties.custom_data.$ref,
    "#/components/schemas/NonEmptyCustomData",
  );
  const bindings = document.paths["/products/create"].post.responses["200"]
    .content["application/json"]["x-simile-from-request"].bindings;
  assert.equal(
    bindings.some((binding) =>
      ["/custom_data", "/shipment", "/shipment/type"].includes(binding.from)),
    false,
    "createProduct must not claim conditional product fields are unconditional echoes",
  );
}

function assertPurchaseIntentTargetUnion() {
  const intent = schemas.PurchaseIntent;
  assert.equal(intent.anyOf, undefined, "PurchaseIntent target alternatives must not permit both branches");
  assert.deepEqual(
    intent.oneOf.map((branch) => branch.required).sort(),
    [["bundle"], ["product"]],
  );
  const canceled = document.paths["/purchase_intents/cancel"].post.responses["200"]
    .content["application/json"].examples.canceled.value.purchase_intent;
  assert.equal(canceled.status, "inactive");
  assert.ok(canceled.inactive_at);
  assert.equal([canceled.product, canceled.bundle].filter(Boolean).length, 1);
  const updated = document.paths["/purchase_intents/update"].post.responses["200"]
    .content["application/json"].examples.updated.value.purchase_intent;
  assert.equal(updated.status, "active");
  assert.deepEqual(updated.quantity, { min: 2, max: 10 });
  assert.equal([updated.product, updated.bundle].filter(Boolean).length, 1);
  const found = document.paths["/purchase_intents/lookup"].post.responses["200"]
    .content["application/json"].examples.found.value.purchase_intent;
  assert.equal(found.status, "active");
  assert.equal([found.product, found.bundle].filter(Boolean).length, 1);
}

function assertOrderDeliveryResponses() {
  assert.deepEqual(
    new Set(schemas.OrderDocumentDeliveryResponse.required),
    new Set(["delivery", "order"]),
  );
  assert.equal(schemas.Order.properties.created_from.minProperties, 1);
  assert.equal(schemas.NonEmptyCustomData.minProperties, 1);
  assert.equal(schemas.OrderInvoiceSettingsResponse.minProperties, 1);
  assert.equal(
    schemas.Order.properties.custom_data.$ref,
    "#/components/schemas/NonEmptyCustomData",
  );
  assert.equal(
    schemas.Order.properties.invoice_settings.$ref,
    "#/components/schemas/OrderInvoiceSettingsResponse",
  );

  assertDocumentResponse("/orders/send_invoice", "200", "invoice", false, [
    "requires_payment", "paid", "completed", "canceled", "expired",
  ]);
  assertDocumentResponse("/orders/send_invoice", "207", "invoice", true, [
    "requires_payment", "paid", "completed", "canceled", "expired",
  ]);
  assertDocumentResponse("/orders/send_receipt", "200", "receipt", false, ["paid", "completed"]);
  assertDocumentResponse("/orders/send_receipt", "207", "receipt", true, ["paid", "completed"]);
  assertDocumentExample("/orders/send_invoice", "200", "invoice_sent", "invoice", false);
  assertDocumentExample("/orders/send_invoice", "207", "invoice_partially_sent", "invoice", true);
  assertDocumentExample("/orders/send_receipt", "200", "receipt_sent", "receipt", false);
  assertDocumentExample("/orders/send_receipt", "207", "receipt_partially_sent", "receipt", true);
}

function assertDocumentResponse(path, status, kind, partial, statuses) {
  const refinement = operationResponseRefinement(path, status);
  const delivery = objectRefinement(refinement.properties.delivery);
  const order = objectRefinement(refinement.properties.order);
  assert.deepEqual(delivery.properties.document_kind.enum, [kind]);
  assert.deepEqual(new Set(order.properties.status.enum), new Set(statuses));

  if (partial) {
    assert.equal(
      refinement.properties.delivery.allOf[0].$ref,
      "#/components/schemas/OrderDocumentPartialDelivery",
    );
    const partialDelivery = schemas.OrderDocumentPartialDelivery;
    for (const required of ["deliveries", "failed_channels", "failures", "sent_channels"]) {
      assert.ok(partialDelivery.required.includes(required));
      assert.equal(partialDelivery.properties[required].minItems, 1);
    }
    assert.ok(hasDisjointSet(partialDelivery, "/failed_channels", "/sent_channels"));
  } else {
    assert.equal(delivery.properties.deliveries.minItems, 1);
    assert.equal(delivery.properties.sent_channels.minItems, 1);
  }
}

function assertDocumentExample(path, status, name, kind, partial) {
  const example = document.paths[path].post.responses[status]
    .content["application/json"].examples[name].value;
  assert.equal(example.delivery.document_kind, kind);
  assert.ok(example.delivery.deliveries.length > 0);
  assert.ok(example.delivery.sent_channels.length > 0);
  assert.ok(example.order.id.startsWith("or_"));
  if (partial) {
    assert.ok(example.delivery.failed_channels.length > 0);
    assert.ok(example.delivery.failures.length > 0);
    assert.equal(
      example.delivery.sent_channels.some((channel) =>
        example.delivery.failed_channels.includes(channel)),
      false,
      `${path} ${status} example records one channel as both sent and failed`,
    );
  }
}

function assertPayoutLifecycleResponses() {
  const scheduled = objectRefinement(
    operationResponseRefinement("/payouts/schedule", "200").properties.payout,
  );
  assert.deepEqual(scheduled.properties.status.enum, ["scheduled"]);
  assert.ok(scheduled.required.includes("scheduled_at"));

  const canceled = objectRefinement(
    operationResponseRefinement("/payouts/cancel", "200").properties.payout,
  );
  assert.deepEqual(canceled.properties.status.enum, ["canceled"]);
  assert.ok(canceled.required.includes("canceled_at"));
  assert.ok(canceled.required.includes("cancellation"));
}

function assertBoundedSecretKeyPage() {
  const page = schemas.SecretKeyPage;
  assert.equal(page.properties.size.minimum, 1);
  assert.equal(page.properties.size.maximum, 100);
  assert.equal(page.properties.count.maximum, 100);
  assert.equal(page.properties.keys.maxItems, 100);
  assert.ok(hasBound(page, "/count", "/size"));
  assert.ok(hasBound(page, "/count", "/total"));
}

function assertSecretKeyUsageAttribution() {
  const row = schemas.SecretKeyUsageRow;
  assert.equal(row.additionalProperties, false);
  assert.equal(row.properties.request_id.type, "string");
  assert.equal(row.properties.request_id.maxLength, 256);
  assert.equal(
    row.properties.delegation.$ref,
    "#/components/schemas/SecretKeyUsageDelegation",
  );

  const delegation = schemas.SecretKeyUsageDelegation;
  assert.equal(delegation.additionalProperties, false);
  assert.equal(delegation.minProperties, 1);
  assert.equal(delegation.properties.actor_app_id.pattern, "^app_[A-Za-z0-9]+$");
  assert.equal(delegation.properties.subject_app_id.pattern, "^app_[A-Za-z0-9]+$");
  assert.equal(delegation.properties.relationship_id.pattern, "^apprel_[A-Za-z0-9]+$");
  for (const field of ["decision_id", "route"]) {
    assert.equal(delegation.properties[field].minLength, 1);
    assert.ok(delegation.properties[field].maxLength > 1);
  }
  assert.equal(
    Object.hasOwn(delegation.properties, "action"),
    false,
    "secret-key usage must not publish internal authorization vocabulary",
  );
}

function assertOperatingPolicyUpdateRelation() {
  const relation = document.paths["/operating_policies/update"].post.responses["200"]
    .content["application/json"]["x-simile-from-request"];
  const expectedVersion = {
    add: [{ request: "/expected_version" }, { literal: 1 }],
  };
  assert.deepEqual(
    relation.bindings.find((binding) => binding.to === "/operating_policy/version")?.value,
    expectedVersion,
  );
  assert.deepEqual(
    relation.bindings.find((binding) => binding.to === "/operating_policy/active_version")?.value,
    expectedVersion,
  );
}

function assertTokenizationRelation() {
  const relation = document.paths["/payment_methods/tokenize"].post.responses["200"]
    .content["application/json"]["x-simile-from-request"];
  assert.deepEqual(
    relation.bindings,
    [
      { from: "/customer_id", to: "/payment_method/customer_id" },
      { from: "/type", to: "/payment_method/type" },
      { from: "/mobile_money/network", to: "/payment_method/mobile_money/network" },
    ],
  );
  const mobileMoney = schemas.PaymentMethodObject.properties.mobile_money;
  assert.ok(
    mobileMoney["x-simile-constraints"].some((constraint) =>
      constraint.template?.path === "/account_number" &&
      constraint.template?.value === "****{/last4}"),
    "tokenized mobile-money account must remain derived from its safe last-four display",
  );
}

function assertBalanceTransactionResponses() {
  const paymentAmount = schemas.PaymentBalanceTransactionAmount;
  assert.equal(paymentAmount.additionalProperties, false);
  assert.deepEqual(
    new Set(paymentAmount.required),
    new Set(["available", "currency", "pending", "spent", "value"]),
  );
  assert.equal(
    schemas.PaymentBalanceTransaction.properties.amount.$ref,
    "#/components/schemas/PaymentBalanceTransactionAmount",
  );
  assert.equal(
    Object.hasOwn(schemas.PaymentBalanceTransaction.properties, "payout_configuration"),
    false,
    "balance-transaction lookup and page serializers do not emit payout_configuration",
  );
  assert.equal(
    schemas.RefundBalanceTransaction.properties.amount.$ref,
    "#/components/schemas/BalanceTransactionAmount",
  );
  assert.equal(
    schemas.PayoutDebitBalanceTransaction.properties.amount.$ref,
    "#/components/schemas/BalanceTransactionAmount",
  );

  const payment = {
    allocations: [
      {
        completed_at: "2026-12-04T16:00:30Z",
        created_at: "2026-12-04T16:00:00Z",
        id: "bta_zero",
        refund: {
          amount: { currency: "GHS", value: 0 },
          id: "rf_zero",
        },
        status: "completed",
        type: "refund",
        updated_at: "2026-12-04T16:00:30Z",
      },
    ],
    amount: { available: 20000, currency: "GHS", pending: 0, spent: 0, value: 20000 },
    available_amount: { currency: "GHS", value: 20000 },
    created_at: "2026-12-04T16:00:00Z",
    id: "bt_payment",
    order_id: "or_order",
    payment_id: "py_payment",
    pending_amount: { currency: "GHS", value: 0 },
    spent_amount: { currency: "GHS", value: 0 },
    type: "payment",
  };
  const refund = {
    amount: { currency: "GHS", value: 500 },
    created_at: "2026-12-04T16:01:00Z",
    id: "bt_refund",
    order_id: "or_order",
    refund_id: "rf_refund",
    type: "refund",
  };
  const payout = {
    amount: { currency: "GHS", value: 12500 },
    created_at: "2026-12-04T16:02:00Z",
    id: "bt_payout",
    payout_id: "po_payout",
    type: "payout",
  };

  assertContractFixture(
    "BalanceTransactionResponse",
    { transaction: payment },
    "payment lookup response with a zero-valued allocation and zero pending/spent values",
  );
  assertContractFixture(
    "BalanceTransactionPageResponse",
    { page: { number: 1, size: 3, transactions: [payment, refund, payout] } },
    "mixed payment, refund, and payout page response",
  );

  const mismatchedPayment = structuredClone(payment);
  mismatchedPayment.amount.available = 19999;
  assertContractFixtureRejected(
    "PaymentBalanceTransaction",
    mismatchedPayment,
    "payment nested available amount must match the legacy money value",
  );

  const broadenedRefund = structuredClone(refund);
  broadenedRefund.amount.available = 500;
  assertContractFixtureRejected(
    "RefundBalanceTransaction",
    broadenedRefund,
    "refund amount must retain its closed currency/value shape",
  );

  const broadenedPayout = structuredClone(payout);
  broadenedPayout.amount.spent = 12500;
  assertContractFixtureRejected(
    "PayoutDebitBalanceTransaction",
    broadenedPayout,
    "payout amount must retain its closed currency/value shape",
  );
}

function assertContractFixture(schemaName, value, label) {
  assert.deepEqual(validateContractValue(value, schemas[schemaName], label), []);
}

function assertContractFixtureRejected(schemaName, value, label) {
  assert.notDeepEqual(validateContractValue(value, schemas[schemaName], label), []);
}

function validateContractValue(value, inputSchema, location) {
  const schema = materializeContractSchema(inputSchema);

  if (schema.oneOf?.length) {
    const matches = schema.oneOf.filter(
      (branch) => validateContractValue(value, branch, location).length === 0,
    );
    return matches.length === 1
      ? []
      : [`${location} matched ${matches.length} oneOf branches`];
  }
  if (schema.enum && !schema.enum.includes(value)) {
    return [`${location} is not an allowed value`];
  }

  const expectedType = schema.type ?? (schema.properties ? "object" : undefined);
  if (expectedType === "object") {
    if (!isPlainObject(value)) return [`${location} must be an object`];
    const errors = [];
    for (const required of schema.required ?? []) {
      if (!Object.hasOwn(value, required)) errors.push(`${location}.${required} is required`);
    }
    for (const [name, child] of Object.entries(value)) {
      if (schema.properties?.[name]) {
        errors.push(...validateContractValue(child, schema.properties[name], `${location}.${name}`));
      } else if (schema.additionalProperties === false) {
        errors.push(`${location}.${name} is not allowed`);
      }
    }
    errors.push(...validateContractConstraints(value, schema, location));
    return errors;
  }
  if (expectedType === "array") {
    if (!Array.isArray(value)) return [`${location} must be an array`];
    return value.flatMap((item, index) =>
      validateContractValue(item, schema.items ?? {}, `${location}[${index}]`),
    );
  }
  if (expectedType === "integer") {
    if (!Number.isInteger(value)) return [`${location} must be an integer`];
    if (schema.minimum !== undefined && value < schema.minimum) {
      return [`${location} must be at least ${schema.minimum}`];
    }
  }
  if (expectedType === "string") {
    if (typeof value !== "string") return [`${location} must be a string`];
    if (schema.pattern && !new RegExp(schema.pattern).test(value)) {
      return [`${location} must match ${schema.pattern}`];
    }
  }
  return [];
}

function validateContractConstraints(value, schema, location) {
  const errors = [];
  for (const constraint of schema["x-simile-constraints"] ?? []) {
    if (constraint.equal) {
      const selected = constraint.equal.paths.map((path) => contractPointer(value, path));
      if (!selected.every((candidate) => Object.is(candidate, selected[0]))) {
        errors.push(`${location} violates equality across ${constraint.equal.paths.join(", ")}`);
      }
    }
    if (constraint.equation) {
      const target = contractPointer(value, constraint.equation.target);
      const computed = contractExpression(value, constraint.equation.value);
      if (!Object.is(target, computed)) {
        errors.push(`${location}${constraint.equation.target} must equal ${computed}`);
      }
    }
  }
  return errors;
}

function contractExpression(value, expression) {
  if (expression.path) return contractPointer(value, expression.path);
  if (expression.literal !== undefined) return expression.literal;
  if (expression.add) {
    return expression.add.reduce((sum, operand) => sum + contractExpression(value, operand), 0);
  }
  throw new Error(`Unsupported contract expression ${JSON.stringify(expression)}`);
}

function contractPointer(value, pointer) {
  return pointer
    .slice(1)
    .split("/")
    .map((segment) => segment.replaceAll("~1", "/").replaceAll("~0", "~"))
    .reduce((current, segment) => current?.[segment], value);
}

function materializeContractSchema(inputSchema, seen = new Set()) {
  if (!isPlainObject(inputSchema)) return inputSchema ?? {};
  let schema = { ...inputSchema };
  if (schema.$ref) {
    if (seen.has(schema.$ref)) return {};
    schema = mergeContractSchemas(
      materializeContractSchema(resolveContractRef(schema.$ref), new Set(seen).add(schema.$ref)),
      { ...schema, $ref: undefined },
    );
  }
  if (schema.allOf) {
    const base = { ...schema };
    delete base.allOf;
    schema = schema.allOf.reduce(
      (merged, part) => mergeContractSchemas(merged, materializeContractSchema(part, seen)),
      base,
    );
  }
  return schema;
}

function mergeContractSchemas(left, right) {
  const merged = { ...left, ...right };
  if (left.properties || right.properties) {
    merged.properties = { ...(left.properties ?? {}), ...(right.properties ?? {}) };
  }
  if (left.required || right.required) {
    merged.required = [...new Set([...(left.required ?? []), ...(right.required ?? [])])];
  }
  return merged;
}

function resolveContractRef(reference) {
  assert.ok(reference.startsWith("#/"), `unsupported contract reference ${reference}`);
  return reference
    .slice(2)
    .split("/")
    .map((segment) => segment.replaceAll("~1", "/").replaceAll("~0", "~"))
    .reduce((value, segment) => value?.[segment], document);
}

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function operationResponseRefinement(path, status) {
  const schema = document.paths[path].post.responses[status].content["application/json"].schema;
  assert.ok(Array.isArray(schema.allOf), `${path} ${status} must refine its shared response`);
  const refinement = schema.allOf.find((candidate) => candidate.properties);
  assert.ok(refinement, `${path} ${status} has no operation-specific response refinement`);
  return refinement;
}

function objectRefinement(schema) {
  if (schema?.type === "object" || schema?.minProperties !== undefined) {
    return schema;
  }
  const refinement = schema?.allOf?.find((candidate) => candidate.type === "object");
  assert.ok(refinement, "expected an object refinement");
  return refinement;
}

function hasBound(schema, target, source) {
  return (schema["x-simile-constraints"] ?? []).some(
    (constraint) => constraint.bounded?.path === target && constraint.bounded.maximum?.path === source,
  );
}

function hasDisjointSet(schema, left, right) {
  return (schema["x-simile-constraints"] ?? []).some(
    (constraint) =>
      constraint.set?.left === left &&
      constraint.set?.right === right &&
      constraint.set?.relation === "disjoint",
  );
}

// Why: lookup is public and repeatable. Only a separate, attempt-bound read can return
// the secret needed for a native challenge, including on a connected account.
function assertNativeCheckout() {
  const options = schemas.CheckoutPaymentMethodOptions.additionalProperties.properties;
  assert.equal(schemas.CheckoutOrderLookupRequest.properties.include_native_payment_methods.default, false);
  assert.deepEqual(Object.keys(options.stripe.properties).sort(), ["account_id", "publishable_key"]);
  assert.deepEqual(options.stripe.required, ["publishable_key"]);
  assert.equal(options.stripe.additionalProperties, false);
  assert.equal(schemas.CheckoutOrderReferenceRequest.properties.include_native_payment_methods, undefined);

  const credentials = document.paths["/checkout/payment_credentials"].post;
  assert.deepEqual(credentials.security, []);
  assert.equal(credentials.parameters?.length ?? 0, 0);
  for (const response of Object.values(credentials.responses)) {
    assert.deepEqual(response.headers["Cache-Control"].schema.enum, ["private, no-store"]);
  }
  const request = schemas.CheckoutPaymentCredentialsRequest;
  assert.equal(request.additionalProperties, false);
  assert.deepEqual(request.required, ["order_id", "authentication_token"]);
  assert.deepEqual(Object.keys(request.properties), request.required);
  assert.equal(schemas.CheckoutAuthenticationToken.pattern, "^[a-f0-9]{64}$");
  for (const schema of [schemas.CheckoutAttachedCardPayRequest, schemas.CheckoutNativePayRequest]) {
    assert.deepEqual(schema.properties.authentication_token, request.properties.authentication_token);
  }
  assert.ok(!schemas.CheckoutNativePayRequest.required.includes("authentication_token"), "older clients must still pay");
  assert.ok(schemas.CheckoutAttachedCardPayRequest.required.includes("authentication_token"));
  const envelope = schemas.CheckoutPaymentCredentialsResponse;
  assert.deepEqual(envelope.required, ["payment_credentials"]);
  assert.equal(envelope.additionalProperties, false);
  const payload = schemas.CheckoutPaymentCredentials;
  assert.deepEqual(payload.required, ["provider", "stripe"]);
  assert.deepEqual(payload.properties.provider.enum, ["stripe"]);
  assert.equal(payload.additionalProperties, false);

  const read = document.paths["/checkout/stripe_intent"].post;
  assert.equal(read.deprecated, true);
  assert.deepEqual(read.security, []);
  assert.equal(read.parameters?.length ?? 0, 0);
  assert.deepEqual(read.responses["200"].headers["Cache-Control"].schema.enum, ["private, no-store"]);
  const proof = schemas.CheckoutStripeIntentRequest;
  assert.equal(proof.additionalProperties, false);
  assert.deepEqual(proof.required, ["order_id"]);
  assert.deepEqual(proof.oneOf.map(branch => branch.required).sort(), [
    ["authentication_token"], ["confirmation_token_id"], ["payment_method_id"],
  ]);
  assert.deepEqual(schemas.CheckoutStripeIntentResponse.properties.stripe, payload.properties.stripe);
  assert.equal(payload.properties.stripe.$ref, "#/components/schemas/CheckoutStripeCredentials");
  const result = schemas.CheckoutStripeCredentials;
  assert.deepEqual(Object.keys(result.properties).sort(), ["account_id", "client_secret", "publishable_key"]);
  assert.deepEqual(result.required.sort(), ["client_secret", "publishable_key"]);
  assert.equal(result.additionalProperties, false);
}
