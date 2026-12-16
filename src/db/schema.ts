import { sql } from "drizzle-orm";
import {
	bigint,
	boolean,
	check,
	date,
	index,
	integer,
	jsonb,
	pgEnum,
	pgTable,
	primaryKey,
	text,
	timestamp,
	unique,
	uuid,
} from "drizzle-orm/pg-core";
import type { Price } from "../domain/pricing";

const ts = (name: string) =>
	timestamp(name, { withTimezone: true, mode: "date" });
const money = (name: string) => bigint(name, { mode: "number" });

export const gatewayEnum = pgEnum("gateway", ["stripe", "paypal", "paddle"]);
export const subStatus = pgEnum("sub_status", [
	"trialing",
	"active",
	"past_due",
	"paused",
	"canceled",
]);
export const invoiceStatus = pgEnum("invoice_status", [
	"open",
	"paid",
	"uncollectible",
	"void",
]);

export const plans = pgTable("plans", {
	id: text("id").primaryKey(),
	name: text("name").notNull(),
	currency: text("currency").notNull(),
	intervalMonths: integer("interval_months").notNull().default(1),
	baseAmount: money("base_amount").notNull(),
	// Per seat above the first; null = no seats.
	seatAmount: money("seat_amount"),
	trialDays: integer("trial_days").notNull().default(0),
	usageMetric: text("usage_metric"),
	usagePrice: jsonb("usage_price").$type<Price>(),
});

export const customers = pgTable(
	"customers",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		email: text("email").notNull().unique(),
		name: text("name").notNull(),
		gateway: gatewayEnum("gateway").notNull(),
		gatewayCustomerId: text("gateway_customer_id").notNull(),
		paymentMethodId: text("payment_method_id"),
		taxRateBps: integer("tax_rate_bps").notNull().default(0),
		creditBalance: money("credit_balance").notNull().default(0),
		createdAt: ts("created_at").notNull(),
	},
	(t) => [check("credit_non_negative", sql`${t.creditBalance} >= 0`)],
);

export const subscriptions = pgTable(
	"subscriptions",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		customerId: uuid("customer_id")
			.notNull()
			.references(() => customers.id),
		planId: text("plan_id")
			.notNull()
			.references(() => plans.id),
		status: subStatus("status").notNull(),
		seats: integer("seats").notNull().default(1),
		anchor: ts("anchor").notNull(),
		currentPeriodStart: ts("current_period_start").notNull(),
		currentPeriodEnd: ts("current_period_end").notNull(),
		trialEnd: ts("trial_end"),
		cancelAtPeriodEnd: boolean("cancel_at_period_end").notNull().default(false),
		canceledAt: ts("canceled_at"),
		cancelReason: text("cancel_reason"),
		createdAt: ts("created_at").notNull(),
	},
	(t) => [
		// The renewal sweep: live subscriptions whose period has ended.
		index("subscriptions_due").on(t.status, t.currentPeriodEnd),
		index("subscriptions_customer").on(t.customerId),
		check("seats_positive", sql`${t.seats} >= 1`),
	],
);

// The client's event id is the primary key: a resent batch adds nothing.
export const usageEvents = pgTable(
	"usage_events",
	{
		id: text("id").primaryKey(),
		subscriptionId: uuid("subscription_id")
			.notNull()
			.references(() => subscriptions.id),
		metric: text("metric").notNull(),
		quantity: bigint("quantity", { mode: "number" }).notNull(),
		occurredAt: ts("occurred_at").notNull(),
		receivedAt: ts("received_at").notNull().defaultNow(),
	},
	(t) => [
		index("usage_sub_time").on(t.subscriptionId, t.occurredAt),
		check("quantity_positive", sql`${t.quantity} > 0`),
	],
);

export const prorations = pgTable(
	"prorations",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		subscriptionId: uuid("subscription_id")
			.notNull()
			.references(() => subscriptions.id),
		description: text("description").notNull(),
		amount: money("amount").notNull(),
		periodStart: ts("period_start").notNull(),
		periodEnd: ts("period_end").notNull(),
		invoiceId: uuid("invoice_id"), // set when billed
		createdAt: ts("created_at").notNull(),
	},
	(t) => [
		index("prorations_unbilled")
			.on(t.subscriptionId)
			.where(sql`${t.invoiceId} IS NULL`),
	],
);

export const invoices = pgTable(
	"invoices",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		customerId: uuid("customer_id")
			.notNull()
			.references(() => customers.id),
		subscriptionId: uuid("subscription_id")
			.notNull()
			.references(() => subscriptions.id),
		status: invoiceStatus("status").notNull(),
		currency: text("currency").notNull(),
		subtotal: money("subtotal").notNull(),
		tax: money("tax").notNull(),
		total: money("total").notNull(),
		creditApplied: money("credit_applied").notNull(),
		amountDue: money("amount_due").notNull(),
		periodStart: ts("period_start").notNull(),
		periodEnd: ts("period_end").notNull(),
		attemptCount: integer("attempt_count").notNull().default(0),
		nextAttemptAt: ts("next_attempt_at"),
		firstFailedAt: ts("first_failed_at"),
		paidAt: ts("paid_at"),
		createdAt: ts("created_at").notNull(),
	},
	(t) => [
		// One invoice per subscription per period: a rerun billing job cannot bill twice.
		unique("invoice_once_per_period").on(t.subscriptionId, t.periodStart),
		index("invoices_retry")
			.on(t.nextAttemptAt)
			.where(sql`${t.status} = 'open'`),
		check(
			"amounts_consistent",
			sql`${t.amountDue} = greatest(${t.total}, 0) - ${t.creditApplied}`,
		),
	],
);

export const invoiceLines = pgTable("invoice_lines", {
	id: uuid("id").primaryKey().defaultRandom(),
	invoiceId: uuid("invoice_id")
		.notNull()
		.references(() => invoices.id),
	kind: text("kind").notNull(),
	description: text("description").notNull(),
	quantity: bigint("quantity", { mode: "number" }).notNull(),
	amount: money("amount").notNull(),
	periodStart: ts("period_start").notNull(),
	periodEnd: ts("period_end").notNull(),
});

export const payments = pgTable(
	"payments",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		invoiceId: uuid("invoice_id")
			.notNull()
			.references(() => invoices.id),
		gateway: gatewayEnum("gateway").notNull(),
		attempt: integer("attempt").notNull(),
		amount: money("amount").notNull(),
		succeeded: boolean("succeeded").notNull(),
		code: text("code"),
		reference: text("reference"),
		createdAt: ts("created_at").notNull(),
	},
	(t) => [unique("payment_once_per_attempt").on(t.invoiceId, t.attempt)],
);

// Inbound webhook dedup: gateways deliver at least once.
export const webhookInbox = pgTable(
	"webhook_inbox",
	{
		gateway: gatewayEnum("gateway").notNull(),
		eventId: text("event_id").notNull(),
		receivedAt: timestamp("received_at", { withTimezone: true })
			.notNull()
			.defaultNow(),
	},
	(t) => [primaryKey({ columns: [t.gateway, t.eventId] })],
);

// Daily metrics, written by the metrics job from subscriptions and payments.
export const dailyMetrics = pgTable("daily_metrics", {
	day: date("day", { mode: "string" }).primaryKey(),
	mrr: money("mrr").notNull(),
	activeSubscriptions: integer("active_subscriptions").notNull(),
	newSubscriptions: integer("new_subscriptions").notNull(),
	churned: integer("churned").notNull(),
	collected: money("collected").notNull(),
	failedPayments: integer("failed_payments").notNull(),
});

// One row: the test clock. Present only when TEST_CLOCK=1.
export const clock = pgTable("clock", {
	id: integer("id").primaryKey().default(1),
	now: ts("now").notNull(),
});
