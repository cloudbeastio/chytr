import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2.49.1";
import { isServiceRequest } from "../_shared/serviceAuth.ts";
import { runIngestionOrchestrator } from "../_shared/ingestionOrchestrator.ts";
import { toNumberVector384 } from "../_shared/embeddingVec.ts";

const EMBED_MODEL = "gte-small";
const EMBED_BATCH_DEFAULT = 100;
const EMBED_TIMEOUT_MS = 20_000;

const DEFAULT_BATCH = 10;
const MAX_BATCH = 200;
const BETWEEN_MS = 100;

interface BackfillRequest {
  batch_size?: number;
  offset?: number;
  dry_run?: boolean;
  owner_user_id?: string;
  /** Target rows with this quality_class, or omit / null to only process `quality_class IS NULL`. */
  quality_class_filter?: string | null;
  source_filter?: string;
}

interface BackfillResult {
  total_unclassified: number;
  processed: number;
  errors: number;
  results: {
    activity_id: string;
    quality_class: string;
    domain_id: string | null;
    deal_id: string | null;
    project_id: string | null;
    extraction_ran: boolean;
    error?: string;
  }[];
}

function log(evt: string, rest: Record<string, unknown> = {}) {
  console.log(JSON.stringify({ evt, ...rest }));
}

function failLog(evt: string, err: unknown, rest: Record<string, unknown> = {}) {
  const e = err instanceof Error ? err.message : String(err);
  console.error(JSON.stringify({ evt, error: e, ...rest }));
}

function svc(): SupabaseClient {
  const url = Deno.env.get("SUPABASE_URL");
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !key) throw new Error("missing supabase service env");
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { "X-Client-Info": "backfill-orchestrator" } },
  });
}

// deno-lint-ignore no-explicit-any
type Query = any;

function applyActivityFilters(q: Query, f: BackfillRequest): Query {
  const qc = f.quality_class_filter;
  if (qc !== undefined && qc !== null) {
    q = q.eq("quality_class", qc);
  } else {
    q = q.is("quality_class", null);
  }
  if (f.owner_user_id) q = q.eq("owner_user_id", f.owner_user_id);
  if (f.source_filter) q = q.eq("source", f.source_filter);
  return q;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

Deno.serve(async (req: Request) => {
  const requestId = crypto.randomUUID();

  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204 });
  }
  if (req.method !== "POST") {
    return new Response(JSON.stringify({ error: "POST required" }), {
      status: 405,
      headers: { "Content-Type": "application/json" },
    });
  }
  if (!isServiceRequest(req)) {
    return new Response(JSON.stringify({ error: "unauthorized" }), {
      status: 401,
      headers: { "Content-Type": "application/json" },
    });
  }

  // deno-lint-ignore no-explicit-any
  let body: any;
  try {
    body = await req.json();
  } catch {
    return new Response(JSON.stringify({ error: "invalid json" }), {
      status: 400,
      headers: { "Content-Type": "application/json" },
    });
  }

  // Embed-entities action: backfill embeddings on promoted search_entities
  if (body?.action === "embed_entities") {
    const batchSize = Math.min(Math.max(1, Number(body.batch_size ?? EMBED_BATCH_DEFAULT)), 500);
    let processed = 0;
    let errors = 0;
    let skipped = 0;

    log("embed_entities_start", { request_id: requestId, batch_size: batchSize });

    let sb2: SupabaseClient;
    try {
      sb2 = svc();
    } catch (e) {
      failLog("embed_entities_config_err", e, { request_id: requestId });
      return new Response(JSON.stringify({ error: "server_misconfigured" }), {
        status: 500, headers: { "Content-Type": "application/json" },
      });
    }

    const { data: rows, error: qErr } = await sb2.rpc("search_entities_embed_needed", {
      p_limit: batchSize,
    });
    if (qErr) {
      failLog("embed_entities_query_err", qErr, { request_id: requestId });
      return new Response(JSON.stringify({ error: qErr.message }), {
        status: 500, headers: { "Content-Type": "application/json" },
      });
    }

    const session = new Supabase.ai.Session(EMBED_MODEL);
    for (const row of (rows as { id: string; canonical_name: string }[] ?? [])) {
      try {
        const ac = new AbortController();
        const t = setTimeout(() => ac.abort(), EMBED_TIMEOUT_MS);
        let embedding: number[];
        try {
          const raw = await session.run(row.canonical_name, { mean_pool: true, normalize: true });
          embedding = toNumberVector384(raw);
        } finally {
          clearTimeout(t);
        }
        const { error: ue } = await sb2
          .from("search_entities")
          .update({ embedding, updated_at: new Date().toISOString() } as never)
          .eq("id", row.id);
        if (ue) throw ue;
        processed += 1;
      } catch (e) {
        errors += 1;
        failLog("embed_entities_row_err", e, { request_id: requestId, entity_id: row.id });
      }
    }

    if ((rows as unknown[]).length === 0) skipped = 1;

    log("embed_entities_done", { request_id: requestId, processed, errors, skipped });
    return new Response(
      JSON.stringify({ action: "embed_entities", processed, errors, remaining: (rows as unknown[]).length === batchSize }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  }

  const backfillBody = body as BackfillRequest;

  const rawBatch = backfillBody.batch_size ?? DEFAULT_BATCH;
  const batchSize = Math.min(Math.max(1, Math.floor(Number(rawBatch)) || DEFAULT_BATCH), MAX_BATCH);
  const offset = Math.max(0, Math.floor(Number(backfillBody.offset ?? 0)) || 0);
  const dryRun = backfillBody.dry_run === true;
  const filters: BackfillRequest = {
    owner_user_id: backfillBody.owner_user_id,
    source_filter: backfillBody.source_filter,
    quality_class_filter: backfillBody.quality_class_filter,
  };

  let sb: SupabaseClient;
  try {
    sb = svc();
  } catch (e) {
    failLog("backfill_orchestrator_config_err", e, { request_id: requestId });
    return new Response(JSON.stringify({ error: "server_misconfigured" }), {
      status: 500,
      headers: { "Content-Type": "application/json" },
    });
  }

  log("backfill_orchestrator_start", {
    request_id: requestId,
    dry_run: dryRun,
    batch_size: batchSize,
    offset,
    filters: {
      owner_user_id: filters.owner_user_id ?? null,
      source_filter: filters.source_filter ?? null,
      quality_class: filters.quality_class_filter === undefined
        ? "null"
        : filters.quality_class_filter,
    },
  });

  const countQ = applyActivityFilters(
    sb.from("activities").select("id", { count: "exact", head: true }),
    filters,
  );
  const { count: totalRaw, error: countErr } = await countQ;
  if (countErr) {
    failLog("backfill_orchestrator_count_err", countErr, { request_id: requestId });
    return new Response(
      JSON.stringify({ error: "count_failed", message: countErr.message }),
      { status: 500, headers: { "Content-Type": "application/json" } },
    );
  }
  const totalUnclassified = totalRaw ?? 0;

  const out: BackfillResult = {
    total_unclassified: totalUnclassified,
    processed: 0,
    errors: 0,
    results: [],
  };

  if (dryRun) {
    log("backfill_orchestrator_dry_run", { request_id: requestId, total_unclassified: totalUnclassified });
    return new Response(JSON.stringify(out), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }

  if (totalUnclassified === 0 || offset >= totalUnclassified) {
    log("backfill_orchestrator_no_work", { request_id: requestId, total_unclassified: totalUnclassified, offset });
    return new Response(JSON.stringify(out), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }

  const dataQ = applyActivityFilters(
    sb.from("activities").select("id").order("occurred_at", { ascending: false, nullsFirst: false }),
    filters,
  );
  const rangeEnd = offset + batchSize - 1;
  const { data: rows, error: dataErr } = await dataQ.range(offset, rangeEnd);
  if (dataErr) {
    failLog("backfill_orchestrator_query_err", dataErr, { request_id: requestId });
    return new Response(
      JSON.stringify({ error: "query_failed", message: dataErr.message }),
      { status: 500, headers: { "Content-Type": "application/json" } },
    );
  }

  const ids = (rows ?? []).map((r: { id: string }) => r.id);
  let idx = 0;
  for (const activityId of ids) {
    if (idx > 0) await sleep(BETWEEN_MS);
    idx += 1;

    try {
      const or = await runIngestionOrchestrator(sb, activityId);
      out.processed += 1;
      out.results.push({
        activity_id: or.activity_id,
        quality_class: or.quality_class,
        domain_id: or.domain_id,
        deal_id: or.deal_id,
        project_id: or.project_id,
        extraction_ran: or.extraction_ran,
      });
    } catch (e) {
      out.errors += 1;
      const message = e instanceof Error ? e.message : String(e);
      failLog("backfill_orchestrator_activity_err", e, { request_id: requestId, activity_id: activityId });
      out.results.push({
        activity_id: activityId,
        quality_class: "",
        domain_id: null,
        deal_id: null,
        project_id: null,
        extraction_ran: false,
        error: message,
      });
    }
  }

  log("backfill_orchestrator_done", {
    request_id: requestId,
    total_unclassified: totalUnclassified,
    processed: out.processed,
    errors: out.errors,
    batch_size: batchSize,
    offset,
  });

  return new Response(JSON.stringify(out), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
});
