// Server-side Goose tool execution for voice (T#######). Same RPC/domain-wall
// path as text chat; collects UI data parts for the client to render.
import { loadActor, actorRpc, gooseWriter, type GooseActor, type GooseLink, type GooseTouched } from "@/lib/goose/engine/actor";
import { loadGooseRecordContext } from "@/lib/goose/recordContext";
import { modeFor } from "@/lib/goose/engine/turn";
import type { GooseContextRef, GooseSurface } from "@/lib/goose/contracts";
import { readGooseSettings } from "@/lib/goose/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { gooseToolDefinition, GOOSE_TOOL_DEFINITIONS } from "@/lib/goose/toolsRegistry";
import { assertToolAllowed } from "@/lib/goose/policy.ts";
import {
  collectSources,
  packResult,
  PENDING_APPROVALS_WALLED_READ,
  type GooseDataChunk,
  type ThreadStatusCall,
  type ToolScope,
  wallContextRead,
} from "@/lib/goose/engine/tools";
import type { GooseReadRpc } from "@/lib/goose/engine/actor";
import { validateShowPayload } from "@/lib/goose/showSpec";
import type { GooseCitation } from "@/lib/goose/contracts";

function errorText(e: unknown): string {
  return (e instanceof Error ? e.message : String(e)).slice(0, 300);
}

export {
  VOICE_READ_TOOL_MESSAGE_MAX_CHARS,
  voiceReadToolPayloadMessage,
} from "@/lib/goose/voiceReadToolMessage";
import { voiceReadToolPayloadMessage } from "@/lib/goose/voiceReadToolMessage";

const VOICE_READ_RPC_TOOLS = new Set([
  "search_records",
  "get_record",
  "search_notes",
  "record_timeline",
  "pending_approvals",
  "task_context",
  "approval_context",
  "search_my_history",
]);

export type VoiceToolEffect = GooseDataChunk;

export type VoiceToolExecuteInput = {
  sb: SupabaseClient;
  userId: string;
  name: string;
  args: unknown;
  context: GooseContextRef;
  surface: GooseSurface;
  approvalId?: string | null;
  threadId?: string | null;
  sourceMessageId?: string | null;
  toolCallId?: string | null;
};

export type VoiceToolExecuteResult =
  | { ok: true; message: string; result: Record<string, unknown>; effects: VoiceToolEffect[] }
  | { ok: false; message: string; wallDenied?: boolean };

export async function executeGooseVoiceTool(input: VoiceToolExecuteInput): Promise<VoiceToolExecuteResult> {
  const def = gooseToolDefinition(input.name);
  if (!def || def.channel === "deck_client") {
    return { ok: false, message: `tool not available on this call: ${input.name}` };
  }

  const parsed = def.inputSchema.safeParse(input.args ?? {});
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return { ok: false, message: issue ? issue.message : "invalid tool arguments" };
  }

  let actor: GooseActor;
  try {
    actor = await loadActor(input.userId);
  } catch (e) {
    return { ok: false, message: errorText(e) };
  }

  const settings = await readGooseSettings(input.sb, input.userId);
  const rawTools = settings.org?.tools;
  const orgTools = {
    create_task:
      !!rawTools && typeof rawTools === "object" && "create_task" in rawTools && rawTools.create_task === true,
    show: !rawTools || typeof rawTools !== "object" || !("show" in rawTools) || rawTools.show !== false,
  };
  const mode = modeFor({ surface: input.surface, approval_id: input.approvalId ?? undefined });
  const avail = GOOSE_TOOL_DEFINITIONS.find((d) => d.name === input.name);
  if (!avail || !avail.available({ mode, orgTools, includeDeckTools: false })) {
    return { ok: false, message: `tool not enabled for this turn: ${input.name}` };
  }

  const rpc = actorRpc(actor);
  const { contextDomain } = await loadGooseRecordContext(rpc, input.context, {
    approvalId: input.approvalId ?? null,
  });

  const w = gooseWriter(actor);
  const effects: VoiceToolEffect[] = [];
  const citations: GooseCitation[] = [];
  const touched: GooseTouched[] = [];
  const deniedUnknown = { count: 0 };
  const threadStatus: { value: ThreadStatusCall | null } = { value: null };

  const scope: ToolScope = {
    mode,
    threadId: input.threadId ?? "",
    contextDomain,
    orgTools,
    sourceMessageId: input.sourceMessageId ?? "voice",
    proposalKeyPrefix: input.toolCallId ? `voice:${input.toolCallId}` : "voice:call",
    emit(chunk) {
      effects.push(chunk);
    },
    touched,
    citations,
    deniedUnknown,
    threadStatus,
    principal: { kind: "user", id: input.userId },
    policyChannel: "voice",
  };

  async function read(
    rpcName: GooseReadRpc,
    args: Record<string, unknown>,
    fallbackTable?: string,
    keep?: number,
  ): Promise<Record<string, unknown>> {
    try {
      const raw = await rpc<unknown>(rpcName, args);
      const denied = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as { denied_unknown?: number }).denied_unknown : null;
      if (typeof denied === "number" && Number.isFinite(denied) && denied > 0) deniedUnknown.count += denied;
      const walled = wallContextRead(rpcName, raw, contextDomain, keep);
      deniedUnknown.count += walled.denied;
      if (walled.denied > 0 && contextDomain !== null) {
        return { error: "domain wall denied this result", denied_unknown: walled.denied };
      }
      const result = walled.result;
      return packResult(result, collectSources(scope, result, fallbackTable));
    } catch (e) {
      return { error: errorText(e) };
    }
  }

  const a = parsed.data as Record<string, unknown>;

  const recordRefs: { table: string; id: string }[] = [];
  if (typeof a.table === "string" && typeof a.id === "string") recordRefs.push({ table: a.table, id: a.id });
  if (typeof a.task_id === "string") recordRefs.push({ table: "tasks", id: a.task_id });
  if (typeof a.approval_id === "string") recordRefs.push({ table: "approvals", id: a.approval_id });
  const policy = assertToolAllowed(scope.principal!, input.name, recordRefs, scope.policyChannel!);
  if (!policy.allowed) {
    return { ok: false, message: policy.reason };
  }

  try {
    let result: Record<string, unknown>;
    switch (input.name) {
      case "search_records":
        result = await read("goose_search_records", {
          p_query: a.query,
          p_types: a.types ?? null,
          p_context_domain: contextDomain,
          p_limit: 8,
        });
        break;
      case "get_record":
        result = await read(
          "goose_get_record",
          { p_table: a.table, p_id: a.id, p_context_domain: contextDomain },
          String(a.table),
        );
        break;
      case "search_notes":
        result = await read("goose_search_notes", {
          p_query: a.query,
          p_match_count: a.match_count ?? 8,
          p_source_ids: null,
          p_context_domain: contextDomain,
        });
        break;
      case "record_timeline": {
        const sinceDays = typeof a.since_days === "number" ? a.since_days : null;
        result = await read("goose_entity_timeline", {
          p_type: a.type,
          p_id: a.id,
          p_limit: a.limit ?? 20,
          p_context_domain: contextDomain,
          p_activity_types: a.activity_types ?? null,
          p_since: sinceDays ? new Date(Date.now() - sinceDays * 86_400_000).toISOString() : null,
        });
        break;
      }
      case "pending_approvals":
        result = await read(
          "goose_pending_approvals",
          {
            p_limit: contextDomain === null ? (a.limit ?? 10) : PENDING_APPROVALS_WALLED_READ,
            p_item_type_contains: a.item_type_contains ?? null,
            p_since: null,
          },
          undefined,
          typeof a.limit === "number" ? a.limit : 10,
        );
        break;
      case "task_context":
        result = await read("goose_task_context", { p_task_id: a.task_id }, "tasks");
        break;
      case "approval_context":
        result = await read("goose_approval_context", { p_approval_id: a.approval_id }, "approvals");
        break;
      case "search_my_history":
        result = await read("goose_search_history", {
          p_query: a.query,
          p_thread_id: input.threadId ?? null,
          p_domain: contextDomain,
          p_limit: 8,
        });
        break;
      case "show": {
        const v = validateShowPayload(a);
        if (!v.ok) {
          result = { error: v.error };
          break;
        }
        scope.emit({ type: "data-show", data: v.payload });
        result = { shown: true, key: v.payload.key };
        break;
      }
      case "propose_task": {
        const threadId = input.threadId ?? (await w.mainEnsure());
        const id = await w.proposalAdd({
          threadId,
          messageId: scope.sourceMessageId,
          proposalKey: `${scope.proposalKeyPrefix}:${input.toolCallId ?? "0"}`,
          title: String(a.title),
          description: String(a.description),
          projectId: typeof a.project_id === "string" ? a.project_id : null,
          domain: contextDomain,
          links: Array.isArray(a.links) ? (a.links as GooseLink[]) : [],
        });
        scope.emit({
          type: "data-proposal",
          id: `proposal-${id}`,
          data: {
            proposal_id: id,
            title: String(a.title),
            description: String(a.description),
            project_id: typeof a.project_id === "string" ? a.project_id : null,
            domain: contextDomain,
            links: Array.isArray(a.links) ? (a.links as { link_type: string; link_id: string; label?: string }[]) : [],
            source_thread_id: mode === "thread" && input.threadId ? input.threadId : null,
            status: "proposed",
          },
        });
        result = { proposed: true, proposal_id: id, note: "The user sees a card and decides whether to create the task." };
        break;
      }
      case "remember": {
        const domain = contextDomain ?? "shared";
        const id = await w.memoryPropose({
          content: String(a.content),
          domain,
          sourceMessageId: scope.sourceMessageId,
        });
        scope.emit({ type: "data-memory", id: `memory-${id}`, data: { memory_id: id, content: String(a.content), domain, status: "pending" } });
        result = { pending: true, note: "Saved as pending. The user must click Keep." };
        break;
      }
      case "spin_off_thread": {
        const id = await w.spinOff({
          sourceMessageId: scope.sourceMessageId,
          title: String(a.title),
          purpose: String(a.purpose),
        });
        scope.emit({ type: "data-thread", id: `thread-${id}`, data: { thread_id: id, title: String(a.title), status: "in_progress" } });
        result = { started: true, thread_id: id };
        break;
      }
      case "set_thread_status":
        threadStatus.value =
          typeof a.question === "string" && a.question
            ? { status: a.status as "in_progress" | "needs_input" | "completed", summary: String(a.summary), question: a.question }
            : { status: a.status as "in_progress" | "needs_input" | "completed", summary: String(a.summary) };
        result = { recorded: true };
        break;
      default:
        return { ok: false, message: `unsupported tool: ${input.name}` };
    }

    if (result.error && result.denied_unknown) {
      return { ok: false, message: String(result.error), wallDenied: true };
    }
    if (result.error) {
      return { ok: false, message: String(result.error) };
    }

    if (VOICE_READ_RPC_TOOLS.has(input.name)) {
      return {
        ok: true,
        message: voiceReadToolPayloadMessage(result),
        result,
        effects,
      };
    }

    const speakable =
      typeof result.note === "string"
        ? result.note
        : typeof result.shown === "boolean" && result.shown
          ? `Showing ${String(result.key)} in the app.`
          : typeof result.proposed === "boolean"
            ? "Task proposal is on screen for you to review."
            : typeof result.pending === "boolean"
              ? "Memory saved as pending; tap Keep if you want it."
              : typeof result.started === "boolean"
                ? "Background thread started."
                : "Done.";
    return { ok: true, message: speakable.slice(0, 500), result, effects };
  } catch (e) {
    return { ok: false, message: errorText(e) };
  }
}