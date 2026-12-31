---
title: Setup guide for agents
description: How your own agent sets up a new install with you, part by part, and tests each part.
keywords: setup, guided setup, setup_status, agent, first admin, checklist
section: self-host
order: 10
status: published
unlisted: true
---

# Setup guide for agents

> **Pre-release.** The local install is verified through the first task on a clean stack: `supabase start`, `node scripts/setup.mjs` (asks for the first admin's email), sign in, and `task_create` from the session and over MCP. The hosted Supabase path (`supabase link`, `db push`, `functions deploy`) is not rehearsed; report anything that does not match these steps.

This page is for the agent. A person can follow it too. Read it once, then work from the MCP tool `setup_status`: it shows what is missing on this install, the next step, who does it, and a link to the screen. `next` names the part to work on. Call it again after every step.

## Before the agent is connected

These pages use the default ports. If your app runs on another port than 3000, use that port in every address, the MCP address included.

`setup_status` needs an API key, and the person can only create one after they sign in. So parts 1 to 3 run from this page. From then on, use the tool.

## Rules

- Keys, tokens and passwords never go through the agent. Do not ask for one, do not accept one in chat, a task or a comment. The person pastes it on the screen, or signs in at the provider. If the person sends you a key anyway: do not use or repeat it, tell them to replace it at the provider.
- You ask, the person approves. Anything that spends money or sends something starts off. Ask for it with a card (`background_job_propose`, `agent_setup_propose`, `task_schedule_propose`). The person approves in Approvals. You cannot approve your own card.
- Do not restart anything the person shares with others, such as Docker Desktop, without asking.
- Accounts, contacts, deals and projects are always proposed as approval cards with `approval_create`, item type `graph_entity_create`, `table` and `fields`. Do not use `contact_intake` during setup: it writes without a card.
- During setup, an answer can carry `actor_warning: actor_runtime_id not declared`. Ignore it: you have no agent id yet, and the write is recorded under the person whose key you use.
- One part at a time. Say what the person has to do, with the link, then wait. Test before you go to the next part.
- Do not say a part works until `setup_status` says `on`.

## The five states

| State | Meaning | What you do |
| :--- | :--- | :--- |
| `not_set_up` | Something is missing. `who` says who does the next step | Do it, or give the person `next_step` and `url` |
| `waiting_on_you` | Needs the person | Give them `next_step` and `url` |
| `ready_to_test` | In place, not seen working yet | Do the test |
| `on` | Seen working | Move to the next part |
| `failing` | Stopped working | Read `facts`, say it plainly, fix it first |

`ready` is true when the required parts are on: first admin, background jobs, agent key. Everything else is optional. Ask the person which optional parts they want before you start them.

## 1 Install and sign in

- **Agent**: On the same computer, follow the pages [Requirements](/docs/cockpit/self-host/requirements), [Database](/docs/cockpit/self-host/database), [App](/docs/cockpit/self-host/app) and [First user](/docs/cockpit/self-host/first-user). Start the database, run `node scripts/setup.mjs --email <their address>`, build and start the app.
- **Person**: Gives their email address, signs in at `/login` with the 6-digit code.
- **Test**: They land on Home.
- **Switch on**: Nothing.

## 2 Background jobs

- **Agent**: `setup.mjs` already created them. If `setup_status` says otherwise, run `node scripts/setup.mjs --jobs-only`.
- **Person**: Nothing.
- **Test**: Wait two minutes, call `background_jobs_list`.
- **Switch on**: The free jobs start on. Jobs that cost money or send start off.

## 3 Connect your agent

- **Agent**: Gives them the scope list and the address.
- **Person**: Opens API Keys, creates a key named after the agent, ticks these scopes: `work:read`, `work:write`, `tasks:read`, `tasks:write`, `approvals:read`, `approvals:write`, `routines:write`, `rag:read`. Picks how long it lasts (the form starts at 7 days; after that the agent stops working). Copies it once and puts it in the agent's own MCP settings, not in the chat. Example for Claude Code, run by the person in their own terminal: `claude mcp add --transport http chytr http://127.0.0.1:3000/api/mcp --header "Authorization: Bearer <key>"`.
- **Test**: Agent calls `setup_status`; `your_access.missing_scopes` must be empty.
- **Switch on**: Nothing. Note: this setup key can ask for approvals. The agents that chytr wakes later get their own key without `approvals:write`.

## 4 Anthropic key

Optional. Used by Goose and by the paid jobs. Costs money on the person's Anthropic account.

- **Agent**: Gives the link.
- **Person**: Creates a key in the Anthropic console, pastes it on Integrations.
- **Test**: Person asks Goose a question in the bar at the bottom of any page; then `setup_status` says on.
- **Switch on**: Paid jobs one by one, only if wanted, with `background_job_propose`. `background_jobs_list` says what each one does, what it needs and whether it costs money.

## 5 Gmail and Calendar

Optional. Read-only. Tested only against a stand-in for Google's servers, not a real Google account.

- **Agent**: Asks whether they have Google Workspace (Internal) or a personal account (Personal), reads out the steps of the [Google setup](/docs/cockpit/self-host/google) page, gives the exact redirect address.
- **Person**: Creates the Google app, saves client ID and secret, chooses Generate under OAuth signing, chooses Add account, ticks both boxes at Google.
- **Test**: The first sync starts at the next full hour; a minute or two later `setup_status` says `on`. Look at Activities together. Then the person sends a test email; it appears there after the next full hour.
- **Switch on**: Nothing, the sync job is already on and is free.

## 6 Notion meetings

Optional.

- **Agent**: Calls `meeting_sync_check`, tells the person how many notes it would save, then calls `background_job_propose` with jobname `notion-sync-poll`.
- **Person**: Creates a Notion internal integration, connects it to the meetings database, saves token and database link on Integrations, approves the card.
- **Test**: After the next full hour `setup_status` says on. 
- **Switch on**: the card for `notion-sync-poll`. Details: [Notion meeting sync](/docs/cockpit/features/meeting-pipeline#notion-meeting-sync).

## 7 Wake an agent

Optional. Every wake uses the person's own Claude or Cursor plan. First ask: can the agent reach this install? A Claude Code routine runs in Anthropic's cloud. An install on `127.0.0.1` can wake it, but it cannot call back, so this part stays at `ready_to_test`. Tell the person before they start. On such an install, work without wake-ups: an agent on the same computer asks for its tasks with `task_claim`. One unbroken run by a cloud agent against an install it can reach over the internet has not been tested.

Do these in order:

1. **Agent**: Calls `agent_setup_propose` with a name, a kind and a reason. The kind is `claude_ccr` (a Claude Code routine), `cursor_cloud`, `cursor_automation` or `grok_bot`.
2. **Person**: Approves the card.
3. **Person**: Creates a second API key for the woken agent, with `tasks:read`, `tasks:write`, `work:read`, `work:write`, `comments:read` and `comments:write`. Leaves `approvals:write` off, so it cannot approve its own work.
4. **Person**: Creates the Claude Code routine, connects chytr to it with that key, adds an API trigger, then pastes the trigger address and token on Agents and sets the time zone there. The exact prompt is on [Connecting agents](/docs/cockpit/features/agents#set-it-up).
5. **Agent**: Calls `background_job_propose` with jobname `ops-heartbeat-tick`.
6. **Person**: Approves the card.

- **Test**: Agent creates one small task with `task_create` (`assignee_type` `agent_runtime`, `assignee_id` from `agent_setup_status`), asks to start it with `task_request_promote`; person approves; the agent is woken, does it and checks in. `setup_status` says `on` only after the agent finished the task, not when the wake was sent.
- **Switch on**: the card for `ops-heartbeat-tick` is the switch. Limit: 20 wakes a day per agent until the person changes it. Details: [Let chytr wake your agent](/docs/cockpit/features/agents#let-chytr-wake-your-agent).

## 8 Chief of staff agent

Optional, after part 7. It answers blocked tasks and asks the person the rest. Use a different agent from the ones that do the work, added the same way as in part 7.

- **Agent**: Creates its schedule with `task_scheduled_create` (for example `0 9 * * 1-5`, weekdays at 9:00 in the time zone set on Agents), then `task_schedule_propose`.
- **Person**: Chooses it on Escalations. Approves the schedule card.
- **Test**: One small task for the working agent whose description says: check in as blocked and ask "Blue or green?". The chief of staff agent is woken, answers, and the task goes back to Todo with the answer.
- **Switch on**: the schedule card. The wake-up for blocked tasks turns itself on. Details: [Escalations](/docs/cockpit/features/agents#escalations).

## 9 Newsletter

Optional. It sends real email through the person's own Resend account. Tested only against a stand-in for Resend, not live Resend.

- **Agent**: Calls `newsletter_setup_status`, gives the person what is in `missing`, one line at a time, asks them to add the scope `campaigns:write` to the setup key (drafting needs it), then asks for `resend-publisher-tick` and `newsletter-list-sync-tick` with `background_job_propose`.
- **Person**: Creates the Resend account, verifies the sending domain, saves the key, the From address, the test recipient and the campaign on Integrations, fills in the postal address, approves both cards. The steps are on [Newsletter setup](/docs/cockpit/self-host/newsletter).
- **Test**: Agent drafts a first issue for the person only with `content_item_draft` (`send_to` is `me`), then calls `content_item_request_approval`. Person approves. It arrives within 15 minutes after the time on the card.
- **Switch on**: the two job cards. Every issue needs its own card as well.

## 10 X posts

Optional. X charges the person for every post. An agent cannot approve a post.

- **Agent**: Reads out the steps of [X setup](/docs/cockpit/self-host/x) and gives the exact redirect address. Then calls `background_job_propose` with jobname `x-publisher-tick`.
- **Person**: Creates the X app, buys credits, saves the client ID and secret, chooses Generate under OAuth signing if part 5 did not, adds the account, checks the daily limit, approves the card.
- **Test**: Agent drafts one post with `content_item_draft`, then calls `content_item_request_approval`. Person approves. This is a real, public post, so agree on the text first. `setup_status` says `on` after it went out.
- **Switch on**: the card for `x-publisher-tick`. Every post needs its own card as well.

## Records

First look for the record with `entity_match_search` (`query` and `entity_types`, for example `["account"]`), or with `search`. A create card without `match_evidence` is refused: say what you searched for and what you found. How to propose the first account:

```json
{
  "item_type": "graph_entity_create",
  "title": "Create account: Example Co",
  "table": "accounts",
  "fields": {
    "name": "Example Co",
    "domain": "example.com"
  },
  "metadata": {
    "match_evidence": {
      "source": "entity_match_search",
      "query": "Example Co",
      "candidates": [],
      "verdict": "no_existing_match"
    },
    "irac": {
      "issue": "Example Co is a customer and is not in Cockpit yet",
      "rules": ["No account with this name or domain exists"],
      "analysis": ["The person named it as their first customer"],
      "conclusion": "Create the account"
    }
  }
}
```

Known gap: a contact and an account that are created from two cards are not linked to each other. After both are approved, the person links them on the contact.

## What only a person can do

| Step | Part |
| :--- | :--- |
| Give the email address | 1 |
| Sign in with the code | 1 |
| Create the API keys | 3 |
| Paste the Anthropic key | 4 |
| Create the Google app, save its keys, consent at Google | 5 |
| Create the Notion integration and save its token | 6 |
| Create the Claude Code routine and paste its address and token | 7 |
| Choose the chief of staff agent | 8 |
| Set up Resend, save its key and addresses, fill in the postal address | 9 |
| Create the X app, buy credits, save its keys, sign in to X | 10 |
| Approve every card | 6, 7, 8, 9, 10, records |

## When you finish

Call `setup_status` one last time. Tell the person: what is on, what is waiting and on whom, what they skipped, and when the API key expires (`facts.next_expiry` of the agent key).

## Adding a part

For developers. One database function named `_setup_check_<key>` that returns the fields of a part, in its own migration, plus a section on this page. `setup_status` finds the function by its name.
