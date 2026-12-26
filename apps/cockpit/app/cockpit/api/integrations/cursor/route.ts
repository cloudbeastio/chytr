import { jsonErr, jsonOk, readJson, requireAdmin } from "@/lib/api/http";

/** GET /cockpit/api/integrations/cursor — status (no plaintext secrets). */
export async function GET() {
  const auth = await requireAdmin();
  if (!auth.ok) return auth.response;
  try {
    const { data, error } = await auth.sb.rpc("cursor_integration_get");
    if (error) throw new Error(error.message);
    return jsonOk(data ?? { ok: false, error: "empty" });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}

/** POST /cockpit/api/integrations/cursor — save / rotate Cursor user API key in Vault. */
export async function POST(request: Request) {
  const auth = await requireAdmin();
  if (!auth.ok) return auth.response;
  const body = await readJson<{
    api_key?: string;
    default_repo_url?: string;
    default_model?: string;
  }>(request);
  if (!body) return jsonErr("invalid json", 400);

  try {
    const { data, error } = await auth.sb.rpc("cursor_integration_set", {
      p_api_key: body.api_key ?? null,
      p_default_repo_url: body.default_repo_url ?? null,
      p_default_model: body.default_model ?? null,
    });
    if (error) throw new Error(error.message);
    return jsonOk(data ?? { ok: true });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}
