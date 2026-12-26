import { jsonErr, jsonOk, requireUser } from "@/lib/api/http";

/**
 * GET /cockpit/api/short-id?q=T123 — resolve a human-typed short id to the
 * record it names.
 *
 * the operator, 2026-08-10: "the db records are not helping me." Every `public.tasks`
 * row now carries `short_id` (`T#######`) and every `ops.work_items` row the
 * `W` equivalent, so a record can be quoted in a message and typed back in to
 * reach it. This route is the lookup half.
 *
 * All parsing and resolution lives in the `short_id_resolve` SECURITY DEFINER
 * RPC (migration 20260810153500) — deliberately NOT duplicated here. The client
 * has a normalizer too (`lib/shortId.ts`), but only to decide whether input
 * LOOKS like a short id before spending a round trip; the DB's answer is the
 * one that counts. Two implementations of "what is a valid short id" that can
 * disagree about a real record is worse than one round trip.
 *
 * Called with the session JWT, so RLS applies to the underlying tables the same
 * way it does everywhere else in the app.
 *
 * Response is the RPC payload verbatim:
 *   { ok, query, normalized, match: null }
 *   { ok, query, normalized, match: { entity, id, short_id, title, status, href } }
 *
 * `match.href` is a uuid deep-link — the short id resolves TO the record and is
 * never itself a key.
 */
export async function GET(request: Request) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;

  const q = (new URL(request.url).searchParams.get("q") || "").trim();
  // An empty box is not an error and not a lookup — answer it without a query.
  if (!q) return jsonOk({ ok: true, query: "", normalized: null, match: null });

  try {
    const { data, error } = await auth.sb.rpc("short_id_resolve", {
      p_input: q,
    });
    if (error) throw new Error(error.message);
    return jsonOk(data ?? { ok: true, query: q, normalized: null, match: null });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}
