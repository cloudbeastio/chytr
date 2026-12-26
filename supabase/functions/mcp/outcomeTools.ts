/**
 * MCP tools for engagement outcomes (T#######).
 *
 * An engagement outcome is the result committed to for one engagement (a deal
 * or a client project) -- see supabase/migrations/(earlier migration)
 * for the full schema, RLS, and (most importantly) the achieved-transition
 * gate this file must respect.
 *
 * FOUR TOOLS: outcome_create · outcome_update · outcome_confirm · outcomes_list
 *
 * The achieved transition is deliberately NOT reachable from outcome_update,
 * or from any direct field write here -- status='achieved' can only be set by
 * approving a human-only-class `approvals` card (item_type
 * 'engagement_outcome_achieve'), which outcome_confirm(action='achieve')
 * mints. This mirrors icp_propose_version's activation pattern (propose a
 * row, mint an approval, a human approves in Cockpit) rather than trying to
 * fake a CCO/Sales-Director identity check this schema has no way to make
 * real -- see the migration's judgment call (c) for the full reasoning. The
 * DB enforces this independently (engagement_outcomes_achieved_gate_trg +
 * approval_human_only_classes), so this is belt-and-suspenders, not the only
 * defense -- but rejecting it here gives a much friendlier error than a bare
 * check-constraint/insufficient_privilege exception.
 *
 * outcome_create / outcome_update use ctx.serviceSb (ordinary table writes,
 * same as icpTools.ts's icp_list/icp_propose_version/campaign_icp_set).
 * outcome_confirm's confirm/reject actions call the confirm_state_set() RPC
 * via ctx.sb (the RLS-respecting client) rather than serviceSb -- that
 * function does its own is_owner()/is_admin()/pat_has() check internally
 * against the CALLER's identity, and a serviceSb call would strip that
 * identity context, the same reasoning icpTools.ts's account_fit_score
 * documents for its own apply_field_write call.
 */
import type { SupabaseClient } from "npm:@supabase/supabase-js@2.49.1";
import { cockpitDeepLink } from "../_shared/cockpitLinks.ts";

export type OutcomeToolCtx = {
  args: Record<string, unknown>;
  patOwnerUserId: string | null;
  authUserId: string | null;
  serviceSb: SupabaseClient;
  sb: SupabaseClient;
};

export type OutcomeToolDef = {
  scopes: string[];
  description: string;
  inputSchema: Record<string, unknown>;
  run: (ctx: OutcomeToolCtx) => Promise<unknown>;
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const TYPES = [
  "go_live", "milestone_delivered", "contract_signed", "renewal_signed",
  "expansion_signed", "pilot_completed", "process_automated",
  "integration_shipped", "cost_savings_realized", "churn_prevented", "other",
] as const;

const STATUSES = ["proposed", "committed", "in_progress", "achieved", "missed", "dropped"] as const;
const OWNER_ROLES = ["CoS", "CRO", "COO", "CPO", "CCO"] as const;
const UNITS = ["percent", "hours", "usd_cents", "count", "days"] as const;
const SOURCES = ["suggested_by_ingest", "manual", "backfilled"] as const;

function ownerOf(ctx: OutcomeToolCtx): string | null {
  return ctx.patOwnerUserId ?? ctx.authUserId;
}

function str(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

function isUuid(v: string): boolean {
  return UUID_RE.test(v);
}

const OUTCOME_LIST_COLUMNS =
  "id, short_id, title, description, type, status, confirmed_state, suggested_by, suggested_at, " +
  "confirmed_by, confirmed_at, source, deal_id, project_id, account_id, owner_role, target_value, " +
  "actual_value, unit, target_date, achieved_at, source_activity_id, evidence_activity_id, " +
  "shareable_externally, created_at, updated_at";

function withLink(row: Record<string, unknown> | null): Record<string, unknown> | null {
  if (!row) return row;
  return { ...row, url: cockpitDeepLink("engagement_outcomes", row.id as string) };
}

/** Resolves account_id from an explicit arg, else from the deal's or project's own account_id. */
async function resolveAccountId(
  ctx: OutcomeToolCtx,
  explicit: string,
  dealId: string,
  projectId: string,
): Promise<string | null> {
  if (explicit) return explicit;
  if (dealId) {
    const { data } = await ctx.serviceSb.from("deals").select("account_id").eq("id", dealId).maybeSingle();
    if (data?.account_id) return data.account_id as string;
  }
  if (projectId) {
    const { data } = await ctx.serviceSb.from("projects").select("account_id").eq("id", projectId).maybeSingle();
    if (data?.account_id) return data.account_id as string;
  }
  return null;
}

export const OUTCOME_TOOLS: Record<string, OutcomeToolDef> = {
  outcomes_list: {
    scopes: ["engagement_outcomes:read"],
    description:
      "List engagement outcomes (committed results on a deal/project), newest-updated first. " +
      "Typed filters: status, confirmed_state, source, type, deal_id, project_id, account_id, " +
      "owner_role, shareable_externally.",
    inputSchema: {
      type: "object",
      properties: {
        status: { type: "string", enum: [...STATUSES] },
        confirmed_state: { type: "string", enum: ["suggested", "confirmed", "rejected"] },
        source: { type: "string", enum: [...SOURCES] },
        type: { type: "string", enum: [...TYPES] },
        deal_id: { type: "string" },
        project_id: { type: "string" },
        account_id: { type: "string" },
        owner_role: { type: "string", enum: [...OWNER_ROLES] },
        shareable_externally: { type: "boolean" },
        limit: { type: "integer", minimum: 1, maximum: 200, default: 50 },
      },
    },
    async run(ctx) {
      const owner = ownerOf(ctx);
      if (!owner) return { ok: false, error: "auth", message: "no owner for this token" };
      const limit = Math.min(200, Math.max(1, Number(ctx.args.limit ?? 50)));

      let q = ctx.serviceSb.from("engagement_outcomes").select(OUTCOME_LIST_COLUMNS)
        .order("updated_at", { ascending: false }).limit(limit);

      const status = str(ctx.args.status);
      if (status) q = q.eq("status", status);
      const confirmedState = str(ctx.args.confirmed_state);
      if (confirmedState) q = q.eq("confirmed_state", confirmedState);
      const source = str(ctx.args.source);
      if (source) q = q.eq("source", source);
      const type = str(ctx.args.type);
      if (type) q = q.eq("type", type);
      const dealId = str(ctx.args.deal_id);
      if (dealId) q = q.eq("deal_id", dealId);
      const projectId = str(ctx.args.project_id);
      if (projectId) q = q.eq("project_id", projectId);
      const accountId = str(ctx.args.account_id);
      if (accountId) q = q.eq("account_id", accountId);
      const ownerRole = str(ctx.args.owner_role);
      if (ownerRole) q = q.eq("owner_role", ownerRole);
      if (typeof ctx.args.shareable_externally === "boolean") {
        q = q.eq("shareable_externally", ctx.args.shareable_externally);
      }

      const { data, error } = await q;
      if (error) throw error;
      return { ok: true, outcomes: (data ?? []).map((r) => withLink(r)), count: (data ?? []).length };
    },
  },

  outcome_create: {
    scopes: ["engagement_outcomes:write"],
    description:
      "Create an engagement outcome (a committed result on a deal or project — at least one of " +
      "deal_id/project_id is required). status=achieved is REFUSED here — achieving an outcome " +
      "requires evidence + human confirmation via outcome_confirm(action='achieve'), never a " +
      "direct create. source='manual' defaults confirmed_state='confirmed' (a direct human/agent " +
      "assertion); 'suggested_by_ingest'/'backfilled' default 'suggested' and need outcome_confirm " +
      "to count in metrics.",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string" },
        description: { type: "string" },
        type: { type: "string", enum: [...TYPES] },
        source: { type: "string", enum: [...SOURCES] },
        deal_id: { type: "string" },
        project_id: { type: "string" },
        account_id: { type: "string", description: "Defaults to the deal's or project's own account_id when omitted." },
        owner_role: { type: "string", enum: [...OWNER_ROLES] },
        target_value: { type: "number" },
        actual_value: { type: "number" },
        unit: { type: "string", enum: [...UNITS] },
        target_date: { type: "string", description: "ISO date" },
        source_activity_id: { type: "string", description: "The meeting note / activity this outcome came from" },
        status: { type: "string", enum: ["proposed", "committed", "in_progress", "missed", "dropped"], default: "proposed" },
      },
      required: ["title", "type", "source"],
    },
    async run(ctx) {
      const owner = ownerOf(ctx);
      if (!owner) return { ok: false, error: "auth", message: "no owner for this token" };

      const title = str(ctx.args.title);
      if (!title) return { ok: false, error: "invalid_arguments", message: "title is required" };
      const type = str(ctx.args.type);
      if (!TYPES.includes(type as typeof TYPES[number])) {
        return { ok: false, error: "invalid_arguments", message: `type must be one of ${TYPES.join(", ")}` };
      }
      const source = str(ctx.args.source);
      if (!SOURCES.includes(source as typeof SOURCES[number])) {
        return { ok: false, error: "invalid_arguments", message: `source must be one of ${SOURCES.join(", ")}` };
      }
      const dealId = str(ctx.args.deal_id);
      const projectId = str(ctx.args.project_id);
      if (!dealId && !projectId) {
        return { ok: false, error: "invalid_arguments", message: "at least one of deal_id or project_id is required" };
      }
      if (dealId && !isUuid(dealId)) return { ok: false, error: "invalid_arguments", message: "deal_id must be a uuid" };
      if (projectId && !isUuid(projectId)) return { ok: false, error: "invalid_arguments", message: "project_id must be a uuid" };

      const statusIn = str(ctx.args.status) || "proposed";
      if (statusIn === "achieved") {
        return {
          ok: false, error: "forbidden",
          message: "status=achieved cannot be set on create. Use outcome_confirm(action='achieve') with evidence " +
            "once the outcome is ready — a human (CCO/the operator) must confirm it via a Cockpit approval.",
        };
      }
      if (!STATUSES.includes(statusIn as typeof STATUSES[number])) {
        return { ok: false, error: "invalid_arguments", message: `status must be one of ${STATUSES.join(", ")}` };
      }

      const accountId = await resolveAccountId(ctx, str(ctx.args.account_id), dealId, projectId);
      const confirmedState = source === "manual" ? "confirmed" : "suggested";

      const row: Record<string, unknown> = {
        title,
        description: str(ctx.args.description) || null,
        type,
        status: statusIn,
        source,
        confirmed_state: confirmedState,
        suggested_by: owner,
        confirmed_by: confirmedState === "confirmed" ? owner : null,
        confirmed_at: confirmedState === "confirmed" ? new Date().toISOString() : null,
        deal_id: dealId || null,
        project_id: projectId || null,
        account_id: accountId,
        owner_role: str(ctx.args.owner_role) || null,
        target_value: ctx.args.target_value != null ? Number(ctx.args.target_value) : null,
        actual_value: ctx.args.actual_value != null ? Number(ctx.args.actual_value) : null,
        unit: str(ctx.args.unit) || null,
        target_date: str(ctx.args.target_date) || null,
        source_activity_id: str(ctx.args.source_activity_id) || null,
        created_by: owner,
        updated_by: owner,
      };

      const { data, error } = await ctx.serviceSb.from("engagement_outcomes").insert(row).select(OUTCOME_LIST_COLUMNS).single();
      if (error) throw error;
      return { ok: true, outcome: withLink(data) };
    },
  },

  outcome_update: {
    scopes: ["engagement_outcomes:write"],
    description:
      "Update an existing engagement outcome's ordinary fields (title/description/type/status " +
      "short of achieved/target/actual/unit/target_date/owner_role/source_activity_id/" +
      "evidence_activity_id/links). status=achieved and confirmed_state are REFUSED here — use " +
      "outcome_confirm. Writing evidence_activity_id here is how an agent 'suggests achieved' " +
      "without setting status itself: stash the evidence, then call " +
      "outcome_confirm(action='achieve') to actually propose the transition for human sign-off.",
    inputSchema: {
      type: "object",
      properties: {
        outcome_id: { type: "string" },
        title: { type: "string" },
        description: { type: "string" },
        type: { type: "string", enum: [...TYPES] },
        status: { type: "string", enum: ["proposed", "committed", "in_progress", "missed", "dropped"] },
        deal_id: { type: "string" },
        project_id: { type: "string" },
        account_id: { type: "string" },
        owner_role: { type: "string", enum: [...OWNER_ROLES] },
        target_value: { type: "number" },
        actual_value: { type: "number" },
        unit: { type: "string", enum: [...UNITS] },
        target_date: { type: "string" },
        source_activity_id: { type: "string" },
        evidence_activity_id: { type: "string", description: "The proof activity — set this ahead of an achieve confirm." },
        achieved_at: { type: "string", description: "ISO timestamp — stash the proposed achieved time ahead of an achieve confirm." },
      },
      required: ["outcome_id"],
    },
    async run(ctx) {
      const owner = ownerOf(ctx);
      if (!owner) return { ok: false, error: "auth", message: "no owner for this token" };
      const outcomeId = str(ctx.args.outcome_id);
      if (!outcomeId) return { ok: false, error: "invalid_arguments", message: "outcome_id is required" };

      if ("status" in ctx.args && str(ctx.args.status) === "achieved") {
        return {
          ok: false, error: "forbidden",
          message: "status=achieved cannot be set via outcome_update. Use " +
            "outcome_confirm(action='achieve') — a human (CCO/the operator) must confirm it via a Cockpit approval.",
        };
      }
      if ("confirmed_state" in ctx.args) {
        return {
          ok: false, error: "forbidden",
          message: "confirmed_state cannot be set via outcome_update. Use outcome_confirm(action='confirm'|'reject').",
        };
      }

      const patch: Record<string, unknown> = { updated_by: owner };
      const setIfPresent = (key: string, transform: (v: unknown) => unknown = (v) => v) => {
        if (key in ctx.args) patch[key] = transform(ctx.args[key]);
      };
      setIfPresent("title", (v) => str(v) || null);
      setIfPresent("description", (v) => str(v) || null);
      if ("type" in ctx.args) {
        const t = str(ctx.args.type);
        if (!TYPES.includes(t as typeof TYPES[number])) {
          return { ok: false, error: "invalid_arguments", message: `type must be one of ${TYPES.join(", ")}` };
        }
        patch.type = t;
      }
      if ("status" in ctx.args) {
        const s = str(ctx.args.status);
        if (!STATUSES.includes(s as typeof STATUSES[number]) || s === "achieved") {
          return { ok: false, error: "invalid_arguments", message: `status must be one of proposed, committed, in_progress, missed, dropped` };
        }
        patch.status = s;
      }
      setIfPresent("deal_id", (v) => str(v) || null);
      setIfPresent("project_id", (v) => str(v) || null);
      setIfPresent("account_id", (v) => str(v) || null);
      if ("owner_role" in ctx.args) {
        const r = str(ctx.args.owner_role);
        if (r && !OWNER_ROLES.includes(r as typeof OWNER_ROLES[number])) {
          return { ok: false, error: "invalid_arguments", message: `owner_role must be one of ${OWNER_ROLES.join(", ")}` };
        }
        patch.owner_role = r || null;
      }
      setIfPresent("target_value", (v) => (v != null ? Number(v) : null));
      setIfPresent("actual_value", (v) => (v != null ? Number(v) : null));
      if ("unit" in ctx.args) {
        const u = str(ctx.args.unit);
        if (u && !UNITS.includes(u as typeof UNITS[number])) {
          return { ok: false, error: "invalid_arguments", message: `unit must be one of ${UNITS.join(", ")}` };
        }
        patch.unit = u || null;
      }
      setIfPresent("target_date", (v) => str(v) || null);
      setIfPresent("source_activity_id", (v) => str(v) || null);
      setIfPresent("evidence_activity_id", (v) => str(v) || null);
      setIfPresent("achieved_at", (v) => str(v) || null);

      const { data, error } = await ctx.serviceSb.from("engagement_outcomes").update(patch).eq("id", outcomeId)
        .select(OUTCOME_LIST_COLUMNS).maybeSingle();
      if (error) throw error;
      if (!data) return { ok: false, error: "not_found", message: "no such engagement outcome" };
      return { ok: true, outcome: withLink(data) };
    },
  },

  outcome_confirm: {
    scopes: ["engagement_outcomes:write"],
    description:
      "Confirm/reject a suggested outcome, or propose it as achieved. action='confirm'|'reject' " +
      "calls the shared confirm_state_set() RPC (ordinary suggest-then-confirm, same gate as tasks/" +
      "activity_tags — no distinct Sales-Director/CCO identity exists in this schema, see the " +
      "migration header). action='achieve' does NOT set status=achieved itself — it validates " +
      "evidence_activity_id + achieved_at are present (on the row or passed here) and mints a " +
      "pending 'engagement_outcome_achieve' Cockpit approval; ONLY approving that card (a real " +
      "Cockpit/human session — this item_type is registered in approval_human_only_classes, so an " +
      "MCP-authenticated agent can never approve its own card) actually flips status to achieved.",
    inputSchema: {
      type: "object",
      properties: {
        outcome_id: { type: "string" },
        action: { type: "string", enum: ["confirm", "reject", "achieve"] },
        evidence_activity_id: { type: "string", description: "achieve only — required if not already set on the row" },
        achieved_at: { type: "string", description: "achieve only — ISO timestamp; defaults to now()" },
        summary: { type: "string", description: "achieve only — approval card summary for the human reviewer" },
      },
      required: ["outcome_id", "action"],
    },
    async run(ctx) {
      const owner = ownerOf(ctx);
      if (!owner) return { ok: false, error: "auth", message: "no owner for this token" };
      const outcomeId = str(ctx.args.outcome_id);
      if (!outcomeId) return { ok: false, error: "invalid_arguments", message: "outcome_id is required" };
      const action = str(ctx.args.action);

      const { data: outcome, error: getErr } = await ctx.serviceSb
        .from("engagement_outcomes").select(OUTCOME_LIST_COLUMNS).eq("id", outcomeId).maybeSingle();
      if (getErr) throw getErr;
      if (!outcome) return { ok: false, error: "not_found", message: "no such engagement outcome" };

      if (action === "confirm" || action === "reject") {
        const { error } = await ctx.sb.rpc("confirm_state_set", {
          p_table: "engagement_outcomes",
          p_id: outcomeId,
          p_state: action === "confirm" ? "confirmed" : "rejected",
        });
        if (error) throw error;
        const { data: updated, error: reErr } = await ctx.serviceSb
          .from("engagement_outcomes").select(OUTCOME_LIST_COLUMNS).eq("id", outcomeId).maybeSingle();
        if (reErr) throw reErr;
        return { ok: true, outcome: withLink(updated) };
      }

      if (action === "achieve") {
        const evidenceActivityId = str(ctx.args.evidence_activity_id) || (outcome.evidence_activity_id as string) || "";
        const achievedAt = str(ctx.args.achieved_at) || (outcome.achieved_at as string) || new Date().toISOString();
        if (!evidenceActivityId) {
          return {
            ok: false, error: "invalid_arguments",
            message: "evidence_activity_id is required (pass it here, or set it first via outcome_update)",
          };
        }
        if (outcome.status === "achieved") {
          return { ok: false, error: "already_achieved", message: "this outcome is already achieved" };
        }

        // Stash the evidence/achieved_at ahead of the approval (allowed —
        // status stays untouched here, so the achieved-gate trigger never fires).
        const { error: stashErr } = await ctx.serviceSb.from("engagement_outcomes")
          .update({ evidence_activity_id: evidenceActivityId, achieved_at: achievedAt, updated_by: owner })
          .eq("id", outcomeId);
        if (stashErr) throw stashErr;

        const { data: approval, error: apprErr } = await ctx.serviceSb.from("approvals").insert({
          item_type: "engagement_outcome_achieve",
          item_id: outcomeId,
          item_snapshot: outcome,
          requested_by: "mcp:outcome_confirm",
          assigned_to: owner,
          status: "pending",
          title: `Achieve: ${outcome.title}`,
          summary: str(ctx.args.summary) ||
            `Proposing this outcome as achieved. Evidence activity: ${evidenceActivityId}.`,
          on_approve: { kind: "row_status", table: "engagement_outcomes", id: outcomeId, to: "achieved" },
        }).select("id").single();
        if (apprErr) throw apprErr;

        return {
          ok: true,
          approval_id: approval.id,
          outcome_id: outcomeId,
          next: "A human (CCO/the operator) approves this in Cockpit to mark the outcome achieved — no agent can approve it.",
        };
      }

      return { ok: false, error: "invalid_arguments", message: "action must be confirm, reject, or achieve" };
    },
  },
};
