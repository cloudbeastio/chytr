/**
 * Service-role Supabase client — SERVER-ONLY. Never import this into a
 * "use client" component or otherwise let it reach the browser bundle.
 *
 * Every other Cockpit API route uses the RLS-bound cookie-session client
 * (`lib/supabase/server.ts`, via `requireUser()`), because every other
 * caller is a signed-in the operator/Cockpit session. POST /api/v1/ingest is the
 * first exception: its callers are repo hooks and the MCP `chytrIngest`
 * writer presenting a per-runtime `agent_logs:write` PAT (T#######/T#######), never
 * a Cockpit user session — so there is no user JWT to bind RLS to, and the
 * write target (`ops.chytr_agent_logs`, via the existing
 * `chytr_agent_logs_upsert` RPC) is already hard-gated to `service_role`
 * (same as the Edge `chytr-log-ingest` function's own `svc()` helper).
 */
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

let cached: SupabaseClient | null = null;

export function createServiceRoleClient(): SupabaseClient {
  if (cached) return cached;
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const missing: string[] = [];
  if (!url) missing.push("NEXT_PUBLIC_SUPABASE_URL");
  if (!key) missing.push("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !key) {
    throw new Error(`Missing ${missing.join(", ")}`);
  }
  cached = createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  return cached;
}
