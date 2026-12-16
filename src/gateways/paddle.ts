import { createHmac, timingSafeEqual } from "node:crypto";
import { config } from "../config";
import {
	type ChargeRequest,
	type ChargeResult,
	type Gateway,
	type PaymentEvent,
	RETRYABLE,
} from "./types";

/** Paddle Billing API with a Bearer key; webhooks signed "ts=...;h1=HMAC(secret, ts:body)". */
export function paddleGateway(): Gateway {
	const base = config.paddleApiBase;
	async function call(path: string, body: unknown) {
		const r = await fetch(`${base}${path}`, {
			method: "POST",
			headers: {
				authorization: `Bearer ${config.paddleApiKey}`,
				"content-type": "application/json",
			},
			body: JSON.stringify(body),
		});
		return {
			status: r.status,
			json: (await r.json()) as {
				data?: Record<string, unknown>;
				error?: { code: string; detail?: string };
			},
		};
	}
	return {
		name: "paddle",
		async createCustomer(email) {
			return (await call("/customers", { email })).json.data?.id as string;
		},
		async savePaymentMethod(customer, scenario) {
			return (
				await call(`/customers/${customer}/payment-methods`, { scenario })
			).json.data?.id as string;
		},
		async charge(req: ChargeRequest): Promise<ChargeResult> {
			const { status, json } = await call("/transactions", {
				customer_id: req.gatewayCustomerId,
				payment_method_id: req.paymentMethodId,
				currency_code: req.currency.toUpperCase(),
				collection_mode: "automatic",
				custom_data: {
					invoice_id: req.invoiceId,
					idempotency_key: req.idempotencyKey,
				},
				items: [
					{
						quantity: 1,
						price: {
							description: `Invoice ${req.invoiceId}`,
							unit_price: {
								amount: String(req.amount),
								currency_code: req.currency.toUpperCase(),
							},
						},
					},
				],
			});
			const ref = (json.data?.id as string) ?? null;
			if (status === 201) return { ok: true, reference: ref as string };
			if (status >= 500) throw new Error(`Paddle ${status}`);
			const code = json.error?.detail ?? json.error?.code ?? String(status);
			return {
				ok: false,
				reference: ref,
				code,
				retryable: RETRYABLE.has(code),
			};
		},
		async parseWebhook(raw, headers): Promise<PaymentEvent | null> {
			const parts = Object.fromEntries(
				(headers["paddle-signature"] ?? "")
					.split(";")
					.map((p) => p.split("=") as [string, string]),
			);
			const want = createHmac("sha256", config.paddleWebhookSecret)
				.update(`${parts.ts}:${raw}`)
				.digest();
			const got = Buffer.from(parts.h1 ?? "", "hex");
			if (
				got.length !== want.length ||
				!timingSafeEqual(got, want) ||
				Math.abs(Date.now() / 1000 - Number(parts.ts)) > 300
			) {
				throw new Error("Paddle webhook signature not verified");
			}
			const ev = JSON.parse(raw) as {
				event_id: string;
				event_type: string;
				data: { id: string; custom_data?: { invoice_id?: string } };
			};
			if (
				!["transaction.completed", "transaction.payment_failed"].includes(
					ev.event_type,
				) ||
				!ev.data.custom_data?.invoice_id
			)
				return null;
			return {
				eventId: ev.event_id,
				invoiceId: ev.data.custom_data.invoice_id,
				reference: ev.data.id,
				succeeded: ev.event_type === "transaction.completed",
			};
		},
	};
}
