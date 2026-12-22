import { eq } from "drizzle-orm";
import { integer, jsonb, pgTable, timestamp } from "drizzle-orm/pg-core";
import { db } from "@/lib/db";
import type { PlatformStore } from "./types";

// The shared "announcements" table belongs to the Whop app. This is the
// platform's .data/platform.json, stored separately, with serialized updates.
// Provision once using scripts/import-platform-store.mjs, never on a request.
const platformStore = pgTable("announcements_platform_store", {
  id: integer("id").primaryKey(),
  state: jsonb("state").$type<PlatformStore>().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
});

function requireState(row: { state: PlatformStore } | undefined) {
  if (!row?.state) throw new Error("Import the platform store before serving traffic");
  return row.state;
}

export async function readWorkerStore() {
  if (!db) throw new Error("Missing platform database");
  // Read in a transaction so Hyperdrive won't cache workspace or API key data.
  return db.transaction(async tx => {
    const [row] = await tx.select().from(platformStore).where(eq(platformStore.id, 1));
    return requireState(row);
  }, { accessMode: "read only" });
}

export async function updateWorkerStore<T>(mutate: (store: PlatformStore) => T | Promise<T>) {
  if (!db) throw new Error("Missing platform database");
  return db.transaction(async tx => {
    const [row] = await tx.select().from(platformStore).where(eq(platformStore.id, 1)).for("update");
    const state = requireState(row);
    const result = await mutate(state);
    await tx.update(platformStore).set({ state, updatedAt: new Date() }).where(eq(platformStore.id, 1));
    return result;
  });
}
