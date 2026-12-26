// GET /cockpit/api/goose/settings/learning (T#######, design §5.3)
import { jsonErr, jsonOk, requireAdmin } from "@/lib/api/http";
import { gooseRpcError } from "@/lib/goose/server";

export async function GET(request: Request) {
  const auth = await requireAdmin();
  if (!auth.ok) return auth.response;

  const url = new URL(request.url);
  const sinceRaw = url.searchParams.get("since");
  let since: string | null = null;
  if (sinceRaw !== null && sinceRaw.length > 0) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(sinceRaw)) {
      return jsonErr("since must be YYYY-MM-DD");
    }
    since = sinceRaw;
  }

  const { data, error } = await auth.sb.rpc("goose_learning_aggregate", { p_since: since });
  if (error) return gooseRpcError(error, "goose_learning_aggregate failed");

  return jsonOk({ ok: true, learning: data });
}
