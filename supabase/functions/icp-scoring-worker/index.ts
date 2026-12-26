/**
 * icp-scoring-worker (T####### Phase 2 item 7) — drains `icp_scoring_jobs`
 * (see supabase/migrations/(earlier migration)), re-scoring
 * accounts that a Phase-1/Phase-2 trigger flagged as needing a fresh
 * account_fit_score verdict: an enrichment write changed employee_band/
 * revenue_band/industry, or the active ICP version for a slug changed under
 * an account already scored against the retired version.
 *
 * Deliberately a SEPARATE implementation from `mcp/icpTools.ts`'s
 * `account_fit_score` tool rather than a shared import: that file's own
 * structural test (tests/icp-sot-phase1.test.mjs, "hard disqualifiers are
 * deterministic — checked before any grokChatJson call") locks hardDisqualify
 * and the LLM call together, by source position, INSIDE icpTools.ts — moving
 * that logic into a shared module would require rewriting a Phase-1 test this
 * task did not touch. The hard-disqualifier gate below mirrors icpTools.ts's
 * gate exactly (same universal-exclusion keyword list, same size-band rule)
 * and runs before any grokChatJson call here too, same invariant, duplicated
 * on purpose rather than risking the tested file.
 *
 * Cost-aware by construction: routine_config caps the batch (max_work_units,
 * default 15) and the cron cadence (every 5 minutes, see the migration) — the
 * two levers that bound total Grok spend, both tunable without a migration.
 */
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2.49.1";
import { grokChatJson, GROK_MODEL_FAST } from "../_shared/grokClient.ts";
import { finishRoutineRun, getRoutineConfig, startRoutineRun } from "../_shared/routineRun.ts";
import { requireCronOrService } from "../_shared/cronAuth.ts";

const ROUTINE_SLUG = "icp-scoring-worker";
const MAX_RETRIES = 5;

function svc(): SupabaseClient {
  const url = Deno.env.get("SUPABASE_URL");
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !key) throw new Error("missing env");
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { "X-Client-Info": "icp-scoring-worker" } },
  });
}

function j(obj: unknown, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

type JobMsg = {
  reason?: "enrichment_change" | "icp_version_activated" | string;
  account_id?: string;
  icp_id?: string;
};

// Mirrors icpTools.ts's UNIVERSAL_EXCLUDED_KEYWORDS verbatim — see that file
// for why (the universal exclusion list is repeated identically on every
// canonical ICP row's criteria.universal, per the Phase-1 migration §9).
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

const TIERS = ["A", "B", "C", "DQ"] as const;

type FitVerdict = {
  icp_id: string;
  icp_slug: string;
  icp_version: number;
  tier: typeof TIERS[number];
  score: number;
  reasons: string[];
  hard_disqualified: boolean;
};

type AccountRow = {
  id: string;
  name: string | null;
  industry: string | null;
  employee_band: string | null;
  revenue_band: string | null;
  icp_id: string | null;
  icp_version_scored: number | null;
};

type IcpRow = {
  id: string;
  slug: string;
  name: string | null;
  version: number;
  status: string;
  criteria: Record<string, unknown> | null;
};

/** Deterministic hard-disqualifier gate — never calls the LLM. Same rule as icpTools.ts's hardDisqualify. */
function hardDisqualify(account: AccountRow, icp: IcpRow): FitVerdict | null {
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
    const sizeMax = Number((universal.size_employees as Record<string, unknown> | undefined)?.max ?? 100);
    if (Number.isFinite(lower) && lower > sizeMax) {
      const sizeMin = Number((universal.size_employees as Record<string, unknown> | undefined)?.min ?? 5);
      return {
        icp_id: icp.id, icp_slug: icp.slug, icp_version: icp.version,
        tier: "DQ", score: 0, hard_disqualified: true,
        reasons: [`hard disqualifier: employee_band "${band}" exceeds the ${sizeMin}-${sizeMax} employee window`],
      };
    }
  }
  return null;
}

async function scoreOne(sb: SupabaseClient, account: AccountRow, icp: IcpRow): Promise<FitVerdict> {
  const dq = hardDisqualify(account, icp);
  if (dq) return dq;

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
  const raw = await grokChatJson(system, user, { model: GROK_MODEL_FAST, temperature: 0.1, max_tokens: 500 });
  const parsed = JSON.parse(raw) as { tier?: string; score?: number; reasons?: string[] };
  const tier = (["A", "B", "C"] as const).includes(parsed.tier as "A" | "B" | "C") ? (parsed.tier as "A" | "B" | "C") : "C";
  const score = Number.isFinite(Number(parsed.score)) ? Math.min(100, Math.max(0, Number(parsed.score))) : 50;
  const reasons = Array.isArray(parsed.reasons) ? parsed.reasons.map((r) => String(r)).slice(0, 6) : ["no reasons returned by scoring model"];
  return { icp_id: icp.id, icp_slug: icp.slug, icp_version: icp.version, tier, score, reasons, hard_disqualified: false };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204 });
  const cronAuth = await requireCronOrService(req);
  if (!cronAuth.ok) return cronAuth.res;

  const sb = svc();
  let runId: number | null = null;
  try {
    const cfg = await getRoutineConfig(sb, ROUTINE_SLUG);
    if (!cfg?.enabled) return j({ skipped: true, reason: "disabled" });
    runId = await startRoutineRun(sb, ROUTINE_SLUG);

    const { data: rows, error: re } = await sb.rpc("icp_scoring_jobs_read", {
      p_qty: cfg.max_work_units,
      p_visibility_timeout: 180,
    });
    if (re) throw re;

    const jobs = (rows ?? []) as Array<{
      msg_id: number;
      read_ct: number;
      enqueued_at: string;
      message: JobMsg;
    }>;

    let processed = 0;
    let skipped = 0;
    let errors = 0;
    const scored: Array<{ account_id: string; icp_slug: string; tier: string }> = [];

    for (const job of jobs) {
      const msg = job.message ?? {};
      try {
        if (!msg.account_id) throw new Error("job missing account_id");

        const { data: account, error: accErr } = await sb
          .from("accounts")
          .select("id, name, industry, employee_band, revenue_band, icp_id, icp_version_scored")
          .eq("id", msg.account_id)
          .maybeSingle();
        if (accErr) throw accErr;
        if (!account) throw new Error("account_not_found");
        const acc = account as AccountRow;

        let candidates: IcpRow[];
        if (msg.icp_id) {
          const { data: icp, error: icpErr } = await sb
            .from("icp_profiles")
            .select("id, slug, name, version, status, criteria")
            .eq("id", msg.icp_id)
            .eq("status", "active")
            .maybeSingle();
          if (icpErr) throw icpErr;
          if (!icp) throw new Error("icp_not_active");
          // Dedup: already rescored against this exact version — skip the LLM call.
          if (acc.icp_id === icp.id && acc.icp_version_scored === icp.version) {
            skipped++;
            await sb.rpc("icp_scoring_jobs_delete", { p_msg_id: job.msg_id });
            continue;
          }
          candidates = [icp as IcpRow];
        } else {
          const { data: icps, error: icpsErr } = await sb
            .from("icp_profiles")
            .select("id, slug, name, version, status, criteria")
            .eq("status", "active")
            .contains("criteria", { canonical: true });
          if (icpsErr) throw icpsErr;
          if (!icps || icps.length === 0) throw new Error("no_active_canonical_icps");
          candidates = icps as IcpRow[];
        }

        const verdicts: FitVerdict[] = [];
        for (const icp of candidates) {
          verdicts.push(await scoreOne(sb, acc, icp));
        }
        const nonDq = verdicts.filter((v) => !v.hard_disqualified);
        const best = (nonDq.length ? nonDq : verdicts).sort((a, b) => b.score - a.score)[0];

        const writes: Array<[string, unknown]> = [
          ["icp_id", best.icp_id],
          ["icp_tier", best.tier],
          ["fit_score", best.score],
          ["fit_reasons", best.reasons],
          ["icp_version_scored", best.icp_version],
          ["fit_scored_at", new Date().toISOString()],
        ];
        for (const [field, value] of writes) {
          const { error: wErr } = await sb.rpc("apply_field_write", {
            p_table: "accounts",
            p_id: acc.id,
            p_field: field,
            p_value: value,
            p_src: "agent",
            p_actor: "icp-scoring-worker",
            p_confidence: best.hard_disqualified ? 1 : Math.min(1, Math.max(0, best.score / 100)),
          });
          if (wErr) {
            console.warn(JSON.stringify({ evt: "icp_scoring_worker_write_fail", account_id: acc.id, field, err: wErr.message }));
          }
        }

        scored.push({ account_id: acc.id, icp_slug: best.icp_slug, tier: best.tier });
        await sb.rpc("icp_scoring_jobs_delete", { p_msg_id: job.msg_id });
        processed++;
      } catch (e) {
        errors++;
        const errMsg = e instanceof Error ? e.message : String(e);
        if (job.read_ct >= MAX_RETRIES) {
          await sb.rpc("icp_scoring_jobs_dead_insert", {
            p_payload: msg as unknown as Record<string, unknown>,
            p_error: errMsg,
            p_read_ct: job.read_ct,
            p_enqueued_at: job.enqueued_at,
          });
          await sb.rpc("icp_scoring_jobs_delete", { p_msg_id: job.msg_id });
        }
        console.error(JSON.stringify({
          evt: "icp_scoring_worker_job_fail",
          msg_id: job.msg_id,
          read_ct: job.read_ct,
          error: errMsg,
        }));
      }
    }

    await finishRoutineRun(sb, runId, {
      status: errors && !processed ? "error" : "success",
      work_units: processed,
      summary: `${processed} accounts scored (${skipped} already-current skipped, ${errors} errors)`,
      metadataMerge: { processed, skipped, errors, scored },
    });

    return j({ ok: true, run_id: runId, processed, skipped, errors });
  } catch (e) {
    if (runId != null) {
      await finishRoutineRun(sb, runId, {
        status: "error",
        work_units: 0,
        error: e instanceof Error ? e.message : String(e),
      }).catch(() => {});
    }
    return j({ ok: false, error: e instanceof Error ? e.message : String(e) }, 500);
  }
});
