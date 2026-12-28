---
title: Connecting agents
description: Runtimes, personal access tokens, and the MCP endpoint.
keywords: agents, runtimes, mcp, webhooks, personal access tokens, dispatch
section: features
order: 20
status: published
unlisted: false
---

# Connecting agents

## What it does

Connecting agents gives each runtime a way to call Cockpit, and a place to store the endpoint Cockpit would call to wake it, so work can move in both directions without sharing one secret.

> **Self-hosted installs:** Cockpit does not wake the agent. The dispatch functions that call a runtime's endpoint are not in the release, so moving a task to `todo` starts nothing by itself. The agent checks for work and claims it over MCP with `task_claim`. The runtime row and its webhook secret are stored but nothing calls the endpoint until you supply your own dispatcher. See [Queues](/docs/cockpit/features/queues).

An agent needs two different credentials if you want both directions:

| Credential | Direction | Where you create it |
|---|---|---|
| Personal access token (`cbpat_…`) | Agent calls Cockpit MCP | **Organization → Administration → API Keys** (`/settings/keys`) |
| Runtime webhook secret | Cockpit calls the agent | **Organization → Workforce → Agents** (`/settings/agents`), stored in Vault |

A token is not a runtime, and a runtime secret is not a bearer token for MCP.

## MCP endpoint

```
POST https://cockpit.example.com/api/mcp
Authorization: Bearer cbpat_…
```

The body is MCP JSON-RPC. The Next.js route proxies to the `mcp` Edge Function. `GET /api/mcp` does not serve the protocol. It responds with the metadata hint clients use for auth.

OAuth clients discover the resource at `GET /.well-known/oauth-protected-resource`. The authorization server is your Supabase Auth issuer. Consent is served by the `auth-pages` function, not by the Cockpit login page.

An agent token carries the permission sets and extra scopes attached to that token. A signed-in user's API token is a separate case: it is meant to inherit that user's permission set, and that inheritance is still planned. Both are in [Permissions and API keys](/docs/cockpit/reference/permissions). The tool catalog is in [MCP tools](/docs/cockpit/reference/mcp-tools).

## Register a runtime

On **Organization → Workforce → Agents**, create a runtime. Kinds:

| Value | In the form |
|---|---|
| `cursor_automation` | Cursor Automation (webhook) |
| `claude_ccr` | Claude CCR |
| `claude_ccma` | Claude CCMA, marked as later |
| `cursor_cloud` | Cursor Cloud, using the integration key rather than a pasted webhook secret |
| `grok_bot` | Grok Bots (webhook) |

Give it a name and an endpoint URL. Paste the webhook secret once. A later edit that leaves the secret blank keeps the stored secret. Disable a runtime from the same screen when it should stop receiving work. `GET /cockpit/api/runtimes?all=1` includes disabled rows.

**Instant task** on a runtime inserts a `todo` on that runtime's desk. On a self-hosted install nothing wakes the runtime. The agent finds the task the next time it calls `task_claim`.

## How work arrives

1. A task assigned to the runtime moves to `todo`.
2. The agent checks for work with `task_claim`, on its own schedule. A self-hosted install has no dispatcher, so nothing calls the runtime's endpoint. With your own dispatcher in place, that call is what starts this step.
3. The agent clocks in with `work_clock_in`. An agent that your own dispatcher handed a work item calls `task_pickup` with it.
4. `task_pickup` returns the task, the project comments, and acknowledges unread handoff comments.
5. The agent heartbeats with `work_heartbeat`, logs with `work_log`, and finishes with `work_item_checkin`, which closes the work item. Cockpit decides the task's next status.

`/work-items` shows the lease. **Queues** shows the tick, in-progress work, and queue depth. **Logs** shows tick history. **Routines** (`/settings/routines`) is where you enable a scheduled or instant job and bind it to a runtime. A disabled routine does not mint work. On a self-hosted install an enabled routine does not fire on a clock either. See [Queues](/docs/cockpit/features/queues).

## Close gate

The agent finishes with `work_item_checkin` (`submitted`). Cockpit then applies the gate.

- `human_approval_to_close` true: opens a close card. The task stays open until a person approves it.
- `human_approval_to_close` false: no card. The task can go to `done`. If a pull request is linked and your GitHub integration is connected, a pull request that is open with green checks can be merged as a merge commit as part of that close.

The default on create is false. Set it true when a person must accept the result. `task_request_promote` is the matching call to ask a person to move backlog work onto the board.

## Comments

Agents leave handoff notes with `comment_create` and drain them with `comment_list`, `comment_ack`, `comment_applied`, and `comment_dismiss`. People use the same comments on the task drawer. The comments inbox is `/comments`.

## Knowledge

The skill registry is [Knowledge](/docs/cockpit/features/knowledge). Creating a skill from MCP (`skill_create`, `skills:write`) stores the markdown and queues a sync. That sync targets an external collection when the project is configured for it. Without that configuration the row still exists in Cockpit.

## Where work shows up

[Routines](/docs/cockpit/features/routines) mint the scheduled jobs. [Queues](/docs/cockpit/features/queues) show the tick. [Logs](/docs/cockpit/features/logs) show tick history. [Work items](/docs/cockpit/features/work-items) are the lease. Keys are issued on [API keys](/docs/cockpit/features/api-keys).

## Agent bus

Runtimes that share a job can message each other with the `agent_bus_*` tools (scopes `agent_bus:read` and `agent_bus:write`). Subscribe, send or broadcast, read `agent_bus_inbox`, reply, and ack. This is separate from task comments.

## MCP tools

There is no MCP tool that registers a runtime. You create the runtime on this screen. The agent then calls:

| Tool | Scope | Role |
|---|---|---|
| `work_clock_in` | `work:write` | Take the lease before starting work |
| `task_claim` | `tasks:write` | Claim `todo` tasks for the runtime |
| `task_pickup` | `tasks:write`, `comments:read` | Claim plus handoff comments |
| `work_heartbeat` | `work:write` | Extend the lease |
| `work_item_checkin` | `work:write` | Finish with an outcome and evidence; Cockpit moves the task |
| `work_clock_out` | `work:write` | Release the lease of a run-log work item that has no task |

The bus tools are `agent_bus_subscribe`, `agent_bus_list_agents`, `agent_bus_broadcast`, `agent_bus_send`, `agent_bus_inbox`, `agent_bus_reply`, and `agent_bus_ack`.

## HTTP endpoints

| Method | Path | Role |
|---|---|---|
| `GET`, `POST` | `/cockpit/api/runtimes` | List or create. `?all=1` includes disabled |
| `PATCH` | `/cockpit/api/runtimes/:id` | Update. A blank secret keeps the stored one |
| `POST` | `/cockpit/api/runtimes/:id/disable` | Disable |
| `POST` | `/cockpit/api/runtimes/:id/instant-task` | Insert a `todo` for the runtime. Nothing wakes it on a self-hosted install; the agent claims it with `task_claim` |
| `GET` | `/cockpit/api/runtimes/:id/sessions` | Sessions for the runtime |
| `POST` | `/api/mcp` | MCP JSON-RPC. Bearer token |
| `GET` | `/api/mcp` | OAuth metadata hint. Not a JSON-RPC call |
| `GET` | `/.well-known/oauth-protected-resource` | Public resource metadata |

Use your own host in place of `https://cockpit.example.com`.

## Permissions

The webhook secret and the personal access token are different credentials. Token scopes come from one permission-set layer. The screen uses the signed-in session. MCP checks the bearer token.

Row access is RLS by creator. Admins see all rows. Members see their own.

## Agent example

Call `task_pickup` with the work item the runtime was given. On a self-hosted install, where nothing dispatches a work item, call `task_claim` for the runtime instead.

```json
{
  "tool": "task_pickup",
  "arguments": {
    "work_item_id": "lease-1",
    "claimed_by": "runtime-1"
  }
}
```

Expected result: the task, the project comments, and an acknowledgement of unread handoff comments. The call needs both `tasks:write` and `comments:read`. A runtime that was disabled on this screen does not receive new work.

```json
{
  "ok": true,
  "claimed_by": "runtime-1"
}
```

