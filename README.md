# chytr

Think of this site as a thesis to be tested against. It is my point of view on how an organization adopts AI, written down as work you can copy.

A lot of what is sold about AI agents right now is snake oil. This is how it can really be done, shown on real work. The code opens to everyone soon, so you can check it yourself.

A company can hand its work to AI agents and still own its business, if it keeps the decisions, keeps the record, and can check the work.

Argue with it in public. Reply to us on X at [@cloudbeast_llc](https://x.com/cloudbeast_llc) and say which part you think is wrong.

## What is here and where to find it

Each row links the published page. When the same page is also in this repository, the last column has its path, so you can read it offline.

| If you want | On the site | In this repository |
|---|---|---|
| What chytr is and how its screens are organized | [Overview](https://www.chytr.ai/docs/getting-started/overview) | [`docs/cockpit/getting-started/overview.md`](docs/cockpit/getting-started/overview.md) |
| The ideas: agents propose, people decide | [Core concepts](https://www.chytr.ai/docs/getting-started/core-concepts) | [`docs/cockpit/getting-started/core-concepts.md`](docs/cockpit/getting-started/core-concepts.md) |
| To see it working in a few minutes | [Quickstart](https://www.chytr.ai/docs/getting-started/quickstart) | [`docs/cockpit/getting-started/quickstart.md`](docs/cockpit/getting-started/quickstart.md) |
| A real job done start to finish | [Guides](https://www.chytr.ai/docs/guides) | Site only |
| What each screen does | [Feature pages](https://www.chytr.ai/docs/features) | [`docs/cockpit/features/`](docs/cockpit/features/) |
| To run it yourself | [Self-host](https://www.chytr.ai/docs/self-host), [Requirements](https://www.chytr.ai/docs/self-host/requirements) | [`docs/cockpit/self-host/`](docs/cockpit/self-host/), [`docs/cockpit/self-host/requirements.md`](docs/cockpit/self-host/requirements.md) |
| What an agent can call | [MCP tools](https://www.chytr.ai/docs/reference/mcp-tools) | [`docs/cockpit/reference/mcp-tools.md`](docs/cockpit/reference/mcp-tools.md) |
| With which permissions, and how API keys work | [Permissions](https://www.chytr.ai/docs/reference/permissions), [API keys](https://www.chytr.ai/docs/features/api-keys) | [`docs/cockpit/reference/permissions.md`](docs/cockpit/reference/permissions.md), [`docs/cockpit/features/api-keys.md`](docs/cockpit/features/api-keys.md) |

For agents: [`docs/cockpit/llms.txt`](docs/cockpit/llms.txt) lists the product and reference pages with a one-line summary each, and [`docs/cockpit/llms-full.txt`](docs/cockpit/llms-full.txt) is their full text in one file. The install pages are in [`docs/cockpit/self-host/`](docs/cockpit/self-host/). On the site, the same two files are [llms.txt](https://www.chytr.ai/docs/llms.txt) and [llms-full.txt](https://www.chytr.ai/docs/llms-full.txt), and they include the install pages and the guides.

## What chytr is

A self-hostable task, approvals and agent-coordination workspace: a Next.js app (`apps/cockpit`)
over your own Supabase project (`supabase/`).

> Local install is verified through the first task on a clean stack: `supabase start`, `node scripts/setup.mjs` (asks for the first admin's email), sign in, and `task_create` from the session and over MCP.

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

To have your own agent do the setup with you, give it this repository and the [setup guide for agents](docs/cockpit/self-host/setup-guide.md).

What each release changed is in [CHANGELOG.md](CHANGELOG.md).

To upgrade a local or throwaway stack, run `node scripts/upgrade.mjs` after you check out the new release. It refuses anything that looks like production; a production install follows the manual steps on the Upgrading page.

## First admin

After the database is up (`supabase start` on a local stack, `supabase db push` on a hosted project), run the setup command. It asks for an email address:

```bash
node scripts/setup.mjs
```

For an unattended install, pass the address: `node scripts/setup.mjs --email you@example.com`.

The command creates that person as the first admin and the owner of the install, and creates the default project. Records that agents create belong to this person. It is safe to run again with the same address; a different address is refused.

Sign-in is by a 6-digit code sent by email. Supabase's default sign-in email carries only a link, so add the code to the Magic Link email template before the first sign-in: see [App and environment](docs/cockpit/self-host/app.md).

Do not add the first user by hand in the Supabase dashboard. The first admin needs the fixed owner id that only the setup command sets, and `bootstrap_owner` refuses a user without it. Add everyone else from the app's users screen after you sign in.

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
