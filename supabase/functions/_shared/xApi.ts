// X endpoints. X_API_BASE_URL points every server-side call at a stand-in X for a test on a local stack
// (scripts/oss/smoke/x-stand-in.mjs). Unset in every deployed project, so the default is the real API.
// The sign-in page address is always X's.
const BASE = ((typeof Deno !== "undefined" ? Deno.env.get("X_API_BASE_URL") : "") ?? "")
  .trim().replace(/\/+$/, "") || "https://api.x.com";

export const X_AUTH = "https://x.com/i/oauth2/authorize";
export const X_API = `${BASE}/2`;
export const X_TOKEN = `${X_API}/oauth2/token`;
export const X_REVOKE = `${X_API}/oauth2/revoke`;
export const X_USERS_ME = `${X_API}/users/me`;
export const X_TWEETS = `${X_API}/tweets`;
export const X_MEDIA_UPLOAD = `${X_API}/media/upload`;
export const X_MEDIA_METADATA = `${X_API}/media/metadata`;
