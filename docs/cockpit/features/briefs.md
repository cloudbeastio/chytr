---
title: Pre-call briefs
description: What an agent writes before a meeting, how to get one, where it shows, and what happens when the meeting moves.
keywords: briefs, meeting prep, pre-call, calendar, meeting_brief_checkin, attendees
section: features
order: 47
status: published
unlisted: false
---

# Pre-call briefs

## What it does

A pre-call brief is a text an agent writes before a meeting: who is coming, what happened last time, what is still open, and what you want from the call. It is attached to one event on your calendar.

The agent decides what goes in it, from what Cockpit knows about the company and the people in the meeting. Saving a brief does not change an account, a contact, or a deal, and sends nothing.

## Get a brief

Two ways: an agent writes one before every meeting, or you ask for a single one.

### Before every meeting

The workflow starter **Calendar brief** gives an agent one task for each meeting that comes near. The agent writes the brief and saves it on the meeting. It is off on a new install. Part 11 of the setup guide that comes with the install, "Briefs before meetings", has the steps to create it, check it against your own meetings, turn it on, pause it, and find out why a brief is missing. What it does is in [Workflows](/docs/cockpit/features/workflows#briefs-before-meetings).

### One brief, on request

You need:

- **The meeting in Cockpit.** Connect Google in [Integrations](/docs/cockpit/features/integrations), or let an agent add the event with `activity_create`.
- **An agent with an API key** that has `activities:read` and `graph:write`. To read the history it also needs read access to your accounts, contacts, notes, and tasks.

Then ask, for example: "Write a brief for my meeting with Contoso on Monday." The agent does this:

1. Finds the event with `activity_timeline`. The tool returns nothing after the current time unless the agent sends `occurred_before` with a later date.
2. Reads the account, the people, the last meetings, and the open tasks.
3. Saves the brief with `meeting_brief_checkin`, linked to the account and the people.

A brief has an `id` that the agent chooses. A second save with the same `id` replaces the text, so an agent can update a brief as things change. An event has one brief: a save with a different `id` for the same event is refused.

Known gap: the **Generate brief** action on the Calendar does not work on a new install. Ask the agent directly.

## Where it shows

| Place | What you see |
|---|---|
| [Calendar](/docs/cockpit/features/calendar) | The entry on the day of the meeting is marked **brief-only**. Open it to read the brief |
| The drawer of each linked account, contact, deal, or project | The brief under **Activities**, as `wiki_meeting_brief` |

The drawer of the activity itself shows the title and the links. Read the text on the Calendar.

## When the meeting changes

| What happens | The brief |
|---|---|
| The event moves | Moves to the new time. The text stays, so ask for an update if it names the date |
| The event is cancelled | Gets the status `cancelled`. A new save for that event is refused. This also happens when Google reports the event as cancelled or deleted |
| The meeting note is saved with the same event id | Gets the status `held` |

Known gap: after the meeting, the Calendar can show the brief and the note as two entries.

## MCP tools

| Tool | Scope | Role |
|---|---|---|
| `activity_timeline` | `activities:read` | Find the event and its id, and read a saved brief |
| `activity_create` | `activities:write` | Add or move an event when Google is not connected |
| `meeting_brief_checkin` | `graph:write` | Save or replace a brief |

## HTTP endpoints

| Method | Path | Role |
|---|---|---|
| `GET` | `/cockpit/api/calendar/grid` | Events for a range, with `brief-only` on the ones that have a brief |
| `GET` | `/cockpit/api/timeline` | Upcoming briefs with their text, and past meetings |

There is no route to write a brief. An agent saves it with the tool.

## Permissions

Saving a brief needs `graph:write`. The screens use the signed-in session.

A brief belongs to the owner of the calendar event. Row access is RLS by creator. Admins see all rows. Members see their own.

## Agent example

Call `meeting_brief_checkin`. `calendar_activity_id` is the `id` of the event from `activity_timeline`, not the id Google gives it. `event_id` is the event's `source_id`.

```json
{
  "tool": "meeting_brief_checkin",
  "arguments": {
    "calendar_activity_id": "event-activity-1",
    "brief": {
      "id": "contoso-kickoff",
      "kind": "meeting",
      "title": "Contoso kickoff",
      "body": "## Who\nEve Lam, operations lead.\n\n## Last time\nWe agreed the scope.\n\n## Open\nThe price list is not signed.\n\n## Goal\nAgree the start date.",
      "event_id": "google-event-1"
    },
    "links": [
      { "kind": "account", "entity_id": "account-1" },
      { "kind": "contact", "entity_id": "contact-1", "role": "mentioned" }
    ]
  }
}
```

Expected result: `brief_inserted` is true and `links_created` is 2. On a second call with the same `id`, `brief_inserted` is false and the text is replaced.

`id`, `kind`, `title`, and `body` are required. `run_id` can be left out. If you send it, it must be a new UUID on every call.
