import type { SupabaseClient } from "@supabase/supabase-js";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type PatIssueWorkspace =
  | { ok: true; workspaceId?: string }
  | { ok: false; error: string; status: number };

/**
 * Workspace for PAT issuance. Body `workspace_id` is refused by the route.
 * An `x-workspace` header must be an active membership; SQL re-checks.
 * No header: the RPC derives the caller's sole membership.
 */
export async function workspaceIdForPatIssue(
  sb: SupabaseClient,
  userId: string,
  header: string | null,
): Promise<PatIssueWorkspace> {
  const hdr = header?.trim() ?? "";
  if (!hdr) return { ok: true };
  if (!UUID_RE.test(hdr)) {
    return { ok: false, error: "x-workspace must be a uuid", status: 400 };
  }
  const { data, error } = await sb.rpc("workspace_ids_for_user", { p_user_id: userId });
  if (error) {
    return { ok: false, error: error.message || "workspace lookup failed", status: 500 };
  }
  const memberOf = new Set(
    (Array.isArray(data) ? data : [])
      .map((row: unknown) =>
        (typeof row === "string"
          ? row
          : String((row as Record<string, unknown>)?.workspace_ids_for_user ?? ""))
          .toLowerCase(),
      )
      .filter(Boolean),
  );
  if (!memberOf.has(hdr.toLowerCase())) {
    return { ok: false, error: "not a member of the requested workspace", status: 403 };
  }
  return { ok: true, workspaceId: hdr.toLowerCase() };
}
