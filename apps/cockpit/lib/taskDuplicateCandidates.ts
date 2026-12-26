/** Parse `approvals.metadata.likely_duplicates` stamped by task_request_promote. */

export type ApprovalDuplicate = {
  task_id: string;
  short_id: string | null;
  title: string;
  status: string;
  similarity: number;
  matched_on: string | null;
  for_task_id: string | null;
  for_short_id: string | null;
};

export function likelyDuplicatesFromApproval(
  metadata: Record<string, unknown> | null | undefined,
): ApprovalDuplicate[] {
  const raw = metadata?.likely_duplicates;
  if (!Array.isArray(raw)) return [];
  const out: ApprovalDuplicate[] = [];
  for (const row of raw) {
    if (!row || typeof row !== "object") continue;
    const r = row as Record<string, unknown>;
    const taskId = typeof r.task_id === "string" ? r.task_id : "";
    const title = typeof r.title === "string" ? r.title : "";
    const similarity = typeof r.similarity === "number" ? r.similarity : Number(r.similarity);
    if (!taskId || !title || !Number.isFinite(similarity)) continue;
    out.push({
      task_id: taskId,
      short_id: typeof r.short_id === "string" ? r.short_id : null,
      title,
      status: typeof r.status === "string" ? r.status : "",
      similarity,
      matched_on: typeof r.matched_on === "string" ? r.matched_on : null,
      for_task_id: typeof r.for_task_id === "string" ? r.for_task_id : null,
      for_short_id: typeof r.for_short_id === "string" ? r.for_short_id : null,
    });
  }
  out.sort((a, b) => b.similarity - a.similarity || a.task_id.localeCompare(b.task_id));
  return out;
}
