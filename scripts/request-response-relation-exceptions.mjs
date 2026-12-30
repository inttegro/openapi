// Why: these operations have no truthful request-controlled JSON relationship that the current
// Simile grammar can construct. Keeping one shared, exact inventory prevents the validator and
// published coverage report from drifting or silently calling schema-only synthesis reachable.
export const relationExceptions = new Map([
  ["checkoutPaymentCredentials", "the attempt token authorizes a credential read and must never be echoed"],
  ["checkoutStripeIntent", "the Order and proof select an active attempt and are never echoed in the Stripe credentials"],
  ["lookupChimeSettings", "the empty request selects authentication-scoped settings"],
  ["lookupApplicationCapabilities", "the empty request returns authentication-scoped capabilities"],
  ["lookupApplication", "the empty request returns the authenticated application"],
  ["lookupBalances", "the empty request returns authentication-scoped balances"],
  ["getPayoutSettings", "the empty request returns authentication-scoped payout settings"],
  ["setPayoutLimits", "dynamic currency maps require transforming scalar request bounds into nested response amount values"],
  ["enableAutomaticPayouts", "the empty request enables server-configured automatic payout settings"],
  ["pageSecretKeys", "page aliases, zero defaults, and the upper size cap require a conditional numeric transform"],
  ["createFile", "Simile does not currently compile request-response relations for multipart bodies"],
  ["streamFileContents", "the success payload is an application/octet-stream transport body"],
  ["openFileLink", "the success payload is an application/octet-stream transport body or redirect"],
  ["fulfillUploadRequest", "Simile does not currently compile request-response relations for multipart bodies"],
  ["getPaymentMethodSettings", "the empty request returns authentication-scoped payment settings"],
  ["listCountrySpecs", "the empty request returns static public country specifications"],
  ["createDashboardSessionLaunch", "the response contains only fresh server-generated, single-use launch capability material and intentionally does not echo the requested dashboard session identifier"],
]);
