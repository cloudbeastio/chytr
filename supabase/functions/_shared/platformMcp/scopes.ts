/**
 * OAuth MCP connector fail-closed fallback floor (no custom JWT claim required).
 *
 * The canonical floor lives in `pat_scopes.oauth_default` (cb-main catalog) and is
 * what `public.user_effective_scopes(uuid)` unions with a user's granted scopes —
 * see (internal design doc) §2. This
 * array is used ONLY when that resolver RPC errors or returns something unusable
 * (`resolveEffectiveScopes` below); it exists so a resolver outage degrades to
 * read-only, never to no-access or all-access. It must stay equal in content to
 * the DB floor — a parity test (Unit A / Phase 0 migration test) enforces that.
 */
// Exactly the 22-scope `oauth_default = true` backfill in
// supabase/migrations/(earlier migration) (the union of
// this file's and mcp/mcpScopes.ts's PRE-2026-09-23 floors — the four
// marketing:*:read reads this module always carried, plus mcp/mcpScopes.ts's
// CRM/graph + work/cockpit/tasks/comments/files reads). Alphabetical; keep both
// copies byte-identical (tests/permission-profiles-migration.test.mjs PARITY
// asserts the SQL backfill == this ∪ the mcp copy — each individually equalling
// the union makes both floors correct on their own).
//
// NOTE — work:read / cockpit:read / tasks:read / comments:read / files:read are
// now in THIS floor too even though this module gates the marketing platform
// servers (mcp-x / mcp-analytics / mcp-ig / mcp-tiktok), none of which hosts a
// work_*/cockpit_*/task_*/comment_*/file_* tool: they are inert here — granting
// the scope does not hand any OAuth session on those servers a tool it couldn't
// already reach (verified 2026-09-23, see the inertness check in the
// permission-profiles work log). The floor that matters for those tools is
// mcp/mcpScopes.ts, where the tools live. `hasScopes` below is identity-agnostic
// and needs no change for a new scope — it is a plain `have ⊇ need` check.
//
// files:write / marketing:*:write are PAT-ONLY everywhere and must never enter
// any floor.
// workflows:read (declarative workflow triggers, Revision 2 M4) is deliberately NOT in
// this floor: workflow_trigger_describe additionally requires a PAT with a hard
// workspace binding (api_tokens.workspace_id), which OAuth sessions do not have, so the
// scope would be inert here. It is granted per-PAT/permission-set only; the DB catalog
// (_pat_allowed_scopes / pat_scopes) owns it. The matching write scope stays PAT-only.
// goose:ask (T####### M12, goose_ask / goose_request_status) is deliberately NOT in this
// floor: it enqueues a Goose request and spends the org model budget, and requires a declared
// actor_runtime_id, so it is not a read; it is granted per PAT / permission set only; the DB
// catalog (pat_scopes / _pat_allowed_scopes) owns it.
export const MCP_OAUTH_READ_SCOPES: readonly string[] = [
  "accounts:read",
  "activities:read",
  "approvals:read",
  "campaigns:read",
  "cockpit:read",
  "comments:read",
  "contacts:read",
  "deals:read",
  "files:read",
  "marketing:analytics:read",
  "marketing:ig:read",
  "marketing:tiktok:read",
  "marketing:x:read",
  "mentions:read",
  "notes:read",
  "products:read",
  "projects:read",
  "rag:read",
  "skills:read",
  "tasks:read",
  "voice:read",
  "work:read",
];

/**
 * Identity-agnostic scope gate: `have ⊇ need`. Both PAT and OAuth callers reach
 * here with `have` already resolved to their EFFECTIVE scope set — for OAuth that
 * is the array `public.user_effective_scopes(uuid)` returns (floor ∪ per-user
 * grants, computed in the DB) on success, or `MCP_OAUTH_READ_SCOPES` on a resolver
 * failure (see `resolveEffectiveScopes`). The former `oauthReadOnly`
 * collapse-to-read-only branch is gone (design doc
 * 2026-07-30_user-scopes-for-oauth-mcp.md §4).
 */
export function hasScopes(
  have: string[] | null | undefined,
  need: string[],
): boolean {
  const s = new Set((have ?? []).map((x) => x.trim().toLowerCase()));
  return need.every((n) => s.has(n.toLowerCase()));
}

/**
 * Turns one `user_effective_scopes` RPC result into the caller's effective scope
 * set. On success, the resolver's array IS the effective set (it already includes
 * the DB-side floor via `pat_scopes.oauth_default`) — returned as-is, never unioned
 * with anything here. On any failure shape (RPC error, or a non-array/absent
 * `data`, e.g. a NULL from a resolver-side exception) this fails CLOSED to
 * `floor` — never falls open to an unrestricted scope set. On a successful array
 * with a non-string element (e.g. a stray NULL in the text[]) that element is
 * dropped rather than reaching `hasScopes`'s `.trim()` and throwing a 500 — an
 * all-non-string result is `[]` (the RPC succeeded and granted nothing), not the
 * floor. Pure and side-effect-free so both edge servers can unit-test it
 * identically.
 */
export function resolveEffectiveScopes(
  rpc: { data: unknown; error: unknown },
  floor: readonly string[],
): string[] {
  if (rpc.error) return [...floor];
  if (!Array.isArray(rpc.data)) return [...floor];
  return rpc.data.filter((s): s is string => typeof s === "string");
}
