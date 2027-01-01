---
title: Routines
description: Scheduled and instant jobs bound to a runtime, separate from workflow templates.
keywords: routines, jobs, cron, runtimes, schedules, routine_upsert, ops jobs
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

## Instant routines from an agent

An instant routine wakes an agent when a task on its desk moves to `todo`. You rarely need to make one: adding an agent on the Agents screen creates its routine, with a name that starts with `desk-pickup-`.

An agent can create or change one with `routine_upsert`. It needs an admin's token with `routines:write`.

- **To create:** `name` (lowercase letters, digits, `-` and `_`) and `command`. Without a command the call is refused.
- **Optional:** `project_id` (the desk), `primary_runtime_id` (the agent), `prompt`, `enabled` and limits.
- **It starts disabled** unless you pass `enabled: true`.
- **To change:** call it again with the same `name`. Only the fields you pass change.
- **No schedule:** a call with `schedule_cron` is refused with `not_instant`. Use `task_scheduled_create` for that.

The tool lets you enable a routine that has no agent. Nothing is woken until you set `primary_runtime_id`.

```json
{
  "tool": "routine_upsert",
  "arguments": {
    "name": "desk-pickup-research",
    "command": "/desk-pickup",
    "project_id": "<project id>",
    "primary_runtime_id": "<agent id>",
    "enabled": true
  }
}
```

## MCP tools

After a routine inserts a `todo`, the agent uses the task and work tools:

| Tool | Scope | Role |
|---|---|---|
| `task_claim` | `tasks:write` | Claim the `todo` the routine minted |
| `task_pickup` | `tasks:write`, `comments:read` | Claim plus the handoff comments |
| `routine_upsert` | `routines:write` | Create or change an instant routine. Admin tokens only |
| `task_scheduled_create` | `routines:write` | A different object: a cron on a task. Token only |
| `task_scheduled_enable` | `routines:write` | Enable that scheduled task. Token only |

## HTTP endpoints

| Method | Path | Role |
|---|---|---|
| `GET`, `POST` | `/cockpit/api/ops/jobs` | List or upsert. The screen calls this path |
| `GET`, `POST` | `/cockpit/api/ops/routines` | Same handlers as `/ops/jobs` |

`GET` returns both job planes and whether the master tick is on. Writes are admin-gated in the database. A non-admin session gets an admin-only error. The screen also reads `GET /cockpit/api/runtimes?all=1` when you bind a runtime.

## Permissions

Changing a routine requires an admin session. A personal access token cannot call this screen's routes. Task pickup still uses `tasks:write` from one permission-set layer. `routines:write` is token-only. It covers scheduled tasks and, for an admin's token, instant routines through `routine_upsert`. The older `schedules:write` scope no longer gates any scheduled-task tool.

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
