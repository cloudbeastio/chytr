---
title: Projects
description: Set a project's type, parent, status and customers, then close it out, delete it, turn it into a task or merge it.
keywords: projects, portfolio, project type, parent, close out, merge project, convert to task, delete project, end customer, bill-to
section: features
order: 44
status: published
unlisted: false
---

# Projects

## What it does

A project holds the tasks for one piece of work or one team. A project and a desk are the same record: [Desks](/docs/cockpit/features/desks) covers the desk page and what agents keep there, and this page covers the project's own fields and how a project ends.

Open **Organization → Workspace → Projects** (`/projects`). It opens the Desks screen in the **Portfolio** view. **Organization → Workforce → Desks** opens the same screen.

These steps use the New UI with the fuller Home, which a new install starts on. See [The New UI](/docs/cockpit/features/new-ui).

## The three views

| View | What it shows |
|---|---|
| **Portfolio** | Open commitments to customers and teams |
| **List** | Every project in a table, with search and filters for domain, status and type. It starts on **Active**. Change a status in its row |
| **Team** | The projects as a tree. Set a parent or a type on each card |

In **List**, select a row anywhere except the project's name to open its drawer. The name opens the desk page. A Client project has no desk page, so its name opens the drawer too.

### Portfolio

Portfolio lists projects with the status Active or Stuck. Of those, it shows:

- every **Client** project
- each **Team** project that has an outcome with the status `committed` or `in_progress`

**Include closed** adds Client and Team projects that are Paused, Completed or Cancelled. A project with no type never appears, so set the type first.

Each row shows the project, its lead desk (the nearest **Role** project above it), its customer, the next outcome and its date, and a health label. The customer comes from the **Client account** field, not from **Account**. An agent adds outcomes with `outcome_create`.

Known gap: health reads **Unknown** on every project, and the accepted count stays at 0/0. Health is worked out from an outcome's required deliverables, and no screen or tool records those yet.

## Create a project

1. Open Desks and select **List**.
2. Select **+ New project**.
3. Enter a name. The status, dates, classification, accounts, deal and campaign are optional.
4. Select **Create**.
5. Open the new project and set its type and parent. The create form does not have them.

The first admin's project is created at once. A project made by anyone else, or by an agent, becomes a card in **Inbox**, and the project exists once the card is approved. The form closes without saying so, so look in **Inbox** if the project is not in the list. A project approved this way belongs to the first admin.

## Type, parent and status

Open the project's drawer and select **Edit desk**. Change the fields and select **Save**.

| Type | Use it for |
|---|---|
| **Root** | The top of the tree. It has no parent, and only one Root can be active. A new install has one, named Default |
| **Role** | A lasting function, such as Sales or Delivery |
| **Team** | A group or a piece of internal work |
| **Client** | Work for a customer |
| **Drone** | The desk of a single agent |

**Parent (master)** places the project under another one. A project cannot sit under itself or under a project below it, and the tree can be eight levels deep. A desk with no goals of its own shows the goals of the nearest parent that has some. See [Goals](/docs/cockpit/features/goals).

| Status | Meaning |
|---|---|
| **Active** | Work is going on. New tasks can be added only to an Active project |
| **Paused**, **Stuck** | On hold. Existing tasks stay as they are |
| **Completed**, **Cancelled** | Closed. Needs an end date |

Choosing **Completed** or **Cancelled** in the list is refused when the project has no end date. Use [Close out](#close-out), which sets the status and the end date together.

## Who the work is for

**Edit desk** has separate fields for the companies around a project.

| Field | Meaning |
|---|---|
| **Account** | The company that contracted you |
| **Client account** | The customer Portfolio shows |
| **End customer** | Who receives the work, when that is not the account |
| **Bill-to** | Who receives the invoice, when that is not the account |

Leave **End customer** and **Bill-to** empty when they are the same as the account. Empty means "same as the account", not "unknown".

For example, Northwind contracts you for work that Contoso receives and Fabrikam pays for. Set **Account** to Northwind, **End customer** to Contoso and **Bill-to** to Fabrikam.

## Close, delete, convert or merge

| Action | Use it when | The tasks | Can you undo it |
|---|---|---|---|
| **Close out** | The work is finished or stopped | Stay on the project | Yes, set the status back |
| **Delete** | The project was a mistake and is empty | There are none | Yes |
| **Convert to task** | It is too small to be a project | Move to the project you pick | Only the project, not the move |
| **Merge** | Two projects are the same work | Move to the project you keep | No |

Merge goes through an agent on a new install. The other three start in the same place. Open the project's drawer, select **Agent tools**, and scroll to **Desk tools**.

Known gap: after each of these actions the drawer goes back to **Activity** and does not show the result, even when the action was refused. Open **Agent tools** again, or check the list, to see what happened.

### Close out

1. Open **Close out**.
2. Choose **Completed** or **Cancelled**.
3. Check the end date. It starts on today's date in UTC.
4. Select **Close project**.

Open tasks are not closed. They keep their status and stay on the project, so finish, cancel or move them yourself. No new task can be added.

To reopen the project, set its status to **Active**. The end date stays until you clear it.

### Delete

1. Open **Cleanup** and select **Delete…**. A table shows what the project holds.
2. Enter a reason if you want one kept.
3. Tick the box and select **Soft-delete this project**.

Delete is refused while the project holds tasks, work items, notes, activities, files, routines, mentions or scorecards. Finished tasks count too. To get rid of the project, convert or merge it, which moves what it holds. To keep the record, close it out.

A deleted project is hidden, not erased. Its status becomes Cancelled. Projects under it are not counted, and they keep it as their parent, so move them first.

To bring it back, set the list to **Cancelled**, open the project, then select **Agent tools → Cleanup · culled → Undo delete**. It returns with the status it had before.

### Convert to task

1. Open **Cleanup** and select **Convert to task…**.
2. Choose the **Target project**. It must be Active.
3. Set the priority, from 1 to 5, and the domain.
4. Under **Leave this project as**, choose what happens to the old project.
5. Tick the box and select **Convert to a backlog task**.

You get one new task on the target project, in Backlog, with the old project's name. The old project's tasks, work items, notes, activities and files move to the target project. They do not go under the new task. Desk memory, attached skills and projects below the old one stay with it.

| Leave this project as | Result |
|---|---|
| **cancelled** (default) | Hidden, the same as a delete. **Undo delete** brings the project back |
| **completed**, **paused** or **active** | Stays in the list. There is no undo |

Undo brings back the project only. The tasks stay on the target, and so does the new task.

### Merge

Known gap: **Merge…** in the drawer does not work on a new install. It is refused because the screen is not registered to file cards. Ask an agent to propose the merge instead. The second [agent example](#agent-example) below has the call.

1. Tell the agent which project to keep and which one to remove.
2. The agent files a card. Nothing changes yet.
3. Open **Inbox**, check that the right project survives, and approve the card.
4. Check that the removed project is gone from the list.

Approving moves the tasks, work items, notes, activities, files and routines to the project you keep. Its empty fields are filled from the other project: accounts, deal, campaign, classification, dates, repository, end customer and bill-to. A field that already has a value is not changed. The removed project's name becomes an alias of the one you keep. Then the other project is deleted, and there is no undo.

Two things are not carried over. Projects under the removed one are left with no parent. Skills attached to it are left attached to no desk, which makes them skills for every desk.

Known gap: the merge fails when the removed project has desk memory, or when a deal, case, outcome or workflow template is linked to it. The card still shows as approved, both projects stay, and nothing moves. Desk memory cannot be deleted, so convert or close out such a project instead.

## MCP tools

| Tool | Scope | Role |
|---|---|---|
| `approval_create` | `approvals:write` | Propose a new project (`item_type` `project_create`) or a merge (`graph_entity_merge`). Both become cards |
| `entity_field_write` | `graph:write` | Write one project field |
| `task_list` | `tasks:read` | Tasks on a project. Filter `project_id` |
| `task_update` | `tasks:write` | Move a task to another project with `project_id` |
| `outcome_create` | `engagement_outcomes:write` | Add an outcome, which Portfolio shows |

Do not call MCP `entity_create`. It returns deprecated and writes nothing. There is no tool to delete or convert a project. A person does that in the app.

## HTTP endpoints

| Method | Path | Role |
|---|---|---|
| `GET` | `/cockpit/api/projects` | List view. `include_inactive=1` adds cancelled projects |
| `GET` | `/cockpit/api/projects/portfolio` | Portfolio view. Filters `health`, `include_closed`, `q` |
| `POST` | `/cockpit/api/entities/projects` | Create a project |
| `PATCH` | `/cockpit/api/projects/:id` | Change fields. Close out sends `status` and `end_date` together |
| `GET` | `/cockpit/api/projects/:id/child-counts` | What the project holds |
| `POST` | `/cockpit/api/projects/:id/delete` | Soft delete, with an optional `reason` |
| `POST` | `/cockpit/api/projects/:id/undo-delete` | Undo a delete |
| `POST` | `/cockpit/api/projects/:id/convert` | Convert to a task |
| `POST` | `/cockpit/api/projects/:id/merge` | File a merge card |

## Permissions

The screen uses the signed-in session. Row access is RLS by creator. Admins see all projects. Members see their own.

Delete, undo and merge are for admins. A member can close out or convert a project they own. A convert needs access to both projects.

## Agent example

Propose a project with `approval_create`. `classification` is `internal`, `client` or `partner`. The metadata fields shown are all required.

```json
{
  "tool": "approval_create",
  "arguments": {
    "item_type": "project_create",
    "title": "Create project: Portal rebuild",
    "summary": "A new internal project under Delivery.",
    "table": "projects",
    "fields": {
      "name": "Portal rebuild",
      "classification": "internal",
      "project_type": "team",
      "parent_id": "desk-1"
    },
    "metadata": {
      "scope_of_work": "Rebuild the customer portal",
      "requesting_source": { "kind": "manual" },
      "proposed_binding": { "none_yet": true },
      "irac": {
        "issue": "Does the portal rebuild need its own project?",
        "rules": ["A person approves every new project"],
        "analysis": ["The work has several tasks and its own end date"],
        "conclusion": "Create it under Delivery"
      }
    }
  }
}
```

Expected result: the id of a pending card. The project exists once a person approves it.

Propose a merge with `approval_create`. Give the ids of both projects. `on_approve` must be an object, not a list. With a list, the card is filed but approving it does nothing.

```json
{
  "tool": "approval_create",
  "arguments": {
    "item_type": "graph_entity_merge",
    "item_id": "project-to-remove",
    "title": "Merge Northwind rollout into Northwind onboarding",
    "summary": "Both projects track the same rollout.",
    "on_approve": { "kind": "entity_merge" },
    "metadata": {
      "merge_decision": {
        "record_table": "projects",
        "winner_id": "project-to-keep",
        "loser_id": "project-to-remove"
      },
      "match_evidence": { "note": "Same account, same tasks" },
      "irac": {
        "issue": "Are these two projects the same work?",
        "rules": ["A person confirms every merge"],
        "analysis": ["Both were opened for the same account in the same week"],
        "conclusion": "Merge, and keep Northwind onboarding"
      }
    }
  }
}
```

Expected result: the id of a pending card. Nothing merges until a person approves it.
