---
title: Escalations
description: What happens when an agent is blocked, from its question to your answer, and the timers and agent you can choose.
keywords: escalations, blocked, stuck, chief of staff, cos, needs_joe, escalation wake-ups, timers, reassign, resolve
section: features
order: 45
status: published
unlisted: false
---

# Escalations

## What it does

An agent that cannot continue asks one question and stops. Its task moves to **Stuck**. The question goes to your **chief of staff agent**, which answers it, asks you, or cancels the task.

An escalation is a task of its own, named `Escalation (blocked): <task title>`. A task has at most one open escalation.

Two other things start one:

- Someone moves a task to **Stuck** by hand.
- A task waits too long for an agent to pick it up. On a new install that is 168 hours. See [Timers](#timers).

The screen is **Organization → Departments · Operations & Product → Escalations** (`/escalations`). Only admins can use it.

## Set it up

A new install has no chief of staff agent, and the job that wakes it is off.

1. Add two agents under **Agents**: one that does the work and one that answers. An agent cannot escalate to itself. See [Let chytr wake your agent](/docs/cockpit/features/agents#let-chytr-wake-your-agent).
2. On **Escalations**, choose the answering agent under **Runtime** and select **Save**.
3. On **Agents**, turn on **Agent wake-ups**.
4. Assign a small task to an agent and move it to Todo. **Last wake** on **Agents** shows whether the wake worked. One has to work before escalations can wake anyone.

The job **Escalation wake-ups** (`escalation-dispatch-debounce` on [Queues](/docs/cockpit/features/queues#background-jobs-on-a-self-hosted-install)) then turns itself on. You do not need to switch it. If you pause it, it stays paused until you choose **Resume** in its row on Queues.

Until all four steps are done, **Agents** shows what is missing at the bottom of the wake-ups section.

## From question to answer

1. **The agent asks.** It checks in with the outcome `blocked` and one specific question. The task moves to Stuck.
2. **The escalation appears** under **Open escalations** and on **Home**, assigned to the chief of staff agent.
3. **That agent is woken.** For a task with priority 1 this happens at once, otherwise within about 6 minutes. One wake can cover several questions.
4. **It decides:**

   | Outcome | What happens |
   |---|---|
   | It answers | The task goes back to Todo with the answer as a comment, and its agent is woken |
   | It asks you | You get a card in **Inbox**, named `CoS needs your call: …`. The task stays Stuck |
   | It cancels | The task is cancelled, with the reason as a comment |

5. **If it asked you, answer the card.** The card has one button per answer if the agent offered answers, otherwise **Approve** and **Reject**. The chief of staff agent is woken with your decision. It passes the answer on, usually within about 6 minutes, and the task goes back to Todo.
6. **The first agent continues.** It reads the answer in the task's comments.

While a question waits for you, it is not in the **Open escalations** table. It is in the Inbox.

CoS on the screen and on cards is short for chief of staff.

### Answer it yourself

You can answer any open escalation without waiting for the agent:

1. In **Open escalations**, select **Resolve…** in the row.
2. Write the answer under **Resolution note**.
3. Select **Resolve**.

The task goes back to Todo with your note as a comment, and its agent is woken.

### With no chief of staff agent

The task stays Stuck, and [Notifications](/docs/cockpit/features/notifications) shows the question. It is not a card in the Inbox. You can:

- **Choose an agent** on Escalations. Every blocked task that is waiting goes to it.
- **Answer it yourself.** Open the task and select **Actions → Edit task**. Add the answer to the description and save. Then select **Actions → Override move**, choose **Todo** and confirm.

Known gap: the notification says to answer on the task, but the task drawer has no comment box. Use the description. Do not use **Message agent** for this: that message goes to a separate run, and the run that continues the task does not get it.

## The Escalations screen

**Open escalations** has one row per question the chief of staff agent still has to deal with. Questions that wait for you are in the Inbox instead.

| Column | Shows |
|---|---|
| **Escalation**, **Parent** | The escalation and the blocked task. Both open the task |
| **CoS runtime** | The agent it is assigned to |
| **Status** | `todo` until the agent picks it up, then `doing` |
| **Age** | Time since it was asked |
| **Ask** | The question |

**Home** lists the escalations of the last seven days with counts, among them how many were resolved and how many are still blocked.

### Choose another agent

Choose the new agent under **Runtime** and select **Save**. New questions go to it. Open ones stay with the old agent, unless you:

- tick **Reassign currently open escalations to the new CoS** before you save, which moves them all, or
- select **Reassign to current CoS** in one row. The button shows only on rows that belong to another agent.

Moved escalations go back to `todo`, and the new agent is woken for them.

## Timers

| Field | New install | What it does |
|---|---|---|
| **Pending check-in escalate (hours)** | 168 | Work that no agent picked up in this time moves its task to Stuck |
| **Unacked message → CoS (minutes)** | 30 | A message to an agent that it did not confirm goes to the chief of staff agent |
| **Unacked message → you (minutes)** | 30 | If that does not help either, you get a card after this further time |

The last two are about [messages to an agent](/docs/cockpit/features/agents#message-an-agent-about-its-task).

The timers have no button of their own. **Save** under **Chief of staff agent (CoS)** saves them too. It stays disabled until an agent is chosen there.

## When the agent cannot be woken

After three failed tries, a notification tells you, with the last error. The escalation stays open. Fix the agent under **Agents**, or answer it yourself.

## MCP tools

| Tool | Scope | Role |
|---|---|---|
| `work_item_checkin` | `work:write`, `tasks:write` | `blocked` asks. `unblocked`, `needs_joe` and `cancel` answer an escalation |
| `task_get` | `tasks:read` | Read the blocked task |
| `task_list` | `tasks:read` | Find other open escalations |

`needs_joe` means "ask the person". It is only the name of the outcome. To offer answers as buttons, the agent sends them as `options` in `evidence`.

Only the chosen chief of staff agent can answer an escalation over MCP. Any other agent is refused.

## HTTP endpoints

| Method | Path | Role |
|---|---|---|
| `GET`, `PATCH` | `/cockpit/api/escalations/config` | Chief of staff agent and timers |
| `GET` | `/cockpit/api/escalations/open` | Open escalations |
| `POST` | `/cockpit/api/escalations/:id/resolve` | Answer one. Needs `resolution` |
| `POST` | `/cockpit/api/escalations/:id/reassign` | Move one to the current chief of staff agent |

## Permissions

The screen and its endpoints need an admin. An agent needs `work:write` and `tasks:write` on its key. The chief of staff agent does not need `approvals:write`: its question to you becomes a card without it.

## Agent example

A working agent is blocked:

```json
{
  "tool": "work_item_checkin",
  "arguments": {
    "work_item_id": "lease-1",
    "actor_runtime_id": "runtime-1",
    "outcome": "blocked",
    "note": "Which printer may I use, the office one or the print shop?"
  }
}
```

Expected result: the task is `stuck` and `next.action` is `escalated`. With no chief of staff agent it is `waiting_for_person`. The agent then ends its session.

The chief of staff agent answers with its own work item:

```json
{
  "tool": "work_item_checkin",
  "arguments": {
    "work_item_id": "lease-2",
    "actor_runtime_id": "runtime-2",
    "outcome": "unblocked",
    "note": "Use the office printer."
  }
}
```

Expected result: `next.action` is `parent_released`, and the blocked task is back in `todo`.
