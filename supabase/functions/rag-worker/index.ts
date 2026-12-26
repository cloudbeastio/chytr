import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2.49.1";
import { requireCronOrService } from "../_shared/cronAuth.ts";
import { buildRagAllowlist, checkRagSource } from "./sourceAllowlist.ts";
const _model = new Supabase.ai.Session("gte-small");

function splitText(text: string, chunkSize = 1500, chunkOverlap = 200): string[] {
  if (!text.trim()) return [" "];
  const step = Math.max(1, chunkSize - chunkOverlap);
  const chunks: string[] = [];
  for (let i = 0; i < text.length; i += step) {
    chunks.push(text.slice(i, i + chunkSize));
    if (i + chunkSize >= text.length) break;
  }
  return chunks;
}

const RAG_WORKER_BATCH = Math.min(
  Number(Deno.env.get("RAG_WORKER_BATCH") ?? "10"),
  50,
);
const RAG_MAX_RETRIES = 5;
const RAG_EMBED_TIMEOUT_MS = 20_000;
const RAG_MAX_TEXT_CHARS = 500_000;
const RAG_CHUNKS_PER_JOB = 2;

type QueueJob = {
  jobId?: number;
  msg_id?: number;
  read_ct?: number;
  enqueued_at?: string;
  schema?: string;
  table?: string;
  id?: string;
  op?: string;
  content_fn?: string;
  owner_user_id?: string | null;
  team_id?: string | null;
  source_created_at?: string | null;
  source_updated_at?: string | null;
  chunk_start?: number | null;
  chunk_end?: number | null;
};

function svc(): SupabaseClient {
  const url = Deno.env.get("SUPABASE_URL");
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !key) throw new Error("missing env");
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { "X-Client-Info": "rag-worker" } },
    db: { schema: "public" },
  });
}

function parseTs(s: string | null | undefined): string | null {
  if (s == null || s === "") return null;
  return s;
}

function failLog(evt: string, err: unknown, rest: Record<string, unknown>) {
  const e = err instanceof Error ? err.message : String(err);
  console.error(JSON.stringify({ evt, error: e, ...rest }));
}

async function embedGte(text: string): Promise<number[] | null> {
  const controller = new AbortController();
  const to = setTimeout(() => controller.abort(), RAG_EMBED_TIMEOUT_MS);
  try {
    const out = await _model.run(text, { mean_pool: true, normalize: true });
    if (Array.isArray(out)) return out as number[];
    if (out && typeof out === "object" && Array.isArray((out as { data?: number[] }).data)) {
      return (out as { data: number[] }).data;
    }
    return null;
  } catch (e) {
    if (!controller.signal.aborted) throw e;
    return null;
  } finally {
    clearTimeout(to);
  }
}

async function loadAllowlist(sb: SupabaseClient): Promise<Map<string, string>> {
  const { data, error } = await sb
    .from("rag_source_registry")
    .select("source_schema, source_table, content_fn");
  if (error) throw error;
  return buildRagAllowlist(data);
}

async function processOne(
  sb: SupabaseClient,
  job: QueueJob,
  allow: ReadonlyMap<string, string>,
): Promise<void> {
  const msgId = job.msg_id ?? job.jobId;
  if (msgId == null) return;

  const op = String(job.op ?? "upsert").toLowerCase();
  const schema = String(job.schema ?? "public");
  const table = String(job.table ?? "");
  const id = String(job.id ?? "");
  const contentFn = String(job.content_fn ?? "");
  const readCt = Number(job.read_ct ?? 0);
  const key = { msg_id: msgId, read_ct: readCt, table, id, op };

  if (!table || !id) return;

  try {
    // Only sources (and their content_fn) registered in rag_source_registry.
    const src = checkRagSource(allow, { schema, table, op, contentFn });
    if (!src.ok) throw new Error(src.reason);

    if (op === "delete") {
      const { error: de } = await sb.rpc("rag_chunks_delete_source", { p_source_schema: schema, p_source_table: table, p_source_id: id });
      if (de) throw de;
      const { error: dme } = await sb.rpc("rag_jobs_delete", { p_msg_id: Number(msgId) });
      if (dme) throw dme;
      return;
    }

    // deno-lint-ignore no-explicit-any
    const { data: fullText, error: te } = await sb.rpc(contentFn as any, { p_id: id });
    if (te) throw te;

    const rawText = typeof fullText === "string" ? fullText : (fullText != null ? String(fullText) : "");
    const text = rawText.length > RAG_MAX_TEXT_CHARS ? rawText.slice(0, RAG_MAX_TEXT_CHARS) : rawText;
    if (rawText.length > RAG_MAX_TEXT_CHARS) {
      console.warn(JSON.stringify({ evt: "rag_text_truncated", id, original_chars: rawText.length, capped_chars: RAG_MAX_TEXT_CHARS }));
    }

    const allChunks = splitText(text);
    const totalChunks = allChunks.length;

    const hasRange = job.chunk_end != null;
    const chunkStart = Math.max(0, Number(job.chunk_start ?? 0));
    const isRoot = chunkStart === 0 && !hasRange;
    const windowEnd = hasRange
      ? Math.min(totalChunks, Number(job.chunk_end))
      : Math.min(totalChunks, chunkStart + RAG_CHUNKS_PER_JOB);
    const windowChunks = allChunks.slice(chunkStart, windowEnd);
    const producedChunkIds: string[] = [];

    // Only root job wipes existing chunks; continuation jobs must not clobber siblings.
    if (isRoot) {
      const { error: dse } = await sb.rpc("rag_chunks_delete_source", { p_source_schema: schema, p_source_table: table, p_source_id: id });
      if (dse) throw dse;
    }

    for (let i = 0; i < windowChunks.length; i++) {
      const absoluteIdx = chunkStart + i;
      const body = windowChunks[i].trim() ? windowChunks[i] : " ";
      const vec = await embedGte(body);
      const { data: chunkId, error: ue } = await sb.rpc("rag_chunks_upsert", {
        p_source_schema: schema,
        p_source_table: table,
        p_source_id: id,
        p_chunk_index: absoluteIdx,
        p_content: body,
        p_embedding: vec,
        p_metadata: { table, id },
        p_owner_user_id: job.owner_user_id,
        p_team_id: job.team_id,
        p_source_created_at: parseTs(job.source_created_at),
        p_source_updated_at: parseTs(job.source_updated_at),
      });
      if (ue) throw ue;
      if (typeof chunkId === "string" && chunkId) producedChunkIds.push(chunkId);
    }

    if (isRoot && totalChunks > RAG_CHUNKS_PER_JOB && readCt <= 1) {
      let enqueued = 0;
      for (let start = RAG_CHUNKS_PER_JOB; start < totalChunks; start += RAG_CHUNKS_PER_JOB) {
        const end = Math.min(totalChunks, start + RAG_CHUNKS_PER_JOB);
        const payload = {
          schema,
          table,
          id,
          op: "upsert",
          content_fn: contentFn,
          owner_user_id: job.owner_user_id ?? null,
          team_id: job.team_id ?? null,
          source_created_at: job.source_created_at ?? null,
          source_updated_at: job.source_updated_at ?? null,
          chunk_start: start,
          chunk_end: end,
        };
        const { error: ee } = await sb.rpc("rag_jobs_enqueue", { p_payload: payload });
        if (ee) throw ee;
        enqueued++;
      }
      console.log(JSON.stringify({ evt: "rag_chunks_fanned_out", id, total_chunks: totalChunks, continuation_jobs: enqueued }));
    }

    const { error: dle } = await sb.rpc("rag_jobs_delete", { p_msg_id: Number(msgId) });
    if (dle) throw dle;

    if (op !== "delete" && producedChunkIds.length > 0) {
      const base = Deno.env.get("SUPABASE_URL");
      const sr = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
      if (base && sr) {
        fetch(`${base}/functions/v1/entity-extractor`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${sr}`,
          },
          body: JSON.stringify({ chunk_ids: producedChunkIds }),
        }).catch((e) => failLog("entity_extract_invoke_fail", e, { ...key, chunk_ids: producedChunkIds.length }));
      }
    }
  } catch (err) {
    failLog("rag_upsert_fail", err, { ...key });
    if (readCt >= RAG_MAX_RETRIES) {
      try {
        const { error: dqe } = await sb.rpc("rag_jobs_dead_insert", {
          p_payload: JSON.parse(JSON.stringify(job)) as Record<string, unknown>,
          p_error: err instanceof Error ? err.message : String(err),
          p_read_ct: readCt,
          p_enqueued_at: job.enqueued_at ?? null,
        });
        if (dqe) failLog("rag_dlq_insert_fail", dqe, { ...key });
        const { error: dde } = await sb.rpc("rag_jobs_delete", { p_msg_id: Number(msgId) });
        if (dde) failLog("rag_delete_after_dlq_fail", dde, { ...key });
      } catch (e) {
        failLog("rag_dlq_fail", e, { ...key });
      }
    }
  }
}

async function processAll(jobs: QueueJob[]): Promise<void> {
  const sb = svc();
  let allow: Map<string, string>;
  try {
    allow = await loadAllowlist(sb);
  } catch (e) {
    // Fail closed: leave every message in the queue (it re-reads after its vt).
    failLog("rag_registry_load_fail", e, { jobs: jobs.length });
    return;
  }
  const batch = jobs.slice(0, RAG_WORKER_BATCH);
  for (const j of batch) {
    await processOne(sb, j, allow);
  }
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204 });
  }
  const cronAuth = await requireCronOrService(req);
  if (!cronAuth.ok) return cronAuth.res;
  try {
    const raw: unknown = await req.json();
    const jobs: QueueJob[] = Array.isArray(raw)
      ? (raw as QueueJob[])
      : (raw as { messages?: QueueJob[] }).messages
        ? ((raw as { messages: QueueJob[] }).messages)
        : [];

    if (jobs.length === 0) {
      return new Response(JSON.stringify({ ok: true, accepted: 0 }), {
        headers: { "Content-Type": "application/json" },
      });
    }

    // Return 200 immediately; all heavy work runs after response is sent.
    EdgeRuntime.waitUntil(processAll(jobs));

    return new Response(JSON.stringify({ ok: true, accepted: jobs.length }), {
      headers: { "Content-Type": "application/json" },
    });
  } catch (e) {
    failLog("rag_worker_fatal", e, {});
    return new Response(
      JSON.stringify({ error: "worker_error" }),
      { status: 500, headers: { "Content-Type": "application/json" } },
    );
  }
});
