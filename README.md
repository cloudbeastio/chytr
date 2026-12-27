# chytr

A self-hostable task, approvals and agent-coordination workspace: a Next.js app (`apps/cockpit`)
over your own Supabase project (`supabase/`).

> Local install is verified through the first task on a clean stack: `supabase start`, `bootstrap_owner`, re-run `supabase/seed.sql`, sign in, and `task_create` from the session and over MCP.

## What is in this tree

| Path | What |
|---|---|
| `apps/cockpit` | The web app (Next.js, Node 22+) |
| `supabase/migrations/00000000000000_baseline.sql` | One consolidated, scrubbed schema baseline for an empty database |
| `supabase/functions` | Edge Functions (MCP server, OAuth consent, workers). Operator fleet functions are not included |
| `supabase/config.toml` | Placeholder project config. Link your own project |
| `docs/cockpit` | Self-host and product docs. Start at the [docs index](docs/cockpit/README.md) |
| `LICENSE.md` | Functional Source License, Version 1.1, ALv2 Future License (FSL-1.1-ALv2) |

The seed adds setup rows only (domains, the project-creation actor, a default project, and the two settings that start a new install on the New UI). A fresh install has no accounts, contacts, tasks or approvals.

## Docs

[docs/cockpit/README.md](docs/cockpit/README.md) is the index of every page. The feature pages follow the app's navigation: Home, Inbox, Work and Organization. [The New UI](docs/cockpit/features/new-ui.md) explains that layout, which a new install starts on.

The docs are also published at [chytr.ai/docs](https://www.chytr.ai/docs). The project site is [chytr.ai](https://chytr.ai).

## Get the code

The clone command and the current release tag are in [Requirements → Get the code](docs/cockpit/self-host/requirements.md#get-the-code). Releases are tags named `vX.Y.Z`.

## Self-host

Read these in order:

1. [Requirements](docs/cockpit/self-host/requirements.md)
2. [Database and Edge Functions](docs/cockpit/self-host/database.md)
3. [App and environment](docs/cockpit/self-host/app.md)
4. [First user](docs/cockpit/self-host/first-user.md)
5. [Upgrading](docs/cockpit/self-host/upgrading.md)

## First owner

After the database is up (`supabase start` on a local stack, `supabase db push` on a hosted project), create your auth user (Supabase dashboard or the Auth admin API). Then run as the service role:

```sql
select public.bootstrap_owner('you@example.com');
```

This claims the install. It sets the owner setting, the admin profile flag, the admin permission set and the owner membership for that user. It runs once. A second call raises `owner already set`.

Run `supabase/seed.sql` again so the default project exists.

To let an agent work, issue an API token and connect an MCP client. Both steps are on the [First user](docs/cockpit/self-host/first-user.md) page.

## Scrub gate

The private build tree enforces that nothing operator-specific lands here (UUIDs, emails,
hostnames, project refs, task ids, keys, seed rows). See `scripts/oss-scrub-check.mjs` in the
source repository.

## Security and contributing

- [SECURITY.md](SECURITY.md): how to report a vulnerability privately, the threat model this
  release is built for, and the known issues with their tracked fixes. Read it before you deploy.
- [CONTRIBUTING.md](CONTRIBUTING.md): development setup and how changes reach this repository.
- [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md): Contributor Covenant 2.1.

## License

chytr is source-available under the Functional Source License (FSL-1.1-ALv2); each release becomes Apache 2.0 after two years.

[LICENSE.md](LICENSE.md) is the binding text (SPDX: `FSL-1.1-ALv2`). In short, you may use,
copy, modify and redistribute chytr for any purpose except a Competing Use: making it available
to others in a commercial product or service that substitutes for it (or for another product or
service the licensor offers using it), or that offers the same or substantially similar
functionality. See https://fsl.software for background.
