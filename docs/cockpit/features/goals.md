---
title: Goals
description: Charters and metrics, and choosing which goals show on Home and on a desk.
keywords: goals, charters, home goals, desk goals, metrics, scorecard, charters:read, metrics:read
section: features
order: 6
status: published
unlisted: false
---

# Goals

## What it does

Goals turn a written charter into numbers you can check, so a target is either moving or it is blocked for a named reason.

Open **Goals** (`/goals`). The board lists charters and the metric catalog. A charter is the goal: scope, title, sections, and the measures tied to catalog metrics. Publishing a new version waits on an approval.

Metrics are computed, not typed in. If a metric is not available yet, the board says so instead of showing a fake number.

Known gap: **+ Propose charter** on the screen is refused on a new install, because the screen is not registered to file cards. Have an agent propose the charter with `charter_propose_version`. The [agent example](#agent-example) has the call.

## Goals on Home

Home shows up to three goals. You choose your own, and other people's Home does not change.

1. Open **Goals**.
2. Select **Add to home** on a metric. The button is on each metric's tile, in the metric's drawer, and on each measure in a charter's drawer.
3. To remove one, select **✓ On home**.

A line at the top counts them, for example "2 of 3 on Home". At three, remove one before you add another. A metric that is not available yet has no button. Until you choose, Home picks a goal for you.

Goals show on Home in the order you added them. The target comes from the published charter that measures that metric. With no target, the card shows the value and **No target set**.

The buttons need the New UI. See [The New UI](/docs/cockpit/features/new-ui).

## Goals on a desk

A desk shows the published charters linked to it. There are two kinds of link:

- **owner**: the desk the charter belongs to
- **contributor**: any other desk that works towards it

An agent sets both when it proposes a version, with `owning_project_id` and `contributor_project_ids`. A new version keeps the links of the last one unless the agent passes them again. Pass `null` or an empty list to clear them. The proposal form on the screen has no desk field.

A desk with no charter shows those of the nearest parent desk that has one, marked **Inherited from**. So link the company charter to the desk at the top of the tree, and every desk below it without goals of its own shows it.

To see a desk's goals, open its drawer, select **Agent tools**, then **Goals** under **Desk tools**. Each measure shows its value, its target and a status such as **On track** or **Off track**. On the Goals screen, the **Desk** filter shows the same charters.

## MCP tools

| Tool | Scope | Role |
|---|---|---|
| `charter_list` | `charters:read` | List charters. Filters: `scope`, `status`, `slug` |
| `charter_get` | `charters:read` | One charter, sections, and measures. `charter_id` or `slug` |
| `charter_propose_version` | `charters:write` | Draft a version, and link it to desks. Publishing waits on an approval |
| `metric_catalog_list` | `metrics:read` | Built-in catalog. Filters: `owning_role`, `availability` |
| `metric_query` | `metrics:read` | Compute one metric. Arguments: `key`, optional `filters` and `period` |

## HTTP endpoints

| Method | Path | Role |
|---|---|---|
| `GET`, `POST` | `/cockpit/api/goals/charters` | List charters. `project_id` lists one desk's charters. `POST` proposes a draft, and is refused on a new install (see the known gap above) |
| `GET` | `/cockpit/api/goals/charters/:id` | One charter |
| `GET` | `/cockpit/api/goals/metrics` | Metric catalog |
| `GET` | `/cockpit/api/goals/metrics/query` | Compute one metric. Query `key` |

The screen reads the catalog and queries each metric it shows. Agents use the MCP tools for the same records.

## Permissions

Token scopes come from one permission-set layer. Reading goals needs `charters:read` and `metrics:read`. Proposing a charter version needs `charters:write`. The screen uses the signed-in session.

Row access is RLS by creator. Admins see all rows. Members see their own.

## Agent example

Call `metric_query` with a catalog key. `period` is `week`, `month`, or `quarter`.

```json
{
  "tool": "metric_query",
  "arguments": {
    "key": "cro.demos_held_weekly",
    "period": "week"
  }
}
```

Expected result when the metric is built: `ok` true, `availability` `available`, and a `value`. A metric that is not built yet returns `ok` true with `availability` `not_yet_available` and a `blocked_reason`, not a zero. An unknown key returns `ok` false and `error` `unknown_metric`.

```json
{
  "ok": true,
  "key": "cro.demos_held_weekly",
  "availability": "available",
  "value": 2
}
```

Propose a charter with `charter_propose_version`. This one belongs to the Sales desk. `scope` and `accountable_role` are case-sensitive. `scope` is `company`, `CoS`, `CRO`, `COO`, `CPO` or `CCO`.

```json
{
  "tool": "charter_propose_version",
  "arguments": {
    "slug": "sales",
    "scope": "CRO",
    "title": "Sales goals",
    "owning_project_id": "desk-1",
    "sections": [{ "kind": "vision", "body": "Three demos a week" }],
    "measures": [
      {
        "metric_key": "cro.demos_held_weekly",
        "metric_version": 1,
        "period": "week",
        "accountable_role": "CRO",
        "target": 3
      }
    ]
  }
}
```

Expected result: `ok` true, a draft charter, and the `approval_id` of a pending card. The charter is published when a person approves the card.
