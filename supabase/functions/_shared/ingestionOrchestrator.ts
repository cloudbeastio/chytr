import { type SupabaseClient } from "npm:@supabase/supabase-js@2.49.1";
import { classifyActivityQuality, type QualityClass } from "./activityQualityClassifier.ts";
import { classifyActivityContext } from "./contextClassifier.ts";
import { runActivityLLMPass } from "./activityLLMPass.ts";
import { applyFieldWrite, PROV_SRC_ENRICHMENT } from "./provenanceWrite.ts";

// Precedence lives in the DB now: eager-fact write-backs route through
// public.apply_field_write() (20260728233000) with the canonical src vocab
// (human > crm > agent > enrichment > import; equal rank = newer wins). The
// old TS-side PROV_RANK compare (user/extracted-high/extracted-low/imported)
// is retired — the chokepoint normalizes those legacy stamps when it compares,
// so pre-cutover rows still rank correctly. (DB-SoT handoff §B5.)

function log(evt: string, rest: Record<string, unknown> = {}) {
  console.log(JSON.stringify({ evt, ...rest }));
}

function failLog(evt: string, err: unknown, rest: Record<string, unknown> = {}) {
  const e = err instanceof Error ? err.message : String(err);
  console.error(JSON.stringify({ evt, error: e, ...rest }));
}

function normalize(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  if (!s || s.toLowerCase() === "unknown" || s.toLowerCase() === "null") return null;
  return s;
}

export type OrchestratorResult = {
  activity_id: string;
  quality_class: QualityClass | null;
  domain_id: string | null;
  deal_id: string | null;
  project_id: string | null;
  extraction_ran: boolean;
  rag_enqueued: boolean;
};

type EagerEntry = { title?: string; role?: string; company?: string };
type ExtractionJson = {
  topics?: string[];
  concepts?: string[];
  summary?: string;
  mentions_unverified?: string[];
  eager_facts?: Record<string, EagerEntry>;
  confidence?: number;
};

async function applyEagerFacts(
  sb: SupabaseClient,
  owner: string,
  activityId: string,
  eager: Record<string, EagerEntry> | undefined,
  confOverall: number,
): Promise<void> {
  if (!eager || typeof eager !== "object") return;
  const nowIso = new Date().toISOString();
  const actor = `google-ingestion:${activityId}`;

  for (const [emailRaw, fact] of Object.entries(eager)) {
    const email = normalize(emailRaw)?.toLowerCase();
    if (!email) continue;

    const { data: c, error: ce } = await sb
      .from("contacts")
      .select(
        "id, title, contact_kind, account_id, owner_user_id",
      )
      .eq("owner_user_id", owner)
      .ilike("email", email)
      .limit(1)
      .maybeSingle();
    if (ce) {
      failLog("orchestrator_eager_contact_q_err", ce, { email, activity_id: activityId });
      continue;
    }
    if (!c || c.contact_kind === "automation") continue;

    const titleIncoming =
      normalize(fact.title) ?? normalize(fact.role) ?? null;
    if (
      titleIncoming &&
      !(c.title && String(c.title).trim() === titleIncoming) // no identical rewrite
    ) {
      // Precedence is the DB's call (a human/crm-stamped title returns
      // applied=false lower_precedence instead of being clobbered).
      const res = await applyFieldWrite(sb, {
        table: "contacts",
        id: String(c.id),
        field: "title",
        value: titleIncoming,
        src: PROV_SRC_ENRICHMENT,
        actor,
        confidence: confOverall,
      });
      if (res.applied) {
        await sb
          .from("contacts")
          .update({ last_enriched_at: nowIso } as never)
          .eq("id", c.id);
      } else if (res.reason === "rpc_error") {
        failLog("orchestrator_eager_title_err", res.error, { contact_id: c.id });
      }
    }

    const companyIncoming = normalize(fact.company);
    if (!companyIncoming || !c.account_id) continue;
    const { data: a, error: ae } = await sb
      .from("accounts")
      .select("id, name, owner_user_id")
      .eq("id", c.account_id)
      .maybeSingle();
    if (ae || !a) continue;
    if (a.name && String(a.name).trim() === companyIncoming) continue;

    const ares = await applyFieldWrite(sb, {
      table: "accounts",
      id: String(a.id),
      field: "name",
      value: companyIncoming,
      src: PROV_SRC_ENRICHMENT,
      actor,
      confidence: confOverall,
    });
    if (ares.applied) {
      await sb
        .from("accounts")
        .update({ last_enriched_at: nowIso } as never)
        .eq("id", a.id);
    } else if (ares.reason === "rpc_error") {
      failLog("orchestrator_eager_account_err", ares.error, { account_id: a.id });
    }
  }
}

export async function runIngestionOrchestrator(
  sb: SupabaseClient,
  activityId: string,
): Promise<OrchestratorResult> {
  const base: OrchestratorResult = {
    activity_id: activityId,
    quality_class: null,
    domain_id: null,
    deal_id: null,
    project_id: null,
    extraction_ran: false,
    rag_enqueued: false,
  };

  try {
    const { data: row, error: re } = await sb
      .from("activities")
      .select(
        "id, type, source, summary, content, raw_payload, owner_user_id, quality_class",
      )
      .eq("id", activityId)
      .maybeSingle();
    if (re) throw re;
    if (!row) {
      log("orchestrator_activity_missing", { activity_id: activityId });
      return base;
    }

    const r = row as {
      id: string;
      type: string;
      source: string | null;
      summary: string | null;
      content: string | null;
      raw_payload: Record<string, unknown> | null;
      owner_user_id: string | null;
    };

    if (!r.type || r.source == null || r.source === "") {
      log("orchestrator_structural_incomplete", { activity_id: activityId, type: r.type, source: r.source });
    }
    if (r.content == null || String(r.content).trim() === "") {
      log("orchestrator_structural_incomplete", { activity_id: activityId, field: "content" });
    }

    const quality = await classifyActivityQuality(
      {
        type: r.type,
        source: r.source ?? "",
        summary: r.summary ?? "",
        content: r.content,
        raw_payload: r.raw_payload,
      },
      { useLlm: false },
    );

    const { error: uq } = await sb
      .from("activities")
      .update({ quality_class: quality.quality_class } as never)
      .eq("id", activityId);
    if (uq) failLog("orchestrator_quality_update_err", uq, { activity_id: activityId });

    const qc = quality.quality_class as QualityClass | null;
    base.quality_class = qc;

    if (qc === "digest" || qc === "noise") {
      const ragEligible = false;
      log("orchestrator_early_return", {
        activity_id: activityId,
        quality_class: qc,
        rag_trigger_would_skip: true,
        rag_enqueued: ragEligible,
      });
      return { ...base, rag_enqueued: ragEligible };
    }

    if (!r.owner_user_id) {
      log("orchestrator_no_owner", { activity_id: activityId });
    }

    // LLM context classification moved client-side (refactor brief Group E).
    const useLlmContext = false;
    const ctx = r.owner_user_id
      ? await classifyActivityContext(
        sb,
        {
          id: r.id,
          type: r.type,
          source: r.source ?? "",
          summary: r.summary ?? "",
          content: r.content,
          raw_payload: r.raw_payload,
          owner_user_id: r.owner_user_id,
        },
        { useLlm: useLlmContext },
      )
      : {
        domain_id: null as string | null,
        deal_id: null as string | null,
        project_id: null as string | null,
        proposed_deal_name: null as string | null,
        proposed_project_name: null as string | null,
        confidence: 0,
        method: "domain_pattern" as const,
      };

    const { error: uc } = await sb
      .from("activities")
      .update({
        domain_id: ctx.domain_id,
        deal_id: ctx.deal_id,
        project_id: ctx.project_id,
        proposed_deal_name: ctx.proposed_deal_name,
        proposed_project_name: ctx.proposed_project_name,
      } as never)
      .eq("id", activityId);
    if (uc) failLog("orchestrator_context_update_err", uc, { activity_id: activityId });

    base.domain_id = ctx.domain_id;
    base.deal_id = ctx.deal_id;
    base.project_id = ctx.project_id;

    // Layer 1.5: MOVED client-side — cb-activity-classifier + cb-activity-process (see cb-routines MANIFEST 1b).
    // handleScorecard disabled separately (Group F). Imports retained for revert.
    const extraction_ran = false;
    const llmPassResult: Awaited<ReturnType<typeof runActivityLLMPass>> = null;

    if (qc === "transactional") {
      const { error: ue } = await sb
        .from("activities")
        .update({ extraction_result: { activity_llm: { quality_class: "transactional", skipped: true, reason: "transactional_no_extraction" } } as never } as never)
        .eq("id", activityId);
      if (ue) failLog("orchestrator_transactional_marker_err", ue, { activity_id: activityId });
    }

    const ragEnqueued = qc === "substantive" || qc === "transactional";
    log("orchestrator_done", {
      activity_id: activityId,
      quality_class: qc,
      extraction_ran,
      llm_pass_ran: llmPassResult !== null,
      extractions_count: llmPassResult?.extractions.length ?? 0,
      domain_id: base.domain_id,
      deal_id: base.deal_id,
      project_id: base.project_id,
      rag_index_eligible: ragEnqueued,
      note: "rag_jobs: DB trigger skips digest|noise|unclassified (quality_class null until client classifier)",
    });

    return {
      ...base,
      extraction_ran,
      rag_enqueued: ragEnqueued,
    };
  } catch (e) {
    failLog("orchestrator_fatal", e, { activity_id: activityId });
    return base;
  }
}
