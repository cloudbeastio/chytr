/**
 * User-facing invite failures (T#######).
 *
 * Auth-admin errors stay on the server log. The browser only sees one of
 * these mapped messages, which the route also writes to
 * workspace_invite_attempts so a reload can show the same failure.
 */

export const INVITE_NOT_CONFIGURED = "Invites are not configured on this environment";
export const INVITE_EMAIL_SEND_FAILED = "Invite email could not be sent";
export const INVITE_FAILED_GENERIC =
  "Invite could not be completed. Try again, or check the email address.";

export type InviteFailureCode =
  | "not_configured"
  | "email_send_failed"
  | "invite_failed"
  | "membership_failed";

export type MappedInviteFailure = {
  code: Exclude<InviteFailureCode, "membership_failed">;
  message: string;
  status: number;
};

const NOT_CONFIGURED_RE =
  /service[_\s-]?role|SUPABASE_SERVICE_ROLE_KEY|NEXT_PUBLIC_SUPABASE_URL|COCKPIT_APP_URL|NEXT_PUBLIC_SITE_URL|APP_URL|invalid api key|invalid_api_key|invalid jwt|signups not allowed/i;

const ENV_VAR_RE = /^[A-Z][A-Z0-9_]*$/;

/** Env var names named by a thrown "Missing VAR" error, or implied by an auth-key rejection. */
export function missingEnvVarsFromInviteError(raw: string): string[] {
  const found = new Set<string>();
  for (const match of raw.matchAll(/Missing ([A-Z][A-Z0-9_]*(?:\s*,\s*[A-Z][A-Z0-9_]*)*)/g)) {
    for (const part of match[1].split(",")) {
      const name = part.trim();
      if (ENV_VAR_RE.test(name)) found.add(name);
    }
  }
  if (found.size === 0 && /invalid api key|invalid_api_key|invalid jwt|service[_\s-]?role/i.test(raw)) {
    found.add("SUPABASE_SERVICE_ROLE_KEY");
  }
  return [...found];
}

const EMAIL_SEND_RE =
  /error sending (invite|confirmation|magic link|recovery)|smtp|mailer|gomail|email rate limit exceeded/i;

function rawMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === "string") return err;
  if (err && typeof err === "object" && "message" in err) {
    const message = (err as { message?: unknown }).message;
    if (typeof message === "string") return message;
  }
  return "";
}

/** Map an Auth-admin or service-role failure to a stable code + copy. */
export function mapInviteFailure(err: unknown): MappedInviteFailure {
  const raw = rawMessage(err);
  if (NOT_CONFIGURED_RE.test(raw)) {
    const missing = missingEnvVarsFromInviteError(raw);
    const message = missing.length
      ? `${INVITE_NOT_CONFIGURED}: missing ${missing.join(", ")}`
      : INVITE_NOT_CONFIGURED;
    return { code: "not_configured", message, status: 500 };
  }
  if (EMAIL_SEND_RE.test(raw)) {
    return { code: "email_send_failed", message: INVITE_EMAIL_SEND_FAILED, status: 502 };
  }
  return { code: "invite_failed", message: INVITE_FAILED_GENERIC, status: 400 };
}

/** Shown when the invite email went out but the membership RPC did not. */
export function membershipFailureMessage(detail: string): string {
  const clean = detail.replace(/\s+/g, " ").trim().slice(0, 240);
  return clean
    ? `Invite email sent, but adding the membership failed: ${clean}`
    : "Invite email sent, but adding the membership failed.";
}
