// Goose interactive turn (T#######, design §5.1 "Main turn algorithm", §5.2 fallback, item 23).
// Streams one answer as an AI SDK UI message stream with the typed data parts in GooseDataParts.
// It receives an actor that the route already verified, and works only through the actor-bound
// reader, writer and state: this file never names an actor and never touches a database client.
import { consumeStream, createUIMessageStream, createUIMessageStreamResponse, stepCountIs, streamText, type UIMessage } from "ai";
import { createHash } from "node:crypto";
import {
  actorRpc,
  gooseState,
  gooseWriter,
  type ActorRpc,
  type GooseActor,
  type GooseState,
  type GooseStoredMessage,
  type GooseWriter,
} from "./actor";
import { deskCapabilityKeys } from "./actor";
import { buildTurnContext, type GooseMode } from "./context";
import { errorReason, runFallback } from "./fallback";
import { resolveGooseModel, type GooseModel } from "./model";
import { maybeSummarize } from "./summarize";
import { buildGoosePrepareStep, gooseTools, type GooseDataChunk, type ToolScope } from "./tools";
import type { GooseChatRequest, GooseDataParts } from "@/lib/goose/contracts";

export const MAIN_MAX_STEPS = 6;
/** A stored user turn younger than this with no stored answer is treated as still being answered. */
export const IN_FLIGHT_WINDOW_MS = 300_000;

/** How long the deferred summary waits for the answer to be stored before giving up. */
export const SUMMARY_WAIT_MS = 280_000;

export type GooseUIMessage = UIMessage<never, GooseDataParts>;

export class GooseTurnError extends Error {
  constructor(
    public status: number,
    public code: string,
    public extra: Record<string, unknown> = {},
  ) {
    super(code);
    this.name = "GooseTurnError";
  }
}

/**
 * Deterministic uuid-shaped id for the answer to a user message. The answer is stored under it, so
 * a retried request finds the stored answer and replays it instead of calling the model again.
 */
export function assistantClientMsgId(userClientMsgId: string): string {
  const h = createHash("sha256").update(`goose-assistant:${userClientMsgId.toLowerCase()}`).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

export function modeFor(req: Pick<GooseChatRequest, "surface" | "approval_id">): GooseMode {
  return req.surface === "approval" || req.approval_id ? "approval_ask" : "main";
}

export function textFromParts(parts: readonly unknown[]): string {
  const out: string[] = [];
  for (const p of parts) {
    if (p && typeof p === "object" && (p as { type?: unknown }).type === "text") {
      const t = (p as { text?: unknown }).text;
      if (typeof t === "string" && t) out.push(t);
    }
  }
  return out.join("\n").trim();
}

function streamResponse(stream: ReadableStream): Response {
  // consumeSseStream keeps the stream running to its end when the browser disconnects, so the
  // answer (or the interrupted partial) is still stored.
  return createUIMessageStreamResponse({ stream, consumeSseStream: ({ stream: copy }) => consumeStream({ stream: copy }) });
}

/** One-shot stream of a stored answer: text first, then its data parts. The model is not called. */
export function replayResponse(row: GooseStoredMessage): Response {
  const stream = createUIMessageStream<GooseUIMessage>({
    execute: ({ writer }) => {
      writer.write({ type: "start" });
      if (row.content) {
        writer.write({ type: "text-start", id: "t0" });
        writer.write({ type: "text-delta", id: "t0", delta: row.content });
        writer.write({ type: "text-end", id: "t0" });
      }
      for (const raw of row.parts) {
        if (!raw || typeof raw !== "object") continue;
        const p = raw as { type?: unknown; id?: unknown; data?: unknown };
        if (typeof p.type === "string" && p.type.startsWith("data-") && p.data !== undefined) {
          const chunk = (typeof p.id === "string" ? { type: p.type, id: p.id, data: p.data } : { type: p.type, data: p.data }) as GooseDataChunk;
          writer.write(chunk);
        }
      }
      writer.write({ type: "finish" });
    },
  });
  return streamResponse(stream);
}

export interface TurnDeps {
  rpc: ActorRpc;
  w: GooseWriter;
  state: GooseState;
  resolveModel: () => Promise<GooseModel>;
  /** Runs after the response is sent (the route passes next/server `after`). */
  defer: (fn: () => Promise<void>) => void;
  signal?: AbortSignal;
  now: () => number;
}

export function defaultTurnDeps(
  actor: GooseActor,
  opts: { defer?: (fn: () => Promise<void>) => void; signal?: AbortSignal } = {},
): TurnDeps {
  return {
    rpc: actorRpc(actor),
    w: gooseWriter(actor),
    state: gooseState(actor),
    resolveModel: resolveGooseModel,
    defer:
      opts.defer ??
      ((fn) => {
        void fn().catch(() => {});
      }),
    signal: opts.signal,
    now: Date.now,
  };
}

export async function runMainTurn(actor: GooseActor, req: GooseChatRequest, depsOverride: Partial<TurnDeps> = {}): Promise<Response> {
  const deps: TurnDeps = { ...defaultTurnDeps(actor), ...depsOverride };
  const { rpc, w, state, signal } = deps;

  // Daily budget (also counts thread runs). Refused before anything is stored.
  const org = await state.orgSettings();
  const used = await state.tokensUsedToday();
  if (used >= org.limits.tokens_per_day) {
    throw new GooseTurnError(429, "daily_budget", { limits: org.limits, tokens_used_today: used });
  }

  const threadId = await w.mainEnsure();
  const mode = modeFor(req);

  // Idempotency: a retried request replays the stored answer. The model is never called twice.
  const replyId = assistantClientMsgId(req.client_msg_id);
  const storedReply = await state.messageByClientId(threadId, replyId);
  if (storedReply) return replayResponse(storedReply);
  const priorUser = await state.messageByClientId(threadId, req.client_msg_id);
  if (priorUser && deps.now() - Date.parse(priorUser.created_at) < IN_FLIGHT_WINDOW_MS) {
    throw new GooseTurnError(409, "turn_in_progress");
  }

  // Built BEFORE the user message is stored, so the transcript does not hold the current message.
  const ctx = await buildTurnContext(rpc, state, {
    actor,
    mode,
    threadId,
    context: req.context,
    surface: req.surface,
    approvalId: req.approval_id ?? null,
    extraContext: req.extra_context ?? [],
    allowProposals: mode === "main" && org.tools.create_task,
    lastN: 10,
  });

  const userMessageId = await w.postMessage({
    threadId,
    role: "user",
    kind: req.surface === "voice" ? "voice" : "text",
    content: req.text,
    parts: [{ type: "text", text: req.text }, ...(req.attachments ?? []).map((a) => ({ type: "data-attachment", data: a }))],
    context: req.context,
    domain: ctx.contextDomain,
    surface: req.surface,
    source: mode === "approval_ask" ? "approval_ask" : req.surface === "voice" ? "voice" : "typed",
    clientMsgId: req.client_msg_id,
  });

  let writerRef: { write(chunk: GooseDataChunk): void } | null = null;
  const scope: ToolScope = {
    mode,
    threadId,
    contextDomain: ctx.contextDomain,
    orgTools: org.tools,
    sourceMessageId: userMessageId,
    proposalKeyPrefix: userMessageId,
    emit: (c) => writerRef?.write(c),
    touched: [],
    citations: [],
    deniedUnknown: { count: 0 },
    threadStatus: { value: null },
    principal: { kind: "user", id: actor.userId },
    policyChannel: "text",
  };
  if (req.context.kind === "route" && req.context.desk_id) {
    scope.scopeCapabilityKeys = await deskCapabilityKeys(actor, req.context.desk_id);
  }

  let settle: (summarize: boolean) => void = () => {};
  const finished = Promise.race([
    new Promise<boolean>((resolve) => {
      settle = resolve;
    }),
    new Promise<boolean>((resolve) => {
      setTimeout(() => resolve(false), SUMMARY_WAIT_MS).unref?.();
    }),
  ]);

  let fallbackUsed = false;
  let modelId: string | null = null;
  let usage = { inputTokens: 0, outputTokens: 0 };

  const stream = createUIMessageStream<GooseUIMessage>({
    execute: async ({ writer }) => {
      writerRef = writer;
      let captured: unknown = null;
      let wroteText = false;
      writer.write({ type: "start" });
      try {
        const gm = await deps.resolveModel();
        modelId = gm.modelId;
        const tools = gooseTools(rpc, w, scope);
        const result = streamText({
          model: gm.model,
          system: ctx.system,
          messages: [...ctx.messages, { role: "user", content: req.text }],
          tools,
          prepareStep: buildGoosePrepareStep(
            {
              principal: scope.principal!,
              policyChannel: scope.policyChannel!,
              mode: scope.mode,
              orgTools: scope.orgTools,
              scopeCapabilityKeys: scope.scopeCapabilityKeys,
            },
            Object.keys(tools),
          ),
          stopWhen: stepCountIs(MAIN_MAX_STEPS),
          maxOutputTokens: gm.maxTokens,
          maxRetries: 1, // one in-request retry, then the fallback below
          abortSignal: signal,
          onError: ({ error }) => {
            captured = error;
          },
        });
        const ui = result.toUIMessageStream<GooseUIMessage>({
          sendStart: false,
          sendFinish: false,
          onError: (e) => {
            captured = e;
            return "model error";
          },
        });
        for await (const chunk of ui) {
          if (chunk.type === "error") continue; // replaced by the fallback, never shown raw
          if (chunk.type === "text-delta") wroteText = true;
          writer.write(chunk);
        }
        try {
          const u = await result.totalUsage;
          usage = { inputTokens: u.inputTokens ?? 0, outputTokens: u.outputTokens ?? 0 };
        } catch {
          // no usage on an aborted or failed call
        }
      } catch (e) {
        captured = e;
      }

      if (captured && !signal?.aborted) {
        // Spec item 23: on a model error, fall back to search results and say why.
        fallbackUsed = true;
        const fb = await runFallback(rpc, { question: req.text, contextDomain: ctx.contextDomain, reason: errorReason(captured) });
        scope.touched.push(...fb.touched);
        scope.deniedUnknown.count += fb.deniedUnknown;
        writer.write({ type: "data-fallback", data: fb.data });
        writer.write({ type: "text-start", id: "fallback" });
        writer.write({ type: "text-delta", id: "fallback", delta: (wroteText ? "\n\n" : "") + fb.text });
        writer.write({ type: "text-end", id: "fallback" });
      }
      writer.write({ type: "finish" });
    },
    onError: (e) => errorReason(e),
    onFinish: async ({ responseMessage, isAborted }) => {
      const interrupted = isAborted || signal?.aborted === true;
      const parts = responseMessage.parts as unknown[];
      try {
        await w.postMessage({
          threadId,
          role: "assistant",
          kind: fallbackUsed ? "fallback" : "text",
          content: textFromParts(parts),
          parts,
          context: req.context,
          domain: ctx.contextDomain,
          surface: req.surface,
          source: "agent",
          clientMsgId: replyId,
          touched: scope.touched,
          model: modelId,
          tokensIn: usage.inputTokens,
          tokensOut: usage.outputTokens,
          interrupted,
        });
        await w.recordUsage({
          tokensIn: usage.inputTokens,
          tokensOut: usage.outputTokens,
          nullDomainDenials: scope.deniedUnknown.count,
        });
      } catch (e) {
        console.error("[goose] persist failed", errorReason(e));
      }
      settle(!fallbackUsed && !interrupted);
    },
  });

  // Registered now, while still inside the request, and run once the answer is stored: refresh the
  // rolling summary for this (thread, domain). The SQL upsert holds the advisory lock.
  deps.defer(async () => {
    if (!(await finished)) return;
    const gm = await deps.resolveModel();
    await maybeSummarize({ rpc, state, w, model: gm.model }, { threadId, contextDomain: ctx.contextDomain });
  });

  return streamResponse(stream);
}
