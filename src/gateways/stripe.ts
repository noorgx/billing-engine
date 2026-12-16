import Stripe from "stripe";
import { config } from "../config";
import {
	type ChargeRequest,
	type ChargeResult,
	type Gateway,
	type PaymentEvent,
	RETRYABLE,
} from "./types";

/** Stripe through the official SDK. Locally the SDK points at the simulator (host/port/protocol). */
export function stripeGateway(): Gateway {
	const u = new URL(config.stripeApiBase);
	const client = new Stripe(config.stripeSecretKey, {
		host: u.hostname,
		port: Number(u.port || (u.protocol === "https:" ? 443 : 80)),
		protocol: u.protocol.replace(":", "") as "http" | "https",
		maxNetworkRetries: 2,
		timeout: 10_000,
	});
	return {
		name: "stripe",
		async createCustomer(email) {
			return (await client.customers.create({ email })).id;
		},
		async savePaymentMethod(customer, token) {
			return (await client.paymentMethods.attach(token, { customer })).id;
		},
		async charge(req: ChargeRequest): Promise<ChargeResult> {
			try {
				const pi = await client.paymentIntents.create(
					{
						amount: req.amount,
						currency: req.currency,
						customer: req.gatewayCustomerId,
						payment_method: req.paymentMethodId,
						confirm: true,
						off_session: true,
						metadata: { invoice_id: req.invoiceId },
					},
					{ idempotencyKey: req.idempotencyKey },
				);
				return pi.status === "succeeded"
					? { ok: true, reference: pi.id }
					: { ok: false, reference: pi.id, code: pi.status, retryable: true };
			} catch (e) {
				if (e instanceof Stripe.errors.StripeCardError) {
					const code = e.decline_code ?? e.code ?? "card_declined";
					return {
						ok: false,
						reference:
							(e.raw as { payment_intent?: { id: string } }).payment_intent
								?.id ?? null,
						code,
						retryable: RETRYABLE.has(code),
					};
				}
				throw e; // network or API errors: the job retries
			}
		},
		async parseWebhook(raw, headers): Promise<PaymentEvent | null> {
			const ev = client.webhooks.constructEvent(
				raw,
				headers["stripe-signature"] ?? "",
				config.stripeWebhookSecret,
			);
			if (
				ev.type !== "payment_intent.succeeded" &&
				ev.type !== "payment_intent.payment_failed"
			)
				return null;
			const pi = ev.data.object as Stripe.PaymentIntent;
			const invoiceId = pi.metadata?.invoice_id;
			if (!invoiceId) return null;
			return {
				eventId: ev.id,
				invoiceId,
				reference: pi.id,
				succeeded: ev.type === "payment_intent.succeeded",
				code: pi.last_payment_error?.decline_code ?? undefined,
			};
		},
	};
}
