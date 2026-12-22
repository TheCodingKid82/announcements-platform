// Only use a disposable local database. This test does not accept production flags.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";
import postgres from "postgres";

const url = new URL(process.env.DATABASE_URL ?? "");
assert.equal(url.hostname, "127.0.0.1");
assert.equal(url.username, "worker_test");
assert.equal(url.pathname, "/announcements");
assert.equal(url.search, "");
const hash = str => createHash("sha256").update(str).digest("hex");
const dir = fileURLToPath(new URL(".", import.meta.url));

test("transfer rejects drift, excludes the demo key, and rolls new writes back to disk", async t => {
  const sql = postgres(url.toString(), { max: 1, onnotice: () => {} });
  const cwd = mkdtempSync(join(tmpdir(), "test-platform-"));
  t.after(async () => {
    await sql.end();
    rmSync(cwd, { force: true, recursive: true });
  });
  mkdirSync(join(cwd, ".data"));
  const file = join(cwd, ".data/platform.json");
  const [row] = await sql`select state from public.announcements_platform_store where id = 1`;
  assert.equal(row.state.apiKeys.length, 0);
  assert.equal(row.state.lists.length, 0);
  const old = { ...row.state, apiKeys: [{ keyHash: hash("ann_k_local_test_key"), lastUsedAt: null }] };
  const input = JSON.stringify(old);
  const run = (script, data = input) => spawnSync(process.execPath, [join(dir, script)], {
    cwd, input: data, encoding: "utf8",
    env: { DATABASE_URL: url.toString(), EXPECTED_ORIGIN_SHA256: hash(input) },
  }).status;
  writeFileSync(file, input);
  const importer = "import-platform-store.mjs";
  const restore = "restore-platform-store.cjs";
  assert.equal(run(importer), 0);
  assert.equal(run(importer, JSON.stringify({ ...old, lists: [{ id: "different" }] })), 1);
  try {
    const next = { ...row.state, lists: [{ id: "new" }] };
    await sql`update public.announcements_platform_store set state = ${sql.json(next)} where id = 1`;
    assert.equal(run(importer), 1);
    writeFileSync(file, JSON.stringify({ ...old, lists: [{ id: "origin-edit" }] }));
    assert.equal(run(restore), 1);
    assert.equal(JSON.parse(readFileSync(file, "utf8")).lists[0].id, "origin-edit");
    writeFileSync(file, input);
    assert.equal(run(restore), 0);
    assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), next);
  } finally {
    await sql`update public.announcements_platform_store set state = ${sql.json(row.state)} where id = 1`;
  }
});
