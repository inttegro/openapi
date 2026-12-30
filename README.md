# Inttegro API

This repository contains the public, machine-readable contract and ready-to-run HTTP collections for the Inttegro API.

## Contents

- [`src/openapi.yml`](src/openapi.yml) — the authoritative modular OpenAPI 3.0.3 source.
- [`src/resources/`](src/resources/) — operations and schemas grouped by public API resource.
- [`commerce.yml`](commerce.yml) — the generated, portable public OpenAPI specification.
- [`smithy/commerce.smithy`](smithy/commerce.smithy) — the generated, standalone Smithy 2.0 contract.
- [`commerce.smithy.json`](commerce.smithy.json) — the generated, fully assembled Smithy JSON AST for consumers that need one portable file.
- [`typescript/commerce.d.ts`](typescript/commerce.d.ts) — the small public entrypoint for generated semantic modules containing direct payload types, resource-grouped operations, business invariants, request-dependent responses, and literal examples.
- [`typescript/contract-ir.d.ts`](typescript/contract-ir.d.ts) — the internal lossless OpenAPI projection used only for parity and proof compilation.
- [`typescript/proof-kernel.d.ts`](typescript/proof-kernel.d.ts) — the runtime-free type algebra that proves schema paths and request-to-response scenarios.
- [`insomnia/`](insomnia/) — Insomnia v5.1 collections covering the public API.
- [`postman/`](postman/) — equivalent Postman Collection v2.1 artifacts generated from Insomnia.

The published files contain no credentials, cookies, private infrastructure details, or live capability URLs.

This contract contains only operations intended for API consumers using documented public authentication. Service-only and operator-only routes do not belong in the specification or client collections.

## Versions

OpenAPI, Smithy, the types-only contract, Insomnia, and Postman are released as one collection bundle. The bundle version is declared by `info.version` and `info.x-inttegro-collection-version` in `src/openapi.yml`, copied into `commerce.yml`, Smithy, and the TypeScript declaration contract, exposed as `collection_version` in the shared client environment, and written to every generated Postman collection.

The contract test requires all representations to carry the same version. It also refuses to refresh the reviewed contract lock after an artifact changes unless the collection version is bumped. Insomnia schema 5.1 and Postman Collection 2.1 are file-format versions; they are independent of the Inttegro collection bundle version.

## Use the OpenAPI specification

Import `commerce.yml` into any OpenAPI 3.0-compatible client, generator, or validator. The production server URL is declared in the specification.

Edit `src/openapi.yml` and the relevant file under `src/resources/`; do not edit the generated `commerce.yml` directly. Resource files intentionally collocate operations, schemas, examples, and their rationale comments while the generated bundle remains portable for clients that do not resolve external references.

Regenerate and verify the portable specification with:

```sh
npm run openapi:bundle
npm run openapi:check
```

Validate the specification with:

```sh
npm run lint:openapi
```

## Reuse a dashboard profile

Use the parent application's API key for both calls. Send a fresh
`Idempotency-Key` for each new request and reuse it only to retry that request.

First, call `POST /dashboard_profiles/create` without `Inttegro-App-ID`.
This example saves a balance review profile for reuse across child apps.

```json
{
  "name": "Balance review",
  "access": { "role": "finance_viewer" },
  "experience": {
    "surfaces": {
      "overview": { "features": { "balances": true } },
      "requirements": true
    },
    "entry_point": "overview"
  },
  "lifetime": { "expires_in": 3600, "inactivity_timeout": 600 }
}
```

Next, call `POST /dashboard_sessions/create` with the child's
`Inttegro-App-ID`. Use the returned `dashboard_profile.id` and identify the
person opening Merx. You can shorten either timeout for this session.

```json
{
  "profile_id": "dpf_01jz8w9h6mbx7vf4d3t2q1p0nr",
  "principal": { "external_id": "analyst-14" },
  "lifetime": { "expires_in": 1800 }
}
```

Each session is subject to the child's current policy. Omit `profile_id`
to supply `access` and `experience` inline instead. In both forms, the field
for a named role has changed from `access.profile` to `access.role`.

Use [the profile operations](src/resources/dashboard-profiles.yml) to list,
look up, replace, archive, or restore a definition. Editing or archiving a
profile affects future sessions. To end an existing session, call
`POST /dashboard_sessions/revoke`. For a session created from a profile,
lookup returns the original ID and name in `dashboard_session.profile`.

## Dashboard session usage

Call `POST /dashboard_sessions/lookup` with the issuing parent's credential,
the child's `Inttegro-App-ID` and the session `id`. Read `dashboard_session.usage`
to check whether anyone redeemed a launch link.

- `launches.issued` counts the initial link and any replacements. A value of
  zero for `launches.redeemed` means no link has been successfully exchanged.
- `first_redemption` and `last_redemption` each contain the acceptance time
  (`at`) and, when available, device and network details. After one redemption
  the two entries describe the same request. Older sessions may lack some details.
- `last_active_at` records the latest redemption or visible dashboard heartbeat.
  A heartbeat alone cannot tell you which actions a person performed.

Each redemption can include `device.user_agent`, `device.fingerprint` and
`network.ip_address`. Compare fingerprints **within one session**. A change
can indicate a different browser or a change to browser settings. Two
devices can report identical headers. A match alone cannot establish identity.
Changing networks alone does not change the fingerprint.

The IP address, country code and autonomous system number (ASN) describe the
connecting network, which could be a proxy. Keep the response private and out
of application logs. Treat user agents as untrusted text when displaying them.

## Native mobile checkout

The [Checkout contract](src/resources/checkout.yml) covers direct and
Merchant of Record (MoR) payments. Native applications should use the
[mobile SDKs](https://studio.inttegro.dev/mobile). The SDK handles proof
creation, authentication and return routing.

| POST route | Purpose |
| --- | --- |
| `/checkout/lookup` | Send `order_id` with `include_native_payment_methods: true`. Use the selected type's `stripe.publishable_key` and, for direct processing, `stripe.account_id`. |
| `/checkout/pay` | Send a finalized Order, its reviewed `expected_amount`, a fresh `authentication_token` and the new method data or attached direct card ID. Retry uncertain submissions with the same key and body. |
| `/checkout/payment_credentials` | When a form or challenge needs credentials, send only `order_id` and the same `authentication_token`. Read `payment_credentials.provider` and verify the corresponding account before using the client secret. |
| `/checkout/lookup` | Check Order state after authentication or a redirect. Verify the paid Order on the backend before fulfillment. |

See the three named `/checkout/pay` request examples for card, confirmation
token and attached card payloads. The payment method ID inside `stripe`
comes from Stripe. A top-level payment method ID references an Inttegro
method. The latter cannot be used as proof. Keep all proof values and client
secrets out of logs, saved examples and shared collections.

Generate the token from 32 cryptographically random bytes encoded in lowercase
hexadecimal. Keep it in memory only for this attempt. Credential reads expire
15 minutes after the attempt starts. Retrying the read does not extend that
window. An attached card must still require authentication. Older SDKs can
continue using the deprecated `/checkout/stripe_intent` route.

Mobile Money uses the same lookup and pay routes. For a foreign invoice,
display the rate and GHS debit from `order.payment.mobile_money_quote` and
submit the reviewed `mobile_money_quote_id`. The invoice retains its original
currency. Refresh and review any changed or expired quote before retrying.

## Use the Smithy specification

Consumers that work with Smithy can load `smithy/commerce.smithy` as Smithy 2.0 IDL. Consumers that require a single final artifact can load `commerce.smithy.json`; it is the compiled JSON AST and does not rely on local source discovery.

The Smithy files are generated deterministically from the canonical contract source, but the published model is independent: it contains no references to another contract format and requires no third-party trait libraries. Standard Smithy traits express HTTP bindings, authentication, validation, examples, errors, and operations. Locally declared Smithy traits—`simileConstraints`, `simileSchema`, `httpSuccessResponses`, and `responseRelations`—carry the remaining public semantics that Smithy's base shape algebra cannot state directly. Smithy consumers can therefore compile, inspect, or implement the model without loading the source used to generate it.

Generation is pinned to Smithy CLI 1.75.0 and smithytranslate 0.7.10. Install the Smithy CLI, then install the translator with Coursier:

```sh
cs install --channel https://disneystreaming.github.io/coursier.json smithytranslate:0.7.10
```

Regenerate, prove reproducibility, or compile the readable IDL directly with:

```sh
npm run smithy:bundle
npm run smithy:check
npm run smithy:compile
```

## Use the types-only contract

Consumers that use TypeScript's type system can load `typescript/commerce.d.ts`
without installing or executing a runtime library. `RequestBody`,
`ResponseBody`, `OperationResult`, and `SoundResponse` expose each operation's
payloads, observable alternatives, and request-dependent soundness proposition.
`SchemaSoundness` states cross-field business invariants over those payload
types without exposing OpenAPI keywords or JSON Pointer extension objects.
Direct-field implications also refine the payload types themselves, making
invalid lifecycle combinations fail ordinary TypeScript assignment.

The entrypoint re-exports focused `core`, `models`, `input`, `output`,
`soundness`, `operations`, and `examples` modules. Operations are further split
by their public OpenAPI tag under `typescript/operations/`; existing imports
from `typescript/commerce.d.ts` remain unchanged.

The declarations retain all 601 public schemas, all 135 operations, all 238
cross-field constraints, all 111 request-to-response relations, and every
named example. A separate internal projection preserves lossless source parity.
The included `createOrder` proof establishes the documented
request and response as a valid witness and proves that incorrect totals,
currencies, lifecycle branches, and operation error codes are rejected.

This projection deliberately contains declarations only: `tsc` emits no
JavaScript. OpenAPI remains the authored HTTP authority while the type-system
form is evaluated. See [`typescript/README.md`](typescript/README.md) for the
consumer API and proof layout.

Regenerate and type-check it with:

```sh
npm run typescript:bundle
npm run typescript:check
npm run typescript:compile
```

## Use the Insomnia collections

Follow [`insomnia/README.md`](insomnia/README.md) to import the collections, configure a private environment, or run the checkout quickstart with Inso CLI. Keep API keys in a private Insomnia environment, shell environment, or supported external vault; never commit them to this repository.

Validate every Insomnia artifact against the published Insomnia v5.1 schema with:

```sh
cd insomnia
./scripts/validate.sh
```

## Use the Postman collections

Follow [`postman/README.md`](postman/README.md) to import the shared environment and API-area collections or run the safe checkout workflow with Newman.

Postman artifacts are generated from Insomnia. After changing an Insomnia collection, regenerate them with:

```sh
npm run postman:generate
```

## Keep contract formats and collections in sync

The repository treats the modular OpenAPI source, generated OpenAPI, Smithy, and types-only artifacts, Insomnia, and Postman as one public contract. CI first proves that `commerce.yml`, `smithy/commerce.smithy`, `commerce.smithy.json`, and `typescript/commerce.d.ts` are reproducible, compiles every type-level proof, then requires exact operation coverage, validates request examples against the OpenAPI schemas, checks that Postman is an exact generated counterpart of Insomnia, and verifies a reviewed digest that cannot be refreshed after a one-sided OpenAPI or Insomnia change.

Run the same contract gate locally:

```sh
npm ci
npm test
```

When intentionally changing the API contract, update the appropriate OpenAPI resource and Insomnia, regenerate the portable OpenAPI, Smithy, types-only, and Postman artifacts, review them together, and refresh their shared digest. `contract:update` performs all generation steps:

```sh
npm run contract:update
npm test
```

## License

Released under the [MIT License](LICENSE).
