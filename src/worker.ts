import { Worker } from "bullmq";
import pino from "pino";
import { db } from "./db/client";
import { billingQueue, connection, type JobData } from "./jobs/queue";
import { sweep } from "./jobs/sweep";
import { charge, renew } from "./service/billing";
import { computeDay } from "./service/metrics";

const log = pino({ name: "worker" });
const concurrency = Number(process.env.WORKER_CONCURRENCY ?? 32);

const worker = new Worker<JobData>(
	"billing",
	async (job) => {
		const d = job.data;
		if (d.kind === "renew") {
			const invoiceId = await renew(db, d.subscriptionId);
			if (invoiceId)
				await billingQueue.add(
					"charge",
					{ kind: "charge", invoiceId, attempt: 1 },
					{ jobId: `charge-${invoiceId}-1` },
				);
			return { invoiceId };
		}
		if (d.kind === "charge")
			return { result: await charge(db, d.invoiceId, d.attempt) };
		return computeDay(db, d.day);
	},
	{ connection, concurrency },
);
worker.on("failed", (job, err) =>
	log.error({ job: job?.id, err: err.message }, "job failed"),
);

// The sweep runs on an interval; the API's /admin/sweep runs it on demand (the simulation uses that).
const every = Number(process.env.SWEEP_MS ?? 5_000);
setInterval(
	() => sweep(db).catch((e) => log.error({ err: e.message }, "sweep failed")),
	every,
);
log.info({ concurrency, every }, "worker started");

for (const sig of ["SIGINT", "SIGTERM"] as const) {
	process.on(sig, async () => {
		await worker.close();
		process.exit(0);
	});
}
