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

## v0.1.10

### Added

- Briefs before meetings, set up by the guide. The **Calendar brief** starter on Workflows gives an agent you choose one task for each meeting that comes near, and the brief shows on the meeting in Calendar. You choose the desk, the agent and which meetings count. It ships off, and a person turns it on: each task can wake your agent on your own Claude or Cursor plan. The steps to create, test, switch on and pause it are part 11 of the setup guide, and `setup_status` shows what is missing.
- **Check my meetings** on a calendar workflow, and the MCP tool `calendar_brief_preview`. They list your next meetings and say which would get a brief and why the others would not. Nothing is created.
- The MCP tool `workflow_start_propose`. An agent asks to turn on a calendar workflow; only a signed-in admin can approve the card.
- The text of a brief on the Calendar. Open the meeting to read it.
- Agent logs link a session to its work item from the agent's own tool calls, so a session is linked without a correlation file.
- Hooks that send Claude Code and Cursor sessions to your Logs page. The repository now holds `scripts/agent-hooks/agent-log.sh`, with a Claude Code project `settings.json` and `.cursor/hooks.json` to run it. It runs in every session you start in this repository. Until you set `COCKPIT_URL` and `COCKPIT_INGEST_PAT`, it makes no call and prints nothing.

### Changed

- An agent can no longer turn on a workflow that starts from calendar events or meeting notes, or change one that is live. It can still save a draft and pause one.
- The Calendar brief starter no longer fills in the Trigger section. That trigger never created a task.
- A newsletter unsubscribe or spam complaint now also keeps that person off cold outreach campaigns, any campaign without a Resend segment, also with **Add anyway**. When the opt-out comes in, their cold campaign memberships that have no reply yet are disqualified. A bounce alone does not do this. It works one way: leaving a cold campaign never changes the newsletter.

### Fixed

- A person can close a task on a self-hosted install. **Close task**, **Override and close** and the close card all failed, with `pr_gate_blocked` or "is not a registered actor".
- With `human_approval_to_close` on, an agent's last check-in, or the last QA pass, opens the close card. It used to be refused.
- **Override and close** closes the task or changes nothing. It used to skip QA and review and then fail, which left a task that nobody could check. It now looks at the linked pull requests first.
- The app and the MCP tools no longer use our internal name for the person who runs the install. The assignee list says **Me**, a start card says it puts the task on your board, and cards, comments and tool messages say "you" or "a person". Internal notes are gone from most tool descriptions; a few still mention a date from our own development.
- The setup guide says which argument `task_get` and `task_request_promote` take.
- A workflow from the Calendar brief starter works on a new install. It used to look at an event only when the event was first saved, so a meeting further away than the chosen days never got a task, and the task told the agent to run a command it does not have.
- Events you declined no longer get a brief task.
- When a meeting is cancelled or deleted in Google, chytr knows. It used to keep the event as it was. The brief gets the status `cancelled` and a task nobody started is cancelled.
- When a meeting moves, its open brief task gets the new time and title.
- Setting a live workflow back to **draft** stops it. The screen used to say draft while the workflow went on.
- Selecting an event on the Calendar opens it. It used to say "Event not found" for every event.
- **New workflow** on a desk opens the form for that desk.
- A meeting that has a brief shows once on the Calendar. It used to show a second time as a gap.
- The Upcoming view, and the due dates and date heading on Home, use the time zone set on the Agents screen. They used US Pacific time on every install.
- A plain date an agent gives as a due date means the end of that day in your time zone. It used to mean the end of the day in US Pacific time.

### Known issues

- Briefs were tested on a clean local install against a stand-in for Google's servers, not with a real Google calendar.
- Notion meeting sync was tested on a clean local install against a stand-in for Notion's servers. It has not been run against a real Notion workspace.
- A new, moved or cancelled meeting is noticed at the next calendar sync, at the full hour.
- When a meeting moves after its brief was written, the time changes and the text stays.
- A scheduled routine made with **New routine** on the Routines screen does not run. Each time it is due it fails, and a card says it missed its run. A schedule that an agent asks for and you approve does run.
- The edit form of a task can show the due date a day late, and saving it keeps that day. This happens for a date saved as the end of a day in a time zone west of UTC. Check the date before you save.

### Upgrade

- **Database:** one new file, ending in `_release_v0_1_10.sql`. Nothing destructive. It adds functions and one card type, for turning on a workflow, replaces functions, among them the one that decides which events count, adds one table that links agent sessions to work items and fills it from the logs you have, and rewrites the title and text of a workflow task only where the old Calendar brief starter's text is unchanged. It also changes the wording of messages in functions and of descriptions in the metric, scope and approval lists.
- **Cold campaigns:** the upgrade disqualifies members of cold campaigns who have not replied yet and whose contact already has a newsletter unsubscribe or complaint. Members who replied are left alone.
- **Closing tasks:** the upgrade adds one workflow, **Pull request check gate**, switched off. Leave it off: switched on, agents' tasks cannot close. If you already have a workflow with the slug `pr-check-gate`, it stays as you set it. A task that was held up can be closed now.
- **Calendar brief workflows:** one that is live stays live and now works. Within 15 minutes of the upgrade every meeting of the next days that counts gets a task, and each can wake your agent. Pause it first if you do not want that.
- **Due dates:** an open task due at the end of a day keeps its calendar day when you upgrade, and when you change the time zone. A due date with another time of day is not changed.
- **New settings or keys:** none that you must set. The API key of an agent that writes briefs needs `graph:write` and `rag:read`. To send agent sessions to Logs, set `COCKPIT_URL` (the address of your app) and `COCKPIT_INGEST_PAT` (an API key with only `agent_logs:write`) in the environment your agent runs in. Leave them out to send nothing.
- **If you have your own Claude Code project `settings.json` or `.cursor/hooks.json` in the checkout:** the release adds both files. `git checkout` stops if yours is not committed. Move yours away, check out, then put your settings back in.
- **Background jobs:** 1 is new, `calendar-brief-tick`. It starts on, calls no model, and does nothing without a live calendar workflow.

## v0.1.9 (2026-12-31)

### Added

- chytr can wake your agents. With **Agent wake-ups** on, it calls an agent when a task moves to Todo, when a schedule is due and when a blocked task needs an answer. It works with Claude Code routines, Cursor Cloud and Cursor Automations. It ships off; the steps are on the Connecting agents page.
- Limits for wakes. A master switch, a switch per agent and a daily wake limit, 20 per agent on a new install. Over the limit, work waits and one card tells you.
- Schedules run on your clock. Set a time zone, and hours if you want them, on the Agents screen. There is no hour limit by default.
- One card when a scheduled routine misses its run, with the reason. It closes after the next good run.
- A chief of staff agent for blocked tasks. Choose it on the Escalations screen. It answers what it can and asks you the rest.
- Meeting follow-ups. An agent you choose reads each new meeting note and proposes follow-up tasks as cards.
- Guided setup. Your own agent can set up a new install with you. The MCP tool `setup_status` shows, part by part, what is missing, who does the next step and the link to the screen. The setup guide in the self-host docs says what the agent does and what you do. Keys never go through the agent.
- An agent can ask you to start a schedule with `task_schedule_propose`. You approve the card. `task_scheduled_enable` now refuses an agent.
- Two more MCP tools for setup. `agent_setup_status` shows what is still missing. `agent_setup_propose` asks you to add an agent; only a signed-in admin can approve it, not an agent connected over OAuth.
- The message a woken agent receives holds every step it needs, so it needs no instructions from anywhere else.
- Scheduled X posts. An agent drafts a post or a thread, you approve it, and it goes out at its set time. Nothing is posted without an approval from a signed-in person. The job starts off.
- A daily limit for X posts, 10 on a new install, under Integrations. Over the limit, posts wait and one card tells you.
- Nine MCP tools that search X and read your timeline, mentions and bookmarks. They are on a second MCP server, `mcp-x`, and cannot post.
- An X setup page in the self-host docs, with the steps, what X charges and what each error means.
- A Google setup page in the self-host docs, with every step for connecting Gmail and Calendar, including which type of Google app to create.
- Integrations shows, for each Google account, when Gmail and Calendar last synced, how many items are waiting, the last error, and a **Sign in again** button when Google ended the sign-in.
- Integrations shows the exact redirect address to register with Google, X or GitHub.
- Newsletters. An agent can draft an issue and ask you to approve it for a set time; a job sends it through your own Resend account. Only a signed-in admin can approve, and an issue nobody approved cannot be sent. The first one goes to your own address only. A half-finished setup is refused and names what is missing. The steps are on the new Newsletter setup page.
- MCP tools for content: `content_item_draft`, `content_item_update`, `content_item_request_approval`, `content_item_cancel`, `content_items_list` and `newsletter_setup_status`. X posts use the same tools and the same approval.
- A sending list on the campaign page. New members of a campaign with a Resend segment are copied to that segment, however they were added. The page shows who is on the list, waiting, skipped or failed, with the reason, and can compare itself with Resend.
- Newsletter opt-outs on the contact. An unsubscribe, a bounce or a spam complaint is recorded on the campaign member and shown on the contact page, for people added by hand too. That person cannot be added to a newsletter list again.
- An **Upcoming** view on the Work screen, next to All, Mine, Blocked and Needs me. It lists open tasks by due day for today and the next 14 days, with overdue tasks and tasks without a due date in folded groups. Backlog tasks and hidden tasks are included.
- A **Your open tasks** section on Home, under Decisions: how many of your tasks are in each stage, and the first five by due date.

### Changed

- The newsletter footer says "you're on the newsletter list" instead of "you subscribed", so it is true for people you added by hand.
- A website sign-up from an address that bounced or complained is no longer added to the list.
- A Cursor Cloud agent starts in the repository you set for it, or in your default one. Without either, the wake is refused with a clear message.
- The answer to a blocked task wakes its agent once.
- A newly connected Google account imports the last 30 days of email, and calendar events from 30 days ago to a year ahead. It used to ask for the whole mailbox, two years of past events and every future repeat of a recurring event.
- Connecting Google asks for Gmail and Calendar only. It used to ask for Google Drive too, and nothing used it.
- On a new install, waiting emails and events are saved every minute instead of every 5 minutes.

### Fixed

- Links to a section of a docs page inside the app now jump to that section.
- The card that turns on a background job and the card that adds an agent say what approving does. They used to say that nothing happens.
- A website sign-up reaches the Resend segment even when Resend did not answer at that moment. It used to stay off the list, also when the person signed up again.
- An unsubscribe that Resend reports after a bounce no longer replaces the bounce.
- Checking in a task as blocked no longer fails when no chief of staff agent is set. The task stays blocked and a card shows you the question. Earlier releases came with an agent id that did not exist, so every blocked check-in returned an error.
- An escalation is no longer marked as sent when the call to the agent failed. It is tried three times, then a card tells you.
- Connecting Google works on a local stack without setting a redirect address by hand, and when you open the app at `127.0.0.1` instead of `localhost`.
- Connecting right after you save or replace a key uses the new key. It used to report a missing key for up to a minute.
- Calendar sync recovers when Google expires its sync token. It used to retry the expired token forever.
- A failed Google sync is recorded and shown. It used to be written only to the function log.
- A waiting subtask no longer starts by itself when nobody approved it. When the earlier task finishes, the subtask moves to Todo only if a person approved the subtask, its parent, or a task above the parent. Otherwise it stays in the backlog and a start card arrives in the Inbox. Workflow steps and escalations still start by themselves.
- An agent can no longer mark a task as approved by writing to its metadata. `task_update` refuses the keys Cockpit uses for this with `reserved_metadata_key`.
- Only a signed-in person can approve a task start card. An agent that tries, with an access token or through an app connected over OAuth, is refused. The card stays pending and the task stays in the backlog. An agent can still reject or defer a card.
- Only a signed-in admin can approve the card that turns on a background job, agent wake-ups included. In v0.1.8 an agent that an admin had connected over OAuth counted as that admin and could approve its own card. It is now refused and the job stays off. An agent can still reject the card.
- The same rule covers the on/off switch on the Queues screen and the Agent wake-ups form on the Agents screen. An agent connected over OAuth by an admin can no longer use either one by calling the database directly.
- The `anon` and `authenticated` database roles hold only the table permissions they need. In v0.1.4 to v0.1.8 they also held Supabase's default permissions on 97 tables, 34 views and 4 sequences where Cockpit had removed them, `integration_secrets` among them. Row-level security still hid the rows, and key values are in Supabase Vault, but row-level security does not stop `TRUNCATE`.
- The view `deliverables_health_v` can no longer be read without signing in. It returned file counts, total size and the names of the largest file families, not the files.
- The MCP tool `contact_intake` works for an agent that uses an API key. It used to answer `not authenticated`. It reuses a contact with the same email address, and it can attach the contact to a campaign member that has none.

### Known issues

- The newsletter, sign-ups and the sending list were tested against a stand-in for Resend on a clean local install, not against live Resend. Nothing was sent for real from a new install.
- A newsletter item that is interrupted while it is being sent stays `publishing` and is not tried again.
- When you change a contact's email address, the old address stays on the Resend segment.
- An agent can add a subtask under a parent you already approved, and that subtask starts without a card.
- An agent that runs in the cloud can only work on an install it can reach over the internet. An install on `127.0.0.1` needs an agent on the same computer.
- One unbroken run by a cloud agent against an install it can reach over the internet has not been tested.
- An agent whose key has `routines:write` can change the time of a schedule you already started, without a new card. The daily wake limit still applies.
- `setup_status` does not see provider keys you set as function secrets, only the ones saved on Integrations.
- The API trigger of Claude Code routines is a beta feature. If it changes, wakes fail and the card shows Claude's answer.
- A task moved to Todo while agent wake-ups are off is not woken when you turn them on. Move it to Backlog and back to Todo.
- Notion meeting sync starts off. It saves meetings; turning them into follow-up tasks needs an agent.
- Gmail and Calendar sync has not been run with a real Google account. It was tested on a clean local install against a stand-in for Google's servers.
- Posting to X was tested against a stand-in for X's servers on a clean local install. It has not been tested against live X on a new install, and no real post was made.
- Synced emails and calendar events are saved but not in search. They get their quality label just after they are saved, and indexing does not look again.
- Meetings become searchable only after they have a quality label. The job that writes the label starts off because it calls a paid model. Notes are indexed without it.
- A contact and an account created in the same meeting check-in are not linked to each other after you approve both.
- The hosted Supabase path (`supabase link`, `supabase db push`, `supabase functions deploy`) has not been tested. Only a local stack has.
- The Upcoming view and the due dates under Your open tasks use US Pacific time, not the time zone you set on the Agents screen. Fixed in v0.1.10.

### Upgrade

- **Your `supabase/config.toml`:** this release changes the file, and you edited it when you installed, so `git checkout v0.1.9` stops. Follow "If the checkout stops on your own changes" on the Upgrading page first.
- **Database:** one new file, ending in `_release_v0_1_9.sql`. Nothing destructive. It adds one table for wakes, two for the newsletter list, columns to the agent, routine, contact and content tables, replaces functions, among them the one that decides whether a waiting task may start and the one that checks who approves a card, adds one that tells a signed-in person from an agent, adds a function that reports the Google sync state, adds the functions behind `setup_status`, adds one card type, for starting a schedule, adds the functions that limit and hand out X posts, updates three rows in the list of background jobs, and removes table permissions from `anon` and `authenticated`.
- **Your own code:** if you added code that reads or writes these tables with the anonymous key or a signed-in session, it can now get `permission denied`. Use the app, the MCP server or the service role on a server. If you granted `anon` or `authenticated` extra permissions on a Cockpit table yourself, grant them again after the upgrade.
- **Subtasks that are waiting:** a subtask under a parent nobody approved needs a start card when the earlier task finishes. Nothing already in Todo moves.
- **Schedules:** if an agent of yours starts schedules with `task_scheduled_enable`, that stops working after this upgrade. It asks with `task_schedule_propose` and you approve. Schedules that are already on stay on.
- **Start cards:** if an agent of yours approves start cards today, that stops working after this upgrade. Approve them in Cockpit.
- **Newsletter campaigns:** the upgrade copies nobody to Resend. People who are members already show as "Not on the sending list". Add them on the campaign page. An opt-out already recorded on a member is copied to the contact.
- **Content you scheduled yourself:** a newsletter or X post that was set to `scheduled` in the database without an approval card is not sent after the upgrade. Ask for approval with `content_item_request_approval`.
- **Edge Functions:** five are new, `ops-dispatch`, `ops-heartbeat`, `newsletter-list-sync`, `x-publisher` and `mcp-x`. Deploy them with the others.
- **Chief of staff agent:** if you never chose one, the made-up id from earlier releases is removed. A choice you made is kept.
- **New settings or keys:** no keys. New settings in `app_settings`: `agent_schedule.timezone` (UTC until you change it), `agent_schedule.window` (empty, no hour limit), `agent_wakes.daily_limit` (20) and `meeting_extract.runtime_id` (empty), set on the Agents screen, and `x_posts.daily_limit` (10), set under Integrations, X. Before you turn on agent wake-ups, check the time zone: your existing schedules are read in it.
- **Google accounts:** an account you already connected stays connected and imports nothing again.
- **Background jobs:** 6 are new. The missed routine check starts on; it calls no model and sends no email. 5 start off: agent wake-ups, escalation wake-ups, meeting follow-ups, X posts and the newsletter list, which hands members' addresses to Resend. Each wake uses your own Claude or Cursor plan. X charges you for each post. The ingestion job keeps the schedule it has, every 5 minutes on an install made with v0.1.8.

## v0.1.8 (2026-12-30)

### Added

- Background jobs. Search indexing, ingestion, Google sync, workflow triggers, flows and clean-up now run on their own. Earlier releases shipped the workers but nothing that started them, so a new note was never indexed and a workflow trigger never fired.
- Two MCP tools for those jobs. `background_jobs_list` shows each job and its last run. `background_job_propose` asks for a job to be turned on; only an admin can approve the request.
- Notion meeting sync can be set up from the app. Save your Notion key and the link of your meetings database under Integrations, check how many notes would be saved, then turn the sync on. The steps are on the Meeting pipeline page.
- An MCP tool, `meeting_sync_check`, that counts the notes a sync would save and saves none.
- `node scripts/setup.mjs --jobs-only`, which creates the jobs without running the rest of setup.

### Changed

- An agent task that nobody claims is marked stuck after 7 days instead of 4 hours, because the background jobs do not wake agents. An agent picks up a task only when it checks for work.
- When the list of keys an install can store is empty, Integrations says so and tells you to apply the latest migrations.
- The repair button on Queues is now labelled "Repair scheduled jobs". It used to say "Repair heartbeat cron".

### Fixed

- A meeting sync that cannot save a note reports a failed run. It used to report success, for example on an install with no first admin.
- Meeting sync names what is missing: the key, the database, a column or the first admin.
- Meeting sync reads the meeting title from the title column of your Notion database, whatever that column is called. It used to read only a column named "Meeting name".
- Follow-up tasks from meetings start at the day the install got its first admin. The date used to be fixed at 2026-01-01, so older notes would have been queued.
- Saving a key on Integrations works on a new install. Every earlier release shipped an empty list of keys, so saving failed with a server error and stored nothing.
- Saving a malformed PEM private key on Integrations, one without its BEGIN line, tells you to paste the full key, including the BEGIN and END lines. It used to fail with a server error that said only `invalid_pem`.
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
