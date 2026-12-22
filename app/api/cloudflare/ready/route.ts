import { readWorkerStore } from "@/lib/data/worker-store";
import { getCloudflare } from "@/lib/cloudflare";
import { db } from "@/lib/db";
import { sql } from "drizzle-orm";

export const dynamic = "force-dynamic";

// Prove the same Drizzle client used by the app reaches the intended schema.
// Never expose a tenant, a row count, or a connection error on this path.
export async function GET(request: Request) {
  const cf = getCloudflare();
  if (!cf) return new Response(null, { status: 404 });
  const token = process.env.CF_PROBE_TOKEN;
  if (!token || request.headers.get("authorization") !== `Bearer ${token}`) {
    return new Response(null, { status: 401 });
  }
  try {
    if (!cf.env.HYPERDRIVE || !db) throw new Error("Database unavailable");
    const rows = await db.execute(sql`
      select current_database() = 'announcements' and to_regclass('public.phone_otp') is not null and to_regclass('public.user') is not null as expected,
             exists (select 1 from public."session" limit 1) as populated,
             to_regclass('public.announcements_platform_store') is not null as imported
    `);
    if (rows[0]?.expected !== true || typeof rows[0]?.populated !== "boolean") {
      throw new Error("Wrong database");
    }
    if (rows[0]?.imported) await readWorkerStore();
    else if (process.env.LIVE_TRAFFIC === "true") throw new Error("Store missing");
    return Response.json({ ok: true, database: "hyperdrive", storeImported: rows[0]?.imported, live: process.env.LIVE_TRAFFIC === "true" }, {
      headers: { "Cache-Control": "no-store" },
    });
  } catch {
    return Response.json({ ok: false }, { status: 503 });
  }
}
