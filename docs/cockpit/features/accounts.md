---
title: Accounts
description: The company list, companies with two web domains, the relationship label, and account research by an agent.
keywords: accounts, companies, crm, domain, alias, merge, relationship, enrichment, research, entity_field_write, approval_create
section: features
order: 23
status: published
unlisted: false
---

# Accounts

## What it does

Accounts keep every company in one list, so a deal, a contact, and a meeting all point at the same record.

Open **Accounts** (`/accounts`). Search by name, domain, or slug. The drawer edits fields. A person signed in to Cockpit can create a row directly. An agent does not. `entity_create` on MCP is deprecated and does not insert. The agent files an approval, and a person accepts it. Allowed fields are in [Entity fields](/docs/cockpit/reference/entity-fields).

The screen only calls the session API. List, create, update, and merge go through the session API under the signed-in user, and row policies apply.

## A company with two web domains

An account has one **Domain**, and two accounts cannot have the same one. When a company uses a second domain, keep an account for each and link the second one under the main one.

1. Tell your agent which account is the main one and which one belongs under it.
2. The agent files a card. The [agent example](#agent-example) below has the call.
3. Open **Inbox**, check that the main account is the right one, and approve the card.

| After you approve | |
|---|---|
| Main account | Gets the other account's domain and name as aliases |
| Contacts and email | Stay on the account they arrived on |
| Accounts list | Still shows both accounts |
| Research | Skips the linked account |
| Relationship | Is not shared. Set it on each account |

Links are one level deep: an account that is linked under another cannot have accounts under it. Do not use the link for a parent company and its subsidiaries. There is no field for that.

Known gap: no screen shows the link, and no screen or tool removes it.

### Link or merge

Merge two accounts when they are the same company entered twice. The contacts, deals, projects, notes, and activities move to the account you keep, and the other account is removed. There is no undo.

Known gap: **Merge…** in the drawer is refused on a new install, because the screen is not registered to file cards. Ask an agent to propose the merge with `approval_create`. The call is the same as in [Contacts](/docs/cockpit/features/contacts#agent-example), with `record_table` set to `accounts`.

## Relationship

**Relationship** says how you know the company: cold, warm, partner, customer, or personal. Select **Edit** in the drawer to set it, with a note if you want one. Anything except cold keeps everyone at the company out of outreach campaigns, unless a contact has a label of their own. The rules are on [Contacts](/docs/cockpit/features/contacts#relationship).

## Account research

An agent can look up a company and fill in the empty fields. There are two ways. Neither runs on a new install until you set it up.

| | Your own agent | The Enrichment job |
|---|---|---|
| Who searches | Your agent, with its own web tools | chytr, through Exa and xAI |
| Which companies | Every account never researched, or not in the last 30 days | Companies of people on an active campaign, or with a meeting in the next 7 days |
| What it fills in | Industry, website, headquarters, employee and revenue range, summary, and notes | Industry, website, and summary. For the person: title, LinkedIn URL, and summary |
| What it needs | An API key with `accounts:read` and `graph:write` | An xAI key and an Exa key |
| Cost | Your agent's plan | Each search and model call is charged to your keys |

A value a person typed is never replaced.

### With your own agent

1. The agent calls `accounts_due_for_enrichment`. It returns the accounts to research, oldest first, and how many there are in total.
2. It researches one account.
3. It saves the result with `entity_graph_checkin`. The second [agent example](#agent-example) below has the call.

Two parts of that call matter:

- `tier` set to `exact-slug` saves the fields at once. Use it only when the agent is sure it has the right company. Without a tier the change waits as a card.
- `last_enriched_at` takes the account off the list for 30 days. Without it, the same account comes back on the next call.

The answer lists `applied_fields`, and `skipped_lower_precedence` for the values it left alone. To do this every day, give the agent a [routine](/docs/cockpit/features/routines).

### With the Enrichment job

1. Open [Integrations](/docs/cockpit/features/integrations) and save an xAI key and an Exa key.
2. Open [Queues](/docs/cockpit/features/queues), find `process-enrichment-jobs`, and choose **Resume**.

The job runs every 15 minutes and makes at most 200 Exa searches a day. It looks a person up when they join a campaign. Lookups that were waiting while the job was off start when you turn it on, and they cost money too. If the search result is about a different company, nothing is saved.

## MCP tools

| Tool | Scope | Role |
|---|---|---|
| `approval_create` | `approvals:write` | Propose a company (`item_type` `graph_entity_create`, `table` `accounts`), a link between two accounts (`graph_entity_link`), or a merge (`graph_entity_merge`) |
| `entity_field_write` | `graph:write` | Write one field through provenance |
| `accounts_due_for_enrichment` | `accounts:read` | Companies to research: never done, or more than 30 days ago |
| `entity_graph_checkin` | `graph:write` | Save the research on an account. `lane` is `account-enrich` |
| `entity_get` | none (token still required) | Full card by search-entity id |
| `entity_state_get` | none (token still required) | Read `agent_state` |
| `entity_state_set` | `accounts:write` | Replace `agent_state` |
| `entity_state_patch` | `accounts:write` | Shallow-merge `agent_state` |
| `entity_note_add` | `notes:write` | Append a note |
| `entity_notes_list` | `notes:read` | Recent notes |
| `scorecard_get` | `accounts:read` | Latest scorecard when `record_table` is `accounts` |

Do not call MCP `entity_create`. It returns deprecated and writes nothing.

## HTTP endpoints

| Method | Path | Role |
|---|---|---|
| `GET` | `/cockpit/api/accounts` | List. `?q=` searches name, domain, and slug |
| `GET` | `/cockpit/api/accounts/search` | Picker lookup |
| `POST` | `/cockpit/api/entities/accounts` | Create from a signed-in session. Provenance source is `human` |
| `GET`, `PATCH`, `DELETE` | `/cockpit/api/entities/accounts/:id` | Drawer read, update, delete |
| `POST` | `/cockpit/api/entities/accounts/:id/merge` | File a merge card. Refused on a new install, see [Link or merge](#link-or-merge) |

## Permissions

Token scopes come from one permission-set layer. Reads need `accounts:read`. Field writes from an agent need `graph:write` or `accounts:write` as the table above shows. Creates that should wait for a person use `approvals:write`.

Row access is RLS by creator. Admins see all rows. Members see their own.

## Agent example

Call `approval_create` to propose a company. Do not send `owner_user_id`, `id`, or `slug` inside `fields`.

```json
{
  "tool": "approval_create",
  "arguments": {
    "item_type": "graph_entity_create",
    "title": "Create account: Example Co",
    "table": "accounts",
    "fields": {
      "name": "Example Co",
      "domain": "example-co.invalid",
      "industry": "software"
    }
  }
}
```

Expected result: a pending approval. The account row does not exist until a person approves the card. Rejecting the card leaves the list unchanged.

```json
{
  "status": "pending",
  "item_type": "graph_entity_create",
  "title": "Create account: Example Co"
}
```

Link a second web domain with `approval_create`. A person approves the card.

```json
{
  "tool": "approval_create",
  "arguments": {
    "item_type": "graph_entity_link",
    "item_id": "second-account",
    "title": "Link Northwind Europe under Northwind",
    "summary": "One company with two web domains.",
    "on_approve": {
      "kind": "entity_link",
      "link": "account_canonical",
      "master_account_id": "main-account",
      "sub_account_id": "second-account"
    },
    "metadata": {
      "match_evidence": { "note": "Both sites name the same company" },
      "irac": {
        "issue": "Do these two accounts belong to one company?",
        "rules": ["A person confirms every link"],
        "analysis": ["Both sites name the same company in the footer"],
        "conclusion": "Link, and keep Northwind as the main account"
      }
    }
  }
}
```

Expected result: the id of a pending card. Nothing is linked until a person approves it.

Save research with `entity_graph_checkin`.

```json
{
  "tool": "entity_graph_checkin",
  "arguments": {
    "lane": "account-enrich",
    "actor": "mcp",
    "entities": [
      {
        "op": "update",
        "table": "accounts",
        "id": "account-1",
        "tier": "exact-slug",
        "fields": {
          "industry": "Office supplies",
          "website": "https://contoso.example",
          "headquarters_city": "Lisbon",
          "employee_count_range": "201-500",
          "last_enriched_at": "2027-01-04T09:00:00Z"
        }
      }
    ],
    "notes": [
      {
        "entity_table": "accounts",
        "entity_id": "account-1",
        "body": "Sells office supplies to schools. Source: the About page."
      }
    ]
  }
}
```

Expected result: the saved fields under `applied_fields`, and `notes_created` is 1. Keep `actor` as `mcp`: a name that is not registered is refused when the call has to file a card.
