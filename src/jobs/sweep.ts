import type { Db } from "../db/client";
import { dueCharges, dueRenewals } from "../service/billing";
import { now } from "../service/clock";
import { billingQueue } from "./queue";

/**
 * Finds due work and queues it. Job ids are derived from the work (subscription + period end,
 * invoice + attempt), so two sweeps, or a sweep racing a worker, queue each piece once.
 */
export async function sweep(db: Db) {
	const [renewals, charges] = await Promise.all([
		dueRenewals(db),
		dueCharges(db),
	]);
	await billingQueue.addBulk([
		...renewals.map((r) => ({
			name: "renew",
			data: { kind: "renew" as const, subscriptionId: r.id },
			opts: { jobId: `renew-${r.id}-${r.end.getTime()}` },
		})),
		...charges.map((c) => ({
			name: "charge",
			data: { kind: "charge" as const, invoiceId: c.id, attempt: c.attempt },
			opts: { jobId: `charge-${c.id}-${c.attempt}` },
		})),
	]);
	const day = (await now(db)).toISOString().slice(0, 10);
	await billingQueue.add(
		"metrics",
		{ kind: "metrics", day },
		{ jobId: `metrics-${day}-${Math.floor(Date.now() / 10_000)}` },
	);
	return { renewals: renewals.length, charges: charges.length };
}
