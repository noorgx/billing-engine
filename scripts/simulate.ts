/**
 * A year of billing on the test clock. Customers join over the first three months on a mix of
 * gateways, plans and card behaviours; scale customers send daily usage; some upgrade, downgrade,
 * cancel, or fix a failing card in the portal. Every simulated day the clock moves one day and the
 * worker does what is due. At the end the engine's payments are reconciled with what each gateway
 * says it captured. Usage: npx tsx scripts/simulate.ts [customers] [days]  (resets the local database)
 */
import { writeFileSync } from "node:fs";
import postgres from "postgres";

const A = process.env.API ?? "http://127.0.0.1:8030";
const N = Number(process.argv[2] ?? 400);
const DAYS = Number(process.argv[3] ?? 365);
const sql = postgres(process.env.DATABASE_URL ?? "postgres://billing:billing@127.0.0.1:54490/billing", { onnotice: () => {} });

// Deterministic randomness: the same run every time.
let seed = 20261216;
const rnd = () => {
	seed = (seed * 1_103_515_245 + 12_345) % 2 ** 31;
	return seed / 2 ** 31;
};
const pick = <T>(xs: [T, number][]): T => {
	let r = rnd();
	for (const [x, w] of xs) {
		r -= w;
		if (r <= 0) return x;
	}
	return xs[xs.length - 1][0];
};

async function call<T = any>(method: string, path: string, body?: unknown): Promise<T> {
	const r = await fetch(A + path, {
		method,
		headers: body ? { "content-type": "application/json" } : {},
		body: body ? JSON.stringify(body) : undefined,
	});
	const j = await r.json();
	if (r.status >= 400) throw new Error(`${method} ${path} ${r.status}: ${JSON.stringify(j)}`);
	return j as T;
}

async function settle() {
	await call("POST", "/admin/sweep");
	for (let i = 0; i < 600; i++) {
		const q = await call<Record<string, number>>("GET", "/admin/queues");
		if (q.waiting + q.active + q.delayed === 0) return;
		await new Promise((r) => setTimeout(r, 50));
	}
	throw new Error("queue did not drain");
}

const TOKENS: Record<string, Record<string, string>> = {
	stripe: {
		ok: "pm_card_visa",
		recover_after_2: "pm_card_recoverAfter2",
		insufficient_funds: "pm_card_chargeDeclinedInsufficientFunds",
		declined: "pm_card_chargeDeclined",
	},
	paypal: {
		ok: "ok",
		recover_after_2: "recover_after_2",
		insufficient_funds: "insufficient_funds",
		declined: "declined",
	},
	paddle: {
		ok: "ok",
		recover_after_2: "recover_after_2",
		insufficient_funds: "insufficient_funds",
		declined: "declined",
	},
};

const gatewayStats = async () =>
	Object.fromEntries(
		await Promise.all(
			[
				["stripe", 12111],
				["paypal", 12112],
				["paddle", 12113],
			].map(async ([g, port]) => {
				const s = (await (await fetch(`http://127.0.0.1:${port}/_sim/stats`)).json()) as {
					charges: Record<string, { amount: number }>;
				};
				return [g, s.charges[`${g}:succeeded`]?.amount ?? 0];
			}),
		),
	) as Record<string, number>;

// ---- reset (local only) ----
await sql`TRUNCATE webhook_inbox, daily_metrics, payments, invoice_lines, prorations, usage_events, invoices, subscriptions, customers RESTART IDENTITY CASCADE`;
await sql`INSERT INTO clock (id, now) VALUES (1, '2026-01-01T09:00:00Z') ON CONFLICT (id) DO UPDATE SET now = excluded.now`;
const before = await gatewayStats();

type Live = {
	customerId: string;
	subId: string;
	plan: string;
	seats: number;
	gateway: string;
	scenario: string;
	fixed: boolean;
};
const live: Live[] = [];
const joinDays = Array.from({ length: N }, () => Math.floor(rnd() * 90)).sort((a, b) => a - b);
let joined = 0;
const counters = {
	upgrades: 0,
	downgrades: 0,
	cancels: 0,
	cardFixes: 0,
	usageEvents: 0,
};
const t0 = Date.now();

for (let day = 0; day < DAYS; day++) {
	while (joined < N && joinDays[joined] <= day) {
		const gateway = pick([
			["stripe", 0.5],
			["paypal", 0.3],
			["paddle", 0.2],
		]);
		const scenario = pick([
			["ok", 0.9],
			["recover_after_2", 0.04],
			["insufficient_funds", 0.03],
			["declined", 0.03],
		]);
		const plan = pick([
			["starter", 0.5],
			["pro", 0.35],
			["scale", 0.15],
		]);
		const seats = plan === "starter" ? 1 : plan === "pro" ? 1 + Math.floor(rnd() * 10) : 3 + Math.floor(rnd() * 18);
		const c = await call("POST", "/customers", {
			email: `c${joined}@sim.test`,
			name: `Customer ${joined}`,
			gateway,
			paymentToken: TOKENS[gateway][scenario],
			taxRateBps: pick([
				[0, 0.5],
				[2000, 0.3],
				[1900, 0.2],
			]),
		});
		const s = await call("POST", "/subscriptions", {
			customerId: c.id,
			planId: plan,
			seats,
		});
		live.push({
			customerId: c.id,
			subId: s.subscription.id,
			plan,
			seats,
			gateway,
			scenario,
			fixed: false,
		});
		joined++;
	}

	// Daily usage for scale customers: 2,000 to 80,000 API calls a day.
	const usage = live
		.filter((l) => l.plan === "scale")
		.map((l) => ({
			id: `${l.subId}-${day}`,
			subscriptionId: l.subId,
			metric: "api_calls",
			quantity: 2_000 + Math.floor(rnd() * 78_000),
		}));
	for (let i = 0; i < usage.length; i += 1000) await call("POST", "/usage", { events: usage.slice(i, i + 1000) });
	counters.usageEvents += usage.length;

	for (const l of live) {
		const r = rnd();
		try {
			if (r < 0.025 / 30) {
				await call("POST", `/subscriptions/${l.subId}/cancel`, {
					atPeriodEnd: true,
				});
				counters.cancels++;
			} else if (r < (0.025 + 0.04) / 30 && l.plan !== "scale") {
				l.plan = l.plan === "starter" ? "pro" : "scale";
				l.seats = Math.max(l.seats, l.plan === "scale" ? 3 : 2);
				await call("POST", `/subscriptions/${l.subId}/change`, {
					planId: l.plan,
					seats: l.seats,
				});
				counters.upgrades++;
			} else if (r < (0.025 + 0.04 + 0.02) / 30 && l.seats > 1) {
				l.seats -= 1;
				await call("POST", `/subscriptions/${l.subId}/change`, {
					planId: l.plan,
					seats: l.seats,
				});
				counters.downgrades++;
			}
		} catch {
			// A change on a subscription that is past due or already canceled is refused: expected.
		}
	}

	// Half of the customers with a card that keeps failing put in a new one within a few days.
	if (day % 3 === 0) {
		const pastDue = await sql<{ customer_id: string }[]>`SELECT customer_id FROM subscriptions WHERE status = 'past_due'`;
		for (const p of pastDue) {
			const l = live.find((x) => x.customerId === p.customer_id);
			if (l && !l.fixed && (l.scenario === "insufficient_funds" || l.scenario === "declined") && rnd() < 0.5) {
				await call("POST", `/customers/${l.customerId}/payment-method`, {
					paymentToken: TOKENS[l.gateway].ok,
				});
				l.fixed = true;
				counters.cardFixes++;
			}
		}
	}

	await call("POST", "/admin/clock/advance", { seconds: 86_400 });
	await settle();
	if (day % 30 === 0) console.log(`day ${day}: ${joined} customers, ${((Date.now() - t0) / 1000).toFixed(0)} s`);
}

// Webhooks are asynchronous: give the last ones a moment.
await new Promise((r) => setTimeout(r, 3_000));
const after = await gatewayStats();
const captured = Object.fromEntries(Object.keys(after).map((g) => [g, after[g] - before[g]]));
const ledger = Object.fromEntries(
	(
		await sql<
			{ gateway: string; amount: string }[]
		>`SELECT gateway, sum(amount) AS amount FROM payments WHERE succeeded GROUP BY gateway`
	).map((r) => [r.gateway, Number(r.amount)]),
);
const [inv] = await sql`
  SELECT count(*) AS invoices,
         count(*) FILTER (WHERE status = 'paid') AS paid,
         count(*) FILTER (WHERE status = 'open') AS open,
         count(*) FILTER (WHERE status = 'uncollectible') AS uncollectible,
         coalesce(sum(amount_due) FILTER (WHERE status = 'paid'), 0) AS paid_amount,
         (SELECT count(*) FROM (SELECT subscription_id, period_start FROM invoices GROUP BY 1, 2 HAVING count(*) > 1) d) AS double_billed,
         (SELECT count(*) FROM payments) AS payment_attempts,
         (SELECT count(*) FROM payments WHERE succeeded) AS payments_ok,
         (SELECT count(*) FROM (SELECT invoice_id FROM payments WHERE succeeded GROUP BY 1 HAVING count(*) > 1) d) AS paid_twice,
         (SELECT count(*) FROM webhook_inbox) AS webhooks
  FROM invoices`;
const subs = await sql`SELECT status, count(*) AS n FROM subscriptions GROUP BY 1 ORDER BY 1`;
const recovered = await sql`SELECT count(*) AS n FROM invoices WHERE status = 'paid' AND attempt_count > 1`;
const summary = await call("GET", "/metrics/summary");

const result = {
	customers: N,
	days: DAYS,
	wall_seconds: Math.round((Date.now() - t0) / 1000),
	actions: counters,
	subscriptions: Object.fromEntries(subs.map((s) => [s.status, Number(s.n)])),
	invoices: Object.fromEntries(Object.entries(inv).map(([k, v]) => [k, Number(v)])),
	recovered_by_dunning: Number(recovered[0].n),
	reconciliation: {
		gateway_captured: captured,
		engine_ledger: ledger,
		equal: Object.keys(captured).every((g) => (ledger[g] ?? 0) === captured[g]),
		ledger_equals_paid_invoices: Object.values(ledger).reduce((a, b) => a + b, 0) === Number(inv.paid_amount),
	},
	metrics: {
		mrr: summary.mrr,
		arr: summary.arr,
		active: summary.activeSubscriptions,
		monthly_churn: summary.monthlyChurn,
		arpu: summary.arpu,
		ltv: summary.ltv,
	},
};
writeFileSync("artifacts/simulation.json", JSON.stringify(result, null, 1));
console.log(JSON.stringify(result, null, 1));
await sql.end();
process.exit(0);
