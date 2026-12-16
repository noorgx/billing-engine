import cors from "@fastify/cors";
import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import Fastify, { type FastifyRequest } from "fastify";
import { z } from "zod";
import { config } from "./config";
import { db } from "./db/client";
import {
	customers,
	invoiceLines,
	invoices,
	plans,
	prorations,
	subscriptions,
} from "./db/schema";
import { buildInvoice } from "./domain/invoice";
import { prorate } from "./domain/proration";
import { billingQueue } from "./jobs/queue";
import { sweep } from "./jobs/sweep";
import {
	BillingError,
	cancel,
	changePlan,
	createCustomer,
	recordUsage,
	recurringAmount,
	subscribe,
	updatePaymentMethod,
	handleWebhook,
} from "./service/billing";
import { advance, now } from "./service/clock";
import { summary } from "./service/metrics";

const app = Fastify({
	logger: { level: process.env.LOG_LEVEL ?? "warn" },
	bodyLimit: 2 * 1024 * 1024,
});
await app.register(cors, { origin: true });

// Keep the raw body: webhook signatures are computed over the exact bytes.
app.addContentTypeParser(
	"application/json",
	{ parseAs: "string" },
	(req, body, done) => {
		(req as FastifyRequest & { rawBody?: string }).rawBody = body as string;
		try {
			done(null, body ? JSON.parse(body as string) : {});
		} catch (e) {
			done(e as Error, undefined);
		}
	},
);

app.setErrorHandler((err, _req, reply) => {
	if (err instanceof BillingError)
		return reply.status(err.status).send({ error: err.message });
	if (err instanceof z.ZodError)
		return reply
			.status(422)
			.send({ error: "invalid request", issues: err.issues });
	app.log.error(err);
	return reply.status(500).send({ error: "internal error" });
});

const Gateway = z.enum(["stripe", "paypal", "paddle"]);

app.post("/customers", async (req, reply) => {
	const b = z
		.object({
			email: z.email(),
			name: z.string().min(1),
			gateway: Gateway,
			paymentToken: z.string().min(1),
			taxRateBps: z.number().int().min(0).max(5000).optional(),
		})
		.parse(req.body);
	return reply.status(201).send(await createCustomer(db, b));
});

app.post("/customers/:id/payment-method", async (req) => {
	const { id } = req.params as { id: string };
	const b = z.object({ paymentToken: z.string().min(1) }).parse(req.body);
	await updatePaymentMethod(db, id, b.paymentToken);
	return { ok: true };
});

/** The customer portal view: subscription, upcoming invoice, history. */
app.get("/customers/:id", async (req) => {
	const { id } = req.params as { id: string };
	const [c] = await db.select().from(customers).where(eq(customers.id, id));
	if (!c) throw new BillingError(404, "customer not found");
	const subs = await db
		.select()
		.from(subscriptions)
		.where(eq(subscriptions.customerId, id))
		.orderBy(desc(subscriptions.createdAt));
	const invs = await db
		.select()
		.from(invoices)
		.where(eq(invoices.customerId, id))
		.orderBy(desc(invoices.createdAt))
		.limit(24);
	const live = subs.find((s) => s.status !== "canceled");
	let upcoming = null;
	if (live) {
		const [p] = await db.select().from(plans).where(eq(plans.id, live.planId));
		const pend = await db
			.select()
			.from(prorations)
			.where(
				and(
					eq(prorations.subscriptionId, live.id),
					isNull(prorations.invoiceId),
				),
			);
		upcoming = buildInvoice({
			items: [
				{
					name: p.name,
					price: { kind: "flat", unitAmount: recurringAmount(p, live.seats) },
					quantity: 1,
					kind: "subscription",
				},
			],
			advance: { start: live.currentPeriodEnd, end: live.currentPeriodEnd },
			arrears: null,
			prorations: pend,
			taxRateBps: c.taxRateBps,
			creditBalance: c.creditBalance,
		});
	}
	return {
		customer: c,
		subscriptions: subs,
		invoices: invs,
		upcoming,
		plans: await db.select().from(plans),
	};
});

app.get("/customers", async (req) => {
	const q = z
		.object({ limit: z.coerce.number().int().max(500).default(50) })
		.parse(req.query);
	return db
		.select({
			id: customers.id,
			email: customers.email,
			name: customers.name,
			gateway: customers.gateway,
			plan: subscriptions.planId,
			status: subscriptions.status,
			seats: subscriptions.seats,
		})
		.from(customers)
		.leftJoin(subscriptions, eq(subscriptions.customerId, customers.id))
		.orderBy(desc(customers.createdAt))
		.limit(q.limit);
});

app.post("/subscriptions", async (req, reply) => {
	const b = z
		.object({
			customerId: z.uuid(),
			planId: z.string(),
			seats: z.number().int().min(1).max(10_000).optional(),
		})
		.parse(req.body);
	const r = await subscribe(db, b);
	if (r.invoiceId)
		await billingQueue.add(
			"charge",
			{ kind: "charge", invoiceId: r.invoiceId, attempt: 1 },
			{ jobId: `charge-${r.invoiceId}-1` },
		);
	return reply.status(201).send(r);
});

/** Plan or seat change. ?preview=1 returns the proration without changing anything. */
app.post("/subscriptions/:id/change", async (req) => {
	const { id } = req.params as { id: string };
	const b = z
		.object({
			planId: z.string(),
			seats: z.number().int().min(1).max(10_000).optional(),
		})
		.parse(req.body);
	if ((req.query as { preview?: string }).preview === "1") {
		const [s] = await db
			.select()
			.from(subscriptions)
			.where(eq(subscriptions.id, id));
		if (!s) throw new BillingError(404, "subscription not found");
		const ps = await db
			.select()
			.from(plans)
			.where(inArray(plans.id, [s.planId, b.planId]));
		const from = ps.find((p) => p.id === s.planId)!;
		const to = ps.find((p) => p.id === b.planId);
		if (!to) throw new BillingError(404, "plan not found");
		const lines =
			s.status === "active"
				? prorate(
						{ start: s.currentPeriodStart, end: s.currentPeriodEnd },
						await now(db),
						recurringAmount(from, s.seats),
						recurringAmount(to, b.seats ?? s.seats),
						{ from: from.name, to: to.name },
					)
				: [];
		return {
			preview: true,
			prorations: lines,
			net: lines.reduce((a, l) => a + l.amount, 0),
		};
	}
	return changePlan(db, id, b);
});

app.post("/subscriptions/:id/cancel", async (req) => {
	const { id } = req.params as { id: string };
	const b = z
		.object({ atPeriodEnd: z.boolean().default(true) })
		.parse(req.body ?? {});
	return cancel(db, id, b.atPeriodEnd);
});

const UsageEvent = z.object({
	id: z.string().min(1).max(200),
	subscriptionId: z.uuid(),
	metric: z.string().min(1).max(64),
	quantity: z.number().int().positive().max(1e9),
	occurredAt: z.iso.datetime().optional(),
});
app.post("/usage", async (req, reply) => {
	const b = z
		.object({ events: z.array(UsageEvent).min(1).max(1000) })
		.parse(req.body);
	const accepted = await recordUsage(db, b.events);
	return reply
		.status(202)
		.send({
			received: b.events.length,
			accepted,
			duplicates: b.events.length - accepted,
		});
});

app.get("/invoices", async (req) => {
	const q = z
		.object({
			status: z.enum(["open", "paid", "uncollectible", "void"]).optional(),
			limit: z.coerce.number().int().max(500).default(50),
		})
		.parse(req.query);
	return db
		.select({
			invoice: invoices,
			email: customers.email,
			gateway: customers.gateway,
		})
		.from(invoices)
		.innerJoin(customers, eq(customers.id, invoices.customerId))
		.where(q.status ? eq(invoices.status, q.status) : undefined)
		.orderBy(desc(invoices.createdAt))
		.limit(q.limit);
});

app.get("/invoices/:id", async (req) => {
	const { id } = req.params as { id: string };
	const [inv] = await db.select().from(invoices).where(eq(invoices.id, id));
	if (!inv) throw new BillingError(404, "invoice not found");
	return {
		...inv,
		lines: await db
			.select()
			.from(invoiceLines)
			.where(eq(invoiceLines.invoiceId, id)),
	};
});

app.post("/webhooks/:gateway", async (req, reply) => {
	const gateway = Gateway.parse((req.params as { gateway: string }).gateway);
	try {
		const result = await handleWebhook(
			db,
			gateway,
			(req as FastifyRequest & { rawBody?: string }).rawBody ?? "",
			req.headers as Record<string, string>,
		);
		return { result };
	} catch (e) {
		if (e instanceof Error && /signature|verif/i.test(e.message))
			return reply.status(400).send({ error: "signature verification failed" });
		throw e;
	}
});

app.get("/metrics/summary", async () => summary(db));

// ---- test clock and operations (local and staging only) ----
app.get("/admin/clock", async () => ({
	now: await now(db),
	testClock: config.testClock,
}));
app.post("/admin/clock/advance", async (req) => {
	if (!config.testClock) throw new BillingError(403, "test clock is off");
	const b = z
		.object({
			seconds: z
				.number()
				.int()
				.positive()
				.max(366 * 86_400),
		})
		.parse(req.body);
	return { now: await advance(db, b.seconds) };
});
app.post("/admin/sweep", async () => sweep(db));
app.get("/admin/queues", async () =>
	billingQueue.getJobCounts(
		"waiting",
		"active",
		"delayed",
		"failed",
		"completed",
	),
);
app.get("/health", async () => {
	await db.execute(sql`select 1`);
	return { ok: true };
});

await app.listen({ port: config.port, host: "0.0.0.0" });
console.log(`billing api on :${config.port}`);
