---
title: Workflows
description: Workflow templates, what a trigger does today, and how to run one.
keywords: workflows, templates, starters, triggers, workflow_apply, workflow_trigger, tasks
section: features
order: 34
status: published
unlisted: false
---

# Workflows

## What it does

Workflows turn a named recipe into tasks on a desk, so a repeated motion starts the same way every time.

A workflow template is a named recipe: a desk, a description, steps, and an optional trigger. Applying it creates a parent task and child tasks on that desk. It does not run arbitrary code inside the template step. The shipped step type creates tasks.

Open **Organization → Automations → Workflows** (`/settings/workflows`). You can list templates, filter by status, and edit one in the drawer. The API is under `/cockpit/api/workflows`.

This screen is not **Decision flows**. Decision flows are a different object, on `/settings/decision-flows`.

## Starters

Choose **+ New workflow**, enter a name, pick a desk and pick a starter. A starter fills in the form, and you can change all of it. **Create draft** saves the template without firing it. **Create + live** switches it on.

| Starter | What it fills in | When it is live |
|---|---|---|
| **Task chain** | One task, no trigger | Nothing starts by itself. Start it with `workflow_apply` |
| **Calendar brief** | One task, and which meetings count | Creates one task for each meeting that comes near. See [Briefs before meetings](#briefs-before-meetings) |
| **Notion extract** | One task, and a filter for Notion meeting notes | Does not create that task by itself. Matching notes are only recorded. For follow-ups from meeting notes, see [Notion meeting sync](/docs/cockpit/features/meeting-pipeline#notion-meeting-sync) |

Before you go live with **Notion extract**:

1. **Untick update.** It cannot be saved as it comes: the form says "Trigger has errors". In the Trigger section, next to On, untick **update** and save again.
2. **Choose an assignee** for the task. It starts as you.
3. **Rewrite the description.** It names a command (`/meeting-ingest-note`) that is not part of an install. Say in your own words what the agent should do. Keep the parts in double braces, such as `{{summary}}`; they are replaced with the details of the event.

## Applying a template

`workflow_apply` (scope `workflows:write`) instantiates a template into tasks. In the product this is how a person or an agent starts the recipe against a project. Pass the template id and the context project (the desk the tasks should land on).

`workflow_template_create` upserts the template and its steps.

## Triggers

A template can carry a declarative trigger: a predicate, a JSON `input_schema`, and a `trigger_mode`.

| Mode | Behavior |
|---|---|
| `shadow_match` | Default. The predicate is evaluated and a `would_start` event is recorded. No tasks are created. `workflow_trigger_enable` applies this mode immediately |
| `live` | The trigger may start the template, but only after a go-live approval. `workflow_trigger_enable` with `mode` `live` mints a pending card of type `workflow_trigger_go_live` and leaves `trigger_mode` unchanged until that card is approved. A second live request while the card is pending returns the same card. `activities` triggers and `engine=pgflow` refuse live and mint nothing |

So a saved declarative trigger does not start work until that template is live and the go-live card is approved. Inspect events with `GET /cockpit/api/workflows/<id>/trigger/events`. Dry-run with `POST …/trigger/dry-run`. Enqueue a manual run with `POST …/trigger`, or with MCP `workflow_trigger`.

`workflow_trigger_describe` returns the input contract for a template. Workspace for the trigger tools comes from the personal access token binding. Do not pass `workspace_id`. The caller needs a token bound to the template's workspace.

Older activity-matching filters (`metadata.filter`) still work for calendar events: a live template with one creates its tasks when a matching event is saved or comes near. The Calendar brief starter uses this. New triggers should use the declarative trigger and input schema. Both can be present during this phase.

`flow_start` and `flow_run_status` are the lower-level pgflow run controls (scope `workflows:write`). Use the template tools unless you are operating a registered flow slug directly.

## Briefs before meetings

The starter **Calendar brief** gives an agent one task for each meeting that comes near. The agent writes a brief, and it shows on the meeting in [Calendar](/docs/cockpit/features/calendar). What a brief is: [Pre-call briefs](/docs/cockpit/features/briefs). On a self-hosted install:

- **Which meetings** decides what counts: how many days ahead, how many guests, which titles to leave out. All-day events, cancelled events and events you declined never count.
- **Check my meetings** shows what the workflow would do with your next meetings. It creates nothing.
- **State** turns it on and off. An agent cannot turn it on; it asks with `workflow_start_propose` and an admin approves the card.
- A background job looks every 15 minutes, so a meeting gets its task when it comes near, not only when it is new. A meeting has one task. When it moves, the task and the brief move with it.

These workflows run from the activity filter, not from the declarative trigger above. The self-host setup guide has every step.

## Scheduled tasks

`task_scheduled_create` and `task_scheduled_enable` (scope `routines:write`, personal access token only) attach a cron schedule to a task, optionally pointing it at a workflow template. Enable it before the schedule fires. Routines under **Agents → Routines** are the other scheduler: a cron or instant job bound to a runtime. They are not workflow templates.

## What is not in the product yet

Schedule-shaped and webhook-shaped triggers beyond the activity predicate, and a full retirement of the older per-flow doors, are not the behavior the app ships. If the drawer does not show a control, it is not a supported way to start work. Named models are [LLMs](/docs/cockpit/features/llms). That registry does not configure these templates. Routines are [Routines](/docs/cockpit/features/routines). Classifiers are [Classifiers](/docs/cockpit/features/classifiers).

## MCP tools

| Tool | Scope | Role |
|---|---|---|
| `workflow_template_create` | `workflows:write` | Create or update a template and its steps. Token only |
| `workflow_apply` | `workflows:write` | Instantiate tasks on a desk. Token only |
| `workflow_trigger_describe` | `workflows:read` | Input contract. Workspace comes from the token binding |
| `workflow_trigger` | `workflows:write` | Enqueue a trigger with validated input. Workspace comes from the token binding |
| `workflow_trigger_objects` | `workflows:read` | Tables a trigger can watch. Workspace comes from the token binding |
| `workflow_trigger_list` | `workflows:read` | Triggers in the token's workspace |
| `workflow_trigger_events` | `workflows:read` | Recent trigger events |
| `workflow_trigger_test` | `workflows:read` | Dry-run against an existing row. Writes nothing |
| `workflow_trigger_save` | `workflows:write` | Create or update a trigger. Saved disabled. Token only |
| `calendar_brief_preview` | `workflows:read` | What a calendar workflow would do with the next meetings, and why not. Creates nothing |
| `workflow_start_propose` | `approvals:write` | Ask an admin to turn on a calendar workflow. Token or OAuth |
| `workflow_trigger_enable` | `workflows:write` | Enable, or set `shadow_match` now. `live` mints `workflow_trigger_go_live` and does not flip the mode. Token only |
| `flow_start` | `workflows:write` | Start a registered flow by slug |
| `flow_run_status` | `workflows:write` | Poll a run and its steps |

## HTTP endpoints

| Method | Path | Role |
|---|---|---|
| `GET`, `POST` | `/cockpit/api/workflows` | List or create templates |
| `GET`, `PATCH` | `/cockpit/api/workflows/:id` | Read or edit |
| `POST` | `/cockpit/api/workflows/:id/trigger` | Enqueue a trigger |
| `GET` | `/cockpit/api/workflows/:id/calendar-preview` | What a calendar workflow would do now. Creates nothing |
| `POST` | `/cockpit/api/workflows/:id/trigger/dry-run` | Validate without starting |
| `GET` | `/cockpit/api/workflows/:id/trigger/events` | Trigger event log |

The screen only calls these routes. Applying a template from an agent uses `workflow_apply`.

## Permissions

Token scopes come from one permission-set layer. Reads need `workflows:read`. Writes need `workflows:write` and are token-only. The screen uses the signed-in session.

Row access is RLS by creator. Admins see all rows. Members see their own.

## Agent example

Call `workflow_trigger_describe` before you enqueue.

```json
{
  "tool": "workflow_trigger_describe",
  "arguments": {
    "template": "calendar-brief"
  }
}
```

Expected result: the input contract for that template. `workflow_trigger` with a body that fails the contract does not start tasks. A template still in `shadow_match` records a `would_start` event and does not create tasks. `workflow_trigger_enable` with `mode` `live` returns a pending `workflow_trigger_go_live` card and leaves the mode unchanged.

```json
{
  "ok": true,
  "template": "calendar-brief",
  "trigger_mode": "shadow_match"
}
```

