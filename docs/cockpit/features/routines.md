---
title: Routines
description: Scheduled and instant jobs bound to a runtime, separate from workflow templates.
keywords: routines, jobs, cron, runtimes, schedules, ops jobs
section: features
order: 29
status: published
unlisted: false
---

# Routines

## What it does

Routines bind recurring work to a schedule and a runtime without turning it into a workflow template.

> **Self-hosted installs:** routines run when agent wake-ups are on. They start off. See [Schedules on a self-hosted install](#schedules-on-a-self-hosted-install).

Open **Routines** (`/settings/routines`). A routine is a cron or instant job bound to a desk and a runtime. Enable it before it can mint work. A disabled routine does not. `/settings/jobs` redirects here.

This screen is not [Workflows](/docs/cockpit/features/workflows). Templates instantiate tasks when they are applied. Routines are the other scheduler. `task_scheduled_create` attaches a cron to a task. It is not this registry.

The screen only calls the session API. Over MCP, `routine_upsert` creates or changes an instant routine (admin tokens only); scheduled ones are made with `task_scheduled_create` or on this screen. Agents receive the tasks the routine mints.

## Schedules on a self-hosted install

Turn on **Agent wake-ups** first; the steps are in [Connecting agents](/docs/cockpit/features/agents#let-chytr-wake-your-agent). Then every enabled schedule is checked once a minute.

- **Time zone.** A schedule is a cron with five fields, read in the time zone you set on the Agents screen. It is UTC until you choose one. `0 9 * * 1-5` means 9:00 on weekdays on your clock.
- **Clock changes.** When clocks go back, a time that happens twice runs once; an hourly schedule runs in both hours. When clocks go forward, a time that does not exist that day runs later by the hour that was skipped.
- **Hours.** There is no hour limit until you set **Only these hours** on the Agents screen. A run outside those hours is skipped.
- **An agent can make one** with `task_scheduled_create`. It starts off. The agent asks you to start it with `task_schedule_propose` and you approve the card. Each run creates a task in Todo for the agent you named. The project needs a default agent first; the first agent added from a card becomes that for its project.

### When a run is missed

If an enabled schedule does not run, you get one card with its name, the time and the reason: the scheduler had stopped, no agent was set, the project was closed, or the run came more than an hour late. A run that is up to an hour late still starts. The card closes by itself after the next good run, or when you switch the schedule or agent wake-ups off.

## MCP tools

`routine_upsert` writes instant routines. After a routine inserts a `todo`, the agent uses the task and work tools:

| Tool | Scope | Role |
|---|---|---|
| `task_claim` | `tasks:write` | Claim the `todo` the routine minted |
| `task_pickup` | `tasks:write`, `comments:read` | Claim plus the handoff comments |
| `task_scheduled_create` | `routines:write` | A different object: a cron on a task. Token only |
| `task_scheduled_enable` | `routines:write` | Enable that scheduled task. Token only |

## HTTP endpoints

| Method | Path | Role |
|---|---|---|
| `GET`, `POST` | `/cockpit/api/ops/jobs` | List or upsert. The screen calls this path |
| `GET`, `POST` | `/cockpit/api/ops/routines` | Same handlers as `/ops/jobs` |

`GET` returns both job planes and whether the master tick is on. Writes are admin-gated in the database. A non-admin session gets an admin-only error. The screen also reads `GET /cockpit/api/runtimes?all=1` when you bind a runtime.

## Permissions

Changing a routine requires an admin session. A personal access token cannot administer this screen. Task pickup still uses `tasks:write` from one permission-set layer. `routines:write` is token-only and applies to scheduled tasks, not to this registry. The older `schedules:write` scope no longer gates any scheduled-task tool.

Row access is RLS by creator. Admins see all rows. Members see their own.

## Agent example

An agent that was woken follows the message it received. Without wake-ups, call `task_claim` for the runtime the routine is bound to.

```json
{
  "tool": "task_claim",
  "arguments": {
    "assignee_id": "runtime-1",
    "claimed_by": "runtime-1",
    "limit": 5
  }
}
```

Expected result: zero or more `todo` tasks assigned to that runtime, now claimed. An empty list means nothing is waiting. It does not mean the routine failed. Check the routine's enabled flag on this screen if work you expected never arrives.

```json
{
  "ok": true,
  "claimed": 1
}
```
