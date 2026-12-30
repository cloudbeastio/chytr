---
title: Changelog
description: What each release added, changed and fixed, what is known to be broken, and what to do when you upgrade.
keywords: changelog, release notes, releases, versions, known issues
section: self-host
order: 6
status: published
unlisted: true
---

# Changelog

What changed in each release, newest first. Read the **Upgrade** part of every release between yours and the one you are moving to, then follow [Upgrading](/docs/cockpit/self-host/upgrading). It names every database change, anything destructive, new settings or keys, and new background jobs.

## v0.1.8

### Added

- Background jobs. Search indexing, ingestion, Google sync, workflow triggers, flows and clean-up now run on their own. Earlier releases shipped the workers but nothing that started them, so a new note was never indexed and a workflow trigger never fired.
- Two MCP tools for those jobs. `background_jobs_list` shows each job and its last run. `background_job_propose` asks for a job to be turned on; only an admin can approve the request.
- Notion meeting sync can be set up from the app. Save your Notion key and the link of your meetings database under Integrations, check how many notes would be saved, then turn the sync on. The steps are on the Meeting pipeline page.
- An MCP tool, `meeting_sync_check`, that counts the notes a sync would save and saves none.
- `node scripts/setup.mjs --jobs-only`, which creates the jobs without running the rest of setup.

### Changed

- An agent task that nobody claims is marked stuck after 7 days instead of 4 hours, because the background jobs do not wake agents. An agent picks up a task only when it checks for work.
- When the list of keys an install can store is empty, Integrations says so and tells you to apply the latest migrations.

### Fixed

- A meeting sync that cannot save a note reports a failed run. It used to report success, for example on an install with no first admin.
- Meeting sync names what is missing: the key, the database, a column or the first admin.
- Follow-up tasks from meetings start at the day the install got its first admin. The date used to be fixed at 2026-01-01, so older notes would have been queued.
- Saving a key on Integrations works on a new install. Every earlier release shipped an empty list of keys, so saving failed with a server error and stored nothing.
- The switches on Queues and Routines work. They returned an error on every install.
- The repair button on Queues creates the missing jobs or returns an error. It used to report success and do nothing.
- Claude Code connects through the app's `/api/mcp` address. It used to fail with a 502 error. The Edge Function address still works, so a client that already uses it needs no change.
- The `/api/mcp` address passes the `Mcp-Session-Id` header in both directions, so an agent that names itself once is recognised for the rest of its session.
- The sign-in page no longer mentions an internal page name, and the warning an agent gets when it does not name itself no longer ends in an internal reference.
- The self-host pages say what to do when port 3000 is taken, which scopes the token form ticks for you, and how to call `task_request_promote`.

### Known issues

- Nothing wakes an agent when a task moves to Todo, and scheduled agent routines do not fire. An agent has to check for work over MCP.
- Notion meeting sync starts off. It saves meetings; turning them into follow-up tasks needs an agent.
- Emails, calendar events and meetings become searchable only after they have a quality label. The job that writes the label starts off because it calls a paid model. Notes are indexed without it.
- The `anon` and `authenticated` database roles hold table permissions on `integration_secrets` that they do not need. Row-level security hides the rows, and the key values are in Supabase Vault.
- A contact and an account created in the same meeting check-in are not linked to each other after you approve both.
- The hosted Supabase path (`supabase link`, `supabase db push`, `supabase functions deploy`) has not been tested. Only a local stack has.

### Upgrade

- **Database:** one new file, ending in `_release_v0_1_8.sql`. Nothing destructive. It adds the list of keys and the list of background jobs, and updates the labels of any key rows you already have. Stored keys are not touched.
- **Order:** apply the file before you deploy the app. Then save your keys on Integrations.
- **New settings:** setup stores `project_url` and `edge_cron_secret` in Supabase Vault. The database makes the secret; you do not supply either one. `checkin.pending_escalate_hours` in `app_settings` sets how long an unclaimed agent task waits.
- **Background jobs:** 25 are new. 17 start on, and none of those calls a paid model or sends anything. 8 start off: Notion meeting sync, enrichment, the activity classifier, the activity processor, the decision worker, ICP scoring, the Goose runner and the newsletter sender.
- **Meeting sync on v0.1.7 and earlier:** Notion meeting sync could not work, and there was no supported way to turn it on. The Notion key could not be saved, no scheduled job ran, the sync's own settings row was missing so it answered "disabled", and the database id was a placeholder. The upgrade fixes all four and leaves the sync off. To use it, follow the steps on the Meeting pipeline page.
- **Meeting sync settings:** if you set `NOTION_MEETING_NOTES_DB_ID` as a function secret, it still works. A database saved under Integrations is used first. If you changed `meeting_extract.cutoff` yourself, your value is kept.
- **Creating the jobs:** on a local stack `node scripts/upgrade.mjs` does it. On a hosted project run `node scripts/setup.mjs --jobs-only` after `supabase db push` and `supabase functions deploy`. If you had already added a job yourself with the same name as one of the 25, it keeps its schedule and its on or off state; its command is replaced.

## v0.1.7 (2026-12-29)

### Added

- Add people to a campaign by hand. From a campaign you can search contacts by name, email or company and add several at once. From a contact you can pick a campaign. Adding someone sends nothing.
- When a person is skipped because they are a warm contact, a partner, a customer or a personal contact, the app says why and lets you add that one person anyway. The override is recorded.
- Newsletter issues can be written in HTML as well as Markdown, with an optional plain-text version. A full HTML document without an unsubscribe link is refused and not sent.

### Fixed

- Security: a signed-in member could call 11 internal alert functions directly in the database. Only the service role can now.

### Known issues

- Saving a key on Integrations fails with a server error on a new install. Fixed in v0.1.8.
- No background jobs run, so search indexing, sync and workflow triggers do nothing by themselves. Fixed in v0.1.8.
- Nothing wakes an agent when a task moves to Todo, and scheduled routines do not fire.
- Claude Code cannot connect through the app's `/api/mcp` address. Use the Edge Function address, `<your Supabase URL>/functions/v1/mcp`, with the same token. Fixed in v0.1.8.
- A contact and an account created in the same meeting check-in are not linked to each other after you approve both.

### Upgrade

- **Database:** one new file, ending in `_release_v0_1_7.sql`. Nothing destructive. It only changes who may run the 11 functions; no table or row changes.
- **New settings or keys:** none.
- **Background jobs:** none.

## v0.1.6 (2026-12-28)

### Added

- A setup command, `node scripts/setup.mjs`. It asks for an email address and makes that person the first admin and owner.
- An upgrade command for local and throwaway stacks, `node scripts/upgrade.mjs`. It checks the target first and refuses anything that could be a production install.
- Upgrades carry database changes. From this release each version ships its own migration file on top of a frozen baseline.
- A task shows the meeting it came from and opens it, and a meeting lists the tasks that came from it.

### Changed

- On a new install, do not create the first user by hand. `bootstrap_owner` refuses a user that the setup command did not create. An install that already has a first admin keeps that person.
- The docs say plainly that an install does not wake an agent. The agent checks for work and claims it over MCP.

### Fixed

- Records that agents create belong to the first admin on a new install. Before, those writes failed because the owner did not exist.
- Follow-up cards from a meeting check-in are created. They were skipped because the check-in was not registered to open cards.
- An activity saved over MCP belongs to the person whose token was used, and naming an account or contact on it links the two.

### Known issues

- On an install whose first admin was created by hand (v0.1.4 or v0.1.5), agent writes that need the owner still fail after the upgrade. There is no tested way to move that person to the new owner id. If agents write to your install, install v0.1.6 or later on a fresh project instead.
- A signed-in member can call 11 internal alert functions directly in the database. Fixed in v0.1.7.
- Saving a key on Integrations fails with a server error on a new install, and no background jobs run. Both are fixed in v0.1.8.

### Upgrade

- **Database:** one new file, ending in `_release_v0_1_6.sql`. Nothing destructive. It replaces functions, adds one index, and adds links between existing tasks and the meeting, account or deal they came from. It deletes and rewrites nothing.
- **Order:** apply the file before you deploy the Edge Functions and the app. Both expect it.
- **Seed:** if your install already has a first admin, run `supabase/seed.sql` again. Without it, follow-up cards from a meeting check-in are still skipped. It leaves rows you already have alone.
- **New settings or keys:** none.
- **Background jobs:** none.

## v0.1.5 (2026-12-27)

### Added

- Home shows how many tasks changed status since your last visit, by status.
- Home lists each escalation with its task number, title, state and time.
- The self-host pages explain how to create an API token, connect an MCP client and fill in the app settings for a local stack.

### Changed

- Lists on Home show five rows and link to the full list where there is one. All pinned items are on the History page.
- Approvals: History is an icon that opens the last 10 decisions, and search finds older ones. On a phone the filters are behind a Filter button that shows how many are active. There is a Clear filters button.

### Fixed

- Pinned and recent items show the record's name instead of part of its id. Items saved with an id are repaired.
- Notion meeting sync no longer saves a second copy of a meeting that is already stored under another Notion id. It also skips pages titled VOID.

### Known issues

- Upgrading from v0.1.4 does not carry the database changes. Go straight to v0.1.6 or later, which does.
- The first admin is created by hand and gets a random id, so records that agents create fail to save. Fixed for new installs in v0.1.6.
- Saving a key on Integrations fails with a server error on a new install, and no background jobs run. Both are fixed in v0.1.8.

### Upgrade

- **Database:** the changes are inside the baseline file, so `supabase db push` applies nothing to a v0.1.4 database. Skip this release and upgrade to v0.1.6 or later. Nothing destructive.
- **New settings or keys:** none.
- **Background jobs:** none.

## v0.1.4 (2026-12-26)

The first numbered release.

### Added

- The app: Home, Inbox for approvals, Work for tasks, and Organization for accounts, contacts, deals, campaigns, meetings and settings.
- The MCP server, so an agent can read records, create and claim tasks, and ask a person to approve its work.
- One database baseline for an empty Supabase project, the Edge Functions, and self-host docs.

### Known issues

- The first admin is created by hand and gets a random id, so records that agents create fail to save. Fixed for new installs in v0.1.6.
- The self-host pages do not explain how to create an API token or connect an MCP client. Fixed in v0.1.5.
- Saving a key on Integrations fails with a server error on a new install, and no background jobs run. Both are fixed in v0.1.8.

### Upgrade

- This is the first release, so there is nothing to upgrade from.
