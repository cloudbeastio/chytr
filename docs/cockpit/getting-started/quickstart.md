---
title: Quickstart
description: Sign in, create a task, and open the approval queue.
keywords: sign in, first task, approval queue, session, new ui, home, inbox
section: getting-started
order: 3
status: published
unlisted: false
---

# Quickstart

These steps assume Cockpit is already running and your user can sign in. Installing Cockpit is covered by the self-host pages that ship in the repository under `docs/cockpit/self-host`. On a new install, the first user is created by the setup command, `node scripts/setup.mjs`, which asks for an email address and makes that person the first admin and owner; the First user page there has the steps. The steps use the New UI, which a new install starts on. On the old sidebar the same screens are listed by name; see [The New UI](/docs/cockpit/features/new-ui).

Use your own host in place of `https://cockpit.example.com`.

## 1. Sign in

Open `https://cockpit.example.com/login`.

1. Enter the email of a user that already exists in Supabase Auth. On a new install that is the address you gave the setup command.
2. Enter the one-time code from that inbox.

The form calls `signInWithOtp` with `shouldCreateUser: false`. An unknown email does not create an account. There is no password field. After a successful code, you land on **Home** (`/home`) when the New UI and the fuller Home are on for you, otherwise on **Inbox** (`/approvals`), unless the link you opened set a `next` path or the deploy sets `COCKPIT_HOME`.

## 2. Create a task

Open **Work** in the rail (`/tasks`):

1. Choose **New**.
2. Give it a title and a desk (project).
3. Leave **Human approval to close** off if you want the assignee to finish it. Turn it on if a person must accept the close.
4. Save. The card starts in **Backlog**.

Drag it to **Todo** when an agent should pick it up. An agent can only claim it once it is in `todo` and a runtime is assigned. On a self-hosted install, waking agents starts off, so the agent checks for work and claims it with `task_claim`. To have it woken instead, see [Connecting agents](/docs/cockpit/features/agents#let-chytr-wake-your-agent).

## 3. Open the approval queue

Open **Inbox** in the rail (`/approvals`). The queue is on the left and the open card is on the right. Approve, reject, or skip. You can also tick several cards and decide them together. See [Approvals](/docs/cockpit/features/approvals). On Dash (**Organization → Strategy → Dash**), **Approvals by desk** charts the cards for each desk and links to them.

Approving a create card inserts the record. Rejecting it does not. Approving a task's close card merges its linked pull request, then closes the task. If the pull request is not ready, the card stays pending. See [GitHub](/docs/cockpit/features/github).

## 4. Issue a token for an agent

Go to **Organization → Administration → API Keys** (`/settings/keys`). Create a personal access token for the agent, pick the sets and extra scopes for that token, and copy the `cbpat_…` value. It is shown once. That token is the agent credential. A signed-in user's API token is meant to inherit the user's permission set. That inheritance is planned and off by default. See [Permissions and API keys](/docs/cockpit/reference/permissions).

Point the agent at `https://cockpit.example.com/api/mcp` with `Authorization: Bearer <token>`. The tool list is in [MCP tools](/docs/cockpit/reference/mcp-tools). Register the agent itself under **Organization → Workforce → Agents** so tasks can be assigned to it. Waking it starts off on a self-hosted install. See [Connecting agents](/docs/cockpit/features/agents).

## 5. Look something up

The top bar search matches pages, agents, tasks, accounts, contacts, and deals by name after two characters. It also resolves short ids. That search is not the semantic index. Ask Goose, the bar at the bottom of every page, when you want a question answered from your records and notes. Cmd+J or Ctrl+J focuses it. Goose needs an Anthropic key in **Organization → Administration → Integrations**. See [Search](/docs/cockpit/features/search).
