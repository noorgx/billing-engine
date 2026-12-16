import { roundHalfEven } from "./money";

export interface Period {
	start: Date;
	end: Date;
}

export interface ProrationLine {
	description: string;
	amount: number; // negative = credit
	periodStart: Date;
	periodEnd: Date;
}

/** Share of the period left after `at`, by the second. */
export function remainingFraction(period: Period, at: Date): number {
	const total = period.end.getTime() - period.start.getTime();
	if (total <= 0) throw new Error("empty period");
	const left =
		period.end.getTime() -
		Math.min(
			Math.max(at.getTime(), period.start.getTime()),
			period.end.getTime(),
		);
	return left / total;
}

/**
 * A plan change in the middle of a paid period: credit the unused part of the old plan and charge the
 * rest of the period on the new one (Stripe's create_prorations behaviour). Both lines are kept, so the
 * invoice shows what happened. An upgrade nets positive, a downgrade negative (carried as credit).
 */
export function prorate(
	period: Period,
	at: Date,
	oldAmount: number,
	newAmount: number,
	names: { from: string; to: string },
): ProrationLine[] {
	const f = remainingFraction(period, at);
	if (f === 0 || oldAmount === newAmount) return [];
	return [
		{
			description: `Unused time on ${names.from}`,
			amount: -roundHalfEven(oldAmount * f),
			periodStart: at,
			periodEnd: period.end,
		},
		{
			description: `Remaining time on ${names.to}`,
			amount: roundHalfEven(newAmount * f),
			periodStart: at,
			periodEnd: period.end,
		},
	];
}

/** Adds `months` calendar months, keeping the anchor day (Jan 31 + 1 month = Feb 28/29, then Mar 31). */
export function addMonths(anchor: Date, months: number): Date {
	const d = new Date(anchor.getTime());
	const day = anchor.getUTCDate();
	d.setUTCDate(1);
	d.setUTCMonth(d.getUTCMonth() + months);
	const last = new Date(
		Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0),
	).getUTCDate();
	d.setUTCDate(Math.min(day, last));
	return d;
}

/** The billing period that contains `at`, for a subscription anchored at `anchor` and billed every `months`. */
export function periodAt(anchor: Date, at: Date, months = 1): Period {
	let n = 0;
	while (addMonths(anchor, (n + 1) * months) <= at) n++;
	return {
		start: addMonths(anchor, n * months),
		end: addMonths(anchor, (n + 1) * months),
	};
}
