import { migrate } from "drizzle-orm/postgres-js/migrator";
import { db, sqlClient } from "./client";
import { sql } from "drizzle-orm";
import { plans } from "./schema";

/** Applies migrations and the plan catalog (idempotent). */
await migrate(db, {
	migrationsFolder: new URL("./migrations", import.meta.url).pathname.replace(
		/^\/(\w:)/,
		"$1",
	),
});
await db
	.insert(plans)
	.values([
		{
			id: "starter",
			name: "Starter",
			currency: "usd",
			baseAmount: 2_900,
			trialDays: 14,
		},
		{
			id: "pro",
			name: "Pro",
			currency: "usd",
			baseAmount: 9_900,
			seatAmount: 1_500,
			trialDays: 14,
		},
		{
			id: "scale",
			name: "Scale",
			currency: "usd",
			baseAmount: 29_900,
			seatAmount: 1_200,
			trialDays: 14,
			usageMetric: "api_calls",
			// First 100,000 calls included, then $0.50 per 1,000, then $0.30 per 1,000 above 1 million.
			usagePrice: {
				kind: "tiered",
				mode: "graduated",
				tiers: [
					{ upTo: 100_000, unitAmount: 0 },
					{ upTo: 1_000_000, unitAmount: 0.05 },
					{ upTo: null, unitAmount: 0.03 },
				],
			},
		},
	])
	// The catalog in code wins: price changes apply to new invoices on the next deploy.
	.onConflictDoUpdate({
		target: plans.id,
		set: {
			name: sql`excluded.name`,
			baseAmount: sql`excluded.base_amount`,
			seatAmount: sql`excluded.seat_amount`,
			trialDays: sql`excluded.trial_days`,
			usageMetric: sql`excluded.usage_metric`,
			usagePrice: sql`excluded.usage_price`,
		},
	});
await sqlClient.end();
console.log("migrated");
