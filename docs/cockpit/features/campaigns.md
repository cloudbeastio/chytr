---
title: Campaigns
description: The motions that group members, products, and ICP profiles, how to add people, and what stops an add.
keywords: campaigns, motions, members, add contacts, sibling campaign, relationship, outbound, campaign_list, campaign_member_add
section: features
order: 7
status: published
unlisted: false
---

# Campaigns

## What it does

Campaigns group a sales motion so members, products, and the ICP you are aiming at stay on one record.

Open **Campaigns** (`/campaigns`). `campaign_type` is `outbound_marketing` or `internal_initiative`. Status is `draft`, `active`, `paused`, `completed`, or `archived`. People on the motion, and the intake queue, are on [Pipeline](/docs/cockpit/features/pipeline). Deals that belong to the motion are on [Deals](/docs/cockpit/features/deals).

The list only calls the session API. A signed-in person can create a campaign and add people to it. Agents change membership, products, and ICP with the tools below.

## Add people to a campaign

You can add contacts that are already in Cockpit. Adding sends nothing.

From the campaign:

1. Open the campaign. Under **Members**, select **Add contacts**.
2. Search by name, email, or company, and tick the people you want.
3. Select **Add contact**. With more than one person ticked, the button shows the number, such as **Add 3 contacts**.

From one person: open the contact, and under **Campaigns** select **Add to campaign**. Completed and archived campaigns are not in that list.

New members start with the status `targeted`. Each person gets a result of their own, so one refusal does not stop the rest:

| Result | Meaning |
|---|---|
| **added** | On the campaign |
| A status, such as **targeted** or **disqualified** | Was already on the campaign. Nothing changed |
| **not added** | Refused. The reason is next to it |

When the reason is the person's or the company's [relationship](/docs/cockpit/features/contacts#relationship), there is a button to add that one person anyway. Cockpit records who did it and when.

To add a company instead of a person, an agent calls `campaign_member_add` with `account_id`.

## One campaign per company

Two campaigns that aim at the same companies can end up contacting one company twice. You can name them as siblings. Someone whose company already has a member on a sibling is then refused, with "Someone at this company is already on a sibling campaign."

This is off until you name the siblings, and there is no screen for it. An agent sets it with `entity_field_write`. The second [agent example](#agent-example) below has the call. Set it on both campaigns, so that it works in both directions.

- The write replaces all of the campaign's `metadata`. A newsletter campaign keeps its Resend segment there, so do not use this on one. The reply holds the `previous` value, which you can write back.
- Anyone from the company on the sibling counts, disqualified members too.
- People who are already on both campaigns stay.
- There is no button to add someone anyway. An agent can send `dual_membership_opt_in` as `true`.
- It also switches on a check for duplicate accounts. If another account has the same company name or domain, the add is refused with "Someone at this company is already on this campaign", even when nobody is. [Merge](/docs/cockpit/features/accounts#link-or-merge) the two accounts first.

## Newsletter campaigns

A campaign with a Resend segment is a newsletter campaign. Its page shows a **Sending list**: where each member stands with that segment, the reason when someone was skipped or failed, and the totals. New members are copied to the segment by a background job. People who were members before v0.1.9 are not; pick them and choose **Add to sending list**. Only a signed-in person can do that.

**Check against Resend** compares the page with the segment and changes nothing in Resend. The setup and the rules for opt-outs are on the Newsletter setup page of the self-host docs.

## MCP tools

| Tool | Scope | Role |
|---|---|---|
| `campaign_list` | `campaigns:read` | List campaigns |
| `campaign_members_list` | `campaigns:read` | Members of one campaign |
| `campaign_member_add` | `campaigns:write` | Add a contact or an account. `relationship_override` and `dual_membership_opt_in` pass a refusal |
| `entity_field_write` | `graph:write` | Name sibling campaigns, in `metadata` |
| `campaign_member_update` | `campaigns:write` | Change member status and merge SDR metadata |
| `campaign_products_list` | `campaigns:read` | Products linked to the campaign |
| `campaign_product_link` | `campaigns:write` | Link or unlink a product |
| `campaign_icp_set` | `campaigns:write` | Attach ICP profiles |

`campaign_member_update` merges `metadata_sdr`. It does not replace that object blindly.

## HTTP endpoints

| Method | Path | Role |
|---|---|---|
| `GET` | `/cockpit/api/campaigns` | List on this screen |
| `GET`, `POST`, `PATCH` | `/cockpit/api/campaigns/:id/sending-list` | Members and their place on the Resend segment, add members, set the segment id (admin) |
| `POST` | `/cockpit/api/campaigns/:id/sending-list/check` | Compare with the segment. Read-only in Resend |
| `POST` | `/cockpit/api/campaign-members` | Add contacts. Body: `campaign_id` and `contact_ids` |
| `GET` | `/cockpit/api/campaigns/:id/member-candidates` | Search contacts to add. `?q=` |
| `GET` | `/cockpit/api/contacts/:id/campaign-options` | Campaigns a contact can be added to |
| `POST` | `/cockpit/api/entities/campaigns` | Create from a signed-in session |
| `GET`, `PATCH`, `DELETE` | `/cockpit/api/entities/campaigns/:id` | Drawer read, update, delete |
| `GET`, `POST` | `/cockpit/api/campaigns/:id/products` | Products on the campaign |
| `DELETE` | `/cockpit/api/campaigns/:id/products/:productId` | Unlink a product |

## Permissions

Token scopes come from one permission-set layer. Reads need `campaigns:read`. Membership, product, and ICP writes need `campaigns:write`. The screen uses the signed-in session.

Row access is RLS by creator. Admins see all rows. Members see their own.

## Agent example

Call `campaign_member_add` with the campaign and either a contact or an account, not both as a guess.

```json
{
  "tool": "campaign_member_add",
  "arguments": {
    "campaign_id": "campaign-1",
    "contact_id": "contact-1"
  }
}
```

Expected result: the `id` of the member row. Adding the same contact again with this tool returns an error and changes nothing.

When the add is refused, nothing is saved and the answer says why:

```json
{
  "skipped": true,
  "verdict": "skipped_relationship",
  "reason": "relationship=warm",
  "relationship_level": "contact"
}
```

For a sibling campaign, the `verdict` is `skipped_sibling_campaign`.

Name a sibling campaign with `entity_field_write`. Repeat it on the other campaign with the ids swapped.

```json
{
  "tool": "entity_field_write",
  "arguments": {
    "table": "campaigns",
    "id": "campaign-1",
    "field": "metadata",
    "value": { "sdr": { "sibling_campaign_ids": ["campaign-2"] } }
  }
}
```

Expected result: `applied` is true, with the `previous` metadata.
