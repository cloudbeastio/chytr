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
// this file's and _shared/platformMcp/scopes.ts's PRE-2026-09-23 floors — this
// server's own CRM/graph reads plus the platform servers' marketing:*:read reads).
// Alphabetical; keep both copies byte-identical (tests/permission-profiles-
// migration.test.mjs PARITY asserts the SQL backfill == this ∪ the platform copy —
// each individually equalling the union makes both floors correct on their own).
//
// files:read joins the floor (files/deliverables architecture §5): it exposes
// deliverable metadata and signed download URLs to a browser session that already
// sees the entities those files hang off. files:write is PAT-ONLY and MUST NEVER be
// added here, nor to the `oauth-graph-writer` permission set — a write on that
// surface mints storage objects and records outbound-sharing facts under a named
// identity, which must be bound to a named token, never a browser session.
//
// marketing:*:read entries are inert on THIS server: no tool registered on `mcp`
// requires a marketing:* scope (verified 2026-09-23 — grep `mcp-tools.json` /
// `TOOLS` for `marketing:`), so widening this array to match the catalog floor
// grants no new tool reachability here. marketing:*:write stays excluded from
// every floor/set, everywhere, always.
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
 * identically. Duplicated (not imported) from `_shared/platformMcp/scopes.ts` —
 * this server does not share imports with the platform MCP servers (same pattern
 * as `hasScopes`/`MCP_OAUTH_READ_SCOPES` above); keep the two definitions in sync.
 */
export function resolveEffectiveScopes(
  rpc: { data: unknown; error: unknown },
  floor: readonly string[],
): string[] {
  if (rpc.error) return [...floor];
  if (!Array.isArray(rpc.data)) return [...floor];
  return rpc.data.filter((s): s is string => typeof s === "string");
}
