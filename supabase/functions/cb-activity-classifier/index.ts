import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2.49.1";
import {
  anthropicMessages,
  JSON_ONLY_INSTRUCTION,
  looksTruncated,
  ModelJsonParseError,
  parseModelJson,
  parseModelJsonArrayPartial,
} from "../_shared/anthropicMessages.ts";
import { enqueueActivityQualityShadowJob } from "../_shared/decisionEnqueue.ts";
import { loadPinnedSkill } from "../_shared/decisionPromptPin.ts";
import { readSkillContent } from "../_shared/skillLoader.ts";
import { finishRoutineRun, getRoutineConfig, startRoutineRun } from "../_shared/routineRun.ts";
import { requireCronOrService } from "../_shared/cronAuth.ts";

const ROUTINE_SLUG = "cb-activity-classifier";
const DEFAULT_MODEL = "claude-sonnet-5";
const QC_ALLOWED = new Set(["substantive", "transactional", "digest", "noise"]);

/**
 * claude-sonnet-5's documented max output is 128K tokens (1M context window;
 * see the `claude-api` skill's model catalog — `models.md` lists Claude
 * Sonnet 5 at 128K max output, same ceiling as the Opus/Fable tiers).
 * 16000 is a deliberate fraction of that, not the ceiling: a 50-activity
 * batch (`cfg.max_work_units` default) needs real headroom for full-sentence
 * rationales — 320 output tokens/activity budget at this batch size — well
 * above what even a verbose rationale costs, without paying for a much
 * larger allocation we don't need. Raised from 8192 after the fourth-round
 * truncation incident, 2026-08-06 (`stop_reason: "max_tokens"`, prod tail
 * cut mid-UUID: `"activity_id":"76e7c65a-78c4-4f53-b366-`). Non-streaming is
 * fine at this size — this module calls the raw Messages API via `fetch`
 * with its own 540s AbortController timeout, not the Anthropic SDK's
 * default HTTP timeout that forces streaming above ~16K elsewhere.
 * Lowered 16000 → 8000 in T####### alongside the batch cap below: 16000 at
 * ~105 tok/s cannot finish inside the 150 s Edge idle timeout.
 */
const CLASSIFIER_MAX_TOKENS = 8000;

/**
 * T####### (Reviewer/CPO 2026-11-21): a run must finish inside the Supabase Edge
 * 150 s idle timeout or the pg_cron caller sees `504 IDLE_TIMEOUT`. Prod at
 * routine_config.max_work_units=100 with a 16000-token cap took ~152 s and the
 * reply was cut at max_tokens after ~88 rows (~180 output tokens/row at
 * ~105 tok/s). Bounds now, enforced in code regardless of routine_config:
 *   - batch <= CLASSIFIER_MAX_BATCH (30) → ~5.4k expected output tokens, ~55 s;
 *   - output cap CLASSIFIER_MAX_TOKENS (8000, ~265 tok/row headroom) → worst
 *     case ~80 s of generation;
 *   - the Claude HTTP call aborts at CLASSIFIER_CALL_TIMEOUT_MS (110 s) so a
 *     slow reply becomes a recorded routine_runs error, not a gateway 504.
 * Unclassified rows are re-selected next run (every 15 min), so a smaller batch
 * loses nothing — it drains ~120/hour instead of timing out.
 */
const CLASSIFIER_MAX_BATCH = 30;
const CLASSIFIER_CALL_TIMEOUT_MS = 110_000;

function svc(): SupabaseClient {
  const url = Deno.env.get("SUPABASE_URL");
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !key) throw new Error("missing env");
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { "X-Client-Info": "cb-activity-classifier" } },
  });
}

function j(obj: unknown, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function failLog(evt: string, err: unknown, rest: Record<string, unknown>) {
  const e = err instanceof Error ? err.message : String(err);
  console.error(JSON.stringify({ evt, error: e, ...rest }));
}

function deriveWorkType(actType: string, qc: string): string | null {
  if (qc === "digest") return null;
  if (qc === "noise") {
    return actType === "gmail_thread" ? "noise" : null;
  }
  if (qc === "transactional") return null;
  if (qc !== "substantive") return null;
  if (actType === "gmail_thread") return "substantive_email";
  if (actType === "notion_meeting") return "notion_meeting";
  if (actType === "calendar_event") return "calendar_event";
  return null;
}

function clampConf(x: unknown): number {
  const n = typeof x === "number" ? x : Number(x);
  if (!Number.isFinite(n)) return 0.5;
  return Math.max(0, Math.min(1, n));
}

type Discovered = { id: string; type: string; summary: string; content: string; created_at: string };

function buildUserPayload(work: Discovered[], runId: number): string {
  const lines = work.map((w, i) =>
    `${i + 1}. id=${w.id} type=${w.type} created_at=${w.created_at}\n` +
    `   subject=${JSON.stringify(w.summary)}\n` +
    `   snippet=${JSON.stringify(w.content.slice(0, 2000))}`
  );
  return (
    `Run the routine. classifier_run_id=${runId}\n` +
    `Return ONLY a JSON array — raw JSON, no markdown code fences, no commentary before or after it. One object per activity, same order as below.\n` +
    `Each object: {"activity_id":"<uuid>","quality_class":"substantive|transactional|digest|noise",` +
    `"work_type":"substantive_email|notion_meeting|calendar_event|noise|null",` +
    `"classifier_confidence":0.0-1.0,"rationale":"one sentence"}\n` +
    `work_type must follow the locked mapping for quality_class + activities.type from the skill.\n` +
    `Keep each rationale terse — no more than 15 words.\n\n` +
    lines.join("\n\n")
  );
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204 });
  const cronAuth = await requireCronOrService(req);
  if (!cronAuth.ok) return cronAuth.res;
  let backlogOnly = false;
  if (req.method === "POST" && (req.headers.get("content-type") ?? "").includes("application/json")) {
    try {
      const body = await req.json() as { classifier_mode?: string };
      backlogOnly = body?.classifier_mode === "backlog_only";
    } catch {
      /* empty / non-json */
    }
  }

  const ROUTINE_EFFECTIVE = backlogOnly ? "cb-activity-classifier-backfill" : ROUTINE_SLUG;
  const cutoffIso24hMs = Date.now() - 86_400_000;
  function actIsRecent(isoCreated: string): boolean {
    const t = Date.parse(isoCreated);
    return Number.isFinite(t) && t >= cutoffIso24hMs;
  }

  const sb = svc();
  let runId: number | null = null;
  let modelStopReason: string | null = null; // visible in the outer catch for error-metadata annotation
  try {
    const cfg = await getRoutineConfig(sb, ROUTINE_EFFECTIVE);
    if (!cfg) {
      return j({ ok: false, error: "routine_config missing" }, 500);
    }
    if (!cfg.enabled) {
      return j({ skipped: true, reason: "disabled" });
    }

    runId = await startRoutineRun(sb, ROUTINE_EFFECTIVE);
    const pin = await loadPinnedSkill(sb, ROUTINE_SLUG);

    const rpcName = backlogOnly ? "classifier_discover_backlog_activities" : "classifier_discover_activities";
    const { data: rows, error: de } = await sb.rpc(rpcName, {
      p_limit: Math.max(1, Math.min(cfg.max_work_units, CLASSIFIER_MAX_BATCH)),
    });
    if (de) throw de;

    const work = (rows ?? []) as Discovered[];
    if (work.length === 0) {
      await finishRoutineRun(sb, runId, {
        status: "skipped",
        work_units: 0,
        summary: "no work",
        metadataMerge: {
          recent_classified: 0,
          backlog_classified: 0,
        },
      });
      return j({ skipped: true, reason: "no work", run_id: runId });
    }

    const system = await readSkillContent(ROUTINE_SLUG, { ref: pin.gitRef });
    const model = (cfg.model_override ?? Deno.env.get("ANTHROPIC_MODEL") ?? DEFAULT_MODEL).trim();
    const { text, usage, model: usedModel, stopReason } = await anthropicMessages({
      model,
      system: system + JSON_ONLY_INSTRUCTION,
      userText: buildUserPayload(work, runId),
      maxTokens: CLASSIFIER_MAX_TOKENS,
      timeoutMs: CLASSIFIER_CALL_TIMEOUT_MS,
      source: "cb-activity-classifier",
    });
    modelStopReason = stopReason;

    const truncated = stopReason === "max_tokens";
    if (truncated) {
      console.error(JSON.stringify({
        evt: "cb_activity_classifier_truncated",
        run_id: runId,
        model: usedModel,
        stop_reason: stopReason,
        output_tokens: usage.output_tokens,
        max_tokens: CLASSIFIER_MAX_TOKENS,
      }));
    }

    let parsed: unknown;
    let salvagedCount: number | null = null;
    try {
      parsed = parseModelJson(text);
    } catch (err) {
      // Salvage only on the array path, and only when the response actually
      // looks cut off (explicit stop_reason=max_tokens, or bracket-matching
      // can't find a balanced top-level value) — a genuinely malformed,
      // non-truncated response still hard-fails below. Idempotent: whatever
      // this run doesn't classify, `classifier_discover_activities` re-selects
      // next run (still unclassified), so a short salvaged batch loses
      // nothing — it just runs again sooner.
      if (err instanceof ModelJsonParseError && (truncated || looksTruncated(text))) {
        const salvaged = parseModelJsonArrayPartial(text); // throws (uncaught) if nothing salvageable
        parsed = salvaged;
        salvagedCount = salvaged.length;
      } else {
        throw err;
      }
    }
    if (!Array.isArray(parsed)) {
      throw new Error("classifier_output_not_array");
    }

    const byId = new Map(work.map((w) => [w.id, w]));
    let updated = 0;
    let substantive = 0;
    let transactional = 0;
    let digest = 0;
    let noise = 0;
    let lowConf = 0;
    let recentClassified = 0;
    let backlogClassified = 0;

    const seen = new Set<string>();
    for (const row of parsed) {
      const r = row as Record<string, unknown>;
      const activityId = String(r.activity_id ?? "");
      if (!activityId || !byId.has(activityId)) continue;
      seen.add(activityId);

      let qc = String(r.quality_class ?? "").toLowerCase();
      if (!QC_ALLOWED.has(qc)) qc = "transactional";

      const meta = byId.get(activityId)!;
      const workType = deriveWorkType(meta.type, qc);
      const conf = clampConf(r.classifier_confidence);
      if (conf < 0.6) lowConf++;

      if (qc === "substantive") substantive++;
      else if (qc === "transactional") transactional++;
      else if (qc === "digest") digest++;
      else if (qc === "noise") noise++;

      const rationale = String(r.rationale ?? "").slice(0, 500);
      const { data: existing, error: ge } = await sb.from("activities").select("extraction_result").eq(
        "id",
        activityId,
      ).maybeSingle();
      if (ge) throw ge;
      const base = (existing?.extraction_result as Record<string, unknown> | null) ?? {};
      const extractionResult = {
        ...base,
        classifier: {
          rationale,
          classified_at: new Date().toISOString(),
          classifier_run_id: String(runId),
        },
      };

      const { error: ue } = await sb.from("activities").update({
        quality_class: qc,
        work_type: workType,
        classifier_confidence: conf,
        extraction_result: extractionResult,
      }).eq("id", activityId);
      if (ue) throw ue;
      updated++;
      if (actIsRecent(meta.created_at)) recentClassified++;
      else backlogClassified++;

      await enqueueActivityQualityShadowJob(sb, {
        activityId,
        liveQualityClass: qc,
        classifierRunId: runId!,
      });
    }

    for (const w of work) {
      if (seen.has(w.id)) continue;
      const { data: existing, error: ge } = await sb.from("activities").select("extraction_result").eq("id", w.id)
        .maybeSingle();
      if (ge) throw ge;
      const base = (existing?.extraction_result as Record<string, unknown> | null) ?? {};
      const extractionResult = {
        ...base,
        classifier: {
          rationale: "fallback: model omitted row; marked transactional",
          classified_at: new Date().toISOString(),
          classifier_run_id: String(runId),
        },
      };
      const { error: ue } = await sb.from("activities").update({
        quality_class: "transactional",
        work_type: null,
        classifier_confidence: 0.4,
        extraction_result: extractionResult,
      }).eq("id", w.id);
      if (ue) throw ue;
      updated++;
      transactional++;
      lowConf++;
      if (actIsRecent(w.created_at)) recentClassified++;
      else backlogClassified++;
    }

    const summary =
      `${updated} activities classified: ${substantive} substantive, ${transactional} transactional, ${digest} digest, ${noise} noise` +
      (lowConf ? ` (${lowConf} low confidence)` : "") +
      (salvagedCount != null ? ` (truncated response salvaged: ${salvagedCount} of ${work.length} classified this batch, remainder re-selected next run)` : "");

    await finishRoutineRun(sb, runId, {
      status: "success",
      work_units: updated,
      summary,
      model: usedModel,
      input_tokens: usage.input_tokens,
      output_tokens: usage.output_tokens,
      metadataMerge: {
        recent_classified: recentClassified,
        backlog_classified: backlogClassified,
        truncated_max_tokens: truncated,
        stop_reason: modelStopReason,
        salvaged_count: salvagedCount,
        prompt_pin_ref: pin.gitRef,
        prompt_pin_sha256: pin.contentSha256,
      },
    });

    return j({
      ok: true,
      run_id: runId,
      work_units: updated,
      summary,
      model: usedModel,
    });
  } catch (e) {
    failLog("cb_activity_classifier_fail", e, { run_id: runId });
    if (runId != null) {
      try {
        const truncatedAtFailure = modelStopReason === "max_tokens";
        const errMsg = e instanceof Error ? e.message : String(e);
        await finishRoutineRun(sb, runId, {
          status: "error",
          work_units: 0,
          summary: null,
          // Name the truncation explicitly so it's never re-diagnosed from a
          // bare parse-failure message — see the fourth-round incident,
          // 2026-08-06.
          error: truncatedAtFailure ? `model_response_truncated_max_tokens: ${errMsg}` : errMsg,
          metadataMerge: {
            recent_classified: 0,
            backlog_classified: 0,
            classifier_error: true,
            truncated_max_tokens: truncatedAtFailure,
            stop_reason: modelStopReason,
          },
        });
      } catch (e2) {
        failLog("cb_activity_classifier_finish_fail", e2, { run_id: runId });
      }
    }
    return j({
      ok: false,
      error: e instanceof Error ? e.message : String(e),
      run_id: runId,
    }, 500);
  }
});
