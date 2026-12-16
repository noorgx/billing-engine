# 0003. Exactly-once billing from at-least-once parts

Date: 2026-12-16. Status: accepted.

Queues retry, gateways redeliver webhooks and clients resend. Each layer has a key the database enforces:

| Step | Key | Effect of a repeat |
|---|---|---|
| Usage event | client event id, primary key | `ON CONFLICT DO NOTHING`; the response counts duplicates |
| Invoice | `UNIQUE (subscription_id, period_start)` | a rerun renewal creates nothing |
| Renewal job | BullMQ job id `renew-<sub>-<period end>` | queued once per period |
| Charge | gateway idempotency key `<invoice>:<attempt>` | the gateway returns the first result |
| Payment row | `UNIQUE (invoice_id, attempt)` | recorded once |
| Gateway webhook | `webhook_inbox (gateway, event_id)` primary key | ignored |

A charge whose response is lost (timeout after the gateway took the money) is settled by the webhook. Measured in the 12-month simulation: 0 invoices billed twice, 0 invoices paid twice, and the engine's ledger equal to each gateway's captured total to the cent.
