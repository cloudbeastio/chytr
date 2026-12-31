import { jsonErr, jsonOk, readJson, requireAdmin } from "@/lib/api/http";

const FIELDS = [
  "wakes_on", "timezone", "hours", "daily_limit", "meeting_runtime_id",
  "runtime_id", "runtime_daily_limit", "repo_url",
] as const;

/** GET /cockpit/api/agent-wakes — master switch, limits, schedule clock and agents (admin). */
export async function GET() {
  const auth = await requireAdmin();
  if (!auth.ok) return auth.response;
  const { data, error } = await auth.sb.rpc("cockpit_agent_wakes_get");
  if (error) return jsonErr(error.message, error.code === "42501" ? 403 : 500);
  return jsonOk(data as object);
}

/** PATCH /cockpit/api/agent-wakes — saves the fields that are sent, returns the new state. */
export async function PATCH(request: Request) {
  const auth = await requireAdmin();
  if (!auth.ok) return auth.response;
  const body = await readJson<Record<string, unknown>>(request);
  const p = Object.fromEntries(FIELDS.filter((k) => body && k in body).map((k) => [k, body![k]]));
  if (Object.keys(p).length === 0) return jsonErr("nothing to save", 400);
  const { data, error } = await auth.sb.rpc("cockpit_agent_wakes_save", { p });
  if (error) {
    const status = error.code === "42501" ? 403 : error.code === "22023" ? 400 : error.code === "55000" ? 409 : 500;
    return jsonErr(error.message, status);
  }
  return jsonOk(data as object);
}
