---
title: Content
description: Every newsletter, post and article with its status, and how an agent drafts one that a person approves.
keywords: marketing content, content calendar, newsletter, unsubscribe, channels, status, read-only
section: features
order: 11
status: published
unlisted: false
---

# Content

## What it does

Content shows every marketing piece and where it sits, so you can see what is drafted, waiting for you, scheduled or published.

Open **Content** (`/marketing-content`). The board is read-only. Filter by status, type, channel, and a date window. Statuses include `planned`, `drafted`, `review`, `scheduled`, `publishing`, `published`, `failed`, and `cancelled`. Opening a row uses the entity drawer. There is no New button: an agent drafts newsletters and X posts with the tools below. Assets you upload as files are a different object on [Assets](/docs/cockpit/features/assets).

## From draft to sent

1. An agent drafts an item. Status `drafted`. Nothing is sent.
2. The agent asks for approval with a send time. Status `review`. A card in Approvals shows the text, who gets it and the time.
3. A signed-in admin approves. Status `scheduled`. Rejecting puts the item back to `drafted`. An agent cannot approve, also not one connected over OAuth.
4. A background job sends it after that time. Status `published`, or `failed` with the reason.

The approval covers exactly what the card shows. If the text, the audience or the time changes, it no longer counts and the item cannot be sent. The database checks this, so it holds for every way of writing the item.

An X post needs a connected X account; see the X setup page of the self-host docs. For a thread, one card covers every post, and they go out in the order they were drafted.

### Newsletters

On a new install newsletters are switched off, and nothing can go out until you set them up. `newsletter_setup_status` lists what is missing. The steps are on the Newsletter setup page of the self-host docs.

- **Two jobs start off.** `resend-publisher-tick` sends approved issues. `newsletter-list-sync-tick` copies campaign members to the sending list. Turn them on under [Queues](/docs/cockpit/features/queues), or an agent asks with `background_job_propose` and an admin approves.
- **Test first.** A new draft goes to your test recipient only. An issue for the whole list is refused until one test was sent.
- **Asking too early.** While a setting is missing, `content_item_request_approval` answers `not_ready` with the list, and makes no card.
- **Sign-ups.** Your website can add people who agreed to the newsletter. They join the default newsletter campaign.
- **Unsubscribes.** Someone who unsubscribes, bounces or complains is marked on their contact and left out of every newsletter list. This needs the Resend webhook.

## MCP tools

| Tool | Scope | Role |
|---|---|---|
| `content_item_draft` | `campaigns:write` | Draft a newsletter issue or an X post |
| `content_item_update` | `campaigns:write` | Change one that was not sent |
| `content_item_request_approval` | `approvals:write` | Ask a person to approve it for a time |
| `content_item_cancel` | `campaigns:write` | Cancel one that was not sent |
| `content_items_list` | `campaigns:read` | Status, send time, last error, latest card |
| `newsletter_setup_status` | `work:read` | What a newsletter still needs |

## HTTP endpoints

| Method | Path | Role |
|---|---|---|
| `GET` | `/cockpit/api/marketing-content` | Paged list. This route is GET only |

Query parameters the screen sends: `status` and `type` as comma-separated lists, `channel`, `after`, `before`, `limit`, and `offset`. The body is `{ "ok": true, "items": [...], "has_more": true|false }`.

## Permissions

Content is for admins, on the screen and over MCP. A member sees an empty board, and a member's token gets `not_allowed`.

## Agent example

```json
{
  "tool": "content_item_draft",
  "arguments": {
    "content_type": "newsletter",
    "title": "January news",
    "body": "Hello from Acme.",
    "send_to": "me"
  }
}
```

Expected result: a draft, and the list of settings that still block sending. An empty list means the agent can ask for approval.

```json
{
  "ok": true,
  "item_id": "item-1",
  "status": "drafted",
  "missing": []
}
```
