import { Queue } from "bullmq";
import IORedis from "ioredis";
import { config } from "../config";

export const connection = new IORedis(config.redisUrl, {
	maxRetriesPerRequest: null,
});
export const billingQueue = new Queue("billing", {
	connection,
	defaultJobOptions: {
		attempts: 5,
		backoff: { type: "exponential", delay: 1_000 },
		removeOnComplete: { age: 3_600, count: 50_000 },
		removeOnFail: { age: 7 * 86_400 },
	},
});

export type JobData =
	| { kind: "renew"; subscriptionId: string }
	| { kind: "charge"; invoiceId: string; attempt: number }
	| { kind: "metrics"; day: string };
