---
title: App and environment
description: Environment variables and the intended Cockpit app build.
keywords: app, environment, session, next
section: self-host
order: 3
status: published
unlisted: true
---

# App and environment

> **Pre-release.** The local install is verified through the first task on a clean stack: `supabase start`, `node scripts/setup.mjs` (asks for the first admin's email), sign in, and `task_create` from the session and over MCP. The hosted Supabase path (`supabase link`, `db push`, `functions deploy`) is not rehearsed; report anything that does not match these steps.

The app lives in `apps/cockpit`. It is a Next.js app. The browser talks to `/cockpit/api` on the same host. That API uses the signed-in user's Supabase session.

## Variables

Copy `apps/cockpit/.env.example` to `.env.local` for a local run. On a host, set the same keys in the host's environment. Never commit values.

| Variable | Where it is read | Required |
|---|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | Browser and server | Yes. Your project URL, `https://<your-project-ref>.supabase.co` on a hosted project |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Browser and server | Yes. The anon or publishable key only |
| `SUPABASE_SERVICE_ROLE_KEY` | Server only | Yes for invites, ingest, and other privileged routes. Never expose it to the client bundle |
| `MCP_RESOURCE_URL` | Server | Optional. Defaults to this host's `/api/mcp` |
| `MCP_AUTH_SERVER` | Server | Optional. Defaults to `<SUPABASE_URL>/auth/v1` |
| `GOOSE_RUNNER_SECRET` | Server | Optional. Needed only for Goose background threads. Must equal the Vault secret `goose_runner_secret` |
| `XAI_API_KEY` | Server | Optional. Voice routes |
| `NEXT_PUBLIC_WIKI_GITHUB_BASE` | Client | Optional. Base URL for wiki links. Leave empty if you have no wiki |
| `COCKPIT_HOME` | Server | Optional. Overrides the authenticated redirect from `/`. Allowed values: `deck`, `dash`, or `tasks`. Unset, the redirect goes to `/home` when the New UI and the fuller Home are on for the user, otherwise to `/approvals` |
| `COCKPIT_APP_URL` | Server | Origin of this app, no path. Invite links redirect to `<origin>/login`. `NEXT_PUBLIC_SITE_URL` and `APP_URL` are accepted aliases. Never set it to the Supabase API host |

### Local stack values

On a local stack, `supabase start` and `supabase status` print the values you need.

| Variable | Local value |
|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | `http://127.0.0.1:54321` (the API URL on default ports) |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | the key labelled **Publishable** (the anon key) |
| `SUPABASE_SERVICE_ROLE_KEY` | the key labelled **Secret** (the service-role key) |
| `COCKPIT_APP_URL` | `http://127.0.0.1:3000` |

If you changed ports in `supabase/config.toml`, use the API URL that `supabase start` printed. Leave `MCP_RESOURCE_URL` and `MCP_AUTH_SERVER` empty. The defaults are correct for a local run.

`XAI_API_KEY`, `NEXT_PUBLIC_WIKI_GITHUB_BASE`, `COCKPIT_HOME`, and `GOOSE_RUNNER_SECRET` are read by the app and are not listed in `.env.example`.

**The Anthropic key is not an app variable.** Goose, deck chat and graph chat read it from **Organization → Administration → Integrations** (`/settings/integrations`), where it is stored in Vault. Setting `ANTHROPIC_API_KEY` in the app environment has no effect. Without a stored key those features report that chat is not configured.

`.env.example` lists the variables a first install needs: `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `COCKPIT_APP_URL`, `MCP_RESOURCE_URL`, `MCP_AUTH_SERVER`, and `SUPABASE_SERVICE_ROLE_KEY`. Add the four optional variables above by hand only when you use the feature.

The service-role key bypasses row security. The app uses it only on routes that already checked a workspace owner or admin, plus the ingest route, which accepts only a personal access token holding the `agent_logs:write` scope instead of a user session. Treat the key as production secret material.

## Build

Intended local commands:

`npm install` rewrites the tracked `package-lock.json`. Use `npm ci` if you want the tree left unchanged.

```bash
cd apps/cockpit
npm install
npm run build
npm run start
```

On Vercel, set the root directory to `apps/cockpit` and set the variables above in the project environment.

`npm run build` reads `.env.local`, and the client inlines the `NEXT_PUBLIC_*` values at build time, so set them before you build. `npm run start` serves on port 3000. The build copies docs from `docs/cockpit` in the export, or from `docs/public/cockpit` in the source repo. A clean export build completes.

### If port 3000 is taken

`npm run start` stops with `EADDRINUSE`. Pick a free port, for example 3100:

1. In `apps/cockpit/.env.local`, set `COCKPIT_APP_URL=http://127.0.0.1:3100`. It is read when the app starts, so you do not need to build again.
2. From `apps/cockpit`, start the app on that port:

   ```bash
   npm run start -- -p 3100
   ```

3. In your local copy of `supabase/config.toml`, add `"http://127.0.0.1:3100/**"` to `additional_redirect_urls`, then run `supabase stop` and `supabase start`. Invite links need this. Signing in with the code works without it.

Use the new port wherever these pages say 3000, including the MCP address: `http://127.0.0.1:3100/api/mcp`. If you connect a provider such as [Google](/docs/cockpit/self-host/google), also set the function secret `OAUTH_UI_RETURN_ORIGINS` to the exact origin you open in the browser. Without it, the provider does not send you back to Cockpit.

## Auth URLs

Set `COCKPIT_APP_URL` to the Cockpit origin, for example `https://cockpit.example.com`. Invites redirect to `https://cockpit.example.com/login`.

In Supabase Auth, add that `/login` URL to **Redirect URLs**. **Site URL** stays the API host that serves the OAuth consent page. It is not the Cockpit origin. On a local stack, leave `site_url` in `supabase/config.toml` as shipped. The invite email href must be `{{ .ConfirmationURL }}`, which carries the allowlisted redirect. Do not use `{{ .SiteURL }}` as the href.

## Sign-in email must carry the code

The login form signs people in with a 6-digit code. Supabase's default **Magic Link** email contains only a link, and that link does not sign anyone in to Cockpit. Edit the Magic Link email template so it includes the code:

```html
<p>Your Cockpit sign-in code: {{ .Token }}</p>
```

On a hosted project, edit **Authentication → Emails → Magic Link**. On a local stack, point `config.toml` at a template file and restart with `supabase stop` and `supabase start`:

```toml
[auth.email.template.magic_link]
subject = "Your Cockpit sign-in code"
content_path = "./supabase/templates/magic_link.html"
```

The repository does not ship that file. Create `supabase/templates/magic_link.html` yourself. Its content is the `<p>Your Cockpit sign-in code: {{ .Token }}</p>` line shown earlier in this section. The path is relative to the repo root.

MCP OAuth consent is a different URL. `supabase/config.toml` points the OAuth server authorization path at the `auth-pages` Edge Function, not at Cockpit `/login`.

`site_url` and `additional_redirect_urls` in the shipped `supabase/config.toml` are placeholders (`https://your-project-ref.supabase.co` and `https://cockpit.example.com/...`). They apply to a local stack only. On a hosted project, set **Site URL** and **Redirect URLs** in the dashboard under **Authentication → URL Configuration**, with the values described under Auth URLs above. The hosted dashboard steps are not rehearsed against a clean project.

## Sign-in form

The login page is email plus a one-time code. The email field starts empty.
