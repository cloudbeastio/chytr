---
title: Integrations
description: Connect Google, GitHub, and X for the workspace, plus Cursor Cloud.
keywords: integrations, google, github, cursor, connect, revoke
section: features
order: 35
status: published
unlisted: false
---

# Integrations

## What it does

Integrations connect the providers Cockpit already knows how to sync, so mail, calendar, pull requests, and posts show up without pasting a secret into a prompt.

Open **Integrations** (`/settings/integrations`). You can connect or disconnect Google, GitHub, and X, and store the Cursor Cloud settings the runtime uses. Disconnect revokes the stored connection. Connecting a provider does not create users and does not grant MCP scopes.

Secrets stay on the server. The screen never returns a refresh token to the browser after connect. The page only calls the session routes below. There is no MCP tool that connects a provider. What Cockpit does with a connected GitHub, such as merging a task's pull requests when it closes, is on [GitHub](/docs/cockpit/features/github).

### Google

Google covers Gmail and Calendar, read-only. The first sync starts within the hour. It imports email from the last 30 days, and events of the primary calendar from 30 days ago to a year ahead. After that it runs every hour.

Open the arrow next to Google to see, for each account, when Gmail and Calendar last synced, how many items are waiting to be saved, and the last error. When Google has ended the sign-in, the account shows **Sign in again**. The same panel shows the redirect address to register with Google.

On a self-hosted install you create your own Google app first. The steps are on the Google setup page of the self-host docs.

### X

X lets an install publish approved posts and lets agents read X. Nothing is posted without an approval from a signed-in person, and the job that posts starts off.

Open the arrow next to X to connect an account and see whether posting is on, how many posts were used today, how many approved posts are waiting, and the last error. **Most posts per day** limits all X accounts together. It starts at 10, because X charges for each post. Only a signed-in admin can change it.

On a self-hosted install you create your own X app first. The steps are on the X setup page of the self-host docs.

## MCP tools

No MCP tool connects or revokes an integration. The tools that read X are in [MCP tools](/docs/cockpit/reference/mcp-tools#x). Agents call Cockpit with a personal access token from [API keys](/docs/cockpit/features/api-keys). That token is not a Google, GitHub, or X credential. Provider access stays on this screen.

## HTTP endpoints

| Method | Path | Role |
|---|---|---|
| `GET` | `/cockpit/api/integrations` | Your connections, the sync state of your Google accounts, the state of scheduled X posts, and the redirect address |
| `PATCH` | `/cockpit/api/integrations/x-posts` | Set the daily X post limit: `{ "daily_limit": 10 }` |
| `POST` | `/cockpit/api/integrations/connect` | Start a provider connect |
| `POST` | `/cockpit/api/integrations/revoke` | Disconnect a provider |
| `GET`, `POST` | `/cockpit/api/integrations/cursor` | Read or save Cursor Cloud settings |
| `GET`, `POST` | `/cockpit/api/integrations/chytr` | Log-drain settings |
| `POST` | `/cockpit/api/integrations/chytr/test` | Test the drain |
| `POST` | `/cockpit/api/integrations/chytr/backfill` | Backfill the drain |

## Permissions

The screen uses the signed-in session for the workspace. A personal access token cannot connect a provider. Permission sets do not include a provider-admin scope. After a provider is connected, data it syncs still follows RLS: admins see all rows, members see their own.

## Agent example

There is no tool call. A session client reads status.

```json
{
  "method": "GET",
  "path": "/cockpit/api/integrations"
}
```

Expected result: active connections, without stored secrets. Each item names a `provider` (`google`, `github`, or `x`). `revoke` removes that connection. Later syncs stop. Rows already imported stay until you delete them.

```json
{
  "ok": true,
  "connections": [
    { "id": "<connection id>", "provider": "google", "label": "Workspace" }
  ],
  "google": {
    "job_on": true,
    "accounts": [
      {
        "connection_id": "<connection id>",
        "waiting": 0,
        "failed": 0,
        "failed_error": null,
        "surfaces": {
          "gmail": { "last_synced_at": "2026-12-30T19:00:00Z", "error": null, "error_code": null }
        }
      }
    ]
  },
  "x_posts": {
    "managed": true,
    "job_on": true,
    "daily_limit": 10,
    "posts_today": 1,
    "timezone": "UTC",
    "scheduled": 2,
    "last_post_at": "2026-12-30T19:00:00Z",
    "last_error": null
  },
  "redirect_uri": "https://<your-project-ref>.supabase.co/functions/v1/oauth-integrations"
}
```
