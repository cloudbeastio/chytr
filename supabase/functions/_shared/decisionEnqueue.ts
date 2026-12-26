import type { SupabaseClient } from "npm:@supabase/supabase-js@2.49.1";

/** Enqueue Rank-1 shadow activity.quality decision job (non-blocking). */
export async function enqueueActivityQualityShadowJob(
  sb: SupabaseClient,
  args: {
    activityId: string;
    liveQualityClass: string;
    classifierRunId: number | string;
  },
): Promise<void> {
  const idempotencyKey =
    `activity.quality:${args.activityId}:run:${args.classifierRunId}`;
  const message = {
    flow_key: "activity.quality",
    subject_kind: "activity",
    subject_ref: args.activityId,
    state_ref: { activity_id: args.activityId },
    depth: 1,
    step_count: 1,
    flow_path: ["activity.quality"],
    idempotency_key: idempotencyKey,
    upstream_answer_ids: [],
    shadow: true,
    live_quality_class: args.liveQualityClass,
    classifier_run_id: args.classifierRunId,
  };
  const { error } = await sb.rpc("decision_jobs_send", { p_message: message });
  if (error) {
    console.warn(JSON.stringify({
      evt: "decision_jobs_send_fail",
      activity_id: args.activityId,
      err: error.message,
    }));
  }
}
