import type { Currency } from "../domain/money";

export type GatewayName = "stripe" | "paypal" | "paddle";

export interface ChargeRequest {
	invoiceId: string;
	amount: number; // minor units
	currency: Currency;
	gatewayCustomerId: string;
	paymentMethodId: string;
	idempotencyKey: string; // invoice id + attempt: a retried job never charges twice
}

export type ChargeResult =
	| { ok: true; reference: string }
	| { ok: false; reference: string | null; code: string; retryable: boolean };

/** A payment event from a gateway webhook, after its signature was verified. */
export interface PaymentEvent {
	eventId: string;
	invoiceId: string;
	reference: string;
	succeeded: boolean;
	code?: string;
}

/** One interface over the three gateways. The engine never imports a gateway SDK directly. */
export interface Gateway {
	name: GatewayName;
	createCustomer(email: string): Promise<string>;
	/** Saves a payment method from a client-side token (test scenario id locally). */
	savePaymentMethod(gatewayCustomerId: string, token: string): Promise<string>;
	charge(req: ChargeRequest): Promise<ChargeResult>;
	/** Verifies the signature and maps the event; null for events the engine ignores. Throws on a bad signature. */
	parseWebhook(
		rawBody: string,
		headers: Record<string, string | undefined>,
	): Promise<PaymentEvent | null>;
}

/** Declines worth retrying later (funds may arrive); hard declines go straight to dunning emails. */
export const RETRYABLE = new Set([
	"insufficient_funds",
	"processing_error",
	"try_again_later",
	"INSTRUMENT_DECLINED",
]);
