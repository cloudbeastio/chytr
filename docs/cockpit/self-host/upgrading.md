---
title: Upgrading
description: Intended upgrade order for the database, Edge Functions, and the app.
keywords: upgrading, migrations, release
section: self-host
order: 5
status: published
unlisted: true
---

# Upgrading

> **Pre-release.** The local install is verified through the first task on a clean stack: `supabase start`, `bootstrap_owner`, re-run `supabase/seed.sql`, sign in, and `task_create` from the session and over MCP. The hosted Supabase path (`supabase link`, `db push`, `functions deploy`) is not rehearsed; report anything that does not match these steps.

The app and the database version together. Migrate the database before you deploy a newer app. An app build can call RPCs that the previous schema does not have.

## Intended order

1. Read the release notes. Stop if a migration is marked destructive.
2. Take a backup, or a point-in-time snapshot from your host. `supabase db dump` writes the schema only, so dump data and roles too:

   ```bash
   supabase db dump -f schema.sql
   supabase db dump --data-only -f data.sql
   supabase db dump --role-only -f roles.sql
   ```
3. Check out the release you intend to run.
4. `supabase db push`. Only new filenames apply. Order is the filename. The tracker is `supabase_migrations.schema_migrations`.
5. `supabase functions deploy`.
6. Deploy `apps/cockpit`.
7. Sign in and open `/tasks`.

Step 3 means a release tag:

```bash
git fetch --tags
git checkout v0.1.5
```

Upgrading an existing database from one release to the next is not rehearsed. Every release so far ships one baseline file under the same filename, and `db push` skips a filename your database has already recorded. Until a release ships an incremental migration, test an upgrade on a copy of your database first, or install the new release on a fresh project.

Moving from v0.1.4 to v0.1.5 is one such case: `supabase db push` applies nothing to a database installed from v0.1.4, so a schema change inside the v0.1.5 baseline does not reach that database. Steps 5 and 6 still deploy the new functions and app.

## Rules that match the repo

- Migrations are forward-only. There is no down migration. Rolling back means restoring the backup and deploying the previous app build.
- Do not edit a migration that has already been applied.
- If `db push` reports drift between `schema_migrations` and the files on disk, stop. Compare the applied versions to `supabase/migrations` before you repair anything. Do not paper over drift with dashboard DDL.
- Function secrets are not overwritten by deploy. A release that needs a new secret has to say so. This preview does not yet have that release-note channel.
- New personal-access-token scopes are not added to tokens you already issued. Re-issue tokens after an upgrade that adds scopes.

The three dump commands were run on a local stack. Restoring from those dumps and redeploying the previous app build is not rehearsed. Practice a restore on a scratch project before you rely on it.

## What an upgrade does not fix

Upgrading does not remove the fixed operator id inside older migrations. Those files have already run on any database that applied them. A later migration would have to rewrite the rows on purpose. No such migration is documented here because it does not exist.
