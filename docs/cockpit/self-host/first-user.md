---
title: First user
description: How the first owner is supposed to be created, and what is still missing.
keywords: first user, owner, invite, sign in
section: self-host
order: 4
status: published
unlisted: true
---

# First user

> **Pre-release.** The local install is verified through the first task on a clean stack: `supabase start`, `bootstrap_owner`, re-run `supabase/seed.sql`, sign in, and `task_create` from the session and over MCP. The hosted Supabase path (`supabase link`, `db push`, `functions deploy`) is not rehearsed; report anything that does not match these steps.

The login form will not create your user. `shouldCreateUser` is false. You create the user first, then sign in with a one-time code.

## Intended steps

1. In the Supabase dashboard, add a user with a confirmed email, or create one with the Auth admin API:

   ```bash
   curl -X POST "$SUPABASE_URL/auth/v1/admin/users" \
     -H "apikey: $SUPABASE_SERVICE_ROLE_KEY" \
     -H "Authorization: Bearer $SUPABASE_SERVICE_ROLE_KEY" \
     -H 'content-type: application/json' \
     -d '{"email":"<your-email>","email_confirm":true}'
   ```

2. Set the site URL and redirect allowlist to your Cockpit origin, and add the code to the Magic Link email. See [App and environment](/docs/cockpit/self-host/app).
3. Make that user the owner by running `select public.bootstrap_owner('<your-email>')` as the service role (see below).
4. Run `supabase/seed.sql` again so the default project is created for that owner:

   ```bash
   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/seed.sql
   ```

   On a local stack, `DATABASE_URL` is the Database URL from `supabase status` (`postgresql://postgres:postgres@127.0.0.1:54322/postgres`). A second run is a no-op for the domains and the actor. It inserts one project, `Default`, and sets `app_settings.default_project_id`.
5. Open `/login`, enter the email, enter the 6-digit code from the email, and land on `/home`. **Work** (`/tasks`) shows the board.

The Auth admin API call in step 1 does not depend on the dashboard. Dashboard labels change between Supabase releases. If you cannot find the screen that adds a user, use the API call.

## The owner setting

The baseline ships `public.bootstrap_owner(p_email text)`. It is the one-shot claim of an empty install. Run it once, after you create the auth user, with the service role (the SQL editor in the Supabase dashboard runs as a role that can do this, or connect as `service_role`):

```sql
select public.bootstrap_owner('<your-email>');
```

Or call it over the API with the service-role key:

```bash
curl -X POST "$SUPABASE_URL/rest/v1/rpc/bootstrap_owner" \
  -H "apikey: $SUPABASE_SERVICE_ROLE_KEY" \
  -H "Authorization: Bearer $SUPABASE_SERVICE_ROLE_KEY" \
  -H 'content-type: application/json' \
  -d '{"p_email":"<your-email>"}'
```

It returns the owner's `user_id`, `workspace_id`, `workspace_role: owner` and `is_admin: true`. The same call with the anon key fails with `permission denied for function bootstrap_owner`.

It looks up the existing auth user by email and, in one transaction:

1. sets `app_settings.owner_user_id` to that user's id;
2. sets `user_profiles.is_admin = true`;
3. grants the admin permission set;
4. makes the user the `owner` of the install workspace.

A second call, from anyone, raises `owner already set`. `anon`, `authenticated` and `PUBLIC` cannot execute the function; only `service_role` (and the database owner) can, so nobody who can merely sign up can claim the install first. The baseline contains no real user id and no operator rows.

## Admin versus owner

`public.is_admin()` reads `user_profiles.is_admin`. `bootstrap_owner` sets that flag for the first owner. Some writes, including extraction thresholds, call `is_admin()`. Workspace membership roles (`owner`, `admin`, `member`) are a separate table, and the users screen can invite people only after an owner or admin membership already exists.

The first owner has both: `is_admin = true` and the workspace role `owner`. What a user who holds only one of the two can open has not been walked through.

## What a finished install should prove

After `bootstrap_owner` and a second run of `supabase/seed.sql`, the check is:

1. `/login` returns a page.
2. The one-time code signs the new user in.
3. `/tasks` renders a board.
4. `task_create` on domain `shared` inserts a backlog task on the default project, from the signed-in session and over MCP. In the app that is **Work → New**; Project is required there, so type `Default` and pick it.

The MCP half needs the `mcp` Edge Function running. Over MCP, `task_create` needs `title`, `assignee_type` (`user` or `agent_runtime`) and `assignee_id`. For a first check, assign it to yourself: `assignee_type: "user"` and the `user_id` that `bootstrap_owner` returned. Without them the call fails with `task_create: invalid assignee_type`.

To have an agent ask for approval, call `task_request_promote` with `task_ids`, a list that holds the new task's id (`"task_ids": ["<task id>"]`). A single `task_id` is refused with `task_ids required`. The card appears in **Inbox** (`/approvals`). Approving it moves the task from `backlog` to `todo`. Approve shows an **Undo** for a few seconds and saves the decision when that ends, so leave the page open until the card is gone.

The seed supplies `ld`, `cb`, and `shared`, the `projects_creation_gate` actor, the `mcp` actors that agent-opened approval cards are written as, and that default project.
