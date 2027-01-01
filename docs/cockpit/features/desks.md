---
title: Desks
description: The desk page and drawer, goals, knowledge, work and skills on a desk, and the notes agents keep there.
keywords: desks, projects, org structure, desk page, desk memory, scratch pad, skills, tasks, workflow templates, routines
section: features
order: 21
status: published
unlisted: false
---

# Desks

## What it does

Desks are the projects work hangs on, so a task, a routine, and a workflow template all have a home.

A desk is a project row. Its type, parent, status and customers, and how to close or merge one, are on [Projects](/docs/cockpit/features/projects).

Open **Desks** (`/desks`). **Portfolio** lists open commitments, **List** is the table of every project, and **Team** is the org tree. `?view=portfolio`, `?view=list` or `?view=team` picks one, and the choice is remembered in the browser. Portfolio, the desk page and the drawer described here need the New UI with the fuller Home, which a new install starts on. See [The New UI](/docs/cockpit/features/new-ui).

Desk isolation is a convention, not a security boundary. An admin sees every desk. A member sees desks they own. The database does not bind a runtime to a single desk.

## The desk page

In **List**, select a desk's name to open its page (`/desks/<id>`). A Client project has no desk page, so its link opens the drawer.

The top of the page is the brief: the desk's name, the desk it reports to, and **Needs attention**. That box shows the first of these that exists:

1. a decision that waits on one of the desk's tasks, with a link to its card
2. the desk's next outcome and its date
3. the last confirmed outcome

If there is none, it says **Nothing needs intervention**.

| Tab | What it shows |
|---|---|
| **Overview** | Whether the desk has a published charter, and links to the charter editor, the org tree and the routines |
| **Work** | **Owned here** (open tasks, including Backlog), **Waiting on others** (tasks here that wait for another desk's task), **Owed to others** (tasks here that another desk waits for), and **Scheduled next** |
| **Capabilities** | The kinds of work the desk takes, when any are set up. A new install has none |
| **Knowledge** | Desk memory from the last 30 days and pinned notes, pending decisions, the scratch pad, and notes |

The page is read-only. **Quick view in drawer** opens the drawer, where you make changes.

## The desk drawer

Select a row in **List**, or a card in **Team**. The tabs are **Activity**, **In progress**, **Backlog**, **Chats**, **Sessions**, **Files**, **Knowledge** and **Agent tools**. **Edit desk** opens the fields. **Knowledge** here is read-only too. Change the scratch pad and memory in **Agent tools**.

**Agent tools** lists the desk's routines, then **Desk tools**:

| Desk tool | What it is for |
|---|---|
| **Work triage** | The desk's tasks as Now, Next and Done |
| **Workflows**, **Scheduled templates** | Workflow templates and scheduled tasks on this desk |
| **Approvals** | The desk's cards, with Approve and Reject. See [Approvals](/docs/cockpit/features/approvals) |
| **Agents & routing** | The desk's default agent and whether its work can reach one |
| **Scratch**, **Memory** | The scratch pad and desk memory. Read and write |
| **Goals** | The desk's charters, each measure's value, target and status |
| **Notes**, **Cases**, **Health** | Notes, support cases, and counts of what the desk holds |
| **Close out**, **Cleanup** | End, delete, convert or merge the project. See [Projects](/docs/cockpit/features/projects) |

## Goals on a desk

A desk shows the published charters linked to it. A desk with none shows those of the nearest parent that has some, marked **Inherited from**. To link a charter to a desk, see [Goals](/docs/cockpit/features/goals#goals-on-a-desk).

## Skills on a desk

A skill can be attached to one desk. A skill attached to no desk is for every desk. Attached skills show as chips on the desk's card in **Team**, up to four. Select a chip to read the skill.

An agent attaches one with `skill_create` or `skill_update`. Pass the desk as `project` (the project's slug) or `project_id`. If the slug does not exist, the skill is saved with no desk and the reply has a `project_warning`.

To list a desk's skills, call `skill_list` with `project_id` and an empty `family`. Without `family`, the tool returns only approval skills. Add `enabled_only: false` to include drafts. Attaching a skill does not load it for an agent, so tell the agent to list the desk's skills first. See [Knowledge](/docs/cockpit/features/knowledge).

## MCP tools

| Tool | Scope | Role |
|---|---|---|
| `task_list` | `tasks:read` | Tasks on a desk. Filter `project_id` |
| `task_create` | `tasks:write` | Create a backlog task on a desk |
| `entity_field_write` | `graph:write` | Write one project field through provenance |
| `entity_state_get` | none (token still required) | Read `agent_state` on `projects` |
| `entity_state_set` | `projects:write` | Replace `agent_state` |
| `entity_state_patch` | `projects:write` | Shallow-merge `agent_state` |
| `workflow_template_create` | `workflows:write` | Save a template bound to `project_id` |
| `workflow_apply` | `workflows:write` | Instantiate that template into tasks on a desk |
| `desk_scratchpad_get` | `projects:read` | Read the scratch pad |
| `desk_scratchpad_set` | `projects:write` | Overwrite the scratch pad (16 KiB, `expected_updated_at` conflict check) |
| `desk_memory_append` | `projects:write` | Append a desk memory row. Nothing is deleted |
| `desk_memory_list` | `projects:read` | Pinned rows plus the last 30 days (`days`, `include_all`) |
| `desk_memory_pin` | `projects:write` | Pin or unpin a memory row |
| `desk_context_get` | `projects:read` | Scratch pad and memory together |
| `task_pickup` | `tasks:write`, `comments:read` | Claim, comments, and `desk_context` |
| `skill_list` | `approvals:read` | Skills on a desk. Filter `project_id` |
| `skill_create`, `skill_update` | `skills:write` | Attach a skill to a desk with `project` or `project_id` |

`entity_notes` is for entity and meeting notes. Desk memory is not written there. A daily job sets `archived_at` on unpinned rows older than 30 days. Pinned rows stay. A list does not archive. The session user is the actor. A caller-supplied user id is trusted only for the service client. The server stamps who wrote the pad. Memory rows do not take a caller-supplied runtime id.

People read and write the scratch pad and memory in the desk drawer, under **Agent tools**, in **Scratch** and **Memory**. The desk page shows both, read-only. Admins and the desk owner can read and write them. Anyone else sees a no-access state. An empty scratch pad says so. An empty memory list says so.

`workflow_apply` takes `context_project_id` for the desk the new tasks should land on.

## HTTP endpoints

| Method | Path | Role |
|---|---|---|
| `GET` | `/cockpit/api/projects` | List view |
| `PATCH` | `/cockpit/api/projects/:id` | Update a project from the list or the team view |
| `GET` | `/cockpit/api/org-structure` | Team view |
| `GET`, `PATCH` | `/cockpit/api/entities/projects/:id` | Drawer read and update |
| `GET` | `/cockpit/api/projects/:id/page` | One tab of the desk page. Query `section` |
| `GET` | `/cockpit/api/projects/:id/drawer` | Desk drawer |
| `GET`, `POST` | `/cockpit/api/projects/:id/desk` | Drawer scratch pad, desk memory and goals |
| `POST` | `/cockpit/api/entities/projects` | Create from a signed-in session |

The routes that delete, convert and merge are on [Projects](/docs/cockpit/features/projects#http-endpoints).

## Permissions

Token scopes come from one permission-set layer. Task reads need `tasks:read`. Project field state needs `projects:write`. Template writes need `workflows:write` and are token-only. The screen uses the signed-in session.

Row access is RLS by creator. Admins see all rows. Members see their own.

## Agent example

Call `task_create` with the desk you want the work on. Set `human_approval_to_close` on purpose. The default is false.

```json
{
  "tool": "task_create",
  "arguments": {
    "title": "Send the revised scope",
    "project_id": "desk-1",
    "human_approval_to_close": true
  }
}
```

Expected result: a backlog task on that project. A runtime cannot claim it until it moves to `todo`. Because the flag is true, closing it later opens a card instead of finishing on its own.

```json
{
  "ok": true,
  "status": "backlog",
  "title": "Send the revised scope",
  "human_approval_to_close": true
}
```
