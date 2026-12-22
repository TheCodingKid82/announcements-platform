// Isolated PostgreSQL only. Never opens a provider connection.
import assert from "node:assert/strict";
import test from "node:test";

const url = new URL(process.env.DATABASE_URL ?? "");
assert.equal(url.hostname, "127.0.0.1");
assert.equal(url.username, "worker_test");
assert.equal(url.pathname, "/announcements");
assert.equal(url.search, "");
process.env.PLATFORM_WORKER = "true";

const { client } = await import("../lib/db/index.ts");
const { updateLocalStore, readLocalStore } = await import("../lib/data/local-store.ts");
const { processQueuedDeliveries } = await import("../lib/data/platform.ts");

test("workspace state survives concurrent updates and rolls back failed mutations", async t => {
  t.after(async () => { await client.end(); });
  const [db] = await client`select current_user as role, host(inet_server_addr()) as address`;
  assert.equal(db.role, "worker_test");
  assert.equal(db.address, "127.0.0.1");
  const initial = await readLocalStore();
  assert.equal(initial.apiKeys.length, 0);
  assert.equal(initial.deliveries.length, 0);
  const credits = initial.organizations[0].smsCreditsUsed;
  try {
    await Promise.all(Array.from({ length: 16 }, () =>
      updateLocalStore(store => { store.organizations[0].smsCreditsUsed++; })));
    await assert.rejects(updateLocalStore(store => {
      store.organizations[0].smsCreditsUsed = -1;
      throw new Error("synthetic failure");
    }));
    assert.equal((await readLocalStore()).organizations[0].smsCreditsUsed, credits + 16);

    await updateLocalStore(store => {
      store.announcements.push({ id: "example", channels: ["sms"], contentText: "fixture" });
      store.subscribers.push({ id: "subscriber" });
      store.deliveries.push({ id: "delivery", announcementId: "example", subscriberId: "subscriber", status: "queued" });
    });
    let calls = 0;
    const fakeAdapter = async () => {
      calls++;
      // A concurrent read must see the claim before any external I/O.
      assert.equal((await readLocalStore()).deliveries[0].status, "processing");
      return { status: "delivered", externalId: "fixture" };
    };
    const runs = await Promise.all([processQueuedDeliveries(fakeAdapter), processQueuedDeliveries(fakeAdapter)]);
    assert.equal(runs[0].processed + runs[1].processed, 1);
    assert.equal(calls, 1);
    assert.equal((await readLocalStore()).deliveries[0].status, "delivered");
  } finally {
    await client`update public.announcements_platform_store set state = ${JSON.stringify(initial)}::jsonb where id = 1`;
  }
});
