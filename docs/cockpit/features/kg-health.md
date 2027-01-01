---
title: KG Health
description: Counts and extraction gaps for the knowledge graph, and panels for jobs, files, permissions and messages.
keywords: health, knowledge graph, extraction gaps, hygiene, counts, jobs, queues, files, permissions, messaging
section: features
order: 39
status: published
unlisted: false
---

# KG Health

## What it does

KG Health shows whether the graph is intact, so you can see missing links and extraction gaps before they turn into bad proposals.

Open **KG Health** (`/health`). Tiles cover entity counts, hygiene, recent decisions, and extraction gaps. A gap is something the pipeline noticed and did not finish. This page does not resolve it. Resolution is an approval card. See [Approvals](/docs/cockpit/features/approvals) and [Meetings and extraction](/docs/cockpit/features/meetings).

The meeting ingest lane has its own panel on [Meeting pipeline](/docs/cockpit/features/meeting-pipeline). Do not treat these counts as that lane's health.

The screen only reads. Nothing on it changes a job, a file or a permission.

## The other panels

### Job Liveness

Counts of open alerts and failures, then a table of switched-off background jobs and a table of queues.

> **Self-hosted installs:** the job that records findings is not included. The counts and **Open findings** stay at zero, so zero does not mean healthy. The **Disabled crons** and **Queues** tables are live. Jobs that ship switched off show as `UNEXPLAINED`, which is normal.

In the Queues table, a depth that keeps growing or an old **Oldest** message means the job that empties the queue is off or failing. To see when a job last ran, or to turn one on, open [Queues](/docs/cockpit/features/queues).

### Agent-fleet master tick

Whether [agent wake-ups](/docs/cockpit/features/agents#let-chytr-wake-your-agent) are on, how many jobs the last tick started, how many it skipped because no agent is set, and the time since that tick. Only admins see it.

### Deliverables health

This panel covers stored files.

| Tile | What it counts |
|---|---|
| unlinked deliverables | Files not linked to any record. Red when one is older than 48 hours |
| broken storage paths | File records whose stored file is missing |
| unregistered objects | Stored files that have no file record |
| share/account divergence | Shares recorded with one account while the contact who got the file belongs to another |
| stale reserved | Uploads started more than an hour ago and never finished |
| bucket | Total size and number of files, with the largest families below |

### Permissions

| Tile | What it shows |
|---|---|
| lockout guard | `OK` when the owner still holds the admin set |
| admin sentinel scopes | Must be 0. The admin set carries no scopes |
| resolver scopes (owner) | How many scopes the owner has. 0 means the check is broken |
| grants feature flag | `off` on a new install. Sets given to a person have no effect while it is off; see [Users and members](/docs/cockpit/features/users#permission-sets-on-a-person) |
| insufficient_scope (24h) | Calls refused because the token lacked a scope. Amber above 25 |
| grant events (24h) | Sets given or taken away. The log per person is on [Users and members](/docs/cockpit/features/users#change-log-for-a-person) |
| this session is app-context | `yes` when you opened the page in the app |

Problems are listed under **Findings**.

### Messaging

Messages to agents about their tasks: how many are not acknowledged yet, are queued, or were escalated, and a table per agent. The first tile is labeled **unacked > 30 min** but counts every message that was delivered and not acknowledged. Read the **Oldest** column for how long they have waited. Three tiles show how messages arrived in the last 24 hours: **piggyback** is with the agent's next tool call, **messenger** is through a separate messenger program, and **fresh run** is by waking the agent. "No messenger has reported yet" is normal if you do not run one. See [Message an agent about its task](/docs/cockpit/features/agents#message-an-agent-about-its-task).

## MCP tools

No MCP tool returns this page. `cockpit_get` (`cockpit:read`) includes knowledge-graph health counts inside the home aggregate. That is the agent-readable summary. It is not the full gap list on this screen. Extraction volume is `extraction_metrics` (`approvals:read`).

## HTTP endpoints

| Method | Path | Role |
|---|---|---|
| `GET` | `/cockpit/api/health` | `{ "ok": true, "kb_health": { ... } }` |
| `GET` | `/cockpit/api/job-liveness` | Job Liveness |
| `GET` | `/cockpit/api/ops/jobs` | The master tick, for admins |
| `GET` | `/cockpit/api/deliverables-health` | Deliverables health |
| `GET` | `/cockpit/api/permission-health` | Permissions |
| `GET` | `/cockpit/api/messaging-health` | Messaging |

`kb_health` includes `entity_counts` or `hygiene.entity_counts`, `extraction_gaps` (`count` and `items`), and `decisions` (including `last_5`). Empty gaps mean nothing is waiting, not that the route failed.

## Permissions

The screen uses the signed-in session. `cockpit_get` needs `cockpit:read`. `extraction_metrics` needs `approvals:read`. Both come from one permission-set layer.

Row access is RLS by creator. Admins see all rows. Members see their own. Counts follow that scope.

## Agent example

Call `cockpit_get` when you need the summary an agent is allowed to see.

```json
{
  "tool": "cockpit_get",
  "arguments": {}
}
```

Expected result: an aggregate that includes health counts for the token's owner. It will not include another member's gaps. For the full gap list, a person opens `/health`. The tool does not clear a gap.

```json
{
  "kb_health": {
    "extraction_gaps": {
      "count": 0
    }
  }
}
```
