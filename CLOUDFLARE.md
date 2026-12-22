# Cloudflare staging

The checked-in OpenNext Worker serves the landing page, static assets, the existing Limo redirect and a private database check. All other requests, including Next server actions, get 403 until an operator explicitly enables the configured host. There are no routes, custom domains or Cron Triggers in this configuration.

## Package and verify

Use Node 24 and a clean checkout without local environment files.

```sh
npm ci
NEXT_PUBLIC_CF_BUILD=true PLATFORM_WORKER=true \
  NEXT_PUBLIC_APP_URL=https://announcements-platform.andrew-e72.workers.dev \
  npm run cf:build
node_modules/.bin/wrangler deploy --dry-run
```

The Hyperdrive binding must point at the existing Postgres database. Keep its query cache off for the workspace and auth lookups. Use Wrangler secret bulk via stdin with a private, allowlisted object for `CF_PROBE_TOKEN`, `AUTH_SECRET`, `CRON_SECRET`, and the configured provider credentials. Never pass a database URL or service keys to the build. Reuse the same auth secret on subsequent releases.

Before opening the preview, confirm that the target has no live routes or schedules. Check that `GET /api/cloudflare/ready` returns 401 anonymously and 200 with the probe bearer token. The authenticated response reports whether the workspace has been provisioned. Verify `/limo/sample?ref=test` redirects with the path and query intact. Never point an OTP or delivery test at real providers.

## Workspace handoff

The Node app stores its workspace in `.data/platform.json`. A Worker has no persistent local filesystem. `PLATFORM_WORKER=true` selects a separate, single-row JSONB store with a transaction and row lock for each mutation. Auth keeps its original tables. **Do not run the general platform migrations or seed against a shared Whop database.** The platform and the Whop app use different schemas for a table named `announcements`.

Use a private snapshot taken during a write pause. Run `scripts/import-platform-store.mjs` with the snapshot on stdin. The importer removes the unused public demo credential, refuses a demo credential with usage history, accepts an identical repeat and refuses to overwrite a changed workspace. Only an explicitly approved cutover may set `EXPECTED_CLOUDSQL_HOST` and use `--approved-cloudsql-cutover` with a TLS URL. Neither boot nor the probe runs the import.

Before routing traffic, rebuild with the chosen public origin, set `APP_HOST` to the hostname and enable `LIVE_TRAFFIC` only for that origin. Verify the store reports imported and the protected check can read its row. Keep the old image and the origin file available.

For rollback after new writes, pause both writers. Run `scripts/restore-platform-store.cjs` **inside the old service** with the expected database host, `--approved-cloudsql-rollback` and `EXPECTED_ORIGIN_SHA256` calculated from the original compact JSON. It refuses origin drift and unresolved deliveries. Confirm readback before returning traffic. A delivery interrupted after claiming stays in `processing` until the operator verifies the provider outcome.

## Disposable tests

Only use an empty, isolated local Postgres database named `announcements` with role `worker_test` on 127.0.0.1. Supply its URL as `DATABASE_URL` in the process environment. The test workspace must contain a single empty organization and no active keys, lists, subscribers or deliveries.

```sh
node scripts/import-platform-store.mjs < "$PRIVATE_SNAPSHOT"
node --import tsx --test --test-concurrency=1 scripts/test-platform-transfer.mjs scripts/test-worker-store.mjs
```

The tests exercise conflict detection, restoration after a new write, concurrent updates, transaction rollback, and two queue consumers sharing a fake delivery adapter.
