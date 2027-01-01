---
title: Cockpit documentation
description: Index of every Cockpit docs page, in the New UI structure, plus notes for the site builder.
section: meta
order: 0
status: published
unlisted: true
---

# Cockpit documentation

This is the index of every page in this folder. The feature pages follow the New UI: Home, Inbox, Work, then Organization and its directory sections. Start with Overview if you are new, or Requirements if you are installing.

## Getting started

- [Overview](getting-started/overview.md): What Cockpit is, who it is for, and how the screens are organized.
- [Core concepts](getting-started/core-concepts.md): Agents propose, humans approve, and the objects Cockpit keeps in between.
- [Quickstart](getting-started/quickstart.md): Sign in, create a task, and open the approval queue.

## Self-host

Read these in order.

- [Requirements](self-host/requirements.md): What a self-hosted Cockpit install expects before you create a project.
- [Database and Edge Functions](self-host/database.md): Intended commands to apply migrations and deploy Edge Functions on your project.
- [App and environment](self-host/app.md): Environment variables and the intended Cockpit app build.
- [First user](self-host/first-user.md): How the first owner is supposed to be created, and what is still missing.
- [Upgrading](self-host/upgrading.md): Intended upgrade order for the database, Edge Functions, and the app.
- [Changelog](self-host/changelog.md): What each release added, changed and fixed, its known issues, and what to do when you upgrade.
- [Google setup](self-host/google.md): Connect Gmail and Calendar to a self-hosted install with your own Google app.
- [Newsletter setup](self-host/newsletter.md): Send a newsletter from a self-hosted install with your own Resend account.
- [X setup](self-host/x.md): Connect an X account to a self-hosted install, schedule approved posts, and let agents read X.
- [Setup guide for agents](self-host/setup-guide.md): How your own agent sets up a new install with you, part by part, and tests each part.

## Home

- [The New UI](features/new-ui.md): Home, Inbox, Work and Organization, plus drawers, creating records, pins, history, theme, the Goose bar and the phone layout.
- [Dash](features/dash.md): Counts, charts and trends for approvals, tasks, delivery, deals and agents.
- [Search](features/search.md): Name search in the top bar versus semantic search over indexed text.

## Inbox

- [Approvals](features/approvals.md): How agent cards work, and how to approve or reject them.

## Work

- [Tasks](features/tasks.md): The board for work, from backlog to done, with the task drawer, files, checks and the close gate.

## Organization

The Organization directory (`/org`) lists every other screen. These sections are in the directory's order.

### Strategy

- [Goals](features/goals.md): Charters and metrics, and choosing which goals show on Home and on a desk.

### Departments · Sales

- [Campaigns](features/campaigns.md): The motions that group members, products, and ICP profiles, how to add people, and what stops an add.
- [Pipeline](features/pipeline.md): Campaign members, CRM prospects, and the inbound intake queue.
- [Deals](features/deals.md): The deal board, the campaign pipeline, and the fields on a deal.
- [Products](features/products.md): The catalog you attach to a deal or a campaign, with create and rename gated for agents.

### Departments · Marketing

- [Content](features/content.md): A read-only board of marketing content items the engine has already produced.
- [ICP](features/icp.md): Ideal-customer profiles, fit scores, and the approval that activates a new version.
- [Assets](features/assets.md): Marketing files with versions, so the bytes live once and the identity stays stable.

### Departments · Operations & Product

- [Calendar](features/calendar.md): Month, day, and list views of meetings, plus a proposal when a gap needs a decision.
- [Pre-call briefs](features/briefs.md): What an agent writes before a meeting, how to get one, where it shows, and what happens when the meeting moves.
- [Escalations](features/escalations.md): What happens when an agent is blocked, from its question to your answer, and the timers and agent you can choose.
- [Work items](features/work-items.md): The lease an agent holds while it runs a task, from clock-in to clock-out.
- [Pull requests](features/pull-requests.md): Open pull requests next to the tasks they close, and the check-in that links them.
- [GitHub](features/github.md): How pull requests link to tasks, how a close merges them, and what a failed merge means.

### Departments · Support

- [Cases](features/cases.md): Support cases on an account, with outcomes that a person confirms.

### Workforce

- [Users and members](features/users.md): Workspace roles, invites, and what a member can do.
- [Connecting agents](features/agents.md): Register an agent, let chytr wake it, start and watch its runs, and message it about its task.
- [Desks](features/desks.md): The desk page and drawer, goals, knowledge, work and skills on a desk, and the notes agents keep there.
- [Permission sets](features/permission-sets.md): Named bundles of scopes, which are the only authorization layer on a token.

### Knowledge

- [Accounts](features/accounts.md): The company list, companies with two web domains, the relationship label, and account research by an agent.
- [Contacts](features/contacts.md): People on accounts, one person with several addresses, the relationship label, and how an agent proposes a contact.
- [Activities](features/activities.md): Mail, calendar, and meeting rows, and the feed an agent reads.
- [Meetings and extraction](features/meetings.md): Headless extraction contract — review calls, thresholds, statuses, and how a proposal is filed.
- [Territories](features/territories.md): Coverage slices for a channel partner, proposed by an agent and accepted by a person.
- [Knowledge](features/knowledge.md): The skill registry agents can read, update, and dispatch.

### Automations

- [Routines](features/routines.md): Scheduled and instant jobs bound to a runtime, separate from workflow templates.
- [LLMs](features/llms.md): Named model instances and provider credentials. Cockpit edits the registry. Edge workers call the provider.
- [Classifiers](features/classifiers.md): Create and edit classification flows and their pinned question sets, and read usage.
- [Decision flows](features/decision-flows.md): The trigger, decide, gate, and act configuration for a declared decision flow.
- [Decisions](features/decisions.md): The audit of activity-quality classification, separate from the approval queue.
- [Workflows](features/workflows.md): Workflow templates, what a trigger does today, and how to run one.

### Administration

- [Integrations](features/integrations.md): Connect Google, GitHub and X, and save the keys for Notion, Anthropic, xAI, Exa, Resend and Cursor Cloud.
- [API keys](features/api-keys.md): Personal access tokens, the permission sets on them, and the one-time secret.
- [Domains](features/domains.md): The workspace label catalog for tasks, projects, and filters.
- [Approval types](features/approval-types.md): The field shapes and type contracts that decide what a create card may contain.
- [KG Health](features/kg-health.md): Counts and extraction gaps for the knowledge graph, and panels for jobs, files, permissions and messages.
- [Meeting pipeline](features/meeting-pipeline.md): Health of the meeting ingest lane, including sync drift.
- [Notifications](features/notifications.md): The in-app inbox, and the same read and dismiss calls an agent can make.
- [Queues](features/queues.md): Queue depth, in-progress work, and the controls that repair or run a tick.
- [Logs](features/logs.md): Heartbeat ticks and recent agent runs, plus hook stats for the last week.

### Workspace

- [Projects](features/projects.md): Set a project's type, parent, status and customers, then close it out, delete it, turn it into a task or merge it.
- [Comments](features/comments.md): Notes on a record, the inbox that collects them, and how one agent hands work to the next.

Org Structure, Timeline, Chat and Deck are in the directory and have no page of their own yet. [Overview](getting-started/overview.md#the-app) lists them.

## Reference

- [MCP tools](reference/mcp-tools.md): Every MCP tool, its scope, and the parameters you pass.
- [Permissions and API keys](reference/permissions.md): One permission-set layer for the app and the API, agent tokens, and who a row belongs to.
- [Entity fields](reference/entity-fields.md): Allowed fields and values for approval cards and the main records.
- [HTTP API](reference/http-api.md): Session routes under /cockpit/api, plus the MCP and ingest endpoints.

