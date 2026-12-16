import { describe, expect, it } from "vitest";
import { next, RETRY_DAYS } from "../src/domain/dunning";
import { buildInvoice } from "../src/domain/invoice";
import { format, roundHalfEven } from "../src/domain/money";
import { amountFor, type Price } from "../src/domain/pricing";
import {
	addMonths,
	periodAt,
	prorate,
	remainingFraction,
} from "../src/domain/proration";

const d = (s: string) => new Date(`${s}T00:00:00Z`);

describe("money", () => {
	it("rounds halves to even", () => {
		expect([0.5, 1.5, 2.5, 2.4, 2.6, -0.5].map(roundHalfEven)).toEqual([
			0, 2, 2, 2, 3, 0,
		]);
	});
	it("formats", () => {
		expect(format({ amount: 123456, currency: "usd" })).toBe("$1,234.56");
		expect(format({ amount: -500, currency: "eur" })).toBe("-€5.00");
	});
});

describe("tiered usage", () => {
	const api: Price = {
		kind: "tiered",
		mode: "graduated",
		tiers: [
			{ upTo: 10_000, unitAmount: 0 },
			{ upTo: 100_000, unitAmount: 0.1 },
			{ upTo: null, unitAmount: 0.05 },
		],
	};
	it("graduated charges each band at its own rate", () => {
		expect(amountFor(api, 5_000)).toBe(0);
		expect(amountFor(api, 50_000)).toBe(4_000); // 40,000 x $0.001
		expect(amountFor(api, 200_000)).toBe(9_000 + 5_000);
	});
	it("volume charges every unit at the band the total reaches", () => {
		const vol: Price = { ...api, mode: "volume" } as Price;
		expect(amountFor(vol, 50_000)).toBe(5_000);
		expect(amountFor(vol, 200_000)).toBe(10_000);
	});
	it("flat is unit x seats", () => {
		expect(amountFor({ kind: "flat", unitAmount: 1_200 }, 7)).toBe(8_400);
	});
});

describe("calendar periods", () => {
	it("keeps the anchor day and clamps short months", () => {
		expect(addMonths(d("2026-01-31"), 1).toISOString().slice(0, 10)).toBe(
			"2026-02-28",
		);
		expect(addMonths(d("2026-01-31"), 2).toISOString().slice(0, 10)).toBe(
			"2026-03-31",
		);
		expect(addMonths(d("2028-01-31"), 1).toISOString().slice(0, 10)).toBe(
			"2028-02-29",
		);
	});
	it("finds the period containing a date", () => {
		const p = periodAt(d("2026-01-15"), d("2026-03-20"));
		expect([
			p.start.toISOString().slice(0, 10),
			p.end.toISOString().slice(0, 10),
		]).toEqual(["2026-03-15", "2026-04-15"]);
	});
});

describe("proration", () => {
	const period = { start: d("2026-04-01"), end: d("2026-05-01") }; // 30 days
	it("is exact to the second", () => {
		expect(remainingFraction(period, d("2026-04-16"))).toBeCloseTo(0.5, 10);
	});
	it("upgrade halfway: credit half the old plan, charge half the new one", () => {
		const lines = prorate(period, d("2026-04-16"), 2_900, 9_900, {
			from: "Starter",
			to: "Pro",
		});
		expect(lines.map((l) => l.amount)).toEqual([-1_450, 4_950]);
	});
	it("no change, or a change at the period end, prorates nothing", () => {
		expect(
			prorate(period, d("2026-04-16"), 2_900, 2_900, { from: "a", to: "a" }),
		).toEqual([]);
		expect(
			prorate(period, d("2026-05-01"), 2_900, 9_900, { from: "a", to: "b" }),
		).toEqual([]);
	});
});

describe("invoice", () => {
	const advance = { start: d("2026-05-01"), end: d("2026-06-01") };
	const arrears = { start: d("2026-04-01"), end: d("2026-05-01") };
	it("subscription in advance, usage in arrears, prorations, tax, credit", () => {
		const inv = buildInvoice({
			items: [
				{
					name: "Pro",
					price: { kind: "flat", unitAmount: 9_900 },
					quantity: 1,
					kind: "subscription",
				},
				{
					name: "API calls",
					price: {
						kind: "tiered",
						mode: "graduated",
						tiers: [
							{ upTo: 1000, unitAmount: 0 },
							{ upTo: null, unitAmount: 1 },
						],
					},
					quantity: 1_500,
					kind: "usage",
				},
			],
			advance,
			arrears,
			prorations: [
				{
					description: "Unused time on Starter",
					amount: -1_450,
					periodStart: d("2026-04-16"),
					periodEnd: d("2026-05-01"),
				},
			],
			taxRateBps: 2_000,
			creditBalance: 1_000,
		});
		expect(inv.subtotal).toBe(9_900 + 500 - 1_450);
		expect(inv.tax).toBe(1_790);
		expect(inv.total).toBe(10_740);
		expect(inv.creditApplied).toBe(1_000);
		expect(inv.amountDue).toBe(9_740);
		expect(inv.creditLeft).toBe(0);
	});
	it("a downgrade that nets negative becomes credit, untaxed", () => {
		const inv = buildInvoice({
			items: [],
			advance,
			arrears: null,
			prorations: [
				{
					description: "credit",
					amount: -3_000,
					periodStart: advance.start,
					periodEnd: advance.end,
				},
			],
			taxRateBps: 2_000,
			creditBalance: 0,
		});
		expect([inv.tax, inv.amountDue, inv.creditLeft]).toEqual([0, 0, 3_000]);
	});
});

describe("dunning", () => {
	const now = d("2026-04-01");
	it("retries on the schedule, then cancels", () => {
		const seen = RETRY_DAYS.map((_, i) =>
			next(
				i === 0 ? "active" : "past_due",
				{ type: "payment_failed", attempt: i + 1 },
				now,
				now,
			),
		);
		expect(seen.map((t) => t.status)).toEqual([
			"past_due",
			"past_due",
			"past_due",
			"past_due",
		]);
		expect(
			seen.map((t) => (t.retryAt!.getTime() - now.getTime()) / 86_400_000),
		).toEqual([1, 3, 5, 7]);
		expect(
			next("past_due", { type: "payment_failed", attempt: 5 }, now, now).status,
		).toBe("canceled");
	});
	it("a recovered payment reactivates", () => {
		expect(next("past_due", { type: "payment_recovered" }, now).status).toBe(
			"active",
		);
	});
	it("refuses impossible moves", () => {
		expect(() => next("canceled", { type: "resume" }, now)).toThrow();
		expect(() => next("paused", { type: "renewal_paid" }, now)).toThrow();
	});
});
