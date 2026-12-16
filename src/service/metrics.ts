import { sql } from "drizzle-orm";
import type { Db } from "../db/client";
import { dailyMetrics } from "../db/schema";

/**
 * MRR, counts and collections for one calendar day (UTC), from the source tables. Rerunning a day
 * replaces its row, so the job is safe to repeat.
 * MRR: the monthly fee of every live subscription (active or past due) at the end of the day, with
 * yearly plans divided by 12. Usage is left out of MRR on purpose: it is not recurring.
 */
export async function computeDay(db: Db, day: string) {
	const end = sql`(${day}::date + 1)::timestamptz`;
	const start = sql`${day}::date::timestamptz`;
	const [r] = await db.execute<{
		mrr: string;
		active: string;
		new_subs: string;
		churned: string;
		collected: string;
		failed: string;
	}>(sql`
    SELECT
      coalesce(sum((p.base_amount + coalesce(p.seat_amount, 0) * greatest(s.seats - 1, 0)) / p.interval_months)
        FILTER (WHERE s.status IN ('active', 'past_due') AND s.created_at < ${end} AND (s.trial_end IS NULL OR s.trial_end < ${end})), 0) AS mrr,
      count(*) FILTER (WHERE s.status IN ('active', 'past_due', 'trialing') AND s.created_at < ${end}) AS active,
      count(*) FILTER (WHERE s.created_at >= ${start} AND s.created_at < ${end}) AS new_subs,
      count(*) FILTER (WHERE s.canceled_at >= ${start} AND s.canceled_at < ${end}) AS churned,
      (SELECT coalesce(sum(amount), 0) FROM payments WHERE succeeded AND created_at >= ${start} AND created_at < ${end}) AS collected,
      (SELECT count(*) FROM payments WHERE NOT succeeded AND created_at >= ${start} AND created_at < ${end}) AS failed
    FROM subscriptions s JOIN plans p ON p.id = s.plan_id`);
	const row = {
		day,
		mrr: Number(r.mrr),
		activeSubscriptions: Number(r.active),
		newSubscriptions: Number(r.new_subs),
		churned: Number(r.churned),
		collected: Number(r.collected),
		failedPayments: Number(r.failed),
	};
	await db
		.insert(dailyMetrics)
		.values(row)
		.onConflictDoUpdate({ target: dailyMetrics.day, set: row });
	return row;
}

/** Summary for the dashboard: MRR now, ARR, 30-day churn, ARPU, LTV = ARPU / monthly churn. */
export async function summary(db: Db) {
	const days = await db.select().from(dailyMetrics).orderBy(dailyMetrics.day);
	const last = days.at(-1);
	const window = days.slice(-30);
	const startActive = window[0]?.activeSubscriptions ?? 0;
	const churned30 = window.reduce((a, d) => a + d.churned, 0);
	const churnRate = startActive ? churned30 / startActive : 0;
	const arpu =
		last && last.activeSubscriptions ? last.mrr / last.activeSubscriptions : 0;
	return {
		mrr: last?.mrr ?? 0,
		arr: (last?.mrr ?? 0) * 12,
		activeSubscriptions: last?.activeSubscriptions ?? 0,
		monthlyChurn: churnRate,
		arpu: Math.round(arpu),
		ltv: churnRate > 0 ? Math.round(arpu / churnRate) : null,
		collected30d: window.reduce((a, d) => a + d.collected, 0),
		failedPayments30d: window.reduce((a, d) => a + d.failedPayments, 0),
		series: days,
	};
}
