---
title: Queues
description: Queue depth, in-progress work, and the controls that repair or run a tick.
keywords: queues, heartbeat, ticks, jobs, runtimes, dispatch
section: features
order: 42
status: published
unlisted: false
---

# Queues

## What it does

Queues show whether work is waiting, running, or stuck, so you can repair the clock without reading a database.

> **Self-hosted installs:** background jobs (search indexing, sync, workflow triggers) run from v0.1.8. See [below](#background-jobs-on-a-self-hosted-install). Waking agents and running routines starts off; see [Connecting agents](/docs/cockpit/features/agents#let-chytr-wake-your-agent). Until then **Run tick now** answers that wake-ups are off.

Open **Organization → Administration → Queues** (`/queue`). The panel is the tick snapshot: queue depth, in-progress leases, and recent ticks. From here you can repair the heartbeat cron (`bootstrap`) or dispatch a tick now (`run_now`). You can also enable or disable a job on the cron plane. Binding a routine to a runtime is saved through the jobs route.

The screen only calls the session API. Agents do not administer the tick. They clock in when a task arrives. See [Work items](/docs/cockpit/features/work-items) and [Routines](/docs/cockpit/features/routines).

## Background jobs on a self-hosted install

The **System queues** table lists every background job with its schedule, its last run and whether it is on. 18 jobs start on. 13 start off, because they cost money, send email, post to X or need a choice from you first.

The jobs that start off:

| Job | What it does | What it needs |
|---|---|---|
| `notion-sync-poll` | Saves new meeting notes from Notion | A Notion key, a meetings database and a passed check. See [Notion meeting sync](/docs/cockpit/features/meeting-pipeline#notion-meeting-sync) |
| `process-enrichment-jobs` | Links and enriches contacts and accounts | An xAI key, and an Exa key for web research |
| `routine-cb-activity-classifier` | Labels new activities by how useful they are | An Anthropic key |
| `routine-cb-activity-process` | Pulls people, companies and next steps out of labelled activities | An Anthropic key |
| `routine-decision-worker` | Runs the decision flows you switched on | A key for the model those flows use |
| `routine-icp-scoring-worker` | Scores accounts against your ideal customer profiles | An xAI key and an active profile |
| `goose-runner-tick` | Runs queued Goose threads | The Goose runner address and secret, and a model key |
| `resend-publisher-tick` | Sends newsletter issues that a person approved and that are due | A Resend key, a From address, a test recipient, a postal address and a campaign with a Resend segment. See the Newsletter setup page of the self-host docs |
| `newsletter-list-sync-tick` | Copies new members of a newsletter campaign to its Resend segment and takes off the ones you disqualify or remove. Sends no email | A Resend key and a campaign with a Resend segment |
| `x-publisher-tick` | Publishes X posts that a person approved and that are due. Runs every 5 minutes | A connected X account with credits. See the X setup page of the self-host docs |
| `ops-heartbeat-tick` | **Agent wake-ups**, the master switch: wakes agents and runs schedules | An agent with its address and token |
| `escalation-dispatch-debounce` | Wakes the chief of staff agent for blocked tasks. Turns itself on when it can work | Agent wake-ups, one wake that worked, and a chief of staff agent |
| `meeting-extract-drain` | Gives each new meeting note to an agent, which proposes follow-up tasks | Agent wake-ups and an agent chosen for meeting notes |

All of them except the Notion sync can cost money, send email, post to X or hand addresses to Resend.

- **Turn a job on or off:** open the row menu and choose **Resume** or **Pause**. If the change cannot be made, you see an error and the job stays as it was.
- **Repair scheduled jobs** creates any job that is missing. It does not change which jobs are on. If setup has not run, it stops and names the command to run.
- **Let an agent ask:** `background_job_propose` puts a card in Approvals. The job starts when an admin approves the card. An agent cannot approve it.

**Last run** is the database step. A job that calls an Edge Function shows `succeeded` once the call is queued. For the function's own answer, use `cron_status`, which lists failed calls.

## MCP tools

| Tool | Scope | Role |
|---|---|---|
| `background_jobs_list` | `work:read` | The background jobs: on or off, last run, what each needs, whether it costs money |
| `background_job_propose` | `approvals:write` | Ask an admin to turn one job on |
| `cron_status` | `work:read` | Recent runs and failures, including failed calls to functions |

No MCP tool reads the ticks or leases on this screen. The agent-facing lease tools are `work_status` (`work:read`) and `work_heartbeat` (`work:write`). They describe one lease, not the operator snapshot on this screen.

## HTTP endpoints

| Method | Path | Role |
|---|---|---|
| `GET` | `/cockpit/api/queue` | Snapshot the screen renders |
| `POST` | `/cockpit/api/queue/heartbeat` | Body `action` is `bootstrap` (repair scheduled jobs) or `run_now` |
| `GET` | `/cockpit/api/ops/jobs` | Jobs shown beside the queue |
| `POST` | `/cockpit/api/ops/jobs` | Enable or disable a job, or set a binding |

`POST /cockpit/api/queue/bind` exists for setting or clearing a job's primary runtime. This screen writes bindings through `/cockpit/api/ops/jobs`.

## Permissions

The screen uses the signed-in session. Job writes are admin-gated in the database, same as [Routines](/docs/cockpit/features/routines). A token's permission sets do not grant this screen. Lease tools still use `work:read` and `work:write`.

Row access is RLS by creator. Admins see all rows. Members see their own.

## Agent example

Ask for a background job to be turned on:

```json
{
  "tool": "background_job_propose",
  "arguments": {
    "jobname": "routine-cb-activity-classifier",
    "reason": "The Anthropic key is saved and new activities have no label."
  }
}
```

Expected result: one pending approval. Nothing runs yet. A second call returns the same card. `already_on` means the job is running.

```json
{
  "ok": true,
  "pending_approval": true,
  "approval_id": "approval-1",
  "jobname": "routine-cb-activity-classifier",
  "created": true
}
```


To read a lease, call `work_status` for the lease you hold.

```json
{
  "tool": "work_status",
  "arguments": {
    "kind": "task",
    "ref": "desk-1:send-scope"
  }
}
```

Expected result: that lease's status and last heartbeat, or an empty result when nothing is claimed for that kind and ref. Send only one selector. Adding `run_id` in the same call is rejected.

```json
{
  "ok": true,
  "kind": "task",
  "ref": "desk-1:send-scope",
  "status": "claimed"
}
```
