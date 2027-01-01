---
title: Requirements
description: What a self-hosted Cockpit install expects before you create a project.
keywords: self-host, postgres, node, supabase
section: self-host
order: 1
status: published
unlisted: true
---

# Requirements

> **Pre-release.** The local install is verified through the first task on a clean stack: `supabase start`, `node scripts/setup.mjs` (asks for the first admin's email), sign in, and `task_create` from the session and over MCP. The hosted Supabase path (`supabase link`, `db push`, `functions deploy`) is not rehearsed; report anything that does not match these steps.

You bring the database and the app host. Cockpit does not ship as a managed service.

The database ships as one migration, `supabase/migrations/00000000000000_baseline.sql`: a schema-only baseline with reference rows and no operator data.

## Runtime

| Piece | Requirement |
|---|---|
| Node.js | 22 or newer, for the repo tooling and for `apps/cockpit` |
| Package manager | npm |
| App host | Any Node 22 host. On Vercel, set the project root to `apps/cockpit` |
| Database | Your own Supabase project, Postgres 17 (`major_version` in `supabase/config.toml`). A local `supabase start` runs the Postgres 17 image that your CLI version pins (17.6 with CLI 2.75.0) |
| CLI | Supabase CLI, for `link`, `db push`, and `functions deploy`. This release was installed with CLI 2.75.0 |
| Local stack | Docker, only if you run `supabase start` on a machine. A first run downloads several GB of images |
| Shell tools | `psql`. The setup command (`node scripts/setup.mjs`) uses it to run `supabase/seed.sql` again after it creates the first admin. `curl` is only needed for the optional connection checks |

## Get the code

Clone the repository and pin a release tag. Releases are tags named `vX.Y.Z`. Do not run the head of the default branch in production.

```bash
git clone https://github.com/cloudbeastio/chytr.git
cd chytr
git checkout v0.1.10
```

The tree holds three directories you use:

- `apps/cockpit`: the app
- `supabase/`: the baseline migration, `seed.sql`, `config.toml`, and the Edge Functions
- `docs/cockpit`: these pages

It also holds `scripts/setup.mjs`, the setup command. After the database is up you run it once; it asks for an email address and makes that person the first admin and owner. See [First user](/docs/cockpit/self-host/first-user).

## Extensions the migrations enable

These are the extensions migrations actually `CREATE`:

- `pgcrypto`
- `uuid-ossp`
- `vector`
- `pg_trgm`
- `pgmq`
- `pg_net`
- `pg_cron`
- `hstore`

`pgflow` is not a Postgres extension. Migrations create a `pgflow` schema and load SQL into it. Do not look for `CREATE EXTENSION pgflow`.

A local `supabase start` provides every extension in the list. The hosted path is not rehearsed. On a hosted Supabase project, open **Database → Extensions** in the dashboard and confirm that `pgmq`, `pg_cron`, `pg_net`, and `vector` are offered on your plan before you run `supabase db push`. If one is missing, `db push` fails at its `CREATE EXTENSION` statement.

## What you do not get

Cockpit is single tenant: one install serves one organization. Hosting several tenants on one database is not supported.

A self-host starts as your project. You do not receive another operator's accounts, mail, meetings, or approval history. `supabase/seed.sql` is the self-host seed, not a migration: three domains (`ld`, `cb`, `shared`), the `projects_creation_gate` actor, and, once an auth owner exists, one default project. `supabase start` runs it. Run it again after [First user](/docs/cockpit/self-host/first-user). Read [Database and Edge Functions](/docs/cockpit/self-host/database) before you run it.

## Config uses placeholders

`supabase/config.toml` ships with `project_id = "your-project-ref"`, a placeholder `site_url`, and example redirect URLs (`https://cockpit.example.com/login`, plus `127.0.0.1:3000` and `localhost:3000` for local runs). Link the CLI at your own ref when you reach the database step, and replace the example origin with yours.

## Credentials you need

For a hosted project the CLI needs two credentials of your own: a Supabase access token (`supabase login`) to link the project and to deploy functions, and the project's database password for `supabase db push`. The app needs the project URL, the anon or publishable key, and the service-role key, listed on [App and environment](/docs/cockpit/self-host/app). A local stack needs none of these. `supabase start` prints local keys.
