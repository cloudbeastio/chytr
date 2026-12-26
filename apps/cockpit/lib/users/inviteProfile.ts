/**
 * Invite = member + a REQUIRED permission profile (the operator 2026-11-04, T#######; also the rule for
 * T#######'s create-user flow). Pure so the route and its tests share one definition.
 *
 *  - profileId is required: there is no "none" option. An admin can change the profile later.
 *  - An invite always creates a workspace `member`. A caller may omit `role` or pass "member";
 *    anything else is refused (promote afterwards with set_role — admin/owner never come from
 *    a profile and never from an invite).
 *  - Fails closed: if assigning the profile fails after the membership exists, the user stays a
 *    plain member (floor + member baseline) and the route reports a warning.
 */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type InviteProfileInput = { role?: unknown; profileId?: unknown };

export type InviteProfileCheck =
  | { ok: true; role: "member"; profileId: string }
  | { ok: false; error: string };

export function checkInviteProfile(input: InviteProfileInput | null | undefined): InviteProfileCheck {
  const profileId = typeof input?.profileId === "string" ? input.profileId.trim() : "";
  if (!profileId) {
    return { ok: false, error: "profile required: choose a profile for the new user" };
  }
  if (!UUID_RE.test(profileId)) {
    return { ok: false, error: "profileId must be a profile id" };
  }
  const role = input?.role;
  if (role !== undefined && role !== null && role !== "" && role !== "member") {
    return {
      ok: false,
      error: "an invite creates a member; change the role afterwards with set_role",
    };
  }
  return { ok: true, role: "member", profileId };
}

/** Warning shown when the invite/membership succeeded but the profile assignment did not. */
export function profileAssignWarning(email: string, detail: string): string {
  return `${email} was added as a member but the profile could not be assigned (${detail}). They hold only the member baseline until an admin assigns a profile.`;
}
