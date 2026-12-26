import { jsonErr, jsonOk, readJson, requireAdmin } from "@/lib/api/http";

/** GET /cockpit/api/integrations/chytr — status (no plaintext secrets). */
export async function GET() {
  const auth = await requireAdmin();
  if (!auth.ok) return auth.response;
  try {
    const { data, error } = await auth.sb.rpc("chytr_integration_get");
    if (error) throw new Error(error.message);
    return jsonOk(data ?? { ok: false, error: "empty" });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}

/** POST /cockpit/api/integrations/chytr — save URL + rotate Vault secrets. */
export async function POST(request: Request) {
  const auth = await requireAdmin();
  if (!auth.ok) return auth.response;
  const body = await readJson<{
    base_url?: string;
    api_key?: string;
    sync_key?: string;
    active?: boolean;
  }>(request);
  if (!body) return jsonErr("invalid json", 400);

  try {
    const { data, error } = await auth.sb.rpc("chytr_integration_set", {
      p_base_url: body.base_url ?? null,
      p_api_key: body.api_key ?? null,
      p_sync_key: body.sync_key ?? null,
      p_active: body.active ?? null,
    });
    if (error) throw new Error(error.message);
    return jsonOk(data ?? { ok: true });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}
