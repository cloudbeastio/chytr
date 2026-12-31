---
title: Google setup
description: Connect Gmail and Calendar to a self-hosted install with your own Google app.
keywords: google, gmail, calendar, oauth, sync, redirect address, sign in again
section: self-host
order: 7
status: published
unlisted: true
---

# Google setup

> **Pre-release.** The local install is verified through the first task on a clean stack: `supabase start`, `node scripts/setup.mjs` (asks for the first admin's email), sign in, and `task_create` from the session and over MCP. The hosted Supabase path (`supabase link`, `db push`, `functions deploy`) is not rehearsed; report anything that does not match these steps.

**Not tested with a real Google account.** Sync was tested on a clean local install against a stand-in for Google's servers. If a step differs for you, please report it.

chytr reads Gmail and Google Calendar through a Google app that you create in your own Google Cloud account. Access is read-only. It asks for Gmail and Calendar, not Drive. You need a Google account that can create a Google Cloud project, and an admin sign-in on the install.

## Who does what

| Role | Can do |
|---|---|
| Person only | Create the Google Cloud app. Copy the client ID and secret into Cockpit. Approve Google's consent screen. |
| Agent | Say which app type fits. Read out each step. Check the redirect address. Check the result. |

Never paste the client secret into a chat, a task, or a comment.

## Choose the app type

Google calls this the audience or user type. Google may rename things, so check what the console shows. The limits below are from Google's help page [Manage app audience](https://support.google.com/cloud/answer/15549945), read on 2026-12-30.

| Type | Who can connect | Limits |
|---|---|---|
| Internal | People in your own Google Workspace organization. | No Google review. Needs a Google Cloud organization, which comes with Google Workspace. |
| Personal | Only the Google account that created the app. | No review and no 7-day limit. It cannot be changed to another type later, and an existing app cannot be switched to it. |
| External, in production, not verified | Anyone. | Shows a warning screen. At most 100 people can connect over the project's lifetime. |
| External, in testing | Test users you list. | Do not use it. Google ends each sign-in after 7 days. |

If your company uses Google Workspace, choose Internal. If you are one person with a normal Gmail account, choose Personal.

## Create the Google app

1. In the [Google Cloud console](https://console.cloud.google.com), create a project.
2. Under APIs and services, Library, enable the Gmail API and the Google Calendar API.
3. Set up the consent screen (Google Auth Platform) with the type you chose.
4. Add the scopes `https://www.googleapis.com/auth/gmail.readonly` and `https://www.googleapis.com/auth/calendar.readonly`.
5. Create an OAuth client of type Web application.
6. Under Authorized redirect URIs, add the address that Cockpit shows (see the next section).
7. Copy the client ID and the client secret to your password manager.

## The redirect address

In Cockpit, open Integrations, then the arrow next to Google. **Redirect address** shows the exact address, with a Copy button. Google compares it character by character.

- Local stack on default ports: `http://127.0.0.1:54321/functions/v1/oauth-integrations`
- Hosted: `https://<your-project-ref>.supabase.co/functions/v1/oauth-integrations`

`127.0.0.1` and `localhost` are different addresses to Google.

To use a custom domain, set the function secret `OAUTH_INTEGRATIONS_REDIRECT_URI` to the full address.

If the app does not run on port 3000 of this machine, set the function secret `OAUTH_UI_RETURN_ORIGINS` to the origin you open in the browser, for example `https://cockpit.example.com`.

On a hosted project, set a function secret with `supabase secrets set NAME=value`. On a local stack, put `NAME=value` in `supabase/functions/.env`, then run `supabase stop` and `supabase start`.

## Connect

1. In Cockpit, open Integrations. At the bottom, under Shared settings, open OAuth signing and choose Generate. You do not need to copy the value. Do this once per install.
2. Open Google and save the client ID, then the client secret.
3. Choose Add account, then Continue with Google.
4. On Google's screen, tick both boxes: Gmail and Calendar.
5. You come back to Integrations and the account is listed.

## What is imported

The first sync starts at the beginning of the next hour. After that, it runs every hour.

- **Gmail:** threads from the last 30 days, then new mail.
- **Calendar:** events of the primary calendar from 30 days ago to 365 days ahead. Later events are added as they come closer.

Up to 24 items are saved a minute, so 1,000 threads take about 45 minutes. An install first set up with v0.1.8 saves 24 every 5 minutes, because an upgrade keeps the schedule of a job that already exists.

Each person or company in an email or event that is not in Cockpit yet is added as a contact or account. No paid model is called. Nothing is changed in Google. Disconnecting stops the sync. What was imported stays.

## Check it

Under Integrations, Google lists each account with the last sync of Gmail and Calendar, the items waiting to be saved, and the last error.

Send an email to that account. Wait for the next full hour plus a minute or two. Look for it under Activities.

## When something is wrong

| Message | Do this |
|---|---|
| "Google ended this sign-in." | Choose Sign in again. If it happens every 7 days, the app is External in testing. Change the type. |
| "Access was not granted." | Choose Sign in again and tick both boxes. |
| "The API is switched off in your Google Cloud project." | Do step 2 of Create the Google app. It can take a few minutes. |
| "Google refused the client ID or secret." | Copy both again from the Google console. |
| Google shows "redirect_uri_mismatch" | The address in the Google console is not exactly the one Cockpit shows. |
| "OAuth signing is not set up." | Do step 1 of Connect. |
| "This Cockpit address is not on the allowed list." | Set `OAUTH_UI_RETURN_ORIGINS`, see [The redirect address](#the-redirect-address). |
| "Google sync is switched off." | Open Queues and resume `google-sync-poll`. |
