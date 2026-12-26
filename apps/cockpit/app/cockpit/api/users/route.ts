import { jsonErr, jsonOk, readJson, requireUser } from "@/lib/api/http";
import { createServiceRoleClient } from "@/lib/supabase/serviceRole";
import {
  mapInviteFailure,
  membershipFailureMessage,
  type InviteFailureCode,
} from "@/lib/users/inviteFailure";
import { cockpitInviteRedirectFor } from "@/lib/users/inviteRedirect";
import { checkInviteProfile, profileAssignWarning } from "@/lib/users/inviteProfile";
import { grantPermissionProfileToUser, listPermissionSets } from "@/lib/permissionSets";

/**
 * Users admin, scoped to one workspace (T#######, PR #1952 rework per
 * (internal design doc)).
 *
 * AuthZ (RC5): every verb goes through the workspace_member_* RPCs with the
 * caller's session JWT. They require is_app_context() AND an active
 * owner|admin membership in the workspace, so an OAuth/PAT session can never
 * administer users. The service-role client is touched ONLY after one of those
 * gated RPCs has succeeded, and only for the Supabase Auth admin calls that
 * have no session-JWT equivalent (invite, ban/unban).
 *
 * List (RC7): workspace_member_list — membership rows enriched from auth.users
 * in SQL, plus failed_invites from workspace_invite_attempts (T#######).
 * No project-global auth.admin.listUsers. A failed invite has no auth user,
 * so the failure is stored separately and cleared once the person is added.
 *
 * Deactivate (RC6): workspace_member_deactivate revokes the user's PATs,
 * removes their permission-set grants and disables the membership in one
 * transaction; the Auth ban follows, and only when the user has no other
 * active membership. An already-issued access JWT stays valid until expiry
 * (~1h) — named residual risk.
 *
 * Last-owner / install-owner protection (RC4) is enforced by a trigger on
 * workspace_members, not here.
 */

type Member = {
  user_id: string;
  email: string | null;
  role: "owner" | "admin" | "member";
  joined_at: string | null;
  invited_at: string | null;
  last_sign_in_at: string | null;
  confirmed: boolean;
  deactivated_at: string | null;
  is_install_owner: boolean;
  is_self: boolean;
};

type MemberList = {
  workspace_id: string;
  caller_role: Member["role"];
  members: Member[];
};

type RpcError = { message?: string; code?: string } | null;

const ROLES = new Set(["owner", "admin", "member"]);
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
// GoTrue Auth admin ban_duration. Supabase Auth documents "876000h"
// (~100 years) as the forever duration; "none" lifts the ban.
const BAN_DURATION_FOREVER = "876000h";
const BAN_DURATION_NONE = "none";

function rpcErr(error: RpcError, fallback: string) {
  const msg = error?.message || fallback;
  // 42501 = gate refusal (not app context / not workspace owner|admin).
  const status =
    error?.code === "42501" || /permission denied|insufficient_privilege/i.test(msg) ? 403 : 400;
  return jsonErr(status === 403 && !error?.message ? "Admin access required" : msg, status);
}

type Sb = Extract<Awaited<ReturnType<typeof requireUser>>, { ok: true }>["sb"];

async function memberList(sb: Sb) {
  const { data, error } = await sb.rpc("workspace_member_list");
  return { data: data as MemberList | null, error: error as RpcError };
}

/** Best-effort. The HTTP error still returns if the audit write fails. */
async function recordInviteFailure(
  sb: Sb,
  email: string,
  role: string,
  code: InviteFailureCode,
  message: string,
) {
  try {
    const { error } = await sb.rpc("workspace_invite_failure_upsert", {
      p_email: email,
      p_role: role,
      p_error_code: code,
      p_error_message: message,
    });
    if (error) {
      console.error("[users.invite] could not persist failure", {
        email,
        code,
        rpc: error.message,
      });
    }
  } catch (e) {
    console.error("[users.invite] could not persist failure", {
      email,
      code,
      rpc: e instanceof Error ? e.message : String(e),
    });
  }
}

/** Best-effort decision exhaust (T#######): permission_admin_log_invite -> user_invite_audit. */
async function logInvite(sb: Sb, email: string, role: string, outcome: string, detail?: string) {
  try {
    const { error } = await sb.rpc("permission_admin_log_invite", {
      p_email: email,
      p_role: role,
      p_outcome: outcome,
      p_detail: detail ?? null,
    });
    if (error) console.error("[users.invite] audit log failed", { email, rpc: error.message });
  } catch (e) {
    console.error("[users.invite] audit log failed", {
      email,
      rpc: e instanceof Error ? e.message : String(e),
    });
  }
}

async function clearInviteFailure(sb: Sb, email: string) {
  try {
    const { error } = await sb.rpc("workspace_invite_failure_clear", { p_email: email });
    if (error) {
      console.error("[users.invite] could not clear failure", { email, rpc: error.message });
    }
  } catch (e) {
    console.error("[users.invite] could not clear failure", {
      email,
      rpc: e instanceof Error ? e.message : String(e),
    });
  }
}

/** GET /cockpit/api/users — members of the caller's workspace. */
export async function GET() {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const { data, error } = await memberList(auth.sb);
  if (error || !data) return rpcErr(error, "workspace_member_list failed");
  return jsonOk({ ok: true, ...data });
}

type Body = {
  op?: "invite" | "set_role" | "deactivate" | "reactivate" | "dismiss_invite_failure";
  email?: string;
  role?: string;
  userId?: string;
  /** invite: REQUIRED permission profile (kind='profile'); the invitee is a member + this profile. */
  profileId?: string;
};

/**
 * POST /cockpit/api/users
 *  { op: "invite", email, profileId }   — add an existing auth user, or invite a new one, as a
 *                                         member with a REQUIRED profile (no "none"; role, if
 *                                         sent, must be "member"; promote later with set_role)
 *  { op: "dismiss_invite_failure", email }
 *  { op: "set_role", userId, role }
 *  { op: "deactivate"|"reactivate", userId }
 */
export async function POST(request: Request) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const body = await readJson<Body>(request);
  if (!body?.op) return jsonErr("op required");
  const sb = auth.sb;

  try {
    if (body.op === "invite") {
      const email = body.email?.trim().toLowerCase() || "";
      if (!EMAIL_RE.test(email)) return jsonErr("valid email required");
      const check = checkInviteProfile(body);
      if (!check.ok) return jsonErr(check.error);
      const { role, profileId } = check;

      // Validate the profile BEFORE any membership or invite email: it must exist, be active and
      // be a profile (never a plain set, never archived). The DB re-checks in permission_profile_grant.
      const known = await listPermissionSets(sb, false);
      if (!known.some((p) => p.id === profileId && p.kind === "profile")) {
        return jsonErr("unknown or archived profile");
      }

      // Gated: adds an existing auth user directly, or reports found=false.
      const { data: added, error } = await sb.rpc("workspace_member_add_by_email", {
        p_email: email,
        p_role: role,
      });
      if (error) return rpcErr(error, "workspace_member_add_by_email failed");
      const res = added as { found: boolean; already_member?: boolean; user_id?: string };
      let assignedUserId: string | undefined = res.found ? res.user_id : undefined;

      let message: string;
      if (res.found) {
        await clearInviteFailure(sb, email);
        await logInvite(sb, email, role, res.already_member ? "already_member" : "added_existing");
        message = res.already_member
          ? `${email} is already a member.`
          : `${email} already had an account and was added to the workspace.`;
      } else {
        // The gated RPC above succeeded, so the caller is an app-context
        // workspace owner|admin — only now touch the service role.
        // redirectTo is COCKPIT_APP_URL, then the Vercel host, then this
        // request's origin. An API host is never used. /login exchanges
        // the invite token and signs the user in or asks for a password.
        try {
          const svc = createServiceRoleClient();
          const redirectTo = cockpitInviteRedirectFor(request);
          const { data: inv, error: invErr } = await svc.auth.admin.inviteUserByEmail(email, {
            redirectTo,
          });
          const invitedId = inv?.user?.id;
          if (invErr || !invitedId) {
            const failure = mapInviteFailure(invErr ?? "invite failed");
            console.error("[users.invite] auth admin invite failed", {
              email,
              code: failure.code,
              raw: invErr?.message || "invite failed",
            });
            await recordInviteFailure(sb, email, role, failure.code, failure.message);
            await logInvite(sb, email, role, "failed", failure.code);
            return jsonErr(failure.message, failure.status);
          }
          assignedUserId = invitedId;
          const { error: addErr } = await sb.rpc("workspace_member_add", {
            p_user_id: invitedId,
            p_role: role,
          });
          if (addErr) {
            const failed = membershipFailureMessage(addErr.message);
            console.error("[users.invite] membership add failed after invite", {
              email,
              raw: addErr.message,
            });
            await recordInviteFailure(sb, email, role, "membership_failed", failed);
            return jsonErr(failed, 400);
          }
        } catch (e) {
          const failure = mapInviteFailure(e);
          console.error("[users.invite] invite threw", {
            email,
            code: failure.code,
            raw: e instanceof Error ? e.message : String(e),
          });
          await recordInviteFailure(sb, email, role, failure.code, failure.message);
          return jsonErr(failure.message, failure.status);
        }
        await clearInviteFailure(sb, email);
        await logInvite(sb, email, role, "invited");
        message = `Invite sent to ${email}.`;
      }
      // Assign the profile. Fails closed: on any failure the user stays a plain member and the
      // admin sees a warning (assign again from Users or Perm Sets). Never widens on error.
      let warning: string | undefined;
      if (!assignedUserId) {
        warning = profileAssignWarning(email, "user id unavailable");
      } else {
        try {
          await grantPermissionProfileToUser(sb, assignedUserId, profileId);
        } catch (e) {
          const detail = e instanceof Error ? e.message : String(e);
          console.error("[users.invite] profile assignment failed", { email, raw: detail });
          warning = profileAssignWarning(email, detail);
        }
      }
      const { data, error: listErr } = await memberList(sb);
      if (listErr || !data) return rpcErr(listErr, "workspace_member_list failed");
      return jsonOk({ ok: true, message, warning, ...data });
    }

    if (body.op === "dismiss_invite_failure") {
      const email = body.email?.trim().toLowerCase() || "";
      if (!EMAIL_RE.test(email)) return jsonErr("valid email required");
      const { error } = await sb.rpc("workspace_invite_failure_clear", { p_email: email });
      if (error) return rpcErr(error, "workspace_invite_failure_clear failed");
      const { data, error: listErr } = await memberList(sb);
      if (listErr || !data) return rpcErr(listErr, "workspace_member_list failed");
      return jsonOk({
        ok: true,
        message: `Dismissed the failed invite for ${email}.`,
        ...data,
      });
    }

    const userId = body.userId?.trim() || "";
    if (!userId) return jsonErr("userId required");

    if (body.op === "set_role") {
      if (!body.role || !ROLES.has(body.role)) return jsonErr("role must be owner, admin or member");
      const { error } = await sb.rpc("workspace_member_set_role", {
        p_user_id: userId,
        p_role: body.role,
      });
      if (error) return rpcErr(error, "workspace_member_set_role failed");
      const { data, error: listErr } = await memberList(sb);
      if (listErr || !data) return rpcErr(listErr, "workspace_member_list failed");
      return jsonOk({ ok: true, message: "Role updated.", ...data });
    }

    if (body.op === "deactivate") {
      // Revoke PATs + grants + membership first (one transaction, gated).
      const { data: res, error } = await sb.rpc("workspace_member_deactivate", {
        p_user_id: userId,
      });
      if (error) return rpcErr(error, "workspace_member_deactivate failed");
      const r = res as {
        tokens_revoked: number;
        grants_removed: number;
        other_active_memberships: number;
      };
      let warning: string | undefined;
      if (r.other_active_memberships === 0) {
        const svc = createServiceRoleClient();
        const { error: banErr } = await svc.auth.admin.updateUserById(userId, {
          ban_duration: BAN_DURATION_FOREVER,
        });
        if (banErr) {
          warning = `Membership, PATs and grants were revoked, but the sign-in ban failed: ${banErr.message}`;
        }
      }
      const { data, error: listErr } = await memberList(sb);
      if (listErr || !data) return rpcErr(listErr, "workspace_member_list failed");
      return jsonOk({
        ok: true,
        message: `User deactivated — ${r.tokens_revoked} API key(s) revoked, ${r.grants_removed} permission set(s) removed.`,
        warning,
        ...data,
      });
    }

    if (body.op === "reactivate") {
      const { data: res, error } = await sb.rpc("workspace_member_reactivate", {
        p_user_id: userId,
      });
      if (error) return rpcErr(error, "workspace_member_reactivate failed");
      const svc = createServiceRoleClient();
      const { error: unbanErr } = await svc.auth.admin.updateUserById(userId, {
        ban_duration: BAN_DURATION_NONE,
      });
      const { data, error: listErr } = await memberList(sb);
      if (listErr || !data) return rpcErr(listErr, "workspace_member_list failed");
      return jsonOk({
        ok: true,
        message: `User reactivated — ${(res as { grants_restored: number }).grants_restored} permission set(s) restored. Revoked API keys stay revoked.`,
        warning: unbanErr ? `Membership restored, but lifting the sign-in ban failed: ${unbanErr.message}` : undefined,
        ...data,
      });
    }

    return jsonErr("unknown op");
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}
