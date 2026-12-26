/**
 * One extraction task: transcript gate, then routeExtractions.
 * Called by the extraction-route edge function after a workflow mints the task.
 * Ingest does not call this.
 */
import { activityHasTranscript, extractionsFromActivity } from "./extractionPlan.ts";
import { routeExtractions, type RouterResult } from "./extractionRouter.ts";

type ExtractionDb = {
  from: (table: string) => any;
  rpc: (
    fn: string,
    args?: Record<string, unknown>,
  ) => PromiseLike<{ data: unknown; error: { message: string } | null }>;
};

const OWNER_FALLBACK = "00000000-0000-0000-0000-000000000001";

export type ExtractionTaskResult = {
  skipped: boolean;
  reason?: string;
  routed_direct: number;
  queued_approvals: number;
  errors: number;
};

type ActivityRow = {
  id: string;
  type: string | null;
  content: string | null;
  raw_payload: Record<string, unknown> | null;
  metadata: Record<string, unknown> | null;
  extraction_result: Record<string, unknown> | null;
  owner_user_id: string | null;
  team_id: string | null;
};

function empty(reason: string): ExtractionTaskResult {
  return { skipped: true, reason, routed_direct: 0, queued_approvals: 0, errors: 0 };
}

export async function runExtractionTask(
  sb: ExtractionDb,
  activityId: string,
): Promise<ExtractionTaskResult> {
  if (!activityId) return empty("activity_id_required");

  const { data, error } = await sb
    .from("activities")
    .select("id, type, content, raw_payload, metadata, extraction_result, owner_user_id, team_id")
    .eq("id", activityId)
    .limit(1);

  if (error) throw error;
  const row = ((data ?? []) as ActivityRow[])[0];
  if (!row) return empty("activity_not_found");
  if (!activityHasTranscript(row)) return empty("no_transcript");

  const items = extractionsFromActivity(row);
  if (!items.length) return empty("no_extractions");

  const routed: RouterResult = await routeExtractions(
    sb,
    row.id,
    items,
    row.owner_user_id || OWNER_FALLBACK,
    row.team_id,
  );
  return { skipped: false, ...routed };
}
