/**
 * Timeline Gap actions (Phase 3b, draft-and-hold) — completeness redesign §6
 * (`(internal design doc)`).
 *
 * A click on a Gap card's action row (`components/timeline/EventCard.tsx` `GapActionRow`)
 * POSTs here. This route does exactly one thing: insert a PENDING row into
 * cb-main `approvals` — a proposal the operator reviews and resolves in Cockpit's
 * `/approvals` queue. It never writes to the wiki repo, never sends anything,
 * and never auto-applies the underlying action (write a meeting stub, mark
 * not-held, generate a brief, append `_exclude.md`) — that apply path is a
 * separate, later drone that fires only on the operator's approval (draft-and-hold,
 * same discipline as every other agent in this repo — (internal spec) "Never
 * auto-send anything outward" / "Never auto-promote a task").
 *
 * Path: POST /api/gap-action (Cockpit-session cookie auth via requireUser(),
 * same pattern as /cockpit/api/comments and /cockpit/api/tasks/:id/promote —
 * see `apps/cockpit/lib/api/http.ts`).
 */
import crypto from "node:crypto";
import { jsonErr, jsonOk, readJson, requireUser } from "@/lib/api/http";

export const runtime = "nodejs";

const GAP_ACTIONS = [
  "log-call",
  "generate-brief",
  "not-held",
  "exclude",
] as const;
type GapAction = (typeof GAP_ACTIONS)[number];

const ACTION_LABEL: Record<GapAction, string> = {
  "log-call": "Log this call",
  "generate-brief": "Generate brief",
  "not-held": "Mark not-held",
  exclude: "Exclude",
};

// Which actions are legal for which gap_reason — mirrors the design doc §6
// action set (past no-record → log-call / not-held / exclude; future
// needs-brief → generate-brief / exclude). Validated so a stale client can't
// fire a mismatched proposal (e.g. "generate-brief" on a past gap).
const ACTIONS_BY_REASON: Record<string, GapAction[]> = {
  "no-record": ["log-call", "not-held", "exclude"],
  "needs-brief": ["generate-brief", "exclude"],
};

type GapActionBody = {
  action?: string;
  event_id?: string;
  title?: string;
  occurred_at?: string | null;
  domain?: string | null;
  gap_reason?: string | null;
};

/**
 * Deterministic UUID for a (event_id, action) pair — `approvals.item_id` is
 * `uuid NOT NULL` and a calendar event id is not a UUID, so this hashes the
 * pair into one, namespaced separately from `wikiItemUuid` (the wiki-sync
 * approval namespace in `scripts/lib/cockpit-parse.mjs`) since this key
 * shape (event_id + action, not a wiki slug) is a distinct identity space.
 * Same (event_id, action) always resolves to the same item_id, which is what
 * makes the idempotency check below correct.
 */
function gapActionItemId(eventId: string, action: string): string {
  const hash = crypto
    .createHash("sha256")
    .update(`gap-action:${eventId}:${action}`)
    .digest();
  const bytes = Buffer.from(hash.subarray(0, 16));
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

function occurredAtDateLabel(occurredAt?: string | null): string {
  if (!occurredAt) return "date unknown";
  const d = new Date(occurredAt);
  return Number.isNaN(d.getTime()) ? occurredAt : d.toISOString().slice(0, 10);
}

/** POST /api/gap-action — click-to-propose a Gap card action (never auto-applies). */
export async function POST(request: Request) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;

  const body = await readJson<GapActionBody>(request);
  const action = (body?.action || "").trim() as GapAction;
  const eventId = (body?.event_id || "").trim();
  const title = (body?.title || "").trim() || "Untitled call";

  if (!GAP_ACTIONS.includes(action)) {
    return jsonErr(
      `action must be one of: ${GAP_ACTIONS.join(", ")}`,
      400,
    );
  }
  if (!eventId) {
    return jsonErr("event_id required", 400);
  }
  const reason = body?.gap_reason || null;
  if (reason && ACTIONS_BY_REASON[reason] && !ACTIONS_BY_REASON[reason].includes(action)) {
    return jsonErr(
      `action "${action}" is not valid for gap_reason "${reason}"`,
      400,
    );
  }

  const itemId = gapActionItemId(eventId, action);

  try {
    // Idempotency: a pending proposal for the same (event_id, action) already
    // exists → return it rather than insert a duplicate pending row (same
    // discipline as the wiki-sync `upsertApproval` dedupe-by-item pattern).
    const { data: existing, error: selErr } = await auth.sb
      .from("approvals")
      .select(
        "id, item_type, item_id, status, title, summary, metadata, proposed_payload, owner_user_id, created_at",
      )
      .eq("item_type", "wiki_gap_action")
      .eq("item_id", itemId)
      .eq("status", "pending")
      .limit(1)
      .maybeSingle();
    if (selErr) return jsonErr(selErr.message, 500);
    if (existing) {
      return jsonOk({ ok: true, approval: existing, created: false });
    }

    const payload = {
      action,
      event_id: eventId,
      title,
      occurred_at: body?.occurred_at ?? null,
      domain: body?.domain ?? null,
      gap_reason: reason,
    };

    const { data: inserted, error: insErr } = await auth.sb
      .from("approvals")
      .insert({
        item_type: "wiki_gap_action",
        item_id: itemId,
        status: "pending",
        requested_by: "owner:cockpit-next",
        assigned_to: "human",
        owner_user_id: auth.user.id,
        title: `${ACTION_LABEL[action]} — ${title}`,
        summary: `${action} — ${title} (${occurredAtDateLabel(body?.occurred_at)})`,
        proposed_payload: payload,
        metadata: { source: "timeline-gap" },
      })
      .select(
        "id, item_type, item_id, status, title, summary, metadata, proposed_payload, owner_user_id, created_at",
      )
      .single();
    if (insErr) return jsonErr(insErr.message, 500);

    return jsonOk({ ok: true, approval: inserted, created: true }, { status: 201 });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}
