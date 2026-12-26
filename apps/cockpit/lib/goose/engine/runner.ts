// Goose thread runner: ONE segment of one run (T#######, design §6; review B1, B2, M3).
//
// State, queue, leases and schedule live in cb-main. This file only executes a segment:
// up to 120 s or 8 model steps, where one step = one model response plus its tool executions.
// Every step is stored under the key "<run_id>:<step>" and committed with a compare-and-swap on
// last_step, so a crashed, retried or continued run replays stored steps and never repeats work.
// All data access goes through the injected deps; this file never names an actor.
import { convertToModelMessages, generateText, stepCountIs, type ModelMessage, type ToolSet, type UIMessage } from "ai";
import {
  actorRpc,
  gooseRunQueue,
  gooseState,
  gooseWriter,
  loadActor,
  GooseActorInactiveError,
  type ActorRpc,
  type GooseActor,
  type GooseRunOutcome,
  type GooseRunQueue,
  type GooseRunRow,
  type GooseState,
  type GooseWriter,
} from "./actor";
import { buildTurnContext, rowsToModelMessages, type TranscriptRow } from "./context";
import { resolveGooseModel, type GooseModel } from "./model";
import { buildGoosePrepareStep, gooseTools, type GooseDataChunk, type ThreadStatusCall, type ToolScope } from "./tools";
import type { GooseCitation } from "@/lib/goose/contracts";

export const SEGMENT_BUDGET_MS = 120_000;
export const SEGMENT_MAX_STEPS = 8;
/** 120 s budget + one 150 s step still ends inside maxDuration 300 and the 330 s lease. */
export const STEP_TIMEOUT_MS = 150_000;
export const LEASE_SECONDS = 330;
export const THREAD_TRANSCRIPT_LAST_N = 40;

function asRecord(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

export function runStepKey(runId: string, step: number): string {
  return `${runId}:${step}`;
}

/** Mirror of the SQL retry schedule (design §6.5). The SQL owns the real one; this is for tests. */
export function retryBackoffSeconds(attempt: number, random: () => number = Math.random): number {
  const a = Math.max(1, Math.floor(attempt));
  return Math.min(30 * 2 ** (a - 1), 900) + random() * 10;
}

/** One model step's content, plus the data parts its tools emitted, as storable UI message parts. */
export function stepToUiParts(content: readonly unknown[], chunks: readonly GooseDataChunk[]): unknown[] {
  const parts: unknown[] = [];
  const items = content.map(asRecord);
  for (const p of items) {
    if (p.type === "text") {
      if (typeof p.text === "string" && p.text.length > 0) parts.push({ type: "text", text: p.text });
    } else if (p.type === "tool-call") {
      const base = { type: `tool-${String(p.toolName)}`, toolCallId: p.toolCallId, input: p.input ?? {} };
      const result = items.find((x) => x.type === "tool-result" && x.toolCallId === p.toolCallId);
      const error = items.find((x) => x.type === "tool-error" && x.toolCallId === p.toolCallId);
      if (result) parts.push({ ...base, state: "output-available", output: result.output ?? null });
      else if (error) {
        const e = error.error;
        parts.push({ ...base, state: "output-error", errorText: e instanceof Error ? e.message : String(e ?? "tool failed") });
      } else parts.push({ ...base, state: "input-available" });
    }
  }
  for (const c of chunks) parts.push(c.id ? { type: c.type, id: c.id, data: c.data } : { type: c.type, data: c.data });
  return parts;
}

/** The agent's status call stored in a step's parts, or null. */
export function statusFromParts(parts: readonly unknown[]): ThreadStatusCall | null {
  for (let i = parts.length - 1; i >= 0; i--) {
    const p = asRecord(parts[i]);
    if (p.type !== "tool-set_thread_status" || p.state !== "output-available") continue;
    const input = asRecord(p.input);
    const status = input.status;
    if ((status === "in_progress" || status === "needs_input" || status === "completed") && typeof input.summary === "string") {
      return typeof input.question === "string" && input.question
        ? { status, summary: input.summary, question: input.question }
        : { status, summary: input.summary };
    }
  }
  return null;
}

export function hasToolParts(parts: readonly unknown[]): boolean {
  return parts.some((p) => {
    const type = asRecord(p).type;
    return typeof type === "string" && type.startsWith("tool-");
  });
}

export function parseCommit(r: Record<string, unknown>): { ok: boolean; limit: "limit:tokens" | "limit:run_time" | null } {
  const ok = r.ok === true || r.committed === true;
  const why = [r.limit, r.reason].filter((v): v is string => typeof v === "string").join(" ");
  const limit = why.includes("tokens") ? "limit:tokens" : why.includes("run_time") || why.includes("seconds") ? "limit:run_time" : null;
  return { ok, limit };
}

/**
 * New user replies delivered by goose_run_consume_input, oldest first. A reply already in the
 * conversation (same message id) is skipped, so a reply is never shown to the model twice.
 */
export function inputMessages(consumed: unknown, seenIds: Set<string> = new Set()): ModelMessage[] {
  const src = Array.isArray(consumed) ? consumed : asRecord(consumed).messages;
  if (!Array.isArray(src)) return [];
  const out: ModelMessage[] = [];
  for (const raw of src) {
    const m = asRecord(raw);
    if (typeof m.id === "string") {
      if (seenIds.has(m.id)) continue;
      seenIds.add(m.id);
    }
    if (typeof m.content === "string" && m.content.trim()) out.push({ role: "user", content: m.content.trim() });
  }
  return out;
}

/**
 * Does this step end the turn? 'completed' and 'needs_input' do. 'in_progress' is a progress note:
 * the agent keeps working. A step with no tool call and no status ends the turn as NEEDS INPUT with
 * reason 'no_status_set' (design §6.2).
 */
export function turnEnded(
  status: ThreadStatusCall | null,
  hadToolCalls: boolean,
): { ended: boolean; finalStatus: "needs_input" | "completed"; reason: string | null } {
  if (status?.status === "completed") return { ended: true, finalStatus: "completed", reason: status.summary.slice(0, 2000) };
  if (status?.status === "needs_input") {
    return { ended: true, finalStatus: "needs_input", reason: (status.question ?? status.summary).slice(0, 2000) };
  }
  if (hadToolCalls) return { ended: false, finalStatus: "needs_input", reason: null };
  return { ended: true, finalStatus: "needs_input", reason: "no_status_set" };
}

export interface StoredStep {
  id: string;
  step: number;
  parts: unknown[];
  createdAt: string;
  tokensIn: number;
  tokensOut: number;
}

/** Normalizes goose_run_steps into ascending steps. */
export function stepRows(result: unknown): StoredStep[] {
  const r = asRecord(result);
  const src = Array.isArray(result) ? result : [r.rows, r.steps, r.messages].find(Array.isArray);
  if (!Array.isArray(src)) return [];
  const out: StoredStep[] = [];
  for (const raw of src) {
    const m = asRecord(raw);
    const key = typeof m.run_step_key === "string" ? Number(m.run_step_key.split(":").pop()) : NaN;
    const step = typeof m.step === "number" ? m.step : key;
    if (typeof m.id !== "string" || !Number.isInteger(step)) continue;
    out.push({
      id: m.id,
      step,
      parts: Array.isArray(m.parts) ? m.parts : [],
      createdAt: typeof m.created_at === "string" ? m.created_at : "",
      tokensIn: Number(m.tokens_in ?? 0) || 0,
      tokensOut: Number(m.tokens_out ?? 0) || 0,
    });
  }
  return out.sort((a, b) => a.step - b.step);
}

/** Citations already issued in stored steps, so numbering continues across segments. */
export function citationsFromParts(parts: readonly unknown[]): GooseCitation[] {
  const out: GooseCitation[] = [];
  for (const raw of parts) {
    const p = asRecord(raw);
    if (p.type !== "data-citation") continue;
    const d = asRecord(p.data);
    if (typeof d.n === "number" && typeof d.table === "string" && typeof d.id === "string") {
      out.push({
        n: d.n,
        table: d.table,
        id: d.id,
        label: typeof d.label === "string" ? d.label : "",
        domain: typeof d.domain === "string" ? d.domain : null,
      });
    }
  }
  return out;
}

async function partsToModelMessages(parts: unknown[], tools: ToolSet): Promise<ModelMessage[]> {
  if (!parts.length) return [];
  const message = { role: "assistant", parts } as Omit<UIMessage, "id">;
  return convertToModelMessages([message], { tools, ignoreIncompleteToolCalls: true });
}

/**
 * Rebuilds the conversation for a resumed run: thread turns and this run's stored steps, merged
 * by time, so a reply that arrived between two steps sits between them. Stored tool results are
 * replayed verbatim, never re-derived (M3).
 */
export async function replayMessages(rows: TranscriptRow[], steps: StoredStep[], tools: ToolSet): Promise<ModelMessage[]> {
  type Item = { at: string; order: number; row?: TranscriptRow; step?: StoredStep };
  const items: Item[] = [
    ...rows.map((row, i): Item => ({ at: row.createdAt, order: i, row })),
    ...steps.map((step, i): Item => ({ at: step.createdAt, order: rows.length + i, step })),
  ].sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : a.order - b.order));
  const out: ModelMessage[] = [];
  let buffer: TranscriptRow[] = [];
  const flush = () => {
    if (buffer.length) out.push(...rowsToModelMessages(buffer, { keepLeadingAssistant: true }));
    buffer = [];
  };
  for (const item of items) {
    if (item.row) buffer.push(item.row);
    else if (item.step) {
      flush();
      out.push(...(await partsToModelMessages(item.step.parts, tools)));
    }
  }
  flush();
  return out;
}

export type SegmentOutcome = "completed_turn" | "continue" | "retry" | "failed" | "cancelled" | "lease_lost" | "finish_error";

export interface SegmentResult {
  outcome: SegmentOutcome;
  /** Steps committed in this segment. */
  steps: number;
  lastStep: number;
  /** true when goose_run_finish was called and returned: the queue message can be deleted. */
  finished: boolean;
  error?: string;
  reason?: string;
}

export interface SegmentDeps {
  queue: GooseRunQueue;
  loadActor: (userId: string) => Promise<GooseActor>;
  rpcFor: (actor: GooseActor) => ActorRpc;
  writerFor: (actor: GooseActor) => GooseWriter;
  stateFor: (actor: GooseActor) => GooseState;
  resolveModel: () => Promise<GooseModel>;
  now: () => number;
}

export function defaultSegmentDeps(): SegmentDeps {
  return {
    queue: gooseRunQueue(),
    loadActor,
    rpcFor: actorRpc,
    writerFor: gooseWriter,
    stateFor: gooseState,
    resolveModel: resolveGooseModel,
    now: Date.now,
  };
}

const KICKOFF = "Work on this thread's purpose now. End by calling set_thread_status.";

export async function runSegment(run: GooseRunRow, worker: string, depsOverride: Partial<SegmentDeps> = {}): Promise<SegmentResult> {
  const deps: SegmentDeps = { ...defaultSegmentDeps(), ...depsOverride };
  const { queue } = deps;
  const started = deps.now();
  let steps = 0;
  let step = run.last_step;

  const done = (outcome: SegmentOutcome, finished: boolean, extra: { error?: string; reason?: string } = {}): SegmentResult => ({
    outcome,
    steps,
    lastStep: step,
    finished,
    ...extra,
  });
  const finish = async (
    outcome: GooseRunOutcome,
    finalStatus: string | null,
    reason: string | null,
    error: string | null,
  ): Promise<Record<string, unknown> | null> => {
    try {
      return await queue.finish({ runId: run.id, worker, outcome, finalStatus, reason, error });
    } catch (e) {
      console.error("[goose/runner] finish failed", run.id, e instanceof Error ? e.message : e);
      return null;
    }
  };

  // The actor is the thread owner, re-read every segment, so a revoked grant applies within one segment (F11).
  let actor: GooseActor;
  try {
    actor = await deps.loadActor(run.user_id);
  } catch (e) {
    if (e instanceof GooseActorInactiveError) {
      const f = await finish("failed", "failed", "actor_inactive", null);
      return done("failed", f !== null, { reason: "actor_inactive" });
    }
    const msg = e instanceof Error ? e.message : String(e);
    const f = await finish("retry", null, null, msg.slice(0, 4000));
    return done("retry", f !== null, { error: msg });
  }

  try {
    const rpc = deps.rpcFor(actor);
    const w = deps.writerFor(actor);
    const state = deps.stateFor(actor);

    const thread = await state.thread(run.thread_id);
    if (!thread) {
      const f = await finish("failed", "failed", "thread_missing", null);
      return done("failed", f !== null, { reason: "thread_missing" });
    }
    const gm = await deps.resolveModel();
    const org = await state.orgSettings();

    const stored = stepRows(await rpc("goose_run_steps", { p_run_id: run.id }));
    const committed = stored.filter((s) => s.step <= run.last_step);
    const ctx = await buildTurnContext(rpc, state, {
      actor,
      mode: "thread",
      threadId: thread.id,
      context: thread.context,
      surface: "runner",
      allowProposals: org.tools.create_task,
      excludeMessageIds: stored.map((s) => s.id),
      thread: { title: thread.title, purpose: thread.purpose, domain: thread.domain },
      lastN: THREAD_TRANSCRIPT_LAST_N,
    });

    let chunks: GooseDataChunk[] = [];
    const scope: ToolScope = {
      mode: "thread",
      threadId: thread.id,
      contextDomain: ctx.contextDomain,
      orgTools: org.tools,
      sourceMessageId: run.trigger_message_id,
      proposalKeyPrefix: "",
      emit: (c) => {
        chunks.push(c);
      },
      touched: [],
      citations: committed.flatMap((s) => citationsFromParts(s.parts)),
      deniedUnknown: { count: 0 },
      threadStatus: { value: null },
      principal: { kind: "user", id: actor.userId },
      policyChannel: "background",
    };
    const tools = gooseTools(rpc, w, scope);

    // Anthropic needs a user message first, and a user or tool message last.
    const messages = await replayMessages(ctx.rows, committed, tools);
    if (!messages.length || messages[0].role !== "user") messages.unshift({ role: "user", content: KICKOFF });
    if (messages[messages.length - 1].role === "assistant") messages.push({ role: "user", content: KICKOFF });
    const seenInput = new Set(ctx.rows.map((r) => r.id));

    for (;;) {
      const hb = await queue.heartbeat(run.id, worker);
      if (!hb.ok) return done("lease_lost", false);
      if (hb.cancelRequested) {
        const f = await finish("cancelled", null, null, null);
        return done("cancelled", f !== null);
      }
      if (hb.pendingInput) messages.push(...inputMessages(await queue.consumeInput(run.id, worker), seenInput));
      if (deps.now() - started >= SEGMENT_BUDGET_MS || steps >= SEGMENT_MAX_STEPS) {
        const f = await finish("continue", null, null, null);
        return done("continue", f !== null);
      }

      step += 1;
      const stepStart = deps.now();
      chunks = [];
      scope.touched.length = 0;
      scope.threadStatus.value = null;
      scope.proposalKeyPrefix = runStepKey(run.id, step);

      let messageId: string;
      let tokensIn = 0;
      let tokensOut = 0;
      let status: ThreadStatusCall | null;
      let hadTools: boolean;

      // Idempotent replay: a step that was stored but not committed (crash between the two) is
      // reused as is. The model is not called again, so no text or proposal is ever repeated.
      let existing = stored.find((s) => s.step === step) ?? null;
      if (!existing) {
        const row = await state.messageByRunStep(run.id, step);
        if (row) {
          existing = { id: row.id, step, parts: row.parts, createdAt: row.created_at, tokensIn: row.tokens_in ?? 0, tokensOut: row.tokens_out ?? 0 };
        }
      }
      if (existing) {
        const parts = existing.parts;
        messageId = existing.id;
        tokensIn = existing.tokensIn;
        tokensOut = existing.tokensOut;
        messages.push(...(await partsToModelMessages(parts, tools)));
        scope.citations.push(...citationsFromParts(parts));
        status = statusFromParts(parts);
        hadTools = hasToolParts(parts);
      } else {
        const result = await generateText({
          model: gm.model,
          system: ctx.system,
          messages,
          tools,
          prepareStep: buildGoosePrepareStep(
            {
              principal: scope.principal!,
              policyChannel: scope.policyChannel!,
              mode: scope.mode,
              orgTools: scope.orgTools,
            },
            Object.keys(tools),
          ),
          stopWhen: stepCountIs(1),
          maxOutputTokens: gm.maxTokens,
          maxRetries: 1,
          timeout: STEP_TIMEOUT_MS,
        });
        tokensIn = result.usage.inputTokens ?? 0;
        tokensOut = result.usage.outputTokens ?? 0;
        const parts = stepToUiParts(result.content, chunks);
        // Set by the set_thread_status tool while the step ran.
        status = scope.threadStatus.value as ThreadStatusCall | null;
        hadTools = result.finishReason === "tool-calls";
        const ends = turnEnded(status, hadTools).ended;
        messageId = await w.postMessage({
          threadId: thread.id,
          role: "assistant",
          kind: ends ? "text" : "progress",
          content: result.text.trim() || (status ? status.summary : ""),
          parts,
          context: thread.context,
          domain: ctx.contextDomain,
          surface: "runner",
          source: "agent",
          runId: run.id,
          step,
          touched: [...scope.touched],
          model: gm.modelId,
          tokensIn,
          tokensOut,
        });
        messages.push(...result.response.messages);
        if (scope.deniedUnknown.count > 0) {
          try {
            await w.recordUsage({ tokensIn: 0, tokensOut: 0, nullDomainDenials: scope.deniedUnknown.count });
          } catch {
            // the monitor count is best effort
          }
          scope.deniedUnknown.count = 0;
        }
      }

      const commit = parseCommit(
        await queue.stepCommit({
          runId: run.id,
          worker,
          step,
          messageId,
          tokensIn,
          tokensOut,
          seconds: Math.max(1, Math.round((deps.now() - stepStart) / 1000)),
        }),
      );
      if (commit.limit) {
        const f = await finish("failed", "failed", commit.limit, null);
        return done("failed", f !== null, { reason: commit.limit });
      }
      // The compare-and-swap failed: another worker holds the lease. Stop without finishing.
      if (!commit.ok) return done("lease_lost", false);
      steps += 1;

      const end = turnEnded(status, hadTools);
      if (end.ended) {
        const f = await finish("completed_turn", end.finalStatus, end.reason, null);
        if (f === null) return done("finish_error", false);
        // A reply arrived while this turn ran (B1): the status was not applied. Take another step;
        // the next heartbeat delivers the reply.
        if (f.result === "loop") continue;
        return done("completed_turn", true, { reason: end.finalStatus });
      }
    }
  } catch (err) {
    const msg = err instanceof Error ? (err.stack ?? err.message) : String(err);
    const f = await finish("retry", null, null, msg.slice(0, 4000));
    return done("retry", f !== null, { error: msg });
  }
}
