// Desk page context for Goose (T####### §4.4). Pure: no Next/Supabase imports.
const DESK_ID_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Route desk_id from an untrusted value: uuid string or undefined. */
export function parseDeskId(v: unknown): string | undefined {
  return typeof v === "string" && DESK_ID_UUID_RE.test(v) ? v : undefined;
}
