import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2.49.1";
import {
  type IngestionGmailJob,
  processGmailIngestionJob,
} from "../_shared/gmailIngestion.ts";
import {
  type IngestionCalendarJob,
  processCalendarIngestionJob,
} from "../_shared/calendarIngestion.ts";
import { requireCronOrService } from "../_shared/cronAuth.ts";

const INGESTION_WORKER_BATCH = Math.min(
  Number(Deno.env.get("INGESTION_WORKER_BATCH") ?? "8"),
  50,
);
const INGESTION_MAX_RETRIES = 5;

type IngestionQueueJob = IngestionGmailJob & {
  msg_id?: number;
  read_ct?: number;
  enqueued_at?: string;
};

type BatchPayload = { messages?: IngestionQueueJob[]; jobId?: number; msg_id?: number };

function svc(): SupabaseClient {
  const url = Deno.env.get("SUPABASE_URL");
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !key) throw new Error("missing env");
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { "X-Client-Info": "ingestion-worker" } },
  });
}

function failLog(evt: string, err: unknown, rest: Record<string, unknown>) {
  const e = err instanceof Error ? err.message : String(err);
  console.error(
    JSON.stringify({ evt, error: e, ...rest }),
  );
}

async function processOne(
  sb: SupabaseClient,
  job: IngestionQueueJob,
): Promise<"ok" | "fail" | "dlq"> {
  const msgId = job.msg_id;
  if (msgId == null) {
    return "fail";
  }
  const src = String(job.ingestion_source ?? "").toLowerCase();
  const readCt = Number(job.read_ct ?? 0);
  if (src === "google") {
    const surface = String(job.surface ?? "");
    if (surface === "gmail" && job.job_type === "process_thread") {
      if (!job.user_id || !job.connection_id || !job.resource_id) {
        throw new Error("gmail_job_incomplete");
      }
      try {
        await processGmailIngestionJob(sb, job);
      } catch (e) {
        const s = e instanceof Error ? e.message : String(e);
        if (s.startsWith("connection_revoked") || s.includes("invalid_grant")) {
          if (readCt < INGESTION_MAX_RETRIES) {
            return "fail";
          }
        }
        throw e;
      }
    } else if (surface === "calendar") {
      await processCalendarIngestionJob(sb, job as unknown as IngestionCalendarJob);
    } else {
      throw new Error(`google_surface_unhandled:${surface}`);
    }
  } else {
    throw new Error(`ingestion_source_unhandled:${src || "empty"}`);
  }
  const { error: dle } = await sb.rpc("ingestion_jobs_delete", {
    p_msg_id: Number(msgId),
  });
  if (dle) throw dle;
  return "ok";
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204 });
  }
  const cronAuth = await requireCronOrService(req);
  if (!cronAuth.ok) return cronAuth.res;
  try {
    const sb = svc();
    const raw: unknown = await req.json();
    const jobs: IngestionQueueJob[] = Array.isArray(raw)
      ? (raw as IngestionQueueJob[])
      : (raw as BatchPayload | null)?.messages
      ? (raw as BatchPayload).messages!
      : (raw as IngestionQueueJob) && typeof (raw as IngestionQueueJob).msg_id !== "undefined"
      ? [raw as IngestionQueueJob]
      : [];
    if (jobs.length === 0) {
      return new Response(
        JSON.stringify({ ok: true, processed: 0, message: "empty" }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    const batch = jobs.slice(0, INGESTION_WORKER_BATCH);
    let processed = 0;
    for (const j of batch) {
      const msgId = j.msg_id;
      const readCt = Number(j.read_ct ?? 0);
      const key = { msg_id: msgId, read_ct: readCt, src: j.ingestion_source, surface: j.surface };
      try {
        const r = await processOne(sb, j);
        if (r === "ok") {
          processed++;
        }
      } catch (err) {
        failLog("ingest_fail", err, { ...key });
        if (readCt >= INGESTION_MAX_RETRIES) {
          try {
            const { error: dqe } = await sb.rpc("ingestion_jobs_dead_insert", {
              p_payload: JSON.parse(JSON.stringify(j)) as never,
              p_error: err instanceof Error ? err.message : String(err),
              p_read_ct: readCt,
              p_enqueued_at: (j.enqueued_at != null && j.enqueued_at !== "")
                ? new Date(String(j.enqueued_at)).toISOString()
                : null,
            });
            if (dqe) {
              failLog("ingest_dlq_insert_fail", dqe, { ...key });
            }
            if (msgId != null) {
              const { error: dde } = await sb.rpc("ingestion_jobs_delete", {
                p_msg_id: Number(msgId),
              });
              if (dde) {
                failLog("ingest_delete_after_dlq_fail", dde, { ...key });
              }
            }
          } catch (e) {
            failLog("ingest_dlq_fail", e, { ...key });
          }
        }
      }
    }
    return new Response(JSON.stringify({ ok: true, processed }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  } catch (e) {
    failLog("ingestion_worker_fatal", e, {});
    return new Response(JSON.stringify({ error: "worker_error" }), {
      status: 500,
      headers: { "Content-Type": "application/json" },
    });
  }
});
