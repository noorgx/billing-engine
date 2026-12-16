/** Money in integer minor units (cents). Never floats for amounts. */
export type Currency = "usd" | "eur" | "gbp";

export interface Money {
	amount: number; // minor units, integer
	currency: Currency;
}

export function money(amount: number, currency: Currency): Money {
	if (!Number.isSafeInteger(amount))
		throw new Error(
			`amount must be an integer number of minor units, got ${amount}`,
		);
	return { amount, currency };
}

/** Banker's rounding: halves go to the even neighbour, so rounding errors do not drift one way over many invoices. */
export function roundHalfEven(x: number): number {
	const f = Math.floor(x);
	const d = x - f;
	if (Math.abs(d - 0.5) < 1e-9) return f % 2 === 0 ? f : f + 1;
	return Math.round(x);
}

export function sum(items: number[]): number {
	return items.reduce((a, b) => a + b, 0);
}

export function format(m: Money): string {
	const sign = m.amount < 0 ? "-" : "";
	const abs = Math.abs(m.amount);
	const sym = { usd: "$", eur: "€", gbp: "£" }[m.currency];
	return `${sign}${sym}${Math.floor(abs / 100).toLocaleString("en-US")}.${String(abs % 100).padStart(2, "0")}`;
}
