/**
 * Shared client fetches for task execution reads (both drawer paths use this module).
 */

import { apiGet } from "@/lib/api/client";
import type { ExecDetail, ExecSummary, HistoryPage } from "@/lib/execution/types";
import { parseExecDetail, parseExecSummariesPayload, parseHistoryPage } from "@/lib/execution/types";

export type TaskExecutionDetailResponse = {
  found: boolean;
  summary: ExecDetail;
};

export async function fetchTaskExecutionDetail(
  taskId: string,
): Promise<ExecDetail | null> {
  const res = await apiGet<TaskExecutionDetailResponse>(
    `/cockpit/api/tasks/${taskId}/execution`,
  );
  if (!res?.found) return null;
  return parseExecDetail(res.summary);
}

export async function fetchTaskHistoryPage(
  taskId: string,
  cursor: { before_at: string; before_id: string } | null,
  limit = 50,
): Promise<HistoryPage | null> {
  const qs = new URLSearchParams({ limit: String(limit) });
  if (cursor) {
    qs.set("before_at", cursor.before_at);
    qs.set("before_id", cursor.before_id);
  }
  const raw = await apiGet<unknown>(
    `/cockpit/api/tasks/${taskId}/history?${qs.toString()}`,
  );
  return parseHistoryPage(raw);
}

export async function fetchTaskSummaries(
  taskIds: string[],
): Promise<Map<string, ExecSummary>> {
  const unique = [...new Set(taskIds.filter(Boolean))];
  if (!unique.length) return new Map();
  const res = await apiGet<{ summaries?: unknown; missing?: unknown }>(
    `/cockpit/api/tasks/summaries?ids=${encodeURIComponent(unique.join(","))}`,
  );
  const parsed = parseExecSummariesPayload(res);
  const out = new Map<string, ExecSummary>();
  if (parsed) {
    for (const s of parsed.summaries) out.set(s.task_id, s);
  }
  return out;
}