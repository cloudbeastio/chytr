import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2.49.1";

export type AuthOk =
  | {
    kind: "pat";
    sb: SupabaseClient;
    patId: string;
    ownerUserId: string;
    workspaceId: string;
    scopes: string[];
  }
  | { kind: "oauth"; sb: SupabaseClient; userId: string };

function svc(): SupabaseClient {
  const url = Deno.env.get("SUPABASE_URL");
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !key) throw new Error("missing service env");
  return createClient(url, key, { auth: { persistSession: false } });
}

export function bearer(req: Request): string | null {
  const h = req.headers.get("Authorization") ?? "";
  const m = /^Bearer\s+(.+)$/i.exec(h);
  return m ? m[1].trim() : null;
}

export async function authenticateToken(token: string): Promise<
  | { ok: false; reason: "invalid_pat" | "invalid_jwt" }
  | { ok: true; auth: AuthOk }
> {
  const url = Deno.env.get("SUPABASE_URL");
  const anon = Deno.env.get("SUPABASE_ANON_KEY");
  if (!url || !anon) throw new Error("missing service env");

  if (token.startsWith("cbpat_")) {
    const sb = svc();
    const { data: rows, error: pe } = await sb.rpc("resolve_pat_token", {
      p_token: token,
    });
    if (pe) {
      console.error(pe);
      return { ok: false, reason: "invalid_pat" };
    }
    const row = Array.isArray(rows) ? rows[0] : rows;
    const workspaceId = (row as { out_workspace_id?: string } | null)?.out_workspace_id;
    if (!row?.out_id || !(row as { out_user_id?: string }).out_user_id || !workspaceId) {
      return { ok: false, reason: "invalid_pat" };
    }
    return {
      ok: true,
      auth: {
        kind: "pat",
        sb,
        patId: row.out_id as string,
        ownerUserId: (row as { out_user_id: string }).out_user_id,
        workspaceId,
        scopes: (row.out_scopes as string[]) ?? [],
      },
    };
  }

  const userSb = createClient(url, anon, {
    global: { headers: { Authorization: `Bearer ${token}` } },
    auth: { persistSession: false },
  });
  const { data: { user }, error: ue } = await userSb.auth.getUser();
  if (ue || !user) return { ok: false, reason: "invalid_jwt" };
  return { ok: true, auth: { kind: "oauth", sb: userSb, userId: user.id } };
}

export { svc };
