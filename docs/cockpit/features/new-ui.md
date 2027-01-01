---
title: The New UI
description: Home, Inbox, Work and Organization, plus drawers, creating records, pins, history, theme, the Goose bar and the phone layout.
keywords: new ui, home, your open tasks, inbox, work, organization, directory, drawer, copy link, related records, create, pins, recents, history, theme, goose, phone, mobile, home screen
section: features
order: 1
status: published
unlisted: false
---

# The New UI

The New UI replaces the grouped sidebar with a rail of four destinations. Every screen from the old sidebar still exists at the same URL; only the navigation changes.

## What it does

### The four destinations

| Destination | Route | What it is |
|---|---|---|
| Home | `/home` | A daily brief: greeting, goal cards, Decisions, [Your open tasks](#your-open-tasks), Meetings & briefs, Goals at risk, recent work, escalations from the last 7 days, and your pinned and recent pages. Most sections are hidden when they have nothing to show. The fuller brief shows when `feature.cockpit_task_first` is on. With it off, Home is a shorter view: greeting, goal cards, a Goose status block, Needs you, Since you left, quick access. If New UI is off, `/home` redirects to `/dash`. |
| Inbox | `/approvals` | The approval queue. The rail shows a count of cards that are ready. See [Approvals](/docs/cockpit/features/approvals). |
| Work | `/tasks` | The task board. See [Tasks](/docs/cockpit/features/tasks). |
| Organization | `/org` | A searchable directory of every other screen. Type in **Search destinations…** to filter. Sections, in order: Strategy; Departments · Sales; Departments · Marketing; Departments · Operations & Product; Departments · Support; Workforce; Knowledge; Automations; Administration; Workspace. Some rows show a live count and the first five records (desks, projects, routines, workflows, knowledge, agents). An Agents card lists every runtime. Admin-only screens are hidden from members; hiding is not a permission, each screen still enforces its own access. |

Where sign-in lands: `/home` when both New UI and `feature.cockpit_task_first` are on for the user; otherwise `/approvals`. The deploy variable `COCKPIT_HOME` (`deck`, `dash`, `tasks`) overrides both.

### Turning it on

- Per user: open the account menu at the bottom of the left sidebar and switch **New UI** to On. The choice is saved on the user's own profile (auth user metadata key `cockpit_new_ui`) and wins over the install default. It is a display preference, not a permission.
- Install default: the `app_settings` row `feature.cockpit_four_destinations` with value `true`. A second row, `feature.cockpit_task_first` = `true`, turns on the fuller Home; it has no switch in the account menu.
- The self-host seed (`supabase/seed.sql`) inserts both rows, so a new install starts on the New UI. An install created before that seed, or one that skipped it, starts on the old sidebar.
- Known limit: only owners and admins can read `app_settings`. A member does not see the install default and starts on the old sidebar until they switch **New UI** on themselves.
- To go back: switch **New UI** to Off in the same menu. With New UI on, the switch is also in the top bar on mobile.

### Your open tasks

Home shows the tasks assigned to you. Tasks assigned to your agents are not counted.

- The first line counts your tasks by status: Backlog, Todo, Doing, QA, Stuck and Review.
- Below it are up to five tasks that have left the backlog, by due date. Overdue tasks come first and tasks with no due date come last. Select one to open it.
- **My tasks** opens the board on your own tasks. **See upcoming** opens the board by due day, backlog included.

The section is hidden when you have no open tasks. It is part of the fuller Home.

### Creating records and tasks

There is no single create button for the whole app. Create from the screen that lists the record, or from a related record's drawer.

| To create | Go to | Select |
|---|---|---|
| A task | Work | **New** |
| An account, contact, campaign or territory | Its own screen | **+ New** |
| A deal | Deals | **+ New deal** |
| A product or a case | Products, Cases | **+ New product**, **+ New case** |
| A project | See [Projects](/docs/cockpit/features/projects) | |
| A task or comment about a record | The record's drawer | **New task**, **Comment** |

A new task needs a title and a project, and starts in the backlog. A task made from a record's drawer is linked to that record.

The **Related** section of an account, contact, deal or campaign drawer also has **+** buttons, such as **+ Contact** and **+ Deal**. What the new record is linked to depends on where you start:

| Open drawer | The new record gets |
|---|---|
| Account | This account. A new campaign gets the account as a member |
| Contact | The contact's account. A new campaign gets the contact as a member |
| Deal | The deal's account. A new project is also linked to the deal, and a new campaign becomes the deal's campaign |
| Campaign | A new account or contact becomes a member. A new deal or project is linked to the campaign |

A deal created from a contact, or a contact created from a deal, is linked to the same account but not to that contact or deal.

### Record drawers

Selecting a record opens it in a drawer over the page you are on.

**Copy link** in the drawer header copies an address that opens the same record. Someone who is signed out signs in first and then lands on the record. The link gives no access of its own: a person who cannot see the record in Cockpit cannot see it through the link.

Account, contact, deal and campaign drawers list what the record is connected to:

- **Belongs to** names its parents, such as a contact's account.
- Below it, linked records are grouped, for example contacts, deals, campaigns, projects and tasks. Each group shows a count and up to five records. Select one to open it, and **← Back** to return.
- **View all** opens the full list, filtered to this record. **Clear filter** on that page shows everything again.
- **Not linked yet** names the kinds of record that have no link.

### Pins, recents and history

- Pin: open a record or task drawer and choose **Pin** (tooltip "Pin to sidebar"), or use **+** on an item in the Recent list. Pinned items show in the rail under Pinned. Remove one with **×**. Maximum 12. Pins are saved on the user's profile, so they follow the user across browsers.
- Recent: the last 8 pages and records you opened, shown in the rail and on Home. Kept in this browser only (local storage). The four destinations themselves are not logged.
- History: `/history`, opened from the **History** link beside Recent. Everything you opened in Cockpit on this browser, newest first, up to 500 entries. Kept in this browser only. Available only with New UI on.
- The rail collapses with the « / » button.

### Theme

The account menu has a **Theme** switch, Light or Dark, shown only with New UI on. Default is dark. There is no "follow system" option. Saved on the user's profile.

### On a phone

On a screen narrower than 900 pixels:

- Home, Inbox, Work and Organization are tabs along the bottom, and Inbox keeps its count. There is no side rail.
- Search stays in the top bar.
- The round button with your initials opens the account menu: **New UI**, **Theme** and **Sign out**.
- Pinned and Recent are at the bottom of Home.
- A record drawer fills the screen. Close it with **✕**.
- The Goose bar sits above the tabs.

With New UI off, the menu button at the top left opens the old sidebar instead.

### Add Cockpit to a phone's home screen

Cockpit can open from its own icon, without the browser's address bar. It has to be served over `https`, at an address the phone can reach.

- **iPhone:** open Cockpit in Safari, tap **Share**, then **Add to Home Screen**.
- **Android:** open Cockpit in Chrome, open the browser menu, then tap **Add to Home screen** or **Install app**.

The wording can differ between browser versions. The icon is named Cockpit and opens Home. You may have to sign in again the first time. Cockpit still needs a connection: there is no offline mode, and it sends no push notifications to the phone.

### The Goose bar

- Goose is the built-in assistant. With New UI on, a Goose bar sits at the bottom of every page. Inside a record drawer it appears as **Chat** and **Talk** buttons instead.
- It knows the page or record you are on. Shortcut: Cmd+J or Ctrl+J focuses it.
- The main chat stays with you as you move between pages. For long multi-step work Goose can start a background thread; an **Active** strip shows each thread's status: needs input, running, waiting, done or failed.
- With New UI on, `/chat` redirects to Home with Goose open. With New UI off, `/chat` is still the older knowledge-graph chat. The two do not appear together.
- Settings are at **Organization → Administration → Goose** (`/settings/goose`). Everyone gets personal settings: live voice on or off, whether the page bar starts as a composer or docked, and a memory list they can review and edit. Admins also get organization settings: model ID, standing instructions, which tools Goose may use, thread limits (concurrent threads per person, max run time, token budgets, stall timeout, voice seconds per day), transcript retention in days, and default quick prompts. Members see "Organization settings are managed by an admin."

### What Goose needs

| Need | Where | If missing |
|---|---|---|
| An Anthropic API key | **Organization → Administration → Integrations** (`/settings/integrations`), stored in Vault. Not an app environment variable. Goose supports Anthropic models only. | Goose reports "Goose model key is not configured (no Anthropic key in Settings > Integrations)". That message means the Integrations screen named in this row. |
| Runner URL for background threads | `app_settings` key `goose.runner_url`, set to `https://<your cockpit host>/cockpit/api/goose/runner/tick`. Must be https. | The kick that starts a background thread does nothing, so background work does not run. |
| Shared secret for background threads | Vault secret named `goose_runner_secret` and app environment variable `GOOSE_RUNNER_SECRET` must hold the same value. If Vault has no secret with that name, create one. | If the values differ the runner route answers 401. |

The main chat works with the key alone; only background threads need the runner settings.

### Organization settings

**Organization → Administration → Organization settings** (`/settings/organization`), owners and admins. Fields: logo (upload or pick from assets), name, legal name, website, email, phone, address. The logo shows at the top left of the rail. With no logo the rail shows a cloud icon and the word Cockpit. The name shows in the mobile top bar.

## MCP tools

The New UI is navigation; it adds no tool of its own. Agents reach Goose with two tools, both needing scope `goose:ask`.

| Tool | Scope | Use |
|---|---|---|
| `goose_ask` | `goose:ask` | Enqueues a read-only question for Goose and waits up to 8 seconds. Requires `actor_runtime_id`. Needs the runner settings above |
| `goose_request_status` | `goose:ask` | Polls a request that was still running. Requires `actor_runtime_id`. |

See [MCP tools](/docs/cockpit/reference/mcp-tools).

## HTTP endpoints

| Method | Path | Role |
|---|---|---|
| `GET`, `PATCH` | `/cockpit/api/organization` | Read or edit the organization profile |
| `GET`, `POST` | `/cockpit/api/organization/logo` | The logo shown in the rail, and its upload |
| `GET` | `/cockpit/api/related/<table>/<id>` | The linked records shown in a drawer |
| `POST` | `/cockpit/api/tasks` | Create a task |
| `POST` | `/cockpit/api/entities/<table>` | Create an account, contact, deal, project, campaign or territory |
| `POST` | `/cockpit/api/goose/requests` | Enqueue an agent request; returns 503 `runner_not_configured` when the runner is not set up |
| `POST` | `/cockpit/api/goose/runner/tick` | The runner route `goose.runner_url` points at; authenticated by the shared secret, not a user session |

Pins and theme have no endpoint of their own; they are saved to the signed-in user's auth profile from the browser.

## Permissions

The New UI switch, theme, pins and Goose personal settings belong to the signed-in user and need no permission. Reading the install default needs owner or admin. Goose organization settings and Organization settings are owner and admin only. A token needs `goose:ask` for the two tools. The directory hides admin-only screens from members but grants nothing.

## Agent example

```json
{
  "tool": "goose_ask",
  "arguments": {
    "request_key": "desk-1-status-check",
    "intent": "ask",
    "question": "Which open tasks on this desk are blocked?",
    "actor_runtime_id": "<your runtime id>"
  }
}
```

Expected result: an answer when Goose finishes inside 8 seconds, otherwise a status of queued or running with a request id to pass to `goose_request_status`.
