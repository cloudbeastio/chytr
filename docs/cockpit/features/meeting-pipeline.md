---
title: Meeting pipeline
description: Set up Notion meeting sync, and see whether meetings are reaching Cockpit.
keywords: meeting pipeline, Notion, meeting sync, meetings database, ingest, sync drift, extraction, health
section: features
order: 40
status: published
unlisted: false
---

# Meeting pipeline

## What it does

Meeting pipeline shows whether meetings are making it into Cockpit, so a gap in the lane is visible before you look for a missing note.

Open **Meeting Pipeline** (`/meeting-pipeline`). The panel is lane health: what synced, what is still drifting, and where extraction stands. Sync drift means meetings the calendar knows about that are not in the database yet. This page is not the review queue. Proposals wait on [Approvals](/docs/cockpit/features/approvals). The extraction contract is [Meetings and extraction](/docs/cockpit/features/meetings). Graph-wide counts are [KG Health](/docs/cockpit/features/kg-health).

To bring meetings in from Notion, see [Notion meeting sync](#notion-meeting-sync).

The screen only reads one session route. It does not ingest a meeting and it does not approve a card.

## Notion meeting sync

**Not tested with a real Notion workspace.** The sync was tested on a clean local install against a stand-in for Notion's servers. If a step differs for you, please report it.

The sync saves the notes from one Notion database as meetings in Cockpit. A note is saved once its Summary is filled in and nobody has edited it for 8 minutes. It never changes anything in Notion. It calls no paid model.

### What the database needs

| Column | Type | Needed |
|---|---|---|
| `Summary` | Text | Yes. A note with an empty Summary is skipped. |
| The title column | Title | Yes. Every Notion database has one, and any name works. |
| `Date` | Date | No. Without it, or when it has no time, the meeting gets the time the page was created. |
| `Event ID` or `Calendar Match` | Text | No. Links the meeting to its calendar event. |

Column names are case-sensitive. Pages titled VOID are skipped.

You do not need Notion's own AI meeting notes for this. Those record the call and write the transcript and the summary, and Notion includes them only in some paid plans: at the time of writing, Business and Enterprise. See [Notion's help page](https://www.notion.com/help/ai-meeting-notes). The sync saves any page in the database that has its `Summary` filled in, so notes you type yourself or paste from another notetaker work too. The rest of the page is saved with it.

### Set it up

Steps 1 to 3 need a person, because they handle a key. An agent can do the rest and ask you to approve.

1. In Notion, create an internal integration and copy its token.
2. In Notion, open your meetings database, open its menu, choose Connections, and add the integration.
3. In Cockpit, open Integrations, then Notion. Save the token and the link of the database. Use the link of the database itself, opened as a full page, not a link to one note.
4. Check it. An agent calls `meeting_sync_check`. It counts the notes a sync would save and saves none of them.
5. Turn it on. The agent calls `background_job_propose` with the job `notion-sync-poll`. The card in Approvals shows the count. The sync starts when an admin approves it.

To do steps 4 and 5 yourself, open Queues, find `notion-sync-poll` and choose Resume. Cockpit runs the check, shows the count and asks you to confirm.

The sync runs at the start of each hour and saves up to 25 notes per run, newest first, so a large database takes several hours. The job cannot be turned on until a check has passed. A check counts for 7 days, and stops counting when you change the key or the database.

### When something is missing

| Message starts with | Do this |
|---|---|
| `This install has no first admin yet` | Run `node scripts/setup.mjs`. |
| `No Notion key is saved` | Do step 1 and save the token. |
| `Notion refused the key` | Copy the token again. It may have been replaced in Notion. |
| `No meetings database is chosen` | Save the database link. |
| `Notion cannot find the meetings database` | Do step 2, and check the link. |
| `The Notion database has no "Summary" column` | Add a text column named `Summary`. |
| `meeting note(s) were not saved` | Read the first error in the message. The next run tries those notes again. |

The same messages are stored with each run in the `routine_runs` table. A failed scheduled run also shows in `cron_status`.

Saving a meeting does not create follow-up tasks. An agent does that:

1. Set up an agent and turn on [agent wake-ups](/docs/cockpit/features/agents#let-chytr-wake-your-agent). Its API key also needs `graph:write`.
2. On the Agents screen, choose it under **Agent for meeting notes**.
3. On [Queues](/docs/cockpit/features/queues), turn on **Meeting follow-ups** (`meeting-extract-drain`).

Every new note then wakes that agent once, at most 10 notes every 10 minutes and within its daily limit. It reads the note and proposes follow-up tasks as cards. Nothing becomes a task until you approve it.

## MCP tools

| Tool | Scope | Role |
|---|---|---|
| `meeting_sync_check` | `work:read` | Counts the Notion notes a sync would save, or names the setting that is missing |
| `background_job_propose` | `approvals:write` | Asks an admin to turn the sync on |

No MCP tool returns this panel. Agents submit a meeting with `meeting_graph_checkin` (`graph:write`) and read extraction volume with `extraction_metrics` (`approvals:read`). Those calls do not replace the drift counts on this screen.

## HTTP endpoints

| Method | Path | Role |
|---|---|---|
| `GET` | `/cockpit/api/pipeline-health` | `{ "ok": true, "pipeline_health": { ... } }` |

The route is GET only. Drift is reported as meetings not yet in the database. It is not a list you edit here.

## Permissions

The screen uses the signed-in session. Check-in needs `graph:write`. Extraction metrics need `approvals:read`. Both come from one permission-set layer.

Row access is RLS by creator. Admins see all rows. Members see their own.

## Agent example

Call `extraction_metrics` for the review backlog. Open this screen when you need drift.

```json
{
  "tool": "extraction_metrics",
  "arguments": {
    "days": 7
  }
}
```

Expected result: counts by extraction action type for that window. A zero count means no cards of that type in the window. It does not mean the calendar sync is healthy. Drift stays on `GET /cockpit/api/pipeline-health`.

```json
{
  "ok": true,
  "days": 7,
  "by_action": []
}
```
