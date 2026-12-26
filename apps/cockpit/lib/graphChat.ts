/**
 * Swipe deck — end-of-deck graph chat, agentic tool-use loop (wave 3, P4).
 * See `(internal design doc)` §6.1
 * (grounded chat). Unlike the wave-2 card-scoped chat (`lib/deckChat.ts`, which
 * grounds strictly on ONE approval's pre-fetched bundle), this is the "keep
 * scrolling to talk to the knowledge graph" surface — an open question about ANY
 * entity/deal/meeting, answered by giving Claude real READ-ONLY retrieval tools
 * and letting it call them (Messages API tool-use, `client.messages.create` shape
 * per the `claude-api` skill — no beta headers needed for plain tool use).
 *
 * Read-only, always. Every tool wraps an EXISTING RPC/table read already used
 * elsewhere in this app or the cb-main `mcp` edge function — nothing new is
 * invented:
 *   - `search_entities`   → direct ILIKE reads across the same 5 core tables
 *                           `getEntity()`'s ENTITY_CFG already knows about
 *                           (accounts.name / contacts.full_name / deals.name /
 *                           projects.name / campaigns.name). No embedding needed.
 *   - `get_entity`        → `getEntity(sb, table, id)` from `lib/cbmainOps.ts`
 *                           (same fn wave-2 `deckChat.ts` already calls for the
 *                           card's related-entity chips).
 *   - `rag_search`        → RPC `rag_hybrid_search_rrf`, the SAME RPC the cb-main
 *                           `mcp` edge function's `rag_search` tool calls
 *                           (`supabase/functions/mcp/index.ts`). That tool first
 *                           computes a `Supabase.ai.Session("gte-small")` embedding
 *                           — a Deno Edge Function capability with no Next.js
 *                           equivalent — but the RPC's vector leg is optional
 *                           (`WHERE query_embedding IS NOT NULL`, confirmed in
 *                           `supabase/migrations/(earlier migration)`),
 *                           so calling it with `query_embedding: null` degrades
 *                           cleanly to the keyword/FTS leg only — same RPC, no
 *                           embedding step.
 *   - `entity_timeline`   → RPC `get_timeline_for_entity`, the SAME RPC the `mcp`
 *                           edge function's `timeline_for_entity` tool calls.
 *   - `pending_approvals` → `listPendingApprovals(sb)` from `lib/cbmain.ts` (the
 *                           exact function the deck itself lists cards from —
 *                           REVIEW-FIX #4 in the design doc: never `cockpit_data`).
 *
 * LD/CB domain wall: per the build brief, this is the operator's own full-graph surface
 * (Cockpit shows both sides to him) — no wall filtering on tool results. When an
 * answer spans both sides, the system prompt requires labelling which side each
 * fact belongs to, so the boundary stays visible even though it isn't enforced.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { getEntity, type EntityTable } from "@/lib/cbmainOps";
import { listPendingApprovals } from "@/lib/cbmain";
import { ANTHROPIC_KEY_MISSING_MESSAGE, anthropicFetch, readAnthropicKey } from "@/lib/anthropicKey";

type Sb = SupabaseClient;

/** Named model constant, mirroring `DECK_CHAT_MODEL` in `lib/deckChat.ts` —
 * never inline the string elsewhere. */
export const GRAPH_CHAT_MODEL = "claude-sonnet-5";

const ANTHROPIC_MESSAGES_URL = "https://api.anthropic.com/v1/messages";
const ANTHROPIC_VERSION = "2023-06-01";
const MAX_TOKENS = 1536;
/** Hard cap on agentic tool-call rounds before forcing a final answer (build
 * spec: "max 6 tool-call rounds, then force a final answer"). */
const MAX_TOOL_ROUNDS = 6;

export type ChatRole = "user" | "assistant";
export type ChatTurn = { role: ChatRole; content: string };

export type ToolTraceEntry = { tool: string; input_summary: string };

export type GraphChatResult =
  | { ok: true; answer: string; tool_trace: ToolTraceEntry[] }
  | { ok: false; error: string };

export const GRAPH_CHAT_SYSTEM_PROMPT = `You are the knowledge-graph chat reachable at the end of the operator's Cockpit swipe deck — "keep scrolling to talk to the graph." the operator can ask about ANY entity, deal, meeting, or open question in his business.

Ground rules:
- You are STRICTLY READ-ONLY. You cannot approve, reject, send, merge, promote, create, edit, or schedule anything — you can only look things up and explain. If asked to take an action, say plainly: "I can only look things up and explain here — deciding/sending/promoting happens on the deck or by the operator directly."
- Use the tools you're given to ground every non-trivial claim. Do not answer from memory about specific people, deals, or accounts — look them up. General knowledge-graph mechanics (how the wiki works) you may answer directly.
- If a tool returns nothing useful, say so plainly and suggest what would resolve it (a different search term, an entity type, etc.) — never guess or invent a fact, name, number, or date.
- This is a single-operator business with two sides — Examplepartner (a partner practice) and Chytr (CB, the operator's own venture) — plus Personal. When an answer draws on facts from both sides, label which side each fact belongs to (e.g. "LD:" / "CB:") so the boundary stays visible, even though you are not walled off from either side here.
- Be concise. Short bullets when clearer than prose; no padding, no closing offer to help further.
- Never fabricate a fact, a name, a number, or a date that isn't in a tool result.`;

// --- Tool definitions ------------------------------------------------------

type AnthropicTool = {
  name: string;
  description: string;
  input_schema: Record<string, unknown>;
};

const TOOLS: AnthropicTool[] = [
  {
    name: "search_entities",
    description:
      "Fuzzy/substring search for accounts, contacts, deals, projects, or campaigns by name. Use this first when the operator names a person, company, deal, or campaign and you don't have its id yet. Returns up to 5 matches per type it searches.",
    input_schema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Name or partial name to search for" },
        types: {
          type: "array",
          items: {
            type: "string",
            enum: ["account", "contact", "deal", "project", "campaign"],
          },
          description:
            "Optional — restrict the search to these entity types. Omit to search all five.",
        },
      },
      required: ["query"],
    },
  },
  {
    name: "get_entity",
    description:
      "Fetch the full current record for one entity by type + id (the id from search_entities). Returns its summary/key fields, wiki path, and related-entity chips.",
    input_schema: {
      type: "object",
      properties: {
        type: {
          type: "string",
          enum: ["account", "contact", "deal", "project", "campaign", "territory"],
        },
        id: { type: "string", description: "The entity's UUID (from search_entities)" },
      },
      required: ["type", "id"],
    },
  },
  {
    name: "rag_search",
    description:
      "Hybrid keyword + semantic search over the wiki's synced notes (meeting minutes, entity narrative sections, emails, CRM text) — use for open-ended questions ('what's the status of X', 'why did we do Y') that a single entity lookup won't answer.",
    input_schema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Search query text" },
        match_count: {
          type: "integer",
          minimum: 1,
          maximum: 20,
          default: 10,
          description: "Max chunks to return",
        },
      },
      required: ["query"],
    },
  },
  {
    name: "entity_timeline",
    description:
      "Recent activity/timeline for one entity (meetings, emails, calendar events it was mentioned in), newest first. Use after get_entity or search_entities once you have an entity's type + id.",
    input_schema: {
      type: "object",
      properties: {
        type: {
          type: "string",
          enum: ["account", "contact", "deal", "project", "campaign"],
        },
        id: { type: "string", description: "The entity's UUID" },
        limit: { type: "integer", minimum: 1, maximum: 50, default: 15 },
      },
      required: ["type", "id"],
    },
  },
  {
    name: "pending_approvals",
    description:
      "List the operator's current pending approval-queue items (the same queue the swipe deck itself drains) — use for 'what's pending', 'what's in my queue', 'what's oldest/overdue' questions. Oldest-first.",
    input_schema: {
      type: "object",
      properties: {
        limit: { type: "integer", minimum: 1, maximum: 50, default: 20 },
        item_type_contains: {
          type: "string",
          description:
            "Optional substring filter on item_type (e.g. 'sdr' or 'wiki_stage2')",
        },
      },
      required: [],
    },
  },
];

// --- Tool implementations ---------------------------------------------------

function truncate(s: string, max: number): string {
  return s.length > max ? `${s.slice(0, max)}… (truncated)` : s;
}

function safeJson(v: unknown, max = 4000): string {
  try {
    return truncate(JSON.stringify(v, null, 2), max);
  } catch {
    return "(unserializable)";
  }
}

/** Mirrors the 5 core name-searchable tables `getEntity`'s ENTITY_CFG already
 * knows in `lib/cbmainOps.ts` — kept in sync manually since ENTITY_CFG itself
 * isn't exported. */
const SEARCH_TABLES: Record<
  "account" | "contact" | "deal" | "project" | "campaign",
  { table: string; nameCol: string; select: string }
> = {
  account: { table: "accounts", nameCol: "name", select: "id,name,domain,industry" },
  contact: {
    table: "contacts",
    nameCol: "full_name",
    select: "id,full_name,email,title",
  },
  deal: { table: "deals", nameCol: "name", select: "id,name,stage,status" },
  project: { table: "projects", nameCol: "name", select: "id,name,status" },
  campaign: { table: "campaigns", nameCol: "name", select: "id,name,status" },
};

async function toolSearchEntities(
  sb: Sb,
  args: { query?: unknown; types?: unknown },
): Promise<string> {
  const query = typeof args.query === "string" ? args.query.trim() : "";
  if (!query) return "error: query is required";
  const requestedTypes = Array.isArray(args.types)
    ? (args.types as unknown[]).filter(
        (t): t is keyof typeof SEARCH_TABLES =>
          typeof t === "string" && t in SEARCH_TABLES,
      )
    : (Object.keys(SEARCH_TABLES) as (keyof typeof SEARCH_TABLES)[]);
  const types = requestedTypes.length
    ? requestedTypes
    : (Object.keys(SEARCH_TABLES) as (keyof typeof SEARCH_TABLES)[]);

  const results = await Promise.all(
    types.map(async (t) => {
      const cfg = SEARCH_TABLES[t];
      const { data, error } = await sb
        .from(cfg.table)
        .select(cfg.select)
        .ilike(cfg.nameCol, `%${query}%`)
        .order("updated_at", { ascending: false })
        .limit(5);
      if (error) return { type: t, error: error.message, matches: [] };
      return {
        type: t,
        matches: ((data || []) as unknown as Record<string, unknown>[]).map((row) => ({
          ...row,
          type: t,
        })),
      };
    }),
  );
  const total = results.reduce((n, r) => n + (r.matches?.length || 0), 0);
  if (!total) return `No matches for "${query}" across ${types.join(", ")}.`;
  return safeJson(results);
}

async function toolGetEntity(
  sb: Sb,
  args: { type?: unknown; id?: unknown },
): Promise<string> {
  const type = typeof args.type === "string" ? args.type : "";
  const id = typeof args.id === "string" ? args.id : "";
  if (!type || !id) return "error: type and id are required";
  try {
    const entity = await getEntity(sb, type, id);
    return safeJson(entity, 5000);
  } catch (e) {
    return `error: ${e instanceof Error ? e.message : String(e)}`;
  }
}

async function toolRagSearch(
  sb: Sb,
  ownerUserId: string,
  args: { query?: unknown; match_count?: unknown },
): Promise<string> {
  const query = typeof args.query === "string" ? args.query.trim() : "";
  if (!query) return "error: query is required";
  const matchCount = Math.min(20, Math.max(1, Number(args.match_count ?? 10)));
  // query_embedding: null — the RPC's vector leg is skipped, keyword/FTS leg only.
  // See the module doc comment for why no embedding step is needed here.
  const { data, error } = await sb.rpc("rag_hybrid_search_rrf", {
    query_text: query,
    query_embedding: null,
    match_count: matchCount,
    p_owner_user_id: ownerUserId,
  });
  if (error) return `error: ${error.message}`;
  const rows = Array.isArray(data) ? data : [];
  if (!rows.length) return `No RAG matches for "${query}".`;
  const trimmed = rows.map((r: Record<string, unknown>) => ({
    rrf_score: r.rrf_score,
    content: truncate(String(r.content ?? ""), 600),
    metadata: r.metadata,
  }));
  return safeJson(trimmed, 6000);
}

async function toolEntityTimeline(
  sb: Sb,
  ownerUserId: string,
  args: { type?: unknown; id?: unknown; limit?: unknown },
): Promise<string> {
  const type = typeof args.type === "string" ? args.type : "";
  const id = typeof args.id === "string" ? args.id : "";
  if (!type || !id) return "error: type and id are required";
  const limit = Math.min(50, Math.max(1, Number(args.limit ?? 15)));
  const { data, error } = await sb.rpc("get_timeline_for_entity", {
    p_entity_type: type,
    p_entity_id: id,
    p_owner_user_id: ownerUserId,
    p_limit: limit,
  });
  if (error) return `error: ${error.message}`;
  const rows = Array.isArray(data) ? data : [];
  if (!rows.length) return `No timeline activity found for ${type}:${id}.`;
  const trimmed = rows.map((a: Record<string, unknown>) => ({
    type: a.type,
    occurred_at: a.occurred_at,
    summary: truncate(String(a.summary ?? ""), 300),
  }));
  return safeJson(trimmed, 5000);
}

async function toolPendingApprovals(
  sb: Sb,
  args: { limit?: unknown; item_type_contains?: unknown },
): Promise<string> {
  const limit = Math.min(50, Math.max(1, Number(args.limit ?? 20)));
  const filter =
    typeof args.item_type_contains === "string"
      ? args.item_type_contains.toLowerCase()
      : "";
  try {
    const all = await listPendingApprovals(sb);
    const filtered = filter
      ? all.filter((a) => a.item_type.toLowerCase().includes(filter))
      : all;
    // listPendingApprovals sorts created_at DESC (design-doc REVIEW-FIX #3) —
    // reverse to oldest-first, matching the deck's own ordering.
    const oldestFirst = [...filtered].reverse().slice(0, limit);
    if (!oldestFirst.length) return "No pending approvals match.";
    const trimmed = oldestFirst.map((a) => ({
      id: a.id,
      item_type: a.item_type,
      title: a.title,
      summary: a.summary,
      status: a.status,
      created_at: a.created_at,
    }));
    return safeJson(trimmed, 6000);
  } catch (e) {
    return `error: ${e instanceof Error ? e.message : String(e)}`;
  }
}

async function runTool(
  sb: Sb,
  ownerUserId: string,
  name: string,
  input: Record<string, unknown>,
): Promise<string> {
  switch (name) {
    case "search_entities":
      return toolSearchEntities(sb, input);
    case "get_entity":
      return toolGetEntity(sb, input);
    case "rag_search":
      return toolRagSearch(sb, ownerUserId, input);
    case "entity_timeline":
      return toolEntityTimeline(sb, ownerUserId, input);
    case "pending_approvals":
      return toolPendingApprovals(sb, input);
    default:
      return `error: unknown tool "${name}"`;
  }
}

function toolInputSummary(name: string, input: Record<string, unknown>): string {
  switch (name) {
    case "search_entities":
      return String(input.query ?? "");
    case "get_entity":
      return `${input.type ?? "?"}:${input.id ?? "?"}`;
    case "rag_search":
      return String(input.query ?? "");
    case "entity_timeline":
      return `${input.type ?? "?"}:${input.id ?? "?"}`;
    case "pending_approvals":
      return input.item_type_contains ? `filter=${input.item_type_contains}` : "all";
    default:
      return safeJson(input, 200);
  }
}

// --- Anthropic Messages API wiring -----------------------------------------

type AnthropicTextBlock = { type: "text"; text: string };
type AnthropicToolUseBlock = {
  type: "tool_use";
  id: string;
  name: string;
  input: Record<string, unknown>;
};
type AnthropicContentBlock = AnthropicTextBlock | AnthropicToolUseBlock | { type: string };

type AnthropicMessage = {
  role: "user" | "assistant";
  content: string | AnthropicContentBlock[];
};

type AnthropicResponse = {
  content?: AnthropicContentBlock[];
  stop_reason?: string;
  error?: { message?: string };
};

async function callAnthropic(
  apiKey: string,
  system: string,
  messages: AnthropicMessage[],
  tools: AnthropicTool[] | undefined,
): Promise<{ ok: true; body: AnthropicResponse } | { ok: false; error: string }> {
  let res: Response;
  try {
    res = await anthropicFetch("graph-chat")(ANTHROPIC_MESSAGES_URL, {
      method: "POST",
      headers: {
        "x-api-key": apiKey,
        "anthropic-version": ANTHROPIC_VERSION,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        model: GRAPH_CHAT_MODEL,
        max_tokens: MAX_TOKENS,
        system,
        messages,
        ...(tools && tools.length ? { tools } : {}),
      }),
    });
  } catch (e) {
    return { ok: false, error: `chat request failed: ${e instanceof Error ? e.message : String(e)}` };
  }
  let body: AnthropicResponse;
  try {
    body = (await res.json()) as AnthropicResponse;
  } catch {
    return { ok: false, error: `chat returned a non-JSON response (HTTP ${res.status})` };
  }
  if (!res.ok) {
    return { ok: false, error: body?.error?.message || `chat request failed (HTTP ${res.status})` };
  }
  return { ok: true, body };
}

function extractText(content: AnthropicContentBlock[] | undefined): string {
  return (content || [])
    .filter((b): b is AnthropicTextBlock => b.type === "text")
    .map((b) => b.text)
    .join("\n")
    .trim();
}

/**
 * Answer one question grounded in the live knowledge graph via an agentic
 * tool-use loop (search → get → rag → timeline → approvals, any combination,
 * up to MAX_TOOL_ROUNDS rounds). Server-side only. Degrades cleanly — returns
 * `{ok:false, error}`, never throws — when there is no Anthropic key in
 * Settings > Integrations, same discipline as `lib/deckChat.ts`.
 */
export async function answerGraphQuestion(
  sb: Sb,
  ownerUserId: string,
  question: string,
  history: ChatTurn[],
): Promise<GraphChatResult> {
  const apiKey = await readAnthropicKey();
  if (!apiKey) {
    return { ok: false, error: `chat not configured (${ANTHROPIC_KEY_MISSING_MESSAGE})` };
  }

  const messages: AnthropicMessage[] = [
    ...history.map((h) => ({ role: h.role, content: h.content }) as AnthropicMessage),
    { role: "user", content: question },
  ];

  const toolTrace: ToolTraceEntry[] = [];

  for (let round = 0; round <= MAX_TOOL_ROUNDS; round++) {
    const forceFinal = round === MAX_TOOL_ROUNDS;
    const result = await callAnthropic(
      apiKey,
      GRAPH_CHAT_SYSTEM_PROMPT,
      messages,
      forceFinal ? undefined : TOOLS,
    );
    if (!result.ok) return { ok: false, error: result.error };
    const { body } = result;
    const content = body.content || [];

    if (body.stop_reason !== "tool_use" || forceFinal) {
      const answer = extractText(content);
      if (!answer) {
        return {
          ok: false,
          error: forceFinal
            ? "hit the tool-call round limit without a final answer — try a narrower question"
            : "the model returned no text (try rephrasing the question)",
        };
      }
      return { ok: true, answer, tool_trace: toolTrace };
    }

    // stop_reason === "tool_use": execute every tool_use block, return all
    // results in ONE user message (parallel tool use — see claude-api skill's
    // "Tool Use Patterns" quick reference: never split tool_results across
    // multiple messages).
    messages.push({ role: "assistant", content });
    const toolUseBlocks = content.filter(
      (b): b is AnthropicToolUseBlock => b.type === "tool_use",
    );
    const toolResults = await Promise.all(
      toolUseBlocks.map(async (block) => {
        toolTrace.push({
          tool: block.name,
          input_summary: toolInputSummary(block.name, block.input),
        });
        const output = await runTool(sb, ownerUserId, block.name, block.input);
        return {
          type: "tool_result" as const,
          tool_use_id: block.id,
          content: output,
        };
      }),
    );
    messages.push({
      role: "user",
      content: toolResults as unknown as AnthropicContentBlock[],
    });
  }

  return { ok: false, error: "exhausted tool-call rounds without a final answer" };
}

// Re-export the entity table type used by callers of `getEntity`, so route
// handlers importing from this module don't need a second import from
// `lib/cbmainOps.ts` just for the type.
export type { EntityTable };
