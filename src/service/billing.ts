import { and, eq, gte, inArray, isNull, lt, lte, sql } from "drizzle-orm";
import type { Db, Tx } from "../db/client";
import {
	customers,
	invoiceLines,
	invoices,
	payments,
	plans,
	prorations,
	subscriptions,
	usageEvents,
	webhookInbox,
} from "../db/schema";
import { next, type SubStatus } from "../domain/dunning";
import { buildInvoice, type Item } from "../domain/invoice";
import type { Currency } from "../domain/money";
import { addMonths, prorate } from "../domain/proration";
import { gateways } from "../gateways";
import type { GatewayName } from "../gateways/types";
import { now } from "./clock";

export class BillingError extends Error {
	constructor(
		public status: number,
		message: string,
	) {
		super(message);
	}
}

type Plan = typeof plans.$inferSelect;
type Sub = typeof subscriptions.$inferSelect;

/** The recurring fee of a plan for a number of seats (first seat included in the base). */
export function recurringAmount(plan: Plan, seats: number): number {
	return plan.baseAmount + (plan.seatAmount ?? 0) * Math.max(0, seats - 1);
}

async function plan(tx: Db | Tx, id: string): Promise<Plan> {
	const [p] = await tx.select().from(plans).where(eq(plans.id, id));
	if (!p) throw new BillingError(404, `plan ${id} not found`);
	return p;
}

// ---------------- customers ----------------

export async function createCustomer(
	db: Db,
	input: {
		email: string;
		name: string;
		gateway: GatewayName;
		paymentToken: string;
		taxRateBps?: number;
	},
) {
	const gw = gateways()[input.gateway];
	const gatewayCustomerId = await gw.createCustomer(input.email);
	const paymentMethodId = await gw.savePaymentMethod(
		gatewayCustomerId,
		input.paymentToken,
	);
	const [c] = await db
		.insert(customers)
		.values({
			email: input.email,
			name: input.name,
			gateway: input.gateway,
			gatewayCustomerId,
			paymentMethodId,
			taxRateBps: input.taxRateBps ?? 0,
			createdAt: await now(db),
		})
		.returning();
	return c;
}

export async function updatePaymentMethod(
	db: Db,
	customerId: string,
	token: string,
) {
	const [c] = await db
		.select()
		.from(customers)
		.where(eq(customers.id, customerId));
	if (!c) throw new BillingError(404, "customer not found");
	const pm = await gateways()[c.gateway].savePaymentMethod(
		c.gatewayCustomerId,
		token,
	);
	await db
		.update(customers)
		.set({ paymentMethodId: pm })
		.where(eq(customers.id, customerId));
	// Past-due invoices get retried at once with the new card.
	await db
		.update(invoices)
		.set({ nextAttemptAt: await now(db) })
		.where(
			and(eq(invoices.customerId, customerId), eq(invoices.status, "open")),
		);
}

// ---------------- subscriptions ----------------

/**
 * Starts a subscription. With a trial, nothing is charged until the trial ends. Without one, the first
 * period is invoiced now and the returned invoice id is charged by the worker.
 */
export async function subscribe(
	db: Db,
	input: { customerId: string; planId: string; seats?: number },
) {
	return db.transaction(async (tx) => {
		const p = await plan(tx, input.planId);
		const t = await now(tx);
		const live = await tx
			.select({ id: subscriptions.id })
			.from(subscriptions)
			.where(
				and(
					eq(subscriptions.customerId, input.customerId),
					inArray(subscriptions.status, [
						"trialing",
						"active",
						"past_due",
						"paused",
					]),
				),
			);
		if (live.length)
			throw new BillingError(409, "customer already has a live subscription");
		const trialEnd =
			p.trialDays > 0 ? new Date(t.getTime() + p.trialDays * 86_400_000) : null;
		const anchor = trialEnd ?? t;
		const [s] = await tx
			.insert(subscriptions)
			.values({
				customerId: input.customerId,
				planId: p.id,
				status: trialEnd ? "trialing" : "active",
				seats: input.seats ?? 1,
				anchor,
				// During a trial the "period" is the trial itself; billing starts at its end.
				currentPeriodStart: t,
				currentPeriodEnd: trialEnd ?? addMonths(anchor, p.intervalMonths),
				trialEnd,
				createdAt: t,
			})
			.returning();
		const invoiceId = trialEnd
			? null
			: await invoiceFor(tx, s, p, { start: t, end: s.currentPeriodEnd }, null);
		return { subscription: s, invoiceId };
	});
}

/** Plan or seat change now, prorated to the second. The proration lines go on the next invoice. */
export async function changePlan(
	db: Db,
	subId: string,
	input: { planId: string; seats?: number },
) {
	return db.transaction(async (tx) => {
		const [s] = await tx
			.select()
			.from(subscriptions)
			.where(eq(subscriptions.id, subId))
			.for("update");
		if (!s) throw new BillingError(404, "subscription not found");
		if (s.status !== "active" && s.status !== "trialing")
			throw new BillingError(409, `cannot change a ${s.status} subscription`);
		const [from, to] = [await plan(tx, s.planId), await plan(tx, input.planId)];
		const seats = input.seats ?? s.seats;
		const t = await now(tx);
		let lines: ReturnType<typeof prorate> = [];
		if (s.status === "active") {
			lines = prorate(
				{ start: s.currentPeriodStart, end: s.currentPeriodEnd },
				t,
				recurringAmount(from, s.seats),
				recurringAmount(to, seats),
				{
					from: `${from.name} x ${s.seats}`,
					to: `${to.name} x ${seats}`,
				},
			);
			if (lines.length)
				await tx
					.insert(prorations)
					.values(
						lines.map((l) => ({ ...l, subscriptionId: s.id, createdAt: t })),
					);
		}
		const [updated] = await tx
			.update(subscriptions)
			.set({ planId: to.id, seats })
			.where(eq(subscriptions.id, s.id))
			.returning();
		return {
			subscription: updated,
			prorations: lines,
			net: lines.reduce((a, l) => a + l.amount, 0),
		};
	});
}

export async function cancel(db: Db, subId: string, atPeriodEnd: boolean) {
	const t = await now(db);
	const [s] = await db
		.update(subscriptions)
		.set(
			atPeriodEnd
				? { cancelAtPeriodEnd: true }
				: {
						status: "canceled",
						canceledAt: t,
						cancelReason: "canceled by customer",
					},
		)
		.where(
			and(
				eq(subscriptions.id, subId),
				sql`${subscriptions.status} <> 'canceled'`,
			),
		)
		.returning();
	if (!s) throw new BillingError(404, "no live subscription with that id");
	return s;
}

// ---------------- usage ----------------

/** Stores usage events; the client's event id makes a resent batch a no-op. Returns how many were new. */
export async function recordUsage(
	db: Db,
	events: {
		id: string;
		subscriptionId: string;
		metric: string;
		quantity: number;
		occurredAt?: string;
	}[],
) {
	if (!events.length) return 0;
	const t = await now(db);
	const rows = await db
		.insert(usageEvents)
		.values(
			events.map((e) => ({
				id: e.id,
				subscriptionId: e.subscriptionId,
				metric: e.metric,
				quantity: e.quantity,
				occurredAt: e.occurredAt ? new Date(e.occurredAt) : t,
			})),
		)
		.onConflictDoNothing()
		.returning({ id: usageEvents.id });
	return rows.length;
}

async function usageFor(
	tx: Tx,
	subId: string,
	metric: string,
	start: Date,
	end: Date,
): Promise<number> {
	const [r] = await tx
		.select({ q: sql<string>`coalesce(sum(${usageEvents.quantity}), 0)` })
		.from(usageEvents)
		.where(
			and(
				eq(usageEvents.subscriptionId, subId),
				eq(usageEvents.metric, metric),
				gte(usageEvents.occurredAt, start),
				lt(usageEvents.occurredAt, end),
			),
		);
	return Number(r.q);
}

// ---------------- invoices ----------------

/**
 * Creates the invoice for one period: the fee in advance, usage of the previous period in arrears,
 * and any unbilled prorations. Returns null if this period was already invoiced (safe to rerun).
 */
async function invoiceFor(
	tx: Tx,
	s: Sub,
	p: Plan,
	advance: { start: Date; end: Date },
	arrears: { start: Date; end: Date } | null,
): Promise<string | null> {
	const [c] = await tx
		.select()
		.from(customers)
		.where(eq(customers.id, s.customerId))
		.for("update");
	const items: Item[] = [
		{
			name: `${p.name}${s.seats > 1 ? ` x ${s.seats} seats` : ""}`,
			price: { kind: "flat", unitAmount: recurringAmount(p, s.seats) },
			quantity: 1,
			kind: "subscription",
		},
	];
	if (p.usagePrice && p.usageMetric && arrears) {
		items.push({
			name: `${p.usageMetric.replace("_", " ")}`,
			price: p.usagePrice,
			quantity: await usageFor(
				tx,
				s.id,
				p.usageMetric,
				arrears.start,
				arrears.end,
			),
			kind: "usage",
		});
	}
	const pending = await tx
		.select()
		.from(prorations)
		.where(
			and(eq(prorations.subscriptionId, s.id), isNull(prorations.invoiceId)),
		);
	const draft = buildInvoice({
		items,
		advance,
		arrears,
		prorations: pending,
		taxRateBps: c.taxRateBps,
		creditBalance: c.creditBalance,
	});
	const t = await now(tx);
	const [inv] = await tx
		.insert(invoices)
		.values({
			customerId: c.id,
			subscriptionId: s.id,
			status: draft.amountDue === 0 ? "paid" : "open",
			currency: p.currency,
			subtotal: draft.subtotal,
			tax: draft.tax,
			total: draft.total,
			creditApplied: draft.creditApplied,
			amountDue: draft.amountDue,
			periodStart: advance.start,
			periodEnd: advance.end,
			nextAttemptAt: draft.amountDue === 0 ? null : t,
			paidAt: draft.amountDue === 0 ? t : null,
			createdAt: t,
		})
		.onConflictDoNothing({
			target: [invoices.subscriptionId, invoices.periodStart],
		})
		.returning();
	if (!inv) return null;
	await tx
		.insert(invoiceLines)
		.values(draft.lines.map((l) => ({ ...l, invoiceId: inv.id })));
	if (pending.length)
		await tx
			.update(prorations)
			.set({ invoiceId: inv.id })
			.where(
				inArray(
					prorations.id,
					pending.map((x) => x.id),
				),
			);
	await tx
		.update(customers)
		.set({ creditBalance: draft.creditLeft })
		.where(eq(customers.id, c.id));
	return inv.status === "open" ? inv.id : null;
}

/**
 * Renewal at the end of a period (or trial). Locks the subscription, invoices the next period and
 * moves the period forward, all in one transaction. Returns the invoice to charge, if any.
 */
export async function renew(db: Db, subId: string): Promise<string | null> {
	return db.transaction(async (tx) => {
		const [s] = await tx
			.select()
			.from(subscriptions)
			.where(eq(subscriptions.id, subId))
			.for("update");
		const t = await now(tx);
		if (
			!s ||
			s.currentPeriodEnd > t ||
			s.status === "canceled" ||
			s.status === "paused"
		)
			return null;
		if (s.cancelAtPeriodEnd) {
			await tx
				.update(subscriptions)
				.set({
					status: "canceled",
					canceledAt: s.currentPeriodEnd,
					cancelReason: "canceled at period end",
				})
				.where(eq(subscriptions.id, s.id));
			return null;
		}
		if (s.status === "past_due") return null; // no new period while the last one is unpaid
		const p = await plan(tx, s.planId);
		const wasTrial = s.status === "trialing";
		const start = s.currentPeriodEnd;
		const end = addMonths(
			s.anchor,
			monthsBetween(s.anchor, start) + p.intervalMonths,
		);
		const arrears = wasTrial
			? null
			: { start: s.currentPeriodStart, end: s.currentPeriodEnd };
		const invoiceId = await invoiceFor(tx, s, p, { start, end }, arrears);
		await tx
			.update(subscriptions)
			.set({
				currentPeriodStart: start,
				currentPeriodEnd: end,
				status: wasTrial ? "active" : s.status,
			})
			.where(eq(subscriptions.id, s.id));
		return invoiceId;
	});
}

function monthsBetween(a: Date, b: Date): number {
	return (
		(b.getUTCFullYear() - a.getUTCFullYear()) * 12 +
		(b.getUTCMonth() - a.getUTCMonth())
	);
}

/** Subscriptions whose period has ended, oldest first. */
export async function dueRenewals(
	db: Db,
	limit = 1000,
): Promise<{ id: string; end: Date }[]> {
	const t = await now(db);
	return db
		.select({ id: subscriptions.id, end: subscriptions.currentPeriodEnd })
		.from(subscriptions)
		.where(
			and(
				inArray(subscriptions.status, ["trialing", "active"]),
				lte(subscriptions.currentPeriodEnd, t),
			),
		)
		.orderBy(subscriptions.currentPeriodEnd)
		.limit(limit);
}

/** Open invoices whose next attempt is due. */
export async function dueCharges(
	db: Db,
	limit = 1000,
): Promise<{ id: string; attempt: number }[]> {
	const t = await now(db);
	const rows = await db
		.select({ id: invoices.id, attempts: invoices.attemptCount })
		.from(invoices)
		.where(and(eq(invoices.status, "open"), lte(invoices.nextAttemptAt, t)))
		.orderBy(invoices.nextAttemptAt)
		.limit(limit);
	return rows.map((r) => ({ id: r.id, attempt: r.attempts + 1 }));
}

// ---------------- charging and dunning ----------------

/**
 * Charges an open invoice once for a given attempt number. The gateway idempotency key is
 * invoice:attempt and the payments table is unique on it, so a retried job cannot charge twice.
 */
export async function charge(
	db: Db,
	invoiceId: string,
	attempt: number,
): Promise<"paid" | "failed" | "skipped"> {
	const [inv] = await db
		.select()
		.from(invoices)
		.where(eq(invoices.id, invoiceId));
	if (!inv || inv.status !== "open" || inv.attemptCount >= attempt)
		return "skipped";
	const [c] = await db
		.select()
		.from(customers)
		.where(eq(customers.id, inv.customerId));
	if (!c.paymentMethodId) return "skipped";
	const result = await gateways()[c.gateway].charge({
		invoiceId: inv.id,
		amount: inv.amountDue,
		currency: inv.currency as Currency,
		gatewayCustomerId: c.gatewayCustomerId,
		paymentMethodId: c.paymentMethodId,
		idempotencyKey: `${inv.id}:${attempt}`,
	});
	return db.transaction(async (tx) => {
		const [locked] = await tx
			.select()
			.from(invoices)
			.where(eq(invoices.id, invoiceId))
			.for("update");
		const t = await now(tx);
		const inserted = await tx
			.insert(payments)
			.values({
				invoiceId,
				gateway: c.gateway,
				attempt,
				amount: inv.amountDue,
				succeeded: result.ok,
				code: result.ok ? null : result.code,
				reference: result.reference,
				createdAt: t,
			})
			.onConflictDoNothing()
			.returning({ id: payments.id });
		if (!inserted.length || locked.status !== "open") return "skipped";
		if (result.ok) {
			await markPaid(tx, locked.id, locked.subscriptionId, t, attempt);
			return "paid";
		}
		const [s] = await tx
			.select()
			.from(subscriptions)
			.where(eq(subscriptions.id, locked.subscriptionId))
			.for("update");
		const first = locked.firstFailedAt ?? t;
		const tr = next(
			s.status === "trialing" ? "active" : (s.status as SubStatus),
			{ type: "payment_failed", attempt },
			t,
			first,
		);
		await tx
			.update(invoices)
			.set({
				attemptCount: attempt,
				firstFailedAt: first,
				nextAttemptAt: tr.retryAt,
				status: tr.status === "canceled" ? "uncollectible" : "open",
			})
			.where(eq(invoices.id, locked.id));
		await tx
			.update(subscriptions)
			.set(
				tr.status === "canceled"
					? { status: "canceled", canceledAt: t, cancelReason: tr.reason }
					: { status: tr.status },
			)
			.where(eq(subscriptions.id, s.id));
		return "failed";
	});
}

async function markPaid(
	tx: Tx,
	invoiceId: string,
	subId: string,
	t: Date,
	attempt: number,
) {
	await tx
		.update(invoices)
		.set({
			status: "paid",
			paidAt: t,
			attemptCount: attempt,
			nextAttemptAt: null,
		})
		.where(eq(invoices.id, invoiceId));
	await tx
		.update(subscriptions)
		.set({ status: "active" })
		.where(
			and(eq(subscriptions.id, subId), eq(subscriptions.status, "past_due")),
		);
}

/**
 * A gateway webhook: verified by the adapter, deduplicated by event id. It settles an invoice whose
 * charge response was lost (timeout after the gateway took the money). Failures are already handled
 * by the charge call, so a failed-payment event only gets recorded.
 */
export async function handleWebhook(
	db: Db,
	gateway: GatewayName,
	raw: string,
	headers: Record<string, string | undefined>,
) {
	const ev = await gateways()[gateway].parseWebhook(raw, headers);
	if (!ev) return "ignored";
	return db.transaction(async (tx) => {
		const fresh = await tx
			.insert(webhookInbox)
			.values({ gateway, eventId: ev.eventId })
			.onConflictDoNothing()
			.returning();
		if (!fresh.length) return "duplicate";
		if (!ev.succeeded) return "recorded";
		const [inv] = await tx
			.select()
			.from(invoices)
			.where(eq(invoices.id, ev.invoiceId))
			.for("update");
		if (!inv || inv.status !== "open") return "already settled";
		await markPaid(
			tx,
			inv.id,
			inv.subscriptionId,
			await now(tx),
			inv.attemptCount + 1,
		);
		return "settled";
	});
}
