// GET /cockpit/api/goose/approvals (T#######, design §5.3)
import { jsonErr, jsonOk, requireUser } from "@/lib/api/http";
import { loadRankedApprovals, parseContextParam } from "@/lib/goose/server";

export async function GET(request: Request) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;

  const url = new URL(request.url);
  const ctx = parseContextParam(url.searchParams.get("context"));

  let offset = Number(url.searchParams.get("offset") ?? 5);
  if (!Number.isFinite(offset) || !Number.isInteger(offset) || offset < 0) offset = 5;
  offset = Math.min(offset, 500);

  try {
    const ranked = await loadRankedApprovals(auth.sb, auth.user.id, ctx);
    return jsonOk({ ok: true, approvals: ranked.slice(offset, offset + 50) });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}
