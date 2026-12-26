/**
 * Project cleanup affordances (rollout 7c-0c) — the client/server-shared shapes
 * for merge / delete / undo / convert-to-task.
 *
 * Spec: (internal design doc)
 * §8.4.2 (delete and merge), §8.4.1 (the surface these mount on), D19, D20, D24.
 * DB layer: migration 20260807010000_project_cleanup_tools (PR #477).
 *
 * Every type here mirrors a receipt an RPC already returns. Nothing in this file
 * decides anything — the eligibility gates, the refusals and the child
 * enumeration all live in the database, and the UI's job is to quote them.
 */

/* ------------------------------------------------------------------ *
 * Child counts — the registry-driven enumeration
 * ------------------------------------------------------------------ */

/**
 * One row of `public.entity_merge_child_registry` where `record_table =
 * 'projects'`, joined to its live count.
 *
 * This is the source the confirm dialogs quote, NOT `project_child_counts`.
 * `project_child_counts` returns six fixed counts; the registry carries ten
 * active projects rows, and the four it omits (`activities`,
 * `ops.job_definitions`, `file_links`, `mentions`) are real children a merge
 * really moves. Quoting the narrower set would under-report. See
 * `reconcileNarrowCounts` below for the mapping between them, which is checked
 * rather than assumed.
 */
import {
  activeDomainOptionsIn,
  allDomainOptionsIn,
  type DomainRow,
} from "@/lib/domains";

export type ProjectChildRow = {
  /** `entity_merge_child_registry.receipt_key` — the key in the counts jsonb. */
  key: string;
  /** Human label for the dialog. */
  label: string;
  /** `child_schema`.`child_table`, e.g. `ops.work_items`. */
  table: string;
  /** The FK/polymorphic id column the reparent rewrites. */
  id_column: string;
  /** Polymorphic discriminator, when the child table has one. */
  type_column: string | null;
  /** The literal that discriminator must equal — `projects` vs `project` (E28). */
  type_literal: string | null;
  /** Whether a non-zero count here refuses `project_delete` (D20). */
  blocks_delete: boolean;
  count: number;
  /**
   * Non-null when `entity_merge_child_counts` could not count this table.
   * An uncountable child is NOT a zero child — `project_delete` refuses with
   * `child_count_unavailable` rather than deleting on a count that never ran.
   */
  error: string | null;
};

export type ProjectChildCountsPayload = {
  ok: true;
  project_id: string;
  /** Every active registry row, counted. Total across all of them. */
  rows: ProjectChildRow[];
  total: number;
  /** The subset with `blocks_delete = true`, and its total — the delete gate's view. */
  blocking_total: number;
  /** Raw `entity_merge_child_counts('projects', id, false)` receipt, verbatim. */
  registry_counts: Record<string, unknown>;
  /** Raw `entity_merge_child_counts('projects', id, true)` receipt, verbatim. */
  registry_blocking_counts: Record<string, unknown>;
  /** Raw `project_child_counts(id)` row, verbatim — the narrower set. */
  narrow_counts: NarrowChildCounts | null;
  /** Per-key diff of the two sources, computed not asserted. */
  reconciliation: CountReconciliation;
};

/** `public.project_child_counts` — the six-count set 7c-0a's health block uses. */
export type NarrowChildCounts = {
  c_tasks: number;
  c_work_items: number;
  c_notes: number;
  c_activities: number;
  c_field_history: number;
  c_scorecards: number;
  has_sow: boolean;
};

export type CountReconciliation = {
  /** Registry receipt_keys the narrow set has no column for. */
  registry_only: { key: string; count: number }[];
  /** Rows where both sources have a value and the values differ. */
  mismatched: { key: string; registry: number; narrow: number }[];
  agrees: boolean;
  note: string;
};

/**
 * How each `project_child_counts` column maps onto a registry receipt_key.
 *
 * The one non-obvious pair is `c_activities` → `activity_links`: the narrow
 * count is of `activity_project_links`, NOT of `activities.project_id`, which
 * the registry counts separately under `activities`. Mapping it to `activities`
 * would manufacture a mismatch on every project that has activity links.
 */
export const NARROW_TO_REGISTRY_KEY: Record<
  Exclude<keyof NarrowChildCounts, "has_sow">,
  string
> = {
  c_tasks: "tasks",
  c_work_items: "work_items",
  c_notes: "entity_notes",
  c_activities: "activity_links",
  c_field_history: "field_history",
  c_scorecards: "entity_scorecards",
};

/** Labels for the registry receipt_keys, for the dialogs. Unknown keys fall
 * back to the key itself — a registry row added later still renders. */
export const CHILD_KEY_LABELS: Record<string, string> = {
  tasks: "Tasks",
  work_items: "Work items",
  entity_notes: "Notes",
  activities: "Activities (owned)",
  activity_links: "Activity links",
  field_history: "Field history",
  entity_scorecards: "Scorecards",
  file_links: "File links",
  mentions: "Mentions",
  job_definitions: "Job definitions",
  search_entity_alias_log: "Search alias log",
};

export function childKeyLabel(key: string): string {
  return CHILD_KEY_LABELS[key] ?? key;
}

/**
 * Compare the registry counts against `project_child_counts`, per key.
 *
 * Returns the diff rather than throwing: the known narrowness (registry-only
 * keys) is expected and is reported as `registry_only`, while a genuine
 * per-key disagreement on a shared key lands in `mismatched` and is surfaced in
 * the UI — that is the case the build task says to stop on, and it must be
 * visible rather than silently smoothed over.
 */
export function reconcileNarrowCounts(
  registry: Record<string, unknown>,
  narrow: NarrowChildCounts | null,
): CountReconciliation {
  const num = (v: unknown): number =>
    typeof v === "number" ? v : Number.parseInt(String(v ?? 0), 10) || 0;

  const mapped = new Set(Object.values(NARROW_TO_REGISTRY_KEY));
  const registry_only = Object.entries(registry)
    .filter(([k]) => k !== "_total" && !k.endsWith("_error") && !mapped.has(k))
    .map(([key, v]) => ({ key, count: num(v) }))
    .filter((r) => r.count > 0);

  const mismatched: CountReconciliation["mismatched"] = [];
  if (narrow) {
    for (const [narrowKey, regKey] of Object.entries(NARROW_TO_REGISTRY_KEY)) {
      const n = num(narrow[narrowKey as keyof NarrowChildCounts]);
      const r = num(registry[regKey]);
      if (n !== r) mismatched.push({ key: regKey, registry: r, narrow: n });
    }
  }

  return {
    registry_only,
    mismatched,
    agrees: mismatched.length === 0,
    note:
      mismatched.length > 0
        ? "project_child_counts and the registry disagree on a shared key — the dialog quotes the registry (the source the RPCs reparent from); the divergence is reported, not reconciled."
        : registry_only.length > 0
          ? "project_child_counts is a strict subset: it has no column for the registry keys listed in registry_only, so the health block under-reports what a merge moves. The dialog quotes the registry."
          : "The two sources agree on every shared key.",
  };
}

/* ------------------------------------------------------------------ *
 * Receipts — quoted verbatim, never paraphrased
 * ------------------------------------------------------------------ */

/** `public.project_delete` — ok:true, or ok:false with the per-table counts. */
export type ProjectDeleteReceipt =
  | {
      ok: true;
      project_id: string;
      name: string | null;
      slug: string | null;
      prior_status: string | null;
      status: "cancelled";
      log_id: string;
      child_counts: Record<string, unknown>;
      actor: string;
      reversible_with: string;
    }
  | {
      ok: false;
      reason: "has_children" | "child_count_unavailable" | "already_soft_deleted";
      project_id: string;
      child_counts?: Record<string, unknown>;
      log_id?: string;
      message: string;
    };

/** `public.project_delete_undo`. */
export type ProjectUndoReceipt =
  | {
      ok: true;
      project_id: string;
      name: string | null;
      restored_status: string | null;
      log_id: string;
      actor: string;
    }
  | { ok: false; reason: "not_soft_deleted"; project_id: string; message: string };

/** `public.project_convert_to_task`. Its three refusals RAISE rather than
 * returning ok:false, so they arrive as an error string, not this shape. */
export type ProjectConvertReceipt = {
  ok: true;
  task_id: string;
  task_status: "backlog";
  source_project_id: string;
  source_name: string | null;
  source_slug: string | null;
  target_project_id: string;
  reparent: Record<string, unknown>;
  soft_delete: Record<string, unknown>;
  actor: string;
  /** The status the source landed on (the operator, 2026-08-10 — `project_convert_to_task_v2`). */
  final_status?: string;
  /** The `project_delete_log` row closed when `final_status` is not `cancelled`. */
  delete_log_closed?: string | null;
  /** Whether the source is still sitting in the soft-deleted state. */
  soft_deleted?: boolean;
};

/**
 * The statuses a converted source project may be left on (the operator, 2026-08-10:
 * *"set status (dropdown) to projects that converted to tasks under another
 * project"*). Subset of `projects_status_check` — `stuck` is omitted (a
 * conversion is a deliberate close-out, not a blocked state).
 *
 * `cancelled` stays the default and the recommended answer — it is what
 * conversion has always done, and the ONLY one that leaves the source
 * soft-deleted and therefore undoable through `project_delete_undo`. Any other
 * choice closes the delete-log row, so the conversion's project half stops
 * being reversible (the task is never retracted either way). The picker says so.
 */
export const CONVERT_FINAL_STATUSES = [
  "cancelled",
  "completed",
  "paused",
  "active",
] as const;

export type ConvertFinalStatus = (typeof CONVERT_FINAL_STATUSES)[number];

export const CONVERT_FINAL_STATUS_DEFAULT: ConvertFinalStatus = "cancelled";

/** One line per choice, so the dropdown explains the consequence in place. */
export const CONVERT_FINAL_STATUS_HINT: Record<ConvertFinalStatus, string> = {
  cancelled:
    "Soft-deleted and hidden from the Projects list. Reversible — Undo restores it.",
  completed:
    "Stays visible as finished work. The conversion's project half is no longer undoable.",
  paused:
    "Stays visible as on-hold. The conversion's project half is no longer undoable.",
  active:
    "Stays visible as live. Rarely right — the work moved to a task under another project.",
};

/** The open `public.project_delete_log` row for a soft-deleted project — what
 * the culled-state banner renders, and what makes the soft delete reversible
 * from the drawer rather than only from SQL (D24). */
export type ProjectCullState = {
  log_id: string;
  prior_status: string | null;
  reason: string | null;
  deleted_by: string | null;
  deleted_at: string;
  child_counts: Record<string, unknown>;
} | null;

/* ------------------------------------------------------------------ *
 * Merge — approval path only
 * ------------------------------------------------------------------ */

/**
 * The receipt of MINTING a merge card. Note what it is not: a merge result.
 *
 * `execute_entity_merge`'s first parameter is `p_approval_id` — it is the
 * executor behind an approved `graph_entity_merge` card, not a button endpoint.
 * Never-auto-merge is a hard invariant ((internal spec) "Entity Resolution &
 * Aliases"; (internal agent config) common rule 4) and a projects merge is
 * irreversible: the loser row is DELETED after reparent, because projects have
 * no `canonical_*_id` to tombstone into (PR #477). So the drawer mints a
 * PENDING card and stops. the operator's approve-click is what executes.
 */
export type ProjectMergeMintReceipt = {
  ok: true;
  minted: true;
  approval_id: string;
  item_type: "graph_entity_merge";
  status: "pending";
  winner: { id: string; name: string | null };
  loser: { id: string; name: string | null };
  child_counts: Record<string, unknown>;
};

/**
 * What approving the minted card actually does — stated on the card and in the
 * dialog, because this is the one action in the drawer that cannot be undone.
 *
 * History worth keeping: when 7c-0c was first built, approving a projects merge
 * card did NOTHING. `execute_entity_merge` had been allow-listed for `projects`
 * in 7c-0b, but `approvals_on_approve_dispatch_trg`'s `entity_merge` branch —
 * the only thing that calls it on the pending→approved flip — still gated
 * `record_table` to `contacts|accounts`, and every branch of that dispatcher
 * runs inside `EXCEPTION WHEN OTHERS`, so the raise was folded into
 * `on_approve_result` and the card read `approved` having merged nothing.
 *
 * That was fail-safe but silent. It is **fixed** in migration
 * `20260807034713_entity_merge_projects_executor_gate` (the operator, 2026-08-07: do it
 * as part of this PR), which widens the dispatcher gate and the contract's
 * declared enum in lockstep with the executor. So approval now executes for
 * real — which is exactly why the warning below is the load-bearing one.
 */
export const PROJECT_MERGE_APPROVAL_EFFECT =
  "Approving this card EXECUTES the merge: every child row is reparented onto the winner and the losing project row is then deleted. There is no undo and no confirmation step after the approve-click.";

/** Rendered on the card and in the dialog. A projects merge cannot be undone. */
export const PROJECT_MERGE_IRREVERSIBILITY_WARNING =
  "IRREVERSIBLE. A projects merge reparents every child row onto the winner and then DELETES the loser project — projects have no canonical_project_id to tombstone into, so there is nothing to reverse from. Unlike delete, there is no undo.";

/* ------------------------------------------------------------------ *
 * Convert
 * ------------------------------------------------------------------ */

/** What the confirm dialog must state before a convert, from PR #477. */
export const PROJECT_CONVERT_CAVEATS = [
  "The minted task lands in BACKLOG, never todo — a conversion is a filing decision, not an approval to start work (Agent Rule 9).",
  "Children RE-HOME TO THE TARGET PROJECT, not to the task: nothing in the graph can be parented to a task (entity_notes.entity_table is CHECK-constrained to contacts|accounts|deals|projects, and the link tables FK projects(id)).",
  "Convert is REVERSIBLE IN ITS DELETE HALF ONLY. Undo restores the source project, but the children stay on the target and the minted task is not retracted.",
] as const;

/**
 * Task domains are DATA now (public.domains catalog, D5/D6 of
 * (internal design doc)). Callers pass
 * the catalog (useDomains().domains on the client, listDomains(sb) on the
 * server). Archived values stay valid DB values; they are just not offered
 * when setting a NEW domain.
 */
export function taskDomainValues(catalog: readonly DomainRow[]): string[] {
  return allDomainOptionsIn(catalog);
}

/** What a domain picker offers: active values, plus `current` (even if archived) so editing never silently drops it. */
export function taskDomainWriteOptions(
  catalog: readonly DomainRow[],
  current?: string | null,
): string[] {
  return activeDomainOptionsIn(catalog, current);
}

/** `project_convert_to_task` refuses anything outside [1,5]. */
export const CONVERT_PRIORITY_MIN = 1;
export const CONVERT_PRIORITY_MAX = 5;
export const CONVERT_PRIORITY_DEFAULT = 3;
