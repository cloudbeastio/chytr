// Goose context assembly (T#######, design §5.5, §3.2; review B3, M5, M8).
// Builds the system prompt and prior messages for one turn. Data comes only through the injected
// actor-bound reader and state: this file never names an actor and never touches a database client.
import type { ModelMessage } from "ai";
import type { ActorRpc, GooseActor, GooseState } from "./actor";
import type { GooseContextRef, GooseSurface } from "@/lib/goose/contracts";
import { loadGooseRecordContext } from "@/lib/goose/recordContext";
import { GOOSE_SYSTEM_BASE, actorLine, surfaceRules } from "./prompts";

export type GooseMode = "main" | "thread" | "approval_ask";

export interface TranscriptRow {
  id: string;
  role: "user" | "assistant" | "system";
  kind: string;
  content: string;
  domain: string | null;
  contextLabel: string | null;
  createdAt: string;
}

export interface TurnInput {
  actor: GooseActor;
  mode: GooseMode;
  threadId: string;
  context: GooseContextRef | null;
  surface: GooseSurface | "runner";
  approvalId?: string | null;
  extraContext?: GooseContextRef[];
  /** Message ids to leave out of the transcript (the runner replays its own steps separately). */
  excludeMessageIds?: string[];
  allowProposals: boolean;
  thread?: { title: string | null; purpose: string | null; domain: string | null } | null;
  lastN?: number;
}

export interface TurnContext {
  system: string;
  messages: ModelMessage[];
  /** The wall for every tool call in this turn. NULL = page context, no wall from context. */
  contextDomain: string | null;
  contextLabel: string | null;
  contextFound: boolean;
  /** The domain-filtered conversation rows behind `messages` (ascending), for callers that merge by time. */
  rows: TranscriptRow[];
}

export const DOMAIN_NONE_KEY = "_none";
const DEFAULT_LAST_N = 10;

function asRecord(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}
function isObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}
function text(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

export function domainKey(domain: string | null): string {
  return domain ?? DOMAIN_NONE_KEY;
}

/** Exact mirror of SQL `goose_wall_allows` (design §3.2): deny on unknown under any active wall. */
export function wallAllows(ctx: string | null, row: string | null, allowed: string[] | null): boolean {
  if (ctx === null && allowed === null) return true;
  if (row === null) return false;
  if (row === "shared") return true;
  return (ctx === null || row === ctx) && (allowed === null || allowed.includes(row));
}

/**
 * Per-domain conversation filter (design §3.2 "Per-domain conversation context", F8).
 * Under a context domain: only turns of that domain or 'shared'; a NULL-domain (page) turn is excluded.
 * Under no context domain: every turn, narrowed to the member's allowed domains when those are set.
 * In a thread, the user's own typed replies always pass: a thread has one domain and the reply is its input.
 */
export function turnVisible(
  row: { role: string; kind: string; domain: string | null },
  contextDomain: string | null,
  allowed: string[] | null,
  mode: GooseMode,
): boolean {
  if (mode === "thread" && row.role === "user" && (row.kind === "text" || row.kind === "voice")) return true;
  const inAllowed = (d: string) => allowed === null || d === "shared" || allowed.includes(d);
  if (contextDomain !== null) {
    if (row.domain === null) return false;
    return (row.domain === contextDomain || row.domain === "shared") && inAllowed(row.domain);
  }
  if (allowed === null) return true;
  return row.domain === null || inAllowed(row.domain);
}

export function filterTurnsForDomain<T extends { role: string; kind: string; domain: string | null }>(
  rows: T[],
  contextDomain: string | null,
  allowed: string[] | null,
  mode: GooseMode,
): T[] {
  return rows.filter((r) => turnVisible(r, contextDomain, allowed, mode));
}

/** Kept memory that may be injected: walled like any row; 'shared' items always pass (F6). */
export function filterMemory<T extends { domain: string }>(items: T[], contextDomain: string | null, allowed: string[] | null): T[] {
  return items.filter((m) => wallAllows(contextDomain, m.domain, allowed));
}

/** A `public.domains` code such as CB, LD, shared. Rejects web domains like "acme.com". */
export function isDomainCode(v: unknown): v is string {
  return typeof v === "string" && /^[A-Za-z][A-Za-z0-9_-]{0,31}$/.test(v);
}

/**
 * Reads the wall domain and a label out of a context RPC result. The result shape is owned by the
 * SQL lane, so this is defensive. It never trusts a bare `domain` column on tables where that column
 * is not the wall (accounts.domain is the web domain).
 */
export function recordDomainFrom(table: string, result: unknown): { found: boolean; domain: string | null; label: string | null } {
  if (!isObject(result)) return { found: false, domain: null, label: null };
  if (result.found === false || result.visible === false || typeof result.error === "string") {
    return { found: false, domain: null, label: null };
  }
  const envelope = [result.row, result.record, result.task, result.approval].find(isObject);
  const inner = envelope ?? result;
  const candidates: unknown[] = [result.wall_domain, result.context_domain];
  if (envelope) candidates.push(result.domain);
  if (table === "tasks" || table === "projects") candidates.push(inner.domain);
  const domain = candidates.find(isDomainCode) ?? null;
  const label =
    [result.label, inner.name, inner.title, inner.full_name, inner.summary].map(text).find((s) => s.length > 0)?.slice(0, 120) ?? null;
  return { found: true, domain, label };
}

/** Normalizes the transcript RPC result into ascending rows. */
export function transcriptRows(result: unknown): TranscriptRow[] {
  const r = asRecord(result);
  const src = Array.isArray(result) ? result : Array.isArray(r.messages) ? r.messages : Array.isArray(r.rows) ? r.rows : [];
  const rows: TranscriptRow[] = [];
  for (const raw of src as unknown[]) {
    const m = asRecord(raw);
    if (typeof m.id !== "string" || !m.id) continue;
    if (m.role !== "user" && m.role !== "assistant" && m.role !== "system") continue;
    rows.push({
      id: m.id,
      role: m.role,
      kind: typeof m.kind === "string" && m.kind ? m.kind : "text",
      content: typeof m.content === "string" ? m.content : "",
      domain: typeof m.domain === "string" && m.domain ? m.domain : null,
      contextLabel: text(m.context_label) || text(asRecord(m.context).label) || null,
      createdAt: typeof m.created_at === "string" ? m.created_at : "",
    });
  }
  return rows
    .map((row, i) => ({ row, i }))
    .sort((a, b) => (a.row.createdAt < b.row.createdAt ? -1 : a.row.createdAt > b.row.createdAt ? 1 : a.i - b.i))
    .map((x) => x.row);
}

export function turnPrefix(label: string | null): string {
  return label ? `[typed on: ${label}] ` : "";
}

const ASSISTANT_TEXT_KINDS = new Set(["text", "voice", "result_card", "fallback", "approval_note", "progress"]);

function dropLeadingAssistant(messages: ModelMessage[]): ModelMessage[] {
  const first = messages.findIndex((m) => m.role === "user");
  return first === -1 ? [] : messages.slice(first);
}

/** Text-only replay of prior turns. Tool results are never replayed here: the model re-retrieves. */
export function rowsToModelMessages(rows: TranscriptRow[], opts: { keepLeadingAssistant?: boolean } = {}): ModelMessage[] {
  const out: ModelMessage[] = [];
  for (const row of rows) {
    const content = row.content.trim();
    if (!content) continue;
    if (row.role === "user") {
      out.push({ role: "user", content: turnPrefix(row.contextLabel) + content });
    } else if (row.kind === "task_proposal") {
      out.push({ role: "assistant", content: `[proposed a task: ${content}]` });
    } else if (row.kind === "spin_off") {
      out.push({ role: "assistant", content: `[spun off a thread: ${content}]` });
    } else if (row.role === "assistant" && ASSISTANT_TEXT_KINDS.has(row.kind)) {
      out.push({ role: "assistant", content });
    }
  }
  return opts.keepLeadingAssistant ? out : dropLeadingAssistant(out);
}

export function contextCopyBlock(rows: TranscriptRow[]): string {
  return rows
    .filter((r) => r.kind === "context_copy" && r.content.trim())
    .map((r) => r.content.trim())
    .join("\n\n");
}

/** A summary of at most 5 lines of the actor's OWN proposal outcomes (M8 personal loop). */
export function proposalHabits(feedback: unknown): string {
  const f = asRecord(feedback);
  if (typeof f.summary === "string" && f.summary.trim()) return f.summary.trim().split("\n").slice(0, 5).join("\n");
  if (Array.isArray(f.lines)) {
    return f.lines
      .filter((l): l is string => typeof l === "string" && l.trim().length > 0)
      .slice(0, 5)
      .join("\n");
  }
  const rows = (Array.isArray(feedback) ? feedback : Array.isArray(f.rows) ? f.rows : []).map(asRecord);
  if (!rows.length) return "";
  const total = rows.length;
  const dismissed = rows.filter((r) => r.status === "dismissed").length;
  const edited = rows.filter((r) => r.edited === true).length;
  const projectChanged = rows.filter(
    (r) => r.project_changed === true || (Array.isArray(r.changed_fields) && r.changed_fields.includes("project_id")),
  ).length;
  const lines: string[] = [];
  if (dismissed > 0) lines.push(`You dismissed ${dismissed} of your last ${total} proposals.`);
  if (edited > 0) lines.push(`You edited ${edited} of them before creating.`);
  if (projectChanged > 0) lines.push(`You changed the project on ${projectChanged}.`);
  return lines.join("\n");
}

function refLabel(ref: GooseContextRef): string {
  if (ref.kind === "route") return ref.label ?? ref.route;
  return ref.label ?? `${ref.table}:${ref.id}`;
}

export async function buildTurnContext(rpc: ActorRpc, state: GooseState, input: TurnInput): Promise<TurnContext> {
  const { actor, mode, threadId, context } = input;
  const lastN = input.lastN ?? DEFAULT_LAST_N;
  const org = await state.orgSettings();

  // 2. Context block. Its domain is the wall for every tool call in the turn.
  const loaded = await loadGooseRecordContext(rpc, context, {
    approvalId: input.approvalId ?? null,
    threadDomain: context === null ? (input.thread?.domain ?? null) : null,
  });
  let { contextDomain, contextLabel, contextFound, contextBlock } = loaded;
  // A thread's own domain is the wall for every run, whatever record it was started from.
  if (mode === "thread" && input.thread) contextDomain = input.thread.domain ?? contextDomain;

  // 3. Memory: kept items only, walled. Pending items are never injected (M5).
  let memoryBlock = "";
  try {
    const memory = filterMemory(await state.keptMemory(), contextDomain, actor.allowedDomains);
    if (memory.length) memoryBlock = `What the user asked you to remember:\n${memory.map((m) => `- ${m.content}`).join("\n")}`;
  } catch {
    memoryBlock = "";
  }

  // 4. The actor's own proposal habits, only where proposing is possible.
  let habitsBlock = "";
  if (input.allowProposals) {
    try {
      const habits = proposalHabits(await rpc("goose_proposal_feedback", { p_limit: 20 }));
      if (habits) habitsBlock = `The user's task proposal habits:\n${habits}`;
    } catch {
      habitsBlock = "";
    }
  }

  // 5. Rolling summary for (thread, domain key).
  let summaryBlock = "";
  try {
    const summary = await state.summary(threadId, domainKey(contextDomain));
    if (summary) summaryBlock = `Summary of the earlier conversation in this context:\n${summary.summary}`;
  } catch {
    summaryBlock = "";
  }

  // 6. Last turns of this thread, filtered per domain. The SQL filters too; this is the second check.
  let rows: TranscriptRow[] = [];
  try {
    rows = transcriptRows(await rpc("goose_thread_transcript", { p_thread_id: threadId, p_domain: contextDomain, p_last_n: lastN }));
  } catch {
    rows = [];
  }
  const exclude = new Set(input.excludeMessageIds ?? []);
  rows = filterTurnsForDomain(
    rows.filter((r) => !exclude.has(r.id)),
    contextDomain,
    actor.allowedDomains,
    mode,
  );
  const copy = contextCopyBlock(rows);
  const copyBlock = copy ? `Context copied from the main chat when this thread started:\n${copy}` : "";
  const convo = rows.filter((r) => r.kind !== "context_copy");
  const messages = dropLeadingAssistant(rowsToModelMessages(convo).slice(-lastN));

  const threadBlock =
    mode === "thread" && input.thread
      ? `Thread: ${input.thread.title ?? "(untitled)"}\nPurpose: ${input.thread.purpose ?? "(none given)"}`
      : "";
  const extra = input.extraContext?.length ? `Also in view: ${input.extraContext.map(refLabel).join("; ")}` : "";

  const system = [
    GOOSE_SYSTEM_BASE,
    org.instructions.trim() ? `Workspace instructions:\n${org.instructions.trim()}` : "",
    actorLine(actor.displayName, actor.isAdmin, actor.allowedDomains),
    surfaceRules(mode, input.surface),
    contextDomain ? `Business domain for this turn: ${contextDomain}. Records from other domains are not available here.` : "",
    threadBlock,
    contextBlock,
    extra,
    memoryBlock,
    habitsBlock,
    summaryBlock,
    copyBlock,
  ]
    .filter((s) => s.length > 0)
    .join("\n\n");

  return { system, messages, contextDomain, contextLabel, contextFound, rows: convo };
}
