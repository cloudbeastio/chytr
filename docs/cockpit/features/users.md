---
title: Users and members
description: Workspace roles, invites, and what a member can do.
keywords: users, members, roles, owner, admin, invite, audit trail
section: features
order: 19
status: published
unlisted: false
---

# Users and members

## What it does

Users are the people who can sign in, so an owner can invite a teammate and a member cannot administer the workspace.

**Organization → Workforce → Users** (`/settings/users`) lists the people in the current workspace. An owner or an admin can invite, change a role, and deactivate. A member cannot administer this screen. Calls go through workspace membership checks. A personal access token cannot administer users.

## Roles

| Role | What it is for |
|---|---|
| `owner` | The installing membership. The last owner cannot be removed or demoted by the membership trigger |
| `admin` | Can invite, change roles, and deactivate, same as an owner, on this screen |
| `member` | Can use Cockpit. Cannot administer members |

Invite by email. If the person already has an Auth user, they are added. If they do not, Cockpit sends an Auth invite and then adds the membership. The invite link returns them to `/login` on your app origin. They still sign in with a one-time code. The login form does not sign up a stranger who was never invited.

Deactivate revokes that person's personal access tokens, removes their permission-set grants, and disables the membership. An access token that was already issued stays valid until it expires.

`user_profiles.is_admin` is a database flag, separate from the workspace `admin` role. `extraction_threshold_set` checks it: `is_admin()` for a session, `is_admin_for` for a token. On a running workspace, the Users role is the membership control. Threshold and token behavior is in [Permissions and API keys](/docs/cockpit/reference/permissions).

## What a member can see

Role decides what you can administer. Row-level security decides which records you see.

- **Admins and owners** see every row in the workspace.
- **Members** see the rows they created.
- A member can use the feature screens, but cannot administer people: the Users screen and Permission sets need an owner or admin.
- A personal access token sees what its scopes allow, and no more than the person who issued it.

If a record you expect is missing, the likely cause is that it belongs to someone else. Ask an admin.

## Domains

Labels live on [Domains](/docs/cockpit/features/domains). They filter tasks and projects. They do not grant permissions.

## Permission sets on a person

[Permission sets](/docs/cockpit/features/permission-sets) can attach sets to a user. One permission layer covers the app and a signed-in user's API token. The person's permission set is that layer. Agent MCP tokens stay separate and keep the sets and extras on the token.

**Status.** On a new install this is off: sets and profiles given to a person are saved and logged, but give no access. To turn it on, run this in the SQL editor of your Supabase project:

```sql
update public.app_settings set value = 'true' where key = 'feature.permission_sets_users';
```

It applies to everyone at once, so check who holds which set first. With it on, a user JWT on MCP holds the read floor plus the user's sets and profile. Tokens carry their own scopes. Details are in [Permissions and API keys](/docs/cockpit/reference/permissions).

### Invite with a profile

Every invite needs a **profile**. The invite form has no "none" option and no role picker. The person joins as a workspace `member` with that profile. Pick the profile on **Users**, or create one on [Permission sets](/docs/cockpit/features/permission-sets). To make someone an admin or owner, change their role after they join. A role never comes from a profile.

An admin can change a member's profile at any time from the **Profile** column. If assigning the profile fails after the person is added, they stay a plain member and the screen shows a warning. Nothing widens on an error.

### Change log for a person

Open [Permission sets](/docs/cockpit/features/permission-sets) (`/settings/permission-sets`). Under **Users & grants**, choose **Manage** on the person's row. The **Audit trail** at the bottom of the drawer lists:

- each invite, with its result
- each permission set or profile given to the person or taken away, with the time and the email of the admin who did it

Deactivating someone shows as their sets being revoked. Changes of workspace role are not listed. Only admins can read the log, and it cannot be edited there.

## Rows a member can see

A row belongs to the person who created it. Members see their own rows. Admins and owners see every row. Sharing comes later. The column is `owner_user_id`, stamped on insert.

**Status.** That creator rule is the model. Approvals and the core CRM tables use it, plus `is_admin()` and, for a token, a matching scope. One exception is deliberate: the `crm-read` set carries `crm:read_all`, so a holder, such as a member with the Consultant profile, can read every account, contact, deal, project, and campaign. They can edit or delete only the ones they created. See [Row access](/docs/cockpit/reference/permissions#row-access).

## Integrations

Provider connections are [Integrations](/docs/cockpit/features/integrations). Connecting a provider does not create users.

## Notifications

The in-app inbox is [Notifications](/docs/cockpit/features/notifications).

## MCP tools

No MCP tool invites, demotes, or deactivates a member. A personal access token cannot administer this screen. Every verb goes through workspace membership checks on the session.

## HTTP endpoints

| Method | Path | Role |
|---|---|---|
| `GET`, `POST` | `/cockpit/api/users` | List members, or invite, change a role, or deactivate |
| `GET` | `/cockpit/api/permission-sets/admin/audit?userId=<user id>` | The change log for one person. Admins only |

`POST` is limited to an active workspace owner or admin. A member's call is rejected.

## Permissions

This screen is workspace role, not a token scope. Owner and admin can invite, change roles, and deactivate. A member cannot. Deactivate revokes that person's personal access tokens and permission-set grants.

Row access elsewhere is the creator model in [Permissions and API keys](/docs/cockpit/reference/permissions#row-access). Approvals already follow it. Other CRM tables are still wider. Membership here is what makes someone an admin or a member. The workspace role is not `is_admin()`.

## Agent example

There is no tool call. A session client lists members.

```json
{
  "method": "GET",
  "path": "/cockpit/api/users"
}
```

Expected result for an owner or admin: the workspace members and their roles (`owner`, `admin`, `member`). A member's session is rejected. The payload does not include a token secret.

```json
{
  "ok": true,
  "members": [
    { "role": "owner" },
    { "role": "member" }
  ]
}
```
