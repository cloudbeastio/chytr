import { buildGroundingContext } from "@/lib/deckChat";
import { jsonErr, jsonOk, requireUser } from "@/lib/api/http";
import type { Approval } from "@/lib/types";

/**
 * GET /cockpit/api/deck/ground?approval_id=<uuid> — the card briefing text.
 *
 * Wave 6 / P5 ("Goose" live call). Returns the SAME grounding bundle
 * `lib/deckChat.ts` assembles for the typed card chat — approval row + IRAC +
 * related entities + recent activity/open work — as one plain-text blob. The
 * client (`components/GooseCall.tsx`) injects it into the realtime session as a
 * conversation context item whenever the top card changes, so Goose is always
 * already briefed on the card in front of the operator.
 *
 * One builder, not two: the spoken and typed assistants ground on byte-identical
 * context, so they cannot drift apart.
 *
 * **Strictly read-only.** No mutation path exists on this route, and the text it
 * returns is exactly what the caller could already read via
 * `POST /cockpit/api/deck/chat` — so this exposes no new data, only a cheaper
 * shape for it. The domain-wall (LD/CB) filtering is inherited from
 * `buildDeckContext`, which `buildGroundingContext` wraps.
 *
 * Response: `{ ok: true, grounding: string } | { ok: false, error: string }`.
 *
 * Auth: session-gated via `requireUser()`, identical to every other
 * `/cockpit/api/deck/*` route (`chat/route.ts`, `context/route.ts`,
 * `events/route.ts`) — the approval is read with the caller's own Supabase
 * client so RLS applies. No status filter: a decided card can still be briefed
 * (Goose may be mid-sentence about a card the deck just advanced past).
 */

/** Mirrors `app/cockpit/api/deck/chat/route.ts` — `buildGroundingContext`
 * consumes the same `Approval` fields, so the projections must match. */
const APPROVAL_SELECT =
  "id, item_type, item_id, status, title, summary, metadata, item_snapshot, wiki_source_path, external_url, user_copy, owner_user_id, created_at";

export async function GET(request: Request) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;

  const approvalId = new URL(request.url).searchParams.get("approval_id")?.trim() || "";
  if (!approvalId) return jsonErr("approval_id is required", 400);

  try {
    const { data, error } = await auth.sb
      .from("approvals")
      .select(APPROVAL_SELECT)
      .eq("id", approvalId)
      .maybeSingle();
    if (error) return jsonErr(error.message, 500);
    if (!data) return jsonErr("approval not found", 404);

    const grounding = await buildGroundingContext(auth.sb, data as Approval);
    return jsonOk({ ok: true, grounding });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}
