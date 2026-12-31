/**
 * Pure builder for the ops-dispatch HTTP request to a bound runtime.
 *
 * Extracted out of index.ts (2026-08-04, universal work-ticket pre-mint build —
 * task 00000000-0000-4000-a000-4169bb51da89) so the work_items resolution logic
 * can be unit-tested under plain Node without the Deno runtime index.ts
 * requires (jsr/npm module specifiers, top-level Deno env access) — same
 * convention as ../ops-heartbeat/cronSchedule.ts. Kept import-free except for
 * the (also pure, also import-free) ./wakeText.ts sibling.
 */

import { buildWakeText, type WakeJob } from "./wakeText.ts";
import { bounceFromBrief, checkinForKind, checkinKindFor, MESSAGE_WORK_ITEM_KIND, messagesFromBrief, preambleForKind } from "./wakeText.ts";

export const ANTHROPIC_VERSION = "2023-06-01";
export const ANTHROPIC_CCR_BETA = "experimental-cc-routine-2026-04-01";

export function isClaudeRuntime(runtimeType: string | null | undefined): boolean {
  return runtimeType === "claude_ccr" || runtimeType === "claude_ccma";
}

/** CCR fire URL must end with /fire — Agents tab often stores the trigger root. */
export function normalizeEndpointUrl(url: string, runtimeType: string | null): string {
  const trimmed = url.trim().replace(/\/+$/, "");
  if (!isClaudeRuntime(runtimeType)) return trimmed;
  if (trimmed.endsWith("/fire")) return trimmed;
  return `${trimmed}/fire`;
}

/**
 * Build the outbound headers + body for a runtime wake.
 *
 * `callBody.work_items` (universal work-ticket spine, 2026-08-04): an optional
 * map of job_name -> work_item_id, pre-minted by ops-heartbeat for every bound
 * job in this wake (public.ops_spawn_job_work_item, one ticket per job's
 * occurrence slot) BEFORE dispatch. This is distinct from `callBody.work_item_id`
 * — the older per-note single-ticket dispatch (2026-07-29) for the ONE job this
 * call directly targets (e.g. meeting-ingest-note). Both can be present at once
 * for a multi-job wake; the dispatched job's own single id wins over the map
 * entry for that same job name (it is the more specific ticket — e.g. it may
 * carry source_kind/source_ref the generic job-slot ticket does not).
 */
export function buildDispatchRequest(
  runtimeType: string | null,
  token: string,
  callBody: Record<string, unknown>,
  jobCommands?: Map<string, string>,
  /** Self-hosted installs: the finished text from pickupText.ts, sent instead of the fleet's wake text. */
  pickupText?: string | null,
): { headers: Record<string, string>; body: string } {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
  };
  const boundJobs = Array.isArray(callBody.bound_jobs)
    ? (callBody.bound_jobs as unknown[]).map(String)
    : [];
  if (isClaudeRuntime(runtimeType)) {
    headers["anthropic-version"] = ANTHROPIC_VERSION;
    headers["anthropic-beta"] = ANTHROPIC_CCR_BETA;
    if (pickupText) return { headers, body: JSON.stringify({ text: pickupText }) };
    // CCR /fire accepts freeform `text` only (not arbitrary JSON fields), so the
    // per-job command has to be rendered into the text — see wakeText.ts.
    const names = boundJobs.length ? boundJobs : [String(callBody.job_name ?? "")];
    const dispatchedName = String(callBody.job_name ?? "");
    const dispatchedCommand = typeof callBody.command === "string"
      ? callBody.command
      : null;
    // Per-note dispatch (2026-07-29): attach the callBody's work_item_id (and
    // its source_kind/source_ref, resolved by the caller of buildDispatchRequest)
    // ONLY to the dispatched job — other bound jobs the routine may run don't
    // inherit this claim ticket.
    const dispatchedWorkItemId = callBody.work_item_id != null
      ? String(callBody.work_item_id) : null;
    const dispatchedSourceKind = (callBody as { source_kind?: unknown }).source_kind != null
      ? String((callBody as { source_kind?: unknown }).source_kind) : null;
    const dispatchedSourceRef = (callBody as { source_ref?: unknown }).source_ref != null
      ? String((callBody as { source_ref?: unknown }).source_ref) : null;
    // Universal work-ticket spine (2026-08-04): the per-job ticket map minted by
    // ops-heartbeat before this dispatch. Every OTHER bound job in this wake
    // (i.e. not the single directly-dispatched job above) gets its pre-minted
    // slot ticket from here, if one was minted for it.
    const workItemsMap: Record<string, string> =
      callBody.work_items && typeof callBody.work_items === "object"
        ? (callBody.work_items as Record<string, string>)
        : {};
    // Claim nonce (T####### P1): rides ONLY on the singly-dispatched job's line.
    const claimNonce = typeof callBody.claim_nonce === "string" && callBody.claim_nonce
      ? callBody.claim_nonce
      : null;
    const jobs: WakeJob[] = names.map((name) => {
      const isDispatched = name === dispatchedName;
      const mappedWorkItemId = workItemsMap[name] ?? null;
      return {
        name,
        command: (isDispatched ? dispatchedCommand : null) ??
          jobCommands?.get(name) ?? null,
        // Dispatched-job single id wins over the map for the same job name.
        workItemId: isDispatched
          ? (dispatchedWorkItemId ?? mappedWorkItemId)
          : mappedWorkItemId,
        // source_kind/source_ref stay resolved (a DB lookup, done by the
        // caller) only for the single per-note dispatched job — resolving
        // them for every job in the work_items map would be an N+1 lookup
        // per bound job on every tick. A multi-job-map ticket carries only
        // its id; the agent's work_clock_in / task_claim_work_item derives
        // kind/ref from the ops.work_items row itself.
        sourceKind: isDispatched ? dispatchedSourceKind : null,
        sourceRef: isDispatched ? dispatchedSourceRef : null,
        routineCommand: isDispatched && typeof callBody.routine_command === "string"
          ? callBody.routine_command
          : null,
        taskId: isDispatched && typeof callBody.task_id === "string"
          ? callBody.task_id
          : null,
        claimNonce: isDispatched && dispatchedWorkItemId ? claimNonce : null,
        workItemKind: isDispatched && typeof callBody.work_item_kind === "string"
          ? callBody.work_item_kind
          : null,
        checkinKind: isDispatched && typeof callBody.checkin_kind === "string"
          ? callBody.checkin_kind
          : null,
        // T#######: the fix brief of a bounced task rides on its own job line.
        bounce: isDispatched && dispatchedWorkItemId ? bounceFromBrief(callBody.bounce_brief) : null,
        // T#######: messages from the work item's brief (any kind).
        messages: isDispatched && dispatchedWorkItemId
          ? messagesFromBrief({ messages: callBody.wake_messages })
          : null,
      };
    });
    const text = buildWakeText({
      runtimeId: String(callBody.runtime_id ?? ""),
      runtimeName: String(callBody.runtime_name ?? ""),
      tickAt: String(callBody.tick_at ?? ""),
      // Work-spine threading (W3-C): the dispatched job's project, so the
      // woken routine passes p_project_id/p_source_kind to work_clock_in.
      projectId: callBody.project_id != null ? String(callBody.project_id) : null,
      projectName: callBody.project_name != null ? String(callBody.project_name) : null,
      jobs,
    });
    return { headers, body: JSON.stringify({ text }) };
  }
  if (pickupText) {
    const { cbmain: _c, chytr_cbmain_json: _j, ...plain } = callBody;
    return { headers, body: JSON.stringify({ ...plain, instructions: pickupText }) };
  }
  // Non-Claude transports (Cursor Automation webhook kinds): the whole callBody is the
  // payload, so the nonce rides as callBody.claim_nonce + an explicit instruction.
  // No nonce → the legacy body, byte-identical to pre-P1.
  // T#######: a dispatched work item for a check-in kind also carries `instructions` (the
  // same preamble a Claude wake gets) and a `checkin` block — without these a webhook runtime
  // received a bare id and no way to know it had to claim and check in (39 qa-instant wakes
  // were dropped this way).
  const nonce = typeof callBody.claim_nonce === "string" && callBody.claim_nonce
    ? callBody.claim_nonce
    : null;
  const wakeKind = typeof callBody.checkin_kind === "string" && callBody.checkin_kind
    ? callBody.checkin_kind
    : typeof callBody.work_item_kind === "string" ? callBody.work_item_kind : null;
  const extra: Record<string, unknown> = {};
  if (callBody.work_item_id != null && checkinKindFor(wakeKind)) {
    extra.instructions = preambleForKind(wakeKind, { claim: !!nonce });
    extra.checkin = checkinForKind(wakeKind);
  }
  if (callBody.work_item_id != null && wakeKind === MESSAGE_WORK_ITEM_KIND) {
    extra.instructions = preambleForKind(wakeKind);
  }
  if (nonce) extra.claim_instruction = CLAIM_INSTRUCTION;
  if (Object.keys(extra).length) {
    return { headers, body: JSON.stringify({ ...callBody, ...extra }) };
  }
  return { headers, body: JSON.stringify(callBody) };
}

export const CLAIM_INSTRUCTION =
  "Call task_pickup with work_item_id and claim_nonce; keep the returned claim.secret; " +
  "never paste claim values into comments, PRs or Bus messages.";
