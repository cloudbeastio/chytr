---
title: Upgrading
description: The upgrade command for local and throwaway stacks, and the manual order for a production install.
keywords: upgrading, migrations, release
section: self-host
order: 5
status: published
unlisted: true
---

# Upgrading

> **Pre-release.** The local install is verified through the first task on a clean stack: `supabase start`, `node scripts/setup.mjs` (asks for the first admin's email), sign in, and `task_create` from the session and over MCP. The hosted Supabase path (`supabase link`, `db push`, `functions deploy`) is not rehearsed; report anything that does not match these steps.

The app and the database version together. Migrate the database before you deploy a newer app. An app build can call RPCs that the previous schema does not have.

## Upgrade a local or throwaway stack with one command

Read the **Upgrade** part of the [Changelog](/docs/cockpit/self-host/changelog) for every release after yours first. Then run `node scripts/upgrade.mjs` from the repository root after you check out the release you want. Step 3 of the manual order below is the same checkout.

```bash
git fetch --tags
git checkout v0.1.10
node scripts/upgrade.mjs --dry-run
node scripts/upgrade.mjs
```

### If the checkout stops on your own changes

You edited `supabase/config.toml` when you installed: the email template at least, maybe the ports and `project_id`. When a release changes that file too, as v0.1.9 does, `git checkout` stops with `Your local changes to the following files would be overwritten by checkout`. Keep a copy, take the new file, and put your edits back by hand:

```bash
cp supabase/config.toml ../my-config.toml
git checkout -- supabase/config.toml
git checkout v0.1.10
```

Do this before you run `upgrade.mjs`. Without your `project_id` and ports, it does not find your stack and refuses. Do not copy your old file over the new one: the new Edge Functions are declared in it. `git stash` and `git stash pop` end in a merge conflict here.

If `apps/cockpit/package-lock.json` is named in the message, `npm install` rewrote it. Run `git checkout -- apps/cockpit/package-lock.json`.

### What the command is for

This command is for a local stack (`supabase start`) and for a hosted project you created only to try something and can lose. It is not for a production install. A person upgrades production with the manual steps in the next section.

An agent may run this command. An agent must not run `supabase db push` or `supabase functions deploy` by hand. This command is the only way an agent upgrades a stack.

What it does:

1. Checks the target.
2. Reads which migration files the database has recorded and which are new. It stops if the database has recorded a migration that is not in the folder.
3. Applies the new files with `supabase db push --local`.
4. Restarts the local stack with `supabase stop` and `supabase start`. A local stack serves the Edge Functions from the checked-out folder. The restart loads the new `config.toml`. Data volumes are kept.
5. Checks that every migration file is recorded and that the Edge Functions answer.
6. Creates the [background jobs](/docs/cockpit/self-host/database#background-jobs) this release adds. A job you switched on or off stays that way.

`--dry-run` runs steps 1 and 2 and prints the commands it would run. It changes nothing.

### What it accepts

By default, it accepts only the local stack of this folder. This means `supabase status` reports a database and an API on loopback (`127.0.0.1`, `localhost` or `::1`), and the running database container carries this folder's `project_id` and publishes that database port. A hosted project is accepted only when the folder is linked to it and you pass its ref for this run:

```bash
node scripts/upgrade.mjs --throwaway-ref <project-ref>
```

On a hosted project, it runs `supabase db push` and `supabase functions deploy`. That hosted path, including `supabase functions deploy`, has not been tested yet. Only the local path has been run.

### What it refuses

- A folder linked to a hosted project whose ref was not passed as `--throwaway-ref`. This also blocks the local stack of that folder, on purpose.
- A `--throwaway-ref` that is not the linked project.
- A `DATABASE_URL`, `SUPABASE_DB_URL` or `POSTGRES_URL` in the environment that points anywhere but loopback.
- A stack whose database or API is not on loopback.
- A database container that does not belong to this folder's `project_id`.
- A short built-in list of project refs that are never a target.

There is no force flag. The target is checked again right before each step that writes. If it changed, the run stops with exit code 3. Exit codes are: 0 for done or nothing to do, 1 for a step failed, 2 for bad usage, and 3 for target refused.

### The log

Each run writes `upgrade-logs/upgrade-<UTC time>.log` in the repository root. It contains one JSON line per step: the target, the version it came from and the version it went to, each command, the result and the time taken. The folder ignores itself in git. Keys, passwords and connection strings are removed before anything is printed or logged. Use `--log-dir <dir>` to write it elsewhere.

### What was run

On 2026-12-27, a v0.1.4 install on a local stack (Supabase CLI 2.75.0) was upgraded to v0.1.6 with this command. It applied the one file whose name ends in `_release_v0_1_6.sql` and restarted the stack. Afterwards, `node scripts/setup.mjs` created the first admin (that v0.1.4 install had none). The sync routine was then switched on with a `routine_config` row for `notion-sync`; a v0.1.6 install shipped with no such row and the function answered `{"skipped":true,"reason":"disabled"}` until one was added. From v0.1.8 the row ships, switched off, and turning on the `notion-sync-poll` job switches it on. A meeting sync (`notion-sync`, live mode) against a stand-in Notion server saved one meeting, matched a second row to it by its notes block and reported no errors. The `initialize` and `tools/call` examples from [First user](/docs/cockpit/self-host/first-user) returned a created task. A second run of the command found nothing to apply, restarted the stack and exited 0. Not run: a hosted project, `supabase functions deploy`, and a real Notion workspace.

## Manual order for a production install

A person runs these steps on a production install. They are also what the command above does for you on a local stack.

1. Read the [Changelog](/docs/cockpit/self-host/changelog): the **Upgrade** part of every release after yours, up to the one you are moving to. Stop if a database change is marked destructive.
2. Take a backup, or a point-in-time snapshot from your host. `supabase db dump` writes the schema only, so dump data and roles too:

   ```bash
   supabase db dump -f schema.sql
   supabase db dump --data-only -f data.sql
   supabase db dump --role-only -f roles.sql
   ```

   These read the linked hosted project. On a local stack add `--local` to each one (`supabase db dump --local -f schema.sql`); without it they stop with `Cannot find project ref. Have you run supabase link?`.
3. Check out the release you intend to run.
4. `supabase db push` (`supabase db push --local` on a local stack). Only new filenames apply. Order is the filename. The tracker is `supabase_migrations.schema_migrations`.
5. `supabase functions deploy`. This needs a linked hosted project. A local stack serves the functions from the checked-out folder, so there the checkout in step 3 is the deploy. `supabase functions deploy` against a hosted project has not been tested yet.
6. Deploy `apps/cockpit`.
7. Run `node scripts/setup.mjs --jobs-only` with `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` set. It creates the background jobs. It is safe to repeat.
8. Sign in and open `/tasks`.

Step 3 means a release tag:

```bash
git fetch --tags
git checkout v0.1.10
```

## How schema changes reach your database

`supabase/migrations` holds two kinds of file:

- `00000000000000_baseline.sql` is the schema as v0.1.4 shipped it. It is frozen. A database that has recorded this filename never runs it again.
- One file per later release, named `<version>_release_<line>.sql` (for v0.1.6 the name ends in `_release_v0_1_6.sql`; the version in front is the timestamp of the last change in it). It holds every schema change since the release before it.

A fresh install runs the baseline and then each release file. An upgrade runs only the release files the database has not recorded. Both end with the same tables, columns, functions, grants, policies, triggers and indexes. The repository's CI checks this on every commit: it installs the previous release, applies the new files the way `db push` does, and compares the result with a fresh install.

A release file is never edited or removed once it has shipped. A correction ships in the next release's file.

## From v0.1.4 or v0.1.5 to v0.1.6

`supabase db push` applies one file, the one whose name ends in `_release_v0_1_6.sql`. It brings the meeting-sync functions (`notion_meeting_known_pages`, `notion_meeting_stamp_row_alias`), the Home brief changes and the new first-admin check in `bootstrap_owner` to your database. The new Edge Functions and app expect them, so run step 4 before steps 5 and 6.

A database installed from v0.1.5 already has part of that file's content from its own baseline. The file replaces those objects with the same definitions, so it applies cleanly there too.

What was checked: the file applies in one transaction on top of the v0.1.4 baseline and on top of the v0.1.5 baseline, on the `supabase/postgres` image, and the schema then matches a fresh v0.1.6 install. 27 functions that an earlier baseline created keep a different name for one local variable; they behave the same.

### The first admin on an install made before v0.1.6

v0.1.6 changes how the first admin is created (see [First user](/docs/cockpit/self-host/first-user)): the setup command gives that person the fixed owner id that about 30 functions and 12 column defaults assign. On v0.1.4 and v0.1.5 the first admin was created by hand and has a random id. Upgrading does not change that id, and `bootstrap_owner` will not claim the install a second time. On such a database, writes that assign the fixed owner id (an agent's meeting check-in, `entity_create`, a follow-up card) still fail on the owner foreign key, exactly as they did before the upgrade.

There is no tested step that moves an existing owner to the fixed id. Install v0.1.6 on a fresh project and run `node scripts/setup.mjs` there. If you must keep the data, restore your data dump into the new project and expect to fix owner columns by hand; that path is not rehearsed.

## From v0.1.7 to v0.1.8

`supabase db push` applies one file, the one whose name ends in `_release_v0_1_8.sql`. It adds the rows of the key-slot list (`integration_slots`) that every earlier release shipped empty. Without those rows, saving a key on Integrations returned a server error and stored nothing. After the upgrade, open Integrations (`/settings/integrations`) and save your keys. The file does not touch keys that are already stored, and any slot rows you added by hand stay; only their labels are updated. Apply the file before you deploy the app.

It also ships the background jobs. Before v0.1.8 an install had none: nothing indexed notes for search, synced an account or fired a workflow trigger. The migration adds the list; `node scripts/upgrade.mjs` or `node scripts/setup.mjs --jobs-only` creates the jobs. 17 start on. 8 start off because they cost money, send email or need a choice from you. See [Background jobs](/docs/cockpit/self-host/database#background-jobs). If you already added a job with one of the same names, its on/off state and schedule stay and its command is replaced. Work queued before the upgrade is processed once the jobs start.

An agent task that nobody claims is now marked stuck after 7 days instead of 4 hours, because waking agents starts off. Change `checkin.pending_escalate_hours` in `app_settings` to use another time.

## From v0.1.8 to v0.1.9

`supabase db push` applies one file, the one whose name ends in `_release_v0_1_9.sql`. It changes when a waiting subtask starts: a person must have approved the subtask, its parent, or a task above the parent. A subtask that waits under a parent nobody approved now stays in `backlog` and sends a start card to the Inbox when the earlier task finishes. The file changes no rows, and nothing already in `todo` moves.

The same file makes start cards person-only. An agent that approves a `task_promote` card through `approval_resolve` is refused after the upgrade. Approve those cards in Cockpit.

It also removes table permissions that `anon` and `authenticated` should not have had since v0.1.4, on `integration_secrets` and 134 other tables, views and sequences. The app does not use them. Code of your own that reads those tables with the anonymous key or a signed-in session can get `permission denied`. To check the result, run this; it returns no rows after the upgrade:

```sql
select grantee, privilege_type from information_schema.role_table_grants
where table_schema = 'public' and table_name = 'integration_secrets' and grantee in ('anon', 'authenticated');
```

## From v0.1.9 to v0.1.10

`supabase db push` applies one file, the one whose name ends in `_release_v0_1_10.sql`. If you have a workflow made from the **Calendar brief** starter, read this first:

- One that is live stays live, and it now works: within 15 minutes of the upgrade, every meeting of the next days that counts gets a task, and each task can wake your agent. Pause it on Workflows before you upgrade if you do not want that.
- The old starter told the agent to run `/briefs`, a command it does not have. The upgrade replaces that text and the task title. A text you wrote yourself stays.
- An agent can no longer turn on a workflow that starts from calendar events or meeting notes, or change one that is live. It asks with `workflow_start_propose` and you approve.

The upgrade adds one background job, `calendar-brief-tick`. It starts on and does nothing without a live calendar workflow. `node scripts/upgrade.mjs` creates it; in the manual order it is step 7.

## Rules that match the repo

- Migrations are forward-only. There is no down migration. Rolling back means restoring the backup and deploying the previous app build.
- Do not edit a migration that has already been applied.
- If `db push` reports drift between `schema_migrations` and the files on disk, stop. Compare the applied versions to `supabase/migrations` before you repair anything. Do not paper over drift with dashboard DDL.
- Function secrets are not overwritten by deploy. A release that needs a new secret says so in the **Upgrade** part of its [Changelog](/docs/cockpit/self-host/changelog) entry.
- New personal-access-token scopes are not added to tokens you already issued. Re-issue tokens after an upgrade that adds scopes.

The three dump commands were run on a local stack. Restoring from those dumps and redeploying the previous app build is not rehearsed. Practice a restore on a scratch project before you rely on it.

## What an upgrade does not fix

Upgrading does not rewrite rows. A record that an earlier release wrote with the wrong owner keeps it; no release file changes existing data, with two exceptions: v0.1.6 adds links between existing tasks and the meeting, account or deal they came from, and v0.1.8 updates the labels in the key-slot list. It also does not move the first admin of an install made before v0.1.6 to the fixed owner id (see above).
