/**
 * Chytr join-key helpers (runtime run id ↔ agent_logs.conversation_id).
 * Used by work_set_session to return a ready-to-write .chytr/correlation.json blob.
 */

export type ChytrCbmain = {
  runtime_run_id: string;
  work_item_id?: string | null;
  work_item_short_id?: string | null;
  task_id?: string | null;
  task_short_id?: string | null;
  project_id?: string | null;
  source_kind?: string | null;
  source_ref?: string | null;
  repo?: string | null;
  branch?: string | null;
  session_url?: string | null;
  lane?: string | null;
};

/** Parse bc-… / session_… out of a session URL (or bare id). */
export function parseRuntimeRunId(sessionUrlOrId: string | null | undefined): string | null {
  if (!sessionUrlOrId) return null;
  const s = sessionUrlOrId.trim();
  if (!s) return null;
  const bc = s.match(/\b(bc-[0-9a-fA-F-]{8,})\b/);
  if (bc?.[1]) return bc[1];
  const sess = s.match(/\b(session_[A-Za-z0-9]+)\b/);
  if (sess?.[1]) return sess[1];
  if (/^(bc-|session_)/.test(s)) return s;
  return null;
}

export function buildChytrCorrelationFile(opts: {
  runtimeRunId: string;
  workItemId: string;
  shortId?: string | null;
  projectId?: string | null;
  sourceKind?: string | null;
  sourceRef?: string | null;
  repo?: string | null;
  branch?: string | null;
  sessionUrl?: string | null;
  lane?: string | null;
}): { runtime_run_id: string; cbmain: ChytrCbmain; write_path: string; write_json: string } {
  const cbmain: ChytrCbmain = {
    runtime_run_id: opts.runtimeRunId,
    work_item_id: opts.workItemId,
    work_item_short_id: opts.shortId ?? null,
    project_id: opts.projectId ?? null,
    source_kind: opts.sourceKind ?? null,
    source_ref: opts.sourceRef ?? null,
    repo: opts.repo ?? null,
    branch: opts.branch ?? null,
    session_url: opts.sessionUrl ?? null,
    lane: opts.lane ?? null,
  };
  const file = { runtime_run_id: opts.runtimeRunId, cbmain };
  return {
    runtime_run_id: opts.runtimeRunId,
    cbmain,
    write_path: ".chytr/correlation.json",
    write_json: JSON.stringify(file),
  };
}
