---
title: Approvals
description: How agent cards work, how the queue is ordered, and how to decide a card.
keywords: approvals, inbox, review, waiting, history, focus, keyboard, ranking, question cards, voice, on_approve, approval_create, approval_resolve, approval_rank_set
section: features
order: 4
status: published
unlisted: false
---

# Approvals

## What it does

Approvals give you one queue for every proposal an agent files, so the database applies a change only when you accept it.

Approvals are the decision queue. An agent, a workflow, or an ingest job inserts a `pending` row. You resolve it. The database runs the card's `on_approve` action only when the status becomes `approved`.

Open **Inbox** in the rail, or **Approvals** on the old sidebar (`/approvals`). The queue is on the left and the open card is on the right. `/deck` opens the same page in [Focus mode](#focus-mode-and-keyboard).

## Review, Waiting and History

| Tab | What it lists |
|---|---|
| **Review** | Cards you can decide now, with a count. This is the default tab |
| **Waiting** | Unranked cards that wait for another card or task to finish first, with a count. See [Cards that wait](#cards-that-wait) |
| **History** (clock icon) | Past decisions, newest first, grouped by day. Read only |

Search, desk and domain filters work on every tab. **Refresh** reloads the page's cards. On a phone these filters are behind a **Filter** button, which shows how many are active.

Review and Waiting also have an approval type filter above the queue. It starts at **All types** and lists each type in the queue with its count. On a phone it sits above the queue, not behind the **Filter** button.

History shows the 10 most recent decisions. Type a search to look through older ones, up to 500 for each of the three outcomes. The outcome filter has **Approved / started**, **Kept in backlog / dismissed** and **Rejected / cancelled**. Select a row to read the note, the summary and the reasoning.

A link to one card is `/approvals?approval=<id>`. If the card is already decided, the link opens it in History.

## Decide a card

The open card shows what each button will do, what the card waits for or unblocks, and the text. Below that are sections you can open, such as **Reasoning**, **Related records**, **Linked task** and **Recent activity**. The note box is optional. The note is saved with your decision.

| Card | Accept | Refuse | Close the card only |
|---|---|---|---|
| Start a task (`task_promote`) | **Start task** | **Cancel task**. Asks first, then cancels the task | **Keep in backlog** |
| Close a task (`task_close_ack`) | **Merge & close**, or **Close task** when there is no pull request left to merge. Asks first | **Send back**. The task returns to `doing` | **Dismiss** |
| Merge two records | Choose the record to keep, in the card | **Reject** | **Dismiss** |
| Question with answers | One button per answer | **Reject** | **Dismiss** |
| Any other card | **Approve** | **Reject** | **Dismiss** |

**Keep in backlog** and **Dismiss** close the card and leave the linked task or record as it is. One exception: if you dismiss a card that sends a newsletter or an X post, the item goes back to being a draft. **Skip** moves to the next card and decides nothing.

Known gap: after **Cancel task**, a message can say the approval "was no longer pending". The task is cancelled and the card is rejected. Select **Refresh** to clear the card from the queue.

### Several cards at once

Tick cards in the queue, or tick the box above it to select every card shown. Then use **Approve** or **Reject**, with one optional note for all of them. Cockpit asks you to confirm when you select more than one.

Bulk approve leaves these cards in the queue, so decide each one on its own: close cards, merge cards, question cards with answers, and cards that wait for something or whose predecessor was rejected or cancelled. Bulk approve starts the task of every start card you selected, and bulk reject cancels it.

## Focus mode and keyboard

**Focus** hides the queue and shows one card. **Show queue** brings the queue back. The button is on wide screens only, and your browser remembers the choice.

| Key | Action |
|---|---|
| `j` or Down | Next card |
| `k` or Up | Previous card |
| `f` | Focus on or off |
| Esc | Leave Focus |

No key approves or rejects a card. The keys do nothing while you type in a field. On a phone, swipe left or right on the open card to move between cards. A swipe never decides.

## The order of the queue

With no ranking, a card that other cards wait for comes first. After that the order is priority, due date and age.

An agent can set the order with `approval_rank_set`. It gives each card a tier, an optional rank inside the tier, and an optional one-line reason, which the card shows.

| Tier | On the card | Place in the queue |
|---|---|---|
| `do_now` | **Do now** | First |
| `today` | **Today** | After Do now |
| `backlog` | **Backlog** | After Today |
| `hold` | **Hold** | Last, below the cards with no rank |

A line above the queue names the agent that ranked it and when, in Pacific time. A card created after that shows **New since review**. A card that was already there and that the agent did not rank shows **Not yet reviewed**. Both sit after the ranked cards and above Hold.

Nothing ranks cards on a new install. Ask an agent to do it, or give one a [routine](/docs/cockpit/features/routines). You cannot set the order on the screen. A rank only changes the order. It never decides a card, and the Backlog tier is not the **Keep in backlog** button.

## Cards that wait

An agent can make a card wait for other cards or tasks. It passes their ids in `after` when it calls `approval_create` or `task_request_promote`.

- An unranked card that waits is in the **Waiting** tab. If an agent ranked it, it stays in **Review** with a lock.
- When everything it waits for is done, the card moves to **Review**.
- If something it waits for was rejected or cancelled, the card moves to **Review** with a warning.

If you approve a card too early, Cockpit refuses and lists what it waits for. **Approve anyway** overrides that on a start card.

Known gap: **Approve anyway** fails with "has no owner" on a card an agent filed with `approval_create`, and the card stays pending. Finish what it waits for first. If that was rejected or cancelled, reject the card and ask the agent to file it again without `after`.

## Question cards

An agent can ask you something with `item_type` `cockpit_question`. With a list of answers in `metadata.options`, the card shows one button per answer.

```json
{
  "item_type": "cockpit_question",
  "title": "Which day should the report go out?",
  "summary": "The report is ready.",
  "work_item_id": "<the work item the agent is on>",
  "metadata": { "options": ["Monday", "Friday"] }
}
```

Select an answer to approve the card. Cockpit saves it at the start of the decision note as `selected: Friday`, then any note you typed. The agent reads it with `approval_list`, from `decision_notes` or `metadata.selected_option`.

With no options, the card has the normal **Approve** button. Write your answer in the note.

`work_item_id` puts the work item and the agent's session on the card. Without it, or when the work item has no session recorded, the card says **origin missing**. You can still answer it. Question cards are not human-only, so an agent whose token has `approvals:write` can also resolve one.

## Ask or talk about a card

With [the New UI](/docs/cockpit/features/new-ui) on, two icons sit at the right end of the button row.

| Icon | What it does | What it needs |
|---|---|---|
| **Ask Goose about this approval** | Opens a text chat about the card | An Anthropic key in **Organization → Administration → Integrations** |
| **Talk to Goose about this approval** | Starts a live voice call about the card | An xAI key in the app's environment as `XAI_API_KEY`, and permission to use your microphone |

Restart the app after you set `XAI_API_KEY`. xAI bills your account for calls. Without the key, the call ends with "voice not configured".

Neither one can approve or reject a card. With the New UI off, the card has **Ask about this card** instead, which is text only.

## By desk

Other screens also show approvals for one desk (project) or one task.

- **Dash** has a bar chart, **Approvals by desk**. Each bar is a desk, split into **Approved**, **Backlog**, **Rejected** and **Open**. Select a colored part, beside its number, to open the Approvals page with that desk and status filtered. **Open** goes to Review and the others go to History. The chart does not list cards or decide them.
- **A desk's drawer** lists that desk's cards. On the desk's page, select **Quick view in drawer**, then **Agent tools**, then **Approvals** under **Desk tools**. **Open Approvals** has an **Open / All** switch. Pending rows have **Approve** and **Reject** buttons, which decide without asking first. Approving a close card here merges the linked pull request, and rejecting a start card cancels its task. See [GitHub](/docs/cockpit/features/github).
- **A task's drawer** lists the cards linked to that task under **Details**. When a decision is waiting, **Actions** has **Open decision**. The task drawer has no **Approve** or **Reject** button of its own. Both links open the card in its own drawer, which does.

In a card's own drawer, **Reject** on a start card closes the card and leaves the task in the backlog. To cancel the task, use **Cancel task** on the Approvals page.

What you can decide follows [What a member can see](/docs/cockpit/features/users#what-a-member-can-see).

## Statuses

| Status | Meaning |
|---|---|
| `pending` | Waiting |
| `approved` | Accepted. `on_approve` has run, or has recorded its result |
| `rejected` | Declined. `on_approve` does not run |
| `deferred` | Set aside by an agent or a tool. The Approvals page does not set it |
| `expired` | No longer actionable |
| `delegated` | Handed to someone else |

The Cockpit buttons set `approved` or `rejected`. **Keep in backlog** and **Dismiss** also store `rejected`, marked as a dismissal, so History lists them apart and nothing is cancelled. Other statuses exist on the row for agents and for bulk tools.

An approve must be attributed. A session in Cockpit, or `resolve_approval` from a token, stamps who decided. A raw update that sets `approved` with no actor is refused.

## What approve does

`on_approve.kind` selects the action. The kinds you will see on entity cards:

| Kind | Effect |
|---|---|
| `entity_create` | Insert one row in `accounts`, `contacts`, `deals`, `projects`, `campaigns`, or `territories` |
| `entity_update` | Write the listed fields and record who changed them |
| `entity_merge` | Merge the loser into the keeper. Needs the merge decision on the card |
| `entity_alias_add` | Add an alias |
| `task_status` | Move the linked tasks from one status to another |
| `row_status` | Flip an allow-listed marketing or campaign-member status |
| `enqueue` | Send a job to an allow-listed queue |

Duplicate protection on create skips the insert when the slug or domain is already present. Keys that are not in the entity shape are dropped. Shapes are editable under **Organization → Administration → Approval types** (`/settings/approvals`).

## What you send on a create card

Agents call `approval_create` (scope `approvals:write`) or include the entity on a graph check-in. For a create, send `item_type` `graph_entity_create` and either `on_approve` or `table` plus `fields`. A create card also needs two objects in `metadata`, and is refused without them: `match_evidence`, which says what you searched for and what you found, and `irac`, which is the reasoning the card shows.

A contact example, with no address on purpose:

```json
{
  "item_type": "graph_entity_create",
  "title": "Create contact: Jane Example",
  "table": "contacts",
  "fields": {
    "full_name": "Jane Example",
    "title": "VP Operations",
    "lifecycle_stage": "lead"
  },
  "metadata": {
    "match_evidence": {
      "source": "entity_match_search",
      "query": "Jane Example",
      "candidates": [],
      "verdict": "no_existing_match"
    },
    "irac": {
      "issue": "Jane Example is a new lead and is not in Cockpit yet",
      "rules": ["No contact with this name exists"],
      "analysis": ["The person asked for a call"],
      "conclusion": "Create the contact"
    }
  }
}
```

Required and allowed fields are in [Entity fields](/docs/cockpit/reference/entity-fields). Do not send `tags`, `domain_wall`, `references`, `slug`, `id`, or `owner_user_id`. Do not send `name` on a contact. Foreign keys accept an id or a slug.

`graph_entity_update` is the matching type for a field change. `project_create` is a project-shaped create.

## Human-only cards

These types stay with a person. `approval_resolve` from an agent token refuses them:

- `graph_entity_merge`
- `graph_entity_rename`
- `graph_entity_create`
- `graph_entity_alias`
- `merge_proposal`
- `stage2_identity`
- `product_create`
- `product_rename`
- `engagement_outcome_achieve`
- `workflow_cross_desk_grant`

Agents may still **propose** a create. A person approves it in Cockpit. Agents may resolve types that are not on this list, including `graph_entity_update` and extraction cards, when the token has `approvals:write`. The exception is a start card (`task_promote`): see [Task cards](#task-cards).

Fuzzy name matches are not auto-merged. The card should show the candidates. You confirm.

## Task cards

Promoting a backlog task and closing a task that has `human_approval_to_close` set both show up here (`task_promote`, `task_close_ack`). Only a signed-in person can approve a start card. They do not have to be an admin. An access token, or an app connected over OAuth, is refused and the card stays pending. Agents can still reject or defer one. Rejecting a proposed task cancels the linked task. It does not promote it. Approving a `task_close_ack` card merges the task's linked pull requests with a merge commit, then closes the task. If a pull request is not ready, the approval is refused and the card stays pending. See [GitHub](/docs/cockpit/features/github).

## Where else cards come from

Meeting and activity extraction uses this same queue. The type is `extraction.<action>`. There is no extraction screen and no second inbox. A router card's `on_approve` is `extraction_apply` (or `entity_merge` for a complete merge). Approve runs that action. A failed apply leaves the card pending. Reject applies nothing. The contract is in [Meetings and extraction](/docs/cockpit/features/meetings). Shapes for create cards are edited on [Approval types](/docs/cockpit/features/approval-types).

A workflow trigger go-live files `workflow_trigger_go_live`. Approving it is what sets `trigger_mode` to `live`. See [Workflows](/docs/cockpit/features/workflows).

## MCP tools

| Tool | Scope | Role |
|---|---|---|
| `approval_create` | `approvals:write` | File a pending card |
| `approval_list` | `approvals:read` | List cards in queue order, with what each one waits for and unblocks. Filter `status` |
| `approval_rank_set` | `approvals:write` | Set the order of pending cards: tier, rank and reason. Needs `actor_runtime_id`. Never decides a card |
| `approval_resolve` | `approvals:write` | Resolve through `resolve_approval`. A session records human. A PAT records agent. Human-only approve needs owner or admin. A start card needs a signed-in person |
| `extraction_pending` | `approvals:read` | Extraction cards in this same queue |
| `extraction_review` | `approvals:write` | Approve or reject one extraction card |

## HTTP endpoints

| Method | Path | Role |
|---|---|---|
| `GET` | `/cockpit/api/approvals` | Pending queue. `status` `approved`, `backlog` or `rejected` returns past decisions |
| `GET`, `PATCH` | `/cockpit/api/approvals/:id` | Read, or set `approved` / `rejected` |
| `POST` | `/cockpit/api/approvals/bulk` | Bulk resolve |
| `POST` | `/cockpit/api/approvals/:id/merge-approve` | Approve a merge card |
| `GET` | `/cockpit/api/approvals/:id/merge-context` | Merge context |
| `GET` | `/cockpit/api/approvals/by-desk` | Cards grouped by desk. Query `include=open` or `all`, optional `project_id` |
| `POST` | `/cockpit/api/approvals/:id/close-approve` | Approve a close card |
| `POST` | `/cockpit/api/approvals/:id/reject-cancel` | Reject and cancel the linked work |
| `POST` | `/cockpit/api/approvals/:id/backlog` | Close the card only. The Keep in backlog and Dismiss buttons |
| `GET`, `PATCH` | `/cockpit/api/approval-shapes` | Shapes. The editor is [Approval types](/docs/cockpit/features/approval-types) |

Card chat and activity helpers, same session: `POST /cockpit/api/deck/chat`, `POST /cockpit/api/deck/graph-chat`, `GET /cockpit/api/deck/context`, `GET /cockpit/api/deck/ground`, `POST /cockpit/api/deck/events`.

The screen only calls these routes. Agents use the MCP tools. Both land on the same rows.

## Permissions

Token scopes come from one permission-set layer. Listing needs `approvals:read`. Filing or resolving needs `approvals:write`. Human-only types stay with a person even when the token has that scope. A session can resolve a card it owns, or any card when `is_admin()` is true. A workspace role is not that flag.

Row access on this table is creator-based RLS. A member sees rows they own (`owner_user_id` is the signed-in user). `is_admin()` sees all rows. A personal access token with `approvals:read` can select, and `approvals:write` can insert or update, through the token scope check, including rows that person did not create. A session that sets `approved`, `rejected`, or `deferred` records that user as human. A PAT with no session records the token as agent through `resolve_approval`. A session cannot forge the agent identity.

## Agent example

Call `approval_list` for what is waiting, then `approval_resolve` only for a type that is not human-only.

```json
{
  "tool": "approval_list",
  "arguments": {
    "status": "pending",
    "limit": 10
  }
}
```

Expected result: pending cards visible to the token owner. Resolving a `graph_entity_create` with `approval_resolve` is refused. Resolving an extraction card or a `graph_entity_update` with `status` `approved` runs that card's `on_approve`. An extraction card's apply is `extraction_apply`. A failed apply leaves the card pending. `rejected` does not apply.

```json
{
  "ok": true,
  "approvals": [
    {
      "title": "Create contact: Jane Example",
      "status": "pending",
      "item_type": "graph_entity_create"
    }
  ]
}
```

