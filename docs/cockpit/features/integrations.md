---
title: Integrations
description: Connect Google, GitHub and X, and save the keys for Notion, Anthropic, xAI, Exa, Resend and Cursor Cloud.
keywords: integrations, google, github, notion, anthropic, xai, exa, resend, cursor, connect, revoke
section: features
order: 35
status: published
unlisted: false
---

# Integrations

## What it does

Integrations connect the providers Cockpit already knows how to sync, so mail, calendar, pull requests, and posts show up without pasting a secret into a prompt.

Open **Integrations** (`/settings/integrations`). You can connect or disconnect Google, GitHub, and X, and save the keys for the other providers. Only an admin can use this screen. Disconnect revokes the stored connection. Connecting a provider does not create users and does not grant MCP scopes.

Secrets stay on the server. The screen never returns a refresh token to the browser after connect. The page only calls the session routes below. There is no MCP tool that connects a provider. What Cockpit does with a connected GitHub, such as merging a task's pull requests when it closes, is on [GitHub](/docs/cockpit/features/github).

### All, Active and Inactive

There is one row per provider. The tabs **All**, **Active** and **Inactive** each show a count, and a search box filters the rows.

Active means an account is connected or at least one setting is saved. It is not a health check. When a save moves a provider to the other tab, the screen says **Now active** or **Now inactive**.

Google, GitHub and X connect with **Add account**. The others take their key on the row. A saved secret is never shown again, only its last four characters. **Edit** replaces a value and, on most settings, **Clear** removes it. **Generate**, where a row has it, makes a secret and shows it once.

**OAuth signing**, under **Shared settings** on the All tab, protects account sign-ins. On its row choose **Configure**, then **Generate**, once before you add the first account.

### Providers

| Provider | Used for | What you save |
|---|---|---|
| Google | Gmail and Calendar, read-only | OAuth client ID and secret |
| Notion | Meeting notes. The sync job starts off; see [Notion meeting sync](/docs/cockpit/features/meeting-pipeline#notion-meeting-sync) | Integration token, link of the meetings database |
| Exa | Web search for the enrichment job (`process-enrichment-jobs`, starts off) | API key |
| GitHub | Pull requests and repository access | OAuth client ID and secret, App ID, installation ID, private key, webhook secret |
| Cursor Cloud | Running Cursor agents | User API key, default repository, default model, Cloud MCP PAT |
| Chytr | Log drain | Base URL, API key, log sync key |
| Anthropic | Claude models for Goose and the background jobs that use a model | API key |
| xAI | Grok models, for example in search and ICP scoring | API key, management key |
| X | Publishing approved posts and reading X | Client ID and secret |
| Resend | Newsletters | API key, webhook signing secret, From address, Reply-to address, newsletter campaign, test recipient, signup secret |
| Vercel, Instagram, TikTok | Nothing on a self-hosted install. The rows are there and save settings, but this release has no feature that uses them | Not needed |

- **Anthropic:** the key is checked with Anthropic before it is saved. If it is rejected, or the check cannot run, nothing is saved and the current key stays.
- **xAI:** the voice buttons do not read this key. They need `XAI_API_KEY` as an environment variable of the app.
- **Resend:** saving the settings sends nothing. How a newsletter goes out is on [Content](/docs/cockpit/features/content#newsletters).

To turn on a job that starts off, use [Queues](/docs/cockpit/features/queues).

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
| `GET`, `POST` | `/cockpit/api/integrations/credentials` | Which settings are saved, without the values; or set, clear or generate one |
| `GET`, `POST` | `/cockpit/api/integrations/cursor` | Read or save Cursor Cloud settings |
| `GET`, `POST` | `/cockpit/api/integrations/chytr` | Log-drain settings |
| `POST` | `/cockpit/api/integrations/chytr/test` | Test the drain |
| `POST` | `/cockpit/api/integrations/chytr/backfill` | Backfill the drain |

## Permissions

The screen uses the signed-in session of an admin. A personal access token cannot connect a provider. Permission sets do not include a provider-admin scope. After a provider is connected, data it syncs still follows RLS: admins see all rows, members see their own.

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
