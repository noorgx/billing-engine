// Stateful stand-ins for the slices of Stripe, PayPal and Paddle the billing engine uses, so the whole
// flow (customer, saved payment method, off-session charge, signed webhook) runs with no accounts.
// One process, three ports: Stripe 12111, PayPal 12112, Paddle 12113. GET /_sim/stats on any port
// returns what each gateway captured, for reconciliation against the engine's ledger.
//
// Test payment methods (the same on all three):
//   ok                    always succeeds (Stripe: pm_card_visa)
//   declined              always declined (pm_card_chargeDeclined)
//   insufficient_funds    always declined (pm_card_chargeDeclinedInsufficientFunds)
//   recover_after_2       declines twice, then succeeds (exercises dunning recovery)
import { createHmac, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import http from "node:http";

const ENGINE =
	process.env.ENGINE_WEBHOOK_BASE ?? "http://127.0.0.1:8030/webhooks";
const SECRETS = {
	stripe: process.env.STRIPE_WEBHOOK_SECRET ?? "whsec_local_only",
	paddle: process.env.PADDLE_WEBHOOK_SECRET ?? "pdl_ntfset_local_only",
};
const FAIL_FIRST_WEBHOOK = process.env.FAIL_FIRST_WEBHOOK === "1"; // also deliver each event twice

const stripeScenario = {
	pm_card_visa: "ok",
	pm_card_chargeDeclined: "declined",
	pm_card_chargeDeclinedInsufficientFunds: "insufficient_funds",
	pm_card_recoverAfter2: "recover_after_2",
};
const state = {
	customers: new Map(), // id -> {gateway, email}
	methods: new Map(), // id -> {gateway, scenario, customer, attempts}
	idem: new Map(), // gateway:key -> response
	charges: [], // {gateway, id, amount, currency, status, ref}
	tokens: new Set(),
	events: [], // delivered webhook bodies for verification
};

// Every required field of each Stripe object, generated from Stripe's OpenAPI spec
// (scripts/extract-stripe-contract.mjs); the simulator's own values are laid over them.
const T = JSON.parse(
	readFileSync(new URL("./stripe-templates.json", import.meta.url), "utf8"),
);
const shape = (name, obj) => ({ ...structuredClone(T[name]), ...obj });

const id = (p) => `${p}_${randomUUID().replaceAll("-", "").slice(0, 24)}`;
const now = () => Math.floor(Date.now() / 1000);

function outcome(methodId) {
	const m = state.methods.get(methodId);
	if (!m) return { ok: false, code: "resource_missing" };
	m.attempts += 1;
	if (m.scenario === "ok") return { ok: true };
	if (m.scenario === "recover_after_2")
		return m.attempts > 2
			? { ok: true }
			: { ok: false, code: "insufficient_funds" };
	return {
		ok: false,
		code: m.scenario === "declined" ? "generic_decline" : "insufficient_funds",
	};
}

async function deliver(gateway, body, headers) {
	state.events.push({ gateway, body: JSON.parse(body) });
	const send = async () => {
		for (let attempt = 1; attempt <= 4; attempt++) {
			try {
				const r = await fetch(`${ENGINE}/${gateway}`, {
					method: "POST",
					headers: { "content-type": "application/json", ...headers },
					body,
				});
				if (r.ok) return;
			} catch {}
			await new Promise((res) => setTimeout(res, 500 * 2 ** attempt));
		}
	};
	setTimeout(send, 20);
	if (FAIL_FIRST_WEBHOOK) setTimeout(send, 200); // duplicate delivery
}

function readBody(req) {
	return new Promise((resolve) => {
		let data = "";
		req.on("data", (c) => (data += c));
		req.on("end", () => resolve(data));
	});
}

function reply(res, status, obj) {
	res.writeHead(status, { "content-type": "application/json" });
	res.end(JSON.stringify(obj));
}

function stats(res) {
	const by = {};
	for (const c of state.charges) {
		const k = `${c.gateway}:${c.status}`;
		by[k] = by[k] ?? { count: 0, amount: 0 };
		by[k].count += 1;
		by[k].amount += c.amount;
	}
	reply(res, 200, {
		charges: by,
		customers: state.customers.size,
		events: state.events.length,
	});
}

// ---------------- Stripe (form-encoded, /v1) ----------------
async function stripe(req, res) {
	const url = new URL(req.url, "http://x");
	if (url.pathname === "/_sim/stats") return stats(res);
	const raw = await readBody(req);
	const f = Object.fromEntries(new URLSearchParams(raw));
	const key = req.headers["idempotency-key"];
	if (key && state.idem.has(`stripe:${key}`)) {
		const [s, o] = state.idem.get(`stripe:${key}`);
		return reply(res, s, o);
	}
	const done = (s, o) => {
		if (key) state.idem.set(`stripe:${key}`, [s, o]);
		reply(res, s, o);
	};
	if (req.method === "POST" && url.pathname === "/v1/customers") {
		const c = shape("customer", {
			id: id("cus"),
			object: "customer",
			email: f.email ?? null,
			created: now(),
			livemode: false,
			metadata: {},
		});
		state.customers.set(c.id, { gateway: "stripe", email: c.email });
		return done(200, c);
	}
	const attach = url.pathname.match(/^\/v1\/payment_methods\/([^/]+)\/attach$/);
	if (req.method === "POST" && attach) {
		const scenario = stripeScenario[attach[1]];
		if (!scenario)
			return done(404, {
				error: {
					type: "invalid_request_error",
					code: "resource_missing",
					message: `No such PaymentMethod: '${attach[1]}'`,
				},
			});
		const pm = shape("payment_method", {
			id: id("pm"),
			object: "payment_method",
			type: "card",
			customer: f.customer,
			card: {
				...structuredClone(T.payment_method_card),
				brand: "visa",
				last4: scenario === "ok" ? "4242" : "0002",
				exp_month: 12,
				exp_year: 2034,
				funding: "credit",
				country: "US",
			},
			created: now(),
			livemode: false,
		});
		state.methods.set(pm.id, {
			gateway: "stripe",
			scenario,
			customer: f.customer,
			attempts: 0,
		});
		return done(200, pm);
	}
	if (req.method === "POST" && url.pathname === "/v1/payment_intents") {
		const amount = Number(f.amount);
		const o = outcome(f.payment_method);
		const pi = shape("payment_intent", {
			id: id("pi"),
			object: "payment_intent",
			amount,
			currency: f.currency,
			customer: f.customer,
			payment_method: f.payment_method,
			metadata: Object.fromEntries(
				Object.entries(f)
					.filter(([k]) => k.startsWith("metadata["))
					.map(([k, v]) => [k.slice(9, -1), v]),
			),
			status: o.ok ? "succeeded" : "requires_payment_method",
			created: now(),
			livemode: false,
		});
		state.charges.push({
			gateway: "stripe",
			id: pi.id,
			amount,
			currency: f.currency,
			status: o.ok ? "succeeded" : "failed",
			ref: pi.metadata.invoice_id,
		});
		const event = {
			id: id("evt"),
			object: "event",
			api_version: "2026-11-17",
			created: now(),
			type: o.ok ? "payment_intent.succeeded" : "payment_intent.payment_failed",
			data: {
				object: {
					...pi,
					last_payment_error: o.ok
						? null
						: { code: "card_declined", decline_code: o.code },
				},
			},
			livemode: false,
		};
		const body = JSON.stringify(event);
		const t = now();
		const sig = createHmac("sha256", SECRETS.stripe)
			.update(`${t}.${body}`)
			.digest("hex");
		deliver("stripe", body, { "stripe-signature": `t=${t},v1=${sig}` });
		if (!o.ok) {
			return done(402, {
				error: {
					type: "card_error",
					code: "card_declined",
					decline_code: o.code,
					message: "Your card was declined.",
					payment_intent: pi,
				},
			});
		}
		return done(200, pi);
	}
	return reply(res, 404, {
		error: {
			type: "invalid_request_error",
			message: `Unrecognized request URL (${req.method}: ${url.pathname})`,
		},
	});
}

// ---------------- PayPal (JSON, OAuth) ----------------
async function paypal(req, res) {
	const url = new URL(req.url, "http://x");
	if (url.pathname === "/_sim/stats") return stats(res);
	const raw = await readBody(req);
	if (req.method === "POST" && url.pathname === "/v1/oauth2/token") {
		const tok = `A21AA${randomUUID().replaceAll("-", "")}`;
		state.tokens.add(tok);
		return reply(res, 200, {
			access_token: tok,
			token_type: "Bearer",
			expires_in: 32400,
			scope: "https://uri.paypal.com/services/payments/payment",
		});
	}
	const auth = (req.headers.authorization ?? "").replace("Bearer ", "");
	if (!state.tokens.has(auth))
		return reply(res, 401, {
			error: "invalid_token",
			error_description: "Token signature verification failed",
		});
	const body = raw ? JSON.parse(raw) : {};
	const key = req.headers["paypal-request-id"];
	if (key && state.idem.has(`paypal:${key}`)) {
		const [s, o] = state.idem.get(`paypal:${key}`);
		return reply(res, s, o);
	}
	const done = (s, o) => {
		if (key) state.idem.set(`paypal:${key}`, [s, o]);
		reply(res, s, o);
	};
	if (req.method === "POST" && url.pathname === "/v3/vault/payment-tokens") {
		const scenario = body.payment_source?.card?.name ?? "ok"; // test scenario in the cardholder name
		const t = {
			id: id("8kk").toUpperCase(),
			customer: { id: body.customer?.id ?? id("cust") },
			payment_source: { card: { brand: "VISA", last_digits: "1881" } },
		};
		state.methods.set(t.id, {
			gateway: "paypal",
			scenario,
			customer: t.customer.id,
			attempts: 0,
		});
		state.customers.set(t.customer.id, { gateway: "paypal" });
		return done(201, t);
	}
	if (req.method === "POST" && url.pathname === "/v2/checkout/orders") {
		const unit = body.purchase_units?.[0] ?? {};
		const amount = Math.round(Number(unit.amount?.value ?? 0) * 100);
		const o = outcome(body.payment_source?.token?.id);
		const order = {
			id: id("5O").toUpperCase(),
			status: o.ok ? "COMPLETED" : "PAYER_ACTION_REQUIRED",
			purchase_units: [
				{
					...unit,
					payments: {
						captures: [
							{
								id: id("3C").toUpperCase(),
								status: o.ok ? "COMPLETED" : "DECLINED",
								amount: unit.amount,
							},
						],
					},
				},
			],
		};
		state.charges.push({
			gateway: "paypal",
			id: order.id,
			amount,
			currency: unit.amount?.currency_code?.toLowerCase(),
			status: o.ok ? "succeeded" : "failed",
			ref: unit.custom_id,
		});
		const event = {
			id: id("WH").toUpperCase(),
			event_version: "1.0",
			create_time: new Date().toISOString(),
			resource_type: "capture",
			event_type: o.ok ? "PAYMENT.CAPTURE.COMPLETED" : "PAYMENT.CAPTURE.DENIED",
			resource: {
				...order.purchase_units[0].payments.captures[0],
				custom_id: unit.custom_id,
				supplementary_data: { related_ids: { order_id: order.id } },
			},
		};
		deliver("paypal", JSON.stringify(event), {
			"paypal-transmission-id": randomUUID(),
			"paypal-transmission-time": new Date().toISOString(),
			"paypal-auth-algo": "SHA256withRSA",
			"paypal-cert-url": "http://127.0.0.1:12112/certs/sim.pem",
			"paypal-transmission-sig": "sim",
		});
		if (!o.ok)
			return done(422, {
				name: "UNPROCESSABLE_ENTITY",
				details: [
					{
						issue: "INSTRUMENT_DECLINED",
						description: "The instrument presented was declined.",
					},
				],
			});
		return done(201, order);
	}
	// PayPal verifies webhooks by API call, not a shared secret: the sim accepts events it sent.
	if (
		req.method === "POST" &&
		url.pathname === "/v1/notifications/verify-webhook-signature"
	) {
		const known = state.events.some(
			(e) => e.gateway === "paypal" && e.body.id === body.webhook_event?.id,
		);
		return reply(res, 200, {
			verification_status: known ? "SUCCESS" : "FAILURE",
		});
	}
	return reply(res, 404, { name: "RESOURCE_NOT_FOUND" });
}

// ---------------- Paddle (JSON, Bearer API key) ----------------
async function paddle(req, res) {
	const url = new URL(req.url, "http://x");
	if (url.pathname === "/_sim/stats") return stats(res);
	const raw = await readBody(req);
	const body = raw ? JSON.parse(raw) : {};
	if (!(req.headers.authorization ?? "").startsWith("Bearer "))
		return reply(res, 403, {
			error: { type: "request_error", code: "forbidden" },
		});
	if (req.method === "POST" && url.pathname === "/customers") {
		const c = {
			id: id("ctm"),
			email: body.email,
			status: "active",
			created_at: new Date().toISOString(),
		};
		state.customers.set(c.id, { gateway: "paddle", email: c.email });
		return reply(res, 201, { data: c, meta: { request_id: randomUUID() } });
	}
	const pmRoute = url.pathname.match(/^\/customers\/([^/]+)\/payment-methods$/);
	if (req.method === "POST" && pmRoute) {
		const pm = {
			id: id("paymtd"),
			customer_id: pmRoute[1],
			type: "card",
			card: { last4: "4242" },
		};
		state.methods.set(pm.id, {
			gateway: "paddle",
			scenario: body.scenario ?? "ok",
			customer: pmRoute[1],
			attempts: 0,
		});
		return reply(res, 201, { data: pm, meta: { request_id: randomUUID() } });
	}
	if (req.method === "POST" && url.pathname === "/transactions") {
		const amount = (body.items ?? []).reduce(
			(a, it) =>
				a + Number(it.price?.unit_price?.amount ?? 0) * (it.quantity ?? 1),
			0,
		);
		const o = outcome(body.payment_method_id);
		const txn = {
			id: id("txn"),
			status: o.ok ? "completed" : "past_due",
			customer_id: body.customer_id,
			currency_code: body.currency_code,
			custom_data: body.custom_data ?? {},
			details: { totals: { grand_total: String(amount) } },
			created_at: new Date().toISOString(),
		};
		state.charges.push({
			gateway: "paddle",
			id: txn.id,
			amount,
			currency: body.currency_code?.toLowerCase(),
			status: o.ok ? "succeeded" : "failed",
			ref: txn.custom_data.invoice_id,
		});
		const event = {
			event_id: id("evt"),
			event_type: o.ok ? "transaction.completed" : "transaction.payment_failed",
			occurred_at: new Date().toISOString(),
			notification_id: id("ntf"),
			data: txn,
		};
		const payload = JSON.stringify(event);
		const ts = now();
		const h1 = createHmac("sha256", SECRETS.paddle)
			.update(`${ts}:${payload}`)
			.digest("hex");
		deliver("paddle", payload, { "paddle-signature": `ts=${ts};h1=${h1}` });
		return reply(
			res,
			o.ok ? 201 : 402,
			o.ok
				? { data: txn }
				: {
						error: {
							type: "request_error",
							code: "transaction_payment_method_declined",
							detail: o.code,
						},
						data: txn,
					},
		);
	}
	return reply(res, 404, {
		error: { type: "request_error", code: "not_found" },
	});
}

for (const [port, h, name] of [
	[12111, stripe, "stripe"],
	[12112, paypal, "paypal"],
	[12113, paddle, "paddle"],
]) {
	http
		.createServer((req, res) =>
			h(req, res).catch((e) => reply(res, 500, { error: String(e) })),
		)
		.listen(port, "0.0.0.0", () => console.log(`${name} sim on :${port}`));
}
