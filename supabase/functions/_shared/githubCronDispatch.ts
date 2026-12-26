// T####### — DB-side trigger for this repo's scheduled GitHub workflows.
//
// GitHub was starving the repo's `schedule:` events: qa-env-liveness ("7 * * * *") ran once
// in 20 hours after it reached main, and auto-merge-routine ("*/15 * * * *") started only every
// 5-10 hours. pg_cron is the clock now ((internal spec) "The Job Layer": the DB ticks are the
// scheduler). It calls the `github-cron-dispatch` Edge Function, which sends a
// `repository_dispatch` event; the workflows listen for `repository_dispatch: types: [<name>]`
// and keep their `schedule:` as a fallback.
//
// Why repository_dispatch and not workflow_dispatch: the GitHub App installation token is the
// only GitHub credential the Edge layer holds. It already merges PRs (contents: write), and
// repository_dispatch needs exactly contents: write. workflow_dispatch needs actions: write,
// which the App has not been shown to have.
//
// Import-free so tests/github-cron-dispatch.test.mjs can run it under plain Node.

/** event_type → the workflow file it wakes. The allowlist: nothing else can be dispatched. */
export const DISPATCH_EVENTS: Readonly<Record<string, string>> = Object.freeze({
  "qa-env-liveness": ".github/workflows/qa-env-liveness.yml",
  "auto-merge-routine": ".github/workflows/auto-merge-routine.yml",
});

export type DispatchRequest =
  | { ok: true; eventType: string }
  | { ok: false; error: string };

export function parseDispatchRequest(body: unknown): DispatchRequest {
  if (!body || typeof body !== "object") return { ok: false, error: "body_required" };
  const raw = (body as Record<string, unknown>).event_type;
  if (typeof raw !== "string" || !raw.trim()) return { ok: false, error: "event_type_required" };
  const eventType = raw.trim();
  if (!Object.prototype.hasOwnProperty.call(DISPATCH_EVENTS, eventType)) {
    return { ok: false, error: `event_type_not_allowed:${eventType.slice(0, 64)}` };
  }
  return { ok: true, eventType };
}

/** POST /repos/{owner}/{repo}/dispatches path + body. */
export function dispatchCall(owner: string, repo: string, eventType: string, nowIso: string) {
  return {
    path: `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/dispatches`,
    body: {
      event_type: eventType,
      client_payload: { source: "pg_cron", requested_at: nowIso },
    },
  };
}

export type DispatchOutcome = { ok: boolean; status: number; error: string | null; skipped?: string };

/**
 * Events that only need to run when there is work. auto-merge-routine has nothing to do without
 * an open `routine` PR, and every Actions run bills at least a minute — so the dispatcher asks
 * GitHub first (issues API: one page, label filter; PRs are issues there) and skips otherwise.
 * qa-env-liveness has no precondition: its silence IS the alarm, so it always runs.
 */
export const DISPATCH_PRECONDITION: Readonly<Record<string, { label: string } | undefined>> = Object.freeze({
  "auto-merge-routine": { label: "routine" },
});

export function openLabeledPrsPath(owner: string, repo: string, label: string): string {
  return `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues?state=open&labels=${encodeURIComponent(label)}&per_page=100`;
}

/** Count open, non-draft PRs in an issues-API page. Unreadable input counts as "has work" (fail open: dispatch). */
export function countOpenPrs(json: unknown): number | null {
  if (!Array.isArray(json)) return null;
  return json.filter((i) => i && typeof i === "object" && (i as Record<string, unknown>).pull_request && !(i as Record<string, unknown>).draft).length;
}

/** GitHub answers 204 No Content on success; anything else is a failure, recorded verbatim. */
export function interpretDispatchResponse(status: number, text: string): DispatchOutcome {
  if (status === 204 || status === 200) return { ok: true, status, error: null };
  const detail = (text || "").replace(/\s+/g, " ").trim().slice(0, 400);
  return { ok: false, status, error: `github_dispatch_${status}${detail ? ":" + detail : ""}` };
}
