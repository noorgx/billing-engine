import { roundHalfEven, sum } from "./money";
import { amountFor, type Price } from "./pricing";
import type { ProrationLine } from "./proration";

export interface Line {
	kind: "subscription" | "usage" | "proration" | "credit";
	description: string;
	quantity: number;
	amount: number;
	periodStart: Date;
	periodEnd: Date;
}

export interface Draft {
	lines: Line[];
	subtotal: number;
	tax: number;
	total: number;
	creditApplied: number;
	amountDue: number;
	creditLeft: number;
}

export interface Item {
	name: string;
	price: Price;
	quantity: number; // seats, or metered usage for the period
	kind: "subscription" | "usage";
}

/**
 * Builds an invoice for one period. Usage is billed in arrears for the period that just ended, the
 * subscription fee in advance for the next one. Proration lines from mid-period changes are added as
 * they are. Tax applies to the subtotal; a customer's credit balance pays first.
 */
export function buildInvoice(args: {
	items: Item[];
	advance: { start: Date; end: Date };
	arrears: { start: Date; end: Date } | null;
	prorations: ProrationLine[];
	taxRateBps: number; // 2000 = 20%
	creditBalance: number; // >= 0, minor units the customer is owed
}): Draft {
	const lines: Line[] = [];
	for (const it of args.items) {
		if (it.kind === "subscription") {
			lines.push({
				kind: "subscription",
				description: it.name,
				quantity: it.quantity,
				amount: amountFor(it.price, it.quantity),
				periodStart: args.advance.start,
				periodEnd: args.advance.end,
			});
		} else if (args.arrears) {
			lines.push({
				kind: "usage",
				description: it.name,
				quantity: it.quantity,
				amount: amountFor(it.price, it.quantity),
				periodStart: args.arrears.start,
				periodEnd: args.arrears.end,
			});
		}
	}
	for (const p of args.prorations) {
		lines.push({
			kind: "proration",
			description: p.description,
			quantity: 1,
			amount: p.amount,
			periodStart: p.periodStart,
			periodEnd: p.periodEnd,
		});
	}
	const subtotal = sum(lines.map((l) => l.amount));
	// A negative subtotal (downgrade credit larger than charges) is not taxed and becomes customer credit.
	const tax =
		subtotal > 0 ? roundHalfEven((subtotal * args.taxRateBps) / 10_000) : 0;
	const total = subtotal + tax;
	const available = args.creditBalance + Math.max(0, -total);
	const creditApplied = Math.min(available, Math.max(0, total));
	const amountDue = Math.max(0, total) - creditApplied;
	return {
		lines,
		subtotal,
		tax,
		total,
		creditApplied,
		amountDue,
		creditLeft: available - creditApplied,
	};
}
