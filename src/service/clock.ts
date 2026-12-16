import { eq, sql } from "drizzle-orm";
import { config } from "../config";
import type { Db, Tx } from "../db/client";
import { clock } from "../db/schema";

/** "Now" for billing. With the test clock on, it comes from the database so a simulation can move it. */
export async function now(db: Db | Tx): Promise<Date> {
	if (!config.testClock) return new Date();
	const [row] = await db.select().from(clock).where(eq(clock.id, 1));
	if (row) return row.now;
	const [created] = await db
		.insert(clock)
		.values({ id: 1, now: new Date() })
		.onConflictDoNothing()
		.returning();
	return created?.now ?? (await now(db));
}

export async function advance(db: Db, seconds: number): Promise<Date> {
	await now(db);
	const [row] = await db
		.update(clock)
		.set({ now: sql`${clock.now} + make_interval(secs => ${seconds})` })
		.where(eq(clock.id, 1))
		.returning();
	return row.now;
}

export async function setNow(db: Db, at: Date): Promise<void> {
	await db
		.insert(clock)
		.values({ id: 1, now: at })
		.onConflictDoUpdate({ target: clock.id, set: { now: at } });
}
