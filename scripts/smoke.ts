/**
 * One customer per gateway through a full cycle on the test clock: trial, first renewal with usage,
 * a mid-period upgrade, the next renewal with proration, and one failing card through dunning to
 * recovery. Asserts the amounts and statuses. Usage: npx tsx scripts/smoke.ts
 */
import assert from "node:assert/strict";

const A = process.env.API ?? "http://127.0.0.1:8030";
const DAY = 86_400;

async function call<T = any>(
	method: string,
	path: string,
	body?: unknown,
): Promise<T> {
	const r = await fetch(A + path, {
		method,
		headers: body ? { "content-type": "application/json" } : {},
		body: body ? JSON.stringify(body) : undefined,
	});
	const j = await r.json();
	if (r.status >= 400)
		throw new Error(`${method} ${path} ${r.status}: ${JSON.stringify(j)}`);
	return j as T;
}

async function settle() {
	await call("POST", "/admin/sweep");
	for (let i = 0; i < 100; i++) {
		const q = await call<Record<string, number>>("GET", "/admin/queues");
		if (q.waiting + q.active + q.delayed === 0) {
			// Webhooks are delivered asynchronously by the simulator.
			await new Promise((r) => setTimeout(r, 300));
			return;
		}
		await new Promise((r) => setTimeout(r, 100));
	}
	throw new Error("queue did not drain");
}

async function tick(days: number) {
	await call("POST", "/admin/clock/advance", {
		seconds: Math.round(days * DAY),
	});
	await settle();
}

const run = Date.now();
const people = [
	{ gateway: "stripe", token: "pm_card_visa" },
	{ gateway: "paypal", token: "ok" },
	{ gateway: "paddle", token: "ok" },
	{ gateway: "stripe", token: "pm_card_recoverAfter2" },
];
const subs: { gateway: string; customerId: string; subId: string }[] = [];
for (const p of people) {
	const c = await call("POST", "/customers", {
		email: `${p.gateway}-${p.token}-${run}@example.test`,
		name: `Smoke ${p.gateway}`,
		gateway: p.gateway,
		paymentToken: p.token,
		taxRateBps: 2000,
	});
	const s = await call("POST", "/subscriptions", {
		customerId: c.id,
		planId: "scale",
		seats: 3,
	});
	assert.equal(s.subscription.status, "trialing");
	subs.push({ gateway: p.gateway, customerId: c.id, subId: s.subscription.id });
}

// Usage during the trial is not billed (no arrears period before the first paid period).
await tick(14.01);
for (const s of subs) {
	const portal = await call("GET", `/customers/${s.customerId}`);
	const inv = portal.invoices[0];
	const expected = Math.round((29_900 + 2 * 1_200) * 1.2);
	assert.equal(inv.total, expected, `${s.gateway}: first invoice total`);
}
const ok = subs.slice(0, 3);
for (const s of ok) {
	const portal = await call("GET", `/customers/${s.customerId}`);
	assert.equal(
		portal.invoices[0].status,
		"paid",
		`${s.gateway}: first invoice paid`,
	);
}
const flaky = subs[3];
let fp = await call("GET", `/customers/${flaky.customerId}`);
assert.equal(
	fp.subscriptions[0].status,
	"past_due",
	"failing card: past due after the first attempt",
);

// 250,000 API calls in the first paid period, sent twice (the second batch must be ignored).
const events = Array.from({ length: 250 }, (_, i) => ({
	id: `evt-${run}-${i}`,
	subscriptionId: ok[0].subId,
	metric: "api_calls",
	quantity: 1_000,
}));
const first = await call("POST", "/usage", { events });
const again = await call("POST", "/usage", { events });
assert.equal(first.accepted, 250);
assert.equal(again.accepted, 0, "resent usage is ignored");

// Dunning: retry on day 1 fails, day 3 succeeds (recover_after_2).
await tick(1.01);
fp = await call("GET", `/customers/${flaky.customerId}`);
assert.equal(
	fp.subscriptions[0].status,
	"past_due",
	"still past due after the second attempt",
);
await tick(2.01);
fp = await call("GET", `/customers/${flaky.customerId}`);
assert.equal(
	fp.subscriptions[0].status,
	"active",
	"recovered on the third attempt",
);
assert.equal(fp.invoices[0].status, "paid");

// Upgrade halfway through the period: Scale x3 -> Scale x5 seats.
await tick(12);
const change = await call("POST", `/subscriptions/${ok[0].subId}/change`, {
	planId: "scale",
	seats: 5,
});
assert.ok(change.net > 0, "an upgrade costs extra");
await tick(16);
const p0 = await call("GET", `/customers/${ok[0].customerId}`);
const renewal = await call("GET", `/invoices/${p0.invoices[0].id}`);
const kinds = renewal.lines.map((l: { kind: string }) => l.kind).sort();
assert.deepEqual(
	kinds,
	["proration", "proration", "subscription", "usage"],
	"renewal carries usage and both proration lines",
);
const usage = renewal.lines.find((l: { kind: string }) => l.kind === "usage");
assert.equal(usage.quantity, 250_000);
assert.equal(
	usage.amount,
	7_500,
	"150,000 calls over the free 100,000 at $0.50 per 1,000",
);
assert.equal(renewal.status, "paid");

const stats = await Promise.all(
	[12111, 12112, 12113].map((p) =>
		fetch(`http://127.0.0.1:${p}/_sim/stats`).then((r) => r.json()),
	),
);
console.log(
	JSON.stringify(
		{
			ok: true,
			renewal: {
				total: renewal.total,
				lines: renewal.lines.map((l: any) => [l.kind, l.description, l.amount]),
			},
			gateways: stats[0].charges,
		},
		null,
		1,
	),
);
