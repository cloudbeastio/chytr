import type { SupabaseClient } from "@supabase/supabase-js";
import { jsonErr, jsonOk, requireAdmin } from "@/lib/api/http";

type Secrets = {
  ok?: boolean;
  configured?: boolean;
  base_url?: string | null;
  api_key?: string | null;
  sync_key?: string | null;
};

async function loadSecrets(sb: SupabaseClient): Promise<Secrets> {
  const { data, error } = await sb.rpc("chytr_integration_get_secrets");
  if (error) throw new Error(error.message);
  return (data ?? {}) as Secrets;
}

/** POST /cockpit/api/integrations/chytr/test — ping chytr with stored chk_. */
export async function POST() {
  const auth = await requireAdmin();
  if (!auth.ok) return auth.response;
  try {
    const secrets = await loadSecrets(auth.sb);
    const base = (secrets.base_url ?? "").replace(/\/+$/, "");
    const key = (secrets.api_key ?? "").trim();
    if (!base || !key) {
      return jsonOk({
        ok: false,
        error: "not_configured",
        hint: "Save base URL + API key first",
      });
    }

    const res = await fetch(`${base}/api/v1/metrics/correlation-coverage?hours=24`, {
      method: "GET",
      headers: { Authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(12_000),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      return jsonOk({
        ok: false,
        error: `chytr HTTP ${res.status}`,
        body,
      });
    }
    return jsonOk({ ok: true, coverage: body });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}
