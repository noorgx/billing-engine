/**
 * Usage ingestion under load: W workers post batches of B events for S seconds; 10% of batches are
 * resent (as a client retry would) and must be counted as duplicates, not billed twice.
 * Usage: npx tsx scripts/load_usage.ts [seconds] [workers] [batch]  -> artifacts/load_usage.json
 */
import { writeFileSync } from "node:fs";
import postgres from "postgres";

const A = process.env.API ?? "http://127.0.0.1:8030";
const [S, W, B] = [Number(process.argv[2] ?? 30), Number(process.argv[3] ?? 32), Number(process.argv[4] ?? 100)];
const sql = postgres(process.env.DATABASE_URL ?? "postgres://billing:billing@127.0.0.1:54490/billing", { onnotice: () => {} });
const subs = (
	await sql<{ id: string }[]>`SELECT id FROM subscriptions WHERE plan_id = 'scale' AND status <> 'canceled' LIMIT 50`
).map((r) => r.id);
if (!subs.length) throw new Error("no scale subscriptions: run scripts/simulate.ts first");

const lat: number[] = [];
let sent = 0;
let accepted = 0;
let duplicates = 0;
let errors = 0;
const run = Date.now();
const end = run + S * 1000;

async function worker(w: number) {
	let n = 0;
	let last: unknown = null;
	while (Date.now() < end) {
		const resend = last !== null && n % 10 === 9;
		const body = resend
			? last
			: {
					events: Array.from({ length: B }, (_, i) => ({
						id: `load-${run}-${w}-${n}-${i}`,
						subscriptionId: subs[(w + i) % subs.length],
						metric: "api_calls",
						quantity: 1 + (i % 50),
					})),
				};
		const t = performance.now();
		const r = await fetch(`${A}/usage`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify(body),
		});
		lat.push(performance.now() - t);
		if (r.status !== 202) {
			errors++;
			continue;
		}
		const j = (await r.json()) as { accepted: number; duplicates: number };
		sent += B;
		accepted += j.accepted;
		duplicates += j.duplicates;
		last = body;
		n++;
	}
}

await Promise.all(Array.from({ length: W }, (_, w) => worker(w)));
const secs = (Date.now() - run) / 1000;
lat.sort((a, b) => a - b);
const p = (q: number) => Math.round(lat[Math.min(lat.length - 1, Math.floor(lat.length * q))]);
const [stored] = await sql`SELECT count(*) AS n FROM usage_events WHERE id LIKE ${`load-${run}-%`}`;
const result = {
	seconds: Math.round(secs),
	workers: W,
	batch: B,
	requests: lat.length,
	events_sent: sent,
	events_per_second: Math.round(sent / secs),
	accepted,
	duplicates,
	stored: Number(stored.n),
	stored_equals_accepted: Number(stored.n) === accepted,
	errors,
	latency_ms: { p50: p(0.5), p95: p(0.95), p99: p(0.99) },
};
writeFileSync("artifacts/load_usage.json", JSON.stringify(result, null, 1));
console.log(JSON.stringify(result, null, 1));
await sql.end();
process.exit(0);
