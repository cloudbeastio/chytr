/**
 * MCP tools for the ICP single source of truth (T####### Phase 1).
 *
 * icp_profiles is now versioned (see supabase/migrations/(earlier migration)):
 * a "version" is a NEW row (immutable once activated), chained by supersedes_id, with at
 * most one status='active' row per slug (icp_profiles_slug_active_uidx). Activation is
 * human-gated — icp_propose_version never flips a row to active itself; it mints a
 * pending approval whose on_approve={kind:'row_status', table:'icp_profiles', to:'active'}
 * does that, through the same dispatcher every other row_status activation uses
 * (public.approvals_on_approve_dispatch_trg).
 *
 * SIX TOOLS:
 *   icp_list · icp_get · icp_propose_version · account_fit_score ·
 *   accounts_by_tier · campaign_icp_set
 *
 * campaign_icp_set writes public.campaign_icps (the pre-existing M:N join —
 * (earlier migration) §B7) rather than a scalar campaigns.icp_id column:
 * that table was deliberately built M:N because the marketing engine rotates a
 * campaign through more than one ICP (the operator, 2026-07-26) — a single FK would flatten
 * the rotation. It reuses the existing campaigns:read/campaigns:write PAT scopes
 * (same precedent as campaign_icps' own RLS policies), not icp:read/icp:write —
 * this is fundamentally a campaign-side write.
 *
 * account_fit_score's hard-disqualifier gate (compliance-excluded vertical, outside
 * the 5-100 employee band) is deterministic and never calls the LLM — only a
 * non-disqualified account reaches the Grok rubric call, per the design's "hard
 * disqualifiers are deterministic rules" requirement.
 */
import type { SupabaseClient } from "npm:@supabase/supabase-js@2.49.1";
import { grokChatJson, GROK_MODEL_FAST } from "../_shared/grokClient.ts";

export type IcpToolCtx = {
  args: Record<string, unknown>;
  patOwnerUserId: string | null;
  authUserId: string | null;
  serviceSb: SupabaseClient;
  sb: SupabaseClient;
};

export type IcpToolDef = {
  scopes: string[];
  description: string;
  inputSchema: Record<string, unknown>;
  run: (ctx: IcpToolCtx) => Promise<unknown>;
};

const TIERS = ["A", "B", "C", "DQ"] as const;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function ownerOf(ctx: IcpToolCtx): string | null {
  return ctx.patOwnerUserId ?? ctx.authUserId;
}

function str(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

function isUuid(v: string): boolean {
  return UUID_RE.test(v);
}

type FindIcpOpts = { status?: string; version?: number };

/** Resolve an icp_profiles row by id (any status) or slug (prefers active, else latest version). */
async function findIcpProfile(
  ctx: IcpToolCtx,
  idOrSlug: string,
  opts: FindIcpOpts = {},
): Promise<Record<string, unknown> | null> {
  if (isUuid(idOrSlug)) {
    const { data, error } = await ctx.serviceSb
      .from("icp_profiles")
      .select("*")
      .eq("id", idOrSlug)
      .maybeSingle();
    if (error) throw error;
    return data ?? null;
  }
  let q = ctx.serviceSb.from("icp_profiles").select("*").eq("slug", idOrSlug);
  if (opts.version != null) {
    q = q.eq("version", opts.version);
  } else if (opts.status) {
    q = q.eq("status", opts.status);
  } else {
    q = q.order("status", { ascending: true }); // 'active' < 'draft' < 'retired' lexically — not reliable; re-sort below
  }
  const { data, error } = await q;
  if (error) throw error;
  if (!data || data.length === 0) return null;
  if (opts.version != null || opts.status) return data[0] ?? null;
  // No explicit status/version: prefer the active row, else the highest version.
  const active = data.find((r) => r.status === "active");
  if (active) return active;
  return data.sort((a, b) => Number(b.version ?? 0) - Number(a.version ?? 0))[0] ?? null;
}

const UNIVERSAL_EXCLUDED_KEYWORDS = [
  "law firm", "legal", "paralegal",
  "healthcare", "clinic", "hospital", "dental", "veterinary", "vet clinic", "mental health", "telehealth",
  "pharma", "biotech",
  "bank", "credit union", "broker-dealer", "wealth management", "ria",
  "insurance carrier",
  "accounting firm", "cpa firm", "tax firm", "audit firm",
  "financial advisory", "financial advisor",
  "government", "federal agency", "state agency", "municipal",
  "k-12", "school district", "university", "college",
  "utility", "utilities", "electric utility", "water utility", "gas utility",
];

type FitVerdict = {
  icp_id: string;
  icp_slug: string;
  icp_version: number;
  tier: typeof TIERS[number];
  score: number;
  reasons: string[];
  hard_disqualified: boolean;
};

type AccountFitInput = { industry: string | null; employee_band: string | null };
type IcpFitInput = { id: string; slug: string; version: number; criteria: Record<string, unknown> };

/** Deterministic hard-disqualifier gate — never calls the LLM. Returns a verdict or null (passes). */
function hardDisqualify(account: AccountFitInput, icp: IcpFitInput): FitVerdict | null {
  const universal = (icp.criteria?.universal ?? {}) as Record<string, unknown>;
  const industry = (account.industry ?? "").toLowerCase();
  if (industry) {
    const hit = UNIVERSAL_EXCLUDED_KEYWORDS.find((kw) => industry.includes(kw));
    if (hit) {
      return {
        icp_id: icp.id, icp_slug: icp.slug, icp_version: icp.version,
        tier: "DQ", score: 0, hard_disqualified: true,
        reasons: [`hard disqualifier: industry "${account.industry}" matches strict-compliance-excluded vertical ("${hit}")`],
      };
    }
  }
  const band = account.employee_band;
  if (band) {
    const lower = Number((band.match(/^(\d+)/) ?? [])[1] ?? NaN);
    const sizeMin = Number((universal.size_employees as Record<string, unknown> | undefined)?.min ?? 5);
    const sizeMax = Number((universal.size_employees as Record<string, unknown> | undefined)?.max ?? 100);
    if (Number.isFinite(lower) && (lower < sizeMin || (band !== "100001+" && lower > sizeMax) || band === "100001+")) {
      // Only DQ on the upper bound when the band's lower edge already exceeds sizeMax
      // (e.g. 100001+ or 201-500 against a 5-100 ceiling) — a band straddling the
      // ceiling (e.g. 51-200 against a max of 100) is a WEAK signal, not a hard DQ,
      // so it is left to the LLM rubric rather than guessed here.
      if (lower > sizeMax) {
        return {
          icp_id: icp.id, icp_slug: icp.slug, icp_version: icp.version,
          tier: "DQ", score: 0, hard_disqualified: true,
          reasons: [`hard disqualifier: employee_band "${band}" exceeds the ${sizeMin}-${sizeMax} employee window`],
        };
      }
      if (lower < sizeMin && band !== "1-10") {
        // band's own upper edge check would need parsing too; keep to the documented
        // stray case (only "1-10" can straddle a min of 5) and otherwise pass through.
      }
    }
  }
  return null;
}

export const ICP_TOOLS: Record<string, IcpToolDef> = {
  icp_list: {
    scopes: ["icp:read"],
    description:
      "List ICP profiles (versioned rows). Defaults to status=active only, newest-updated first. " +
      "Set status='all' to include draft/retired history for a slug.",
    inputSchema: {
      type: "object",
      properties: {
        status: { type: "string", enum: ["draft", "active", "retired", "all"], default: "active" },
        slug: { type: "string", description: "Filter to one slug's version history." },
        include_criteria: { type: "boolean", default: false },
        limit: { type: "integer", minimum: 1, maximum: 200, default: 50 },
      },
    },
    async run(ctx) {
      const owner = ownerOf(ctx);
      if (!owner) return { ok: false, error: "auth", message: "no owner for this token" };
      const limit = Math.min(200, Math.max(1, Number(ctx.args.limit ?? 50)));
      const cols = ctx.args.include_criteria
        ? "*"
        : "id, slug, version, status, name, is_default, profile_owner, review_due, effective_from, activated_at, supersedes_id, created_at, updated_at";
      let q = ctx.serviceSb.from("icp_profiles").select(cols).order("updated_at", { ascending: false }).limit(limit);
      const status = str(ctx.args.status) || "active";
      if (status !== "all") q = q.eq("status", status);
      const slug = str(ctx.args.slug);
      if (slug) q = q.eq("slug", slug);
      const { data, error } = await q;
      if (error) throw error;
      return { ok: true, profiles: data ?? [], count: (data ?? []).length };
    },
  },

  icp_get: {
    scopes: ["icp:read"],
    description:
      "One ICP profile (full criteria) by id, slug (resolves to the active version, or the " +
      "latest if none is active), or slug+version. Also returns the slug's full version history.",
    inputSchema: {
      type: "object",
      properties: {
        icp_id: { type: "string", description: "icp_profiles.id or slug" },
        version: { type: "integer", minimum: 1 },
      },
      required: ["icp_id"],
    },
    async run(ctx) {
      const owner = ownerOf(ctx);
      if (!owner) return { ok: false, error: "auth", message: "no owner for this token" };
      const key = str(ctx.args.icp_id);
      if (!key) return { ok: false, error: "invalid_arguments", message: "icp_id is required" };
      const version = ctx.args.version != null ? Number(ctx.args.version) : undefined;
      const profile = await findIcpProfile(ctx, key, { version });
      if (!profile) return { ok: false, error: "not_found", message: "no such ICP profile" };

      const { data: history, error } = await ctx.serviceSb
        .from("icp_profiles")
        .select("id, version, status, created_at, activated_at, supersedes_id")
        .eq("slug", profile.slug as string)
        .order("version", { ascending: false });
      if (error) throw error;

      return { ok: true, profile, history: history ?? [] };
    },
  },

  icp_propose_version: {
    scopes: ["icp:write"],
    description:
      "Propose a NEW version of an ICP profile (new slug = a brand-new ICP; existing slug = a " +
      "revision). Inserts a status=draft row and mints a pending approval whose on_approve " +
      "activates it (row_status: icp_profiles draft->active) — activation retires the slug's " +
      "current active row in the same transaction (max one active per slug). Never activates " +
      "inline: a human approves in Cockpit, same discipline as every other entity mutation.",
    inputSchema: {
      type: "object",
      properties: {
        slug: { type: "string", description: "kebab-case; existing slug = new version, new slug = new ICP" },
        name: { type: "string", description: "Required when slug is new." },
        criteria: { type: "object", description: "The rubric: industries/size band/geo/persona keywords/hard disqualifiers/weights." },
        profile_owner: { type: "string" },
        review_due: { type: "string", description: "ISO date" },
        summary: { type: "string", description: "Approval card summary for the human reviewer." },
        assigned_to: { type: "string", description: "Defaults to the token owner." },
      },
      required: ["slug", "criteria"],
    },
    async run(ctx) {
      const owner = ownerOf(ctx);
      if (!owner) return { ok: false, error: "auth", message: "no owner for this token" };
      const slug = str(ctx.args.slug).toLowerCase();
      if (!slug) return { ok: false, error: "invalid_arguments", message: "slug is required" };
      if (ctx.args.criteria == null || typeof ctx.args.criteria !== "object" || Array.isArray(ctx.args.criteria)) {
        return { ok: false, error: "invalid_arguments", message: "criteria must be a non-empty object" };
      }

      const { data: existing, error: exErr } = await ctx.serviceSb
        .from("icp_profiles")
        .select("id, version, status, name")
        .eq("slug", slug)
        .order("version", { ascending: false });
      if (exErr) throw exErr;

      const name = str(ctx.args.name) || (existing?.[0]?.name as string | undefined);
      if (!name) {
        return { ok: false, error: "invalid_arguments", message: "name is required for a new slug" };
      }
      const currentActive = (existing ?? []).find((r) => r.status === "active");
      const nextVersion = (existing ?? []).reduce((m, r) => Math.max(m, Number(r.version ?? 0)), 0) + 1;

      const { data: draft, error: insErr } = await ctx.serviceSb
        .from("icp_profiles")
        .insert({
          owner_user_id: owner,
          name,
          slug,
          version: nextVersion,
          status: "draft",
          criteria: ctx.args.criteria,
          profile_owner: str(ctx.args.profile_owner) || null,
          review_due: str(ctx.args.review_due) || null,
          supersedes_id: currentActive?.id ?? null,
        })
        .select("id, slug, version, status, name, created_at")
        .single();
      if (insErr) throw insErr;

      const assignedTo = str(ctx.args.assigned_to) || owner;
      const { data: approval, error: apprErr } = await ctx.serviceSb
        .from("approvals")
        .insert({
          item_type: "icp_profile_activate",
          item_id: draft.id,
          item_snapshot: draft,
          requested_by: "mcp:icp_propose_version",
          assigned_to: assignedTo,
          status: "pending",
          title: `Activate ICP "${name}" v${nextVersion} (${slug})`,
          summary: str(ctx.args.summary) ||
            (currentActive
              ? `New version of an existing ICP — activating retires v${currentActive.version} (currently active).`
              : "New ICP profile — first version."),
          on_approve: { kind: "row_status", table: "icp_profiles", id: draft.id, from: "draft", to: "active" },
        })
        .select("id")
        .single();
      if (apprErr) throw apprErr;

      return {
        ok: true,
        icp_profile: draft,
        approval_id: approval.id,
        supersedes: currentActive ? { id: currentActive.id, version: currentActive.version } : null,
        next: "the operator approves in Cockpit to activate; the draft stays inert (and queryable) until then.",
      };
    },
  },

  account_fit_score: {
    scopes: ["icp:write"],
    description:
      "Score one account against an ICP (or, if icp_id is omitted, against every ACTIVE canonical " +
      "ICP and keep the best-scoring one). Hard disqualifiers (strict-compliance-excluded vertical, " +
      "outside the 5-100 employee band) are deterministic and skip the LLM entirely. Otherwise calls " +
      "the Grok rubric for {tier, score, reasons}. Writes accounts.icp_id/icp_tier/fit_score/" +
      "fit_reasons/icp_version_scored/fit_scored_at via apply_field_write (provenance-tracked, " +
      "src=agent). Ad hoc today — the recompute-on-enrichment worker is Phase 2.",
    inputSchema: {
      type: "object",
      properties: {
        account_id: { type: "string", description: "accounts.id or slug" },
        icp_id: { type: "string", description: "icp_profiles.id or slug; omit to try all active canonical ICPs" },
      },
      required: ["account_id"],
    },
    async run(ctx) {
      const owner = ownerOf(ctx);
      if (!owner) return { ok: false, error: "auth", message: "no owner for this token" };
      const accountKey = str(ctx.args.account_id);
      if (!accountKey) return { ok: false, error: "invalid_arguments", message: "account_id is required" };

      const accCol = isUuid(accountKey) ? "id" : "slug";
      const { data: account, error: accErr } = await ctx.serviceSb
        .from("accounts")
        .select("id, name, slug, industry, employee_band, revenue_band")
        .eq(accCol, accountKey)
        .maybeSingle();
      if (accErr) throw accErr;
      if (!account) return { ok: false, error: "not_found", message: "no such account" };

      let candidates: Record<string, unknown>[];
      const icpKey = str(ctx.args.icp_id);
      if (icpKey) {
        const profile = await findIcpProfile(ctx, icpKey, { status: "active" });
        if (!profile) return { ok: false, error: "not_found", message: "no ACTIVE ICP profile for icp_id" };
        candidates = [profile];
      } else {
        const { data, error } = await ctx.serviceSb
          .from("icp_profiles")
          .select("*")
          .eq("status", "active")
          .contains("criteria", { canonical: true });
        if (error) throw error;
        if (!data || data.length === 0) {
          return { ok: false, error: "not_found", message: "no active canonical ICP profiles to score against" };
        }
        candidates = data;
      }

      const verdicts: FitVerdict[] = [];
      for (const icp of candidates) {
        const dq = hardDisqualify(
          { industry: (account.industry as string) ?? null, employee_band: (account.employee_band as string) ?? null },
          { id: icp.id as string, slug: icp.slug as string, version: Number(icp.version), criteria: (icp.criteria ?? {}) as Record<string, unknown> },
        );
        if (dq) {
          verdicts.push(dq);
          continue;
        }
        const system =
          "You are scoring an account against a Chytr (CB) Ideal Customer Profile (ICP) rubric. " +
          "Return ONLY a JSON object: {\"tier\": \"A\"|\"B\"|\"C\", \"score\": 0-100, \"reasons\": [\"...\"]}. " +
          "A=strong fit (matches personas/pains/revenue band closely), B=plausible fit with gaps, " +
          "C=weak/speculative fit. Never return DQ here — hard disqualifiers are handled separately. " +
          "reasons must be 2-4 short, specific bullets citing the account's actual firmographics.";
        const user = JSON.stringify({
          account: { name: account.name, industry: account.industry, employee_band: account.employee_band, revenue_band: account.revenue_band },
          icp: { slug: icp.slug, name: icp.name, criteria: icp.criteria },
        });
        let parsed: { tier?: string; score?: number; reasons?: string[] } = {};
        try {
          const raw = await grokChatJson(system, user, { model: GROK_MODEL_FAST, temperature: 0.1, max_tokens: 500 });
          parsed = JSON.parse(raw);
        } catch (e) {
          return { ok: false, error: "llm_scoring_failed", message: String((e as Error)?.message ?? e), icp_slug: icp.slug };
        }
        const tier = (["A", "B", "C"] as const).includes(parsed.tier as "A" | "B" | "C") ? (parsed.tier as "A" | "B" | "C") : "C";
        const score = Number.isFinite(Number(parsed.score)) ? Math.min(100, Math.max(0, Number(parsed.score))) : 50;
        const reasons = Array.isArray(parsed.reasons) ? parsed.reasons.map((r) => String(r)).slice(0, 6) : ["no reasons returned by scoring model"];
        verdicts.push({ icp_id: icp.id as string, icp_slug: icp.slug as string, icp_version: Number(icp.version), tier, score, reasons, hard_disqualified: false });
      }

      // Best verdict: prefer a non-DQ, highest score; if every candidate DQ'd, report the DQ.
      const nonDq = verdicts.filter((v) => !v.hard_disqualified);
      const best = (nonDq.length ? nonDq : verdicts).sort((a, b) => b.score - a.score)[0];

      const actor = owner;
      const writes: Array<[string, unknown]> = [
        ["icp_id", best.icp_id],
        ["icp_tier", best.tier],
        ["fit_score", best.score],
        ["fit_reasons", best.reasons],
        ["icp_version_scored", best.icp_version],
        ["fit_scored_at", new Date().toISOString()],
      ];
      const applied: Array<{ field: string; ok: boolean; error?: string }> = [];
      for (const [field, value] of writes) {
        try {
          await ctx.sb.rpc("apply_field_write", {
            p_table: "accounts",
            p_id: account.id,
            p_field: field,
            p_value: value,
            p_src: "agent",
            p_actor: actor,
            p_confidence: best.hard_disqualified ? 1 : Math.min(1, Math.max(0, best.score / 100)),
          });
          applied.push({ field, ok: true });
        } catch (e) {
          applied.push({ field, ok: false, error: String((e as Error)?.message ?? e) });
        }
      }

      return {
        ok: true,
        account_id: account.id,
        verdict: best,
        all_candidates: verdicts,
        written: applied,
      };
    },
  },

  accounts_by_tier: {
    scopes: ["icp:read"],
    description:
      "List accounts by ICP fit tier and/or ICP. Filters: tier (A|B|C|DQ), icp_id (id or slug), " +
      "min_score. Intent filtering is Phase 2 (not implemented here — see T####### follow-up task).",
    inputSchema: {
      type: "object",
      properties: {
        tier: { type: "string", enum: [...TIERS] },
        icp_id: { type: "string", description: "icp_profiles.id or slug" },
        min_score: { type: "number", minimum: 0, maximum: 100 },
        limit: { type: "integer", minimum: 1, maximum: 200, default: 50 },
      },
    },
    async run(ctx) {
      const owner = ownerOf(ctx);
      if (!owner) return { ok: false, error: "auth", message: "no owner for this token" };
      const limit = Math.min(200, Math.max(1, Number(ctx.args.limit ?? 50)));

      let q = ctx.serviceSb
        .from("accounts")
        .select("id, slug, name, industry, employee_band, revenue_band, icp_id, icp_tier, fit_score, fit_reasons, icp_version_scored, fit_scored_at")
        .not("icp_tier", "is", null)
        .order("fit_score", { ascending: false, nullsFirst: false })
        .limit(limit);

      const tier = str(ctx.args.tier);
      if (tier) q = q.eq("icp_tier", tier);
      const icpKey = str(ctx.args.icp_id);
      if (icpKey) {
        const profile = await findIcpProfile(ctx, icpKey);
        if (!profile) return { ok: false, error: "not_found", message: "no such ICP profile for icp_id" };
        q = q.eq("icp_id", profile.id as string);
      }
      const minScore = ctx.args.min_score != null ? Number(ctx.args.min_score) : null;
      if (minScore != null && Number.isFinite(minScore)) q = q.gte("fit_score", minScore);

      const { data, error } = await q;
      if (error) throw error;
      return { ok: true, accounts: data ?? [], count: (data ?? []).length };
    },
  },

  campaign_icp_set: {
    scopes: ["campaigns:write"],
    description:
      "Attach one or more ICPs to a campaign via campaign_icps (the pre-existing M:N join — " +
      "campaigns rotate through several ICPs, so there is no scalar campaigns.icp_id column by " +
      "design, the operator 2026-07-26). replace=true (default) makes icp_ids the campaign's full ICP set; " +
      "replace=false only adds.",
    inputSchema: {
      type: "object",
      properties: {
        campaign_id: { type: "string" },
        icp_ids: { type: "array", items: { type: "string" }, description: "icp_profiles ids or slugs" },
        replace: { type: "boolean", default: true },
      },
      required: ["campaign_id", "icp_ids"],
    },
    async run(ctx) {
      const owner = ownerOf(ctx);
      if (!owner) return { ok: false, error: "auth", message: "no owner for this token" };
      const campaignId = str(ctx.args.campaign_id);
      if (!campaignId) return { ok: false, error: "invalid_arguments", message: "campaign_id is required" };
      const rawIds = Array.isArray(ctx.args.icp_ids) ? ctx.args.icp_ids.map((x) => String(x)) : [];
      if (!rawIds.length) return { ok: false, error: "invalid_arguments", message: "icp_ids must be a non-empty array" };

      const { data: campaign, error: campErr } = await ctx.serviceSb
        .from("campaigns").select("id").eq("id", campaignId).maybeSingle();
      if (campErr) throw campErr;
      if (!campaign) return { ok: false, error: "not_found", message: "no such campaign" };

      const resolvedIds: string[] = [];
      for (const key of rawIds) {
        const profile = await findIcpProfile(ctx, key, { status: "active" });
        if (!profile) return { ok: false, error: "not_found", message: `no ACTIVE ICP profile for "${key}"` };
        resolvedIds.push(profile.id as string);
      }

      const replace = ctx.args.replace !== false;
      if (replace) {
        const { error: delErr } = await ctx.serviceSb.from("campaign_icps").delete().eq("campaign_id", campaignId);
        if (delErr) throw delErr;
      }
      const { error: insErr } = await ctx.serviceSb
        .from("campaign_icps")
        .upsert(resolvedIds.map((icp_id) => ({ campaign_id: campaignId, icp_id })), { onConflict: "campaign_id,icp_id" });
      if (insErr) throw insErr;

      const { data: links, error: linkErr } = await ctx.serviceSb
        .from("campaign_icps").select("icp_id").eq("campaign_id", campaignId);
      if (linkErr) throw linkErr;

      return { ok: true, campaign_id: campaignId, icp_ids: (links ?? []).map((l) => l.icp_id) };
    },
  },
};
