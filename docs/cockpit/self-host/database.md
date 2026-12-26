---
title: Database and Edge Functions
description: Intended commands to apply migrations and deploy Edge Functions on your project.
keywords: database, migrations, edge functions, postgres
section: self-host
order: 2
status: published
unlisted: true
---

# Database and Edge Functions

> **Pre-release.** The local install is verified through the first task on a clean stack: `supabase start`, `bootstrap_owner`, re-run `supabase/seed.sql`, sign in, and `task_create` from the session and over MCP. The hosted Supabase path (`supabase link`, `db push`, `functions deploy`) is not rehearsed; report anything that does not match these steps.

Apply the database before you deploy the app. The app calls RPCs that the migrations define.

## Link your project

From the repo root, point the CLI at the project you created. Do not use the `project_id` committed in `supabase/config.toml`.

```bash
supabase link --project-ref <your-project-ref>
```

`supabase link` stores the ref you pass under `supabase/.temp/`, and later `db push` and `functions deploy` commands use it. The `project_id` in the shipped `config.toml` is the placeholder `your-project-ref` and names the local stack only. The hosted link path is not rehearsed. Before `db push`, run `supabase projects list` and confirm the linked project is the one you created.

## Apply migrations

```bash
supabase db push
```

The CLI applies `supabase/migrations` in filename order and records them in `supabase_migrations.schema_migrations`. Today that is one file, `00000000000000_baseline.sql`. A second `db push` reports `Local database is up to date` (or the remote equivalent). Do not edit a migration after it has been applied. Do not run dashboard DDL as a substitute.

The baseline needs the extensions listed in [Requirements](/docs/cockpit/self-host/requirements). A local `supabase start` provides all of them.

## Local stack

From the repo root, `supabase start` applies `00000000000000_baseline.sql`, then serves Auth, REST, and Edge Functions. It prints the API URL and the local keys. Put those in `apps/cockpit/.env.local`. A local run does not use `supabase link`, `supabase db push`, or `supabase functions deploy`. `functions deploy` needs a linked hosted project. The hosted link path above is still unrehearsed.

`supabase start` on a current CLI prints the keys as **Publishable** and **Secret**. Publishable is the value for `NEXT_PUBLIC_SUPABASE_ANON_KEY`. Secret is the value for `SUPABASE_SERVICE_ROLE_KEY` and for the service-role calls in [First user](/docs/cockpit/self-host/first-user).

If another local Supabase project is already running on the machine, `supabase start` stops with `Bind for 0.0.0.0:54322 failed: port is already allocated`. Either stop that project (`supabase stop --project-id <its id>`) or give this one its own ports in your local copy of `supabase/config.toml` (`port` under `[api]`, `[db]`, `[studio]` and `[inbucket]`, plus `shadow_port` under `[db]`). The shipped file has no `[inbucket]` section, so add one with `enabled = true` and a `port`. Then use those ports wherever these pages say `54321` or `54322`.

### Known issue: placeholder owner id

The baseline contains no real user id, but about 40 functions and 12 column defaults still refer to a fixed placeholder owner id instead of `app_settings.owner_user_id`. The self-host seed creates the one default project `task_create` uses, after `bootstrap_owner`. A later **New project** from the UI is a different path:

- **New project** in Cockpit does not create the project. It creates a pending `project_create` approval, and approving it creates another pending approval instead of the project. The project gate exempts only the placeholder id, not your owner.
- The baseline migration still ships `ops.agent_actors` empty. The self-host seed registers `projects_creation_gate` so that diverted approval can be written.

The seed's default project is what the first `task_create` uses. Extra projects from the UI stay on this gate until the placeholder owner id is fixed in the baseline.

`db push` does not run `supabase/seed.sql`. `supabase start` and `supabase db reset` do. The seed inserts the three domains and the `projects_creation_gate` actor. It skips the default project until `bootstrap_owner` has created the auth user, then a second run of the same file fills `public.projects` and `app_settings.default_project_id`. Neither path creates a user. See [First user](/docs/cockpit/self-host/first-user).

## Edge Functions

Sign-in and the task board use Supabase Auth and PostgREST RPCs. They do not require an Edge Function. You need functions when you turn on the features that call them:

| Need | Function area |
|---|---|
| Agents over MCP | `mcp` (the app proxies `/api/mcp` to it) |
| OAuth consent for MCP clients | `auth-pages` |
| Provider connect in Settings | `oauth-integrations` |
| Scheduled agent dispatch | Not in this release. The scheduler functions (`ops-heartbeat`, `ops-dispatch`) are not part of the export, so routines do not fire on a clock. See the note below |
| Mail, calendar, and meeting sync | the sync functions for the providers you connect |
| Search embeddings | `rag-worker` and the `search` function |

**Scheduled agent dispatch is not included.** The function that ticks routines and the function that wakes a runtime on a schedule are operator fleet code and are left out of this tree. Routine rows, the Queues screen and the `cron` jobs exist in the schema, but nothing ticks them on a fresh install. A task still reaches an agent when the agent polls or claims it over MCP. See [Queues](/docs/cockpit/features/queues).

The intended deploy is every function under `supabase/functions`:

```bash
supabase functions deploy
```

`functions deploy` needs a linked project. Without `supabase link` it stops with `Cannot find project ref. Have you run supabase link?`.

`supabase/config.toml` declares `verify_jwt` per function. Most workers are `verify_jwt = false` because cron calls them without a user JWT. Do not add a second shared-secret check that rejects those calls.

A full `supabase functions deploy` against a hosted project is not rehearsed. Sign-in and an idle task board need no function. MCP needs `mcp`, and MCP OAuth clients also need `auth-pages`. To deploy only those:

```bash
supabase functions deploy mcp
supabase functions deploy auth-pages
```

Set only the function secrets you use (`supabase secrets set`). Typical ones are an Anthropic key for agent passes that call that API, an xAI key if you use those routes, and OAuth client credentials for Google, Notion, X, or GitHub if you enable those integrations. Cockpit loads without them. The related screens stay idle.

A function's secret names are the names it reads with `Deno.env.get`. List them from the tree:

```bash
grep -rhoE "Deno\.env\.get\(['\"][A-Z0-9_]+" supabase/functions | sort -u
```

`SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, and `SUPABASE_DB_URL` are provided by the platform. Do not set them.
