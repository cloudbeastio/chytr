import { answerCardQuestion, type ChatTurn } from "@/lib/deckChat";
import { jsonErr, jsonOk, readJson, requireUser } from "@/lib/api/http";
import type { Approval } from "@/lib/types";

/**
 * POST /cockpit/api/deck/chat — the swipe deck's card-scoped Q&A chat (P2/wave 2,
 * design doc §6.1 card-scoped subset). Answers ONE question about ONE approval,
 * grounded strictly in that card's real context (`lib/deckChat.ts` assembles the
 * bundle) via a server-side call to the Anthropic Messages API. Strictly
 * read-only — no mutation path exists on this route.
 *
 * Body: `{ approval_id: string, question: string, history?: {role, content}[], voice?: boolean }`
 * (history ≤10 turns, question ≤2000 chars — enforced below). `voice: true`
 * (wave 5, "Goose" voice Q&A — `components/VoiceControls.tsx`) asks
 * `answerCardQuestion` for a short, speakable answer (`lib/deckChat.ts`
 * `VOICE_ANSWER_INSTRUCTION`) — grounding and the read-only guardrail are
 * identical either way; only the answer's FORM changes. Defaults to `false`
 * for every existing (non-voice) caller.
 * Response: `{ ok: true, answer: string } | { ok: false, error: string }`.
 *
 * A missing Anthropic key (Settings > Integrations) degrades cleanly: `answerCardQuestion` returns
 * `{ok:false, error:"chat not configured..."}` and this route still replies
 * `200` with that body (via `jsonOk`) rather than a 5xx, so the client always
 * gets parsed JSON to render as a graceful "chat unavailable" row instead of a
 * thrown fetch error.
 *
 * Auth: session-gated via `requireUser()`, identical to every other
 * `/cockpit/api/deck/*` route (`context/route.ts`, `events/route.ts`) — the
 * approval is read with the caller's own Supabase client so RLS applies, and
 * no status filter is applied (any approval, not just pending, can be asked
 * about — a decided card's "why was this approved" question is still valid).
 */

/** Real table columns only — `external_url`/`user_copy` are NOT columns; they
 * are derived from metadata/item_snapshot below, mirroring the generic
 * producer contract in `lib/approvalRelated.ts` (selecting them raw was the
 * "column approvals.external_url does not exist" prod error, 2026-07-25). */
const APPROVAL_SELECT =
  "id, item_type, item_id, status, title, summary, metadata, item_snapshot, wiki_source_path, owner_user_id, created_at";

function derivedStr(v: unknown): string | null {
  return typeof v === "string" && v.trim() ? v : null;
}

const MAX_HISTORY_TURNS = 10;
const MAX_QUESTION_LEN = 2000;

type ChatRequestBody = {
  approval_id?: unknown;
  question?: unknown;
  history?: unknown;
  voice?: unknown;
};

function normalizeHistory(raw: unknown): ChatTurn[] {
  if (!Array.isArray(raw)) return [];
  const turns: ChatTurn[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") continue;
    const role = (entry as { role?: unknown }).role;
    const content = (entry as { content?: unknown }).content;
    if ((role === "user" || role === "assistant") && typeof content === "string" && content.trim()) {
      turns.push({ role, content: content.trim() });
    }
  }
  return turns.slice(-MAX_HISTORY_TURNS);
}

export async function POST(request: Request) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;

  const body = await readJson<ChatRequestBody>(request);
  if (!body) return jsonErr("malformed JSON body");

  const approvalId = typeof body.approval_id === "string" ? body.approval_id.trim() : "";
  if (!approvalId) return jsonErr("approval_id is required", 400);

  const question = typeof body.question === "string" ? body.question.trim() : "";
  if (!question) return jsonErr("question is required", 400);
  if (question.length > MAX_QUESTION_LEN) {
    return jsonErr(`question too long (max ${MAX_QUESTION_LEN} chars)`, 400);
  }

  const history = normalizeHistory(body.history);
  const voice = body.voice === true;

  try {
    const { data, error } = await auth.sb
      .from("approvals")
      .select(APPROVAL_SELECT)
      .eq("id", approvalId)
      .maybeSingle();
    if (error) return jsonErr(error.message, 500);
    if (!data) return jsonErr("approval not found", 404);

    const meta = (data.metadata || {}) as Record<string, unknown>;
    const snap = (data.item_snapshot || {}) as Record<string, unknown>;
    const approval: Approval = {
      ...(data as Approval),
      external_url:
        derivedStr(meta.external_url) || derivedStr(snap.target_url) || derivedStr(snap.external_url),
      user_copy:
        derivedStr(meta.user_copy) || derivedStr(snap.draft_reply) || derivedStr(snap.user_copy),
    };

    const result = await answerCardQuestion(auth.sb, approval, question, history, { voice });
    return jsonOk(result);
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}
