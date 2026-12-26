import { backlogApproval } from "@/lib/cbmain";
import { jsonErr, jsonOk, readJson, requireUser } from "@/lib/api/http";

type Body = { note?: string };

/**
 * POST /cockpit/api/approvals/:id/backlog — T#######.
 *
 * The "Backlog" action, available on every pending approval card (list and
 * deck): dismisses the card only. Unlike the plain PATCH reject it stamps
 * `metadata.dismiss_kind = 'backlog'`, which makes the DB reject triggers
 * skip their task side effects — the linked task is never cancelled or moved.
 * Returns `updated` (0 = already decided elsewhere), same contract as PATCH.
 */
export async function POST(
  request: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const { id } = await ctx.params;
  const body = (await readJson<Body>(request)) || {};
  try {
    const updated = await backlogApproval(auth.sb, id, body.note);
    return jsonOk({ ok: true, id, status: "rejected", dismiss_kind: "backlog", updated });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}
