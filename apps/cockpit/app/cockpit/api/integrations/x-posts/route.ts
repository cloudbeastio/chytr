import { jsonErr, jsonOk, readJson, requireAdmin } from "@/lib/api/http";

/** PATCH /cockpit/api/integrations/x-posts: the daily X post limit (a signed-in admin only). */
export async function PATCH(request: Request) {
  const auth = await requireAdmin();
  if (!auth.ok) return auth.response;
  const body = await readJson<{ daily_limit?: unknown }>(request);
  const n = body?.daily_limit;
  if (typeof n !== "number" || !Number.isInteger(n) || n < 0 || n > 9999) {
    return jsonErr("the daily limit is a number from 0 to 9999", 400);
  }
  const { data, error } = await auth.sb.rpc("cockpit_x_posts_save", { p_daily_limit: n });
  if (error) {
    const status = error.code === "42501" ? 403 : error.code === "22023" ? 400 : error.code === "55000" ? 409 : 500;
    return jsonErr(error.message, status);
  }
  return jsonOk({ ok: true, x_posts: data });
}
