# Security policy

## Reporting a vulnerability

Please report security problems privately. Do not open a public issue, pull request or
discussion for a vulnerability.

- **Preferred:** use GitHub private vulnerability reporting on this repository
  (**Security** tab, then **Report a vulnerability**). Only the maintainers can see the report.
- **Email:** if you cannot use private vulnerability reporting, write to
  security@cloudbeast.io. Do not put exploit details in a public issue, pull request or
  discussion.

Please include:

- what you found and where (file, function, view, endpoint or MCP tool);
- the steps to reproduce it on a fresh install, with the role you used (anonymous, signed-in
  member, owner/admin, service role);
- the impact you think it has.

What to expect:

- We acknowledge a report within 5 business days.
- We tell you whether we accept it as a vulnerability, and what we plan to do, within 15
  business days.
- We fix accepted issues in a later release and credit the reporter in the release notes,
  unless you ask us not to.
- Please give us a reasonable time to ship a fix before you disclose publicly. We will agree a
  date with you.

## Supported versions

This project is in **pre-release**. Only the latest release line receives security fixes.

| Version | Supported |
|---|---|
| `v0.1.10` (latest release) | Yes |
| Anything older, or a modified fork | No |

Releases are published as fresh snapshots. To pick up a fix, upgrade to the latest release
(see [Upgrading](docs/cockpit/self-host/upgrading.md)).

## Threat model

These are the assumptions the current release is built and reviewed against. Read them before
you deploy.

- **Self-hosted.** You run your own Supabase project and your own app host. You hold the
  service-role key and the database password, and you are responsible for keeping them secret.
- **One workspace per install.** An install serves one team. It is not designed to host several
  unrelated organisations in one database.
- **Signed-in members are trusted team members.** Anyone you invite and who can sign in is
  treated as a colleague, not as an adversary. Row-level security limits what a member sees by
  default, but the current release does **not** claim to stop a signed-in member who
  deliberately calls database functions directly to act outside their role. The known gaps are
  listed below.
- **Anonymous and public attackers are in scope.** Anyone without a session (the public
  internet, the anonymous API key that ships in the browser bundle) must not be able to read or
  change workspace data. A way to do that is a vulnerability; please report it.
- **The service role is fully trusted.** Edge Functions and server code that use the
  service-role key bypass row-level security by design.

If your deployment does not match these assumptions (for example, you want to give accounts to
people you do not trust), do not rely on the current release for that isolation.

## Known issues

These issues are known, accepted for the current release under the threat model above, and
tracked for a fix. Each lists its impact, what you can do now, and the planned fix. This list
is updated when a fix ships; fixed issues move to "Fixed in this release" below.

### 1. Some `SECURITY DEFINER` functions a signed-in member can call have no check of their own

- **Who can trigger it:** a signed-in member who calls a function directly through the
  database API instead of through the app. Not reachable by anonymous callers: the anonymous
  role can execute only `is_admin()` and `is_owner()`, which return false for it.
  The exposure stays within a single self-hosted install; it does not cross installs.
- **Impact:** this release revokes `EXECUTE` on every `SECURITY DEFINER` function in the
  `public` schema from `anon`, `PUBLIC` and `authenticated`, and grants `authenticated` back
  only what a signed-in session needs: the functions the app, the edge functions and the MCP
  server call with the user's own session (an allow-list checked by CI), the functions that
  row-level-security policies, views, column defaults, check constraints and
  `SECURITY INVOKER` functions call as the user, and functions whose body checks the caller.
  On a clean install that leaves a member able to execute 280 of 888 such functions (352
  before this release). Two gaps remain:
  - About 45 of those 280 have no authorisation check in their own body. They rely on the
    app, the MCP server or a function they call to check who is calling. Most are read-only
    list and status functions; a small number can write (for example, permission-grant
    functions that depend on the app's admin check). A member who calls one directly could
    read records in your install that they would not otherwise see, or make one of those
    writes. They have not all had a per-function audit.
  - PostgreSQL gives `PUBLIC` `EXECUTE` on every newly created function, and a per-schema
    default-privileges change cannot remove that. A function added by a later migration is
    callable by `anon` and `authenticated` until that migration revokes it. A CI test fails
    when a new `SECURITY DEFINER` function is neither revoked in its own migration nor
    recorded as reviewed. If you add your own functions, add
    `revoke all on function ... from public, anon, authenticated;` yourself.
- **Mitigation now:** only invite people you trust (see the threat model). Keep the anonymous
  key and service-role key separate, and never expose the service-role key to a browser. If you
  need tighter isolation today, revoke `EXECUTE` from `authenticated` on functions your team
  does not use. A revoked function the app still calls shows up as a permission error in the
  app.
- **Tracked fix:** add in-body checks to the remaining functions, or move their callers to
  the service role and revoke them. Planned for a later release.

## Fixed in this release

### API roles held table permissions the product had removed

Installs of v0.1.4 to v0.1.8 gave `anon` and `authenticated` Supabase's default permissions,
`TRUNCATE` included, on 97 tables, 34 views and 4 sequences where Cockpit revokes them, such as
`integration_secrets`. Row-level security hid the rows but does not apply to `TRUNCATE`. The
Supabase REST API has no `TRUNCATE`, so using it needs another way to run SQL as one of those
roles. One view, `deliverables_health_v`, runs as its owner and could be read with the anonymous
key: file counts, total size and the names of the largest file families. The upgrade removes all
of these permissions, and the install and upgrade checks fail if one comes back.

### `task_complete` and `task_request_close` did not check who is closing the task

Only the task owner, the assignee, a workspace owner or admin, or the service role can complete
a task or request its close. A member who tries on someone else's task gets a permission error
(SQLSTATE `42501`). Agent-runtime paths, which use the service role, are unchanged.

### Three monitoring views were readable by anonymous callers

`job_liveness_findings_v`, `job_liveness_health_v` and `meeting_readiness_lag` no longer grant
anything to `anon` or `PUBLIC`. Signed-in users and the service role keep `SELECT`, the views
are `security_invoker`, and the migration fails if `anon` can still read any of them.
