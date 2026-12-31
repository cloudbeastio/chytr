---
title: Tasks
description: The board for work, from backlog to done, including the close gate.
keywords: tasks, backlog, todo, close gate, dependencies, dependent tasks, waiting on, duplicate check, task_create, work_item_checkin
section: features
order: 5
status: published
unlisted: false
---

# Tasks

## What it does

Tasks are the unit of work on a board, so a person and an agent share one status line and one close rule.

Open **Work** in the rail, or **Tasks** on the old sidebar (`/tasks`). Statuses are `backlog`, `todo`, `doing`, `qa` (shown as QA), `review`, `stuck`, `done`, and `cancelled`. A submitted task with a QA runtime set goes to QA first, then to `review`, then to the operator's close card. A task belongs to a desk (a project) and can be assigned to a person or a runtime. A task in `todo` is ready for its runtime to claim. On a self-hosted install, waking agents starts off, so the agent checks for work and claims it over MCP with `task_claim`. To have it woken, see [Connecting agents](/docs/cockpit/features/agents#let-chytr-wake-your-agent). The board only calls the session API: it lists and patches, and the stage changes go through the same transitions the MCP tools use.

`human_approval_to_close` is the close gate. On means a person must accept a close card. Off, the default, means the assignee can finish it. Set the flag when you create the task. Words in the description do not change it.

A close-gated task closes when a person approves its close card. Approving merges the linked pull requests, then closes the task. A task that is not close-gated merges a ready pull request when the assignee closes it. See [GitHub](/docs/cockpit/features/github) for the merge rules.

Hidden tasks stay off the default list until `hidden_until`. Pass `include_hidden` to see them.

## Due dates and links

**Due dates.** Give a task a due date when you create it, or change it later with `task_set_due` or `task_update`. `YYYY-MM-DD` means the end of that day in Pacific time. A full ISO-8601 timestamp is used as given. Passing `null` clears it.

**Links.** A task can point at the records it is about: an account, a deal, a campaign, and contacts. Pass `account_id`, `deal_id`, `campaign_id`, and `contact_ids` on `task_create` or `task_update`. `related_entities` is the same thing as a list of `{ entity_type, entity_id }`. Cockpit checks each record exists before it links it. On `task_update`, a `contact_ids` list replaces the current set and an empty list clears it. Links show on the task in Cockpit and filter `task_list`.

A linked pull request is a link too. See [GitHub](/docs/cockpit/features/github).

What you can see on the board follows [What a member can see](/docs/cockpit/features/users#what-a-member-can-see).

## Dependencies

A dependency makes one task wait for another. The task that waits is the successor. The task it waits for is the predecessor. A task can wait for several others, and it starts only when the last of them is finished.

Each link has two conditions. Both are on unless you turn them off:

| Condition | What it asks for |
|---|---|
| `require_predecessor_done` | The earlier task is `done`. A cancelled task is not done, so the tasks behind it keep waiting. |
| `require_predecessor_merged` | The pull requests linked to the earlier task are merged. A task with no pull request passes. |

`require_predecessor_merged` is checked only when `require_predecessor_done` is on. If `require_predecessor_done` is off, the link does not hold the task back.

When the earlier task closes, Cockpit checks the tasks that wait for it. A task with nothing left to wait for moves from `backlog` to `todo` if a person already approved its start. If nobody has, it stays in `backlog` and a start card arrives in the Inbox. For a subtask, approval of its parent, or of any task above the parent, counts too. An agent can add a subtask under a parent that is already approved, and that subtask starts without a card. Workflow steps and escalations need no approval.

Cockpit makes this check once, when the earlier task becomes `done`. If a merge is recorded after that, the next task stays in `backlog` until a person moves it.

A link that would close a loop is refused with `cycle rejected`, and nothing changes.

On the board, an approved task that is still waiting is marked **Approved — waiting on** followed by the ids of the earlier tasks it waits for. The **Blocked** view lists the tasks that are waiting. Start and close cards have a **Kicks off** list that says what your decision starts and what still waits. No screen adds or changes a link. Ask an agent. `task_dependency_set` adds or changes a link, `task_dependency_remove` deletes one, and `task_dependency_list` shows what a task waits for and what waits for it. Removing a link does not start the task that was waiting.

## Duplicate check

Before `task_create` adds a task, Cockpit compares its title with the titles and descriptions of your other tasks on the same desk. It compares wording, not meaning, and uses no AI model or key, so the same work described in different words is not caught. It looks at tasks in `backlog`, `todo`, `doing`, `review`, and `stuck`, and at tasks finished in the last 30 days. It leaves out tasks in `qa` and cancelled tasks. `task_request_promote` runs the same check, and the approval card lists what it found under **Likely duplicates**.

| Match | Score | What happens |
|---|---|---|
| Near | 0.50 or higher, but below 0.85 | The call goes through. The reply has a warning and the list of matching tasks. |
| Strong | 0.85 or higher | The call is refused with `duplicate_task` and nothing is created. To go ahead, set `allow_duplicate` to true and give a `duplicate_reason` of at least 8 characters. |

## MCP tools

| Tool | Scope | Role |
|---|---|---|
| `task_create` | `tasks:write` | Create a backlog task |
| `task_list` | `tasks:read` | List. Hidden rows stay out unless `include_hidden` is true |
| `task_hide` | `tasks:write` | Set or clear `hidden_until` |
| `task_claim` | `tasks:write` | Claim `todo` tasks for a runtime |
| `task_claim_work_item` | `tasks:write` | Claim the one task a work item points at |
| `task_pickup` | `tasks:write`, `comments:read` | Claim plus comments. Acks unread handoffs |
| `work_item_checkin` | `work:write` | How an agent finishes a work item. Sends an outcome and evidence; Cockpit sets the task status, and creates the next work item. On a self-hosted install the next runtime is not woken; it claims the work over MCP. See [Work items](/docs/cockpit/features/work-items) |
| `task_start` | `tasks:write` | `todo` to `doing`. People and Cockpit; agents use `work_item_checkin` |
| `task_complete` | `tasks:write` | Finish a `todo` or `doing` task that is not close-gated. People and Cockpit; agents use `work_item_checkin` |
| `task_request_close` | `tasks:write` | Close. A human gate opens a card. People and Cockpit; agents use `work_item_checkin` |
| `task_request_promote` | `tasks:write` | Ask a person to move backlog work up |
| `task_stuck` | `tasks:write` | Mark stuck (people only; an agent checks in `blocked`) |
| `task_escalate` | `tasks:write` | Cockpit creates the escalation when an agent checks in `blocked`; agents do not call this |
| `task_escalation_resolve` | `tasks:write` | Cockpit closes the escalation when the CoS checks in `unblocked`, `needs_joe` or `cancel`; agents do not call this |
| `task_resume` | `tasks:write` | `stuck` to `todo`. Refuses unmet dependencies |
| `task_demote` | `tasks:write` | `todo` back to `backlog` |
| `task_reopen` | `tasks:write` | Reopen a `done` task |
| `task_cancel` | `tasks:write` | Cancel from an active status. Reason required |
| `task_reassign` | `tasks:reassign` | Reassign. Handoff comment required |
| `task_set_due` | `tasks:write` | Set or clear a task's due date |
| `task_dependency_set` | `tasks:write` | Make one task wait for another, or change the conditions on a link |
| `task_dependency_remove` | `tasks:write` | Delete a link. Does not start the waiting task |
| `task_dependency_list` | `tasks:read` | List what a task waits for and what waits for it |
| `task_update` | `tasks:write` | Change title, description, priority, due date, hidden date, desk, metadata, parent, and linked records. Not status, close gate, or assignee |

## HTTP endpoints

| Method | Path | Role |
|---|---|---|
| `GET`, `POST` | `/cockpit/api/tasks` | List or create |
| `GET`, `PATCH` | `/cockpit/api/tasks/:id` | Read or update routing fields |
| `POST` | `/cockpit/api/tasks/:id/start` | `todo` to `doing` |
| `POST` | `/cockpit/api/tasks/:id/complete` | Complete when not close-gated |
| `POST` | `/cockpit/api/tasks/:id/request-close` | Open the close path |
| `POST` | `/cockpit/api/tasks/:id/promote` | Ask to move a backlog task up |
| `POST` | `/cockpit/api/tasks/:id/stuck` | Mark stuck |
| `POST` | `/cockpit/api/tasks/:id/resume` | `stuck` to `todo` |
| `POST` | `/cockpit/api/tasks/:id/demote` | `todo` to `backlog` |
| `POST` | `/cockpit/api/tasks/:id/reopen` | Reopen from `done` |
| `POST` | `/cockpit/api/tasks/:id/cancel` | Cancel |
| `POST` | `/cockpit/api/tasks/:id/archive` | Archive |
| `POST` | `/cockpit/api/tasks/:id/approve-review` | Accept a task in `review` |

The board also reads `/cockpit/api/runtimes`, `/cockpit/api/accounts`, and `/cockpit/api/projects` to fill the filters.

## Permissions

Token scopes come from one permission-set layer. Listing needs `tasks:read`. Stage changes need `tasks:write`. Reassign needs `tasks:reassign`. The screen uses the signed-in session.

Row access is RLS by creator. Admins see all rows. Members see their own.

## Agent example

Call `task_list` for the desk you are working, then finish only a task you were assigned, with `work_item_checkin`.

```json
{
  "tool": "task_list",
  "arguments": {
    "project_id": "desk-1",
    "status": "doing",
    "limit": 20
  }
}
```

Expected result: doing tasks on that desk that this token's owner is allowed to see. Hidden tasks are absent. Checking one of them in `submitted` with `work_item_checkin` returns `ok` true and Cockpit moves it to `done` when `human_approval_to_close` is false and the pull request is ready. When the flag is true, the task stays open and a close card is pending.

```json
{
  "ok": true,
  "tasks": [
    {
      "title": "Send the revised scope",
      "status": "doing",
      "human_approval_to_close": false
    }
  ]
}
```
