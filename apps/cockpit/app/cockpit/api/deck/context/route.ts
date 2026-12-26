import { buildDeckContext } from "@/lib/deckContext";
import { jsonErr, jsonOk, requireUser } from "@/lib/api/http";
import type { Approval } from "@/lib/types";

const APPROVAL_SELECT =
  "id, item_type, item_id, status, title, summary, metadata, item_snapshot, wiki_source_path, owner_user_id, created_at";

/**
 * GET /cockpit/api/deck/context?approval_id=<uuid> — the swipe deck's swipe-up
 * detail stack context bundle for one card (design doc §2/§7-P2): domain-wall-
 * filtered related-entity chips + a lean recent-activity/open-work timeline slice
 * for those entities. Thin wrapper over `enrichApprovalRelated` + `loadRelatedWork`
 * (via `buildDeckContext`) — no new queries invented.
 */
export async function GET(request: Request) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;

  const { searchParams } = new URL(request.url);
  const approvalId = searchParams.get("approval_id");
  if (!approvalId) return jsonErr("approval_id is required", 400);

  try {
    const { data, error } = await auth.sb
      .from("approvals")
      .select(APPROVAL_SELECT)
      .eq("id", approvalId)
      .maybeSingle();
    if (error) return jsonErr(error.message, 500);
    if (!data) return jsonErr("approval not found", 404);

    const context = await buildDeckContext(auth.sb, data as Approval);
    return jsonOk({ ok: true, ...context });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}
