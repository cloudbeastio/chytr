---
title: First user
description: One setup command asks for an email address and makes that person the first admin and owner.
keywords: first user, first admin, owner, setup, sign in
section: self-host
order: 4
status: published
unlisted: true
---

# First user

> **Pre-release.** The local install is verified through the first task on a clean stack: `supabase start`, `node scripts/setup.mjs` (asks for the first admin's email), sign in, and `task_create` from the session and over MCP. The hosted Supabase path (`supabase link`, `db push`, `functions deploy`) is not rehearsed; report anything that does not match these steps.

The login form will not create your user. `shouldCreateUser` is false. The setup command creates the first user; you then sign in with a one-time code.

## Steps

1. Run the setup command from the repository root, after the database is up (`supabase start` on a local stack, `supabase db push` on a hosted project). It asks for an email address first:

   ```bash
   node scripts/setup.mjs
   ```

   For an unattended install, pass the address instead: `node scripts/setup.mjs --email <your-email>` or `SETUP_EMAIL=<your-email> node scripts/setup.mjs`.

   On a local stack the command reads the API URL, the service-role key and the database URL from `supabase status`. On a hosted project, set them first:

   ```bash
   export SUPABASE_URL="https://<your-project-ref>.supabase.co"
   export SUPABASE_SERVICE_ROLE_KEY="<service-role key>"
   export DATABASE_URL="<database connection string>"
   ```

2. Add your Cockpit `/login` URL to the redirect allowlist, and add the code to the Magic Link email. **Site URL** stays the API host; it is not the Cockpit origin. On a local stack, leave `site_url` and the redirect list in `supabase/config.toml` as shipped; sign-in works without changing them. See [App and environment](/docs/cockpit/self-host/app).
3. Open `/login`, enter the email, enter the 6-digit code from the email, and land on `/home`. **Work** (`/tasks`) shows the board. On a local stack the email lands in the local mail catcher, at the Mailpit URL that `supabase start` printed (`http://127.0.0.1:54324` unless you changed the port). Open it in a browser, or read the newest message from a shell:

   ```bash
   curl -s http://127.0.0.1:54324/api/v1/message/latest
   ```

   The code is in the `Text` field of the answer, for example `Your Cockpit sign-in code: 123456`. If `Text` holds only a link, the email template has no code yet; see step 2.
4. Create an API token and connect an MCP client, so an agent can call the install. Both steps are below.

## What the setup command does

It does three things, in order, and stops at the first one that fails:

1. Creates the auth user for that address, with a confirmed email, through the Auth admin API.
2. Calls `public.bootstrap_owner`, which makes that user the first admin and the owner of the install.
3. Runs `supabase/seed.sql` again, which creates the `Default` project for that owner and sets `app_settings.default_project_id`. It also adds the **Pull request check gate** workflow, switched off. Leave it off: switched on, agents' tasks cannot close.

It is safe to run again with the same address: it finds the user, changes nothing and re-runs the seed. A second run with a different address is refused. The install has one first admin; add everyone else from the users screen after you sign in.

### Why the first user is not added by hand

Do not add the first user in the Supabase dashboard, and do not create it with your own Auth admin call.

Records that agents and background jobs create are assigned to one fixed owner id, which is written into the baseline. About 30 database functions and 12 column defaults use it. The setup command prints it when it finishes (`setup: user id: ...`). The setup command creates the first admin **with that id**, so all of those records belong to a real person who can sign in and see them.

A user added by hand gets a random id. Nothing would belong to that user, and agent writes would fail on the owner foreign key. So `bootstrap_owner` refuses a user that does not hold the owner id:

```text
bootstrap_owner: <your-email> was not created by the setup command, so it cannot be the first admin. Delete that user in Auth, then run: node scripts/setup.mjs --email <address>
```

If you already added that user by hand, delete it in Auth and run the setup command.

## The owner setting

The baseline ships `public.bootstrap_owner(p_email text)`. It is the one-shot claim of an empty install, and the setup command is what calls it. It looks up the auth user by email, checks that the user holds the owner id, and in one transaction:

1. sets `app_settings.owner_user_id` to that user's id;
2. sets `user_profiles.is_admin = true`;
3. grants the admin permission set;
4. makes the user the `owner` of the install workspace;
5. records the claim in `app_settings.owner_bootstrap_at`.

It returns the owner's `user_id`, `workspace_id`, `workspace_role: owner` and `is_admin: true`.

A second call, from anyone and for any address, raises `owner already set`. `anon`, `authenticated` and `PUBLIC` cannot execute the function; only `service_role` (and the database owner) can, so nobody who can merely sign up can claim the install first. The baseline contains no real user id and no operator rows.

## Admin versus owner

`public.is_admin()` reads `user_profiles.is_admin`. `bootstrap_owner` sets that flag for the first owner. Some writes, including extraction thresholds, call `is_admin()`. Workspace membership roles (`owner`, `admin`, `member`) are a separate table, and the users screen can invite people only after an owner or admin membership already exists.

The first owner has both: `is_admin = true` and the workspace role `owner`. What a user who holds only one of the two can open has not been walked through.

## Create an API token

An agent calls MCP with a personal access token. Nothing in MCP issues one; you create it in the app after you sign in.

1. Open **API Keys** (`/settings/keys`; in the rail it is under **Organization → Administration → API Keys**).
2. Under **Issue new token**, give the token a name.
3. Tick the scopes `tasks:read`, `tasks:write`, `approvals:read`, `approvals:write`. These four are enough for the first-task check on this page. The form starts with five read scopes already ticked: `accounts:read`, `activities:read`, `contacts:read`, `mentions:read` and `rag:read`. The token gets them on top of the four. The check does not need them, so untick them if you want a token with only the four.
4. Click **Create token** and copy the value. It starts with `cbpat_` and is shown once.

TTL choices, permission sets and revoking are covered in [API keys](/docs/cockpit/features/api-keys); how scopes map to tools is in [Permissions and API keys](/docs/cockpit/reference/permissions).

## Connect an MCP client

The MCP endpoint is the app origin plus `/api/mcp`. On a local run that is `http://127.0.0.1:3000/api/mcp`. On a host, use your Cockpit origin, for example `https://cockpit.example.com/api/mcp`. If you started the app on another port, use that port here and in the examples below. Send the token as `Authorization: Bearer <token>`. Any MCP client that supports streamable HTTP with a custom header works. A plain JSON-RPC POST is enough to check the connection.

```bash
curl -X POST http://127.0.0.1:3000/api/mcp \
  -H "Authorization: Bearer <token>" \
  -H 'content-type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"curl","version":"0"}}}'
```

`initialize` answers with server name `chytr` and the protocol version the server speaks (`2024-11-05` in this release, whatever version the request names). `tools/list` then returns the tool list.

A tool call is a POST to the same URL with the same two headers, method `tools/call`, the tool name and its arguments. This one creates a task assigned to you; put the user id that the setup command printed in `assignee_id`:

```bash
curl -X POST http://127.0.0.1:3000/api/mcp \
  -H "Authorization: Bearer <token>" \
  -H 'content-type: application/json' \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"task_create","arguments":{"title":"First task","assignee_type":"user","assignee_id":"<your user id>"}}}'
```

The answer is a JSON-RPC result whose `content[0].text` is the tool's own JSON, as a string; the new task's id is in it. `task_create` takes more arguments, and the two a first call can leave out are `domain` (defaults to `shared`) and `project_id` (defaults to the seeded `Default` project). Every other tool is called the same way: change `name` and `arguments`. The full list is in [MCP tools](/docs/cockpit/reference/mcp-tools). Registering a runtime that Cockpit can assign work to is in [Connecting agents](/docs/cockpit/features/agents); it is not needed for the first-task check.

## What a finished install should prove

After the setup command, the check is:

1. `/login` returns a page.
2. The one-time code signs the new user in.
3. `/tasks` renders a board.
4. `task_create` on domain `shared` inserts a backlog task on the default project, from the signed-in session and over MCP. In the app that is **Work → New**; Project is required there, so type `Default` and pick it.

The MCP half needs the `mcp` Edge Function running, a token from [Create an API token](#create-an-api-token) and a client connected as in [Connect an MCP client](#connect-an-mcp-client). Over MCP, `task_create` needs `title`, `assignee_type` (`user` or `agent_runtime`) and `assignee_id`. For a first check, assign it to yourself: `assignee_type: "user"` and your user id, which the setup command printed (`setup: user id: ...`). Without them the call fails with `task_create: invalid assignee_type`.

To have an agent ask for approval, call `task_request_promote` with `task_ids`, a list that holds the new task's id:

```bash
curl -X POST http://127.0.0.1:3000/api/mcp \
  -H "Authorization: Bearer <token>" \
  -H 'content-type: application/json' \
  -d '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"task_request_promote","arguments":{"task_ids":["<task id>"]}}}'
```

A single `task_id` is refused with `task_ids required`. The card appears in **Inbox** (`/approvals`). On a card that starts a task the approve button is labelled **Start task**; on other cards it is **Approve**. Clicking it moves the task from `backlog` to `todo`. The deck holds the decision for up to 5 seconds before it saves, so leave the page open until the card is gone.

The seed supplies `ld`, `cb`, and `shared`, the `projects_creation_gate` actor, the `mcp` actors that agent-opened approval cards are written as, the actor a meeting check-in writes its follow-up cards as, and that default project.

## Next: let your agent do the rest with you

Once your agent is connected, tell it: `Call setup_status and follow the setup guide.` It takes you through Gmail, Notion, waking agents and the rest, one part at a time. See [Setup guide for agents](/docs/cockpit/self-host/setup-guide). The key needs the scopes listed there.

## Next: bring in your meetings

Meeting sync from Notion starts off. Now that the install has a first admin, you can turn it on: save your Notion key, choose the database, check how many notes would be saved, then confirm. The steps are in [Turn on meeting sync](/docs/cockpit/self-host/database#turn-on-meeting-sync).
