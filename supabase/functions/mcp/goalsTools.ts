/**
 * MCP tools for Goals phase 2 (T#######): the built-in metric catalog and
 * versioned role/company charters. See
 * supabase/migrations/(earlier migration)
 * for the full schema, the metric_query() dispatcher, and the charter
 * publish mechanism (an approvals row_status branch, same shape
 * icp_profiles activation and engagement_outcomes achieve already use).
 *
 * FIVE TOOLS: metric_catalog_list · metric_query · charter_list · charter_get
 * · charter_propose_version
 *
 * charter_propose_version never publishes inline -- it inserts a draft row
 * (+ sections + measures) and mints a pending approval whose on_approve
 * activates it (row_status: charters draft->published), same discipline as
 * icpTools.ts's icp_propose_version. Publishing retires the slug's current
 * published row in the same transaction (max one published per slug).
 *
 * T#######: charters link to desks (charters.owning_project_id + charter_desks).
 * charter_list(project_id) resolves a desk's published charters (inheriting
 * the nearest ancestor desk's when it has none) via public.desk_charters();
 * charter_propose_version is now ONE public.charter_propose_version() RPC call
 * (draft + children + approval card in a single transaction -- the old
 * insert-then-card sequence left orphan drafts when the card insert failed).
 *
 * metric_query proxies straight to the public.metric_query() RPC -- all the
 * validation (unknown metric, filter-schema enforcement, not_yet_available
 * handling) lives there, not duplicated here, so the MCP tool and any future
 * direct SQL caller see identical behavior.
 */
import type { SupabaseClient } from "npm:@supabase/supabase-js@2.49.1";
import { cockpitDeepLink } from "../_shared/cockpitLinks.ts";

export type GoalsToolCtx = {
  args: Record<string, unknown>;
  patOwnerUserId: string | null;
  authUserId: string | null;
  serviceSb: SupabaseClient;
  sb: SupabaseClient;
};

export type GoalsToolDef = {
  scopes: string[];
  description: string;
  inputSchema: Record<string, unknown>;
  run: (ctx: GoalsToolCtx) => Promise<unknown>;
};

const SCOPES = ["CoS", "CRO", "COO", "CPO", "CCO"] as const;
const CHARTER_SCOPES = ["company", ...SCOPES] as const;
const PERIODS = ["week", "month", "quarter"] as const;
const SECTION_KINDS = ["vision", "values", "methods", "obstacles"] as const;

function ownerOf(ctx: GoalsToolCtx): string | null {
  return ctx.patOwnerUserId ?? ctx.authUserId;
}

function str(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function withLink(row: Record<string, unknown> | null): Record<string, unknown> | null {
  if (!row) return row;
  return { ...row, url: cockpitDeepLink("charters", row.id as string) };
}

export const GOALS_TOOLS: Record<string, GoalsToolDef> = {
  metric_catalog_list: {
    scopes: ["metrics:read"],
    description:
      "List the built-in metric catalog (fixed in code -- no custom formulas). By default returns " +
      "only the latest version per key; pass all_versions=true for full history. Filter by " +
      "owning_role, availability, or owning_project_id (T#######: Marketing Engine owns mkt.*).",
    inputSchema: {
      type: "object",
      properties: {
        owning_role: { type: "string", enum: [...SCOPES] },
        availability: { type: "string", enum: ["available", "not_yet_available"] },
        owning_project_id: { type: "string", description: "Only metrics owned by this desk (e.g. Marketing Engine)." },
        all_versions: { type: "boolean", default: false },
      },
    },
    async run(ctx) {
      let q = ctx.serviceSb.from("metric_catalog").select("*").order("key").order("version", { ascending: false });
      const owningRole = str(ctx.args.owning_role);
      if (owningRole) q = q.eq("owning_role", owningRole);
      const availability = str(ctx.args.availability);
      if (availability) q = q.eq("availability", availability);
      const owningProject = str(ctx.args.owning_project_id);
      if (owningProject) q = q.eq("owning_project_id", owningProject);

      const { data, error } = await q;
      if (error) throw error;

      const rows = data ?? [];
      if (ctx.args.all_versions === true) {
        return { ok: true, metrics: rows, count: rows.length };
      }
      const latestByKey = new Map<string, Record<string, unknown>>();
      for (const row of rows) {
        const key = row.key as string;
        if (!latestByKey.has(key)) latestByKey.set(key, row);
      }
      const latest = [...latestByKey.values()];
      return { ok: true, metrics: latest, count: latest.length };
    },
  },

  metric_query: {
    scopes: ["metrics:read"],
    description:
      "Compute one built-in catalog metric via the public.metric_query() RPC. filters must be a " +
      "subset of the metric's own filter_schema keys (enforced server-side, not here) -- an " +
      "unlisted key returns {ok:false, error:'invalid_filter'}. A metric not yet built returns " +
      "{ok:true, availability:'not_yet_available', blocked_reason} rather than a zero value. CRO/CCO " +
      "metrics accept exclude_account_ids (uuid[]) and exclude_domains (string[], matched on " +
      "accounts.domain) -- e.g. {exclude_domains:['examplepartner.com','partnerco.com']} (T#######).",
    inputSchema: {
      type: "object",
      properties: {
        key: { type: "string", description: "metric_catalog.key, e.g. cro.demos_held_weekly" },
        filters: { type: "object", description: "Values only -- never a query. Keys must be in the metric's filter_schema." },
        period: { type: "string", enum: [...PERIODS] },
      },
      required: ["key"],
    },
    async run(ctx) {
      const key = str(ctx.args.key);
      if (!key) return { ok: false, error: "invalid_arguments", message: "key is required" };
      const filters = (ctx.args.filters && typeof ctx.args.filters === "object" && !Array.isArray(ctx.args.filters))
        ? ctx.args.filters
        : {};
      const period = str(ctx.args.period) || null;

      const { data, error } = await ctx.serviceSb.rpc("metric_query", {
        p_key: key,
        p_filters: filters,
        p_period: period,
      });
      if (error) throw error;
      return data;
    },
  },

  charter_list: {
    scopes: ["charters:read"],
    description:
      "List charters. By default returns each slug's current published row (falling back to its " +
      "latest draft when nothing is published yet); status=all returns every version. Pass " +
      "project_id to get the PUBLISHED charters linked to that desk (owner or contributor); a desk " +
      "with none inherits its nearest ancestor desk's (inherited=true, source_desk_id). " +
      "include_metric_values=true (project_id only) adds sections and each measure's live value + " +
      "status (on_track/off_track/no_target/no_data/not_yet_available/error).",
    inputSchema: {
      type: "object",
      properties: {
        scope: { type: "string", enum: [...CHARTER_SCOPES] },
        status: { type: "string", enum: ["draft", "published", "archived", "all"], default: "current" },
        slug: { type: "string" },
        project_id: { type: "string", description: "Desk (projects.id). Returns that desk's published charters, with inheritance." },
        include_metric_values: { type: "boolean", default: false },
      },
    },
    async run(ctx) {
      const projectId = str(ctx.args.project_id);
      if (projectId) {
        if (!UUID_RE.test(projectId)) {
          return { ok: false, error: "invalid_arguments", message: "project_id must be a uuid" };
        }
        const { data, error } = await ctx.serviceSb.rpc("desk_charters", {
          p_desk_id: projectId,
          p_include_values: ctx.args.include_metric_values === true,
        });
        if (error) throw error;
        const res = (data ?? {}) as Record<string, unknown>;
        if (res.ok === false) return res;
        const charters = Array.isArray(res.charters) ? res.charters as Record<string, unknown>[] : [];
        return { ...res, charters: charters.map((c) => withLink(c)), count: charters.length };
      }

      let q = ctx.serviceSb.from("charters").select("id, slug, scope, version, status, title, owning_project_id, published_at, published_by, created_at, updated_at")
        .order("slug").order("version", { ascending: false });
      const scope = str(ctx.args.scope);
      if (scope) q = q.eq("scope", scope);
      const slug = str(ctx.args.slug);
      if (slug) q = q.eq("slug", slug);
      const status = str(ctx.args.status);
      if (status && status !== "all" && status !== "current") q = q.eq("status", status);

      const { data, error } = await q;
      if (error) throw error;
      let rows: Record<string, unknown>[] = data ?? [];

      if (!status || status === "current") {
        const bySlug = new Map<string, Record<string, unknown>>();
        for (const row of rows) {
          const s = row.slug as string;
          const existing = bySlug.get(s);
          if (!existing) { bySlug.set(s, row); continue; }
          // Prefer published; else the highest version already sorted first.
          if (existing.status !== "published" && row.status === "published") bySlug.set(s, row);
        }
        rows = [...bySlug.values()];
      }

      return { ok: true, charters: rows.map((r) => withLink(r)), count: rows.length };
    },
  },

  charter_get: {
    scopes: ["charters:read"],
    description:
      "Get one charter by id or (slug [+ version]) -- omit version for the current published row, " +
      "or the latest draft if nothing is published yet. Includes sections, measures (with their " +
      "pinned metric's current value via metric_query), method tasks, and obstacle tasks.",
    inputSchema: {
      type: "object",
      properties: {
        charter_id: { type: "string" },
        slug: { type: "string" },
        version: { type: "integer" },
        include_metric_values: { type: "boolean", default: true },
      },
    },
    async run(ctx) {
      const charterId = str(ctx.args.charter_id);
      const slug = str(ctx.args.slug);
      if (!charterId && !slug) {
        return { ok: false, error: "invalid_arguments", message: "charter_id or slug is required" };
      }

      let charter: Record<string, unknown> | null = null;
      if (charterId) {
        const { data, error } = await ctx.serviceSb.from("charters").select("*").eq("id", charterId).maybeSingle();
        if (error) throw error;
        charter = data;
      } else {
        let q = ctx.serviceSb.from("charters").select("*").eq("slug", slug).order("version", { ascending: false });
        const version = Number(ctx.args.version);
        if (Number.isFinite(version)) q = q.eq("version", version);
        const { data, error } = await q;
        if (error) throw error;
        const rows = data ?? [];
        charter = rows.find((r) => r.status === "published") ?? rows[0] ?? null;
      }

      if (!charter) return { ok: false, error: "not_found" };

      const [{ data: sections, error: secErr }, { data: measures, error: measErr },
        { data: methodTasks, error: mtErr }, { data: obstacleTasks, error: otErr },
        { data: desks, error: deskErr }] = await Promise.all([
        ctx.serviceSb.from("charter_sections").select("*").eq("charter_id", charter.id).order("kind").order("sort_order"),
        ctx.serviceSb.from("charter_measures").select("*").eq("charter_id", charter.id).order("sort_order"),
        ctx.serviceSb.from("charter_method_tasks").select("task_id").eq("charter_id", charter.id),
        ctx.serviceSb.from("charter_obstacle_tasks").select("task_id").eq("charter_id", charter.id),
        ctx.serviceSb.from("charter_desks").select("project_id, role").eq("charter_id", charter.id),
      ]);
      if (deskErr) throw deskErr;
      if (secErr) throw secErr;
      if (measErr) throw measErr;
      if (mtErr) throw mtErr;
      if (otErr) throw otErr;

      let measuresOut = measures ?? [];
      if (ctx.args.include_metric_values !== false) {
        measuresOut = await Promise.all(measuresOut.map(async (m) => {
          const { data: metricValue, error: mvErr } = await ctx.serviceSb.rpc("metric_query", {
            p_key: m.metric_key, p_filters: m.filters ?? {}, p_period: m.period,
          });
          if (mvErr) return { ...m, metric_value: { ok: false, error: mvErr.message } };
          return { ...m, metric_value: metricValue };
        }));
      }

      return {
        ok: true,
        charter: withLink(charter),
        sections: sections ?? [],
        measures: measuresOut,
        method_task_ids: (methodTasks ?? []).map((r) => r.task_id),
        obstacle_task_ids: (obstacleTasks ?? []).map((r) => r.task_id),
        owning_project_id: charter.owning_project_id ?? null,
        contributor_project_ids: (desks ?? []).map((r) => r.project_id),
      };
    },
  },

  charter_propose_version: {
    scopes: ["charters:write"],
    description:
      "Propose a NEW version of a charter (new slug = a brand-new charter; existing slug = a " +
      "revision). Inserts a status=draft row (replacing its sections/measures/method-tasks/" +
      "obstacle-tasks wholesale from the arguments given) and mints a pending approval whose " +
      "on_approve publishes it (row_status: charters draft->published) -- publishing retires the " +
      "slug's current published row in the same transaction (max one published per slug). Never " +
      "publishes inline: a human approves in Cockpit, same discipline as icp_propose_version. " +
      "Atomic (one RPC, T#######): a failed card leaves no draft behind, and an orphan draft from " +
      "an earlier failed attempt is replaced in place at its version number.",
    inputSchema: {
      type: "object",
      properties: {
        slug: { type: "string", description: "e.g. company, cos, cro, coo, cpo, cco" },
        scope: { type: "string", enum: [...CHARTER_SCOPES] },
        title: { type: "string" },
        sections: {
          type: "array",
          description: "Full replacement of this draft's sections.",
          items: {
            type: "object",
            properties: {
              kind: { type: "string", enum: [...SECTION_KINDS] },
              sort_order: { type: "integer", default: 0 },
              body: { type: "string" },
            },
            required: ["kind", "body"],
          },
        },
        measures: {
          type: "array",
          description: "Full replacement of this draft's measures. Each pins one (metric_key, metric_version).",
          items: {
            type: "object",
            properties: {
              metric_key: { type: "string" },
              metric_version: { type: "integer" },
              filters: { type: "object" },
              target: { type: "number" },
              threshold: { type: "number" },
              period: { type: "string", enum: [...PERIODS] },
              accountable_role: { type: "string", enum: [...SCOPES] },
              sort_order: { type: "integer", default: 0 },
            },
            required: ["metric_key", "metric_version", "period", "accountable_role"],
          },
        },
        method_task_ids: { type: "array", items: { type: "string" } },
        obstacle_task_ids: { type: "array", items: { type: "string" } },
        owning_project_id: {
          type: ["string", "null"],
          description: "Owning desk (projects.id). Omit to carry the published version's forward; null clears. T#######.",
        },
        contributor_project_ids: {
          type: ["array", "null"],
          items: { type: "string" },
          description: "Contributor desks. Omit to carry the published version's forward; [] clears. T#######.",
        },
        summary: { type: "string", description: "Approval card summary for the human reviewer." },
        assigned_to: { type: "string", description: "Defaults to 'owner' (the only approver today)." },
      },
      required: ["slug", "scope", "title"],
    },
    async run(ctx) {
      const owner = ownerOf(ctx);
      if (!owner) return { ok: false, error: "auth", message: "no owner for this token" };
      const slug = str(ctx.args.slug).toLowerCase();
      const scope = str(ctx.args.scope);
      const title = str(ctx.args.title);
      if (!slug || !scope || !title) {
        return { ok: false, error: "invalid_arguments", message: "slug, scope and title are required" };
      }
      if (!(CHARTER_SCOPES as readonly string[]).includes(scope)) {
        return { ok: false, error: "invalid_arguments", message: `scope must be one of ${CHARTER_SCOPES.join(", ")}` };
      }

      const payload: Record<string, unknown> = { slug, scope, title };
      for (const key of ["sections", "measures", "method_task_ids", "obstacle_task_ids"] as const) {
        if (Array.isArray(ctx.args[key])) payload[key] = ctx.args[key];
      }
      const summary = str(ctx.args.summary);
      if (summary) payload.summary = summary;
      const assignedTo = str(ctx.args.assigned_to);
      if (assignedTo) payload.assigned_to = assignedTo;
      // Present-vs-absent matters: absent => carry the published version's
      // desk links forward; null / [] => clear them.
      if ("owning_project_id" in ctx.args) {
        const v = ctx.args.owning_project_id;
        if (v !== null && (typeof v !== "string" || !UUID_RE.test(v.trim()))) {
          return { ok: false, error: "invalid_arguments", message: "owning_project_id must be a uuid or null" };
        }
        payload.owning_project_id = v === null ? null : (v as string).trim();
      }
      if ("contributor_project_ids" in ctx.args) {
        const v = ctx.args.contributor_project_ids;
        if (v !== null && (!Array.isArray(v) || v.some((x) => typeof x !== "string" || !UUID_RE.test(x.trim())))) {
          return { ok: false, error: "invalid_arguments", message: "contributor_project_ids must be an array of uuids" };
        }
        payload.contributor_project_ids = v === null ? [] : (v as string[]).map((x) => x.trim());
      }

      // One transaction: draft + sections + measures + tasks + desk links +
      // the charter_publish card. A bad metric/filter key raises and rolls
      // the whole proposal back -- surfaced as-is.
      const { data, error } = await ctx.serviceSb.rpc("charter_propose_version", {
        p_payload: payload,
        p_requested_by: "mcp:charter_propose_version",
      });
      if (error) throw error;
      const res = (data ?? {}) as Record<string, unknown>;
      if (res.ok === false) return res;
      return {
        ...res,
        next: "the operator approves in Cockpit to publish; the draft stays inert (and queryable) until then.",
      };
    },
  },
};
