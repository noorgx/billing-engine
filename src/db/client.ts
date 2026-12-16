import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { config } from "../config";
import * as schema from "./schema";

export const sqlClient = postgres(config.databaseUrl, {
	max: Number(process.env.DB_POOL ?? 20),
	onnotice: () => {},
});
export const db = drizzle(sqlClient, { schema });
export type Db = typeof db;
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
