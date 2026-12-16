import { roundHalfEven } from "./money";

/** How a price turns a quantity into an amount. */
export type Price =
	| { kind: "flat"; unitAmount: number } // per period, quantity is seats (1 for a plain plan)
	| { kind: "tiered"; mode: "graduated" | "volume"; tiers: Tier[] }; // usage

export interface Tier {
	upTo: number | null; // inclusive upper bound; null = infinity
	unitAmount: number; // minor units per unit (can be fractional cents: 0.4 = $0.004)
	flatAmount?: number; // added once when the tier is reached
}

/**
 * Amount for a quantity.
 * graduated: each unit is charged at its own tier's rate (like tax brackets).
 * volume: every unit is charged at the rate of the tier the total falls into.
 */
export function amountFor(price: Price, quantity: number): number {
	if (quantity < 0) throw new Error("quantity must be >= 0");
	if (price.kind === "flat") return price.unitAmount * quantity;
	const tiers = price.tiers;
	if (price.mode === "volume") {
		const t =
			tiers.find((x) => x.upTo === null || quantity <= x.upTo) ??
			tiers[tiers.length - 1];
		return roundHalfEven(
			quantity * t.unitAmount + (quantity > 0 ? (t.flatAmount ?? 0) : 0),
		);
	}
	let total = 0;
	let prev = 0;
	for (const t of tiers) {
		if (quantity <= prev) break;
		const top = t.upTo === null ? quantity : Math.min(quantity, t.upTo);
		total += (top - prev) * t.unitAmount + (t.flatAmount ?? 0);
		prev = t.upTo ?? quantity;
	}
	return roundHalfEven(total);
}
