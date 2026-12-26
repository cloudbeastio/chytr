// Goose chat anywhere (T#######): shared contracts. Source of truth:
// (internal design doc) §7.2. Change both together.
import type React from "react";

export type GooseContextRef =
  | { kind: "record"; table: string; id: string; label?: string }
  | { kind: "route"; route: string; label?: string; capability_key?: string; desk_id?: string };
export type GooseSurface = "page" | "drawer" | "approval" | "task_card" | "voice";
export type GooseThreadStatus = "in_progress" | "needs_input" | "completed" | "failed" | "cancelled";
export type GooseStatusReason =
  | "held:concurrency" | "held:daily_budget" | "stalled" | "limit:tokens" | "limit:run_time"
  | "lease_lost" | "retries_exhausted" | "actor_inactive" | "no_status_set" | (string & {});
export type GooseBarForm = "page" | "drawer";
export type GooseBarMode = "composer" | "docked" | "open" | "expanded" | "talk";
export type GooseEntryMode = "chat" | "talk";
export type GooseDomain = "CB" | "LD" | "shared" | "Home" | "Partnerco" | (string & {});

export interface GooseChatRequest {
  client_msg_id: string;              // uuid v4
  text: string;                       // ≤ 4000
  context: GooseContextRef;
  surface: GooseSurface;
  approval_id?: string;
  extra_context?: GooseContextRef[];
  attachments?: { file_id: string; mime: string; name: string }[];
}
export interface GooseCitation { n: number; table: string; id: string; label: string; domain: GooseDomain | null }
export type GooseShowKey = "deals" | "accounts" | "contacts" | "tasks" | "approvals" | "activities" | "campaigns" | "projects";
export interface GooseShowPayload { key: GooseShowKey; filters: Record<string, string | number | boolean | string[]>;
  record_refs?: { table: string; id: string }[]; title?: string }
export interface GooseProposalCard {
  proposal_id: string; title: string; description: string; project_id: string | null; project_label?: string;
  domain: GooseDomain | null; links: { link_type: string; link_id: string; label?: string }[];
  source_thread_id: string | null; status: "proposed" | "created" | "dismissed";
  created_task?: { id: string; short_id: string }; links_dropped?: number;
}
export interface GooseThreadRef { thread_id: string; title: string; status: GooseThreadStatus; reason?: GooseStatusReason }
export interface GooseMemoryPart { memory_id: string; content: string; domain: GooseDomain; status: "pending" | "kept" }
export type GooseDataParts = {
  citation: GooseCitation;
  show: GooseShowPayload;
  proposal: GooseProposalCard;
  thread: GooseThreadRef;
  memory: GooseMemoryPart;
  fallback: { reason: string; results: { table: string; id: string; label: string; snippet?: string }[] };
  status: { thread_id: string; status: GooseThreadStatus; reason?: GooseStatusReason };
};
export interface GooseMessageRow {
  id: string; thread_id: string; role: "user" | "assistant" | "system";
  kind: "text" | "voice" | "result_card" | "task_proposal" | "status_change" | "spin_off" | "context_copy"
      | "approval_note" | "error" | "fallback" | "progress";
  content: string; parts: unknown[]; surface: GooseSurface | "runner" | null;
  context: GooseContextRef | null; domain: GooseDomain | null; created_at: string; interrupted: boolean;
}
export interface GooseApprovalCard { approval_id: string; item_type: string; title: string; summary: string | null;
  created_at: string; task_ids: string[]; context: GooseContextRef | null; relevance: number }
export interface GooseStatusSummary {
  needs_input: GooseThreadRef[]; in_progress: GooseThreadRef[]; completed_recent: GooseThreadRef[];
  failed: GooseThreadRef[]; approvals_pending: number; proposals_open: number; memory_pending: number;
  stuck_records: { table: string; id: string; label: string; worst: "needs_input" | "failed" | "stalled" }[];
}
export interface GooseRecordFlag { table: string; id: string; needs_input: number; failed: number; stalled: number; proposals_open: number }
export interface GooseBarProps { form: GooseBarForm; context: GooseContextRef; initialMode?: GooseEntryMode;
  quickPrompts?: string[]; inert?: boolean; headerSelector?: string }
export interface ApprovalAskProps { approval: { id: string; item_type: string; title: string };
  open: boolean; onToggle(): void; talking: boolean; onTalkToggle(): void }
export interface GooseTalkProps { context: GooseContextRef; surface: "drawer" | "approval" | "task_card" | "page";
  approvalId?: string; onEnd(): void }      // read-only: no verdict tools on any surface (M4)
export interface GooseVoiceTurn { client_msg_id: string; role: "user" | "assistant"; text: string;
  context: GooseContextRef; surface: GooseSurface; seconds: number }
// W0 extraction (components/approvals/ApprovalActionRow.tsx):
export interface ApprovalActionRowProps { approval: { id: string; item_type: string; status: string;
  metadata?: Record<string, unknown> }; onDone?: (status: string) => void; compact?: boolean; trailing?: React.ReactNode }
// EntityDrawer.openEntity opts (Shell lane):
export interface OpenEntityOpts { replace?: boolean; goose?: GooseEntryMode }
