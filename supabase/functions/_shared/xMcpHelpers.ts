// Shared helpers for x-mcp: connection resolution + spend preflight.

import type { SupabaseClient } from "npm:@supabase/supabase-js@2.49.1";
import { getXAccessToken, loadXAppCreds } from "./xClient.ts";

export const X_MCP_DEFAULT_LABEL = "chytr";
export const X_MCP_ENGAGEMENT_LABELS = ["chytr", "personal"] as const;

export type XConnectionRow = {
  id: string;
  label: string | null;
  account_email: string;
  metadata: { x_user_id?: string } | null;
  scopes: string[] | null;
};

export function ownerUserId(
  patOwnerUserId: string | null,
  authUserId: string | null,
): string {
  const id = patOwnerUserId ?? authUserId;
  if (!id) throw new Error("owner_user_required");
  return id;
}

export async function listXConnections(
  serviceSb: SupabaseClient,
  userId: string,
): Promise<XConnectionRow[]> {
  const { data, error } = await serviceSb
    .from("user_provider_connections")
    .select("id, label, account_email, metadata, scopes")
    .eq("user_id", userId)
    .eq("provider", "x")
    .is("revoked_at", null)
    .order("label", { ascending: true });
  if (error) throw new Error(`list_connections_failed: ${error.message}`);
  return (data ?? []) as XConnectionRow[];
}

export async function resolveXConnection(
  serviceSb: SupabaseClient,
  userId: string,
  args: Record<string, unknown>,
  defaultLabel = X_MCP_DEFAULT_LABEL,
): Promise<XConnectionRow> {
  const connectionId = args.connection_id ? String(args.connection_id).trim() : "";
  const label = args.label ? String(args.label).trim().toLowerCase() : "";

  if (connectionId) {
    const { data, error } = await serviceSb
      .from("user_provider_connections")
      .select("id, label, account_email, metadata, scopes")
      .eq("id", connectionId)
      .eq("user_id", userId)
      .eq("provider", "x")
      .is("revoked_at", null)
      .limit(1)
      .maybeSingle();
    if (error) throw new Error(`connection_lookup_failed: ${error.message}`);
    if (!data) throw new Error("connection_not_found");
    return data as XConnectionRow;
  }

  const wantLabel = (label || defaultLabel).toLowerCase();
  const { data, error } = await serviceSb
    .from("user_provider_connections")
    .select("id, label, account_email, metadata, scopes")
    .eq("user_id", userId)
    .eq("provider", "x")
    .is("revoked_at", null)
    .ilike("label", wantLabel)
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(`connection_lookup_failed: ${error.message}`);
  if (!data) {
    throw new Error(`connection_not_found_for_label:${wantLabel}`);
  }
  return data as XConnectionRow;
}

export function xUserIdFromConnection(conn: XConnectionRow): string {
  const id = conn.metadata?.x_user_id;
  if (!id) throw new Error("connection_missing_x_user_id");
  return String(id);
}

export async function getAccessForConnection(
  serviceSb: SupabaseClient,
  connectionId: string,
): Promise<string> {
  const app = await loadXAppCreds(serviceSb);
  const access = await getXAccessToken(serviceSb, connectionId, app);
  return access.access_token;
}

export type SpendEstimate = { postReads: number; userReads: number };

export async function checkSpend(
  serviceSb: SupabaseClient,
  userId: string,
  est: SpendEstimate,
): Promise<{ ok: boolean; blocked?: boolean; remaining_usd?: number; error?: string }> {
  const { data, error } = await serviceSb.rpc("x_mcp_check_and_record_spend", {
    p_user_id: userId,
    p_post_reads: est.postReads,
    p_user_reads: est.userReads,
    p_record: false,
  });
  if (error) throw new Error(`spend_check_failed: ${error.message}`);
  const row = data as {
    ok?: boolean;
    blocked?: boolean;
    remaining_usd?: number;
    error?: string;
  };
  return {
    ok: row.ok === true,
    blocked: row.blocked === true,
    remaining_usd: typeof row.remaining_usd === "number" ? row.remaining_usd : undefined,
    error: row.error,
  };
}

export async function recordSpend(
  serviceSb: SupabaseClient,
  userId: string,
  est: SpendEstimate,
): Promise<{ remaining_usd?: number }> {
  const { data, error } = await serviceSb.rpc("x_mcp_check_and_record_spend", {
    p_user_id: userId,
    p_post_reads: est.postReads,
    p_user_reads: est.userReads,
    p_record: true,
  });
  if (error) throw new Error(`spend_record_failed: ${error.message}`);
  const row = data as { remaining_usd?: number };
  return { remaining_usd: row.remaining_usd };
}

export function estimatePostReads(args: Record<string, unknown>, fallback = 10): number {
  const n = Number(args.max_results ?? fallback);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(Math.max(n, 1), 25);
}

export function estimateTweetLookupReads(args: Record<string, unknown>): number {
  const ids = args.tweet_ids ?? args.ids ?? args.tweet_id ?? args.id;
  if (Array.isArray(ids)) return Math.min(ids.length, 100);
  const parts = String(ids ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  return parts.length > 0 ? Math.min(parts.length, 100) : 1;
}
