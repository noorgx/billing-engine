import { config } from "../config";
import {
	type ChargeRequest,
	type ChargeResult,
	type Gateway,
	type PaymentEvent,
	RETRYABLE,
} from "./types";

/** PayPal REST: OAuth client credentials, vaulted payment tokens, Orders v2 with a token payment source. */
export function paypalGateway(): Gateway {
	let token: { value: string; until: number } | null = null;
	const base = config.paypalApiBase;
	async function auth(): Promise<string> {
		if (token && token.until > Date.now()) return token.value;
		const r = await fetch(`${base}/v1/oauth2/token`, {
			method: "POST",
			headers: {
				authorization: `Basic ${Buffer.from(`${config.paypalClientId}:${config.paypalSecret}`).toString("base64")}`,
				"content-type": "application/x-www-form-urlencoded",
			},
			body: "grant_type=client_credentials",
		});
		const j = (await r.json()) as { access_token: string; expires_in: number };
		token = {
			value: j.access_token,
			until: Date.now() + (j.expires_in - 60) * 1000,
		};
		return token.value;
	}
	async function call(path: string, body: unknown, requestId?: string) {
		const r = await fetch(`${base}${path}`, {
			method: "POST",
			headers: {
				authorization: `Bearer ${await auth()}`,
				"content-type": "application/json",
				...(requestId ? { "paypal-request-id": requestId } : {}),
			},
			body: JSON.stringify(body),
		});
		return {
			status: r.status,
			json: (await r.json()) as Record<string, unknown>,
		};
	}
	return {
		name: "paypal",
		async createCustomer() {
			// PayPal has no customer object; the vault customer id is created with the first token.
			return `cust_${crypto.randomUUID().slice(0, 12)}`;
		},
		async savePaymentMethod(customer, scenario) {
			const { json } = await call("/v3/vault/payment-tokens", {
				customer: { id: customer },
				payment_source: { card: { name: scenario } },
			});
			return json.id as string;
		},
		async charge(req: ChargeRequest): Promise<ChargeResult> {
			const value = (req.amount / 100).toFixed(2);
			const { status, json } = await call(
				"/v2/checkout/orders",
				{
					intent: "CAPTURE",
					purchase_units: [
						{
							custom_id: req.invoiceId,
							amount: { currency_code: req.currency.toUpperCase(), value },
						},
					],
					payment_source: {
						token: { id: req.paymentMethodId, type: "PAYMENT_METHOD_TOKEN" },
					},
				},
				req.idempotencyKey,
			);
			if (status === 201 && json.status === "COMPLETED")
				return { ok: true, reference: json.id as string };
			if (status >= 500) throw new Error(`PayPal ${status}`);
			const issue = ((json.details as { issue: string }[] | undefined)?.[0]
				?.issue ?? String(json.status ?? status)) as string;
			return {
				ok: false,
				reference: (json.id as string) ?? null,
				code: issue,
				retryable: RETRYABLE.has(issue),
			};
		},
		async parseWebhook(raw, headers): Promise<PaymentEvent | null> {
			const event = JSON.parse(raw) as {
				id: string;
				event_type: string;
				resource: { id: string; custom_id?: string };
			};
			const { json } = await call(
				"/v1/notifications/verify-webhook-signature",
				{
					auth_algo: headers["paypal-auth-algo"],
					cert_url: headers["paypal-cert-url"],
					transmission_id: headers["paypal-transmission-id"],
					transmission_sig: headers["paypal-transmission-sig"],
					transmission_time: headers["paypal-transmission-time"],
					webhook_id: config.paypalWebhookId,
					webhook_event: event,
				},
			);
			if (json.verification_status !== "SUCCESS")
				throw new Error("PayPal webhook signature not verified");
			if (
				!["PAYMENT.CAPTURE.COMPLETED", "PAYMENT.CAPTURE.DENIED"].includes(
					event.event_type,
				) ||
				!event.resource.custom_id
			)
				return null;
			return {
				eventId: event.id,
				invoiceId: event.resource.custom_id,
				reference: event.resource.id,
				succeeded: event.event_type === "PAYMENT.CAPTURE.COMPLETED",
			};
		},
	};
}
