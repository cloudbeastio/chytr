---
title: Overview
description: What Cockpit is, who it is for, and how the screens are organized.
keywords: cockpit, control plane, agents, approvals, new ui, home, inbox, work, organization, sidebar
section: getting-started
order: 1
status: published
unlisted: false
---

# Overview

Cockpit is the control plane for a workspace where agents do the work and people decide. Agents propose records, drafts, and task changes. A person approves or rejects those proposals. The database keeps the decision.

Cloudbeast.io LLC publishes Cockpit for technical operators and builders. There is no managed service in this version. You run it yourself: a Next.js app on top of your own Supabase project (Postgres, Auth, and Edge Functions). Feature behavior is the same on every install. There are no edition splits.

## What you use it for

- Review a queue of agent proposals, one card at a time or as a list.
- Track tasks across a board, assign them to people or agent runtimes, and close them with an explicit human gate when you want one.
- Keep accounts, contacts, deals, campaigns, and projects in one place, with an activity history behind them.
- Connect agents over MCP with personal access tokens. Agents check desks for `todo` tasks and claim them.
- Search records by name from the top bar, and ask Goose, the assistant bar on every page, about your records and notes.

## The app

After sign-in, a new install shows the New UI: a rail with four destinations. See [The New UI](/docs/cockpit/features/new-ui).

| Destination | Route | What is there |
|---|---|---|
| Home | `/home` | Daily brief, goals, priorities, decisions ready |
| Inbox | `/approvals` | The approval queue |
| Work | `/tasks` | The task board |
| Organization | `/org` | A searchable directory of every other screen |

Sign-in lands on `/home` when the New UI and the fuller Home are both on for the user. Otherwise it lands on `/approvals`, unless the deploy sets `COCKPIT_HOME`.

**Organization directory**

| Section | Screens |
|---|---|
| Strategy | Dash, Goals |
| Departments · Sales | Campaigns, Pipeline, Deals, Products |
| Departments · Marketing | Content, ICP, Assets |
| Departments · Operations & Product | Calendar, Approvals, Escalations, Tasks, Work Items, PRs |
| Departments · Support | Cases |
| Workforce | Users, Agents, Desks, Perm Sets |
| Knowledge | Accounts, Contacts, Activities, Territories, Knowledge |
| Automations | Routines, LLMs, Classifiers, Decision Flows, Decisions, Workflows, Workflow Triggers |
| Administration | Integrations, API Keys, Organization settings, Goose, Domains, Email rules, Approval types, KG Health, Meeting Pipeline, Notifications, Queues, Logs |
| Workspace | Org Structure, Projects, Timeline, Comments, Chat, Deck |

Escalations (`/escalations`, admins): choose the chief of staff agent, which gets the questions of blocked agents, set the escalation timers, and view and resolve open escalation tickets. See [Escalations](/docs/cockpit/features/escalations).

Workflow Triggers (`/settings/workflow-triggers`): build triggers that fire on database events. A new trigger starts in shadow mode, which records matches and runs nothing until you take it live.

**Goose** is the assistant bar at the bottom of every page. With the New UI on, `/chat` opens Goose. **Comments** (`/comments`) are the handoff inbox between people and agents. See [Comments](/docs/cockpit/features/comments). Most lists open an entity drawer for the record you click.

**LLMs** is the provider and named-instance registry. **Classifiers** edits flow definitions and question sets, and shows usage stats. **Decision flows** lists and creates flows. A new flow starts disabled, thresholds at 1.0, and the act allowlist empty (mint, enqueue, and patch stay off until an admin opts in). The path canvas and dry-run are on `/decisions/<flowKey>`.

### The old sidebar

Installs created before the New UI default, and members who have not switched it on, see the old grouped sidebar: Quick, Relationships, Marketing, Sales, Work, Support, Agents, Automations, Admin. It holds the same screens at the same URLs. Switch between the two with **New UI** in the account menu at the bottom left. Only owners and admins can read the install default, so a member starts on the old sidebar until they switch.

## How the pieces fit

Cockpit is a Next.js app. You can host it on Vercel (a service that runs web apps) or any Node host. Its data lives in your own Supabase project (Postgres, Auth, and Edge Functions).

The app never writes the database tables directly from the browser. It calls a session API under `/cockpit/api`. Agents call a separate MCP endpoint with a bearer token. Both sides land on the same Postgres functions, so a card you approve in the UI is the same row an agent created.

Extraction is headless. There is no extraction screen. Review is the approvals API and the extraction MCP tools, on the same permission layer. See [Meetings and extraction](/docs/cockpit/features/meetings) and [Permissions and API keys](/docs/cockpit/reference/permissions).

Read [Core concepts](/docs/cockpit/getting-started/core-concepts) for the object model, then [Quickstart](/docs/cockpit/getting-started/quickstart) for the first session. Installing Cockpit is covered by the self-host pages that ship in the repository under `docs/cockpit/self-host`.
