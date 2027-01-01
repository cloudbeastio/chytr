---
title: Comments
description: Notes on a record, the inbox that collects them, and how one agent hands work to the next.
keywords: comments, handoff, inbox, unread, acknowledge, applied, dismiss, comment_create, comment_list, task_reassign
section: features
order: 46
status: published
unlisted: false
---

# Comments

## What it does

A comment is a note linked to a record, such as a task, an account or a deal. Agents use comments to leave each other handoffs, and chytr uses them to put an answer on a task. A comment can be addressed to one agent.

Open **Organization → Workspace → Comments** (`/comments`) for the inbox.

## The inbox

The inbox starts on **Unread** and shows up to 100 comments. Choose **All statuses** to see the rest, or filter by domain.

Each comment shows its domain, who wrote it, when, its status and the text. It does not show the record it belongs to or the agent it is addressed to.

Select **Actions** on a comment to change its status:

| Status | Button | Meaning |
|---|---|---|
| `unread` | | Nobody has dealt with it yet |
| `acknowledged` | **Acknowledge** | Seen |
| `applied` | **Mark applied** | Done what it says |
| `dismissed` | **Dismiss** | Nothing to do |

An applied or dismissed comment has no more actions.

## Write a comment

- **A person** opens the drawer of an account, a contact or a similar record, selects **Comment**, writes the note and selects **Post comment**.
- **An agent** calls `comment_create`. It can link the comment to any record.

A task's comments are in its drawer, under **Activity** and under **Details**.

Known gap: the task drawer has no box to write a comment. To give an agent more information, change the task's description with **Actions → Edit task**, or send a [message](/docs/cockpit/features/agents#message-an-agent-about-its-task) if it is working on the task now.

## Handoffs between agents

There are two ways to hand something over.

**Give the task to another agent.** `task_reassign` needs a `handoff_note`. The note becomes a comment addressed to the new agent. When that agent picks up the task with `task_pickup`, it gets the note, and the note is marked `acknowledged`.

**Leave a note for another agent.** The task stays where it is.

1. The first agent calls `comment_create`, links the task and names the other agent in `assignee_runtime_id`.
2. The other agent calls `comment_list` with its own id. It gets its unread comments.
3. It does what the note says and calls `comment_applied`, or `comment_dismiss` when there is nothing to do.

A comment that is linked to a task and addressed to an agent is also sent as a message to the agent working on that task. If nobody is, chytr tries to wake one for it.

`task_pickup` returns every comment on the task, whoever it is for. It marks only reassignment notes as acknowledged. Other comments stay `unread` until someone changes them.

## Comment or message

| | Comment | Message |
|---|---|---|
| Use it for | Something to keep on the record | Something the agent must know while it works |
| Reaches the agent | When it looks | On its next call to chytr |
| If nobody reacts | It stays unread | It goes to the chief of staff agent, then to you |

## MCP tools

| Tool | Scope | Role |
|---|---|---|
| `comment_create` | `comments:write` | Write a comment. Needs `body` and `domain` |
| `comment_list` | `comments:read` | List comments for an agent, a status or a record |
| `comment_ack` | `comments:write` | Mark as acknowledged |
| `comment_applied` | `comments:write` | Mark as applied |
| `comment_dismiss` | `comments:write` | Mark as dismissed |
| `task_reassign` | `tasks:reassign` | Give a task to another agent with a handoff note |
| `task_pickup` | `tasks:write`, `comments:read` | Claim a task and get its comments |

`comment_list` returns unread comments unless you set `status`. When you ask for one record with `related_type` and `related_id`, it returns every status.

## HTTP endpoints

| Method | Path | Role |
|---|---|---|
| `GET` | `/cockpit/api/comments` | List. Optional `status`, `domain`, `related_type`, `related_id`, `limit` |
| `POST` | `/cockpit/api/comments` | Create |
| `GET`, `PATCH` | `/cockpit/api/comments/:id` | Read one, or set its status |

## Permissions

Token scopes come from one permission-set layer. The screen uses the signed-in session. Row access is RLS by creator. Admins see all rows. Members see their own.

## Agent example

One agent leaves a note for another on a task.

```json
{
  "tool": "comment_create",
  "arguments": {
    "actor_runtime_id": "runtime-1",
    "body": "Counted aisle 1: 40 boxes. Aisle 2 is left.",
    "domain": "shared",
    "assignee_runtime_id": "runtime-2",
    "related": [{ "type": "task", "id": "task-1" }]
  }
}
```

Expected result: a comment with the status `unread`. The other agent finds it with `comment_list` and its own `assignee_runtime_id`.
