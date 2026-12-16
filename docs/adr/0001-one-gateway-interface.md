# 0001. One gateway interface, three adapters, simulators checked against the real contracts

Date: 2026-12-16. Status: accepted.

## Context
Customers pay through Stripe, PayPal or Paddle. The billing logic (periods, proration, dunning) must not care which.

## Decision
- **Interface** (`src/gateways/types.ts`): `createCustomer`, `savePaymentMethod`, `charge(invoice, idempotency key)`, `parseWebhook(raw, headers)`. The engine imports no gateway SDK outside `src/gateways/`.
- **Stripe:** the official `stripe` SDK (PaymentIntents, off-session, `Stripe-Signature` verified by `constructEvent`).
- **PayPal:** REST with OAuth client credentials, vaulted payment tokens and Orders v2. Webhooks are verified through PayPal's `verify-webhook-signature` API, not a shared secret.
- **Paddle:** Billing API with a Bearer key; `Paddle-Signature` (`ts`, `h1` HMAC) checked with a timing-safe compare and a 5-minute window.
- **Locally:** one stateful simulator (`sim/server.mjs`) speaks all three on three ports, with test payment methods (`ok`, `declined`, `insufficient_funds`, `recover_after_2`) and signed webhooks. `tests/stripe-contract.test.ts` runs the Stripe adapter against it through a recording proxy and validates every request and response against Stripe's official OpenAPI spec. That test caught incomplete objects in the simulator twice.

## Limits
- Paddle as merchant of record normally owns the subscription itself. The adapter models charging a saved method; a production Paddle setup would mirror Paddle-managed subscriptions instead (sync mode).
- PayPal and Paddle are not contract-tested yet (both publish OpenAPI specs; the same test applies).
