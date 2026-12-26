import type { SupabaseClient } from "npm:@supabase/supabase-js@2.49.1";
import { getIgAccessToken, igGet, IgApiError, loadIgAppCreds } from "./igClient.ts";

export type IgConnectionRow = {
  id: string;
  user_id: string;
  provider: string;
  account_email: string | null;
  label: string | null;
  metadata: Record<string, unknown>;
  scopes: string[];
  created_at?: string;
};

export class IgReadError extends Error {
  status: number;
  body: string;
  constructor(status: number, body: string, msg: string) {
    super(msg);
    this.status = status;
    this.body = body;
  }
}

export function igBusinessAccountIdFromConnection(conn: IgConnectionRow): string {
  const meta = conn.metadata ?? {};
  const id = meta["ig_business_account_id"];
  if (typeof id !== "string" || !id.trim()) {
    throw new Error(`ig_business_account_id_missing for connection ${conn.id}`);
  }
  return id.trim();
}

export async function listConnections(
  sb: SupabaseClient,
  userId: string,
): Promise<IgConnectionRow[]> {
  const { data, error } = await sb
    .from("user_provider_connections")
    .select("id, user_id, provider, account_email, label, metadata, scopes, created_at")
    .eq("provider", "instagram")
    .eq("user_id", userId)
    .is("revoked_at", null)
    .order("created_at", { ascending: true });
  if (error) throw error;
  return (data ?? []) as IgConnectionRow[];
}

export async function resolveIgConnection(
  sb: SupabaseClient,
  opts: { connection_id?: string; label?: string; userId: string },
): Promise<IgConnectionRow> {
  let q = sb
    .from("user_provider_connections")
    .select("id, user_id, provider, account_email, label, metadata, scopes, created_at")
    .eq("provider", "instagram")
    .eq("user_id", opts.userId)
    .is("revoked_at", null);

  if (opts.connection_id) {
    q = q.eq("id", opts.connection_id);
  } else if (opts.label) {
    q = q.ilike("label", opts.label.trim());
  } else {
    q = q.order("created_at", { ascending: true }).limit(1);
  }

  const { data, error } = await q.limit(1).maybeSingle();
  if (error) throw error;
  if (!data) throw new Error("instagram_connection_not_found");
  return data as IgConnectionRow;
}

export async function igAccessForConnection(
  sb: SupabaseClient,
  connectionId: string,
): Promise<{ access: string }> {
  const app = await loadIgAppCreds(sb);
  const access = await getIgAccessToken(sb, connectionId, app);
  return { access };
}

function clampMaxResults(n: unknown, min = 1, max = 25): number {
  const v = Number(n ?? min);
  if (!Number.isFinite(v)) return min;
  return Math.min(max, Math.max(min, Math.floor(v)));
}

export async function userMedia(
  access: string,
  igUserId: string,
  opts?: { limit?: number; after?: string },
): Promise<unknown> {
  const limit = clampMaxResults(opts?.limit ?? 10, 1, 25);
  const params: Record<string, string> = {
    fields: "id,caption,media_type,media_url,permalink,timestamp,like_count,comments_count",
    limit: String(limit),
  };
  if (opts?.after) params.after = opts.after;
  return await igGet(access, `/${encodeURIComponent(igUserId)}/media`, params);
}

export async function mediaInsights(
  access: string,
  mediaId: string,
  metric?: string,
): Promise<unknown> {
  const m = metric ?? "engagement,impressions,reach,saved";
  try {
    return await igGet(access, `/${encodeURIComponent(mediaId)}/insights`, { metric: m });
  } catch (e) {
    if (e instanceof IgApiError && e.status === 400) {
      return await igGet(access, `/${encodeURIComponent(mediaId)}/insights`, {
        metric: "engagement,impressions,reach",
      });
    }
    throw e;
  }
}
