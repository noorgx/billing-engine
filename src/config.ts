/** Environment with local defaults (compose ports; simulator URLs and local-only secrets). */
const env = (k: string, d: string) => process.env[k] ?? d;

export const config = {
	port: Number(env("PORT", "8030")),
	databaseUrl: env(
		"DATABASE_URL",
		"postgres://billing:billing@127.0.0.1:54490/billing",
	),
	redisUrl: env("REDIS_URL", "redis://127.0.0.1:63810"),
	// A test clock: when on, "now" is read from the database so a simulation can move time forward.
	testClock: env("TEST_CLOCK", "1") === "1",
	stripeApiBase: env("STRIPE_API_BASE", "http://127.0.0.1:12111"),
	stripeSecretKey: env("STRIPE_SECRET_KEY", "sk_test_local_only"),
	stripeWebhookSecret: env("STRIPE_WEBHOOK_SECRET", "whsec_local_only"),
	paypalApiBase: env("PAYPAL_API_BASE", "http://127.0.0.1:12112"),
	paypalClientId: env("PAYPAL_CLIENT_ID", "local-client"),
	paypalSecret: env("PAYPAL_SECRET", "local-secret"),
	paypalWebhookId: env("PAYPAL_WEBHOOK_ID", "WH-LOCAL"),
	paddleApiBase: env("PADDLE_API_BASE", "http://127.0.0.1:12113"),
	paddleApiKey: env("PADDLE_API_KEY", "pdl_local_only"),
	paddleWebhookSecret: env("PADDLE_WEBHOOK_SECRET", "pdl_ntfset_local_only"),
	outboundWebhookSecret: env(
		"OUTBOUND_WEBHOOK_SECRET",
		"local-outbound-secret",
	),
};
