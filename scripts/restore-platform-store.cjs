// Run in the original Node service only with both origins quiesced.
// The file fingerprint prevents replacing a concurrently edited workspace.
// Standalone so the exact same code can be used via node -e on the old image.
const fs = require("node:fs");
const { createHash, randomUUID } = require("node:crypto");
const postgres = require("postgres");

async function restore() {
  const url = new URL(process.env.DATABASE_URL ?? "");
  const local = url.hostname === "127.0.0.1" && url.username === "worker_test" && !url.search;
  const approved = process.argv.includes("--approved-cloudsql-rollback") &&
    url.hostname === process.env.EXPECTED_CLOUDSQL_HOST && url.search === "?sslmode=require";
  if (!["postgres:", "postgresql:"].includes(url.protocol) || url.pathname !== "/announcements" ||
    !(local || approved)) throw new Error("target");

  const path = ".data/platform.json";
  const original = () => JSON.stringify(JSON.parse(fs.readFileSync(path, "utf8")));
  const fingerprint = () => createHash("sha256").update(original()).digest("hex");
  const expected = process.env.EXPECTED_ORIGIN_SHA256;
  if (!expected || fingerprint() !== expected) throw new Error("drift");

  const sql = postgres(url.toString(), { max: 1, onnotice: () => {} });
  try {
    await sql.begin(async tx => {
      await tx`set local lock_timeout = '3s'`;
      const [row] = await tx`select state from public.announcements_platform_store where id = 1 for update`;
      if (!row?.state || row.state.organizations?.length !== 1 ||
          !Array.isArray(row.state.deliveries) || row.state.deliveries.some(job => job.status === "processing")) {
        throw new Error("state");
      }
      const next = JSON.stringify(row.state);
      const file = path + "." + randomUUID();
      fs.writeFileSync(file, next, { flag: "wx", mode: 0o600, flush: true });
      try {
        if (fingerprint() !== expected) throw new Error("drift");
        fs.renameSync(file, path);
      } finally {
        if (fs.existsSync(file)) fs.unlinkSync(file);
      }
      if (original() !== next) throw new Error("readback");
    });
  } finally {
    await sql.end();
  }
  console.log("Restored the current workspace to the Node origin and verified it.");
}

restore().catch(error => {
  const messages = {
    target: "Refusing an unapproved database.",
    state: "Workspace missing or a delivery is unresolved. Check the provider first.",
    drift: "Origin changed. Reconcile the new writes before retrying.",
    readback: "The restored file did not match. Keep writers paused.",
  };
  console.error(messages[error.message] ?? "Restore failed. Keep writers paused.");
  process.exitCode = 1;
});
