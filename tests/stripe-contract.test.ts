/**
 * Runs the engine's Stripe adapter (official SDK) against the simulator through a recording proxy,
 * then validates every request the engine sent and every response the simulator gave against Stripe's
 * official OpenAPI spec (contracts/stripe/subset.json). Starts the simulator if it is not running.
 */
import { type ChildProcess, spawn } from "node:child_process";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { checkRequest, checkResponse, unknownParams } from "./stripe-contract";

type Exchange = {
	method: string;
	path: string;
	body: string;
	status: number;
	response: string;
};
const seen: Exchange[] = [];
let proxy: http.Server;
let sim: ChildProcess | null = null;

async function simUp(): Promise<boolean> {
	try {
		return (await fetch("http://127.0.0.1:12111/_sim/stats")).ok;
	} catch {
		return false;
	}
}

beforeAll(async () => {
	if (!(await simUp())) {
		sim = spawn(process.execPath, ["sim/server.mjs"], {
			stdio: "ignore",
			env: { ...process.env, ENGINE_WEBHOOK_BASE: "http://127.0.0.1:9/none" },
		});
		for (let i = 0; i < 50 && !(await simUp()); i++)
			await new Promise((r) => setTimeout(r, 100));
	}
	proxy = http.createServer((req, res) => {
		let body = "";
		req.on("data", (c) => (body += c));
		req.on("end", async () => {
			const r = await fetch(`http://127.0.0.1:12111${req.url}`, {
				method: req.method,
				headers: req.headers as Record<string, string>,
				body: body || undefined,
			});
			const text = await r.text();
			seen.push({
				method: req.method!.toLowerCase(),
				path: req.url!,
				body,
				status: r.status,
				response: text,
			});
			res.writeHead(r.status, { "content-type": "application/json" });
			res.end(text);
		});
	});
	await new Promise<void>((r) => proxy.listen(0, "127.0.0.1", r));
	process.env.STRIPE_API_BASE = `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`;
});

afterAll(() => {
	proxy?.close();
	sim?.kill();
});

/** Stripe's form encoding (metadata[invoice_id]=x) back to nested objects. */
function decodeForm(body: string): Record<string, unknown> {
	const out: Record<string, any> = {};
	for (const [k, v] of new URLSearchParams(body)) {
		const m = k.match(/^([^[]+)\[([^\]]+)\]$/);
		if (m) (out[m[1]] ??= {})[m[2]] = v;
		else out[k] = v;
	}
	return out;
}

const route = (p: string) =>
	p
		.split("?")[0]
		.replace(
			/^\/v1\/payment_methods\/[^/]+\/attach$/,
			"/v1/payment_methods/{payment_method}/attach",
		);

describe("Stripe contract", () => {
	it("customer, saved card, a paid charge and a declined one all match Stripe's spec", async () => {
		const { stripeGateway } = await import("../src/gateways/stripe");
		const gw = stripeGateway();
		const cus = await gw.createCustomer("contract@example.test");
		const ok = await gw.savePaymentMethod(cus, "pm_card_visa");
		const bad = await gw.savePaymentMethod(cus, "pm_card_chargeDeclined");
		const paid = await gw.charge({
			invoiceId: "inv_1",
			amount: 4_200,
			currency: "usd",
			gatewayCustomerId: cus,
			paymentMethodId: ok,
			idempotencyKey: "inv_1:1",
		});
		const declined = await gw.charge({
			invoiceId: "inv_2",
			amount: 4_200,
			currency: "usd",
			gatewayCustomerId: cus,
			paymentMethodId: bad,
			idempotencyKey: "inv_2:1",
		});
		expect(paid.ok).toBe(true);
		expect(declined).toMatchObject({
			ok: false,
			code: "generic_decline",
			retryable: false,
		});

		expect(seen.length).toBe(5);
		for (const x of seen) {
			const r = route(x.path);
			const body = decodeForm(x.body);
			expect(unknownParams(r, x.method, body), `${r} params`).toEqual([]);
			const req = checkRequest(r, x.method, body);
			expect(req.errors, `${r} request`).toEqual([]);
			if (x.status === 200) {
				const res = checkResponse(r, x.method, JSON.parse(x.response));
				expect(res.errors, `${r} response`).toEqual([]);
			}
		}
	});
});
