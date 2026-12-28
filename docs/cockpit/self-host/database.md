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

> **Pre-release.** The local install is verified through the first task on a clean stack: `supabase start`, `node scripts/setup.mjs` (asks for the first admin's email), sign in, and `task_create` from the session and over MCP. The hosted Supabase path (`supabase link`, `db push`, `functions deploy`) is not rehearsed; report anything that does not match these steps.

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

The CLI applies `supabase/migrations` in filename order and records them in `supabase_migrations.schema_migrations`. That is the frozen baseline, `00000000000000_baseline.sql`, and then one `<version>_release_<line>.sql` file per release since v0.1.4 (see [Upgrading](/docs/cockpit/self-host/upgrading)). A second `db push` reports `Local database is up to date` (or the remote equivalent). Do not edit a migration after it has been applied. Do not run dashboard DDL as a substitute.

The baseline needs the extensions listed in [Requirements](/docs/cockpit/self-host/requirements). A local `supabase start` provides all of them.

## Local stack

From the repo root, `supabase start` applies every file in `supabase/migrations` (the baseline, then the release files), then serves Auth, REST, and Edge Functions. It prints the API URL and the local keys. Put those in `apps/cockpit/.env.local`. A local run does not use `supabase link`, `supabase db push`, or `supabase functions deploy`. `functions deploy` needs a linked hosted project. The hosted link path above is still unrehearsed.

`supabase start` on a current CLI prints the keys as **Publishable** and **Secret**. Publishable is the value for `NEXT_PUBLIC_SUPABASE_ANON_KEY`. Secret is the value for `SUPABASE_SERVICE_ROLE_KEY` and for the service-role calls in [First user](/docs/cockpit/self-host/first-user).

If another local Supabase project is already running on the machine, `supabase start` stops with `Bind for 0.0.0.0:54322 failed: port is already allocated`. Either stop that project (`supabase stop --project-id <its id>`) or give this one its own ports in your local copy of `supabase/config.toml` (`port` under `[api]`, `[db]`, `[studio]`, `[inbucket]` and `[analytics]`, plus `shadow_port` under `[db]`). The shipped file has no `[inbucket]` and no `[analytics]` section, so add each with `enabled = true` and a `port`. The defaults they replace are 54321 (API), 54322 (database), 54323 (Studio), 54324 (mail catcher) and 54327 (analytics); a start that gets past the database port can still stop on 54327.

Then use your ports wherever these pages use a default. Every `curl` example that names `http://127.0.0.1:54321` means the API URL that `supabase start` printed, the `psql` examples use the database port, and the sign-in email is at the mail catcher (Mailpit) URL from the same output. The app's own URL, `http://127.0.0.1:3000`, does not change.

### The owner id

The baseline contains no real user id. About 30 functions and 12 column defaults assign one fixed owner id to records that agents and background jobs create. The setup command creates the first admin with that id, so those records belong to a real person. See [First user](/docs/cockpit/self-host/first-user). Until the setup command has run, no user holds the id and writes that assign it fail on the owner foreign key.

**New project** from the UI goes through the project gate: it creates a pending `project_create` approval, and the project is written when that approval is approved. The gate lets the owner id through, which is now the first admin. Before v0.1.6 the first user had a different id and approving the card produced another pending card instead of the project. The approve step was not walked through the UI again on v0.1.6; report it if the project does not appear. The self-host seed registers the `projects_creation_gate` actor that the gate writes its card as, and creates the `Default` project that the first `task_create` uses.

`db push` does not run `supabase/seed.sql`. `supabase start` and `supabase db reset` do. The seed inserts the three domains, the `projects_creation_gate` actor and the actors that approval cards are written as. It skips the default project until the first admin exists. The setup command (`node scripts/setup.mjs`) creates that person and then runs the same file again, which fills `public.projects` and `app_settings.default_project_id`. Neither `db push` nor the seed creates a user. See [First user](/docs/cockpit/self-host/first-user).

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
