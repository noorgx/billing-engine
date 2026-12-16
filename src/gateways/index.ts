import { paddleGateway } from "./paddle";
import { paypalGateway } from "./paypal";
import { stripeGateway } from "./stripe";
import type { Gateway, GatewayName } from "./types";

let cache: Record<GatewayName, Gateway> | null = null;

export function gateways(): Record<GatewayName, Gateway> {
	cache ??= {
		stripe: stripeGateway(),
		paypal: paypalGateway(),
		paddle: paddleGateway(),
	};
	return cache;
}
