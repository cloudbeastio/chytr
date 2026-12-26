/**
 * Per-note mint (DB-SoT meeting lane, step 2): insert a Meetings-desk todo
 * for one ready note. trg_tasks_dispatch_on_todo wakes the runtime.
 *
 * Do NOT HTTP ops-dispatch from the poll — that skipped the desk task and
 * was the blind-wake path the operator retired (2026-08-20 r2).
 */

import type { SupabaseClient } from "npm:@supabase/supabase-js@2.49.1";
import type { DispatchFn } from "./notionMeetingPoll.ts";

export const MEETING_INGEST_JOB = "meeting-ingest-note";

export function makeMeetingDispatch(sb: SupabaseClient): DispatchFn {
  return async (workItemId: string, activityId: string): Promise<void> => {
    if (!activityId) throw new Error("activity_id required to mint meeting task");
    const { data, error } = await sb.rpc("routine_mint_event_task", {
      p_routine_name: MEETING_INGEST_JOB,
      p_payload: {
        dedupe_key: `activity:${activityId}`,
        title: `meeting-ingest-note ${activityId}`,
        activity_id: activityId,
        work_item_id: workItemId || null,
      },
    });
    if (error) throw new Error(`routine_mint_event_task: ${error.message}`);
    const row = data as { ok?: boolean; reason?: string } | null;
    if (row && row.ok === false) {
      throw new Error(`routine_mint_event_task rejected: ${row.reason ?? "unknown"}`);
    }
  };
}
