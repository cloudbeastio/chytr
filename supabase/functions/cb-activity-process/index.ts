import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2.49.1";
import { anthropicMessages, JSON_ONLY_INSTRUCTION, parseModelJson } from "../_shared/anthropicMessages.ts";
import {
  executeStage2Actions,
  insertStage2AuditRow,
  type Stage2AuditInsert,
  type Stage2EffectsResult,
} from "../_shared/activityProcessExecutor.ts";
import { readSkillContent } from "../_shared/skillLoader.ts";
import { finishRoutineRun, getRoutineConfig, startRoutineRun } from "../_shared/routineRun.ts";
import { requireCronOrService } from "../_shared/cronAuth.ts";

const ROUTINE_SLUG = "cb-activity-process";
const DEFAULT_MODEL = "claude-sonnet-5";
const VISIBILITY_TIMEOUT_SEC = 120;

/**
 * claude-sonnet-5's documented max output is 128K tokens (see the `claude-api`
 * skill's model catalog). Stage 2 emits one JSON object per activity (not a
 * 50-item array like the classifier), so 8192 was less exposed to the
 * fourth-round batch-truncation incident (2026-08-06) — but raised anyway for
 * headroom, since `merge_proposals`/`mention_adds_allowed` can legitimately
 * grow long on an activity with many candidate links. This path keeps STRICT
 * failure on truncation (no salvage) — a single-object patch has no safe
 * "complete leading elements" to keep, unlike the classifier's array.
 */
const PROCESS_MAX_TOKENS = 16000;

function svc(): SupabaseClient {
  const url = Deno.env.get("SUPABASE_URL");
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !key) throw new Error("missing env");
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { "X-Client-Info": "cb-activity-process" } },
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

type QueueRow = {
  msg_id: number;
  message: Record<string, unknown>;
};

function parsePayload(message: Record<string, unknown>): {
  activity_id: string;
  work_type: string;
  classifier_run_id: number | null;
} {
  const activity_id = String(message.activity_id ?? "");
  const work_type = String(message.work_type ?? "");
  const raw = message.classifier_run_id;
  let classifier_run_id: number | null = null;
  if (typeof raw === "number" && Number.isFinite(raw)) classifier_run_id = raw;
  else if (typeof raw === "string" && raw.length && /^\d+$/.test(raw)) classifier_run_id = Number(raw);
  return { activity_id, work_type, classifier_run_id };
}

function extractJsonObject(raw: string): Record<string, unknown> {
  const v = parseModelJson(raw);
  if (typeof v !== "object" || v === null || Array.isArray(v)) {
    throw new Error("stage2_output_not_object");
  }
  return v as Record<string, unknown>;
}

function shallowMetadataMerge(
  base: Record<string, unknown>,
  patch: Record<string, unknown>,
): Record<string, unknown> {
  return { ...base, ...patch };
}

function zeroCounts(): Omit<
  Stage2AuditInsert,
  "activity_id" | "skipped_entries" | "error" | "metadata_patch_applied"
> {
  return {
    mentions_attempted: 0,
    mentions_written: 0,
    merge_proposals_attempted: 0,
    merge_proposals_written: 0,
    scorecard_actions_attempted: 0,
    scorecard_actions_written: 0,
  };
}

function toAuditInsert(
  activityId: string,
  effects: Stage2EffectsResult | null,
  metadataPatchApplied: boolean,
  skipped: Record<string, unknown>[],
  error: string | null,
): Stage2AuditInsert {
  const base = effects ?? null;
  return {
    activity_id: activityId,
    mentions_attempted: base?.mentions_attempted ?? 0,
    mentions_written: base?.mentions_written ?? 0,
    merge_proposals_attempted: base?.merge_proposals_attempted ?? 0,
    merge_proposals_written: base?.merge_proposals_written ?? 0,
    scorecard_actions_attempted: base?.scorecard_actions_attempted ?? 0,
    scorecard_actions_written: base?.scorecard_actions_written ?? 0,
    metadata_patch_applied: metadataPatchApplied,
    skipped_entries: base?.skipped_entries ?? skipped,
    error,
  };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204 });
  const cronAuth = await requireCronOrService(req);
  if (!cronAuth.ok) return cronAuth.res;
  const sb = svc();
  try {
    const cfg = await getRoutineConfig(sb, ROUTINE_SLUG);
    if (!cfg) return j({ ok: false, error: "routine_config missing" }, 500);
    if (!cfg.enabled) return j({ skipped: true, reason: "disabled" });

    const batch = Math.max(1, Math.min(cfg.max_work_units, 5));
    const { data: rows, error: re } = await sb.rpc("activity_processing_read", {
      p_qty: batch,
      p_visibility_timeout: VISIBILITY_TIMEOUT_SEC,
    });
    if (re) throw re;

    const msgs = (rows ?? []) as QueueRow[];
    if (msgs.length === 0) {
      return j({ ok: true, processed: 0, message: "empty queue" });
    }

    const system = await readSkillContent(ROUTINE_SLUG);
    const model = (cfg.model_override ?? Deno.env.get("ANTHROPIC_MODEL") ?? DEFAULT_MODEL).trim();
    let processed = 0;

    for (const row of msgs) {
      const msgId = Number(row.msg_id);
      const payload = parsePayload(row.message ?? {});
      if (!payload.activity_id) {
        await sb.rpc("activity_processing_delete", { p_msg_id: msgId });
        continue;
      }

      const runId = await startRoutineRun(sb, ROUTINE_SLUG, {
        activity_id: payload.activity_id,
        pgmq_msg_id: msgId,
      }, payload.classifier_run_id);

      let effects: Stage2EffectsResult | null = null;

      try {
        const { data: act, error: ae } = await sb.from("activities").select(
          "id, type, summary, content, raw_payload, metadata, owner_user_id, team_id, quality_class, work_type, created_at",
        ).eq("id", payload.activity_id).maybeSingle();
        if (ae) throw ae;

        if (!act) {
          await insertStage2AuditRow(
            sb,
            toAuditInsert(payload.activity_id, null, false, [], "activity_not_found"),
          );
          await finishRoutineRun(sb, runId, {
            status: "error",
            work_units: 0,
            error: "activity_not_found",
          });
          await sb.rpc("activity_processing_delete", { p_msg_id: msgId });
          continue;
        }

        const ownerUserIdRaw = (act as Record<string, unknown>)["owner_user_id"];
        const ownerUserId = ownerUserIdRaw != null ? String(ownerUserIdRaw) : "";
        if (!ownerUserId) {
          const errTxt = "activity_missing_owner_user_id";
          await insertStage2AuditRow(sb, toAuditInsert(payload.activity_id, null, false, [], errTxt));
          await finishRoutineRun(sb, runId, { status: "error", work_units: 0, error: errTxt });
          await sb.from("activities").update({ processing_status: "error" }).eq("id", payload.activity_id);
          continue;
        }

        const teamId = (act as Record<string, unknown>)["team_id"] as string | null ?? null;
        const md = ((act as Record<string, unknown>)["metadata"] as Record<string, unknown> | null) ?? {};

        const userText =
          `Process this activity (Stage 2). work_type=${payload.work_type}\n` +
          `Return ONLY a JSON object — raw JSON, no markdown code fences, no commentary before or after it. Schema example:\n` +
          `{"summary":"what you did","metadata_patch":{},"merge_proposals":[],"scorecard_actions":[],` +
          `"mention_adds_allowed":[]}\n` +
          `Strict rule: auto-link only on exact email or calendar event id — prefer merge_proposals for ambiguity.\n\n` +
          `DATA:\n${JSON.stringify(act).slice(0, 120_000)}`;

        const { text, usage, model: usedModel, stopReason } = await anthropicMessages({
          model,
          system: system + JSON_ONLY_INSTRUCTION,
          userText,
          maxTokens: PROCESS_MAX_TOKENS,
          source: "cb-activity-process",
        });
        const truncated = stopReason === "max_tokens";
        if (truncated) {
          console.error(JSON.stringify({
            evt: "cb_activity_process_truncated",
            run_id: runId,
            activity_id: payload.activity_id,
            model: usedModel,
            stop_reason: stopReason,
            output_tokens: usage.output_tokens,
            max_tokens: PROCESS_MAX_TOKENS,
          }));
        }

        let patch: Record<string, unknown>;
        try {
          // Strict failure, deliberately — a single-object Stage-2 patch has
          // no safe "complete leading elements" to salvage the way the
          // classifier's array does, so a truncated response here is just an
          // error. Name the truncation explicitly when it's the known cause,
          // so it's never re-diagnosed from a bare parse-failure message —
          // see the fourth-round incident, 2026-08-06.
          patch = extractJsonObject(text);
        } catch (parseErr) {
          const parseMsg = parseErr instanceof Error ? parseErr.message : String(parseErr);
          const errMsg = truncated ? `model_response_truncated_max_tokens: ${parseMsg}` : parseMsg;
          await insertStage2AuditRow(
            sb,
            toAuditInsert(payload.activity_id, null, false, [], errMsg),
          );
          await sb.from("activities").update({ processing_status: "error" }).eq("id", payload.activity_id);
          await finishRoutineRun(sb, runId, {
            status: "error",
            work_units: 0,
            error: errMsg,
            metadataMerge: {
              truncated_max_tokens: truncated,
              stop_reason: stopReason,
            },
          });
          continue;
        }

        effects = await executeStage2Actions(sb, patch, {
          activityId: payload.activity_id,
          ownerUserId,
          teamId,
        });

        const patchMetaBlob = patch["metadata_patch"];
        const metadataApplied = Boolean(
          typeof patchMetaBlob === "object" && patchMetaBlob !== null &&
            !Array.isArray(patchMetaBlob) &&
            Object.keys(patchMetaBlob as object).length > 0,
        );

        let nextMd: Record<string, unknown> = { ...md };
        if (metadataApplied) {
          nextMd = shallowMetadataMerge(nextMd, patchMetaBlob as Record<string, unknown>);
        }

        nextMd["cb_activity_process"] = {
          at: new Date().toISOString(),
          model: usedModel,
          summary: patch["summary"] ?? null,
          raw_keys: Object.keys(patch),
        };

        const { error: ue } = await sb.from("activities").update({
          metadata: nextMd,
          processing_status: "done",
        }).eq("id", payload.activity_id);
        if (ue) throw ue;

        await insertStage2AuditRow(
          sb,
          toAuditInsert(payload.activity_id, effects, metadataApplied, effects.skipped_entries, null),
        );

        await finishRoutineRun(sb, runId, {
          status: "success",
          work_units: 1,
          summary: String(patch["summary"] ?? "stage2 ok").slice(0, 500),
          model: usedModel,
          input_tokens: usage.input_tokens,
          output_tokens: usage.output_tokens,
        });

        await sb.rpc("activity_processing_delete", { p_msg_id: msgId });
        processed++;
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        failLog("cb_activity_process_msg_fail", e, { msg_id: msgId, activity_id: payload.activity_id });

        try {
          const partial = effects
            ? ({
              mentions_attempted: effects.mentions_attempted,
              mentions_written: effects.mentions_written,
              merge_proposals_attempted: effects.merge_proposals_attempted,
              merge_proposals_written: effects.merge_proposals_written,
              scorecard_actions_attempted: effects.scorecard_actions_attempted,
              scorecard_actions_written: effects.scorecard_actions_written,
              skipped_entries: effects.skipped_entries,
            } satisfies Pick<
              Stage2AuditInsert,
              | "mentions_attempted"
              | "mentions_written"
              | "merge_proposals_attempted"
              | "merge_proposals_written"
              | "scorecard_actions_attempted"
              | "scorecard_actions_written"
              | "skipped_entries"
            >)
            : { ...zeroCounts(), skipped_entries: [] };

          await insertStage2AuditRow(
            sb,
            {
              activity_id: payload.activity_id,
              mentions_attempted: partial.mentions_attempted,
              mentions_written: partial.mentions_written,
              merge_proposals_attempted: partial.merge_proposals_attempted,
              merge_proposals_written: partial.merge_proposals_written,
              scorecard_actions_attempted: partial.scorecard_actions_attempted,
              scorecard_actions_written: partial.scorecard_actions_written,
              metadata_patch_applied: false,
              skipped_entries: partial.skipped_entries,
              error: msg,
            },
          );
        } catch (ae) {
          failLog("stage2_audit_insert_fail", ae, { activity_id: payload.activity_id });
        }

        try {
          await finishRoutineRun(sb, runId, {
            status: "error",
            work_units: 0,
            error: msg,
          });
        } catch {
          /* ignore */
        }
        try {
          await sb.from("activities").update({ processing_status: "error" }).eq(
            "id",
            payload.activity_id,
          );
        } catch {
          /* ignore */
        }
        /* leave pgmq message for retry */
      }
    }

    return j({ ok: true, processed });
  } catch (e) {
    failLog("cb_activity_process_fatal", e, {});
    return j({ ok: false, error: e instanceof Error ? e.message : String(e) }, 500);
  }
});
