# Contributing

Thanks for your interest. This page explains how to get a working copy, how changes reach this
repository, and what we look for in a pull request.

> **Pre-release.** The project is not yet a supported install. Expect rough edges, and expect
> the contribution process below to change before the first supported release.

## Before you start

- **Security problems:** do not open an issue or pull request. Follow [SECURITY.md](SECURITY.md).
- **Bigger changes:** open an issue first and describe the problem you want to solve. Changes to
  the database schema, authorisation or the MCP tool surface are easier to land when we agree
  the approach before you write the code.
- **Conduct:** everyone taking part follows the [Code of Conduct](CODE_OF_CONDUCT.md).

## Development setup

The self-host pages are the setup guide. Follow them in order against a Supabase project you
own (a free project or a local stack):

1. [Requirements](docs/cockpit/self-host/requirements.md): Node 22+, npm, the Supabase CLI, and
   Docker if you run a local stack.
2. [Database and Edge Functions](docs/cockpit/self-host/database.md): link your own project,
   apply `supabase/migrations/`, deploy `supabase/functions/`.
3. [App and environment](docs/cockpit/self-host/app.md): configure `apps/cockpit` and run it.
4. [First user](docs/cockpit/self-host/first-user.md): run `node scripts/setup.mjs`. It asks for
   an email address and makes that person the first admin and owner.

Then, for day-to-day work on the app:

```bash
cd apps/cockpit
npm install
npm run dev
```

Never point a development checkout at someone else's project, and never commit real keys,
`.env` files, customer data or project refs. `supabase/config.toml` holds placeholders on
purpose; link the CLI to your own ref instead of editing it.

## How changes flow

This repository is a **published snapshot**, not the place where development happens day to
day.

- The project is developed in a private upstream repository. That repository is the source of
  truth for the code, the migrations and these documents.
- Each release here is a **fresh-history snapshot** generated from upstream by an export
  pipeline (see [EXPORT.md](EXPORT.md)). The pipeline scrubs operator-specific data, rebuilds
  the schema baseline and runs install and security checks before a release is published.
- Because of that, a pull request opened here is **not merged directly**. A maintainer reviews
  it, ports the accepted change into upstream, and it ships here in the next release. You keep
  the credit: we name contributors in the release notes and keep a `Co-authored-by` trailer
  where the change is ported as a commit.
- Files under `supabase/migrations/` are generated. Do not edit the baseline. If your change
  needs a schema change, describe it in the pull request (or add a new migration file after the
  baseline) and the maintainers will fold it into upstream's migration history.

## Pull request expectations

- **One change per pull request.** Keep unrelated refactors and formatting out of it.
- **Explain why.** Say what problem it solves and how you tested it. Screenshots help for UI
  changes.
- **Tests.** Add or update tests for behaviour you change. Database changes should come with
  SQL assertions; authorisation changes should test both the allowed and the refused caller.
- **Security-sensitive code.** Every new `public` table enables row-level security. Every new
  `SECURITY DEFINER` function checks who is calling inside the function body and is granted only
  to the roles that need it. Never grant anything to `anon` unless it is meant to be public.
- **No private data.** No real names, emails, hostnames, keys or IDs from your own deployment.
  Use `example.com` and placeholder values.
- **Small, reviewable diffs** land fastest. A maintainer may ask for changes or split a large
  pull request.

## License

The project is distributed under the license in [LICENSE.md](LICENSE.md). Read it before you
contribute. chytr is source-available under the Functional Source License (FSL-1.1-ALv2); each
release becomes Apache 2.0 after two years. Until then the license restricts competing commercial
use. By submitting a contribution you agree that it is licensed under the same terms as the
project.

