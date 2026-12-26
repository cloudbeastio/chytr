/**
 * T####### — desk-scoped task duplicate guard.
 *
 * `task_match_search` (SQL) scores title similarity and description
 * word-similarity. This module classifies those hits:
 *   >= 0.85 block unless allow_duplicate + a reason
 *   >= 0.50 warn and still create / promote
 * The 0.69 score of T####### vs T####### sits in the warn band.
 */

export const TASK_MATCH_MIN_SIMILARITY = 0.5;
export const TASK_MATCH_BLOCK_SIMILARITY = 0.85;
export const TASK_MATCH_DONE_WINDOW_DAYS = 30;
export const TASK_MATCH_DEFAULT_LIMIT = 5;
const OVERRIDE_REASON_MIN = 8;
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type TaskDuplicateHit = {
  task_id: string;
  short_id: string | null;
  title: string;
  status: string;
  project_id: string | null;
  similarity: number;
  matched_on: string;
  description_excerpt: string | null;
  /** Set by task_request_promote when several tasks are checked together. */
  for_task_id?: string | null;
  for_short_id?: string | null;
};

export type TaskDedupeVerdict = "clear" | "warn" | "block";

export type TaskDedupeDecision = {
  action: "proceed" | "block";
  verdict: TaskDedupeVerdict;
  message: string | null;
  warnings: string[];
  duplicates: TaskDuplicateHit[];
};

export type TaskMatchRpc = {
  rpc: (
    fn: string,
    args: Record<string, unknown>,
  ) => PromiseLike<{ data: unknown; error: { message: string } | null }>;
};

export type TaskMatchQuery = {
  query: string;
  projectId?: string | null;
  ownerUserId?: string | null;
  excludeIds?: string[] | null;
  statuses?: string[] | null;
  recencyDays?: number | null;
  doneWindowDays?: number | null;
  limit?: number | null;
  minSimilarity?: number | null;
};

function finiteOrNull(v: number | null | undefined): number | null {
  if (v == null) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function uuidOrNull(v: string | null | undefined, label: string): string | null {
  if (v == null) return null;
  const t = v.trim();
  if (!t) return null;
  if (!UUID_RE.test(t)) {
    throw new Error(`${label} must be a uuid`);
  }
  return t;
}

function mapHit(row: unknown): TaskDuplicateHit | null {
  if (!row || typeof row !== "object") return null;
  const r = row as Record<string, unknown>;
  const taskId = typeof r.task_id === "string" ? r.task_id : "";
  const title = typeof r.title === "string" ? r.title : "";
  const similarity = typeof r.similarity === "number" ? r.similarity : Number(r.similarity);
  if (!taskId || !title || !Number.isFinite(similarity)) return null;
  return {
    task_id: taskId,
    short_id: typeof r.short_id === "string" ? r.short_id : null,
    title,
    status: typeof r.status === "string" ? r.status : "",
    project_id: typeof r.project_id === "string" ? r.project_id : null,
    similarity,
    matched_on: typeof r.matched_on === "string" ? r.matched_on : "title",
    description_excerpt:
      typeof r.description_excerpt === "string" ? r.description_excerpt : null,
  };
}

function summarize(hits: TaskDuplicateHit[]): string {
  return hits
    .slice(0, 5)
    .map((d) => {
      const id = d.short_id ?? d.task_id;
      return `${id} (${d.status}, ${d.similarity.toFixed(2)}, ${d.matched_on}) ${d.title}`;
    })
    .join("; ");
}

/** Classify hits the SQL function already filtered to the warn floor. */
export function decideTaskDedupe(
  duplicates: TaskDuplicateHit[],
  opts: { allowDuplicate: boolean; duplicateReason: string },
): TaskDedupeDecision {
  const ranked = duplicates
    .filter((d) => d.similarity >= TASK_MATCH_MIN_SIMILARITY)
    .sort((a, b) => b.similarity - a.similarity || a.task_id.localeCompare(b.task_id));
  const strongest = ranked[0]?.similarity ?? 0;
  if (!ranked.length) {
    return { action: "proceed", verdict: "clear", message: null, warnings: [], duplicates: [] };
  }
  const summary = summarize(ranked);
  if (strongest >= TASK_MATCH_BLOCK_SIMILARITY) {
    const reason = opts.duplicateReason.trim();
    if (opts.allowDuplicate && reason.length >= OVERRIDE_REASON_MIN) {
      return {
        action: "proceed",
        verdict: "warn",
        message: null,
        warnings: [`strong duplicate match overridden: ${summary}. reason: ${reason}`],
        duplicates: ranked,
      };
    }
    return {
      action: "block",
      verdict: "block",
      message:
        `likely duplicate on this desk (similarity ${strongest.toFixed(2)}). ` +
        `Matches: ${summary}. Pass allow_duplicate=true and duplicate_reason to continue.`,
      warnings: [],
      duplicates: ranked,
    };
  }
  return {
    action: "proceed",
    verdict: "warn",
    message: null,
    warnings: [`likely duplicate tasks on this desk: ${summary}`],
    duplicates: ranked,
  };
}

/** Same-desk open tasks, plus done tasks inside the recency window. */
export async function findLikelyDuplicateTasks(
  sb: TaskMatchRpc,
  input: TaskMatchQuery,
): Promise<TaskDuplicateHit[]> {
  const query = input.query.trim();
  if (query.length < 3) return [];
  const projectId = uuidOrNull(input.projectId, "project_id");
  const ownerUserId = uuidOrNull(input.ownerUserId, "owner_user_id");
  const excludeIds = (input.excludeIds ?? [])
    .map((id) => uuidOrNull(id, "exclude_id"))
    .filter((id): id is string => !!id);
  const { data, error } = await sb.rpc("task_match_search", {
    p_query: query.slice(0, 500),
    p_project_id: projectId,
    p_statuses: input.statuses && input.statuses.length ? input.statuses : null,
    p_recency_days: finiteOrNull(input.recencyDays),
    p_done_window_days: finiteOrNull(input.doneWindowDays) ?? TASK_MATCH_DONE_WINDOW_DAYS,
    p_exclude_ids: excludeIds.length ? excludeIds : null,
    p_owner_user_id: ownerUserId,
    p_limit: finiteOrNull(input.limit) ?? TASK_MATCH_DEFAULT_LIMIT,
    p_min_similarity: finiteOrNull(input.minSimilarity) ?? TASK_MATCH_MIN_SIMILARITY,
  });
  if (error) {
    throw new Error(`task_match_search: ${error.message}`);
  }
  if (!Array.isArray(data)) return [];
  const hits: TaskDuplicateHit[] = [];
  for (const row of data) {
    const hit = mapHit(row);
    if (hit) hits.push(hit);
  }
  return hits;
}
