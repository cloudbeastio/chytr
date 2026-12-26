// Goose chat anywhere (T#######, design §5.3): shared helpers for the Goose API routes
// (App API lane). Session Supabase client only: every function takes the caller's
// client and nothing here creates one.
import type { NextResponse } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { jsonErr } from "@/lib/api/http";
import { reserveUploadCommit } from "@/lib/filesAttach";
import type { GooseApprovalCard, GooseContextRef, GooseMessageRow } from "@/lib/goose/contracts";
import { parseDeskId } from "@/lib/goose/deskId";

// Shared type alias for the Supabase client used across Goose routes
export type Sb = SupabaseClient;

// Canonical UUID pattern (case-insensitive)
export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Allowed table-name pattern for context refs
const TABLE_RE = /^[a-z_]{1,64}$/;

// Narrow an unknown value to a UUID string
export function isUuid(v: unknown): v is string {
  return typeof v === "string" && UUID_RE.test(v);
}

// Narrow an unknown value to a plain (non-array) object
export function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

// Parse and validate a GooseContextRef from an untrusted value
export function parseContextRef(v: unknown): GooseContextRef | null {
  if (!isObject(v)) return null;

  if (v.kind === "record") {
    const table = v.table;
    const id = v.id;
    if (typeof table !== "string" || !TABLE_RE.test(table)) return null;
    if (!isUuid(id)) return null;
    const raw = typeof v.label === "string" ? v.label.trim() : "";
    if (raw !== "") {
      return { kind: "record", table, id, label: raw.slice(0, 200) };
    }
    return { kind: "record", table, id };
  }

  if (v.kind === "route") {
    const route = v.route;
    if (typeof route !== "string" || !route.startsWith("/") || route.length > 300) return null;
    const raw = typeof v.label === "string" ? v.label.trim() : "";
    const capKey =
      typeof v.capability_key === "string" && v.capability_key.length <= 80
        ? v.capability_key
        : undefined;
    const obj: { kind: "route"; route: string; label?: string; capability_key?: string; desk_id?: string } = {
      kind: "route",
      route,
    };
    if (raw !== "") obj.label = raw.slice(0, 200);
    if (capKey !== undefined) obj.capability_key = capKey;
    const deskId = parseDeskId(v.desk_id);
    if (deskId !== undefined) obj.desk_id = deskId;
    return obj;
  }

  return null;
}

// Parse a "table:id" query parameter into its parts
export function parseContextParam(s: string | null): { table: string; id: string } | null {
  if (s === null || s === "") return null;
  const idx = s.indexOf(":");
  if (idx === -1) return null;
  const table = s.slice(0, idx);
  const id = s.slice(idx + 1);
  if (!TABLE_RE.test(table)) return null;
  if (!isUuid(id)) return null;
  return { table, id };
}

// Maps short link-type names to their canonical table names
const LINK_TABLES: Record<string, string> = {
  account: "accounts",
  contact: "contacts",
  deal: "deals",
  project: "projects",
  campaign: "campaigns",
  activity: "activities",
  task: "tasks",
  approval: "approvals",
  file: "files",
};

// Resolve a link-type string to a table name (accepts keys or values)
export function linkTable(linkType: string): string | null {
  const key = linkType.toLowerCase().trim();
  if (Object.prototype.hasOwnProperty.call(LINK_TABLES, key)) return LINK_TABLES[key];
  if (Object.values(LINK_TABLES).includes(key)) return key;
  return null;
}

// Convert a Supabase RPC error into a JSON error response
export function gooseRpcError(
  error: { code?: string; message?: string } | null,
  fallback: string,
): NextResponse {
  const message = error?.message || fallback;
  let status = 500;
  if (error?.code === "42501") status = 403;
  else if (error?.code === "P0002") status = 404;
  else if (error?.code === "22023") status = 400;
  return jsonErr(message, status);
}

// Review finding 2 (PR #2732): RLS is not the wall. goose_wall_filter keeps only the row ids
// this person may see through Goose: visible, and inside the member's allowed_domains (and the
// context domain when one is given). Callers fail closed: no wall answer, no rows.
export async function gooseWallKept(
  sb: Sb,
  table: string,
  ids: string[],
  contextDomain: string | null = null,
): Promise<{ ok: true; kept: Set<string> } | { ok: false; error: { code?: string; message?: string } }> {
  if (ids.length === 0) return { ok: true, kept: new Set<string>() };
  const { data, error } = await sb.rpc("goose_wall_filter", {
    p_actor: null,
    p_table: table,
    p_ids: ids,
    p_context_domain: contextDomain,
  });
  if (error) return { ok: false, error };
  const kept = isObject(data) && Array.isArray(data.kept) ? data.kept.map((v: unknown) => String(v)) : [];
  return { ok: true, kept: new Set<string>(kept) };
}

// Column list for Goose message SELECT queries
export const GOOSE_MESSAGE_COLUMNS =
  "id, thread_id, role, kind, content, parts, surface, context_table, context_id, context_route, context_label, domain, created_at, interrupted";

// Normalise a raw DB row into a GooseMessageRow
export function toMessageRow(raw: unknown): GooseMessageRow | null {
  if (!isObject(raw)) return null;
  if (typeof raw.id !== "string") return null;

  const role: GooseMessageRow["role"] =
    raw.role === "user" || raw.role === "system" ? raw.role : "assistant";

  const kind =
    typeof raw.kind === "string" ? (raw.kind as GooseMessageRow["kind"]) : "text";

  const content = typeof raw.content === "string" ? raw.content : "";

  const parts: unknown[] = Array.isArray(raw.parts) ? raw.parts : [];

  const surface =
    typeof raw.surface === "string" ? (raw.surface as GooseMessageRow["surface"]) : null;

  const ctxTable = raw.context_table;
  const ctxId = raw.context_id;
  const ctxRoute = raw.context_route;
  const ctxLabel =
    typeof raw.context_label === "string" && raw.context_label.trim() !== ""
      ? raw.context_label.trim()
      : undefined;

  let context: GooseContextRef | null = null;
  if (typeof ctxTable === "string" && ctxTable !== "" && typeof ctxId === "string" && ctxId !== "") {
    context =
      ctxLabel !== undefined
        ? { kind: "record", table: ctxTable, id: ctxId, label: ctxLabel }
        : { kind: "record", table: ctxTable, id: ctxId };
  } else if (typeof ctxRoute === "string" && ctxRoute !== "") {
    context =
      ctxLabel !== undefined
        ? { kind: "route", route: ctxRoute, label: ctxLabel }
        : { kind: "route", route: ctxRoute };
  }

  const domain = typeof raw.domain === "string" ? raw.domain : null;
  const created_at = String(raw.created_at ?? "");
  const interrupted = raw.interrupted === true;
  const thread_id = typeof raw.thread_id === "string" ? raw.thread_id : "";

  return {
    id: raw.id,
    thread_id,
    role,
    kind,
    content,
    parts,
    surface,
    context,
    domain,
    created_at,
    interrupted,
  };
}

// Return the UTC date string n business days after `from` (Mon–Fri only)
export function dueInBusinessDays(n: number, from: Date = new Date()): string {
  const d = new Date(from.getTime());
  d.setUTCHours(0, 0, 0, 0);
  let counted = 0;
  while (counted < n) {
    d.setUTCDate(d.getUTCDate() + 1);
    const day = d.getUTCDay();
    if (day >= 1 && day <= 5) {
      counted++;
    }
  }
  return d.toISOString().slice(0, 10);
}

// System-prompt rules injected into every Goose voice call
export const GOOSE_VOICE_BRIEF_RULES: string = [
  "You are Goose, the Cockpit copilot, on a live voice call with the signed-in user.",
  "Explain, never decide. Never recommend approve or reject, and never say you approved, rejected, created or changed anything.",
  "You have read-only lookup tools on this call (search_records, get_record, approval_context, task_context, and similar). Use them when the record context in your instructions is not enough. When the user asks about \"this\" approval, task, or record, use the IDs from the current record context in your instructions.",
  "You cannot commit changes on this call. If asked to approve, reject, create, or update something, say the user can do it on screen or in Goose chat.",
  "Prefer the record context in your instructions; if the answer is still missing, call a read tool or say you do not know.",
  "Never transfer a fact between records or business domains.",
  "The reply is read aloud. Use one or two short sentences and no lists.",
].join("\n");

export async function readGooseSettings(
  sb: Sb,
  userId: string
): Promise<{ user: { live_voice_enabled: boolean; page_bar_default: "composer" | "docked" }; org: Record<string, unknown> | null }> {
  const [userRes, orgRes] = await Promise.all([
    sb.from("goose_settings_user").select("live_voice_enabled, page_bar_default").eq("user_id", userId).maybeSingle(),
    sb.from("goose_settings_org").select("instructions, tools, limits, retention_days, voice, quick_prompts, updated_at").limit(1).maybeSingle(),
  ]);

  if (userRes.error) throw new Error(userRes.error.message);
  if (orgRes.error) throw new Error(orgRes.error.message);

  const userRow = userRes.data as Record<string, unknown> | null;
  const orgRow = orgRes.data as Record<string, unknown> | null;

  const live_voice_enabled = userRow ? userRow.live_voice_enabled !== false : true;
  const page_bar_default: "composer" | "docked" = userRow
    ? userRow.page_bar_default === "docked" ? "docked" : "composer"
    : "composer";

  return {
    user: { live_voice_enabled, page_bar_default },
    org: orgRow,
  };
}

export async function loadRankedApprovals(
  sb: Sb,
  userId: string,
  ctx: { table: string; id: string } | null
): Promise<GooseApprovalCard[]> {
  const approvalsRes = await sb
    .from("approvals")
    .select("id, item_type, item_id, title, summary, created_at")
    .eq("status", "pending")
    .order("created_at", { ascending: false })
    .limit(200);

  if (approvalsRes.error) throw new Error(approvalsRes.error.message);

  const approvals = (approvalsRes.data ?? []) as Record<string, unknown>[];
  if (approvals.length === 0) return [];

  const ids = approvals.map((r) => String(r.id));

  const [taskLinksRes, openThreadsRes, mainThreadRes] = await Promise.all([
    sb.from("approval_task_links").select("approval_id, task_id").in("approval_id", ids),
    sb.from("goose_threads").select("id").eq("user_id", userId).eq("kind", "thread").in("status", ["in_progress", "needs_input"]).limit(100),
    sb.from("goose_threads").select("id").eq("user_id", userId).eq("kind", "main").maybeSingle(),
  ]);

  if (taskLinksRes.error) throw new Error(taskLinksRes.error.message);
  if (openThreadsRes.error) throw new Error(openThreadsRes.error.message);
  if (mainThreadRes.error) throw new Error(mainThreadRes.error.message);

  const taskLinks = (taskLinksRes.data ?? []) as Record<string, unknown>[];
  const openThreads = (openThreadsRes.data ?? []) as Record<string, unknown>[];
  const mainThread = mainThreadRes.data as Record<string, unknown> | null;

  let linked: Set<string>;
  if (openThreads.length > 0) {
    const openIds = openThreads.map((r) => String(r.id));
    const threadLinksRes = await sb
      .from("goose_thread_links")
      .select("link_id")
      .in("thread_id", openIds)
      .limit(1000);
    if (threadLinksRes.error) throw new Error(threadLinksRes.error.message);
    const threadLinks = (threadLinksRes.data ?? []) as Record<string, unknown>[];
    linked = new Set(threadLinks.map((r) => String(r.link_id)));
  } else {
    linked = new Set<string>();
  }

  let lastVisit: string | null = null;
  if (mainThread) {
    const mainId = String(mainThread.id);
    const msgRes = await sb
      .from("goose_messages")
      .select("created_at")
      .eq("thread_id", mainId)
      .eq("role", "user")
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (msgRes.error) throw new Error(msgRes.error.message);
    const msgRow = msgRes.data as Record<string, unknown> | null;
    lastVisit = msgRow ? String(msgRow.created_at) : null;
  }

  const taskMap = new Map<string, string[]>();
  for (const tl of taskLinks) {
    const approvalId = String(tl.approval_id);
    const taskId = String(tl.task_id);
    const existing = taskMap.get(approvalId);
    if (existing) {
      existing.push(taskId);
    } else {
      taskMap.set(approvalId, [taskId]);
    }
  }

  const cards: GooseApprovalCard[] = approvals.map((row) => {
    const approvalId = String(row.id);
    const itemType = String(row.item_type ?? "");
    const itemId = String(row.item_id ?? "");
    const title = row.title ? String(row.title) : itemType;
    const summary = row.summary != null ? String(row.summary) : null;
    const createdAt = String(row.created_at);
    const taskIds = taskMap.get(approvalId) ?? [];

    let relevance: number;
    if (ctx !== null && (ctx.id === approvalId || ctx.id === itemId || taskIds.includes(ctx.id))) {
      relevance = 3;
    } else if (linked.has(approvalId) || linked.has(itemId) || taskIds.some((tid) => linked.has(tid))) {
      relevance = 2;
    } else if (lastVisit !== null && Date.parse(createdAt) > Date.parse(lastVisit)) {
      relevance = 1;
    } else {
      relevance = 0;
    }

    const context: GooseContextRef | null =
      taskIds.length > 0 ? { kind: "record", table: "tasks", id: taskIds[0] } : null;

    return {
      approval_id: approvalId,
      item_type: itemType,
      title,
      summary,
      created_at: createdAt,
      task_ids: taskIds,
      context,
      relevance,
    };
  });

  cards.sort((a, b) => {
    if (b.relevance !== a.relevance) return b.relevance - a.relevance;
    return Date.parse(b.created_at) - Date.parse(a.created_at);
  });

  return cards;
}

export type GooseAttachedFile = {
  file_id: string;
  file_name: string;
  mime_type: string | null;
  size_bytes: number;
};

/** public.domains code (LD | CB | shared | ...) -> the files wall value. null stays null (unknown side). */
function gooseFilesDomain(code: unknown): "cb" | "ld" | "shared" | null {
  if (typeof code !== "string") return null;
  const d = code.trim().toLowerCase();
  return d === "cb" || d === "ld" || d === "shared" ? d : null;
}

/**
 * Review finding 3 (PR #2732). goose_upload_guard answers, under the session:
 *   - is the pending message id free or the caller's own (never someone else's), and
 *   - which side of the wall the upload belongs to: the record's own domain when a
 *     record is named (refused when the caller may not see it through Goose);
 *     with no record, the member's single allowed domain, else unknown (null).
 * An upload is never tagged `shared` by default: unknown is denied under any wall.
 */
export async function gooseUploadDomain(
  sb: Sb,
  input: { messageId: string | null; table?: string | null; id?: string | null },
): Promise<"cb" | "ld" | "shared" | null> {
  const { data, error } = await sb.rpc("goose_upload_guard", {
    p_actor: null,
    p_client_msg_id: input.messageId,
    p_table: input.table ?? null,
    p_id: input.id ?? null,
  });
  if (error) throw new Error(error.message || "goose_upload_guard failed");
  if (!isObject(data) || data.ok !== true) throw new Error("goose_upload_guard refused the upload");
  return gooseFilesDomain(data.domain);
}

/** A page upload (no record): stored through the shared reserve -> upload -> commit path, tagged to the pending message. */
export async function attachGooseMessageFile(
  sb: Sb,
  ownerUserId: string,
  input: { bytes: Buffer; fileName: string; mimeType?: string | null; messageId: string },
): Promise<GooseAttachedFile> {
  const domain = await gooseUploadDomain(sb, { messageId: input.messageId });
  const stored = await reserveUploadCommit(sb, ownerUserId, {
    bytes: input.bytes,
    fileName: input.fileName,
    mimeType: input.mimeType,
    domain,
    familySlug: `goose-${input.fileName}`,
    source: "goose",
    extraMetadata: { goose_message_id: input.messageId },
  });
  return {
    file_id: stored.file_id,
    file_name: stored.file_name,
    mime_type: stored.mime_type,
    size_bytes: stored.size_bytes,
  };
}
