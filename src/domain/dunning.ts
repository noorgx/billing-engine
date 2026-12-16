/**
 * Subscription and invoice states, and the dunning schedule. Pure functions: the worker loads a
 * subscription, asks `next`, and stores the result in one transaction.
 */
export type SubStatus =
	"trialing" | "active" | "past_due" | "paused" | "canceled";

/** Days after the first failed charge to retry; after the last one the subscription is canceled. */
export const RETRY_DAYS = [1, 3, 5, 7] as const;

export type Event =
	| { type: "trial_ended"; paid: boolean }
	| { type: "renewal_paid" }
	| { type: "payment_failed"; attempt: number } // attempt 1 = the first try
	| { type: "payment_recovered" }
	| { type: "pause" }
	| { type: "resume" }
	| { type: "cancel" };

const allowed: Record<SubStatus, Event["type"][]> = {
	trialing: ["trial_ended", "cancel"],
	active: ["renewal_paid", "payment_failed", "pause", "cancel"],
	past_due: ["payment_failed", "payment_recovered", "cancel"],
	paused: ["resume", "cancel"],
	canceled: [],
};

export interface Transition {
	status: SubStatus;
	retryAt: Date | null; // when to try the invoice again
	reason?: string;
}

export function next(
	status: SubStatus,
	e: Event,
	now: Date,
	firstFailedAt?: Date,
): Transition {
	if (!allowed[status].includes(e.type))
		throw new Error(`${e.type} not allowed when ${status}`);
	switch (e.type) {
		case "trial_ended":
			return e.paid ? { status: "active", retryAt: null } : failed(now, 1, now);
		case "renewal_paid":
		case "payment_recovered":
		case "resume":
			return { status: "active", retryAt: null };
		case "payment_failed":
			return failed(firstFailedAt ?? now, e.attempt, now);
		case "pause":
			return { status: "paused", retryAt: null };
		case "cancel":
			return {
				status: "canceled",
				retryAt: null,
				reason: "canceled by customer",
			};
	}
}

function failed(first: Date, attempt: number, now: Date): Transition {
	const day = RETRY_DAYS[attempt - 1];
	if (day === undefined)
		return {
			status: "canceled",
			retryAt: null,
			reason: `payment failed ${attempt} times`,
		};
	const at = new Date(first.getTime() + day * 86_400_000);
	return {
		status: "past_due",
		retryAt: at > now ? at : new Date(now.getTime() + 60_000),
	};
}
