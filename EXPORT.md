# Export pipeline

This tree is not edited by hand. It is generated, weekly, from a private source repository by a
repeatable pipeline, and published with fresh git history. This page documents that pipeline so
a release needs no hand edits.

> Nothing here publishes anything by itself. Publishing is an explicit step run by a human (or a
> job holding the publish credential). Dry-run is the default everywhere.

## One command

```bash
npm run oss:export -- --out <dir>   # fresh export -> scrub gate -> security tests -> install smoke
npm run oss:scrub                   # scrub gate only, over a tree (default: the committed snapshot)
npm run oss:smoke -- --dir <dir>    # install smoke only, on a given export
```

A failing step stops the run. The export needs a scratch Postgres (an existing server through
`PGHOST`, or local Postgres 16 binaries, with pgvector available); with none it fails loudly
instead of falling back to anything weaker. Every step runs on the fresh export directory, never
on the committed snapshot.

**The export runs once a week, not on every change.** The weekly job is the only thing that
writes this tree: it exports, runs the scrub gate, the baseline security tests, the dump
determinism test and both install smokes on the fresh export, and only if all of them pass does it
refresh the snapshot through one pull request. Changes to the source trees never regenerate or
commit this tree, and a per-change guard rejects any change to it outside the weekly refresh.

## The manifest

`scripts/oss/manifest.json` (in the source repository) is the only configuration. A weekly run
changes data, not code.

| Key | What it controls |
|---|---|
| `out`, `templateDir` | Output directory and the hand-authored files copied in verbatim (`README`, `LICENSE`, this page, the public CI) |
| `trees[]` | Source to destination copies (`apps/cockpit`, docs, edge functions). `excludeTopLevelDirs` omits whole edge functions |
| `excludeDirs`, `excludeFileRegex`, `keepFileRegex`, `binaryFileRegex` | File filters. Env files are never copied except `.env.example` |
| `omittedFeatures` | Human-readable list of what the cut leaves out (agent fleet, publishers, fleet cron) |
| `supabaseConfig` | Placeholder project id, site URL and redirect list written into `config.toml` |
| `sql.refTables` | Allowlist of reference-data tables whose seed rows ship (scopes, permission sets, contracts). Everything else is dropped from the baseline |
| `sql.dropStatementPatterns` | Statements removed outright (for example operator-specific desk seeding) |
| `sql.preRules` | Text rewrites applied to migrations before the squash |
| `scrub.textRules`, `scrub.nameMap` | Ordered rewrite rules for every text file. Functional renames come first so the database and the app stay consistent |
| `release` | Release line, branch prefix, `baselineThrough` and `baselineSha256` (see below) |
| `publicCi` | Public CI: the generated `scripts/ci/smoke-config.json`, tables that must start empty, and the files a release must contain |
| `gate.allowStrings` | Per file, exact strings removed before scanning (the licensor line in the licence). No file is exempt; the licence and the report are scanned like everything else |

## The baseline

The shipped baseline is a **schema-only dump of the final schema**, not a concatenation of
migrations. It is deterministic (same input, same bytes), so week-over-week diffs are reviewable,
and it carries no migration history: no migration filenames, no authored headers, no tool-version
comments.

How it is produced (`scripts/oss-baseline-dump.mjs`, called by the export):

1. The private migrations are filtered and scrubbed into an internal script (operator seed rows
   dropped, reference data from `sql.refTables` kept, fleet `cron.schedule` calls neutralised).
   That script is an input to the next step only. It is never shipped.
2. It is applied to a scratch Postgres, with Supabase platform stubs
   (`scripts/oss/smoke/stubs.sql`).
3. The result is written as the final state: `pg_dump --schema-only --no-owner` of the schemas the
   product owns, platform-attached objects (policies, triggers, functions on `auth`/`storage`),
   pgmq queue creation, and the allowlisted reference rows from final state. Uuids and run-time
   timestamps are normalised, so two runs are byte-identical (a test and a CI step check this).
   Bare dates a migration took from the clock (a seed value of `to_jsonb(current_date)`, such as
   `metrics.meeting_capture_start_date`) are normalised too, so the baseline is the same on every
   day: a seed-row value equal to the UTC day of the dump is written back as the install-time
   expression (`CURRENT_DATE`, or `to_jsonb(CURRENT_DATE)` for a JSON string), so an install records
   its own day exactly as the original migration would. A run day inside a longer string becomes
   `2026-01-01`. Scope: seed rows in the dump only; earlier, authored dates are kept, and live
   migrations and metrics are untouched. A date literal authored on the day of an export looks like
   a clock value and is rewritten that day only, so re-export once the day after authoring it.

Trade-offs: the dump shows the real end state and is about half the size of a squash, but it
depends on the stubs being faithful. GRANTs are kept on purpose (Supabase roles need them, so
`--no-privileges` would break an install). A new table in a platform schema fails the export
loudly instead of being guessed at. Pin the Postgres major used for `pg_dump` (CI uses 16) so
the bytes do not move with the client version.

### Frozen baseline plus one incremental per release

`release.baselineThrough` is the last source migration folded into the baseline and
`release.baselineSha256` pins its bytes. The baseline is frozen at the schema the first tagged
release shipped, so `supabase db push` on any install has already recorded it. From then on:

- the baseline is rebuilt from migrations up to that version and **must hash to the pinned value**;
  a rule change that would alter it fails the export (cut a new major and re-pin with
  `--rebaseline`, never edit it in place);
- migrations after that version ship as **one incremental file per release**,
  `supabase/migrations/<last-version>_release_<line>.sql`. A fresh install applies the baseline and
  then every incremental; an upgrade applies only the incrementals it has not recorded;
- `release.incrementals` lists the releases already cut after the baseline, oldest first, each as
  `{ "line", "through", "sha256" }`. Each keeps its own file, covering the migrations after the
  previous cut up to `through`, and its bytes are pinned: a rule change that would alter a released
  file fails the export. Migrations after the last listed cut become the file for the current line.

An incremental is built from the migration text, not from a dump: statements are filtered and
scrubbed like the baseline's input, and every comment outside a function body is removed, so no
author note or file name ships. Function bodies are kept as written.

**When the release line moves on** (the same change that sets `release.line` to the next version):
run `node scripts/oss-export.mjs --pin` on the commit the outgoing release was exported from, and add
the `cut:` line it prints to `release.incrementals`. Skipping this is caught twice: `oss-publish`
refuses a release that changes or drops a migration file the parent release has, and the public
CI job "Upgrade from the previous release" fails.

## The changelog

`CHANGELOG.md` and `docs/cockpit/self-host/changelog.md` are the same text. It is written once, in the
source of that docs page, and the exporter writes the root file from it. `oss-publish --notes <file>`
takes the entry of the version being cut out of `CHANGELOG.md`, and that is the GitHub release body.

Every change that alters the release adds its own lines to the entry of the release it ships in. The
export stops when the version being cut has no complete entry: something under Added, Changed or
Fixed, plus Known issues and Upgrade. `oss-publish` checks the same thing on the tree it is given.
Entries hold no links, so the text reads the same in all three places.

## The scrub gate

`scripts/oss-scrub-check.mjs` fails the build if anything private appears under `oss/`: operator
or workspace identifiers, any uuid that is not a placeholder, emails, internal hostnames, project
refs, task ids, names of customers or contacts, internal paths, 32-hex ids, key material, JWTs,
and seed rows for operator tables in SQL. A scrub miss becomes a new gate pattern and a new
manifest rule, not a one-off edit. The gate runs on the fresh export every week, and again inside
`oss-publish` before anything is released. `--drift` (`npm run oss:drift`) still compares the
committed tree with a fresh export, but it is a local diagnostic, not a gate: between weekly runs
the committed snapshot is expected to lag the source.

## The install smoke

`scripts/oss/smoke/install-smoke.mjs` has two modes.

- **Stub mode (default, local and the first CI job).** A scratch Postgres plus platform stubs
  (`stubs.sql`) plus a role and ownership model of a real Supabase project (`stubs-roles.sql`):
  `storage.buckets` and `auth.*` are owned by `supabase_storage_admin` / `supabase_auth_admin`, the
  baseline is applied by an **unprivileged** role (the stand-in for Supabase's `postgres`), and
  Supabase's default privileges (EXECUTE on every new function to `anon`, `authenticated`,
  `service_role`) are emulated. Stubs created as the superuser would hide "must be owner" errors and
  the default-privilege re-grants, so they are not used for ownership.
- **Real mode (`OSS_SMOKE_REAL=1`, the `smoke-real` CI job).** A `supabase/postgres` image with the
  real roles, extensions and default privileges; no stubs. The baseline is applied as `postgres`,
  exactly like `supabase db push`. Run it locally with Docker:
  `docker run -d -e POSTGRES_PASSWORD=postgres -p 5432:5432 supabase/postgres:17.11.0.018` then
  `PGHOST=localhost PGPASSWORD=postgres OSS_SMOKE_REAL=1 node scripts/oss/smoke/install-smoke.mjs`
  (`pg_dump` must be version 17; set `OSS_PG_DUMP`).

Both modes apply the baseline and every incremental strictly in one transaction, then check (the upgrade path has its own check, below):

- the baseline never `ALTER`s a platform-owned table;
- no cron jobs; before setup the owner setting is the install owner id and no user holds it;
- `bootstrap_owner(email)` is **denied to `anon` and `authenticated`** (42501), `PUBLIC` has no
  EXECUTE, `service_role` has it; it refuses a user made by hand and names the setup command; run as
  `service_role` for the first admin (the user holding the install owner id, which `scripts/setup.mjs`
  creates) it claims the install, any later call raises `owner already set`, and there is exactly one
  owner membership;
- no function still carries our own name in its owner constant (the export renames it);
- `anon` can EXECUTE only the allowlisted functions (`sql.dump.hardening.anonExecuteAllowlist` in the
  manifest) and `PUBLIC` can EXECUTE none, across `public`, `ops`, `decisions`, `util`;
- `anon` and `authenticated` hold exactly the table, view and sequence grants listed in
  `sql.dump.hardening.clientTableGrants` (nothing on `integration_secrets`). `pg_dump` drops every
  `REVOKE`, so a revoke older than the baseline has to be restated in a release incremental;
- `rag_hybrid_search_rrf` (semantic search over `rag_chunks`) is not executable by `anon`, and runs as
  the caller (`SECURITY INVOKER`, `search_path` pinned) so `rag_chunks` RLS applies: user A passing
  user B's id as `p_owner_user_id` gets none of B's chunks, while `service_role` (edge functions,
  BYPASSRLS) can still scope by an explicit owner. The smoke seeds two users' chunks and asserts all
  four cases, in every storage shape and on the real `supabase/postgres` image;
- RLS is enabled on every table in those schemas (exceptions only via `rlsExceptions`);
- no operator CRM, task or fleet rows, and a row dump of the product schemas passes the scrub gate.

### Hardening section of the baseline

The generator appends a deterministic section (`hardeningSection` in `scripts/oss-baseline-dump.mjs`,
data in `sql.dump.hardening`): RLS and policies for tables that had none, `REVOKE ALL ON ALL FUNCTIONS
... FROM PUBLIC, anon`, `ALTER DEFAULT PRIVILEGES ... REVOKE EXECUTE ... FROM PUBLIC, anon` (for
`postgres`, and `supabase_admin` where permitted), a re-grant of the allowlist,
`bootstrap_owner(text)` restricted to `service_role`, `sql.dump.hardening.invokerFunctions` switched to
`SECURITY INVOKER`, and `pinSearchPath` for the `pgflow` definer helpers. Platform-owned tables (`storage.*`, `auth.*`,
...) are never altered: the reference-data insert into `storage.buckets` stays, the `DISABLE/ENABLE
TRIGGER USER` wrapper does not.

Limits: it exercises DDL, grants and the bootstrap path. In stub mode pgmq, pg_net and pg_cron are
stubs. Neither mode deploys Edge Functions or builds the app. A clean-Supabase install following the
self-host pages is a separate test.

### The upgrade smoke

`scripts/ci/upgrade-smoke.mjs` ships in the export and runs in the public CI on every push and pull
request (job "Upgrade from the previous release"). It checks out the previous release tag, installs
it on a `supabase/postgres` service, applies only the migration files that release did not have
(what `supabase db push` does on an existing install), installs the current commit fresh on a second
service, and compares the two: tables, columns, function signatures and grants, policies, triggers,
indexes and constraints must match. Function bodies that differ are listed and do not fail the job.
It does not deploy Edge Functions or run the app.

### The upgrade command

`scripts/upgrade.mjs` ships in the export (it is in `publicCi.requiredFiles`, so a release without it
is refused). It is the one command that upgrades a local or throwaway stack: it checks the target,
applies the new migration files, restarts the local stack so the Edge Functions and `config.toml`
match the checkout, and checks the result. It refuses a linked project that was not marked throwaway
for the run, any database URL that is not loopback, a stack that is not the folder's own, and a
built-in list of project refs kept as hashes. It has no force flag, re-checks the target before each
step that writes, and logs every step to `upgrade-logs/` with keys, passwords and connection strings
removed. Agents may run it; a production install is upgraded by a person with the manual steps in
`docs/cockpit/self-host/upgrading.md`. Its unit tests (`tests/upgrade.test.mjs`) run in the "Unit
tests" job. `supabase functions deploy` against a hosted project is not yet tested.

## First release cut (`--pin`)

This is done once per baseline generation, and again only for a new major. It freezes the baseline
so later releases can only add incremental files. The current generation is pinned (see
`release.baselineThrough` and `release.baselineSha256` in the manifest); the steps below are for the
next major.

```bash
# 1. On the commit you are cutting, with the same Postgres major CI uses:
npm run oss:export -- --out /tmp/chytr
# 2. Print the pin values for that exact baseline:
node scripts/oss-export.mjs --out /tmp/chytr --pin
#    -> pin: "baselineThrough": "<last migration version>", "baselineSha256": "<hash>"
# 3. Write both values into scripts/oss/manifest.json under "release" and commit the manifest only.
npm run oss:export -- --out /tmp/chytr   # must now succeed with the pinned hash
# 4. Run the weekly job (manual dispatch); it refreshes this tree through its snapshot pull request.
```

What it records: `baselineThrough` (migrations up to and including this version are in the frozen
baseline) and `baselineSha256` (the baseline's exact bytes). Afterwards the export fails if the
baseline bytes change, and every later migration ships in the incremental of its release,
`supabase/migrations/<last-version>_release_<line>.sql`. For a new major, change the line, run
the export with `--rebaseline`, pin again.

## Weekly sync

Releases are version branches in the public repository, with fresh history.

| Step | Command | Who |
|---|---|---|
| Regenerate and verify | `npm run oss:export -- --out <dir>` (weekly workflow `oss-weekly-export`) | CI job |
| Review the diff of the generated tree | the weekly snapshot pull request in the source repository, human-merged | a human |
| Build the release repo | `node scripts/oss-publish.mjs --release vX.Y --parent <public repo> --parent-branch main --bundle out.bundle` | CI job (dry-run) |
| Push branch and tag, open the pull request | the same command with `--push <remote>`, then a pull request from `release/vX.Y` | a human (first release), or the publish job (manual dispatch with `publish`, `oss-publish` environment approval) |

`oss-publish` re-runs the scrub gate and refuses to publish on any hit. It never reads the source
repository's history: it initialises a new repository (or clones the public parent branch), copies
`oss/chytr` only, makes one commit per release by a fixed release identity, and creates the branch
`release/vX.Y` and an annotated tag `vX.Y`. If the tree is identical to the parent it exits with
nothing to release. A tag is never moved; a fix is the next version.

### Scheduled job

The weekly workflow (`oss-weekly-export`, Mondays, plus manual dispatch) runs the export, the gate,
the baseline security tests, the dump determinism test and both install smokes on a fresh export of
the main branch, and builds the fresh-history release bundle as an artifact. If everything passes and
the tree changed, it opens one snapshot pull request (closing any older one); a person merges it.
If anything fails, it opens or comments on one issue and refreshes nothing. A failed export, gate or
smoke stops the run before any bundle is built.

### Publish job

The scheduled run never publishes. The publish job runs only on a **manual dispatch from the main
branch with `publish` checked**, after the export and both smokes passed on that same run, and only
through the `oss-publish` deployment environment (give it a required reviewer, so a person approves
every publish). It needs the repository variable `OSS_PUBLIC_REPO` (`owner/name`) and the secret
`OSS_PUBLISH_TOKEN` (fine-grained: contents and pull requests, write, on that one repository).

It stacks the release on the public repository's `main` (`oss-publish --parent <public repo>
--parent-branch main`), so the public history is only release commits; pushes `release/vX.Y` and the
tag `vX.Y`; then opens a pull request from `release/vX.Y` into `main` and a **draft** GitHub release.
A person merges the pull request (merge commit) and publishes the release. A tag that already exists
is never moved, and an identical tree publishes nothing. The first release of a new public `main` is a
manual push (see the publish runbook in the source repository), because there is no release on `main`
to stack on yet.

`oss-publish` also checks release readiness: the licence, `README.md`, `SECURITY.md`,
`CONTRIBUTING.md`, `CODE_OF_CONDUCT.md` and the public CI files (`publicCi.requiredFiles` in the
manifest) must be in the tree. A dry-run lists what is missing; `--push` refuses. Credentials in a
remote URL are never printed.

## Continuous integration in this repository

`.github/workflows/ci.yml` runs on every push and pull request here. It needs no secrets and no
hosted service.

| Job | What it checks |
|---|---|
| App | `npm ci`, `tsc --noEmit` and `next build` for `apps/cockpit`, with placeholder public env values |
| Unit tests | `node --test "tests/**/*.test.mjs"`: the CI scripts and the upgrade command (`scripts/upgrade.mjs`: what it refuses, the re-check before each write, no secrets in the log) |
| Scrub check | `scripts/ci/scrub-check.mjs`: no keys, tokens, JWTs, private keys, real e-mail addresses or real Supabase project refs anywhere; migrations and seed carry only placeholder UUIDs |
| Database | `scripts/ci/install-smoke.mjs` on a `supabase/postgres` service container: every migration applies in one strict transaction as `postgres`; no cron jobs or seed rows; `anon` executes only the allowlist and `PUBLIC` nothing; RLS on every table; `bootstrap_owner` refused to `anon`/`authenticated` and to a hand-made user, claims the install once as `service_role` for the first admin |

`scripts/ci/smoke-config.json` (schemas, the `anon` allowlist, RLS exceptions, tables that must start
empty) is generated by the export from the same hardening data the source repository's smoke uses, so
the two cannot drift. The scrub check here is generic: the source repository's gate, which also knows
private names, runs before every export and every publish.

- Rollback: forward-only migrations. Restore the database backup, point the project back at the
  previous `release/vX.Y` branch, deploy the matching app.

## Adding a rule

1. Reproduce the leak with the gate (`npm run oss:scrub`).
2. Add a rewrite to `scrub.textRules` or `scrub.nameMap`, or a pattern to `sql.dropStatementPatterns`.
3. Add a unit test in `tests/oss-scrub.test.mjs`.
4. Run `npm run oss:export -- --out <dir>`. If the pinned baseline hash changes, that is a major bump.

## Storage-schema guards

The baseline must install whether or not the platform's storage tables exist yet (plain `supabase/postgres`
has `storage.buckets` but no `storage.objects` until the storage service initialises, and the migration role
does not own platform tables). The dump generator therefore emits every statement that touches a platform
schema inside a guarded `DO` block: skipped with a NOTICE when the relation or schema is absent or the migration
role lacks privilege (policies on `storage.objects`, `storage.buckets` seed rows, platform triggers/columns/functions).
A view over `storage.objects` (`deliverables_health_v`) is created over an empty stand-in when the table is
missing; recreate it (or run the next incremental) once storage is initialised. The install smoke runs in three
storage shapes (`full`, `no-objects`, `absent`) via `npm run oss:smoke`.
