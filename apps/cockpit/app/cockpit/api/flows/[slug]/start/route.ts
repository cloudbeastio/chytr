/**
 * POST /cockpit/api/flows/:slug/start — API start door (T####### P3).
 * Session JWT → cockpit_flow_start. Same contract as MCP flow_start and the
 * activities DB trigger. G7: slug must be a registered non-disabled flow.
 */
import { jsonErr, jsonOk, readJson, requireUser } from "@/lib/api/http";

const SLUG_RE = /^[a-z][a-z0-9_]{0,62}$/;

type StartBody = {
  input?: Record<string, unknown>;
};

function rpcStatus(msg: string): number {
  if (/not_authorized/i.test(msg)) return 403;
  if (/flow_not_found|unknown_slug/i.test(msg)) return 404;
  if (/flow_disabled/i.test(msg)) return 409;
  return 400;
}

export async function POST(
  request: Request,
  ctx: { params: Promise<{ slug: string }> },
) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const { slug } = await ctx.params;
  if (!slug || !SLUG_RE.test(slug)) return jsonErr("invalid_slug");

  const body = (await readJson<StartBody>(request)) || {};
  const input = body.input && typeof body.input === "object" && !Array.isArray(body.input)
    ? { ...body.input }
    : {};

  try {
    const { data: listed, error: listErr } = await auth.sb.rpc("cockpit_flow_list");
    if (listErr) return jsonErr(listErr.message, rpcStatus(listErr.message));
    const slugs = Array.isArray(listed)
      ? listed.map((f: { slug?: string }) => f.slug).filter(Boolean)
      : [];
    if (!slugs.includes(slug)) return jsonErr("unknown_slug", 404);

    if (typeof input.notion_page_id === "string" && !input.dedupe_key) {
      input.dedupe_key = `notion:${input.notion_page_id}`;
    }

    const { data, error } = await auth.sb.rpc("cockpit_flow_start", {
      p_slug: slug,
      p_input: input,
      p_trigger: "api",
      p_actor_user_id: auth.user.id,
    });
    if (error) return jsonErr(error.message, rpcStatus(error.message));
    return jsonOk(data ?? { ok: true });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return jsonErr(msg, rpcStatus(msg));
  }
}
