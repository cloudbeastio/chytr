/**
 * Org Structure page types — shape of `cockpit_org_structure()` (§G.6 / W3a+W3b).
 * Spec: (internal design doc) §G.6
 * W3b (T#######): default_runtime | dispatch_mode | mode_source | scheduled | config_warnings
 */

export type OrgStructureCounts = {
  open: number;
  scheduled: number;
  stuck: number;
  /** T#######: QA stage (was `verify`); optional until cockpit_org_structure counts it. */
  qa?: number;
  review: number;
  /** Outbound only — NEVER summed into open (§G.6 no-double-count). */
  dispatched: number;
};

export type OrgStructureSkill = {
  id: string;
  slug: string | null;
  title: string | null;
};

export type OrgStructureRuntime = {
  id: string;
  name: string | null;
  /** ops.agent_runtimes.runtime — cursor_automation / claude_ccr / … */
  runtime: string | null;
};

export type OrgStructureScheduledJob = {
  name: string | null;
  schedule_cron: string | null;
  enabled: boolean;
  command: string | null;
};

export type OrgStructureConfigWarning = {
  code: string;
  message: string;
};

export type OrgStructureProject = {
  id: string;
  slug: string | null;
  name: string | null;
  project_type: string | null;
  parent_id: string | null;
  owner_user_id: string | null;
  unowned: boolean;
  status?: string | null;
  counts: OrgStructureCounts;
  skills: OrgStructureSkill[];
  /** parent_id IS NULL AND project_type <> 'root' — Unassigned lane. */
  unassigned: boolean;
  /** Bound default agent, or null when unbound (render as explicit gap). */
  default_runtime?: OrgStructureRuntime | null;
  /** Declared projects.dispatch_mode — null = undeclared. */
  dispatch_mode?: "instant" | "drain" | null;
  /** Effective mode from project_dispatch_route (may be derived). */
  mode?: "instant" | "drain" | null;
  /** declared | derived | none — never render derived as if declared. */
  mode_source?: "declared" | "derived" | "none" | null;
  /** ops.job_definitions for this project_id (enabled + disabled). */
  scheduled?: OrgStructureScheduledJob[];
  /** Misconfig flags (enabled-job-no-runtime, drain-vs-task_drain_disabled). */
  config_warnings?: OrgStructureConfigWarning[];
};

export type OrgStructureRoot = {
  id: string;
  slug: string | null;
  name: string | null;
  project_type: string | null;
} | null;

export type OrgStructureDegraded = {
  scheduled: boolean;
  dispatched: boolean;
  skills: boolean;
};

export type OrgStructurePayload = {
  ok: boolean;
  root: OrgStructureRoot;
  projects: OrgStructureProject[];
  degraded?: OrgStructureDegraded;
};

export const ZERO_ORG_COUNTS: OrgStructureCounts = {
  open: 0,
  scheduled: 0,
  stuck: 0,
  qa: 0,
  review: 0,
  dispatched: 0,
};
