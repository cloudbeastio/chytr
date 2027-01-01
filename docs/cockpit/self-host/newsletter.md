---
title: Newsletter setup
description: Send a newsletter from a self-hosted install with your own Resend account.
keywords: newsletter, resend, segment, sending list, unsubscribe, approval
section: self-host
order: 8
status: published
unlisted: true
---

# Newsletter setup

> **Pre-release.** The local install is verified through the first task on a clean stack: `supabase start`, `node scripts/setup.mjs` (asks for the first admin's email), sign in, and `task_create` from the session and over MCP. The hosted Supabase path (`supabase link`, `db push`, `functions deploy`) is not rehearsed; report anything that does not match these steps.

chytr sends newsletters through your own Resend account. An agent can draft an issue; only a signed-in admin can approve it, and nothing is sent without that. You need a Resend account with a verified sending domain and an admin sign-in.

## Who does what

| Role | Tasks |
|---|---|
| Person | Create the Resend account, verify the domain, paste the keys in Integrations, approve cards. |
| Agent | Check what is missing with `newsletter_setup_status`, draft with `content_item_draft`, ask with `content_item_request_approval`, ask for the jobs with `background_job_propose`. |

Never paste a key into a chat, a task or a comment.

## Set it up

1. **Person:** In Resend, verify a sending domain, create an API key with full access (sending-only keys cannot manage contacts), and create a segment. Copy the segment id.
2. **Person:** Settings, Organization: fill in legal name and postal address. Every issue carries it in the footer.
3. **Person:** Create a campaign for the newsletter. On its page, under Sending list, paste the segment id.
4. **Person:** Integrations, Resend: save the API key, the From address, the test recipient (your own address) and the default newsletter campaign.
5. **Person, for unsubscribes:** In Resend add a webhook to `https://<your-project-ref>.supabase.co/functions/v1/newsletter-webhook` with the events `contact.updated`, `contact.deleted`, `email.bounced` and `email.complained`. Save its signing secret in Integrations, Resend. A local install cannot receive webhooks unless Resend can reach it.
6. **Agent:** Call `newsletter_setup_status`. `missing` must be empty.
7. **Agent:** Ask to turn on `resend-publisher-tick` (sends approved issues, every 15 minutes) and `newsletter-list-sync-tick` (copies members to the segment, every minute) with `background_job_propose`. **Person:** Approve both cards.

## Send a test first

The first newsletter goes to one address only, the test recipient. Until one was sent, an issue for the list is refused with "The first newsletter goes to your own address only."

```json
[
  { "tool": "content_item_draft", "arguments": { "content_type": "newsletter", "title": "January news", "body": "Hello from Acme.", "send_to": "me" } },
  { "tool": "content_item_request_approval", "arguments": { "item_id": "<item_id from the first call>", "scheduled_for": "2027-01-05T17:00:00Z", "reason": "Test of the newsletter setup" } }
]
```

The card shows the text, who gets it and the time. After approval it goes out within 15 minutes after that time. Then do the same with `send_to` set to `list`.

## What stops a send

- No approval.
- The text, audience or time changed after approval.
- A missing API key, From address, test recipient, postal address, campaign or segment (the message names it).
- The first newsletter for the list, when no test was sent yet.
- The time passed before anyone approved (ask for a new time).

An item that could not be sent shows as Failed on the Content screen with the reason.

## The sending list

A new member of a campaign with a segment is copied to the segment, however they were added: the campaign page, an approval card or an MCP tool. Nobody gets an email because of it. People who were members before the upgrade to v0.1.9 are not copied. They show as "Not on the sending list"; pick them on the campaign page and choose Add to sending list.

| State | Meaning |
|---|---|
| On the list | Member is in the segment. |
| Waiting | The job has not run yet, or it is off. |
| Skipped | Reason: no email, bad email, unsubscribed, bounced, complained, disqualified. |
| Failed | Resend's error is shown; add them again to retry. |
| Not on the sending list | Member is not in the segment. |

"Check against Resend" reads the segment and corrects the page. It changes nothing in Resend. Use it after you load people into Resend by hand.

Disqualifying or removing a member takes them off the segment.

## Opt-outs

When someone unsubscribes, bounces or complains, chytr records it on the campaign member and on the contact page as a newsletter opt-out. That person cannot be added to any newsletter list again, also not with Add anyway. If they sign up again on your website, an unsubscribe is cleared. A bounce or complaint is not. An unsubscribe or a spam complaint also keeps that person off cold outreach campaigns (any campaign without a Resend audience), also not with Add anyway, and takes them off cold campaigns they are on but have not replied to yet. A bounce alone does not. It works one way only: opting out of a cold campaign never changes the newsletter.

Adding someone by hand never re-subscribes them. If they unsubscribed in Resend, they stay unsubscribed and the page shows it.

## Sign-ups from your website

Your site's server posts to the `newsletter-subscribe` function with the header `x-newsletter-signup-secret` (Integrations, Resend, sign-up secret) and a JSON body with `email` and `consent` set to `true`. The person is added to the default newsletter campaign and the segment, and gets the welcome email. If Resend does not answer, the list job tries again.

## Limits

Resend allows 10 requests a second per team by default (docs read 2026-12-31). The list job makes at most 4 a second and waits when Resend says so.
