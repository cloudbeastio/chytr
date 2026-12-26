// GET | PUT /cockpit/api/goose/settings/members/[userId]/domains (T#######, design §5.3)
import { jsonErr, jsonOk, readJson, requireAdmin } from "@/lib/api/http";
import { gooseRpcError, isObject, isUuid } from "@/lib/goose/server";

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ userId: string }> }
) {
  const auth = await requireAdmin();
  if (!auth.ok) return auth.response;

  const { userId } = await params;
  if (!isUuid(userId)) return jsonErr("user id must be a uuid");

  const { data, error } = await auth.sb
    .from("goose_settings_user")
    .select("allowed_domains")
    .eq("user_id", userId)
    .maybeSingle();
  if (error) return jsonErr(error.message, 500);

  const allowed =
    data && Array.isArray(data.allowed_domains)
      ? (data.allowed_domains as string[])
      : null;

  return jsonOk({ ok: true, allowed_domains: allowed });
}

export async function PUT(
  request: Request,
  { params }: { params: Promise<{ userId: string }> }
) {
  const auth = await requireAdmin();
  if (!auth.ok) return auth.response;

  const { userId } = await params;
  if (!isUuid(userId)) return jsonErr("user id must be a uuid");

  const body = await readJson<Record<string, unknown>>(request);
  if (!body || !isObject(body)) return jsonErr("invalid request body");

  if (!("allowed_domains" in body)) return jsonErr("allowed_domains is required");

  const raw = body.allowed_domains;
  let p_allowed: string[] | null;

  if (raw === null) {
    p_allowed = null;
  } else if (
    !Array.isArray(raw) ||
    raw.length > 50 ||
    !raw.every((v) => typeof v === "string" && v.trim().length > 0)
  ) {
    return jsonErr("allowed_domains must be a list of domain codes or null");
  } else {
    p_allowed = (raw as string[]).map((s) => s.trim());
  }

  const { error } = await auth.sb.rpc("goose_member_domains_set", {
    p_actor: null,
    p_user_id: userId,
    p_allowed,
  });
  if (error) return gooseRpcError(error, "goose_member_domains_set failed");

  return jsonOk({ ok: true });
}
