---
title: Contacts
description: People on accounts, one person with several addresses, the relationship label, and how an agent proposes a contact.
keywords: contacts, people, crm, identities, merge, duplicate, relationship, cold outreach, contact_intake, approval_create, notes
section: features
order: 24
status: published
unlisted: false
---

# Contacts

## What it does

Contacts keep the people you work with on the company they belong to, so a name in a meeting can become a real record only after you accept it.

Open **Contacts** (`/contacts`). The list and the drawer only call the session API. A signed-in person can create a contact. An agent proposes one with `approval_create` and waits. A single first name with no email and no account is not a confirmed person. Allowed fields are in [Entity fields](/docs/cockpit/reference/entity-fields). Send `full_name`, not `name`.

`contact_intake` is the direct write for an intake payload that already has an email and a company. It is not a shortcut around a fuzzy name.

When someone unsubscribes from your newsletter, their address bounces or they mark an issue as spam, the contact page shows a **Newsletter opt-out** with the date. It cannot be edited, and the person cannot be added to a newsletter list while it is there. Other campaigns do not check it. See the Newsletter setup page of the self-host docs.

## One person with several addresses

A contact has room for one **Email**. Someone with a second address, such as an old or private one, can end up in the list as two contacts. Merge the two.

1. Tell your agent which contact to keep and which one to fold into it.
2. The agent files a card. The second [agent example](#agent-example) below has the call.
3. Open **Inbox**, check that the right contact survives, and approve the card.

The contact you keep then has an **Identities** section with every address. The one you kept is marked **master** and the other **merged**. Select an address to open that record. The merged contact leaves the list, and its tasks, notes, activities, and campaign memberships move to the one you kept. Its address becomes an alias.

There is no undo. Merge only when you are sure it is one person.

Known gap: **Merge…** in the drawer is refused on a new install, because the screen is not registered to file cards. Use an agent, as above.

Known gap: creating a contact by hand with a merged address is not stopped. You get a new, separate contact.

## Relationship

**Relationship** says how you know someone, and it keeps people you know out of cold outreach.

| Value | Added to a campaign without a question |
|---|---|
| **Cold** (default) | Yes |
| **Warm**, **Partner**, **Customer**, **Personal** | No |

To set it, open the contact, select **Edit**, choose a **Relationship**, write a **Relationship note** if it helps, and select **Save**. Anything except Cold then shows as a label at the top of the drawer. An agent sets it with `entity_field_write`.

An [account](/docs/cockpit/features/accounts#relationship) has the same field. The contact's own label counts first. If the contact has none, the account's label counts for everyone there. A contact has its own label as soon as someone changes the value or writes a note, even when the value stays Cold. So to allow one person at a partner company, leave that person on Cold and write a note, such as "Agreed to hear from us".

### What it blocks

- **Adding the person to a campaign.** The add is refused with the reason. A person can choose [Add anyway](/docs/cockpit/features/campaigns#add-people-to-a-campaign). An agent can send `relationship_override` with a reason. Both are recorded on the member.
- **Campaigns they are already on.** When you set the label, memberships with the status `targeted` or `contacted` change to `disqualified` at once. A label on an account does this for everyone there without a label of their own.

Going back to Cold does not undo that: the members stay disqualified. Members added with an override, and people who signed up for a newsletter themselves, are not changed.

The label works on campaign membership only. It does not stop an email that you or an agent sends in another way.

## MCP tools

| Tool | Scope | Role |
|---|---|---|
| `approval_create` | `approvals:write` | Propose a person (`table` `contacts`, type `graph_entity_create`) or a merge (`graph_entity_merge`) |
| `contact_intake` | `contacts:write`, `accounts:write` | Create a contact and account from an intake payload that includes `email` |
| `entity_field_write` | `graph:write` | Write one field through provenance, `relationship` included |
| `entity_get` | none (token still required) | Full card by search-entity id |
| `entity_state_get` | none (token still required) | Read `agent_state` |
| `entity_state_set` | `contacts:write` | Replace `agent_state` |
| `entity_state_patch` | `contacts:write` | Shallow-merge `agent_state` |
| `entity_note_add` | `notes:write` | Append a note |
| `entity_notes_list` | `notes:read` | Recent notes |
| `scorecard_get` | `contacts:read` | Latest scorecard when `record_table` is `contacts` |
| `mention_add` | `mentions:write`, `activities:write` | Link an activity to this person |

Do not call MCP `entity_create`. It returns deprecated and writes nothing.

## HTTP endpoints

| Method | Path | Role |
|---|---|---|
| `GET` | `/cockpit/api/contacts` | List |
| `POST` | `/cockpit/api/entities/contacts` | Create from a signed-in session. Provenance source is `human` |
| `GET`, `PATCH`, `DELETE` | `/cockpit/api/entities/contacts/:id` | Drawer read, update, delete |
| `POST` | `/cockpit/api/entities/contacts/:id/merge` | File a merge card. Refused on a new install, see [One person with several addresses](#one-person-with-several-addresses) |

A duplicate email on create returns a conflict and names the contact that already holds it. An address that was merged into another contact does not count. The second row is not inserted.

## Permissions

Token scopes come from one permission-set layer. Reads need `contacts:read`. Intake needs both `contacts:write` and `accounts:write`. Proposals need `approvals:write`.

Row access is RLS by creator. Admins see all rows. Members see their own.

## Agent example

Call `approval_create` for a person you are not ready to treat as confirmed.

```json
{
  "tool": "approval_create",
  "arguments": {
    "item_type": "graph_entity_create",
    "title": "Create contact: Jane Example",
    "table": "contacts",
    "fields": {
      "full_name": "Jane Example",
      "title": "VP Operations",
      "lifecycle_stage": "lead"
    }
  }
}
```

Expected result: a pending card. No contact row until a person approves it. `lifecycle_stage` `prospect` is stored as `lead`.

```json
{
  "status": "pending",
  "item_type": "graph_entity_create",
  "title": "Create contact: Jane Example"
}
```

Propose a merge with `approval_create`. `on_approve` must be an object, not a list.

```json
{
  "tool": "approval_create",
  "arguments": {
    "item_type": "graph_entity_merge",
    "item_id": "contact-to-remove",
    "title": "Merge two records for Ana Silva",
    "summary": "The same person with two addresses.",
    "on_approve": { "kind": "entity_merge" },
    "metadata": {
      "merge_decision": {
        "record_table": "contacts",
        "winner_id": "contact-to-keep",
        "loser_id": "contact-to-remove"
      },
      "match_evidence": { "note": "Same name and phone number" },
      "irac": {
        "issue": "Are these two contacts one person?",
        "rules": ["A person confirms every merge"],
        "analysis": ["The signature in both mailboxes has the same phone number"],
        "conclusion": "Merge, and keep the work address"
      }
    }
  }
}
```

Expected result: the id of a pending card. Nothing merges until a person approves it.

Set a relationship with `entity_field_write`.

```json
{
  "tool": "entity_field_write",
  "arguments": {
    "table": "contacts",
    "id": "contact-1",
    "field": "relationship",
    "value": "partner"
  }
}
```

Expected result: `applied` is true, with the `previous` value.
