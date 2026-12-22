import { getCloudflare } from "@/lib/cloudflare";
import { drizzle as drizzlePg } from "drizzle-orm/node-postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { Pool } from "pg";
import postgres from "postgres";
import * as schema from "./schema";

type Db = ReturnType<typeof drizzle<typeof schema>>;

// The standalone Railway server and migration CLI still use postgres.js.
export const client = process.env.DATABASE_URL
  ? postgres(process.env.DATABASE_URL, { max: 10 })
  : null;
const local = client ? drizzle(client, { schema }) : null;

function getNodeDb(): Db {
  if (!local) throw new Error("DATABASE_URL is not set");
  return local;
}

// Cloudflare Workers can't share sockets between requests, so each request
// gets its own pool through Hyperdrive (which does the real pooling).
// Drizzle's postgres-js adapter sends unprepared queries, which Hyperdrive
// doesn't support reliably, so Workers use node-postgres instead. Its
// execute() returns { rows }; return the bare rows like postgres-js does,
// which is what the call sites expect.
const requestDbs = new WeakMap<object, Db>();
function getDb(): Db {
	const cf = getCloudflare();
	if (!cf) return getNodeDb();
	if (!cf.env.HYPERDRIVE) throw new Error("Missing Hyperdrive binding");
	let db = requestDbs.get(cf.ctx);
	if (!db) {
		const pgDb = drizzlePg(
			new Pool({
				connectionString: cf.env.HYPERDRIVE.connectionString,
				max: 5,
				connectionTimeoutMillis: 10_000,
			}),
			{ schema },
		);
		const execute = pgDb.execute.bind(pgDb);
		db = Object.assign(Object.create(pgDb), {
			execute: async (...args: Parameters<typeof execute>) =>
				(await execute(...args)).rows,
		}) as unknown as Db;
		requestDbs.set(cf.ctx, db);
	}
	return db;
}

// Call sites keep using `db` directly; it resolves to the right client per request.
const requestDb = new Proxy({} as Db, {
	get(_target, prop) {
		const real = getDb();
		const value = Reflect.get(real, prop, real);
		return typeof value === "function" ? value.bind(real) : value;
	},
});

// The Worker binding is available inside the request, never during a build.
export const db = local ?? (process.env.PLATFORM_WORKER === "true" ? requestDb : null);
export type Database = NonNullable<typeof db>;
