# Billing Engine: subscriptions, usage and dunning over Stripe, PayPal and Paddle

Showcase project (not client work). A billing engine for a SaaS product.

- **Subscriptions:** trials, seats, proration to the second.
- **Usage:** metering with tiered prices, 43,143 events/s ingested.
- **Invoices:** tax, customer credit, dunning with retries.
- **Gateways:** one interface over Stripe, PayPal and Paddle.
- **UI:** customer portal and an MRR / churn / LTV dashboard.

![Revenue dashboard](docs/screenshots/1-revenue.png)

## Results

Measured locally. API, worker and gateway simulator on the host; Postgres and Redis in Docker. Raw output: `artifacts/`.

**A year of billing** (`scripts/simulate.ts 400 365`: test clock, 400 customers, 3 gateways, 4 card behaviours)

| What | Number |
|---|---|
| Invoices | 3,413: 3,410 paid, 3 uncollectible (cards never fixed), 0 left open |
| Billed twice / paid twice | **0 / 0** (unique keys at every step, ADR 0003) |
| Gateway captured vs engine ledger | **equal to the cent** on each gateway: Stripe $514,439.25, PayPal $254,286.24, Paddle $120,122.82 |
| Ledger vs paid invoices | equal |
| Dunning | 23 invoices recovered after failed attempts; 12 customers fixed their card in the portal |
| Plan changes | 103 upgrades and 48 downgrades, prorated; 134 cancellations at period end |
| End state | MRR $44,732, ARR $537k, 270 live, monthly churn 3.6%, ARPU $165.67, LTV $4.6k |
| Run time | 153 s for 365 simulated days |

**Usage ingestion** (`scripts/load_usage.ts 30 32 100`: 32 workers, batches of 100, every 10th batch resent)

| What | Number |
|---|---|
| Throughput | **43,143 events/s** (12,957 requests in 30 s) |
| Errors | 0 |
| Resent events | 127,800, all counted as duplicates; stored = accepted (1,167,900) |
| Latency per batch | p50 61 ms, p95 156 ms, p99 423 ms |

**Correctness tests:** 16 Vitest tests:
- money and rounding
- graduated and volume tiers
- calendar months (Jan 31 to Feb 28/29)
- proration
- invoices with tax and credit
- the dunning state machine
- a Stripe contract test: the engine's Stripe adapter runs through a recording proxy, and every request and response is validated against Stripe's official OpenAPI spec

`scripts/smoke.ts` covers every gateway through trial, renewal, usage, a failing card recovering on its third attempt, and a prorated upgrade.

## What testing found

No separate bug log. The year run and the usage load test above are the findings: 0 billed twice, 0 paid twice, gateway totals equal to the ledger to the cent.

## How it works

1. **Subscribe:** a 14-day trial and no charge. At the trial end the first period is invoiced in advance.
2. **Usage:** `POST /usage` with client event ids; a resend is a no-op. Usage is billed in arrears on the next invoice, with graduated tiers (Scale: 100,000 calls included, then $0.50 per 1,000, then $0.30 per 1,000 above 1M).
3. **Plan or seat change:** a credit for the unused part of the old price and a charge for the rest of the period at the new one, by the second. `?preview=1` shows it before saving.
4. **Renewal:** a sweep finds ended periods and queues one BullMQ job each, with a deterministic job id. The job locks the subscription and creates the invoice; `UNIQUE (subscription, period)` makes a rerun a no-op. Then it queues the charge.
5. **Charge:** through the customer's gateway, with idempotency key `invoice:attempt`. A failure moves the subscription to `past_due` and schedules retries 1, 3, 5 and 7 days after the first failure. After the last retry the subscription is canceled and the invoice marked uncollectible. A new card from the portal retries at once.
6. **Webhooks:** verified per gateway:
   - Stripe: `Stripe-Signature` through the SDK
   - PayPal: the verify-webhook-signature API
   - Paddle: HMAC with a timing-safe compare

   Deduplicated by event id, they settle an invoice whose charge response was lost.
7. **Metrics:** daily snapshots of MRR, live, new, churned, collected and failed. LTV = ARPU / monthly churn.

Stack: Node.js 24 · TypeScript · Fastify 5 · PostgreSQL 17 (Drizzle) · BullMQ on Redis · Stripe SDK · PayPal and Paddle REST · Vitest · React 19 + shadcn/ui · Terraform (AWS ECS, RDS, ElastiCache, WAF)

Code layout:

```
src/domain/    pure: money, pricing tiers, proration, invoice builder, dunning states
src/service/   billing (subscribe, change, renew, charge, webhooks), clock, metrics
src/gateways/  one interface; Stripe (SDK), PayPal and Paddle (REST)
src/jobs/      BullMQ queue and the sweep
src/db/        Drizzle schema and generated migrations
sim/           Stripe, PayPal and Paddle simulator; Stripe shapes generated from the official spec
contracts/     the Stripe OpenAPI operations used (MIT, Stripe)
web/           dashboard and portal (React, shadcn/ui)
```

## Screenshots

<!-- gallery:screenshots:start -->
4 screenshots from local runs (showcase, not client data).

<table>
<tr><td width="50%" valign="top"><a href="docs/screenshots/1-revenue.png"><img src="docs/screenshots/1-revenue.png" alt="Revenue dashboard: MRR, churn and LTV"></a><br><sub>Revenue dashboard: MRR, churn and LTV</sub></td><td width="50%" valign="top"><a href="docs/screenshots/2-invoices.png"><img src="docs/screenshots/2-invoices.png" alt="Invoices"></a><br><sub>Invoices</sub></td></tr>
<tr><td width="50%" valign="top"><a href="docs/screenshots/3-customers.png"><img src="docs/screenshots/3-customers.png" alt="Customers"></a><br><sub>Customers</sub></td><td width="50%" valign="top"><a href="docs/screenshots/4-portal.png"><img src="docs/screenshots/4-portal.png" alt="Customer portal"></a><br><sub>Customer portal</sub></td></tr>
</table>
<!-- gallery:screenshots:end -->

## Architecture

<!-- gallery:architecture:start -->
Nine draw.io diagrams; source in `docs/diagrams/architecture.drawio`. Click for full size.

<table>
<tr><td width="33%" valign="top"><a href="docs/diagrams/1-context.png"><img src="docs/diagrams/1-context.png" alt="1. System context"></a><br><sub>1. System context</sub></td><td width="33%" valign="top"><a href="docs/diagrams/2-containers.png"><img src="docs/diagrams/2-containers.png" alt="2. Containers"></a><br><sub>2. Containers</sub></td><td width="33%" valign="top"><a href="docs/diagrams/3-deployment.png"><img src="docs/diagrams/3-deployment.png" alt="3. Deployment (AWS)"></a><br><sub>3. Deployment (AWS)</sub></td></tr>
<tr><td width="33%" valign="top"><a href="docs/diagrams/4-data-flow.png"><img src="docs/diagrams/4-data-flow.png" alt="4. Data flow"></a><br><sub>4. Data flow</sub></td><td width="33%" valign="top"><a href="docs/diagrams/5-sequence.png"><img src="docs/diagrams/5-sequence.png" alt="5. Sequence: renewal and dunning"></a><br><sub>5. Sequence: renewal and dunning</sub></td><td width="33%" valign="top"><a href="docs/diagrams/6-use-cases.png"><img src="docs/diagrams/6-use-cases.png" alt="6. Use cases"></a><br><sub>6. Use cases</sub></td></tr>
<tr><td width="33%" valign="top"><a href="docs/diagrams/7-modules.png"><img src="docs/diagrams/7-modules.png" alt="7. Modules"></a><br><sub>7. Modules</sub></td><td width="33%" valign="top"><a href="docs/diagrams/8-data-model.png"><img src="docs/diagrams/8-data-model.png" alt="8. ERD"></a><br><sub>8. ERD</sub></td><td width="33%" valign="top"><a href="docs/diagrams/9-state-machines.png"><img src="docs/diagrams/9-state-machines.png" alt="9. State machines"></a><br><sub>9. State machines</sub></td></tr>
</table>
<!-- gallery:architecture:end -->

## Run it

```sh
docker compose up -d db redis && npm ci && npm run migrate
node sim/server.mjs &                       # gateway simulator on :12111-12113
node --import tsx src/main.ts &             # API on :8030
node --import tsx src/worker.ts &           # worker
npx tsx scripts/smoke.ts                    # one flow per gateway, asserted
npx tsx scripts/simulate.ts 400 365         # a year, reconciled (resets the local database)
cd web && npm ci && npm run dev             # http://localhost:5193
```

The full stack also runs in Docker: `docker compose --profile app up -d`.

## Cloud version

`deploy/terraform`:
- VPC with private subnets
- ECS Fargate: API x2 behind an ALB with TLS 1.3 and a WAF rate limit; worker x2
- RDS PostgreSQL 17 (Multi-AZ, 14 days of point-in-time recovery)
- ElastiCache Redis with `noeviction` for BullMQ
- Secrets Manager for gateway keys
- a one-off migration task and CloudWatch alarms

Production sets `TEST_CLOCK=0` and the live gateway URLs.

Rough monthly cost, us-east-1: about $285. RDS about $100, ElastiCache about $47, Fargate about $72, NAT about $35, ALB and WAF about $30. Gateway fees are on top: card rates are percentage-based per gateway.

## Decisions

<!-- gallery:decisions:start -->
- [0001. One gateway interface, three adapters, simulators checked against the real contracts](docs/adr/0001-one-gateway-interface.md)
- [0002. Money, periods and proration rules](docs/adr/0002-money-and-proration.md)
- [0003. Exactly-once billing from at-least-once parts](docs/adr/0003-idempotency-everywhere.md)
- [0004. A test clock, and sweeps instead of one timer per subscription](docs/adr/0004-test-clock-and-sweeps.md)
<!-- gallery:decisions:end -->

## Limits

- Paddle as merchant of record normally owns the subscription lifecycle. The adapter charges a saved method; a real Paddle integration would mirror Paddle's subscriptions (ADR 0001).
- Tax is a flat rate per customer. Real VAT and sales tax belong to Stripe Tax or Paddle.
- PayPal and Paddle simulators are not contract-tested yet (Stripe is).
- Invoices are JSON in the portal; PDF rendering and emailing are not built.

## Todo (needs the owner)

- Stripe test-mode account, PayPal sandbox app, Paddle sandbox: keys into `.env`, then the same smoke test against the real sandboxes.
- AWS account and certificate for `terraform apply`.
- GitHub Actions billing, so CI runs.
