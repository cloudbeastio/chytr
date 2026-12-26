// Shared Goose record / page context block (T####### §5.5; T#######).
// Voice brief and buildTurnContext both use the same goose_* read RPCs so voice and text
// start with identical record detail (domain wall + actor visibility).
import type { GooseContextRef } from "@/lib/goose/contracts";
import type { ActorRpc } from "@/lib/goose/engine/actor";
import { recordDomainFrom } from "@/lib/goose/engine/context";

const MAX_CONTEXT_JSON = 6000;

export type GooseRecordContextLoad = {
  contextFound: boolean;
  contextDomain: string | null;
  contextLabel: string | null;
  contextBlock: string;
};

function refLabel(ref: GooseContextRef): string {
  if (ref.kind === "route") return ref.label ?? ref.route;
  return ref.label ?? `${ref.table}:${ref.id}`;
}

/** Loads the context block for a record, route, or null (page-only) context. */
export async function loadGooseRecordContext(
  rpc: ActorRpc,
  context: GooseContextRef | null,
  opts: { approvalId?: string | null; threadDomain?: string | null } = {},
): Promise<GooseRecordContextLoad> {
  let contextDomain: string | null = null;
  let contextLabel: string | null = null;
  let contextFound = true;
  let contextBlock = "";

  if (context === null) {
    contextDomain = opts.threadDomain ?? null;
    return { contextFound, contextDomain, contextLabel, contextBlock };
  }

  if (context.kind === "route") {
    contextLabel = context.label ?? context.route;
    contextBlock = `The user is on the page: ${contextLabel}.`;
    return { contextFound, contextDomain, contextLabel, contextBlock };
  }

  const { table, id } = context;
  const approvalId = opts.approvalId ?? null;
  let result: unknown = null;
  try {
    if (approvalId || table === "approvals") {
      result = await rpc("goose_approval_context", { p_approval_id: approvalId ?? id });
    } else if (table === "tasks") {
      result = await rpc("goose_task_context", { p_task_id: id });
    } else {
      result = await rpc("goose_get_record", { p_table: table, p_id: id, p_context_domain: null });
    }
  } catch {
    result = null;
  }

  const info = recordDomainFrom(approvalId ? "approvals" : table, result);
  contextFound = info.found;
  contextDomain = info.domain;
  contextLabel = context.label ?? info.label ?? refLabel(context);
  const recordJson = JSON.stringify(result).slice(0, MAX_CONTEXT_JSON);
  if (!info.found) {
    contextBlock = `The user has ${table} "${contextLabel}" open, but its details are not available to you.`;
  } else if (
    table === "tasks" &&
    result &&
    typeof result === "object" &&
    !Array.isArray(result)
  ) {
    const exec = (result as Record<string, unknown>).execution;
    if (exec != null) {
      const execJson = JSON.stringify(exec).slice(0, Math.floor(MAX_CONTEXT_JSON / 2));
      contextBlock = `Current context record (${table} ${id}, "${contextLabel}"):\nExecution summary (task_execution_detail):\n${execJson}\n\nTask context:\n${recordJson}`;
    } else {
      contextBlock = `Current context record (${table} ${id}, "${contextLabel}"):\n${recordJson}`;
    }
  } else {
    contextBlock = `Current context record (${table} ${id}, "${contextLabel}"):\n${recordJson}`;
  }

  return { contextFound, contextDomain, contextLabel, contextBlock };
}