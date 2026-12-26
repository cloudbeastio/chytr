import { answerGraphQuestion, type ChatTurn } from "@/lib/graphChat";
import { jsonErr, jsonOk, readJson, requireUser } from "@/lib/api/http";

/**
 * POST /cockpit/api/deck/graph-chat — the swipe deck's end-of-deck / launcher
 * knowledge-graph chat (P4, design doc §6.1). Unlike `deck/chat` (card-scoped,
 * grounded on ONE approval's pre-fetched bundle), this answers an open question
 * about ANY entity/deal/meeting via an agentic tool-use loop
 * (`lib/graphChat.ts`) over real, read-only retrieval tools. Strictly
 * read-only — no mutation path exists on this route or any tool it can call.
 *
 * Body: `{ question: string, history?: {role, content}[] }` (history ≤10 turns,
 * question ≤2000 chars — enforced below, same limits as `deck/chat`).
 * Response: `{ ok: true, answer: string, tools_used: string[] } | { ok: false, error: string }`.
 *
 * A missing Anthropic key (Settings > Integrations) degrades cleanly: `answerGraphQuestion` returns
 * `{ok:false, error:"chat not configured..."}` and this route still replies
 * `200` with that body (via `jsonOk`), matching `deck/chat`'s degrade contract.
 *
 * Auth: session-gated via `requireUser()` — the same Supabase user id is passed
 * to every tool as `ownerUserId` (owner-scoping `rag_search` / `entity_timeline`
 * exactly as the cb-main `mcp` edge function's tools do for their own PAT/OAuth
 * caller).
 */

const MAX_HISTORY_TURNS = 10;
const MAX_QUESTION_LEN = 2000;

type ChatRequestBody = {
  question?: unknown;
  history?: unknown;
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

  const question = typeof body.question === "string" ? body.question.trim() : "";
  if (!question) return jsonErr("question is required", 400);
  if (question.length > MAX_QUESTION_LEN) {
    return jsonErr(`question too long (max ${MAX_QUESTION_LEN} chars)`, 400);
  }

  const history = normalizeHistory(body.history);

  try {
    const result = await answerGraphQuestion(auth.sb, auth.user.id, question, history);
    if (!result.ok) return jsonOk(result);
    return jsonOk({
      ok: true,
      answer: result.answer,
      tools_used: result.tool_trace.map((t) => t.tool),
    });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}
