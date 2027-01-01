---
title: Dash
description: Counts, charts and trends for approvals, tasks, delivery, deals and agents.
keywords: dash, dashboard, charts, needs attention, approvals by desk, tasks, pull requests, deals, heatmap, agent usage, trends
section: features
order: 2
status: published
unlisted: false
---

# Dash

## What it does

Dash shows how much work there is, where it sits, and whether it is going up or down.

Open **Organization → Strategy → Dash** (`/dash`). Sign-in lands on Home in the New UI, or on Approvals on the old sidebar; set `COCKPIT_HOME=dash` to land here instead.

Dash does not change records. Most tiles and chart bars open the matching list, such as overdue tasks or merged pull requests, and you act there.

### Reading a tile

A tile with a trend shows ▲ or ▼ and the change. Tiles that count events, such as **Tasks closed (14d)**, compare the last 14 days with the 14 days before. Tiles that count what is open, such as **Overdue tasks**, compare now with 14 days ago. The CRM tiles compare 7 days with the 7 before. Green means the change is good and red means it is not, so fewer overdue tasks is green.

### The domain filter

The buttons at the top limit Dash to one domain. **All** clears it. Your choice is remembered in this browser. Known gap: the filter works for the three domains a new install starts with. Choosing a domain you added shows the figures for all domains. The filter does not change pull request counts, work item charts, **Completed tasks by C-suite role**, **Agent runtime usage** or **Agent hooks**.

### Approvals

**Approvals by desk** has a bar for each desk, split into Approved, Backlog, Rejected and Open. Select a colored part to open those cards on the Approvals page. See [Approvals](/docs/cockpit/features/approvals#by-desk).

### Needs attention

| Tile | Counts |
|---|---|
| **Overdue tasks** | Open tasks past their due date |
| **Due next 14d** | Open tasks due from today through the next 14 days |
| **No due date** | Open tasks without one |
| **Stuck tasks**, **In QA**, **In review** | Tasks in that status |
| **Stalled deals (14d)** | Open deals with no activity for 14 days, and their total value |
| **Done · open PRs** | Tasks marked done that still have an open pull request |

The chart below shows overdue, due soon and undated tasks for each desk.

### Completed tasks by C-suite role

Tasks completed in the last day, 7 days and 30 days, with a color for each active desk of type **Role**. A desk's count includes the desks under it, down to the next Role desk. A new install has no Role desks, so the section says none were found. Set a desk's type on its project; see [Projects](/docs/cockpit/features/projects#type-parent-and-status).

### Agent runtime usage

A heatmap of completed tasks, with a row for each agent type and one for **Human / unassigned**.

- **Month** shows the last 12 months. **Year** shows this year and the two before it. The newest is on the left, and a period with no completed tasks has no column.
- The stronger the color, the more tasks were completed.
- Select a cell to see its count. The link beside it opens all done tasks, not only the ones in that cell.
- When you have Role desks, a button for each limits the table to that desk and the desks under it.

Months and years follow US Pacific time.

### Delivery

Tiles count tasks closed and pull requests merged in the last 14 days, and all pull requests by state: draft, open, closed and merged. The pull request figures stay at zero until GitHub is connected. See [Pull requests](/docs/cockpit/features/pull-requests).

| Chart | Shows |
|---|---|
| **Tasks closed per day (14d)** | One bar a day. Select it to open the tasks closed that day |
| **PRs merged per week (8w)** | One bar a week, for eight weeks |
| **Open tasks by status, per desk** | Backlog, Todo, Doing, QA, Review and Stuck for each desk |
| **Work items per desk (open vs done)** | Agent work, open and finished |
| **Completed work items by agent (top 10)** | The agents that finished the most work items |

### Motions & pipeline

Tiles count active internal campaigns, active outbound campaigns and open projects. The charts show deals at each stage and the eight active campaigns with the most members.

### CRM

Tiles count accounts and contacts created or updated in the last 7 days. The chart shows the same figures per day for 14 days.

### Agent hooks

Events that agents' tools send to this install, for the last 24 hours, 7 days or 30 days, by event type and by agent. It is empty until an agent is set up to send them. See [Logs](/docs/cockpit/features/logs).

## MCP tools

| Tool | Scope | Role on this screen |
|---|---|---|
| `cockpit_get` | `cockpit:read` | Agent read of the home aggregate: pending approvals, notifications, and summaries |

Use the tool for an agent's picture of the workspace. It does not return the charts on this screen.

## HTTP endpoints

| Method | Path | Role |
|---|---|---|
| `GET` | `/cockpit/api/dash` | A summary with the lists behind the counts. Optional `domain` is a catalog code, or `all` |
| `GET` | `/cockpit/api/csuite-tallies` | Completed tasks for each Role desk |
| `GET` | `/cockpit/api/runtime-heatmap` | The heatmap. `bucket` is `month` or `year`; optional `role_id` is a Role desk |
| `GET` | `/cockpit/api/runtime-heatmap/drilldown` | The tasks behind one cell |
| `GET` | `/cockpit/api/agent-hook-stats` | Agent hook counts. `hours` is `24`, `168` or `720` |

`/cockpit/api/dash` answers `{ "ok": true, "data": { ... } }` with `needs_attention`, `motions`, `delivery`, and `crm`. The other tiles and charts are read by the page from the database under your own session, with no route of their own.

## Permissions

Scopes come from one permission-set layer: the sets on a personal access token, plus any extra scopes on that key. This screen uses the signed-in session, not a token. `cockpit_get` needs `cockpit:read`.

Row access is RLS by creator. Admins see all rows. Members see their own. Dash counts follow that same scope, so a member does not see another member's tasks in the tiles. **Completed tasks by C-suite role** and **Agent runtime usage** count only your own tasks, for admins too.

## Agent example

Call `cockpit_get` with an empty argument object.

```json
{
  "tool": "cockpit_get",
  "arguments": {}
}
```

Expected result: an object whose pending-approval count and notification list match what that token's owner would see. A token with no owner returns an auth error and no tiles.

```json
{
  "pending_approvals": [],
  "notifications": []
}
```

The live payload also includes timeline and summary keys. Read those keys from the response rather than assuming this sketch is exhaustive.
