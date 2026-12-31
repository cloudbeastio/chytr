// Google endpoints. GOOGLE_API_BASE_URL points every server-side call at a stand-in Google for a test on a
// local stack (scripts/oss/smoke/google-stand-in.mjs). Unset in every deployed project, so the default is
// the real API. The sign-in page address is always Google's.
const BASE = ((typeof Deno !== "undefined" ? Deno.env.get("GOOGLE_API_BASE_URL") : "") ?? "")
  .trim().replace(/\/+$/, "");

export const GOOGLE_AUTH = "https://accounts.google.com/o/oauth2/v2/auth";
export const GOOGLE_TOKEN = `${BASE || "https://oauth2.googleapis.com"}/token`;
export const GOOGLE_REVOKE = `${BASE || "https://oauth2.googleapis.com"}/revoke`;
export const GOOGLE_USERINFO = `${BASE || "https://www.googleapis.com"}/oauth2/v2/userinfo`;
export const GMAIL_BASE = `${BASE || "https://gmail.googleapis.com"}/gmail/v1/users/me`;
export const CALENDAR_BASE = `${BASE || "https://www.googleapis.com"}/calendar/v3/calendars/primary`;

// google-sync stores the code with the cursor and the Integrations screen turns it into an instruction.
// This normalizes a raw Google API error string into one of five known codes.

export type GoogleErrorCode = "signin" | "scope" | "api_disabled" | "client" | "other";

export function googleErrorCode(raw: string): GoogleErrorCode {
  const s = raw.toLowerCase();
  if (s.includes("invalid_grant")) return "signin";
  if (s.includes("invalid_client") || s.includes("unauthorized_client")) return "client";
  if (
    s.includes("has not been used in project") ||
    s.includes("service_disabled") ||
    s.includes("accessnotconfigured") ||
    s.includes("it is disabled")
  ) return "api_disabled";
  if (
    s.includes("insufficient authentication scopes") ||
    s.includes("access_token_scope_insufficient") ||
    s.includes("insufficientpermissions")
  ) return "scope";
  return "other";
}
