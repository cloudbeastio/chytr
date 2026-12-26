"use client";

// Goose chat anywhere (T#######): every browser fetch to the Goose routes
// (design §5.3) and the chat transport (§7.4). Components never call fetch
// for Goose themselves.

import { DefaultChatTransport, type UIMessage } from "ai";
import { apiGet, apiSend } from "@/lib/api/client";
import type {
  GooseApprovalCard,
  GooseChatRequest,
  GooseContextRef,
  GooseDataParts,
  GooseDomain,
  GooseMessageRow,
  GooseRecordFlag,
  GooseShowKey,
  GooseShowPayload,
  GooseStatusReason,
  GooseStatusSummary,
  GooseSurface,
  GooseThreadStatus,
  GooseVoiceTurn,
} from "@/lib/goose/contracts";

const BASE = "/cockpit/api/goose";
export const GOOSE_CHAT_API = `${BASE}/chat`;
/** Path of a Goose API route, e.g. gooseApiPath("settings/org"). Components build Goose URLs only through this (M6). */
export function gooseApiPath(sub: string): string {
  return `${BASE}/${sub.replace(/^\/+/, "")}`;
}
export const GOOSE_MAX_TEXT = 4000;

export type GooseMessageMeta = {
  /** True for a message loaded from the server (it has a real row id). */
  persisted?: boolean;
  kind?: GooseMessageRow["kind"];
  created_at?: string;
  context?: GooseContextRef | null;
  surface?: GooseMessageRow["surface"];
  interrupted?: boolean;
  thread_id?: string;
  domain?: GooseDomain | null;
};
export type GooseUIMessage = UIMessage<GooseMessageMeta, GooseDataParts>;
export type GoosePart = GooseUIMessage["parts"][number];
export type GooseSendBody = Omit<GooseChatRequest, "text">;
export type GooseAttachment = { file_id: string; mime: string; name: string };
export type GooseThreadDetail = {
  thread: {
    id: string;
    title: string;
    status: GooseThreadStatus;
    status_reason?: GooseStatusReason | null;
  };
  messages: GooseMessageRow[];
  links: { link_type: string; link_id: string; label?: string }[];
  run: { id: string; status: string } | null;
};
export type GooseSettings = {
  user: { live_voice_enabled: boolean; page_bar_default: "composer" | "docked" } | null;
  org: {
    voice: string | null;
    tools: Record<string, boolean>;
    quick_prompts: Record<string, string[]>;
  } | null;
};
export type GooseShowResult = {
  key: GooseShowKey;
  columns: (string | { key: string; label?: string })[];
  rows: Record<string, unknown>[];
};
export type GooseRecordHit = {
  table: string;
  id: string;
  label: string;
  secondary: string | null;
};

// ---- context helpers ----

function singular(table: string): string {
  if (table.endsWith("ies")) return `${table.slice(0, -3)}y`;
  return table.endsWith("s") ? table.slice(0, -1) : table;
}

/** Stable key for UI state: "accounts:<id>" or "route:<route>". */
export function contextKey(ctx: GooseContextRef): string {
  return ctx.kind === "record" ? `${ctx.table}:${ctx.id}` : `route:${ctx.route}`;
}

export function contextLabel(ctx: GooseContextRef): string {
  if (ctx.label && ctx.label.trim()) return ctx.label.trim();
  if (ctx.kind === "record") return `${singular(ctx.table)} ${ctx.id.slice(0, 8)}`;
  return ctx.route;
}

/** The `table:id` query form the routes take. Null for a page. */
export function contextParam(ctx: GooseContextRef): string | null {
  return ctx.kind === "record" ? `${ctx.table}:${ctx.id}` : null;
}

export function sameContext(a: GooseContextRef, b: GooseContextRef): boolean {
  return contextKey(a) === contextKey(b);
}

export function newClientMsgId(): string {
  const c: Crypto | undefined = typeof crypto !== "undefined" ? crypto : undefined;
  if (c && typeof c.randomUUID === "function") return c.randomUUID();
  const b = new Uint8Array(16);
  if (c && typeof c.getRandomValues === "function") c.getRandomValues(b);
  else for (let i = 0; i < 16; i += 1) b[i] = Math.floor(Math.random() * 256);
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

// ---- messages ----

export function messageText(m: GooseUIMessage): string {
  let out = "";
  for (const p of m.parts) if (p.type === "text") out += p.text;
  return out;
}

export function lastUserText(messages: GooseUIMessage[]): string {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i].role === "user") return messageText(messages[i]);
  }
  return "";
}

/** A stored row as a UI message. Only text and data-* parts are kept; tool
 * parts are server detail the client does not render. */
export function rowToUIMessage(row: GooseMessageRow): GooseUIMessage {
  const parts: GoosePart[] = [];
  let hasText = false;
  if (Array.isArray(row.parts)) {
    for (const raw of row.parts) {
      if (typeof raw !== "object" || raw === null) continue;
      const p = raw as { type?: unknown; text?: unknown; data?: unknown };
      if (p.type === "text" && typeof p.text === "string") {
        if (p.text) hasText = true;
        parts.push({ type: "text", text: p.text });
      } else if (typeof p.type === "string" && p.type.startsWith("data-") && "data" in p) {
        parts.push(raw as GoosePart);
      }
    }
  }
  if (!hasText && row.content) parts.unshift({ type: "text", text: row.content });
  return {
    id: row.id,
    role: row.role,
    metadata: {
      persisted: true,
      kind: row.kind,
      created_at: row.created_at,
      context: row.context,
      surface: row.surface,
      interrupted: row.interrupted,
      thread_id: row.thread_id,
      domain: row.domain,
    },
    parts,
  };
}

/** Same-origin, cookie-authenticated. The server owns history, so only the
 * new user text and the per-send body travel (design §7.4). */
export function createGooseTransport(): DefaultChatTransport<GooseUIMessage> {
  return new DefaultChatTransport<GooseUIMessage>({
    api: GOOSE_CHAT_API,
    credentials: "same-origin",
    prepareSendMessagesRequest: ({ messages, body }) => ({
      body: { ...(body ?? {}), text: lastUserText(messages) },
    }),
  });
}

// ---- routes (design §5.3) ----

function qs(params: Record<string, string | number | null | undefined>): string {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === null || v === undefined || v === "") continue;
    sp.set(k, String(v));
  }
  const s = sp.toString();
  return s ? `?${s}` : "";
}

const seg = (id: string) => encodeURIComponent(id);

export async function fetchStream(a: {
  scope: "record" | "all";
  context?: GooseContextRef;
  q?: string;
  before?: string;
}): Promise<{
  messages: GooseMessageRow[];
  approvals: { top: GooseApprovalCard[]; more_count: number };
  next_before: string | null;
}> {
  const r = await apiGet<{
    messages?: GooseMessageRow[];
    approvals?: { top?: GooseApprovalCard[]; more_count?: number };
    next_before?: string | null;
  }>(
    `${BASE}/stream${qs({
      scope: a.scope,
      context: a.context ? contextParam(a.context) : null,
      q: a.q,
      before: a.before,
    })}`,
  );
  return {
    messages: r.messages ?? [],
    approvals: { top: r.approvals?.top ?? [], more_count: r.approvals?.more_count ?? 0 },
    next_before: r.next_before ?? null,
  };
}

export async function fetchApprovals(
  context: GooseContextRef | undefined,
  offset: number,
): Promise<GooseApprovalCard[]> {
  const r = await apiGet<{ approvals?: GooseApprovalCard[] }>(
    `${BASE}/approvals${qs({ context: context ? contextParam(context) : null, offset })}`,
  );
  return r.approvals ?? [];
}

export async function fetchStatus(
  records?: string[],
): Promise<{ summary: GooseStatusSummary; flags: GooseRecordFlag[] }> {
  const r = await apiGet<{ summary: GooseStatusSummary; flags?: GooseRecordFlag[] }>(
    `${BASE}/status${qs({ records: records && records.length ? records.join(",") : null })}`,
  );
  return { summary: r.summary, flags: r.flags ?? [] };
}

export async function spinOffThread(a: {
  source_message_id: string;
  title?: string;
  purpose?: string;
}): Promise<{ thread_id: string }> {
  const r = await apiSend<{ thread_id: string }>(`${BASE}/threads`, "POST", a);
  return { thread_id: r.thread_id };
}

export async function fetchThread(id: string): Promise<GooseThreadDetail> {
  const r = await apiGet<Partial<GooseThreadDetail> & { thread: GooseThreadDetail["thread"] }>(
    `${BASE}/threads/${seg(id)}`,
  );
  return {
    thread: r.thread,
    messages: r.messages ?? [],
    links: r.links ?? [],
    run: r.run ?? null,
  };
}

export async function replyToThread(
  id: string,
  a: { client_msg_id: string; content: string; context: GooseContextRef; source: GooseSurface },
): Promise<{ message_id: string; run_id: string | null; merged: boolean }> {
  const r = await apiSend<{ message_id: string; run_id?: string | null; merged?: boolean }>(
    `${BASE}/threads/${seg(id)}/messages`,
    "POST",
    a,
  );
  return { message_id: r.message_id, run_id: r.run_id ?? null, merged: Boolean(r.merged) };
}

export async function cancelThread(id: string): Promise<void> {
  await apiSend<unknown>(`${BASE}/threads/${seg(id)}/cancel`, "POST", {});
}

type ProposalPatch = { title?: string; description?: string; project_id?: string | null };

export async function patchProposal(id: string, patch: ProposalPatch): Promise<void> {
  await apiSend<unknown>(`${BASE}/proposals/${seg(id)}`, "PATCH", patch);
}

export async function createProposal(
  id: string,
  patch?: ProposalPatch,
): Promise<{ task: { id: string; short_id: string }; links_dropped: number }> {
  const r = await apiSend<{ task: { id: string; short_id: string }; links_dropped?: number }>(
    `${BASE}/proposals/${seg(id)}/create`,
    "POST",
    patch ?? {},
  );
  return { task: r.task, links_dropped: r.links_dropped ?? 0 };
}

export async function dismissProposal(id: string): Promise<void> {
  await apiSend<unknown>(`${BASE}/proposals/${seg(id)}/dismiss`, "POST", {});
}

export async function runShow(payload: GooseShowPayload): Promise<GooseShowResult> {
  const r = await apiSend<Partial<GooseShowResult>>(`${BASE}/show`, "POST", payload);
  return { key: r.key ?? payload.key, columns: r.columns ?? [], rows: r.rows ?? [] };
}

export async function decideMemory(id: string, keep: boolean, domain?: string): Promise<void> {
  await apiSend<unknown>(`${BASE}/memory/${seg(id)}/decide`, "POST", { keep, domain });
}

export async function fetchSettings(): Promise<GooseSettings> {
  const r = await apiGet<Partial<GooseSettings>>(`${BASE}/settings`);
  return { user: r.user ?? null, org: r.org ?? null };
}

export async function voiceBrief(a: {
  context: GooseContextRef;
  approval_id?: string;
}): Promise<{ grounding: string; instructions: string; voice?: string | null }> {
  const r = await apiSend<{ grounding?: string; instructions?: string; voice?: string | null }>(
    `${BASE}/voice/brief`,
    "POST",
    a,
  );
  // No instructions means no read-only brief: refuse rather than fall back to
  // the deck call's own instructions, which allow a verdict.
  if (!r.instructions) throw new Error("Goose voice brief returned no instructions");
  return { grounding: r.grounding ?? "", instructions: r.instructions, voice: r.voice ?? null };
}

export async function voiceTool(body: {
  name: string;
  args: Record<string, unknown>;
  context: GooseContextRef;
  surface: GooseSurface;
  approval_id?: string;
  source_message_id?: string;
  tool_call_id: string;
  thread_id?: string;
}): Promise<{ ok: boolean; message: string; result?: Record<string, unknown>; effects?: unknown[] }> {
  const r = await apiSend<{
    ok?: boolean;
    message?: string;
    result?: Record<string, unknown>;
    effects?: unknown[];
  }>(`${BASE}/voice/tool`, "POST", body);
  return {
    ok: r.ok === true,
    message: typeof r.message === "string" ? r.message : "tool failed",
    result: r.result,
    effects: r.effects,
  };
}

export async function voiceTurn(
  turn: GooseVoiceTurn,
): Promise<{ message_id: string; remaining_voice_seconds: number }> {
  const r = await apiSend<{ message_id: string; remaining_voice_seconds?: number }>(
    `${BASE}/voice/turn`,
    "POST",
    turn,
  );
  return {
    message_id: r.message_id,
    remaining_voice_seconds:
      typeof r.remaining_voice_seconds === "number" ? r.remaining_voice_seconds : Infinity,
  };
}

// ---- existing routes Goose reuses ----

/** Upload under the signed-in user through the existing files route. On a
 * page there is no record, so the file is tagged to the pending message. */
export async function uploadAttachment(
  file: File,
  context: GooseContextRef,
  clientMsgId: string,
): Promise<GooseAttachment> {
  const form = new FormData();
  form.set("file", file);
  if (context.kind === "record") {
    form.set("entity_type", singular(context.table));
    form.set("entity_id", context.id);
    // The server takes the file's LD/CB side from this record, not from the form.
    form.set("goose_client_msg_id", clientMsgId);
  } else {
    form.set("entity_type", "goose_message");
    form.set("entity_id", clientMsgId);
  }
  const res = await fetch("/cockpit/api/files", {
    method: "POST",
    credentials: "same-origin",
    body: form,
  });
  const body = (await res.json().catch(() => null)) as {
    ok?: boolean;
    error?: string;
    file?: { file_id?: string; file_name?: string; mime_type?: string | null };
  } | null;
  if (!res.ok || !body?.ok || !body.file?.file_id) {
    throw new Error(body?.error || `upload failed (HTTP ${res.status})`);
  }
  return {
    file_id: body.file.file_id,
    mime: body.file.mime_type || file.type || "application/octet-stream",
    name: body.file.file_name || file.name,
  };
}

export async function transcribeAudio(blob: Blob): Promise<string> {
  const res = await fetch("/cockpit/api/voice/transcribe", {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": blob.type || "audio/webm" },
    body: blob,
  });
  const body = (await res.json().catch(() => null)) as {
    ok?: boolean;
    text?: string;
    error?: string;
  } | null;
  if (!res.ok || !body?.ok) {
    throw new Error(body?.error || `transcription failed (HTTP ${res.status})`);
  }
  return (body.text || "").trim();
}

const SEARCH_KIND_TABLE: Record<string, string> = {
  task: "tasks",
  account: "accounts",
  contact: "contacts",
  deal: "deals",
};

/** Record picker for "Record as context": the top-bar search's data source. */
export async function searchRecords(q: string): Promise<GooseRecordHit[]> {
  const r = await apiGet<{
    groups?: { kind: string; items: { id: string; label: string; secondary: string | null }[] }[];
  }>(`/cockpit/api/global-search${qs({ q })}`);
  const out: GooseRecordHit[] = [];
  for (const g of r.groups ?? []) {
    const table = SEARCH_KIND_TABLE[g.kind];
    if (!table) continue;
    for (const it of g.items) {
      out.push({ table, id: it.id, label: it.label, secondary: it.secondary ?? null });
    }
  }
  return out;
}
