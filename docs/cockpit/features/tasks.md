---
title: Tasks
description: The board for work, from backlog to done, with the task drawer, files, checks and the close gate.
keywords: tasks, backlog, todo, close gate, task drawer, activity, files, goose chats, scope, execution summary, bulk cancel, qa, review, dependencies, dependent tasks, waiting on, duplicate check, task_create, work_item_checkin
section: features
order: 5
status: published
unlisted: false
---

# Tasks

## What it does

Tasks are the unit of work on a board, so a person and an agent share one status line and one close rule.

Open **Work** in the rail, or **Tasks** on the old sidebar (`/tasks`). Statuses are `backlog`, `todo`, `doing`, `qa` (shown as QA), `review`, `stuck`, `done`, and `cancelled`. A submitted task with a QA runtime set goes to QA first, then to `review`, then to a person's close card. See [Checks before a task closes](#checks-before-a-task-closes). A task belongs to a desk (a project) and can be assigned to a person or a runtime. A task in `todo` is ready for its runtime to claim. On a self-hosted install, waking agents starts off, so the agent checks for work and claims it over MCP with `task_claim`. To have it woken, see [Connecting agents](/docs/cockpit/features/agents#let-chytr-wake-your-agent). The board only calls the session API: it lists and patches, and the stage changes go through the same transitions the MCP tools use.

`human_approval_to_close` is the close gate. On means a person must accept a close card. Off, the default, means the assignee can finish it. Set the flag when you create the task. Words in the description do not change it.

A close-gated task closes when a person approves its close card. Approving merges the linked pull requests, then closes the task. On a self-hosted install this does not work yet: see the known gap under [Checks before a task closes](#checks-before-a-task-closes). A task that is not close-gated merges a ready pull request when the assignee closes it. See [GitHub](/docs/cockpit/features/github) for the merge rules.

Hidden tasks stay off the default list until `hidden_until`. Pass `include_hidden` to see them.

## Due dates and links

**Due dates.** Give a task a due date when you create it, or change it later with `task_set_due` or `task_update`. `YYYY-MM-DD` means the end of that day in Pacific time. A full ISO-8601 timestamp is used as given. Passing `null` clears it.

**Links.** A task can point at the records it is about: an account, a deal, a campaign, and contacts. Pass `account_id`, `deal_id`, `campaign_id`, and `contact_ids` on `task_create` or `task_update`. `related_entities` is the same thing as a list of `{ entity_type, entity_id }`. Cockpit checks each record exists before it links it. On `task_update`, a `contact_ids` list replaces the current set and an empty list clears it. Links show on the task in Cockpit and filter `task_list`.

A linked pull request is a link too. See [GitHub](/docs/cockpit/features/github).

What you can see on the board follows [What a member can see](/docs/cockpit/features/users#what-a-member-can-see).

## The task drawer

Click a task on the board to open its drawer. The **Details** link at the top right shows the description, desk, stage, QA and review agents, close approval and due date.

| Tab | What it holds |
|---|---|
| **Activity** | What happened on the task, newest first |
| **Chats** | Your own chats about the task with Goose, the built-in assistant |
| **Messages** | [Messages to the agent](/docs/cockpit/features/agents#message-an-agent-about-its-task) about this task |
| **Sessions** | Every run an agent made on the task, with a link when the agent recorded one |
| **Files** | Files that you, or agents using your API keys, added to the task |
| **Actions** | Edit, reassign, move, close and cancel. It shows only what you can do now |

Owners and admins get this drawer. A member gets the older one, which has no tabs. It shows files, comments and an **Updates** list, one below the other.

### Activity

The list holds status moves, title and priority changes, check-ins, runs, comments, cards, linked pull requests, scope changes, files, messages, your Goose chats, and linked email and calendar entries. Days and times are in Pacific time.

- Click a row to read its full text. Links on a row open the session, file, pull request, card or record.
- The filter shows one kind at a time: **Email**, **Calendar**, **Messages**, **Goose chats** or **Work**. **Work** is everything that is not one of the other four.
- **Up next**, above the list, shows the checks still to come.

Each row names who did it, or the kind of entry. Known gap: when an agent changes the title, the priority or the status, the row says "system" and not the agent's name. A new description is not listed at all. To see who edited a task with `task_update`, call `task_get` with `verbose` set to true and read `field_updates` in the task's metadata. Each entry has the time, the old and new values, and the agent's id if the agent gave one.

### The meeting a task came from

When a task came out of a meeting, the last row in **Activity** says **Created from** and the meeting's name. **Open meeting** opens the meeting. The row appears when an agent filed the meeting with `meeting_graph_checkin` and proposed the task in the same call. See [Meetings](/docs/cockpit/features/meetings). Other tasks have no such row.

### Files

**Attach file** uploads a file from your computer. **View** opens a file in a new tab through a private link that works for one hour. Attaching the same file twice does not add a second copy.

An agent adds a file in four steps:

1. Call `file_reserve`. It returns a `file_id` and an `upload_url`.
2. Upload the bytes to `upload_url` with `PUT`. On a local stack this address starts with `http://kong:8000`, which only works inside the stack. Put your API URL there instead.
3. Call `file_commit`.
4. Call `file_link` with `entity_type` set to `task` and the task's uuid as `entity_id`.

Known gap: a member cannot attach a file. The upload is refused with a row-level security message.

### Chats

This tab holds your own Goose chats about the task. Other people do not see them.

**New chat with Goose** opens the Goose bar on this task. What you ask there shows in the tab as **Main chat on this task**, and **Continue** takes you back to the bar. A longer job that Goose runs in the background has its own row with a status, and you can reply to it in the tab.

Goose needs an Anthropic key. Without one your question is saved but Goose does not answer it. See [What Goose needs](/docs/cockpit/features/new-ui#what-goose-needs).

## Change the scope after work starts

Select **Actions**, then **Edit task**, to change the title or description. An agent uses `task_update`. The new description replaces the old one, and **Activity** gives no reason for the change.

To keep the old text and the reason, have the [chief of staff agent](/docs/cockpit/features/escalations) call `task_scope_revise`. It takes a `reason` and a `patch` with any of `title`, `scope` (the new description) and `acceptance_criteria` (a list). It changes the task and saves a numbered revision. The first revision of a task also saves the original text, as revision 1.

- Only the chief of staff agent can call it, and only while it holds a claim on that task or on the task's escalation. Anyone else gets `cos_claim_required`.
- A done or cancelled task is refused with `task_closed`.
- The reason shows in **Activity**. The full revisions, with the acceptance criteria, are in the execution summary.
- Known gap: **Activity** shows the revision under the name of the person who owns the agent's API key.

## Execution summary

`task_execution_summary` answers "where does this task stand?" in one call. Pass `task_id`, a uuid or a short id. The task drawer reads the same summary.

| Field | What it tells you |
|---|---|
| `stage` | The current status |
| `next_actor` | Who has to act now, and why |
| `lease` | The agent holding the task, its last sign of life, and when its claim runs out |
| `blockers` | What holds the task back |
| `expected_steps` | The checks still to come |
| `attempts` | Every run so far, with its outcome |
| `scope_revisions` | Saved scope changes, with reasons |
| `pending_decisions` | Cards waiting for a person |
| `permitted_actions` | What the owner of the API key can do now |

## Cancel or complete several tasks at once

The board has no multi-select. An agent does this over MCP.

`task_bulk_cancel` cancels up to 200 tasks in one call. Give it `task_ids` (uuids or short ids) and a `reason`.

- `dry_run` set to true reports what would happen and changes nothing.
- `canary` set to a number cancels only that many. The rest come back in `remaining_task_ids`, so you can check the result before you go on.
- Every task gets its own result, such as `cancelled`, `already_terminal` (it was already done or cancelled) or `not_found`. One refused task does not stop the others.
- A task in `qa` cannot be cancelled. It comes back as `unsupported_status`. Move it to another status first.

`task_reopen` brings a cancelled task back.

`task_bulk_complete` refuses every call made with an API key and answers `use_work_item_checkin`. Agents finish tasks one at a time with `work_item_checkin`.

## Checks before a task closes

A task passes up to four checks, in this order. The first three apply only if you set them.

1. **QA.** The QA agent tests the work.
2. **Review.** The reviewer reads it.
3. **A person.** With `human_approval_to_close` on, a close card waits in the Inbox.
4. **Pull requests.** Every linked pull request must be merged already, or open, not a draft, free of conflicts, and green on every check. Cockpit then merges it. See [GitHub](/docs/cockpit/features/github#closing-a-task-merges-its-pull-requests).

Set the QA agent and the reviewer under **Edit task**, or pass `verifier` (the QA agent) and `reviewer` to `task_create` or `task_update`.

- QA checks in `pass` or `fail` with `results`, `file_ids` and the `head_sha` it tested. The files must be on the task first, so the QA agent's key needs `files:write`. Without a pull request, it sends `no_pr` set to true in place of `head_sha`.
- A `fail` from QA, or a `reject` from the reviewer, sends the task back to `todo` with the findings.
- A `pass` or an `approve` counts only for the latest submitted commit. Any other commit is refused with `head_mismatch`, and `gate_head` names the commit to test.
- If the last check passes but a pull request is not ready, the task stays in `review` and a notification says why. The same happens when GitHub is not connected.
- If you select **Close task** while QA or review is pending, Cockpit lists what is missing and offers **Override and close**. That skips QA and review. It does not skip the pull request checks: if a linked pull request is not ready, the override is refused and nothing changes.

### Tasks without a pull request

Not every task ends in code. The agent then checks in with `no_pr` set to true and a `summary` of what it delivered. You do not have to mark the task first. The pull request check has nothing to look at, and the other checks work the same: with `human_approval_to_close` on, the last check-in puts a close card in the Inbox, and approving it closes the task. With it off, the task closes by itself when the last check passes.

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
| `task_get` | `tasks:read` | One task with its dependencies and work items. `verbose` adds the change history |
| `task_execution_summary` | `tasks:read` | Where one task stands: stage, next actor, blockers, runs and scope revisions |
| `task_list` | `tasks:read` | List. Hidden rows stay out unless `include_hidden` is true |
| `task_hide` | `tasks:write` | Set or clear `hidden_until` |
| `task_claim` | `tasks:write` | Claim `todo` tasks for a runtime |
| `task_claim_work_item` | `tasks:write` | Claim the one task a work item points at |
| `task_pickup` | `tasks:write`, `comments:read` | Claim plus comments. Acks unread handoffs |
| `work_item_checkin` | `work:write` | How an agent finishes a work item. Sends an outcome and evidence; Cockpit sets the task status, and creates the next work item. The next runtime is woken only if [wake-ups are on](/docs/cockpit/features/agents#let-chytr-wake-your-agent); otherwise it claims the work over MCP. See [Work items](/docs/cockpit/features/work-items) |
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
| `task_bulk_cancel` | `tasks:write` | Cancel up to 200 tasks. Reason required |
| `task_bulk_complete` | `tasks:write` | Refuses API keys; agents use `work_item_checkin` |
| `task_scope_revise` | `tasks:write` | Change the scope and keep the old text. Chief of staff agent only |
| `task_reassign` | `tasks:reassign` | Reassign. Handoff comment required |
| `task_set_due` | `tasks:write` | Set or clear a task's due date |
| `task_dependency_set` | `tasks:write` | Make one task wait for another, or change the conditions on a link |
| `task_dependency_remove` | `tasks:write` | Delete a link. Does not start the waiting task |
| `task_dependency_list` | `tasks:read` | List what a task waits for and what waits for it |
| `task_update` | `tasks:write` | Change title, description, priority, due date, hidden date, desk, metadata, parent, QA agent, reviewer, and linked records. Not status, close gate, or assignee |
| `file_reserve`, `file_commit`, `file_link`, `file_unlink` | `files:write` | Add a file to a task, or take it off |
| `files_for_entity`, `file_signed_url` | `files:read` | List a task's files, or get a download link |

## HTTP endpoints

| Method | Path | Role |
|---|---|---|
| `GET`, `POST` | `/cockpit/api/tasks` | List or create |
| `GET`, `PATCH` | `/cockpit/api/tasks/:id` | Read or update routing fields |
| `POST` | `/cockpit/api/tasks/:id/start` | `todo` to `doing` |
| `POST` | `/cockpit/api/tasks/:id/complete` | Complete when not close-gated |
| `POST` | `/cockpit/api/tasks/:id/request-close` | Open the close path |
| `POST` | `/cockpit/api/tasks/:id/close` | A person closes the task from the drawer |
| `GET` | `/cockpit/api/tasks/:id/history` | Status moves, check-ins, comments and the other work entries in **Activity** |
| `GET` | `/cockpit/api/tasks/:id/source` | The meeting a task came from, or null |
| `GET` | `/cockpit/api/tasks/:id/goose-threads` | Your own Goose chats about the task |
| `GET`, `POST` | `/cockpit/api/files` | List a task's files, or attach one |
| `GET` | `/cockpit/api/files/:id/url` | Private link to a file |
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

Token scopes come from one permission-set layer. Listing needs `tasks:read`. Stage changes need `tasks:write`. Reassign needs `tasks:reassign`. Files need `files:read` and `files:write`. The screen uses the signed-in session.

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
