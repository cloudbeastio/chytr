/**
 * MCP tools for support cases (T#######, flywheel gap #3 — the support
 * loop). See supabase/migrations/(earlier migration) for the
 * full schema, RLS, and short_id widening this file must respect.
 *
 * THREE TOOLS (per the task spec, verbatim): case_create · case_update ·
 * cases_list. Linking a case to an engagement outcome is folded into
 * case_update (link_outcome_id / unlink_outcome_id) rather than growing a
 * fourth tool — case_outcomes is a plain join with nothing else to manage.
 * Linking a case to a desk TASK needs no tool here at all: public.task_links
 * has no CHECK on link_type, so an agent already links a new task to a case
 * via task_create's existing `links: [{link_type: "case", link_id}]` array
 * — see the migration header, judgment call (c).
 *
 * case_create / case_update / cases_list use ctx.serviceSb (ordinary table
 * writes, same as outcomeTools.ts's outcome_create/outcome_update/
 * outcomes_list) — cases has no confirm/reject or human-only-class gate to
 * respect via ctx.sb's RLS-respecting client.
 */
import type { SupabaseClient } from "npm:@supabase/supabase-js@2.49.1";
import { cockpitDeepLink } from "../_shared/cockpitLinks.ts";

export type CaseToolCtx = {
  args: Record<string, unknown>;
  patOwnerUserId: string | null;
  authUserId: string | null;
  serviceSb: SupabaseClient;
  sb: SupabaseClient;
};

export type CaseToolDef = {
  scopes: string[];
  description: string;
  inputSchema: Record<string, unknown>;
  run: (ctx: CaseToolCtx) => Promise<unknown>;
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const STATUSES = ["open", "in_progress", "waiting", "resolved", "closed"] as const;

function ownerOf(ctx: CaseToolCtx): string | null {
  return ctx.patOwnerUserId ?? ctx.authUserId;
}

function str(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

function isUuid(v: string): boolean {
  return UUID_RE.test(v);
}

const CASE_LIST_COLUMNS =
  "id, short_id, title, description, status, account_id, project_id, " +
  "source_activity_id, resolution, opened_at, resolved_at, created_at, updated_at";

function withLink(row: Record<string, unknown> | null): Record<string, unknown> | null {
  if (!row) return row;
  return { ...row, url: cockpitDeepLink("cases", row.id as string) };
}

async function outcomesForCase(ctx: CaseToolCtx, caseId: string): Promise<unknown[]> {
  const { data, error } = await ctx.serviceSb
    .from("case_outcomes")
    .select("outcome_id, created_at, engagement_outcomes(id, short_id, title, type, status)")
    .eq("case_id", caseId);
  if (error) throw error;
  return data ?? [];
}

export const CASE_TOOLS: Record<string, CaseToolDef> = {
  cases_list: {
    scopes: ["cases:read"],
    description:
      "List support cases (lightweight, account/project-scoped), newest-updated first. " +
      "Typed filters: status, account_id, project_id, outcome_id (cases linked to that " +
      "engagement outcome via case_outcomes).",
    inputSchema: {
      type: "object",
      properties: {
        status: { type: "string", enum: [...STATUSES] },
        account_id: { type: "string" },
        project_id: { type: "string" },
        outcome_id: { type: "string", description: "Only cases linked to this engagement outcome." },
        limit: { type: "integer", minimum: 1, maximum: 200, default: 50 },
      },
    },
    async run(ctx) {
      const owner = ownerOf(ctx);
      if (!owner) return { ok: false, error: "auth", message: "no owner for this token" };
      const limit = Math.min(200, Math.max(1, Number(ctx.args.limit ?? 50)));

      const outcomeId = str(ctx.args.outcome_id);
      let caseIdFilter: string[] | null = null;
      if (outcomeId) {
        const { data, error } = await ctx.serviceSb
          .from("case_outcomes").select("case_id").eq("outcome_id", outcomeId);
        if (error) throw error;
        caseIdFilter = (data ?? []).map((r) => r.case_id as string);
        if (caseIdFilter.length === 0) return { ok: true, cases: [], count: 0 };
      }

      let q = ctx.serviceSb.from("cases").select(CASE_LIST_COLUMNS)
        .order("updated_at", { ascending: false }).limit(limit);

      const status = str(ctx.args.status);
      if (status) q = q.eq("status", status);
      const accountId = str(ctx.args.account_id);
      if (accountId) q = q.eq("account_id", accountId);
      const projectId = str(ctx.args.project_id);
      if (projectId) q = q.eq("project_id", projectId);
      if (caseIdFilter) q = q.in("id", caseIdFilter);

      const { data, error } = await q;
      if (error) throw error;
      return { ok: true, cases: (data ?? []).map((r) => withLink(r)), count: (data ?? []).length };
    },
  },

  case_create: {
    scopes: ["cases:write"],
    description:
      "Create a support case against an account (required) and, optionally, one of its " +
      "client projects. Optionally link it to an existing engagement outcome at create time " +
      "via outcome_id.",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string" },
        description: { type: "string" },
        account_id: { type: "string" },
        project_id: { type: "string" },
        source_activity_id: { type: "string", description: "The email/activity this case came from" },
        status: { type: "string", enum: ["open", "in_progress", "waiting"], default: "open" },
        outcome_id: { type: "string", description: "Link this case to an existing engagement outcome." },
      },
      required: ["title", "account_id"],
    },
    async run(ctx) {
      const owner = ownerOf(ctx);
      if (!owner) return { ok: false, error: "auth", message: "no owner for this token" };

      const title = str(ctx.args.title);
      if (!title) return { ok: false, error: "invalid_arguments", message: "title is required" };
      const accountId = str(ctx.args.account_id);
      if (!accountId) return { ok: false, error: "invalid_arguments", message: "account_id is required" };
      if (!isUuid(accountId)) return { ok: false, error: "invalid_arguments", message: "account_id must be a uuid" };
      const projectId = str(ctx.args.project_id);
      if (projectId && !isUuid(projectId)) {
        return { ok: false, error: "invalid_arguments", message: "project_id must be a uuid" };
      }

      const statusIn = str(ctx.args.status) || "open";
      if (!["open", "in_progress", "waiting"].includes(statusIn)) {
        return {
          ok: false, error: "invalid_arguments",
          message: "status must be one of open, in_progress, waiting on create — use case_update to resolve/close",
        };
      }

      const outcomeId = str(ctx.args.outcome_id);
      if (outcomeId && !isUuid(outcomeId)) {
        return { ok: false, error: "invalid_arguments", message: "outcome_id must be a uuid" };
      }

      const row: Record<string, unknown> = {
        title,
        description: str(ctx.args.description) || null,
        status: statusIn,
        account_id: accountId,
        project_id: projectId || null,
        source_activity_id: str(ctx.args.source_activity_id) || null,
        created_by: owner,
        updated_by: owner,
      };

      const { data, error } = await ctx.serviceSb.from("cases").insert(row).select(CASE_LIST_COLUMNS).single();
      if (error) throw error;

      if (outcomeId) {
        const { error: linkErr } = await ctx.serviceSb.from("case_outcomes")
          .insert({ case_id: data.id, outcome_id: outcomeId });
        if (linkErr) throw linkErr;
      }

      return { ok: true, case: withLink(data), outcomes: await outcomesForCase(ctx, data.id as string) };
    },
  },

  case_update: {
    scopes: ["cases:write"],
    description:
      "Update an existing case's fields (title/description/status/project_id/" +
      "source_activity_id/resolution), and/or link/unlink it to an engagement outcome via " +
      "link_outcome_id / unlink_outcome_id. Moving status to resolved/closed without an " +
      "explicit resolved_at stamps it with now(); the migration's CHECK constraint requires " +
      "resolved_at on any resolved/closed row, so this fills it in rather than erroring.",
    inputSchema: {
      type: "object",
      properties: {
        case_id: { type: "string" },
        title: { type: "string" },
        description: { type: "string" },
        status: { type: "string", enum: [...STATUSES] },
        project_id: { type: "string" },
        source_activity_id: { type: "string" },
        resolution: { type: "string" },
        resolved_at: { type: "string", description: "ISO timestamp — defaults to now() when moving to resolved/closed." },
        link_outcome_id: { type: "string", description: "Link this case to an existing engagement outcome." },
        unlink_outcome_id: { type: "string", description: "Remove an existing case<->outcome link." },
      },
      required: ["case_id"],
    },
    async run(ctx) {
      const owner = ownerOf(ctx);
      if (!owner) return { ok: false, error: "auth", message: "no owner for this token" };
      const caseId = str(ctx.args.case_id);
      if (!caseId) return { ok: false, error: "invalid_arguments", message: "case_id is required" };

      const patch: Record<string, unknown> = { updated_by: owner };
      const setIfPresent = (key: string, transform: (v: unknown) => unknown = (v) => v) => {
        if (key in ctx.args) patch[key] = transform(ctx.args[key]);
      };
      setIfPresent("title", (v) => str(v) || undefined);
      setIfPresent("description", (v) => str(v) || null);
      setIfPresent("resolution", (v) => str(v) || null);
      setIfPresent("source_activity_id", (v) => str(v) || null);
      if ("project_id" in ctx.args) {
        const p = str(ctx.args.project_id);
        if (p && !isUuid(p)) return { ok: false, error: "invalid_arguments", message: "project_id must be a uuid" };
        patch.project_id = p || null;
      }
      if (patch.title === undefined) delete patch.title;

      if ("status" in ctx.args) {
        const s = str(ctx.args.status);
        if (!STATUSES.includes(s as typeof STATUSES[number])) {
          return { ok: false, error: "invalid_arguments", message: `status must be one of ${STATUSES.join(", ")}` };
        }
        patch.status = s;
        if (s === "resolved" || s === "closed") {
          patch.resolved_at = str(ctx.args.resolved_at) || new Date().toISOString();
        } else if ("resolved_at" in ctx.args) {
          patch.resolved_at = str(ctx.args.resolved_at) || null;
        }
      } else if ("resolved_at" in ctx.args) {
        patch.resolved_at = str(ctx.args.resolved_at) || null;
      }

      const { data, error } = await ctx.serviceSb.from("cases").update(patch).eq("id", caseId)
        .select(CASE_LIST_COLUMNS).maybeSingle();
      if (error) throw error;
      if (!data) return { ok: false, error: "not_found", message: "no such case" };

      const linkOutcomeId = str(ctx.args.link_outcome_id);
      if (linkOutcomeId) {
        if (!isUuid(linkOutcomeId)) {
          return { ok: false, error: "invalid_arguments", message: "link_outcome_id must be a uuid" };
        }
        const { error: linkErr } = await ctx.serviceSb.from("case_outcomes")
          .insert({ case_id: caseId, outcome_id: linkOutcomeId });
        if (linkErr && linkErr.code !== "23505") throw linkErr; // 23505 = already linked, treat as a no-op
      }
      const unlinkOutcomeId = str(ctx.args.unlink_outcome_id);
      if (unlinkOutcomeId) {
        const { error: unlinkErr } = await ctx.serviceSb.from("case_outcomes")
          .delete().eq("case_id", caseId).eq("outcome_id", unlinkOutcomeId);
        if (unlinkErr) throw unlinkErr;
      }

      return { ok: true, case: withLink(data), outcomes: await outcomesForCase(ctx, caseId) };
    },
  },
};
