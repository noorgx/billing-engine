# 0004. A test clock, and sweeps instead of one timer per subscription

Date: 2026-12-16. Status: accepted.

## Decision
- **Clock:** "now" for billing comes from `clock()`. With `TEST_CLOCK=1` it reads a row in Postgres, which `/admin/clock/advance` moves, like Stripe test clocks. A year of billing for 400 customers runs in under 3 minutes (`scripts/simulate.ts`) through the same API, worker and gateways as production.
- **Sweeps:** a sweep (every 5 s, or on demand) finds subscriptions whose period ended and open invoices whose retry time came, and queues one BullMQ job each with a deterministic id. There are no per-subscription delayed jobs: they would have to be moved on every plan change, pause or clock jump, and a lost one would never bill.
- **Dunning:** retries 1, 3, 5 and 7 days after the first failure, then the subscription is canceled and the invoice marked uncollectible. A new card from the portal retries open invoices at once.
- **Metrics:** a daily snapshot (MRR, live, new, churned, collected, failed) is recomputed for yesterday and today on each sweep, so the closed day is final after its renewals ran.
