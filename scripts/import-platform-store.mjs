// One-time explicit import. The Railway Docker startup never calls this.
// Usage: node scripts/import-platform-store.mjs < /private/platform.json
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import postgres from "postgres";

async function main() {
  const url = new URL(process.env.DATABASE_URL ?? "");
  const local = url.hostname === "127.0.0.1" && url.username === "worker_test" && !url.search;
  const approved = process.argv.includes("--approved-cloudsql-cutover") &&
    url.hostname === process.env.EXPECTED_CLOUDSQL_HOST && url.search === "?sslmode=require";
  if (!["postgres:", "postgresql:"].includes(url.protocol) || url.pathname !== "/announcements" ||
    !(local || approved)) throw new Error("target");

  const snapshot = JSON.parse(readFileSync(0, "utf8"));
  const lists = ["organizations", "apiKeys", "lists", "subscribers", "listSubscribers",
    "announcements", "deliveries", "sources", "sourceEvents", "webhooks", "agents", "agentRuns"];
  if (lists.some(key => !Array.isArray(snapshot[key])) || snapshot.organizations.length !== 1) {
    throw new Error("snapshot");
  }
  // The local demo credential is published in the repo. Never enable it on
  // a public Worker. Abort if it has actually been used and needs rotation.
  const demoHash = createHash("sha256").update("ann_k_local_test_key").digest("hex");
  if (snapshot.apiKeys.some(key => key.keyHash === demoHash && key.lastUsedAt)) throw new Error("rotate");
  snapshot.apiKeys = snapshot.apiKeys.filter(key => key.keyHash !== demoHash);

  const sql = postgres(url.toString(), { max: 1, onnotice: () => {} });
  try {
    await sql.begin(async tx => {
      await tx`set local lock_timeout = '3s'`;
      await tx`create table if not exists public.announcements_platform_store (
        id integer primary key check (id = 1),
        state jsonb not null,
        updated_at timestamptz not null default now()
      )`;
      await tx`insert into public.announcements_platform_store (id, state)
        values (1, ${tx.json(snapshot)}) on conflict (id) do nothing`;
      const [row] = await tx`select state = ${tx.json(snapshot)}::jsonb as identical
        from public.announcements_platform_store where id = 1 for update`;
      if (!row?.identical) throw new Error("different");
    });
    console.log("Platform store verified. Imported API keys:", snapshot.apiKeys.length);
  } finally {
    await sql.end();
  }
}

main().catch(error => {
  const messages = {
    target: "Refusing an unapproved database.",
    snapshot: "Unexpected snapshot format.",
    rotate: "The demo credential has activity. Rotate it before switching.",
    different: "Existing state differs. No rows overwritten.",
  };
  console.error(messages[error.message] ?? "Import failed. Check the source, access and schema.");
  process.exitCode = 1;
});
