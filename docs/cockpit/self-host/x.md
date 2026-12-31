---
title: X setup
description: Connect an X account to a self-hosted install, schedule approved posts, and let agents read X.
keywords: x, oauth, post, schedule, credits, developer, publisher
section: self-host
order: 9
status: published
unlisted: true
---

# X setup

> **Pre-release.** The local install is verified through the first task on a clean stack: `supabase start`, `node scripts/setup.mjs` (asks for the first admin's email), sign in, and `task_create` from the session and over MCP. The hosted Supabase path (`supabase link`, `db push`, `functions deploy`) is not rehearsed; report anything that does not match these steps.

An agent drafts a post. You approve it in Approvals. It goes out at the time on the card. Agents can also search X and read your timeline and mentions. You need an X developer account with credits, and an admin sign-in on the install.

## Who does what

| Role | Can do |
|---|---|
| Person only | Create the app. Buy credits. Paste the client ID and secret in Integrations. Sign in to X. Approve each post. Set the daily limit. Turn the job on. |
| Agent | Explain the steps. Draft a post. Ask for approval. Ask for the job to be turned on. Check the result. An agent cannot approve a post, not even one connected with an admin's sign-in. |

Never paste the client secret into a chat, a task, or a comment.

## Create the app

1. Open the [developer.x.com](https://developer.x.com) console. Create a project and an app.
2. Under **User authentication settings**, choose app type **Web App, Automated App or Bot**. This is a confidential client.
3. Set the permission to **Read and write**. With Read only, posting fails.
4. Set **Callback URI** to the redirect address Cockpit shows under Integrations next to X. X compares it character by character. See the next section.
5. Set **Website URL** to any address of yours.
6. Copy the **OAuth 2.0 Client ID** and **Client Secret**. Do not copy the API key.

## The redirect address

In Cockpit, open Integrations, then the arrow next to X. **Redirect address** shows the exact address, with a Copy button.

- Local stack on default ports: `http://127.0.0.1:54321/functions/v1/oauth-integrations`
- Hosted: `https://<your-project-ref>.supabase.co/functions/v1/oauth-integrations`

`127.0.0.1` and `localhost` are different addresses to X.

## Connect

1. In Cockpit, open Integrations. At the bottom, under **Shared settings**, open **OAuth signing** and choose **Generate**. You do not need to copy the value. Do this once per install.
2. Open X and save the client ID, then the client secret.
3. Choose **Add account**, then **Continue with X**. Approve on X's screen. X asks for reading, posting, uploading media, bookmarks and likes.
4. The account is listed under Integrations.

## Cost

X charges per request from credits you buy up front. Prices on X's [price page](https://docs.x.com/x-api/getting-started/pricing), read 2026-12-30:

| Action | Price |
|---|---|
| Creating a post | $0.015 |
| Creating a post with a link | $0.20 |
| Reading a post | $0.005 each |
| Reading a user | $0.01 each |

Prices can change. When credits run out, X refuses the request and the post is marked failed. You can also set a spending limit in X's console.

## Daily limit

A new install allows 10 posts a day, for all X accounts together. Change the number under Integrations, X.

- Each thread reply and repost counts as one.
- The day follows the time zone on the Agents screen. It is UTC until you change it.
- Set the limit to 0 to stop posting.
- Posts over the limit wait until midnight or until you raise the limit. One card tells you.
- A thread starts only when the day has room for all of it.

## Turn posting on

The job `x-publisher-tick` starts off. Every 5 minutes it looks for approved posts that are due, so a post goes out within about 5 minutes after its set time.

Open [Queues](/docs/cockpit/features/queues#background-jobs-on-a-self-hosted-install), find **X posts** and choose **Resume**. Or let an agent call `background_job_propose` with `x-publisher-tick` and approve its card.

## Schedule a post

The agent does steps 1 to 3 and you do step 4. The agent needs a [token](/docs/cockpit/features/api-keys) with `campaigns:write` and `approvals:write`.

1. `content_item_draft` with `content_type` set to `x_post`, a `title` and the text in `body`. For a thread, draft each reply with `post_kind` set to `thread_reply` and `parent_item_id` set to the first post.
2. `content_item_request_approval` with the `item_id` and `scheduled_for`, a time with its time zone. If something is missing, the answer lists it and no card is made.
3. The card appears in Approvals. One card covers a whole thread.
4. Read the text and the time, then approve or reject. Nothing is sent without an approval. Changing the text after that withdraws the approval.

The post must fit in 280 characters as X counts them: a link counts as 23, an emoji as 2. A longer post is refused, never cut. A post takes up to 4 images of 5 MB, or one GIF or video of 15 MB. Put the file in place with `marketing_media_publish`.

## Read X from an agent

The X read tools are a second MCP server, next to the main one:

- Local stack on default ports: `http://127.0.0.1:54321/functions/v1/mcp-x`
- Hosted: `https://<your-project-ref>.supabase.co/functions/v1/mcp-x`

Send a token with the scope `marketing:x:read` as `Authorization: Bearer <token>`. The tools use the X accounts of the person who made the token. They read only and cannot post.

```json
{ "jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": { "name": "x_search_recent", "arguments": { "query": "self-hosted crm" } } }
```

With one connected account you do not name it. With several, the tool lists them and asks which one; pass its `label` or `connection_id`. The tools are in [MCP tools](/docs/cockpit/reference/mcp-tools#x). X charges for each post and user it returns.

## Check it

Under Integrations, open the arrow next to X. It shows whether posting is on, how many posts were used today, how many approved posts are waiting, the last post and the last error. A posted item is **published** on the [Content](/docs/cockpit/features/content) board, with its link.

## When something is wrong

| Message | Do this |
|---|---|
| "Posting is switched off." | Turn on `x-publisher-tick` under Queues. |
| "X posts reached the daily limit" | Wait until midnight, or raise the limit under Integrations, X. |
| `x_402`, no credits left | Buy credits in the X developer console, then ask for approval again. |
| `x_403` | X refused the post. X refuses text you already posted. It also answers this when the app has no write permission: set **Read and write**, then connect the account again. |
| `auth_400` or `auth_401` | X ended the sign-in. Disconnect the account and add it again. |
| `rate_limited` | Nothing to do. That account's posts wait as long as X asked. |
| `no_answer` or `interrupted` | X did not confirm the post, so it may be on X. Look at the account first. Ask for approval again only if it is not there. |
| `not_sent` | The approval no longer matched the post. Ask for approval again. |
| A reply in a thread stays scheduled | It waits for the first post. Fix that one, or cancel the reply. |
| "OAuth signing is not set up." | Do step 1 of Connect. |
