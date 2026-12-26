/**
 * Swipe deck — card-scoped Q&A chat, server-side grounding + Claude call (wave 2).
 * See `(internal design doc)` §6.1
 * (grounded chat) — this is the card-scoped subset of that design: read-only,
 * grounded strictly on one approval's real context, no proposals/mutations.
 *
 * Grounding sources (all reused, no new queries invented beyond the ≤5
 * related-entity lookups the build spec explicitly allows):
 *   - The approval row itself (title/summary/item_snapshot/metadata.irac/
 *     wiki_source_path/external_url/user_copy) — already fetched by the caller.
 *   - `buildDeckContext` (`lib/deckContext.ts`) — the SAME domain-wall-filtered
 *     related-entity chips + recent-activity/open-work timeline slice the P2
 *     detail stack already renders. Nothing beyond the deck's own bundle.
 *   - `getEntity` (`lib/cbmainOps.ts`) — the same entity-record fetch the
 *     EntityDrawer route (`app/cockpit/api/entities/[table]/[id]/route.ts`) uses,
 *     called for up to 5 of the card's related-entity chips to pull each
 *     entity's own summary/key fields into the grounding bundle.
 *
 * Everything downstream of `buildDeckContext` inherits its LD/CB domain-wall
 * filtering — this module does not walk beyond what that bundle already
 * resolved, so the wall is respected without re-deriving it here.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { buildDeckContext } from "@/lib/deckContext";
import { getEntity, type EntityRecord } from "@/lib/cbmainOps";
import { iracPoints, type Irac } from "@/components/Irac";
import type { RelatedWork } from "@/lib/relatedWork";
import type { Approval, RelatedChip } from "@/lib/types";
import { ANTHROPIC_KEY_MISSING_MESSAGE, anthropicFetch, readAnthropicKey } from "@/lib/anthropicKey";

type Sb = SupabaseClient;

/** Named model constant per the build spec — never inline the string elsewhere. */
export const DECK_CHAT_MODEL = "claude-sonnet-5";

const ANTHROPIC_MESSAGES_URL = "https://api.anthropic.com/v1/messages";
const ANTHROPIC_VERSION = "2023-06-01";
const MAX_TOKENS = 1024;

/** Cap on related-entity chips resolved into the grounding bundle (design doc
 * §6.1 read scope + the build spec's explicit "up to 5 related chips" cap). */
const MAX_RELATED_ENTITY_SUMMARIES = 5;
/** Cap on activity rows pulled into the grounding bundle per list, so the
 * prompt stays lean (the deck context itself already caps at 20 total). */
const MAX_ACTIVITY_ROWS = 8;
/** Hard cap on `item_snapshot` JSON length in the prompt — some snapshots
 * (ranked fuzzy-match candidate lists) can be large; truncate rather than
 * blow the request or drown the model in noise. */
const MAX_SNAPSHOT_CHARS = 3000;

export type ChatRole = "user" | "assistant";
export type ChatTurn = { role: ChatRole; content: string };

export type DeckChatResult = { ok: true; answer: string } | { ok: false; error: string };

/**
 * System prompt — grounded, read-only, no fabrication. Kept as a named export
 * so the build report can quote it verbatim and so a future caller (e.g. an
 * eventual end-of-deck chat) can reuse the same discipline without copy-paste
 * drift, even though this module only wires the card-scoped variant.
 */
export const DECK_CHAT_SYSTEM_PROMPT = `You are answering the operator's questions about ONE Cockpit approval card, so he can understand what he's being asked to decide.

Ground rules:
- Answer ONLY from the CONTEXT block below (the card's own data, its related entities, and its recent activity/open work). Do not use outside knowledge about the operator's business, deals, people, or Examplepartner/Chytr specifics that isn't in the CONTEXT.
- If the CONTEXT doesn't contain the answer, say so plainly — do not guess or invent a fact — and suggest what would resolve it (e.g. "the linked deal file would need a value/stage field to answer that").
- Be concise. Use short bullets when that's clearer than prose; don't pad with a summary or a closing offer.
- This chat is STRICTLY READ-ONLY. You cannot approve, reject, send, merge, promote, snooze, or change anything, and you never propose that the operator let you do so here. If asked to take any action, say plainly: "I can only explain this card — swipe or use the buttons to decide it."
- Never fabricate a fact, a name, a number, or a date that isn't in the CONTEXT.`;

/**
 * Appended to the system prompt when `answerCardQuestion` is called with
 * `{ voice: true }` (the "Goose" voice Q&A path, wave 5 —
 * `components/VoiceControls.tsx`). The read-only/no-fabrication rules above
 * still apply in full; this only additionally constrains the ANSWER'S FORM so
 * it is safe to hand straight to TTS (`/cockpit/api/voice/tts`) without the
 * model producing markdown/URLs that would be read aloud verbatim as symbols.
 */
export const VOICE_ANSWER_INSTRUCTION =
  "This answer will be READ ALOUD. At most three short sentences, plain speakable prose — no markdown, no bullets, no headings, no URLs.";

function truncate(s: string, max: number): string {
  return s.length > max ? `${s.slice(0, max)}… (truncated)` : s;
}

function safeJson(v: unknown, max: number): string {
  try {
    return truncate(JSON.stringify(v, null, 2), max);
  } catch {
    return "(unserializable)";
  }
}

function approvalIrac(approval: Approval): Irac | null {
  const raw = approval.metadata?.irac;
  if (!raw || typeof raw !== "object") return null;
  const irac = raw as Irac;
  return irac.issue || irac.rules || irac.analysis || irac.conclusion ? irac : null;
}

function renderIracBlock(irac: Irac): string {
  const parts: Array<[string, string[]]> = [
    ["Issue", iracPoints(irac.issue, false)],
    ["Rules", iracPoints(irac.rules, true)],
    ["Analysis", iracPoints(irac.analysis, true)],
    ["Conclusion", iracPoints(irac.conclusion, false)],
  ];
  const lines: string[] = [];
  for (const [label, points] of parts) {
    if (!points.length) continue;
    if (points.length === 1) {
      lines.push(`  ${label}: ${points[0]}`);
    } else {
      lines.push(`  ${label}:`);
      for (const p of points) lines.push(`    - ${p}`);
    }
  }
  if (irac.confidence) lines.push(`  Confidence: ${irac.confidence}`);
  return lines.length ? lines.join("\n") : "  (none recorded on this card)";
}

function buildApprovalBlock(approval: Approval): string {
  const lines: string[] = [];
  lines.push(`Title: ${approval.title || "(untitled)"}`);
  lines.push(`Type: ${approval.item_type}`);
  lines.push(`Status: ${approval.status}`);
  if (approval.summary) lines.push(`Summary: ${approval.summary}`);
  if (approval.wiki_source_path) lines.push(`Wiki source: ${approval.wiki_source_path}`);
  if (approval.external_url) lines.push(`External link: ${approval.external_url}`);
  if (approval.user_copy) lines.push(`Draft text (user_copy): ${truncate(approval.user_copy, 1000)}`);

  const irac = approvalIrac(approval);
  lines.push("IRAC:");
  lines.push(irac ? renderIracBlock(irac) : "  (none recorded on this card)");

  if (approval.item_snapshot && Object.keys(approval.item_snapshot).length) {
    lines.push(`Item snapshot (raw, may be truncated):\n${safeJson(approval.item_snapshot, MAX_SNAPSHOT_CHARS)}`);
  }
  // metadata beyond irac/domain can carry proposed payloads / run ids — include
  // it too (trimmed) so a "why is this proposed" question has something to work with.
  const metaRest = approval.metadata
    ? Object.fromEntries(Object.entries(approval.metadata).filter(([k]) => k !== "irac"))
    : null;
  if (metaRest && Object.keys(metaRest).length) {
    lines.push(`Other metadata (raw, may be truncated):\n${safeJson(metaRest, MAX_SNAPSHOT_CHARS)}`);
  }
  return lines.join("\n");
}

function summarizeEntityRecord(chip: RelatedChip, entity: EntityRecord): string {
  const record = entity.record || {};
  const skip = new Set([
    "id",
    "created_at",
    "updated_at",
    "extraction_metadata",
    "agent_state",
    "account_id",
    "deal_id",
    "client_account_id",
  ]);
  const fields = Object.entries(record)
    .filter(([k, v]) => !skip.has(k) && v !== null && v !== undefined && v !== "")
    .map(([k, v]) => `${k}: ${typeof v === "object" ? safeJson(v, 300) : String(v)}`);
  const name = entity.name || chip.name || chip.label || chip.id || "unknown";
  const header = `- ${chip.type || entity.record_table}: ${name}${entity.wiki_path ? ` (${entity.wiki_path})` : ""}`;
  return fields.length ? `${header}\n  ${fields.join("; ")}` : header;
}

async function buildRelatedEntitiesBlock(sb: Sb, related: RelatedChip[]): Promise<string> {
  const candidates = related.filter((c) => c.type && c.id).slice(0, MAX_RELATED_ENTITY_SUMMARIES);
  if (!candidates.length) return "(no related entities on this card)";
  const rows = await Promise.all(
    candidates.map(async (chip) => {
      try {
        const entity = await getEntity(sb, chip.type as string, chip.id as string);
        return summarizeEntityRecord(chip, entity);
      } catch {
        // Best-effort — an unresolvable chip (e.g. a non-entity ref like a
        // brief/meeting/x_post) just gets a bare mention rather than dropping it.
        return `- ${chip.type || "?"}: ${chip.name || chip.label || chip.id} (no further detail resolved)`;
      }
    }),
  );
  return rows.join("\n");
}

function buildTimelineBlock(timeline: RelatedWork): string {
  const sections: string[] = [];
  const tasks = timeline.tasks.slice(0, MAX_ACTIVITY_ROWS);
  const comments = timeline.comments.slice(0, MAX_ACTIVITY_ROWS);
  const approvals = timeline.approvals.slice(0, MAX_ACTIVITY_ROWS);
  const activities = (timeline.activities || []).slice(0, MAX_ACTIVITY_ROWS);

  sections.push(
    tasks.length
      ? `Open/related tasks (${timeline.tasks.length}):\n${tasks.map((t) => `  - ${t.title} [${t.status}]`).join("\n")}`
      : "Open/related tasks: none",
  );
  sections.push(
    comments.length
      ? `Comments (${timeline.comments.length}):\n${comments.map((c) => `  - ${truncate(c.body, 200)} [${c.status}]`).join("\n")}`
      : "Comments: none",
  );
  sections.push(
    approvals.length
      ? `Other related approvals (${timeline.approvals.length}):\n${approvals.map((a) => `  - ${a.title} [${a.item_type}, ${a.status}]`).join("\n")}`
      : "Other related approvals: none",
  );
  sections.push(
    activities.length
      ? `Recent activity (${(timeline.activities || []).length}):\n${activities
          .map((a) => `  - ${a.occurred_at ? a.occurred_at.slice(0, 10) : "?"}: ${truncate(a.summary, 200)}`)
          .join("\n")}`
      : "Recent activity: none",
  );
  return sections.join("\n");
}

/**
 * The grounding-context block structure sent to the model, as a single text
 * blob appended to the system prompt. Section order: Approval → Related
 * entities → Recent activity / open work.
 *
 * **Exported (wave 6 / P5, zero behavior change.)** The live "Goose" call
 * (`lib/gooseCall.ts` + `components/GooseCall.tsx`) injects this exact block
 * into the realtime session as a conversation context item, so the spoken
 * assistant is grounded on precisely the same bundle as the typed card chat —
 * one grounding builder, not two that can drift. Served to the client by
 * `app/cockpit/api/deck/ground/route.ts`; `answerCardQuestion` below still
 * calls it identically.
 */
export async function buildGroundingContext(sb: Sb, approval: Approval): Promise<string> {
  const context = await buildDeckContext(sb, approval);
  const relatedBlock = await buildRelatedEntitiesBlock(sb, context.related);
  const timelineBlock = buildTimelineBlock(context.timeline);

  return [
    "## Approval",
    buildApprovalBlock(approval),
    "",
    "## Related entities",
    relatedBlock,
    "",
    "## Recent activity / open work",
    timelineBlock,
  ].join("\n");
}

type AnthropicContentBlock = { type: string; text?: string };
type AnthropicMessageResponse = {
  content?: AnthropicContentBlock[];
  stop_reason?: string;
  error?: { message?: string };
};

/**
 * Answer one question about one approval card, grounded strictly in that
 * card's real context. Server-side only — never called from the client.
 * Degrades cleanly (returns `{ok:false, error}`, never throws) when there is
 * no Anthropic key in Settings > Integrations (the key's one home, T#######),
 * so the UI can show a plain message instead of a broken chat.
 *
 * `options.voice` (wave 5): when true, appends `VOICE_ANSWER_INSTRUCTION` to
 * the system prompt so the answer comes back as short, speakable prose —
 * everything else (grounding, read-only guardrail, no-fabrication rule) is
 * unchanged. Callers that don't pass `voice` (or pass `voice: false`) get the
 * exact same prompt as before this option existed.
 */
export async function answerCardQuestion(
  sb: Sb,
  approval: Approval,
  question: string,
  history: ChatTurn[],
  options?: { voice?: boolean },
): Promise<DeckChatResult> {
  const apiKey = await readAnthropicKey();
  if (!apiKey) {
    return { ok: false, error: `chat not configured (${ANTHROPIC_KEY_MISSING_MESSAGE})` };
  }

  let groundingContext: string;
  try {
    groundingContext = await buildGroundingContext(sb, approval);
  } catch (e) {
    return {
      ok: false,
      error: `couldn't assemble context for this card: ${e instanceof Error ? e.message : String(e)}`,
    };
  }

  const systemPrompt = options?.voice
    ? `${DECK_CHAT_SYSTEM_PROMPT}\n\n${VOICE_ANSWER_INSTRUCTION}`
    : DECK_CHAT_SYSTEM_PROMPT;
  const system = `${systemPrompt}\n\nCONTEXT\n${groundingContext}`;

  const messages = [
    ...history.map((h) => ({ role: h.role, content: h.content })),
    { role: "user" as const, content: question },
  ];

  let res: Response;
  try {
    res = await anthropicFetch("card-chat")(ANTHROPIC_MESSAGES_URL, {
      method: "POST",
      headers: {
        "x-api-key": apiKey,
        "anthropic-version": ANTHROPIC_VERSION,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        model: DECK_CHAT_MODEL,
        max_tokens: MAX_TOKENS,
        system,
        messages,
      }),
    });
  } catch (e) {
    return { ok: false, error: `chat request failed: ${e instanceof Error ? e.message : String(e)}` };
  }

  let body: AnthropicMessageResponse;
  try {
    body = (await res.json()) as AnthropicMessageResponse;
  } catch {
    return { ok: false, error: `chat returned a non-JSON response (HTTP ${res.status})` };
  }

  if (!res.ok) {
    return { ok: false, error: body?.error?.message || `chat request failed (HTTP ${res.status})` };
  }

  const answer = (body.content || [])
    .filter((b) => b.type === "text" && typeof b.text === "string")
    .map((b) => b.text as string)
    .join("\n")
    .trim();

  if (!answer) {
    return { ok: false, error: "the model returned no text (try rephrasing the question)" };
  }
  return { ok: true, answer };
}
