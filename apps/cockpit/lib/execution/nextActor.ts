/** Presentation helpers for server-computed next_actor / expected_steps (T####### A-ui). */

import type {
  BlockerRef,
  ExecSummary,
  NextActorRef,
  OriginKind,
  OriginRef,
  StartAuthorityRef,
} from "./types.ts";
import { ORIGIN_KINDS } from "./types.ts";

export function nextActorLabel(actor: NextActorRef | null): string {
  if (!actor) return "No one";
  const label = actor.label?.trim();
  if (label) return label;
  if (actor.kind === "system") return "System";
  if (actor.kind === "cos") return "Chief of Staff";
  return "Unknown";
}

export function nextActorReasonText(reason: string | undefined): string {
  if (!reason) return "";
  switch (reason) {
    case "qa":
      return "Waiting on QA";
    case "promotion":
      return "Needs promotion before work can start";
    case "no_eligible_route":
      return "No eligible route for this capability";
    case "disabled_default":
      return "The default route is disabled";
    case "final_review":
      return "Waiting on final review";
    case "reviewer_disabled":
      return "Final reviewer is disabled";
    case "self_review_refused":
      return "Final review cannot be self-approved";
    case "no_reviewer_bound":
      return "No final reviewer is bound";
    case "lease_sweep":
    case "stale_lease":
      return "Stale lease — system will reclaim the ticket";
    case "dependency":
      return "Blocked on a dependency";
    case "human_close":
      return "Waiting on human close";
    case "open_decision":
      return "Needs your decision";
    default:
      if (reason.startsWith("escalation_of:")) {
        return `Escalation for ${reason.slice("escalation_of:".length)}`;
      }
      if (reason.startsWith("hold:")) {
        return reason.slice("hold:".length).replace(/_/g, " ");
      }
      return reason.replace(/_/g, " ");
  }
}

export function nextActorAttentionLine(summary: ExecSummary): string {
  const na = summary.next_actor;
  if (!na) return "";
  const who = nextActorLabel(na);
  const why = nextActorReasonText(na.reason);
  return why ? `${who} — ${why}` : who;
}

/** Chain text: `next_actor → expected_steps` for drawer header (§4.4). */
export function nextActorChainText(summary: ExecSummary): string {
  const head = nextActorLabel(summary.next_actor);
  const steps = summary.expected_steps ?? [];
  if (!steps.length) return head;
  return `${head} → ${steps.join(" → ")}`;
}

export function waitingAgeMs(summary: ExecSummary, nowMs = Date.now()): number | null {
  const since = summary.blockers[0]?.since;
  if (since) {
    const t = Date.parse(since);
    if (!Number.isNaN(t)) return Math.max(0, nowMs - t);
  }
  const stageAt = summary.findings_latest?.at;
  if (stageAt) {
    const t = Date.parse(stageAt);
    if (!Number.isNaN(t)) return Math.max(0, nowMs - t);
  }
  const computed = summary.freshness?.computed_at;
  if (computed) {
    const t = Date.parse(computed);
    if (!Number.isNaN(t)) return Math.max(0, nowMs - t);
  }
  return null;
}

export function formatWaitingAge(summary: ExecSummary, nowMs = Date.now()): string {
  const ms = waitingAgeMs(summary, nowMs);
  if (ms === null) return "";
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours}h`;
  const days = Math.floor(hours / 24);
  return `${days}d`;
}

export function originKindWords(kind: OriginKind | string): string {
  switch (kind) {
    case "ad_hoc":
      return "Ad hoc task";
    case "goose_proposal":
      return "Goose proposal";
    case "wiki_proposal":
      return "Wiki proposal";
    case "human_instant":
      return "Created directly";
    case "workflow_run":
      return "Workflow run";
    case "workflow_step":
      return "Workflow step";
    case "trigger_action":
      return "Trigger action";
    case "routine_occurrence":
      return "Routine occurrence";
    case "routine_event":
      return "Routine event";
    case "scheduled_definition":
      return "Scheduled definition";
    case "scheduled_fire":
      return "Scheduled run";
    case "escalation":
      return "Escalation";
    case "system_relay":
      return "System relay";
    case "session_record":
      return "Session record";
    case "unattributed":
      return "Unattributed";
    case "legacy_unknown":
      return "Legacy (origin unknown)";
    default:
      return String(kind).replace(/_/g, " ");
  }
}

export function originInWords(origin: OriginRef): string {
  const words = originKindWords(origin.kind);
  if (!origin.declared && origin.kind === "unattributed") {
    return `${words} (not declared at creation)`;
  }
  if (origin.kind === "legacy_unknown") {
    return words;
  }
  if (!origin.verified) {
    return `${words} (unverified)`;
  }
  return words;
}

export function startAuthorityBasisWords(basis: string): string {
  switch (basis) {
    case "promotion_approved":
      return "Human promotion approved";
    case "promotion_missing":
      return "Promotion required before dispatch";
    case "human_created":
      return "Created by a signed-in human";
    case "workflow_run":
      return "Authorized workflow run";
    case "workflow_step":
      return "Authorized workflow step";
    case "parent_unapproved":
      return "Parent workflow not yet approved";
    case "trigger_action":
      return "Authorized trigger action";
    case "routine_occurrence":
      return "Routine occurrence";
    case "scheduled_fire":
      return "Scheduled fire";
    case "system_relay":
      return "System relay";
    case "session_record":
      return "Session record (already completed)";
    case "not_executable":
      return "Not executable until scheduled";
    case "human_override":
      return "Human override";
    default:
      if (basis.startsWith("escalation_of:")) {
        return `Escalation of ${basis.slice("escalation_of:".length)}`;
      }
      return basis.replace(/_/g, " ");
  }
}

export function startAuthorityInWords(sa: StartAuthorityRef): string {
  const basis = startAuthorityBasisWords(sa.basis);
  if (sa.authorized) return basis;
  return `Not authorized — ${basis}`;
}

export function blockerKindWords(blocker: BlockerRef): string {
  switch (blocker.kind) {
    case "dependency":
      return "Dependency";
    case "escalation":
      return "Escalation";
    case "route":
      return "Routing hold";
    case "final_review":
      return "Final review hold";
    case "start_authority":
      return "Start authority";
    default:
      return String(blocker.kind).replace(/_/g, " ");
  }
}

export function allOriginKindsForDisplay(): readonly OriginKind[] {
  return ORIGIN_KINDS;
}