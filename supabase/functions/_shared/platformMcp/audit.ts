import type { SupabaseClient } from "npm:@supabase/supabase-js@2.49.1";

export type AuditRow = {
  pat_token_id: string | null;
  auth_user_id: string | null;
  tool: string;
  args_hash: string;
  status: string;
  duration_ms: number;
  error?: string;
};

export async function insertMcpAuditLog(sb: SupabaseClient, row: AuditRow): Promise<void> {
  try {
    await sb.from("mcp_audit_log").insert({
      pat_token_id: row.pat_token_id,
      auth_user_id: row.auth_user_id,
      tool: row.tool,
      args_hash: row.args_hash,
      status: row.status,
      duration_ms: row.duration_ms,
      error: row.error ?? null,
    });
  } catch (e) {
    console.error("[platformMcp] audit failed", e);
  }
}
